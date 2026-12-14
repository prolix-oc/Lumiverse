import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchTestBrowser } from './browser-runtime.mjs'

// Use the real production entry point, import map, chunks, and Workbox worker.
// Two HTML revisions model a deployment without rebuilding all assets twice.
const args = process.argv.slice(2)
const distArgument = args.find(arg => arg.startsWith('--dist='))?.slice('--dist='.length)
const browserNames = args.filter(arg => !arg.startsWith('--dist='))
const dist = resolve(distArgument || process.env.PWA_DIST || fileURLToPath(new URL('../../frontend/dist', import.meta.url)))
const originalHtml = await readFile(resolve(dist, 'index.html'), 'utf8')
const originalWorker = await readFile(resolve(dist, 'sw.js'), 'utf8')
assert.match(originalHtml, /name="lumiverse-build-id" content="[^"]+"/)
assert.match(originalWorker, /"revision":"[a-f0-9]+","url":"index\.html"/)
let revision = 'old'
let pinnedWorkerRevision
const html = (id = revision) => originalHtml.replace(/(name="lumiverse-build-id" content=")[^"]+/, `$1upgrade-${id}`)
const worker = () => originalWorker.replace(
  /"revision":"[a-f0-9]+","url":"index\.html"/,
  `"revision":"${createHash('md5').update(html(pinnedWorkerRevision)).digest('hex')}","url":"index.html"`,
)
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
const server = createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, 'http://localhost')
    const path = requestUrl.pathname
    res.setHeader('Cache-Control', 'no-cache')
    if (path === '/sw.js') {
      res.setHeader('Content-Type', 'text/javascript')
      res.setHeader('Service-Worker-Allowed', '/')
      res.end(worker())
      return
    }
    if (path === '/' || path === '/index.html' || path === '/login') {
      res.setHeader('Content-Type', 'text/html')
      if (requestUrl.searchParams.has('__lumiverse_build')) res.setHeader('Cache-Control', 'no-store')
      res.end(html())
      return
    }
    const file = resolve(dist, `.${decodeURIComponent(path)}`)
    if (!file.startsWith(dist + sep) || !(await stat(file)).isFile()) throw new Error('missing')
    res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream')
    res.end(await readFile(file))
  } catch {
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end('{"error":"Not found"}')
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}`
try {
  for (const name of browserNames.length ? browserNames : ['chromium', 'firefox', 'webkit']) {
    revision = 'old'
    pinnedWorkerRevision = undefined
    const runtime = await launchTestBrowser(name)
    try {
      const context = await runtime.browser.newContext()
      const first = await context.newPage()
      await first.goto(url)
      await first.waitForFunction(() => !!navigator.serviceWorker.controller)
      assert.equal(await first.locator('meta[name="lumiverse-build-id"]').getAttribute('content'), 'upgrade-old')
      await first.evaluate(() => localStorage.setItem('upgrade-survives', 'yes'))
      const second = await context.newPage()
      await second.goto(url)
      await second.waitForFunction(() => !!navigator.serviceWorker.controller)
      // Only one tab explicitly updates the worker. Each tab picks up the
      // server build when it receives the controller change or is foregrounded.
      revision = 'new'
      await first.bringToFront()
      await first.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update() }).catch(error => {
        // Firefox can replace this realm before update() resolves.
        if (!error.message.includes('Execution context was destroyed')) throw error
      })
      for (const page of [first, second]) {
        await page.bringToFront()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await page.waitForFunction(() => document.querySelector('meta[name="lumiverse-build-id"]')?.content === 'upgrade-new')
        assert.equal(await page.evaluate(() => localStorage.getItem('upgrade-survives')), 'yes')
        await page.waitForFunction(async () => {
          if (!navigator.serviceWorker.controller) return false
          return (await (await fetch('/index.html')).text()).includes('content="upgrade-new"')
        }, null, { polling: 250 })
      }
      // Reloading offline must still use the matching HTML and import-map assets.
      await context.setOffline(true)
      await second.reload()
      assert.equal(await second.locator('meta[name="lumiverse-build-id"]').getAttribute('content'), 'upgrade-new')
      console.log(`${name}: production worker upgrade, both tabs, preserved storage, and offline reload pass`)

      for (const workerEnabled of [true, false]) {
        revision = 'old'
        pinnedWorkerRevision = 'old'
        const context = await runtime.browser.newContext({ locale: 'en-US' })
        if (!workerEnabled) {
          await context.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }))
        }
        try {
          const page = await context.newPage()
          const deepLink = `${url}/login?update-test=kept#anchor`
          await page.goto(deepLink)
          if (workerEnabled) await page.waitForFunction(() => !!navigator.serviceWorker.controller)
          await page.getByRole('heading', { name: 'Lumiverse', exact: true }).waitFor()
          await page.evaluate(() => localStorage.setItem('upgrade-survives', 'yes'))

          const initialCheck = page.waitForResponse(response => response.url().endsWith('?__lumiverse_build=check.html'))
          await page.evaluate(() => window.dispatchEvent(new Event('online')))
          assert.match(await (await initialCheck).text(), /content="upgrade-old"/)
          assert.equal(page.url(), deepLink)
          const updateNotice = page.getByRole('alertdialog', { name: 'Updating Lumiverse' })
          assert.equal(await updateNotice.count(), 0)

          revision = 'new'
          await page.evaluate(() => window.dispatchEvent(new Event('online')))
          // The notice must reach full opacity in the old document before navigation.
          await page.waitForFunction(() => {
            const title = document.getElementById('connection-lost-title')
            const dialog = title?.closest('[role="alertdialog"]')
            return title?.textContent === 'Updating Lumiverse' && dialog && getComputedStyle(dialog).opacity === '1'
              && document.querySelector('meta[name="lumiverse-build-id"]')?.content === 'upgrade-old'
          }, null, { timeout: 5_000 })
          await page.waitForFunction(() => document.querySelector('meta[name="lumiverse-build-id"]')?.content === 'upgrade-new'
            && !location.search.includes('__lumiverse_build'))
          assert.equal(page.url(), deepLink)
          assert.equal(await page.evaluate(() => localStorage.getItem('upgrade-survives')), 'yes')
          await page.getByRole('heading', { name: 'Lumiverse', exact: true }).waitFor()
          assert.equal(await updateNotice.count(), 0)
          if (!workerEnabled) assert.equal(await page.evaluate(() => !!navigator.serviceWorker), false)
          console.log(`${name}: network build check with ${workerEnabled ? 'a stale worker' : 'no service worker'} shows the update notice and preserves the route and storage`)
        } finally { await context.close() }
      }
    } finally { await runtime.close() }
  }
} finally { await new Promise(resolve => server.close(resolve)) }
