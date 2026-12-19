// Run with bun --no-env-file scripts/bench-chat-picker-search.ts.
// Pass --implemented to measure the shipped reader, including worker IPC.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { Worker, workerData, isMainThread, parentPort } from "node:worker_threads";
import { DatabaseExecutor } from "../src/db/execution";
import type { ChatHistoryPage } from "../src/shared/chat-history-search";

const scopes = ["small", "medium", "large"];
const terms = ["chrysanthemum", "window", "unobtainium"];
const pageSizeWithLookahead = 26;
const parameters = ["u0", "large", "unobtainium"];
const scopedRows = `
  FROM chats c CROSS JOIN active a ON a.chat_id = c.id
  WHERE c.user_id = ?1 AND c.character_id = ?2`;
const ordering = " ORDER BY c.updated_at DESC, a.index_in_chat DESC";
const scanSql = `SELECT a.id ${scopedRows} AND instr(lower(a.body), ?3) > 0
  ${ordering} LIMIT ${pageSizeWithLookahead}`;
const ftsSql = `SELECT m.id FROM hits
  CROSS JOIN messages m ON m.rowid = hits.rowid
  CROSS JOIN chats c ON c.id = m.chat_id
  WHERE c.user_id = ?1 AND c.character_id = ?2 AND hits MATCH ?3
  ORDER BY c.updated_at DESC, m.index_in_chat DESC LIMIT ${pageSizeWithLookahead}`;

function summary(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const percentile = (p: number) => Number(sorted[Math.ceil(sorted.length * p) - 1]!.toFixed(2));
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

function timed<T>(fn: () => T) {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
}

function fixture(db: Database) {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA cache_size=-65536;
    PRAGMA wal_autocheckpoint=500;
    PRAGMA mmap_size=0;
    PRAGMA temp_store=memory;
    CREATE TABLE chats(id TEXT PRIMARY KEY, user_id TEXT, character_id TEXT, updated_at INTEGER);
    CREATE INDEX cc ON chats(user_id, character_id, updated_at DESC);
    CREATE TABLE messages(id TEXT PRIMARY KEY, chat_id TEXT, index_in_chat INTEGER,
      content TEXT, swipes TEXT, swipe_id INTEGER, extra TEXT);
    CREATE INDEX mc ON messages(chat_id, index_in_chat);
    CREATE TABLE probe(value INTEGER);
    INSERT INTO probe VALUES(0);
    CREATE VIEW active AS SELECT rowid, id, chat_id, index_in_chat,
      CASE WHEN json_valid(swipes) AND swipe_id >= 0 THEN
        CASE WHEN json_type(swipes,'$['||swipe_id||']') = 'text'
          THEN json_extract(swipes,'$['||swipe_id||']') ELSE content END
        ELSE content END AS body
      FROM messages WHERE CASE WHEN json_valid(extra)
        THEN COALESCE(json_type(extra,'$._loom_inject'),'null') NOT IN ('true','object','array')
        ELSE 1 END
  `);
  // The generated corpus has only strings, empty arrays and object injection markers.
  // The projection and ASCII search terms are workload fixtures, not application parsers.
  const putChat = db.prepare("INSERT INTO chats VALUES(?,?,?,?)");
  const putMessage = db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?)");
  const words = ("the station window quietly dark forest under stars turned answered morning outside footsteps " +
    "slowly music hands letter notebook looked ancient harbor distant light toward behind voice breeze winter " +
    "through lantern waiting again quiet someone across gathered silver emerald opened followed bright silent " +
    "wooden narrow clock between whispered bridge city carried").split(" ");
  let seed = 12345;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  }
  function makeBody(i: number) {
    const length = 45 + random() % 55;
    const out = [];
    for (let k = 0; k < length; k++) out.push(words[(random() >>> 8) % words.length]);
    if (i % 733 === 0) out.push("blue chrysanthemum");
    return out.join(" ");
  }
  db.transaction(() => {
    for (let c = 0; c < 200; c++) {
      const scope = c < 2 ? "small" : c < 32 ? "medium" : "large";
      putChat.run("c" + c, "u" + (c % 2), scope, c);
    }
    for (let turn = 0; turn < 500; turn++) {
      for (let c = 0; c < 200; c++) {
        const i = turn * 200 + c;
        const body = makeBody(i);
        const hasSwipe = i % 7 === 0;
        putMessage.run("m" + i, "c" + c, turn, hasSwipe ? "old-only" : body,
          hasSwipe ? JSON.stringify(["old-only", body]) : "[]", hasSwipe ? 1 : 0,
          i % 101 === 0 ? '{"_loom_inject":{"block_id":"x"}}' : "{}");
      }
    }
  })();
  return { makeBody, putMessage };
}

function compareReads(db: Database) {
  const scan = db.prepare(scanSql);
  const fts = db.prepare(ftsSql);
  const project = db.prepare<{ id: string; body: string }, [string, string]>(
    `SELECT a.id, a.body ${scopedRows} ${ordering}`);
  const version = db.prepare("PRAGMA data_version");
  for (const scope of scopes) {
    const load = () => project.all("u0", scope).map(row => ({ id: row.id, body: row.body.toLocaleLowerCase() }));
    const rows = load();
    const builds = Array.from({ length: 10 }, () => timed(load).ms);
    const textMiB = rows.reduce((sum, row) => sum + Buffer.byteLength(row.body), 0) / 2 ** 20;
    console.log({ scope, warmFileProjectionMs: summary(builds), textMiB });
    for (const term of terms) {
      const scanPage = () => scan.values("u0", scope, term).flat();
      const indexedPage = () => fts.values("u0", scope, '"' + term + '"').flat();
      const cachedPage = () => {
        // Model the freshness read on a long-lived reader. No concurrent mutation here.
        version.get();
        const result = [];
        for (const row of rows) {
          if (row.body.includes(term)) result.push(row.id);
          if (result.length === pageSizeWithLookahead) break;
        }
        return result;
      };
      const expected = scanPage();
      assert.deepEqual(indexedPage(), expected);
      assert.deepEqual(cachedPage(), expected);
      const scans = [], indexed = [], cached = [];
      for (let i = 0; i < 25; i++) {
        scans.push(timed(scanPage).ms);
        indexed.push(timed(indexedPage).ms);
        cached.push(timed(cachedPage).ms);
      }
      console.log({ scope, term, rows: expected.length, scan: summary(scans),
        fts: summary(indexed), memory: summary(cached) });
    }
  }
}

async function measureContention(path: string) {
  const executor = new DatabaseExecutor(path, { transport: "stdio", deferBackgroundWork: true });
  const isolated = new Worker(import.meta.path, { workerData: path });
  const write = () => executor.execute({ kind: "transaction", statements: [{ sql: "UPDATE probe SET value=value+1" }] });
  const scan = () => executor.execute({ kind: "read", statement: { sql: scanSql, bindings: parameters, mode: "all" } });
  try {
    await once(isolated, "message");
    await write();
    await scan();
    for (const mode of ["idle", "shared", "separate"]) {
      const times = [];
      for (let i = 0; i < 25; i++) {
        let pending: Promise<unknown> | undefined;
        if (mode === "shared") pending = scan();
        if (mode === "separate") {
          const started = once(isolated, "message");
          isolated.postMessage("scan");
          await started;
          pending = once(isolated, "message");
        }
        await Bun.sleep(2);
        const start = performance.now();
        await write();
        times.push(performance.now() - start);
        await pending;
      }
      console.log({ writeRoundTripMs: mode, ...summary(times) });
    }
  } finally {
    await isolated.terminate();
    await executor.close();
  }
}

async function measureImplemented(path: string) {
  const { initDatabase, closeDatabase } = await import("../src/db/connection");
  const { readChatHistory } = await import("../src/services/chat-history.service");
  const db = initDatabase(path);
  try {
    db.exec(`ALTER TABLE chats ADD COLUMN name TEXT DEFAULT 'Story';
      ALTER TABLE chats ADD COLUMN created_at INTEGER DEFAULT 1;
      ALTER TABLE chats ADD COLUMN metadata TEXT DEFAULT '{}';
      ALTER TABLE messages ADD COLUMN name TEXT DEFAULT 'Speaker';
      ALTER TABLE messages ADD COLUMN is_user INTEGER DEFAULT 0;
      CREATE TABLE characters(id TEXT PRIMARY KEY,user_id TEXT,name TEXT);
      CREATE TABLE settings(user_id TEXT,key TEXT,value TEXT)`);
    const signal = new AbortController().signal;
    for (const characterId of scopes) {
      for (const query of terms) {
        const times: number[] = [];
        for (let i = 0; i < 20; i++) {
          const start = performance.now();
          let cursor: string | undefined;
          do {
            const page = await readChatHistory({ kind: "search", userId: "u0", scope: { characterId },
              mode: "messages", query, cursor }, signal) as ChatHistoryPage;
            cursor = page.hits.length ? undefined : page.next ?? undefined;
          } while (cursor);
          times.push(performance.now() - start);
        }
        console.log({ characterId, query, firstResultsMs: summary(times) });
      }
    }
    const writer = new DatabaseExecutor(path, { transport: "stdio", deferBackgroundWork: true });
    const write = () => writer.execute({ kind: "transaction", statements: [{ sql: "UPDATE probe SET value=value+1" }] });
    try {
      await write();
      for (const searching of [false, true]) {
        const times: number[] = [];
        for (let i = 0; i < 25; i++) {
          const scan = searching ? readChatHistory({ kind: "search", userId: "u0", scope: { characterId: "large" },
            mode: "messages", query: "unobtainium" }, signal) : null;
          await Bun.sleep(2);
          const start = performance.now();
          await write();
          times.push(performance.now() - start);
          await scan;
        }
        console.log({ searching, foregroundWriteMs: summary(times) });
      }
    } finally { await writer.close(); }
  } finally { closeDatabase(); }
}

async function run() {
  const dir = mkdtempSync(join(tmpdir(), "chat-picker-bench-"));
  const path = join(dir, "fixture.db");
  const db = new Database(path);
  try {
    const { makeBody, putMessage } = fixture(db);
    if (process.argv.includes("--implemented")) {
      await measureImplemented(path);
      return;
    }
    const fileMiB = () => {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      return statSync(path).size / 2 ** 20;
    };
    const baseMiB = fileMiB();
    const build = timed(() => db.exec(`CREATE VIRTUAL TABLE hits USING fts5(body, content='active',
      content_rowid='rowid', tokenize='trigram'); INSERT INTO hits(hits) VALUES('rebuild');`));
    console.log({ bun: Bun.version, sqlite: db.query("SELECT sqlite_version()").values()[0],
      baseMiB, indexMiB: fileMiB() - baseMiB, buildMs: build.ms });
    for (const sql of [scanSql, ftsSql]) {
      console.log(db.prepare("EXPLAIN QUERY PLAN " + sql).all(...parameters));
    }
    compareReads(db);
    await measureContention(path);
    const putFts = db.prepare("INSERT INTO hits(rowid,body) VALUES(?,?)");
    for (const maintainIndex of [false, true]) {
      const times = [];
      for (let batch = 0; batch < 30; batch++) {
        const ms = timed(db.transaction(() => {
          for (let k = 0; k < 10; k++) {
            const i = 100000 + batch * 10 + k + (maintainIndex ? 1000 : 0);
            const body = makeBody(i);
            const row = putMessage.run("m" + i, "c1", i, body, "[]", 0, "{}");
            if (maintainIndex) putFts.run(row.lastInsertRowid, body);
          }
        })).ms;
        times.push(ms);
      }
      console.log({ tenInsertsMs: summary(times), maintainIndex });
    }
  } finally {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMainThread) {
  await run();
} else {
  const db = new Database(workerData, { readonly: true });
  db.exec("PRAGMA cache_size=-65536; PRAGMA mmap_size=0");
  const scan = db.prepare(scanSql);
  parentPort!.on("message", () => {
    parentPort!.postMessage("started");
    scan.all(...parameters);
    parentPort!.postMessage("done");
  });
  parentPort!.postMessage("ready");
}
