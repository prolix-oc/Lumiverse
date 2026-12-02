import { expect, test } from 'bun:test'
import { makeReviewDemo } from './demo'
import { reviewBadges } from './achievements'

test('badges describe only earned personal milestones, including threshold boundaries', () => {
  const data = makeReviewDemo(2026)
  data.rhythm.longestStreak = 6
  data.characterCount = 9
  data.swipes = 99
  data.tokens.output = 99_999
  data.modelCount = 4
  data.sent = 100
  data.rhythm.lateNightMessages = 19
  expect(reviewBadges(data).map(badge => badge.id)).toEqual(['beginning'])
  data.rhythm.longestStreak++
  data.characterCount++
  data.swipes++
  data.tokens.output++
  data.modelCount++
  data.rhythm.lateNightMessages++
  expect(reviewBadges(data).map(badge => badge.id)).toEqual(['streak', 'worlds', 'director', 'tokens', 'night', 'models'])
  data.sent = 0
  expect(reviewBadges(data).some(badge => badge.id === 'night')).toBe(false)
})

test('fictional demo remains internally consistent across the chart and token coverage', () => {
  const data = makeReviewDemo(2026)
  expect(data.monthlyMessages.reduce((a, b) => a + b, 0)).toBe(data.messages)
  expect(data.rhythm.sentByHour.reduce((a, b) => a + b, 0)).toBe(data.sent)
  expect(data.tokens.monthly.reduce((a, b) => a + b, 0)).toBe(data.tokens.total)
  expect(data.tokens.total).toBe(data.tokens.input + data.tokens.output)
  expect(data.tokens.completeVersions + data.tokens.partialVersions + data.tokens.unknownVersions).toBe(data.received + data.swipes)
})
