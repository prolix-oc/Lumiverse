import type { SpindleDisplayResolver } from 'lumiverse-spindle-types'
import { useStore } from '@/store'

interface RegisteredDisplayResolver {
  resolver: SpindleDisplayResolver
  skipInlineCardWrapping: boolean
  revision: number
}

const resolvers = new Map<string, RegisteredDisplayResolver>()
let revision = 0
const listeners = new Set<() => void>()

function notify() { for (const listener of listeners) listener() }

export function subscribeDisplayFormatting(listener: () => void): () => void {
  listeners.add(listener)
  const unsubscribe = useStore.subscribe((state, previous) => {
    if (state.activeChatId !== previous.activeChatId || state.activeChatDisplayOwner !== previous.activeChatDisplayOwner) listener()
  })
  return () => { listeners.delete(listener); unsubscribe() }
}

export function shouldSkipFormattingHealing(chatId?: string): boolean {
  const owner = getDisplayOwnerIdentifier(chatId ?? useStore.getState().activeChatId ?? '')
  return !!owner && resolvers.get(owner)?.resolver.skipFormattingHealing === true
}

export function shouldSkipInlineCardWrapping(chatId?: string): boolean {
  const owner = getDisplayOwnerIdentifier(chatId ?? useStore.getState().activeChatId ?? '')
  return !!owner && resolvers.get(owner)?.skipInlineCardWrapping === true
}

export function revokeInlineCardWrappingOptOut(identifier: string): void {
  const entry = resolvers.get(identifier)
  if (entry?.skipInlineCardWrapping) {
    entry.skipInlineCardWrapping = false
    notify()
  }
}

export function getDisplayOwnerIdentifier(chatId: string): string | null {
  const st = useStore.getState()
  if (chatId !== st.activeChatId) return null
  const owner = st.activeChatDisplayOwner
  return typeof owner === 'string' && owner.length > 0 ? owner : null
}

export function isDisplayChatOwned(chatId: string): boolean {
  return getDisplayOwnerIdentifier(chatId) !== null
}

export function getDisplayResolverForChat(chatId: string): SpindleDisplayResolver | null {
  const owner = getDisplayOwnerIdentifier(chatId)
  const entry = owner ? resolvers.get(owner) : undefined
  if (!entry) return null
  try {
    return entry.resolver.ready(chatId) ? entry.resolver : null
  } catch (error) {
    console.error('[display] resolver.ready threw', error)
    return null
  }
}

export function getDisplayResolverKey(chatId: string | null): string {
  const owner = chatId ? getDisplayOwnerIdentifier(chatId) : null
  return owner ? JSON.stringify([owner, resolvers.get(owner)?.revision ?? 0]) : ''
}

export function registerDisplayResolver(
  identifier: string,
  resolver: SpindleDisplayResolver,
): () => void {
  const entry: RegisteredDisplayResolver = {
    resolver,
    skipInlineCardWrapping: resolver.skipInlineCardWrapping === true,
    revision: ++revision,
  }
  resolvers.set(identifier, entry)
  notify()
  return () => {
    if (resolvers.get(identifier) === entry) unregisterDisplayResolver(identifier)
  }
}

export function unregisterDisplayResolver(identifier: string): void {
  if (resolvers.delete(identifier)) notify()
}
