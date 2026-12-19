import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, Check, ChevronRight, Plus, X } from 'lucide-react'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { chatsApi } from '@/api/chats'
import { worldBooksApi } from '@/api/world-books'
import Pagination from '@/components/shared/Pagination'
import SearchField from '@/components/shared/SearchField'
import { Toggle } from '@/components/shared/Toggle'
import { chatLorebookIds, setChatLorebookAttached } from '@/lib/chatLorebookAttachments'
import { subscribeImportedDataRefresh } from '@/lib/import-data-events'
import { filterBooks } from '@/lib/lorebookBookSearch'
import { toast } from '@/lib/toast'
import { useStore } from '@/store'
import type { PaginatedResult } from '@/types/api'
import { wsClient, WS_OPEN } from '@/ws/client'
import { EventType } from '@/ws/events'
import type { AttachedLorebook, LorebookEntryToggle, LorebookSummary } from '../../../../src/shared/lorebook-controls'
import picker from '@/components/shared/ConnectionQuickPicker.module.css'
import styles from './LorebookQuickPicker.module.css'

const PAGE_SIZE = 24

function useLorebookRead<T>(load: (signal: AbortSignal) => Promise<T>, delay = 0, refreshKey = '') {
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ load: typeof load; data?: T; error?: boolean }>()
  const reload = useCallback(() => setVersion(value => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      load(controller.signal).then(data => {
        if (!controller.signal.aborted) setResult({ load, data })
      }).catch(() => {
        if (!controller.signal.aborted) setResult(previous => ({
          load, data: previous?.load === load ? previous.data : undefined, error: true,
        }))
      })
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [load, delay, refreshKey, version])

  const update = (updater: (data: T) => T) => setResult(previous => previous?.load === load && previous.data !== undefined
    ? { ...previous, data: updater(previous.data) }
    : previous)
  const current = result?.load === load ? result : undefined
  return { data: current?.data, error: current?.error, reload, update }
}

function LorebookReadStatus({ error, retry }: { error?: boolean; retry: () => void }) {
  const { t } = useTranslation(['chat', 'common'])
  return <div className={picker.empty}>
    <div role={error ? 'alert' : 'status'}>{error ? t('quickMenu.failedLoadLorebooks') : t('common:actions.loading')}</div>
    {error && <button type="button" className={styles.action} onClick={retry}>{t('common:actions.retry')}</button>}
  </div>
}

type LoadPage<T> = (
  params: { search: string; limit: number; offset: number }, signal: AbortSignal,
) => Promise<PaginatedResult<T>>

function LorebookPage<T>({ load, watchBookId, placeholder, empty, children }: {
  load: LoadPage<T>
  watchBookId?: string
  placeholder: string
  empty: string
  children: (book: T, refresh: () => void, update: (edit: (data: PaginatedResult<T>) => PaginatedResult<T>) => void) => ReactNode
}) {
  const { t } = useTranslation(['common', 'shared'])
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const search = query.trim()
  const request = useCallback((signal: AbortSignal) => load({ search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, signal), [load, page, search])
  const { data, error, reload, update } = useLorebookRead(request, search ? 150 : 0)
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE))

  useEffect(() => {
    if (data && page > totalPages) setPage(totalPages)
  }, [data, page, totalPages])

  useEffect(() => {
    const onBook = ({ id }: { id: string }) => { if (!watchBookId || watchBookId === id) reload() }
    const onEntry = ({ worldBookId }: { worldBookId: string }) => { if (watchBookId === worldBookId) reload() }
    const unsubscribers = [
      wsClient.on(EventType.WORLD_BOOK_CHANGED, onBook),
      wsClient.on(EventType.WORLD_BOOK_DELETED, onBook),
      wsClient.on(EventType.WORLD_BOOK_LIBRARY_CHANGED, reload),
      wsClient.on(WS_OPEN, reload),
      subscribeImportedDataRefresh(reload),
    ]
    if (watchBookId) unsubscribers.push(
      wsClient.on(EventType.WORLD_BOOK_ENTRY_CHANGED, onEntry),
      wsClient.on(EventType.WORLD_BOOK_ENTRY_DELETED, onEntry),
    )
    return () => unsubscribers.forEach(unsubscribe => unsubscribe())
  }, [watchBookId, reload])

  return <>
    <SearchField value={query} onChange={value => { setQuery(value); setPage(1) }} placeholder={placeholder} clearLabel={t('actions.clear')} />
    <div className={picker.results}>
      {(!data || error) && <LorebookReadStatus error={error} retry={reload} />}
      {data?.data.map(item => children(item, reload, update))}
      {data?.total === 0 && !error && <div role="status" className={picker.empty}>{search ? t('shared:searchableSelect.noResultsMessage') : empty}</div>}
    </div>
    <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
  </>
}

const loadCatalog: LoadPage<LorebookSummary> = (params, signal) => worldBooksApi.listCatalog(params, { signal })

function LorebookEntryList({ bookId }: { bookId: string }) {
  const { t } = useTranslation(['chat', 'panels'])
  const [pending, setPending] = useState<string[]>([])
  const load: LoadPage<LorebookEntryToggle> = useCallback((params, signal) => worldBooksApi.listEntryToggles(bookId, params, { signal }), [bookId])

  return <>
    <span className={styles.source}>{t('quickMenu.lorebookEntryScope')}</span>
    <LorebookPage load={load} watchBookId={bookId} placeholder={t('quickMenu.searchLorebookEntries')} empty={t('panels:worldBookPanel.entries.empty')}>
      {(entry, refresh, update) => {
        const name = entry.comment || t('quickMenu.untitledLorebookEntry')
        return <div key={entry.id} className={styles.entry}>
          <span className={picker.name}>{name}</span>
          <Toggle.Switch checked={!entry.disabled} aria-label={name} disabled={pending.includes(entry.id)} size="sm" onChange={async enabled => {
            setPending(ids => [...ids, entry.id])
            try {
              const saved = await worldBooksApi.updateEntry(bookId, entry.id, { disabled: !enabled, expected_revision: entry.revision })
              update(page => ({ ...page, data: page.data.map(row => row.id === entry.id && row.revision < saved.revision
                ? { id: saved.id, comment: saved.comment || saved.key[0] || '', disabled: saved.disabled, revision: saved.revision }
                : row) }))
            } catch {
              toast.error(t('quickMenu.failedSaveLorebookEntry'))
            } finally {
              setPending(ids => ids.filter(id => id !== entry.id))
              refresh()
            }
          }} />
        </div>
      }}
    </LorebookPage>
  </>
}

export default function LorebookQuickPicker({ chatId, personaId, targetCharacterId, onManage }: {
  chatId: string
  personaId: string | null
  targetCharacterId: string | null
  onManage: (bookId: string | null) => void
}) {
  const { t } = useTranslation(['chat', 'panels', 'common', 'shared'])
  const selectedIds = useStore(state => chatLorebookIds(state.activeChatMetadata))
  const groupScope = useStore(state => JSON.stringify([
    state.activeChatMetadata?.group_lorebook_mode, state.activeChatMetadata?.group_card_mode,
    state.groupCharacterIds, state.mutedCharacterIds,
  ]))
  const [mode, setMode] = useState<'attached' | 'catalog'>('attached')
  const [bookId, setBookId] = useState<string | null>(null)
  const [pending, setPending] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)

  const load = useCallback((signal: AbortSignal) => chatsApi.listAttachedLorebooks(chatId, personaId, targetCharacterId, { signal }), [chatId, personaId, targetCharacterId])
  // Re-read after a whole-book attachment or group scope change, including
  // changes made by the drawer or by a different tab.
  const { data, error, reload } = useLorebookRead(load, 0, `${selectedIds.join(',')}:${groupScope}`)

  useEffect(() => {
    const onSetting = (payload?: { key?: string; keys?: string[] }) => {
      if (payload?.key === 'globalWorldBooks' || payload?.keys?.includes('globalWorldBooks')) reload()
    }
    const unsubscribers = [
      wsClient.on(EventType.WORLD_BOOK_CHANGED, reload),
      wsClient.on(EventType.WORLD_BOOK_LIBRARY_CHANGED, reload),
      wsClient.on(EventType.WORLD_BOOK_DELETED, reload),
      wsClient.on(EventType.PERSONA_CHANGED, reload),
      wsClient.on(EventType.CHARACTER_EDITED, reload),
      wsClient.on(EventType.CHARACTER_DELETED, reload),
      wsClient.on(EventType.SETTINGS_UPDATED, onSetting),
      wsClient.on(WS_OPEN, reload),
      subscribeImportedDataRefresh(reload),
    ]
    return () => unsubscribers.forEach(unsubscribe => unsubscribe())
  }, [reload])

  const sortedBooks = useMemo(() => data && [...data].sort((a, b) => a.name.localeCompare(b.name)), [data])
  const book = sortedBooks?.find(row => row.id === bookId)
  const visibleBooks = sortedBooks ? filterBooks(sortedBooks, query) : []
  const totalPages = Math.max(1, Math.ceil(visibleBooks.length / PAGE_SIZE))
  const activePage = Math.min(page, totalPages)
  const back = () => { setMode('attached'); setBookId(null) }
  const toggle = async (row: LorebookSummary, attached: boolean) => {
    setPending(ids => [...ids, row.id])
    try {
      await setChatLorebookAttached(chatId, row, attached)
    } finally {
      setPending(ids => ids.filter(id => id !== row.id))
    }
  }
  const renderSources = (row: AttachedLorebook) => <span className={styles.sources}>
    {row.sources.map(source => <span className={styles.sourceTag} key={'id' in source ? `${source.kind}-${source.id}` : source.kind}>
      {source.kind === 'character' ? t('quickMenu.lorebookSourceCharacter', { name: source.name })
        : source.kind === 'persona' ? t('quickMenu.lorebookSourcePersona', { name: source.name })
        : source.kind === 'global' ? t('quickMenu.lorebookSourceGlobal') : t('quickMenu.lorebookSourceChat')}
    </span>)}
  </span>

  return <div className={clsx(picker.picker, picker.scrollPicker)}>
    <div className={styles.header}>
      {(book || mode === 'catalog') && <button type="button" className={styles.iconAction} onClick={back} aria-label={t('quickMenu.chatLorebooks')}>
        <ArrowLeft size={15} aria-hidden />
      </button>}
      <span className={clsx(picker.scope, styles.title)}>{book?.name ?? (mode === 'catalog' ? t('panels:worldBookPanel.addChatBooks') : t('quickMenu.chatLorebooks'))}</span>
      {!book && mode !== 'catalog' && <button type="button" className={styles.action} onClick={() => setMode('catalog')} aria-label={t('panels:worldBookPanel.addChatBooks')}>
        <Plus size={14} aria-hidden />{t('panels:worldBookPanel.add')}
      </button>}
    </div>

    {book ? <LorebookEntryList key={book.id} bookId={book.id} /> : mode === 'catalog' ? (
      <LorebookPage load={loadCatalog} placeholder={t('panels:worldBookPanel.searchWorldBooks')} empty={t('panels:worldBookPanel.noWorldBooksAvailable')}>
        {row => {
          const attached = selectedIds.includes(row.id)
          const Icon = attached ? Check : BookOpen
          return <button key={row.id} type="button" className={clsx(picker.row, attached && picker.active)}
            aria-pressed={attached} disabled={pending.includes(row.id)} onClick={() => void toggle(row, !attached)}>
            <Icon size={16} aria-hidden /><span className={picker.name}>{row.name}{row.folder && <span className={styles.source}>{row.folder}</span>}</span>
          </button>
        }}
      </LorebookPage>
    ) : <>
      <SearchField value={query} onChange={value => { setQuery(value); setPage(1) }} placeholder={t('panels:worldBookPanel.searchWorldBooks')} clearLabel={t('common:actions.clear')} />
      <div className={picker.results}>
        {(!data || error) && <LorebookReadStatus error={error} retry={reload} />}
        {data && !error && visibleBooks.length === 0 && (
          <div role="status" className={picker.empty}>{data.length ? t('shared:searchableSelect.noResultsMessage') : t('panels:worldBookPanel.noChatActive')}</div>
        )}
        {visibleBooks.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE).map(row => <div className={styles.book} key={row.id}>
          <button type="button" className={picker.row} onClick={() => setBookId(row.id)}>
            <BookOpen size={16} aria-hidden /><span className={picker.name}>{row.name}{renderSources(row)}</span><ChevronRight className={styles.chevron} size={14} aria-hidden />
          </button>
          {selectedIds.includes(row.id) && <button type="button" className={styles.iconAction} disabled={pending.includes(row.id)}
            onClick={() => void toggle(row, false)} title={t('panels:worldBookPanel.removeFromChat')}
            aria-label={`${t('panels:worldBookPanel.removeFromChat')} – ${row.name}`}><X size={14} aria-hidden /></button>}
        </div>)}
      </div>
      <Pagination currentPage={activePage} totalPages={totalPages} onPageChange={setPage} />
    </>}

    <button type="button" className={clsx(styles.action, styles.manage)} onClick={() => onManage(book?.id ?? null)}>
      {book ? t('panels:worldBookPanel.editBook') : t('quickMenu.manageLorebooks')}
    </button>
  </div>
}
