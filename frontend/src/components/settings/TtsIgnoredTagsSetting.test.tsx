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
const { default: TtsIgnoredTagsSetting, parseTtsIgnoredTagDraft } = await import('./TtsIgnoredTagsSetting')
const { COPY_FEEDBACK_MS } = await import('./TtsTagListSetting')

let root: Root | null = null
let host: HTMLDivElement | null = null
let saved: string[][] = []

/** Mirrors VoiceSettings: the parent owns the list and re-renders with it. */
function Harness({ initial }: { initial: string[] }) {
  const [tags, setTags] = useState(initial)
  return createElement(TtsIgnoredTagsSetting, {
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

describe('parseTtsIgnoredTagDraft', () => {
  test('splits on commas and whitespace, normalizes every delimiter style, and sorts out rejections', () => {
    expect(parseTtsIgnoredTagDraft('[[Internal_States]], [/ooc] state:world\n <loc>  SPAN, 1st, ct, internal_states', ['ct'])).toEqual({
      added: ['internal_states', 'ooc', 'state', 'loc', 'span'],
      invalid: ['1st'],
      duplicate: ['ct', 'internal_states'],
    })
  })

  test('the tags from a bracket tracker paste in one go, trailing period included', () => {
    const parsed = parseTtsIgnoredTagDraft('internal_states, state, ct, loc, time, date,\nweather, room, user_pos, entries, obstacles, audio, pacing.', [])
    expect(parsed.added).toEqual(['internal_states', 'state', 'ct', 'loc', 'time', 'date', 'weather', 'room', 'user_pos', 'entries', 'obstacles', 'audio', 'pacing'])
    expect(parsed).toMatchObject({ invalid: [], duplicate: [] })
  })

  test('keeps URLs and malformed markers intact instead of splitting them into tags', () => {
    expect(parseTtsIgnoredTagDraft('olive.moss. https://example.test <denim:bad/tone>', [])).toEqual({
      added: ['olive', 'moss'],
      invalid: ['https://example.test', '<denim:bad/tone>'],
      duplicate: [],
    })
  })
})

describe('TtsIgnoredTagsSetting', () => {
  test('shows the empty state and keeps Add disabled until something is typed', () => {
    mount()
    expect(host!.textContent).toContain('voice.ignoredTagsEmpty')
    expect(host!.querySelector('ul')).toBeNull()
    expect(addButton().disabled).toBe(true)
    type('   ')
    expect(addButton().disabled).toBe(true)
    type('ooc')
    expect(addButton().disabled).toBe(false)
  })

  test('Enter and the Add button both save a normalized tag and clear the draft', () => {
    mount()
    type('[[Internal_States]]')
    pressEnter()
    expect(saved).toEqual([['internal_states']])
    expect(input().value).toBe('')
    type('<ooc>')
    act(() => addButton().click())
    expect(saved.at(-1)).toEqual(['internal_states', 'ooc'])
    expect(chips()).toEqual(['internal_states', 'ooc'])
    expect(host!.textContent).not.toContain('voice.ignoredTagsEmpty')
  })

  test('an invalid entry is not saved and stays in the draft for correction', () => {
    mount(['ooc'])
    type('1st')
    pressEnter()
    expect(saved).toEqual([])
    expect(alertText()).toBe('voice.ignoredTagsInvalid:1st')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(input().getAttribute('aria-describedby')).toContain(host!.querySelector('[role="alert"]')!.id)
    expect(input().value).toBe('1st')
  })

  test('a duplicate is explained without saving and the draft clears', () => {
    mount(['ooc'])
    type('[ooc]')
    pressEnter()
    expect(saved).toEqual([])
    expect(alertText()).toBe('voice.ignoredTagsDuplicate:ooc')
    expect(input().hasAttribute('aria-invalid')).toBe(false)
    expect(input().value).toBe('')
  })

  test('a mixed paste adds the valid tags and reports the rest', () => {
    mount(['ooc'])
    type('state, loc:extra, ooc, 9lives')
    pressEnter()
    expect(saved).toEqual([['ooc', 'state', 'loc']])
    expect(chips()).toEqual(['ooc', 'state', 'loc'])
    expect(alertText()).toBe('voice.ignoredTagsInvalid:9livesvoice.ignoredTagsDuplicate:ooc')
    expect(input().value).toBe('9lives')
  })

  test('pasting several lines shows them comma-separated, then adds every name', () => {
    mount()
    type('ct, ')
    input().setSelectionRange(4, 4)
    const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '\nloc, time\r\ndate, room.\n' } })
    act(() => { input().dispatchEvent(paste) })
    expect(paste.defaultPrevented).toBe(true)
    expect(input().value).toBe('ct, loc, time, date, room.')
    act(() => addButton().click())
    expect(saved).toEqual([['ct', 'loc', 'time', 'date', 'room']])
  })

  test('a single-line paste is left to the browser', () => {
    mount()
    const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'loc, time' } })
    act(() => { input().dispatchEvent(paste) })
    expect(paste.defaultPrevented).toBe(false)
  })

  test('editing the draft clears a previous error', () => {
    mount()
    type('1st')
    pressEnter()
    expect(alertText()).toBe('voice.ignoredTagsInvalid:1st')
    type('first')
    expect(alertText()).toBe('')
    expect(input().hasAttribute('aria-invalid')).toBe(false)
  })

  test('removing a tag saves the shorter list and returns focus to the input', () => {
    mount(['state', 'ooc'])
    const remove = host!.querySelector<HTMLButtonElement>('button[aria-label="voice.ignoredTagsRemove:state"]')!
    act(() => remove.focus())
    act(() => remove.click())
    expect(saved).toEqual([['ooc']])
    expect(chips()).toEqual(['ooc'])
    expect(document.activeElement).toBe(input())
    act(() => host!.querySelector<HTMLButtonElement>('button[aria-label="voice.ignoredTagsRemove:ooc"]')!.click())
    expect(saved.at(-1)).toEqual([])
    expect(host!.textContent).toContain('voice.ignoredTagsEmpty')
  })

  const buttonByText = (text: string) => Array.from(host!.querySelectorAll('button'))
    .find((button) => button.textContent === text) as HTMLButtonElement | undefined
  const statusText = () => host!.querySelector('[role="status"]')?.textContent

  test('list actions only appear when there are tags', () => {
    mount()
    expect(buttonByText('voice.ignoredTagsCopyAll')).toBeUndefined()
    expect(buttonByText('voice.ignoredTagsClearAll')).toBeUndefined()
  })

  test('Copy all copies a comma-separated list that pastes straight back in', async () => {
    mount(['internal_states', 'state', 'ooc'])
    await act(async () => { buttonByText('voice.ignoredTagsCopyAll')!.click() })
    expect(clipboardWrites).toEqual(['internal_states, state, ooc'])
    expect(parseTtsIgnoredTagDraft(clipboardWrites[0], []).added).toEqual(['internal_states', 'state', 'ooc'])
    expect(buttonByText('voice.ignoredTagsCopied')).toBeDefined()
    expect(statusText()).toBe('voice.ignoredTagsCopied')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, COPY_FEEDBACK_MS + 50)) })
    expect(buttonByText('voice.ignoredTagsCopyAll')).toBeDefined()
    expect(statusText()).toBe('')
  })

  test('a failed copy says so instead of claiming success', async () => {
    clipboardFails = true
    mount(['ooc'])
    await act(async () => { buttonByText('voice.ignoredTagsCopyAll')!.click() })
    expect(Array.from(host!.querySelectorAll('[role="alert"]')).map((node) => node.textContent))
      .toContain('voice.ignoredTagsCopyFailed')
    expect(buttonByText('voice.ignoredTagsCopied')).toBeUndefined()
    expect(statusText()).toBe('')
  })

  test('Clear all asks first; cancel keeps every tag', () => {
    mount(['state', 'ooc'])
    act(() => buttonByText('voice.ignoredTagsClearAll')!.click())
    const dialog = host!.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('voice.ignoredTagsClearTitle')
    expect(dialog.textContent).toContain('voice.ignoredTagsClearMessage:2')
    act(() => host!.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click())
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(saved).toEqual([])
    expect(chips()).toEqual(['state', 'ooc'])
    expect(document.activeElement).toBe(buttonByText('voice.ignoredTagsClearAll')!)
  })

  test('confirming Clear all empties the list and returns focus to the input', () => {
    mount(['state', 'ooc'])
    act(() => buttonByText('voice.ignoredTagsClearAll')!.click())
    act(() => host!.querySelector<HTMLButtonElement>('[data-action="confirm"]')!.click())
    expect(saved).toEqual([[]])
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.textContent).toContain('voice.ignoredTagsEmpty')
    expect(document.activeElement).toBe(input())
  })
})
