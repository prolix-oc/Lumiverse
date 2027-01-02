/**
 * Whether the shell shows the "image storage is unreachable" banner.
 *
 * Split from the component so the rules are testable without a DOM:
 * only a durable driver can be unreachable (local disk either works or the
 * app is broken in a way a banner cannot help with), and a dismissal is a
 * snooze rather than a permanent mute so a long outage cannot go invisible.
 */
export const STORAGE_BANNER_DISMISS_KEY = 'lumiverse.storageBanner.dismissedAt'
/** A dismissed banner comes back after this long if the store is still down. */
export const STORAGE_BANNER_RESURFACE_MS = 30 * 60_000

export function shouldShowStorageBanner(
  state: { degraded: boolean },
  dismissedAt: number | null,
  now: number,
): boolean {
  if (!state.degraded) return false
  if (dismissedAt === null) return true
  if (!Number.isFinite(dismissedAt)) return true
  return now - dismissedAt >= STORAGE_BANNER_RESURFACE_MS
}

/** sessionStorage: a dismissal lasts for the tab, not forever. */
export function readStorageBannerDismissedAt(storage?: Storage | null): number | null {
  const store = storage ?? safeSessionStorage()
  if (!store) return null
  try {
    const raw = store.getItem(STORAGE_BANNER_DISMISS_KEY)
    if (!raw) return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export function writeStorageBannerDismissedAt(value: number | null, storage?: Storage | null): void {
  const store = storage ?? safeSessionStorage()
  if (!store) return
  try {
    if (value === null) store.removeItem(STORAGE_BANNER_DISMISS_KEY)
    else store.setItem(STORAGE_BANNER_DISMISS_KEY, String(value))
  } catch {
    // Private mode / quota: a banner that cannot be snoozed is not worth throwing over.
  }
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}
