import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { LazyMotion, domAnimation } from 'motion/react'

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
let reducedMotion = false

Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  SVGElement: dom.window.SVGElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  PointerEvent: dom.window.MouseEvent,
  Event: dom.window.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
})

dom.window.matchMedia = (media: string) => ({
  media,
  matches: media.includes('prefers-reduced-motion') ? reducedMotion : false,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
})
dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof dom.window.HTMLCanvasElement.prototype.getContext
dom.window.requestAnimationFrame = (cb: FrameRequestCallback) => globalThis.setTimeout(() => cb(performance.now()), 16) as unknown as number
dom.window.cancelAnimationFrame = (id: number) => globalThis.clearTimeout(id)

// Dynamic imports must run after JSDOM installs window/document on globalThis.
const { default: LumiverseSpoolLogo } = await import('@/components/shared/LumiverseSpoolLogo')
const { default: HolidayCardModal } = await import('./HolidayCardModal')
const { createRoot } = await import('react-dom/client')

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

beforeEach(() => {
  reducedMotion = false
  dom.window.localStorage.clear()
  document.body.innerHTML = '<div id="root"></div>'
  document.body.style.overflow = ''
})

afterAll(() => dom.window.close())

function dispatchPointer(target: Element, type: string, clientX: number, clientY: number) {
  const evt = new dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
  })
  Object.defineProperty(evt, 'pointerId', { value: 1 })
  Object.defineProperty(evt, 'pointerType', { value: 'mouse' })
  target.dispatchEvent(evt)
}

describe('LumiverseSpoolLogo', () => {
  test('renders static spool outside holiday season', async () => {
    const onTrigger = mock(() => {})
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<LumiverseSpoolLogo size={28} onHolidayTrigger={onTrigger} now={new Date(2026, 6, 4)} />)
    })
    try {
      expect(document.querySelector('[data-holiday-spool-trigger]')).toBeNull()
      expect(document.querySelector('svg')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('triggers holiday card when loose thread is pulled downward during season', async () => {
    const onTrigger = mock(() => {})
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<LumiverseSpoolLogo size={28} onHolidayTrigger={onTrigger} now={new Date(2026, 11, 24)} />)
    })
    try {
      const btn = document.querySelector('[data-holiday-spool-trigger]')!
      expect(btn).not.toBeNull()
      await act(async () => {
        dispatchPointer(btn, 'pointerdown', 30, 30)
        dispatchPointer(btn, 'pointermove', 34, 92)
        dispatchPointer(btn, 'pointerup', 34, 92)
      })
      expect(onTrigger).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('triggers holiday card after 3 short taps or Enter key', async () => {
    const onTrigger = mock(() => {})
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(<LumiverseSpoolLogo size={36} onHolidayTrigger={onTrigger} now={new Date(2026, 11, 24)} />)
    })
    try {
      const btn = document.querySelector('[data-holiday-spool-trigger]')!
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          dispatchPointer(btn, 'pointerdown', 20, 20)
          dispatchPointer(btn, 'pointerup', 20, 20)
        })
      }
      expect(onTrigger).toHaveBeenCalledTimes(0)

      await act(async () => {
        dispatchPointer(btn, 'pointerdown', 20, 20)
        dispatchPointer(btn, 'pointerup', 20, 20)
      })
      expect(onTrigger).toHaveBeenCalledTimes(1)

      await act(async () => {
        btn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(onTrigger).toHaveBeenCalledTimes(2)
    } finally {
      await act(async () => root.unmount())
    }
  })
})

describe('HolidayCardModal', () => {
  test('opens with wax-sealed envelope, unseals to 3D flip card, flips to Prolix letter, and closes on Escape', async () => {
    const onClose = mock(() => {})
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(
        <LazyMotion features={domAnimation}>
          <HolidayCardModal isOpen onClose={onClose} />
        </LazyMotion>,
      )
    })
    try {
      const dialog = document.querySelector('[data-component="HolidayCardModal"]')!
      expect(dialog.getAttribute('data-holiday-stage')).toBe('envelope')

      const envBtn = document.querySelector<HTMLButtonElement>('[data-holiday-envelope]')!
      expect(envBtn).not.toBeNull()
      await act(async () => {
        envBtn.click()
        await delay(620)
      })

      expect(dialog.getAttribute('data-holiday-stage')).toBe('card')
      const card = document.querySelector('[data-holiday-card]')!
      expect(card.getAttribute('data-flipped')).toBe('false')

      const flipBtn = document.querySelector<HTMLButtonElement>('[data-holiday-flip-btn]')!
      await act(async () => {
        flipBtn.click()
      })
      expect(card.getAttribute('data-flipped')).toBe('true')
      expect(document.body.textContent).toContain('Happy Holidays from the Loom')
      expect(document.body.textContent).toContain('Prolix')

      await act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => root.unmount())
    }
  })

  test('skips directly to card under prefers-reduced-motion', async () => {
    reducedMotion = true
    const root = createRoot(document.getElementById('root')!)
    await act(async () => {
      root.render(
        <LazyMotion features={domAnimation}>
          <HolidayCardModal isOpen onClose={() => {}} />
        </LazyMotion>,
      )
    })
    try {
      const dialog = document.querySelector('[data-component="HolidayCardModal"]')!
      expect(dialog.getAttribute('data-holiday-stage')).toBe('card')
    } finally {
      await act(async () => root.unmount())
    }
  })
})
