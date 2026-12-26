import { afterAll, beforeAll, expect, mock, test } from "bun:test";

/**
 * Contract the shell depends on: a row whose bytes cannot be produced is a 503
 * with `storage_unavailable` when the durable store is down, and a plain 404
 * when the store is fine. The two must not be confused — one is "retry later",
 * the other is "this picture is gone".
 */
const getImageAsync = mock(async () => ({ id: "abc", filename: "abc.png", userId: "u1" }));
const getImageFilePath = mock(async () => null);
const servicePath = new URL("../services/images.service.ts", import.meta.url).pathname;
mock.module(servicePath, () => ({ getImageAsync, getImageFilePath }));

const { imagesRoutes } = await import("./images.routes");
const { createMediaStorage, setMediaStorage } = await import("../storage/media-storage");

const broken = createMediaStorage({
  driver: "s3",
  s3: {
    bucket: "lumiverse",
    endpoint: "127.0.0.1:9",
    region: "us-east-1",
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "unused" },
    pathStyle: true,
    protocol: "http:",
  },
});

beforeAll(() => {
  setMediaStorage(broken);
});

afterAll(() => {
  setMediaStorage(createMediaStorage({ driver: "local" }));
});

test("an unreachable durable store answers 503 storage_unavailable, not 404", async () => {
  const response = await imagesRoutes.request("/abc");
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("30");
  const body = await response.json() as { code?: string };
  expect(body.code).toBe("storage_unavailable");
});

test("a missing file on a healthy store is still a plain 404", async () => {
  setMediaStorage(createMediaStorage({ driver: "local" }));
  const response = await imagesRoutes.request("/abc");
  expect(response.status).toBe(404);
  const body = await response.json() as { code?: string };
  expect(body.code).toBeUndefined();
});
