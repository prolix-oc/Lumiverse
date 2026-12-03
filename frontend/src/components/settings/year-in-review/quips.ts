export type ReviewQuipMetric = 'tokens' | 'messages' | 'swipes' | 'streak' | 'cost'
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
  cost: [
    [10_000, 'tenThousand', 'Hollywood called. Your universe needs completion insurance and a stunt coordinator.'],
    [2_500, 'twentyFiveHundred', 'Roughly an indie film festival budget—except you directed every single scene.'],
    [1_000, 'thousand', 'A weekend flight to Paris, or twelve months of immaculate slow-burn tension.'],
    [500, 'fiveHundred', 'You are officially executive-producing a prestige cable miniseries.'],
    [200, 'twoHundred', 'Somewhere, a datacenter GPU has your main character’s name on its heatsink.'],
    [100, 'hundred', 'Triple-digit lore energy. Cheaper than therapy, pricier than a library card.'],
    [50, 'fifty', 'About one AAA video game—with infinitely more dialogue branches.'],
    [20, 'twenty', 'Roughly a movie ticket and large popcorn for a story that ran all year.'],
    [5, 'five', 'One artisanal iced latte’s worth of pure narrative chaos.'],
    [1, 'one', 'Vending-machine money for a whole pocket universe. Bargain of the year.'],
    [0.01, 'cents', 'Couch-cushion change for an entire recurring cast.'],
    [0, 'free', 'Zero dollars on the tab. Free tiers and local silicon carried the whole franchise.'],
  ],
}

export function reviewQuip(metric: ReviewQuipMetric, value: number): ReviewQuip | null {
  if (!Number.isFinite(value)) return null
  const tier = tiers[metric].find(([minimum]) => value >= minimum)
  return tier ? { id: `${metric}.${tier[1]}`, text: tier[2] } : null
}
