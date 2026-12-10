import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { ApiError } from '@/api/client'
import type { WorldBookImportResult } from './ImportWorldBookModal'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Node: dom.window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const importJson = mock(async (payload: Record<string, unknown>) => {
  const name = payload.name ?? payload.originalName
  if (name === 'Rejected') throw new ApiError(400, 'Bad Request', { error: 'Invalid entries' })
  return { world_book: { id: name, name }, entry_count: 0 }
})
mock.module('@/api/world-books', () => ({ worldBooksApi: { importJson } }))
mock.module('@/components/shared/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: { imported: number; total: number }) =>
    key === 'batchResult' ? `Imported ${values?.imported} of ${values?.total} files.` : key }),
}))

const { createRoot } = await import('react-dom/client')
const { default: ImportWorldBookModal } = await import('./ImportWorldBookModal')
const onImport = mock((_result: WorldBookImportResult) => {})
let root: Root
let host: HTMLDivElement

beforeEach(async () => {
  importJson.mockClear()
  onImport.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<ImportWorldBookModal onImport={onImport} onClose={() => {}} />) })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('imports all selected files, reports individual failures, and allows retry', async () => {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
  expect(input.multiple).toBe(true)

  const selectFiles = (files: File[]) => act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: files })
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await selectFiles([
    new File(['{"name":"First","entries":[]}'], 'first.json'),
    new File(['{'], 'malformed.json'),
    new File(['{"name":"Rejected","entries":[]}'], 'rejected.json'),
    new File(['{"entries":{}}'], 'last.json'),
  ])

  expect(importJson.mock.calls.map(([payload]) => payload.name ?? payload.originalName)).toEqual(['First', 'Rejected', 'last'])
  expect(onImport).toHaveBeenCalledTimes(1)
  expect(onImport).toHaveBeenCalledWith({
    books: [{ id: 'First', name: 'First' }, { id: 'last', name: 'last' }],
    offerAttachment: false,
  })
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Imported 2 of 4 files.')
  const errors = host.querySelector('[role="alert"]')?.textContent
  expect(errors).toContain('malformed.json')
  expect(errors).toContain('rejected.json')
  expect(errors).toContain('Invalid entries')
  expect(input.disabled).toBe(false)

  await selectFiles([new File(['{"entries":{}}'], 'malformed.json')])
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(onImport).toHaveBeenLastCalledWith({
    books: [{ id: 'malformed', name: 'malformed' }],
    offerAttachment: true,
  })
})
