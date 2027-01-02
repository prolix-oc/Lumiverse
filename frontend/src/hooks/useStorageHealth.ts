import { useEffect, useSyncExternalStore } from 'react'
import { storageHealthApi, type StorageHealth } from '@/api/storage-health'

/**
 * One shared snapshot of backend storage health.
 *
 * Kept at module scope rather than in React context so that plain image
 * components can read it without prop drilling: when a thumbnail fails to load
 * during an outage, it can tell "the store is down" apart from "this file is
 * gone" without a second request.
 */
export interface StorageHealthSnapshot {
  health: StorageHealth | null
  /** Last failed *request* for health (not the store's own error), for the panel. */
  error: string | null
  /** Local clock: when this snapshot was last written. */
  fetchedAt: number
  /** True only when a durable store is configured and the probe says it is down. */
  degraded: boolean
}

const EMPTY: StorageHealthSnapshot = {
  health: null,
  error: null,
  fetchedAt: 0,
  degraded: false,
}

/**
 * 5 minutes, not 30 seconds. Every poll can cost a LIST against the object
 * store (the server caches the probe for 15s), and Backblaze's free tier allows
 * 2500 Class B transactions per day — a 30s poll alone would eat more than half
 * of that for a banner that is almost never on screen.
 */
const DEFAULT_POLL_MS = 5 * 60_000
/** Don't re-hit the endpoint on every focus/visibility change. */
const MIN_REFRESH_GAP_MS = 60_000

let snapshot: StorageHealthSnapshot = EMPTY
const listeners = new Set<() => void>()
let inFlight: Promise<StorageHealthSnapshot> | null = null

function publish(next: StorageHealthSnapshot) {
  snapshot = next
  for (const listener of listeners) listener()
}

export function getStorageHealthSnapshot(): StorageHealthSnapshot {
  return snapshot
}

export function subscribeStorageHealth(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function isStorageDegraded(): boolean {
  return snapshot.degraded
}

/** Pure so the degraded rule can be tested without a DOM or a network. */
export function snapshotFromHealth(health: StorageHealth, fetchedAt: number): StorageHealthSnapshot {
  return {
    health,
    error: null,
    fetchedAt,
    degraded: health.durable && !health.ok,
  }
}

export async function refreshStorageHealth(): Promise<StorageHealthSnapshot> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const next = snapshotFromHealth(await storageHealthApi.get(), Date.now())
      publish(next)
      return next
    } catch (err) {
      const next: StorageHealthSnapshot = {
        ...snapshot,
        error: err instanceof Error ? err.message : String(err),
        fetchedAt: Date.now(),
      }
      publish(next)
      return next
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

export interface UseStorageHealthOptions {
  pollMs?: number
}

export function useStorageHealth(options: UseStorageHealthOptions = {}) {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const current = useSyncExternalStore(subscribeStorageHealth, getStorageHealthSnapshot, getStorageHealthSnapshot)

  useEffect(() => {
    let cancelled = false
    const maybeRefresh = (force: boolean) => {
      if (cancelled) return
      if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (!force && Date.now() - snapshot.fetchedAt < MIN_REFRESH_GAP_MS) return
      void refreshStorageHealth()
    }
    maybeRefresh(true)
    const timer = setInterval(() => maybeRefresh(false), pollMs)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') maybeRefresh(false)
    }
    const onOnline = () => maybeRefresh(true)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
    }
  }, [pollMs])

  return { ...current, refresh: refreshStorageHealth }
}
