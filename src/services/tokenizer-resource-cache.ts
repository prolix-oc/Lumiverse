import { uuidv4 } from "../utils/uuid";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../env";
import { safeFetch, SSRFError } from "../utils/safe-fetch";
import { hfAuthHeaders } from "./huggingface.service";
import { TokenizerLoadError } from "./tokenizer-load-error";

const FETCH_TIMEOUT_MS = 120_000;
const DOWNLOAD_IDLE_MS = 20_000;
const LOCK_LEASE_MS = 5_000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_RESOURCE_BYTES = 128 * 1024 * 1024;
const MAX_CACHE_BYTES = 512 * 1024 * 1024;
type ResourceFormat = "text" | "json";

export function tokenizerFingerprint(value: unknown): string {
  const stable = (v: any): any => Array.isArray(v) ? v.map(stable)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map(key => [key, stable(v[key])])) : v;
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}

export interface TokenizerResource {
  text: string;
  digest: string;
  json?: unknown;
  parseMs: number;
  source: "disk" | "network";
  expiresAt: number;
}

interface CacheOptions {
  directory: string;
  fetchText: (url: string, headers: Record<string, string>, signal: AbortSignal, onProgress: () => void) => Promise<string>;
  headers?: (url: string) => Promise<Record<string, string>>;
  ttlMs?: number;
  timeoutMs?: number;
  idleMs?: number;
  leaseMs?: number;
  owner?: string;
}

function digestText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function parseResource(
  data: Omit<TokenizerResource, "json" | "parseMs">,
  format: ResourceFormat,
): TokenizerResource {
  if (format === "text") return { ...data, parseMs: 0 };
  const started = performance.now();
  try {
    const json: unknown = JSON.parse(data.text);
    return { ...data, json, parseMs: performance.now() - started };
  } catch {
    throw new TokenizerLoadError("parse", "invalid-json", "Tokenizer resource contains invalid JSON");
  }
}

function downloadError(error: unknown): TokenizerLoadError {
  if (error instanceof TokenizerLoadError) return error;
  if (error instanceof SSRFError) {
    if (/^(Could not resolve hostname|DNS resolution timed out)/.test(error.message)) {
      return new TokenizerLoadError("download", "dns", "Could not resolve the tokenizer resource host");
    }
    if (error.message.startsWith("Response too large")) {
      return new TokenizerLoadError("download", "size-limit", "Tokenizer resource exceeds 128 MiB");
    }
    if (error.message.startsWith("Request timed out")) {
      return new TokenizerLoadError("download", "timeout", "Tokenizer resource download timed out");
    }
    return new TokenizerLoadError("download", "url-rejected", "Tokenizer resource URL or redirect was rejected");
  }
  // Bun can include a signed request URL in network errors.
  return new TokenizerLoadError("download", "connection", "Could not download the tokenizer resource");
}

/** Shared by main/worker runtimes through atomic files and exclusive lock files. */
export class TokenizerResourceCache {
  private pending = new Map<string, Promise<TokenizerResource>>();
  private lastPruned = 0;
  private owner: string;

  constructor(private options: CacheOptions) {
    this.owner = options.owner ?? uuidv4();
  }

  async read(url: string, fingerprint: string, format: ResourceFormat = "text"): Promise<TokenizerResource> {
    const parsed = URL.parse(url);
    if (parsed?.protocol !== "https:" && parsed?.protocol !== "http:") {
      throw new TokenizerLoadError("url", "invalid-url", "Tokenizer resources must use a valid HTTP or HTTPS URL");
    }
    const headers = await this.options.headers?.(url) ?? {};
    // Hash auth identity too: changing the configured HF token cannot reuse
    // resources downloaded with different credentials. Never persist headers.
    const key = tokenizerFingerprint(["tokenizer-resource-v1", url, fingerprint, headers, format]);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const pending = this.load(key, url, headers, format);
    this.pending.set(key, pending);
    try { return await pending; }
    finally { if (this.pending.get(key) === pending) this.pending.delete(key); }
  }

  /** Do not pin a successfully downloaded but unusable vocabulary for the TTL. */
  async discard(url: string, fingerprint: string, digest: string, format: ResourceFormat = "text"): Promise<void> {
    try {
      const headers = await this.options.headers?.(url) ?? {};
      const key = tokenizerFingerprint(["tokenizer-resource-v1", url, fingerprint, headers, format]);
      const path = join(this.options.directory, `${key}.cache`);
      const current = await this.cached(path);
      // A newer download may have replaced the resource while construction ran.
      if (current?.digest === digest) await unlink(path);
    } catch { /* Best-effort, just like cache writes. */ }
  }

  private async cached(path: string, format: ResourceFormat = "text"): Promise<TokenizerResource | null> {
    try {
      const info = await stat(path);
      if (info.size > MAX_RESOURCE_BYTES + 256) return null;
      const content = await readFile(path, "utf8");
      const newline = content.indexOf("\n");
      const metadata = JSON.parse(content.slice(0, newline));
      const text = content.slice(newline + 1);
      if (metadata.version !== 1 || !Number.isFinite(metadata.expiresAt) || metadata.expiresAt <= Date.now()) return null;
      const digest = digestText(text);
      if (metadata.hash !== digest) return null;
      return parseResource({ text, digest, source: "disk", expiresAt: metadata.expiresAt }, format);
    } catch { return null; }
  }

  private async download(url: string, headers: Record<string, string>, format: ResourceFormat, remainingMs: number): Promise<TokenizerResource> {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = new TokenizerLoadError("download", "timeout", "Tokenizer resource download timed out");
    if (remainingMs <= 0) throw timeout;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const timer = setTimeout(() => controller.abort(timeout), remainingMs);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const idle = new TokenizerLoadError("download", "idle-timeout", "Tokenizer download stalled waiting for a response or more data");
    const onProgress = () => {
      if (signal.aborted) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(idle), this.options.idleMs ?? DOWNLOAD_IDLE_MS);
    };
    onProgress();
    try {
      const text = await Promise.race([this.options.fetchText(url, headers, signal, onProgress), aborted]);
      if (Buffer.byteLength(text) > MAX_RESOURCE_BYTES) {
        throw new TokenizerLoadError("download", "size-limit", "Tokenizer resource exceeds 128 MiB");
      }
      return parseResource({
        text,
        digest: digestText(text),
        source: "network",
        expiresAt: Date.now() + (this.options.ttlMs ?? CACHE_TTL_MS),
      }, format);
    } catch (error) {
      throw downloadError(signal.aborted ? signal.reason : error);
    } finally {
      clearTimeout(timer);
      clearTimeout(idleTimer);
    }
  }

  private async load(key: string, url: string, headers: Record<string, string>, format: ResourceFormat): Promise<TokenizerResource> {
    const path = join(this.options.directory, `${key}.cache`);
    // Waiting for a peer and then downloading share one budget.
    const deadline = performance.now() + (this.options.timeoutMs ?? FETCH_TIMEOUT_MS);
    const download = () => this.download(url, headers, format, deadline - performance.now());
    const hit = await this.cached(path, format);
    if (hit) return hit;
    // An unavailable/full cache directory must not disable token counting.
    try { await mkdir(this.options.directory, { recursive: true }); }
    catch { return download(); }
    const lockPath = `${path}.lock`;
    const leaseMs = this.options.leaseMs ?? LOCK_LEASE_MS;
    let lock: FileHandle | undefined;
    while (!lock) {
      try { lock = await open(lockPath, "wx", 0o600); }
      catch (error: any) {
        if (error.code !== "EEXIST") return download();
        const hit = await this.cached(path, format);
        if (hit) return hit;
        try {
          if (Date.now() - (await stat(lockPath)).mtimeMs >= leaseMs) {
            await unlink(lockPath);
            if (performance.now() < deadline) continue;
          }
        } catch { /* Another worker released it. */ }
        if (performance.now() >= deadline) {
          throw new TokenizerLoadError("cache-lock", "timeout", "Timed out waiting for the tokenizer resource cache");
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    const nonce = uuidv4();
    const lease = `${this.owner}:${nonce}`;
    const temporary = `${path}.${this.owner}.${nonce}.tmp`;
    // Windows file IDs can lose precision when exposed as JavaScript numbers.
    const ownsLock = async () => await readFile(lockPath, "utf8").catch(() => null) === lease;
    // Refresh the open file so a suspended or terminated owner stops renewing its own lease.
    const heartbeat = setInterval(() => {
      const now = new Date();
      void lock.utimes(now, now).catch(() => {});
    }, Math.max(1, Math.floor(leaseMs / 4)));
    try {
      try { await lock.writeFile(lease); }
      catch { return await download(); }
      const hit = await this.cached(path, format);
      if (hit) return hit;
      const result = await download();
      const metadata = JSON.stringify({ version: 1,
        expiresAt: result.expiresAt,
        hash: result.digest });
      try {
        await writeFile(temporary, `${metadata}\n${result.text}`, { mode: 0o600 });
        if (await ownsLock()) {
          await rename(temporary, path);
          await this.prune(path);
        }
      } catch { /* Disk cache is best-effort; keep the downloaded resource. */ }
      return result;
    } finally {
      clearInterval(heartbeat);
      await unlink(temporary).catch(() => {});
      await lock.close().catch(() => {});
      if (await ownsLock()) await unlink(lockPath).catch(() => {});
    }
  }

  private async prune(keep: string): Promise<void> {
    if (Date.now() - this.lastPruned < 60_000) return;
    this.lastPruned = Date.now();
    const entries = await Promise.all((await readdir(this.options.directory))
      .filter(name => /^[a-f0-9]{64}\.cache$/.test(name))
      .map(async name => {
        const path = join(this.options.directory, name);
        try { const info = await stat(path); return { path, size: info.size, time: info.mtimeMs }; }
        catch { return null; }
      }));
    const files = entries.filter(entry => entry !== null).sort((a, b) => a.time - b.time);
    let bytes = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files) {
      if (file.path === keep) continue;
      if (bytes <= MAX_CACHE_BYTES && Date.now() - file.time < (this.options.ttlMs ?? CACHE_TTL_MS)) continue;
      await unlink(file.path).catch(() => {});
      bytes -= file.size;
    }
  }
}

let cache: TokenizerResourceCache | undefined;
let resourceOwner = `main-${uuidv4()}`;

export function setTokenizerResourceOwner(owner: string): void {
  if (owner !== resourceOwner) { resourceOwner = owner; cache = undefined; }
}

/** Terminated workers cannot run finally blocks to release their file leases. */
export async function releaseTokenizerResourceLocks(owner: string, directory = join(env.dataDir, "cache", "tokenizers-v1")): Promise<void> {
  const names = await readdir(directory).catch(() => []);
  await Promise.all(names.filter(name => /^[a-f0-9]{64}\.cache\./.test(name)).map(async name => {
    const path = join(directory, name);
    try {
      if (name.endsWith(".lock")) {
        const lease = await readFile(path, "utf8");
        if (lease === owner || lease.startsWith(`${owner}:`)) await unlink(path);
      } else if (name.endsWith(".tmp") && name.includes(`.cache.${owner}.`)) await unlink(path);
    } catch { /* Already released by the worker or another cleanup. */ }
  }));
}

export function readTokenizerResource(url: string, fingerprint: string, format: ResourceFormat = "text"): Promise<TokenizerResource> {
  cache ??= new TokenizerResourceCache({
    directory: join(env.dataDir, "cache", "tokenizers-v1"),
    headers: hfAuthHeaders,
    owner: resourceOwner,
    async fetchText(url, headers, signal, onProgress) {
      const response = await safeFetch(url, { headers, signal, timeoutMs: FETCH_TIMEOUT_MS, maxBytes: MAX_RESOURCE_BYTES });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new TokenizerLoadError("download", `http-${response.status}`, `Tokenizer resource returned HTTP ${response.status}`);
      }
      onProgress();
      // safeFetch bounds the body, including when Content-Length is absent.
      const reader = response.body?.getReader();
      if (!reader) return "";
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          if (value.byteLength) onProgress();
          chunks.push(value);
        }
        return Buffer.concat(chunks).toString("utf8");
      } finally { void reader.cancel().catch(() => {}); }
    },
  });
  return cache.read(url, fingerprint, format);
}

export async function discardTokenizerResource(url: string, fingerprint: string, digest: string, format: ResourceFormat = "text"): Promise<void> {
  await cache?.discard(url, fingerprint, digest, format);
}
