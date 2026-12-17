import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useMessageContextMenu } from './useMessageContextMenu'

const { window } = new JSDOM('<!doctype html><div id="root"></div><p id="other">Another message</p>')
const { document } = window
const copied: string[] = []
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  window,
  document,
  Element: window.Element,
  ShadowRoot: window.ShadowRoot,
  MouseEvent: window.MouseEvent,
})
Object.defineProperty(window.navigator, 'clipboard', {
  value: { writeText: async (text: string) => { copied.push(text) } },
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: window.navigator })

function Message() {
  const ref = useRef<HTMLDivElement>(null)
  const { position, copy, handlers } = useMessageContextMenu(ref, true, 'The **whole** message')
  return (
    <div ref={ref} {...handlers}>
      <div data-component="MessageContent">The <strong>whole</strong> message</div>
      <img alt="attachment" />
      {position && <button onClick={copy}>Copy</button>}
    </div>
  )
}

const host = document.querySelector('#root')!
let root: Root

beforeEach(() => {
  copied.length = 0
  root = createRoot(host)
  act(() => root.render(<Message />))
})

afterEach(() => {
  act(() => root.unmount())
  document.getSelection()!.removeAllRanges()
  jest.useRealTimers()
})

function openMenu(target: Element, button = 2) {
  const event = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button })
  act(() => { target.dispatchEvent(event) })
  return event
}

test('copies the original rendered selection after the menu click clears it', () => {
  const body = host.querySelector('[data-component="MessageContent"]')!
  const selection = document.getSelection()!
  selection.setBaseAndExtent(body.firstChild!, 3, body.lastChild!, 1)
  expect(openMenu(body).defaultPrevented).toBe(true)

  selection.removeAllRanges()
  act(() => host.querySelector('button')!.click())
  expect(copied).toEqual([' whole '])
})

test('copies the full message when the selection belongs to another message', () => {
  document.getSelection()!.selectAllChildren(document.querySelector('#other')!)
  openMenu(host.querySelector('strong')!)
  act(() => host.querySelector('button')!.click())
  expect(copied).toEqual(['The **whole** message'])
})

test('ignores a word selected by the browser during the right-click itself', () => {
  const word = host.querySelector('strong')!
  act(() => { word.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 2, pointerType: 'mouse' })) })
  document.getSelection()!.selectAllChildren(word)
  openMenu(word)
  act(() => host.querySelector('button')!.click())
  expect(copied).toEqual(['The **whole** message'])
})

test('leaves a touch hold on message text to the OS and keeps the menu on media', () => {
  jest.useFakeTimers()
  const text = host.querySelector('strong')!
  const image = host.querySelector('img')!
  const touchStart = () => new window.TouchEvent('touchstart', {
    bubbles: true,
    touches: [{ clientX: 30, clientY: 40 } as Touch],
  })

  act(() => {
    text.dispatchEvent(touchStart())
    jest.advanceTimersByTime(500)
  })
  expect(openMenu(text, 0).defaultPrevented).toBe(false)
  expect(host.querySelector('button')).toBeNull()

  act(() => {
    image.dispatchEvent(touchStart())
    jest.advanceTimersByTime(500)
    image.dispatchEvent(new window.TouchEvent('touchend', { bubbles: true }))
  })
  expect(host.querySelector('button')?.textContent).toBe('Copy')
})
