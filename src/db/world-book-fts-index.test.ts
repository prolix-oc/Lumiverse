import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { closeDatabase, getDb, initDatabase } from "./connection";
import { healCorruptDatabase } from "./maintenance";
import {
  hasDeferredWorldBookFts,
  hasPendingWorldBookFts,
  populateWorldBookFtsIndex,
} from "./world-book-fts-index";
import * as svc from "../services/world-books.service";

const USER_ID = "fts-test-user";

async function createBaselineDb(): Promise<Database> {
  closeDatabase();
  const db = initDatabase(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  db.run(await Bun.file(join(import.meta.dir, "baseline.sql")).text());
  db.run("PRAGMA foreign_keys = ON");
  db.query(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, username) VALUES (?, 'Test', 'fts@test.local', 1, 1, 1, 'ftstest')`).run(USER_ID);
  return db;
}

function drainAll(db: Database): number {
  let total = 0;
  for (let i = 0; i < 1000; i++) {
    const res = populateWorldBookFtsIndex(db, { maxRows: 100, budgetMs: 500 });
    total += res.processed;
    if (!res.pending) break;
  }
  return total;
}

function assertFtsIntegrity(db: Database): void {
  db.run("INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('integrity-check', 1)");
}

beforeEach(async () => {
  await createBaselineDb();
});

afterEach(() => {
  closeDatabase();
});

describe("deferred world_book_entries_fts indexing", () => {
  test("tracks inserts, updates, double-updates, non-FTS edits, and deletes cleanly with FTS5 integrity", () => {
    const db = getDb();
    expect(hasDeferredWorldBookFts(db)).toBe(true);

    const book = svc.createWorldBook(USER_ID, { name: "Chronicle" });
    const e1 = svc.createEntry(USER_ID, book.id, { comment: "Alpha", content: "First citadel lore", key: ["citadel"] })!;
    const e2 = svc.createEntry(USER_ID, book.id, { comment: "Beta", content: "Second harbor lore", key: ["harbor"] })!;
    const e3 = svc.createEntry(USER_ID, book.id, { comment: "Gamma", content: "Temporary entry", key: ["temp"] })!;

    expect(hasPendingWorldBookFts(db, book.id)).toBe(true);

    // Update and delete before initial background indexing runs:
    svc.updateEntry(USER_ID, e2.id, { content: "Second harbor revised before index" });
    db.query("DELETE FROM world_book_entries WHERE id = ?").run(e3.id);

    // Deleting an unindexed row removes its dirty entry immediately.
    expect(db.query("SELECT COUNT(*) AS c FROM world_book_entries_fts_dirty").get()).toEqual({ c: 2 });

    // Drain into FTS5 and verify integrity + queries.
    expect(drainAll(db)).toBe(2);
    expect(hasPendingWorldBookFts(db, book.id)).toBe(false);
    assertFtsIntegrity(db);

    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "revised" }).data.map((e) => e.id)).toEqual([e2.id]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "Temporary" }).data).toEqual([]);

    // Non-FTS updates (disabled / order / folder / tags) must NOT enqueue dirty work.
    svc.updateEntry(USER_ID, e1.id, { disabled: true, order_value: 999, folder: "Archive", tags: ["old"] });
    expect(hasPendingWorldBookFts(db, book.id)).toBe(false);

    // Double update on an already-indexed entry preserves the original indexed text for FTS delete.
    svc.updateEntry(USER_ID, e1.id, { content: "Intermediate obsidian text" });
    svc.updateEntry(USER_ID, e1.id, { content: "Final starlight chronicle" });
    expect(hasPendingWorldBookFts(db, book.id)).toBe(true);
    drainAll(db);
    assertFtsIntegrity(db);

    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "First" }).data).toEqual([]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "citadel" }).data.map((e) => e.id)).toEqual([e1.id]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "obsidian" }).data).toEqual([]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "starlight" }).data.map((e) => e.id)).toEqual([e1.id]);

    // Update then delete an already-indexed entry before drain.
    svc.updateEntry(USER_ID, e2.id, { content: "Edited right before delete" });
    db.query("DELETE FROM world_book_entries WHERE id = ?").run(e2.id);
    drainAll(db);
    assertFtsIntegrity(db);

    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "harbor" }).data).toEqual([]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "before delete" }).data).toEqual([]);
  });

  test("handles rowid reuse after delete before drain without corrupting FTS5", () => {
    const db = getDb();
    const book = svc.createWorldBook(USER_ID, { name: "Reuse" });
    const entry = svc.createEntry(USER_ID, book.id, { comment: "Old", content: "Original alpha lore" })!;
    const oldRowid = (db.query("SELECT rowid FROM world_book_entries WHERE id = ?").get(entry.id) as { rowid: number }).rowid;
    drainAll(db);
    assertFtsIntegrity(db);

    // Delete and re-insert explicitly reusing the same rowid before drain.
    db.query("DELETE FROM world_book_entries WHERE id = ?").run(entry.id);
    db.query(
      `INSERT INTO world_book_entries (rowid, id, world_book_id, uid, comment, content, key, keysecondary)
       VALUES (?, 'reused-id', ?, 'reused-uid', 'New', 'Replaced omega lore', '["omega"]', '[]')`,
    ).run(oldRowid, book.id);

    drainAll(db);
    assertFtsIntegrity(db);

    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "alpha" }).data).toEqual([]);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "omega" }).data.map((e) => e.id)).toEqual(["reused-id"]);
  });

  test("updates dirty world_book_id when moving an unindexed entry across books", async () => {
    const db = getDb();
    const source = svc.createWorldBook(USER_ID, { name: "Source" });
    const target = svc.createWorldBook(USER_ID, { name: "Target" });
    const entry = svc.createEntry(USER_ID, source.id, { comment: "Nomad", content: "Cross-book wanderer" })!;

    await svc.bulkOperateEntries(USER_ID, source.id, {
      action: "move",
      target_book_id: target.id,
      entry_ids: [entry.id],
    });

    expect(hasPendingWorldBookFts(db, target.id)).toBe(true);
    expect(svc.listEntriesPaginated(USER_ID, target.id, { limit: 10, offset: 0 }, { search: "wanderer" }).data.map((e) => e.id)).toEqual([entry.id]);

    drainAll(db);
    assertFtsIntegrity(db);
    expect(svc.listEntriesPaginated(USER_ID, target.id, { limit: 10, offset: 0 }, { search: "wanderer" }).data.map((e) => e.id)).toEqual([entry.id]);
  });

  test("search stays accurate immediately after large import via LIKE fallback and after background FTS drain", async () => {
    const db = getDb();
    const entries = Array.from({ length: 120 }, (_, i) => ({
      comment: `Entry ${i}`,
      content: i === 115 ? "Hidden sapphire labyrinth chronicle" : `Ordinary filler text ${i}`,
      key: i === 115 ? ["sapphire_key"] : [`key_${i}`],
    }));
    const { worldBook } = await svc.importWorldBookAsync(USER_ID, { name: "Large Book", entries });

    // 120 rows exceeds the 50-row inline catch-up budget, so search uses multi-term LIKE fallback immediately.
    const immediate = svc.listEntriesPaginated(USER_ID, worldBook.id, { limit: 10, offset: 0 }, { search: "sapphire chronicle" });
    expect(immediate.total).toBe(1);
    expect(immediate.data[0].comment).toBe("Entry 115");

    // Finish draining remaining rows and verify FTS5 returns the exact same result.
    drainAll(db);
    expect(hasPendingWorldBookFts(db, worldBook.id)).toBe(false);
    assertFtsIntegrity(db);

    const indexed = svc.listEntriesPaginated(USER_ID, worldBook.id, { limit: 10, offset: 0 }, { search: "sapphire chronicle" });
    expect(indexed.total).toBe(1);
    expect(indexed.data[0].comment).toBe("Entry 115");
  });

  test("healCorruptDatabase clears dirty queue after rebuilding world_book_entries_fts", () => {
    const db = getDb();
    const book = svc.createWorldBook(USER_ID, { name: "Heal" });
    svc.createEntry(USER_ID, book.id, { comment: "One", content: "Healed chronicle text" });
    expect(hasPendingWorldBookFts(db, book.id)).toBe(true);

    healCorruptDatabase(db);
    expect(hasPendingWorldBookFts(db, book.id)).toBe(false);
    assertFtsIntegrity(db);
    expect(svc.listEntriesPaginated(USER_ID, book.id, { limit: 10, offset: 0 }, { search: "chronicle" }).total).toBe(1);
  });
});
