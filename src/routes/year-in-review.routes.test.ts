import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Hono } from 'hono';
import { initDatabase, closeDatabase, getDb } from '../db/connection';
import { yearInReviewRoutes } from './year-in-review.routes';
import { getYearInReviewWithDb } from '../db/year-in-review';
import * as reports from '../services/year-in-review.service';

const app = new Hono();
app.use('*', async (c, next) => { c.set('userId', 'owner'); await next(); });
app.route('/', yearInReviewRoutes);
const ts = (value: string) => Date.parse(value) / 1000;
const now = Date.parse('2026-12-31T23:59:59Z');
beforeEach(() => {
  closeDatabase();
  const db = initDatabase(':memory:');
  db.run(`CREATE TABLE chats (id TEXT, user_id TEXT, name TEXT DEFAULT '', character_id TEXT, metadata TEXT DEFAULT '{}');
    CREATE TABLE characters (id TEXT, user_id TEXT, name TEXT, image_id TEXT);
    CREATE TABLE messages (id TEXT, chat_id TEXT, is_user INTEGER, content TEXT, send_date INTEGER, swipe_id INTEGER, swipes TEXT, swipe_dates TEXT, extra TEXT);
    INSERT INTO characters VALUES ('nova','owner','Nova',NULL),('atlas','owner','Atlas',NULL),('secret','other','Private',NULL);
    INSERT INTO chats (id,user_id,name,character_id) VALUES ('chat','owner','A story','nova'),('group','owner','Group story','nova'),('foreign','other','Secret','secret');
    INSERT INTO chats VALUES ('temp','owner','Test',NULL,'{"temporary":true}');
    UPDATE chats SET metadata = '{"group":true}' WHERE id = 'group';`);
});
afterEach(() => closeDatabase());
function message(id: string, options: { chat?: string; date?: string; user?: boolean; content?: string; swipes?: string[]; dates?: (number | null)[]; extra?: unknown; selected?: number } = {}) {
  const content = options.content ?? 'Hello';
  getDb().query('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)').run(id, options.chat ?? 'chat', options.user ? 1 : 0, content,
    ts(options.date ?? '2026-06-01T12:00:00Z'), options.selected ?? 0, JSON.stringify(options.swipes ?? [content]), JSON.stringify(options.dates ?? []), JSON.stringify(options.extra ?? {}));
}
const review = (year = 2026, zone = 'UTC') => getYearInReviewWithDb(getDb(), 'owner', year, zone, now);

test('counts owned history, ranks group speakers, and excludes non-chat content', () => {
  message('u', { user: true });
  message('a', { extra: { generationMetricsBySwipe: [{ model: 'sonnet' }] } });
  message('g', { chat: 'group', extra: { character_id: 'atlas' } });
  for (const [id, extra] of Object.entries({ system: { spindle_role: 'system', hidden: true }, injected: { _loom_inject: true, hidden: true }, greeting: { greeting: true, hidden: true } })) message(id, { extra });
  message('empty', { content: '  ' });
  message('private', { chat: 'foreign' });
  message('temporary', { chat: 'temp' });
  message('old', { date: '2025-02-02T12:00:00Z' });
  const data = review();
  expect(data).toMatchObject({ messages: 3, sent: 1, received: 2, chats: 2, activeDays: 1, characterCount: 2, modelReplies: 1, unknownModelReplies: 1 });
  expect(data.monthlyMessages[5]).toBe(3);
  expect(data.topCharacters.map(character => character.name).sort()).toEqual(['Atlas', 'Nova']);
  expect(data.availableYears).toEqual([2026, 2025]);
  expect(data.models).toEqual([{ name: 'sonnet', replies: 1 }]);
  expect(data.longestByMessages).toMatchObject({ id: 'chat', messages: 2 });
  expect(JSON.stringify(data)).not.toContain('Hello');
});

test('context hiding preserves saved message, token, swipe, ranking and activity totals', () => {
  message('sent', { user: true, date: '2026-06-01T12:00:00Z' });
  message('sent-next-day', { user: true, date: '2026-06-02T12:00:00Z' });
  message('reply', { swipes: ['first', 'alternate'], extra: {
    generationMetricsBySwipe: [{ model: 'sonnet' }, { model: 'sonnet' }],
    usageBySwipe: [{ prompt_tokens: 1000, completion_tokens: 100 }, { prompt_tokens: 250, completion_tokens: 50 }],
  } });
  message('group-reply', { chat: 'group', extra: { character_id: 'atlas', tokenCount: 75 } });
  message('old-reply', { date: '2025-02-02T12:00:00Z', extra: { token_count: 20 } });
  const original = review();
  const previousYear = review(2025);
  expect(original).toMatchObject({ messages: 4, sent: 2, received: 2, swipes: 1,
    tokens: { input: 1250, output: 225, total: 1475, completeVersions: 2, partialVersions: 1 },
    rhythm: { longestStreak: 2 }, longestByMessages: { messages: 3 } });

  // This is the flag persisted by spindle.chat.setMessage(s)Hidden().
  getDb().run("UPDATE messages SET extra = json_set(extra, '$.hidden', json('true'))");
  expect(review()).toEqual(original);
  expect(review(2025)).toEqual(previousYear);
  expect(getDb().query("SELECT COUNT(*) AS hidden FROM messages WHERE json_extract(extra, '$.hidden') = 1").get()).toEqual({ hidden: 5 });
});

test('dates saved alternates separately across years and preserves unknown model coverage', () => {
  message('cross', { date: '2025-12-31T23:00:00Z', swipes: ['first', 'second', 'third', ''], dates: [ts('2025-12-31T23:00:00Z'), ts('2026-01-02T12:00:00Z'), null, ts('2026-03-01T12:00:00Z')], extra: { generationMetricsBySwipe: [{ model: 'old' }, { model: 'new' }, null, { model: 'empty' }] } });
  expect(review()).toMatchObject({ messages: 0, swipes: 1, undatedSwipes: 0, models: [{ name: 'new', replies: 1 }], unknownModelReplies: 0 });
  expect(review(2025)).toMatchObject({ messages: 1, swipes: 1, undatedSwipes: 1, models: [{ name: 'old', replies: 1 }], unknownModelReplies: 1 });
});

test('uses local calendar years and months, accepts imported millisecond dates, excludes future dates', () => {
  message('edge', { date: '2026-01-01T02:00:00Z' });
  getDb().run('UPDATE messages SET send_date = send_date * 1000');
  message('future', { date: '2027-02-01T00:00:00Z' });
  expect(review(2025, 'America/New_York')).toMatchObject({ messages: 1, availableYears: [2025] });
  expect(review(2025, 'America/New_York').monthlyMessages[11]).toBe(1);
  expect(review(2026, 'America/New_York').messages).toBe(0);
  expect(review(2026, 'UTC').messages).toBe(1);
});

test('separates most messages from longest recorded span within the selected year', () => {
  message('old', { date: '2025-01-01T00:00:00Z', chat: 'group' });
  for (let index = 0; index < 4; index++) message(String(index), { date: `2026-06-01T12:0${index}:00Z` });
  message('span-start', { date: '2026-01-01T00:00:00Z', chat: 'group' });
  message('span-end', { date: '2026-11-01T00:00:00Z', chat: 'group' });
  expect(review().longestByMessages).toMatchObject({ id: 'chat', messages: 4 });
  expect(review().longestBySpan).toMatchObject({ id: 'group', messages: 2, firstMessageAt: ts('2026-01-01T00:00:00Z'), lastMessageAt: ts('2026-11-01T00:00:00Z') });
});

test('does not reveal another account’s character via forged attribution', () => {
  message('spoof', { extra: { character_id: 'secret' } });
  expect(review().topCharacters).toEqual([]);
  expect(JSON.stringify(review())).not.toContain('Private');
});

test('does not assign unattributed group replies to the first group member', () => {
  message('unknown-speaker', { chat: 'group' });
  expect(review()).toMatchObject({ messages: 1, received: 1, characterCount: 0, topCharacters: [] });
});

test('handles malformed legacy JSON, absent swipes and selected legacy model metadata', () => {
  message('legacy', { swipes: ['one', 'two'], selected: 1, extra: { model: 'legacy' } });
  message('malformed');
  getDb().run(`UPDATE messages SET extra = '{bad', swipes = 'bad', swipe_dates = 'bad' WHERE id = 'malformed'`);
  expect(review()).toMatchObject({ messages: 2, swipes: 1, undatedSwipes: 1, modelReplies: 1, unknownModelReplies: 2 });
  expect(review().models).toEqual([{ name: 'legacy', replies: 1 }]);
});

test('sums per-version token usage without double-counting output or guessing missing input', () => {
  message('usage', { swipes: ['first', 'second', 'third'], extra: {
    usageBySwipe: [{ prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }, { prompt_tokens: 2000, completion_tokens: 0 }, null],
    tokenCountBySwipe: [999, 888, 75], usage: { prompt_tokens: 99999, completion_tokens: 99999 },
  } });
  message('legacy', { extra: { usage: { prompt_tokens: 600, completion_tokens: 80 }, tokenCount: 100 } });
  message('partial', { extra: { tokenCount: 40 } });
  message('invalid', { extra: { usageBySwipe: [{ prompt_tokens: '900', completion_tokens: -8 }], tokenCountBySwipe: [1e100] } });
  message('user-tokens', { user: true, extra: { tokenCount: 99999 } });
  expect(review().tokens).toMatchObject({ input: 3600, output: 295, total: 3895, completeVersions: 3, partialVersions: 2, unknownVersions: 1 });
  expect(review().tokens.monthly[5]).toBe(3895);
  expect(review().tokens.monthly.reduce((a, b) => a + b, 0)).toBe(3895);
});

test('attributes tokens to the version year, including alternates on old messages', () => {
  message('cross-year-usage', { date: '2025-12-31T23:00:00Z', swipes: ['old', 'new'], dates: [ts('2025-12-31T23:00:00Z'), ts('2026-03-02T12:00:00Z')], extra: { usageBySwipe: [{ prompt_tokens: 100, completion_tokens: 20 }, { prompt_tokens: 200, completion_tokens: 40 }] } });
  expect(review(2025).tokens).toMatchObject({ input: 100, output: 20, total: 120, completeVersions: 1 });
  expect(review().tokens).toMatchObject({ input: 200, output: 40, total: 240, completeVersions: 1 });
  expect(review().tokens.monthly[2]).toBe(240);
});

test('counts legacy snake-case token metadata only on the selected reply and respects scoped nulls', () => {
  message('imported', { selected: 1, swipes: ['a', 'b'], extra: { token_count: 150 } });
  message('scoped-null', { extra: { tokenCountBySwipe: [null], token_count: 999 } });
  message('invalid-legacy', { extra: { token_count: -1 } });
  expect(review().tokens).toMatchObject({ input: 0, output: 150, total: 150, partialVersions: 1, unknownVersions: 3 });
});

test('estimates API costs across Anthropic cache hits, OpenRouter exact cost, DeepSeek, Moonshot, free tiers, and unpriced fallbacks', () => {
  // Anthropic Claude Opus 4.5 ($5/M in, $25/M out, $0.50/M cache read): 900k cached + 100k uncached = 1M prompt, 100k output
  // Actual = $0.50 + $0.45 + $2.50 = $3.45; uncached list = $5.00 + $2.50 = $7.50
  message('anthropic-cached', {
    extra: {
      generationMetricsBySwipe: [{ model: 'claude-opus-4-5-20251101', provider: 'anthropic' }],
      usageBySwipe: [{
        prompt_tokens: 1_000_000,
        completion_tokens: 100_000,
        provider_raw: { input_tokens: 100_000, cache_read_input_tokens: 900_000, output_tokens: 100_000 },
      }],
    },
  });
  // OpenRouter with exact recorded gateway cost ($0.42) on moonshotai/kimi-k3.1-pro
  message('openrouter-exact', {
    extra: {
      generationMetricsBySwipe: [{ model: 'moonshotai/kimi-k3.1-pro', provider: 'openrouter' }],
      usageBySwipe: [{ prompt_tokens: 200_000, completion_tokens: 50_000, provider_raw: { cost: 0.42 } }],
    },
  });
  // Direct DeepSeek V4 Pro ($1.32/M in, $3.96/M out): 500k in ($0.66) + 250k out ($0.99) = $1.65
  message('deepseek-direct', {
    extra: {
      generationMetricsBySwipe: [{ model: 'deepseek-v4-pro', provider: 'deepseek' }],
      usageBySwipe: [{ prompt_tokens: 500_000, completion_tokens: 250_000 }],
    },
  });
  // Free OpenRouter tier ($0) + local Ollama ($0)
  message('free-tier', {
    extra: {
      generationMetricsBySwipe: [{ model: 'google/gemma-4-31b-it:free', provider: 'openrouter' }],
      usageBySwipe: [{ prompt_tokens: 100_000, completion_tokens: 20_000 }],
    },
  });
  message('local-ollama', {
    extra: {
      generationMetricsBySwipe: [{ model: 'custom-local-70b', provider: 'ollama' }],
      usageBySwipe: [{ prompt_tokens: 100_000, completion_tokens: 20_000 }],
    },
  });
  // Unrecognized / missing model token count -> tracked separately in unpricedVersions / unpricedFallbackUsd
  message('unattributed', { extra: { tokenCount: 100_000 } });

  const cost = review().tokens.estimatedCost;
  expect(cost.pricedVersions).toBe(5);
  expect(cost.exactCostVersions).toBe(1);
  expect(cost.unpricedVersions).toBe(1);
  expect(cost.usd).toBeCloseTo(3.45 + 0.42 + 1.65, 5);
  expect(cost.uncachedUsd).toBeGreaterThan(cost.usd + 3.5);
  expect(cost.unpricedFallbackUsd).toBeCloseTo(0.75, 5);
  expect(cost.byModel[0]).toMatchObject({ name: 'claude-opus-4-5-20251101', usd: 3.45, tokens: 1_100_000 });
  expect(cost.byModel.map(m => m.name).slice(0, 3)).toEqual([
    'claude-opus-4-5-20251101',
    'deepseek-v4-pro',
    'moonshotai/kimi-k3.1-pro',
  ]);
});

test('streaks follow sent-message calendar days across DST and exclude reply-only days', () => {
  for (const [id, date] of Object.entries({ a: '2026-03-07T17:00:00Z', b: '2026-03-08T16:00:00Z', c: '2026-03-09T16:00:00Z', d: '2026-03-11T16:00:00Z' })) message(id, { date, user: true });
  message('duplicate-day', { user: true, date: '2026-03-09T18:00:00Z' });
  message('incoming-only', { date: '2026-03-10T16:00:00Z' });
  expect(review(2026, 'America/New_York').rhythm).toMatchObject({ longestStreak: 3, streakStart: '2026-03-07', streakEnd: '2026-03-09', busiestDay: { date: '2026-03-09', messages: 2 }, peakHour: 12 });
  expect(review(2026, 'America/New_York').rhythm.sentByHour[12]).toBe(4);
});

test('midnight and peak-hour counts use the requested zone and exclude alternate navigation', () => {
  message('midnight', { user: true, date: '2026-06-02T04:15:00Z' });
  message('night', { user: true, date: '2026-06-02T08:30:00Z' });
  message('five', { user: true, date: '2026-06-02T09:00:00Z' });
  message('reply', { swipes: ['a', 'b', 'c'], date: '2026-06-02T04:30:00Z' });
  const data = review(2026, 'America/New_York');
  expect(data.rhythm).toMatchObject({ longestStreak: 1, lateNightMessages: 2, peakHour: 0, busiestDay: { date: '2026-06-02', messages: 4 } });
  expect(data.rhythm.sentByHour.reduce((a, b) => a + b, 0)).toBe(3);
  expect(review(2025).rhythm).toMatchObject({ longestStreak: 0, streakStart: null, streakEnd: null, busiestDay: null, peakHour: null });
});

test('endpoint validates year and timezone and disables caching', async () => {
  for (const query of ['year=banana', 'year=1969', 'year=9999', 'year=2025.5', 'timeZone=Nope/Nowhere']) expect((await app.request(`/?${query}`)).status).toBe(400);
  message('owned');
  const response = await app.request('/?year=2025&timeZone=UTC');
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({ year: 2025, messages: 0, topCharacters: [], longestByMessages: null, longestBySpan: null });
});

test('report deadlines return a retryable report error rather than an ambiguous database-write outcome', async () => {
  const failure = spyOn(reports, 'getYearInReviewAsync').mockRejectedValue(new reports.YearInReviewError('Review deadline', 'YEAR_IN_REVIEW_TIMEOUT'));
  try {
    const response = await app.request('/?year=2025');
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('10');
    expect(await response.json()).toMatchObject({ code: 'YEAR_IN_REVIEW_TIMEOUT' });
  } finally { failure.mockRestore(); }
});
