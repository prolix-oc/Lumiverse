export type ProfileType = 'llm' | 'imageGen' | 'stt' | 'tts' | 'decision'

export type ConnectionsOrder = Partial<Record<ProfileType, string[]>>
export type CompleteConnectionsOrder = Record<ProfileType, string[]>

export interface OrderableProfile {
  id: string
}

export interface AddProfileOptions {
  /** Insert immediately below this existing profile ID (e.g. when duplicating). */
  afterId?: string
}

export type OrderedProfiles<T extends OrderableProfile> = T[]

const PROFILE_TYPES: readonly ProfileType[] = ['llm', 'imageGen', 'stt', 'tts', 'decision']

export function normalizeConnectionsOrder(order?: ConnectionsOrder | null): CompleteConnectionsOrder {
  const normalized: CompleteConnectionsOrder = { llm: [], imageGen: [], stt: [], tts: [], decision: [] }
  if (!order || typeof order !== 'object') return normalized

  for (const type of PROFILE_TYPES) {
    const ids = order[type]
    if (!Array.isArray(ids)) continue
    normalized[type] = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))]
  }

  return normalized
}

/**
 * Reorder a single slice of profiles to match a persisted order.
 *
 * - Ids listed in the order come first, in the order given.
 * - Profiles missing from the order are appended at the end, preserving
 *   their existing slice order.
 * - Ids in the order that don't resolve to a live profile are dropped.
 *
 * Returns the reordered slice. If `orderedIds` is undefined, returns
 * the original slice (no-op).
 */
export function reorderProfiles<T extends OrderableProfile>(
  slice: readonly T[],
  orderedIds: readonly string[] | null | undefined,
): T[] {
  if (!Array.isArray(orderedIds)) return [...slice]
  const byId = new Map(slice.map((p) => [p.id, p]))
  const seen = new Set<string>()
  const reordered: T[] = []
  for (const id of orderedIds) {
    const profile = byId.get(id)
    if (profile && !seen.has(id)) {
      reordered.push(profile)
      seen.add(id)
    }
  }
  for (const profile of slice) {
    if (!seen.has(profile.id)) reordered.push(profile)
  }
  return reordered
}

/**
 * Apply a persisted `connectionsOrder` to the profile slices. Returns
 * the id arrays that should be passed to the per-type slice mutators. Each
 * entry is undefined when there is no live slice or no order entry.
 */
export function deriveReorderArgs(
  order: ConnectionsOrder,
  slices: Partial<Record<ProfileType, readonly { id: string }[]>>,
): Partial<Record<ProfileType, string[] | undefined>> {
  const out: Partial<Record<ProfileType, string[] | undefined>> = {}
  for (const type of PROFILE_TYPES) {
    const slice = slices[type]
    if (!slice) continue
    const orderedIds = order[type]
    if (!Array.isArray(orderedIds)) continue
    const reordered = reorderProfiles(slice as readonly { id: string }[], orderedIds)
    out[type] = reordered.map((p) => p.id)
  }
  return out
}

function sameIdOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * Insert or reconcile a connection profile alongside its persisted order.
 *
 * - Default (no `afterId`): prepends new profiles to the top and updates
 *   existing profiles in place without changing order.
 * - With `afterId`: places the profile immediately below `afterId` in both the
 *   slice and persisted order (including repositioning if an earlier WebSocket
 *   delivery already prepended it). When `afterId` is not yet in the persisted
 *   order, the live visible order is materialized first so the duplicate stays
 *   directly below its source.
 */
export function insertProfileWithOrder<T extends OrderableProfile>(
  profiles: readonly T[],
  order: readonly string[],
  profile: T,
  options?: AddProfileOptions,
): { profiles: T[]; order: string[]; orderChanged: boolean } {
  const afterId = options?.afterId && options.afterId !== profile.id ? options.afterId : undefined
  const existingIndex = profiles.findIndex((candidate) => candidate.id === profile.id)

  if (!afterId) {
    const nextProfiles = existingIndex === -1
      ? [profile, ...profiles]
      : profiles.map((candidate, index) => (index === existingIndex ? profile : candidate))
    const orderChanged = !order.includes(profile.id)
    const nextOrder = orderChanged ? [profile.id, ...order] : [...order]
    return { profiles: nextProfiles, order: nextOrder, orderChanged }
  }

  const withoutProfile = existingIndex === -1
    ? [...profiles]
    : profiles.filter((candidate) => candidate.id !== profile.id)
  const afterProfileIndex = withoutProfile.findIndex((candidate) => candidate.id === afterId)

  const orderWithout = order.filter((id) => id !== profile.id)
  let baseOrder = orderWithout
  let afterOrderIndex = baseOrder.indexOf(afterId)
  if (afterOrderIndex === -1 && afterProfileIndex !== -1) {
    const seen = new Set(baseOrder)
    baseOrder = [
      ...baseOrder,
      ...withoutProfile.map((candidate) => candidate.id).filter((id) => !seen.has(id)),
    ]
    afterOrderIndex = baseOrder.indexOf(afterId)
  }

  if (afterProfileIndex === -1 && afterOrderIndex === -1) {
    const nextProfiles = existingIndex === -1
      ? [profile, ...profiles]
      : profiles.map((candidate, index) => (index === existingIndex ? profile : candidate))
    const orderChanged = !order.includes(profile.id)
    const nextOrder = orderChanged ? [profile.id, ...order] : [...order]
    return { profiles: nextProfiles, order: nextOrder, orderChanged }
  }

  const nextProfiles = afterProfileIndex !== -1
    ? [
        ...withoutProfile.slice(0, afterProfileIndex + 1),
        profile,
        ...withoutProfile.slice(afterProfileIndex + 1),
      ]
    : existingIndex === -1
      ? [profile, ...profiles]
      : profiles.map((candidate, index) => (index === existingIndex ? profile : candidate))

  const nextOrder = afterOrderIndex !== -1
    ? [
        ...baseOrder.slice(0, afterOrderIndex + 1),
        profile.id,
        ...baseOrder.slice(afterOrderIndex + 1),
      ]
    : order.includes(profile.id)
      ? [...order]
      : [profile.id, ...order]

  return {
    profiles: nextProfiles,
    order: nextOrder,
    orderChanged: !sameIdOrder(order, nextOrder),
  }
}
