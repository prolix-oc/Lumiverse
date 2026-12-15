import { afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ConnectionProfile } from '@/types/api'
import { insertProfileWithOrder, type AddProfileOptions } from '@/store/slices/connections-order-merge'

const setActiveCalls: Array<string | null> = []
const addProfileCalls: Array<[string, AddProfileOptions | undefined]> = []

function profile(id: string): ConnectionProfile {
  return {
    id,
    name: id,
    provider: 'openai',
    api_url: '',
    model: 'gpt-test',
    preset_id: null,
    is_default: false,
    has_api_key: false,
    metadata: {},
    created_at: 1,
    updated_at: 1,
  }
}

const state = {
  profiles: [profile('alpha'), profile('beta')],
  providers: [{ id: 'openai', name: 'OpenAI', default_url: 'https://api.openai.com/v1' }],
  activeProfileId: 'alpha' as string | null,
  connectionsOrder: { llm: ['alpha', 'beta'], imageGen: [], stt: [], tts: [] },
  setProfiles(profiles: ConnectionProfile[]) {
    state.profiles = profiles
  },
  addProfile(item: ConnectionProfile, options?: AddProfileOptions) {
    addProfileCalls.push([item.id, options])
    const inserted = insertProfileWithOrder(state.profiles, state.connectionsOrder.llm, item, options)
    state.profiles = inserted.profiles
    state.connectionsOrder = { ...state.connectionsOrder, llm: inserted.order }
  },
  updateProfile() {},
  removeProfile(id: string) {
    state.profiles = state.profiles.filter((item) => item.id !== id)
    if (state.activeProfileId === id) state.activeProfileId = null
  },
  setActiveProfile(id: string | null) {
    state.activeProfileId = id
    setActiveCalls.push(id)
  },
  setProviders() {},
  applyProfileOrder() {},
  setSetting() {},
}

const useStore = Object.assign(
  <T,>(selector: (value: typeof state) => T): T => selector(state),
  { getState: () => state },
)

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://lumiverse.test/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  navigator: dom.window.navigator,
  sessionStorage: dom.window.sessionStorage,
})
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

mock.module('@/store', () => ({ useStore }))
mock.module('./connection-manager/ConnectionCollection', () => ({
  default: ({ profiles, renderProfile }: { profiles: ConnectionProfile[]; renderProfile: (profile: ConnectionProfile) => ReactNode }) => <>{profiles.map(renderProfile)}</>,
}))
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, opts?: { name?: string }) => opts?.name ? `${key}:${opts.name}` : key }),
}))
mock.module('@/api/connections', () => ({
  connectionsApi: {
    providers: async () => ({ providers: state.providers }),
    delete: async () => undefined,
    create: async (input: ConnectionProfile) => input,
    duplicate: async (id: string) => profile(`${id}-copy`),
  },
}))
mock.module('@/api/listAllConnections', () => ({
  listAllConnections: async () => ({ data: state.profiles, total: state.profiles.length }),
}))
mock.module('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children?: ReactNode }) => <>{children}</>,
  closestCenter: () => null,
}))
mock.module('@/lib/dndUiScale', () => ({
  DndContext: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))
mock.module('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children?: ReactNode }) => <>{children}</>,
  verticalListSortingStrategy: () => null,
  arrayMove: <T,>(items: T[]) => items,
}))
mock.module('./connection-manager/ConnectionForm', () => ({
  default: () => <div data-testid="connection-form" />,
}))
mock.module('./connection-manager/ConnectionItem', () => ({
  default: ({
    profile: item,
    isActive,
    onSelect,
    onDuplicate,
  }: {
    profile: ConnectionProfile
    isActive: boolean
    onSelect: () => void
    onDuplicate: () => void
  }) => (
    <div data-profile-row={item.id}>
      <button type="button" data-profile-id={item.id} data-active={String(isActive)} onClick={onSelect}>
        {item.name}
      </button>
      <button type="button" data-duplicate-id={item.id} onClick={onDuplicate}>
        Duplicate
      </button>
    </div>
  ),
}))
mock.module('@/hooks/useSortableList', () => ({
  useSortableListSensors: () => [],
  useVerticalSortModifier: () => [],
}))
mock.module('@/components/shared/ConfirmationModal', () => ({
  default: () => null,
}))

const { default: ConnectionManager } = await import('./ConnectionManager')

let root: Root

beforeAll(() => {
  root = createRoot(document.getElementById('root')!)
})

afterEach(async () => {
  setActiveCalls.length = 0
  addProfileCalls.length = 0
  state.activeProfileId = 'alpha'
  state.profiles = [profile('alpha'), profile('beta')]
  state.connectionsOrder = { llm: ['alpha', 'beta'], imageGen: [], stt: [], tts: [] }
  await act(async () => {
    root.render(<div />)
  })
})

describe('ConnectionManager active profile', () => {
  test('persists a newly selected profile and treats an active-profile click as a no-op', async () => {
    await act(async () => {
      root.render(<ConnectionManager />)
    })
    const alpha = document.querySelector<HTMLButtonElement>('[data-profile-id="alpha"]')
    const beta = document.querySelector<HTMLButtonElement>('[data-profile-id="beta"]')
    expect(alpha?.dataset.active).toBe('true')
    expect(beta?.dataset.active).toBe('false')

    await act(async () => {
      beta!.click()
    })
    expect(setActiveCalls).toEqual(['beta'])
    expect(state.activeProfileId).toBe('beta')

    await act(async () => {
      root.render(<ConnectionManager />)
    })
    const betaAgain = document.querySelector<HTMLButtonElement>('[data-profile-id="beta"]')
    await act(async () => {
      betaAgain!.click()
    })
    expect(setActiveCalls).toEqual(['beta'])
    expect(state.activeProfileId).toBe('beta')
  })

  test('inserts a duplicated connection immediately below the duplicated entry', async () => {
    state.profiles = [profile('alpha'), profile('beta'), profile('gamma')]
    state.connectionsOrder = { llm: ['alpha', 'beta', 'gamma'], imageGen: [], stt: [], tts: [] }
    await act(async () => {
      root.render(<ConnectionManager />)
    })

    const duplicateBeta = document.querySelector<HTMLButtonElement>('[data-duplicate-id="beta"]')
    await act(async () => {
      duplicateBeta!.click()
      await Promise.resolve()
    })

    expect(addProfileCalls).toEqual([['beta-copy', { afterId: 'beta' }]])
    await act(async () => {
      root.render(<ConnectionManager />)
    })
    const renderedIds = Array.from(document.querySelectorAll<HTMLElement>('[data-profile-row]')).map(
      (node) => node.dataset.profileRow,
    )
    expect(renderedIds).toEqual(['alpha', 'beta', 'beta-copy', 'gamma'])
  })
})
