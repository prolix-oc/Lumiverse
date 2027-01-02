import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMediaStorage, mediaKey, removeLocalFile } from "./media-storage";

const credentials = { accessKeyId: "test-key-id", secretAccessKey: "test-secret" };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "media-storage-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function s3Storage(overrides: Partial<Parameters<typeof createMediaStorage>[0]["s3"]> = {}) {
  return createMediaStorage({
    driver: "s3",
    s3: {
      bucket: "bucket",
      endpoint: "s3.example.com",
      region: "us-east-005",
      prefix: "images",
      credentials,
      ...overrides,
    },
  });
}

describe("local driver", () => {
  test("treats disk as the durable copy", async () => {
    const storage = createMediaStorage({ driver: "local" });
    const file = join(dir, "a.webp");
    await Bun.write(file, new Uint8Array([1, 2, 3]));

    expect(storage.kind).toBe("local");
    expect(storage.durable).toBe(false);
    expect(await storage.materialize("a.webp", file)).toBe(true);
    expect(await storage.materialize("missing.webp", join(dir, "missing.webp"))).toBe(false);

    const health = await storage.health();
    expect(health.ok).toBe(true);
    expect(health.durable).toBe(false);
  });
});

describe("s3 driver", () => {
  let calls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    calls = [];
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function stubFetch(handler: (call: { method: string; url: string }) => Response | Promise<Response>) {
    globalThis.fetch = (async (input: any, init: any) => {
      const url = typeof input === "string" ? input : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(init?.headers ?? {})) headers[key.toLowerCase()] = String(value);
      calls.push({ method, url, headers });
      return handler({ method, url });
    }) as typeof fetch;
  }

  test("persists a local file as a signed PUT under the prefix", async () => {
    stubFetch(() => new Response("", { status: 200 }));
    const storage = s3Storage();
    const file = join(dir, "picture.webp");
    await Bun.write(file, new Uint8Array([9, 9, 9]));

    await storage.persist(mediaKey("picture.webp"), file);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe("https://s3.example.com/bucket/images/picture.webp");
    expect(calls[0].headers.authorization).toContain("AWS4-HMAC-SHA256");
    expect(calls[0].headers["content-type"]).toBe("image/webp");

    const health = await storage.health();
    expect(health.persisted).toBe(1);
    expect(health.lastWriteAt).not.toBeNull();
  });

  test("materialises a missing file from the bucket", async () => {
    stubFetch(() => new Response(new Uint8Array([7, 7, 7, 7]), { status: 200 }));
    const storage = s3Storage();
    const target = join(dir, "cache", "picture.webp");

    expect(await storage.materialize("picture.webp", target)).toBe(true);
    expect(existsSync(target)).toBe(true);
    expect([...readFileSync(target)]).toEqual([7, 7, 7, 7]);
    expect((await storage.health()).materialised).toBe(1);
  });

  test("reports a genuinely missing object without marking storage unhealthy", async () => {
    stubFetch(() => new Response("", { status: 404 }));
    const storage = s3Storage();
    const target = join(dir, "missing.webp");

    expect(await storage.materialize("missing.webp", target)).toBe(false);
    expect(existsSync(target)).toBe(false);
    const health = await storage.health();
    expect(health.ok).toBe(true);
  });

  test("a bucket-scoped provider's 403 for a missing key is absence, not an outage", async () => {
    // Backblaze answers 403 AccessDenied for a key the bucket-scoped credential
    // cannot see; the object is simply not there. The LIST probe still succeeds,
    // so storage stays healthy and nothing shows up as an outage.
    stubFetch(({ url }) => url.includes("list-type=2")
      ? new Response("<ListBucketResult/>", { status: 200 })
      : new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }));
    const storage = s3Storage();
    const target = join(dir, "gone.webp");

    expect(await storage.materialize("gone.webp", target)).toBe(false);
    expect(existsSync(target)).toBe(false);

    const health = await storage.health();
    expect(health.ok).toBe(true);
    expect(health.lastError).toBeNull();
  });

  test("deleting a key the provider reports as absent is not a failure", async () => {
    stubFetch(() => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }));
    const storage = s3Storage();
    await expect(storage.remove("gone.webp")).resolves.toBeUndefined();
  });

  test("an unreachable store yields materialize=false and unhealthy status", async () => {
    stubFetch(() => new Response("denied", { status: 403 }));
    const storage = s3Storage();

    expect(await storage.materialize("k.webp", join(dir, "k.webp"))).toBe(false);
    const health = await storage.health();
    expect(health.ok).toBe(false);
    expect(health.lastError).toContain("403");
  });

  test("health probes with a LIST that works for bucket-scoped keys", async () => {
    stubFetch(() => new Response("<ListBucketResult/>", { status: 200 }));
    const storage = s3Storage();

    const health = await storage.health();
    expect(health.ok).toBe(true);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toContain("list-type=2");
    expect(calls[0].url).toContain("prefix=images%2F");
  });

  test("reuses a recent verdict instead of re-probing on every call", async () => {
    stubFetch(() => new Response("<ListBucketResult/>", { status: 200 }));
    const storage = s3Storage();

    await storage.health();
    await storage.health();
    await storage.health();
    expect(calls).toHaveLength(1);
  });

  test("remove tolerates an already-deleted object", async () => {
    stubFetch(() => new Response("", { status: 404 }));
    const storage = s3Storage();
    await storage.remove("gone.webp");
    expect(calls[0].method).toBe("DELETE");
    expect((await storage.health()).ok).toBe(true);
  });

  test("refuses to construct without credentials", () => {
    expect(() => createMediaStorage({ driver: "s3", s3: { bucket: "b", endpoint: "e" } })).toThrow(/MEDIA_STORAGE=s3/);
  });
});

describe("helpers", () => {
  test("mediaKey strips a leading directory separator", () => {
    expect(mediaKey("/images/a.webp")).toBe("images/a.webp");
    expect(mediaKey("a.webp")).toBe("a.webp");
  });

  test("removeLocalFile ignores a file that is already gone", () => {
    expect(() => removeLocalFile(join(dir, "nope.webp"))).not.toThrow();
  });
});
