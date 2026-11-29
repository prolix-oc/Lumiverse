/** Local account lifecycle events must run before the store clears extension state. */
export interface UserLoggedOutPayload {
  userId: string
  reason: 'logout' | 'session_lost' | 'account_changed'
}

const logoutHandlers = new Set<(payload: UserLoggedOutPayload) => unknown>()
let notifying = false

export function onUserLoggedOut(handler: (payload: UserLoggedOutPayload) => unknown): () => void {
  logoutHandlers.add(handler)
  return () => { logoutHandlers.delete(handler) }
}

export function notifyUserLoggedOut(payload: UserLoggedOutPayload): void {
  if (notifying) return
  notifying = true
  try {
    for (const handler of [...logoutHandlers]) {
      if (!logoutHandlers.has(handler)) continue
      try {
        // Cleanup is synchronous from the host's perspective. A rejected async
        // handler must not become an unhandled rejection or delay logout.
        Promise.resolve(handler(payload)).catch(reportError)
      } catch (error) {
        reportError(error)
      }
    }
  } finally {
    notifying = false
  }
}

function reportError(error: unknown): void {
  console.error('[Spindle] USER_LOGGED_OUT handler failed:', error)
}
