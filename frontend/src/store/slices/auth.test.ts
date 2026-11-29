/// <reference types="bun-types" />

import { afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import type { AuthSlice } from '@/types/store'
import { resetSettingsPersistence } from './settings'
import { onUserLoggedOut, type UserLoggedOutPayload } from '@/lib/spindle/auth-events'
const authClientMock: any = {
  signIn: {
    username: async () => ({ data: null, error: null }),
  },
  signOut: async () => {},
  getSession: async () => ({ data: null }),
}

mock.module('@/api/auth', () => ({
  authClient: authClientMock,
  getAuthErrorMessage: (error: unknown) => error instanceof Error ? error.message : 'Authentication failed',
  readAuthErrorResponseMeta: async () => null,
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

let createAuthSlice: typeof import('./auth').createAuthSlice
const eventUnsubs: Array<() => void> = []

function watchLogout(store: AuthSlice) {
  const events: UserLoggedOutPayload[] = []
  eventUnsubs.push(onUserLoggedOut((payload) => {
    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe(payload.userId)
    events.push(payload)
  }))
  return events
}

function authenticate(store: AuthSlice, id = 'user-a') {
  Object.assign(store, {
    user: { id, name: id, role: 'user' },
    session: { id: 'session-a', userId: id, token: 'token-a', expiresAt: new Date().toISOString() },
    isAuthenticated: true,
    isAuthLoading: false,
  })
}

beforeAll(async () => {
  ;({ createAuthSlice } = await import('./auth'))
})

function createStore(): AuthSlice {
  const state = {} as AuthSlice
  const set = (partial: Partial<AuthSlice> | ((current: AuthSlice) => Partial<AuthSlice>)) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
  const get = () => state
  Object.assign(state, createAuthSlice(set as never, get as never, {} as never))
  return state
}

afterEach(() => {
  for (const unsub of eventUnsubs.splice(0)) unsub()
  resetSettingsPersistence()
  authClientMock.getSession = async () => ({ data: null })
  authClientMock.signIn.username = async () => ({ data: null, error: null })
  authClientMock.signOut = async () => {}
})

describe('auth request ordering', () => {
  test('keeps an established session during a transient revalidation failure', async () => {
    const store = createStore()
    const events = watchLogout(store)
    Object.assign(store, {
      user: { id: 'user-a', name: 'User A', role: 'user' },
      session: { id: 'session-a', userId: 'user-a', token: 'token-a', expiresAt: new Date().toISOString() },
      isAuthenticated: true,
      isAuthLoading: false,
    })
    authClientMock.getSession = async () => {
      throw new TypeError('Failed to fetch')
    }

    await store.checkSession()

    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe('user-a')
    expect(store.isAuthLoading).toBe(false)
    expect(store.authError).toBeNull()
    expect(events).toEqual([])
  })

  test('keeps an established session when revalidation resolves with a server error', async () => {
    const store = createStore()
    const events = watchLogout(store)
    Object.assign(store, {
      user: { id: 'user-a', name: 'User A', role: 'user' },
      session: { id: 'session-a', userId: 'user-a', token: 'token-a', expiresAt: new Date().toISOString() },
      isAuthenticated: true,
      isAuthLoading: false,
    })
    authClientMock.getSession = async () => ({
      data: null,
      error: { status: 503, statusText: 'Service Unavailable' },
    })

    await store.checkSession()

    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe('user-a')
    expect(store.isAuthLoading).toBe(false)
    expect(store.authError).toBeNull()
    expect(events).toEqual([])
  })

  test('clears an established session when the backend authoritatively rejects it', async () => {
    const store = createStore()
    const events = watchLogout(store)
    Object.assign(store, {
      user: { id: 'user-a', name: 'User A', role: 'user' },
      session: { id: 'session-a', userId: 'user-a', token: 'token-a', expiresAt: new Date().toISOString() },
      isAuthenticated: true,
      isAuthLoading: false,
    })
    authClientMock.getSession = async () => ({ data: null })

    await store.checkSession()

    expect(store.isAuthenticated).toBe(false)
    expect(store.user).toBeNull()
    expect(store.session).toBeNull()
    expect(events).toEqual([{ userId: 'user-a', reason: 'session_lost' }])
    await store.checkSession()
    expect(events).toHaveLength(1)
  })

  test('ignores an earlier unauthenticated session response after login succeeds', async () => {
    const store = createStore()
    const events = watchLogout(store)
    const staleSession = createDeferred<{ data: null }>()
    authClientMock.getSession = () => staleSession.promise
    authClientMock.signIn.username = async () => ({
      data: {
        user: { id: 'user-b', name: 'User B', role: 'user' },
        token: 'user-b-token',
      },
      error: null,
    })

    const checking = store.checkSession()
    await Promise.resolve()
    await store.login('user-b', 'password')

    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe('user-b')

    staleSession.resolve({ data: null })
    await checking

    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe('user-b')
    expect(store.authError).toBeNull()
    expect(events).toEqual([])
  })

  test('does not let a session check started during login override that login', async () => {
    const store = createStore()
    const pendingLogin = createDeferred<{
      data: { user: { id: string; name: string; role: string }; token: string }
      error: null
    }>()
    authClientMock.signIn.username = () => pendingLogin.promise
    authClientMock.getSession = async () => ({ data: null })

    const loggingIn = store.login('user-b', 'password')
    await Promise.resolve()
    await store.checkSession()

    pendingLogin.resolve({
      data: {
        user: { id: 'user-b', name: 'User B', role: 'user' },
        token: 'user-b-token',
      },
      error: null,
    })
    await loggingIn

    expect(store.isAuthenticated).toBe(true)
    expect(store.user?.id).toBe('user-b')
  })

  test('settles loading when a login fails after suppressing its concurrent session check', async () => {
    const store = createStore()
    const pendingLogin = createDeferred<{ data: null; error: { message: string } }>()
    authClientMock.signIn.username = () => pendingLogin.promise
    authClientMock.getSession = async () => ({ data: null })

    const loggingIn = store.login('user-b', 'bad-password')
    await Promise.resolve()
    await store.checkSession()

    pendingLogin.resolve({ data: null, error: { message: 'Invalid credentials' } })
    await expect(loggingIn).rejects.toThrow('Authentication failed')

    expect(store.isAuthLoading).toBe(false)
    expect(store.authError).toBe('Authentication failed')
  })
})

describe('Spindle logout notifications', () => {
  test('notifies before local state and the server session are cleared, once per logout', async () => {
    const store = createStore()
    authenticate(store)
    const events = watchLogout(store)
    authClientMock.signOut = async () => {
      expect(events).toEqual([{ userId: 'user-a', reason: 'logout' }])
      expect(store.user).toBeNull()
    }
    await store.logout()
    await store.logout()
    expect(events).toHaveLength(1)
  })

  test('still notifies and clears local state when server sign-out fails', async () => {
    const store = createStore()
    authenticate(store)
    const events = watchLogout(store)
    authClientMock.signOut = async () => { throw new Error('offline') }
    await expect(store.logout()).rejects.toThrow('offline')
    expect(events).toEqual([{ userId: 'user-a', reason: 'logout' }])
    expect(store.isAuthenticated).toBe(false)
  })

  test('initial empty or failed session checks do not emit logout', async () => {
    const store = createStore()
    const events = watchLogout(store)
    await store.checkSession()
    authClientMock.getSession = async () => { throw new Error('offline') }
    await store.checkSession()
    await store.logout()
    expect(events).toEqual([])
  })

  for (const method of ['login', 'checkSession'] as const) {
    test(`${method} notifies for an outgoing account but not same-account revalidation`, async () => {
      const store = createStore()
      authenticate(store)
      const events = watchLogout(store)
      const response = { data: { user: { id: 'user-a', name: 'A', role: 'user' }, token: 'token' }, error: null }
      authClientMock.getSession = async () => response
      authClientMock.signIn.username = async () => response
      await store[method]('user-a', 'password')
      expect(events).toEqual([])
      response.data.user = { id: 'user-b', name: 'B', role: 'user' }
      await store[method]('user-b', 'password')
      expect(events).toEqual([{ userId: 'user-a', reason: 'account_changed' }])
      expect(store.user?.id).toBe('user-b')
    })
  }

  test('a pending session check cannot duplicate the logout notification', async () => {
    const store = createStore()
    authenticate(store)
    const events = watchLogout(store)
    const pending = createDeferred<{ data: null }>()
    authClientMock.getSession = () => pending.promise
    const checking = store.checkSession()
    await store.logout()
    pending.resolve({ data: null })
    await checking
    expect(events).toEqual([{ userId: 'user-a', reason: 'logout' }])
  })
})
