import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { Hono } from "hono";
import { closeDatabase, initDatabase } from "../db/connection";
import { env } from "../env";
import { extractCardFromCharx } from "../services/character-card.service";
import { embedPngTextChunk } from "../services/character-export.service";
import { addToGallery, renameGalleryReference } from "../services/character-gallery.service";
import { createCharacter, getCharacter, setCharacterImage, updateCharacter } from "../services/characters.service";
import { applyCharxModulesAndAssets } from "../services/charx-import.service";
import { putExpressionConfig, putExpressionGroups } from "../services/expressions.service";
import { getImageFilePath, uploadImages, waitForDeferredImageProcessing } from "../services/images.service";
import { animatedPng, animatedWebp } from "../utils/animated-image.test-fixtures";
import sharp from "../utils/sharp-config";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { charactersRoutes } from "./characters.routes";

const owner = "charx-export-owner";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm4sAAAAASUVORK5CYII=", "base64");
const priorDataDir = env.dataDir;
const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", c.req.header("x-test-user") || owner); await next(); });
app.route("/characters", charactersRoutes);

beforeEach(async () => {
  env.dataDir = fs.mkdtempSync(join(tmpdir(), "lumiverse-charx-export-"));
  const db = initDatabase(":memory:");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run(owner, "Owner", "charx-export@example.test");
});

afterEach(async () => {
  await waitForDeferredImageProcessing();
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

test("export chooses the smaller image format and reimports the resulting asset paths", async () => {
  const character = createCharacter(owner, { name: "Animated pack", first_mes: "![Scene](gallery://scene)" });
  const sourceAvatar = embedPngTextChunk(animatedPng(), "notes", "x".repeat(512));
  const uploadedAvatar = embedPngTextChunk(sourceAvatar, "ccv3", "stale card");
  const sprite = await sharp({ create: { width: 1024, height: 768, channels: 4, background: { r: 140, g: 40, b: 90, alpha: 0.5 } } }).png().toBuffer();
  const tiny = await sharp(Buffer.from(Array.from({ length: 36 }, (_, i) => (i * i * 71 + i * 3) % 256)), {
    raw: { width: 3, height: 3, channels: 4 },
  }).png().toBuffer();
  const layer = await animatedWebp();
  const [avatarImage, spriteImage, tinyImage, layerImage] = await uploadImages(owner, [
    { data: uploadedAvatar, filename: "primary.apng", mime_type: "image/apng" },
    { data: sprite, filename: "sprite.png", mime_type: "image/png" },
    { data: tiny, filename: "tiny.png", mime_type: "image/png" },
    { data: layer, filename: "layer.webp", mime_type: "image/webp" },
  ], { deferProcessing: false });
  setCharacterImage(owner, character.id, avatarImage!.id!);
  const galleryItem = addToGallery(owner, character.id, spriteImage!.id!);
  renameGalleryReference(owner, character.id, galleryItem.id, "scene");
  updateCharacter(owner, character.id, {
    extensions: {
      ...getCharacter(owner, character.id)!.extensions,
      greeting_backgrounds: { 0: spriteImage!.id! },
      alternate_avatars: [{ id: "night", label: "Night", image_id: spriteImage!.id! }],
      avatar_bindings: { night: { greeting_index: 0 } },
      landing_perspective_layers: [{ id: "depth", image_id: layerImage!.id!, intensity: 0.75 }],
    },
  });
  putExpressionConfig(owner, character.id, {
    enabled: true, defaultExpression: "happy", mappings: { happy: spriteImage!.id!, tiny: tinyImage!.id! },
  });
  putExpressionGroups(owner, character.id, { Friend: { neutral: spriteImage!.id! } });

  const url = `/characters/${character.id}/export?format=charx`;
  expect((await app.request(`${url}&images=invalid`)).status).toBe(400);
  const trackedUrl = `${url}&images=webp&export_id=compressed`;
  const statusUrl = `/characters/${character.id}/export-status/compressed`;
  const head = await app.request(trackedUrl, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.body).toBeNull();
  expect(await (await app.request(statusUrl)).json()).toBeNull();

  const original = await app.request(`${url}&images=original`);
  expect(original.status).toBe(200);
  const originalBytes = await original.arrayBuffer();
  const originalEntries = unzipSync(new Uint8Array(originalBytes));
  expect(originalEntries["assets/icon/image/main.apng"]).toEqual(new Uint8Array(sourceAvatar));
  expect(originalEntries["assets/other/image/gallery_scene.png"]).toEqual(new Uint8Array(sprite));
  await using originalCard = await extractCardFromCharx(new File([originalBytes], "original.charx"));
  expect(originalCard.avatarFile?.type).toBe("image/apng");

  const compressed = await app.request(trackedUrl);
  expect(compressed.status).toBe(200);
  const compressedBytes = await compressed.arrayBuffer();
  const status = await app.request(statusUrl);
  expect(status.headers.get("Cache-Control")).toBe("no-store");
  expect(await status.json()).toEqual({ phase: "complete", bytes: compressedBytes.byteLength });
  expect(await (await app.request(statusUrl, { headers: { "x-test-user": "another-user" } })).json()).toBeNull();
  expect(await (await app.request("/characters/another-card/export-status/compressed")).json()).toBeNull();
  expect(compressedBytes.byteLength).toBeLessThan(originalBytes.byteLength);
  const entries = unzipSync(new Uint8Array(compressedBytes));
  const card = JSON.parse(new TextDecoder().decode(entries["card.json"]));
  const modules = JSON.parse(new TextDecoder().decode(entries["lumiverse_modules.json"]));
  expect(card.data.assets).toEqual([{ type: "icon", name: "main", uri: "embeded://assets/icon/image/main.webp", ext: "webp" }]);
  expect(await sharp(entries["assets/icon/image/main.webp"]).metadata()).toMatchObject({
    format: "webp", width: 16, height: 16, pages: 2, loop: 3, delay: [100, 250],
  });
  const happy = modules.expressions.mappings.happy;
  expect(happy).toEndWith(".webp");
  expect(await sharp(entries[happy]).metadata()).toMatchObject({ format: "webp", width: 1024, height: 768, hasAlpha: true });
  const compressedPixels = await sharp(entries[happy]).raw().toBuffer();
  expect(compressedPixels[3]).toBe((await sharp(sprite).raw().toBuffer())[3]);
  expect(entries[modules.expressions.mappings.tiny]).toEqual(new Uint8Array(tiny));
  expect(modules.expressions.mappings.tiny).toEndWith(".png");
  expect(entries[modules.expression_groups.groups.Friend.neutral]).toEqual(entries[happy]);
  expect(entries[modules.alternate_avatars[0].path]).toEqual(entries[happy]);
  expect(entries["assets/other/image/gallery_scene.webp"]).toEqual(entries[happy]);
  expect(entries[modules.landing_perspective_layers[0].path]).toEqual(new Uint8Array(layer));

  await using extracted = await extractCardFromCharx(new File([compressedBytes], "compressed.charx"));
  const imported = createCharacter(owner, extracted.card);
  await applyCharxModulesAndAssets(owner, imported, extracted);
  const restored = getCharacter(owner, imported.id)!;
  expect(restored.first_mes).toBe("![Scene](gallery://scene)");
  expect(restored.extensions?.greeting_backgrounds[0]).toBe(restored.extensions?.risu_asset_map["gallery://scene"]);
  expect(restored.extensions?.avatar_bindings.night.greeting_index).toBe(0);
  const storedLayer = await getImageFilePath(owner, restored.extensions?.landing_perspective_layers[0].image_id);
  expect(new Uint8Array(await Bun.file(storedLayer!).arrayBuffer())).toEqual(new Uint8Array(layer));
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
  const unsubscribe = eventBus.on(EventType.CHARACTER_EXPORT_PROGRESS, ({ payload }) => {
    if (payload.exportId === "cancelled" && payload.phase === "failed") stopped.resolve();
  });
  try {
    const response = await app.request(`/characters/${character.id}/export?format=charx&export_id=cancelled`);
    const statusUrl = `/characters/${character.id}/export-status/cancelled`;
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    const source = await started.promise;
    await Bun.sleep(20);
    expect(source.bytesRead).toBeLessThan(bytes.length);
    expect(await (await app.request(statusUrl)).json()).toEqual({ phase: "compressing" });
    const closed = new Promise<void>(resolve => source.once("close", resolve));
    await reader.cancel();
    await Promise.all([closed, stopped.promise]);
    expect(source.closed).toBe(true);
    expect(await (await app.request(statusUrl)).json()).toMatchObject({ phase: "failed" });
  } finally {
    sourceSpy.mockRestore();
    unsubscribe();
  }
});
