import { beforeEach, describe, expect, test } from 'bun:test'
import {
  hasSeenHolidayCard,
  holidayCardSeasonYear,
  isHolidayCardSeason,
  markHolidayCardSeen,
  matchesHolidayCommandQuery,
} from './holidayCard'

describe('holidayCard seasonal date gating', () => {
  test('activates from December 1 through January 7 inclusive', () => {
    expect(isHolidayCardSeason(new Date(2026, 10, 30, 23, 59))).toBe(false)
    expect(isHolidayCardSeason(new Date(2026, 11, 1, 0, 0))).toBe(true)
    expect(isHolidayCardSeason(new Date(2026, 11, 24, 12, 0))).toBe(true)
    expect(isHolidayCardSeason(new Date(2026, 11, 31, 23, 59))).toBe(true)
    expect(isHolidayCardSeason(new Date(2027, 0, 1, 0, 0))).toBe(true)
    expect(isHolidayCardSeason(new Date(2027, 0, 7, 23, 59))).toBe(true)
    expect(isHolidayCardSeason(new Date(2027, 0, 8, 0, 0))).toBe(false)
    expect(isHolidayCardSeason(new Date(2026, 6, 4, 12, 0))).toBe(false)
  })

  test('shares one season year and seen flag across December and early January', () => {
    const dec = new Date(2026, 11, 24)
    const jan = new Date(2027, 0, 3)
    const nextSeason = new Date(2027, 11, 15)

    expect(holidayCardSeasonYear(dec)).toBe(2026)
    expect(holidayCardSeasonYear(jan)).toBe(2026)
    expect(holidayCardSeasonYear(nextSeason)).toBe(2027)

    expect(hasSeenHolidayCard(dec)).toBe(false)
    markHolidayCardSeen(dec)
    expect(hasSeenHolidayCard(dec)).toBe(true)
    expect(hasSeenHolidayCard(jan)).toBe(true)
    expect(hasSeenHolidayCard(nextSeason)).toBe(false)
  })
})

describe('holidayCard hidden Command Palette query matching', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  test('stays hidden for empty queries and common Lumiverse search prefixes', () => {
    for (const query of ['', '   ', 'c', 'ca', 'card', 'loom', 'pro', 'prom', 'prof', 'prov', 'chat', 'settings', 'theme']) {
      expect(matchesHolidayCommandQuery(query), `query "${query}" should stay hidden`).toBe(false)
    }
  })

  test('unlocks on seasonal keywords and phrases', () => {
    for (const query of [
      'holiday',
      'Holidays',
      'holi',
      'christmas',
      'chri',
      'xmas',
      'merry',
      'Merry Christmas',
      'prolix',
      'proli',
      'loommas',
      'festive',
      'santa',
      'snow',
      'snowflake',
      'unwrap',
      'hohoho',
      'ho ho ho',
      'yule',
      'noel',
      'jingle',
      'mistletoe',
      'happy holidays',
    ]) {
      expect(matchesHolidayCommandQuery(query), `query "${query}" should unlock`).toBe(true)
    }
  })
})
