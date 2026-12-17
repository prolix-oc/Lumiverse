import { describe, expect, test } from 'bun:test'
import { snapshotFromHealth } from './useStorageHealth'
import type { StorageHealth } from '@/api/storage-health'

const base: StorageHealth = {
  driver: 's3',
  durable: true,
  ok: true,
  checkedAt: 1_700_000_000_000,
  lastError: null,
  lastWriteAt: null,
  counters: { materialised: 0, persisted: 0 },
}

describe('snapshotFromHealth', () => {
  test('a reachable durable store is not degraded', () => {
    const snapshot = snapshotFromHealth(base, 42)
    expect(snapshot.degraded).toBe(false)
    expect(snapshot.fetchedAt).toBe(42)
    expect(snapshot.error).toBeNull()
  })

  test('an unreachable durable store is degraded', () => {
    const snapshot = snapshotFromHealth({ ...base, ok: false, lastError: '503 from bucket' }, 42)
    expect(snapshot.degraded).toBe(true)
    expect(snapshot.health?.lastError).toBe('503 from bucket')
  })

  test('the local driver is never degraded: its disk is the store', () => {
    const snapshot = snapshotFromHealth({ ...base, driver: 'local', durable: false, ok: false }, 42)
    expect(snapshot.degraded).toBe(false)
  })
})
