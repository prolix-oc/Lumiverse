import { useEffect, useLayoutEffect, useMemo, useRef, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useOutletContext, useNavigate, useParams, useLocation } from 'react-router'
import { createPortal } from 'react-dom'
import { ArrowUp, List, ListChecks, LoaderCircle, Pencil, Search, UserRound, X } from 'lucide-react'
import { useStore } from '@/store'
import { toast } from '@/lib/toast'
import { chatsApi, messagesApi } from '@/api/chats'
import { memoryCortexApi, CORTEX_REQUEST_EVENT, type CortexIngestionStatus, type CortexActivitySnapshot } from '@/api/memory-cortex'
import { generateApi } from '@/api/generate'
import { loadoutsApi } from '@/api/loadouts'
import { recoverPooledGeneration } from '@/lib/generation-recovery'
import { charactersApi } from '@/api/characters'
import { packsApi } from '@/api/packs'
import { personaToastName } from '@/store/slices/personas'
import {
  CHAT_PERSONA_METADATA_KEY,
  resolveChatPersonaSelection,
  setPersistedChatPersonaId,
} from '@/lib/chatPersonaSelection'
import type { WallpaperRef } from '@/types/store'
import WallpaperLayer from '@/components/shared/WallpaperLayer'
import useSwipeKeyboard from '@/hooks/useSwipeKeyboard'
import useEditKeyboard from '@/hooks/useEditKeyboard'
import useIsMobile from '@/hooks/useIsMobile'
import { resolveChatWallpaper, resolveGlobalWallpaper } from '@/lib/wallpaper'
import { chatLoreDockMode, chatTopDockMode, effectiveQuickToolbarDockRequest } from '@/lib/chatSurfaceLayout'
import { measureLayoutHeight } from '@/lib/uiScale'
import { resolveCouncilForChat } from '@/hooks/useCouncilProfiles'
import { CHAT_REVEAL_SETTLE_CAP_MS, getChatDisplaySettleDiagnostics } from '@/lib/chatDisplaySettle'
import { playChatChromeMotion } from '@/lib/chatChromeMotion'
import MessageList, { type MessageJumpTarget } from './MessageList'
import MessageSelectBar from './MessageSelectBar'
import InputArea from './InputArea'
import ChatFindBar from './ChatFindBar'
import ScrollToBottom from './ScrollToBottom'
import MessageNavigator from './MessageNavigator'
import CouncilPill from './CouncilPill'
import PortraitPanel from './PortraitPanel'
import ExpressionDisplay from './expressions/ExpressionDisplay'
import FloatingAvatarViewer from './FloatingAvatarViewer'
import { QuickToolbar } from '../quick-toolbar/QuickToolbar'
import {
  isShowNativeBrowseMessages,
  isShowNativeScrollToTop,
  isShowNativeSelectMessages,
  readQuickToolbarPlacement,
} from '../quick-toolbar/quickToolbarDock'
import { registerChatDockerActionOwners } from './chatDockerActionCatalog'
import {
  OLDEST_MESSAGE_ACTION_ID,
  quickToolbarOwnsOldestMessage,
  quickToolbarRendersOldestMessageAction,
} from './chatNativeDockOwnership'
import { keepDockEnabledWhenFloating } from '@/lib/uiProductivityDefaults'
import { wsClient } from '@/ws/client'
import { EventType } from '@/ws/events'
import type { SpindlePreGenerationActivityPayload } from '@/types/ws-events'
import styles from './ChatView.module.css'
import clsx from 'clsx'
import { markLandingPageChatReturn, peekLandingPageSnapshot } from '@/lib/landingPageSnapshot'
import { holdImagesForTransition } from '@/lib/imageDecodeCache'
import { takeChatNavigationSnapshot } from '@/lib/chatNavigationSnapshot'
import { hasEnabledFrontendExtension } from '@/lib/spindle/frontend-extension-availability'
import { resolveChatContentWidthPx } from '@/lib/chatContentWidth'
import {
  buildCortexNotice,
  cortexErrorNoticeRemainingMs,
  hideDismissedCortexError,
  normalizeRebuildStatus,
  mergeCortexActivity,
  type CortexRebuildStatus,
} from './cortexNotice'

interface SpindleNotice {
  variant: 'processing' | 'error'
  title: string
  detail: string
}

const SPINDLE_NOTICE_SHOW_DELAY_MS = 180
const SPINDLE_NOTICE_HIDE_DELAY_MS = 280
const SPINDLE_NOTICE_MIN_VISIBLE_MS = 700
const WALLPAPER_TRANSITION_HALF_MS = 260
const WALLPAPER_READY_FALLBACK_MS = 5000

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

function findExtensionChild(anchor: HTMLElement): Element | null {
  for (const child of anchor.children) {
    const marked = child.hasAttribute('data-spindle-extension-root') || child.hasAttribute('data-spindle-ext')
    // A retained extension root can contain the canonical host-surface wrapper
    // even when that surface intentionally renders no content. Inspect the
    // surface's contents, not the wrapper itself, otherwise delegated
    // chat_top_dock leaves an invisible host claiming the rail after reload.
    const surface = child.querySelector<HTMLElement>('[data-surface-id]')
    const contentRoot = surface ?? child
    const hasMountedContent = contentRoot.children.length > 0 || Boolean(contentRoot.textContent?.trim())
    if (marked && hasMountedContent) return child
  }
  return null
}


function buildSpindleNotice(payload: SpindlePreGenerationActivityPayload, t: (key: string, opts?: Record<string, unknown>) => string): SpindleNotice {
  const phaseLabel: Record<SpindlePreGenerationActivityPayload['phase'], string> = {
    message_content_processor: t('chatView.spindleProcessingMessage'),
    context_handler: t('chatView.spindleProcessingContext'),
    interceptor: t('chatView.spindleProcessingInterceptor'),
  }

  if (payload.status === 'error') {
    return {
      variant: 'error',
      title: t('extension'),
      detail: payload.error || t('chatView.spindleFailed', { name: payload.extensionName, phase: phaseLabel[payload.phase] }),
    }
  }

  return {
    variant: 'processing',
    title: t('extension'),
    detail: t('chatView.spindleActive', { name: payload.extensionName, phase: phaseLabel[payload.phase] }),
  }
}

export default function ChatView() {
  const { t } = useTranslation('chat')
  const { chatId } = useParams<{ chatId: string }>()
  const location = useLocation()
  const linkedMessage = new URLSearchParams(location.search).get('message')
  const linkedQuery = typeof location.state?.historyQuery === 'string' ? location.state.historyQuery : ''
  const [openedChatId, setOpenedChatId] = useState<string | null>(null)
  const chatBackdrop = useOutletContext<HTMLDivElement | null>()
  const navigate = useNavigate()
  const spindleActiveRef = useRef(new Map<string, SpindlePreGenerationActivityPayload>())
  const spindleLatestRef = useRef<SpindlePreGenerationActivityPayload | null>(null)
  const spindleShowTimerRef = useRef<number | null>(null)
  const spindleHideTimerRef = useRef<number | null>(null)
  const spindleVisibleAtRef = useRef<number | null>(null)
  const [ingestionStatus, setIngestionStatus] = useState<CortexIngestionStatus | null>(null)
  const [rebuildStatus, setRebuildStatus] = useState<CortexRebuildStatus | null>(null)
  const [cortexActivity, setCortexActivity] = useState<CortexActivitySnapshot | null>(null)
  const [cortexRequestedAt, setCortexRequestedAt] = useState<number | null>(null)
  const [cortexNow, setCortexNow] = useState(() => Date.now())
  const [dismissedCortexErrorKey, setDismissedCortexErrorKey] = useState<string | null>(null)
  const [spindleNotice, setSpindleNotice] = useState<SpindleNotice | null>(null)
  const [chatFindOpen, setChatFindOpen] = useState(false)
  const [chatFindFocusRequest, setChatFindFocusRequest] = useState(0)
  const [chatFindQuery, setChatFindQuery] = useState('')
  const [chatFindTarget, setChatFindTarget] = useState<MessageJumpTarget | null>(null)
  const [messageNavigatorOpen, setMessageNavigatorOpen] = useState(false)
  const [loadingOldestMessage, setLoadingOldestMessage] = useState(false)
  const setActiveChat = useStore((s) => s.setActiveChat)
  const setMessages = useStore((s) => s.setMessages)
  const messages = useStore((s) => s.messages)
  const isStreaming = useStore((s) => s.isStreaming)
  const activeChatId = useStore((s) => s.activeChatId)
  const messageEditDraft = useStore((s) => s.messageEditDraft)
  const resumeMessageEdit = useStore((s) => s.resumeMessageEdit)
  const totalChatLength = useStore((s) => s.totalChatLength)
  const portraitPanelOpen = useStore((s) => s.portraitPanelOpen)
  const togglePortraitPanel = useStore((s) => s.togglePortraitPanel)
  const portraitPanelSide = useStore((s) => s.portraitPanelSide)
  const [expressionDockSide, setExpressionDockSide] = useState<'left' | 'right' | null>(null)
  const suiteExtensionEnabled = useStore((s) => hasEnabledFrontendExtension(s.extensions, 'lumiverse_suite'))
  const [portraitSurfaceMounted, setPortraitSurfaceMounted] = useState(false)
  const portraitSurfaceOccupied = suiteExtensionEnabled && portraitSurfaceMounted
  const quickToolbarSettings = useStore((s) => s.quickToolbarSettings)
  const nativeDockActionSide = suiteExtensionEnabled
    ? (quickToolbarSettings?.nativeDockActionSide === 'left' ? 'left' : 'right')
    : undefined
  const quickToolbarPlacement = readQuickToolbarPlacement(quickToolbarSettings)
  // Native chat-top visibility follows the persisted flags in both Suite states.
  // Settings exposes these checkboxes with and without the Suite, so an absent
  // Suite no longer has to force them on to stay reachable.
  const showNativeSelectMessages = isShowNativeSelectMessages(quickToolbarSettings)
  const showNativeScrollToTop = isShowNativeScrollToTop(quickToolbarSettings)
  const showNativeBrowseMessages = isShowNativeBrowseMessages(quickToolbarSettings)
  const dockQuickToolbar = suiteExtensionEnabled && quickToolbarPlacement === 'chat_top_dock'
  const keepFloatingDockHost = suiteExtensionEnabled && quickToolbarPlacement === 'floating' && keepDockEnabledWhenFloating(quickToolbarSettings)
  // Starts optimistic so the settings-derived answer still holds for server
  // rendering and the first commit; the probe below corrects it from the DOM.
  const [quickToolbarRendersOldestAction, setQuickToolbarRendersOldestAction] = useState(true)
  const quickToolbarSettingsClaimOldestMessage = quickToolbarOwnsOldestMessage(
    suiteExtensionEnabled,
    quickToolbarSettings,
  )
  // Ownership must follow the action that is actually rendered. The persisted
  // setting alone hands the oldest-message action to a toolbar that may not be
  // mounted (floating host absent, hidden behind an overlay, replaced by an
  // extension) or that normalizes/packs the action out of its rendered list,
  // which left an eligible chat with no oldest-message control at all.
  const quickToolbarOwnsOldestMessageAction = quickToolbarSettingsClaimOldestMessage
    && quickToolbarRendersOldestAction
  // Native controls own the top strip. QuickToolbar placement is a separate
  // Suite concern and must not move or hide this native group.
  const nativeDockRequest = 'strip' as const
  const chatTopDockRequest = nativeDockRequest
  useEffect(() => {
    const readOccupied = () => {
      // The extension root can survive a ChatView transition while its new mount
      // anchor is being committed. Looking beneath only the first side anchor can
      // therefore miss the live owner and briefly restore the native dock. The
      // host-surface marker is unique to the extension-owned Portrait Dock, so it
      // is the ownership authority regardless of which current anchor contains it.
      setPortraitSurfaceMounted(Boolean(
        document.querySelector('[data-spindle-host-surface="portrait_dock.workspace"] [data-surface-id="portrait_dock.workspace"]'),
      ))
      // Same authority rule for the shared oldest-message action: the rendered
      // control decides ownership, not the persisted toolbar setting. The
      // native copy is excluded by its own marker, so this cannot oscillate.
      setQuickToolbarRendersOldestAction(quickToolbarRendersOldestMessageAction(document))
    }
    readOccupied()
    const Observer = document.defaultView?.MutationObserver
    if (!Observer) return undefined
    const observer = new Observer(readOccupied)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  const isMobile = useIsMobile()
  const portraitBackdropVisible = !portraitSurfaceOccupied && isMobile && portraitPanelOpen && portraitPanelSide !== 'none'
  const sceneBackground = useStore((s) => s.sceneBackground)
  const imageGeneration = useStore((s) => s.imageGeneration)
  const wallpaper = useStore((s) => s.wallpaper)
  const useCharacterBackground = useStore((s) => s.useCharacterBackground)
  const chatWidthMode = useStore((s) => s.chatWidthMode)
  const centerChatWithSidebar = useStore((s) => s.centerChatWithSidebar)
  const chatContentMaxWidth = useStore((s) => s.chatContentMaxWidth)
  const videoRef = useRef<HTMLVideoElement>(null)
  const chatBodyRef = useRef<HTMLDivElement>(null)
  const chatColumnInnerRef = useRef<HTMLDivElement>(null)
  const chatColumnTopRef = useRef<HTMLDivElement>(null)
  const chatTopDockRef = useRef<HTMLDivElement>(null)
  const chatComposerAboveRef = useRef<HTMLSpanElement>(null)
  const wallpaperTransitionTimeouts = useRef<number[]>([])
  const chromeEnterTimerRef = useRef<number | null>(null)
  const chromeLoadChatRef = useRef<string | null>(null)
  const chromeReadyChatRef = useRef<string | null>(null)
  const chromeLeaveRequestedRef = useRef(false)
  const chromeWasHiddenRef = useRef(true)
  // Stabilization is independent of animation preference: reduced-motion
  // users should still never see raw extension payloads before interceptors
  // attach. CSS makes the eventual reveal instantaneous for them.
  const [chatChromeEntering, setChatChromeEntering] = useState(true)
  const [chatChromeLeaving, setChatChromeLeaving] = useState(false)
  const messageSelectMode = useStore((s) => s.messageSelectMode)
  const setMessageSelectMode = useStore((s) => s.setMessageSelectMode)
  const activeModal = useStore((s) => s.activeModal)
  const commandPaletteOpen = useStore((s) => s.commandPaletteOpen)
  const openCommandPalette = useStore((s) => s.openCommandPalette)
  const toggleSelectMode = useCallback(() => {
    setMessageSelectMode(!messageSelectMode)
  }, [messageSelectMode, setMessageSelectMode])

  const closeChatFind = useCallback(() => {
    setChatFindOpen(false)
    setChatFindQuery('')
    setChatFindTarget(null)
  }, [])

  const openChatFind = useCallback(() => {
    setChatFindQuery('')
    setChatFindOpen(true)
    setChatFindFocusRequest((request) => request + 1)
  }, [])

  const clearChatFindTarget = useCallback(() => {
    setChatFindTarget(null)
  }, [])

  const navigateToOldestMessage = useCallback(async () => {
    if (!chatId || loadingOldestMessage) return
    setLoadingOldestMessage(true)
    try {
      const page = await messagesApi.list(chatId, { limit: 1, offset: 0 })
      const first = page.data[0]
      if (!first) return
      setChatFindTarget({
        id: first.id,
        index_in_chat: first.index_in_chat,
        requestId: Date.now(),
      })
    } catch {
      // Best-effort navigation: leave the current viewport untouched.
    } finally {
      setLoadingOldestMessage(false)
    }
  }, [chatId, loadingOldestMessage])

  const returnToEditedMessage = useCallback(() => {
    if (!chatId || !messageEditDraft || messageEditDraft.chatId !== chatId) return
    resumeMessageEdit()
    setChatFindTarget({
      id: messageEditDraft.messageId,
      index_in_chat: messageEditDraft.messageIndexInChat,
      requestId: Date.now(),
    })
  }, [chatId, messageEditDraft, resumeMessageEdit])

  useEffect(() => {
    return registerChatDockerActionOwners({
      navigateToOldestMessage,
      openMessageNavigator: () => setMessageNavigatorOpen(true),
    })
  }, [navigateToOldestMessage])

  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (activeModal || commandPaletteOpen) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'f') return

      event.preventDefault()
      openChatFind()
    }

    // Deliberately use the bubbling phase. ExpandedTextEditor owns its find
    // shortcut from a capture listener and stops propagation, so its local
    // Find remains authoritative when it is open above a chat.
    document.addEventListener('keydown', handleFindShortcut)
    return () => document.removeEventListener('keydown', handleFindShortcut)
  }, [activeModal, commandPaletteOpen, openChatFind])

  useEffect(() => {
    setChatFindOpen(false)
    setChatFindQuery('')
    setChatFindTarget(null)
    setMessageNavigatorOpen(false)
  }, [chatId])

  // The opening tail replaces the store's messages. Start the jump after that
  // write, including when Manage Chats selects a hit in the already-open chat.
  useEffect(() => {
    if (!linkedMessage) {
      setChatFindTarget(current => typeof current?.requestId === 'string' ? null : current)
      setChatFindQuery('')
      return
    }
    if (!chatId || openedChatId !== chatId) return
    setChatFindOpen(false)
    setChatFindQuery(linkedQuery)
    setChatFindTarget({ id: linkedMessage, requestId: location.key })
  }, [chatId, openedChatId, linkedMessage, linkedQuery, location.key])

  useSwipeKeyboard()
  useEditKeyboard()

  useLayoutEffect(() => {
    if (!chatId) return

    const newChat = chromeLoadChatRef.current !== chatId
    chromeLoadChatRef.current = chatId

    if (chromeEnterTimerRef.current !== null) {
      window.clearTimeout(chromeEnterTimerRef.current)
      chromeEnterTimerRef.current = null
    }

    // Suspense disconnects and reconnects layout effects without replacing
    // this chat. Keep its readiness and any pending Home navigation intact.
    if (newChat) {
      chromeReadyChatRef.current = null
      setChatChromeEntering(true)
      setChatChromeLeaving(false)
      chromeLeaveRequestedRef.current = false
    }
    if (chromeReadyChatRef.current !== chatId) {
      document.body.setAttribute('data-chat-chrome-entering', 'true')
    }
    const handlePopulated = (event: Event) => {
      const populatedChatId = (event as CustomEvent<{ chatId?: string }>).detail?.chatId
      if (populatedChatId !== chatId) return
      chromeReadyChatRef.current = chatId
      setChatChromeEntering(false)
      document.body.removeAttribute('data-chat-chrome-entering')
      if (chromeEnterTimerRef.current !== null) {
        window.clearTimeout(chromeEnterTimerRef.current)
        chromeEnterTimerRef.current = null
      }
    }
    window.addEventListener('lumiverse:chat-items-populated', handlePopulated)

    // Fallback if virtualizer fails or is completely empty. Must exceed the
    // MessageList settle gate (CHAT_REVEAL_SETTLE_CAP_MS) so a chat whose
    // content is still resolving does not get revealed mid-pipeline by this
    // timer racing the populated dispatch.
    if (chromeReadyChatRef.current !== chatId) chromeEnterTimerRef.current = window.setTimeout(() => {
      chromeEnterTimerRef.current = null
      const detail = {
        elapsedMs: CHAT_REVEAL_SETTLE_CAP_MS + 1500,
        ...getChatDisplaySettleDiagnostics(chatId),
      }
      console.warn('[ChatDisplaySettle] ChatView fallback reveal', detail)
      chromeReadyChatRef.current = chatId
      window.dispatchEvent(new CustomEvent('lumiverse:chat-display-fallback-timeout', { detail }))
      setChatChromeEntering(false)
      document.body.removeAttribute('data-chat-chrome-entering')
    }, CHAT_REVEAL_SETTLE_CAP_MS + 1500)

    return () => {
      window.removeEventListener('lumiverse:chat-items-populated', handlePopulated)
      if (chromeEnterTimerRef.current !== null) {
        window.clearTimeout(chromeEnterTimerRef.current)
        chromeEnterTimerRef.current = null
      }
      document.body.removeAttribute('data-chat-chrome-entering')
    }
  }, [chatId])

  const completeNavigateHome = useCallback(() => {
    // Detach the visible chat before committing the route. In particular this
    // cancels the closure-owned 32ms stream flush; leaving it for passive
    // unmount cleanup gives that timer a window to write the streaming buffer
    // into the newly mounted landing page.
    const state = useStore.getState()
    if (state.activeChatId === chatId) {
      state.setActiveChat(null)
      state.clearGroupChat()
    }
    markLandingPageChatReturn()
    navigate('/')
  }, [chatId, navigate])

  const handleNavigateHome = useCallback(() => {
    if (chromeLeaveRequestedRef.current) return
    chromeLeaveRequestedRef.current = true

    const landingImageUrls = peekLandingPageSnapshot()?.imageUrls ?? []
    if (landingImageUrls.length > 0) holdImagesForTransition(landingImageUrls)

    // Freeze the local stream on its newest frame before animating it out.
    // Standalone WebKit can terminate the page when the opacity/transform
    // transition and streaming subtree remeasurement run concurrently. The
    // backend generation and chat head continue normally during this pause.
    const state = useStore.getState()
    const isActivelyStreamingThisChat = state.activeChatId === chatId && state.isStreaming
    if (isActivelyStreamingThisChat) state.pauseStreamingForNavigation()

    if (prefersReducedMotion()) {
      completeNavigateHome()
      return
    }

    setChatChromeLeaving(true)
  }, [chatId, completeNavigateHome])

  useLayoutEffect(() => {
    if (!chatChromeLeaving) return
    return playChatChromeMotion(chatColumnInnerRef.current, 'leave', completeNavigateHome)
  }, [chatId, chatChromeLeaving, completeNavigateHome])

  const cortexActive = !!cortexRequestedAt || !!cortexActivity?.runs.some((run) => run.status === 'processing')
  useEffect(() => {
    if (!cortexActive) return
    const timer = window.setInterval(() => setCortexNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [cortexActive])
  const cortexNotice = useMemo(() => buildCortexNotice(ingestionStatus, rebuildStatus, t, cortexActivity, cortexRequestedAt, cortexNow), [ingestionStatus, rebuildStatus, t, cortexActivity, cortexRequestedAt, cortexNow])
  const visibleCortexNotice = hideDismissedCortexError(cortexNotice, dismissedCortexErrorKey)

  useEffect(() => {
    if (cortexNotice?.variant !== 'error' || !cortexNotice.errorKey) return
    const errorKey = cortexNotice.errorKey
    const timer = window.setTimeout(() => {
      setDismissedCortexErrorKey(errorKey)
    }, cortexErrorNoticeRemainingMs(cortexNotice))
    return () => window.clearTimeout(timer)
  }, [cortexNotice])

  useEffect(() => {
    if (!spindleNotice || spindleNotice.variant !== 'error') return
    const timer = window.setTimeout(() => setSpindleNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [spindleNotice])

  useEffect(() => {
    if (!chatId) return
    let cancelled = false

    const clearSpindleShowTimer = () => {
      if (spindleShowTimerRef.current !== null) {
        window.clearTimeout(spindleShowTimerRef.current)
        spindleShowTimerRef.current = null
      }
    }

    const clearSpindleHideTimer = () => {
      if (spindleHideTimerRef.current !== null) {
        window.clearTimeout(spindleHideTimerRef.current)
        spindleHideTimerRef.current = null
      }
    }

    const getSpindleActivityKey = (payload: SpindlePreGenerationActivityPayload) => `${payload.phase}:${payload.extensionId}`

    const getLatestActivePayload = () => {
      const latest = spindleLatestRef.current
      if (latest && spindleActiveRef.current.has(getSpindleActivityKey(latest))) {
        return latest
      }
      const values = Array.from(spindleActiveRef.current.values())
      return values[values.length - 1] ?? null
    }

    const showSpindleNotice = (payload: SpindlePreGenerationActivityPayload) => {
      clearSpindleShowTimer()
      clearSpindleHideTimer()
      spindleVisibleAtRef.current = Date.now()
      setSpindleNotice(buildSpindleNotice(payload, t))
    }

    const scheduleSpindleHide = () => {
      clearSpindleShowTimer()
      clearSpindleHideTimer()
      const visibleAt = spindleVisibleAtRef.current
      const elapsed = visibleAt ? Date.now() - visibleAt : SPINDLE_NOTICE_MIN_VISIBLE_MS
      const delay = Math.max(SPINDLE_NOTICE_HIDE_DELAY_MS, SPINDLE_NOTICE_MIN_VISIBLE_MS - elapsed)
      spindleHideTimerRef.current = window.setTimeout(() => {
        spindleHideTimerRef.current = null
        spindleVisibleAtRef.current = null
        setSpindleNotice(null)
      }, delay)
    }

    const resetSpindleNotice = () => {
      spindleActiveRef.current.clear()
      spindleLatestRef.current = null
      clearSpindleShowTimer()
      clearSpindleHideTimer()
      spindleVisibleAtRef.current = null
      setSpindleNotice(null)
    }

    setIngestionStatus(null)
    setRebuildStatus(null)
    setCortexActivity(null)
    setCortexRequestedAt(null)
    setDismissedCortexErrorKey(null)
    resetSpindleNotice()

    let receivedIngestion = false
    let receivedRebuild = false
    let pendingCortexRequestId: string | null = null
    const receiveActivity = (payload: CortexActivitySnapshot) => {
      if (cancelled || !payload || payload.chatId !== chatId) return
      setCortexActivity((current) => mergeCortexActivity(current, payload))
      if (pendingCortexRequestId && payload.runs.some((run) => run.clientRequestId === pendingCortexRequestId)) setCortexRequestedAt(null)
    }
    const refreshActivity = () => { memoryCortexApi.getActivity(chatId).then(receiveActivity).catch(() => {}) }
    const offActivity = wsClient.on(EventType.CORTEX_ACTIVITY, receiveActivity)
    const offActivityReconnect = wsClient.on(EventType.CONNECTED, (payload: { role?: string }) => {
      if (payload?.role) refreshActivity()
    })
    const onRequested = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (detail?.chatId !== chatId) return
      if (detail.status === 'requested') {
        pendingCortexRequestId = detail.id
        setCortexRequestedAt(detail.requestedAt)
        setCortexNow(Date.now())
      } else if (detail.id !== pendingCortexRequestId) return
      else if (detail.status === 'started') {
        if (detail.activity) { receiveActivity(detail.activity); setCortexRequestedAt(null) }
        else refreshActivity()
      }
      else setCortexRequestedAt(null)
    }
    window.addEventListener(CORTEX_REQUEST_EVENT, onRequested)
    window.addEventListener('focus', refreshActivity)
    memoryCortexApi.getChatStatus(chatId).then(({ activity, ingestion, rebuild }) => {
      if (cancelled) return
      if (activity) receiveActivity(activity)
      if (!receivedIngestion) setIngestionStatus(ingestion)
      if (!receivedRebuild) setRebuildStatus(normalizeRebuildStatus(rebuild))
    }).catch(() => {})

    // This passive request may also queue ordinary LTCM embedding work. Do not
    // synthesize a notice from its response: only actual Cortex progress events
    // below represent heuristic or sidecar analysis.
    memoryCortexApi.warm(chatId).catch(() => {})

    const offIngestion = wsClient.on(EventType.CORTEX_INGESTION_PROGRESS, (payload: any) => {
      if (!payload || payload.chatId !== chatId) return
      receivedIngestion = true
      setIngestionStatus(payload)
    })

    const offRebuild = wsClient.on(EventType.CORTEX_REBUILD_PROGRESS, (payload: any) => {
      if (!payload || payload.chatId !== chatId) return
      receivedRebuild = true
      setRebuildStatus(normalizeRebuildStatus(payload))
    })

    const offSpindle = wsClient.on(EventType.SPINDLE_PRE_GENERATION_ACTIVITY, (payload: SpindlePreGenerationActivityPayload) => {
      if (!payload || payload.chatId !== chatId) return

      const key = getSpindleActivityKey(payload)

      if (payload.status === 'started') {
        spindleActiveRef.current.set(key, payload)
        spindleLatestRef.current = payload
        clearSpindleHideTimer()
        if (spindleVisibleAtRef.current !== null) {
          setSpindleNotice(buildSpindleNotice(payload, t))
        } else if (spindleShowTimerRef.current === null) {
          spindleShowTimerRef.current = window.setTimeout(() => {
            spindleShowTimerRef.current = null
            const activePayload = getLatestActivePayload()
            if (activePayload) showSpindleNotice(activePayload)
          }, SPINDLE_NOTICE_SHOW_DELAY_MS)
        }
        return
      }

      spindleActiveRef.current.delete(key)

      if (payload.status === 'error') {
        spindleLatestRef.current = null
        showSpindleNotice(payload)
        return
      }

      const nextPayload = getLatestActivePayload()
      spindleLatestRef.current = nextPayload
      if (nextPayload) {
        if (spindleVisibleAtRef.current !== null) {
          setSpindleNotice(buildSpindleNotice(nextPayload, t))
        }
        return
      }

      if (spindleVisibleAtRef.current !== null) {
        scheduleSpindleHide()
      } else {
        clearSpindleShowTimer()
      }
    })

    const offGenerationProgress = wsClient.on(EventType.GENERATION_IN_PROGRESS, (payload: any) => {
      if (!payload || payload.chatId !== chatId) return
      resetSpindleNotice()
    })

    const offGenerationEnd = wsClient.on(EventType.GENERATION_ENDED, (payload: any) => {
      if (!payload || payload.chatId !== chatId) return
      resetSpindleNotice()
    })

    return () => {
      cancelled = true
      resetSpindleNotice()
      offIngestion()
      offRebuild()
      offActivity()
      offActivityReconnect()
      window.removeEventListener(CORTEX_REQUEST_EVENT, onRequested)
      window.removeEventListener('focus', refreshActivity)
      offSpindle()
      offGenerationProgress()
      offGenerationEnd()
    }
  }, [chatId, t])

  // Single source of truth for the chat content width. The resolver reports `null` for
  // every unconstrained mode, which is exactly the set of modes that must publish no
  // `--lumiverse-chat-content-width` variable at all.
  const innerStyle = useMemo<React.CSSProperties | undefined>(() => {
    const width = resolveChatContentWidthPx(chatWidthMode, chatContentMaxWidth)
    return width === null
      ? undefined
      : ({ '--lumiverse-chat-content-width': `${width}px` } as React.CSSProperties)
  }, [chatWidthMode, chatContentMaxWidth])

  // React Router reuses this component when only the chatId parameter changes.
  // Reset the previous chat in a layout effect so its messages and streaming
  // timer state cannot paint under the new route. Branch actions stage their
  // freshly loaded tail so that reset can hydrate the target in the same store
  // write instead of exposing an intermediate empty message list.
  useLayoutEffect(() => {
    if (!chatId || activeChatId === chatId) return

    const state = useStore.getState()
    const isHydratedMultiplayerPeer = !!state.mpRoomId
      && !state.mpIsHost
      && state.mpChatId === chatId
    if (isHydratedMultiplayerPeer) return

    const staged = takeChatNavigationSnapshot(chatId)
    const metadata = staged?.chat.metadata ?? null
    const wallpaper = metadata?.wallpaper as WallpaperRef | undefined
    setActiveChat(chatId, staged?.chat.character_id ?? null, staged ? {
      messages: staged.messagePage.data,
      total: staged.messagePage.total,
      displayOwner: staged.chat.character_display_owner ?? null,
      name: staged.chat.name ?? null,
      metadata,
      wallpaper: wallpaper?.image_id ? wallpaper : null,
    } : undefined)

    if (staged) {
      const next = useStore.getState()
      const groupCharacterIds: string[] = metadata?.group === true
        ? (metadata.character_ids || [])
        : []
      const mutedCharacterIds: string[] = metadata?.group === true
        ? (metadata.muted_character_ids || [])
        : []

      if (metadata?.group === true && groupCharacterIds.length > 0) {
        next.setGroupChat(true, groupCharacterIds, mutedCharacterIds)
      } else {
        next.clearGroupChat()
      }
    }
  }, [activeChatId, chatId, setActiveChat])

  // Load chat and messages
  useEffect(() => {
    if (!chatId) return

    let cancelled = false
    let stopPersonaResolution = () => {}
    const abort = new AbortController()

    setOpenedChatId(null)
    const loadChat = async () => {
      // Multiplayer peers don't own this chat — the host's instance can't be
      // fetched via the owner API. The join hydration + room WS events populate
      // the view instead, so skip the normal owner-scoped load.
      const mp = useStore.getState()
      if (mp.mpRoomId && !mp.mpIsHost && mp.mpChatId === chatId) return

      try {
        const pageSize = useStore.getState().messagesPerPage || 50

        const metadataAtStart = useStore.getState().activeChatMetadata
        const charactersAtStart = useStore.getState().characters
        const opened = await chatsApi.open(chatId, pageSize, { signal: abort.signal })
        if (cancelled) return

        const activeState = useStore.getState()
        // A WS edit received during the read wins over the opening snapshot.
        const chat = { ...opened.chat, metadata:
          activeState.activeChatMetadata !== metadataAtStart && activeState.activeChatMetadata !== null
            ? activeState.activeChatMetadata : (opened.chat.metadata ?? {}) }
        const msgPage = opened.messages
        for (const character of opened.characters) {
          const current = useStore.getState().characters.find((item) => item.id === character.id)
          if (current && current !== charactersAtStart.find((item) => item.id === character.id)) continue
          useStore.getState().updateCharacter(character.id, character)
        }
        if (activeState.activeChatId !== chatId) {
          setActiveChat(chatId, chat.character_id)
        } else {
          // The route-transition layout effect already performed the destructive
          // chat reset. Only fill in the owner now, so a generation event that
          // arrived during the fetch is not cleared a second time.
          activeState.setActiveCharacter(chat.character_id)
        }
        useStore.getState().setActiveChatDisplayOwner(chat.character_display_owner ?? null)
        useStore.getState().setActiveChatName(chat.name ?? null)
        setMessages(msgPage.data, msgPage.total)
        setOpenedChatId(chatId)

        if (msgPage.data.length === 0) {
          requestAnimationFrame(() => {
            if (cancelled) return
            requestAnimationFrame(() => {
              if (cancelled) return
              window.dispatchEvent(new CustomEvent('lumiverse:chat-items-populated', { detail: { chatId } }))
            })
          })
        }

        // Chat-derived store state, applied synchronously with setMessages so
        // it lands in the same render batch. Each of these used to trickle in
        // after the network-dependent steps below, re-rendering every mounted
        // message card once per write.

        // Snapshot chat metadata into the store so features like TTS voice
        // resolution can read it without an extra fetch.
        useStore.getState().setActiveChatMetadata(chat.metadata ?? null)

        // Load per-chat wallpaper from metadata
        const wp = chat.metadata?.wallpaper as import('@/types/store').WallpaperRef | undefined
        if (wp?.image_id) {
          useStore.getState().setActiveChatWallpaper(wp)
        }

        // Detect group chat and initialize group state
        const isGroup = chat.metadata?.group === true
        const groupCharIds: string[] = isGroup ? (chat.metadata.character_ids || []) : []
        const mutedIds: string[] = isGroup ? (chat.metadata.muted_character_ids || []) : []

        if (isGroup && groupCharIds.length > 0) {
          useStore.getState().setGroupChat(true, groupCharIds, mutedIds)

          // Restore per-character group expressions
          const savedGroupExprs = chat.metadata?.group_expressions as Record<string, { label: string; imageId: string }> | undefined
          if (savedGroupExprs && Object.keys(savedGroupExprs).length > 0) {
            useStore.getState().setGroupExpressions(savedGroupExprs)
          } else {
            useStore.getState().clearGroupExpressions()
          }

        } else {
          useStore.getState().clearGroupChat()
          useStore.getState().clearGroupExpressions()
        }

        // Restore the visible sprite set for cards that represent multiple
        // named characters. This is independent of Lumiverse group chats.
        const savedMultiCharacterExprs = chat.metadata?.multi_character_expressions as
          | Record<string, { label: string; imageId: string }>
          | undefined
        if (savedMultiCharacterExprs) {
          useStore.getState().setMultiCharacterExpressions(savedMultiCharacterExprs)
        } else {
          useStore.getState().clearMultiCharacterExpressions()
        }

        // The open response contains fresh characters. Only missing members
        // (for example an oversized legacy group) need a separate fallback.
        const requiredIds = [...new Set([...(chat.character_id ? [chat.character_id] : []), ...groupCharIds])]
        const missingIds = requiredIds.filter((id) => !opened.characters.some((character) => character.id === id))
        const characterPromise = Promise.all(missingIds.map((id) => charactersApi.get(id, { signal: abort.signal }).catch(() => null)))
          .then((characters) => {
            if (cancelled) return null
            for (const character of characters) {
              if (character) useStore.getState().updateCharacter(character.id, character)
            }
            useStore.getState().setActiveChatLoadedCharacterIds([
              ...opened.characters.map((character) => character.id),
              ...characters.flatMap((character) => character ? [character.id] : []),
            ])
            return useStore.getState().characters.find((character) => character.id === chat.character_id) ?? null
          })

        // If there's a pending council tools failure for this chat, show the retry modal now
        const pendingFailure = useStore.getState().councilToolsFailure
        if (pendingFailure && pendingFailure.chatId === chatId) {
          // Lazy import to avoid circular deps
          const { showCouncilRetryModal } = await import('@/hooks/useCouncilEvents')
          if (cancelled) return
          showCouncilRetryModal(pendingFailure)
        }

        // Recover any active or recently-completed generation. The helper is
        // also invoked on visibilitychange and WS reconnect so that any path
        // back to this chat re-syncs pooled tokens.
        if (!cancelled) await recoverPooledGeneration(chatId)
        if (cancelled) return

        // Opening a chat acknowledges any terminal chat-head state globally so
        // other devices stop showing a stale completed/stopped/error badge too.
        // Recover first so terminal impersonation drafts can still populate the input.
        const existingHead = useStore.getState().chatHeads.find((h) => h.chatId === chatId)
        if (existingHead && (existingHead.status === 'completed' || existingHead.status === 'stopped' || existingHead.status === 'error')) {
          useStore.getState().deleteChatHead(chatId)
        }
        generateApi.acknowledge(chatId).catch(() => {})

        const openedCharacter = await characterPromise
        if (cancelled) return

        // Resolve persona per chat: explicit chat selections win, then
        // character/tag auto-bindings, then the default persona. Temporary
        // chats are persona-less — leave the global persona alone.
        if (chat.metadata?.temporary !== true) {
          const resolvePersona = () => {
            const state = useStore.getState()
            if (cancelled || state.activeChatId !== chatId) {
              stopPersonaResolution()
              return
            }
            if (!state.personasLoaded || !state.fullSettingsLoaded) return
            stopPersonaResolution()
            chat.metadata = state.activeChatMetadata ?? {}
            if (chat.metadata.temporary === true) return
            const {
              characterPersonaBindings,
              personaTagBindings,
              personas: allPersonas,
              setActivePersona,
              activePersonaId,
              setActiveChatMetadata,
            } = useStore.getState()
            const resolvedPersona = resolveChatPersonaSelection({
              metadata: chat.metadata,
              characterId: chat.character_id,
              characterTags: openedCharacter?.tags ?? [],
              personas: allPersonas,
              characterPersonaBindings,
              personaTagBindings,
            })
            const resolvedChatPersona = resolvedPersona.personaId
              ? allPersonas.find((p) => p.id === resolvedPersona.personaId) ?? null
              : null

            if (resolvedPersona.persistedPersonaStale) {
              const nextMetadata = setPersistedChatPersonaId(chat.metadata, null)
              chat.metadata = nextMetadata ?? {}
              if (!cancelled) {
                setActiveChatMetadata(nextMetadata)
              }
              chatsApi.patchMetadata(chatId, { [CHAT_PERSONA_METADATA_KEY]: null }).catch(() => {})
            }

            if (!cancelled && activePersonaId !== resolvedPersona.personaId) {
              setActivePersona(resolvedPersona.personaId)
              if (resolvedChatPersona && resolvedPersona.source !== 'default') {
                toast.info(t('chatView.switchedPersona', { name: personaToastName(resolvedChatPersona) }))
              }
            }

            if (
              (resolvedPersona.source === 'character' || resolvedPersona.source === 'tag') &&
              resolvedChatPersona &&
              resolvedPersona.addonStates &&
              Object.keys(resolvedPersona.addonStates).length > 0 &&
              !cancelled
            ) {
              // Apply the binding's add-on snapshot so the bound selections take
              // effect and are visible in this chat. Seed only when the chat has
              // no per-chat states for the persona yet, so a fresh chat picks up
              // the binding while later in-chat tweaks are never clobbered.
              if (
                resolvedPersona.addonStates &&
                Object.keys(resolvedPersona.addonStates).length > 0
              ) {
                const existing = (chat.metadata?.persona_addon_states ?? {}) as Record<string, Record<string, boolean>>
                if (!existing[resolvedChatPersona.id]) {
                  const nextStates = { ...existing, [resolvedChatPersona.id]: { ...resolvedPersona.addonStates } }
                  // Fold into chat.metadata and re-publish the snapshot (the
                  // canonical publish already happened alongside setMessages);
                  // persist for future opens.
                  chat.metadata = { ...(chat.metadata ?? {}), persona_addon_states: nextStates }
                  useStore.getState().setActiveChatMetadata(chat.metadata)
                  chatsApi.patchMetadata(chatId, { persona_addon_states: nextStates }).catch(() => {})
                }
              }
            }
          }
          stopPersonaResolution = useStore.subscribe(resolvePersona)
          resolvePersona()
        }

        // Auto-apply loadout if a binding exists for this chat/character
        try {
          const resolved = await loadoutsApi.resolve(chatId)
          if (resolved.loadout && !cancelled) {
            const { applyLoadout } = useStore.getState()
            await applyLoadout(resolved.loadout.id)
            if (cancelled) return
            toast.info(t('chatView.appliedLoadout', { name: resolved.loadout.name }))
          }
        } catch { /* no loadout binding — that's fine */ }
        if (cancelled) return

        // Resolve council (members, tool toggles, sidecar) from the
        // council-profile system — its sole owner. Loadouts no longer carry
        // council, so the two can't override each other.
        try {
          const council = await resolveCouncilForChat(chatId, {
            characterId: chat.character_id,
            characterBindingEnabled: chat.metadata?.group !== true,
          })
          if (!cancelled) {
            const store = useStore.getState()
            store.setCouncilSettings(council.council_settings)
            store.setCouncilPersistenceTarget(council.target)

            const memberPackIds = new Set(
              council.council_settings.members.map((member) => member.packId).filter(Boolean),
            )
            for (const packId of memberPackIds) {
              if (!store.packsWithItems[packId]) {
                packsApi.get(packId)
                  .then((data) => useStore.getState().setPackWithItems(packId, data))
                  .catch(() => {})
              }
            }
          }
        } catch {
          // no council profile binding or resolution issue - keep current settings
        }

      } catch (err) {
        if (!cancelled) console.error('[ChatView] Failed to load chat:', err)
      }
    }

    loadChat()

    return () => {
      cancelled = true
      stopPersonaResolution()
      abort.abort()
    }
  }, [chatId, setActiveChat, setMessages, t])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      const state = useStore.getState()
      // A home navigation now detaches synchronously. Avoid repeating that
      // reset (or letting a stale cleanup clear a newer active chat).
      if (state.activeChatId === chatId) {
        state.setActiveChat(null)
        state.clearGroupChat()
      }
    }
  }, [chatId])

  const activeChatWallpaper = useStore((s) => s.activeChatWallpaper)
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const characters = useStore((s) => s.characters)
  const activeChatMetadata = useStore((s) => s.activeChatMetadata)

  const characterBackground = useMemo((): WallpaperRef | null => {
    if (!useCharacterBackground || !activeCharacterId) return null
    const character = characters.find((c) => c.id === activeCharacterId)
    if (!character) return null

    const greetingIndex = (activeChatMetadata?.activeGreetingIndex as number) ?? 0
    const greetingBgs = character.extensions?.greeting_backgrounds as Record<number, string> | undefined
    const mappedImageId = greetingBgs?.[greetingIndex]

    const imageId = mappedImageId || character.image_id
    if (!imageId) return null
    return { image_id: imageId, type: 'image' }
  }, [useCharacterBackground, activeCharacterId, characters, activeChatMetadata])

  // Global wallpaper is persistent in App so video playback survives route
  // changes. ChatView only renders overrides above it.
  const globalWallpaper = resolveGlobalWallpaper(wallpaper, isMobile)
  const effectiveWallpaper = resolveChatWallpaper(activeChatWallpaper, activeChatMetadata, isMobile) ?? (globalWallpaper ? null : characterBackground)
  const effectiveWallpaperKey = effectiveWallpaper ? `${effectiveWallpaper.type}:${effectiveWallpaper.image_id}` : 'none'
  const [displayedWallpaper, setDisplayedWallpaper] = useState<WallpaperRef | null>(effectiveWallpaper)
  const displayedWallpaperKeyRef = useRef(effectiveWallpaperKey)
  const pendingWallpaperReadyKeyRef = useRef<string | null>(null)
  const [wallpaperTransitioning, setWallpaperTransitioning] = useState(false)
  const hasAnyBackground = !!(sceneBackground || displayedWallpaper?.image_id || globalWallpaper?.image_id)
  const clearWallpaperTransitionTimers = useCallback(() => {
    wallpaperTransitionTimeouts.current.forEach(window.clearTimeout)
    wallpaperTransitionTimeouts.current = []
  }, [])

  useEffect(() => {
    clearWallpaperTransitionTimers()
    pendingWallpaperReadyKeyRef.current = null
    if (displayedWallpaperKeyRef.current === effectiveWallpaperKey) {
      setWallpaperTransitioning(false)
      return clearWallpaperTransitionTimers
    }

    setWallpaperTransitioning(true)

    const swapTimer = window.setTimeout(() => {
      displayedWallpaperKeyRef.current = effectiveWallpaperKey
      setDisplayedWallpaper(effectiveWallpaper)
      if (!effectiveWallpaper) {
        pendingWallpaperReadyKeyRef.current = null
        const revealTimer = window.setTimeout(() => setWallpaperTransitioning(false), 40)
        wallpaperTransitionTimeouts.current.push(revealTimer)
        return
      }

      pendingWallpaperReadyKeyRef.current = effectiveWallpaperKey
      const fallbackTimer = window.setTimeout(() => {
        if (pendingWallpaperReadyKeyRef.current !== effectiveWallpaperKey) return
        pendingWallpaperReadyKeyRef.current = null
        setWallpaperTransitioning(false)
      }, WALLPAPER_READY_FALLBACK_MS)
      wallpaperTransitionTimeouts.current.push(fallbackTimer)
    }, WALLPAPER_TRANSITION_HALF_MS)

    wallpaperTransitionTimeouts.current.push(swapTimer)
    return clearWallpaperTransitionTimers
  }, [clearWallpaperTransitionTimers, effectiveWallpaper, effectiveWallpaperKey])

  const handleWallpaperVisualReady = useCallback((wallpaperKey: string) => {
    if (pendingWallpaperReadyKeyRef.current !== wallpaperKey) return
    pendingWallpaperReadyKeyRef.current = null
    clearWallpaperTransitionTimers()
    const revealTimer = window.setTimeout(() => setWallpaperTransitioning(false), 40)
    wallpaperTransitionTimeouts.current.push(revealTimer)
  }, [clearWallpaperTransitionTimers])

  useLayoutEffect(() => {
    const hidden = chatChromeEntering || wallpaperTransitioning || chatChromeLeaving
    const wasHidden = chromeWasHiddenRef.current
    chromeWasHiddenRef.current = hidden
    if (hidden || !wasHidden) return
    let completed = false
    const cancel = playChatChromeMotion(chatColumnInnerRef.current, 'enter', () => { completed = true })
    return () => {
      cancel()
      // A layout-effect reconnect must resume an interrupted entrance. Only
      // consume the hidden→visible edge after playback actually completes.
      if (!completed) chromeWasHiddenRef.current = true
    }
  }, [chatId, chatChromeEntering, wallpaperTransitioning, chatChromeLeaving])

  // Sync data-chat-bg on the root so message card CSS can skip backdrop-filter
  // when the background is a solid color (blur on solid = pure GPU waste).
  useEffect(() => {
    const root = document.documentElement
    if (hasAnyBackground) {
      root.setAttribute('data-chat-bg', '')
    } else {
      root.removeAttribute('data-chat-bg')
    }
    return () => root.removeAttribute('data-chat-bg')
  }, [hasAnyBackground])

  // Sync chat style opt-out attributes so message CSS can suppress effects.
  const bubbleDisableHover = useStore((s) => s.bubbleDisableHover)
  const bubbleHideAvatarBg = useStore((s) => s.bubbleHideAvatarBg)
  const bubbleOpacity = useStore((s) => s.bubbleOpacity ?? 1)
  useEffect(() => {
    const root = document.documentElement
    if (bubbleDisableHover) root.setAttribute('data-no-bubble-hover', '')
    else root.removeAttribute('data-no-bubble-hover')
    if (bubbleHideAvatarBg) root.setAttribute('data-no-bubble-avatar-bg', '')
    else root.removeAttribute('data-no-bubble-avatar-bg')
    // Drives the bubble card background fill alpha (see BubbleMessage.module.css).
    root.style.setProperty('--lcs-bubble-opacity', String(bubbleOpacity))
    return () => {
      root.removeAttribute('data-no-bubble-hover')
      root.removeAttribute('data-no-bubble-avatar-bg')
      root.style.removeProperty('--lcs-bubble-opacity')
    }
  }, [bubbleDisableHover, bubbleHideAvatarBg, bubbleOpacity])

  useLayoutEffect(() => {
    const chatBody = chatBodyRef.current
    const chatColumnInner = chatColumnInnerRef.current
    const chatColumnTop = chatColumnTopRef.current
    const chatTopDock = chatTopDockRef.current
    if (!chatBody || !chatColumnInner || !chatColumnTop || !chatTopDock) return

    const syncComposerAnchor = () => {
      const composerAbove = chatColumnInner.querySelector<HTMLSpanElement>(
        '[data-spindle-mount="chat_composer_above"]',
      )
      chatComposerAboveRef.current = composerAbove
      return composerAbove
    }

    const syncOccupied = (anchor: HTMLElement) => {
      const occupied = findExtensionChild(anchor) !== null
      if (occupied) anchor.setAttribute('data-spindle-occupied', '')
      else anchor.removeAttribute('data-spindle-occupied')
    }

    const syncDockRequest = (anchor: HTMLElement, resolve: (request: unknown) => string, defaultRequest: string | null = null, resolveChild: (request: unknown) => string = resolve) => {
      const child = findExtensionChild(anchor)
      const requested = child?.getAttribute('data-dock-request') ?? defaultRequest
      const request = resolve(requested)
      const childRequest = child ? resolveChild(requested) : null
      if (anchor.getAttribute('data-dock-request') !== request) anchor.setAttribute('data-dock-request', request)
      if (child && childRequest !== null && child.getAttribute('data-dock-request') !== childRequest) child.setAttribute('data-dock-request', childRequest)
    }

    // The fill dock is `position: fixed`, and the half-editor host is a sibling of
    // `.chatColumn` under `.body`. Publishing the measured rail height on the shared
    // body is what lets both the fill-only padding and the desktop half-editor
    // z-index rung read the real strip height; on `.chatColumnInner` the sibling
    // subtree cannot see the variable at all.
    const syncTopDockHeight = () => {
      const height = measureLayoutHeight(chatTopDock)
      chatBody.style.setProperty('--lcs-top-dock-height', `${height}px`)
    }

    const sync = () => {
      const composerAbove = syncComposerAnchor()
      syncOccupied(chatColumnTop)
      syncOccupied(chatTopDock)
      if (composerAbove) syncOccupied(composerAbove)
      syncDockRequest(chatColumnTop, (request) => effectiveQuickToolbarDockRequest(request, quickToolbarSettings))
      syncDockRequest(chatTopDock, () => nativeDockRequest, nativeDockRequest, (request) => effectiveQuickToolbarDockRequest(request, quickToolbarSettings))
      if (composerAbove) syncDockRequest(composerAbove, chatLoreDockMode)
      syncTopDockHeight()
    }

    const mutationObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(sync)
    mutationObserver?.observe(chatColumnInner, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-dock-request'],
    })
    mutationObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    })
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncTopDockHeight)
    resizeObserver?.observe(chatTopDock)
    window.addEventListener('resize', sync)
    window.visualViewport?.addEventListener('resize', sync)
    window.visualViewport?.addEventListener('scroll', sync)
    sync()

    return () => {
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
      window.removeEventListener('resize', sync)
      window.visualViewport?.removeEventListener('resize', sync)
      window.visualViewport?.removeEventListener('scroll', sync)
      chatColumnTop.removeAttribute('data-spindle-occupied')
      chatTopDock.removeAttribute('data-spindle-occupied')
      chatComposerAboveRef.current?.removeAttribute('data-spindle-occupied')
      chatColumnTop.removeAttribute('data-dock-request')
      chatTopDock.removeAttribute('data-dock-request')
      chatComposerAboveRef.current?.removeAttribute('data-dock-request')
      chatBody.style.removeProperty('--lcs-top-dock-height')
      chatComposerAboveRef.current = null
    }
  }, [chatId, dockQuickToolbar, keepFloatingDockHost, quickToolbarSettings])

  const portraitAtWorkspaceEdge = expressionDockSide === portraitPanelSide
  const portraitSide = !portraitSurfaceOccupied && portraitPanelSide !== 'none' && (
    <div className={clsx(
      styles.portraitSide,
      portraitPanelSide === 'left' ? styles.portraitSideLeft : styles.portraitSideRight,
      portraitPanelOpen && styles.portraitSideOpen,
    )}>
      {portraitPanelSide === 'left' && !isMobile && <PortraitPanel side="left" />}
      <button
        type="button"
        className={clsx(
          styles.portraitTab,
          portraitPanelSide === 'left' ? styles.portraitTabLeft : styles.portraitTabRight,
          portraitPanelOpen && styles.portraitTabActive,
        )}
        onClick={togglePortraitPanel}
        aria-label={t('chatView.togglePortraitPanel')}
        aria-expanded={portraitPanelOpen}
      >
        <UserRound size={14} aria-hidden="true" />
      </button>
      {portraitPanelSide === 'right' && !isMobile && <PortraitPanel side="right" />}
    </div>
  )

  if (!chatId) return null

  const background = (
    <>
      {/* Wallpaper layer (z-index 0) — lowest background, overridden by scene */}
      <WallpaperLayer
        wallpaper={displayedWallpaper}
        settings={wallpaper}
        hidden={!!sceneBackground}
        videoRef={videoRef}
        fadeInOnMount
        onVisualReady={handleWallpaperVisualReady}
      />

      {/* Scene background layer — overrides wallpaper when active */}
      <div
        className={styles.sceneBackgroundLayer}
        style={{
          backgroundImage: sceneBackground ? `url("${sceneBackground}")` : 'none',
          opacity: sceneBackground ? Math.max(0, Math.min(1, imageGeneration.backgroundOpacity ?? 0.35)) : 0,
          transitionDuration: `${Math.max(100, imageGeneration.fadeTransitionMs ?? 800)}ms`,
        }}
      />
      <div
        className={styles.sceneTextContextLayer}
        style={{
          opacity: hasAnyBackground ? 1 : 0,
          transitionDuration: `${Math.max(100, imageGeneration.fadeTransitionMs ?? 800)}ms`,
        }}
      />
      <div className={clsx(styles.wallpaperTransitionLayer, wallpaperTransitioning && !sceneBackground && styles.wallpaperTransitionLayerActive)} />
    </>
  )

  return (
    <div
      data-component="ChatView"
      className={clsx(
        styles.container,
        isStreaming && styles.streaming,
        hasAnyBackground && styles.hasSceneBackground
      )}
      data-streaming={isStreaming || undefined}
    >
      {chatBackdrop ? createPortal(background, chatBackdrop) : background}
      <div ref={chatBodyRef} className={styles.body} data-lumiverse-surface="chat-body" data-chat-width-mode={chatWidthMode} {...(chatWidthMode !== 'full' ? { 'data-chat-constrained': '' } : {})}>
        <div data-spindle-mount="chat_sidebar_left" data-spindle-scope={`chat:${chatId}:sidebar-left`} style={{ display: 'contents' }} />
        {!portraitAtWorkspaceEdge && portraitPanelSide === 'left' && portraitSide}

        <div className={clsx(styles.chatColumn, centerChatWithSidebar && styles.chatColumnCentered)} data-lumiverse-surface="chat-column">
          {(spindleNotice || visibleCortexNotice) && (
            <div className={styles.noticeDock} aria-live="polite" aria-atomic="true">
              {spindleNotice && (
                <div className={clsx(styles.cortexNotice, styles.spindleNotice, spindleNotice.variant === 'error' && styles.cortexNoticeError)}>
                  <span className={styles.cortexNoticeStatus} aria-hidden="true" />
                  <span className={styles.cortexNoticeTitle}>{spindleNotice.title}</span>
                  <span className={styles.cortexNoticeSeparator} aria-hidden="true">•</span>
                  <span className={styles.cortexNoticeDetail}>{spindleNotice.detail}</span>
                  <span className={styles.cortexNoticePercent} />
                  <span className={clsx(styles.cortexNoticeBar, styles.spindleNoticeBar)} aria-hidden="true">
                    <span className={styles.spindleNoticeFill} />
                  </span>
                </div>
              )}
              {visibleCortexNotice && (
                <div className={clsx(styles.cortexNotice, visibleCortexNotice.batches?.length && styles.cortexNoticeWithBatches, visibleCortexNotice.variant === 'error' && styles.cortexNoticeError)}>
                  <span className={styles.cortexNoticeStatus} aria-hidden="true" />
                  <span className={styles.cortexNoticeTitle}>{visibleCortexNotice.title}</span>
                  <span className={styles.cortexNoticeSeparator} aria-hidden="true">•</span>
                  <span className={styles.cortexNoticeDetail} title={[visibleCortexNotice.detail, visibleCortexNotice.elapsed].filter(Boolean).join(' · ')}>
                    {visibleCortexNotice.detail}
                    {visibleCortexNotice.elapsed && <span aria-hidden="true"> · {visibleCortexNotice.elapsed}</span>}
                  </span>
                  <span className={styles.cortexNoticePercent}>{typeof visibleCortexNotice.percent === 'number' ? `${visibleCortexNotice.percent}%` : ''}</span>
                  {!!visibleCortexNotice.batches?.length && (
                    <div className={styles.cortexBatchList} aria-label={t('chatView.cortexActiveBatches')}>
                      {visibleCortexNotice.batches.map((batch) => (
                        <span key={batch.id} className={styles.cortexBatch} data-phase={batch.phase} title={batch.detail}>{batch.label}</span>
                      ))}
                    </div>
                  )}
                  {visibleCortexNotice.variant === 'error' && visibleCortexNotice.errorKey && (
                    <button
                      type="button"
                      className={styles.cortexNoticeDismiss}
                      onClick={() => setDismissedCortexErrorKey(visibleCortexNotice.errorKey ?? null)}
                      aria-label={t('chatView.dismissMemoryNotice')}
                      title={t('chatView.dismissMemoryNotice')}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                  {typeof visibleCortexNotice.percent === 'number' && (
                    <span className={styles.cortexNoticeBar} aria-hidden="true">
                      <span className={styles.cortexNoticeFill} style={{ transform: `scaleX(${Math.max(0, Math.min(1, visibleCortexNotice.percent / 100))})` }} />
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
          <div
            ref={chatColumnInnerRef}
            className={styles.chatColumnInner}
            data-lumiverse-surface="chat-column-inner"
            style={innerStyle}
            data-select-mode={messageSelectMode || undefined}
            data-chat-chrome-entering={chatChromeEntering || undefined}
            data-chat-chrome-leaving={(wallpaperTransitioning || chatChromeLeaving) || undefined}
          >
            <div ref={chatColumnTopRef} data-spindle-mount="chat_column_top" />
            <div data-spindle-mount="chat_header_left" data-spindle-scope={`chat:${chatId}:header-left`} style={{ display: 'contents' }} />
            <div data-spindle-mount="chat_header_center" data-spindle-scope={`chat:${chatId}:header-center`} style={{ display: 'contents' }} />
            <div data-spindle-mount="chat_header_right" data-spindle-scope={`chat:${chatId}:header-right`} style={{ display: 'contents' }} />
            <div ref={chatTopDockRef} className={styles.chatToolbar} data-spindle-mount="chat_top_dock" data-spindle-scope={`chat:${chatId}:top-dock`} data-dock-request={chatTopDockRequest} data-native-action-side={nativeDockActionSide}>
              <div className={styles.nativeDockActions}>
                {/* Touch devices have no Ctrl/Cmd+K, so the palette needs a tap target. */}
                <button type="button" className={styles.toolbarBtn} onClick={openCommandPalette} title={t('commands:palette.open')} aria-label={t('commands:palette.open')}>
                  <Search size={14} />
                </button>
                {showNativeSelectMessages && (
                  <button type="button" className={clsx(styles.toolbarBtn, messageSelectMode && styles.toolbarBtnActive)} onClick={toggleSelectMode} title={messageSelectMode ? t('chatView.exitSelectionMode') : t('chatView.selectMessages')} aria-label={messageSelectMode ? t('chatView.exitSelectionMode') : t('chatView.selectMessages')} aria-pressed={messageSelectMode}>
                    <ListChecks size={14} />
                  </button>
                )}
                {!quickToolbarOwnsOldestMessageAction && showNativeScrollToTop && totalChatLength > 1 && (
                  <button type="button" className={styles.toolbarBtn} data-toolbar-action={OLDEST_MESSAGE_ACTION_ID} data-native-dock-action={OLDEST_MESSAGE_ACTION_ID} onClick={() => void navigateToOldestMessage()} disabled={loadingOldestMessage} title={t('scrollToTop')} aria-label={t('scrollToTop')}>
                    {loadingOldestMessage ? <LoaderCircle size={14} className={styles.toolbarSpinner} /> : <ArrowUp size={14} />}
                  </button>
                )}
                {showNativeBrowseMessages && totalChatLength > 0 && (
                  <button type="button" className={styles.toolbarBtn} onClick={() => setMessageNavigatorOpen(true)} title={t('messageNavigator.open')} aria-label={t('messageNavigator.open')}>
                    <List size={14} />
                  </button>
                )}
                {messageEditDraft?.chatId === chatId && (
                  <button type="button" className={clsx(styles.toolbarBtn, styles.toolbarBtnActive)} onClick={returnToEditedMessage} title={t('messageNavigator.returnToEdit')} aria-label={t('messageNavigator.returnToEdit')}>
                    <Pencil size={14} />
                  </button>
                )}
              </div>
              {dockQuickToolbar && <QuickToolbar />}
            </div>
            <ChatFindBar
              chatId={chatId}
              open={chatFindOpen}
              focusRequest={chatFindFocusRequest}
              onClose={closeChatFind}
              onNavigate={setChatFindTarget}
              onClearTarget={clearChatFindTarget}
              onQueryChange={setChatFindQuery}
            />
            <MessageNavigator
              chatId={chatId}
              open={messageNavigatorOpen}
              onClose={() => setMessageNavigatorOpen(false)}
              onNavigate={setChatFindTarget}
            />
            <MessageList
              messages={messages}
              chatId={chatId}
              isStreaming={isStreaming}
              findTarget={chatFindTarget}
              findQuery={chatFindQuery}
            />
            <ScrollToBottom key={chatId} displayReady={!chatChromeEntering} />
            <CouncilPill />
            {messageSelectMode && <MessageSelectBar chatId={chatId} />}
            <div data-spindle-mount="chat_bottom_dock" data-spindle-scope={`chat:${chatId}:bottom-dock`} data-dock-request="strip" />
            <InputArea key={chatId} chatId={chatId} onNavigateHome={handleNavigateHome} onOpenChatFind={openChatFind} />
          </div>
        </div>

        {!portraitAtWorkspaceEdge && portraitPanelSide === 'right' && portraitSide}
        <div data-spindle-mount="chat_sidebar_right" data-spindle-scope={`chat:${chatId}:sidebar-right`} style={{ display: 'contents' }} />
        <div data-spindle-mount="lorebook_half_workspace" data-spindle-scope={`chat:${chatId}:lorebook-half-workspace`} />
        <div data-spindle-mount="chat_surface_side" data-spindle-scope={`chat:${chatId}:surface-side`} />
      </div>
      {isMobile && !portraitSurfaceOccupied && portraitPanelSide !== 'none' && (
        <PortraitPanel
          side={portraitPanelSide}
          mobileDrawer
          open={portraitPanelOpen}
        />
      )}
      {portraitBackdropVisible && (
        <div
          className={styles.portraitBackdrop}
          onClick={togglePortraitPanel}
          aria-hidden="true"
        />
      )}
      <ExpressionDisplay isMobile={isMobile} onSideDockChange={setExpressionDockSide} />
      {portraitAtWorkspaceEdge && portraitSide}
      <FloatingAvatarViewer />
    </div>
  )
}
