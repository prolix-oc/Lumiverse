import { describe, expect, test } from 'bun:test'
import {
  STORAGE_BANNER_RESURFACE_MS,
  readStorageBannerDismissedAt,
  shouldShowStorageBanner,
  writeStorageBannerDismissedAt,
} from './storageHealthBanner'

class MemoryStorage implements Storage {
  private data = new Map<string, string>()
  get length() { return this.data.size }
  clear() { this.data.clear() }
  getItem(key: string) { return this.data.get(key) ?? null }
  key(index: number) { return [...this.data.keys()][index] ?? null }
  removeItem(key: string) { this.data.delete(key) }
  setItem(key: string, value: string) { this.data.set(key, value) }
}

const NOW = 1_700_000_000_000

describe('storage health banner rules', () => {
  test('a healthy store never shows the banner', () => {
    expect(shouldShowStorageBanner({ degraded: false }, null, NOW)).toBe(false)
    expect(shouldShowStorageBanner({ degraded: false }, NOW - 10, NOW)).toBe(false)
  })

  test('an unreachable durable store shows it on the first probe', () => {
    expect(shouldShowStorageBanner({ degraded: true }, null, NOW)).toBe(true)
  })

  test('dismissing hides it for the snooze window only', () => {
    const dismissedAt = NOW
    expect(shouldShowStorageBanner({ degraded: true }, dismissedAt, NOW + 60_000)).toBe(false)
    expect(shouldShowStorageBanner({ degraded: true }, dismissedAt, NOW + STORAGE_BANNER_RESURFACE_MS - 1)).toBe(false)
  })

  test('a long outage brings the banner back', () => {
    expect(shouldShowStorageBanner({ degraded: true }, NOW, NOW + STORAGE_BANNER_RESURFACE_MS)).toBe(true)
  })

  test('a corrupt dismissal timestamp fails safe by showing the banner', () => {
    expect(shouldShowStorageBanner({ degraded: true }, Number.NaN, NOW)).toBe(true)
  })
})

describe('dismissal persistence', () => {
  test('round-trips through session storage', () => {
    const storage = new MemoryStorage()
    expect(readStorageBannerDismissedAt(storage)).toBeNull()
    writeStorageBannerDismissedAt(NOW, storage)
    expect(readStorageBannerDismissedAt(storage)).toBe(NOW)
    writeStorageBannerDismissedAt(null, storage)
    expect(readStorageBannerDismissedAt(storage)).toBeNull()
  })

  test('survives a non-numeric value without throwing', () => {
    const storage = new MemoryStorage()
    storage.setItem('lumiverse.storageBanner.dismissedAt', 'yesterday')
    expect(readStorageBannerDismissedAt(storage)).toBeNull()
  })

  test('works when storage is unavailable', () => {
    expect(readStorageBannerDismissedAt(null)).toBeNull()
    expect(() => writeStorageBannerDismissedAt(NOW, null)).not.toThrow()
  })
})
