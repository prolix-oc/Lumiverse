import { afterAll, beforeEach, expect, mock, test } from 'bun:test'

const setPending = mock((_value: boolean) => {})
mock.module('@/store', () => ({ useStore: { getState: () => ({ setWsUpdatePending: setPending }) } }))
const { checkForServiceWorkerUpdate, rememberRegistration } = await import('./swUpdater')
afterAll(() => { mock.restore() })
beforeEach(() => { setPending.mockClear() })

test('keeps a reconnect check that arrived before registration, and coalesces concurrent checks', async () => {
  await checkForServiceWorkerUpdate()
  let finish: () => void
  const update = mock(() => new Promise<void>(resolve => { finish = resolve }))
  const reg = Object.assign(new EventTarget(), { active: {}, installing: null, update })
  rememberRegistration(reg as unknown as ServiceWorkerRegistration, { showUpdateOverlay: false })
  expect(update).toHaveBeenCalledTimes(1)
  const pending = checkForServiceWorkerUpdate()
  const another = checkForServiceWorkerUpdate()
  expect(pending).toBe(another)
  expect(update).toHaveBeenCalledTimes(1)
  finish!()
  await pending
})

test('shows the overlay for an already installing replacement in the worker-driven fallback', () => {
  const installing = Object.assign(new EventTarget(), { state: 'installing' })
  const reg = Object.assign(new EventTarget(), { active: {}, installing, update: async () => {} })
  rememberRegistration(reg as unknown as ServiceWorkerRegistration, { showUpdateOverlay: true })
  expect(setPending).toHaveBeenLastCalledWith(true)
  installing.state = 'activated'
  installing.dispatchEvent(new Event('statechange'))
  expect(setPending).toHaveBeenLastCalledWith(false)
})

test('keeps replacement precaching in the background when the page reloads by build ID', async () => {
  const installing = Object.assign(new EventTarget(), { state: 'installing' })
  const update = mock(async () => {})
  const reg = Object.assign(new EventTarget(), { active: {}, installing, update })

  // The new page can register while the previous page's replacement still installs.
  rememberRegistration(reg as unknown as ServiceWorkerRegistration, { showUpdateOverlay: false })
  await checkForServiceWorkerUpdate()
  expect(update).toHaveBeenCalledTimes(1)
  expect(setPending).not.toHaveBeenCalled()

  reg.installing = Object.assign(new EventTarget(), { state: 'installing' })
  reg.dispatchEvent(new Event('updatefound'))
  expect(setPending).not.toHaveBeenCalled()
})

test('handles a failed network check and permits a later retry', async () => {
  const update = mock(async () => { throw new Error('offline') })
  const reg = Object.assign(new EventTarget(), { active: {}, installing: null, update })
  rememberRegistration(reg as unknown as ServiceWorkerRegistration, { showUpdateOverlay: false })
  await checkForServiceWorkerUpdate()
  await checkForServiceWorkerUpdate()
  expect(update).toHaveBeenCalledTimes(2)
})
