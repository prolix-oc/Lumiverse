import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, initDatabase } from "../db/connection";
import {
  __test__,
  startVectorizationQueueMaintenance,
  stopQueryCacheCleanup,
  stopWorldBookVectorizationSweep,
} from "./vectorization-queue.service";

function job(overrides: Record<string, unknown> = {}) {
  return {
    type: "world_book_entry" as const,
    priority: 2,
    userId: "user",
    chatId: "",
    worldBookEntryId: "entry-1",
    supersedesIndexed: false,
    queuedAt: 1,
    ...overrides,
  };
}

describe("world-book vectorization queue supersession", () => {
  test("processes mutation replacements even when a stale job wrote indexed", () => {
    const indexedRow = { vectorized: 1, disabled: 0, content: "lore", vector_index_status: "indexed" };
    expect(__test__.shouldProcessWorldBookVectorizationJob(indexedRow, job())).toBe(false);
    expect(__test__.shouldProcessWorldBookVectorizationJob(
      indexedRow,
      job({ supersedesIndexed: true }),
    )).toBe(true);
    expect(__test__.shouldProcessWorldBookVectorizationJob(
      { ...indexedRow, vector_index_status: "pending" },
      job(),
    )).toBe(true);
  });

  test("deduplication keeps the highest priority and superseding intent", () => {
    const existing = job({ priority: 3 });
    __test__.mergeVectorizationJobs(existing, job({ priority: 7, supersedesIndexed: true }));
    __test__.mergeVectorizationJobs(existing, job({ priority: 1, supersedesIndexed: false }));

    expect(existing.priority).toBe(7);
    expect(existing.supersedesIndexed).toBe(true);
  });
});

describe("world-book vectorization settle window", () => {
  test("holds recent lorebook jobs until the settle window expires", () => {
    const now = 10_000;
    const recent = [job({ queuedAt: now - 200 })];
    expect(__test__.worldBookJobsHaveSettled(recent, now)).toBe(false);
    expect(__test__.nextProcessDelayMs(recent, now)).toBe(__test__.WORLD_BOOK_VECTOR_SETTLE_MS - 200);
  });

  test("releases lorebook jobs after the settle window", () => {
    const now = 20_000;
    const settled = [job({ queuedAt: now - __test__.WORLD_BOOK_VECTOR_SETTLE_MS })];
    expect(__test__.worldBookJobsHaveSettled(settled, now)).toBe(true);
    expect(__test__.nextProcessDelayMs(settled, now)).toBe(100);
  });

  test("caps a long typing burst so one Lance write eventually proceeds", () => {
    const queuedAt = 1;
    const now = queuedAt + __test__.WORLD_BOOK_VECTOR_MAX_WAIT_MS;
    const burst = [job({ queuedAt })];
    expect(__test__.remainingWorldBookSettleMs(queuedAt, now)).toBe(0);
    expect(__test__.worldBookJobsHaveSettled(burst, now)).toBe(true);
    expect(__test__.nextProcessDelayMs(burst, now)).toBe(100);
  });
});

test("query cache cleanup retries on the next tick after SQLITE_BUSY", async () => {
  const baseline = await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text();
  const directory = mkdtempSync(join(tmpdir(), "lumiverse-query-cache-"));
  const path = join(directory, "cache.db");
  const interval = spyOn(globalThis, "setInterval");
  const error = spyOn(console, "error").mockImplementation(() => {});
  let writer: Database | undefined;

  try {
    const db = initDatabase(path, { busyTimeoutMs: 0 });
    db.exec(baseline);
    db.exec(`
      INSERT INTO query_vector_cache (
        id, chat_id, query_hash, query_text, vector_json, created_at, last_used_at, expires_at
      ) VALUES
        ('expired', 'chat', 'old', 'old', '[]', 0, 0, 0),
        ('fresh', 'chat', 'new', 'new', '[]', 0, 0, unixepoch() + 3600)
    `);

    startVectorizationQueueMaintenance();
    const tick = interval.mock.calls.find(([, delay]) => delay === 3600_000)?.[0];
    if (typeof tick !== "function") throw new Error("Query cache cleanup timer was not registered");

    writer = new Database(path);
    writer.exec("BEGIN IMMEDIATE");
    tick();
    expect(error).toHaveBeenCalledWith(
      "[vectorization] query cache cleanup failed:",
      expect.objectContaining({ code: "SQLITE_BUSY" }),
    );
    const rows = db.query("SELECT id FROM query_vector_cache ORDER BY id");
    expect(rows.all()).toEqual([{ id: "expired" }, { id: "fresh" }]);

    writer.exec("ROLLBACK");
    tick();
    expect(rows.all()).toEqual([{ id: "fresh" }]);
    expect(error).toHaveBeenCalledTimes(1);
  } finally {
    stopQueryCacheCleanup();
    stopWorldBookVectorizationSweep();
    writer?.close(true);
    closeDatabase();
    error.mockRestore();
    interval.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
