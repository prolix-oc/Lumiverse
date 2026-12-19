import { chatsApi } from '@/api/chats'
import i18n from '@/i18n'
import { readAccountEpoch } from '@/lib/shared-read'
import { toast } from '@/lib/toast'
import { filterWorldBooksForChatContextAttachment } from '@/lib/worldBookIndexPrompt'
import { useStore } from '@/store'
import type { WorldBook } from '@/types/api'

const EMPTY_IDS: string[] = []
const writes = new Map<string, Promise<void>>()

export function chatLorebookIds(metadata: Record<string, unknown> | null): string[] {
  return Array.isArray(metadata?.chat_world_book_ids) ? metadata.chat_world_book_ids : EMPTY_IDS
}

/** Both pickers share the index prompt and submit book-level changes in click order. */
export function setChatLorebookAttached(chatId: string, book: Pick<WorldBook, 'id' | 'name'>, attached: boolean): Promise<void> {
  const epoch = readAccountEpoch()
  const currentChat = () => readAccountEpoch() === epoch && useStore.getState().activeChatId === chatId
  const save = async () => {
    if (!currentChat()) return
    if (attached) {
      const approved = await filterWorldBooksForChatContextAttachment([book])
      if (!approved.includes(book.id) || !currentChat()) return
    }
    const saved = await chatsApi.setWorldBookAttachment(chatId, book.id, attached)
    if (!currentChat()) return
    // CHAT_CHANGED normally arrives first. Also reconcile without a websocket,
    // keeping other metadata that may have changed during the request.
    const state = useStore.getState()
    const ids = chatLorebookIds(state.activeChatMetadata)
    const selected = chatLorebookIds(saved.metadata).includes(book.id)
    if (ids.includes(book.id) !== selected) {
      state.setActiveChatMetadata({
        ...state.activeChatMetadata,
        chat_world_book_ids: selected ? [...ids, book.id] : ids.filter(id => id !== book.id),
      })
    }
  }
  const request = (writes.get(chatId) ?? Promise.resolve()).then(save).catch(() => {
    if (currentChat()) toast.error(i18n.t('chat:toast.failedSaveChatLorebook', { name: book.name }))
  }).finally(() => {
    if (writes.get(chatId) === request) writes.delete(chatId)
  })
  writes.set(chatId, request)
  return request
}
