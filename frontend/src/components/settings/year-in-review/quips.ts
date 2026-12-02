export type ReviewQuipMetric = 'tokens' | 'messages' | 'swipes' | 'streak'
export interface ReviewQuip { id: string; text: string }

// Highest qualifying tier wins. Keep the copy stable across replays and exports.
const tiers: Record<ReviewQuipMetric, ReadonlyArray<readonly [number, string, string]>> = {
  tokens: [
    [1_000_000_000_000, 'trillion', 'The universe called. It wants its lore back.'],
    [100_000_000_000, 'hundredBillion', 'Your lore now requires its own search engine.'],
    [10_000_000_000, 'tenBillion', 'At this point, the lore needs a zoning permit.'],
    [1_000_000_000, 'billion', 'A billion tokens later, “one quick chat” remains the official story.'],
    [100_000_000, 'hundredMillion', 'Your plot has subplots. Those subplots have subplots.'],
    [10_000_000, 'tenMillion', 'Somewhere along the way, this became a franchise.'],
    [1_000_000, 'million', 'That’s a lot of lore for “just one more reply.”'],
  ],
  messages: [
    [1_000_000, 'million', 'The scroll bar is applying for a supporting role.'],
    [100_000, 'hundredThousand', 'At this point, “previously on…” needs its own episode.'],
    [50_000, 'fiftyThousand', 'Your conversations have entered their extended universe era.'],
    [10_000, 'tenThousand', 'The chat log would like to thank its recurring cast.'],
    [1_000, 'thousand', '“One more message” had a very good year.'],
  ],
  swipes: [
    [100_000, 'hundredThousand', 'Somewhere in there is every possible ending.'],
    [10_000, 'tenThousand', 'The director’s cut now has a director’s cut.'],
    [1_000, 'thousand', 'You didn’t just find plot twists. You auditioned them.'],
    [100, 'hundred', 'The first draft was merely a suggestion.'],
  ],
  streak: [
    [365, 'year', 'This is less a streak and more a series commitment.'],
    [180, 'halfYear', 'At this point, you’re in the opening credits.'],
    [90, 'season', 'A full season of showing up. Renewed, obviously.'],
    [30, 'month', 'Your story has a standing appointment.'],
    [7, 'week', 'Same time tomorrow? Apparently, yes.'],
  ],
}

export function reviewQuip(metric: ReviewQuipMetric, value: number): ReviewQuip | null {
  if (!Number.isFinite(value)) return null
  const tier = tiers[metric].find(([minimum]) => value >= minimum)
  return tier ? { id: `${metric}.${tier[1]}`, text: tier[2] } : null
}
