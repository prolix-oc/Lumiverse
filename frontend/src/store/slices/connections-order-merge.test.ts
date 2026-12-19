/// <reference types="bun-types" />

import { describe, expect, test } from 'bun:test'
import { normalizeConnectionsOrder, reorderProfiles, deriveReorderArgs, insertProfileWithOrder } from './connections-order-merge'

describe('normalizeConnectionsOrder', () => {
  test('fills missing connection types with empty arrays', () => {
    expect(normalizeConnectionsOrder({ llm: ['a'] })).toEqual({
      llm: ['a'],
      imageGen: [],
      stt: [],
      tts: [],
      decision: [],
    })
  })

  test('drops malformed and duplicate ids from legacy persisted values', () => {
    const out = normalizeConnectionsOrder({
      llm: ['a', 'a', '', 'b'],
      imageGen: null,
      stt: ['voice', 42],
      tts: 'not-an-array',
      decision: [],
    } as any)
    expect(out).toEqual({
      llm: ['a', 'b'],
      imageGen: [],
      stt: ['voice'],
      tts: [],
      decision: [],
    })
  })
})

describe('reorderProfiles', () => {
  test('reorders by id, drops unknown ids, and appends missing', () => {
    const slice = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const out = reorderProfiles(slice, ['c', 'a', 'ghost'])
    expect(out.map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  test('appends profiles not in the order at the end', () => {
    const slice = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const out = reorderProfiles(slice, ['b'])
    expect(out.map((p) => p.id)).toEqual(['b', 'a', 'c'])
  })

  test('returns the original slice when orderedIds is undefined', () => {
    const slice = [{ id: 'a' }, { id: 'b' }]
    const out = reorderProfiles(slice, undefined)
    expect(out.map((p) => p.id)).toEqual(['a', 'b'])
  })

  test('returns the original slice when orderedIds is malformed', () => {
    const slice = [{ id: 'a' }, { id: 'b' }]
    const out = reorderProfiles(slice, null)
    expect(out.map((p) => p.id)).toEqual(['a', 'b'])
  })

  test('handles empty order array', () => {
    const slice = [{ id: 'a' }, { id: 'b' }]
    const out = reorderProfiles(slice, [])
    expect(out.map((p) => p.id)).toEqual(['a', 'b'])
  })
})

describe('deriveReorderArgs', () => {
  test('returns id arrays for slices with a matching order entry', () => {
    const out = deriveReorderArgs(
      { llm: ['b', 'a'] },
      { llm: [{ id: 'a' }, { id: 'b' }] },
    )
    expect(out.llm).toEqual(['b', 'a'])
    expect(out.imageGen).toBeUndefined()
    expect(out.stt).toBeUndefined()
    expect(out.tts).toBeUndefined()
  })

  test('skips types with no live slice', () => {
    const out = deriveReorderArgs(
      { llm: ['a'], imageGen: ['x'] },
      { llm: [{ id: 'a' }] },
    )
    expect(out.llm).toEqual(['a'])
    expect(out.imageGen).toBeUndefined()
  })

  test('skips types with no order entry', () => {
    const out = deriveReorderArgs(
      { llm: ['a'] },
      { llm: [{ id: 'a' }, { id: 'b' }], imageGen: [{ id: 'x' }] },
    )
    expect(out.llm).toEqual(['a', 'b'])
    expect(out.imageGen).toBeUndefined()
  })
})

describe('insertProfileWithOrder', () => {
  test('prepends new profiles and updates existing profiles in place when afterId is omitted', () => {
    const first = insertProfileWithOrder(
      [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      ['a', 'b'],
      { id: 'c', name: 'C' },
    )
    expect(first.profiles.map((p) => p.id)).toEqual(['c', 'a', 'b'])
    expect(first.order).toEqual(['c', 'a', 'b'])
    expect(first.orderChanged).toBe(true)

    const second = insertProfileWithOrder(first.profiles, first.order, { id: 'c', name: 'C updated' })
    expect(second.profiles.map((p) => p.id)).toEqual(['c', 'a', 'b'])
    expect(second.profiles[0]?.name).toBe('C updated')
    expect(second.order).toEqual(['c', 'a', 'b'])
    expect(second.orderChanged).toBe(false)
  })

  test('inserts a duplicated profile immediately below afterId in both slice and order', () => {
    const out = insertProfileWithOrder(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      ['a', 'b', 'c'],
      { id: 'b-copy' },
      { afterId: 'b' },
    )
    expect(out.profiles.map((p) => p.id)).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(out.order).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(out.orderChanged).toBe(true)
  })

  test('materializes live visible order when persisting a duplicate on an empty or partial order', () => {
    const fromEmpty = insertProfileWithOrder(
      [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      [],
      { id: 'b-copy' },
      { afterId: 'b' },
    )
    expect(fromEmpty.profiles.map((p) => p.id)).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(fromEmpty.order).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(fromEmpty.orderChanged).toBe(true)

    const fromPartial = insertProfileWithOrder(
      [{ id: 'b' }, { id: 'a' }, { id: 'c' }],
      ['b', 'removed'],
      { id: 'c-copy' },
      { afterId: 'c' },
    )
    expect(fromPartial.profiles.map((p) => p.id)).toEqual(['b', 'a', 'c', 'c-copy'])
    expect(fromPartial.order).toEqual(['b', 'removed', 'a', 'c', 'c-copy'])
    expect(fromPartial.orderChanged).toBe(true)
  })

  test('repositions an already-prepended WebSocket delivery below afterId and stays idempotent afterwards', () => {
    const wsFirst = insertProfileWithOrder(
      [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
      [],
      { id: 'b-copy', name: 'WS copy' },
    )
    expect(wsFirst.profiles.map((p) => p.id)).toEqual(['b-copy', 'a', 'b', 'c'])
    expect(wsFirst.order).toEqual(['b-copy'])

    const restSecond = insertProfileWithOrder(
      wsFirst.profiles,
      wsFirst.order,
      { id: 'b-copy', name: 'REST copy' },
      { afterId: 'b' },
    )
    expect(restSecond.profiles.map((p) => p.id)).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(restSecond.profiles[2]?.name).toBe('REST copy')
    expect(restSecond.order).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(restSecond.orderChanged).toBe(true)

    const repeated = insertProfileWithOrder(
      restSecond.profiles,
      restSecond.order,
      { id: 'b-copy', name: 'REST copy 2' },
      { afterId: 'b' },
    )
    expect(repeated.profiles.map((p) => p.id)).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(repeated.order).toEqual(['a', 'b', 'b-copy', 'c'])
    expect(repeated.orderChanged).toBe(false)
  })

  test('falls back to prepending when afterId is missing or matches the profile itself', () => {
    const missing = insertProfileWithOrder(
      [{ id: 'a' }, { id: 'b' }],
      ['a', 'b'],
      { id: 'x-copy' },
      { afterId: 'missing' },
    )
    expect(missing.profiles.map((p) => p.id)).toEqual(['x-copy', 'a', 'b'])
    expect(missing.order).toEqual(['x-copy', 'a', 'b'])

    const selfRef = insertProfileWithOrder(
      [{ id: 'a' }, { id: 'b' }],
      ['a', 'b'],
      { id: 'c' },
      { afterId: 'c' },
    )
    expect(selfRef.profiles.map((p) => p.id)).toEqual(['c', 'a', 'b'])
    expect(selfRef.order).toEqual(['c', 'a', 'b'])
  })
})
