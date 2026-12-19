import { get, type RequestOptions } from './client'
import type {
  CharacterSearchHit,
  ChatSearchHit,
  GlobalSearchResponse,
  MessageSearchResponse,
  MessageSearchRole,
  SearchKind,
  SemanticSearchResponse,
  WorldBookSearchHit,
} from '../../../src/shared/global-search'

export type {
  CharacterSearchHit,
  ChatSearchHit,
  GlobalSearchMode,
  GlobalSearchResponse,
  MessageSearchHit,
  MessageSearchResponse,
  MessageSearchRole,
  SearchGroup,
  SearchKind,
  SemanticSearchHit,
  SemanticSearchResponse,
  WorldBookSearchHit,
} from '../../../src/shared/global-search'

export interface MessageSearchParams {
  query: string
  limit?: number
  offset?: number
  chatId?: string
  characterId?: string
  role?: MessageSearchRole
}

export function searchMessages(params: MessageSearchParams, options?: RequestOptions) {
  return get<MessageSearchResponse>('/search/messages', {
    q: params.query,
    limit: params.limit,
    offset: params.offset,
    chat_id: params.chatId,
    character_id: params.characterId,
    role: params.role,
  }, options)
}

export interface GlobalSearchParams {
  query: string
  kinds?: SearchKind[]
  limit?: number
  chatId?: string
  characterId?: string
  role?: MessageSearchRole
}

export function searchEverything(params: GlobalSearchParams, options?: RequestOptions) {
  return get<GlobalSearchResponse>('/search', {
    q: params.query,
    kinds: params.kinds?.length ? params.kinds.join(',') : undefined,
    limit: params.limit,
    chat_id: params.chatId,
    character_id: params.characterId,
    role: params.role,
  }, options)
}

export interface SemanticSearchParams {
  query: string
  limit?: number
  chatId?: string
  characterId?: string
  role?: MessageSearchRole
}

export function searchMessagesSemantic(params: SemanticSearchParams, options?: RequestOptions) {
  return get<SemanticSearchResponse>('/search/semantic', {
    q: params.query,
    limit: params.limit,
    chat_id: params.chatId,
    character_id: params.characterId,
    role: params.role,
  }, options)
}
