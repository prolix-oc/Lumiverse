import { useEffect, useMemo, useState } from 'react'
import { BookOpen, Check, LoaderCircle } from 'lucide-react'
import clsx from 'clsx'
import { useTranslation } from 'react-i18next'
import { worldBooksApi } from '@/api/world-books'
import FolderSection from '@/components/shared/FolderSection'
import SearchField from '@/components/shared/SearchField'
import { useWorldBookListLiveSync } from '@/hooks/useWorldBookListLiveSync'
import { chatLorebookIds, setChatLorebookAttached } from '@/lib/chatLorebookAttachments'
import { filterBooks } from '@/lib/lorebookBookSearch'
import { useStore } from '@/store'
import type { WorldBook } from '@/types/api'
import styles from '@/components/shared/ConnectionQuickPicker.module.css'

export default function LorebookQuickPicker({ chatId }: { chatId: string }) {
  const { t } = useTranslation(['chat', 'panels', 'common', 'shared'])
  const selectedIds = useStore(state => chatLorebookIds(state.activeChatMetadata))
  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const [books, setBooks] = useState<WorldBook[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [version, setVersion] = useState(0)
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const reload = () => setVersion(n => n + 1)
  useWorldBookListLiveSync({ selectedBookId: null, setBooks, onSelectedBookDeleted: () => {}, refreshBooks: reload })
  useEffect(() => {
    const controller = new AbortController()
    setLoadState('loading')
    worldBooksApi.listAll({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setBooks(result)
      setLoadState('ready')
    }).catch(() => {
      if (!controller.signal.aborted) setLoadState('error')
    })
    return () => controller.abort()
  }, [version])

  const groups = useMemo(() => {
    const sorted = [...filterBooks(books, query)].sort((a, b) =>
      a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name))
    const folders = new Map<string, WorldBook[]>()
    for (const book of sorted) {
      const members = folders.get(book.folder)
      if (members) members.push(book)
      else folders.set(book.folder, [book])
    }
    return folders
  }, [books, query])

  async function toggle(book: WorldBook) {
    setPending(ids => new Set(ids).add(book.id))
    try {
      await setChatLorebookAttached(chatId, book, !selected.has(book.id))
    } finally {
      setPending(ids => {
        const next = new Set(ids)
        next.delete(book.id)
        return next
      })
    }
  }

  return (
    <div className={clsx(styles.picker, styles.scrollPicker)}>
      <span className={styles.scope}>{t('quickMenu.chatLorebooks')}</span>
      <SearchField value={query} onChange={value => {
        setQuery(value)
        if (value.trim()) setCollapsed(new Set())
      }} placeholder={t('panels:worldBookPanel.searchWorldBooks')} clearLabel={t('common:actions.clear')} />
      <div className={styles.results}>
        {loadState === 'loading' && <div role="status" className={styles.empty}>{t('common:actions.loading')}</div>}
        {loadState === 'error' && (
          <div className={styles.empty}>
            <div role="alert">{t('quickMenu.failedLoadLorebooks')}</div>
            <button type="button" className={styles.row} onClick={reload}>{t('common:actions.retry')}</button>
          </div>
        )}
        {loadState === 'ready' && groups.size === 0 && (
          <div role="status" className={styles.empty}>{books.length ? t('shared:searchableSelect.noResultsMessage') : t('panels:worldBookPanel.noWorldBooksAvailable')}</div>
        )}
        {loadState === 'ready' && Array.from(groups, ([folder, members]) => (
          <FolderSection key={folder} label={folder || t('shared:searchableSelect.uncategorized')} count={members.length}
            collapsed={collapsed.has(folder)} onToggle={() => setCollapsed(value => {
              const next = new Set(value)
              if (next.has(folder)) next.delete(folder)
              else next.add(folder)
              return next
            })}>
            {members.map(book => {
              const attached = selected.has(book.id)
              const busy = pending.has(book.id)
              const Icon = busy ? LoaderCircle : attached ? Check : BookOpen
              return (
                <button key={book.id} type="button" className={clsx(styles.row, attached && styles.active)}
                  aria-pressed={attached} aria-busy={busy} disabled={busy} onClick={() => void toggle(book)}>
                  <Icon size={16} aria-hidden />
                  <span className={styles.name}>{book.name}</span>
                </button>
              )
            })}
          </FolderSection>
        ))}
      </div>
    </div>
  )
}
