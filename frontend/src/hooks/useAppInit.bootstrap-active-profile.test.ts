import { describe, expect, mock, test } from 'bun:test'
import { create } from 'zustand'
import type { BootstrapPayload, LandingBootstrapPayload } from '@/api/bootstrap'
import { createCouncilSlice } from '@/store/slices/council'
import type { ConnectionProfile } from '@/types/api'

const councilStore = create(createCouncilSlice)
const calls: string[] = []
const store = {
  ...councilStore.getState(),
  settingsLoaded: false,
  hydrateStartupSettings(settings: { activeProfileId?: string | null }) {
    calls.push(`hydrate:${settings.activeProfileId ?? 'null'}`)
    store.settingsLoaded = true
  },
  setProfiles(profiles: ConnectionProfile[]) {
    calls.push(`profiles:${profiles.map((item) => item.id).join(',')}`)
  },
  setProviders() {},
  setSttProfiles() {},
  setSttProviders() {},
  setTtsProfiles() {},
  setTtsProviders() {},
  setImageGenProfiles() {},
  setImageGenProviders() {},
  setPacks() {},
  setPersonas() { calls.push('personas') },
  setRegexScripts() {},
  setLandingRecentChats() {
    calls.push('recent-chats')
  },
}

mock.module('@/store', () => ({
  useStore: Object.assign((selector?: (value: typeof store) => unknown) => (
    selector ? selector(store) : store
  ), {
    getState: () => store,
  }),
}))

const { applyBootstrap, applyLandingBootstrap } = await import('./useAppInit')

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

function emptyPage<T>(data: T[] = []) {
  return { data, total: data.length, limit: data.length, offset: 0 }
}

describe('useAppInit bootstrap activeProfileId', () => {
  test('hydrates activeProfileId from startup settings before connection profiles land', () => {
    calls.length = 0
    store.settingsLoaded = false
    const payload = {
      startupSettings: { activeProfileId: 'saved-profile' },
      llm: { connections: emptyPage([profile('saved-profile')]), providers: [] },
      stt: { connections: emptyPage(), providers: [] },
      tts: { connections: emptyPage(), providers: [] },
      imageGen: { connections: emptyPage(), providers: [] },
      packs: emptyPage(),
      personas: emptyPage(),
      regexScripts: emptyPage(),
      council: { settings: { members: [], toolsSettings: {} }, tools: [] },
      spindle: { extensions: [], isPrivileged: false, tools: [] },
      recentChats: emptyPage(),
    } as unknown as BootstrapPayload

    applyBootstrap(payload, {}, {})
    expect(calls[0]).toBe('hydrate:saved-profile')
    expect(calls[1]).toBe('profiles:saved-profile')
  })

  test('landing bootstrap hydrates activeProfileId before recent chats', () => {
    calls.length = 0
    store.settingsLoaded = false
    applyLandingBootstrap(
      {
        startupSettings: { activeProfileId: 'landing-profile' },
        recentChats: emptyPage(),
      } as LandingBootstrapPayload,
      {},
      {},
    )
    expect(calls[0]).toBe('hydrate:landing-profile')
    expect(calls[1]).toBe('recent-chats')
  })

  test('only installs a complete persona bootstrap page', () => {
    const payload = {
      startupSettings: {},
      llm: { connections: emptyPage(), providers: [] },
      stt: { connections: emptyPage(), providers: [] },
      tts: { connections: emptyPage(), providers: [] },
      imageGen: { connections: emptyPage(), providers: [] },
      packs: emptyPage(), personas: { ...emptyPage(), total: 2 },
      regexScripts: emptyPage(), council: { settings: { members: [], toolsSettings: {} }, tools: [] },
      spindle: { extensions: [], isPrivileged: false, tools: [] },
    } as unknown as BootstrapPayload
    calls.length = 0
    applyBootstrap(payload, {}, {})
    expect(calls).not.toContain('personas')
    payload.personas.total = 0
    calls.length = 0
    applyBootstrap(payload, {}, {})
    expect(calls).toContain('personas')
    calls.length = 0
    applyBootstrap(payload, { personas: 'unavailable' }, {})
    expect(calls).not.toContain('personas')
  })
})

test('hydrates the Council picker from Council tools even when Spindle data is unavailable', () => {
  const eligibleTool = {
    name: 'extension:eligible', displayName: 'Eligible', description: '', prompt: '',
    category: 'extension' as const, extensionName: 'Example Extension',
  }
  const inlineOnlyTool = {
    extension_id: 'extension', name: 'inline_only', display_name: 'Inline Only',
    description: '', parameters: {}, inline_available: true, council_eligible: false,
  }
  const payload = {
    startupSettings: {},
    llm: { connections: emptyPage(), providers: [] },
    stt: { connections: emptyPage(), providers: [] },
    tts: { connections: emptyPage(), providers: [] },
    imageGen: { connections: emptyPage(), providers: [] },
    packs: emptyPage(), personas: emptyPage(), regexScripts: emptyPage(),
    council: { settings: { members: [], toolsSettings: {} }, tools: [eligibleTool] },
    spindle: { extensions: [], isPrivileged: false, tools: [inlineOnlyTool] },
  } as BootstrapPayload

  applyBootstrap(payload, {})
  expect(councilStore.getState().availableCouncilTools).toEqual([eligibleTool])

  councilStore.getState().setAvailableCouncilTools([])
  applyBootstrap(payload, { spindle: 'unavailable' })
  expect(councilStore.getState().availableCouncilTools).toEqual([eligibleTool])
})
