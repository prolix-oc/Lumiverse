import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { createTelemetryCollector } from '../../scripts/e2e-diagnostics/telemetry.mjs'
import { startMessageListServer } from './message-list-server.mjs'

// Measure a paragraph's viewport position, NOT scrollTop. Keeping scrollTop
// unchanged can still move the reader by the entire height of an inserted image.
async function prepareProbe() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const list = document.querySelector('[data-component="MessageList"]')
  const row = list.querySelector('[data-virtual-index][data-message-id="message-119"]')
  const paragraphs = () => [...row.querySelectorAll('[data-component="MessageContent"] p')]
  const marker = () => paragraphs().find(p => p.textContent === 'Reading line 42.')
  const islands = () => [...row.querySelectorAll('[data-lumiverse-html-island]')]
  const widget = i => islands()[i].shadowRoot.querySelector('article')
  const prose = start => Array.from({ length: 36 }, (_, i) => 'Reading line ' + (start + i) + '.').join('\n\n')
  const island = '<div><style>article{height:180px}</style><article>Map</article></div>'
  const replace = state => {
    const content = [prose(0), island, '[status:' + state + ']', prose(36), island, prose(72)].join('\n\n')
    const store = window.scrollFixtureStore
    store.setState({ messages: store.getState().messages.map(m =>
      m.id === 'message-119' ? { ...m, content, swipes: [content] } : m) })
  }
  replace('shown')
  for (let i = 0; !marker() && i < 100; i++) await wait(50)
  if (!marker() || islands().length !== 2) throw new Error('Expected prose around two HTML islands')
  // While pinned, the same resize should follow the tail, not preserve prose.
  for (const height of [480, 180]) {
    widget(1).style.height = height + 'px'
    await wait(350)
    const gap = list.scrollHeight - list.clientHeight - list.scrollTop
    if (Math.abs(gap) > 2) throw new Error('Pinned widget left a gap of ' + gap)
  }
  list.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
  list.scrollTop += marker().getBoundingClientRect().top - list.getBoundingClientRect().top - 96
  // Let both the initial display's 1500ms reflow flag and scroll direction expire.
  await wait(1750)
  const top = () => marker().getBoundingClientRect().top
  const origin = top()
  if (origin < 0 || origin > 200) throw new Error('Did not land on the reading line: ' + origin)

  const results = []
  async function measure(scenario, change, settle = 300) {
    // Begin the change inside a frame. Sample once per subsequent frame;
    // distinguish hidden pending content from text at the wrong position.
    await new Promise(requestAnimationFrame)
    const before = top()
    const size = row.offsetHeight
    const total = row.parentElement.offsetHeight
    const scroll = list.scrollTop
    let peak = 0
    let hidden = 0
    let frame
    const sample = () => {
      if (row.querySelector('[data-display-pending]') || !marker()) hidden++
      else peak = Math.max(peak, Math.abs(top() - before))
      frame = requestAnimationFrame(sample)
    }
    frame = requestAnimationFrame(sample)
    try {
      await change()
      await wait(settle)
    } finally { cancelAnimationFrame(frame) }
    const resize = row.offsetHeight - size
    const model = row.parentElement.offsetHeight - total
    if (Math.abs(resize - model) > 2) throw new Error(scenario + ': model drift ' + (model - resize))
    results.push({
      scenario, resize, peak: Math.round(peak), hidden,
      scroll: Math.round(list.scrollTop - scroll), drift: Math.round(top() - before),
    })
  }
  async function loadImage(index) {
    const image = new Image()
    islands()[index].shadowRoot.append(image)
    image.style.display = 'block'
    await wait(60)
    image.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="210"/>')
    await image.decode()
  }
  window.runReflowProbe = async () => {
    await measure('widget below', () => { widget(1).style.height = '420px' })
    await measure('widget above', () => { widget(0).style.height = '420px' })
    await measure('equal swap', () => {
      widget(0).style.height = '180px'
      widget(1).style.height = '660px'
    })
    await measure('reset below', () => { widget(1).style.height = '180px' })
    await measure('oversized growth', () => { widget(0).style.height = '4180px' })
    await measure('oversized shrink', () => { widget(0).style.height = '180px' })
    for (const [i, side] of ['above', 'below'].entries()) {
      await measure('image ' + side, () => loadImage(i))
      await measure('remove ' + side, () => islands()[i].shadowRoot.querySelector('img').remove())
    }
    await measure('regex hide', () => replace('hidden'), 650)
    await measure('regex restore', () => replace('shown'), 650)
    await measure('refresh hide', () => window.setFixtureStatusHidden(true), 650)
    await measure('refresh restore', () => window.setFixtureStatusHidden(false), 650)
    // A stale virtual range must not unmount the reading row when there are
    // many more messages after it. Newly mounted rows can refine estimates,
    // so measure the marker here rather than comparing the full model size.
    const store = window.scrollFixtureStore
    const messages = store.getState().messages
    const more = messages.slice(0, 40).map((m, i) => ({ ...m, id: 'after-' + i, index_in_chat: 120 + i }))
    const before = top()
    store.setState({ messages: [...messages, ...more], totalChatLength: messages.length + more.length })
    await wait(700)
    for (const height of [8180, 180]) {
      widget(0).style.height = height + 'px'
      await wait(550)
      if (!row.isConnected || Math.abs(top() - before) > 1) throw new Error('Lost reading position in history at ' + height + ': ' + (top() - before))
    }
    return results
  }
}

// Compare the actual assistant attachment renderer with and without dimensions
// in the message payload. Measure after insertion, before the bytes arrive.
async function probeAttachments() {
  const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
  const store = window.scrollFixtureStore
  const results = []
  for (const variant of ['unknown', 'sized', 'custom']) {
    const id = 'reflow-' + variant
    const known = variant !== 'unknown'
    const attachment = {
      image_id: id, original_filename: id, type: 'image',
      ...(known ? { width: 960, height: 720 } : {}),
    }
    store.setState({ chatImageSize: variant === 'custom' ? '75' : 'default', messages: store.getState().messages.map(m => m.id === 'message-119'
      ? { ...m, extra: { ...m.extra, attachments: [attachment] } } : m) })
    const findImage = () => row.querySelector(`img[alt="${id}"]`)
    for (let i = 0; !findImage() && i < 60; i++) await new Promise(requestAnimationFrame)
    const image = findImage()
    if (!image || image.complete) throw new Error('Expected a pending attachment: ' + id)
    const before = row.offsetHeight
    // The attachment may be too far above the reader for native lazy loading.
    image.loading = 'eager'
    await image.decode()
    await new Promise(requestAnimationFrame)
    results.push({ variant, growth: row.offsetHeight - before })
  }
  return results
}

async function runCase(server, runtime, name, width, cards) {
  const page = await runtime.browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390, reducedMotion: 'reduce' })
  try {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    // Vite can handle resize loop errors before pageerror sees them.
    await page.addInitScript(() => {
      window.reflowErrors = []
      window.addEventListener('error', event => window.reflowErrors.push(event.message))
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=reflow&delay=100&cards=${cards}`)
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-component="MessageList"]')
      return list && list.scrollHeight > list.clientHeight && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
    }, null, { timeout: 60000 })
    await page.evaluate(prepareProbe)
    const collector = await createTelemetryCollector(page)
    try {
      await collector.start('message reflow')
      const results = await page.evaluate(() => window.runReflowProbe())
      const { metricDelta, browser } = await collector.stop()
      const label = [name, width, cards].join(' ')
      console.log(label, JSON.stringify({ layouts: metricDelta.LayoutCount, events: browser.layoutEvents, results }))
      for (const r of results) {
        assert(r.scenario === 'equal swap' ? r.resize === 0 : r.resize !== 0, r.scenario + ' did not exercise the expected resize')
        if (r.scenario.startsWith('refresh')) assert.equal(r.hidden, 0, 'A compatible refresh must remain visible')
        assert(Math.abs(r.drift) <= 1, label + ': ' + r.scenario + ' moved the reader')
      }
    } finally { await collector.close() }
    const attachments = await page.evaluate(probeAttachments)
    console.log(name, width, cards, 'attachments', JSON.stringify(attachments))
    assert(attachments.slice(1).every(r => Math.abs(r.growth) <= 2), 'Known dimensions should reserve the image frame')
    assert.deepEqual(await page.evaluate(() => window.reflowErrors), [])
    assert.deepEqual(errors, [])
  } finally { await page.close() }
}

const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      for (const width of [1280, 390]) {
        for (const cards of (process.env.RESIZE_CARDS || 'minimal,bubble').split(',')) {
          await runCase(server, runtime, name, width, cards)
        }
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
