import assert from 'node:assert/strict'
import { launchTestBrowser } from '../../scripts/e2e-diagnostics/browser-runtime.mjs'
import { startMessageListServer } from './message-list-server.mjs'

async function exerciseExtensionSwipe(page) {
  const tail = page.locator('[data-virtual-index][data-message-id="message-119"]')
  const initialHeight = await tail.evaluate(row => {
    const list = row.closest('[data-chat-scroll]')
    const height = list.scrollHeight
    const store = window.scrollFixtureStore
    const message = store.getState().messages.at(-1)
    const content = 'Other short reply'
    store.getState().updateMessage(message.id, { swipes: [message.content, content] })
    const uninject = window.injectScrollFixtureHtml(row.querySelector('[data-spindle-mount="message_footer"]'))
    const unsubscribe = store.subscribe(state => {
      if (state.messages.at(-1)?.swipe_id !== 1) return
      unsubscribe()
      requestAnimationFrame(uninject)
    })
    window.setScrollFixtureSwipeHeld(true)
    return height
  })
  await page.waitForFunction(initialHeight => {
    const list = document.querySelector('[data-chat-scroll]')
    return list.scrollHeight > initialHeight + 600 && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 2
  }, initialHeight)
  const duringRequest = await tail.getByRole('button', { name: 'Next swipe' }).evaluate(async button => {
    const list = button.closest('[data-chat-scroll]')
    const frame = () => new Promise(requestAnimationFrame)
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: -160, bubbles: true }))
    list.scrollTop -= 240
    await frame()
    await frame()
    const before = list.scrollTop
    button.click()
    for (let i = 0; i < 4; i++) await frame()
    const whileHeld = list.scrollTop
    window.setScrollFixtureSwipeHeld(false)
    let peak = whileHeld
    const stopAt = performance.now() + 2500
    do {
      await frame()
      peak = Math.max(peak, list.scrollTop)
      const row = list.querySelector('[data-virtual-index][data-message-id="message-119"]')
      if (row?.textContent.includes('Other short reply') && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 2) break
    } while (performance.now() < stopAt)
    return { before, whileHeld, peak }
  })
  assert(Math.abs(duringRequest.whileHeld - duringRequest.before) <= 2,
    `the swipe should skip the old bottom while its extension HTML is mounted (${JSON.stringify(duringRequest)})`)
  assert(duringRequest.peak <= duringRequest.before + 2,
    `the shorter swipe should reach its bottom without scrolling farther down first (${JSON.stringify(duringRequest)})`)
  await page.waitForFunction(() => {
    const list = document.querySelector('[data-chat-scroll]')
    return list.querySelector('[data-virtual-index][data-message-id="message-119"]')?.textContent.includes('Other short reply')
      && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 2
  })
  await tail.evaluate(row => {
    const store = window.scrollFixtureStore
    const message = store.getState().messages.at(-1)
    store.getState().updateMessage(row.dataset.messageId, { content: message.swipes[0], swipes: [message.swipes[0]], swipe_id: 0 })
  })
  await page.waitForFunction(() => document.querySelector('[data-virtual-index][data-message-id="message-119"]')?.textContent.includes('Message 119'))
}

async function exerciseExtensionRegeneration(page) {
  const tail = page.locator('[data-virtual-index][data-message-id="message-119"]')
  const result = await tail.getByRole('button', { name: 'Next swipe' }).evaluate(async button => {
    const row = button.closest('[data-virtual-index]')
    const list = row.closest('[data-chat-scroll]')
    const frame = () => new Promise(requestAnimationFrame)
    const originalHeight = row.offsetHeight
    const body = row.querySelector('[data-component="MessageContent"] > div > div')
    const uninject = window.injectScrollFixtureHtml(body)
    for (let i = 0; i < 6; i++) await frame()
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: -160, bubbles: true }))
    list.scrollTop -= 240
    await frame()
    await frame()
    const before = list.scrollTop
    button.click()
    // Delay cleanup until after the optimistic regeneration of the old reply.
    for (let i = 0; i < 6; i++) await frame()
    const beforeUnmount = list.scrollTop
    uninject()
    for (let i = 0; i < 6; i++) await frame()
    return { before, beforeUnmount, originalHeight, height: row.offsetHeight,
      extension: !!row.querySelector('[data-spindle-inj-id]'), streaming: !!row.querySelector('[data-message-streaming]') }
  })
  assert(Math.abs(result.beforeUnmount - result.before) <= 2,
    `optimistic regeneration should skip the old bottom (${JSON.stringify(result)})`)
  assert(result.streaming && !result.extension && result.height <= result.originalHeight + 40,
    `the streaming row should release the removed extension's height (${JSON.stringify(result)})`)
  await page.evaluate(() => window.scrollFixtureStore.setState({ streamingContent: 'Regenerated reply' }))
  await page.waitForFunction(() => {
    const list = document.querySelector('[data-chat-scroll]')
    return list.querySelector('[data-message-streaming]')?.textContent.includes('Regenerated reply')
      && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 2
  })
  await page.evaluate(() => window.scrollFixtureStore.getState().endStreaming())
}

async function exerciseTailReplacement(page, list) {
  const tail = page.locator('[data-virtual-index][data-message-id="message-119"]')
  const waitForBottom = () => page.waitForFunction(() => {
    const list = document.querySelector('[data-component="MessageList"]')
    return Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 2
  }, null, { timeout: 10000 })
  await waitForBottom()
  await page.evaluate(() => {
    // A small inset change can leave the physical scroll position within
    // the virtualizer's tolerance while still visibly short of the bottom.
    document.querySelector('[data-component="MessageList"]').style.paddingBottom = '64px'
    const store = window.scrollFixtureStore
    const message = store.getState().messages.at(-1)
    const content = message.content.replace('Message', 'Alternate')
    store.getState().updateMessage(message.id, { content, swipes: [message.content, content], swipe_id: 1 })
  })
  await page.waitForFunction(() => document.querySelector('[data-virtual-index][data-message-id="message-119"]')?.textContent.includes('Alternate 119'))
  await waitForBottom()

  await page.evaluate(() => {
    window.setScrollFixtureDisplayHeld(true)
    const state = window.scrollFixtureStore.getState()
    state.beginStreaming('message-119', 'swipe')
    window.scrollFixtureStore.setState({ streamingContent: 'Visible short stream' })
  })
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-virtual-index][data-message-id="message-119"] [data-message-streaming]')
    return body?.textContent.includes('Visible short stream')
  })
  await list.evaluate(element => { element.style.paddingBottom = '108px' })
  await tail.evaluate(() => {
    const state = window.scrollFixtureStore.getState()
    const message = state.messages.at(-1)
    const content = Array.from({ length: 48 }, (_, index) => `Finalized paragraph ${index}`).join('\n\n')
    state.endStreaming({ ...message, content, swipes: [content.replaceAll('Finalized', 'Earlier'), content] })
  })
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-virtual-index][data-message-id="message-119"] [data-component="MessageContent"]')
    return body && !body.hasAttribute('data-message-streaming')
  })
  assert(await tail.evaluate(row => row.textContent.includes('Visible short stream')
    && !row.querySelector('[data-display-pending]') && getComputedStyle(row).visibility === 'visible'),
  'the stream remains visible while the saved reply is processing')
  await waitForBottom()
  await page.evaluate(() => window.setScrollFixtureDisplayHeld(false))
  await page.waitForFunction(() => document.querySelector('[data-virtual-index][data-message-id="message-119"]')?.textContent.includes('Finalized paragraph 47'))
  await waitForBottom()
  await list.evaluate(element => { element.style.paddingBottom = '' })

  // The swipe control deliberately returns to the tail even when the reader
  // has scrolled up inside a long reply. Avoid the browser scrolling the
  // offscreen button into view before the click.
  await list.evaluate(element => {
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
    element.scrollTop -= 400
  })
  await tail.getByRole('button', { name: 'Previous swipe' }).evaluate(button => button.click())
  await page.waitForFunction(() => document.querySelector('[data-virtual-index][data-message-id="message-119"]')?.textContent.includes('Earlier paragraph 47'))
  await waitForBottom()
}

const server = await startMessageListServer()
try {
  for (const name of (process.env.RESIZE_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    const runtime = await launchTestBrowser(name)
    try {
      for (const width of [1280, 390]) {
        for (const cards of (process.env.RESIZE_CARDS || 'minimal,bubble').split(',').flatMap(card => Array(Number(process.env.RESIZE_REPEATS || 1)).fill(card))) {
          const page = await runtime.browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390, reducedMotion: 'reduce' })
          try {
            const pageErrors = []
            page.on('pageerror', error => pageErrors.push(error.message))
            // Vite handles ErrorEvents before Playwright sees them in some
            // engines. Record the native event too, without filtering it.
            await page.addInitScript(() => {
              window.streamingResizeErrors = []
              window.addEventListener('error', event => window.streamingResizeErrors.push(event.message))
              window.addEventListener('unhandledrejection', event => window.streamingResizeErrors.push(String(event.reason)))
            })
            await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?mode=plain&delay=200&cards=${cards}`)
            const list = page.locator('[data-component="MessageList"]')
            await page.waitForFunction(() => {
              const list = document.querySelector('[data-component="MessageList"]')
              return list && list.scrollHeight > list.clientHeight && !list.querySelector('[data-display-pending]') && Number(getComputedStyle(list).opacity) === 1
            }, null, { timeout: 60000 })
            await exerciseExtensionSwipe(page)
            await exerciseExtensionRegeneration(page)
            await exerciseTailReplacement(page, list)
            await page.evaluate(() => {
              const store = window.scrollFixtureStore
              const content = Array.from({ length: 160 }, (_, index) => `Review paragraph ${index}. Text for the scrolling test.`).join('\n\n')
              store.setState({ messages: store.getState().messages.map(message => message.id === 'message-119' ? { ...message, content, swipes: [content], swipe_id: 0 } : message) })
            })
            await page.waitForFunction(() => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              const bottom = document.querySelector('[data-item-type="bottom"]')
              return row?.offsetHeight > 3000 && row.textContent.includes('Review paragraph 159')
                && !row.querySelector('[data-display-pending]') && bottom
                && Math.abs(bottom.getBoundingClientRect().top - row.getBoundingClientRect().bottom) <= 4
            })
            await page.waitForFunction(() => {
              const list = document.querySelector('[data-component="MessageList"]')
              return Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 3
            })
            await list.evaluate(element => {
              element.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
              element.scrollTop -= 1000
            })
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            const initial = await page.evaluate(() => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              return { row: row.offsetHeight, total: row.parentElement.offsetHeight, top: document.querySelector('[data-component="MessageList"]').scrollTop }
            })
            await page.evaluate(() => {
              const store = window.scrollFixtureStore
              const content = store.getState().messages.at(-1).content + '\n\nEdited source'
              store.setState({ messages: store.getState().messages.map(message => message.id === 'message-119' ? { ...message, content, swipes: [content] } : message) })
            })
            await page.waitForFunction(() => document.querySelector('[data-message-id="message-119"] [data-display-pending]'))
            await page.evaluate(() => window.scrollFixtureStore.setState({
              isStreaming: true, streamingRenderMode: null, streamingGenerationType: 'regenerate',
              regeneratingMessageId: 'message-119', streamingContent: 'New generation',
            }))
            await page.waitForFunction(() => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              return row.textContent.includes('New generation') && !row.querySelector('[data-display-pending]')
            })
            await page.evaluate(() => window.scrollFixtureStore.setState({ streamingContent: Array.from({ length: 400 }, () => 'More streaming content.').join('\n\n') }))
            await page.waitForFunction(initial => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              return row.offsetHeight > initial.row + 1000
                && Math.abs((row.parentElement.offsetHeight - initial.total) - (row.offsetHeight - initial.row)) <= 2
            }, initial).catch(async error => {
              const current = await page.evaluate(() => {
                const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
                return { row: row?.offsetHeight, total: row?.parentElement.offsetHeight, top: document.querySelector('[data-component="MessageList"]').scrollTop }
              })
              throw new Error(`Streaming height did not settle (${JSON.stringify({ initial, current })})`, { cause: error })
            })
            assert(Math.abs((await list.evaluate(element => element.scrollTop)) - initial.top) <= 1, 'streamed growth preserves the unpinned viewport')
            // Exercise a shorter streaming revision after the larger lock
            // has committed, then ensure stream completion releases it.
            const locked = await page.locator('[data-virtual-index][data-message-id="message-119"]').evaluate(row => row.offsetHeight)
            await page.waitForFunction(() => {
              const body = document.querySelector('[data-message-id="message-119"] [data-component="MessageContent"] > div > div')
              return parseFloat(body.style.minHeight) >= body.offsetHeight - 1
            })
            await page.evaluate(() => window.scrollFixtureStore.setState({ streamingContent: 'Short revision' }))
            await page.waitForFunction(() => document.querySelector('[data-message-id="message-119"]').textContent.includes('Short revision'))
            assert((await page.locator('[data-virtual-index][data-message-id="message-119"]').evaluate(row => row.offsetHeight)) >= locked - 1, 'streaming shrink keeps the height lock')
            await page.evaluate(() => window.scrollFixtureStore.setState({ isStreaming: false, regeneratingMessageId: null, streamingContent: '' }))
            await page.waitForFunction(() => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              const body = row?.querySelector('[data-component="MessageContent"] > div > div')
              return body && body.style.minHeight === '' && row.textContent.includes('Edited source') && !row.querySelector('[data-display-pending]')
            })
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            // The panel initially stacks its cells as provisional markup.
            // Closing its outer tag enables the grid inside the HTML island.
            const openWidget = '<section class="diegetic-widget"><style>.diegetic-widget{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}.diegetic-widget p{margin:0}</style>'
              + Array.from({ length: 64 }, (_, index) => `<p>Cell ${index}</p>`).join('')
            await page.evaluate(streamingContent => window.scrollFixtureStore.setState({
              isStreaming: true, streamingRenderMode: null, streamingGenerationType: 'regenerate',
              regeneratingMessageId: 'message-119', streamingContent,
            }), openWidget)
            await page.waitForFunction(() => {
              const body = document.querySelector('[data-message-id="message-119"] [data-message-streaming] > div > div')
              return body && parseFloat(body.style.minHeight) >= 900
            })
            const provisionalHeight = await page.locator('[data-virtual-index][data-message-id="message-119"]').evaluate(row => row.offsetHeight)
            await page.evaluate(streamingContent => window.scrollFixtureStore.setState({ streamingContent }), `${openWidget}</section>\n\nThe scene continues.`)
            await page.waitForFunction(provisionalHeight => {
              const row = document.querySelector('[data-virtual-index][data-message-id="message-119"]')
              const island = row?.querySelector('[data-lumiverse-html-island]')
              return island?.shadowRoot?.querySelector('.diegetic-widget') && row.textContent.includes('The scene continues.')
                && row.querySelector('[data-message-streaming]') && row.offsetHeight < provisionalHeight - 450
            }, provisionalHeight)
            assert.deepEqual(await page.evaluate(() => window.streamingResizeErrors), [])
            assert.deepEqual(pageErrors, [])
            console.log(`${name} ${width}px ${cards}: extension unmounts, tail settling, and streaming resizes passed without browser errors`)
          } finally { await page.close() }
        }
      }
    } finally { await runtime.close() }
  }
} finally { await server.close() }
