import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import type {
  ImageCleanupRequest,
  OperatorImageCleanupApplyResponse,
  OperatorImageCleanupScanResponse,
} from '@/api/operator'
import type { ImageCleanupConfirmConfig } from './ImageStorageCleanupSection'

let nextScan: OperatorImageCleanupScanResponse
let nextApply: OperatorImageCleanupApplyResponse

const scanImageCleanup = mock(async (_body?: ImageCleanupRequest) => nextScan)
const applyImageCleanup = mock(async (_body?: ImageCleanupRequest) => nextApply)
const addToast = mock(() => {})

mock.module('@/api/operator', () => ({
  operatorApi: { scanImageCleanup, applyImageCleanup },
}))
mock.module('@/lib/settings-tab-registry', () => ({
  sectionAnchorId: (...parts: string[]) => parts.join('-'),
}))
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}))
const state = { addToast }
const useStore = Object.assign((select: (s: typeof state) => unknown) => select(state), {
  getState: () => state,
})
mock.module('@/store', () => ({ useStore }))

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
const previous = Object.fromEntries(
  ['window', 'document', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [
    key,
    Reflect.get(globalThis, key),
  ]),
)
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { createRoot } = await import('react-dom/client')
const { default: ImageStorageCleanupSection } = await import('./ImageStorageCleanupSection')

let host: HTMLDivElement
let root: Root
let pendingConfirm: ImageCleanupConfirmConfig | null

beforeEach(() => {
  pendingConfirm = null
  nextScan = {
    scannedAtMs: Date.now(),
    minAgeMinutes: 10,
    totalDbImages: 1781,
    referencedDbImages: 288,
    protectedWallpapers: 23,
    skippedRecentDbImages: 0,
    skippedRecentDiskFiles: 0,
    skippedSpecialEntries: 0,
    protectedExtensionOwned: [
      { owner: 'lumi_stage', count: 1422, files: 1422, bytes: 519_045_120 },
      { owner: 'swarm_studio', count: 4, files: 4, bytes: 4_404_019 },
    ],
    extensionOwnedBreakdown: [
      { owner: 'lumi_stage', count: 1422, files: 1422, bytes: 519_045_120 },
      { owner: 'swarm_studio', count: 4, files: 4, bytes: 4_404_019 },
    ],
    totals: {
      orphanDbRows: 9,
      orphanDbFiles: 9,
      orphanDbBytes: 8_178_892,
      untrackedFiles: 2,
      untrackedBytes: 1_048_576,
      staleThumbnails: 1,
      staleThumbnailBytes: 65_536,
      reclaimableFiles: 12,
      reclaimableBytes: 9_293_004,
    },
    samples: {
      orphanDbImages: [
        {
          id: 'orphan-1',
          filename: 'orphan-1.png',
          originalFilename: 'pasted.png',
          mimeType: 'image/png',
          ownerExtensionIdentifier: null,
          fileCount: 1,
          totalBytes: 1_500_000,
          createdAt: 1_700_000_000,
        },
      ],
      untrackedFiles: [{ name: 'stray.png', size: 1_048_576 }],
      staleThumbnails: [{ name: 'old_thumb_sm.webp', size: 65_536 }],
    },
  }
  nextApply = {
    applied: {
      deletedDbRows: 1431,
      deletedFiles: 1434,
      reclaimedBytes: 528_338_124,
      failedRows: [],
      failedFiles: [],
    },
    scan: {
      ...nextScan,
      totalDbImages: 350,
      protectedExtensionOwned: [{ owner: 'swarm_studio', count: 4, files: 4, bytes: 4_404_019 }],
      extensionOwnedBreakdown: [{ owner: 'swarm_studio', count: 4, files: 4, bytes: 4_404_019 }],
      totals: {
        orphanDbRows: 0,
        orphanDbFiles: 0,
        orphanDbBytes: 0,
        untrackedFiles: 0,
        untrackedBytes: 0,
        staleThumbnails: 0,
        staleThumbnailBytes: 0,
        reclaimableFiles: 0,
        reclaimableBytes: 0,
      },
      samples: { orphanDbImages: [], untrackedFiles: [], staleThumbnails: [] },
    },
  }
  scanImageCleanup.mockClear()
  applyImageCleanup.mockClear()
  addToast.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

afterAll(() => {
  dom.window.close()
  for (const [key, value] of Object.entries(previous)) Reflect.set(globalThis, key, value)
})

async function renderSection() {
  await act(async () => {
    root.render(
      <ImageStorageCleanupSection
        disabled={false}
        onRequestConfirm={(config) => {
          pendingConfirm = config
        }}
      />,
    )
  })
}

function findButton(needle: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(needle),
  )
  if (!button) throw new Error(`Missing button containing "${needle}"`)
  return button
}

test('scans storage, lets operator select extension owners, confirms, and applies cleanup', async () => {
  await renderSection()

  // Initial scan
  await act(async () => {
    findButton('operator.imageCleanupScan').click()
  })
  expect(scanImageCleanup).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('lumi_stage')
  expect(host.textContent).toContain('swarm_studio')

  // Before selecting extensions, cleanup button reflects 12 base files
  expect(findButton('operator.imageCleanupApply').textContent).toContain('"files":12')

  // Check lumi_stage checkbox
  const stageCheckbox = Array.from(host.querySelectorAll('label'))
    .find((label) => label.textContent?.includes('lumi_stage'))
    ?.querySelector('input[type="checkbox"]') as HTMLInputElement | null
  expect(stageCheckbox).not.toBeNull()
  await act(async () => {
    stageCheckbox!.click()
  })

  // Selected count immediately updates to 12 + 1422 = 1434 files
  expect(findButton('operator.imageCleanupApply').textContent).toContain('"files":1434')

  // Click Clean Up -> opens confirmation modal
  await act(async () => {
    findButton('operator.imageCleanupApply').click()
  })
  expect(pendingConfirm).not.toBeNull()
  expect(pendingConfirm!.variant).toBe('danger')

  // Confirm cleanup -> calls applyImageCleanup with selected extensionOwners
  await act(async () => {
    await pendingConfirm!.onConfirm()
  })
  expect(applyImageCleanup).toHaveBeenCalledTimes(1)
  expect(applyImageCleanup.mock.calls[0]?.[0]).toEqual({
    minAgeMinutes: 10,
    includeDbRows: true,
    includeUntrackedFiles: true,
    includeStaleThumbnails: true,
    includeExtensionOwned: false,
    extensionOwners: ['lumi_stage'],
  })
  expect(addToast).toHaveBeenCalledWith({
    type: 'success',
    message: expect.stringContaining('operator.imageCleanupDone'),
  })
  expect(host.textContent).not.toContain('lumi_stage')
  expect(host.textContent).toContain('swarm_studio')
})
