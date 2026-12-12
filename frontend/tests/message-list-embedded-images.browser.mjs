import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'

const scenarios = ['markdown', 'html', 'island']
const fixtureImage = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><rect width="960" height="720" fill="gray"/></svg>'

async function prepareRoundTrip(kind) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  const list = document.querySelector('[data-component="MessageList"]')
  const row = () => list.querySelector('[data-virtual-index][data-message-index="8"]')
  const contentRoot = () => kind === 'island'
    ? row()?.querySelector('[data-lumiverse-html-island]')?.shadowRoot
    : row()?.querySelector('[data-component="MessageContent"]')
  const image = () => contentRoot()?.querySelector('img[alt="Embedded art"]')
  const marker = () => [...(contentRoot()?.querySelectorAll('p') ?? [])].find(p => p.textContent === 'Text after the image.')
  const top = el => el.getBoundingClientRect().top
  const scroll = deltaY => {
    list.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }))
    list.scrollTop += deltaY
  }
  const src = `/api/v1/images/embedded-reflow-${kind}.svg`
  const embedded = kind === 'markdown'
    ? `![Embedded art](${src})\n\nText after the image.`
    : kind === 'html'
      ? `<img src="${src}" alt="Embedded art" style="width: 210px; max-width: 100%">\n\nText after the image.`
      : `<div class="not-island-prose"><style>.art {display:block;width:190px;max-width:100%}</style><img class="art" src="${src}" alt="Embedded art"><p>Text after the image.</p></div>`
  const store = window.scrollFixtureStore
  const messages = store.getState().messages.slice(0, 13).map((m, i) => {
    const content = i === 8 ? embedded : Array.from({ length: 17 }, (_, j) => `Paragraph ${i}.${j}`).join('\n\n')
    return { ...m, content, swipes: [content] }
  })
  store.setState({ messages, totalChatLength: messages.length })
  for (let i = 0; i < 100 && (!image() || !marker() || list.querySelector('[data-display-pending]')); i++) await wait(40)
  if (!image() || !marker()) throw new Error(`Missing ${kind} image or marker`)
  scroll(top(row()) - top(list) - 80)
  image().loading = 'eager'
  await image().decode()
  await wait(650)
  scroll(top(row()) - top(list) - 80)
  await wait(300)

  const originalRow = row()
  const originalOffset = list.scrollTop
  const originalTextTop = top(marker())
  const space = originalRow.parentElement
  const initial = [image().offsetWidth, image().offsetHeight, originalRow.offsetHeight, space.offsetHeight, list.scrollHeight]
  const peak = initial.map(() => 0)
  let peakTextShift = 0
  const sample = () => {
    const currentImage = image()
    const currentRow = row()
    const values = [currentImage?.offsetWidth, currentImage?.offsetHeight, currentRow?.offsetHeight, space.offsetHeight, list.scrollHeight]
    values.forEach((value, index) => {
      if (value !== undefined) peak[index] = Math.max(peak[index], Math.abs(value - initial[index]))
    })
    const text = marker()
    if (text) peakTextShift = Math.max(peakTextShift, Math.abs(top(text) - originalTextTop + list.scrollTop - originalOffset))
  }

  for (let i = 0; i < 40 && row(); i++) {
    scroll(-180)
    await frame()
  }
  await wait(350)
  if (row() || originalRow.isConnected) throw new Error(`The ${kind} row did not leave overscan`)
  sample()

  const insertBefore = Node.prototype.insertBefore
  let sampleFrame
  window.embeddedImageProbe = {
    start() {
      // A document can reuse an already loaded image even with no-store. Bust
      // the request at live insertion, after reconciliation saw the unchanged
      // authored URL and had a chance to reserve its cached dimensions.
      Node.prototype.insertBefore = function (node, before) {
        if (node.localName === 'img' && node.getAttribute('src') === src) node.setAttribute('src', `${src}?remount=1`)
        return insertBefore.call(this, node, before)
      }
      const tick = () => { sample(); sampleFrame = requestAnimationFrame(tick) }
      sampleFrame = requestAnimationFrame(tick)
      scroll(originalOffset - list.scrollTop)
    },
    pendingInView() {
      const current = image()
      return !!current && !current.complete && current.naturalWidth === 0 && top(current) < list.getBoundingClientRect().bottom
    },
    async finish() {
      await image().decode()
      await frame()
      await frame()
      sample()
      cancelAnimationFrame(sampleFrame)
      Node.prototype.insertBefore = insertBefore
      return { kind, peak, peakTextShift, reservedAfterLoad: image().hasAttribute('data-lumiverse-embedded-image-size') }
    },
  }
}

const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      for (const kind of scenarios) {
        const page = await runtime.browser.newPage({ viewport: { width: 1000, height: 1100 }, reducedMotion: 'reduce' })
        let holdResponses = false
        let release
        const held = new Promise(resolve => { release = resolve })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        try {
          await page.route(/\/api\/v1\/images\/embedded-reflow-.*\.svg(?:\?|$)/, async route => {
            if (holdResponses) await held
            await route.fulfill({ contentType: 'image/svg+xml', headers: { 'cache-control': 'no-store' }, body: fixtureImage })
          })
          await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=reflow&cards=bubble&delay=50`)
          await page.waitForFunction(() => {
            const list = document.querySelector('[data-component="MessageList"]')
            return list && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
          })
          await page.evaluate(prepareRoundTrip, kind)
          holdResponses = true
          await page.evaluate(() => window.embeddedImageProbe.start())
          await page.waitForFunction(() => window.embeddedImageProbe.pendingInView(), null, { timeout: 5000 })
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          release()
          const result = await page.evaluate(() => window.embeddedImageProbe.finish())
          console.log(name, JSON.stringify(result))
          assert.deepEqual(errors, [])
          assert(result.peak.every(delta => delta <= 1), 'Image, row, or scroll size changed')
          assert(result.peakTextShift <= 1, 'Text below the image jumped')
          assert.equal(result.reservedAfterLoad, false)
        } finally {
          release()
          await page.close()
        }
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
