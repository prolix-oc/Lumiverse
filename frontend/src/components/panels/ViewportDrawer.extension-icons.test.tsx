import { afterAll, expect, mock, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://drawer.test', pretendToBeVisual: true })
const globals = globalThis as unknown as Record<string, unknown>
const previous = new Map(['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'ResizeObserver', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, globals[key]]))
Object.assign(globals, {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} disconnect() {} },
})
Object.defineProperty(dom.window, 'innerHeight', { value: 1000 })
dom.window.HTMLElement.prototype.setPointerCapture = () => {}
dom.window.HTMLElement.prototype.hasPointerCapture = () => false
dom.window.HTMLElement.prototype.releasePointerCapture = () => {}

const EXTENSION = 'ext-1'
const TAB = 'ext-1:tab:notes'
const iconSvg = '<svg viewBox="0 0 24 24"><path d="M4 12h16" /></svg>'
const extensionTab = (change = {}) => ({ id: TAB, extensionId: EXTENSION, title: 'Notes', iconSvg, badge: null, root: document.createElement('div'), ...change })
const useStore = create<any>((set) => ({
  drawerOpen: true, drawerTab: 'profile', settingsLoaded: true,
  drawerSettings: {
    side: 'right', tabSize: 'compact', verticalPosition: 15, panelWidthMode: 'default', panelWidthPx: 420,
    showTabLabels: true, hiddenTabIds: [], tabOrder: [], layout: [{ type: 'tab', tabId: 'profile' }, { type: 'tab', tabId: TAB }],
  },
  drawerTabs: [extensionTab()], extensions: [{ id: EXTENSION, enabled: true, has_frontend: true, status: 'running' }],
  hiddenPlacements: [], isGroupChat: false, pendingActiveTabReset: null,
  openDrawer: (id?: string) => set((state: any) => ({ drawerOpen: true, drawerTab: id ?? state.drawerTab })),
  closeDrawer: () => set({ drawerOpen: false }), setDrawerTab: (drawerTab: string) => set({ drawerTab }),
  setSetting: () => {}, openSettings: () => {}, openModal: () => {}, clearPendingActiveTabReset: () => {},
}))
mock.module('@/store', () => ({ useStore }))
mock.module('@/hooks/useIsMobile', () => ({ default: () => false }))
mock.module('./TabPanelContent', () => ({ default: () => null }))
mock.module('./ViewportDrawer.module.css', () => ({ default: new Proxy({}, { get: (_target, key) => key }) }))
mock.module('motion/react', () => ({ motion: { div: 'div' }, AnimatePresence: ({ children }: any) => children }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: any) => options?.defaultValue ?? key }) }))
mock.module('@/lib/i18n/resolveLabel', () => ({ translateDrawerField: (_id: string, _field: string, fallback: string) => fallback }))
// The real registry: what it makes of an extension's icon is what is tested here.
const { default: ViewportDrawer } = await import('./ViewportDrawer')

afterAll(() => {
  mock.restore()
  for (const [key, value] of previous) {
    if (value === undefined) delete globals[key]
    else globals[key] = value
  }
  dom.window.close()
})

// A browser sends no click when the node under the pointer is replaced between mousedown and mouseup.
test('an extension tab keeps its icon node while the drawer renders again', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<ViewportDrawer />))
  const button = () => host.querySelector<HTMLButtonElement>(`[data-tab-id="${TAB}"]`)!
  try {
    const icon = button().querySelector('svg')
    expect(icon).not.toBeNull()

    const list = button().closest<HTMLElement>('.tabList')!
    Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } })
    act(() => { list.scrollTop = 40; list.dispatchEvent(new dom.window.Event('scroll')) })
    expect(button().querySelector('svg')).toBe(icon)

    act(() => { useStore.setState({ drawerTabs: [extensionTab({ badge: '3' })] }) })
    expect(button().querySelector('.tabBadge')?.textContent).toBe('3')
    expect(button().querySelector('svg')).toBe(icon)

    act(() => { useStore.setState({ drawerTabs: [extensionTab({ iconSvg: iconSvg.replace('M4', 'M5') })] }) })
    expect(button().querySelector('svg')?.innerHTML).toContain('M5')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
