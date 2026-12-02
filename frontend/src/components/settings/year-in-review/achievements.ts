import type { YearInReview } from '@/api/year-in-review'

export type ReviewBadgeId = 'streak' | 'worlds' | 'director' | 'tokens' | 'night' | 'models' | 'beginning'
export interface ReviewBadge { id: ReviewBadgeId; title: string; detail: string }

/** Personal milestones, never a fabricated percentile or comparison to others. */
export function reviewBadges(data: YearInReview): ReviewBadge[] {
  const badges: ReviewBadge[] = []
  if (data.rhythm.longestStreak >= 7) badges.push({ id: 'streak', title: 'Series Regular', detail: `${data.rhythm.longestStreak} consecutive days sending messages` })
  if (data.characterCount >= 10) badges.push({ id: 'worlds', title: 'World Hopper', detail: `${data.characterCount} characters in your orbit` })
  if (data.swipes >= 100) badges.push({ id: 'director', title: 'Plot-Twist Pro', detail: `${data.swipes.toLocaleString()} alternate takes` })
  if (data.tokens.output >= 100_000) badges.push({ id: 'tokens', title: 'Lore Collector', detail: `${data.tokens.output.toLocaleString()} recorded output tokens` })
  if (data.sent > 0 && data.rhythm.lateNightMessages / data.sent >= 0.2) badges.push({ id: 'night', title: 'After-Hours Author', detail: `${Math.round(data.rhythm.lateNightMessages / data.sent * 100)}% of your messages sent from midnight to 5 AM` })
  if (data.modelCount >= 5) badges.push({ id: 'models', title: 'Model Explorer', detail: `${data.modelCount} recorded models tried` })
  if (!badges.length && data.messages > 0) badges.push({ id: 'beginning', title: 'Story Starter', detail: 'Every universe begins with a conversation' })
  return badges
}
