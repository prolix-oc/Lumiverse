import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, createElement, useState } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://lumiverse.test/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  navigator: dom.window.navigator,
  Event: dom.window.Event,
  KeyboardEvent: dom.window.KeyboardEvent,
})
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    // Echo the key plus any interpolated tag so assertions can see both.
    t: (key: string, opts?: { tag?: string; tags?: string; count?: number }) => {
      const value = opts?.tag ?? opts?.tags ?? opts?.count
      return value ? `${key}:${value}` : key
    },
  }),
}))
let clipboardWrites: string[] = []
let clipboardFails = false
mock.module('@/lib/clipboard', () => ({
  copyTextToClipboard: async (text: string) => {
    if (clipboardFails) throw new Error('denied')
    clipboardWrites.push(text)
  },
}))
// A minimal stand-in that keeps the real modal's contract: message, confirm, cancel.
mock.module('@/components/shared/ConfirmationModal', () => ({
  default: ({ isOpen, title, message, onConfirm, onCancel }: {
    isOpen: boolean; title: string; message: string
    onConfirm: (value: string, checked: boolean) => void; onCancel: () => void
  }) => isOpen ? createElement('div', { role: 'dialog', 'aria-label': title },
    message,
    createElement('button', { 'data-action': 'confirm', onClick: () => onConfirm('', false) }, 'confirm'),
    createElement('button', { 'data-action': 'cancel', onClick: onCancel }, 'cancel'),
  ) : null,
}))
mock.module('./VoiceSettings.module.css', () => ({
  default: new Proxy({}, { get: (_target, key) => String(key) }),
}))

// react-dom picks its input-event strategy at load time, so load it after the DOM exists.
const { createRoot } = await import('react-dom/client')
const { default: TtsSpokenTagsSetting, parseTtsSpokenTagDraft } = await import('./TtsSpokenTagsSetting')
const { COPY_FEEDBACK_MS } = await import('./TtsTagListSetting')

let root: Root | null = null
let host: HTMLDivElement | null = null
let saved: string[][] = []

/** Mirrors VoiceSettings: the parent owns the list and re-renders with it. */
function Harness({ initial }: { initial: string[] }) {
  const [tags, setTags] = useState(initial)
  return createElement(TtsSpokenTagsSetting, {
    tags,
    onChange: (next: string[]) => {
      saved.push(next)
      setTags(next)
    },
  })
}

function mount(initial: string[] = []) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(Harness, { initial })))
  return host
}

const input = () => host!.querySelector('input')!
const addButton = () => host!.querySelector<HTMLButtonElement>('button[type="button"]:not([aria-label])')!
const chips = () => Array.from(host!.querySelectorAll('li code')).map((node) => node.textContent)
const alertText = () => host!.querySelector('[role="alert"]')!.textContent

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input(), value)
    input().dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

function pressEnter() {
  act(() => {
    input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  saved = []
  clipboardWrites = []
  clipboardFails = false
})
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe('parseTtsSpokenTagDraft', () => {
  test('splits on commas and whitespace, normalizes, and sorts out rejections', () => {
    expect(parseTtsSpokenTagDraft('<Speech>, copper:whisper\n amber  SPAN, 1st, speech, ooc', ['ooc'])).toEqual({
      added: ['speech', 'copper', 'amber'],
      invalid: ['1st'],
      builtIn: ['span'],
      duplicate: ['speech', 'ooc'],
    })
  })

  test('a multi-line list with trailing periods expands to every name', () => {
    const draft = [
      'apricot, rust, cinnamon, garnet, olive, moss',
      'denim, slate, indigo, heather, ash, mist, pine, obsidian, pewter, steel, teal, juniper, periwinkle, amethyst, plum, mulberry.',
      'crimson, pomegranate, cerise, fuchsia, orchid, violet, iris, royal, cobalt, sapphire, ocean, petrol, emerald, jade, malachite, viridian.',
      'sunflower, lemon, tangerine, persimmon, scarlet, carnation, hotpink, magenta, wisteria, azure, cyan, turquoise, aquamarine, mint, lime, chartreuse',
    ].join('\n')
    const parsed = parseTtsSpokenTagDraft(draft, [])
    expect(parsed.added).toHaveLength(54)
    expect(parsed.added).toContain('mulberry')
    expect(parsed.added).toContain('denim')
    expect(parsed).toMatchObject({ invalid: [], builtIn: [], duplicate: [] })
  })

  test('a pasted 64-color palette becomes 64 tags in one step', () => {
    const palette = Array.from({ length: 64 }, (_, index) => `color${index}`)
    expect(parseTtsSpokenTagDraft(palette.join(', '), []).added).toEqual(palette)
  })

  test('keeps malformed markers and URLs intact while accepting period separators', () => {
    expect(parseTtsSpokenTagDraft('olive.moss. https://example.test <denim:bad/tone>', [])).toEqual({
      added: ['olive', 'moss'],
      invalid: ['https://example.test', '<denim:bad/tone>'],
      builtIn: [],
      duplicate: [],
    })
  })
})

describe('TtsSpokenTagsSetting', () => {
  test('shows the empty state and keeps Add disabled until something is typed', () => {
    mount()
    expect(host!.textContent).toContain('voice.spokenTagsEmpty')
    expect(host!.querySelector('ul')).toBeNull()
    expect(addButton().disabled).toBe(true)
    type('   ')
    expect(addButton().disabled).toBe(true)
    type('speech')
    expect(addButton().disabled).toBe(false)
  })

  test('Enter and the Add button both save a normalized tag and clear the draft', () => {
    mount()
    type('<Speech>')
    pressEnter()
    expect(saved).toEqual([['speech']])
    expect(input().value).toBe('')
    type('inner-voice')
    act(() => addButton().click())
    expect(saved.at(-1)).toEqual(['speech', 'inner-voice'])
    expect(chips()).toEqual(['<speech>', '<inner-voice>'])
    expect(host!.textContent).not.toContain('voice.spokenTagsEmpty')
  })

  test('an invalid entry is not saved and stays in the draft for correction', () => {
    mount(['speech'])
    type('1st')
    pressEnter()
    expect(saved).toEqual([])
    expect(alertText()).toBe('voice.spokenTagsInvalid:1st')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(input().getAttribute('aria-describedby')).toContain(host!.querySelector('[role="alert"]')!.id)
    expect(input().value).toBe('1st')
  })

  test.each([
    ['P', 'voice.spokenTagsBuiltIn:<p>'],
    ['<speech>', 'voice.spokenTagsDuplicate:<speech>'],
  ])('%s is explained without saving and the draft clears', (draft, message) => {
    mount(['speech'])
    type(draft)
    pressEnter()
    expect(saved).toEqual([])
    expect(alertText()).toBe(message)
    expect(input().hasAttribute('aria-invalid')).toBe(false)
    expect(input().value).toBe('')
  })

  test('a mixed paste adds the valid tags and reports the rest', () => {
    mount(['speech'])
    type('copper, amber:bite, p, speech, 9lives')
    pressEnter()
    expect(saved).toEqual([['speech', 'copper', 'amber']])
    expect(chips()).toEqual(['<speech>', '<copper>', '<amber>'])
    expect(alertText()).toBe('voice.spokenTagsInvalid:9livesvoice.spokenTagsBuiltIn:<p>voice.spokenTagsDuplicate:<speech>')
    expect(input().value).toBe('9lives')
  })

  test('pasting several lines shows them comma-separated, then adds every name', () => {
    mount()
    type('amber, ')
    input().setSelectionRange(7, 7)
    const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '\nolive, moss\r\ndenim, mulberry.\n' } })
    act(() => { input().dispatchEvent(paste) })
    expect(paste.defaultPrevented).toBe(true)
    expect(input().value).toBe('amber, olive, moss, denim, mulberry.')
    act(() => addButton().click())
    expect(saved).toEqual([['amber', 'olive', 'moss', 'denim', 'mulberry']])
  })

  test('a single-line paste is left to the browser', () => {
    mount()
    const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'olive, moss' } })
    act(() => { input().dispatchEvent(paste) })
    expect(paste.defaultPrevented).toBe(false)
  })

  test('editing the draft clears a previous error', () => {
    mount()
    type('1st')
    pressEnter()
    expect(alertText()).toBe('voice.spokenTagsInvalid:1st')
    type('first')
    expect(alertText()).toBe('')
    expect(input().hasAttribute('aria-invalid')).toBe(false)
  })

  test('removing a tag saves the shorter list and returns focus to the input', () => {
    mount(['speech', 'ooc'])
    const remove = host!.querySelector<HTMLButtonElement>('button[aria-label="voice.spokenTagsRemove:speech"]')!
    act(() => remove.focus())
    act(() => remove.click())
    expect(saved).toEqual([['ooc']])
    expect(chips()).toEqual(['<ooc>'])
    expect(document.activeElement).toBe(input())
    act(() => host!.querySelector<HTMLButtonElement>('button[aria-label="voice.spokenTagsRemove:ooc"]')!.click())
    expect(saved.at(-1)).toEqual([])
    expect(host!.textContent).toContain('voice.spokenTagsEmpty')
  })

  const buttonByText = (text: string) => Array.from(host!.querySelectorAll('button'))
    .find((button) => button.textContent === text) as HTMLButtonElement | undefined
  const statusText = () => host!.querySelector('[role="status"]')?.textContent

  test('list actions only appear when there are tags', () => {
    mount()
    expect(buttonByText('voice.spokenTagsCopyAll')).toBeUndefined()
    expect(buttonByText('voice.spokenTagsClearAll')).toBeUndefined()
  })

  test('Copy all copies a comma-separated list that pastes straight back in', async () => {
    mount(['copper', 'amber', 'inner-voice'])
    await act(async () => { buttonByText('voice.spokenTagsCopyAll')!.click() })
    expect(clipboardWrites).toEqual(['copper, amber, inner-voice'])
    expect(parseTtsSpokenTagDraft(clipboardWrites[0], []).added).toEqual(['copper', 'amber', 'inner-voice'])
    expect(buttonByText('voice.spokenTagsCopied')).toBeDefined()
    expect(statusText()).toBe('voice.spokenTagsCopied')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, COPY_FEEDBACK_MS + 50)) })
    expect(buttonByText('voice.spokenTagsCopyAll')).toBeDefined()
    expect(statusText()).toBe('')
  })

  test('a failed copy says so instead of claiming success', async () => {
    clipboardFails = true
    mount(['copper'])
    await act(async () => { buttonByText('voice.spokenTagsCopyAll')!.click() })
    expect(Array.from(host!.querySelectorAll('[role="alert"]')).map((node) => node.textContent))
      .toContain('voice.spokenTagsCopyFailed')
    expect(buttonByText('voice.spokenTagsCopied')).toBeUndefined()
    expect(statusText()).toBe('')
  })

  test('Clear all asks first; cancel keeps every tag', () => {
    mount(['copper', 'amber'])
    act(() => buttonByText('voice.spokenTagsClearAll')!.click())
    const dialog = host!.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('voice.spokenTagsClearTitle')
    expect(dialog.textContent).toContain('voice.spokenTagsClearMessage:2')
    expect(saved).toEqual([])
    act(() => host!.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click())
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(saved).toEqual([])
    expect(chips()).toEqual(['<copper>', '<amber>'])
    expect(document.activeElement).toBe(buttonByText('voice.spokenTagsClearAll')!)
  })

  test('confirming Clear all empties the list and returns focus to the input', () => {
    mount(['copper', 'amber'])
    act(() => buttonByText('voice.spokenTagsClearAll')!.click())
    act(() => host!.querySelector<HTMLButtonElement>('[data-action="confirm"]')!.click())
    expect(saved).toEqual([[]])
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.textContent).toContain('voice.spokenTagsEmpty')
    expect(document.activeElement).toBe(input())
  })
})
