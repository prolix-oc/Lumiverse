import { expect, test } from 'bun:test'
import { makeReviewDemo } from './demo'
import { reviewBadges } from './achievements'
import { reviewQuip } from './quips'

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
  expect(data.tokens.estimatedCost.pricedVersions).toBe(data.tokens.completeVersions + data.tokens.partialVersions)
  expect(data.tokens.estimatedCost.byModel.reduce((sum, item) => sum + item.tokens, 0)).toBe(data.tokens.total)
  expect(Math.round(data.tokens.estimatedCost.byModel.reduce((sum, item) => sum + item.usd, 0) * 100) / 100).toBe(data.tokens.estimatedCost.usd)
  expect(reviewQuip('cost', data.tokens.estimatedCost.usd)?.id).toBe('cost.hundred')
  expect(reviewQuip('cost', 0)?.id).toBe('cost.free')
})
