import { afterEach, beforeAll, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import shared from '@/i18n/locales/en/shared.json'
import type { Root, createRoot as CreateRoot } from 'react-dom/client'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement, Element: dom.window.Element, Node: dom.window.Node,
  Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })

let createRoot: typeof CreateRoot
let ModelCombobox: typeof import('./ModelCombobox').default
let root: Root | undefined
const i18n = createInstance()

beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { shared } }, interpolation: { escapeValue: false } })
  ;({ createRoot } = await import('react-dom/client'))
  ModelCombobox = (await import('./ModelCombobox')).default
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.replaceChildren()
})

test.each([
  { list: 'an empty list', models: [] as string[], showingFallback: false, fetches: 1 },
  { list: 'a stand-in list', models: ['Kore'] as string[], showingFallback: true, fetches: 1 },
  { list: 'a fetched list', models: ['Kore'] as string[], showingFallback: false, fetches: 0 },
])('opening the box over $list fetches $fetches times', async ({ models, showingFallback, fetches }) => {
  let calls = 0
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root!.render(
    <I18nextProvider i18n={i18n}>
      <ModelCombobox
        value=""
        onChange={() => {}}
        models={models}
        loading={false}
        onRefresh={() => { calls++ }}
        autoRefreshOnFocus
        showingFallback={showingFallback}
      />
    </I18nextProvider>
  ))
  const input = container.querySelector('input')!
  for (let i = 0; i < 2; i++) {
    await act(async () => input.focus())
    await act(async () => input.blur())
  }
  expect(calls).toBe(fetches)
})
