import { Fragment, useRef, useEffect, useLayoutEffect, useCallback, useMemo, useState, useSyncExternalStore, startTransition, memo, type CSSProperties, type FragmentInstance, type PointerEvent, type ReactNode, type TouchEvent, type WheelEvent } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useVirtualizer, defaultRangeExtractor, type Range, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual'
import {
  CHAT_REVEAL_SETTLE_CAP_MS,
  getChatDisplaySettleDiagnostics,
  isChatDisplaySettled,
} from '@/lib/chatDisplaySettle'
import { useScrollGate } from '@/hooks/useScrollGate'
import { useChunkedMessages } from '@/hooks/useChunkedMessages'
import { CHAT_SCROLL_TO_BOTTOM_EVENT, type ChatTailFollowRequest } from '@/lib/chatScroll'
import {
  subscribeTagInterceptorRegistry,
  getTagInterceptorRegistryVersion,
} from '@/lib/spindle/message-interceptors'
import { useStore } from '@/store'
import { messagesApi } from '@/api/chats'
import { parseOOC, type OOCBlock } from '@/lib/oocParser'
import MessageCard from './MessageCard'
import GroupChatProgressBar from './GroupChatProgressBar'
import GroupChatMemberBar from './GroupChatMemberBar'
import { shouldAdjustMessageListScrollOnResize } from './messageListScrollAdjust'
import { createMessageReadingAnchor } from './messageReadingAnchor'
import { createWarmDisplayMeasurementQueue } from './warmDisplayMeasurement'
import { isMessageListScrollRangeClamp, shouldPinMessageListTail, type MessageListScrollPosition } from './messageListPinning'
import { COLLAPSIBLE_TOGGLE_LAYOUT_EVENT, isCollapsibleToggleElement } from './collapsibleLayout'
import { getLongMessageCollapseHeight, isLongMessageCollapseEligible, longMessageExpansionKey } from '@/lib/longMessageCollapse'
import {
  createMessageRowRevealQueue,
  MESSAGE_ROW_MEASURING_ATTRIBUTE,
  readMessageRowHeight,
  revealMeasuredMessageRow,
} from './messageRowMeasurement'
import {
  dispatchMessageContentLayout,
  isMessageDisplayReadyLayout,
  MESSAGE_CONTENT_LAYOUT_EVENT,
  shouldPreserveScrollAnchorForLayout,
} from '@/lib/message-content-layout'
import type { Message } from '@/types/api'
import { getHistoryBoundary } from '@/lib/history-page-loader'
import { toast } from '@/lib/toast'
import type { OOCStyleType } from '@/types/store'
import styles from './MessageList.module.css'

export interface MessageJumpTarget {
  id: string
  index_in_chat?: number
  requestId: number | string
}

interface MessageListProps {
  messages: Message[]
  chatId: string
  isStreaming: boolean
  findTarget?: MessageJumpTarget | null
  findQuery?: string
}

const TOP_LOAD_THRESHOLD = 96
// TanStack recommends a forgiving end threshold for chat so that minor
// overscroll, mobile momentum settling, and soft-keyboard shrink/growth don't
// immediately unpin the viewport from new output.
const SCROLL_END_THRESHOLD = 80
// scrollHeight/clientHeight round to integers while scrollTop remains
// fractional under UI zoom. Allow a few rendered pixels when re-arming.
const KEYBOARD_TAIL_EPSILON = 3
const INITIAL_SCROLL_TO_END_MAX_MS = 5000
// Keep the initial tail pinned briefly after it first reaches the end. Message
// content can still gain height as regex output, HTML islands, fonts, images,
// and extension widgets finish mounting.
const INITIAL_SCROLL_TO_END_SETTLE_MS = 1200
const INITIAL_SCROLL_TO_END_RECHECK_MS = 600
const INITIAL_LOAD_DOM_WATCH_MS = 6500
const MIN_MEASURED_ROW_HEIGHT = 32
const MAX_ESTIMATED_ROW_HEIGHT = 900
const MOBILE_RANGE_WARM_MS = 1200
// A zero pending count is only a point-in-time observation: resolving
// preprocessing can enqueue regex work, and tag delivery can enqueue a widget
// mount in the following React commit. Require a short quiet window after the
// warm range has mounted, then verify once more after layout has painted.
const CHAT_REVEAL_SETTLE_QUIET_MS = 100
const CHAT_REVEAL_SETTLE_POLL_MS = 50
const USER_CONTROLLED_ROW_RESIZE_SETTLE_MS = 450
const PROGRAMMATIC_CONTENT_REFLOW_SETTLE_MS = 1500
const SWIPE_VARIANT_REFLOW_SETTLE_MS = 1500
const MIN_FORCED_SCROLL_DURATION_MS = 180
const MAX_FORCED_SCROLL_DURATION_MS = 700

interface ForcedScrollAnimation {
  rafId: number
  startOffset: number
  targetOffset: number
  startedAt: number
  duration: number
}

type VirtualListItem =
  | { type: 'loadingOlder'; key: string }
  | { type: 'message'; key: string; measureKey: string; message: Message; messageIndex: number }
  | { type: 'progressBar'; key: string }
  | { type: 'error'; key: string; error: string }
  | { type: 'messageFooter'; key: string }
  | { type: 'bottom'; key: string }

function getTopLoadThreshold(clientHeight: number, isCoarsePointer: boolean) {
  if (!isCoarsePointer) return TOP_LOAD_THRESHOLD
  return Math.max(TOP_LOAD_THRESHOLD, Math.round(clientHeight * 1.15), 420)
}

function isLocalMessagePlaceholder(messageId: string): boolean {
  return messageId.startsWith('__stream_placeholder_') || messageId.startsWith('__regen_placeholder_')
}

function clampEstimate(value: number) {
  return Math.max(MIN_MEASURED_ROW_HEIGHT, Math.min(MAX_ESTIMATED_ROW_HEIGHT, value))
}

function getForcedScrollDuration(distance: number) {
  // Long jumps should remain quick, but not turn into an abrupt teleport.
  // Square-root scaling avoids making a result several screens away take
  // disproportionately longer than a nearby result.
  return Math.max(
    MIN_FORCED_SCROLL_DURATION_MS,
    Math.min(MAX_FORCED_SCROLL_DURATION_MS, 160 + Math.sqrt(Math.abs(distance)) * 5),
  )
}

function easeOutQuart(progress: number) {
  return 1 - (1 - progress) ** 4
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function getUiScale() {
  if (typeof window === 'undefined') return 1
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--lumiverse-ui-scale')
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

function getFontScale() {
  if (typeof window === 'undefined') return 1
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--lumiverse-font-scale')
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

function isEditableElement(el: Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  )
}

function getFocusedEditableMessageId(root: HTMLElement | null) {
  const active = document.activeElement
  if (!root || !active || !root.contains(active)) return null
  if (!(active instanceof Element) || !isEditableElement(active)) return null
  return active.closest<HTMLElement>('[data-message-id]')?.dataset.messageId ?? null
}

function getFocusedCollapsibleToggleMessageId(root: HTMLElement | null) {
  const active = document.activeElement
  if (!root || !active || !root.contains(active)) return null
  if (!(active instanceof Element) || !isCollapsibleToggleElement(active)) return null
  return active.closest<HTMLElement>('[data-message-id]')?.dataset.messageId ?? null
}

function hashString(value: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0
  }
  return hash.toString(16)
}

function stripHtmlForEstimate(value: string) {
  return value.replace(/<[^>]+>/g, ' ')
}

function collapseClosedDetailsForEstimate(value: string) {
  return value.replace(/<details\b(?![^>]*\bopen\b)[^>]*>([\s\S]*?)<\/details>/gi, (_match, inner: string) => {
    const summary = inner.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1]
    return stripHtmlForEstimate(summary ?? 'Details')
  })
}

// Heuristic chrome/line-height contributions per Lumia OOC display mode. These
// only need to be roughly right; ResizeObserver replaces the estimate with
// the true height before revealing a completed row.
const OOC_MODE_ESTIMATE: Record<OOCStyleType, {
  groupChrome: number
  entryChrome: number
  lineHeight: number
  widthInset: number
  maxBlockHeight: number
}> = {
  irc:     { groupChrome: 64, entryChrome: 36, lineHeight: 22, widthInset: 64, maxBlockHeight: 220 },
  social:  { groupChrome: 0,  entryChrome: 88, lineHeight: 22, widthInset: 80, maxBlockHeight: 320 },
  whisper: { groupChrome: 0,  entryChrome: 56, lineHeight: 22, widthInset: 96, maxBlockHeight: 280 },
  margin:  { groupChrome: 0,  entryChrome: 44, lineHeight: 22, widthInset: 56, maxBlockHeight: 240 },
  raw:     { groupChrome: 0,  entryChrome: 12, lineHeight: 22, widthInset: 0,  maxBlockHeight: 200 },
}

function estimateOOCContribution(blocks: OOCBlock[], mode: OOCStyleType, bubbleWidth: number) {
  let count = 0
  let totalEntryHeight = 0
  const params = OOC_MODE_ESTIMATE[mode] ?? OOC_MODE_ESTIMATE.social
  const entryWidth = Math.max(140, bubbleWidth - params.widthInset)
  const entryCharsPerLine = Math.max(20, Math.floor(entryWidth / 7.2))

  for (const block of blocks) {
    if (block.type !== 'ooc') continue
    count += 1
    const text = stripHtmlForEstimate(block.content)
    const explicitLines = text.split('\n').length
    const wrappedLines = Math.ceil(text.length / entryCharsPerLine) || 1
    const lines = Math.max(1, explicitLines, wrappedLines)
    totalEntryHeight += Math.min(params.maxBlockHeight, params.entryChrome + lines * params.lineHeight)
  }

  if (count === 0) return 0
  return params.groupChrome + totalEntryHeight
}

export default function MessageList({ messages, chatId, isStreaming, findTarget = null, findQuery = '' }: MessageListProps) {
  'use no memo'
  // TanStack Virtual exposes a mutable instance. Compiler memoization can
  // freeze its rendered range, so retain the explicit memoization below.

  const { t } = useTranslation('chat')
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const virtualRowsRef = useRef<FragmentInstance>(null)
  useScrollGate(scrollRef)
  const isPinnedRef = useRef(true)
  const userUnpinnedRef = useRef(false)
  const [userUnpinned, setUnpinned] = useState(false)
  const setUserUnpinned = useCallback((unpinned: boolean) => {
    if (userUnpinnedRef.current === unpinned) return
    userUnpinnedRef.current = unpinned
    setUnpinned(unpinned)
  }, [])
  const isProgrammaticScrollRef = useRef(false)
  const forcedScrollAnimationRef = useRef<ForcedScrollAnimation | null>(null)
  const forcedScrollEnabledRef = useRef(false)
  // scrollTop recorded at the moment of a programmatic write. A scroll event
  // is only swallowed as programmatic when the position matches — a bare
  // boolean gets consumed by whichever event arrives first (on iOS that can be
  // Safari's own caret-reveal scroll), which eats the user-scroll unpin and
  // lets auto-repin fight the native scroll indefinitely.
  const programmaticScrollTargetRef = useRef<number | null>(null)
  const topLoadArmedRef = useRef(true)
  const touchYRef = useRef<number | null>(null)
  const { visibleMessages, hasMore, loadMore, loadingOlder, justPrependedRef } = useChunkedMessages(messages, chatId)
  const lastScrollHeightRef = useRef(0)
  const lastScrollTopRef = useRef(0)
  const lastObservedScrollRef = useRef<MessageListScrollPosition | null>(null)
  // TanStack owns measured sizes. Keep each provisional estimate stable too:
  // rebuilding a range must not silently change other unmeasured rows when
  // the DOM width becomes available after the first render.
  const estimatedRowHeightsRef = useRef<Map<string, number>>(new Map())
  const estimatedChatRef = useRef(chatId)
  if (estimatedChatRef.current !== chatId) {
    estimatedChatRef.current = chatId
    estimatedRowHeightsRef.current.clear()
  }
  const isPrependingRef = useRef(false)
  const suppressNextPinUpdateRef = useRef(false)
  const rangeWarmTimerRef = useRef<number | null>(null)
  const initialBottomPinnedChatRef = useRef<string | null>(null)
  const initialScrollRafRef = useRef<number | null>(null)
  const initialScrollStartedAtRef = useRef(0)
  const initialScrollSettleUntilRef = useRef(0)
  const [isCoarsePointer, setIsCoarsePointer] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
  )
  const [mobileRangeWarm, setMobileRangeWarm] = useState(true)
  // Initial mount staging: the first paint of a freshly opened chat mounts
  // only the viewport plus a tight overscan. Prepare the wider warm range as
  // a transition while ChatView still hides the chat, before its reveal gate
  // waits for the mounted display pipeline to settle.
  const [initialRangeWarm, setInitialRangeWarm] = useState(false)
  // Fade the message list in once TanStack has populated virtual rows on
  // chat load. Reset on every chat switch so the next chat can fade in too.
  const hasFadedInRef = useRef(false)
  // Bottom inset that TanStack should treat as part of the virtual content.
  // This replaces CSS padding-bottom so isAtEnd/scrollToEnd/followOnAppend
  // all land at the true bottom of the list.
  const [inputSafeZone, setInputSafeZone] = useState(100)
  const lastInputSafeZoneRef = useRef(100)
  const [editableFocusInList, setEditableFocusInList] = useState(false)
  const [collapsibleResizeActive, setCollapsibleResizeActive] = useState(false)
  const recentCollapsibleToggleMessageIdRef = useRef<string | null>(null)
  const recentCollapsibleToggleUntilRef = useRef(0)
  const recentCollapsibleToggleTimerRef = useRef<number | null>(null)
  const programmaticReflowByRowRef = useRef(new WeakMap<Element, { until: number; warm: boolean }>())
  const warmDisplayMeasurementsRef = useRef<ReturnType<typeof createWarmDisplayMeasurementQueue> | null>(null)
  const coldDisplayAnchorIndexRef = useRef<number | null>(null)
  const readingAnchorRef = useRef<ReturnType<typeof createMessageReadingAnchor> | null>(null)
  const previousSwipeIdByMessageIdRef = useRef<Map<string, number>>(new Map())
  const swipeVariantReflowUntilByMessageIdRef = useRef<Map<string, number>>(new Map())
  const previousStreamingTailRef = useRef<string | null>(null)
  const tailFollowRequestRef = useRef<ChatTailFollowRequest | null>(null)
  const tailRowAwaitingMeasureRef = useRef<{ element: HTMLElement; height?: number } | null>(null)
  const findHighlightTimerRef = useRef<number | null>(null)
  const focusedFindRequestRef = useRef<number | string | null>(null)
  const keyboardRepinSuppressedUntilRef = useRef(0)
  const interceptorRegistryVersion = useSyncExternalStore(
    subscribeTagInterceptorRegistry,
    getTagInterceptorRegistryVersion,
    getTagInterceptorRegistryVersion,
  )

  const cancelForcedScroll = useCallback(() => {
    const active = forcedScrollAnimationRef.current
    if (active) {
      cancelAnimationFrame(active.rafId)
      forcedScrollAnimationRef.current = null
    }
  }, [])

  const beginForcedScroll = useCallback(() => {
    readingAnchorRef.current?.pause(MAX_FORCED_SCROLL_DURATION_MS + 160)
    forcedScrollEnabledRef.current = true
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return

    const mediaQuery = window.matchMedia('(pointer: coarse)')
    const update = () => setIsCoarsePointer(mediaQuery.matches)
    update()

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', update)
      return () => mediaQuery.removeEventListener('change', update)
    }

    mediaQuery.addListener(update)
    return () => mediaQuery.removeListener(update)
  }, [])

  // Mirror the dynamic input safe-zone into React state so TanStack's
  // paddingEnd/scrollPaddingEnd can treat it as virtual content.
  useEffect(() => {
    const el = scrollRef.current
    const parent = el?.parentElement
    if (!el || !parent) return
    const root = document.documentElement

    const updateSafeZone = (beforePaint = false) => {
      const raw = getComputedStyle(parent).getPropertyValue('--lcs-input-safe-zone')
      const parsed = Number.parseInt(raw, 10)
      const nextSafeZone = Number.isFinite(parsed) ? parsed : 100
      if (nextSafeZone === lastInputSafeZoneRef.current) return
      const editingInList = el.contains(document.activeElement) && isEditableElement(document.activeElement)
      // Capture the tail before React grows the virtual padding. A previous
      // keyboard dismissal can leave the follow flag stale even though the
      // browser has clamped the list to its actual end. Re-arm on every lift.
      if (nextSafeZone > lastInputSafeZoneRef.current && root.hasAttribute('data-ios-pwa') &&
          !editingInList && touchYRef.current == null &&
          (el.scrollHeight - el.clientHeight - el.scrollTop) * getUiScale() <= KEYBOARD_TAIL_EPSILON) {
        isPinnedRef.current = true
        setUserUnpinned(false)
        keyboardRepinSuppressedUntilRef.current = 0
      }
      // Motion measurements arrive inside rAF. Commit virtual padding and
      // its tail correction before this paint, rather than a later React task.
      if (beforePaint) flushSync(() => setInputSafeZone(nextSafeZone))
      else setInputSafeZone(nextSafeZone)
    }

    updateSafeZone()
    const syncSafeZone = () => updateSafeZone(true)

    const mo = new MutationObserver(syncSafeZone)
    mo.observe(parent, { attributes: true, attributeFilter: ['style'] })
    const rootObserver = new MutationObserver(syncSafeZone)
    rootObserver.observe(root, { attributes: true, attributeFilter: ['style'] })

    const vv = window.visualViewport
    window.addEventListener('resize', syncSafeZone)
    vv?.addEventListener('resize', syncSafeZone)
    vv?.addEventListener('scroll', syncSafeZone)

    return () => {
      mo.disconnect()
      rootObserver.disconnect()
      window.removeEventListener('resize', syncSafeZone)
      vv?.removeEventListener('resize', syncSafeZone)
      vv?.removeEventListener('scroll', syncSafeZone)
    }
  }, [setUserUnpinned])

  // Re-arm top-pagination on chat switch.
  useEffect(() => {
    forcedScrollEnabledRef.current = false
    cancelForcedScroll()
    topLoadArmedRef.current = true
    lastScrollTopRef.current = 0
    lastObservedScrollRef.current = null
    initialBottomPinnedChatRef.current = null
    focusedFindRequestRef.current = null
    initialScrollStartedAtRef.current = 0
    initialScrollSettleUntilRef.current = 0
    setUserUnpinned(false)
    setEditableFocusInList(false)
    setCollapsibleResizeActive(false)
    recentCollapsibleToggleMessageIdRef.current = null
    recentCollapsibleToggleUntilRef.current = 0
    programmaticReflowByRowRef.current = new WeakMap()
    previousSwipeIdByMessageIdRef.current.clear()
    swipeVariantReflowUntilByMessageIdRef.current.clear()
    tailFollowRequestRef.current = null
    tailRowAwaitingMeasureRef.current = null
    if (recentCollapsibleToggleTimerRef.current != null) {
      window.clearTimeout(recentCollapsibleToggleTimerRef.current)
      recentCollapsibleToggleTimerRef.current = null
    }
    if (initialScrollRafRef.current != null) {
      cancelAnimationFrame(initialScrollRafRef.current)
      initialScrollRafRef.current = null
    }
  }, [cancelForcedScroll, chatId, setUserUnpinned])

  // Reset the fade-in state synchronously on chat switch so the next chat
  // starts hidden instead of flashing the new content for one frame.
  useLayoutEffect(() => {
    hasFadedInRef.current = false
  }, [chatId])

  // Record a programmatic scrollTop write so handleScroll can identify the
  // matching event. Read back rather than store the requested value — the
  // browser clamps writes past the scroll range, and the clamped position is
  // what the scroll event will report.
  const markProgrammaticScroll = useCallback((el: HTMLElement) => {
    isProgrammaticScrollRef.current = true
    programmaticScrollTargetRef.current = el.scrollTop
    lastObservedScrollRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
  }, [])

  // Native smooth scrolling restarts whenever TanStack corrects an estimated
  // message height. A chat can measure several rows while travelling to a
  // find result, so those restarts look like a scroll that catches and jumps.
  // Keep one rAF animation alive instead and retarget it from the current
  // position when the virtualizer refines its destination.
  const scrollToVirtualOffset = useCallback((
    offset: number,
    { adjustments = 0, behavior }: { adjustments?: number; behavior?: ScrollBehavior },
  ) => {
    const el = scrollRef.current
    if (!el) return

    const targetOffset = Math.max(0, offset + adjustments)
    const active = forcedScrollAnimationRef.current
    const shouldAnimate = behavior === 'smooth' && !prefersReducedMotion()

    // A user wheel, drag, or touch cancels the current navigation. TanStack
    // can still reconcile its prior target for a few frames, so ignore a
    // follow-up smooth request until an explicit find/bottom action arms it.
    if (behavior === 'smooth' && !forcedScrollEnabledRef.current) return

    // TanStack may switch a measurement correction to `auto` near arrival.
    // While a forced navigation is active, keep every correction in that one
    // animation rather than allowing a late write to snap the viewport.
    const shouldRetargetActiveAnimation = !!active && !prefersReducedMotion()

    if (!shouldAnimate && !shouldRetargetActiveAnimation) {
      cancelForcedScroll()
      el.scrollTop = targetOffset
      markProgrammaticScroll(el)
      return
    }

    const retarget = (animation: ForcedScrollAnimation) => {
      const currentOffset = el.scrollTop
      if (Math.abs(targetOffset - animation.targetOffset) < 0.5) return
      animation.startOffset = currentOffset
      animation.targetOffset = targetOffset
      animation.startedAt = performance.now()
      animation.duration = getForcedScrollDuration(targetOffset - currentOffset)
    }

    if (active) {
      retarget(active)
      return
    }

    const startOffset = el.scrollTop
    if (Math.abs(targetOffset - startOffset) < 1) {
      el.scrollTop = targetOffset
      markProgrammaticScroll(el)
      return
    }

    const animation: ForcedScrollAnimation = {
      rafId: 0,
      startOffset,
      targetOffset,
      startedAt: performance.now(),
      duration: getForcedScrollDuration(targetOffset - startOffset),
    }

    const tick = (now: number) => {
      if (forcedScrollAnimationRef.current !== animation) return

      // The frame timestamp can predate a start or retarget in this frame.
      // Negative progress would extrapolate away from the destination.
      const progress = Math.min(1, Math.max(0, now - animation.startedAt) / animation.duration)
      const nextOffset = animation.startOffset
        + (animation.targetOffset - animation.startOffset) * easeOutQuart(progress)
      el.scrollTop = nextOffset
      markProgrammaticScroll(el)

      if (progress >= 1) {
        // A temporarily stale scrollHeight can clamp this write. TanStack's
        // reconcile loop will issue the corrected destination again once the
        // virtual container has its final measured size.
        el.scrollTop = animation.targetOffset
        markProgrammaticScroll(el)
        forcedScrollAnimationRef.current = null
        return
      }

      animation.rafId = requestAnimationFrame(tick)
    }

    forcedScrollAnimationRef.current = animation
    animation.rafId = requestAnimationFrame(tick)
  }, [cancelForcedScroll, markProgrammaticScroll])

  const warmMobileRange = useCallback((duration = MOBILE_RANGE_WARM_MS) => {
    setMobileRangeWarm(true)
    if (rangeWarmTimerRef.current != null) {
      window.clearTimeout(rangeWarmTimerRef.current)
    }
    rangeWarmTimerRef.current = window.setTimeout(() => {
      setMobileRangeWarm(false)
      rangeWarmTimerRef.current = null
    }, duration)
  }, [])
  const streamingError = useStore((s) => s.streamingError)
  const regeneratingMessageId = useStore((s) => s.regeneratingMessageId)
  const streamingGenerationType = useStore((s) => s.streamingGenerationType)
  const streamingPreserveSwipe = useStore((s) => s.streamingPreserveSwipe)
  const streamingHasContent = useStore((s) => s.streamingContent.length > 0)
  const displayMode = useStore((s) => s.chatDisplayMode)
  const longMessageCollapseEnabled = useStore((s) => s.longMessageCollapseEnabled)
  const longMessageCollapseUserMessages = useStore((s) => s.longMessageCollapseUserMessages)
  const longMessageCollapsePreset = useStore((s) => s.longMessageCollapsePreset)
  const longMessageCollapseCustomHeight = useStore((s) => s.longMessageCollapseCustomHeight)
  const longMessageCollapseDepth = useStore((s) => s.longMessageCollapseDepth)
  const expandedLongMessageKeys = useStore((s) => s.expandedLongMessageKeys)
  const expandedLongMessageKeySet = useMemo(() => new Set(expandedLongMessageKeys), [expandedLongMessageKeys])
  const longMessageCollapseHeight = getLongMessageCollapseHeight(
    longMessageCollapsePreset,
    longMessageCollapseCustomHeight,
  )
  const styleMode = useStore((s) => {
    const claims = s.chatStyleModes[chatId]
    return claims && Object.keys(claims).length > 0 ? 'extension-relaxed' as const : undefined
  })
  const lumiaOOCStyle = useStore((s) => s.lumiaOOCStyle)
  const isGroupChat = useStore((s) => s.isGroupChat)
  const isNudgeLoopActive = useStore((s) => s.isNudgeLoopActive)
  const isBubble = displayMode === 'bubble'
  const estimateSize = isBubble ? 260 : 180
  const streamingTargetMessageId = useMemo(() => {
    if (!isStreaming) return null
    if (regeneratingMessageId) return regeneratingMessageId
    if (streamingGenerationType === 'continue') {
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (!messages[index]?.is_user) return messages[index]!.id
      }
    }
    return null
  }, [isStreaming, messages, regeneratingMessageId, streamingGenerationType])

  const virtualListItems = useMemo<VirtualListItem[]>(() => {
    const items: VirtualListItem[] = []

    if (loadingOlder && !isCoarsePointer) {
      items.push({ type: 'loadingOlder', key: 'loading-older' })
    }

    for (let index = 0; index < visibleMessages.length; index += 1) {
      const message = visibleMessages[index]
      const content = message.swipes?.[message.swipe_id] ?? message.content ?? ''
      const attachmentCount = message.extra?.attachments?.length ?? 0
      const depth = visibleMessages.length - 1 - index
      const longMessageEligible = isLongMessageCollapseEligible({
        enabled: longMessageCollapseEnabled,
        includeUserMessages: longMessageCollapseUserMessages,
        isUser: message.is_user,
        depth,
        collapseDepth: longMessageCollapseDepth,
        chatId,
        messageId: message.id,
      })
      const longMessageVariant = longMessageEligible
        ? expandedLongMessageKeySet.has(longMessageExpansionKey(chatId, message.id))
          ? 'long-expanded'
          : `long-${longMessageCollapsePreset}-${longMessageCollapseHeight}`
        : 'long-off'
      const measureKey = [
        'message',
        message.id,
        displayMode,
        message.swipe_id,
        message.swipes?.length ?? 0,
        hashString(content),
        attachmentCount,
        message.extra?.reasoning ? 'reasoning' : 'no-reasoning',
        message.extra?.hidden ? 'hidden' : 'visible',
        lumiaOOCStyle,
        longMessageVariant,
      ].join(':')

      // Key intentionally excludes content AND swipe_id: folding either in
      // remounts the row on every streamed token or variant swap, which
      // dumps the virtualizer back onto the heuristic estimate and triggers
      // a ResizeObserver cascade as the new content settles. MessageCard
      // re-renders reactively on prop change, so a stable row identity is
      // safe across variants.
      const key = ['message', message.id, displayMode].join(':')

      items.push({
        type: 'message',
        key,
        measureKey,
        message,
        messageIndex: index,
      })
    }

    if (isGroupChat && isNudgeLoopActive) {
      items.push({ type: 'progressBar', key: 'group-progress' })
    }

    if (streamingError) {
      items.push({ type: 'error', key: `streaming-error:${hashString(streamingError)}`, error: streamingError })
    }

    items.push({ type: 'messageFooter', key: 'message-footer' })
    items.push({ type: 'bottom', key: 'bottom' })

    return items
  }, [chatId, displayMode, expandedLongMessageKeySet, isCoarsePointer, isGroupChat, isNudgeLoopActive, loadingOlder, longMessageCollapseDepth, longMessageCollapseEnabled, longMessageCollapseUserMessages, longMessageCollapseHeight, longMessageCollapsePreset, lumiaOOCStyle, streamingError, visibleMessages])

  useEffect(() => {
    setInitialRangeWarm(false)
  }, [chatId])

  // The reveal already waits for this range and its display work. A fixed
  // warm-up timer would keep a ready chat invisible before its entrance can
  // even start. Queue the wider range after the first commit instead, using
  // a transition so React can yield while preparing the offscreen rows.
  // Old rows from the previous chat must not warm the new chat's range.
  const hasRows = visibleMessages.length > 0 && visibleMessages[0]?.chat_id === chatId
  useEffect(() => {
    if (!hasRows || initialRangeWarm) return
    startTransition(() => {
      setInitialRangeWarm(true)
      warmMobileRange()
    })
  }, [hasRows, initialRangeWarm, warmMobileRange])

  useEffect(() => {
    if (interceptorRegistryVersion === 0) return
    warmMobileRange(1500)
  }, [interceptorRegistryVersion, warmMobileRange])

  const recordScrollPosition = useCallback(() => {
    const latest = scrollRef.current
    if (!latest) return
    lastScrollTopRef.current = latest.scrollTop
    lastScrollHeightRef.current = latest.scrollHeight
  }, [])

  const cancelInitialScrollToEnd = useCallback(() => {
    tailFollowRequestRef.current = null
    tailRowAwaitingMeasureRef.current = null
    initialBottomPinnedChatRef.current = chatId
    initialScrollStartedAtRef.current = 0
    initialScrollSettleUntilRef.current = 0
    if (initialScrollRafRef.current != null) {
      cancelAnimationFrame(initialScrollRafRef.current)
      initialScrollRafRef.current = null
    }
  }, [chatId])

  const suppressKeyboardRepin = useCallback((durationMs = 900) => {
    keyboardRepinSuppressedUntilRef.current = Math.max(
      keyboardRepinSuppressedUntilRef.current,
      performance.now() + durationMs,
    )
  }, [])

  const markUserUnpinned = useCallback(() => {
    setUserUnpinned(true)
    isPinnedRef.current = false
  }, [setUserUnpinned])

  const markPinned = useCallback(() => {
    readingAnchorRef.current?.clear()
    setUserUnpinned(false)
    isPinnedRef.current = true
    keyboardRepinSuppressedUntilRef.current = 0
  }, [setUserUnpinned])

  useEffect(() => {
    return () => {
      if (rangeWarmTimerRef.current != null) {
        window.clearTimeout(rangeWarmTimerRef.current)
      }
      if (initialScrollRafRef.current != null) {
        cancelAnimationFrame(initialScrollRafRef.current)
      }
    }
  }, [])

  // While the user is typing inside the list (message edit textarea, an
  // extension-mounted input), the browser owns caret reveal. Treat that focus
  // like an explicit unpin so virtualizer end anchoring cannot fight it.
  const hasInListEditableFocus = useCallback(() => {
    const el = scrollRef.current
    const active = document.activeElement
    return !!(el && active instanceof Element && el.contains(active) && isEditableElement(active))
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    let blurTimer = 0
    const syncEditableFocus = () => {
      const hasFocus = hasInListEditableFocus()
      setEditableFocusInList(hasFocus)
      if (hasFocus) readingAnchorRef.current?.clear()
      else if (!isPinnedRef.current) readingAnchorRef.current?.pause()
      if (!hasFocus) return

      cancelInitialScrollToEnd()
      markUserUnpinned()
      suppressNextPinUpdateRef.current = false
      recordScrollPosition()
    }

    const handleFocusIn = () => {
      if (blurTimer) window.clearTimeout(blurTimer)
      syncEditableFocus()
    }
    const handleFocusOut = () => {
      if (blurTimer) window.clearTimeout(blurTimer)
      blurTimer = window.setTimeout(syncEditableFocus, 120)
    }

    el.addEventListener('focusin', handleFocusIn)
    el.addEventListener('focusout', handleFocusOut)
    syncEditableFocus()

    return () => {
      if (blurTimer) window.clearTimeout(blurTimer)
      el.removeEventListener('focusin', handleFocusIn)
      el.removeEventListener('focusout', handleFocusOut)
    }
  }, [cancelInitialScrollToEnd, hasInListEditableFocus, markUserUnpinned, recordScrollPosition])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const clearRecentCollapsibleToggle = () => {
      recentCollapsibleToggleMessageIdRef.current = null
      recentCollapsibleToggleUntilRef.current = 0
      recentCollapsibleToggleTimerRef.current = null
      setCollapsibleResizeActive(false)
    }

    const handleCollapsibleToggle = (event: Event) => {
      const target = event.target
      const messageId = target instanceof Element
        ? target.closest<HTMLElement>('[data-message-id]')?.dataset.messageId ?? null
        : null
      if (!messageId) return

      // A disclosure click is reading intent. Suspend tail following before
      // the row starts its transition so opening reasoning during a stream
      // keeps the clicked section in place instead of pulling it toward the
      // top as the virtualizer preserves the end anchor.
      cancelInitialScrollToEnd()
      markUserUnpinned()
      suppressKeyboardRepin(USER_CONTROLLED_ROW_RESIZE_SETTLE_MS + 120)
      setCollapsibleResizeActive(true)
      readingAnchorRef.current?.pause(USER_CONTROLLED_ROW_RESIZE_SETTLE_MS + 120)
      recentCollapsibleToggleMessageIdRef.current = messageId
      recentCollapsibleToggleUntilRef.current = performance.now() + USER_CONTROLLED_ROW_RESIZE_SETTLE_MS
      if (recentCollapsibleToggleTimerRef.current != null) {
        window.clearTimeout(recentCollapsibleToggleTimerRef.current)
      }
      recentCollapsibleToggleTimerRef.current = window.setTimeout(
        clearRecentCollapsibleToggle,
        USER_CONTROLLED_ROW_RESIZE_SETTLE_MS + 120,
      )
    }

    el.addEventListener(COLLAPSIBLE_TOGGLE_LAYOUT_EVENT, handleCollapsibleToggle)
    return () => {
      el.removeEventListener(COLLAPSIBLE_TOGGLE_LAYOUT_EVENT, handleCollapsibleToggle)
      if (recentCollapsibleToggleTimerRef.current != null) {
        window.clearTimeout(recentCollapsibleToggleTimerRef.current)
        recentCollapsibleToggleTimerRef.current = null
      }
    }
  }, [cancelInitialScrollToEnd, markUserUnpinned, suppressKeyboardRepin])

  const estimateMessageSize = useCallback((message: Message, measureKey: string, depth: number) => {
    const cached = estimatedRowHeightsRef.current.get(measureKey)
    if (cached !== undefined) return cached

    const el = scrollRef.current
    const width = Math.max(240, el?.clientWidth ?? 720)
    const isCompactWidth = width <= 768
    const isPhoneWidth = width <= 480
    const bubbleInset = isPhoneWidth ? 20 : isCompactWidth ? 28 : 48
    const bubbleWidth = isBubble ? Math.max(180, width - bubbleInset) : width * (isCompactWidth ? 0.9 : 0.82)
    const charsPerLine = Math.max(24, Math.floor(bubbleWidth / 7.2))
    const content = message.swipes?.[message.swipe_id] ?? message.content ?? ''
    const layoutContent = collapseClosedDetailsForEstimate(content)

    // Lift OOC blocks out of the prose flow: they render as separate React
    // components (margin note / whisper / social / IRC chat room) with their
    // own chrome, so counting their text as inline prose double-counts height.
    const oocBlocks = parseOOC(layoutContent)
    const hasOOC = oocBlocks.some((b) => b.type === 'ooc')
    const proseContent = hasOOC
      ? oocBlocks.filter((b) => b.type === 'text').map((b) => b.content).join('\n')
      : layoutContent
    const oocHeight = hasOOC ? estimateOOCContribution(oocBlocks, lumiaOOCStyle, bubbleWidth) : 0

    const explicitLines = proseContent.split('\n').length
    const wrappedLines = Math.ceil(proseContent.length / charsPerLine)
    const lineCount = proseContent.length > 0 ? Math.max(1, explicitLines, wrappedLines) : 0
    const codeBlockCount = (proseContent.match(/```/g)?.length ?? 0) / 2
    const imageCount = message.extra?.attachments?.filter((a) => a.type === 'image').length ?? 0
    const audioCount = message.extra?.attachments?.filter((a) => a.type === 'audio').length ?? 0
    const inlineStyleCount = proseContent.match(/\bstyle\s*=/gi)?.length ?? 0
    const htmlBlockCount = proseContent.match(/<(div|section|article|aside|nav|main|header|footer|form|fieldset|figure|details|table|tr|td|th|iframe|svg|video|audio)\b/gi)?.length ?? 0
    const hasStyledHtml = /<style[\s>]|\bstyle\s*=|<(div|section|article|aside|nav|main|header|footer|form|fieldset|figure|details|table|iframe|svg|video|audio)\b/i.test(proseContent)
    const customTagCount = proseContent.match(/<([a-z][\w]*-[\w-]*)\b[^>]*>([\s\S]*?)<\/\1>/gi)?.length ?? 0
    const selfClosingCustomTagCount = proseContent.match(/<([a-z][\w]*-[\w-]*)\b[^>]*\/>/gi)?.length ?? 0
    const hasExtensionTags = customTagCount > 0 || selfClosingCustomTagCount > 0
    const base = isBubble ? (isPhoneWidth ? 88 : isCompactWidth ? 96 : 104) : 76
    const lineHeight = 23
    const mediaHeight = imageCount > 0 ? (isPhoneWidth ? 190 : isCompactWidth ? 220 : 250) : 0
    const audioHeight = audioCount * 58
    const codeHeight = codeBlockCount * 44
    const htmlBoost = hasStyledHtml
      ? Math.min(520, 120 + htmlBlockCount * 26 + inlineStyleCount * 18)
      : 0
    const htmlFloor = hasStyledHtml
      ? (isPhoneWidth ? 240 : isCompactWidth ? 300 : 340)
      : 0
    const extensionTagBoost = hasExtensionTags
      ? Math.min(360, 110 + customTagCount * 72 + selfClosingCustomTagCount * 56)
      : 0
    const extensionTagFloor = hasExtensionTags
      ? (isPhoneWidth ? 190 : isCompactWidth ? 230 : 260)
      : 0
    const contentEstimate = Math.max(
      base + lineCount * lineHeight + mediaHeight + audioHeight + codeHeight + htmlBoost + extensionTagBoost + oocHeight,
      htmlFloor,
      extensionTagFloor,
    )
    const isCollapsedLongMessage = isLongMessageCollapseEligible({
      enabled: longMessageCollapseEnabled,
      includeUserMessages: longMessageCollapseUserMessages,
      isUser: message.is_user,
      depth,
      collapseDepth: longMessageCollapseDepth,
      chatId,
      messageId: message.id,
    }) && !expandedLongMessageKeySet.has(longMessageExpansionKey(chatId, message.id))
    const collapseAwareEstimate = isCollapsedLongMessage
      ? Math.min(contentEstimate, base + longMessageCollapseHeight + 36 + mediaHeight + audioHeight)
      : contentEstimate

    const estimate = clampEstimate(collapseAwareEstimate)
    estimatedRowHeightsRef.current.set(measureKey, estimate)
    return estimate
  }, [chatId, expandedLongMessageKeySet, isBubble, longMessageCollapseEnabled, longMessageCollapseUserMessages, longMessageCollapseDepth, longMessageCollapseHeight, lumiaOOCStyle])

  const rangeExtractor = useCallback((range: Range) => {
    const indexes = new Set(defaultRangeExtractor(range))
    // A correction within a very tall message can cross several screens
    // before the deferred row measurement catches up. Keep its DOM alive.
    const readingIndex = Number(readingAnchorRef.current?.row?.dataset.virtualIndex)
    if (readingIndex >= 0 && readingIndex < range.count) indexes.add(readingIndex)
    // Cold start: only a tight band around the viewport so the expensive
    // per-message pipeline can't block the first paint of a freshly opened
    // chat. The warm flip shortly after mounts the rest.
    const nearTail = initialRangeWarm && range.endIndex >= range.count - (isCoarsePointer ? 10 : 8)
    const isWarm = initialRangeWarm && (mobileRangeWarm || nearTail)
    const extraBefore = !initialRangeWarm ? 3 : isCoarsePointer ? (isWarm ? 18 : 10) : (isWarm ? 10 : 5)
    const extraAfter = !initialRangeWarm ? 2 : isCoarsePointer ? (isWarm ? 6 : 4) : (isWarm ? 3 : 2)
    const start = Math.max(0, range.startIndex - extraBefore)
    const end = Math.min(range.count - 1, range.endIndex + extraAfter)

    for (let index = start; index <= end; index++) {
      indexes.add(index)
    }

    return Array.from(indexes).sort((a, b) => a - b)
  }, [isCoarsePointer, mobileRangeWarm, initialRangeWarm])

  const getItemKey = useCallback(
    (index: number) => {
      const item = virtualListItems[index]
      return item ? item.key : index
    },
    [virtualListItems]
  )

  const shouldAdjustScrollPositionOnItemSizeChange = useCallback(
    (item: VirtualItem, delta: number, instance: Virtualizer<HTMLDivElement, Element>) => {
      const row = virtualListItems[item.index]
      const isStreamingTail = row?.type === 'message' && row.message.id === streamingTargetMessageId
      const focusedEditableMessageId = getFocusedEditableMessageId(scrollRef.current)
      const focusedCollapsibleToggleMessageId = getFocusedCollapsibleToggleMessageId(scrollRef.current)
      const isFocusedEditableRow = row?.type === 'message' && row.message.id === focusedEditableMessageId
      const isUserToggledCollapsibleRow = row?.type === 'message' && (
        row.message.id === focusedCollapsibleToggleMessageId
        || (
          row.message.id === recentCollapsibleToggleMessageIdRef.current
          && performance.now() <= recentCollapsibleToggleUntilRef.current
        )
      )
      const element = instance.elementsCache.get(item.key)
      if (element && element === tailRowAwaitingMeasureRef.current?.element) return false
      const programmaticReflow = element && programmaticReflowByRowRef.current.get(element)
      const isProgrammaticContentReflow = !!programmaticReflow && performance.now() <= programmaticReflow.until
      const swipeVariantReflowUntil = row?.type === 'message'
        ? swipeVariantReflowUntilByMessageIdRef.current.get(row.message.id) ?? 0
        : 0
      const isSwipeVariantChange = performance.now() <= swipeVariantReflowUntil
      return shouldAdjustMessageListScrollOnResize({
        delta,
        itemStart: item.start,
        itemEnd: item.end,
        scrollOffset: instance.scrollOffset ?? lastScrollTopRef.current,
        scrollDirection: instance.scrollDirection,
        hasMeasuredSize: instance.itemSizeCache.has(item.key),
        isPinned: isPinnedRef.current,
        isStreamingTail,
        isSwipeVariantChange,
        isFocusedEditableRow,
        isUserToggledCollapsibleRow,
        isProgrammaticContentReflow,
        isWarmDisplayReflow: isProgrammaticContentReflow && programmaticReflow?.warm,
        isAboveVisibleAnchor: coldDisplayAnchorIndexRef.current !== null && item.index < coldDisplayAnchorIndexRef.current,
        hasReadingAnchor: !!element && readingAnchorRef.current?.row === element,
      })
    },
    [streamingTargetMessageId, virtualListItems]
  )

  const scheduleInitialScrollToEnd = useCallback((instance: Virtualizer<HTMLDivElement, Element>) => {
    if (!hasRows || virtualListItems.length === 0 || initialBottomPinnedChatRef.current === chatId) return
    if (!scrollRef.current) return
    if (initialScrollRafRef.current != null) return
    const now = performance.now()
    if (initialScrollStartedAtRef.current === 0) {
      initialScrollStartedAtRef.current = now
      initialScrollSettleUntilRef.current = now + INITIAL_SCROLL_TO_END_SETTLE_MS
    }

    initialScrollRafRef.current = requestAnimationFrame(() => {
      initialScrollRafRef.current = null
      const el = scrollRef.current
      if (!el || initialBottomPinnedChatRef.current === chatId) return

      const elapsed = performance.now() - initialScrollStartedAtRef.current
      const awaiting = tailRowAwaitingMeasureRef.current
      const tailRow = awaiting?.element
      if (awaiting && tailRow?.isConnected && elapsed <= INITIAL_SCROLL_TO_END_MAX_MS) {
        const index = Number(tailRow.dataset.virtualIndex)
        const measured = instance.itemSizeCache.get(instance.options.getItemKey(index))
        const height = tailRow.querySelector('[data-display-pending]') ? undefined : readMessageRowHeight(tailRow)
        // The old swipe can still reserve its height or retain extension DOM
        // until the next frame. Use the new height once a measurement agrees
        // with the displayed row, and give any queued unmount a frame to run.
        const measuredHeight = measured !== undefined && height !== undefined && Math.abs(measured - height) <= 1
          ? height : undefined
        if (measuredHeight === undefined || awaiting.height !== measuredHeight) {
          awaiting.height = measuredHeight
          scheduleInitialScrollToEnd(instance)
          return
        }
      }
      tailRowAwaitingMeasureRef.current = null

      const hasLastVirtualItem = instance.getVirtualItems().some((item) => item.index === instance.options.count - 1)
      const physicalDistanceFromEnd = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
      const isAtEnd = hasLastVirtualItem
        && instance.isAtEnd(SCROLL_END_THRESHOLD)
        && physicalDistanceFromEnd <= 1

      if (!isAtEnd && instance.getTotalSize() > el.clientHeight) {
        markPinned()
        instance.scrollToEnd({ behavior: 'auto' })
        recordScrollPosition()
      }

      const settled = isAtEnd && performance.now() >= initialScrollSettleUntilRef.current
      if (settled || elapsed > INITIAL_SCROLL_TO_END_MAX_MS) {
        // A late DOM insertion can re-open this session while the viewport is
        // still genuinely pinned. Do not keep polling once the initial paint
        // has been quiet long enough.
        initialBottomPinnedChatRef.current = chatId
        recordScrollPosition()
      } else {
        scheduleInitialScrollToEnd(instance)
      }
    })
  }, [chatId, hasRows, markPinned, recordScrollPosition, virtualListItems.length])

  const syncNativeScrollOffset = useCallback((instance: Virtualizer<HTMLDivElement, Element>) => {
    // Native scrolling reaches the DOM before its scroll event. Measure from
    // that live position so a relative height correction (and any clamp retry)
    // cannot overwrite the reader's latest scroll step with an older offset.
    // iOS deliberately holds corrections through touch momentum; its virtual
    // offset may differ from the DOM and must stay under TanStack's control.
    if (isCoarsePointer || /iP(hone|od|ad)/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 0)
      || !userUnpinnedRef.current || forcedScrollAnimationRef.current) return
    const el = scrollRef.current
    if (el && el.scrollTop >= 0 && el.scrollTop <= el.scrollHeight - el.clientHeight) {
      instance.scrollOffset = el.scrollTop
    }
  }, [isCoarsePointer])
  const syncNativeScrollOffsetRef = useRef(syncNativeScrollOffset)
  syncNativeScrollOffsetRef.current = syncNativeScrollOffset

  const rowVirtualizer = useVirtualizer({
    count: virtualListItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const item = virtualListItems[index]
      if (!item) return estimateSize
      switch (item.type) {
        case 'message':
          return estimateMessageSize(
            item.message,
            item.measureKey,
            visibleMessages.length - 1 - item.messageIndex,
          )
        case 'loadingOlder':
          return 44
        case 'progressBar':
          return 48
        case 'error':
          return 72
        case 'messageFooter':
        case 'bottom':
          return 1
      }
    },
    overscan: initialRangeWarm ? (isCoarsePointer ? 8 : 5) : 2,
    getItemKey,
    rangeExtractor,
    // TanStack gives end anchoring precedence over the per-row resize
    // predicate when the viewport is currently at the tail. Temporarily use
    // start anchoring for a user-controlled disclosure transition so that the
    // predicate above can keep the viewport stationary throughout the resize.
    anchorTo: editableFocusInList || collapsibleResizeActive ? 'start' : 'end',
    followOnAppend: editableFocusInList || collapsibleResizeActive ? false : true,
    // A large in-row correction can put scrollTop beyond the OLD virtual
    // end for one frame. Even a zero threshold would then force a second,
    // full-row correction. Keep prepend anchoring but disable end proximity
    // until the reader actually returns to the tail.
    scrollEndThreshold: userUnpinned ? -1 : SCROLL_END_THRESHOLD,
    paddingEnd: inputSafeZone,
    directDomUpdatesMode: 'position',
    scrollPaddingEnd: inputSafeZone,
    scrollToFn: scrollToVirtualOffset,
    directDomUpdates: true,
    // Measurement can synchronously commit a new virtual range, mounting or
    // removing rows watched by other observers. Keep that React commit out
    // of native resize delivery, including at stream completion.
    useAnimationFrameWithResizeObserver: true,
    measureElement: (element, entry, instance) => {
      const row = element as HTMLElement
      const heldHeight = warmDisplayMeasurementsRef.current?.measure(row)
      if (heldHeight !== undefined) return heldHeight
      if (row.querySelector('[data-display-pending]')) {
        // A hidden placeholder's CSS reservation may still reflect the last
        // React render. Direct DOM positioning can advance the size cache
        // without rendering again, so never measure that reservation back
        // into the model as though it were completed message content.
        const item = instance.measurementsCache[Number(row.dataset.virtualIndex)]
        if (item) return instance.itemSizeCache.get(item.key) ?? item.size
      }
      const height = readMessageRowHeight(row, entry)
      // The native viewport can advance between the scroll event and this
      // deferred observer frame. Classify the row and apply any correction
      // from that live offset, not the previous frame's. Do not rebase on
      // mount (prepend), or undo a write/clamp from earlier in this batch.
      if (entry && userUnpinnedRef.current) {
        const key = instance.options.getItemKey(Number(row.dataset.virtualIndex))
        if (instance.itemSizeCache.get(key) !== height
          && scrollRef.current?.scrollTop !== lastObservedScrollRef.current?.scrollTop) {
          syncNativeScrollOffset(instance)
        }
      }
      revealMeasuredMessageRow(row)
      return height
    },
    onChange: (instance, sync) => {
      if (!sync) scheduleInitialScrollToEnd(instance)
    },
  })

  const interruptForcedScroll = useCallback(() => {
    tailFollowRequestRef.current = null
    if (tailRowAwaitingMeasureRef.current) cancelInitialScrollToEnd()
    forcedScrollEnabledRef.current = false
    cancelForcedScroll()
    // Stop TanStack's measurement reconciliation as well as our animation,
    // so a later row resize cannot resume a navigation the user interrupted.
    rowVirtualizer.cancelScroll()
  }, [cancelForcedScroll, cancelInitialScrollToEnd, rowVirtualizer])

  // The core virtualizer exposes this as a mutable instance hook even though
  // the React wrapper's options type does not currently declare it.
  useLayoutEffect(() => {
    rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = shouldAdjustScrollPositionOnItemSizeChange
  }, [rowVirtualizer, shouldAdjustScrollPositionOnItemSizeChange])

  useEffect(() => cancelForcedScroll, [cancelForcedScroll])

  // DOM-driven rendering can complete after the first successful scrollToEnd:
  // display-regex output is asynchronous, HTML islands populate a shadow root,
  // and widget/image/font work changes a mounted row without changing message
  // data. Re-open the short initial settling window only while the user has
  // stayed pinned, so reading history is never pulled back to the bottom.
  const extendInitialBottomPin = useCallback(() => {
    const el = scrollRef.current
    if (!el || !hasRows || virtualListItems.length === 0) return
    if (!isPinnedRef.current || userUnpinnedRef.current) return

    const now = performance.now()
    const startedAt = initialScrollStartedAtRef.current
    const needsNewSession = initialBottomPinnedChatRef.current === chatId
      || startedAt === 0
      || now - startedAt > INITIAL_SCROLL_TO_END_MAX_MS

    if (needsNewSession) {
      initialBottomPinnedChatRef.current = null
      initialScrollStartedAtRef.current = now
      initialScrollSettleUntilRef.current = now + INITIAL_SCROLL_TO_END_RECHECK_MS
    } else {
      const deadline = startedAt + INITIAL_SCROLL_TO_END_MAX_MS
      initialScrollSettleUntilRef.current = Math.max(
        initialScrollSettleUntilRef.current,
        Math.min(deadline, now + INITIAL_SCROLL_TO_END_RECHECK_MS),
      )
    }

    scheduleInitialScrollToEnd(rowVirtualizer)
  }, [chatId, hasRows, rowVirtualizer, scheduleInitialScrollToEnd, virtualListItems.length])

  useLayoutEffect(() => {
    const previous = previousSwipeIdByMessageIdRef.current
    const next = new Map<string, number>()
    const tail = visibleMessages.at(-1)
    const now = performance.now()
    let tailSwipeChanged = false

    // A variant swap keeps its row key, so append-follow cannot detect it.
    // Remember which rows changed when their async measurements come back.
    for (const message of visibleMessages) {
      next.set(message.id, message.swipe_id)
      if (previous.has(message.id) && previous.get(message.id) !== message.swipe_id) {
        if (readingAnchorRef.current?.row?.dataset.messageId === message.id) {
          readingAnchorRef.current.pause(SWIPE_VARIANT_REFLOW_SETTLE_MS)
        }
        swipeVariantReflowUntilByMessageIdRef.current.set(message.id, now + SWIPE_VARIANT_REFLOW_SETTLE_MS)
        if (message === tail) tailSwipeChanged = true
      }
    }
    previousSwipeIdByMessageIdRef.current = next

    const streamingTail = isStreaming && !streamingPreserveSwipe && tail?.chat_id === chatId
      && tail.id === streamingTargetMessageId ? `${chatId}:${tail.id}` : null
    const streamingTailChanged = previousStreamingTailRef.current !== streamingTail
    previousStreamingTailRef.current = streamingTail
    const pending = tailFollowRequestRef.current
    const request = pending?.chatId === chatId && !pending.signal.aborted && tail
      && (pending.messageId === undefined || pending.messageId === tail.id) ? pending : null
    // A swipe generation starts optimistically on the old reply. Only follow
    // it once the selected swipe changes or the replacement starts streaming.
    const requestedFollow = request && (tailSwipeChanged || (request.after === 'regeneration'
      && streamingTail !== null && (request.messageId === undefined || streamingHasContent)))
    if (requestedFollow || (request?.after === 'regeneration' && streamingTailChanged && !isStreaming)) {
      tailFollowRequestRef.current = null
    }

    const followingReplacement = !request && (tailSwipeChanged || streamingTailChanged) && !userUnpinnedRef.current
    if ((requestedFollow || followingReplacement) && !hasInListEditableFocus() && !collapsibleResizeActive) {
      const item = virtualListItems.findLast(item => item.type === 'message')
      const row = item && rowVirtualizer.elementsCache.get(item.key)
      tailRowAwaitingMeasureRef.current = row instanceof HTMLElement ? { element: row } : null
      markPinned()
      extendInitialBottomPin()
    }
  }, [chatId, collapsibleResizeActive, extendInitialBottomPin, hasInListEditableFocus, isStreaming, markPinned,
    rowVirtualizer, streamingHasContent, streamingPreserveSwipe, streamingTargetMessageId, virtualListItems, visibleMessages])

  // A find result may point into history that has not been paged into the
  // virtual list yet. Pull complete batches immediately preceding the current
  // tail window until that persisted result is available. Keeping the loaded
  // window contiguous preserves the normal top-pagination assumptions.
  useEffect(() => {
    if (!findTarget) return

    const controller = new AbortController()
    async function loadTargetHistory(target: MessageJumpTarget) {
      function activeState() {
        const state = useStore.getState()
        return !controller.signal.aborted && state.activeChatId === chatId ? state : null
      }
      let state = activeState()
      if (!state) return
      const loaded = state.messages.find(message => message.id === target.id)
      if (loaded) {
        if (loaded.extra?._loom_inject) toast.info(t('modals:historySearch.missing'))
        return
      }
      // Bookmarked links carry only an ID. Resolve its current position cheaply
      // before paging, so a deleted message cannot trigger a whole-chat read.
      const targetIndex = target.index_in_chat ?? (await messagesApi.position(chatId, target.id, { signal: controller.signal })).index_in_chat
      // A result may have arrived on the server while the opening tail was in
      // flight. Refresh that tail once if it should already contain the ID.
      state = activeState()
      if (!state) return
      const persisted = state.messages.filter(message => !isLocalMessagePlaceholder(message.id))
      const first = getHistoryBoundary(persisted)
      if (!first || first.index_in_chat <= targetIndex) {
        const requestSnapshot = { ids: persisted.map(message => message.id), total: state.totalChatLength }
        const limit = Math.min(1000, Math.max(50, persisted.length))
        const tail = await messagesApi.list(chatId, { tail: true, limit }, { signal: controller.signal })
        const current = activeState()
        if (!current) return
        current.reconcileMessagesTail({ ...tail, requestSnapshot })
      }
      let previousBoundaryId: string | undefined
      while ((state = activeState())) {
        if (state.messages.some(message => message.id === target.id)) return
        const boundary = getHistoryBoundary(state.messages.filter(message => !isLocalMessagePlaceholder(message.id)))
        if (!boundary || boundary.id === previousBoundaryId || boundary.index_in_chat < targetIndex) break
        previousBoundaryId = boundary.id
        const limit = Math.min(1000, Math.max(50, boundary.index_in_chat - targetIndex + 10))
        const page = await messagesApi.before(chatId, { index: boundary.index_in_chat, id: boundary.id }, limit, { signal: controller.signal })
        const current = activeState()
        if (!current) return
        current.prependMessages(page.data)
        const match = page.data.find(message => message.id === target.id)
        if (match) {
          if (match.extra?._loom_inject) toast.info(t('modals:historySearch.missing'))
          return
        }
        if (!page.has_more || !page.data.length) break
      }
      if (activeState()) toast.info(t('modals:historySearch.missing'))
    }
    void loadTargetHistory(findTarget).catch(error => {
      if (!controller.signal.aborted) toast.error(t(error?.status === 404 ? 'modals:historySearch.missing' : 'modals:historySearch.failed'))
    })
    return () => controller.abort()
  }, [chatId, findTarget, t])

  // Once its row exists in the virtualizer, center the selected result and use
  // the app's established transient card highlight to make the destination
  // unmistakable without altering rendered Markdown or extension content.
  useEffect(() => {
    if (!findTarget || focusedFindRequestRef.current === findTarget.requestId) return

    const targetIndex = virtualListItems.findIndex((item) => (
      item.type === 'message' && item.message.id === findTarget.id
    ))
    if (targetIndex === -1) return

    const targetItem = virtualListItems[targetIndex]
    if (targetItem?.type === 'message') {
      const targetDepth = visibleMessages.length - 1 - targetItem.messageIndex
      const targetLongMessageEligible = isLongMessageCollapseEligible({
        enabled: longMessageCollapseEnabled,
        includeUserMessages: longMessageCollapseUserMessages,
        isUser: targetItem.message.is_user,
        depth: targetDepth,
        collapseDepth: longMessageCollapseDepth,
        chatId,
        messageId: targetItem.message.id,
      })
      if (targetLongMessageEligible) {
        const store = useStore.getState()
        const key = longMessageExpansionKey(chatId, findTarget.id)
        if (!store.expandedLongMessageKeys.includes(key)) {
          store.setLongMessageExpanded(chatId, findTarget.id, true)
          return
        }
      }
    }

    focusedFindRequestRef.current = findTarget.requestId
    cancelInitialScrollToEnd()
    suppressKeyboardRepin(1200)
    markUserUnpinned()
    beginForcedScroll()
    rowVirtualizer.scrollToIndex(targetIndex, { align: 'center', behavior: 'smooth' })

    const store = useStore.getState()
    store.setHighlightedMessageId(findTarget.id)
    if (findHighlightTimerRef.current != null) {
      window.clearTimeout(findHighlightTimerRef.current)
    }
    findHighlightTimerRef.current = window.setTimeout(() => {
      const current = useStore.getState()
      if (current.highlightedMessageId === findTarget.id) {
        current.setHighlightedMessageId(null)
      }
      findHighlightTimerRef.current = null
    }, 1700)
  }, [
    beginForcedScroll,
    cancelInitialScrollToEnd,
    chatId,
    findTarget,
    longMessageCollapseDepth,
    longMessageCollapseEnabled,
    longMessageCollapseUserMessages,
    markUserUnpinned,
    rowVirtualizer,
    suppressKeyboardRepin,
    visibleMessages.length,
    virtualListItems,
  ])

  useEffect(() => () => {
    if (findHighlightTimerRef.current != null) {
      window.clearTimeout(findHighlightTimerRef.current)
    }
  }, [])

  const measureMountedRows = useCallback(() => {
    const el = scrollRef.current
    if (!el) return

    const rows = el.querySelectorAll<HTMLElement>('[data-virtual-index]')
    for (const row of rows) {
      rowVirtualizer.measureElement(row)
    }
  }, [rowVirtualizer])

  useEffect(() => {
    let pendingRaf = 0
    let settleTimer = 0
    let lastWidth = scrollRef.current?.clientWidth ?? window.innerWidth
    let lastUiScale = getUiScale()
    let lastFontScale = getFontScale()

    const scheduleMountedMeasure = () => {
      if (!pendingRaf) {
        pendingRaf = requestAnimationFrame(() => {
          pendingRaf = 0
          measureMountedRows()
        })
      }

      if (settleTimer) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        measureMountedRows()
      }, 180)
    }

    const handleResize = () => {
      // estimateMessageSize derives only from column width. A height-only
      // resize (mobile soft keyboard open/close) leaves every estimate valid,
      // so wiping the measured-height cache there forces every row back onto
      // the heuristic estimate. Measure mounted rows in-place instead of
      // invalidating the whole list; newly mounted rows measure themselves.
      const nextWidth = scrollRef.current?.clientWidth ?? window.innerWidth
      const nextUiScale = getUiScale()
      const nextFontScale = getFontScale()
      if (nextWidth === lastWidth && nextUiScale === lastUiScale && nextFontScale === lastFontScale) return
      lastWidth = nextWidth
      lastUiScale = nextUiScale
      lastFontScale = nextFontScale
      scheduleMountedMeasure()
    }

    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
      if (pendingRaf) cancelAnimationFrame(pendingRaf)
      if (settleTimer) window.clearTimeout(settleTimer)
    }
  }, [measureMountedRows])

  const virtualItems = rowVirtualizer.getVirtualItems()

  // Trigger the chat-load fade-in once the virtualizer has real rows AND the
  // display pipeline has settled. The warm-range commit is part of
  // that pipeline: it mounts the neighboring rows whose regex/interceptor
  // work otherwise used to begin just after the cold range had revealed.
  // Require one quiet interval and re-check after the final two layout frames
  // so a preprocess -> regex or tag -> widget handoff cannot reveal in the
  // transient zero-work gap between stages.
  const hasPopulated = virtualItems.some((item) => virtualListItems[item.index]?.type === 'message')
  const canSettleInitialDisplay = hasPopulated && initialRangeWarm
  useEffect(() => {
    if (hasFadedInRef.current || !canSettleInitialDisplay) return
    let cancelled = false
    let pollTimer: number | null = null
    let firstFrame: number | null = null
    let secondFrame: number | null = null
    let settledSince: number | null = null
    const startedAt = Date.now()
    const schedulePoll = (delay = CHAT_REVEAL_SETTLE_POLL_MS) => {
      pollTimer = window.setTimeout(poll, delay)
    }
    const dispatchPopulated = (force: boolean) => {
      firstFrame = requestAnimationFrame(() => {
        firstFrame = null
        secondFrame = requestAnimationFrame(() => {
          secondFrame = null
          if (cancelled) return

          // Work may have registered while React committed the final rows.
          // Drop back into the quiet-period check instead of revealing an
          // intermediate frame. The hard-cap path remains deliberately bound.
          if (!force && !isChatDisplaySettled(chatId)) {
            settledSince = null
            schedulePoll(0)
            return
          }

          // Commit the delivered flag with the event. Chat hydration can
          // temporarily clear the virtual rows during these two frames; its
          // effect cleanup cancels this dispatch, and the next populated render
          // must still be allowed to try again.
          hasFadedInRef.current = true
          window.dispatchEvent(new CustomEvent('lumiverse:chat-items-populated', { detail: { chatId } }))
        })
      })
    }
    function poll() {
      if (cancelled) return
      const settled = isChatDisplaySettled(chatId)
      const now = Date.now()
      const elapsedMs = now - startedAt
      const timedOut = elapsedMs >= CHAT_REVEAL_SETTLE_CAP_MS
      if (timedOut) {
        if (!settled) {
          const detail = { elapsedMs, ...getChatDisplaySettleDiagnostics(chatId) }
          console.warn('[ChatDisplaySettle] Reveal reached settle cap', detail)
          window.dispatchEvent(new CustomEvent('lumiverse:chat-display-settle-timeout', { detail }))
        }
        dispatchPopulated(true)
        return
      }

      if (!settled) {
        settledSince = null
        schedulePoll()
        return
      }

      settledSince ??= now
      const quietForMs = now - settledSince
      if (quietForMs < CHAT_REVEAL_SETTLE_QUIET_MS) {
        schedulePoll(Math.min(
          CHAT_REVEAL_SETTLE_POLL_MS,
          CHAT_REVEAL_SETTLE_QUIET_MS - quietForMs,
        ))
        return
      }

      dispatchPopulated(false)
    }
    poll()
    return () => {
      cancelled = true
      if (pollTimer !== null) window.clearTimeout(pollTimer)
      if (firstFrame !== null) cancelAnimationFrame(firstFrame)
      if (secondFrame !== null) cancelAnimationFrame(secondFrame)
    }
  }, [canSettleInitialDisplay, chatId, interceptorRegistryVersion])

  // Streaming completion preserves a reading anchor when away from the tail.
  const isStreamingRef = useRef(isStreaming)
  const streamEndSettleUntilRef = useRef(0)
  const reflowAnchorRef = useRef<{ el: HTMLElement; top: number } | null>(null)
  const settleRafRef = useRef(0)
  const STREAM_END_SETTLE_MS = 1200
  const SCROLLED_UP_EPSILON = 24

  const captureReflowAnchor = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      reflowAnchorRef.current = null
      return
    }
    const sRect = el.getBoundingClientRect()
    // Skip images/islands/widgets as they are the reflow, so they make a useless anchor.
    const blocks = el.querySelectorAll<HTMLElement>(
      '[data-virtual-index] :is(p,li,blockquote,h1,h2,h3,h4,h5,h6,pre)',
    )
    let anchor: HTMLElement | null = null
    for (const b of blocks) {
      if (b.closest('img,svg,video,canvas,iframe,[data-spindle-mount],[class*="_htmlIsland_"],[class*="_inlineImage_"]')) continue
      if (b.querySelector('img,svg,video,canvas,iframe')) continue
      if (!b.textContent?.trim()) continue
      const r = b.getBoundingClientRect()
      if (r.height < 8) continue
      if (r.top >= sRect.top - 2 && r.top < sRect.bottom) {
        anchor = b
        break
      }
    }
    reflowAnchorRef.current = anchor
      ? { el: anchor, top: anchor.getBoundingClientRect().top }
      : null
  }, [])

  const restoreReflowAnchor = useCallback(() => {
    const anchor = reflowAnchorRef.current
    const el = scrollRef.current
    if (!anchor || !el || !anchor.el.isConnected) return
    const delta = (anchor.el.getBoundingClientRect().top - anchor.top) / getUiScale()
    if (Math.abs(delta) < 1) return
    el.scrollTop += delta
    markProgrammaticScroll(el)
    lastScrollTopRef.current = el.scrollTop
    lastScrollHeightRef.current = el.scrollHeight
  }, [markProgrammaticScroll])

  // A one-shot correction misses the progressive reflow (deferred render,
  // async image loads) and leaves a visible bounce.
  const runSettleLoop = useCallback(() => {
    if (settleRafRef.current) cancelAnimationFrame(settleRafRef.current)
    const tick = () => {
      if (isPinnedRef.current || performance.now() >= streamEndSettleUntilRef.current || !reflowAnchorRef.current) {
        settleRafRef.current = 0
        return
      }
      restoreReflowAnchor()
      settleRafRef.current = requestAnimationFrame(tick)
    }
    settleRafRef.current = requestAnimationFrame(tick)
  }, [restoreReflowAnchor])

  useEffect(() => () => {
    if (settleRafRef.current) cancelAnimationFrame(settleRafRef.current)
  }, [])

  const pinToBottomIfNeeded = useCallback((el: HTMLElement) => {
    if (hasInListEditableFocus()) return
    if (tailRowAwaitingMeasureRef.current?.element.isConnected) return
    if (rowVirtualizer.getTotalSize() <= el.clientHeight) return
    // WebKit can clamp the DOM position before the virtualizer receives its
    // scroll event. Its cached offset may still claim we are at the end.
    if (el.scrollHeight - el.clientHeight - el.scrollTop <= 1) return
    markPinned()
    isProgrammaticScrollRef.current = true
    programmaticScrollTargetRef.current = null
    rowVirtualizer.scrollToEnd({ behavior: 'auto' })
    requestAnimationFrame(() => {
      const latest = scrollRef.current
      if (!latest) return
      lastScrollTopRef.current = latest.scrollTop
      lastScrollHeightRef.current = latest.scrollHeight
    })
  }, [hasInListEditableFocus, markPinned, rowVirtualizer])

  // Newly mounted rows can replace their estimates during keyboard movement.
  // TanStack defers iOS resize corrections while it sees scrolling, including
  // our own keyboard follow. Observe the actual content size to keep a pinned
  // tail visible in that same paint instead of correcting after motion stops.
  useLayoutEffect(() => {
    if (!document.documentElement.hasAttribute('data-ios-pwa')) return
    const el = scrollRef.current
    const content = el?.querySelector<HTMLElement>(`.${styles.virtualSpace}`)
    if (!el || !content) return

    const observer = new ResizeObserver(() => {
      if (!isPinnedRef.current || userUnpinnedRef.current) return
      if (hasInListEditableFocus() || touchYRef.current != null) return
      if (performance.now() < keyboardRepinSuppressedUntilRef.current) return
      pinToBottomIfNeeded(el)
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [hasInListEditableFocus, pinToBottomIfNeeded])

  if (isStreamingRef.current && !isStreaming) {
    const el = scrollRef.current
    const distFromBottom = el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0
    if (el && !isPinnedRef.current && distFromBottom > SCROLLED_UP_EPSILON && !readingAnchorRef.current?.row) {
      streamEndSettleUntilRef.current = performance.now() + STREAM_END_SETTLE_MS
      readingAnchorRef.current?.pause(STREAM_END_SETTLE_MS + 1)
      captureReflowAnchor()
      runSettleLoop()
    } else {
      streamEndSettleUntilRef.current = 0
    }
  }
  isStreamingRef.current = isStreaming

  useLayoutEffect(() => {
    const list = scrollRef.current
    if (!list) return
    const anchor = createMessageReadingAnchor(list, {
      scale: getUiScale,
      canAnchor: row => {
        if (isPinnedRef.current || forcedScrollAnimationRef.current || touchYRef.current != null
          || hasInListEditableFocus() || performance.now() < streamEndSettleUntilRef.current) return false
        const id = row.dataset.messageId
        return !!id && performance.now() >= (swipeVariantReflowUntilByMessageIdRef.current.get(id) ?? 0)
          && (recentCollapsibleToggleMessageIdRef.current !== id || performance.now() > recentCollapsibleToggleUntilRef.current)
      },
      adjust: delta => {
        const before = list.scrollTop
        list.scrollTop = before + delta
        markProgrammaticScroll(list)
        recordScrollPosition()
        syncNativeScrollOffsetRef.current(rowVirtualizer)
        return list.scrollTop - before
      },
    })
    readingAnchorRef.current = anchor
    return () => {
      anchor.dispose()
      readingAnchorRef.current = null
    }
  }, [chatId, hasInListEditableFocus, markProgrammaticScroll, recordScrollPosition, rowVirtualizer])

  const scrollToHistoryBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current
    if (!el || virtualListItems.length === 0) return
    if (rowVirtualizer.getTotalSize() <= el.clientHeight) return

    markPinned()
    // Smooth scroll emits a stream of events with no single target
    // position — consume the first one unconditionally (null target).
    isProgrammaticScrollRef.current = true
    programmaticScrollTargetRef.current = null
    if (behavior === 'smooth') beginForcedScroll()
    rowVirtualizer.scrollToEnd({ behavior })
  }, [beginForcedScroll, markPinned, rowVirtualizer, virtualListItems.length])

  // The route changes before the async tail request resolves, so wait until
  // this chat's first loaded rows are present before asking TanStack to land at
  // the end. End anchoring handles later dynamic growth from there.
  useLayoutEffect(() => {
    if (!hasRows || initialBottomPinnedChatRef.current === chatId) return

    const el = scrollRef.current
    if (!el || virtualListItems.length === 0) return

    scheduleInitialScrollToEnd(rowVirtualizer)
  }, [chatId, hasRows, rowVirtualizer, scheduleInitialScrollToEnd, virtualListItems.length])

  // Watch only the short chat-load window for content that changes outside the
  // message data flow. This catches async display-regex replacements, normal
  // DOM insertions, and open shadow roots used by HTML islands. The row
  // ResizeObserver follows currently mounted rows through the fragment ref.
  // TanStack owns long-term measurement; this observer only re-arms the
  // initial bottom pin before the user has expressed a scroll preference.
  useEffect(() => {
    if (!hasRows || isStreaming) return

    const list = scrollRef.current
    const rows = virtualRowsRef.current
    if (!list || !rows) return

    let stopped = false
    let pendingRaf = 0
    let watchTimer = 0
    const observedShadows = new WeakSet<ShadowRoot>()
    const rowResizeObserver = new ResizeObserver(scheduleCheck)
    const domObserver = new MutationObserver(scheduleCheck)

    const observeIslandRoots = () => {
      for (const island of list.querySelectorAll<HTMLElement>('[data-lumiverse-html-island]')) {
        const shadow = island.shadowRoot
        if (!shadow || observedShadows.has(shadow)) continue
        observedShadows.add(shadow)
        // A host's ResizeObserver sees the resulting size change, while this
        // catches the mutation early enough to extend the quiet settle window.
        domObserver.observe(shadow, { childList: true, subtree: true, characterData: true })
      }
    }

    function scheduleCheck() {
      if (stopped || pendingRaf) return
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = 0
        if (stopped) return
        observeIslandRoots()
        extendInitialBottomPin()
      })
    }

    domObserver.observe(list, { childList: true, subtree: true, characterData: true })
    rows.observeUsing(rowResizeObserver)
    observeIslandRoots()
    scheduleCheck()

    const stop = () => {
      if (stopped) return
      stopped = true
      domObserver.disconnect()
      rows.unobserveUsing(rowResizeObserver)
      rowResizeObserver.disconnect()
      if (pendingRaf) cancelAnimationFrame(pendingRaf)
      if (watchTimer) window.clearTimeout(watchTimer)
    }

    watchTimer = window.setTimeout(stop, INITIAL_LOAD_DOM_WATCH_MS)
    return stop
  }, [chatId, extendInitialBottomPin, hasRows, isStreaming])

  const BOTTOM_REPIN_EPSILON = SCROLL_END_THRESHOLD
  const EXPLICIT_BOTTOM_REPIN_EPSILON = 2

  const recoverTailVoid = useCallback(() => {
    if (!isPinnedRef.current) return false
    if (hasInListEditableFocus()) return false
    if (tailRowAwaitingMeasureRef.current?.element.isConnected) return false

    const el = scrollRef.current
    if (!el || virtualListItems.length === 0) return false

    const items = rowVirtualizer.getVirtualItems()
    const lastItem = items[items.length - 1]
    const lastIndex = virtualListItems.length - 1
    if (!lastItem || lastItem.index !== lastIndex) return false

    const lastRow = el.querySelector<HTMLElement>(`[data-virtual-index="${lastIndex}"]`)
    if (!lastRow) return false

    const rowRect = lastRow.getBoundingClientRect()
    const scrollRect = el.getBoundingClientRect()
    const actualContentBottom = el.scrollTop + ((rowRect.bottom - scrollRect.top) / getUiScale())
    // The chat tail intentionally reserves virtual padding for the floating
    // input / keyboard safe zone. Treat that padding as real tail space here;
    // otherwise the "void recovery" path mistakes the keyboard gap for a
    // broken layout and yanks the list back behind the input bar.
    const paddedContentBottom = actualContentBottom + inputSafeZone
    const viewportBottom = el.scrollTop + el.clientHeight
    const voidThreshold = Math.max(180, el.clientHeight * 0.55)

    if (viewportBottom <= paddedContentBottom + voidThreshold) return false

    const visibleRows = el.querySelectorAll<HTMLElement>('[data-virtual-index]')
    for (const row of visibleRows) {
      rowVirtualizer.measureElement(row)
    }

    const nextScrollTop = Math.max(0, paddedContentBottom - el.clientHeight)
    el.scrollTop = nextScrollTop
    markProgrammaticScroll(el)
    lastScrollTopRef.current = el.scrollTop
    lastScrollHeightRef.current = el.scrollHeight
    markPinned()
    return true
  }, [hasInListEditableFocus, inputSafeZone, markPinned, markProgrammaticScroll, rowVirtualizer, virtualListItems.length])

  const updatePinState = useCallback((scrollTop: number, scrollHeight: number, clientHeight: number) => {
    const distance = scrollHeight - scrollTop - clientHeight
    const shouldPin = shouldPinMessageListTail({
      distanceFromEnd: distance,
      userHasUnpinned: userUnpinnedRef.current,
      bottomRepinEpsilon: BOTTOM_REPIN_EPSILON,
      explicitBottomRepinEpsilon: EXPLICIT_BOTTOM_REPIN_EPSILON,
    })
    if (shouldPin) markPinned()
    else isPinnedRef.current = false
  }, [markPinned, BOTTOM_REPIN_EPSILON, EXPLICIT_BOTTOM_REPIN_EPSILON])

  // Upward user scrolling disables follow. Layout-driven scroll clamping must
  // preserve that intent when keyboard padding or the viewport shrinks.
  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return

    if (recoverTailVoid()) return

    const position = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
    const rangeClamped = isMessageListScrollRangeClamp(lastObservedScrollRef.current, position)
    lastObservedScrollRef.current = position

    const deltaTop = el.scrollTop - lastScrollTopRef.current
    lastScrollTopRef.current = el.scrollTop

    if (isProgrammaticScrollRef.current) {
      const target = programmaticScrollTargetRef.current
      isProgrammaticScrollRef.current = false
      programmaticScrollTargetRef.current = null
      // Only swallow the event when the position matches the programmatic
      // write. A mismatch means a native scroll (user touch, Safari caret
      // reveal) arrived first — fall through so it can unpin normally.
      if (target == null || Math.abs(el.scrollTop - target) <= 2) return
    }

    if (streamEndSettleUntilRef.current !== 0) {
      streamEndSettleUntilRef.current = 0
      reflowAnchorRef.current = null
    }
    readingAnchorRef.current?.pause()

    if (rangeClamped) {
      if (!userUnpinnedRef.current) updatePinState(el.scrollTop, el.scrollHeight, el.clientHeight)
    } else if (deltaTop < 0) {
      suppressKeyboardRepin(1200)
      cancelInitialScrollToEnd()
      markUserUnpinned()
      suppressNextPinUpdateRef.current = false
    } else if (!suppressNextPinUpdateRef.current) {
      updatePinState(el.scrollTop, el.scrollHeight, el.clientHeight)
    } else {
      suppressNextPinUpdateRef.current = false
    }

    const topLoadThreshold = getTopLoadThreshold(el.clientHeight, isCoarsePointer)
    const effectiveScrollTop = el.scrollTop

    if (effectiveScrollTop > topLoadThreshold) {
      topLoadArmedRef.current = true
    }

    if (effectiveScrollTop <= topLoadThreshold && topLoadArmedRef.current && hasMore && !loadingOlder) {
      topLoadArmedRef.current = false
      loadMore()
    }
  }, [cancelInitialScrollToEnd, hasMore, isCoarsePointer, loadingOlder, loadMore, markUserUnpinned, recoverTailVoid, suppressKeyboardRepin, updatePinState])

  const handleWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    readingAnchorRef.current?.pause()
    interruptForcedScroll()
    suppressKeyboardRepin(1000)
    if (event.deltaY < -30) {
      cancelInitialScrollToEnd()
      markUserUnpinned()
      suppressNextPinUpdateRef.current = true
    }
  }, [cancelInitialScrollToEnd, interruptForcedScroll, markUserUnpinned, suppressKeyboardRepin])

  const handleTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
    readingAnchorRef.current?.clear()
    interruptForcedScroll()
    suppressKeyboardRepin(1000)
    touchYRef.current = event.touches[0]?.clientY ?? null
  }, [interruptForcedScroll, suppressKeyboardRepin])

  const handlePointerDown = useCallback((_event: PointerEvent<HTMLDivElement>) => {
    readingAnchorRef.current?.pause()
    // Native smooth scroll cancels as soon as a user grabs the list. Mirror
    // that behaviour for the retargetable animation so a drag or scrollbar
    // click always wins over a forced navigation.
    interruptForcedScroll()
  }, [interruptForcedScroll])

  const handleTouchMove = useCallback((event: TouchEvent<HTMLDivElement>) => {
    const previousY = touchYRef.current
    const nextY = event.touches[0]?.clientY ?? null
    if (previousY != null && nextY != null && nextY > previousY + 10) {
      suppressKeyboardRepin(1200)
      cancelInitialScrollToEnd()
      markUserUnpinned()
      suppressNextPinUpdateRef.current = true
    }
    touchYRef.current = nextY
  }, [cancelInitialScrollToEnd, markUserUnpinned, suppressKeyboardRepin])

  const handleTouchEnd = useCallback(() => {
    touchYRef.current = null
    readingAnchorRef.current?.pause()
  }, [])

  // TanStack's end anchoring owns prepend stability. This effect now only
  // consumes the pagination flag, warms the mounted range, and keeps loader
  // state/bookkeeping in sync.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return

    if (justPrependedRef.current) {
      isPrependingRef.current = true
      justPrependedRef.current = false
      warmMobileRange(900)
      isPrependingRef.current = false
    }

    lastScrollHeightRef.current = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop

    const topLoadThreshold = getTopLoadThreshold(el.clientHeight, isCoarsePointer)
    const effectiveScrollTop = el.scrollTop

    if (effectiveScrollTop > topLoadThreshold) {
      topLoadArmedRef.current = true
    }

    // If the viewport is still effectively unfilled after prepending a page,
    // fetch one more page without waiting for another user scroll.
    if (!loadingOlder && hasMore && el.scrollHeight <= el.clientHeight + TOP_LOAD_THRESHOLD) {
      topLoadArmedRef.current = false
      requestAnimationFrame(() => {
        loadMore()
      })
    }
  }, [virtualItems, justPrependedRef, hasMore, isCoarsePointer, loadingOlder, loadMore, warmMobileRange])

  // iOS standalone PWAs keep the list height fixed while the keyboard grows
  // only the bottom safe zone. Follow its measured animation frames before
  // paint; delayed corrections would move the list again after the keyboard
  // settles. User interaction and in-list editors retain scroll ownership.
  useLayoutEffect(() => {
    const previousSafeZone = lastInputSafeZoneRef.current
    lastInputSafeZoneRef.current = inputSafeZone

    if (previousSafeZone === inputSafeZone) return
    if (!document.documentElement.hasAttribute('data-ios-pwa')) return
    if (!isPinnedRef.current) return
    if (hasInListEditableFocus()) return
    if (touchYRef.current != null) return
    if (performance.now() < keyboardRepinSuppressedUntilRef.current) return

    const el = scrollRef.current
    if (el) pinToBottomIfNeeded(el)
  }, [
    hasInListEditableFocus,
    inputSafeZone,
    pinToBottomIfNeeded,
  ])

  useEffect(() => {
    const handleScrollToBottom = (event: Event) => {
      const request: ChatTailFollowRequest | undefined = event instanceof CustomEvent ? event.detail : undefined
      if (!request?.after) {
        cancelInitialScrollToEnd()
        scrollToHistoryBottom('smooth')
        return
      }
      if (request.chatId !== chatId || hasInListEditableFocus()) return
      interruptForcedScroll()
      cancelInitialScrollToEnd()
      recordScrollPosition()
      tailFollowRequestRef.current = request
    }
    window.addEventListener(CHAT_SCROLL_TO_BOTTOM_EVENT, handleScrollToBottom)
    return () => window.removeEventListener(CHAT_SCROLL_TO_BOTTOM_EVENT, handleScrollToBottom)
  }, [cancelInitialScrollToEnd, chatId, hasInListEditableFocus, interruptForcedScroll, recordScrollPosition, scrollToHistoryBottom])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const queue = createWarmDisplayMeasurementQueue(row => {
      if (!el.contains(row) || row.querySelector('[data-display-pending]')) return
      const index = Number(row.dataset.virtualIndex)
      if (!Number.isInteger(index) || index < 0 || index >= rowVirtualizer.options.count) return
      const key = rowVirtualizer.options.getItemKey(index)
      if (rowVirtualizer.elementsCache.get(key) !== row) return
      syncNativeScrollOffsetRef.current(rowVirtualizer)
      rowVirtualizer.resizeItem(index, readMessageRowHeight(row))
    })
    warmDisplayMeasurementsRef.current = queue
    return () => {
      queue.dispose()
      if (warmDisplayMeasurementsRef.current === queue) warmDisplayMeasurementsRef.current = null
    }
  }, [chatId, rowVirtualizer])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const LAYOUT_MEASURE_DEBOUNCE_MS = 80
    let layoutTimer = 0
    let settleTimer = 0
    const revealQueue = createMessageRowRevealQueue((row, height) => {
      // This batch runs after commit, when TanStack has written any pending
      // prepend anchor. Rebasing in a child ref would erase that anchor.
      syncNativeScrollOffset(rowVirtualizer)
      rowVirtualizer.resizeItem(Number(row.dataset.virtualIndex), height)
    }, {
      beforeResize() {
        coldDisplayAnchorIndexRef.current = null
        if (isPinnedRef.current) return
        const viewport = el.getBoundingClientRect()
        for (const row of el.querySelectorAll<HTMLElement>('[data-item-type="message"]')) {
          if (row.hasAttribute(MESSAGE_ROW_MEASURING_ATTRIBUTE) || row.querySelector('[data-display-pending]')) continue
          const rect = row.getBoundingClientRect()
          if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue
          coldDisplayAnchorIndexRef.current = Number(row.dataset.virtualIndex)
          break
        }
      },
      afterResize() { coldDisplayAnchorIndexRef.current = null },
    })
    // Effect replay or a streaming-state change can replace a queued batch.
    // Adopt its still-mounted rows so an equal-height completion cannot stay
    // hidden waiting for a ResizeObserver notification that will never fire.
    for (const row of el.querySelectorAll<HTMLElement>(`[${MESSAGE_ROW_MEASURING_ATTRIBUTE}]`)) {
      revealQueue.schedule(row)
    }

    const handleMessageContentLayout = (event: Event) => {
      const target = event.target
      const pendingRow = target instanceof Element
        ? target.closest<HTMLElement>('[data-virtual-index]')
        : null

      // Finalized messages can re-render after the first bottom landing when
      // display regexes, HTML islands, or widgets finish their async work.
      // Keep the load session alive only if the user is still at the tail.
      if (!isStreaming) extendInitialBottomPin()

      if (pendingRow && shouldPreserveScrollAnchorForLayout(event)) {
        if (!isPinnedRef.current) readingAnchorRef.current?.contentChanged(pendingRow)
        const messageId = pendingRow.dataset.messageId
        if (messageId) {
          const warm = !pendingRow.hasAttribute(MESSAGE_ROW_MEASURING_ATTRIBUTE)
          programmaticReflowByRowRef.current.set(pendingRow, {
            until: performance.now() + PROGRAMMATIC_CONTENT_REFLOW_SETTLE_MS,
            warm,
          })
          if (warm && pendingRow.querySelector('[data-display-pending]')) {
            const index = Number(pendingRow.dataset.virtualIndex)
            if (Number.isInteger(index) && index >= 0 && index < rowVirtualizer.options.count) {
              const key = rowVirtualizer.options.getItemKey(index)
              const height = rowVirtualizer.itemSizeCache.get(key)
              if (height !== undefined && rowVirtualizer.elementsCache.get(key) === pendingRow) {
                // Direct DOM sizing can be newer than React's last estimate.
                // Reserve the actual rendered height until the atomic swap.
                pendingRow.style.setProperty('--message-row-reserved-height', `${height}px`)
                if (!isPinnedRef.current) warmDisplayMeasurementsRef.current?.begin(pendingRow, height)
              }
            }
          } else {
            pendingRow.style.removeProperty('--message-row-reserved-height')
          }
        }
      }

      if (pendingRow && isMessageDisplayReadyLayout(event)) {
        if (!warmDisplayMeasurementsRef.current?.ready(pendingRow)) revealQueue.schedule(pendingRow)
      } else if (pendingRow) {
        // Streaming can take over a pending display without a ready signal.
        warmDisplayMeasurementsRef.current?.measure(pendingRow)
      }

      // The row observer already batches actual size changes. Don't measure
      // again on each media load or re-read the last event's arbitrary row.
      if (layoutTimer) window.clearTimeout(layoutTimer)
      layoutTimer = window.setTimeout(() => {
        layoutTimer = 0
        // End anchoring and the iOS content-size observer follow growing rows.
        // recoverTailVoid remains a safety net for drifting measurements.
        if (recoverTailVoid()) return
        if (settleTimer) window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(() => {
          settleTimer = 0
          recoverTailVoid()
        }, LAYOUT_MEASURE_DEBOUNCE_MS)
      }, LAYOUT_MEASURE_DEBOUNCE_MS)
    }

    el.addEventListener(MESSAGE_CONTENT_LAYOUT_EVENT, handleMessageContentLayout)
    return () => {
      revealQueue.dispose()
      el.removeEventListener(MESSAGE_CONTENT_LAYOUT_EVENT, handleMessageContentLayout)
      if (layoutTimer) window.clearTimeout(layoutTimer)
      if (settleTimer) window.clearTimeout(settleTimer)
    }
  }, [extendInitialBottomPin, isStreaming, recoverTailVoid, rowVirtualizer, syncNativeScrollOffset])

  return (
    <div
      data-component="MessageList"
      className={styles.list}
      ref={scrollRef}
      onScroll={handleScroll}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      data-chat-scroll="true"
      data-group-chat={isGroupChat || undefined}
    >
      <span data-spindle-mount="chat_stream_before" data-spindle-scope={`chat:${chatId}:stream-before`} style={{ display: 'contents' }} />
      {isGroupChat && <GroupChatMemberBar chatId={chatId} />}
      {!hasRows && (
        <span data-spindle-mount="chat_empty_state" data-spindle-scope={`chat:${chatId}:empty`} style={{ display: 'contents' }} />
      )}
      <div
        ref={rowVirtualizer.containerRef}
        className={styles.virtualSpace}
      >
        <Fragment ref={virtualRowsRef}>
          {virtualItems.map((virtualRow) => {
            const item = virtualListItems[virtualRow.index]
            if (!item) return null

            let content: ReactNode = null
            let messageId: string | undefined
            let messageIndex: number | undefined
            let measureKey: string | undefined

            switch (item.type) {
              case 'loadingOlder':
                content = <div className={styles.loadingOlder}>{t('messageList.loadingOlder')}</div>
                break
              case 'message':
                messageId = item.message.id
                messageIndex = item.messageIndex
                measureKey = item.measureKey
                content = (
                  <MessageCard
                    message={item.message}
                    chatId={chatId}
                    depth={visibleMessages.length - 1 - item.messageIndex}
                    findQuery={findQuery}
                  />
                )
                break
              case 'progressBar':
                content = <GroupChatProgressBar />
                break
              case 'error':
                content = (
                  <div className={styles.errorBubble}>
                    <span className={styles.errorLabel}>{t('messageList.generationFailed')}</span> {item.error}
                  </div>
                )
                break
              case 'messageFooter':
                content = <div data-spindle-mount="message_footer" />
                break
              case 'bottom':
                content = <div ref={bottomRef} />
                break
            }

            return (
              <VirtualRow
                key={virtualRow.key}
                virtualIndex={virtualRow.index}
                estimatedHeight={virtualRow.size}
                itemType={item.type}
                messageIndex={messageIndex}
                messageId={messageId}
                measureKey={measureKey}
                styleMode={styleMode}
                measureElement={rowVirtualizer.measureElement}
              >
                {content}
              </VirtualRow>
            )
          })}
        </Fragment>
      </div>
      <span data-spindle-mount="chat_stream_after" data-spindle-scope={`chat:${chatId}:stream-after`} style={{ display: 'contents' }} />
    </div>
  )
}

interface VirtualRowProps {
  virtualIndex: number
  estimatedHeight: number
  itemType: VirtualListItem['type']
  messageIndex?: number
  messageId?: string
  measureKey?: string
  styleMode?: 'bounded' | 'extension-relaxed'
  measureElement: (el: Element | null) => void
  children: ReactNode
}

const VirtualRow = memo(function VirtualRow({ virtualIndex, estimatedHeight, itemType, messageIndex, messageId, measureKey, styleMode, measureElement, children }: VirtualRowProps) {
  const elRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = elRef.current
    if (!el) return

    // Register once; the border-box observer owns subsequent media resizes.
    // A deferred ResizeObserver notification must not expose a new row's
    // header at its estimated position before the body has been measured.
    el.setAttribute(MESSAGE_ROW_MEASURING_ATTRIBUTE, '')
    measureElement(el)
    if (el.hasAttribute(MESSAGE_ROW_MEASURING_ATTRIBUTE) && !el.querySelector('[data-display-pending]')) {
      // Cache hits can mount while TanStack skips synchronous scroll-time
      // measurements. Complete those in the same pre-paint batch as async
      // display results, rather than leaving a blank row for an extra frame.
      dispatchMessageContentLayout(el, { displayReady: true })
    }

    return () => measureElement(null)
  }, [measureElement])

  const relaxed = styleMode === 'extension-relaxed'
  return (
    <div
      ref={elRef}
      data-virtual-index={virtualIndex}
      data-item-type={itemType}
      data-index={virtualIndex}
      data-message-index={messageIndex}
      data-message-id={messageId}
      data-measure-key={measureKey}
      data-style-mode={relaxed ? 'extension-relaxed' : undefined}
      className={styles.virtualRow}
      style={{ '--message-row-estimated-height': `${estimatedHeight}px` } as CSSProperties}
    >
      {messageId && (
        <span
          data-spindle-mount="message_context_menu"
          data-spindle-scope={`message:${messageId}:context-menu`}
          style={{ display: 'contents' }}
        />
      )}
      {children}
    </div>
  )
})
