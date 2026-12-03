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
    t: (key: string, opts?: { tag?: string }) => (opts?.tag ? `${key}:${opts.tag}` : key),
  }),
}))
mock.module('./VoiceSettings.module.css', () => ({
  default: new Proxy({}, { get: (_target, key) => String(key) }),
}))

// react-dom picks its input-event strategy at load time, so load it after the DOM exists.
const { createRoot } = await import('react-dom/client')
const { default: TtsSpokenTagsSetting, validateTtsSpokenTag } = await import('./TtsSpokenTagsSetting')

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

beforeEach(() => { saved = [] })
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe('validateTtsSpokenTag', () => {
  test('explains each rejected draft and normalizes accepted ones', () => {
    expect(validateTtsSpokenTag('<Speech>', [])).toEqual({ name: 'speech' })
    expect(validateTtsSpokenTag('two words', [])).toEqual({ error: 'invalid' })
    expect(validateTtsSpokenTag('SPAN', [])).toEqual({ error: 'builtIn' })
    expect(validateTtsSpokenTag('speech', ['speech'])).toEqual({ error: 'duplicate' })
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

  test.each([
    ['two words', 'voice.spokenTagsInvalid'],
    ['P', 'voice.spokenTagsBuiltIn:p'],
    ['<speech>', 'voice.spokenTagsDuplicate:speech'],
  ])('rejects %s without saving and keeps the draft for correction', (draft, message) => {
    mount(['speech'])
    type(draft)
    pressEnter()
    expect(saved).toEqual([])
    expect(alertText()).toBe(message)
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(input().getAttribute('aria-describedby')).toContain(host!.querySelector('[role="alert"]')!.id)
    expect(input().value).toBe(draft)
  })

  test('editing the draft clears a previous error', () => {
    mount()
    type('two words')
    pressEnter()
    expect(alertText()).toBe('voice.spokenTagsInvalid')
    type('two-words')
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
})
