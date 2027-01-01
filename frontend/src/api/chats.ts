import type { ChatHistoryPage, ChatHistoryScope } from '../../../src/shared/chat-history-search'
import type { AttachedLorebook } from '../../../src/shared/lorebook-controls'
export type { ChatHistoryHit, ChatHistoryScope, ChatHistoryPage } from '../../../src/shared/chat-history-search'
import { get, post, put, patch, del, upload, type RequestOptions } from './client'
import { triggerUrlDownload } from '@/lib/downloads'
import type {
  Chat, Character, CreateChatInput, CreateGroupChatInput, RecentChat, Message,
  CreateMessageInput, UpdateMessageInput, PaginatedResult,
  GroupedRecentChat, HiddenRecentChat, ChatSummary, ChatTreeNode, ChatMessageSearchResult
} from '@/types/api'
import type { RegexActionEffect } from '@/types/regex'

export interface EditAndSendInput {
  messageId: string
  content: string
  expectedVersion: number
  requestId: string
  branchChatOnEditAndSend?: boolean
}

export interface EditAndSendResult {
  branchChatId: string
  editedMessageId: string
  immediateAssistantId: string | null
  generationCursor: {
    generationId: string
    chatId: string
    requestId: string
    mode: 'swipe' | 'normal'
  }
}

export type ChatAppearanceAction =
  | { type: 'avatar'; avatar_entry_id: string; character_id?: string }
  | { type: 'field'; field: 'description' | 'personality' | 'scenario'; variant_id: string | null; character_id?: string }
  | { type: 'greeting'; greeting_index: number; character_id?: string }

export interface ChatAppearanceResult {
  chat: Chat
  greeting_message?: Message
}

/** Use the user's local date and time so automatically named chats are easy to distinguish. */
export function createTimestampedChatName(now = new Date()): string {
  return now.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}

export const chatsApi = {
  list(params?: { characterId?: string; limit?: number; offset?: number }) {
    return get<PaginatedResult<Chat>>('/chats', params)
  },

  listRecent(params?: {
    limit?: number
    offset?: number
    search?: string
    sort?: 'name' | 'recent' | 'created'
    direction?: 'asc' | 'desc'
  }) {
    return get<PaginatedResult<RecentChat>>('/chats/recent', params)
  },

  listRecentGrouped(params?: {
    limit?: number
    offset?: number
    search?: string
    sort?: 'name' | 'recent' | 'created'
    direction?: 'asc' | 'desc'
    favorite_ids?: string
    hidden_character_ids?: string
  }) {
    return get<PaginatedResult<GroupedRecentChat>>('/chats/recent-grouped', params)
  },

  searchHistory(scope: ChatHistoryScope, mode: 'chats' | 'messages', q: string, cursor: string | null, options: RequestOptions) {
    const params = 'characterId' in scope ? { character: scope.characterId }
      : 'memberIds' in scope ? { members: scope.memberIds.join(',') } : { all: true }
    return get<ChatHistoryPage>('/chats/history-search', { ...params, mode, q, cursor }, options)
  },

  listHiddenFromRecent() {
    return get<HiddenRecentChat[]>('/chats/hidden-from-recent')
  },

  listCharacterChats(characterId: string) {
    return get<ChatSummary[]>('/chats/character-chats/' + characterId)
  },

  listGroupChats(params?: { characterIds?: string[] }) {
    return get<ChatSummary[]>('/chats/group-chats', params?.characterIds?.length
      ? { character_ids: params.characterIds.join(',') }
      : undefined)
  },

  get(id: string, params?: { messages?: boolean }) {
    return get<Chat>(`/chats/${id}`, params)
  },

  open(id: string, limit: number, options?: RequestOptions) {
    return get<{ chat: Chat; messages: PaginatedResult<Message>; characters: Character[] }>(
      `/chats/${id}/open`, { limit }, options,
    )
  },

  create(input: CreateChatInput) {
    return post<Chat>('/chats', {
      ...input,
      name: input.name?.trim() || createTimestampedChatName(),
    })
  },

  /**
   * Disposable character-less, persona-less chat for trying out the current
   * connection profile. Swept by deleteTemporary() when the user returns home.
   * Pass noPreset to test the model raw — generation skips preset blocks,
   * preset parameters, and the active/connection preset fallbacks.
   */
  createTemporary(opts?: { noPreset?: boolean }) {
    return post<Chat>('/chats/temporary', opts?.noPreset ? { no_preset: true } : {})
  },

  deleteTemporary() {
    return del<{ success: boolean; deleted: number }>('/chats/temporary')
  },

  update(id: string, input: Partial<{ name: string; metadata: Record<string, any> }>) {
    return put<Chat>(`/chats/${id}`, input)
  },

  /**
   * Atomic partial merge of chat metadata. Use this for chat-scoped UI
   * controls (alternate field selector, world book attachments, author's
   * note, etc.) so concurrent server-side writers can't clobber the keys
   * the user just changed. Pass `null` for a key to delete it.
   */
  patchMetadata(id: string, partial: Record<string, any>) {
    return patch<Chat>(`/chats/${id}/metadata`, partial)
  },

  applyAppearance(id: string, action: ChatAppearanceAction) {
    return patch<ChatAppearanceResult>(`/chats/${id}/appearance`, action)
  },

  listAttachedLorebooks(chatId: string, personaId: string | null, targetCharacterId: string | null, options?: RequestOptions) {
    return get<AttachedLorebook[]>(`/chats/${chatId}/world-books`, {
      persona_id: personaId, target_character_id: targetCharacterId,
    }, options)
  },

  setWorldBookAttachment(chatId: string, bookId: string, attached: boolean) {
    return put<Chat>(`/chats/${chatId}/world-books/${bookId}`, { attached })
  },

  /**
   * Toggle one persona add-on for this chat. The server also records toggle
   * recency so competing avatar overrides resolve deterministically.
   */
  setPersonaAddonState(chatId: string, personaId: string, addonId: string, enabled: boolean) {
    return put<Chat>(`/chats/${chatId}/persona-addons/${personaId}/${addonId}`, { enabled })
  },

  delete(id: string) {
    return del<void>(`/chats/${id}`)
  },

  bulkDeleteChats(ids: string[]) {
    return post<{ deleted: string[]; count: number }>('/chats/bulk-delete', { ids })
  },

  exportChat(id: string) {
    return get<{ chat: Chat; messages: Message[] }>(`/chats/${id}/export`)
  },

  async downloadChatArchive(name: string, chats: Array<{ id: string; name: string }>) {
    const prepared = await post<{ archiveUrl: string; filename: string; count: number }>(
      '/chats/bulk-export/prepare', { name, chats },
    )
    await triggerUrlDownload(prepared.archiveUrl, prepared.filename)
    return prepared.count
  },

  deleteCharacterChats(characterId: string) {
    return del<{ success: boolean; deleted: number }>(`/chats/character-chats/${characterId}`)
  },

  createGroup(input: CreateGroupChatInput) {
    return post<Chat>('/chats/group', {
      ...input,
      name: input.name?.trim() || createTimestampedChatName(),
    })
  },

  convertToGroup(id: string) {
    return post<Chat>(`/chats/${id}/convert-to-group`, {})
  },

  muteCharacter(chatId: string, characterId: string) {
    return post<Chat>(`/chats/${chatId}/mute/${characterId}`, {})
  },

  unmuteCharacter(chatId: string, characterId: string) {
    return post<Chat>(`/chats/${chatId}/unmute/${characterId}`, {})
  },

  addMember(chatId: string, characterId: string, options?: { skip_greeting?: boolean; greeting_index?: number }) {
    return post<Chat>(`/chats/${chatId}/members/${characterId}`, options || {})
  },

  removeMember(chatId: string, characterId: string) {
    return del<void>(`/chats/${chatId}/members/${characterId}`)
  },

  setGroupMemberAlternateFields(chatId: string, characterId: string, selections: Record<string, string | null>) {
    return patch<Chat>(`/chats/${chatId}/members/${characterId}/alternate-fields`, { selections })
  },

  reattributeUserMessages(chatId: string, personaId: string) {
    return post<{ success: true; updated: number; persona_id: string; persona_name: string }>(
      `/chats/${chatId}/reattribute-user-messages`,
      { persona_id: personaId }
    )
  },

  reattributeAll() {
    return post<{ success: true; chats_updated: number; messages_updated: number; message?: string }>(
      '/chats/reattribute-all'
    )
  },

  branch(chatId: string, messageId: string, name?: string) {
    return post<Chat>(`/chats/${chatId}/branch`, {
      message_id: messageId,
      ...(name?.trim() ? { name: name.trim() } : {}),
    })
  },

  getTree(chatId: string) {
    return get<ChatTreeNode>(`/chats/${chatId}/tree`)
  },

  /**
   * Apply an edit and durably dispatch generation, either in a new branch or
   * in place according to branchChatOnEditAndSend. When a branch is returned,
   * the client must navigate to it and recover its generation; it must not
   * update the source message or start a second generation itself.
   */
  editAndSend(chatId: string, input: EditAndSendInput, options?: RequestOptions) {
    return post<EditAndSendResult>(`/chats/${chatId}/edit-and-send`, input, options)
  },

  importChat(characterId: string, exportData: { chat: any; messages: any[] }) {
    return post<{ chat_id: string; name: string; message_count: number }>('/chats/import', {
      character_id: characterId,
      chat: exportData.chat,
      messages: exportData.messages,
    })
  },

  importFromSt(characterId: string, file: File) {
    const fd = new FormData()
    fd.append('character_id', characterId)
    fd.append('file', file)
    return upload<{ chat_id: string; name: string; message_count: number }>('/chats/import-st', fd)
  },

  importGroupFromSt(characterIds: string[], file: File, greetingCharacterId?: string) {
    const fd = new FormData()
    for (const characterId of characterIds) fd.append('character_ids', characterId)
    if (greetingCharacterId) fd.append('greeting_character_id', greetingCharacterId)
    fd.append('file', file)
    return upload<{ chat_id: string; name: string; message_count: number; speaker_name_fallback_count: number }>('/chats/import-st-group', fd)
  },
}

export const messagesApi = {
  position(chatId: string, messageId: string, options: RequestOptions) {
    return get<{ index_in_chat: number }>(`/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/position`, undefined, options)
  },

  before(chatId: string, boundary: { index: number; id: string }, limit: number, options?: RequestOptions) {
    return get<{ data: Message[]; has_more: boolean; limit: number }>(`/chats/${chatId}/messages`, {
      beforeIndex: boundary.index, beforeId: boundary.id, limit,
    }, options)
  },
  list(chatId: string, params?: { limit?: number; offset?: number; tail?: boolean }, options?: RequestOptions) {
    return get<PaginatedResult<Message>>(`/chats/${chatId}/messages`, params, options)
  },

  search(chatId: string, query: string, options?: RequestOptions) {
    return get<ChatMessageSearchResult>(`/chats/${chatId}/messages/search`, { q: query }, options)
  },

  get(chatId: string, messageId: string) {
    return get<Message>(`/chats/${chatId}/messages/${messageId}`)
  },

  create(chatId: string, input: CreateMessageInput) {
    return post<Message>(`/chats/${chatId}/messages`, input)
  },

  claimRegexAction(chatId: string, messageId: string, input: {
    script_id: string
    action_id: string
    instance_id: string
    source_instance_id?: string
    action_signature?: string
  }) {
    return post<{
      message: Message
      usage: { script_id: string; action_id: string; used_at: number }
      effects?: RegexActionEffect[]
      forked_chat?: Chat
    }>(`/chats/${chatId}/messages/${messageId}/regex-action`, input)
  },

  claimRegexActions(chatId: string, selections: Array<{
    message_id: string
    script_id: string
    action_id: string
    instance_id: string
    source_instance_id?: string
    action_signature?: string
  }>) {
    return post<{
      messages: Message[]
      usages: Array<{ script_id: string; action_id: string; used_at: number }>
    }>(`/chats/${chatId}/messages/regex-actions/claim`, { selections })
  },

  update(chatId: string, messageId: string, input: UpdateMessageInput) {
    return put<Message>(`/chats/${chatId}/messages/${messageId}`, input)
  },

  delete(chatId: string, messageId: string) {
    return del<void>(`/chats/${chatId}/messages/${messageId}`)
  },

  swipe(chatId: string, messageId: string, direction: 'left' | 'right') {
    return post<Message>(`/chats/${chatId}/messages/${messageId}/swipe`, { direction })
  },

  deleteSwipe(chatId: string, messageId: string, swipeIdx: number) {
    return del<Message>(`/chats/${chatId}/messages/${messageId}/swipe/${swipeIdx}`)
  },

  bulkHide(chatId: string, messageIds: string[], hidden: boolean) {
    return post<{ success: true; updated: number; messages: Message[] }>(
      `/chats/${chatId}/messages/bulk-hide`,
      { message_ids: messageIds, hidden }
    )
  },

  bulkDelete(chatId: string, messageIds: string[]) {
    return post<{ success: true; deleted: number }>(
      `/chats/${chatId}/messages/bulk-delete`,
      { message_ids: messageIds }
    )
  },

  removeAttachment(chatId: string, messageId: string, imageId: string) {
    return del<Message>(`/chats/${chatId}/messages/${messageId}/attachments/${imageId}`)
  },
}
