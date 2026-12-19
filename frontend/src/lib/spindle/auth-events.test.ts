import { expect, spyOn, test } from 'bun:test'
import { notifyUserLoggedOut, onUserLoggedOut } from './auth-events'

test('logout listeners cannot block one another and unsubscribing removes them', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {})
  const calls: string[] = []
  const payload = { userId: 'user-a', reason: 'logout' as const }
  const unsubs = [
    onUserLoggedOut(() => { throw new Error('sync cleanup failed') }),
    onUserLoggedOut(async () => { throw new Error('async cleanup failed') }),
    onUserLoggedOut(() => {
      calls.push('cleanup')
      notifyUserLoggedOut(payload) // A reentrant listener cannot recurse forever.
      return new Promise(() => {}) // Logout does not wait for extensions.
    }),
  ]
  try {
    notifyUserLoggedOut(payload)
    expect(calls).toEqual(['cleanup'])
    await Promise.resolve()
    expect(errors).toHaveBeenCalledTimes(2)
    for (const unsub of unsubs) { unsub(); unsub() }
    notifyUserLoggedOut(payload)
    expect(calls).toEqual(['cleanup'])
  } finally {
    for (const unsub of unsubs) unsub()
    errors.mockRestore()
  }
})
