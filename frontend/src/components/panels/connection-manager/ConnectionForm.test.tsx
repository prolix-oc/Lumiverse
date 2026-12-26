import { afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root, createRoot as CreateRoot } from 'react-dom/client'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import panels from '@/i18n/locales/en/panels.json'
import type { ConnectionProfile, CreateConnectionProfileInput } from '@/types/api'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement, Element: dom.window.Element, Node: dom.window.Node,
  Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, sessionStorage: dom.window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })

mock.module('@/api/connections', () => ({ connectionsApi: { previewModels: async () => ({ models: [] }) } }))
const store = {
  profiles: [] as ConnectionProfile[], reasoningSettings: {}, promptBias: '', fullSettingsLoaded: true,
  connectionLibraries: { llm: { folders: [], folderOrder: [''], assignments: {} } },
  setSetting: () => {},
}
const useStore = Object.assign((selector: (value: typeof store) => unknown) => selector(store), { getState: () => store })
mock.module('@/store', () => ({ useStore }))

let createRoot: typeof CreateRoot
let Form: typeof import('./ConnectionForm').default
let root: Root | undefined
let host: HTMLDivElement
const i18n = createInstance()

beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { panels } }, interpolation: { escapeValue: false } })
  createRoot = (await import('react-dom/client')).createRoot
  Form = (await import('./ConnectionForm')).default
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
})

function vertexProfile(metadata: Record<string, unknown>): ConnectionProfile {
  return {
    id: 'vertex', name: 'Vertex', provider: 'google_vertex', api_url: '', model: 'gemini-3.8-flash',
    has_api_key: true, is_default: false, preset_id: null, metadata, created_at: 0, updated_at: 0,
  }
}

async function render(profile?: ConnectionProfile) {
  const saved: CreateConnectionProfileInput[] = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <I18nextProvider i18n={i18n}>
        <Form providers={[]} profile={profile} initialProvider="google_vertex" onSave={(input) => saved.push(input)} onCancel={() => {}} />
      </I18nextProvider>
    )
  })
  return saved
}

function region() {
  return [...host.querySelectorAll('select')].find((select) => [...select.options].some((option) => option.value === 'us-central1'))
}

async function save(label: 'Save' | 'Create') {
  const button = [...host.querySelectorAll('button')].find((element) => element.textContent === label)
  await act(async () => { button!.click() })
}

test('starts a new Google Vertex connection in the global region', async () => {
  const saved = await render()
  expect(region()?.value).toBe('global')

  const name = host.querySelector<HTMLInputElement>('input[type="text"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(name, 'New Vertex')
    name.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  await save('Create')
  expect(saved[0]?.metadata?.vertex_region).toBe('global')
})

test('keeps a region already saved on a Google Vertex connection', async () => {
  const saved = await render(vertexProfile({ vertex_region: 'us-central1' }))
  expect(region()?.value).toBe('us-central1')
  await save('Save')
  expect(saved[0]?.metadata?.vertex_region).toBe('us-central1')
})

test('shows a Google Vertex connection with no saved region as global, as the backend reads it', async () => {
  await render(vertexProfile({}))
  expect(region()?.value).toBe('global')
})
