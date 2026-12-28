/**
 * Seasonal Holiday Card Easter egg utilities:
 * - Local calendar date gating (Dec 1 – Jan 7)
 * - Per-season discovery persistence (calms the visual cue after first open)
 * - Hidden Command Palette query matcher (zero leakage on ordinary queries)
 * - Synthesized Web Audio celesta chime (opt-in on user click, zero asset bloat)
 */

export const HOLIDAY_CARD_MODAL_ID = 'holidayCard'

const SEEN_STORAGE_PREFIX = 'lumiverse:holiday-card-seen-'

/**
 * Holiday keywords that unlock the hidden Command Palette entry.
 * Entries with `minPrefix` longer than 4 avoid colliding with everyday
 * Lumiverse commands like "loom" (Loom Builder) or "pro*" (Prompt / Profile / Provider).
 */
const HOLIDAY_QUERY_PATTERNS: ReadonlyArray<{ keyword: string; minPrefix: number }> = [
  { keyword: 'holiday', minPrefix: 4 },
  { keyword: 'holidays', minPrefix: 4 },
  { keyword: 'christmas', minPrefix: 4 },
  { keyword: 'xmas', minPrefix: 4 },
  { keyword: 'merry', minPrefix: 4 },
  { keyword: 'prolix', minPrefix: 5 },
  { keyword: 'loommas', minPrefix: 5 },
  { keyword: 'festive', minPrefix: 4 },
  { keyword: 'santa', minPrefix: 4 },
  { keyword: 'snow', minPrefix: 4 },
  { keyword: 'snowflake', minPrefix: 4 },
  { keyword: 'snowfall', minPrefix: 4 },
  { keyword: 'yuletide', minPrefix: 4 },
  { keyword: 'yule', minPrefix: 4 },
  { keyword: 'noel', minPrefix: 4 },
  { keyword: 'jingle', minPrefix: 4 },
  { keyword: 'mistletoe', minPrefix: 4 },
  { keyword: 'unwrap', minPrefix: 4 },
  { keyword: 'hohoho', minPrefix: 4 },
  { keyword: 'ho ho ho', minPrefix: 5 },
  { keyword: 'easter egg', minPrefix: 6 },
]

/**
 * Active from December 1 through January 7 in the user's local timezone.
 */
export function isHolidayCardSeason(now: Date = new Date()): boolean {
  const month = now.getMonth()
  const day = now.getDate()
  return month === 11 || (month === 0 && day <= 7)
}

/**
 * Anchor year for a holiday season so December 2026 and Jan 1–7, 2027 share
 * one postmark year and one "seen" storage key.
 */
export function holidayCardSeasonYear(now: Date = new Date()): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()
}

export function hasSeenHolidayCard(now: Date = new Date()): boolean {
  try {
    return localStorage.getItem(`${SEEN_STORAGE_PREFIX}${holidayCardSeasonYear(now)}`) === '1'
  } catch {
    return false
  }
}

export function markHolidayCardSeen(now: Date = new Date()): void {
  try {
    localStorage.setItem(`${SEEN_STORAGE_PREFIX}${holidayCardSeasonYear(now)}`, '1')
  } catch {
    // Private browsing or blocked storage — non-fatal.
  }
}

/**
 * Returns true only when the Command Palette query intentionally targets a
 * holiday keyword (never empty queries, never "loom" / "prompt" / "card").
 */
export function matchesHolidayCommandQuery(rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase().replace(/\s+/g, ' ')
  if (q.length < 4) return false

  for (const { keyword, minPrefix } of HOLIDAY_QUERY_PATTERNS) {
    if (q.includes(keyword)) return true
    if (q.length >= minPrefix && keyword.startsWith(q)) return true
  }
  return false
}

/**
 * Play a gentle 6-note synthesized celesta/music-box holiday arpeggio.
 * Invoked only on explicit user button press so audio never startles anyone.
 */
export function playHolidayChime(): void {
  if (typeof window === 'undefined') return
  const AudioContextClass = window.AudioContext
    || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextClass) return

  try {
    const ctx = new AudioContextClass()
    const now = ctx.currentTime
    // Warm D-major 9th winter music-box phrase: D5 F#5 A5 D6 E6 A5
    const notes = [587.33, 739.99, 880.0, 1174.66, 1318.51, 880.0]
    const step = 0.19

    notes.forEach((freq, index) => {
      const start = now + index * step
      const duration = index === notes.length - 1 ? 1.5 : 0.95

      const fundamental = ctx.createOscillator()
      const shimmer = ctx.createOscillator()
      const gain = ctx.createGain()
      const shimmerGain = ctx.createGain()

      fundamental.type = 'sine'
      fundamental.frequency.setValueAtTime(freq, start)

      shimmer.type = 'triangle'
      shimmer.frequency.setValueAtTime(freq * 2, start)

      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.linearRampToValueAtTime(0.055, start + 0.018)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)

      shimmerGain.gain.setValueAtTime(0.0001, start)
      shimmerGain.gain.linearRampToValueAtTime(0.012, start + 0.014)
      shimmerGain.gain.exponentialRampToValueAtTime(0.0001, start + duration * 0.6)

      fundamental.connect(gain)
      shimmer.connect(shimmerGain)
      shimmerGain.connect(gain)
      gain.connect(ctx.destination)

      fundamental.start(start)
      shimmer.start(start)
      fundamental.stop(start + duration + 0.05)
      shimmer.stop(start + duration + 0.05)
    })

    window.setTimeout(() => {
      if (ctx.state !== 'closed') void ctx.close().catch(() => {})
    }, Math.ceil((notes.length * step + 1.8) * 1000))
  } catch {
    // Ignore blocked audio contexts silently.
  }
}
