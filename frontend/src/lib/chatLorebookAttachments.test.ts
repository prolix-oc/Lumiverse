import { beforeEach, expect, mock, test } from 'bun:test'

const first = { id: 'first', name: 'First' }
const second = { id: 'second', name: 'Second' }
const state = {
  activeChatId: 'chat',
  activeChatMetadata: {} as Record<string, unknown>,
  setActiveChatMetadata(value: Record<string, unknown>) { this.activeChatMetadata = value },
}
const approve = mock(async (books: { id: string }[]) => books.map(book => book.id))
const save = mock(async (_chatId: string, id: string, attached: boolean) => ({
  metadata: { chat_world_book_ids: attached ? [id] : [] },
}))
const error = mock(() => {})
mock.module('@/api/chats', () => ({ chatsApi: { setWorldBookAttachment: save } }))
mock.module('@/store', () => ({ useStore: { getState: () => state } }))
mock.module('@/lib/worldBookIndexPrompt', () => ({ filterWorldBooksForChatContextAttachment: approve }))
mock.module('@/lib/toast', () => ({ toast: { error } }))
mock.module('@/i18n', () => ({ default: { t: (key: string) => key } }))

const { setChatLorebookAttached } = await import('./chatLorebookAttachments')

beforeEach(() => {
  state.activeChatId = 'chat'
  state.activeChatMetadata = {}
  approve.mockClear()
  save.mockClear()
  error.mockClear()
})

test('canceling indexing leaves the book detached and allows the next choice to save', async () => {
  approve.mockResolvedValueOnce([])
  await Promise.all([setChatLorebookAttached('chat', first, true), setChatLorebookAttached('chat', second, true)])
  expect(save.mock.calls).toEqual([['chat', 'second', true]])
  expect(state.activeChatMetadata.chat_world_book_ids).toEqual(['second'])
})

test('a failed write preserves other attachments and does not block a later removal', async () => {
  state.activeChatMetadata = { chat_world_book_ids: ['second', 'other'], unrelated: 'kept' }
  save.mockRejectedValueOnce(new Error('offline'))
  await setChatLorebookAttached('chat', first, true)
  expect(error).toHaveBeenCalledTimes(1)
  await setChatLorebookAttached('chat', second, false)
  expect(approve).toHaveBeenCalledTimes(1)
  expect(state.activeChatMetadata).toEqual({ chat_world_book_ids: ['other'], unrelated: 'kept' })
})

test('switching chats during indexing skips the write and a late save never edits the new chat', async () => {
  approve.mockImplementationOnce(async () => {
    state.activeChatId = 'other'
    return ['first']
  })
  await setChatLorebookAttached('chat', first, true)
  expect(save).not.toHaveBeenCalled()
  state.activeChatId = 'chat'
  save.mockImplementationOnce(async () => {
    state.activeChatId = 'other'
    return { metadata: { chat_world_book_ids: ['first'] } }
  })
  await setChatLorebookAttached('chat', first, true)
  expect(state.activeChatMetadata).toEqual({})
})
