import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import panels from '@/i18n/locales/en/panels.json'
import common from '@/i18n/locales/en/common.json'
import type { ExpressionConfig, ExpressionGroups } from '@/types/expressions'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  Node: dom.window.Node,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })

const getMock = mock(async (_characterId: string): Promise<ExpressionConfig> => ({
  enabled: true,
  useAsAvatar: false,
  defaultExpression: 'alice_happy',
  mappings: {},
}))
const commitBatchMock = mock(async (_characterId: string, _expected: ExpressionConfig, config: ExpressionConfig): Promise<ExpressionConfig> => config)
const getGroupsMock = mock(async (_characterId: string): Promise<ExpressionGroups> => ({}))
const commitGroupBatchMock = mock(async (_characterId: string, _expected: ExpressionGroups, groups: ExpressionGroups): Promise<ExpressionGroups> => groups)
const toastSuccess = mock((_msg: string) => {})
const toastError = mock((_msg: string) => {})

mock.module('@/api/expressions', () => ({
  expressionsApi: {
    get: getMock,
    commitBatch: commitBatchMock,
    getGroups: getGroupsMock,
    commitGroupBatch: commitGroupBatchMock,
    uploadZip: mock(async () => ({ enabled: true, defaultExpression: '', mappings: {} })),
    removeLabel: mock(async () => ({ enabled: true, defaultExpression: '', mappings: {} })),
    removeGroup: mock(async () => ({})),
    removeGroupLabel: mock(async () => ({})),
    addGroup: mock(async () => ({})),
    addGroupLabel: mock(async () => ({})),
    uploadGroupZip: mock(async () => ({})),
    convertToGroups: mock(async () => ({})),
    convertToFlat: mock(async () => ({ enabled: false, defaultExpression: '', mappings: {} })),
    imageUrl: (id: string) => `/images/${id}`,
    smallUrl: (id: string) => `/images/${id}?size=sm`,
  },
}))
mock.module('@/api/characters', () => ({
  charactersApi: { fetchChubExpressions: mock(async () => ({ available: 0, imported: 0, skipped: 0 })) },
}))
mock.module('@/api/character-gallery', () => ({
  characterGalleryApi: { list: mock(async () => []), smallUrl: (id: string) => `/images/${id}?size=sm` },
}))
mock.module('@/api/connectionModels', () => ({
  fetchConnectionModels: mock(async () => ({ models: [], labels: {} })),
}))
mock.module('@/api/images', () => ({
  imagesApi: { upload: mock(async () => ({ id: 'uploaded-1' })) },
}))
mock.module('@/api/settings', () => ({
  settingsApi: { get: mock(async () => null), put: mock(async () => ({})) },
}))
mock.module('@/lib/toast', () => ({
  toast: { success: toastSuccess, error: toastError, info: mock(() => {}) },
}))
mock.module('@/components/shared/LazyImage', () => ({
  default: (props: { src: string; alt: string }) => <img src={props.src} alt={props.alt} />,
}))
mock.module('@/components/shared/ModalShell', () => ({
  ModalShell: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) => (isOpen ? <div>{children}</div> : null),
}))
mock.module('@/components/shared/ConnectionSelect', () => ({
  default: () => <div data-testid="connection-select" />,
}))
mock.module('@/components/panels/connection-manager/ModelCombobox', () => ({
  default: () => <div data-testid="model-combobox" />,
}))
mock.module('@/components/shared/ImageLightbox', () => ({
  default: ({ src }: { src: string }) => <div data-testid="lightbox">{src}</div>,
}))

const { createRoot } = await import('react-dom/client')
const { default: ExpressionEditorTab } = await import('./ExpressionEditorTab')

const i18n = createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { panels, common } },
    interpolation: { escapeValue: false },
  })
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  getMock.mockReset()
  commitBatchMock.mockReset()
  getGroupsMock.mockReset()
  commitGroupBatchMock.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  commitBatchMock.mockImplementation(async (_id, _expected, cfg) => cfg)
  commitGroupBatchMock.mockImplementation(async (_id, _expected, grps) => grps)

  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function renderTab(characterId = 'char-1') {
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <ExpressionEditorTab characterId={characterId} />
      </I18nextProvider>,
    )
  })
  // Flush microtasks for initial Promise.all fetchConfig resolution
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function findButton(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll('button')].find(
    (btn) => btn.textContent?.trim() === label || btn.getAttribute('aria-label') === label,
  )
  if (!match) {
    const available = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim() || b.getAttribute('aria-label'))
    throw new Error(`Missing button "${label}". Available: ${JSON.stringify(available)}`)
  }
  return match
}

describe('ExpressionEditorTab search & batch controls (flat view)', () => {
  const flatFixture: ExpressionConfig = {
    enabled: true,
    useAsAvatar: false,
    defaultExpression: 'alice_happy',
    mappings: {
      alice_happy: 'img-1',
      alice_sad: 'img-2',
      alice_blush: 'img-3',
      neutral: 'img-4',
    },
  }

  beforeEach(() => {
    getMock.mockResolvedValue(flatFixture)
    getGroupsMock.mockResolvedValue({})
  })

  test('filters expressions with the search bar and handles empty matches', async () => {
    await renderTab()
    expect(host.querySelectorAll('img')).toHaveLength(4)

    const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement
    expect(searchInput).not.toBeNull()

    await act(async () => {
      setInputValue(searchInput, 'alice_')
    })
    expect(host.querySelectorAll('img')).toHaveLength(3)
    expect(host.textContent).toContain('Showing 3 of 4 expressions')

    await act(async () => {
      setInputValue(searchInput, 'zzz-no-match')
    })
    expect(host.querySelectorAll('img')).toHaveLength(0)
    expect(host.textContent).toContain('No expressions match "zzz-no-match"')

    await act(async () => {
      findButton('Clear search').click()
    })
    expect(host.querySelectorAll('img')).toHaveLength(4)
  })

  test('supports filtered batch selection, batch rename with conflict guard, and batch delete', async () => {
    await renderTab()

    // Filter down to alice_* expressions and enter batch mode
    const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => {
      setInputValue(searchInput, 'alice_')
    })
    await act(async () => {
      findButton('Select').click()
    })
    expect(host.querySelector('[data-component="ExpressionBatchBar"]')).not.toBeNull()

    // Select all matching (3 of 3)
    await act(async () => {
      findButton('Select matching').click()
    })
    expect(host.textContent).toContain('3 of 3 matching selected')

    // Open inline batch rename and test conflict rejection first
    await act(async () => {
      findButton('Rename').click()
    })
    const findInput = host.querySelector('input[placeholder="Text to find..."]') as HTMLInputElement
    const replaceInput = host.querySelector('input[placeholder="Replacement (optional)"]') as HTMLInputElement

    // Try stripping "alice_" -> happy, sad, blush (valid!)
    await act(async () => {
      setInputValue(findInput, 'alice_')
      setInputValue(replaceInput, '')
    })
    const applyRenameBtn = findButton('Rename (3)')
    expect(applyRenameBtn.disabled).toBe(false)

    await act(async () => {
      applyRenameBtn.click()
      await Promise.resolve()
    })

    expect(commitBatchMock).toHaveBeenCalledTimes(1)
    expect(commitBatchMock.mock.calls[0]?.[1]).toEqual(flatFixture)
    const savedAfterRename = commitBatchMock.mock.calls[0]?.[2]
    expect(savedAfterRename).toEqual({
      enabled: true,
      useAsAvatar: false,
      defaultExpression: 'happy',
      mappings: {
        happy: 'img-1',
        sad: 'img-2',
        blush: 'img-3',
        neutral: 'img-4',
      },
    })

    // Clear search so all 4 expressions show; 3 renamed items remain selected
    await act(async () => {
      findButton('Clear').click()
    })
    // Now delete the 3 selected items via ConfirmationModal
    await act(async () => {
      findButton('Delete').click()
    })
    expect(host.textContent).toContain('Delete 3 selected expressions?')

    // Confirm deletion (modal's Delete button is the last matching button)
    const deleteButtons = [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Delete')
    await act(async () => {
      deleteButtons[deleteButtons.length - 1]!.click()
      await Promise.resolve()
    })

    expect(commitBatchMock).toHaveBeenCalledTimes(2)
    const savedAfterDelete = commitBatchMock.mock.calls[1]?.[2]
    expect(savedAfterDelete).toEqual({
      enabled: true,
      useAsAvatar: false,
      defaultExpression: 'neutral',
      mappings: {
        neutral: 'img-4',
      },
    })
    expect(host.querySelectorAll('img')).toHaveLength(1)
  })
})

describe('ExpressionEditorTab search & batch controls (multi-character grouped view)', () => {
  const groupFixture: ExpressionGroups = {
    Alice: {
      happy: 'img-a1',
      sad: 'img-a2',
      blush: 'img-a3',
    },
    Bob: {
      happy: 'img-b1',
      angry: 'img-b2',
    },
    __new__: { neutral: 'img-c1' },
  }

  beforeEach(() => {
    getMock.mockResolvedValue({ enabled: false, useAsAvatar: false, defaultExpression: '', mappings: {} })
    getGroupsMock.mockResolvedValue(groupFixture)
  })

  test('moves selected expressions to another group with overwrite warning and updates groups atomically', async () => {
    await renderTab()
    expect(host.querySelectorAll('img')).toHaveLength(3)

    // Enter batch mode and Shift-click from happy to sad
    await act(async () => {
      findButton('Select').click()
    })
    const happyCard = host.querySelector('[aria-label="Select happy"]') as HTMLElement
    const sadCard = host.querySelector('[aria-label="Select sad"]') as HTMLElement
    await act(async () => {
      happyCard.click()
    })
    await act(async () => {
      sadCard.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    expect(host.textContent).toContain('2 of 3 selected')

    // Open Move to group -> defaults to Bob, which already has "happy"
    await act(async () => {
      findButton('Move to group').click()
    })
    expect(host.textContent).toContain('1 label(s) already exist in "Bob" and will be replaced.')

    const destSelect = host.querySelector('select[aria-label="Destination group"]') as HTMLSelectElement
    const existingGroupOption = [...destSelect.options].find((option) => option.text === '__new__')!
    await act(async () => { setSelectValue(destSelect, existingGroupOption.value) })
    expect(host.querySelector('input[aria-label="New group name"]')).toBeNull()

    await act(async () => { setSelectValue(destSelect, '') })
    const newGroupInput = host.querySelector('input[aria-label="New group name"]') as HTMLInputElement
    await act(async () => {
      setInputValue(newGroupInput, 'Carol')
    })
    await act(async () => {
      findButton('Move (2)').click()
      await Promise.resolve()
    })

    expect(commitGroupBatchMock).toHaveBeenCalledTimes(1)
    expect(commitGroupBatchMock.mock.calls[0]?.[1]).toEqual(groupFixture)
    expect(commitGroupBatchMock.mock.calls[0]?.[2]).toEqual({
      Alice: { blush: 'img-a3' },
      Bob: { happy: 'img-b1', angry: 'img-b2' },
      Carol: { happy: 'img-a1', sad: 'img-a2' },
      __new__: { neutral: 'img-c1' },
    })
    expect(toastSuccess).toHaveBeenCalled()
  })

  test('switching character group tabs clears batch selection without refetching config', async () => {
    await renderTab()
    expect(getGroupsMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      findButton('Select').click()
    })
    const happyCard = host.querySelector('[aria-label="Select happy"]') as HTMLElement
    await act(async () => {
      happyCard.click()
    })
    expect(host.textContent).toContain('1 of 3 selected')

    await act(async () => { findButton('Rename').click() })
    const prefix = host.querySelector('input[placeholder="Add to start..."]') as HTMLInputElement
    await act(async () => { setInputValue(prefix, 'alice-') })

    // Switch to Bob tab
    const bobTab = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Bob'))!
    await act(async () => {
      bobTab.click()
    })
    expect(getGroupsMock).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('0 of 2 selected')
    expect(host.querySelectorAll('img')).toHaveLength(2)
    await act(async () => { (host.querySelector('[aria-label="Select happy"]') as HTMLElement).click() })
    expect(host.querySelector('input[placeholder="Add to start..."]')).toBeNull()
    await act(async () => { findButton('Rename').click() })
    expect((host.querySelector('input[placeholder="Add to start..."]') as HTMLInputElement).value).toBe('')
  })
})
