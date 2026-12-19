import { beforeEach, expect, spyOn, test } from 'bun:test'
import { formatConnectionDiagnostics, getConnectionDiagnostics, recordConnectionDiagnostic } from './connectionDiagnostics'

const key = 'lumiverse:connection-diagnostics:v1'
beforeEach(() => localStorage.removeItem(key))

test('connection codes and reasons survive reading the copied report', () => {
  recordConnectionDiagnostic('open')
  recordConnectionDiagnostic('authenticated')
  recordConnectionDiagnostic('close', { code: 1013, reason: 'WebSocket authentication timed out' })
  expect(getConnectionDiagnostics().map(entry => entry.event)).toEqual(['open', 'authenticated', 'close'])
  expect(formatConnectionDiagnostics().join('\n')).toContain('code=1013, reason=WebSocket authentication timed out')
})

test('the timeline is bounded and cannot leak unrelated event payloads into reports', () => {
  for (let i = 0; i < 40; i++) recordConnectionDiagnostic('close', { code: 1006, reason: `failure ${i}` })
  expect(getConnectionDiagnostics()).toHaveLength(32)
  expect(getConnectionDiagnostics()[0].reason).toBe('failure 8')
  recordConnectionDiagnostic('auth-error', { reason: 'Private authentication details' })
  expect(formatConnectionDiagnostics().join('\n')).not.toContain('Private authentication details')
})

test('malformed or unavailable storage never breaks recovery', () => {
  localStorage.setItem(key, '{invalid')
  expect(getConnectionDiagnostics()).toEqual([])
  recordConnectionDiagnostic('open')
  expect(getConnectionDiagnostics()).toHaveLength(1)
  const blocked = spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded') })
  try { expect(() => recordConnectionDiagnostic('close', { code: 1006 })).not.toThrow() }
  finally { blocked.mockRestore() }
})
