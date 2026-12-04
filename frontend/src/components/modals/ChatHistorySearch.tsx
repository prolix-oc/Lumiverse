import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { chatsApi, type ChatHistoryPage, type ChatHistoryScope } from '@/api/chats'
import SearchField from '@/components/shared/SearchField'
import styles from './ChatHistorySearch.module.css'

export type OpenChatResult = (chatId: string, messageId?: string, query?: string) => void
export const TITLE_PAGE_SIZE = 25

export function useChatPickerSearch(initialQuery = '') {
  const [query, setQuery] = useState(initialQuery)
  const [mode, setMode] = useState<'chats' | 'messages'>('chats')
  const [composing, setComposing] = useState(false)
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [titlePage, setTitlePage] = useState(0)
  const term = query.trim()
  function changeQuery(value: string) {
    setQuery(value)
    setSubmitted(null)
    setTitlePage(0)
  }
  return { query, changeQuery, mode, setMode, composing, setComposing, submitted, setSubmitted,
    term, titlePage, setTitlePage }
}
type Search = ReturnType<typeof useChatPickerSearch>

export function ChatSearchField({ search, lockMode = false }: { search: Search; lockMode?: boolean }) {
  const { t } = useTranslation('modals', { keyPrefix: 'historySearch' })
  const { t: tc } = useTranslation('common')
  return <form className={styles.form} role="search"
    onSubmit={e => { e.preventDefault(); if (!search.composing) search.setSubmitted(search.term) }}
    onCompositionStart={() => search.setComposing(true)} onCompositionEnd={() => search.setComposing(false)}>
    <SearchField value={search.query} onChange={search.changeQuery} className={styles.field}
      maxLength={500} placeholder={t(search.mode === 'messages' ? 'findMessages' : 'findChats')} clearLabel={tc('actions.clear')}
      actions={<select aria-label={t('scope')} value={search.mode} disabled={lockMode}
        onChange={e => { search.setMode(e.target.value as Search['mode']); search.setTitlePage(0) }}>
        <option value="chats">{t('chats')}</option><option value="messages">{t('messages')}</option>
      </select>} />
  </form>
}

export function SearchPager({ back, next }: { back?: () => void; next?: () => void }) {
  const { t } = useTranslation('chat', { keyPrefix: 'messageNavigator' })
  if (!back && !next) return null
  return <div className={styles.pager}>
    <button type="button" disabled={!back} onClick={back}>{t('previousPage')}</button>
    <button type="button" disabled={!next} onClick={next}>{t('nextPage')}</button>
  </div>
}

export function titlePageBounds(search: Search, total: number) {
  const last = Math.max(0, Math.ceil(total / TITLE_PAGE_SIZE) - 1)
  const page = Math.min(search.titlePage, last)
  return { start: page * TITLE_PAGE_SIZE, end: (page + 1) * TITLE_PAGE_SIZE,
    back: page > 0 ? () => search.setTitlePage(page - 1) : undefined,
    next: page < last ? () => search.setTitlePage(page + 1) : undefined }
}

export function ChatSearchResults({ search, scope, onOpen }: { search: Search; scope: ChatHistoryScope; onOpen: OpenChatResult }) {
  const { t } = useTranslation('modals', { keyPrefix: 'historySearch' })
  if (!search.term || search.composing) return <p className={styles.status}>{t(search.mode === 'messages' ? 'findMessages' : 'findChats')}</p>
  const short = Array.from(search.term).length < 3
  if (short && search.submitted !== search.term) return <p className={styles.status}>{t('shortQuery')}</p>
  return <ResultPages key={JSON.stringify([search.term, search.mode, scope])}
    term={search.term} mode={search.mode} scope={scope} immediate={short} onOpen={onOpen} />
}

function ResultPages({ term, mode, scope, immediate, onOpen }: {
  term: string; mode: Search['mode']; scope: ChatHistoryScope; immediate: boolean; onOpen: OpenChatResult
}) {
  const { t } = useTranslation('modals')
  const [history, setHistory] = useState<(string | null)[]>([null])
  const cursor = history[history.length - 1]
  const [page, setPage] = useState<ChatHistoryPage | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      let next = cursor
      try {
        // A sparse search may yield its read transaction before it finds a hit.
        // Continue from that boundary without flashing an empty-results state.
        do {
          const result = await chatsApi.searchHistory(scope, mode, term, next, { signal: controller.signal })
          if (controller.signal.aborted) return
          if (result.hits.length || !result.next) { setPage(result); return }
          next = result.next
        } while (!controller.signal.aborted)
      } catch { if (!controller.signal.aborted) setFailed(true) }
    }
    const timer = window.setTimeout(load, immediate || cursor || attempt ? 0 : 150)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [scope, term, mode, cursor, immediate, attempt])

  const changePage = (cursors: (string | null)[]) => { setPage(null); setFailed(false); setHistory(cursors) }
  return <>
    <div role="status" className={page?.hits.length ? styles.visuallyHidden : styles.status} aria-live="polite">
      {failed ? t('historySearch.failed') : !page ? t('chat:findInChat.loading') : !page.hits.length
        ? t('chat:findInChat.noMatches') : t('historySearch.showing', { count: page.hits.length })}
    </div>
    {failed && <button className={styles.retry} onClick={() => { setFailed(false); setAttempt(attempt + 1) }}>{t('common:actions.retry')}</button>}
    {page?.hits.map(hit => <button type="button" className={styles.hit} key={hit.messageId || hit.chatId}
      onClick={() => onOpen(hit.chatId, hit.messageId, term)}>
      <strong>{hit.chatName || t('chatPicker.unnamedChat', { date: new Date(hit.createdAt * 1000).toLocaleString() })}</strong>
      {(hit.speaker || hit.characterName) && <small>{hit.speaker || hit.characterName}</small>}
      {hit.excerpt && <span>{hit.excerpt}</span>}
    </button>)}
    <SearchPager back={history.length > 1 ? () => changePage(history.slice(0, -1)) : undefined}
      next={page?.next ? () => changePage([...history, page.next]) : undefined} />
  </>
}
