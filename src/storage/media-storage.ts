/**
 * Media storage: where image and wallpaper bytes actually live.
 *
 * Historically `data/images` was the only answer — a directory the app assumed
 * was on a working POSIX filesystem. That assumption is what turns a read-only
 * bucket, a revoked API key, or a stale network mount into a site-wide outage:
 * every image request fails at the same time, with a 500 per request and no way
 * for the UI to tell "this file is gone" from "the whole store is unreachable".
 *
 * This module separates the two concerns:
 *
 *   - `local` (default) behaves exactly as before: files on disk, nothing else.
 *   - `s3` keeps disk as a *cache* and the bucket as the durable copy. Reads
 *     materialise a file on a miss, writes persist after the local write, and
 *     deletes remove both. The rest of the app keeps using ordinary paths, so
 *     thumbnails, range requests and video playback are untouched.
 *
 * Failures are reported through `health()` rather than thrown into the middle of
 * a request path, and the log is rate-limited so one dead store cannot flood the
 * journal with thousands of lines a minute.
 */

import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalQueryString, signRequest, type SigningCredentials } from "./sigv4";

export type MediaStorageKind = "local" | "s3";

export interface StorageHealth {
  kind: MediaStorageKind;
  /** False only when the last probe reached the store and was refused, or it was unreachable. */
  ok: boolean;
  durable: boolean;
  checkedAt: number;
  lastError: string | null;
  lastWriteAt: number | null;
  /** Files materialised from the store since process start. */
  materialised: number;
  /** Files persisted to the store since process start. */
  persisted: number;
}

export interface MediaStorage {
  readonly kind: MediaStorageKind;
  readonly durable: boolean;
  /** Ensure the object for `key` exists at `absolutePath`; true when it does. */
  materialize(key: string, absolutePath: string): Promise<boolean>;
  /** Persist an existing local file under `key`. */
  persist(key: string, absolutePath: string, contentType?: string): Promise<void>;
  /** Remove the object for `key`; missing objects are not an error. */
  remove(key: string): Promise<void>;
  health(): Promise<StorageHealth>;
}

const LOG_INTERVAL_MS = 60_000;
const lastLogged = new Map<string, number>();

/** One log line per minute per failure kind, instead of one per request. */
function logThrottled(kind: string, message: string): void {
  const now = Date.now();
  const previous = lastLogged.get(kind) ?? 0;
  if (now - previous < LOG_INTERVAL_MS) return;
  lastLogged.set(kind, now);
  console.error(`[media-storage] ${message}`);
}

function contentTypeFor(path: string): string | undefined {
  const ext = path.toLowerCase().slice(path.lastIndexOf("."));
  switch (ext) {
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".avif": return "image/avif";
    case ".mp4": return "video/mp4";
    case ".webm": return "video/webm";
    case ".mov": return "video/quicktime";
    default: return undefined;
  }
}

// ─── local ──────────────────────────────────────────────────────────────

class LocalMediaStorage implements MediaStorage {
  readonly kind = "local" as const;
  readonly durable = false;
  private lastWriteAt: number | null = null;

  async materialize(_key: string, absolutePath: string): Promise<boolean> {
    return existsSync(absolutePath);
  }

  async persist(_key: string, absolutePath: string): Promise<void> {
    if (existsSync(absolutePath)) this.lastWriteAt = Date.now();
  }

  async remove(): Promise<void> {
    // Deletes are handled by the caller, which owns the directory.
  }

  async health(): Promise<StorageHealth> {
    return {
      kind: this.kind,
      ok: true,
      durable: false,
      checkedAt: Date.now(),
      lastError: null,
      lastWriteAt: this.lastWriteAt,
      materialised: 0,
      persisted: 0,
    };
  }
}

// ─── s3 ─────────────────────────────────────────────────────────────────

export interface S3MediaStorageOptions {
  bucket: string;
  /** Host (or host:port) of the S3-compatible endpoint. */
  endpoint: string;
  region: string;
  credentials: SigningCredentials;
  /** Prefix inside the bucket, without leading or trailing slash. */
  prefix?: string;
  /** Path-style addressing (`host/bucket/key`); most non-AWS providers want it. */
  pathStyle?: boolean;
  /** `http:` for a local MinIO; defaults to `https:`. */
  protocol?: "http:" | "https:";
  /** Upload bodies larger than this are sent as UNSIGNED-PAYLOAD. */
  hashLimitBytes?: number;
}

class S3MediaStorage implements MediaStorage {
  readonly kind = "s3" as const;
  readonly durable = true;

  private readonly bucket: string;
  private readonly endpoint: string;
  private readonly region: string;
  private readonly prefix: string;
  private readonly pathStyle: boolean;
  private readonly protocol: "http:" | "https:";
  private readonly hashLimit: number;
  private readonly credentials: SigningCredentials;

  private lastError: string | null = null;
  private lastWriteAt: number | null = null;
  private checkedAt = 0;
  private ok = true;
  private materialised = 0;
  private persisted = 0;

  constructor(options: S3MediaStorageOptions) {
    this.bucket = options.bucket;
    this.endpoint = options.endpoint;
    this.region = options.region || "us-east-1";
    this.prefix = (options.prefix ?? "").replace(/^\/+|\/+$/g, "");
    this.pathStyle = options.pathStyle ?? true;
    this.protocol = options.protocol ?? "https:";
    this.hashLimit = options.hashLimitBytes ?? 8 * 1024 * 1024;
    this.credentials = options.credentials;
  }

  private objectKey(key: string): string {
    if (!this.prefix) return key;
    return key ? `${this.prefix}/${key}` : this.prefix;
  }

  private urlFor(key: string): { host: string; path: string } {
    const encodedKey = this.objectKey(key)
      .split("/")
      .map((segment) =>
        encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
      )
      .join("/");
    if (this.pathStyle) return { host: this.endpoint, path: `/${this.bucket}/${encodedKey}` };
    return { host: `${this.bucket}.${this.endpoint}`, path: `/${encodedKey}` };
  }

  private async send(
    method: string,
    key: string,
    options: { body?: Uint8Array; headers?: Record<string, string>; query?: Record<string, string> } = {},
  ): Promise<Response> {
    const { host, path } = this.urlFor(key);
    const hashed = options.body !== undefined && options.body.byteLength <= this.hashLimit;
    const signed = signRequest({
      method,
      host,
      path,
      query: options.query,
      headers: { ...options.headers },
      body: hashed ? options.body : undefined,
      payloadHash: hashed ? undefined : "UNSIGNED-PAYLOAD",
      region: this.region,
      credentials: this.credentials,
    });
    const query = options.query && Object.keys(options.query).length > 0 ? `?${canonicalQueryString(options.query)}` : "";
    return fetch(`${this.protocol}//${host}${path}${query}`, {
      method,
      headers: signed.headers,
      body: options.body ? (options.body as unknown as BodyInit) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  }

  private recordFailure(message: string): void {
    this.lastError = message;
    this.ok = false;
    this.checkedAt = Date.now();
    logThrottled("s3", message);
  }

  private recordSuccess(): void {
    this.ok = true;
    this.checkedAt = Date.now();
  }

  async materialize(key: string, absolutePath: string): Promise<boolean> {
    if (existsSync(absolutePath) && statSync(absolutePath).size > 0) return true;
    try {
      const res = await this.send("GET", key);
      if (res.status === 404) {
        this.recordSuccess();
        return false;
      }
      if (res.status === 403 && await this.storeIsReachable()) {
        // Absent, not unreachable. Backblaze answers 403 AccessDenied for a key
        // that is not in the bucket when the credential is scoped to that one
        // bucket, where AWS-compatible stores answer 404. Ask the prefix LIST
        // (cached) whether the credential works at all: if it does, the object
        // is simply not there and nothing is degraded.
        return false;
      }
      if (!res.ok) {
        this.recordFailure(`GET ${key} failed: ${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`);
        return false;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0) {
        this.recordFailure(`GET ${key} returned an empty body`);
        return false;
      }
      mkdirSync(dirname(absolutePath), { recursive: true });
      const tmp = `${absolutePath}.incoming-${process.pid}`;
      writeFileSync(tmp, bytes, { mode: 0o644 });
      renameSync(tmp, absolutePath);
      this.materialised++;
      this.recordSuccess();
      return true;
    } catch (err) {
      this.recordFailure(`GET ${key} threw: ${(err as Error).message}`);
      return false;
    }
  }

  async persist(key: string, absolutePath: string, contentType?: string): Promise<void> {
    if (!existsSync(absolutePath)) return;
    try {
      const body = new Uint8Array(await Bun.file(absolutePath).arrayBuffer());
      const type = contentType ?? contentTypeFor(absolutePath) ?? "application/octet-stream";
      const res = await this.send("PUT", key, { body, headers: { "content-type": type } });
      if (!res.ok) {
        this.recordFailure(`PUT ${key} failed: ${res.status} ${(await res.text().catch(() => "")).slice(0, 160)}`);
        return;
      }
      this.persisted++;
      this.lastWriteAt = Date.now();
      this.recordSuccess();
    } catch (err) {
      this.recordFailure(`PUT ${key} threw: ${(err as Error).message}`);
    }
  }

  async remove(key: string): Promise<void> {
    try {
      const res = await this.send("DELETE", key);
      if (res.ok || res.status === 404 || (res.status === 403 && await this.storeIsReachable())) {
        // Deleting a key that is already gone is the outcome we wanted; 403 is
        // how bucket-scoped providers say "no such key" (see materialize).
        this.recordSuccess();
        return;
      }
      this.recordFailure(`DELETE ${key} failed: ${res.status}`);
    } catch (err) {
      this.recordFailure(`DELETE ${key} threw: ${(err as Error).message}`);
    }
  }

  /** True when the prefix LIST succeeds, i.e. credentials and bucket access work. */
  private async storeIsReachable(): Promise<boolean> {
    await this.health();
    return this.snapshot().ok;
  }

  async health(): Promise<StorageHealth> {
    // Cache a recent verdict so a polling UI cannot become a probe storm.
    if (this.checkedAt !== 0 && Date.now() - this.checkedAt < 15_000) return this.snapshot();

    // A LIST on the configured prefix is the probe that works everywhere: it
    // proves connectivity, credentials and bucket access, and unlike a bucket
    // HEAD it succeeds with bucket-scoped keys that carry only file
    // capabilities (Backblaze application keys, for example) and no
    // readBuckets.
    const query: Record<string, string> = { "list-type": "2", "max-keys": "1" };
    if (this.prefix) query.prefix = `${this.prefix}/`;
    const host = this.pathStyle ? this.endpoint : `${this.bucket}.${this.endpoint}`;
    const path = this.pathStyle ? `/${this.bucket}` : "/";
    await this.probeReachable(host, path, query);
    return this.snapshot();
  }

  private async probeReachable(host: string, path: string, query: Record<string, string>): Promise<void> {
    const signed = signRequest({
      method: "GET",
      host,
      path,
      query,
      region: this.region,
      credentials: this.credentials,
    });
    try {
      const res = await fetch(`${this.protocol}//${host}${path}?${canonicalQueryString(query)}`, {
        method: "GET",
        headers: signed.headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        this.recordSuccess();
        return;
      }
      if (res.status === 403) {
        this.recordFailure("storage refused the credentials (403)");
        return;
      }
      this.recordFailure(`storage probe failed: HTTP ${res.status}`);
    } catch (err) {
      this.recordFailure(`storage unreachable: ${(err as Error).message}`);
    }
  }

  private snapshot(): StorageHealth {
    return {
      kind: this.kind,
      ok: this.ok,
      durable: true,
      checkedAt: this.checkedAt || Date.now(),
      lastError: this.lastError,
      lastWriteAt: this.lastWriteAt,
      materialised: this.materialised,
      persisted: this.persisted,
    };
  }
}

// ─── factory ────────────────────────────────────────────────────────────

export interface MediaStorageConfig {
  driver: MediaStorageKind;
  s3?: Partial<S3MediaStorageOptions> & { bucket?: string; endpoint?: string; region?: string; credentials?: SigningCredentials };
}

let current: MediaStorage | null = null;

export function createMediaStorage(config: MediaStorageConfig): MediaStorage {
  if (config.driver === "s3") {
    const s3 = config.s3;
    if (!s3?.bucket || !s3.endpoint || !s3.credentials?.accessKeyId || !s3.credentials?.secretAccessKey) {
      throw new Error(
        "MEDIA_STORAGE=s3 requires MEDIA_S3_BUCKET, MEDIA_S3_ENDPOINT, MEDIA_S3_ACCESS_KEY_ID and MEDIA_S3_SECRET_ACCESS_KEY",
      );
    }
    return new S3MediaStorage({
      ...s3,
      bucket: s3.bucket,
      endpoint: s3.endpoint,
      region: s3.region ?? "us-east-1",
      credentials: s3.credentials,
    });
  }
  return new LocalMediaStorage();
}

export function setMediaStorage(storage: MediaStorage): void {
  current = storage;
}

export function getMediaStorage(): MediaStorage {
  if (!current) current = createMediaStorage({ driver: "local" });
  return current;
}

/** Key used for a stored image file: its filename inside the images directory. */
export function mediaKey(filename: string): string {
  return filename.replace(/^\/+/, "");
}

export function localImagePath(imagesDir: string, filename: string): string {
  return join(imagesDir, filename);
}

/** Removes a local cache file, tolerating races with concurrent readers. */
export function removeLocalFile(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // A file already gone or held open is not a failure worth reporting.
  }
}
