import { afterEach, describe, expect, mock, test } from 'bun:test'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://lumiverse.test/' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  navigator: dom.window.navigator,
  Event: dom.window.Event,
  FocusEvent: dom.window.FocusEvent,
})
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) => opts?.count !== undefined ? `${key}:${opts.count}` : key,
  }),
}))
mock.module('./VoiceSettings.module.css', () => ({
  default: new Proxy({}, { get: (_target, key) => String(key) }),
}))

// JSDOM has no layout, so each test sets the list's measured height.
let contentHeight = 0
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollHeight', {
  configurable: true,
  get() { return contentHeight },
})

// react-dom picks its input-event strategy at load time, so load it after the DOM exists.
const { createRoot } = await import('react-dom/client')
const { default: CollapsibleTagList, COLLAPSED_TAG_LIST_HEIGHT } = await import('./CollapsibleTagList')

let root: Root | null = null
let host: HTMLDivElement | null = null

function mount(count: number) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const chips = Array.from({ length: count }, (_, index) => createElement('li', { key: index }, createElement('button', { type: 'button' }, `tag${index}`)))
  act(() => root!.render(createElement(CollapsibleTagList, { count, children: createElement('ul', null, chips) })))
}

const viewport = () => host!.querySelector<HTMLDivElement>('div[id]')!
const toggle = () => host!.querySelector<HTMLButtonElement>('button[aria-controls]')

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe('CollapsibleTagList', () => {
  test('a list that fits renders in full with no toggle', () => {
    contentHeight = COLLAPSED_TAG_LIST_HEIGHT
    mount(5)
    expect(toggle()).toBeNull()
    expect(viewport().className).not.toContain('tagListViewportCollapsed')
    expect(viewport().style.maxHeight).toBe('')
  })

  test('a long list starts collapsed with a Show all toggle that names the count', () => {
    contentHeight = 400
    mount(101)
    expect(viewport().className).toContain('tagListViewportCollapsed')
    expect(viewport().style.maxHeight).toBe(`${COLLAPSED_TAG_LIST_HEIGHT}px`)
    expect(toggle()!.textContent).toBe('voice.tagListShowAll:101')
    expect(toggle()!.getAttribute('aria-expanded')).toBe('false')
    expect(toggle()!.getAttribute('aria-controls')).toBe(viewport().id)
  })

  test('Show all expands the list and Show less collapses it again', () => {
    contentHeight = 400
    mount(101)
    act(() => toggle()!.click())
    expect(viewport().className).not.toContain('tagListViewportCollapsed')
    expect(viewport().style.maxHeight).toBe('')
    expect(toggle()!.textContent).toBe('voice.tagListShowLess')
    expect(toggle()!.getAttribute('aria-expanded')).toBe('true')
    act(() => toggle()!.click())
    expect(viewport().className).toContain('tagListViewportCollapsed')
    expect(toggle()!.textContent).toBe('voice.tagListShowAll:101')
  })

  test('focusing a chip hidden under the fade expands the list', () => {
    contentHeight = 400
    mount(101)
    const lastChip = host!.querySelectorAll<HTMLButtonElement>('li button')[100]
    act(() => lastChip.focus())
    expect(viewport().className).not.toContain('tagListViewportCollapsed')
    expect(toggle()!.getAttribute('aria-expanded')).toBe('true')
  })
})
