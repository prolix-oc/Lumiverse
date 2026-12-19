export interface ReviewCharacter {
  id: string;
  name: string;
  imageId: string | null;
  replies: number;
}

export interface ReviewChat {
  id: string;
  name: string;
  characterName: string;
  messages: number;
  firstMessageAt: number;
  lastMessageAt: number;
}

export interface ReviewModelCost {
  name: string;
  usd: number;
  tokens: number;
}

export interface ReviewCostEstimate {
  usd: number;
  uncachedUsd: number;
  pricedVersions: number;
  unpricedVersions: number;
  exactCostVersions: number;
  unpricedFallbackUsd: number;
  byModel: ReviewModelCost[];
}

export interface YearInReview {
  year: number;
  timeZone: string;
  availableYears: number[];
  generatedAt: number;
  messages: number;
  sent: number;
  received: number;
  chats: number;
  activeDays: number;
  monthlyMessages: number[];
  topCharacters: ReviewCharacter[];
  characterCount: number;
  models: Array<{ name: string; replies: number }>;
  modelReplies: number;
  unknownModelReplies: number;
  swipes: number;
  undatedSwipes: number;
  modelCount: number;
  tokens: {
    input: number;
    output: number;
    total: number;
    completeVersions: number;
    partialVersions: number;
    unknownVersions: number;
    monthly: number[];
    estimatedCost: ReviewCostEstimate;
  };
  rhythm: {
    longestStreak: number;
    streakStart: string | null;
    streakEnd: string | null;
    busiestDay: { date: string; messages: number } | null;
    sentByHour: number[];
    peakHour: number | null;
    lateNightMessages: number;
  };
  longestByMessages: ReviewChat | null;
  longestBySpan: ReviewChat | null;
}
