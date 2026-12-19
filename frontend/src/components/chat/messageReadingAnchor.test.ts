import { expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { createMessageReadingAnchor } from './messageReadingAnchor'

function fixture() {
  const dom = new JSDOM(`<main><article data-virtual-index="1" data-item-type="message">
    <section data-component="MessageContent"><div data-lumiverse-html-island></div><p>Here</p></section>
  </article></main>`)
  const view = dom.window
  const list = view.document.querySelector('main')!
  const row = view.document.querySelector('article')!
  const body = view.document.querySelector('section')!
  const observed = new Set<Element>()
  let resize: () => void
  let idle: (() => void) | undefined
  let rowTop = -200
  let offset = 150
  let scroll = 0
  Object.assign(view, {
    setTimeout: (fn: () => void) => { idle = fn; return 1 },
    clearTimeout: () => { idle = undefined },
    ResizeObserver: class {
      constructor(fn: () => void) { resize = fn }
      observe(el: Element) { observed.add(el) }
      disconnect() { observed.clear() }
    },
  })
  const rect = (top: number, height: number) => new view.DOMRect(0, top, 320, height)
  list.getBoundingClientRect = () => rect(0, 600)
  row.getBoundingClientRect = () => rect(rowTop, 1500)
  view.HTMLParagraphElement.prototype.getBoundingClientRect = () => rect(rowTop + offset * 1.5, 30)
  view.HTMLParagraphElement.prototype.getClientRects = function () {
    return [this.getBoundingClientRect()] as unknown as DOMRectList
  }
  const anchor = createMessageReadingAnchor(list, {
    scale: () => 1.5,
    canAnchor: () => true,
    adjust(delta) {
      scroll += Math.round(delta)
      return Math.round(delta)
    },
  })
  anchor.pause()
  idle?.()
  return {
    anchor, row, body, observed,
    scroll: () => scroll,
    shiftRow() { rowTop -= 90; resize() },
    move(change: number) { offset += change; resize() },
    close() { anchor.dispose(); view.close() },
  }
}

test('observes the dynamic host, ignores whole-row movement and accumulates fractional motion under zoom', () => {
  const f = fixture()
  try {
    expect(f.observed.has(f.body.firstElementChild!)).toBe(true)
    f.shiftRow()
    expect(f.scroll()).toBe(0)
    for (let i = 0; i < 20; i++) f.move(0.6)
    expect(f.scroll()).toBe(12)
    f.anchor.pause()
    f.move(80)
    expect(f.scroll()).toBe(12)
    expect(f.observed.size).toBe(0)
  } finally { f.close() }
})

test('holds through pending display and rebinds once, but never guesses between repeated paragraphs', async () => {
  const f = fixture()
  try {
    f.body.setAttribute('data-display-pending', '')
    f.body.innerHTML = ''
    f.move(120)
    expect(f.scroll()).toBe(0)
    f.body.removeAttribute('data-display-pending')
    f.body.innerHTML = '<p>Here</p>'
    f.anchor.contentChanged(f.row)
    f.anchor.contentChanged(f.row)
    await Promise.resolve()
    expect(f.scroll()).toBe(120)
    f.body.innerHTML = '<p>Here</p><p>Here</p>'
    f.move(-60)
    expect(f.anchor.row).toBeUndefined()
    expect(f.scroll()).toBe(120)
  } finally { f.close() }
})

test('teardown invalidates queued corrections', async () => {
  const f = fixture()
  f.anchor.contentChanged(f.row)
  f.close()
  await Promise.resolve()
  f.move(200)
  expect(f.scroll()).toBe(0)
  expect(f.observed.size).toBe(0)
})
