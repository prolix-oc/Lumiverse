import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import MessageList from '@/components/chat/MessageList'
import { useStore } from '@/store'
import { messagesApi } from '@/api/chats'
import { generateApi } from '@/api/generate'
import { registerDisplayResolver } from '@/lib/spindle/display-resolver-registry'
import { createDOMHelper } from '@/lib/spindle/dom-helper'
import { invalidateDisplayRegexCacheForMessage, resetDisplayRegexCachesForTests } from '@/hooks/useDisplayRegex'
import { initI18n } from '@/i18n'
import { reconcileMessageTagRuntimeCapabilities } from '@/lib/spindle/message-tag-runtime-readiness'
import type { Message } from '@/types/api'
import '@/theme/variables.css'
import '@/theme/reset.css'
import '@/theme/global.css'

const chatId = 'scroll-fixture'
const mode = new URLSearchParams(location.search).get('mode') ?? 'mixed'
const displayMode = new URLSearchParams(location.search).get('cards') ?? 'minimal'
const displayDelay = Number(new URLSearchParams(location.search).get('delay') ?? 120)
const paginated = new URLSearchParams(location.search).get('pages') === '1'
if (new URLSearchParams(location.search).get('glass') === '1') {
  document.documentElement.setAttribute('data-glass', '')
  document.documentElement.setAttribute('data-chat-bg', '')
  document.body.style.background = 'repeating-linear-gradient(45deg,#19181f,#19181f 40px,#383049 40px,#383049 80px)'
}
const isHtml = (index: number) => mode === 'html' || (mode === 'mixed' && index % 2 === 1)
const messages = Array.from({ length: 120 }, (_, index) => ({
  id: `message-${index}`, chat_id: chatId, index_in_chat: index,
  is_user: false, swipe_id: 0, extra: {},
  content: isHtml(index) ? `Source ${index}: <span style="visibility:visible">${'provisional text '.repeat(12)}</span>`
    : `Message ${index}. ${'Ordinary chat text with no HTML. '.repeat(2 + index % 9)}`,
} as Message)).map(message => ({ ...message, swipes: [message.content], send_date: 1700000000 }))

useStore.setState({
  activeChatId: chatId, activeChatDisplayOwner: 'scroll-fixture',
  activeCharacterId: null, activeGroupCharacterId: null, activePersonaId: null,
  messages: paginated ? messages.slice(-20) : messages, totalChatLength: messages.length, messagesPerPage: 20,
  characters: [], groupCharacterIds: [],
  regexScripts: [], expandedLongMessageKeys: [], chatStyleModes: {},
  chatDisplayMode: displayMode, oocEnabled: false, lumiaOOCStyle: 'raw',
  longMessageCollapseEnabled: false, isGroupChat: false,
} as never)
reconcileMessageTagRuntimeCapabilities([])

let hideStatus = false
let displayGate: PromiseWithResolvers<void> | undefined
let swipeGate: PromiseWithResolvers<void> | undefined
const extensionDom = createDOMHelper('scroll-fixture', 'scroll-fixture')
registerDisplayResolver('scroll-fixture', {
  ready: () => true,
  finalizeWithoutScripts: true,
  resolveBody: async ({ content }) => {
    await new Promise(resolve => setTimeout(resolve, 12))
    return { content, cacheable: true }
  },
  resolveTemplates: async ({ templates }) => ({ resolved: templates }),
  applyScripts: async ({ content }) => {
    if (displayGate) await displayGate.promise
    await new Promise(resolve => setTimeout(resolve, displayDelay))
    if (mode === 'reflow') {
      return { content: content.replace(/\[status:(hidden|shown)\]/g, (_, state) =>
        hideStatus || state === 'hidden' ? '' : Array.from({ length: 8 }, (_, i) => `Status line ${i}.`).join('\n\n')) }
    }
    const index = Number(content.match(/^(?:Source|Message) (\d+)/)?.[1])
    return { content: isHtml(index)
      ? `<div><style>.fixture-html{padding:18px;background:#323044;border:1px solid #a99cdb}.fixture-html p{margin:0 0 12px}</style><article class="fixture-html" style="min-height:${120 + index % 9 * 180}px"><p>Rendered card ${index}</p><p>${'Resolved HTML content. '.repeat(1 + index % 6)}</p></article></div>`
      : content }
  },
} as Parameters<typeof registerDisplayResolver>[1])

messagesApi.before = async (_chatId, boundary, limit) => {
  await new Promise(resolve => setTimeout(resolve, 250))
  const older = messages.filter(message => message.index_in_chat < boundary.index)
  return { data: older.slice(-limit), has_more: older.length > limit, limit }
}
messagesApi.swipe = async (_chatId, messageId, direction) => {
  if (swipeGate) await swipeGate.promise
  const state = useStore.getState()
  const message = state.messages.find(entry => entry.id === messageId)!
  const swipe_id = message.swipe_id + (direction === 'right' ? 1 : -1)
  const next = { ...message, swipe_id, content: message.swipes[swipe_id]! }
  state.updateMessage(messageId, next)
  return next
}
generateApi.start = async () => ({ generationId: 'scroll-fixture-generation' })
Object.assign(window, {
  setScrollFixtureSwipeHeld(held: boolean) {
    if (held) swipeGate ??= Promise.withResolvers<void>()
    else {
      swipeGate?.resolve()
      swipeGate = undefined
    }
  },
  injectScrollFixtureHtml(target: Element) {
    const wrapper = extensionDom.inject(target, '<div style="height: 640px">Extension HTML</div>')
    return () => extensionDom.uninject(wrapper)
  },
  setScrollFixtureDisplayHeld(held: boolean) {
    if (held) displayGate ??= Promise.withResolvers<void>()
    else {
      displayGate?.resolve()
      displayGate = undefined
    }
  },
  setFixtureStatusHidden(hidden: boolean) {
    hideStatus = hidden
    invalidateDisplayRegexCacheForMessage('message-119')
  },
  scrollFixtureStore: useStore,
  clearScrollFixtureCaches: resetDisplayRegexCachesForTests,
  scrollFixtureLoadedCount: () => useStore.getState().messages.length,
})
function Fixture() {
  const loaded = useStore(s => s.messages)
  const isStreaming = useStore(s => s.isStreaming)
  return <BrowserRouter><MessageList messages={loaded} chatId={chatId} isStreaming={isStreaming} /></BrowserRouter>
}
await initI18n()
createRoot(document.getElementById('root')!).render(<Fixture />)
