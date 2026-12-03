import type { YearInReview } from '@/api/year-in-review'

/** Fictional preview only. Never persisted or mixed into account statistics. */
export function makeReviewDemo(year: number): YearInReview {
  const start = Date.UTC(year, 0, 4, 20, 14) / 1000
  const end = Date.UTC(year, 10, 28, 2, 36) / 1000
  const longest = { id: 'demo', name: 'Somewhere beyond the stars', characterName: 'Nova', messages: 1842, firstMessageAt: start, lastMessageAt: end }
  return {
    year, timeZone: 'UTC', availableYears: [year], generatedAt: Date.now() / 1000,
    messages: 24816, sent: 12108, received: 12708, chats: 86, activeDays: 214,
    monthlyMessages: [820, 1210, 1806, 2400, 1912, 2510, 3260, 1840, 2180, 2860, 2918, 1100],
    topCharacters: [
      { id: 'nova', name: 'Nova', imageId: null, replies: 4208 },
      { id: 'atlas', name: 'Atlas', imageId: null, replies: 2840 },
      { id: 'cleo', name: 'Cleo', imageId: null, replies: 1926 },
      { id: 'rowan', name: 'Rowan', imageId: null, replies: 1408 },
      { id: 'luna', name: 'Luna', imageId: null, replies: 986 },
    ],
    characterCount: 32, models: [{ name: 'claude-sonnet-4.5', replies: 9804 }, { name: 'gemini-2.5-pro', replies: 3206 }, { name: 'gpt-4.1', replies: 1764 }],
    modelReplies: 14774, unknownModelReplies: 362, swipes: 2428, undatedSwipes: 0,
    modelCount: 8,
    tokens: {
      input: 47618320, output: 6842910, total: 54461230, completeVersions: 13480, partialVersions: 1120, unknownVersions: 536,
      monthly: [1500000, 2300000, 3700000, 5200000, 4100000, 5300000, 7200000, 3900000, 4400000, 6500000, 7900000, 2461230],
      estimatedCost: {
        usd: 148.6,
        uncachedUsd: 218.4,
        pricedVersions: 14600,
        unpricedVersions: 0,
        exactCostVersions: 0,
        unpricedFallbackUsd: 0,
        byModel: [
          { name: 'claude-sonnet-4.5', usd: 112.4, tokens: 34200000 },
          { name: 'gemini-2.5-pro', usd: 23.8, tokens: 12400000 },
          { name: 'gpt-4.1', usd: 12.4, tokens: 7861230 },
        ],
      },
    },
    rhythm: { longestStreak: 28, streakStart: `${year}-07-03`, streakEnd: `${year}-07-30`, busiestDay: { date: `${year}-07-18`, messages: 486 },
      sentByHour: [450, 300, 150, 88, 40, 20, 30, 80, 180, 320, 400, 500, 550, 480, 450, 500, 600, 700, 850, 1100, 1350, 1600, 980, 390], peakHour: 21, lateNightMessages: 1028 },
    longestByMessages: longest,
    longestBySpan: { ...longest, id: 'demo-span', name: 'The story we kept coming back to', messages: 986, firstMessageAt: Date.UTC(year, 0, 1, 9, 30) / 1000, lastMessageAt: Date.UTC(year, 11, 1, 23, 47) / 1000 },
  }
}
