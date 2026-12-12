import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { create } from 'zustand'
import { JSDOM } from 'jsdom'
import type { PackWithItems } from '@/types/api'
import type { PacksSlice } from '@/types/store'

const common = { version: '1.0.0', created_at: 1, updated_at: 1 }
const itemDefaults = { ...common, pack_id: 'installed', author_name: 'Original author', sort_order: 0 }
const fixture: PackWithItems = {
  ...common,
  id: 'installed',
  user_id: 'owner',
  name: 'Installed pack',
  author: 'Original author',
  cover_url: null,
  is_custom: false,
  source_url: null,
  extras: {},
  lumia_items: [{
    ...itemDefaults, id: 'lumia', name: 'Aster', avatar_url: null, gender_identity: 3,
    definition: 'A careful observer', personality: '', behavior: '',
  }],
  loom_items: [{ ...itemDefaults, id: 'loom', name: 'Quiet', category: 'narrative_style', content: 'Use a restrained style' }],
  loom_tools: [{
    ...itemDefaults, id: 'tool', tool_name: 'review', display_name: '', prompt: 'Review the scene',
    description: 'A second opinion', input_schema: {}, result_variable: '', store_in_deliberation: false,
  }],
}

let installed = fixture
const editedIds: string[] = []
const importPaths: string[] = []
const loadAvailableTools = mock(async () => {})
const navigate = mock((_tab: string) => {})

mock.module('@/api/client', () => ({
  get: async (path: string) => path === '/packs' ? { data: [installed] } : installed,
  post: async (path: string, payload: { name?: string }) => {
    importPaths.push(path)
    return {
      ...fixture,
      id: 'from-file',
      name: payload.name,
      is_custom: path.endsWith('?is_custom=true'),
      lumia_items: [],
      loom_items: [],
      loom_tools: [],
    }
  },
  put: async (path: string, data: { is_custom: boolean }) => {
    editedIds.push(path)
    installed = { ...installed, ...data }
    return installed
  },
  del: async () => {},
}))
mock.module('@/api/settings', () => ({ settingsApi: { put: async () => {} } }))
const { createPacksSlice } = await import('@/store/slices/packs')
const useStore = create<PacksSlice & {
  drawerSettings: { hiddenTabIds: string[] }
  loadAvailableTools: typeof loadAvailableTools
  openDrawer: typeof navigate
  addToast: () => void
}>()((...args) => ({
  ...createPacksSlice(...args),
  drawerSettings: { hiddenTabIds: [] },
  loadAvailableTools,
  openDrawer: navigate,
  addToast: () => {},
}))
mock.module('@/store', () => ({ useStore }))

const translate = (key: string) => key
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }))
mock.module('@/components/shared/PanelFadeIn', () => ({ default: ({ children }: { children: React.ReactNode }) => children }))
mock.module('@/components/shared/ModalShell', () => ({
  ModalShell: ({ isOpen, children, 'aria-label': label }: { isOpen: boolean; children: React.ReactNode; 'aria-label'?: string }) =>
    isOpen ? <div role="dialog" aria-label={label}>{children}</div> : null,
}))

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://packs.test', pretendToBeVisual: true })
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { default: PackBrowser } = await import('./PackBrowser')
const { default: ContentWorkshop } = await import('../creator-workshop/ContentWorkshop')
let root: Root
let browser: HTMLDivElement
let workshop: HTMLDivElement

beforeEach(async () => {
  installed = fixture
  editedIds.length = 0
  importPaths.length = 0
  navigate.mockClear()
  useStore.setState(useStore.getInitialState())
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => {
    root.render(<><div id="browser"><PackBrowser /></div><div id="workshop"><ContentWorkshop /></div></>)
  })
  browser = document.querySelector('#browser')!
  workshop = document.querySelector('#workshop')!
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})
afterAll(() => dom.window.close())

function button(scope: ParentNode, label: string) {
  const node = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent === label || b.title === label)
  expect(node).toBeDefined()
  return node!
}

async function openInstalledPack() {
  const card = Array.from(browser.querySelectorAll('div')).find((node) => node.textContent === fixture.name)!
  await act(async () => card.click())
}

test('installed packs preview every item type and become editable only after confirmation', async () => {
  await openInstalledPack()
  expect(browser.querySelectorAll('pre')).toHaveLength(0)
  const previews = Array.from(browser.querySelectorAll<HTMLButtonElement>('button[aria-label="packBrowser.previewContent"]'))
  expect(previews).toHaveLength(3)
  act(() => { for (const preview of previews) preview.click() })
  expect(Array.from(browser.querySelectorAll('pre'), (pre) => pre.textContent))
    .toEqual(['A careful observer', 'Use a restrained style', 'Review the scene'])
  act(() => button(browser, 'creatorWorkshop.toolEditor.description').click())
  expect(browser.textContent).toContain('A second opinion')
  expect(workshop.textContent).not.toContain('Aster')

  act(() => button(browser, 'packBrowser.makeEditable').click())
  expect(editedIds).toHaveLength(0)
  act(() => button(browser.querySelector('[role="dialog"]')!, 'actions.cancel').click())
  expect(editedIds).toHaveLength(0)
  expect(navigate).not.toHaveBeenCalled()

  // The detail remains open even if the pack is no longer in the loaded page.
  act(() => useStore.getState().setPacks([]))
  act(() => button(browser, 'packBrowser.makeEditable').click())
  await act(async () => button(browser.querySelector('[role="dialog"]')!, 'packBrowser.makeEditable').click())
  expect(editedIds).toEqual(['/packs/installed'])
  expect(navigate).toHaveBeenCalledWith('create')
  expect(useStore.getState().packs.find((p) => p.id === installed.id)?.is_custom).toBe(true)
  expect(workshop.textContent).toContain('Aster')
  expect(workshop.textContent).toContain('Quiet')
  expect(workshop.textContent).toContain('review')

  await act(async () => button(browser, 'packBrowser.editInWorkshop').click())
  expect(navigate).toHaveBeenCalledTimes(2)
  expect(editedIds).toHaveLength(1)
})

async function choosePackFile(scope: ParentNode, name: string) {
  const input = scope.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { value: [new File([JSON.stringify({ name })], 'example.json')] })
  await act(async () => input.dispatchEvent(new dom.window.Event('change', { bubbles: true })))
}

test('Browser installs JSON as downloaded; Workshop imports it as editable in one request', async () => {
  act(() => button(browser, 'packBrowser.importPack').click())
  await choosePackFile(browser, 'Browser import')
  expect(browser.textContent).toContain('packBrowser.makeEditable')
  expect(workshop.textContent).not.toContain('Browser import')

  await choosePackFile(workshop, 'Workshop import')
  expect(workshop.textContent).toContain('Workshop import')
  expect(importPaths).toEqual(['/packs/import', '/packs/import?is_custom=true'])
  expect(editedIds).toHaveLength(0)
})
