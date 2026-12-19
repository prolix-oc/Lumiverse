import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'

async function galleryRoundTrip({ sized, refreshHistory = false }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  const list = document.querySelector('[data-component="MessageList"]')
  const row = index => list.querySelector('[data-virtual-index][data-message-index="' + index + '"]')
  const gallery = () => row(8)
  const top = el => el.getBoundingClientRect().top
  const scroll = deltaY => {
    list.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }))
    list.scrollTop += deltaY
  }
  const store = window.scrollFixtureStore
  const attachments = Array.from({ length: 5 }, (_, i) => ({
    type: 'image', image_id: 'reflow-gallery-' + i, original_filename: 'art-' + i,
    ...(sized ? { width: 960, height: 720 } : {}),
  }))
  document.documentElement.setAttribute('data-tauri-desktop', '')
  document.documentElement.setAttribute('data-platform', 'macos')
  const messages = store.getState().messages.slice(0, 13).map((m, i) => {
    const content = Array.from({ length: i === 8 ? 5 : 17 }, (_, j) => 'Paragraph ' + i + '.' + j).join('\n\n')
    return { ...m, content, swipes: [content], extra: i === 8 ? { attachments } : {} }
  })
  store.setState({ messages, totalChatLength: messages.length })
  const images = () => [...list.querySelectorAll('img[alt^="art-"]')]
  for (let i = 0; i < 100 && (!gallery() || list.querySelector('[data-display-pending]')); i++) await wait(40)
  scroll(top(gallery()) - top(list) - 100)
  for (const image of images()) image.loading = 'eager'
  await Promise.all(images().map(image => image.decode()))
  await wait(650)
  scroll(top(gallery()) - top(list) - 100)
  await wait(300)
  const original = gallery()
  const start = list.scrollTop
  const height = original.offsetHeight
  const space = original.parentElement
  const spaceHeight = space.offsetHeight
  const scrollHeight = list.scrollHeight
  let peakSpaceChange = 0
  let peakScrollHeightChange = 0
  const sampleListHeight = () => {
    peakSpaceChange = Math.max(peakSpaceChange, Math.abs(space.offsetHeight - spaceHeight))
    peakScrollHeightChange = Math.max(peakScrollHeightChange, Math.abs(list.scrollHeight - scrollHeight))
  }
  const marker = () => gallery()?.querySelector('[data-component="MessageContent"] p')
  const y = top(marker())
  const lines = images().map(image => Math.round(top(image)))
  if (lines.length !== 5 || new Set(lines).size !== 2 || lines.filter(line => line === lines[0]).length !== 3) {
    throw new Error('Expected 3+2 gallery')
  }
  for (let i = 0; i < 40 && gallery(); i++) {
    scroll(-180)
    await frame()
    sampleListHeight()
  }
  await wait(350)
  sampleListHeight()
  if (gallery() || original.isConnected) throw new Error('Gallery did not leave overscan')
  if (refreshHistory) {
    // Refetching history or receiving an updated message can replace the
    // attachment objects even when the images themselves haven't changed.
    const state = store.getState()
    const fresh = JSON.parse(JSON.stringify(state.messages))
    state.reconcileMessagesTail({ data: fresh, total: fresh.length, offset: 0 })
  }
  // A browser may reuse even a no-store image within the same document.
  // Simulate eviction by changing only the preview URL, not the attachment.
  const { imagesApi } = await import('/src/api/images.ts')
  const preview = imagesApi.largeUrl
  imagesApi.largeUrl = id => preview(id) + '&reload=1'

  let peakTextShift = 0
  let peakHeightChange = 0
  let pendingInView = false
  const sample = () => {
    sampleListHeight()
    const current = gallery()
    if (!current) return
    peakHeightChange = Math.max(peakHeightChange, Math.abs(current.offsetHeight - height))
    const text = marker()
    if (!text) return
    if (top(text) < list.getBoundingClientRect().bottom && images().some(image => !image.complete)) pendingInView = true
    // Subtract commanded motion: scrollTop alone won't detect the prose
    // below the images jumping up and then returning to the same pixel.
    peakTextShift = Math.max(peakTextShift, Math.abs(top(text) - y + list.scrollTop - start))
  }
  scroll(start - list.scrollTop - 240)
  await frame()
  sample()
  scroll(240)
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    await frame()
    sample()
    if (images().length === 5 && images().every(image => image.naturalWidth > 0)) break
  }
  await frame()
  sample()
  await frame()
  sample()
  if (!gallery() || !marker() || images().length !== 5 || images().some(i => !i.naturalWidth)) throw new Error('Gallery did not reload')
  return { sized, refreshHistory, pendingInView, peakTextShift, peakHeightChange, peakSpaceChange, peakScrollHeightChange, drift: top(marker()) - y }
}

const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      for (const scenario of [{ sized: true }, { sized: false }, { sized: false, refreshHistory: true }]) {
        const page = await runtime.browser.newPage({ viewport: { width: 1000, height: 1100 }, reducedMotion: 'no-preference' })
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=reflow&cards=bubble&glass=1&delay=50`)
        await page.waitForFunction(() => {
          const list = document.querySelector('[data-component="MessageList"]')
          return list && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
        })
        const result = await page.evaluate(galleryRoundTrip, scenario)
        console.log(name, JSON.stringify(result))
        assert.deepEqual(errors, [])
        assert(result.pendingInView, 'Expected to return before the previews loaded')
        assert(result.peakHeightChange <= 1, 'Remounted gallery changed row height')
        assert(result.peakSpaceChange <= 1, 'Scrolling the gallery out and back changed the virtual list height')
        assert(result.peakScrollHeightChange <= 1, 'Scrolling the gallery out and back changed the scroller height')
        assert(result.peakTextShift <= 1, 'Prose jumped while previews were pending')
        assert(Math.abs(result.drift) <= 1, 'Lost reading position on return')
        await page.close()
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
