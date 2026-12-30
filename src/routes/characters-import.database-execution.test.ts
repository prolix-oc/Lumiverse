import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { DatabaseExecutor, startDatabaseExecution, stopDatabaseExecution, type DatabaseExecutionOptions } from "../db/execution";
import type { DatabaseOperation } from "../db/execution-protocol";
import { env } from "../env";
import { charactersRoutes } from "./characters.routes";

const userId = "card-owner";
const originalDataDir = env.dataDir;
let directory: string;
const app = new Hono();
app.use("*", async (c, next) => {
  c.set("userId", userId);
  await next();
});
app.route("/", charactersRoutes);

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "lumiverse-character-import-db-"));
  env.dataDir = directory;
  const db = initDatabase(join(directory, "database.db"));
  db.exec(await Bun.file(join(import.meta.dir, "../db/baseline.sql")).text());
  db.query('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)')
    .run(userId, userId, "character-import@example.test");
  await startDatabaseExecution();
});

afterEach(async () => {
  await stopDatabaseExecution();
  closeDatabase();
  env.dataDir = originalDataDir;
  rmSync(directory, { recursive: true, force: true });
});

const cardJson = JSON.stringify({
  spec: "chara_card_v3",
  spec_version: "3.0",
  data: {
    name: "Imported card",
    character_book: { name: "Places", entries: [{ keys: ["port"], content: "A coastal town" }] },
  },
});

async function upload(file: File, path = "/import"): Promise<Response> {
  const form = new FormData();
  form.append("file", file);
  return app.request(path, { method: "POST", body: form });
}

test.each(["json", "charx"] as const)("commits and returns a complete %s import when the database worker does not acknowledge card operations", async (format) => {
  const archive = zipSync({
    "card.json": strToU8(cardJson),
    "lumiverse_modules.json": strToU8(JSON.stringify({ version: 1, avatar_bindings: { default: "main" } })),
  });
  const file = format === "charx"
    ? new File([archive], "places.charx", { type: "application/zip" })
    : new File([cardJson], "places.json", { type: "application/json" });

  // Use a real native query and deadline to reproduce a lost reply after the
  // create has already committed. Other worker requests still run normally.
  const execute = DatabaseExecutor.prototype.execute;
  const worker = spyOn(DatabaseExecutor.prototype, "execute").mockImplementation(function <T>(
    this: DatabaseExecutor, operation: DatabaseOperation, options?: DatabaseExecutionOptions,
  ): Promise<T> {
    if (operation.kind === "character-update" || (operation.kind === "read" && operation.statement.sql.includes("SELECT * FROM characters WHERE id = ? AND user_id = ?"))) {
      return execute.call(this, {
        kind: "read",
        statement: {
          sql: "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM nums WHERE n < 1000000000) SELECT sum(n) FROM nums",
          mode: "get",
        },
      }, { timeoutMs: 150 }) as Promise<T>;
    }
    return execute.call(this, operation, options) as Promise<T>;
  });
  try {
    const res = await upload(file);
    const result = await res.json();
    const db = getDb();
    expect(db.query("SELECT id, name FROM characters").all()).toEqual([{ id: expect.any(String), name: "Imported card" }]);
    expect({ status: res.status, ...result }).toMatchObject({
      status: 201,
      character: {
        name: "Imported card",
        extensions: {
          world_book_ids: [expect.any(String)],
          ...(format === "charx" ? { avatar_bindings: { default: "main" } } : {}),
        },
      },
    });
    expect(db.query("SELECT world_book_id, content FROM world_book_entries").all()).toEqual([
      { world_book_id: result.character.extensions.world_book_ids[0], content: "A coastal town" },
    ]);
  } finally {
    worker.mockRestore();
  }
});

test("the import preview transfers only match fields for large existing cards", async () => {
  const db = getDb();
  const insert = db.query("INSERT INTO characters (id, user_id, name, creator, extensions, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  insert.run("filename-match", userId, "Old name", "", JSON.stringify({
    _lumiverse_source_filename: " places.json ",
    custom: "x".repeat(2 * 1024 * 1024),
  }), 1);
  insert.run("name-match", userId, "Imported card", "", JSON.stringify({ _lumiverse_source_filename: 42 }), 2);

  const execute = DatabaseExecutor.prototype.execute;
  let matchPayloadBytes = 0;
  const worker = spyOn(DatabaseExecutor.prototype, "execute").mockImplementation(async function <T>(
    this: DatabaseExecutor, operation: DatabaseOperation, options?: DatabaseExecutionOptions,
  ): Promise<T> {
    const result = await execute.call(this, operation, options);
    if (operation.kind === "read" && operation.statement.sql.includes("FROM characters")) {
      matchPayloadBytes += Buffer.byteLength(JSON.stringify(result));
    }
    return result as T;
  });
  try {
    const res = await upload(new File([cardJson], "places.json"), "/preview-card-import");
    expect(res.status).toBe(200);
    expect((await res.json()).matches).toMatchObject([
      { id: "filename-match", matchReason: "source_filename" },
      { id: "name-match", matchReason: "name" },
    ]);
    expect(matchPayloadBytes).toBeGreaterThan(0);
    expect(matchPayloadBytes).toBeLessThan(1024);
  } finally {
    worker.mockRestore();
  }
});
