import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'
import { sampleScrollCadence } from './message-list-scroll-cadence.probe.mjs'

// Browser protocol input verifies that the native default action actually
// scrolled. Headless pixel deltas do not represent physical wheel detents.
const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      const page = await runtime.browser.newPage({ viewport: { width: 1200, height: 860 }, reducedMotion: 'no-preference' })
      try {
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?cards=bubble&mode=mixed&delay=80`)
        await page.waitForFunction(() => {
          const list = document.querySelector('[data-component="MessageList"]')
          return list && list.scrollHeight - list.clientHeight > 8000
            && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
        })
        const idle = await page.evaluate(sampleScrollCadence, { selector: null })
        assert(idle.rafGapMs.count > 0)
        await page.evaluate(async () => {
          const list = document.querySelector('[data-component="MessageList"]')
          list.scrollTop = list.scrollHeight - list.clientHeight - 4000
          await new Promise(resolve => setTimeout(resolve, 650))
        })
        // The list's left padding avoids targeting an inner HTML scroller.
        await page.mouse.move(10, 394)
        const resultPromise = page.evaluate(sampleScrollCadence)
        await new Promise(resolve => setTimeout(resolve, 150))
        await page.mouse.wheel(0, -360)
        const wheel = await resultPromise
        console.log(JSON.stringify({ browser: name, idle, wheel }))
        assert(wheel.wheelEvents > 0, 'Expected a trusted wheel event over the chat')
        assert(wheel.netScrollPx < -10, 'Expected the default wheel action to move the chat up')
        assert.deepEqual(errors, [])
      } finally { await page.close() }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
