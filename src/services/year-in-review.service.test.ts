import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseExecutor } from '../db/execution';
import { getYearInReviewWithDb } from '../db/year-in-review';
import { interceptorPipeline } from '../spindle/interceptor-pipeline';
import { runReviewReport, YearInReviewReports, type ReviewReportInput } from './year-in-review.service';

let dir: string;
let path: string;
let db: Database;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lumiverse-review-'));
  path = join(dir, 'database.db');
  db = new Database(path);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE chats (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, character_id TEXT, metadata TEXT);
    CREATE TABLE characters (id TEXT, user_id TEXT, name TEXT, image_id TEXT);
    CREATE TABLE messages (id TEXT, chat_id TEXT, is_user INTEGER, content TEXT, send_date INTEGER, swipe_id INTEGER, swipes TEXT, swipe_dates TEXT, extra TEXT);
    CREATE INDEX messages_chat ON messages(chat_id);
    CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (1);
    INSERT INTO characters VALUES ('nova','owner','Nova',NULL);
    INSERT INTO chats VALUES ('chat','owner','Story','nova','{}');
    INSERT INTO messages VALUES ('reply','chat',0,'hello',1780315200,0,'["hello"]','[]','{"tokenCount":123}');`);
});
afterEach(() => { db.close(true); rmSync(dir, { recursive: true, force: true }); });
const input = (overrides: Partial<ReviewReportInput> = {}): ReviewReportInput => ({ path, userId: 'owner', year: 2026, timeZone: 'UTC', ...overrides });
const expected = () => getYearInReviewWithDb(db, 'owner', 2026, 'UTC');
const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 5000;
  while (!condition() && Date.now() < deadline) await Bun.sleep(5);
  expect(condition()).toBe(true);
};

test('read-only reporting matches aggregates and includes uncheckpointed WAL history', async () => {
  const result = await runReviewReport(input(), new AbortController().signal);
  expect(result).toMatchObject({ messages: 1, tokens: { output: 123 }, topCharacters: [{ name: 'Nova' }] });
  expect(result.messages).toBe(expected().messages);
  expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
  expect(db.query('SELECT value FROM probe').get()).toEqual({ value: 1 });
  expect((await runReviewReport(input({ userId: 'other' }), new AbortController().signal)).messages).toBe(0);
});

test('reporting reads hidden history and recorded usage without invoking extension interceptors', async () => {
  const extra = JSON.stringify({ hidden: true, usage: { prompt_tokens: 450, completion_tokens: 123 }, tokenCount: 999 });
  db.query('UPDATE messages SET extra = ?').run(extra);
  let interceptorCalls = 0;
  const unregister = interceptorPipeline.register({
    extensionId: 'review-context-compactor', userId: 'owner', priority: 1, required: true,
    handler: async () => { interceptorCalls++; throw new Error('Review must not assemble generation context'); },
  });
  try {
    const result = await runReviewReport(input(), new AbortController().signal);
    expect(result).toMatchObject({ messages: 1, received: 1, topCharacters: [{ name: 'Nova', replies: 1 }],
      tokens: { input: 450, output: 123, total: 573, completeVersions: 1 } });
    expect(interceptorCalls).toBe(0);
    expect(db.query('SELECT extra FROM messages').get()).toEqual({ extra });
  } finally { unregister(); }
});

test('foreground reads and writes complete while a report runs; cancellation only kills that report', async () => {
  const foreground = new DatabaseExecutor(path, { deferBackgroundWork: true });
  const controller = new AbortController();
  let reportSettled = false;
  const report = runReviewReport(input(), controller.signal, join(import.meta.dir, 'test-fixtures/year-in-review-slow.ts'))
    .catch(error => error).finally(() => { reportSettled = true; });
  try {
    await until(() => existsSync(`${path}.review-started`));
    expect(reportSettled).toBe(false);
    expect(await foreground.execute({ kind: 'read', statement: { sql: 'SELECT value FROM probe', mode: 'get' } }, { timeoutMs: 1000 })).toEqual({ value: 1 });
    await foreground.execute({ kind: 'transaction', statements: [{ sql: 'UPDATE probe SET value = 2' }] }, { timeoutMs: 1000 });
    expect(reportSettled).toBe(false);
    controller.abort();
    expect((await report).name).toBe('AbortError');
    expect(await foreground.execute({ kind: 'read', statement: { sql: 'SELECT value FROM probe', mode: 'get' } }, { timeoutMs: 1000 })).toEqual({ value: 2 });
    expect((await runReviewReport(input(), new AbortController().signal)).messages).toBe(1);
  } finally { controller.abort(); await report; await foreground.close(); }
});

test('duplicates share a report, one subscriber can leave, and cached snapshots cannot leak across users', async () => {
  const calls: ReviewReportInput[] = [];
  let complete!: (result: ReturnType<typeof expected>) => void;
  let reportSignal!: AbortSignal;
  const reports = new YearInReviewReports({ run: (job, signal) => {
    calls.push(job); reportSignal = signal;
    return new Promise(resolve => { complete = resolve; });
  } });
  try {
    const controller = new AbortController();
    const left = reports.request(input(), controller.signal).catch(error => error);
    const stayed = reports.request(input());
    await until(() => calls.length === 1);
    controller.abort();
    expect((await left).name).toBe('AbortError');
    expect(reportSignal.aborted).toBe(false);
    complete(expected());
    const snapshot = await stayed;
    snapshot.messages = 999;
    expect((await reports.request(input())).messages).toBe(1);
    expect(calls.length).toBe(1);
    const other = reports.request(input({ userId: 'other' }));
    await until(() => calls.length === 2);
    complete({ ...expected(), messages: 0 });
    expect((await other).messages).toBe(0);
  } finally { reports.clear(); }
});

test('report queue is bounded, abandons cancelled queued work, and reaps timed-out work', async () => {
  const calls: ReviewReportInput[] = [];
  const reports = new YearInReviewReports({ maxPending: 2, timeoutMs: 80, run: (job, signal) => {
    calls.push(job);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  try {
    const first = reports.request(input()).catch(error => error);
    const cancelled = new AbortController();
    const second = reports.request(input({ year: 2025 }), cancelled.signal).catch(error => error);
    expect((await reports.request(input({ year: 2024 })).catch(error => error)).code).toBe('YEAR_IN_REVIEW_BUSY');
    cancelled.abort();
    expect((await second).name).toBe('AbortError');
    expect((await first).code).toBe('YEAR_IN_REVIEW_TIMEOUT');
    await until(() => !reports.status.running);
    expect(calls.length).toBe(1);
    expect(reports.status).toEqual({ running: false, queued: 0 });
  } finally { reports.clear(); }
});

test('resetting reports invalidates old snapshots', async () => {
  const reports = new YearInReviewReports({ run: async () => expected() });
  expect((await reports.request(input())).messages).toBe(1);
  db.exec('DELETE FROM messages');
  expect((await reports.request(input())).messages).toBe(1);
  reports.clear();
  expect((await reports.request(input())).messages).toBe(0);
  reports.clear();
});

test('resetting cancels both running and queued reviews', async () => {
  const reports = new YearInReviewReports({ run: (_, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const active = reports.request(input()).catch(error => error);
  const queued = reports.request(input({ year: 2025 })).catch(error => error);
  await Bun.sleep(0);
  reports.clear();
  expect((await active).name).toBe('AbortError');
  expect((await queued).name).toBe('AbortError');
  await until(() => !reports.status.running);
  expect(reports.status.queued).toBe(0);
});

test('large metadata and many swipes retain exact stats in the reporting process', async () => {
  const swipes = Array(80).fill('A saved reply with some story content.');
  const extra = JSON.stringify({ reasoning: 'x'.repeat(256 * 1024),
    generationMetricsBySwipe: Array(80).fill({ model: 'fixture-model' }),
    usageBySwipe: Array(80).fill({ prompt_tokens: 100, completion_tokens: 10 }),
  });
  const insert = db.query('INSERT INTO messages VALUES (?, ?, 0, ?, 1780315200, 0, ?, ?, ?)');
  db.transaction(() => {
    for (let i = 0; i < 200; i++) insert.run(`large-${i}`, 'chat', swipes[0], JSON.stringify(swipes), '[]', extra);
  })();
  const startedAt = performance.now();
  const result = await runReviewReport(input(), new AbortController().signal);
  expect(result).toMatchObject({ messages: 201, swipes: 15_800, modelReplies: 16_000, tokens: { input: 1_600_000, output: 160_123, total: 1_760_123 } });
  console.log(`[year-in-review] 200 messages, 16,000 versions, 50 MiB metadata: ${Math.round(performance.now() - startedAt)}ms`);
}, 15_000);
