import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { INLINE_TOOL_ROUND_LIMIT_SETTING, MAX_ACCOUNT_INLINE_TOOL_ROUNDS } from "../shared/inline-tool-rounds";
import { getSetting, MAX_SAVED_THEMES_VALUE_BYTES, putMany, putSetting } from "./settings.service";

function initSettingsDb(): void {
  closeDatabase();
  initDatabase(":memory:");
  const db = getDb();
  db.run(`CREATE TABLE settings (
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    user_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key, user_id)
  )`);
  db.run(`CREATE TABLE world_books (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE world_book_entries (
    id TEXT PRIMARY KEY,
    world_book_id TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    vectorized INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    vector_index_status TEXT,
    vector_indexed_at INTEGER,
    vector_index_error TEXT
  )`);
}

function insertBook(id: string, userId = "u1"): void {
  getDb().run("INSERT INTO world_books (id, user_id) VALUES (?, ?)", [id, userId]);
}

function insertEntry(o: {
  id: string;
  world_book_id: string;
  content: string;
  vectorized: number;
  disabled: number;
  vector_index_status: string | null;
  vector_indexed_at: number | null;
  vector_index_error: string | null;
}): void {
  getDb().run(
    `INSERT INTO world_book_entries
     (id, world_book_id, content, vectorized, disabled, vector_index_status, vector_indexed_at, vector_index_error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      o.id,
      o.world_book_id,
      o.content,
      o.vectorized,
      o.disabled,
      o.vector_index_status,
      o.vector_indexed_at,
      o.vector_index_error,
    ],
  );
}

beforeEach(initSettingsDb);
afterEach(() => closeDatabase());

test("validates account tool-round limits and accepts null to restore the server default", () => {
  const key = INLINE_TOOL_ROUND_LIMIT_SETTING;
  expect(putSetting("u1", key, 6).value).toBe(6);
  for (const value of [0, 1.5, "6", MAX_ACCOUNT_INLINE_TOOL_ROUNDS + 1]) {
    expect(() => putSetting("u1", key, value)).toThrow("Max tool rounds must be a whole number");
    expect(getSetting("u1", key)?.value).toBe(6);
  }
  expect(putSetting("u1", key, null).value).toBeNull();
});

describe("settings.service world-book vector tracking", () => {
  test("allows saved theme packs to exceed the generic 2 MB settings cap", () => {
    const embeddedAsset = "a".repeat(3 * 1024 * 1024);

    expect(() => putSetting("u1", "savedThemes", [{
      kind: "pack",
      pack: { assets: [{ dataBase64: embeddedAsset }] },
    }])).not.toThrow();

    const row = getDb().query(
      "SELECT length(value) AS size FROM settings WHERE key = ? AND user_id = ?",
    ).get("savedThemes", "u1") as { size: number };
    expect(row.size).toBeGreaterThan(2 * 1024 * 1024);
    expect(row.size).toBeLessThan(MAX_SAVED_THEMES_VALUE_BYTES);
  });

  test("changing worldBookVectorSettings resets indexed entries back to trackable pending/not_enabled states", () => {
    insertBook("b1");
    insertEntry({
      id: "eligible",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: "old",
    });
    insertEntry({
      id: "disabled",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 1,
      vector_index_status: "indexed",
      vector_indexed_at: 456,
      vector_index_error: "old",
    });
    insertEntry({
      id: "plain",
      world_book_id: "b1",
      content: "",
      vectorized: 0,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 789,
      vector_index_error: "old",
    });

    putSetting("u1", "worldBookVectorSettings", { presetMode: "deep", chunkTargetTokens: 720 });

    const rows = getDb().query(
      "SELECT id, vector_index_status, vector_indexed_at, vector_index_error FROM world_book_entries ORDER BY id ASC",
    ).all() as Array<{
      id: string;
      vector_index_status: string | null;
      vector_indexed_at: number | null;
      vector_index_error: string | null;
    }>;

    expect(rows).toEqual([
      { id: "disabled", vector_index_status: "not_enabled", vector_indexed_at: null, vector_index_error: null },
      { id: "eligible", vector_index_status: "pending", vector_indexed_at: null, vector_index_error: null },
      { id: "plain", vector_index_status: "not_enabled", vector_indexed_at: null, vector_index_error: null },
    ]);
  });

  test("rewriting the same worldBookVectorSettings payload does not re-stale entries again", () => {
    insertBook("b1");
    insertEntry({
      id: "eligible",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: null,
    });

    putSetting("u1", "worldBookVectorSettings", { presetMode: "deep", chunkTargetTokens: 720 });
    getDb().run(
      "UPDATE world_book_entries SET vector_index_status = 'indexed', vector_indexed_at = 999, vector_index_error = 'kept' WHERE id = 'eligible'",
    );

    putSetting("u1", "worldBookVectorSettings", { presetMode: "deep", chunkTargetTokens: 720 });

    const row = getDb().query(
      "SELECT vector_index_status, vector_indexed_at, vector_index_error FROM world_book_entries WHERE id = 'eligible'",
    ).get() as {
      vector_index_status: string | null;
      vector_indexed_at: number | null;
      vector_index_error: string | null;
    };

    expect(row).toEqual({
      vector_index_status: "indexed",
      vector_indexed_at: 999,
      vector_index_error: "kept",
    });
  });

  test("changing only the world-book retrieval count keeps indexed entries ready", () => {
    insertBook("b1");
    insertEntry({
      id: "eligible",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: null,
    });

    putSetting("u1", "worldBookVectorSettings", {
      presetMode: "custom",
      chunkTargetTokens: 420,
      chunkMaxTokens: 700,
      chunkOverlapTokens: 80,
      retrievalTopK: 12,
      maxChunksPerEntry: 8,
    });

    const row = getDb().query(
      "SELECT vector_index_status, vector_indexed_at, vector_index_error FROM world_book_entries WHERE id = 'eligible'",
    ).get();
    expect(row).toEqual({
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: null,
    });
  });

  test("bulk put also resets world-book vector states when the settings payload changes", () => {
    insertBook("b1");
    insertEntry({
      id: "eligible",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: null,
    });

    putMany("u1", {
      worldBookVectorSettings: { presetMode: "lean", chunkTargetTokens: 220 },
      other: { ok: true },
    });

    const row = getDb().query(
      "SELECT vector_index_status, vector_indexed_at, vector_index_error FROM world_book_entries WHERE id = 'eligible'",
    ).get() as {
      vector_index_status: string | null;
      vector_indexed_at: number | null;
      vector_index_error: string | null;
    };

    expect(row).toEqual({
      vector_index_status: "pending",
      vector_indexed_at: null,
      vector_index_error: null,
    });
  });

  test("bulk put does not reset world-book vector states for a retrieval-only change", () => {
    insertBook("b1");
    insertEntry({
      id: "eligible",
      world_book_id: "b1",
      content: "Lore text",
      vectorized: 1,
      disabled: 0,
      vector_index_status: "indexed",
      vector_indexed_at: 123,
      vector_index_error: null,
    });
    putSetting("u1", "worldBookVectorSettings", {
      presetMode: "custom",
      chunkTargetTokens: 420,
      chunkMaxTokens: 700,
      chunkOverlapTokens: 80,
      retrievalTopK: 6,
      maxChunksPerEntry: 8,
    });
    getDb().run(
      "UPDATE world_book_entries SET vector_index_status = 'indexed', vector_indexed_at = 999 WHERE id = 'eligible'",
    );

    putMany("u1", {
      worldBookVectorSettings: {
        presetMode: "custom",
        chunkTargetTokens: 420,
        chunkMaxTokens: 700,
        chunkOverlapTokens: 80,
        retrievalTopK: 12,
        maxChunksPerEntry: 8,
      },
      other: { ok: true },
    });

    const row = getDb().query(
      "SELECT vector_index_status, vector_indexed_at FROM world_book_entries WHERE id = 'eligible'",
    ).get();
    expect(row).toEqual({ vector_index_status: "indexed", vector_indexed_at: 999 });
  });
});
