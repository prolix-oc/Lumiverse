import { describe, expect, test } from 'bun:test'
import { shareExtensionLoad } from './extension-load-flight'
import { resetAccountReads } from '@/lib/shared-read'

describe('extension load flight', () => {
  test('shares concurrent startup loads and permits a later refresh', async () => {
    let release!: () => void
    const deferred = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const run = async () => {
      calls += 1
      await deferred
    }

    const first = shareExtensionLoad(run)
    const second = shareExtensionLoad(run)
    expect(first).toBe(second)
    expect(calls).toBe(1)

    release()
    await Promise.all([first, second])
    await shareExtensionLoad(async () => { calls += 1 })
    expect(calls).toBe(2)
  })

  test('a new account session starts immediately and old completion cannot release its flight', async () => {
    let releaseOld!: () => void
    const old = shareExtensionLoad(() => new Promise<void>(resolve => { releaseOld = resolve }))
    resetAccountReads()
    let releaseNew!: () => void
    const fresh = shareExtensionLoad(() => new Promise<void>(resolve => { releaseNew = resolve }))
    expect(fresh).not.toBe(old)
    releaseOld()
    await old
    expect(shareExtensionLoad(async () => { throw new Error('must join fresh flight') })).toBe(fresh)
    releaseNew()
    await fresh
  })
})
