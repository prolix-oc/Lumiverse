import { scheduleMicrotask } from '@/lib/schedule-microtask'
import { MESSAGE_ROW_MEASURING_ATTRIBUTE } from './messageRowMeasurement'

const BLOCKS = '[data-component="MessageContent"] :is(p,li,blockquote,h1,h2,h3,h4,h5,h6,pre)'
const DYNAMIC = '[data-lumiverse-html-island],[data-spindle-message-widget-host],[data-spindle-tag-display],img,video,iframe'
const IDLE_MS = 160

interface Anchor {
  row: HTMLElement
  block: HTMLElement
  text: string
  offset: number
  width: number
  scale: number
}

function isProse(block: HTMLElement) {
  return !block.closest('details,[data-spindle-mount],[data-spindle-tag-display],[data-lumiverse-inline-html-card]')
    && !block.querySelector('img,video,iframe,canvas,svg')
    && !!block.textContent?.trim()
}

function findReplacement({ row, block, text }: Anchor) {
  if (row.contains(block) && block.textContent === text) return block
  // A resolver can replace the entire prose tree. Never jump to an arbitrary
  // occurrence of a repeated line or try to match across messages.
  let match: HTMLElement | undefined
  for (const candidate of row.querySelectorAll<HTMLElement>(BLOCKS)) {
    if (candidate.tagName !== block.tagName || candidate.textContent !== text || !isProse(candidate)) continue
    if (match) return
    match = candidate
  }
  return match
}

/**
 * The virtualizer owns motion BETWEEN messages. Only track motion WITHIN the
 * one message crossing the top of an idle reader's viewport. Relative offsets
 * exclude virtual positioning, prepends and native scroll movement.
 */
export function createMessageReadingAnchor(list: HTMLElement, options: {
  canAnchor(row: HTMLElement): boolean
  scale(): number
  /** Return the distance the browser actually scrolled, in layout pixels. */
  adjust(delta: number): number
}) {
  const view = list.ownerDocument.defaultView!
  let anchor: Anchor | null = null
  let timer = 0
  let queued = false
  let disposed = false
  const observer = new view.ResizeObserver(() => restore())

  function clear() {
    anchor = null
    observer.disconnect()
    view.clearTimeout(timer)
    timer = 0
  }

  function pause(delay = IDLE_MS) {
    clear()
    if (!disposed) timer = view.setTimeout(capture, delay)
  }

  function observe(row: HTMLElement) {
    observer.disconnect()
    observer.observe(row)
    // Opposite changes to two islands can move text with zero row delta.
    for (const host of row.querySelectorAll(DYNAMIC)) observer.observe(host)
  }

  function capture() {
    timer = 0
    const viewport = list.getBoundingClientRect()
    for (const row of list.querySelectorAll<HTMLElement>('[data-virtual-index][data-item-type="message"]')) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom <= viewport.top || rect.top > viewport.top) continue
      if (!options.canAnchor(row) || row.hasAttribute(MESSAGE_ROW_MEASURING_ATTRIBUTE)
        || row.querySelector('[data-display-pending],[data-message-streaming]')) return
      const scale = options.scale()
      for (const block of row.querySelectorAll<HTMLElement>(BLOCKS)) {
        const box = block.getBoundingClientRect()
        if (box.bottom <= viewport.top || box.height < 1 || !isProse(block)) continue
        if (box.top >= viewport.bottom) break
        anchor = {
          row, block, text: block.textContent!, width: row.offsetWidth, scale,
          offset: (box.top - rect.top) / scale,
        }
        observe(row)
        return
      }
      return
    }
  }

  function restore(rebind = false) {
    if (!anchor) return
    const { row, scale } = anchor
    if (!list.contains(row) || !options.canAnchor(row) || row.querySelector('[data-message-streaming]')) {
      clear()
      return
    }
    if (row.querySelector('[data-display-pending]')) return
    if (row.offsetWidth !== anchor.width || scale !== options.scale()) return pause()
    const block = findReplacement(anchor)
    if (!block || !block.getClientRects().length) return pause()
    if (rebind || anchor.block !== block) observe(row)
    anchor.block = block
    const offset = (block.getBoundingClientRect().top - row.getBoundingClientRect().top) / scale
    const delta = offset - anchor.offset
    if (Math.abs(delta) < 0.5) return
    // Accumulate subpixel motion during animations instead of dropping the
    // browser's rounding error on every frame. Don't retry a clamped scroll.
    const applied = options.adjust(delta)
    anchor.offset = Math.abs(applied - delta) <= 1 ? anchor.offset + applied : offset
  }

  return {
    clear,
    pause,
    get row() { return anchor?.row },
    contentChanged(row: HTMLElement) {
      if (!anchor) {
        if (!timer) pause()
        return
      }
      if (anchor.row !== row || queued) return
      // Layout notifications can precede a widget insertion. Read the final
      // DOM after commit, even for a replacement with identical outer size.
      queued = true
      scheduleMicrotask(() => {
        queued = false
        if (anchor?.row === row) restore(true)
      })
    },
    dispose() {
      disposed = true
      clear()
    },
  }
}
