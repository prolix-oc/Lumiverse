import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { clearEmbeddedImageSizes } from './embeddedImageSizing'
import { reconcileMessageHtml } from './reconcileMessageHtml'

const reservation = 'data-lumiverse-embedded-image-size'
const widthHint = '--lumiverse-embedded-image-width'
const dom = new JSDOM('<!doctype html>', { url: 'https://lumiverse.test/chat' })
const { document, Event } = dom.window
const previousNode = globalThis.Node

beforeAll(() => { globalThis.Node = dom.window.Node })
afterAll(() => { globalThis.Node = previousNode; dom.window.close() })

function patch(root: HTMLElement | ShadowRoot, html: string): HTMLImageElement {
  const template = document.createElement('template')
  const desired = template.content.ownerDocument.createElement('div')
  desired.innerHTML = html
  reconcileMessageHtml(root, desired)
  return root.querySelector('img')!
}

function load(image: HTMLImageElement, width = 640, height = 480) {
  Object.defineProperties(image, {
    currentSrc: { value: image.src, configurable: true },
    naturalWidth: { value: width, configurable: true },
    naturalHeight: { value: height, configurable: true },
  })
  image.dispatchEvent(new Event('load'))
}

afterEach(() => clearEmbeddedImageSizes())

describe('embedded image reservations', () => {
  test('reuses natural dimensions across prose and shadow roots without changing the source', () => {
    const prose = document.createElement('div')
    const src = '/images/picture.png'
    const original = patch(prose, `<img src="${src}" alt="Art" loading="lazy">`)
    expect(original.hasAttribute(reservation)).toBe(false)
    load(original)
    patch(prose, '<p>Unmount the image</p>')

    const shadow = document.createElement('div').attachShadow({ mode: 'open' }) as unknown as ShadowRoot
    const authored = 'height: 100px;'
    const image = patch(shadow, `<img src="${src}" style="${authored}" alt="Art" loading="lazy">`)
    expect(image.hasAttribute(reservation)).toBe(true)
    expect(image.style.getPropertyValue(widthHint)).toBe('640px')
    expect(image.getAttribute('src')).toBe(src)
    expect(image.getAttribute('loading')).toBe('lazy')
    expect(image.style.height).toBe('100px')

    const afterStreamPatch = patch(shadow, `<img src="${src}" style="height: 90px;"><p>More text</p>`)
    expect(afterStreamPatch).toBe(image)
    expect(image.style.getPropertyValue(widthHint)).toBe('640px')
    load(image)
    expect(image.hasAttribute(reservation)).toBe(false)
    expect(image.style.getPropertyValue(widthHint)).toBe('')
    expect(image.style.height).toBe('90px')
  })

  test('keeps authored dimensions and skips responsive and different sources', () => {
    const root = document.createElement('div')
    const src = '/images/picture.png'
    load(patch(root, `<img src="${src}">`))

    for (const html of [
      `<img src="${src}" width="120" height="60">`,
      `<img src="${src}" srcset="/images/portrait.png 2x">`,
      `<picture><source srcset="/images/portrait.png"><img src="${src}"></picture>`,
      `<img src="${src}?variant=other">`,
    ]) {
      root.replaceChildren()
      expect(patch(root, html).hasAttribute(reservation)).toBe(false)
    }
  })

  test('clears the temporary hint after an error, and ignores loads from a cleared cache generation', () => {
    const root = document.createElement('div')
    const src = '/images/picture.png'
    load(patch(root, `<img src="${src}">`))
    root.replaceChildren()

    const pending = patch(root, `<img src="${src}">`)
    expect(pending.hasAttribute(reservation)).toBe(true)
    pending.dispatchEvent(new Event('error'))
    expect(pending.hasAttribute(reservation)).toBe(false)
    expect(pending.hasAttribute('style')).toBe(false)

    root.replaceChildren()
    const oldAccountImage = patch(root, `<img src="${src}">`)
    clearEmbeddedImageSizes()
    load(oldAccountImage)
    root.replaceChildren()
    expect(patch(root, `<img src="${src}">`).hasAttribute(reservation)).toBe(false)
  })
})
