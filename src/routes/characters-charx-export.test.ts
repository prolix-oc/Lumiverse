import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { Hono } from "hono";
import { closeDatabase, initDatabase } from "../db/connection";
import { env } from "../env";
import { embedPngTextChunk, exportAsCharx } from "../services/character-export.service";
import { createCharacter } from "../services/characters.service";
import { putExpressionConfig } from "../services/expressions.service";
import { uploadImages } from "../services/images.service";
import { charactersRoutes } from "./characters.routes";

const owner = "charx-export-owner";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm4sAAAAASUVORK5CYII=", "base64");
const priorDataDir = env.dataDir;
const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", owner); await next(); });
app.route("/characters", charactersRoutes);

beforeEach(async () => {
  env.dataDir = fs.mkdtempSync(join(tmpdir(), "lumiverse-charx-export-"));
  const db = initDatabase(":memory:");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run(owner, "Owner", "charx-export@example.test");
});

afterEach(() => {
  closeDatabase();
  fs.rmSync(env.dataDir, { recursive: true, force: true });
  env.dataDir = priorDataDir;
});

test("CHARX download stores sprite bytes, compresses JSON, and disambiguates filenames", async () => {
  const character = createCharacter(owner, { name: "Pack" });
  const otherPng = embedPngTextChunk(png, "label", "other sprite");
  const [left, right] = await uploadImages(owner, [
    { data: png, filename: "left.png", mime_type: "image/png" },
    { data: otherPng, filename: "right.png", mime_type: "image/png" },
  ], { deferProcessing: false });
  putExpressionConfig(owner, character.id, {
    enabled: true, defaultExpression: "joy/left", mappings: { "joy/left": left!.id!, "joy?left": right!.id! },
  });
  const url = `/characters/${character.id}/export?format=charx`;
  const head = await app.request(url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.body).toBeNull();
  expect(head.headers.get("Content-Disposition")).toBe('attachment; filename="Pack.charx"');

  const response = await app.request(url);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Disposition")).toBe(head.headers.get("Content-Disposition"));
  expect(response.headers.has("Content-Length")).toBe(false);
  const methods = new Map<string, number>();
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()), {
    filter(file) { methods.set(file.name, file.compression); return true; },
  });
  const modules = JSON.parse(new TextDecoder().decode(entries["lumiverse_modules.json"]));
  const mappings = modules.expressions.mappings;
  expect(methods.get("card.json")).toBe(8);
  expect(methods.get(mappings["joy/left"])).toBe(0);
  expect(methods.get(mappings["joy?left"])).toBe(0);
  expect(mappings["joy/left"]).not.toEqual(mappings["joy?left"]);
  expect(entries[mappings["joy/left"]]).toEqual(new Uint8Array(png));
  expect(entries[mappings["joy?left"]]).toEqual(new Uint8Array(otherPng));
});

test("a slow CHARX reader applies backpressure and cancelling closes its media source", async () => {
  const character = createCharacter(owner, { name: "Large sprite" });
  const bytes = embedPngTextChunk(png, "notes", "x".repeat(4 * 1024 * 1024));
  const [result] = await uploadImages(owner, [
    { data: bytes, filename: "large.png", mime_type: "image/png" },
  ], { deferProcessing: false });
  putExpressionConfig(owner, character.id, {
    enabled: true, defaultExpression: "sprite", mappings: { sprite: result!.id! },
  });
  const started = Promise.withResolvers<fs.ReadStream>();
  const openFile = fs.createReadStream;
  const sourceSpy = spyOn(fs, "createReadStream").mockImplementation((path, options) => {
    const source = openFile(path, options);
    if (typeof path === "string" && path.endsWith(result!.image!.filename)) started.resolve(source);
    return source;
  });
  const stopped = Promise.withResolvers<void>();
  try {
    const archive = await exportAsCharx(owner, character.id, {
      onProgress(progress) { if (progress.phase === "failed") stopped.resolve(); },
    });
    const reader = archive!.stream.getReader();
    expect((await reader.read()).done).toBe(false);
    const source = await started.promise;
    await Bun.sleep(20);
    expect(source.bytesRead).toBeLessThan(bytes.length);
    const closed = new Promise<void>(resolve => source.once("close", resolve));
    await reader.cancel();
    await Promise.all([closed, stopped.promise]);
    expect(source.closed).toBe(true);
  } finally {
    sourceSpy.mockRestore();
  }
});
