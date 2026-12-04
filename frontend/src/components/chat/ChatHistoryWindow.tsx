import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { chatsApi } from '@/api/chats'
import { chatHistoryPath } from '@/lib/chatHistoryPath'
import { useStore } from '@/store'
import MessageContent from './MessageContent'
import styles from './ChatHistoryWindow.module.css'

// Keep the live chat's initialization, composer and editing shortcuts off the
// history route. Opening a hit requires only the bounded context request.
export default function ChatHistoryRoute() {
  const { chatId, messageId } = useParams()
  const owner = useStore(s => s.user?.id)
  return chatId && messageId ? <ChatHistoryWindow key={JSON.stringify([owner, chatId, messageId])}
    chatId={chatId} messageId={messageId} /> : null
}

function ChatHistoryWindow({ chatId, messageId }: { chatId: string; messageId: string }) {
  const { t } = useTranslation('modals', { keyPrefix: 'historySearch' })
  const { t: tc } = useTranslation('common')
  const { t: tm } = useTranslation('chat', { keyPrefix: 'messageNavigator' })
  const personaName = useStore(s => s.personas.find(persona => persona.id === s.activePersonaId)?.name) || tm('user')
  const navigate = useNavigate()
  const location = useLocation()
  const term = typeof location.state?.historyQuery === 'string' ? location.state.historyQuery : ''
  const [page, setPage] = useState<Awaited<ReturnType<typeof chatsApi.historyWindow>> | null>(null)
  const [failure, setFailure] = useState<'missing' | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    chatsApi.historyWindow(chatId, messageId, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setPage(result)
    }).catch(error => {
      if (!controller.signal.aborted) setFailure(error?.status === 404 ? 'missing' : 'failed')
    })
    return () => controller.abort()
  }, [chatId, messageId, attempt])
  useLayoutEffect(() => {
    const el = anchor.current, body = list.current
    if (!page || !el || !body) return
    body.scrollTop = el.offsetTop - 8
    el.focus({ preventScroll: true })
  }, [page])
  function move(id: string) {
    navigate(chatHistoryPath(chatId, id), { replace: true, state: location.state })
  }
  let userName = personaName
  return <section className={styles.window} aria-label={t('context')}>
    <header>
      <strong>{page?.name || t('context')}</strong>
      <button onClick={() => navigate(chatHistoryPath(chatId), { replace: true })}>{t('live')}</button>
    </header>
    <div ref={list} className={styles.turns}>
      {!page && <p role="status">{failure ? t(failure) : tc('actions.loading')}</p>}
      {failure === 'failed' && <button onClick={() => { setFailure(null); setAttempt(attempt + 1) }}>{tc('actions.retry')}</button>}
      {page?.turns.map(row => {
        if (row.isUser && row.speaker) userName = row.speaker
        return <article key={row.id} ref={row.id === messageId ? anchor : undefined} tabIndex={row.id === messageId ? -1 : undefined}
        className={row.id === messageId ? styles.match : undefined}>
        <strong>{row.speaker || tm(row.isUser ? 'user' : 'assistant')}</strong>
        <MessageContent content={row.text} isUser={row.isUser} userName={userName} characterNameOverride={(!row.isUser && row.speaker) || page.characterName || tm('assistant')} chatId={chatId}
          messageId={row.id} findQuery={row.id === messageId ? term : ''} readOnly />
      </article>})}
    </div>
    {page && (page.older || page.newer) && <footer>
      <button disabled={!page.older} onClick={() => move(page.older!)}>{tm('previousPage')}</button>
      <button disabled={!page.newer} onClick={() => move(page.newer!)}>{tm('nextPage')}</button>
    </footer>}
  </section>
}
