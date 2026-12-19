/// <reference types="bun-types" />

import { describe, expect, test } from 'bun:test'
import { shouldAdjustMessageListScrollOnResize } from './messageListScrollAdjust'

describe('shouldAdjustMessageListScrollOnResize', () => {
  test.each([-46, 46])('preserves finished visible text below a cold row resolving inside the viewport (delta %s)', delta => {
    const input = {
      delta, itemStart: 1400, itemEnd: 1700, scrollOffset: 1350,
      scrollDirection: 'backward' as const, hasMeasuredSize: true,
      isPinned: false, isStreamingTail: false,
    }
    expect(shouldAdjustMessageListScrollOnResize(input)).toBe(false)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, isAboveVisibleAnchor: true })).toBe(true)
  })

  test('does not adjust when an unpinned streaming tail grows across the viewport top', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 48,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: true,
    })).toBe(false)
  })

  test('does not adjust when regeneration initially shrinks an unpinned row across the viewport top', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: -420,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: true,
    })).toBe(false)
  })

  test('does not adjust an unpinned viewport inside a replaced swipe variant', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: -240,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isSwipeVariantChange: true,
    })).toBe(false)
  })

  test('keeps compensation when a replaced swipe is wholly above the viewport', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: -240,
      itemStart: 800,
      itemEnd: 1100,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isSwipeVariantChange: true,
    })).toBe(true)
  })

  test('only compensates the full height of a measured row wholly above the viewport', () => {
    const input = {
      delta: 48,
      itemStart: 1200,
      itemEnd: 1300,
      scrollOffset: 1350,
      scrollDirection: 'forward' as const,
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
    }
    expect(shouldAdjustMessageListScrollOnResize(input)).toBe(true)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, itemEnd: 1700 })).toBe(false)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, hasReadingAnchor: true })).toBe(false)
  })

  test('preserves first-measurement compensation while scrolling backward', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 48,
      itemStart: 1200,
      itemEnd: 1300,
      scrollOffset: 1350,
      scrollDirection: 'backward',
      hasMeasuredSize: false,
      isPinned: false,
      isStreamingTail: false,
    })).toBe(true)
  })

  test('skips remeasurement compensation while scrolling backward', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 48,
      itemStart: 1200,
      itemEnd: 1300,
      scrollOffset: 1350,
      scrollDirection: 'backward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
    })).toBe(false)
  })

  test('preserves the viewport for programmatic content reflow while scrolling backward', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 420,
      itemStart: 900,
      itemEnd: 1200,
      scrollOffset: 1350,
      scrollDirection: 'backward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isProgrammaticContentReflow: true,
    })).toBe(true)
  })

  test('does not compensate programmatic reflow below the viewport anchor', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 420,
      itemStart: 1400,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'backward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isProgrammaticContentReflow: true,
    })).toBe(false)
  })

  test('keeps the unpinned streaming-tail exception during programmatic reflow', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 180,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'backward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: true,
      isProgrammaticContentReflow: true,
    })).toBe(false)
  })

  test.each([-4569, 4569])('does not move an unpinned reader inside a warm reflow (delta %s)', delta => {
    const input = {
      delta, itemStart: 18500, itemEnd: 28964, scrollOffset: 26361,
      scrollDirection: 'forward' as const, hasMeasuredSize: true,
      isPinned: false, isStreamingTail: false, isProgrammaticContentReflow: true,
      isWarmDisplayReflow: true,
    }
    expect(shouldAdjustMessageListScrollOnResize(input)).toBe(false)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, isAboveVisibleAnchor: true })).toBe(false)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, isWarmDisplayReflow: false })).toBe(true)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, isPinned: true })).toBe(true)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, hasMeasuredSize: false })).toBe(true)
  })

  test.each(['forward', 'backward'] as const)('warm reflow wholly above or below the reader (%s)', scrollDirection => {
    const input = {
      delta: -600, itemStart: 1000, itemEnd: 2000, scrollOffset: 3000,
      scrollDirection, hasMeasuredSize: true, isPinned: false,
      isStreamingTail: false, isProgrammaticContentReflow: true, isWarmDisplayReflow: true,
    }
    expect(shouldAdjustMessageListScrollOnResize(input)).toBe(true)
    expect(shouldAdjustMessageListScrollOnResize({ ...input, itemStart: 4000, itemEnd: 5000 })).toBe(false)
  })

  test('does not compensate remeasurement of the focused editable row', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 48,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isFocusedEditableRow: true,
    })).toBe(false)
  })

  test('does not compensate remeasurement of a user-toggled collapsible row', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: -180,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: true,
      isPinned: false,
      isStreamingTail: false,
      isUserToggledCollapsibleRow: true,
    })).toBe(false)
  })

  test('keeps first-measure compensation when the editable row initially mounts', () => {
    expect(shouldAdjustMessageListScrollOnResize({
      delta: 320,
      itemStart: 1200,
      itemEnd: 1700,
      scrollOffset: 1350,
      scrollDirection: 'forward',
      hasMeasuredSize: false,
      isPinned: false,
      isStreamingTail: false,
      isFocusedEditableRow: true,
    })).toBe(true)
  })
})
