const STORAGE_KEY = 'lumiverse:connection-diagnostics:v1'
const MAX_ENTRIES = 32

export type ConnectionDiagnosticEvent = 'open' | 'authenticated' | 'close' | 'auth-error'
export interface ConnectionDiagnosticEntry {
  at: string
  event: ConnectionDiagnosticEvent
  visibility: string
  online: boolean | null
  code?: number
  reason?: string
}

/** A small local timeline survives reloads and is shared only via Copy report. */
export function getConnectionDiagnostics(): ConnectionDiagnosticEntry[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(stored)) return []
    return stored.filter(entry => entry && typeof entry.at === 'string'
      && ['open', 'authenticated', 'close', 'auth-error'].includes(entry.event)
      && typeof entry.visibility === 'string').slice(-MAX_ENTRIES)
  } catch { return [] }
}

export function recordConnectionDiagnostic(event: ConnectionDiagnosticEvent, close?: { code?: number; reason?: string }): void {
  try {
    const entries = getConnectionDiagnostics()
    entries.push({
      at: new Date().toISOString(), event,
      visibility: document.visibilityState ?? 'unknown',
      online: typeof navigator.onLine === 'boolean' ? navigator.onLine : null,
      ...(event === 'close' ? {
        code: close?.code,
        reason: typeof close?.reason === 'string' ? close.reason.replace(/[\r\n]/g, ' ').slice(0, 160) : '',
      } : {}),
    })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)))
  } catch {
    // Diagnostics must never interfere with connection recovery or storage quotas.
  }
}

export function formatConnectionDiagnostics(): string[] {
  const entries = getConnectionDiagnostics()
  if (!entries.length) return []
  return ['', '### Server connection (local-only, most recent 32 events)', ...entries.map(entry =>
    `- ${entry.at} ${entry.event} [visibility=${entry.visibility}, online=${entry.online}`
      + (entry.code === undefined ? '' : `, code=${entry.code}`)
      + (entry.reason ? `, reason=${entry.reason}` : '') + ']',
  )]
}
