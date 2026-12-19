import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { closeDatabase, initDatabase } from "../db/connection";
import type { PackWithItems } from "../types/pack";
import { packsRoutes } from "./packs.routes";

const owner = "pack-owner";
const otherUser = "other-user";
const baseline = await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text();
const app = new Hono();
app.use("*", async (c, next) => {
  c.set("userId", c.req.header("x-test-user") ?? owner);
  await next();
});
app.route("/packs", packsRoutes);

beforeEach(() => {
  const db = initDatabase(":memory:");
  db.run(baseline);
  const addUser = db.query('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)');
  for (const id of [owner, otherUser]) addUser.run(id, id, `${id}@example.test`);
});
afterEach(closeDatabase);

const packFile = {
  packName: "Example pack",
  packAuthor: "Original author",
  sourceUrl: "https://example.test/pack.json",
  lumiaItems: [{ lumiaName: "Aster", lumiaDefinition: "A careful observer" }],
  loomItems: [{ loomName: "Quiet", loomContent: "Use a restrained style" }],
  loomTools: [{ toolName: "review", prompt: "Review the scene" }],
};

function write(path: string, method: "POST" | "PUT", body: unknown, userId = owner) {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json", "x-test-user": userId },
    body: JSON.stringify(body),
  });
}

test("Workshop imports are custom in the first response and on reload", async () => {
  const response = await write("/packs/import?is_custom=true", "POST", {
    pack: { ...packFile, is_custom: false },
  });
  expect(response.status).toBe(201);
  const pack = await response.json() as PackWithItems;
  expect(pack).toMatchObject({
    name: "Example pack",
    author: "Original author",
    is_custom: true,
    lumia_items: [{ definition: "A careful observer" }],
    loom_items: [{ content: "Use a restrained style" }],
    loom_tools: [{ prompt: "Review the scene" }],
  });
  expect(await (await app.request(`/packs/${pack.id}`)).json()).toEqual(pack);
});

test("unqualified imports stay downloaded even if the pack document requests custom status", async () => {
  const response = await write("/packs/import", "POST", { ...packFile, is_custom: true });
  expect(response.status).toBe(201);
  const pack = await response.json() as PackWithItems;
  expect(pack.is_custom).toBe(false);
  expect(await (await app.request(`/packs/${pack.id}`)).json()).toEqual(pack);
});

test("making a downloaded pack editable preserves its items, attribution, and owner", async () => {
  const response = await write("/packs/import", "POST", packFile);
  expect(response.status).toBe(201);
  const downloaded = await response.json() as PackWithItems;
  const path = `/packs/${downloaded.id}`;
  expect((await write(path, "PUT", { is_custom: true }, otherUser)).status).toBe(404);
  expect(await (await app.request(path)).json()).toEqual(downloaded);
  expect((await write(path, "PUT", { is_custom: true })).status).toBe(200);

  expect(await (await app.request(path)).json()).toEqual({
    ...downloaded,
    is_custom: true,
    updated_at: expect.any(Number),
  });
  const list = await (await app.request("/packs")).json();
  expect(list).toMatchObject({ total: 1, data: [{ id: downloaded.id, is_custom: true }] });
});
