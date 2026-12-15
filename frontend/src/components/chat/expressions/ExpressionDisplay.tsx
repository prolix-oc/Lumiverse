import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Ellipsis, Minus, X } from 'lucide-react'
import { chatsApi } from '@/api/chats'
import { useStore } from '@/store'
import { wsClient } from '@/ws/client'
import { EventType } from '@/types/ws-events'
import { expressionsApi } from '@/api/expressions'
import { resolveExpression } from '@/lib/expressionResolution'
import { hasDisplayableExpressions } from '@/lib/chatExpressionAvailability'
import { EXPRESSION_DOCK_SIZES, EXPRESSION_SIZE_PRESETS, MIN_EXPRESSION_DOCK_PERCENT } from '@/types/expressions'
import type { ExpressionConfig, ExpressionDisplaySize, ExpressionGroups } from '@/types/expressions'
import ContextMenu, { type ContextMenuPos, type ContextMenuEntry } from '@/components/shared/ContextMenu'
import { useLongPress } from '@/hooks/useLongPress'
import { toast } from '@/lib/toast'
import { layoutViewportSize, toLayoutDelta, toLayoutPx } from '@/lib/uiScale'
import ExpressionDock from './ExpressionDock'
import styles from './ExpressionDisplay.module.css'

type ExpressionMenuView =
  | { kind: 'display' }
  | { kind: 'dock-size' }
  | { kind: 'single-picker' }
  | { kind: 'group-character-picker' }
  | { kind: 'group-expression-picker'; characterId: string }
  | { kind: 'multi-character-picker' }
  | { kind: 'multi-character-expression-picker'; groupName: string }

interface ExpressionDisplayProps {
  isMobile?: boolean
  onSideDockChange?: (side: 'left' | 'right' | null) => void
}

const EXPRESSION_IMAGE_URL_LIMIT = 64

/** Drop the oldest entries from a Set while preserving currently visible URLs. */
function trimUrlSet(set: Set<string>, limit: number, protectedUrls: ReadonlySet<string>): string[] {
  const removed: string[] = []
  if (set.size <= limit) return removed
  for (const url of set) {
    if (protectedUrls.has(url)) continue
    set.delete(url)
    removed.push(url)
    if (set.size <= limit) break
  }
  return removed
}

export default function ExpressionDisplay({ isMobile = false, onSideDockChange }: ExpressionDisplayProps) {
  const { t } = useTranslation('chat')
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const characters = useStore((s) => s.characters)
  const activeChatId = useStore((s) => s.activeChatId)
  const activeChatMetadata = useStore((s) => s.activeChatMetadata)
  const savedExpression = activeChatMetadata?.active_expression
  const currentExpression = useStore((s) => s.currentExpression)
  const currentExpressionImageId = useStore((s) => s.currentExpressionImageId)
  const expressionCharacterId = useStore((s) => s.expressionCharacterId)
  const display = useStore((s) => s.expressionDisplay)
  const placementKey = isMobile ? 'mobilePlacement' : 'placement'
  const dockBackgroundKey = isMobile ? 'mobileDockBackground' : 'dockBackground'
  const isDocked = display[placementKey] === 'dock'
  const dockBackground = display[dockBackgroundKey] ?? isMobile
  const dockSide = display.dockSide === 'left' ? 'left' : 'right'
  const dockEdge = isMobile ? 'top' : dockSide
  const setExpressionDisplay = useStore((s) => s.setExpressionDisplay)
  const dockSizeKey = isMobile ? 'dockHeightPercent' : 'dockWidthPercent'
  const dockPresets = EXPRESSION_DOCK_SIZES[dockSizeKey]
  const savedDockSize = display[dockSizeKey]
  const dockSize = Number.isFinite(savedDockSize)
    ? Math.min(dockPresets.full, Math.max(MIN_EXPRESSION_DOCK_PERCENT, Math.round(savedDockSize)))
    : dockPresets.compact
  const setDockSize = useCallback((percent: number) => {
    setExpressionDisplay({ [dockSizeKey]: percent })
  }, [dockSizeKey, setExpressionDisplay])
  const toggleMinimized = useStore((s) => s.toggleExpressionMinimized)
  const setActiveExpression = useStore((s) => s.setActiveExpression)
  const setGroupExpression = useStore((s) => s.setGroupExpression)
  const setMultiCharacterExpressions = useStore((s) => s.setMultiCharacterExpressions)
  const setActiveChatMetadata = useStore((s) => s.setActiveChatMetadata)

  // Group chat state
  const isGroupChat = useStore((s) => s.isGroupChat)
  const groupCharacterIds = useStore((s) => s.groupCharacterIds)
  const mutedCharacterIds = useStore((s) => s.mutedCharacterIds)
  const activeGroupCharacterId = useStore((s) => s.activeGroupCharacterId)
  const groupExpressions = useStore((s) => s.groupExpressions)
  const multiCharacterExpressions = useStore((s) => s.multiCharacterExpressions)
  const respondingCharacterId = useStore((s) => s.respondingCharacterId)
  const isStreaming = useStore((s) => s.isStreaming)

  const character = useMemo(
    () => characters.find((c) => c.id === (expressionCharacterId || activeCharacterId)),
    [characters, expressionCharacterId, activeCharacterId]
  )

  // Fetch expression config directly from API (store character data may be stale)
  const [exprConfig, setExprConfig] = useState<ExpressionConfig | null>(null)
  const [loadedConfigCharId, setLoadedConfigCharId] = useState<string | null>(null)
  const [multiCharacterGroups, setMultiCharacterGroups] = useState<ExpressionGroups>({})
  const [configVersion, setConfigVersion] = useState(0)
  const resolvedCharId = expressionCharacterId || activeCharacterId

  // Refetch when character is edited (e.g. expressions saved in editor)
  useEffect(() => {
    setLoadedConfigCharId(null)
    if (!resolvedCharId) return
    const unsub = wsClient.on(EventType.CHARACTER_EDITED, (payload: { id: string }) => {
      if (payload.id === resolvedCharId) {
        setConfigVersion((v) => v + 1)
      }
    })
    return unsub
  }, [resolvedCharId])

  useEffect(() => {
    if (!resolvedCharId) {
      setExprConfig(null)
      setMultiCharacterGroups({})
      return
    }
    let cancelled = false
    Promise.all([
      expressionsApi.get(resolvedCharId).catch(() => null),
      expressionsApi.getGroups(resolvedCharId).catch(() => ({} as ExpressionGroups)),
    ]).then(([config, groups]) => {
      if (cancelled) return
      setLoadedConfigCharId(resolvedCharId)
      setExprConfig(config)
      setMultiCharacterGroups(groups)
    })
    return () => { cancelled = true }
  }, [resolvedCharId, configVersion])

  // Track the last resolved character+config pair to avoid loops
  const lastResolvedKey = useRef<string>('')

  // Clear expression when the active character changes (e.g. switching chats)
  useEffect(() => {
    if (activeCharacterId && expressionCharacterId && activeCharacterId !== expressionCharacterId) {
      setActiveExpression(null, null, null)
      lastResolvedKey.current = ''
    }
  }, [activeCharacterId, expressionCharacterId, setActiveExpression])

  const hasExpressions = hasDisplayableExpressions(exprConfig)

  // Resolve default expression when config loads or character/chat changes
  useEffect(() => {
    if (!activeChatId || activeChatMetadata === null || !hasExpressions || !exprConfig || !resolvedCharId || loadedConfigCharId !== resolvedCharId) return

    const configKey = `${activeChatId}:${resolvedCharId}:${savedExpression ?? ''}:${exprConfig.defaultExpression}:${Object.keys(exprConfig.mappings).join(',')}`
    // Preserve live detection and manual choices that arrived during loading.
    const { currentExpression: existing, expressionCharacterId: existingCharId } = useStore.getState()
    if (existing && existingCharId === resolvedCharId) {
      lastResolvedKey.current = configKey
      return
    }

    if (lastResolvedKey.current === configKey) return
    lastResolvedKey.current = configKey

    const fallback = resolveExpression(exprConfig,
      typeof savedExpression === 'string' && exprConfig.mappings[savedExpression]
        ? { label: savedExpression, imageId: exprConfig.mappings[savedExpression] } : null)
    if (fallback) {
      setActiveExpression(fallback.label, fallback.imageId, resolvedCharId)
    }
  }, [activeChatId, activeChatMetadata, hasExpressions, exprConfig, resolvedCharId, loadedConfigCharId, setActiveExpression, savedExpression])

  // ── Group expression config fetching ──
  const [groupConfigs, setGroupConfigs] = useState<Map<string, ExpressionConfig>>(new Map())
  const [hoveredCharId, setHoveredCharId] = useState<string | null>(null)

  // Refetch group configs when any group character is edited
  const [groupConfigVersion, setGroupConfigVersion] = useState(0)
  useEffect(() => {
    if (!isGroupChat || groupCharacterIds.length === 0) return
    const unsub = wsClient.on(EventType.CHARACTER_EDITED, (payload: { id: string }) => {
      if (groupCharacterIds.includes(payload.id)) {
        setGroupConfigVersion((v) => v + 1)
      }
    })
    return unsub
  }, [isGroupChat, groupCharacterIds])

  useEffect(() => {
    if (!isGroupChat || groupCharacterIds.length === 0) {
      setGroupConfigs(new Map())
      return
    }
    let cancelled = false
    Promise.all(
      groupCharacterIds.map(async (id) => {
        try {
          const config = await expressionsApi.get(id)
          if (hasDisplayableExpressions(config)) {
            return [id, config] as const
          }
        } catch { /* character may not have expressions */ }
        return null
      })
    ).then((results) => {
      if (cancelled) return
      const map = new Map<string, ExpressionConfig>()
      for (const r of results) {
        if (r) map.set(r[0], r[1])
      }
      setGroupConfigs(map)
    })
    return () => { cancelled = true }
  }, [isGroupChat, groupCharacterIds, groupConfigVersion])

  // Derived group values
  const groupExpressionCharIds = useMemo(() => {
    if (!isGroupChat) return []
    // Hide muted characters from the display — except one that's currently the
    // active speaker (e.g. force-summoned via @mention), so their reaction
    // still shows for that turn. The stored expression is kept either way, so
    // un-muting restores it immediately.
    return groupCharacterIds.filter(
      (id) =>
        groupConfigs.has(id) &&
        (!mutedCharacterIds.includes(id) || id === activeGroupCharacterId)
    )
  }, [isGroupChat, groupCharacterIds, groupConfigs, mutedCharacterIds, activeGroupCharacterId])

  const isGroupExpressionMode = isGroupChat && groupExpressionCharIds.length > 0

  // A multi-character card is one character record with named expression
  // groups. Only groups selected for the latest response are displayed; this
  // is separate from a group chat, whose keys are character IDs.
  const activeMultiCharacterGroups = useMemo(() => {
    if (isGroupChat) return []
    return Object.keys(multiCharacterExpressions).filter((groupName) => {
      const selected = multiCharacterExpressions[groupName]
      return !!selected?.imageId && !!multiCharacterGroups[groupName]?.[selected.label]
    })
  }, [isGroupChat, multiCharacterExpressions, multiCharacterGroups])

  const isMultiCharacterCardMode = activeMultiCharacterGroups.length > 0
  const isStackedExpressionMode = isGroupExpressionMode || isMultiCharacterCardMode
  const stackedExpressionKeys = isGroupExpressionMode
    ? groupExpressionCharIds
    : activeMultiCharacterGroups

  const getGroupCharImageUrl = useCallback((charId: string): string | null => {
    const expression = resolveExpression(groupConfigs.get(charId), groupExpressions[charId])
    return expression ? expressionsApi.imageUrl(expression.imageId) : null
  }, [groupExpressions, groupConfigs])

  const getGroupCharLabel = useCallback((charId: string): string | null => {
    return groupExpressions[charId]?.label
      || groupConfigs.get(charId)?.defaultExpression
      || null
  }, [groupExpressions, groupConfigs])

  const getStackedImageUrl = useCallback((key: string): string | null => {
    if (isGroupExpressionMode) return getGroupCharImageUrl(key)
    const expression = multiCharacterExpressions[key]
    return expression?.imageId ? expressionsApi.imageUrl(expression.imageId) : null
  }, [getGroupCharImageUrl, isGroupExpressionMode, multiCharacterExpressions])

  const getStackedLabel = useCallback((key: string): string | null => {
    if (isGroupExpressionMode) return getGroupCharLabel(key)
    return multiCharacterExpressions[key]?.label ?? null
  }, [getGroupCharLabel, isGroupExpressionMode, multiCharacterExpressions])

  const getStackedName = useCallback((key: string): string => {
    if (isGroupExpressionMode) {
      return characters.find((candidate) => candidate.id === key)?.name || '?'
    }
    return key === '_default' ? (character?.name || '?') : key
  }, [character?.name, characters, isGroupExpressionMode])

  // ── Sizing ──
  const [pos, setPos] = useState({ x: display.x, y: display.y })
  const [contextMenu, setContextMenu] = useState<(ContextMenuPos & { fromButton?: boolean }) | null>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const menuOpenedFromButton = contextMenu?.fromButton === true
  const [menuView, setMenuView] = useState<ExpressionMenuView>({ kind: 'display' })
  const [menuTargetCharId, setMenuTargetCharId] = useState<string | null>(null)
  const dragging = useRef(false)
  const resizing = useRef(false)
  const offset = useRef({ x: 0, y: 0 })
  const resizeStart = useRef({ x: 0, y: 0, w: 0, h: 0 })
  const [customSize, setCustomSize] = useState({ width: display.customWidth, height: display.customHeight })
  const isDragging = useRef(false)

  // Sync custom size from persisted settings (e.g. after loadSettings restores saved values)
  useEffect(() => {
    setCustomSize({ width: display.customWidth, height: display.customHeight })
  }, [display.customWidth, display.customHeight])

  // Base per-character slot size
  const size = useMemo(() => {
    if (display.sizePreset === 'custom') return { width: customSize.width, height: customSize.height }
    return EXPRESSION_SIZE_PRESETS[display.sizePreset as Exclude<ExpressionDisplaySize, 'custom'>] || EXPRESSION_SIZE_PRESETS.medium
  }, [display.sizePreset, customSize])

  // Effective container size (wider when several sprites are visible)
  const containerSize = useMemo(() => {
    if (!isStackedExpressionMode || stackedExpressionKeys.length <= 1) return size
    const n = stackedExpressionKeys.length
    // Overlap increases with more characters to keep total width reasonable
    const slotAdvance = size.width * Math.max(0.45, 0.75 - 0.1 * Math.max(0, n - 2))
    const totalWidth = Math.round(size.width + (n - 1) * slotAdvance)
    return { width: totalWidth, height: size.height }
  }, [isStackedExpressionMode, stackedExpressionKeys.length, size])

  const clampPos = useCallback(
    (x: number, y: number) => {
      const { width, height } = layoutViewportSize()
      const pad = 12
      const w = display.minimized ? 40 : containerSize.width
      const h = display.minimized ? 40 : containerSize.height + (display.frameless ? 0 : 28)
      return {
        x: Math.max(pad, Math.min(x, width - w - pad)),
        y: Math.max(pad, Math.min(y, height - h - pad)),
      }
    },
    [containerSize.width, containerSize.height, display.minimized, display.frameless]
  )

  // Clamp saved and default coordinates whenever the display or viewport changes.
  useEffect(() => {
    const { width, height } = layoutViewportSize()
    const x = display.x < 0 || display.y < 0 ? width - containerSize.width - 24 : display.x
    const y = display.x < 0 || display.y < 0 ? height - containerSize.height - 100 : display.y
    setPos(clampPos(x, y))
  }, [display.x, display.y, containerSize.width, containerSize.height, clampPos])

  useEffect(() => {
    const onResize = () => setPos((prev) => clampPos(prev.x, prev.y))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [clampPos])

  const currentImageUrl = currentExpressionImageId
    ? expressionsApi.imageUrl(currentExpressionImageId)
    : null

  // Preload images and track readiness so we never show a partially-scanned image.
  // Both sets are bounded LRU-style lists so a long-lived display that cycles
  // through many expressions does not retain every URL it has ever shown.
  const [readyUrls, setReadyUrls] = useState<Set<string>>(() => new Set())
  const readyUrlsRef = useRef<Set<string>>(new Set())
  const preloadedRef = useRef<Set<string>>(new Set())
  const activeImageUrlsRef = useRef<Set<string>>(new Set())

  const preloadImage = useCallback((url: string) => {
    if (!url || preloadedRef.current.has(url)) return
    preloadedRef.current.add(url)
    const evictedPreloaded = trimUrlSet(preloadedRef.current, EXPRESSION_IMAGE_URL_LIMIT, activeImageUrlsRef.current)
    if (evictedPreloaded.length > 0) {
      const nextReady = new Set(readyUrlsRef.current)
      let changed = false
      for (const evicted of evictedPreloaded) {
        if (nextReady.delete(evicted)) changed = true
      }
      if (changed) {
        readyUrlsRef.current = nextReady
        setReadyUrls(nextReady)
      }
    }
    const img = new Image()
    img.onload = () => {
      if (!preloadedRef.current.has(url) || readyUrlsRef.current.has(url)) return
      const next = new Set(readyUrlsRef.current)
      next.add(url)
      const evictedReady = trimUrlSet(next, EXPRESSION_IMAGE_URL_LIMIT, activeImageUrlsRef.current)
      for (const evicted of evictedReady) preloadedRef.current.delete(evicted)
      readyUrlsRef.current = next
      setReadyUrls(next)
    }
    img.src = url
  }, [])

  useEffect(() => {
    const activeUrls = new Set<string>()
    if (currentImageUrl) activeUrls.add(currentImageUrl)
    if (isStackedExpressionMode) {
      for (const key of stackedExpressionKeys) {
        const url = getStackedImageUrl(key)
        if (url) activeUrls.add(url)
      }
    }
    activeImageUrlsRef.current = activeUrls
    for (const url of activeUrls) preloadImage(url)
  }, [currentImageUrl, isStackedExpressionMode, stackedExpressionKeys, multiCharacterExpressions, groupExpressions, groupConfigs, preloadImage, getStackedImageUrl])

  const dragStartPos = useRef({ x: 0, y: 0 })
  const DRAG_THRESHOLD = 5

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return
    // Don't initiate drag from interactive elements (buttons)
    const target = e.target as HTMLElement
    if (target.closest('button')) return
    isDragging.current = false
    dragging.current = true
    dragStartPos.current = { x: e.clientX, y: e.clientY }
    offset.current = { x: toLayoutPx(e.clientX) - pos.x, y: toLayoutPx(e.clientY) - pos.y }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    e.preventDefault()
  }, [pos])

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return
    // Only start dragging after exceeding threshold (prevents tap jitter on touch)
    if (!isDragging.current) {
      const dx = Math.abs(e.clientX - dragStartPos.current.x)
      const dy = Math.abs(e.clientY - dragStartPos.current.y)
      if (dx < DRAG_THRESHOLD && dy < DRAG_THRESHOLD) return
      isDragging.current = true
    }
    setPos(clampPos(toLayoutPx(e.clientX) - offset.current.x, toLayoutPx(e.clientY) - offset.current.y))
  }, [clampPos])

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return
    dragging.current = false
    if (isDragging.current) {
      // Prevent the touch release from triggering interactions on elements below
      e.preventDefault()
      e.stopPropagation()
      requestAnimationFrame(() => {
        setPos((prev) => {
          setExpressionDisplay({ x: prev.x, y: prev.y })
          return prev
        })
      })
    }
    isDragging.current = false
  }, [setExpressionDisplay])

  const handleResizeDown = useCallback((e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    resizing.current = true
    resizeStart.current = { x: e.clientX, y: e.clientY, w: size.width, h: size.height }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }, [size])

  const handleResizeMove = useCallback((e: React.PointerEvent) => {
    if (!resizing.current) return
    const delta = toLayoutDelta(e.clientX - resizeStart.current.x, e.clientY - resizeStart.current.y)
    // Maintain 3:4 aspect ratio
    const newWidth = Math.max(120, Math.min(600, resizeStart.current.w + Math.max(delta.x, delta.y)))
    const newHeight = Math.round(newWidth * (4 / 3))
    setCustomSize({ width: newWidth, height: Math.max(150, Math.min(750, newHeight)) })
  }, [])

  const handleResizeUp = useCallback((e: React.PointerEvent) => {
    if (!resizing.current) return
    resizing.current = false
    e.preventDefault()
    e.stopPropagation()
    setExpressionDisplay({ sizePreset: 'custom', customWidth: customSize.width, customHeight: customSize.height })
  }, [customSize, setExpressionDisplay])

  const closeContextMenu = useCallback(() => {
    setContextMenu(null)
    setMenuView({ kind: 'display' })
    setMenuTargetCharId(null)
    if (menuOpenedFromButton) {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) menuButtonRef.current?.focus()
      })
    }
  }, [menuOpenedFromButton])

  const openContextMenu = useCallback((position: ContextMenuPos & { fromButton?: boolean }, targetCharId: string | null = null) => {
    setMenuTargetCharId(targetCharId)
    setMenuView({ kind: 'display' })
    setContextMenu(position)
  }, [])

  const openMenuFromButton = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    openContextMenu({ x: rect.left, y: rect.bottom, fromButton: true })
  }

  const longPress = useLongPress({
    onLongPress: (pos) => openContextMenu(pos),
  })

  const handleContextMenu = longPress.onContextMenu

  const handleGroupSlotContextMenu = useCallback((e: React.MouseEvent, charId: string) => {
    e.preventDefault()
    e.stopPropagation()
    openContextMenu({ x: e.clientX, y: e.clientY }, charId)
  }, [openContextMenu])

  const selectSize = useCallback(
    (preset: ExpressionDisplaySize) => {
      setExpressionDisplay({ sizePreset: preset })
      closeContextMenu()
    },
    [closeContextMenu, setExpressionDisplay]
  )

  // ── Group expression layout calculations (must be before early returns) ──
  const groupSlotOverlap = useMemo(() => {
    if (!isStackedExpressionMode || stackedExpressionKeys.length <= 1) return 0
    const n = stackedExpressionKeys.length
    return size.width * (1 - Math.max(0.45, 0.75 - 0.1 * Math.max(0, n - 2)))
  }, [isStackedExpressionMode, stackedExpressionKeys.length, size.width])

  const directGroupMenuCharId = useMemo(() => {
    if (menuTargetCharId && groupConfigs.has(menuTargetCharId)) return menuTargetCharId
    if (groupExpressionCharIds.length === 1) return groupExpressionCharIds[0]
    return null
  }, [groupConfigs, groupExpressionCharIds, menuTargetCharId])

  const directMultiCharacterGroup = useMemo(() => {
    if (menuTargetCharId && multiCharacterGroups[menuTargetCharId]) return menuTargetCharId
    if (activeMultiCharacterGroups.length === 1) return activeMultiCharacterGroups[0]
    return null
  }, [activeMultiCharacterGroups, menuTargetCharId, multiCharacterGroups])

  const selectSingleExpression = useCallback(async (label: string, imageId: string) => {
    if (!resolvedCharId) return
    setActiveExpression(label, imageId, resolvedCharId)
    closeContextMenu()
    if (!activeChatId) return
    try {
      const updated = await chatsApi.patchMetadata(activeChatId, { active_expression: label })
      setActiveChatMetadata(updated.metadata ?? null)
    } catch {
      toast.error(t('expressionDisplay.failedSaveSelection'))
    }
  }, [activeChatId, closeContextMenu, resolvedCharId, setActiveChatMetadata, setActiveExpression, t])

  const selectGroupExpression = useCallback(async (characterId: string, label: string, imageId: string) => {
    const nextGroupExpressions = {
      ...useStore.getState().groupExpressions,
      [characterId]: { label, imageId },
    }
    setGroupExpression(characterId, label, imageId)
    closeContextMenu()
    if (!activeChatId) return
    try {
      const updated = await chatsApi.patchMetadata(activeChatId, { group_expressions: nextGroupExpressions })
      setActiveChatMetadata(updated.metadata ?? null)
    } catch {
      toast.error(t('expressionDisplay.failedSaveSelection'))
    }
  }, [activeChatId, closeContextMenu, setActiveChatMetadata, setGroupExpression, t])

  const selectMultiCharacterExpression = useCallback(async (groupName: string, label: string, imageId: string) => {
    const nextExpressions = {
      ...useStore.getState().multiCharacterExpressions,
      [groupName]: { label, imageId },
    }
    setMultiCharacterExpressions(nextExpressions)
    closeContextMenu()
    if (!activeChatId) return
    try {
      const updated = await chatsApi.patchMetadata(activeChatId, {
        multi_character_expressions: nextExpressions,
      })
      setActiveChatMetadata(updated.metadata ?? null)
    } catch {
      toast.error(t('expressionDisplay.failedSaveSelection'))
    }
  }, [activeChatId, closeContextMenu, setActiveChatMetadata, setMultiCharacterExpressions, t])

  const contextMenuItems: ContextMenuEntry[] = useMemo(() => {
    const backToDisplayItem: ContextMenuEntry = {
      key: 'back-display',
      label: t('expressionDisplay.backToDisplayMenu'),
      onClick: () => setMenuView({ kind: 'display' }),
    }

    if (menuView.kind === 'dock-size' && isDocked) {
      return [
        backToDisplayItem,
        { key: 'dock-size-divider', type: 'divider' },
        ...(['compact', 'medium', 'full'] as const).map((preset) => ({
          key: 'dock-size-' + preset,
          label: t('expressionDisplay.dockSizePresets.' + preset),
          active: dockSize === dockPresets[preset],
          onClick: () => {
            setDockSize(dockPresets[preset])
            closeContextMenu()
          },
        })),
      ]
    }

    if (menuView.kind === 'single-picker') {
      if (!exprConfig || !resolvedCharId) return [backToDisplayItem]
      return [
        backToDisplayItem,
        { key: 'single-divider', type: 'divider' as const },
        ...Object.entries(exprConfig.mappings).map(([label, imageId]) => ({
          key: `single-expression-${label}`,
          label,
          active: expressionCharacterId === resolvedCharId && currentExpression === label,
          onClick: () => { void selectSingleExpression(label, imageId) },
        })),
      ]
    }

    if (menuView.kind === 'group-character-picker') {
      return [
        backToDisplayItem,
        { key: 'group-character-divider', type: 'divider' as const },
        ...groupExpressionCharIds.map((charId) => ({
          key: `group-character-${charId}`,
          label: characters.find((c) => c.id === charId)?.name || t('characterFallback'),
          onClick: () => setMenuView({ kind: 'group-expression-picker', characterId: charId }),
        })),
      ]
    }

    if (menuView.kind === 'group-expression-picker') {
      const config = groupConfigs.get(menuView.characterId)
      const backItem: ContextMenuEntry = directGroupMenuCharId
        ? backToDisplayItem
        : {
            key: 'back-character-picker',
            label: t('expressionDisplay.backToCharacterMenu'),
            onClick: () => setMenuView({ kind: 'group-character-picker' }),
          }

      if (!config) return [backItem]

      return [
        backItem,
        { key: 'group-expression-divider', type: 'divider' as const },
        ...Object.entries(config.mappings).map(([label, imageId]) => ({
          key: `group-expression-${menuView.characterId}-${label}`,
          label,
          active: getGroupCharLabel(menuView.characterId) === label,
          onClick: () => { void selectGroupExpression(menuView.characterId, label, imageId) },
        })),
      ]
    }

    if (menuView.kind === 'multi-character-picker') {
      return [
        backToDisplayItem,
        { key: 'multi-character-divider', type: 'divider' as const },
        ...activeMultiCharacterGroups.map((groupName) => ({
          key: `multi-character-${groupName}`,
          label: getStackedName(groupName),
          onClick: () => setMenuView({ kind: 'multi-character-expression-picker', groupName }),
        })),
      ]
    }

    if (menuView.kind === 'multi-character-expression-picker') {
      const mappings = multiCharacterGroups[menuView.groupName]
      const backItem: ContextMenuEntry = directMultiCharacterGroup
        ? backToDisplayItem
        : {
            key: 'back-multi-character-picker',
            label: t('expressionDisplay.backToCharacterMenu'),
            onClick: () => setMenuView({ kind: 'multi-character-picker' }),
          }
      if (!mappings) return [backItem]
      return [
        backItem,
        { key: 'multi-character-expression-divider', type: 'divider' as const },
        ...Object.entries(mappings).map(([label, imageId]) => ({
          key: `multi-character-expression-${menuView.groupName}-${label}`,
          label,
          active: multiCharacterExpressions[menuView.groupName]?.label === label,
          onClick: () => { void selectMultiCharacterExpression(menuView.groupName, label, imageId) },
        })),
      ]
    }

    const items: ContextMenuEntry[] = []

    if (isMultiCharacterCardMode) {
      if (directMultiCharacterGroup) {
        items.push({
          key: 'manual-multi-character-expression',
          label: t('expressionDisplay.switchExpressionFor', {
            name: getStackedName(directMultiCharacterGroup),
          }),
          onClick: () => setMenuView({
            kind: 'multi-character-expression-picker',
            groupName: directMultiCharacterGroup,
          }),
        })
      } else {
        items.push({
          key: 'manual-multi-character',
          label: t('expressionDisplay.chooseCharacter'),
          onClick: () => setMenuView({ kind: 'multi-character-picker' }),
        })
      }
      items.push({ key: 'manual-divider', type: 'divider' as const })
    } else if (isGroupExpressionMode) {
      if (directGroupMenuCharId) {
        items.push({
          key: 'manual-group-expression',
          label: t('expressionDisplay.switchExpressionFor', {
            name: characters.find((c) => c.id === directGroupMenuCharId)?.name || t('characterFallback'),
          }),
          onClick: () => setMenuView({ kind: 'group-expression-picker', characterId: directGroupMenuCharId }),
        })
      } else {
        items.push({
          key: 'manual-group-character',
          label: t('expressionDisplay.chooseCharacter'),
          onClick: () => setMenuView({ kind: 'group-character-picker' }),
        })
      }
      items.push({ key: 'manual-divider', type: 'divider' as const })
    } else if (hasExpressions && exprConfig && resolvedCharId) {
      items.push({
        key: 'manual-single-expression',
        label: t('expressionDisplay.switchExpression'),
        onClick: () => setMenuView({ kind: 'single-picker' }),
      })
      items.push({ key: 'manual-divider', type: 'divider' as const })
    }

    items.push({
      key: 'placement',
      label: isDocked ? t('expressionDisplay.float') : t('expressionDisplay.dock'),
      onClick: () => {
        const placement = isDocked ? 'floating' : 'dock'
        setExpressionDisplay(isMobile ? { mobilePlacement: placement } : { placement, minimized: false })
        closeContextMenu()
      },
    })

    if (isDocked) {
      if (!isMobile) items.push({
        key: 'dock-side',
        label: dockSide === 'right' ? t('expressionDisplay.moveDockLeft') : t('expressionDisplay.moveDockRight'),
        onClick: () => {
          setExpressionDisplay({ dockSide: dockSide === 'right' ? 'left' : 'right' })
          closeContextMenu()
        },
      })
      items.push({
        key: 'dock-size',
        label: t('expressionDisplay.dockSize'),
        onClick: () => setMenuView({ kind: 'dock-size' }),
      }, {
        key: 'dock-background',
        label: dockBackground ? t('expressionDisplay.hideDockBackground') : t('expressionDisplay.showDockBackground'),
        onClick: () => {
          setExpressionDisplay({ [dockBackgroundKey]: !dockBackground })
          closeContextMenu()
        },
      })
    } else {
      items.push(...(['small', 'medium', 'large'] as const).map((preset) => ({
        key: `size-${preset}`,
        label: t(`expressionDisplay.size${preset.charAt(0).toUpperCase()}${preset.slice(1)}` as 'expressionDisplay.sizeSmall'),
        active: display.sizePreset === preset,
        onClick: () => selectSize(preset),
      })))
    }

    items.push(
      { key: 'div-1', type: 'divider' as const },
      {
        key: 'opacity',
        type: 'custom' as const,
        content: (
          <div className={styles.opacityRow}>
            <span>{t('expressionDisplay.opacity')}</span>
            <input
              type="range"
              aria-label={t('expressionDisplay.opacity')}
              className={styles.opacitySlider}
              min={0.1}
              max={1}
              step={0.05}
              value={display.opacity}
              onChange={(e) => setExpressionDisplay({ opacity: parseFloat(e.target.value) })}
            />
          </div>
        ),
      },
      { key: 'div-2', type: 'divider' as const },
    )

    if (!isDocked) items.push(
      {
        key: 'frame',
        label: display.frameless ? t('expressionDisplay.showFrame') : t('expressionDisplay.hideFrame'),
        onClick: () => { setExpressionDisplay({ frameless: !display.frameless }); closeContextMenu() },
      },
      {
        key: 'click-through',
        label: display.clickThrough ? t('expressionDisplay.disableClickThrough') : t('expressionDisplay.enableClickThrough'),
        active: display.clickThrough,
        onClick: () => { setExpressionDisplay({ clickThrough: !display.clickThrough }); closeContextMenu() },
      },
      {
        key: 'minimize',
        label: t('expressionDisplay.minimize'),
        onClick: () => { toggleMinimized(); closeContextMenu() },
      },
      {
        key: 'reset',
        label: t('expressionDisplay.resetPosition'),
        onClick: () => {
          const { width, height } = layoutViewportSize()
          const position = clampPos(width - containerSize.width - 24, height - containerSize.height - 100)
          setPos(position)
          setExpressionDisplay(position)
          closeContextMenu()
        },
      },
    )

    items.push({
      key: 'hide',
      label: t('expressionDisplay.hide'),
      onClick: () => { setExpressionDisplay({ enabled: false }); closeContextMenu() },
    })

    return items
  }, [
    menuView,
    exprConfig,
    resolvedCharId,
    expressionCharacterId,
    currentExpression,
    groupExpressionCharIds,
    activeMultiCharacterGroups,
    characters,
    groupConfigs,
    multiCharacterGroups,
    multiCharacterExpressions,
    getGroupCharLabel,
    getStackedName,
    directGroupMenuCharId,
    directMultiCharacterGroup,
    isGroupExpressionMode,
    isMultiCharacterCardMode,
    hasExpressions,
    isDocked,
    isMobile,
    dockSide,
    dockSize,
    dockPresets,
    setDockSize,
    dockBackground,
    dockBackgroundKey,
    display.sizePreset,
    display.opacity,
    display.frameless,
    display.clickThrough,
    containerSize,
    clampPos,
    selectSize,
    setExpressionDisplay,
    toggleMinimized,
    closeContextMenu,
    selectSingleExpression,
    selectGroupExpression,
    selectMultiCharacterExpression,
    t,
  ])

  const visible = display.enabled && (isStackedExpressionMode || (hasExpressions && !!currentImageUrl))
  const visibleSideDock = visible && isDocked && !isMobile ? dockSide : null

  useLayoutEffect(() => {
    onSideDockChange?.(visibleSideDock)
  }, [onSideDockChange, visibleSideDock])

  if (!visible) return null

  // ── Minimized state ──
  if (!isDocked && display.minimized) {
    const handleMinimizedPointerUp = (e: React.PointerEvent) => {
      if (!dragging.current) return
      dragging.current = false
      if (isDragging.current) {
        // Was a drag — persist position, prevent touch from reaching chat below
        e.preventDefault()
        e.stopPropagation()
        requestAnimationFrame(() => {
          setPos((prev) => {
            setExpressionDisplay({ x: prev.x, y: prev.y })
            return prev
          })
        })
      } else {
        // Was a tap — expand
        toggleMinimized()
      }
      isDragging.current = false
    }

    const minimizedTitle = isStackedExpressionMode
      ? stackedExpressionKeys.map(getStackedName).join(', ')
      : `${character?.name || ''} — ${currentExpression || ''}`

    return createPortal(
      <>
        <div
          className={styles.minimized}
          style={{ left: pos.x, top: pos.y, position: 'fixed', zIndex: 9970 }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handleMinimizedPointerUp}
          onContextMenu={handleContextMenu}
          onTouchStart={longPress.onTouchStart}
          onTouchMove={longPress.onTouchMove}
          onTouchEnd={longPress.onTouchEnd}
          title={minimizedTitle}
        >
          <span className={styles.minimizedIcon}>
            {isStackedExpressionMode
              ? stackedExpressionKeys.length.toString()
              : (character?.name || '?')[0].toUpperCase()
            }
          </span>
        </div>
        <ContextMenu position={contextMenu} items={contextMenuItems} onClose={closeContextMenu} />
      </>,
      document.body
    )
  }

  const canOpenImageMenu = isDocked || !display.clickThrough
  const canDragImage = !isDocked && canOpenImageMenu
  const imageArea = isStackedExpressionMode ? (
    /* ── Multi-sprite expression row ── */
    <div
      className={styles.groupRow}
      onPointerDown={canDragImage ? handlePointerDown : undefined}
      onPointerMove={canDragImage ? handlePointerMove : undefined}
      onPointerUp={canDragImage ? handlePointerUp : undefined}
    >
      {stackedExpressionKeys.map((key, idx) => {
        const imageUrl = getStackedImageUrl(key)
        const label = getStackedLabel(key)
        const isResponding = isGroupExpressionMode && isStreaming && respondingCharacterId === key
        const isHovered = hoveredCharId === key
        const isActive = isResponding || isHovered
        const displayName = getStackedName(key)
        const marginLeft = idx === 0 ? 0 : -groupSlotOverlap

        return (
          <div
            key={key}
            className={[
              styles.groupSlot,
              isActive ? styles.groupSlotActive : styles.groupSlotIdle,
            ].join(' ')}
            style={{
              width: (size.width / containerSize.width) * 100 + '%',
              marginLeft: (marginLeft / containerSize.width) * 100 + '%',
              zIndex: isHovered ? 3 : isResponding ? 2 : 1,
            }}
            onMouseEnter={() => setHoveredCharId(key)}
            onMouseLeave={() => setHoveredCharId(null)}
            onContextMenu={canOpenImageMenu ? (e) => handleGroupSlotContextMenu(e, key) : undefined}
          >
            <AnimatePresence mode="sync">
              {imageUrl && readyUrls.has(imageUrl) && (
                <motion.img
                  key={imageUrl}
                  src={imageUrl}
                  alt={label || displayName}
                  className={styles.expressionImg}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.3, ease: 'easeInOut' }}
                  draggable={false}
                />
              )}
            </AnimatePresence>
            <span className={styles.groupNameTag}>
              {displayName}{label ? ` — ${label}` : ''}
            </span>
          </div>
        )
      })}
    </div>
  ) : (
    /* ── Single character expression ── */
    <div
      className={styles.imageContainer}
      onPointerDown={canDragImage ? handlePointerDown : undefined}
      onPointerMove={canDragImage ? handlePointerMove : undefined}
      onPointerUp={canDragImage ? handlePointerUp : undefined}
    >
      <AnimatePresence mode="sync">
        {currentImageUrl && readyUrls.has(currentImageUrl) && (
          <motion.img
            key={currentImageUrl}
            src={currentImageUrl}
            alt={currentExpression || ''}
            className={styles.expressionImg}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3, ease: 'easeInOut' }}
            draggable={false}
          />
        )}
      </AnimatePresence>
      {currentExpression && (
        <span className={styles.labelBadge}>{currentExpression}</span>
      )}
    </div>
  )

  const menuButton = (
    <button
      ref={menuButtonRef}
      type="button"
      className={isDocked ? styles.dockMenuButton : styles.handleBtn}
      aria-label={t('expressionDisplay.options')}
      aria-expanded={contextMenu !== null}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={openMenuFromButton}
    >
      <Ellipsis size={isDocked ? 20 : 14} aria-hidden="true" />
    </button>
  )
  const menu = (
    <ContextMenu
      position={contextMenu}
      items={contextMenuItems}
      onClose={closeContextMenu}
      focusOnOpen={menuOpenedFromButton}
    />
  )

  if (isDocked) {
    return (
      <ExpressionDock
        key={dockEdge}
        edge={dockEdge}
        size={dockSize}
        maxSize={dockPresets.full}
        onSizeChange={setDockSize}
        resizeLabel={t('expressionDisplay.resizeDock')}
        background={dockBackground}
        opacity={display.opacity}
        onContextMenu={handleContextMenu}
        controls={<>{menuButton}{menu}</>}
      >
        {imageArea}
      </ExpressionDock>
    )
  }

  // ── Drag handle name ──
  const handleDisplayName = isStackedExpressionMode
    ? stackedExpressionKeys.map(getStackedName).join(' / ')
    : character?.name

  const containerClass = [
    styles.container,
    display.frameless ? styles.frameless : styles.framed,
    dragging.current ? styles.containerDragging : '',
    display.clickThrough ? styles.clickThrough : '',
  ].filter(Boolean).join(' ')

  // ── Render ──
  return createPortal(
    <>
      <div
        className={containerClass}
        style={{
          left: pos.x,
          top: pos.y,
          width: containerSize.width,
          height: containerSize.height + (display.frameless ? 0 : 28),
          opacity: display.opacity,
        }}
        onContextMenu={!display.clickThrough ? handleContextMenu : undefined}
        onTouchStart={!display.clickThrough ? longPress.onTouchStart : undefined}
        onTouchMove={!display.clickThrough ? longPress.onTouchMove : undefined}
        onTouchEnd={!display.clickThrough ? longPress.onTouchEnd : undefined}
      >
        <div
          className={display.frameless ? styles.dragHandleFrameless : styles.dragHandle}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onContextMenu={display.clickThrough ? handleContextMenu : undefined}
          onTouchStart={display.clickThrough ? longPress.onTouchStart : undefined}
          onTouchMove={display.clickThrough ? longPress.onTouchMove : undefined}
          onTouchEnd={display.clickThrough ? longPress.onTouchEnd : undefined}
        >
          {menuButton}
          <span className={styles.handleName}>{handleDisplayName}</span>
          <button type="button" className={styles.handleBtn} aria-label={t('expressionDisplay.minimize')} onClick={(e) => { e.stopPropagation(); toggleMinimized() }}>
            <Minus size={12} aria-hidden="true" />
          </button>
          <button type="button" className={styles.handleBtn} aria-label={t('expressionDisplay.hide')} onClick={(e) => { e.stopPropagation(); setExpressionDisplay({ enabled: false }) }}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>

        {imageArea}

        {/* Resize handle */}
        <div
          className={styles.resizeHandle}
          onPointerDown={handleResizeDown}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeUp}
        />
      </div>

      {menu}
    </>,
    document.body
  )
}
