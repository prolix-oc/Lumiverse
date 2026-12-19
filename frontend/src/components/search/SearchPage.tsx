import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { BookOpen, MessageSquare, MessagesSquare, Search, Sparkles, User } from 'lucide-react'
import clsx from 'clsx'
import { searchEverything, searchMessagesSemantic } from '@/api/search'
import type {
  CharacterSearchHit,
  ChatSearchHit,
  GlobalSearchResponse,
  MessageSearchHit,
  MessageSearchRole,
  SearchKind,
  SemanticSearchHit,
  SemanticSearchResponse,
  WorldBookSearchHit,
} from '@/api/search'
import { chatHistoryPath } from '@/lib/chatHistoryPath'
import { highlightTerms } from '@/lib/highlight-terms'
import { useStore } from '@/store'
import styles from './SearchPage.module.css'

type KindFilter = 'all' | SearchKind
type RoleFilter = 'any' | MessageSearchRole

const KIND_ORDER: SearchKind[] = ['messages', 'chats', 'characters', 'world_books']
const MIN_QUERY_LENGTH = 2
// Embedding a query costs a provider round trip, so wait for a settled phrase.
const MIN_SEMANTIC_QUERY_LENGTH = 3
const SEMANTIC_DEBOUNCE_MS = 350
const RESULT_LIMIT = 20

function Highlighted({ text, query }: { text: string; query: string }) {
  const segments = highlightTerms(text, query)
  if (segments.every((segment) => !segment.match)) return <>{text}</>
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? <mark key={index} className={styles.match}>{segment.text}</mark> : <span key={index}>{segment.text}</span>,
      )}
    </>
  )
}

function formatDate(seconds: number) {
  if (!seconds) return ''
  return new Date(seconds * 1000).toLocaleDateString()
}

export default function SearchPage() {
  const { t } = useTranslation('search')
  const navigate = useNavigate()
  const openDrawer = useStore((s) => s.openDrawer)
  const openSettings = useStore((s) => s.openSettings)
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const [draft, setDraft] = useState(query)
  const [kind, setKind] = useState<KindFilter>('all')
  const [role, setRole] = useState<RoleFilter>('any')
  const [result, setResult] = useState<GlobalSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [semantic, setSemantic] = useState<SemanticSearchResponse | null>(null)
  const [semanticLoading, setSemanticLoading] = useState(false)

  useEffect(() => {
    setDraft(query)
  }, [query])

  // Typing flows through the URL so a result page is shareable and back/forward
  // steps through searches the way a user expects.
  useEffect(() => {
    if (draft === query) return
    const timer = window.setTimeout(() => {
      setParams(draft ? { q: draft } : {}, { replace: true })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [draft, query, setParams])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < MIN_QUERY_LENGTH) {
      setResult(null)
      setLoading(false)
      setFailed(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setFailed(false)
    searchEverything({
      query: trimmed,
      kinds: kind === 'all' ? undefined : [kind],
      limit: RESULT_LIMIT,
      role: role === 'any' ? undefined : role,
    }, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return
        setResult(response)
        setLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setFailed(true)
        setLoading(false)
      })
    return () => controller.abort()
  }, [query, kind, role])

  // Meaning search needs an embedding round trip, so it runs beside the lexical
  // request and renders as soon as it lands instead of blocking the page.
  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < MIN_SEMANTIC_QUERY_LENGTH || (kind !== 'all' && kind !== 'messages')) {
      setSemantic(null)
      setSemanticLoading(false)
      return
    }
    const controller = new AbortController()
    setSemanticLoading(true)
    const timer = window.setTimeout(() => {
      searchMessagesSemantic({
        query: trimmed,
        limit: 8,
        role: role === 'any' ? undefined : role,
      }, { signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return
          setSemantic(response)
          setSemanticLoading(false)
        })
        .catch(() => {
          if (controller.signal.aborted) return
          setSemantic(null)
          setSemanticLoading(false)
        })
    }, SEMANTIC_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, kind, role])

  const total = useMemo(() => {
    if (!result) return 0
    return (result.messages?.total ?? 0) + (result.chats?.total ?? 0) + (result.characters?.total ?? 0) + (result.world_books?.total ?? 0)
  }, [result])

  function openMessage(hit: MessageSearchHit | SemanticSearchHit) {
    navigate(chatHistoryPath(hit.chat_id, hit.id), { state: { historyQuery: query.trim() } })
  }

  function openChat(hit: ChatSearchHit) {
    navigate(chatHistoryPath(hit.id))
  }

  function openCharacter(hit: CharacterSearchHit) {
    navigate(`/characters/${encodeURIComponent(hit.id)}`)
  }

  function openBook(hit: WorldBookSearchHit) {
    openDrawer('lorebook')
  }

  const sections: ReactNode[] = []
  const visibleKinds = KIND_ORDER.filter((entry) => kind === 'all' || kind === entry)
  const showGroups = !!result && !loading

  if (semantic?.available && semantic.hits.length > 0 && (kind === 'all' || kind === 'messages')) {
    sections.push(
      <section key="semantic" className={styles.section}>
        <header className={styles.sectionHeader}>
          <Sparkles size={14} strokeWidth={1.9} />
          <span>{t('semantic.title')}</span>
          {semanticLoading && <span className={styles.groupMeta}>{'…'}</span>}
        </header>
        {semantic.hits.map((hit) => (
          <button key={`${hit.chunk_id}`} type="button" className={styles.row} onClick={() => openMessage(hit)}>
            <span className={styles.rowIcon}><Sparkles size={15} strokeWidth={1.8} /></span>
            <span className={styles.rowBody}>
              <span className={styles.rowTitle}>
                {hit.chat_name || hit.character_name || hit.chat_id}
                <span className={styles.rowMeta}>
                  {hit.name ? <>{hit.name} · </> : null}
                  {t('semantic.score', { percent: Math.round(hit.score * 100) })}
                </span>
              </span>
              <span className={styles.rowExcerpt}>{hit.excerpt}</span>
            </span>
          </button>
        ))}
      </section>,
    )
  }

  for (const entry of visibleKinds) {
    if (entry === 'messages' && result?.messages && result.messages.hits.length > 0) {
      sections.push(
        <section key={entry} className={styles.section}>
          <header className={styles.sectionHeader}>
            <MessageSquare size={14} strokeWidth={1.9} />
            <span>{t('kinds.messages')}</span>
            <span className={styles.sectionCount}>{result.messages.total}</span>
          </header>
          {result.messages.hits.map((hit) => (
            <button key={hit.id} type="button" className={styles.row} onClick={() => openMessage(hit)}>
              <span className={styles.rowIcon}><MessageSquare size={15} strokeWidth={1.8} /></span>
              <span className={styles.rowBody}>
                <span className={styles.rowTitle}>
                  {hit.chat_name || hit.character_name || hit.chat_id}
                  <span className={styles.rowMeta}>
                    {hit.name ? <>{hit.name} · </> : null}
                    {formatDate(hit.send_date)}
                  </span>
                </span>
                <span className={styles.rowExcerpt}>
                  <Highlighted text={hit.excerpt} query={query} />
                </span>
              </span>
            </button>
          ))}
        </section>,
      )
    }
    if (entry === 'chats' && result?.chats && result.chats.hits.length > 0) {
      sections.push(
        <section key={entry} className={styles.section}>
          <header className={styles.sectionHeader}>
            <MessagesSquare size={14} strokeWidth={1.9} />
            <span>{t('kinds.chats')}</span>
            <span className={styles.sectionCount}>{result.chats.total}</span>
          </header>
          {result.chats.hits.map((hit) => (
            <button key={hit.id} type="button" className={styles.row} onClick={() => openChat(hit)}>
              <span className={styles.rowIcon}><MessagesSquare size={15} strokeWidth={1.8} /></span>
              <span className={styles.rowBody}>
                <span className={styles.rowTitle}>
                  {hit.name || hit.character_name || hit.id}
                  {hit.name && hit.character_name ? <span className={styles.rowMeta}>{hit.character_name}</span> : null}
                </span>
                <span className={styles.rowExcerpt}>{formatDate(hit.updated_at)}</span>
              </span>
            </button>
          ))}
        </section>,
      )
    }
    if (entry === 'characters' && result?.characters && result.characters.hits.length > 0) {
      sections.push(
        <section key={entry} className={styles.section}>
          <header className={styles.sectionHeader}>
            <User size={14} strokeWidth={1.9} />
            <span>{t('kinds.characters')}</span>
            <span className={styles.sectionCount}>{result.characters.total}</span>
          </header>
          {result.characters.hits.map((hit) => (
            <button key={hit.id} type="button" className={styles.row} onClick={() => openCharacter(hit)}>
              <span className={styles.rowIcon}><User size={15} strokeWidth={1.8} /></span>
              <span className={styles.rowBody}>
                <span className={styles.rowTitle}>
                  {hit.name}
                  {hit.creator ? <span className={styles.rowMeta}>{hit.creator}</span> : null}
                </span>
                <span className={styles.rowExcerpt}>
                  <Highlighted text={hit.description} query={query} />
                </span>
              </span>
            </button>
          ))}
        </section>,
      )
    }
    if (entry === 'world_books' && result?.world_books && result.world_books.hits.length > 0) {
      sections.push(
        <section key={entry} className={styles.section}>
          <header className={styles.sectionHeader}>
            <BookOpen size={14} strokeWidth={1.9} />
            <span>{t('kinds.world_books')}</span>
            <span className={styles.sectionCount}>{result.world_books.total}</span>
          </header>
          {result.world_books.hits.map((hit) => (
            <button
              key={hit.entry_id ?? `book-${hit.book_id}`}
              type="button"
              className={styles.row}
              onClick={() => openBook(hit)}
            >
              <span className={styles.rowIcon}><BookOpen size={15} strokeWidth={1.8} /></span>
              <span className={styles.rowBody}>
                <span className={styles.rowTitle}>
                  {hit.book_name}
                  <span className={styles.rowMeta}>{hit.label}</span>
                </span>
                {hit.excerpt ? (
                  <span className={styles.rowExcerpt}>
                    <Highlighted text={hit.excerpt} query={query} />
                  </span>
                ) : null}
              </span>
            </button>
          ))}
        </section>,
      )
    }
  }

  const idle = query.trim().length < MIN_QUERY_LENGTH
  const empty = !idle && showGroups && total === 0

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.inputRow}>
          <Search size={17} className={styles.searchIcon} strokeWidth={1.75} />
          <input
            autoFocus
            type="search"
            className={styles.input}
            placeholder={t('placeholder')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={t('placeholder')}
          />
        </div>
        <div className={styles.filters}>
          {(['all', ...KIND_ORDER] as KindFilter[]).map((entry) => (
            <button
              key={entry}
              type="button"
              className={clsx(styles.chip, kind === entry && styles.chipActive)}
              onClick={() => setKind(entry)}
            >
              {t(`kinds.${entry}`)}
            </button>
          ))}
          {(kind === 'all' || kind === 'messages') && (
            <div className={styles.roleGroup}>
              {(['any', 'user', 'character'] as RoleFilter[]).map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={clsx(styles.chip, styles.chipSubtle, role === entry && styles.chipActive)}
                  onClick={() => setRole(entry)}
                >
                  {t(`role.${entry}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className={styles.body}>
        {idle ? (
          <div className={styles.placeholder}>
            <Search size={22} strokeWidth={1.5} />
            <p className={styles.placeholderTitle}>{t('idle.title')}</p>
            <p className={styles.placeholderText}>{t('idle.description')}</p>
          </div>
        ) : failed ? (
          <div className={styles.placeholder}>
            <p className={styles.placeholderTitle}>{t('error.title')}</p>
            <p className={styles.placeholderText}>{t('error.description')}</p>
          </div>
        ) : loading && !showGroups ? (
          <div className={styles.placeholder}>
            <p className={styles.placeholderText}>{t('loading')}</p>
          </div>
        ) : empty ? (
          <div className={styles.placeholder}>
            <p className={styles.placeholderTitle}>{t('empty.title', { query: query.trim() })}</p>
            <p className={styles.placeholderText}>{t('empty.description')}</p>
          </div>
        ) : (
          <>
            {total > 0 && <div className={styles.summary}>{t('summary', { total })}</div>}
            {sections}
            {semantic && !semantic.available && (kind === 'all' || kind === 'messages') && (
              <div className={styles.notice}>
                <span>
                  {semantic.reason === 'disabled' ? t('semantic.disabled') : t('semantic.failed')}
                </span>
                {semantic.reason === 'disabled' && (
                  <button type="button" className={styles.noticeAction} onClick={() => openSettings('embeddings')}>
                    {t('semantic.openSettings')}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
