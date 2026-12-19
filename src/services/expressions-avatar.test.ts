import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { zipSync } from "fflate";
import sharp from "sharp";
import { env } from "../env";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { expressionsRoutes } from "../routes/expressions.routes";
import { getCharacter } from "./characters.service";
import * as images from "./images.service";
import * as expressions from "./expressions.service";
import { applyCharxModulesAndAssets } from "./charx-import.service";
import { MAX_EXPRESSION_ZIP_BYTES } from "./expression-zip.service";
import type { CharxResult } from "./character-card.service";

const userId = "expression-avatar-user";
const characterId = "expression-avatar-character";
const legacy = { enabled: true, defaultExpression: "neutral", mappings: { neutral: "neutral-image" } };
const png = new File([Uint8Array.from([1, 2, 3])], "happy.png", { type: "image/png" });
const pngBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "black" } }).png().toBuffer();
const dataDir = mkdtempSync(join(tmpdir(), "lumiverse-expression-test-"));
const priorDataDir = env.dataDir;
const expressionPath = `/${characterId}/expressions`;
const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", userId); await next(); });
app.route("/:characterId/expressions", expressionsRoutes);

beforeEach(async () => {
  env.dataDir = dataDir;
  closeDatabase();
  const db = initDatabase(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query("INSERT INTO characters (id, user_id, name, extensions, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)")
    .run(characterId, userId, "Character", JSON.stringify({ expressions: legacy, unrelated: "keep" }));
  let imageIndex = 0;
  const storeImage = (filename: string) => {
    const id = `uploaded-${++imageIndex}`;
    db.query("INSERT INTO images (id, user_id, filename, original_filename, mime_type) VALUES (?, ?, ?, ?, 'image/png')")
      .run(id, userId, filename, filename);
    return images.getImage(userId, id)!;
  };
  // Exercise real expression persistence without writing images or starting processing jobs.
  spyOn(images, "uploadImage").mockImplementation(async (_userId, file) => storeImage(file.name));
  spyOn(images, "uploadImages").mockImplementation(async (_userId, files) => files.map(file => {
    const image = storeImage(file.filename);
    return { id: image.id, image };
  }));
});

afterEach(() => { mock.restore(); closeDatabase(); env.dataDir = priorDataDir; });
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

function zipUpload(entries: Record<string, Uint8Array>, path = `${expressionPath}/upload-zip`) {
  const body = new FormData();
  body.set("file", new File([zipSync(entries)], "expressions.zip"));
  return app.request(path, { method: "POST", body });
}

function read() { return expressions.getExpressionConfig(userId, characterId)!; }
function optIn() { expressions.putExpressionConfig(userId, characterId, { ...legacy, useAsAvatar: true }); }

describe("persisted expression avatar preference", () => {
  test("GET normalizes legacy and missing expression config to false", async () => {
    const response = await app.request(`http://localhost/${characterId}/expressions`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...legacy, useAsAvatar: false });
    getDb().query("UPDATE characters SET extensions = '{}' WHERE id = ?").run(characterId);
    expect(read()).toEqual({ enabled: false, useAsAvatar: false, defaultExpression: "", mappings: {} });
  });

  test("PUT/read round-trip preserves true and supports explicit opt-out", async () => {
    for (const useAsAvatar of [true, false]) {
      const response = await app.request(`http://localhost/${characterId}/expressions`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...legacy, useAsAvatar }),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).useAsAvatar).toBe(useAsAvatar);
      expect(read().useAsAvatar).toBe(useAsAvatar);
      expect(getCharacter(userId, characterId)?.extensions.unrelated).toBe("keep");
    }
  });

  test("older clients updating config without the preference preserve the stored value", () => {
    optIn();
    expressions.putExpressionConfig(userId, characterId, { ...legacy, enabled: false });
    expect(read().useAsAvatar).toBe(true);
    expect(read().enabled).toBe(false);
  });

  test("ZIP, gallery, removal, direct assets and remote batches retain opt-in", async () => {
    optIn();
    const operations = [
      async () => expect((await zipUpload({ "happy.png": pngBytes })).status).toBe(201),
      () => expressions.mapFromGallery(userId, characterId, { sad: "gallery-image" }),
      () => expressions.removeExpression(userId, characterId, "neutral"),
      () => expressions.importFromAssets(userId, characterId, [{ label: "surprised", file: png }]),
      () => expressions.importFromImageData(userId, characterId, [{ label: "remote", data: Uint8Array.from([1]), filename: "remote.png", mimeType: "image/png" }]),
    ];
    for (const operation of operations) {
      await operation();
      expect(read().useAsAvatar).toBe(true);
    }
    expect(Object.keys(read().mappings)).toEqual(["happy", "sad", "surprised", "remote"]);
  });

  test("flat/group conversion and group edits preserve the dormant preference", () => {
    optIn();
    expressions.convertToGroups(userId, characterId);
    expect(read()).toMatchObject({ enabled: false, useAsAvatar: true, mappings: {} });
    expressions.putExpressionGroups(userId, characterId, { Character: { happy: "group-happy" } });
    expect(read().useAsAvatar).toBe(true);
    expressions.convertToFlat(userId, characterId, "Character");
    expect(read()).toMatchObject({ enabled: true, useAsAvatar: true, mappings: { happy: "group-happy" } });
  });

  test("CharX module asset import preserves the local preference", async () => {
    optIn();
    const bundle: CharxResult = {
      card: { name: "Imported" }, avatarFile: null, galleryFiles: [], risuModule: null,
      expressionAssets: [], expressionGroupAnalysis: null, polyglotJpegAvatar: null,
      assetFiles: new Map([["assets/happy.png", png]]),
      lumiverseModules: { version: 1, expressions: { enabled: true, defaultExpression: "happy", mappings: { happy: "assets/happy.png" } } },
    };
    await applyCharxModulesAndAssets(userId, getCharacter(userId, characterId)!, bundle, { importWorldBooks: false });
    expect(read()).toMatchObject({ useAsAvatar: true, defaultExpression: "happy", mappings: { happy: "uploaded-1" } });
  });
});

describe("expression ZIP import", () => {
  test("imports nested images into the selected group and ignores Finder metadata", async () => {
    const group = "Noa 50%";
    expressions.putExpressionGroups(userId, characterId, { [group]: { neutral: "existing-image" } });
    const response = await zipUpload({
      "__MACOSX/._Happy.PNG": Uint8Array.of(0),
      "sprites/Happy.PNG": pngBytes,
    }, `${expressionPath}/groups/${encodeURIComponent(group)}/upload-zip`);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ [group]: { neutral: "existing-image", happy: "uploaded-1" } });
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });

  test("rejects an oversized request before reading the multipart body", async () => {
    const body = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) }, { highWaterMark: 0 });
    const response = await app.request(`${expressionPath}/upload-zip`, {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=unused",
        "content-length": String(MAX_EXPRESSION_ZIP_BYTES + 65_537),
      },
      body,
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Expression ZIP too large", maxBytes: MAX_EXPRESSION_ZIP_BYTES });
  });

  test("imports more than 1,024 images and ignores extra entries", async () => {
    spyOn(images, "uploadImages").mockRestore();
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 1025; i++) {
      entries[`sprites/sprite-${i}.png`] = pngBytes;
      entries[`notes/${i}.txt`] = Uint8Array.of(1);
    }
    const response = await zipUpload(entries);
    expect(response.status).toBe(201);
    const { mappings } = await response.json() as expressions.ExpressionConfig;
    expect(Object.keys(mappings)).toHaveLength(1026); // includes the existing neutral expression
    expect(getDb().query("SELECT count(*) AS count FROM images").get()).toEqual({ count: 1025 });
    const image = images.getImage(userId, mappings["sprite-1024"]!);
    expect(image).toMatchObject({ width: 2, height: 2, owner_character_id: characterId });
    expect(await Bun.file(join(dataDir, "images", image!.filename)).bytes()).toEqual(new Uint8Array(pngBytes));
    expect(getDb().query("SELECT count(*) AS count FROM image_processing_queue").get()).toEqual({ count: 0 });
    expect(await images.getImageFilePath(userId, image!.id, "sm")).toEndWith("_thumb_sm_v3.webp");
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });

  test("rejects a ZIP whose central directory exceeds 2 MiB", async () => {
    const path = "sidecar/".repeat(125);
    const response = await zipUpload(Object.fromEntries(
      Array.from({ length: 2100 }, (_, i) => [`${path}${i}.txt`, new Uint8Array()]),
    ));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "ZIP central directory is too large" });
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });

  test("cleans up promoted originals and leaves mappings intact when the batch insert fails", async () => {
    spyOn(images, "uploadImages").mockRestore();
    const imagesDir = join(dataDir, "images");
    mkdirSync(imagesDir, { recursive: true });
    const filesBefore = readdirSync(imagesDir).sort();
    getDb().run(`CREATE TRIGGER reject_image BEFORE INSERT ON images WHEN NEW.original_filename = 'sad.png'
      BEGIN SELECT RAISE(ABORT, 'test insert failure'); END`);
    const response = await zipUpload({ "happy.png": pngBytes, "sad.png": pngBytes });
    expect(response.status).toBe(500);
    expect(read()).toMatchObject(legacy);
    expect(getDb().query("SELECT count(*) AS count FROM images").get()).toEqual({ count: 0 });
    expect(readdirSync(imagesDir).sort()).toEqual(filesBefore);
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });

  test("rejects a second multipart file and removes the staged first file", async () => {
    const body = new FormData();
    const archive = new File([zipSync({ "happy.png": pngBytes })], "expressions.zip");
    body.append("file", archive);
    body.append("file", archive);
    const response = await app.request(`${expressionPath}/upload-zip`, { method: "POST", body });
    expect(response.status).toBe(400);
    expect(getDb().query("SELECT count(*) AS count FROM images").get()).toEqual({ count: 0 });
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });

  test("checks all selected images before saving any mappings or gallery images", async () => {
    const response = await zipUpload({ "happy.png": pngBytes, "invalid.png": Uint8Array.of(1) });
    expect(response.status).toBe(400);
    expect(read()).toMatchObject(legacy);
    expect(getDb().query("SELECT count(*) AS count FROM images").get()).toEqual({ count: 0 });
    expect(readdirSync(join(dataDir, "expression-imports"))).toEqual([]);
  });
});
