export const CHAT_SCROLL_TO_BOTTOM_EVENT = 'lumiverse:chat-scroll-bottom'

export interface ChatTailFollowRequest {
  chatId: string
  after: 'swipe' | 'regeneration'
  messageId?: string
  signal: AbortSignal
}

export function followChatTailAfter(chatId: string, after: ChatTailFollowRequest['after'], messageId?: string) {
  const controller = new AbortController()
  window.dispatchEvent(new CustomEvent<ChatTailFollowRequest>(CHAT_SCROLL_TO_BOTTOM_EVENT, {
    detail: { chatId, after, messageId, signal: controller.signal },
  }))
  return () => controller.abort()
}
