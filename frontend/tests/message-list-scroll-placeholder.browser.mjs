import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'

const listSelector = '[data-component="MessageList"]'
const messageSelector = '[data-item-type="message"]'
const pendingSelector = '[data-display-pending], [data-message-row-measuring]'

async function runCase(server, runtime, browser, width, cards) {
  const page = await runtime.browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 390, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.addInitScript(() => window.addEventListener('lumiverse:chat-items-populated', () => { window.scrollFixturePopulated = true }))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=mixed&delay=0&cards=${cards}`)
    const list = page.locator(listSelector)
    await page.waitForFunction(({ listSelector, pendingSelector }) => {
      const list = document.querySelector(listSelector)
      return window.scrollFixturePopulated && list?.scrollTop > 12000 && !list.querySelector(pendingSelector)
        && list.scrollHeight - list.clientHeight - list.scrollTop <= 2
    }, { listSelector, pendingSelector })
    await page.evaluate(() => window.setScrollFixtureDisplayHeld(true))

    // Land well away from both the tail overscan and the initial top range.
    await list.evaluate(element => {
      const target = element.scrollHeight * 0.35
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: target - element.scrollTop, bubbles: true }))
      element.scrollTop = target
    })
    const cold = await (await page.waitForFunction(({ listSelector, messageSelector }) => {
      const list = document.querySelector(listSelector)
      const viewport = list.getBoundingClientRect()
      for (const row of list.querySelectorAll(messageSelector)) {
        if (!row.querySelector('[data-display-pending]')) continue
        const { top, bottom, left, width } = row.getBoundingClientRect()
        const overlapTop = Math.max(top, viewport.top)
        const overlapBottom = Math.min(bottom, viewport.bottom)
        if (overlapBottom - overlapTop < 40) continue
        const card = row.querySelector('[data-component="BubbleMessage"], [data-component="MinimalMessage"]')
        if (!card) continue
        const placeholder = getComputedStyle(row, '::before')
        const hit = document.elementFromPoint(left + width / 2, (overlapTop + overlapBottom) / 2)
        return {
          id: row.dataset.messageId,
          mounted: list.querySelectorAll(messageSelector).length,
          actualHeight: row.offsetHeight,
          reservedHeight: parseFloat(row.style.getPropertyValue('--message-row-reserved-height') || row.style.getPropertyValue('--message-row-estimated-height')),
          painted: placeholder.content !== 'none' && placeholder.visibility === 'visible' && placeholder.backgroundImage !== 'none',
          animated: placeholder.animationName !== 'none',
          placeholderHeight: parseFloat(placeholder.height),
          bodyHidden: getComputedStyle(card).visibility === 'hidden' && getComputedStyle(card).opacity === '0',
          hitRow: row.contains(hit),
        }
      }
      return false
    }, { listSelector, messageSelector })).jsonValue()
    assert(cold.painted && !cold.animated, 'A pending row shows a static placeholder')
    assert(cold.bodyHidden && !cold.hitRow, 'Provisional content and actions remain hidden and noninteractive')
    assert(Math.abs(cold.actualHeight - cold.reservedHeight) <= 1, 'The row keeps its reserved height')
    assert(Math.abs(cold.actualHeight - 8 - cold.placeholderHeight) <= 1, 'The placeholder fills the reservation without the row gap')
    assert(cold.mounted < 60, 'The chat history remains virtualized')

    await page.evaluate(() => window.setScrollFixtureDisplayHeld(false))
    const rowSelector = `${messageSelector}[data-message-id="${cold.id}"]`
    const row = list.locator(rowSelector)
    await page.waitForFunction(({ listSelector, rowSelector, pendingSelector }) => {
      const list = document.querySelector(listSelector)
      const row = list.querySelector(rowSelector)
      return row && !list.querySelector(pendingSelector)
        && getComputedStyle(row).visibility === 'visible' && getComputedStyle(row, '::before').content === 'none'
    }, { listSelector, rowSelector, pendingSelector })
    const warmOffset = await list.evaluate(element => element.scrollTop)
    await list.evaluate(element => { element.scrollTop = element.scrollHeight })
    await row.waitFor({ state: 'detached' })

    // Hold the resolver again: the same row should remount from cache, so it
    // must reveal without waiting for the resolver or painting a placeholder.
    await page.evaluate(() => window.setScrollFixtureDisplayHeld(true))
    await list.evaluate((element, offset) => { element.scrollTop = offset }, warmOffset)
    await row.waitFor({ state: 'visible' })
    const warm = await row.evaluate(element => ({
      pending: Boolean(element.querySelector('[data-display-pending]')),
      placeholder: getComputedStyle(element, '::before').content,
    }))
    assert.deepEqual(warm, { pending: false, placeholder: 'none' })
    assert.deepEqual(errors, [])
    console.log(`${browser} ${width}px ${cards}: ${cold.reservedHeight}px reserved, ${cold.mounted} mounted; cached revisit ready`)
  } catch (error) {
    throw new Error(`${browser} ${width}px ${cards}: ${error.message}`, { cause: error })
  } finally { await page.close() }
}

const server = await startMessageListServer()
try {
  for (const browser of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(browser)
    try {
      for (const [width, cards] of [[1000, 'bubble'], [390, 'minimal']]) {
        await runCase(server, runtime, browser, width, cards)
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
