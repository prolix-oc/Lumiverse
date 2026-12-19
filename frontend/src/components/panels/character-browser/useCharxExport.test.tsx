import { afterAll, afterEach, expect, mock, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, useEffect } from 'react'
import type { CharxExportProgress } from '../../../../../src/shared/charx-export'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://lumiverse.example' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
const t = (key: string) => key
const download = mock(async () => {})
const status = mock(async (): Promise<CharxExportProgress> => ({ phase: 'complete', bytes: 123 }))
const success = mock()
const update = mock()
const dismiss = mock()
let socketProgress: ((event: CharxExportProgress & { characterId: string; exportId: string }) => void) | undefined

mock.module('react-i18next', () => ({ useTranslation: () => ({ t }) }))
mock.module('@/api/characters', () => ({ charactersApi: { downloadCharxExport: download, getCharxExportStatus: status } }))
mock.module('@/lib/uuid', () => ({ uuidv7: () => 'export-id' }))
mock.module('@/lib/downloads', () => ({ hasNativeDownloadCompletion: () => false }))
mock.module('@/lib/toast', () => ({ toast: { info: () => 'toast-id', update, dismiss, success, warning: mock(), error: mock() } }))
mock.module('@/ws/client', () => ({ wsClient: {
  on: (_event: string, listener: typeof socketProgress) => {
    socketProgress = listener
    return () => { socketProgress = undefined }
  },
} }))

const { useCharxExport } = await import('./useCharxExport')
const { createRoot } = await import('react-dom/client')
const root = createRoot(document.getElementById('root')!)
let exportState: ReturnType<typeof useCharxExport>

function Probe() {
  const state = useCharxExport()
  useEffect(() => { exportState = state }, [state])
  return null
}

afterEach(async () => { await act(async () => root.unmount()) })
afterAll(() => { mock.restore(); dom.window.close() })

test('clears the compression toast from the HTTP snapshot when the completion event is missed', async () => {
  const finished = Promise.withResolvers<void>()
  success.mockImplementation(() => { finished.resolve() })
  await act(async () => root.render(<Probe />))
  await act(async () => {
    await exportState.exportCharx('character-id', 'Character', 'webp')
    socketProgress?.({ phase: 'compressing', characterId: 'character-id', exportId: 'export-id' })
  })
  expect(update).toHaveBeenCalledWith('toast-id', { message: 'characterEditor.exportCompressing' })
  expect(exportState.exporting).toBe(true)
  expect(dismiss).not.toHaveBeenCalled()

  await act(async () => { await finished.promise })
  expect(status).toHaveBeenCalledWith('character-id', 'export-id', expect.any(AbortSignal))
  expect(dismiss).toHaveBeenCalledWith('toast-id')
  expect(exportState.exporting).toBe(false)

  await act(async () => {
    socketProgress?.({ phase: 'complete', bytes: 123, characterId: 'character-id', exportId: 'export-id' })
  })
  expect(success).toHaveBeenCalledTimes(1)
}, 7000)
