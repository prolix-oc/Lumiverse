import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { act } from 'react'
import { JSDOM } from 'jsdom'
import type { StorageHealth } from '@/api/storage-health'

let health: StorageHealth = {
  driver: 's3',
  durable: true,
  ok: false,
  checkedAt: 1_700_000_000_000,
  lastError: 'storage unreachable: ECONNREFUSED',
  lastWriteAt: null,
  counters: { materialised: 0, persisted: 0 },
}
const getHealth = mock(async () => health)
mock.module('@/api/storage-health', () => ({ storageHealthApi: { get: getHealth } }))
const t = (key: string) => key
mock.module('react-i18next', () => ({ useTranslation: () => ({ t }) }))

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
const previous = Object.fromEntries(['window', 'document', 'HTMLElement', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [key, Reflect.get(globalThis, key)]))
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  sessionStorage: dom.window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})
const { createRoot } = await import('react-dom/client')
const { default: StorageHealthBanner } = await import('./StorageHealthBanner')
let host: HTMLDivElement

beforeEach(() => {
  dom.window.sessionStorage.clear()
  host = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(host)
})

afterEach(() => {
  host.remove()
  getHealth.mockClear()
})

afterAll(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) Reflect.deleteProperty(globalThis, key)
    else Object.assign(globalThis, { [key]: value })
  }
})

async function render() {
  const root = createRoot(host)
  await act(async () => {
    root.render(<StorageHealthBanner />)
  })
  await act(async () => {})
  return root
}

test('shows the notice when a durable store is unreachable', async () => {
  health = { ...health, durable: true, ok: false }
  const root = await render()
  expect(host.textContent).toContain('storageBanner.title')
  expect(host.textContent).toContain('storage unreachable: ECONNREFUSED')
  await act(async () => root.unmount())
})

test('stays silent for the local driver, whose disk cannot be "unreachable"', async () => {
  health = { ...health, driver: 'local', durable: false, ok: true, lastError: null }
  const root = await render()
  expect(host.textContent).toBe('')
  await act(async () => root.unmount())
})

test('dismissing hides it, and a recovery clears the dismissal', async () => {
  health = { ...health, durable: true, ok: false }
  const root = await render()
  const dismiss = host.querySelector('button[aria-label="storageBanner.dismiss"]') as HTMLButtonElement
  expect(dismiss).toBeTruthy()
  await act(async () => { dismiss.click() })
  expect(host.textContent).toBe('')

  // Store comes back: the banner disappears and the snooze is dropped...
  health = { ...health, ok: true, lastError: null }
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('online')) })
  await act(async () => {})
  expect(host.textContent).toBe('')

  // ...so the next outage is visible again instead of silently swallowed.
  health = { ...health, ok: false, lastError: 'storage unreachable: ETIMEDOUT' }
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('online')) })
  await act(async () => {})
  expect(host.textContent).toContain('storageBanner.title')
  await act(async () => root.unmount())
})
