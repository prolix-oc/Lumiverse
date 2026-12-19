import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'motion/react'
import { MessageSquare, Search, X } from 'lucide-react'
import { useNavigate, useLocation } from 'react-router'
import clsx from 'clsx'
import { useStore } from '@/store'
import { useTranslation } from 'react-i18next'
import { buildCommands, GROUP_ORDER, type Command, type CommandScope } from '@/lib/commands'
import { commandGroupLabel, translateCommand } from '@/lib/i18n/resolveLabel'
import { extensionTabsToCommands, extensionCommandsToCommands, sanitizeHiddenDrawerTabIds } from '@/lib/drawer-tab-registry'
import { useSpindleComponentOverride } from '@/lib/spindle/use-spindle-component-override'
import { chatHistoryPath } from '@/lib/chatHistoryPath'
import { highlightTerms } from '@/lib/highlight-terms'
import { searchEverything } from '@/api/search'
import type { MessageSearchHit } from '@/api/search'
import styles from './CommandPalette.module.css'
import { filterEnabledFrontendContributions, filterEnabledCommandContributions } from '@/lib/spindle/frontend-extension-availability'

// ── Match highlight ────────────────────────────────────────────────────────────

function highlightMatch(text: string, query: string): ReactNode {
  if (!query) return text
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className={styles.match}>{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  )
}

function renderHighlight(text: string, query: string): ReactNode {
  const segments = highlightTerms(text, query)
  if (segments.every((segment) => !segment.match)) return text
  return (
    <>
      {segments.map((segment, index) =>
        segment.match
          ? <mark key={index} className={styles.match}>{segment.text}</mark>
          : <span key={index}>{segment.text}</span>,
      )}
    </>
  )
}

// ── Main component ─────────────────────────────────────────────────────────────

function CommandPaletteNative() {
  const { t, i18n } = useTranslation('commands')
  const isOpen = useStore((s) => s.commandPaletteOpen)
  const close = useStore((s) => s.closeCommandPalette)
  const userRole = useStore((s) => s.user?.role)
  const drawerTabs = useStore((s) => s.drawerTabs)
  const drawerSettings = useStore((s) => s.drawerSettings)
  const hiddenPlacements = useStore((s) => s.hiddenPlacements)
  const extensionCommands = useStore((s) => s.extensionCommands)
  const extensions = useStore((s) => s.extensions)
  const settingsTabs = useStore((s) => s.settingsTabs)
  const activeChatId = useStore((s) => s.activeChatId)
  const messageCount = useStore((s) => s.messages.length)
  const streaming = useStore((s) => s.isStreaming)
  const navigate = useNavigate()
  const location = useLocation()

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [messageHits, setMessageHits] = useState<MessageSearchHit[]>([])
  const [searchingMessages, setSearchingMessages] = useState(false)
  const isComposing = useRef(false)
  const scrollOnChange = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Reset state each time the palette opens
  useEffect(() => {
    if (isOpen) {
      setQuery('')
      setActiveIndex(0)
    }
  }, [isOpen])

  // Messages search runs beside the synchronous command filter: debounced,
  // aborted on every keystroke, and only for queries long enough to match.
  useEffect(() => {
    if (!isOpen) return
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      setMessageHits([])
      setSearchingMessages(false)
      return
    }
    const controller = new AbortController()
    setSearchingMessages(true)
    const timer = window.setTimeout(() => {
      searchEverything({ query: trimmed, kinds: ['messages'], limit: 8 }, { signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) setMessageHits(result.messages?.hits ?? []) })
        .catch(() => { if (!controller.signal.aborted) setMessageHits([]) })
        .finally(() => { if (!controller.signal.aborted) setSearchingMessages(false) })
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, isOpen])

  // Determine active scopes based on route and store state
  const activeScopes = useMemo<Set<CommandScope>>(() => {
    const scopes = new Set<CommandScope>(['global'])
    const path = location.pathname

    if (path.startsWith('/chat/')) {
      scopes.add('chat')
      if (!streaming && messageCount > 0) scopes.add('chat-idle')
    } else if (path === '/') {
      scopes.add('landing')
    } else if (path === '/characters' || /^\/characters\/[^/]+/.test(path)) {
      scopes.add('character')
    }

    return scopes
  }, [location.pathname, streaming, messageCount])

  const hiddenTabIds = useMemo(
    () => new Set(sanitizeHiddenDrawerTabIds(drawerSettings.hiddenTabIds)),
    [drawerSettings.hiddenTabIds],
  )
  const hiddenPlacementIds = useMemo(
    () => new Set(hiddenPlacements),
    [hiddenPlacements],
  )

  const { grouped, orderedFlat, flatIndexMap } = useMemo(() => {
    void settingsTabs
    const enabledDrawerTabs = filterEnabledFrontendContributions(drawerTabs, extensions)
    const enabledExtensionCommands = filterEnabledCommandContributions(extensionCommands, extensions)
    const allCommands = [...buildCommands(userRole), ...extensionTabsToCommands(enabledDrawerTabs), ...extensionCommandsToCommands(enabledExtensionCommands)]
      .map(translateCommand)

    let filtered = allCommands.filter((cmd) => {
      if (cmd.id.startsWith('panel-') && hiddenTabIds.has(cmd.id.slice('panel-'.length))) return false
      if (cmd.id.startsWith('ext-tab-')) {
        const tabId = cmd.id.slice('ext-tab-'.length)
        if (hiddenTabIds.has(tabId) || hiddenPlacementIds.has(tabId)) return false
      }

      const isVisible = activeScopes.has(cmd.scope || 'global')
      if (!isVisible) return false

      const path = location.pathname
      if (cmd.id === 'action-new-chat' && path === '/') return false
      if (cmd.id === 'action-character-browser' && path === '/characters') return false

      if (query.trim()) {
        const q = query.toLowerCase()
        return (
          cmd.label.toLowerCase().includes(q) ||
          cmd.description.toLowerCase().includes(q) ||
          cmd.keywords.some((k) => k.toLowerCase().includes(q))
        )
      }
      return true
    })

    const map = new Map<Command['group'], Command[]>()
    for (const cmd of filtered) {
      const arr = map.get(cmd.group) ?? []
      arr.push(cmd)
      map.set(cmd.group, arr)
    }

    for (const [, items] of map) {
      items.sort((a, b) => a.label.localeCompare(b.label))
    }

    const groups: { group: Command['group']; items: Command[] }[] = []
    const flat: Command[] = []
    const idxMap = new Map<string, number>()

    for (const g of GROUP_ORDER) {
      const items = map.get(g)
      if (items?.length) {
        groups.push({ group: g, items })
        for (const item of items) {
          idxMap.set(item.id, flat.length)
          flat.push(item)
        }
      }
    }

    return { grouped: groups, orderedFlat: flat, flatIndexMap: idxMap }
  }, [query, userRole, drawerTabs, extensionCommands, extensions, settingsTabs, activeScopes, location.pathname, hiddenTabIds, hiddenPlacementIds])

  // Message hits lead the list: typing a word someone said is the fastest path
  // back into a conversation, and commands stay reachable below them.
  const messageEntries = useMemo(
    () => messageHits.map((hit) => ({ id: `message-${hit.id}`, hit })),
    [messageHits],
  )
  const searchAllQuery = query.trim().length >= 2 ? query.trim() : null
  // Everything the query could match lives on the dedicated page; messages
  // themselves surface here because jumping to one is the common intent.
  const commandOffset = messageEntries.length + (searchAllQuery ? 1 : 0)
  const entries = useMemo(
    () => [
      ...messageEntries.map((entry) => ({ kind: 'message' as const, ...entry })),
      ...(searchAllQuery ? [{ kind: 'search-all' as const, id: 'search-all', query: searchAllQuery }] : []),
      ...orderedFlat.map((command) => ({ kind: 'command' as const, id: command.id, command })),
    ],
    [messageEntries, searchAllQuery, orderedFlat],
  )

  // Clamp active index when filtered list shrinks
  useEffect(() => {
    setActiveIndex((i) => (entries.length === 0 ? 0 : Math.min(i, entries.length - 1)))
  }, [entries.length])

  // Scroll active item into view on keyboard navigation only
  useEffect(() => {
    if (!scrollOnChange.current) return
    scrollOnChange.current = false
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  function executeEntry(entry: (typeof entries)[number]) {
    close()
    if (entry.kind === 'command') {
      setTimeout(() => void entry.command.run(navigate), 10)
      return
    }
    if (entry.kind === 'search-all') {
      setTimeout(() => navigate(`/search?q=${encodeURIComponent(entry.query)}`), 10)
      return
    }
    const hit = entry.hit
    const historyQuery = query.trim()
    setTimeout(() => navigate(chatHistoryPath(hit.chat_id, hit.id), { state: { historyQuery } }), 10)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (isComposing.current) return

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        scrollOnChange.current = true
        setActiveIndex((i) => Math.min(i + 1, entries.length - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        scrollOnChange.current = true
        setActiveIndex((i) => Math.max(i - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        if (entries[activeIndex]) executeEntry(entries[activeIndex])
        break
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        if (query) clearQuery()
        else close()
        break
      case 'Tab':
        e.preventDefault()
        scrollOnChange.current = true
        if (e.shiftKey) {
          setActiveIndex((i) => Math.max(i - 1, 0))
        } else {
          setActiveIndex((i) => Math.min(i + 1, entries.length - 1))
        }
        break
    }
  }

  function handleQueryChange(e: React.ChangeEvent<HTMLInputElement>) {
    setQuery(e.target.value)
    setActiveIndex(0)
  }

  function clearQuery() {
    setQuery('')
    setActiveIndex(0)
    inputRef.current?.focus()
  }

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className={styles.overlay}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={close}
        >
          <motion.div
            className={styles.palette}
            role="dialog"
            aria-modal="true"
            aria-label={t('palette.aria')}
            initial={{ opacity: 0, scale: 0.96, y: -10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -10 }}
            transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* ── Input ── */}
            <div className={styles.inputRow}>
              <Search size={16} className={styles.searchIcon} strokeWidth={1.75} />
              <input
                ref={inputRef}
                autoFocus
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={entries.length > 0}
                aria-activedescendant={entries[activeIndex] ? `cmd-${entries[activeIndex].id}` : undefined}
                className={styles.input}
                placeholder={t('palette.search')}
                value={query}
                onChange={handleQueryChange}
                onKeyDown={handleKeyDown}
                onCompositionStart={() => { isComposing.current = true }}
                onCompositionEnd={() => { isComposing.current = false }}
              />
              {query && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  onClick={clearQuery}
                  tabIndex={-1}
                  aria-label={t('palette.clear')}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className={styles.divider} />

            {/* ── Results ── */}
            <div
              ref={listRef}
              className={styles.results}
              role="listbox"
              aria-label={t('palette.listAria')}
            >
              {entries.length === 0 ? (
                <div className={styles.empty}>
                  {t('palette.noResults', { query })}
                </div>
              ) : (
                <>
                {(messageEntries.length > 0 || searchAllQuery) && (
                  <div className={styles.group} role="group" aria-label={t('palette.messages')}>
                    <div className={styles.groupLabel}>
                      {t('palette.messages')}
                      {searchingMessages && <span className={styles.groupMeta}>{'…'}</span>}
                    </div>
                    {messageEntries.map((entry, idx) => {
                      const isActive = idx === activeIndex
                      return (
                        <button
                          key={entry.id}
                          id={`cmd-${entry.id}`}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          data-idx={idx}
                          className={clsx(styles.item, isActive && styles.itemActive)}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => executeEntry(entries[idx])}
                          tabIndex={-1}
                        >
                          <span className={styles.itemIcon}>
                            <MessageSquare size={15} strokeWidth={1.75} />
                          </span>
                          <span className={styles.itemBody}>
                            <span className={styles.itemLabel}>
                              {entry.hit.chat_name || entry.hit.character_name || entry.hit.id}
                            </span>
                            <span className={styles.itemDesc}>
                              {entry.hit.name ? `${entry.hit.name}: ` : ''}
                              {renderHighlight(entry.hit.excerpt, query)}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                    {searchAllQuery && (
                      <button
                        id="cmd-search-all"
                        type="button"
                        role="option"
                        aria-selected={messageEntries.length === activeIndex}
                        data-idx={messageEntries.length}
                        className={clsx(styles.item, messageEntries.length === activeIndex && styles.itemActive)}
                        onMouseEnter={() => setActiveIndex(messageEntries.length)}
                        onClick={() => executeEntry(entries[messageEntries.length])}
                        tabIndex={-1}
                      >
                        <span className={styles.itemIcon}>
                          <Search size={15} strokeWidth={1.75} />
                        </span>
                        <span className={styles.itemBody}>
                          <span className={styles.itemLabel}>
                            {t('palette.allResults', { query: searchAllQuery })}
                          </span>
                        </span>
                      </button>
                    )}
                  </div>
                )}
                {grouped.map(({ group, items }) => {
                  return (
                    <div key={group} className={styles.group} role="group" aria-label={commandGroupLabel(group)}>
                      <div className={styles.groupLabel}>{commandGroupLabel(group)}</div>
                      {items.map((cmd) => {
                        const idx = commandOffset + (flatIndexMap.get(cmd.id) ?? 0)
                        const isActive = idx === activeIndex
                        const Icon = cmd.icon
                        return (
                          <button
                            key={cmd.id}
                            id={`cmd-${cmd.id}`}
                            type="button"
                            role="option"
                            aria-selected={isActive}
                            data-idx={idx}
                            className={clsx(styles.item, isActive && styles.itemActive)}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => executeEntry(entries[idx])}
                            tabIndex={-1}
                          >
                            <span className={styles.itemIcon}>
                              <Icon size={15} strokeWidth={1.75} />
                            </span>
                            <span className={styles.itemBody}>
                              <span className={styles.itemLabel}>
                                {highlightMatch(cmd.label, query)}
                              </span>
                              <span className={styles.itemDesc}>
                                {highlightMatch(cmd.description, query)}
                              </span>
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
                </>
              )}
            </div>

            {/* ── Footer ── */}
            <div className={styles.footer}>
              <span data-spindle-mount="command_palette_actions" data-spindle-scope="command-palette:actions" style={{ display: 'contents' }} />
              <span className={styles.footerHint}>
                <kbd className={styles.kbd}>↑</kbd>
                <kbd className={styles.kbd}>↓</kbd>
                navigate
              </span>
              <span className={styles.footerHint}>
                <kbd className={styles.kbd}>↵</kbd>
                select
              </span>
              <span className={styles.footerHint}>
                <kbd className={styles.kbd}>Esc</kbd>
                close
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}

export default function CommandPalette() {
  return useSpindleComponentOverride('CommandPalette', CommandPaletteNative, {})
}
