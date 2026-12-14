import { expect, spyOn, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { downloadExtensionFile } from './file-downloads'

test('extension file downloads use a scoped native attachment URL and remove the temporary link', () => {
  const dom = new JSDOM('<body></body>', { url: 'https://lumiverse.test' })
  const originalDocument = globalThis.document
  globalThis.document = dom.window.document
  const links: Array<{ href: string; download: string }> = []
  dom.window.HTMLAnchorElement.prototype.click = function () {
    expect(this.isConnected).toBe(true)
    links.push({ href: this.getAttribute('href')!, download: this.download })
  }
  try {
    downloadExtensionFile('extension.name', '00000000-0000-4000-8000-000000000001')
    expect(links).toEqual([{ href: '/api/v1/spindle-files/extension.name/00000000-0000-4000-8000-000000000001', download: '' }])
    expect(dom.window.document.querySelector('a')).toBeNull()
    expect(() => downloadExtensionFile('extension.name', '../../other-user')).toThrow('Invalid fileId')
    expect(links).toHaveLength(1)
  } finally {
    globalThis.document = originalDocument
    dom.window.close()
  }
})

test.each([
  { filename: 'hello.txt', status: 200 },
  { filename: '声 + 100% (sample).wav', status: 200 },
  { filename: '', status: 405 },
])('Android starts a native download after a $status metadata response', async ({ filename, status }) => {
  const headers = filename ? {
    'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  } : undefined
  const response = new Response(null, { status, headers })
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(response)
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const nativeSave = Promise.withResolvers<{ url: string; name: string }>()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { href: 'https://lumiverse.test/' },
    lumiverseNativeDownloads: { async saveUrl(url: string, name: string) { nativeSave.resolve({ url, name }) } },
  } })
  try {
    const url = '/api/v1/spindle-files/extension.name/00000000-0000-4000-8000-000000000001'
    expect(downloadExtensionFile('extension.name', '00000000-0000-4000-8000-000000000001')).toBeUndefined()
    expect(fetch.mock.calls).toEqual([[url, { method: 'HEAD', signal: expect.any(AbortSignal) }]])
    expect(await nativeSave.promise).toEqual({ url, name: filename })
  } finally {
    fetch.mockRestore()
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
