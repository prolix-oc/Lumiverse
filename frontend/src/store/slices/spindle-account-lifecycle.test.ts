import { beforeEach, expect, mock, test } from 'bun:test'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { ExtensionInfo, SpindleManifest } from 'lumiverse-spindle-types'
import type { SpindleSlice } from '@/types/store'
import { resetAccountReads } from '@/lib/shared-read'

type State = SpindleSlice & { user: { id: string }; isAuthenticated: boolean }
type List = { extensions: ExtensionInfo[]; isPrivileged: boolean }
const manifest = { identifier: 'shared', version: '1' } as SpindleManifest
const extension = (id: string, enabled = true) => ({
  id, identifier: id, name: id, enabled, has_frontend: true, granted_permissions: [],
} as ExtensionInfo)
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

let list: () => Promise<List>
let getManifest: (id: string) => Promise<SpindleManifest>
const scheduled: Array<() => void | Promise<void>> = []
const loaded: Array<{ id: string; userId: string }> = []
const unloaded: string[] = []
let app: StoreApi<State>
mock.module('@/api/spindle', () => ({ spindleApi: {
  list: () => list(), getManifest: (id: string) => getManifest(id),
} }))
mock.module('@/lib/spindle/loader', () => ({
  loadFrontendExtension: async (id: string) => { loaded.push({ id, userId: app.getState().user.id }) },
  unloadFrontendExtension: async (id: string) => { unloaded.push(id) },
}))
mock.module('@/lib/low-priority-task', () => ({
  scheduleLowPriorityTask: (task: () => void | Promise<void>) => { scheduled.push(task) },
}))
mock.module('@/lib/spindle/browser-scheduler', () => ({ yieldToBrowser: async () => {} }))
mock.module('@/ws/client', () => ({ wsClient: { send() {} } }))
const { createSpindleSlice } = await import('./spindle')

beforeEach(() => {
  resetAccountReads()
  scheduled.length = 0
  loaded.length = 0
  unloaded.length = 0
  list = async () => ({ extensions: [extension('shared')], isPrivileged: true })
  getManifest = async () => manifest
  app = createStore<State>((...args) => ({
    ...createSpindleSlice(...args), user: { id: 'alice' }, isAuthenticated: true,
  }))
})
async function until(predicate: () => boolean) {
  for (let tick = 0; tick < 30 && !predicate(); tick++) await Promise.resolve()
  expect(predicate()).toBe(true)
}
function switchSession(userId: string) {
  resetAccountReads()
  app.setState({ user: { id: userId }, extensions: [], extensionsLoaded: false })
}
async function hydrateNext() {
  await until(() => scheduled.length > 0)
  await scheduled.shift()!()
}

for (const userId of ['alice', 'bob']) {
  test(`login as ${userId} starts its own list load while the outgoing request is pending`, async () => {
    const outgoing = deferred<List>()
    let calls = 0
    list = () => ++calls === 1 ? outgoing.promise
      : Promise.resolve({ extensions: [extension('incoming')], isPrivileged: false })
    const old = app.getState().loadExtensions()
    switchSession(userId)
    const fresh = app.getState().loadExtensions()
    expect(calls).toBe(2)
    await hydrateNext()
    await fresh
    outgoing.resolve({ extensions: [extension('outgoing')], isPrivileged: true })
    await old
    expect(app.getState().extensions.map(ext => ext.id)).toEqual(['incoming'])
    expect(app.getState().spindlePrivileged).toBe(false)
    expect(loaded).toEqual([{ id: 'incoming', userId }])
    expect(scheduled).toEqual([])
  })
}

test('scheduled hydration from the outgoing account cannot run after the next login', async () => {
  list = async () => ({ extensions: [extension('outgoing'), extension('disabled', false)], isPrivileged: true })
  const old = app.getState().loadExtensions()
  await until(() => scheduled.length === 1)
  const oldTask = scheduled.shift()!
  switchSession('bob')
  list = async () => ({ extensions: [extension('incoming')], isPrivileged: false })
  const fresh = app.getState().loadExtensions()
  await hydrateNext()
  await fresh
  await oldTask()
  await old
  expect(loaded).toEqual([{ id: 'incoming', userId: 'bob' }])
  expect(unloaded).toEqual([])
})

test('a late manifest cannot load old code or unload an extension enabled by the incoming account', async () => {
  const outgoingManifest = deferred<SpindleManifest>()
  let manifestCalls = 0
  getManifest = () => ++manifestCalls === 1 ? outgoingManifest.promise : Promise.resolve(manifest)
  list = async () => ({ extensions: [extension('shared'), extension('now-enabled', false)], isPrivileged: true })
  const old = app.getState().loadExtensions()
  await until(() => scheduled.length > 0)
  const oldTask = scheduled.shift()!()
  await until(() => manifestCalls === 1)
  switchSession('bob')
  list = async () => ({ extensions: [extension('shared'), extension('now-enabled')], isPrivileged: false })
  const fresh = app.getState().loadExtensions()
  await hydrateNext()
  await fresh
  outgoingManifest.resolve(manifest)
  await oldTask
  await old
  expect(loaded).toEqual([{ id: 'shared', userId: 'bob' }, { id: 'now-enabled', userId: 'bob' }])
  expect(unloaded).toEqual([])
})

test('a failing outgoing list request stops retrying after the account session ends', async () => {
  const failure = deferred<List>()
  let calls = 0
  list = () => { calls++; return failure.promise }
  const old = app.getState().loadExtensions()
  switchSession('bob')
  // Rejection happens after reset, as it does when an old session request loses auth.
  list = async () => { calls++; throw new Error('must not retry') }
  failure.reject(new Error('old session ended'))
  await old
  expect(calls).toBe(1)
  expect(app.getState().extensionsLoaded).toBe(false)
  expect(scheduled).toEqual([])
})
