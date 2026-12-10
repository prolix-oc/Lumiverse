import { afterEach, beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { closeDatabase, initDatabase } from "../db/connection";
import { createCharacter, getCharacter, updateCharacter } from "../services/characters.service";
import { expressionsRoutes } from "./expressions.routes";

const owner = "expressions-owner";
const app = new Hono();
app.use("*", async (c, next) => {
  c.set("userId", c.req.header("x-test-user") ?? owner);
  await next();
});
app.route("/characters/:characterId/expressions", expressionsRoutes);

beforeEach(async () => {
  const db = initDatabase(":memory:");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run(owner, "Owner", "owner@example.test");
});
afterEach(closeDatabase);

function write(path: string, method: "PUT" | "PATCH", body: unknown, userId = owner) {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json", "x-test-user": userId },
    body: JSON.stringify(body),
  });
}

test("a stale flat batch cannot erase edits and a current batch preserves other extensions", async () => {
  const character = createCharacter(owner, { name: "Aster" });
  const path = `/characters/${character.id}/expressions`;
  const expected = { enabled: true, useAsAvatar: true, defaultExpression: "", mappings: { happy: "one" } };
  const newer = { ...expected, mappings: { happy: "one", sad: "two" } };
  expect((await write(path, "PUT", newer)).status).toBe(200);
  const updated = { ...expected, mappings: {} };
  expect((await write(path, "PATCH", { expected, updated })).status).toBe(409);
  expect(await (await app.request(path)).json()).toEqual(newer);

  const extensions = getCharacter(owner, character.id)!.extensions;
  updateCharacter(owner, character.id, { extensions: { ...extensions, customMetadata: { keep: true } } });

  const latestUpdate = { ...newer, mappings: { sad: "two" } };
  expect((await write(path, "PATCH", { expected: newer, updated: latestUpdate }, "another-user")).status).toBe(404);
  expect((await write(path, "PATCH", { expected: newer, updated: latestUpdate })).status).toBe(200);
  expect(getCharacter(owner, character.id)?.extensions).toMatchObject({
    customMetadata: { keep: true },
    expressions: latestUpdate,
  });
});

test("a grouped batch compares the destination and saves both groups in one mutation", async () => {
  const character = createCharacter(owner, { name: "Aster and Robin" });
  const path = `/characters/${character.id}/expressions/groups`;
  const expected = { Aster: { happy: "one" }, Robin: { sad: "two" } };
  const newer = { ...expected, Robin: { sad: "two", happy: "three" } };
  expect((await write(path, "PUT", newer)).status).toBe(200);
  const updated = { Robin: { sad: "two", happy: "one" } };
  expect((await write(path, "PATCH", { expected, updated })).status).toBe(409);
  expect(await (await app.request(path)).json()).toEqual(newer);
  expect((await write(path, "PATCH", { expected: newer, updated })).status).toBe(200);
  expect(await (await app.request(path)).json()).toEqual(updated);
});
