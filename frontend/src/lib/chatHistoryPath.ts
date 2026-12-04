export function chatHistoryPath(chatId: string, messageId?: string) {
  const path = '/chat/' + encodeURIComponent(chatId)
  return messageId ? path + '/history/' + encodeURIComponent(messageId) : path
}
