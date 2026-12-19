import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { env } from "../env";
import { exportChat } from "../services/chats.service";
import { createThemeAsset } from "../services/theme-assets.service";
import { createWorldBook, createEntry, exportWorldBook } from "../services/world-books.service";
import { decodeThemePackArchive } from "../utils/theme-pack";
import { chatsRoutes } from "./chats.routes";
import { themeAssetsRoutes } from "./theme-assets.routes";
import { userDataRoutes } from "./user-data.routes";
import { worldBooksRoutes } from "./world-books.routes";

const owner = "archive-owner";
const other = "archive-other";
const originalDataDir = env.dataDir;
const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", c.req.header("x-test-user") || owner); await next(); });
app.route("/api/v1/chats", chatsRoutes);
app.route("/api/v1/theme-assets", themeAssetsRoutes);
app.route("/api/v1/user-data", userDataRoutes);
app.route("/api/v1/world-books", worldBooksRoutes);

beforeEach(async () => {
  env.dataDir = mkdtempSync(join(tmpdir(), "lumiverse-streaming-exports-"));
  const db = initDatabase(":memory:");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  for (const id of [owner, other]) {
    db.query('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run(id, id, `${id}@example.test`);
  }
});

afterEach(() => {
  closeDatabase();
  rmSync(env.dataDir, { recursive: true, force: true });
  env.dataDir = originalDataDir;
});

function post(url: string, body: unknown) {
  return app.request(`/api/v1/${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

async function download(prepared: Response): Promise<Uint8Array<ArrayBuffer>> {
  expect(prepared.ok).toBe(true);
  const { archiveUrl, filename } = await prepared.json() as { archiveUrl: string; filename: string };
  const wrongUser = await app.request(archiveUrl, { headers: { "x-test-user": other } });
  expect(wrongUser.status).toBe(404);
  const head = await app.request(archiveUrl, { method: "HEAD" });
  expect(head.body).toBeNull();
  expect(head.headers.get("Content-Disposition")).toContain(filename);
  const response = await app.request(archiveUrl);
  expect(response.status).toBe(200);
  expect(response.headers.has("Content-Length")).toBe(false);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect((await app.request(archiveUrl)).status).toBe(404);
  return bytes;
}

test("bulk chats keep single-chat JSON and omit inaccessible chats", async () => {
  const db = getDb();
  db.query("INSERT INTO chats (id, user_id, name) VALUES ('chat', ?, 'Chat'), ('empty', ?, 'Empty'), ('private', ?, 'Private')")
    .run(owner, owner, other);
  db.query("INSERT INTO messages (id, chat_id, index_in_chat, content, is_user) VALUES ('one', 'chat', 1, ?, 1), ('two', 'chat', 2, ?, 0)")
    .run("A message — 🌙", "A reply\nwith a newline");
  const prepared = await post("chats/bulk-export/prepare", {
    name: "Archive chats", chats: [{ id: "chat", name: "chat-one" }, { id: "empty", name: "empty-two" }, { id: "private", name: "private" }],
  });
  expect((await prepared.clone().json()).count).toBe(2);
  const files = unzipSync(await download(prepared));
  expect(Object.keys(files)).toEqual(["chat-one.json", "empty-two.json"]);
  expect(strFromU8(files["chat-one.json"])).toBe(JSON.stringify(exportChat(owner, "chat"), null, 2));
  expect(strFromU8(files["empty-two.json"])).toBe(JSON.stringify(exportChat(owner, "empty"), null, 2));
});

test.each(["lumiverse", "character_book", "sillytavern"] as const)("keeps %s world-book files on both download endpoints", async (format) => {
  const book = createWorldBook(owner, { name: "Archive lore" });
  createEntry(owner, book.id, { content: "An entry", key: ["archive"] });
  const selection = { ids: [book.id, book.id], format };
  const viaGet = unzipSync(await download(await post("world-books/bulk-export/prepare", selection)));
  const direct = await post("world-books/bulk-export", selection);
  const expected = exportWorldBook(owner, book.id, format);
  for (const files of [viaGet, unzipSync(new Uint8Array(await direct.arrayBuffer()))]) {
    expect(Object.keys(files)).toEqual(["Archive lore.json"]);
    const bookJson = JSON.parse(strFromU8(files["Archive lore.json"]));
    expect(bookJson).toEqual(format === "lumiverse" ? { ...expected, exported_at: expect.any(Number) } : expected);
  }
});

test("theme download packs authorized asset bytes and the current draft with the canonical manifest", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
  await createThemeAsset(owner, { bundleId: "draft", file: new File([svg], "pixel.svg", { type: "image/svg+xml" }) });
  await createThemeAsset(other, { bundleId: "draft", file: new File([svg], "private.svg", { type: "image/svg+xml" }) });
  const prepared = await post("theme-assets/export/prepare", {
    format: 2, bundleId: "draft", name: "Fresh draft", createdAt: 1, theme: null,
    globalCSS: "body { color: red; }", globalCSSEnabled: false, components: {}, assets: [],
  });
  const bytes = await download(prepared);
  const files = unzipSync(bytes);
  expect(Object.keys(files)).toEqual(["assets/001-pixel.svg", "theme.json"]);
  expect(strFromU8(files["assets/001-pixel.svg"])).toBe(svg);
  expect(decodeThemePackArchive(bytes)).toMatchObject({ pack: {
    name: "Fresh draft", globalCSSEnabled: false, globalCSS: "body { color: red; }",
    assets: [{ originalFilename: "pixel.svg", mimeType: "image/svg+xml" }],
  } });
});

test("backup downloads preserve the portable extension at the HTTP boundary", async () => {
  const url = "/api/v1/user-data/export?includeVectors=0";
  const head = await app.request(url, { method: "HEAD" });
  expect(head.body).toBeNull();
  expect(head.headers.get("Content-Disposition")).toEndWith('.lvbak"');
  expect(head.headers.get("Content-Type")).toBe("application/octet-stream");
  const response = await app.request(url);
  expect(response.headers.get("Content-Disposition")).toEndWith('.lvbak"');
  expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(unzipSync(new Uint8Array(await response.arrayBuffer()))["manifest.json"]).toBeDefined();
});
