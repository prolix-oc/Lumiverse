import { beforeEach, expect, mock, test } from 'bun:test'
import type { SpindleManifest } from 'lumiverse-spindle-types'
import { resetAccountReads } from '@/lib/shared-read'

const pending: Array<(manifest: SpindleManifest) => void> = []
mock.module('./client', () => ({
  get: () => new Promise<SpindleManifest>(resolve => pending.push(resolve)),
  post() {}, put() {}, del() {},
}))
const { spindleApi } = await import('./spindle')
const manifest = (version: string) => ({ identifier: 'example', version } as SpindleManifest)
beforeEach(() => { resetAccountReads(); pending.length = 0; spindleApi.clearManifestCache() })

test('cached manifests are reread after logout and login to the same account', async () => {
  const first = spindleApi.getManifest('example')
  pending[0](manifest('old'))
  await first
  expect((await spindleApi.getManifest('example')).version).toBe('old')
  expect(pending).toHaveLength(1)
  resetAccountReads()
  const fresh = spindleApi.getManifest('example')
  expect(pending).toHaveLength(2)
  pending[1](manifest('fresh'))
  expect((await fresh).version).toBe('fresh')
})

test('an outgoing manifest request cannot join or overwrite the incoming account cache', async () => {
  const old = spindleApi.getManifest('example')
  resetAccountReads()
  const fresh = spindleApi.getManifest('example')
  expect(pending).toHaveLength(2)
  pending[1](manifest('incoming'))
  await fresh
  pending[0](manifest('outgoing'))
  await old
  expect((await spindleApi.getManifest('example')).version).toBe('incoming')
  expect(pending).toHaveLength(2)
})
