import type { Database } from "bun:sqlite";

interface DirtyEntryRow {
  entry_rowid: number;
  world_book_id: string;
  indexed: number;
  deleted: number;
  old_comment: string | null;
  old_content: string | null;
  old_key: string | null;
  old_keysecondary: string | null;
}

interface CurrentEntryRow {
  comment: string;
  content: string;
  key: string;
  keysecondary: string;
}

interface FtsMergeState {
  configured: boolean;
  merging: boolean;
  batchesSinceMerge: number;
}

const schemaCache = new WeakMap<Database, { version: number; available: boolean }>();
const mergeStates = new WeakMap<Database, FtsMergeState>();

function getMergeState(db: Database): FtsMergeState {
  let state = mergeStates.get(db);
  if (!state) {
    state = { configured: false, merging: false, batchesSinceMerge: 0 };
    mergeStates.set(db, state);
  }
  return state;
}

export function hasDeferredWorldBookFts(db: Database): boolean {
  const version = (db.query("PRAGMA schema_version").get() as { schema_version: number }).schema_version;
  const cached = schemaCache.get(db);
  if (cached?.version === version) return cached.available;
  const names = new Set(
    (db.query("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger')").all() as { name: string }[])
      .map((row) => row.name),
  );
  const available = names.has("world_book_entries_fts")
    && names.has("world_book_entries_fts_dirty")
    && names.has("world_book_entries_fts_insert")
    && names.has("world_book_entries_fts_delete")
    && names.has("world_book_entries_fts_update");
  schemaCache.set(db, { version, available });
  return available;
}

export function hasPendingWorldBookFts(db: Database, worldBookId: string): boolean {
  if (!hasDeferredWorldBookFts(db)) return false;
  return !!db.query("SELECT 1 FROM world_book_entries_fts_dirty WHERE world_book_id = ? LIMIT 1").get(worldBookId);
}

export interface PopulateWorldBookFtsOptions {
  worldBookId?: string;
  maxRows?: number;
  budgetMs?: number;
  /** Number of FTS5 b-tree pages per incremental merge step (0 disables). */
  mergePages?: number;
}

/**
 * Drain a bounded, atomic batch of pending world_book_entries_fts updates.
 * Uses automerge=0 + usermerge=4 with time-bounded incremental negative merges
 * so COMMIT never stalls on multi-second trigram b-tree merges or crisis merges.
 */
export function populateWorldBookFtsIndex(
  db: Database,
  options: PopulateWorldBookFtsOptions = {},
): { processed: number; pending: boolean } {
  if (!hasDeferredWorldBookFts(db)) return { processed: 0, pending: false };
  const worldBookId = options.worldBookId;
  const maxRows = Math.max(1, options.maxRows ?? 25);
  const budgetMs = Math.max(1, options.budgetMs ?? 15);
  const mergePages = Math.max(0, options.mergePages ?? 32);
  const state = getMergeState(db);

  const hasDirty = worldBookId !== undefined
    ? !!db.query("SELECT 1 FROM world_book_entries_fts_dirty WHERE world_book_id = ? LIMIT 1").get(worldBookId)
    : !!db.query("SELECT 1 FROM world_book_entries_fts_dirty LIMIT 1").get();
  const needsMerge = worldBookId === undefined && mergePages > 0 && (state.merging || state.batchesSinceMerge >= 4);

  // An idle worker must not acquire a write lock when both the queue and merge state are clean.
  if (!hasDirty && !needsMerge) return { processed: 0, pending: false };

  return db.transaction(() => {
    if (!state.configured) {
      db.run("INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('automerge', 0)");
      db.run("INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('usermerge', 4)");
      state.configured = true;
    }

    const started = performance.now();

    // Fast path: if all entries were deleted, reset the FTS index in O(1)
    // instead of replaying thousands of row-by-row trigram deletions.
    if (worldBookId === undefined && hasDirty && !db.query("SELECT 1 FROM world_book_entries LIMIT 1").get()) {
      const cleared = db.query("DELETE FROM world_book_entries_fts_dirty").run().changes;
      db.run("INSERT INTO world_book_entries_fts(world_book_entries_fts) VALUES('delete-all')");
      state.merging = false;
      state.batchesSinceMerge = 0;
      return { processed: cleared, pending: false };
    }

    // Pause adding new level-0 segments once 4 batches accumulate and advance
    // the O(N log N) incremental LSM merge in strictly bounded time slices so
    // FTS5 never hits crisismerge (16 segments).
    if (needsMerge) {
      const totalChanges = db.query("SELECT total_changes() AS c");
      while (true) {
        const before = (totalChanges.get() as { c: number }).c;
        db.run(`INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('merge', -${mergePages})`);
        const after = (totalChanges.get() as { c: number }).c;
        if (after - before < 2) {
          state.merging = false;
          state.batchesSinceMerge = 0;
          break;
        }
        state.merging = true;
        if (performance.now() - started >= budgetMs) break;
      }
      const moreDirty = !!db.query("SELECT 1 FROM world_book_entries_fts_dirty LIMIT 1").get();
      return { processed: 0, pending: state.merging || moreDirty };
    }

    const rows = (worldBookId !== undefined
      ? db.query(
          `SELECT entry_rowid, world_book_id, indexed, deleted, old_comment, old_content, old_key, old_keysecondary
           FROM world_book_entries_fts_dirty
           WHERE world_book_id = ?
           ORDER BY entry_rowid ASC
           LIMIT ?`,
        ).all(worldBookId, maxRows)
      : db.query(
          `SELECT entry_rowid, world_book_id, indexed, deleted, old_comment, old_content, old_key, old_keysecondary
           FROM world_book_entries_fts_dirty
           ORDER BY entry_rowid ASC
           LIMIT ?`,
        ).all(maxRows)) as DirtyEntryRow[];

    const ftsDelete = db.query(
      `INSERT INTO world_book_entries_fts(world_book_entries_fts, rowid, comment, content, key, keysecondary)
       VALUES ('delete', ?, ?, ?, ?, ?)`,
    );
    const ftsInsert = db.query(
      `INSERT INTO world_book_entries_fts(rowid, comment, content, key, keysecondary)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const fetchCurrent = db.query(
      "SELECT comment, content, key, keysecondary FROM world_book_entries WHERE rowid = ?",
    );
    const clearDirty = db.query("DELETE FROM world_book_entries_fts_dirty WHERE entry_rowid = ?");

    let processed = 0;
    for (const row of rows) {
      if (row.indexed === 1) {
        ftsDelete.run(
          row.entry_rowid,
          row.old_comment ?? "",
          row.old_content ?? "",
          row.old_key ?? "",
          row.old_keysecondary ?? "",
        );
      }
      if (row.deleted === 0) {
        const current = fetchCurrent.get(row.entry_rowid) as CurrentEntryRow | null;
        if (current) {
          ftsInsert.run(row.entry_rowid, current.comment, current.content, current.key, current.keysecondary);
        }
      }
      clearDirty.run(row.entry_rowid);
      processed++;
      if (performance.now() - started >= budgetMs) break;
    }

    if (processed > 0) {
      state.batchesSinceMerge++;
    }

    const moreDirty = worldBookId !== undefined
      ? !!db.query("SELECT 1 FROM world_book_entries_fts_dirty WHERE world_book_id = ? LIMIT 1").get(worldBookId)
      : !!db.query("SELECT 1 FROM world_book_entries_fts_dirty LIMIT 1").get();

    const pending = moreDirty
      || (worldBookId === undefined && mergePages > 0 && (state.merging || state.batchesSinceMerge >= 4));
    return { processed, pending };
  }).immediate();
}

export interface WorldBookFtsIndexerOptions {
  /** Return true while foreground database activity should take priority. */
  isForegroundBusy?: () => boolean;
}

/** Only the supervised database subprocess runs background FTS indexing, never the HTTP thread. */
export function startWorldBookFtsIndexer(
  db: Database,
  options: WorldBookFtsIndexerOptions = {},
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let lastErrorAt = -Infinity;

  const tick = () => {
    if (stopped) return;
    if (options.isForegroundBusy?.()) {
      timer = setTimeout(tick, 250);
      timer.unref();
      return;
    }
    let delay = 1000;
    try {
      if (populateWorldBookFtsIndex(db, { maxRows: 25, budgetMs: 15, mergePages: 32 }).pending) {
        delay = 50;
      }
    } catch (error) {
      if (/SQLITE_BUSY|database is locked/i.test(String(error))) {
        // Yield generously to foreground writers (e.g., an active world-book import).
        delay = 500;
      } else if (performance.now() - lastErrorAt > 60_000) {
        console.warn(`[db] world-book FTS index batch failed: ${error instanceof Error ? error.message : String(error)}`);
        lastErrorAt = performance.now();
      }
    }
    timer = setTimeout(tick, delay);
    timer.unref();
  };

  timer = setTimeout(tick, 0);
  timer.unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
