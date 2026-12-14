/// <reference types="bun-types" />
import { expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { SpindleSandboxAPI } from 'lumiverse-spindle-types'
import { createSandboxFrame, refreshSandboxCorsPermission, SANDBOX_CORS_PERMISSION_DENIED } from './sandbox-frame'

test('sandbox CORS methods follow live grants and deliver the response envelope', async () => {
  const jsdom = new JSDOM('<html><body></body></html>', { runScripts: 'outside-only', url: 'http://localhost/' })
  const parent = jsdom.window
  Object.assign(globalThis, { window: parent, document: parent.document })
  let granted = false
  let requests = 0
  const response = { status: 200, statusText: 'OK', headers: { 'content-type': 'image/png' }, body: new Uint8Array([1]) }
  const frame = createSandboxFrame('fixture', { html: '', autoResize: false }, {
    isGranted: () => granted,
    request: async () => { requests++; return response },
  })
  try {
    parent.document.body.append(frame.element)
    const iframe = frame.element as HTMLIFrameElement
    const child = iframe.contentWindow!
    // JSDOM doesn't populate the sending window for cross-frame postMessage.
    parent.postMessage = (data: unknown) => { parent.dispatchEvent(new parent.MessageEvent('message', { data, source: child })) }
    child.postMessage = (data: unknown) => { child.dispatchEvent(new parent.MessageEvent('message', { data, source: parent as unknown as Window })) }
    const [, script] = iframe.srcdoc.match(/<script>([\s\S]+?)<\/script>/) ?? []
    ;(child as any).eval(script)
    const api = (child as Window & { spindleSandbox: SpindleSandboxAPI }).spindleSandbox
    expect(api.corsProxy).toBeUndefined()
    expect(api.fetchFont).toBeUndefined()

    granted = true
    refreshSandboxCorsPermission('fixture')
    const proxy = api.corsProxy!
    expect(typeof api.fetchFont).toBe('function')
    expect(await proxy('https://media-fixture.invalid/image.png')).toEqual(response)
    granted = false
    refreshSandboxCorsPermission('fixture')
    expect(api.corsProxy).toBeUndefined()
    await expect(proxy('https://media-fixture.invalid/image.png')).rejects.toThrow(SANDBOX_CORS_PERMISSION_DENIED)
    expect(requests).toBe(1)
  } finally {
    frame.destroy()
    parent.close()
  }
})
