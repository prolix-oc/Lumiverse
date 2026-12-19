import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'

async function exerciseScrollRace() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const frame = () => new Promise(requestAnimationFrame)
  const list = document.querySelector('[data-component="MessageList"]')
  const row = index => list.querySelector('[data-virtual-index][data-message-index="' + index + '"]')
  const wheel = deltaY => list.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }))
  const store = window.scrollFixtureStore
  const attachments = Array.from({ length: 5 }, (_, i) => ({
    type: 'image', image_id: 'reflow-' + i, original_filename: 'art-' + i, width: 960, height: 720,
  }))
  const content = Array.from({ length: 120 }, (_, i) => 'Reading paragraph ' + i).join('\n\n')
  store.setState({ messages: store.getState().messages.map(m => {
    if (m.id === 'message-118') return { ...m, extra: { attachments } }
    if (m.id === 'message-119') return { ...m, content, swipes: [content] }
    return m
  }) })
  for (let i = 0; i < 100 && !row(119)?.textContent.includes('Reading paragraph 119'); i++) await wait(40)
  const gallery = row(118)
  const reader = row(119)
  const top = el => el.getBoundingClientRect().top
  const images = [...gallery.querySelectorAll('img[alt^="art-"]')]
  for (const image of images) image.loading = 'eager'
  await Promise.all(images.map(image => image.decode()))
  wheel(-100)
  list.scrollTop += top(gallery) - top(list)
  await wait(1750)
  const lines = new Set(images.map(image => Math.round(top(image))))
  if (images.length !== 5 || lines.size !== 2) throw new Error('Expected five images on two lines')
  const results = []
  // First test an ordinary scroll across the two fully loaded image lines.
  for (const step of [420, -420]) {
    const y = top(reader)
    wheel(step)
    list.scrollTop += step
    await wait(220)
    results.push({ step, drift: top(reader) - y + step })
  }

  // Simulate the WebView moving scrollTop after the scroll event phase but
  // before the virtualizer's deferred observer consumes the new row height.
  // The next scroll event is a frame away. The correction must preserve the
  // user's entire step, even if the old row end was crossed in that frame.
  for (const [gap, step, width] of [[300, 96, 210], [300, -80, 240], [-32, 96, 210]]) {
    wheel(-100)
    list.scrollTop += top(reader) - top(list) + gap
    await wait(250)
    const y = top(reader)
    const height = gallery.offsetHeight
    const scroll = list.scrollTop
    await frame()
    for (const image of images) image.closest('button').style.width = width + 'px'
    await frame()
    wheel(step)
    list.scrollTop += step
    await wait(280)
    results.push({ gap, step, resize: gallery.offsetHeight - height, scroll: list.scrollTop - scroll, drift: top(reader) - y + step })
  }

  // A frame timestamp can predate a navigation started or retargeted in
  // the same frame. Reproduce that ordering, then interrupt the animation.
  const start = list.scrollTop
  const began = performance.now()
  const raf = window.requestAnimationFrame
  window.requestAnimationFrame = callback => raf.call(window, () => callback(began - 4))
  try {
    window.dispatchEvent(new Event('lumiverse:chat-scroll-bottom'))
  } finally {
    window.requestAnimationFrame = raf
  }
  let elapsed
  for (let i = 0; i < 30 && list.scrollTop === start; i++) elapsed = (await frame()) - began
  const end = list.scrollHeight - list.clientHeight
  if (list.scrollTop <= start || list.scrollTop >= end - 1) {
    throw new Error('Expected an in-progress navigation: ' + JSON.stringify({ start, current: list.scrollTop, end, elapsed }))
  }
  wheel(-120)
  list.scrollTop -= 120
  const interrupted = list.scrollTop
  await wait(700)
  results.push({ interrupted: true, drift: list.scrollTop - interrupted })
  return results
}

const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      const page = await runtime.browser.newPage({ viewport: { width: 1000, height: 1100 }, reducedMotion: 'no-preference' })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=reflow&cards=bubble&delay=50`)
      await page.waitForFunction(() => {
        const list = document.querySelector('[data-component="MessageList"]')
        return list && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
      })
      const results = await page.evaluate(exerciseScrollRace)
      console.log(name, results)
      assert.deepEqual(errors, [])
      for (const result of results) {
        if ('resize' in result) assert.notEqual(result.resize, 0)
        assert(Math.abs(result.drift) <= 1, name + ': lost part of a scroll step')
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
