import { uuidv4 } from "../utils/uuid";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenizerResourceCache, tokenizerFingerprint, releaseTokenizerResourceLocks } from "./tokenizer-resource-cache";

const directories: string[] = [];
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "lumiverse-tokenizer-cache-"));
  directories.push(path);
  return path;
}
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe("tokenizer resource cache", () => {
  test("discarding an unusable resource permits a retry without deleting a newer replacement", async () => {
    let text = "unusable vocabulary";
    const cache = new TokenizerResourceCache({ directory: await directory(), fetchText: async () => text });
    const bad = await cache.read("https://example.com/model", "v1");
    expect(bad.text).toBe(text);
    await cache.discard("https://example.com/model", "v1", bad.digest);
    text = "recovered";
    expect((await cache.read("https://example.com/model", "v1")).text).toBe(text);
    await cache.discard("https://example.com/model", "v1", bad.digest);
    expect((await cache.read("https://example.com/model", "v1")).source).toBe("disk");
  });

  test("a terminated worker's lease is released immediately for the next runtime", async () => {
    const path = await directory();
    const owner = uuidv4();
    const worker = new Worker(new URL("./test-fixtures/tokenizer-cache-worker.ts", import.meta.url));
    try {
      await new Promise<void>((resolve, reject) => {
        worker.onmessage = event => { if (event.data === "locked") resolve(); };
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({ directory: path, owner });
      });
    } finally { worker.terminate(); }
    await releaseTokenizerResourceLocks(owner, path);
    expect((await readdir(path)).some(name => name.endsWith(".lock"))).toBe(false);
    const next = new TokenizerResourceCache({ directory: path, fetchText: async () => "next-worker" });
    expect((await next.read("https://example.com/model", "v1")).text).toBe("next-worker");
  });

  test("malformed JSON is not committed to the persistent cache", async () => {
    const path = await directory();
    let text = "not json";
    const cache = new TokenizerResourceCache({ directory: path, fetchText: async () => text });
    await expect(cache.read("https://example.com/config", "v1", "json")).rejects.toThrow("invalid JSON");
    expect((await readdir(path)).some(name => name.endsWith(".cache"))).toBe(false);
    text = "{}";
    const downloaded = await cache.read("https://example.com/config", "v1", "json");
    expect(downloaded.json).toEqual({});
    const cached = await cache.read("https://example.com/config", "v1", "json");
    expect(cached).toMatchObject({ source: "disk", json: {}, digest: downloaded.digest });
  });
  test("coalesces concurrent loads across cache instances and survives a fresh runtime", async () => {
    const path = await directory();
    let requests = 0;
    const options = { directory: path, fetchText: async () => { requests++; await Bun.sleep(40); return "vocabulary"; } };
    const a = new TokenizerResourceCache(options);
    const b = new TokenizerResourceCache(options);
    const result = await Promise.all([a.read("https://example.com/model", "v1"), a.read("https://example.com/model", "v1"), b.read("https://example.com/model", "v1")]);
    expect(requests).toBe(1);
    expect(result.map(r => r.text)).toEqual(["vocabulary", "vocabulary", "vocabulary"]);
    const restarted = new TokenizerResourceCache({ directory: path, fetchText: async () => { throw new Error("offline"); } });
    expect((await restarted.read("https://example.com/model", "v1")).source).toBe("disk");
  });

  test("recovers an orphan from an interrupted lock acquisition on the first request", async () => {
    const dir = await directory();
    const url = "https://example.com/model";
    const key = tokenizerFingerprint(["tokenizer-resource-v1", url, "v1", {}, "text"]);
    await writeFile(join(dir, `${key}.cache.lock`), "");
    const cache = new TokenizerResourceCache({ directory: dir, leaseMs: 100, timeoutMs: 1_500, fetchText: async () => "vocabulary" });
    expect((await cache.read(url, "v1")).text).toBe("vocabulary");
    expect(await readdir(dir)).toEqual([`${key}.cache`]);
  });

  test("renews an active download lease while another runtime is waiting", async () => {
    const dir = await directory();
    let started!: () => void;
    const downloading = new Promise<void>(resolve => { started = resolve; });
    const cache = new TokenizerResourceCache({
      directory: dir, leaseMs: 300,
      async fetchText() {
        started();
        await Bun.sleep(800);
        return "vocabulary";
      },
    });
    const peer = new TokenizerResourceCache({
      directory: dir, leaseMs: 300,
      fetchText: async () => { throw new Error("peer should read the cache"); },
    });
    const pending = cache.read("https://example.com/model", "v1");
    await downloading;
    const [, result] = await Promise.all([pending, peer.read("https://example.com/model", "v1")]);
    expect(result.source).toBe("disk");
  });

  test("a displaced owner cannot overwrite the cache or remove the replacement lease", async () => {
    const dir = await directory();
    const url = "https://example.com/model";
    const key = tokenizerFingerprint(["tokenizer-resource-v1", url, "v1", {}, "text"]);
    const lock = join(dir, `${key}.cache.lock`);
    let started!: () => void;
    let finish!: (text: string) => void;
    const downloading = new Promise<void>(resolve => { started = resolve; });
    const cache = new TokenizerResourceCache({
      directory: dir,
      fetchText: () => new Promise(resolve => { finish = resolve; started(); }),
    });
    const pending = cache.read(url, "v1");
    await downloading;
    await unlink(lock);
    await writeFile(lock, "other-worker:replacement");
    finish("older-vocabulary");
    expect((await pending).text).toBe("older-vocabulary");
    expect(await readFile(lock, "utf8")).toBe("other-worker:replacement");
    expect(await readdir(dir)).toEqual([`${key}.cache.lock`]);
  });

  test("idle deadlines recover stalled downloads while moving downloads keep their total budget", async () => {
    const dir = await directory();
    const cache = new TokenizerResourceCache({
      directory: dir, idleMs: 160, timeoutMs: 1_500,
      async fetchText(url, _headers, _signal, onProgress) {
        if (url.endsWith("/stalled")) return new Promise<string>(() => {});
        for (let i = 0; i < 6; i++) {
          await Bun.sleep(50);
          onProgress();
        }
        return "vocabulary";
      },
    });
    await expect(cache.read("https://example.com/stalled", "v1")).rejects.toThrow("stalled");
    expect((await cache.read("https://example.com/moving", "v1")).text).toBe("vocabulary");
    expect((await readdir(dir)).some(name => name.endsWith(".lock"))).toBe(false);
  });

  test("a waiter has one budget for lock contention and its own download", async () => {
    const dir = await directory();
    const url = "https://example.com/model";
    const key = tokenizerFingerprint(["tokenizer-resource-v1", url, "v1", {}, "text"]);
    await writeFile(join(dir, `${key}.cache.lock`), "abandoned");
    let triedDownload = false;
    const cache = new TokenizerResourceCache({
      directory: dir, leaseMs: 300, timeoutMs: 600,
      async fetchText() {
        triedDownload = true;
        await Bun.sleep(480);
        return "too late to fit after the lock wait";
      },
    });
    await expect(cache.read(url, "v1")).rejects.toThrow("download timed out");
    expect(triedDownload).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });

  test("config and auth changes isolate resources, and fingerprints ignore object key order", async () => {
    expect(tokenizerFingerprint({ type: "hf", config: { a: 1, b: 2 } })).toBe(tokenizerFingerprint({ config: { b: 2, a: 1 }, type: "hf" }));
    let auth = "first";
    let requests = 0;
    const cache = new TokenizerResourceCache({ directory: await directory(), headers: async () => ({ authorization: auth }), fetchText: async () => String(++requests) });
    expect((await cache.read("https://example.com/model", "v1")).text).toBe("1");
    expect((await cache.read("https://example.com/model", "v2")).text).toBe("2");
    auth = "second";
    expect((await cache.read("https://example.com/model", "v2")).text).toBe("3");
    expect((await cache.read("https://example.com/model", "v2")).source).toBe("disk");
    expect(requests).toBe(3);
  });

  test("expired or truncated cache files are fetched again", async () => {
    const path = await directory();
    let requests = 0;
    const options = { directory: path, fetchText: async () => String(++requests) };
    const expired = new TokenizerResourceCache({ ...options, ttlMs: -1 });
    await expired.read("https://example.com/model", "v1");
    const cache = new TokenizerResourceCache(options);
    expect((await cache.read("https://example.com/model", "v1")).text).toBe("2");
    const filename = (await readdir(path)).find(name => name.endsWith(".cache"))!;
    await writeFile(join(path, filename), "truncated");
    expect((await cache.read("https://example.com/model", "v1")).text).toBe("3");
  });

  test("a hung fetch times out and releases its pending load and disk lock", async () => {
    const path = await directory();
    let signal: AbortSignal | undefined;
    let hangs = true;
    const cache = new TokenizerResourceCache({ directory: path, timeoutMs: 200, fetchText: async (_url, _headers, s) => {
      signal = s;
      return hangs ? new Promise<string>(() => {}) : "recovered";
    } });
    await expect(cache.read("https://example.com/model", "v1")).rejects.toThrow();
    expect(signal?.aborted).toBe(true);
    expect((await readdir(path)).some(name => name.endsWith(".lock"))).toBe(false);
    hangs = false;
    expect((await cache.read("https://example.com/model", "v1")).text).toBe("recovered");
    await expect(cache.read("file:///etc/passwd", "v1")).rejects.toThrow();
  });
});
