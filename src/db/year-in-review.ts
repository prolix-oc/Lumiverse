import type { Database } from "bun:sqlite";
import { BENCHMARK_FALLBACK_RATE, estimateVersionTokenCost } from "../shared/model-pricing";
import type { ReviewChat, ReviewCharacter, ReviewModelCost, YearInReview } from "../shared/year-in-review";

/** Accept seconds and older imported millisecond dates; never substitute import time. */
function seconds(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value > 100_000_000_000 ? value / 1000 : value;
}

interface ReviewRow {
  is_user: number; send_date: number; has_content: number; swipe_id: number;
  fields: string; swipe_dates: string; version_content: string;
}
interface ChatRow { id: string; name: string; character_id: string | null; flags: string }
interface CharacterRow { id: string; name: string; image_id: string | null }

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Runs on an isolated read-only connection. Message bodies never leave SQLite. */
export function getYearInReviewWithDb(db: Database, userId: string, year: number, timeZone: string, now = Date.now()): YearInReview {
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dateKey = (date: number) => calendar.format(new Date(date * 1000));
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
  const result: YearInReview = {
    year, timeZone, generatedAt: Math.floor(now / 1000), availableYears: [], messages: 0,
    sent: 0, received: 0, chats: 0, activeDays: 0, monthlyMessages: Array(12).fill(0),
    topCharacters: [], characterCount: 0, models: [], modelReplies: 0, unknownModelReplies: 0,
    swipes: 0, undatedSwipes: 0, longestByMessages: null, longestBySpan: null,
    modelCount: 0,
    tokens: {
      input: 0, output: 0, total: 0, completeVersions: 0, partialVersions: 0, unknownVersions: 0, monthly: Array(12).fill(0),
      estimatedCost: { usd: 0, uncachedUsd: 0, pricedVersions: 0, unpricedVersions: 0, exactCostVersions: 0, unpricedFallbackUsd: 0, byModel: [] },
    },
    rhythm: { longestStreak: 0, streakStart: null, streakEnd: null, busiestDay: null, sentByHour: Array(24).fill(0), peakHour: null, lateNightMessages: 0 },
  };
  const years = new Set<number>();
  const days = new Set<string>();
  const sentDays = new Set<string>();
  const messagesByDay = new Map<string, number>();
  const chats = new Map<string, ReviewChat>();
  const characters = new Map<string, ReviewCharacter>();
  const models = new Map<string, number>();
  const modelCosts = new Map<string, ReviewModelCost>();
  const characterStatement = db.query('SELECT id, name, image_id FROM characters WHERE user_id = ?');
  const chatStatement = db.query(`SELECT id, name, character_id,
    json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, '$.temporary', '$.group') AS flags
    FROM chats WHERE user_id = ? ORDER BY id`);
  // One multi-path extraction per message, rather than reparsing the entire
  // (potentially very large) extra for every field of every swipe. Content
  // arrays are scanned only for nonempty flags; their text is never returned.
  const statement = db.query(`SELECT is_user, send_date, swipe_id, swipe_dates,
    length(trim(content)) > 0 AS has_content,
    json_extract(CASE WHEN json_valid(extra) THEN extra ELSE '{}' END,
      '$.character_id', '$.spindle_role', '$._loom_inject', '$.greeting',
      '$.generationMetricsBySwipe', '$.generationMetrics', '$.usageBySwipe', '$.usage',
      '$.tokenCountBySwipe', '$.tokenCount', '$.token_count', '$.model') AS fields,
    CASE WHEN is_user THEN '[]' ELSE
      (SELECT json_group_array(CASE WHEN v.type = 'text' THEN length(trim(v.value)) > 0 ELSE 0 END)
       FROM json_each(CASE WHEN json_valid(swipes) AND json_type(swipes) = 'array' AND json_array_length(swipes) > 0
         THEN swipes ELSE json_array(content) END) v) END AS version_content
    FROM messages WHERE chat_id = ?`);
  try {
    const ownedCharacters = new Map((characterStatement.all(userId) as CharacterRow[]).map(character => [character.id, character]));
    for (const chatRow of chatStatement.iterate(userId) as Iterable<ChatRow>) {
      const [temporary, group] = JSON.parse(chatRow.flags);
      if (temporary === true || temporary === 1) continue;
      for (const row of statement.iterate(chatRow.id) as Iterable<ReviewRow>) {
        const [speaker, role, injected, greeting, metricsBySwipe, legacyMetrics, usageBySwipe, legacyUsage, tokensBySwipe, legacyTokens, snakeTokens, legacyModel] = JSON.parse(row.fields);
        // Visibility controls prompt/memory eligibility, not whether a saved
        // conversation happened. Extensions can hide old turns when compacting
        // context; retain those turns and their recorded per-version usage.
        if (role === 'system' || injected || greeting) continue;
        const attributedId = (typeof speaker === 'string' && speaker) || (!group ? chatRow.character_id : null);
        const character = attributedId ? ownedCharacters.get(attributedId) : undefined;
        const sentAt = seconds(row.send_date);
        const validMessageDate = sentAt !== null && sentAt * 1000 <= now;
        const key = validMessageDate ? dateKey(sentAt) : null;
        if (row.has_content && key) {
          const messageYear = Number(key.slice(0, 4));
          years.add(messageYear);
          if (messageYear === year) {
            result.messages++;
            if (row.is_user) result.sent++; else result.received++;
            days.add(key);
            messagesByDay.set(key, (messagesByDay.get(key) || 0) + 1);
            if (row.is_user) {
              sentDays.add(key);
              const hour = Number(clock.format(new Date(sentAt! * 1000)));
              result.rhythm.sentByHour[hour]++;
              if (hour < 5) result.rhythm.lateNightMessages++;
            }
            result.monthlyMessages[Number(key.slice(5, 7)) - 1]++;
            let chat = chats.get(chatRow.id);
            if (!chat) {
              chat = { id: chatRow.id, name: chatRow.name, characterName: group ? 'Group chat' : character?.name || 'Chat', messages: 0, firstMessageAt: sentAt!, lastMessageAt: sentAt! };
              chats.set(chatRow.id, chat);
            }
            chat.messages++;
            chat.firstMessageAt = Math.min(chat.firstMessageAt, sentAt!);
            chat.lastMessageAt = Math.max(chat.lastMessageAt, sentAt!);
            if (!row.is_user && character) {
              const ranked = characters.get(character.id) || { id: character.id, name: character.name, imageId: character.image_id, replies: 0 };
              ranked.replies++;
              characters.set(ranked.id, ranked);
            }
          }
        }
        if (row.is_user) continue;
        const versionContent: number[] = JSON.parse(row.version_content);
        let dates: unknown;
        try { dates = JSON.parse(row.swipe_dates); } catch { dates = []; }
        for (let index = 0; index < versionContent.length; index++) {
          if (!versionContent[index]) continue;
          const recordedAt = seconds(Array.isArray(dates) ? dates[index] : null);
          const date = recordedAt ?? sentAt;
          if (date === null || date * 1000 > now) continue;
          const versionKey = date === sentAt && key ? key : dateKey(date);
          const versionYear = Number(versionKey.slice(0, 4));
          years.add(versionYear);
          if (versionYear !== year) continue;
          if (index > 0) {
            result.swipes++;
            if (recordedAt === null) result.undatedSwipes++;
          }
          const metrics = Array.isArray(metricsBySwipe) ? metricsBySwipe[index] : index === row.swipe_id ? legacyMetrics : null;
          const rawModel = metrics?.model ?? (index === row.swipe_id && !Array.isArray(metricsBySwipe) ? legacyModel : null);
          const model = typeof rawModel === 'string' ? rawModel.trim() : '';
          if (model) {
            models.set(model, (models.get(model) || 0) + 1);
            result.modelReplies++;
          } else result.unknownModelReplies++;
          // Usage is scoped to a saved version. Do not add tokenCount a second
          // time when provider output usage is available. It may itself be a
          // tokenizer fallback, and is deliberately described as recorded output.
          const usage = Array.isArray(usageBySwipe) ? usageBySwipe[index] : index === row.swipe_id ? legacyUsage : null;
          const recordedTokens = Array.isArray(tokensBySwipe) ? tokensBySwipe[index] : index === row.swipe_id ? legacyTokens ?? snakeTokens : null;
          const input = tokenCount(usage?.prompt_tokens);
          const providerOutput = tokenCount(usage?.completion_tokens);
          const output = providerOutput ?? tokenCount(recordedTokens);
          if (input !== null || output !== null) {
            result.tokens.input += input ?? 0;
            result.tokens.output += output ?? 0;
            result.tokens.monthly[Number(versionKey.slice(5, 7)) - 1] += (input ?? 0) + (output ?? 0);
            if (input !== null && providerOutput !== null) result.tokens.completeVersions++;
            else result.tokens.partialVersions++;
            const rawProvider = metrics?.provider;
            const provider = typeof rawProvider === 'string' ? rawProvider.trim() : '';
            const providerRaw = usage && typeof usage === 'object' && usage.provider_raw && typeof usage.provider_raw === 'object'
              ? usage.provider_raw as Record<string, unknown>
              : null;
            const costCalc = estimateVersionTokenCost(input ?? 0, output ?? 0, model, provider, providerRaw);
            if (costCalc) {
              result.tokens.estimatedCost.usd += costCalc.usd;
              result.tokens.estimatedCost.uncachedUsd += costCalc.uncachedUsd;
              result.tokens.estimatedCost.pricedVersions++;
              if (costCalc.exactGatewayCost) result.tokens.estimatedCost.exactCostVersions++;
              if (model) {
                const entry = modelCosts.get(model) || { name: model, usd: 0, tokens: 0 };
                entry.usd += costCalc.usd;
                entry.tokens += (input ?? 0) + (output ?? 0);
                modelCosts.set(model, entry);
              }
            } else {
              result.tokens.estimatedCost.unpricedVersions++;
              result.tokens.estimatedCost.unpricedFallbackUsd += (
                (input ?? 0) * BENCHMARK_FALLBACK_RATE.inputPerMillion +
                (output ?? 0) * BENCHMARK_FALLBACK_RATE.outputPerMillion
              ) / 1_000_000;
            }
          } else result.tokens.unknownVersions++;
        }
      }
    }
  } finally { statement.finalize(); chatStatement.finalize(); characterStatement.finalize(); }
  result.availableYears = [...years].sort((a, b) => b - a);
  result.chats = chats.size;
  result.activeDays = days.size;
  result.characterCount = characters.size;
  result.modelCount = models.size;
  result.tokens.total = result.tokens.input + result.tokens.output;
  const roundUsd = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
  result.tokens.estimatedCost.usd = roundUsd(result.tokens.estimatedCost.usd);
  result.tokens.estimatedCost.uncachedUsd = roundUsd(result.tokens.estimatedCost.uncachedUsd);
  result.tokens.estimatedCost.unpricedFallbackUsd = roundUsd(result.tokens.estimatedCost.unpricedFallbackUsd);
  result.tokens.estimatedCost.byModel = [...modelCosts.values()]
    .map(entry => ({ ...entry, usd: roundUsd(entry.usd) }))
    .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens || a.name.localeCompare(b.name))
    .slice(0, 5);
  let streak = 0;
  let previousDay = -Infinity;
  let streakStart: string | null = null;
  for (const key of [...sentDays].sort()) {
    // Calendar-day ordinals avoid DST turning consecutive dates into 23/25h gaps.
    const day = Date.parse(`${key}T00:00:00Z`) / 86_400_000;
    streak = day === previousDay + 1 ? streak + 1 : 1;
    if (streak === 1) streakStart = key;
    if (streak > result.rhythm.longestStreak) {
      result.rhythm.longestStreak = streak;
      result.rhythm.streakStart = streakStart;
      result.rhythm.streakEnd = key;
    }
    previousDay = day;
  }
  for (const [date, messages] of [...messagesByDay].sort(([a], [b]) => a.localeCompare(b))) {
    if (!result.rhythm.busiestDay || messages > result.rhythm.busiestDay.messages) result.rhythm.busiestDay = { date, messages };
  }
  const peak = Math.max(...result.rhythm.sentByHour);
  if (peak > 0) result.rhythm.peakHour = result.rhythm.sentByHour.indexOf(peak);
  result.topCharacters = [...characters.values()].sort((a, b) => b.replies - a.replies || a.id.localeCompare(b.id)).slice(0, 5);
  result.models = [...models].map(([name, replies]) => ({ name, replies })).sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name)).slice(0, 5);
  for (const chat of [...chats.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!result.longestByMessages || chat.messages > result.longestByMessages.messages) result.longestByMessages = chat;
    const span = chat.lastMessageAt - chat.firstMessageAt;
    if (!result.longestBySpan || span > result.longestBySpan.lastMessageAt - result.longestBySpan.firstMessageAt) result.longestBySpan = chat;
  }
  return result;
}
