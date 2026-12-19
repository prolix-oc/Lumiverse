import { useEffect, useRef } from 'react'
import {
  wsClient,
  WS_OPEN,
  WS_CLOSE,
  WS_PONG,
  WS_AUTH_ERROR,
  WS_RESUME_RECOVERY_START,
  WS_RESUME_RECOVERY_COMPLETE,
  WS_RESUME_RECOVERY_FAILED,
} from './client'
import { sendRoomAction, relayClient } from './relayClient'
import { buildActivePersonaSnapshot, activePersonaAddonSignature } from '@/lib/personaSnapshot'
import { buildActivePersonaLorebook } from '@/lib/personaLorebook'
import { EventType } from './events'
import { useStore } from '@/store'
import type { ExtensionCommandState } from '@/store/slices/spindle-placement'
import type { DecisionConnectionProfile } from '@/types/api'
import { shouldSyncExtensionsAfterConnected } from './connected-extension-sync'
import { createRegexRefreshScheduler } from './regex-refresh'
import {
  createProviderRegistryProjection,
  FRONTEND_PROVIDER_SCOPE,
  type ProviderRegistryChangedPayload,
  type ProviderRegistryProjection,
} from './provider-registry-projection'
import { hasUnsavedSettings, settingsUpdateKeys, shouldReloadSettingsAfterUpdate } from '@/store/slices/settings'
import { routeBackendMessage, routeFrontendProcessEvent, loadFrontendExtension } from '@/lib/spindle/loader'
import { applyMessageTagRuntimeCapabilityChange } from '@/lib/spindle/message-tag-runtime-readiness'
import { applyHostAction, type HostActionRuntime } from '@/lib/spindle/host-actions'
import { spindleApi } from '@/api/spindle'
import { messagesApi } from '@/api/chats'
import { multiplayerApi } from '@/api/multiplayer'
import { imageGenApi } from '@/api/image-gen'
import { generateApi } from '@/api/generate'
import { operatorApi } from '@/api/operator'
import { presetsApi } from '@/api/presets'
import { refreshAppDataAfterImport } from '@/hooks/useAppInit'
import { refreshCachedCharacters } from '@/hooks/useCharacterCatalog'
import { readAccountEpoch } from '@/lib/shared-read'
import { toast } from '@/lib/toast'
import { notifyImageDeleted, notifyDeletionOperation, notifyDeletionReconnect, notifyGalleryItemRemoved, onImageDeleted, type DeletionOperation, type GalleryItemRemoved } from '@/lib/deletion-events'
import i18n from '@/i18n'
import {
  invalidateDisplayRegexCache,
  invalidateDisplayRegexCacheForMessage,
  invalidateDisplayRegexCacheForVars,
  invalidateDisplayRegexCacheForPresetHistory,
} from '@/hooks/useDisplayRegex'
import { selectedPresetHistorySignature } from '@/lib/preset-history'
import { triggerTTSAutoPlay } from '@/hooks/useTTSAutoPlay'
import { recoverPooledGeneration, requestStreamGapRecovery } from '@/lib/generation-recovery'
import { getIOSAppState, subscribeIOSAppState } from '@/lib/ios-app-state'
import type {
  StreamTokenPayload,
  GenerationStartedPayload,
  GenerationInProgressPayload,
  GenerationPhaseChangedPayload,
  GenerationEndedPayload,
  GenerationMetricsReadyPayload,
  GenerationBreakdownReadyPayload,
  GenerationAcknowledgedPayload,
  MessageSentPayload,
  MessageEditedPayload,
  MessageDeletedPayload,
  MessageSwipedPayload,
  ChatChangedPayload,
  LumiPipelineStartedPayload,
  LumiModuleDonePayload,
  LumiPipelineCompletedPayload,
  GroupTurnStartedPayload,
  GroupRoundCompletePayload,
  RoomStatusPayload,
  RoomInviteCodePayload,
  RoomJoinRejectedPayload,
  RoomParticipantJoinedPayload,
  RoomParticipantLeftPayload,
  RoomParticipantKickedPayload,
  RoomPersonaChangedPayload,
  RoomTurnChangedPayload,
  RoomTurnSkippedPayload,
  RoomPresencePayload,
  SystemSmartAlertPayload,
} from '@/types/ws-events'
import type { ConnectionProfile, Message } from '@/types/api'
import type { ChatHeadStatus } from '@/types/store'
import type { RoomStateView } from '@/types/multiplayer'
import type { CouncilToolResult } from 'lumiverse-spindle-types'
import type { ActivatedWorldInfoEntry, WorldInfoStats } from '@/types/api'
import { playNotificationPing } from '@/lib/notificationAudio'
import { subscribeDesktopDiscordPresenceRefresh } from '@/lib/desktop-discord-presence'
import {
  extensionUpdateFingerprint,
  pruneAnnouncedExtensionUpdates,
  selectToastableExtensionUpdates,
} from '@/lib/spindle/update-notifications'

const LOCAL_STREAM_PLACEHOLDER_PREFIX = '__stream_placeholder_'
const LOCAL_REGEN_PLACEHOLDER_PREFIX = '__regen_placeholder_'

function isLocalStreamPlaceholderId(id: string | null | undefined) {
  return !!id && (
    id.startsWith(LOCAL_STREAM_PLACEHOLDER_PREFIX)
    || id.startsWith(LOCAL_REGEN_PLACEHOLDER_PREFIX)
  )
}

const MAX_TOAST_ERROR_LENGTH = 800
const MULTIPLAYER_CHAT_HEAD_PREFIX = 'mp-room:'
const EXTENSION_UPDATE_STARTUP_RETRY_MS = 1_000
const EXTENSION_UPDATE_STARTUP_RETRY_MAX_MS = 5_000

/**
 * The websocket bridge receives already-authorized UI navigation requests from
 * the backend. Keep their execution on the same fail-closed host-action
 * switch used by frontend surface invocations instead of maintaining a second
 * navigation implementation here.
 */
const spindleUiActionRuntime: HostActionRuntime = {
  openDrawer: (id) => useStore.getState().openDrawer(id),
  closeDrawer: () => useStore.getState().closeDrawer(),
  openSettings: (id) => useStore.getState().openSettings(id),
  closeSettings: () => useStore.getState().closeSettings(),
  openCommandPalette: () => useStore.getState().openCommandPalette(),
  closeCommandPalette: () => useStore.getState().closeCommandPalette(),
  runCommand: () => { throw new Error('HOST_ACTION_UNMAPPED:command') },
  navigate: () => { throw new Error('HOST_ACTION_UNMAPPED:route') },
  setEditingCharacterId: () => { throw new Error('HOST_ACTION_UNMAPPED:modal') },
  openWorldBookEditor: () => { throw new Error('HOST_ACTION_UNMAPPED:modal') },
  invokeInputBarAction: () => { throw new Error('HOST_ACTION_UNMAPPED:input_bar_action') },
  invokeExtensionCommand: () => { throw new Error('HOST_ACTION_UNMAPPED:ext_command') },
  switchPersona: () => { throw new Error('HOST_ACTION_UNMAPPED:entity_action') },
  switchPreset: () => { throw new Error('HOST_ACTION_UNMAPPED:entity_action') },
  applyTheme: () => { throw new Error('HOST_ACTION_UNMAPPED:entity_action') },
  openCharacterChat: () => { throw new Error('HOST_ACTION_UNMAPPED:entity_action') },
}

const LIVE_GENERATION_HEAD_STATUSES = new Set<ChatHeadStatus>([
  'assembling',
  'council',
  'waiting',
  'reasoning',
  'streaming',
])

function isLiveGenerationHead(status: ChatHeadStatus, generationId: string): boolean {
  return !generationId.startsWith(MULTIPLAYER_CHAT_HEAD_PREFIX) && LIVE_GENERATION_HEAD_STATUSES.has(status)
}

function participantName(room: RoomStateView, participantId: string | null): string | null {
  if (!participantId) return null
  const participant = room.participants.find((p) => p.id === participantId)
  return participant?.persona?.name || participant?.displayName || null
}

function normalizeGenerationHeadStatus(raw: string | undefined): ChatHeadStatus {
  switch (raw) {
    case 'assembling':
    case 'council':
    case 'waiting':
    case 'reasoning':
    case 'streaming':
    case 'completed':
    case 'stopped':
    case 'error':
      return raw
    default:
      return 'waiting'
  }
}

function syncMultiplayerChatHead(
  room: RoomStateView,
  opts: { characterName?: string; characterAvatar?: string | null } = {},
): void {
  const state = useStore.getState()
  const existing = state.chatHeads.find((h) => h.chatId === room.chatId)
  if (existing && isLiveGenerationHead(existing.status, existing.generationId)) return

  const myParticipantId = room.selfParticipantId ?? state.mpMyParticipantId
  const freeformOpen =
    room.turnStrategy === 'freeform' &&
    room.freeformDeadline != null &&
    Date.now() / 1000 < room.freeformDeadline
  const myTurn = room.turnStrategy === 'round_robin' && room.currentTurnParticipantId === myParticipantId
  const currentName = participantName(room, room.currentTurnParticipantId)

  const status: ChatHeadStatus = freeformOpen
    ? 'mp_freeform'
    : myTurn
      ? 'mp_your_turn'
      : 'mp_waiting_turn'
  const subtitle = freeformOpen
    ? 'Freeform window open'
    : myTurn
      ? 'Your turn'
      : currentName
        ? `Waiting for ${currentName}`
        : 'Waiting for the room'

  state.addChatHead({
    generationId: `${MULTIPLAYER_CHAT_HEAD_PREFIX}${room.roomId}`,
    chatId: room.chatId,
    characterName: opts.characterName || existing?.characterName || state.activeChatName || 'Multiplayer chat',
    characterId: existing?.characterId || (state.mpIsHost && state.activeChatId === room.chatId ? state.activeCharacterId ?? undefined : undefined),
    avatarUrl: opts.characterAvatar ?? state.mpCharacterAvatar ?? existing?.avatarUrl ?? null,
    status,
    model: '',
    startedAt: existing?.startedAt ?? Date.now(),
    subtitle,
    multiplayerRoomId: room.roomId,
  })
}

function syncMultiplayerChatHeadFromStore(): void {
  const state = useStore.getState()
  if (!state.mpRoomId || !state.mpChatId) return
  syncMultiplayerChatHead({
    roomId: state.mpRoomId,
    chatId: state.mpChatId,
    status: 'open',
    turnStrategy: state.mpTurnStrategy,
    freeformDeadline: state.mpFreeformDeadline,
    currentTurnParticipantId: state.mpCurrentTurnParticipantId,
    turnOrder: state.mpTurnOrder,
    round: state.mpRound,
    participants: state.mpParticipants,
    settings: state.mpSettings ?? undefined,
    selfParticipantId: state.mpMyParticipantId ?? undefined,
  })
}

// Last-line-of-defense sanitizer for error strings rendered in toasts. The
// backend already strips HTML/oversize bodies from provider errors, but this
// keeps a misbehaving provider (or a stale backend) from wedging the toast
// layout with a 50KB Cloudflare 503 page.
function sanitizeToastMessage(raw: string | undefined | null): string {
  if (!raw) return 'Generation failed'
  const stripped = /<\w[^>]*>/.test(raw)
    ? raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : raw
  return stripped.length > MAX_TOAST_ERROR_LENGTH
    ? `${stripped.slice(0, MAX_TOAST_ERROR_LENGTH - 1)}…`
    : stripped
}

interface EmptyGeneratedSwipeTarget {
  chatId: string
  messageId: string
  swipeId: number
}

function getEmptyGeneratedSwipeTarget(state: ReturnType<typeof useStore.getState>, chatId?: string): EmptyGeneratedSwipeTarget | null {
  if ((state.streamingGenerationType ?? '') !== 'swipe') return null
  if (!chatId || !state.regeneratingMessageId || state.streamingSwipeId == null) return null
  const buffered = state.getStreamBuffers().content || state.streamingContent
  if (buffered.trim().length > 0) return null
  // Reasoning-only failures still carry useful output and diagnostics.
  if (state.getStreamBuffers().reasoning || state.streamingReasoning) return null
  return { chatId, messageId: state.regeneratingMessageId, swipeId: state.streamingSwipeId }
}

async function deleteEmptyGeneratedSwipe(
  target: EmptyGeneratedSwipeTarget | null,
  messages: Message[],
): Promise<Message[]> {
  if (!target) return messages
  const message = messages.find((m) => m.id === target.messageId)
  if (!message || message.swipes.length <= 1) return messages
  const swipeContent = message.swipes[target.swipeId]
  if (typeof swipeContent !== 'string' || swipeContent.trim().length > 0) return messages

  try {
    const updated = await messagesApi.deleteSwipe(target.chatId, target.messageId, target.swipeId)
    return messages.map((m) => (m.id === updated.id ? updated : m))
  } catch (err) {
    console.error('[useWebSocket] Failed to delete empty generated swipe:', err)
    return messages
  }
}

let providerProjection: ProviderRegistryProjection | null = null

function bindProviderProjection(userId: string | null | undefined): ProviderRegistryProjection | null {
  if (!userId) {
    providerProjection = null
    return null
  }
  if (!providerProjection || providerProjection.authorizedUserId !== userId) {
    providerProjection = createProviderRegistryProjection({
      authorizedUserId: userId,
      authorizedScope: FRONTEND_PROVIDER_SCOPE,
    })
  }
  return providerProjection
}

const MACRO_VARS_PREFIX = 'metadata.macro_variables.'
const CHAT_VARS_PREFIX = 'metadata.chat_variables.'

interface VarChangeSummary {
  bagWideVarChange: boolean
  changedVars: ReadonlySet<string>
}

function summarizeVarChanges(changedFields: readonly string[]): VarChangeSummary {
  const changedVars = new Set<string>()
  let sawBareBag = false
  for (const f of changedFields) {
    if (f === 'metadata.macro_variables' || f === 'metadata.chat_variables') {
      sawBareBag = true
      continue
    }
    if (f.startsWith(MACRO_VARS_PREFIX)) {
      const tail = f.slice(MACRO_VARS_PREFIX.length)
      const dot = tail.indexOf('.')
      if (dot > 0) changedVars.add(`${tail.slice(0, dot)}:${tail.slice(dot + 1)}`)
    } else if (f.startsWith(CHAT_VARS_PREFIX)) {
      changedVars.add(`chat:${f.slice(CHAT_VARS_PREFIX.length)}`)
    }
  }
  // Bare bag path is bag-wide only when no leaves describe the change (BE emits both).
  const bagWideVarChange = sawBareBag && changedVars.size === 0
  return { bagWideVarChange, changedVars }
}

/**
 * Fetch the latest messages using the tail endpoint (single request).
 * Returns the last N messages from the chat, where N is the user's messagesPerPage setting.
 */
function fetchLatestMessages(chatId: string) {
  const state = useStore.getState()
  const pageSize = state.messagesPerPage || 50
  const requestSnapshot = state.activeChatId === chatId ? {
    ids: state.messages.filter(message => !isLocalStreamPlaceholderId(message.id)).map(message => message.id), total: state.totalChatLength,
  } : undefined
  return messagesApi.list(chatId, { limit: pageSize, tail: true }).then(page => ({ ...page, requestSnapshot }))
}

function isCurrentGeneration(chatId: string, epoch: number) {
  const state = useStore.getState()
  return state.activeChatId === chatId && !state.streamingNavigationPaused
    && state.getGenerationEpoch() === epoch
}

// Deferred generation metrics (tokenCount / TTFT / TPS / model / provider / preset) are
// persisted *after* GENERATION_ENDED and pushed via GENERATION_METRICS_READY,
// which races that event's reconciliation re-fetch (the fetch can read the row
// before the metrics land). Buffer the last few keyed by message id so the
// reconciliation can re-apply them if its setMessages won the race and wiped the
// live patch. Bounded FIFO — only the most recent generations matter.
const PENDING_METRICS_MAX = 20
const pendingGenerationMetrics = new Map<string, GenerationMetricsReadyPayload>()

/** Patch buffered/live metrics onto the in-store message (no-op if absent). */
function applyGenerationMetrics(payload: GenerationMetricsReadyPayload): void {
  const state = useStore.getState()
  if (!payload.messageId) return
  if (payload.tokenCount == null && !payload.generationMetrics) return
  const msg = payload.chatId === state.activeChatId ? state.messages.find((m) => m.id === payload.messageId) : undefined
  if (!msg) {
    // History macros can read beyond the loaded page or from a cached, inactive chat.
    if (payload.generationMetrics?.presetId || payload.generationMetrics?.presetName) {
      invalidateDisplayRegexCacheForPresetHistory(payload.chatId)
    }
    return
  }
  // Metrics are anchored to the generated swipe; top-level extra is the active
  // swipe's projection. Skip when the user is viewing a different swipe — the
  // persisted value surfaces when they navigate to it.
  if (payload.swipeId != null && msg.swipe_id !== payload.swipeId) return
  const generationMetricsBySwipe = payload.generationMetrics && Array.isArray(msg.extra.generationMetricsBySwipe)
    ? [...msg.extra.generationMetricsBySwipe] : undefined
  if (generationMetricsBySwipe) generationMetricsBySwipe[msg.swipe_id] = payload.generationMetrics
  state.updateMessage(payload.messageId, {
    extra: {
      ...msg.extra,
      ...(payload.tokenCount != null ? { tokenCount: payload.tokenCount } : {}),
      ...(payload.generationMetrics ? { generationMetrics: payload.generationMetrics } : {}),
      ...(generationMetricsBySwipe ? { generationMetricsBySwipe } : {}),
    },
  })
  invalidatePresetHistoryForChange(payload.chatId, msg, useStore.getState().messages.find(m => m.id === msg.id))
}

function invalidatePresetHistoryForChange(chatId: string, before: Message | null | undefined, after: Message | null | undefined) {
  // An event for unloaded history can still change another message's macro output.
  if (before === undefined || selectedPresetHistorySignature(before) !== selectedPresetHistorySignature(after)) {
    invalidateDisplayRegexCacheForPresetHistory(chatId)
  }
}

function withReasoningSnapshot(
  message: Message,
  reasoning: string,
  reasoningDuration: number | null | undefined,
  swipeId: number | null | undefined,
): Message {
  // Top-level extra.reasoning is the active-swipe projection. If the generation
  // finished on a background swipe, don't project it onto the visible swipe.
  if (swipeId != null && message.swipe_id !== swipeId) return message
  if (typeof message.extra?.reasoning === 'string' && message.extra.reasoning.length > 0) return message
  return {
    ...message,
    extra: {
      ...(message.extra || {}),
      reasoning,
      ...(reasoningDuration != null ? { reasoningDuration } : {}),
    },
  }
}

function patchMessageReasoningSnapshot(
  messageId: string | undefined,
  reasoning: string,
  reasoningDuration: number | null | undefined,
  swipeId: number | null | undefined,
): void {
  if (!messageId || !reasoning) return
  const state = useStore.getState()
  const message = state.messages.find((m) => m.id === messageId)
  if (!message) return
  const patched = withReasoningSnapshot(message, reasoning, reasoningDuration, swipeId)
  if (patched === message) return
  state.updateMessage(messageId, { extra: patched.extra })
}

/**
 * Push the current extension-registered drawer tab list to the backend so
 * `spindle.ui.getDrawerTabs()` can enumerate them. Built-in drawer tabs are
 * mirrored backend-side; only extension tabs need to be synced.
 */
function sendDrawerTabRegistrySnapshot(drawerTabs: ReadonlyArray<{
  id: string
  extensionId: string
  title: string
  shortName?: string
  description?: string
  keywords?: string[]
}>) {
  wsClient.send({
    type: 'SPINDLE_UI_REGISTRY_SYNC',
    drawerTabs: drawerTabs.map((t) => ({
      id: t.id,
      extensionId: t.extensionId,
      tabName: t.title,
      shortName: t.shortName,
      tabDescription: t.description,
      keywords: t.keywords,
    })),
  })
}

async function refreshLoomRegistry() {
  const epoch = readAccountEpoch()
  const result = await presetsApi.listRegistryAll({ provider: 'loom' })
  if (epoch !== readAccountEpoch()) return
  useStore.getState().setLoomRegistry(Object.fromEntries(
    result.data.map((preset) => [
      preset.id,
      {
        name: preset.name,
        blockCount: preset.block_count,
        coverUrl: preset.cover_url ?? null,
        updatedAt: preset.updated_at,
        cacheRevision: preset.cache_revision,
        isDefault: false,
      },
    ]),
  ))
}

export function useWebSocket() {
  const store = useStore
  const isAuthenticated = useStore((s) => s.isAuthenticated)
  const userId = useStore((s) => s.user?.id)
  // A logout/login of the same account can be batched into one React render.
  const accountEpoch = useStore(() => readAccountEpoch())
  const userRole = useStore((s) => s.user?.role)
  const settingsLoaded = useStore((s) => s.settingsLoaded)
  const activeChatId = useStore((s) => s.activeChatId)
  const spindleInfoLoggingEnabled = useStore((s) => s.spindleSettings.infoLoggingEnabled)
  const lastExtensionSyncAtRef = useRef(0)
  const lastOperatorUpdateToastKeyRef = useRef<string | null>(null)
  const announcedExtensionUpdatesRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    wsClient.setSpindleInfoLogging(spindleInfoLoggingEnabled)
  }, [spindleInfoLoggingEnabled])

  useEffect(() => {
    if (!isAuthenticated) {
      lastOperatorUpdateToastKeyRef.current = null
      return
    }

    if (userRole !== 'owner' && userRole !== 'admin') {
      lastOperatorUpdateToastKeyRef.current = null
      return
    }

    let cancelled = false

    const syncOperatorStatus = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const status = await operatorApi.getStatus()
        if (cancelled) return

        store.getState().setOperatorStatus(status)

        if (!status.updateAvailable) {
          lastOperatorUpdateToastKeyRef.current = null
          return
        }

        const toastKey = `${status.commitsBehind}:${status.latestUpdateMessage}`
        if (lastOperatorUpdateToastKeyRef.current === toastKey) return

        lastOperatorUpdateToastKeyRef.current = toastKey
        toast.info(
          i18n.t('common.toast.operatorUpdatesAvailable', {
            count: status.commitsBehind,
            suffix: status.latestUpdateMessage ? ` - ${status.latestUpdateMessage}` : '',
          }),
          { title: i18n.t('common.toast.operatorUpdateTitle'), duration: 7000 },
        )
      } catch {
        // Ignore transient operator status errors outside the Operator panel.
      }
    }

    syncOperatorStatus()
    const interval = window.setInterval(syncOperatorStatus, 30_000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [isAuthenticated, store, userRole])

  useEffect(() => {
    if (!isAuthenticated) {
      announcedExtensionUpdatesRef.current = new Set()
      return
    }

    let cancelled = false
    let startupRetryTimer: number | null = null
    let startupRetryDelay = EXTENSION_UPDATE_STARTUP_RETRY_MS
    let initialSnapshotComplete = false

    function scheduleStartupRetry() {
      if (cancelled || startupRetryTimer !== null) return
      const delay = startupRetryDelay
      startupRetryTimer = window.setTimeout(() => {
        startupRetryTimer = null
        startupRetryDelay = Math.min(
          startupRetryDelay * 2,
          EXTENSION_UPDATE_STARTUP_RETRY_MAX_MS,
        )
        void syncExtensionUpdates()
      }, delay)
    }

    async function syncExtensionUpdates() {
      if (document.visibilityState !== 'visible') return
      try {
        const snapshot = await spindleApi.getUpdates()
        if (cancelled) return

        store.getState().setExtensionUpdates(snapshot.updates)
        if (snapshot.checkedAt === null || snapshot.checking) {
          scheduleStartupRetry()
          return
        }
        initialSnapshotComplete = true
        startupRetryDelay = EXTENSION_UPDATE_STARTUP_RETRY_MS
        if (!settingsLoaded) return

        const announced = pruneAnnouncedExtensionUpdates(
          announcedExtensionUpdatesRef.current,
          snapshot.updates,
        )
        const newToastable = selectToastableExtensionUpdates(
          snapshot.updates,
          store.getState().spindleSettings.extensionUpdateToastDisabled,
          announced,
        )
        announcedExtensionUpdatesRef.current = announced
        if (newToastable.length === 0) return

        for (const update of newToastable) {
          announcedExtensionUpdatesRef.current.add(extensionUpdateFingerprint(update))
        }

        const shownNames = newToastable.slice(0, 3).map((update) => update.name)
        const remaining = newToastable.length - shownNames.length
        const suffix = shownNames.length > 0
          ? `: ${shownNames.join(', ')}${remaining > 0 ? ` +${remaining}` : ''}`
          : ''
        toast.info(
          i18n.t('common.toast.extensionUpdatesAvailable', {
            count: newToastable.length,
            suffix,
          }),
          {
            title: i18n.t('common.toast.extensionUpdateTitle'),
            duration: 8000,
            action: {
              label: i18n.t('common.toast.viewExtensions'),
              onClick: () => {
                const state = store.getState()
                state.closeSettings()
                state.openDrawer('spindle')
              },
            },
          },
        )
      } catch {
        if (!initialSnapshotComplete) scheduleStartupRetry()
      }
    }

    void syncExtensionUpdates()
    const interval = window.setInterval(syncExtensionUpdates, 30_000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
      if (startupRetryTimer !== null) window.clearTimeout(startupRetryTimer)
    }
  }, [isAuthenticated, settingsLoaded, store])

  useEffect(() => {
    if (!isAuthenticated || !userId) return

    const isCurrentAccount = () => readAccountEpoch() === accountEpoch
      && store.getState().isAuthenticated && store.getState().user?.id === userId

    const syncExtensions = (force = false) => {
      if (!isCurrentAccount()) return
      const now = Date.now()
      if (!force && now - lastExtensionSyncAtRef.current < 1000) return
      lastExtensionSyncAtRef.current = now
      store.getState().loadExtensions()
    }

    // WS auth uses cookies — no token needed in the URL.
    // Connect only once; the singleton client handles reconnects internally.
    wsClient.connect()

    const regexRefresh = createRegexRefreshScheduler((shouldApply) => store.getState().loadRegexScripts(shouldApply))

    const unsubs = [
      wsClient.on(EventType.DECISION_CONNECTION_CHANGED, (payload: { id: string; deleted?: boolean; profile?: DecisionConnectionProfile; duplicatedFromId?: string }) => {
        const store = useStore.getState()
        if (payload.deleted) store.removeDecisionProfile(payload.id)
        else if (payload.profile) {
          if (payload.profile.is_default) {
            for (const profile of store.decisionProfiles) if (profile.id !== payload.id && profile.is_default) store.updateDecisionProfile(profile.id, { is_default: false })
          }
          store.addDecisionProfile(payload.profile, payload.duplicatedFromId ? { afterId: payload.duplicatedFromId } : undefined)
        }
      }),
      subscribeDesktopDiscordPresenceRefresh(wsClient),
      // Connection lifecycle — drives the full-screen "Server connection lost"
      // overlay. Each disconnect resets all three signals; reconnect flips them
      // back to true (socket open → CONNECTED with role → pong received).
      wsClient.on(WS_OPEN, () => {
        invalidateDisplayRegexCacheForPresetHistory()
        notifyDeletionReconnect()
        store.getState().setWsConnected(true)
        // Push the current extension drawer-tab snapshot so the backend's
        // spindle.ui.getDrawerTabs() can enumerate extension-added tabs.
        sendDrawerTabRegistrySnapshot(store.getState().drawerTabs)
      }),
      wsClient.on(WS_CLOSE, () => {
        store.getState().setWsConnected(false)
        bindProviderProjection(store.getState().user?.id)?.beginReconnectResync()
      }),
      wsClient.on(WS_PONG, () => {
        store.getState().setWsRoundTripVerified(true)
      }),
      // A backgrounded PWA cannot use its frozen JS timers as evidence that
      // the server died. Keep the failure overlay suppressed until a fresh,
      // correlated foreground ping succeeds or the recovery window expires.
      wsClient.on(WS_RESUME_RECOVERY_START, () => {
        store.getState().setWsResumeRecovering(true)
      }),
      wsClient.on(WS_RESUME_RECOVERY_COMPLETE, () => {
        notifyDeletionReconnect()
        store.getState().setWsResumeRecovering(false)
        void reconcileActiveChatOnResume()
      }),
      wsClient.on(WS_RESUME_RECOVERY_FAILED, () => {
        store.getState().setWsResumeRecovering(false)
      }),
      wsClient.on(WS_AUTH_ERROR, () => {
        // Server has explicitly rejected our session — the cookie is invalid
        // (e.g. logged out elsewhere, server restart with cleared sessions).
        // Re-check the session so AuthGuard can redirect to /login instead of
        // leaving the user stuck behind the connection-lost overlay forever.
        store.getState().checkSession().catch(() => {
          /* AuthGuard reads isAuthenticated; checkSession sets it on failure */
        })
      }),

      wsClient.on(EventType.MESSAGE_SENT, (payload: MessageSentPayload) => {
        const state = store.getState()
        invalidatePresetHistoryForChange(payload.chatId, null, payload.message)
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          if (payload.message?.id) invalidateDisplayRegexCacheForMessage(payload.message.id)
          if (payload.inserted) {
            state.insertMessage(payload.message)
            return
          }

          // Suppress completed assistant messages while streaming — the streaming
          // card already displays the content. GENERATION_ENDED will reconcile
          // the full message list, preventing a duplicate bubble flash.
          if (!payload.authored && state.isStreaming && state.streamingRenderMode !== "persisted-message" && !payload.message.is_user && payload.message.content) return

          // If streaming with a placeholder (regeneration), replace it with the
          // real staged message from the backend instead of adding a duplicate.
          if (
            !payload.authored && state.isStreaming &&
            isLocalStreamPlaceholderId(state.regeneratingMessageId) &&
            !payload.message.is_user &&
            !payload.message.content
          ) {
            state.removeMessage(state.regeneratingMessageId)
            state.addMessage(payload.message)
            state.setRegeneratingMessageId(payload.message.id)
            return
          }

          // Normal send: backend stages an empty assistant message before generation.
          // Add it to the store and set it as the regenerating target so streaming
          // renders in-place on this card instead of spawning a duplicate ephemeral bubble.
          if (
            !payload.authored && state.isStreaming &&
            !state.regeneratingMessageId &&
            !payload.message.is_user &&
            !payload.message.content
          ) {
            state.addMessage(payload.message)
            state.setRegeneratingMessageId(payload.message.id)
            return
          }

          state.addMessage(payload.message)
        }
      }),

      wsClient.on(EventType.MESSAGE_EDITED, (payload: MessageEditedPayload) => {
        const state = store.getState()
        invalidatePresetHistoryForChange(payload.chatId, state.messages.find(m => m.id === payload.message?.id), payload.message)
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          const next = payload.message
          const preset = next?.extra?.spindle_metadata?.preset_contexts?.[next.swipe_id]
          const previous = preset?.preset_id ? state.messages.find(message => message.id === next?.id) : undefined
          const previousFields = previous as unknown as Record<string, unknown> | undefined
          const nextFields = next as unknown as Record<string, unknown>
          // Hidden swipes can stream without changing the selected message's render inputs.
          const samePresetFrame = !!preset?.preset_id && previousFields && Object.keys({ ...previousFields, ...nextFields }).every(key =>
            ['swipes', 'swipe_dates', 'revision'].includes(key) || (key === 'extra'
              ? JSON.stringify(previousFields.extra) === JSON.stringify(nextFields.extra)
              : previousFields[key] === nextFields[key]),
          )
          if (next?.id && !samePresetFrame) invalidateDisplayRegexCacheForMessage(next.id)

          // A continue buffer appends to saved text until the terminal event.
          // Adopt later edits atomically with buffer cleanup to avoid duplicating it.
          if (state.isStreaming && state.streamingGenerationType === 'continue') {
            const msgs = state.messages
            const lastAssistant = msgs.length > 0 ? msgs[msgs.length - 1] : null
            if (lastAssistant && !lastAssistant.is_user && lastAssistant.id === payload.message.id) {
              if (state.activeGenerationId && state.hasGenerationEnded(state.activeGenerationId)) {
                state.endStreaming(payload.message)
              }
              return
            }
          }
          state.updateMessage(payload.message.id, payload.message)
        }
      }),

      wsClient.on(EventType.MESSAGE_DELETED, (payload: MessageDeletedPayload) => {
        const state = store.getState()
        invalidatePresetHistoryForChange(payload.chatId, state.messages.find(m => m.id === payload.messageId), null)
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          state.removeMessage(payload.messageId)
          if (payload.messageId) invalidateDisplayRegexCacheForMessage(payload.messageId)
        }
      }),

      wsClient.on(EventType.MESSAGE_SWIPED, (payload: MessageSwipedPayload) => {
        const state = store.getState()
        invalidatePresetHistoryForChange(payload.chatId, state.messages.find(m => m.id === payload.message?.id), payload.message)
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          state.updateMessage(payload.message.id, payload.message)
          // Deleting a swipe shifts indices, so a pending "new swipe" pointer is
          // no longer trustworthy — drop it.
          if (payload.action === 'deleted' && payload.message?.id) {
            state.clearUnseenSwipe(payload.message.id)
          }
          if (payload.message?.id) invalidateDisplayRegexCacheForMessage(payload.message.id)
        }
      }),

      wsClient.on(EventType.CHAT_CHANGED, (payload: ChatChangedPayload) => {
        const state = store.getState()
        const changedChatId = payload.chat?.id ?? payload.chatId
        if (changedChatId !== state.activeChatId) return
        if (state.streamingNavigationPaused) return

        if (payload.chat) {
          state.setActiveChatName(payload.chat.name ?? null)
          state.setActiveChatMetadata(payload.chat.metadata ?? null)
          const wallpaper = payload.chat.metadata?.wallpaper as import('@/types/store').WallpaperRef | undefined
          state.setActiveChatWallpaper(wallpaper?.image_id ? wallpaper : null)
          const avatarOverride = payload.chat.metadata?.active_avatar_id as string | undefined
          state.setActiveChatAvatarId(avatarOverride || null)
        }

        const changedFields = payload.changedFields
        if (changedFields === undefined) {
          invalidateDisplayRegexCache()
          return
        }
        const { bagWideVarChange, changedVars } = summarizeVarChanges(changedFields)
        if (changedVars.size > 0 && !bagWideVarChange) {
          invalidateDisplayRegexCacheForVars(changedVars)
          return
        }
        if (bagWideVarChange) {
          invalidateDisplayRegexCache()
        }
      }),

      wsClient.on(EventType.GENERATION_STARTED, (payload: GenerationStartedPayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          if (state.isGroupChat && payload.characterId) {
            state.setActiveGroupCharacter(payload.characterId)
            state.setRespondingCharacterId(payload.characterId)
          }
          if (state.activeGenerationId !== payload.generationId) {
            state.startStreaming(payload.generationId, payload.targetMessageId, payload.generationType, payload.renderMode)
          } else if (payload.targetMessageId && state.regeneratingMessageId !== payload.targetMessageId) {
            // Generation already wired via HTTP response — just set the target message.
            // This happens when council sidecar stages a message after startStreaming was
            // called without a targetMessageId (e.g. regeneration flow).
            state.setRegeneratingMessageId(payload.targetMessageId)
          }
          // startStreaming can reject a late event for an ended generation.
          if (store.getState().activeGenerationId !== payload.generationId) return
          // Anchor the streaming buffer to its swipe so the user can navigate to
          // other swipes mid-generation without smearing live tokens onto them.
          state.setStreamingSwipeId(payload.targetSwipeId ?? null, payload.backgroundSwipe === true)
          // A new generation supersedes any stale "new swipe ready" badge on this
          // message — the upcoming completion will re-flag the fresh swipe if needed.
          if (payload.targetMessageId) state.clearUnseenSwipe(payload.targetMessageId)
        }
        // Track as a chat head so it appears if user navigates away
        state.addChatHead({
          generationId: payload.generationId,
          chatId: payload.chatId,
          characterName: payload.characterName || 'Assistant',
          characterId: state.mpChatId === payload.chatId && !state.mpIsHost ? undefined : payload.characterId,
          avatarUrl: state.mpChatId === payload.chatId ? state.mpCharacterAvatar : null,
          status: 'assembling',
          model: '',
          startedAt: Date.now(),
          subtitle: state.mpChatId === payload.chatId ? 'Generating reply' : undefined,
        })
      }),

      wsClient.on(EventType.GENERATION_IN_PROGRESS, (payload: GenerationInProgressPayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          if (state.activeGenerationId !== payload.generationId) {
            state.startStreaming(payload.generationId, payload.targetMessageId, payload.generationType, payload.renderMode)
          } else if (payload.targetMessageId && state.regeneratingMessageId !== payload.targetMessageId) {
            state.setRegeneratingMessageId(payload.targetMessageId)
          }
          if (store.getState().activeGenerationId !== payload.generationId) return
          // Refine (never clobber) the swipe anchor — GENERATION_STARTED is the
          // authoritative source; only overwrite if this event actually carries it.
          if (payload.targetSwipeId != null) state.setStreamingSwipeId(payload.targetSwipeId, payload.backgroundSwipe === true)

          // Surface context clipping once the final assembly metadata is ready.
          const clip = payload.contextClipStats
          if (clip?.enabled && clip.budgetInvalid) {
            toast.error(
              i18n.t('common.toast.contextBudgetInvalid', { max: clip.maxContext.toLocaleString() }),
            )
          } else if (clip?.enabled && clip.fixedOverBudget) {
            toast.error(
              i18n.t('common.toast.contextFixedOverBudget', {
                fixed: clip.fixedTokens.toLocaleString(),
                over: Math.abs(clip.remainingHistoryBudget).toLocaleString(),
              }),
            )
          } else if (
            clip?.enabled &&
            clip.anchorActive &&
            !clip.anchorOverflow &&
            (state.summarization.contextAnchorWarningThresholdTokens ?? 0) > 0 &&
            (clip.remainingBeforeAnchor ?? Number.POSITIVE_INFINITY) <= state.summarization.contextAnchorWarningThresholdTokens
          ) {
            toast.warning(
              i18n.t('common.toast.contextAnchorNearLimit', {
                remaining: Math.max(0, clip.remainingBeforeAnchor ?? 0).toLocaleString(),
              }),
            )
          } else if (
            clip?.enabled &&
            clip.remainingHistoryBudget <= 0 &&
            clip.messagesDropped > 0 &&
            !state.suppressContextDropWarnings
          ) {
            toast.warning(i18n.t('common.toast.contextNoHistoryRoom'))
          } else if (clip?.enabled && clip.messagesDropped > 0 && !state.suppressContextDropWarnings) {
            toast.warning(
              i18n.t('common.toast.contextClipped', {
                count: clip.messagesDropped,
                messages: clip.messagesDropped,
                tokens: clip.tokensDropped.toLocaleString(),
              }),
            )
          }
        }

        state.updateChatHead(payload.generationId, {
          status: 'waiting',
          ...(payload.model ? { model: payload.model } : {}),
          ...(payload.characterName ? { characterName: payload.characterName } : {}),
          ...(payload.characterId ? { characterId: payload.characterId } : {}),
        })
      }),

      wsClient.on(EventType.GENERATION_PHASE_CHANGED, (payload: GenerationPhaseChangedPayload) => {
        const state = store.getState()
        if (payload.generationId) {
          const head = state.chatHeads.find((h) => h.generationId === payload.generationId)
          if (head && head.status !== payload.phase) {
            state.updateChatHead(payload.generationId, { status: payload.phase })
          }
        }
      }),

      wsClient.on(EventType.STREAM_TOKEN_RECEIVED, (payload: StreamTokenPayload) => {
        const state = store.getState()
        if (!state.streamingNavigationPaused && payload.generationId === state.activeGenerationId) {
          // `offset` (char position of the segment in the server's cumulative
          // buffer) gives exact reconciliation: overlap with recovery-backfilled
          // content is sliced off inside the append, and a segment starting
          // beyond our buffer means we missed tokens — pull the authoritative
          // pool immediately instead of waiting for the 4s watchdog.
          const result = payload.type === 'reasoning'
            ? state.appendStreamReasoning(payload.token, payload.offset)
            : state.appendStreamToken(payload.token, payload.offset)
          if (result === 'gap' && payload.chatId) {
            requestStreamGapRecovery(payload.chatId)
          }
        }
        // Phase transitions are now handled explicitly by GENERATION_PHASE_CHANGED
        // to ensure immediate updates globally across tabs without polling, instead
        // of relying on the stream token receiver to infer phase changes.
      }),

      wsClient.on(EventType.GENERATION_ENDED, (payload: GenerationEndedPayload) => {
        invalidateDisplayRegexCacheForPresetHistory(payload.chatId)
        const state = store.getState()
        if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
          // Guard: ignore events from stale generations that were replaced by a newer one
          if (state.activeGenerationId && payload.generationId && payload.generationId !== state.activeGenerationId) return
          if (state.isStreaming && !state.activeGenerationId && payload.generationId && state.hasGenerationEnded(payload.generationId)) return
          const generationEpoch = state.getGenerationEpoch()
          // Mark this generation as ended BEFORE calling endStreaming/setStreamingError,
          // so a late startStreaming() call (from pending HTTP response) won't resurrect it
          if (payload.generationId) {
            state.markGenerationEnded(payload.generationId, !payload.error)
          }

          if (payload.error) {
            const emptySwipeTarget = payload.finish_reason ? null : getEmptyGeneratedSwipeTarget(state, payload.chatId)
            // Remove client-side placeholder if regeneration failed before backend saved a real message
            const regenId = state.regeneratingMessageId
            if (isLocalStreamPlaceholderId(regenId)) {
              state.removeMessage(regenId)
            }
            state.setStreamingError(payload.error)
            // Drop any pending @mention chain so we don't spam-fire through failures
            if (state.mentionQueue && state.mentionQueue.chatId === payload.chatId) {
              state.setMentionQueue(null)
            }
            // Backend preserves any content that streamed before the failure
            // (socket drop, upstream 5xx, etc.) and returns its messageId.
            // Surface that in the toast so users know their partial response
            // wasn't lost — it'll appear in the chat after reconciliation.
            const partialSaved = !!payload.messageId && !!payload.content
            // Defense-in-depth: cap the toast message so a misbehaving provider
            // (Cloudflare 503 HTML page, etc.) cannot wedge the toast layout
            // even if it slips past the backend sanitizer.
            const safeError = sanitizeToastMessage(payload.error)
            toast.error(
              partialSaved
                ? i18n.t('common.toast.partialResponseSaved', { error: safeError })
                : safeError,
              { title: i18n.t('common.toast.generationFailedTitle') },
            )
            // Reconcile message list on error so any backend-staged empty messages
            // are reflected (or removed if the backend cleaned them up). Peers skip
            // this — their backend has no authoritative copy of the host's chat, so
            // a re-fetch would wipe the live view (the host reconciles + the error
            // toast already surfaced the failure).
            const sErr = store.getState()
            const mpPeerErr = !!sErr.mpRoomId && !sErr.mpIsHost && sErr.mpChatId === payload.chatId
            if (payload.chatId && !mpPeerErr) {
              fetchLatestMessages(payload.chatId).then(async (res) => {
                invalidateDisplayRegexCacheForPresetHistory(payload.chatId)
                if (!isCurrentGeneration(payload.chatId, generationEpoch)) return
                const messages = await deleteEmptyGeneratedSwipe(emptySwipeTarget, res.data)
                const s = store.getState()
                if (isCurrentGeneration(payload.chatId, generationEpoch)) {
                  s.reconcileMessagesTail({ ...res, data: messages })
                }
              }).catch(() => { /* ignore */ })
            }
          } else {
            // Token count / TTFT / TPS and the prompt breakdown are computed
            // after this event (deferred so the stop button clears fast) and
            // delivered separately via GENERATION_METRICS_READY /
            // GENERATION_BREAKDOWN_READY — see those handlers below.

            // In group chats, mark the character as spoken and clear responding state
            if (state.isGroupChat && state.activeGroupCharacterId) {
              state.markCharacterSpoken(state.activeGroupCharacterId)
              state.setRespondingCharacterId(null)
            }

            // Increment app badge when generation completes while tab is hidden
            if (document.hidden) {
              store.getState().incrementBadgeCount()
            }

            if (payload.messageId && typeof payload.content === 'string') {
              // Resolve speaker name for voice routing: in group chats the
              // active group character is who just spoke; in single-char
              // chats it's the chat's owning character. AI generation is
              // always is_user=false.
              const characters = state.characters
              const speakerId = state.isGroupChat
                ? state.activeGroupCharacterId
                : state.activeCharacterId
              const speakerName = speakerId
                ? (characters.find((c) => c.id === speakerId)?.name ?? '')
                : ''
              triggerTTSAutoPlay({
                messageId: payload.messageId,
                content: payload.content,
                name: speakerName,
                isUser: false,
              })
            }

            // Impersonate draft: stash the streamed content for the input box
            // instead of reconciling messages (no message was created on the backend).
            if ((payload as any).impersonateDraft) {
              const draftContent = typeof payload.content === 'string' ? payload.content : state.streamingContent
              state.endStreaming()
              state.setImpersonateDraftContent(draftContent)
              state.deleteChatHead(payload.chatId)
              generateApi.acknowledge(payload.chatId).catch(() => {})
              return
            }

            const optimisticMessageId = state.regeneratingMessageId
            // Captured before endStreaming clears it: the swipe this generation
            // filled. If the user chose to stay on a different swipe, we flag the
            // fresh one as unseen so a "new swipe ready" badge points them to it.
            const completedSwipeId = state.streamingSwipeId
            const completedMessageId = payload.messageId
            const completedReasoning = state.streamingReasoning
            const completedReasoningDuration = state.streamingReasoningDuration

            // ── Multiplayer peers: finalize from the event, never re-fetch ──
            // A peer holds no authoritative local copy of the host's chat (local
            // peer: the chat is owned by the host, so a re-fetch returns nothing;
            // remote peer: the shadow chat is frozen at join). Re-fetching here
            // would wipe the live, WS-delivered conversation — so finalize the
            // streamed assistant message from the event payload, keep everything
            // else, and skip the host-only image-gen / @mention follow-ups.
            {
              const sPeer = store.getState()
              if (sPeer.mpRoomId && !sPeer.mpIsHost && sPeer.mpChatId === payload.chatId) {
                if (completedMessageId && typeof payload.content === 'string') {
                  const current = sPeer.messages.find((m) => m.id === completedMessageId)
                  const extraSnapshot = current && completedReasoning
                    ? withReasoningSnapshot(
                        current,
                        completedReasoning,
                        completedReasoningDuration,
                        completedSwipeId,
                      ).extra
                    : undefined
                  sPeer.updateMessage(completedMessageId, {
                    content: payload.content,
                    ...(extraSnapshot
                      ? { extra: extraSnapshot }
                      : {}),
                  })
                }
                if (completedMessageId) {
                  const buffered = pendingGenerationMetrics.get(completedMessageId)
                  if (buffered) {
                    applyGenerationMetrics(buffered)
                    pendingGenerationMetrics.delete(completedMessageId)
                  }
                }
                sPeer.endStreaming()
                return
              }
            }

            // Reconcile before clearing streaming. Clearing first collapses long
            // streamed rows back to their blank/original content for a frame; on
            // mobile, if the user is reading inside a multi-viewport final row,
            // the browser clamps scrollTop toward the bottom and creates a
            // visible snapdown before the saved message arrives.
            // Image gen is deferred until AFTER reconciliation completes so its
            // backend work (sidecar LLM scene analysis, DB reads) cannot delay
            // message delivery and cause a perceived UI stall.
            fetchLatestMessages(payload.chatId).then((res) => {
              invalidateDisplayRegexCacheForPresetHistory(payload.chatId)
              const s = store.getState()
              if (isCurrentGeneration(payload.chatId, generationEpoch)) {
                const messages = completedMessageId && completedReasoning
                  ? res.data.map((message) => message.id === completedMessageId
                      ? withReasoningSnapshot(
                          message,
                          completedReasoning,
                          completedReasoningDuration,
                          completedSwipeId,
                        )
                      : message)
                  : res.data
                s.reconcileMessagesTail({ ...res, data: messages })
                // Deferred metrics may have arrived (and been replaced in the
                // reconciled tail above) before this re-fetch could read them —
                // re-apply from the buffer so the pill/hover survive the race.
                if (completedMessageId) {
                  const buffered = pendingGenerationMetrics.get(completedMessageId)
                  if (buffered) {
                    applyGenerationMetrics(buffered)
                    pendingGenerationMetrics.delete(completedMessageId)
                  }
                }
                if (completedSwipeId != null && completedMessageId) {
                  const msg = res.data.find((m) => m.id === completedMessageId)
                  // Only badge when there's actually another swipe to navigate to
                  // and the user isn't already viewing the freshly-generated one.
                  if (msg && msg.swipes.length > 1 && completedSwipeId < msg.swipes.length && msg.swipe_id !== completedSwipeId) {
                    s.setUnseenSwipe(completedMessageId, completedSwipeId)
                  }
                }
                s.endStreaming()
              }
            }).catch(() => {
              if (!isCurrentGeneration(payload.chatId, generationEpoch)) return
              patchMessageReasoningSnapshot(
                completedMessageId,
                completedReasoning,
                completedReasoningDuration,
                completedSwipeId,
              )
              store.getState().endStreaming()
              if (isLocalStreamPlaceholderId(optimisticMessageId)) {
                store.getState().removeMessage(optimisticMessageId)
              }
            }).finally(() => {
              if (!isCurrentGeneration(payload.chatId, generationEpoch)) return
              const latest = store.getState()
              // Drain the @mention queue — kick off the next mentioned member's
              // turn. Skips if the active chat no longer matches, the queue is
              // for a different chat, or a new generation has already started.
              const queue = latest.mentionQueue
              if (
                queue &&
                queue.chatId === payload.chatId &&
                queue.ids.length > 0 &&
                !latest.isStreaming &&
                latest.activeChatId === payload.chatId
              ) {
                const nextId = latest.shiftMentionQueue()
                if (nextId) {
                  latest.beginStreaming()
                  generateApi.start({
                    chat_id: queue.chatId,
                    connection_id: queue.opts.connection_id,
                    persona_id: queue.opts.persona_id,
                    persona_addon_states: queue.opts.persona_addon_states,
                    preset_id: queue.opts.preset_id,
                    force_preset_id: queue.opts.force_preset_id,
                    user_input: queue.opts.user_input,
                    target_character_id: nextId,
                    generation_type: 'normal',
                  }).then((res) => {
                    const s = store.getState()
                    if (s.activeChatId === queue.chatId) {
                      s.startStreaming(res.generationId)
                    }
                  }).catch((err) => {
                    console.error('[MentionQueue] Failed to start next generation:', err)
                    const s = store.getState()
                    s.setStreamingError(
                      err?.body?.error || err?.message || i18n.t('errors.failedMentionChain'),
                    )
                    s.setMentionQueue(null)
                    s.stopStreaming()
                  })
                  return
                }
              }

              const pageVisible = document.visibilityState === 'visible' && document.hasFocus()

              // Foreground pages keep the existing client-side auto-generate
              // flow. Hidden/backgrounded sessions hand off to the backend
              // fallback listener so mobile suspends and closed tabs can still
              // reach ComfyUI without double-firing the request.
              if (
                pageVisible &&
                !latest.isStreaming &&
                !latest.isNudgeLoopActive &&
                latest.activeChatId === payload.chatId &&
                latest.imageGeneration.enabled &&
                latest.imageGeneration.autoGenerate !== false &&
                !latest.sceneGenerating
              ) {
                const ig = latest.imageGeneration
                const outputTarget = ig.outputTarget || 'background'
                // attach_to_message needs the just-finalized AI message as its
                // target; fall back to the last message in the store if the
                // event didn't carry one. Skip the auto-gen entirely when we
                // can't resolve a target so the backend's required-id check
                // doesn't surface as a user-facing error.
                let attachToMessageId: string | undefined
                if (outputTarget === 'attach_to_message') {
                  attachToMessageId =
                    payload.messageId ||
                    (latest.messages.length > 0 ? latest.messages[latest.messages.length - 1].id : undefined)
                  if (!attachToMessageId) return
                }
                // Pass settings from the live store rather than relying on the
                // backend's persisted row — settings flushes are debounced
                // ~1.5s, so without this a reply sent right after a toggle
                // would auto-gen with the previous values.
                latest.setSceneGenerating(true)
                imageGenApi.generate({
                  chatId: payload.chatId,
                  forceGeneration: !!ig.forceGeneration,
                  outputTarget,
                  attachToMessageId,
                  promptMode: ig.promptMode,
                  prompt: ig.customPrompt,
                  negativePrompt: ig.customNegativePrompt,
                  promptPresetId: ig.activePromptPresetId ?? null,
                  bypassCharacterLora: !!ig.bypassCharacterLora,
                  bypassActiveLoraPreset: !!ig.bypassActiveLoraPreset,
                  loraStrengthScale: ig.loraStrengthScale,
                  promptGenerationTimeoutSeconds: ig.promptGenerationTimeoutSeconds,
                  generationTimeoutSeconds: ig.generationTimeoutSeconds,
                }).then((res) => {
                  if (outputTarget === 'background' && res.generated && res.imageDataUrl) {
                    store.getState().setSceneBackground(res.imageDataUrl)
                  }
                }).catch((err) => {
                  console.warn('[ImageGen] Auto-generate failed:', err)
                }).finally(() => {
                  store.getState().setSceneGenerating(false)
                })
              }
            })
          }
        }
        // Transition chat head to terminal state (it auto-dismisses after a delay).
        // If the user is currently viewing this chat, dismiss & acknowledge instead —
        // otherwise the persisted 'completed' head would spawn the moment they navigate away.
        if (payload.chatId && payload.generationId) {
          if (payload.chatId === state.activeChatId && !state.streamingNavigationPaused) {
            state.deleteChatHead(payload.chatId)
            generateApi.acknowledge(payload.chatId).catch(() => {})
          } else {
            state.updateChatHead(payload.generationId, {
              status: payload.error ? 'error' : 'completed',
            })
            // A completion can arrive before the saved sound preference loads.
            if (
              !payload.error && state.fullSettingsLoaded
              && state.chatHeadsEnabled && state.chatHeadsCompletionSoundEnabled
            ) {
              playNotificationPing(state.chatHeadsCustomCompletionSound?.uploadedAt ?? null)
            }
          }
          if (state.mpChatId === payload.chatId) syncMultiplayerChatHeadFromStore()
        }
      }),

      // Deferred metrics (tokenCount / TTFT / TPS / model / provider / preset) arrive after
      // GENERATION_ENDED — and may land before or after its reconciliation
      // re-fetch. Apply live, and buffer so the reconciliation can re-apply if its
      // setMessages won the race and wiped this patch (see GENERATION_ENDED).
      wsClient.on(EventType.GENERATION_METRICS_READY, (payload: GenerationMetricsReadyPayload) => {
        if (!payload.messageId) return
        pendingGenerationMetrics.set(payload.messageId, payload)
        if (pendingGenerationMetrics.size > PENDING_METRICS_MAX) {
          const oldest = pendingGenerationMetrics.keys().next().value
          if (oldest !== undefined) pendingGenerationMetrics.delete(oldest)
        }
        applyGenerationMetrics(payload)
      }),

      // Deferred prompt breakdown arrives after GENERATION_ENDED. Cache it (keyed
      // by message id, regardless of active chat) so opening the Prompt Breakdown
      // modal renders instantly instead of re-fetching. No reconciliation race:
      // it lives in its own cache, not the message's extra.
      wsClient.on(EventType.GENERATION_BREAKDOWN_READY, (payload: GenerationBreakdownReadyPayload) => {
        if (!payload.messageId || !payload.breakdown) return
        store.getState().cacheBreakdown(payload.messageId, {
          ...payload.breakdown,
          chatId: payload.chatId,
        })
      }),

      wsClient.on(EventType.GENERATION_STOPPED, (payload: { generationId?: string; chatId?: string }) => {
        const state = store.getState()
        invalidateDisplayRegexCacheForPresetHistory(payload.chatId || state.activeChatId || undefined)
        if ((payload.chatId && payload.chatId !== state.activeChatId) || state.streamingNavigationPaused) {
          if (payload.generationId) state.updateChatHead(payload.generationId, { status: 'stopped' })
          if (state.mpChatId === payload.chatId) syncMultiplayerChatHeadFromStore()
          return
        }
        // Guard: only stop streaming if this event matches the active generation
        // (a newer generation may have already replaced it)
        if (state.activeGenerationId && payload.generationId && payload.generationId !== state.activeGenerationId) return
        if (state.isStreaming && !state.activeGenerationId && payload.generationId && state.hasGenerationEnded(payload.generationId)) return
        const generationEpoch = state.getGenerationEpoch()
        // User stop also cancels any pending @mention chain for this chat
        if (state.mentionQueue && payload.chatId && state.mentionQueue.chatId === payload.chatId) {
          state.setMentionQueue(null)
        }
        // Mark as ended to prevent zombie resurrection from late HTTP responses
        if (payload.generationId) {
          state.markGenerationEnded(payload.generationId, false)
        }
        // Reset council executing state in case stop fired during council tools
        if (state.councilExecuting) {
          state.setCouncilExecuting(false)
        }
        // Delay stopStreaming until after message reconciliation completes.
        // This keeps the streaming bubble visible while the HTTP fetch runs,
        // then both updates (stop streaming + set messages) happen in a single
        // React render — no flash of empty content.
        const chatId = payload?.chatId || state.activeChatId
        const emptySwipeTarget = getEmptyGeneratedSwipeTarget(state, chatId)
        const mpPeerStop = !!state.mpRoomId && !state.mpIsHost && !!chatId && state.mpChatId === chatId
        if (mpPeerStop) {
          // Peers can't re-fetch the host's chat — finalize the streamed partial
          // from the live buffer and stop (the backend's MESSAGE_EDITED re-broadcast
          // reconciles the authoritative saved partial). Avoids wiping the view.
          if (state.regeneratingMessageId && state.streamingContent) {
            state.updateMessage(state.regeneratingMessageId, { content: state.streamingContent })
          }
          state.stopStreaming()
        } else if (chatId) {
          fetchLatestMessages(chatId).then(async (res) => {
            invalidateDisplayRegexCacheForPresetHistory(chatId)
            if (!isCurrentGeneration(chatId, generationEpoch)) return
            const messages = await deleteEmptyGeneratedSwipe(emptySwipeTarget, res.data)
            const s = store.getState()
            if (isCurrentGeneration(chatId, generationEpoch)) {
              s.stopStreaming()
              s.reconcileMessagesTail({ ...res, data: messages })
            }
          }).catch(() => {
            if (isCurrentGeneration(chatId, generationEpoch)) store.getState().stopStreaming()
          })
        } else {
          state.stopStreaming()
        }
        // Transition chat head to stopped state (auto-dismisses after a delay).
        // If the user is viewing this chat, dismiss & acknowledge instead so it
        // doesn't reappear when they navigate away.
        if (payload.chatId && payload.generationId) {
          if (payload.chatId === state.activeChatId) {
            state.deleteChatHead(payload.chatId)
            generateApi.acknowledge(payload.chatId).catch(() => {})
          } else {
            state.updateChatHead(payload.generationId, { status: 'stopped' })
          }
          if (state.mpChatId === payload.chatId) syncMultiplayerChatHeadFromStore()
        }
      }),

      wsClient.on(EventType.GENERATION_ACKNOWLEDGED, (payload: GenerationAcknowledgedPayload) => {
        if (!payload.chatId) return
        store.getState().deleteChatHead(payload.chatId)
      }),

      wsClient.on(EventType.GENERATION_ERROR, () => {
        const state = store.getState()
        if (state.streamingNavigationPaused) return
        const regenId = state.regeneratingMessageId
        if (isLocalStreamPlaceholderId(regenId)) {
          state.removeMessage(regenId)
        }
        state.stopStreaming()
      }),

      // Group chat events
      wsClient.on(EventType.GROUP_TURN_STARTED, (payload: GroupTurnStartedPayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId && state.isGroupChat && !state.streamingNavigationPaused) {
          state.setActiveGroupCharacter(payload.characterId)
          state.setNudgeLoopActive(true)
          state.startStreaming(payload.generationId)
          if (payload.totalExpected > 0) {
            // Update round total if the backend tells us
            if (state.roundTotal !== payload.totalExpected) {
              state.startNewRound(payload.totalExpected)
            }
          }
        }
      }),

      wsClient.on(EventType.GROUP_ROUND_COMPLETE, (payload: GroupRoundCompletePayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId && state.isGroupChat && !state.streamingNavigationPaused) {
          state.setNudgeLoopActive(false)
          state.setActiveGroupCharacter(null)
          // Mark all spoken characters
          for (const id of payload.charactersSpoken) {
            state.markCharacterSpoken(id)
          }
        }
      }),

      wsClient.on(EventType.CONNECTED, (payload: { role?: string; extensionCommands?: ExtensionCommandState[] }) => {
        // The client emits CONNECTED twice per connection: once locally from
        // onopen with an empty payload, and once when the backend's CONNECTED
        // message arrives (carrying the user role). Only the second one means
        // auth has been verified server-side — gate auth-sync on `role`.
        const providers = bindProviderProjection(store.getState().user?.id)
        if (!shouldSyncExtensionsAfterConnected(payload)) {
          // Local onopen: hold provider_changed until the snapshot resync.
          providers?.beginReconnectResync()
          return
        } else {
          // Replace stale registrations missed while disconnected, including removals.
          if (Array.isArray(payload.extensionCommands)) store.setState({ extensionCommands: payload.extensionCommands })
          store.getState().reconcileRole(payload.role)
          store.getState().setWsAuthSynced(true)
          // Immediately verify round-trip so the overlay can dismiss without
          // waiting up to 30s for the next scheduled ping.
          wsClient.forcePing()
          syncExtensions(true)
        }

        // Re-sync settings on every WS (re)connect. Covers two cases:
        // 1. Page refresh: the old page's keepalive flush may have landed after
        //    this page's initial loadSettings() — re-reading picks up those values.
        // 2. Server restart while page is open: settings may have been written by
        //    another tab or the server itself while we were disconnected.
        if (!hasUnsavedSettings()) {
          store.getState().loadSettings()
        }

        // Re-sync any pooled generation for the active chat. Covers sockets
        // that were killed during backgrounding (mobile OS suspend, long tab
        // switch) — tokens streamed while we were offline are pulled from the
        // server pool and segment offsets de-dupe the live WS replay exactly.
        const activeChatId = store.getState().activeChatId
        if (activeChatId) {
          recoverPooledGeneration(activeChatId).catch(() => { /* best-effort */ })
        }
        store.getState().reconcileChatHeads().catch(() => { /* best-effort */ })
      }),

      // Re-sync settings when another tab (or the old page's keepalive flush)
      // writes to the settings table. Skip if this tab has pending writes to
      // avoid overwriting in-flight local changes with stale DB values.
      wsClient.on(EventType.SETTINGS_UPDATED, (payload: unknown) => {
        const reload = shouldReloadSettingsAfterUpdate(payload)
        if (reload) {
          store.getState().loadSettings()
        }
      }),

      wsClient.on(EventType.USER_IMPORT_COMPLETE, (payload: { jobId: string }) => {
        void refreshAppDataAfterImport(payload.jobId)
          .catch((error) => console.error('[Import] Could not refresh imported data:', error))
      }),

      wsClient.on(EventType.CHARACTER_CREATED, (payload: { id: string; character?: import('@/types/api').Character }) => {
        if (payload?.character) {
          store.getState().updateCharacter(payload.id, payload.character)
        }
      }),

      wsClient.on(EventType.PRESET_CHANGED, (payload: { id: string; preset?: import('@/types/api').Preset }) => {
        invalidateDisplayRegexCacheForPresetHistory()
        const preset = payload.preset
        if (!preset) {
          void refreshLoomRegistry().catch(error => console.warn('[presets] Could not refresh registry:', error))
          return
        }
        const registry = { ...store.getState().loomRegistry }
        if (preset.provider === 'loom') {
          registry[payload.id] = {
            name: preset.name, blockCount: preset.prompt_order.length,
            coverUrl: preset.metadata?.coverUrl ?? preset.metadata?.cover_url ?? null,
            updatedAt: preset.updated_at, cacheRevision: preset.cache_revision, isDefault: false,
          }
        } else delete registry[payload.id]
        // A pushed entry does not imply the entire registry has been loaded.
        store.setState({ loomRegistry: registry })
      }),
      wsClient.on(EventType.PRESET_DELETED, (payload: { id: string }) => {
        invalidateDisplayRegexCacheForPresetHistory()
        const registry = { ...store.getState().loomRegistry }
        delete registry[payload.id]
        store.setState({ loomRegistry: registry })
      }),

      wsClient.on(EventType.CHARACTER_EDITED, (payload: { id: string; character?: import('@/types/api').Character }) => {
        if (payload?.character) {
          store.getState().updateCharacter(payload.id, payload.character)
        }
      }),

      wsClient.on(EventType.CHARACTER_LIBRARY_CHANGED, () => {
        // Bulk imports intentionally omit thousands of full-character events.
        // Mark the full-object cache stale; paginated surfaces independently
        // refresh their lightweight summaries once.
        store.getState().setCharactersLoaded(false)
        store.getState().invalidateCharacterIndex()
        void refreshCachedCharacters().catch(error => console.warn('[character-library] Could not refresh cached details:', error))
      }),

      wsClient.on(EventType.CHARACTER_DELETED, (payload: { id: string }) => {
        store.getState().removeCharacter(payload.id)
      }),

      wsClient.on(EventType.DELETION_OPERATION_CHANGED, (operation: DeletionOperation) => {
        notifyDeletionOperation(operation)
        if (operation.status === 'completed') store.getState().removeCharacter(operation.entityId)
      }),

      wsClient.on(EventType.IMAGE_DELETED, (payload: { id: string }) => notifyImageDeleted(payload.id)),
      wsClient.on(EventType.CHARACTER_GALLERY_ITEM_REMOVED, (item: GalleryItemRemoved) => notifyGalleryItemRemoved(item)),
      onImageDeleted((id) => {
        const state = store.getState()
        const wallpaper = { ...state.wallpaper }
        if (wallpaper.global?.image_id === id) wallpaper.global = null
        if (wallpaper.mobile?.image_id === id) wallpaper.mobile = null
        const metadata = { ...state.activeChatMetadata }
        for (const key of ['wallpaper', 'mobile_wallpaper']) {
          if ((metadata[key] as { image_id?: string } | undefined)?.image_id === id) metadata[key] = null
        }
        store.setState({ wallpaper, activeChatMetadata: state.activeChatMetadata ? metadata : null,
          activeChatWallpaper: state.activeChatWallpaper?.image_id === id ? null : state.activeChatWallpaper })
      }),

      wsClient.on(EventType.PERSONA_CHANGED, (payload: { id: string; persona?: import('@/types/api').Persona; deleted?: boolean }) => {
        if (payload?.deleted) {
          store.getState().removePersona(payload.id)
          return
        }
        if (payload?.persona) {
          store.getState().updatePersona(payload.id, payload.persona)
        }
      }),

      // World Info activation
      wsClient.on(EventType.WORLD_INFO_ACTIVATED, (payload: { chatId: string; entries: ActivatedWorldInfoEntry[]; stats?: WorldInfoStats }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setActivatedWorldInfo(payload.entries, payload.stats)
        }
      }),

      // Council events
      wsClient.on(EventType.COUNCIL_STARTED, (payload: { chatId?: string }) => {
        const state = store.getState()
        state.setCouncilExecuting(true)
        state.setCouncilToolResults([])
        state.setCouncilExecutionResult(null)
        state.setCouncilToolsFailure(null)
        // Transition the chat head from assembling → council
        if (payload?.chatId) {
          const head = state.chatHeads.find((h) => h.chatId === payload.chatId)
          if (head) state.updateChatHead(head.generationId, { status: 'council' })
        }
      }),

      wsClient.on(EventType.COUNCIL_MEMBER_DONE, (payload: { results: CouncilToolResult[] }) => {
        const state = store.getState()
        state.setCouncilToolResults([...state.councilToolResults, ...payload.results])
      }),

      wsClient.on(EventType.COUNCIL_COMPLETED, (payload: { totalDurationMs: number; resultCount: number }) => {
        const state = store.getState()
        state.setCouncilExecuting(false)
        state.setCouncilExecutionResult({
          results: state.councilToolResults,
          deliberationBlock: '',
          totalDurationMs: payload.totalDurationMs,
        })
      }),

      // Lumi Pipeline events
      wsClient.on(EventType.LUMI_PIPELINE_STARTED, (payload: LumiPipelineStartedPayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setLumiExecuting(true)
          state.clearLumiResults()
        }
      }),

      wsClient.on(EventType.LUMI_MODULE_DONE, (payload: LumiModuleDonePayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.addLumiResult(payload)
        }
      }),

      wsClient.on(EventType.LUMI_PIPELINE_COMPLETED, (payload: LumiPipelineCompletedPayload) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setLumiExecuting(false)
          state.setLumiPipelineResult(payload)
        }
      }),

      // Spindle extension events
      wsClient.on(EventType.SPINDLE_EXTENSION_LOADED, () => {
        syncExtensions()
        // Extension may have registered new tools — refresh council tool list
        useStore.getState().loadAvailableTools()
      }),

      wsClient.on(EventType.SPINDLE_EXTENSION_UNLOADED, (payload: { extensionId?: string }) => {
        if (payload.extensionId) {
          store.getState().clearExtensionThemeOverride(payload.extensionId)
        }
        syncExtensions()
        // Extension tools may have been removed — refresh council tool list
        useStore.getState().loadAvailableTools()
      }),

      wsClient.on(EventType.SPINDLE_EXTENSION_ERROR, (payload: { extensionId: string; error: string }) => {
        console.error(`[Spindle] Extension error (${payload.extensionId}):`, payload.error)
        toast.error(payload.error, { title: i18n.t('common.toast.extensionErrorTitle') })
        syncExtensions()
      }),

      wsClient.on(EventType.SPINDLE_EXTENSION_STATUS, (payload: { extensionId?: string; operation: string; name?: string }) => {
        useStore.getState().setExtensionOperationStatus(
          payload.extensionId ?? null,
          payload.operation,
          payload.name ?? null
        )
        if (payload.operation === 'installed' || payload.operation === 'removed') syncExtensions(true)
        if (payload.operation === 'disabled' && payload.extensionId) {
          const state = useStore.getState()
          state.setExtensionUpdates(
            state.extensionUpdates.filter((update) => update.extensionId !== payload.extensionId),
          )
        }
        if (payload.operation === 'updated' && payload.extensionId) {
          const state = useStore.getState()
          state.setExtensionUpdates(
            state.extensionUpdates.filter((update) => update.extensionId !== payload.extensionId),
          )
          // Force a list refresh so the status dot reflects the post-restart state
          spindleApi.clearManifestCache(payload.extensionId)
          syncExtensions(true)
          const ext = useStore.getState().extensions.find((e) => e.id === payload.extensionId)
          if (ext?.enabled && ext?.has_frontend) {
            spindleApi.getManifest(payload.extensionId, { force: true })
              .then((manifest) => {
                if (isCurrentAccount()) return loadFrontendExtension(payload.extensionId!, manifest, true)
              })
              .catch((err) => console.error('[Spindle] Failed to reload frontend after update:', err))
          }
        }
      }),

      wsClient.on(EventType.SPINDLE_BULK_UPDATE_PROGRESS, (payload: { total: number; completed: number; failed: number; currentExtensionId?: string; currentName?: string; phase?: string }) => {
        useStore.getState().setBulkUpdateStatus({
          total: payload.total,
          completed: payload.completed,
          failed: payload.failed,
          currentExtensionId: payload.currentExtensionId,
          currentName: payload.currentName,
        })
      }),

      wsClient.on(EventType.SPINDLE_RUNTIME_STATS, (payload: {
        extensionId: string
        identifier: string
        name: string
        runtimeMode: 'worker' | 'process' | 'sandbox'
        phase: 'startup' | 'sample' | 'shutdown'
        pid: number | null
        rssKb: number | null
        startupMs?: number
      }) => {
        if (store.getState().spindleSettings.infoLoggingEnabled) {
          console.info('[Spindle] Runtime stats:', payload)
        }
      }),

      wsClient.on(EventType.SPINDLE_BULK_UPDATE_COMPLETE, (payload: { total: number; updated: number; failed: number; errors: Array<{ id: string; name: string; error: string }> }) => {
        const { total, updated, failed, errors } = payload
        const failedIds = new Set(errors.map((error) => error.id))
        const currentState = useStore.getState()
        currentState.setExtensionUpdates(
          currentState.extensionUpdates.filter((update) => failedIds.has(update.extensionId)),
        )
        useStore.getState().setBulkUpdateStatus({
          total,
          completed: updated,
          failed,
          done: true,
          errors,
        })
        if (total === 0) {
          toast.info(i18n.t('common.toast.extensionsNoneToUpdate'))
        } else if (failed === 0) {
          toast.success(i18n.t('common.toast.extensionsUpdated', { count: updated }))
        } else if (updated === 0) {
          toast.error(i18n.t('common.toast.extensionsAllFailed', { count: failed }))
          console.error('[Spindle] Bulk update errors:', errors)
        } else {
          toast.warning(i18n.t('common.toast.extensionsPartial', { updated, failed }))
          console.error('[Spindle] Bulk update errors:', errors)
        }
        // Pick up new version metadata in the list
        useStore.getState().loadExtensions()
        // Clear progress state a few seconds after completion
        setTimeout(() => {
          const current = useStore.getState().bulkUpdateStatus
          if (current?.done) useStore.getState().setBulkUpdateStatus(null)
        }, 3000)
      }),

      wsClient.on(EventType.SPINDLE_PROVIDER_CHANGED, (payload: ProviderRegistryChangedPayload) => {
        bindProviderProjection(store.getState().user?.id)?.applyEvent(payload)
      }),

      wsClient.on(EventType.SPINDLE_FRONTEND_RUNTIME_CAPABILITY_CHANGED, (payload: {
        action?: unknown
        extensionId?: unknown
        capability?: unknown
      }) => {
        if (
          (payload.action !== 'registered' && payload.action !== 'unregistered')
          || typeof payload.extensionId !== 'string'
          || typeof payload.capability !== 'string'
        ) return
        applyMessageTagRuntimeCapabilityChange({
          action: payload.action,
          extensionId: payload.extensionId,
          capability: payload.capability,
        }, {
          visible: store.getState().extensions.some((extension) => (
            extension.id === payload.extensionId && extension.enabled && extension.has_frontend
          )),
        })
      }),

      wsClient.on(EventType.SPINDLE_FRONTEND_MSG, (payload: { extensionId: string; data: unknown }) => {
        routeBackendMessage(payload.extensionId, payload.data)
      }),

      wsClient.on(EventType.SPINDLE_FRONTEND_PROCESS, (payload: { extensionId: string } & Record<string, unknown>) => {
        if (!payload?.extensionId || typeof payload.action !== 'string' || typeof payload.processId !== 'string') return
        if (payload.action === 'spawn' && typeof payload.kind === 'string') {
          routeFrontendProcessEvent(payload.extensionId, {
            action: 'spawn',
            processId: payload.processId,
            kind: payload.kind,
            key: typeof payload.key === 'string' ? payload.key : undefined,
            payload: payload.payload,
            metadata: payload.metadata && typeof payload.metadata === 'object' ? payload.metadata as Record<string, unknown> : undefined,
          })
          return
        }
        if (payload.action === 'message') {
          routeFrontendProcessEvent(payload.extensionId, {
            action: 'message',
            processId: payload.processId,
            payload: payload.payload,
          })
          return
        }
        if (payload.action === 'stop') {
          routeFrontendProcessEvent(payload.extensionId, {
            action: 'stop',
            processId: payload.processId,
            reason: typeof payload.reason === 'string' ? payload.reason : undefined,
            ...(payload.force === true ? { force: true } : {}),
          })
        }
      }),

      wsClient.on(EventType.SPINDLE_TEXT_EDITOR_OPEN, (payload: { requestId: string; extensionId: string; title: string; value: string; placeholder: string }) => {
        store.getState().openTextEditor(payload)
      }),
      wsClient.on(EventType.SPINDLE_TEXT_EDITOR_RESULT, (payload: { requestId: string }) => {
        store.getState().dismissTextEditor(payload.requestId)
      }),

      wsClient.on(EventType.SPINDLE_MODAL_OPEN, (payload: any) => {
        store.getState().openSpindleModal(payload)
      }),

      wsClient.on(EventType.SPINDLE_MODAL_RESULT, (payload: any) => {
        // Server-initiated close (programmatic dismiss via handleModalClose).
        // Use dismissSpindleModal (no WS echo) rather than closeSpindleModal.
        store.getState().dismissSpindleModal(payload.requestId)
      }),

      wsClient.on(EventType.SPINDLE_CONFIRM_OPEN, (payload: any) => {
        store.getState().openSpindleConfirm(payload)
      }),
      wsClient.on(EventType.SPINDLE_CONFIRM_RESULT, (payload: { requestId: string }) => {
        if (store.getState().pendingConfirm?.requestId === payload.requestId) store.setState({ pendingConfirm: null })
      }),

      wsClient.on(EventType.SPINDLE_INPUT_PROMPT_OPEN, (payload: any) => {
        store.getState().openInputPrompt(payload)
      }),
      wsClient.on(EventType.SPINDLE_INPUT_PROMPT_RESULT, (payload: { requestId: string }) => {
        if (store.getState().pendingInputPrompt?.requestId === payload.requestId) store.setState({ pendingInputPrompt: null })
      }),

      wsClient.on(EventType.SPINDLE_TOAST, (payload: { extensionId: string; extensionName: string; type: 'success' | 'warning' | 'error' | 'info'; message: string; title?: string; duration?: number }) => {
        const toastFn = toast[payload.type]
        if (!toastFn) return
        const attributedTitle = payload.title
          ? `${payload.extensionName}: ${payload.title}`
          : payload.extensionName
        toastFn(payload.message, { title: attributedTitle, duration: payload.duration })
      }),

      wsClient.on(EventType.SYSTEM_DISK_LOW, (payload: { path: string; usagePercent: number; freeBytes: number; totalBytes: number; thresholdPercent: number; thresholdFreeBytes: number }) => {
        const formatBytes = (bytes: number): string => {
          const GIB = 1024 * 1024 * 1024
          const MIB = 1024 * 1024
          if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GiB`
          if (bytes >= MIB) return `${(bytes / MIB).toFixed(0)} MiB`
          return `${bytes} B`
        }
        const pct = (payload.usagePercent * 100).toFixed(0)
        const free = formatBytes(payload.freeBytes)
        toast.warning(
          `The disk hosting Lumiverse is ${pct}% full with ${free} free remaining. Free up space to avoid crashes — writes to memory-mapped files may fault if the disk fills.`,
          { title: 'Storage almost full', duration: 30_000 },
        )
      }),

      wsClient.on(EventType.SYSTEM_SMART_ALERT, (payload: SystemSmartAlertPayload) => {
        if (payload.drives.length === 0) return

        const affected = payload.drives.slice(0, 3).map((drive) => {
          const label = drive.model ? `${drive.model} (${drive.device})` : drive.device
          const conditions = drive.conditions.slice(0, 2).map((condition) => condition.message).join('; ')
          return conditions ? `${label}: ${conditions}` : label
        })
        const more = payload.drives.length > affected.length ? ` (+${payload.drives.length - affected.length} more)` : ''
        const hasFailure = payload.drives.some((drive) => drive.status === 'failing'
          || drive.conditions.some((condition) => condition.severity === 'failing'))
        const toastFn = hasFailure ? toast.error : toast.warning
        toastFn(
          `${affected.join(' · ')}${more}. Open Settings → Operator → Disk Health for details.`,
          { title: hasFailure ? 'Disk health failure' : 'Disk health warning', duration: 30_000 },
        )
      }),

      wsClient.on(EventType.SPINDLE_THEME_OVERRIDES, (payload: { extensionId: string; extensionName: string; overrides: { paletteAccent?: { h: number; s: number; l: number }; variables?: Record<string, string>; variablesByMode?: { dark?: Record<string, string>; light?: Record<string, string> } } | null }) => {
        // Always record the latest payload so re-enabling a muted theme applies
        // immediately without waiting for the extension to re-fire. The theme
        // applicator skips overrides whose extensionId is in mutedExtensionThemes,
        // so muted entries stay invisible until the user re-enables them.
        const hasVars = payload.overrides?.variables && Object.keys(payload.overrides.variables).length > 0
        const hasModeVars = payload.overrides?.variablesByMode && (
          Object.keys(payload.overrides.variablesByMode.dark ?? {}).length > 0 ||
          Object.keys(payload.overrides.variablesByMode.light ?? {}).length > 0
        )
        if (hasVars || hasModeVars || payload.overrides?.paletteAccent) {
          store.getState().setExtensionThemeOverride({
            extensionId: payload.extensionId,
            extensionName: payload.extensionName,
            paletteAccent: payload.overrides?.paletteAccent,
            variables: payload.overrides!.variables ?? {},
            variablesByMode: payload.overrides!.variablesByMode,
          })
        } else {
          store.getState().clearExtensionThemeOverride(payload.extensionId)
        }
      }),

      wsClient.on(EventType.SPINDLE_CHAT_STYLE_MODE, (payload: { extensionId: string; extensionName: string; chatId: string | null; mode: 'bounded' | 'extension-relaxed' }) => {
        if (typeof payload?.extensionId !== 'string' || payload.extensionId.length === 0) return
        // chatId === null signals extension dispose, drop all of its claims.
        if (payload.chatId === null) {
          store.getState().clearExtensionChatStyleModes(payload.extensionId)
          return
        }
        if (typeof payload.chatId !== 'string' || payload.chatId.length === 0) return
        if (payload.mode !== 'bounded' && payload.mode !== 'extension-relaxed') return
        store.getState().setChatStyleMode(payload.chatId, payload.extensionId, payload.mode)
      }),

      wsClient.on(EventType.SPINDLE_COMMANDS_CHANGED, (payload: { extensionId: string; extensionName: string; commands: Array<{ id: string; label: string; description: string; keywords?: string[]; scope?: 'global' | 'chat' | 'chat-idle' | 'landing' | 'character' }> }) => {
        store.getState().setExtensionCommands({
          extensionId: payload.extensionId,
          extensionName: payload.extensionName,
          commands: payload.commands,
        })
      }),

      wsClient.on(EventType.SPINDLE_UI_NAVIGATE, (payload: { extensionId: string; extensionName: string; action: 'open_drawer_tab' | 'close_drawer' | 'open_settings' | 'close_settings' | 'open_command_palette' | 'close_command_palette'; tabId?: string; viewId?: string }) => {
        try {
          switch (payload.action) {
            case 'open_drawer_tab':
              applyHostAction({ kind: 'drawer_tab', id: payload.tabId ?? '' }, undefined, spindleUiActionRuntime)
              break
            case 'open_settings':
              applyHostAction({ kind: 'settings_tab', id: payload.viewId ?? '' }, undefined, spindleUiActionRuntime)
              break
            case 'close_drawer':
              spindleUiActionRuntime.closeDrawer()
              break
            case 'close_settings':
              spindleUiActionRuntime.closeSettings()
              break
            case 'open_command_palette':
              spindleUiActionRuntime.openCommandPalette()
              break
            case 'close_command_palette':
              spindleUiActionRuntime.closeCommandPalette()
              break
          }
        } catch (error) {
          console.warn('[Spindle] rejected UI navigation event', error)
        }
      }),

      // Connection mutations can originate in another tab, an OAuth callback,
      // or a preset operation. Reconcile them through the same store setters
      // used by the native manager, while avoiding duplicate rows when the
      // initiating tab already applied the REST response locally.
      wsClient.on(EventType.CONNECTION_PROFILE_LOADED, (payload: { id?: string; profile?: ConnectionProfile; duplicatedFromId?: string }) => {
        const profile = payload?.profile
        if (!profile || typeof profile.id !== 'string' || !profile.id) return
        const state = store.getState()
        if (state.profiles.some((candidate) => candidate.id === profile.id)) {
          state.updateProfile(profile.id, profile)
        } else {
          state.addProfile(profile, payload.duplicatedFromId ? { afterId: payload.duplicatedFromId } : undefined)
        }
      }),

      // Legacy/event-bus bridge for message tag intercept notifications.
      // Some extensions emit MESSAGE_TAG_INTERCEPTED over WS and expect it
      // on the backend-message channel (ctx.onBackendMessage).
      wsClient.on(EventType.MESSAGE_TAG_INTERCEPTED, (payload: { extensionId?: string } & Record<string, unknown>) => {
        if (typeof payload?.extensionId === 'string' && payload.extensionId) {
          routeBackendMessage(payload.extensionId, payload)
        }
      }),

      // Chat deletion — remove lingering chat head so it doesn't navigate to a dead chat
      wsClient.on(EventType.CHAT_DELETED, (payload: { id: string }) => {
        if (payload?.id) {
          store.getState().deleteChatHead(payload.id)
        }
      }),

      // Preset activation/import can emit hundreds of these in one burst.
      wsClient.on(EventType.REGEX_SCRIPT_CHANGED, regexRefresh.request),
      wsClient.on(EventType.REGEX_SCRIPT_DELETED, regexRefresh.request),

      // Expression change events
      wsClient.on(EventType.EXPRESSION_CHANGED, (payload: { chatId: string; characterId: string; label: string; imageId: string }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setActiveExpression(payload.label, payload.imageId, payload.characterId)
          // In group chats, also populate per-character expression map
          if (state.isGroupChat && payload.characterId) {
            state.setGroupExpression(payload.characterId, payload.label, payload.imageId)
          }
        }
      }),
      wsClient.on(EventType.MULTI_CHARACTER_EXPRESSIONS_CHANGED, (payload: {
        chatId: string
        characterId: string
        expressions: Record<string, { label: string; imageId: string }>
      }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId && payload.characterId === state.activeCharacterId) {
          state.setMultiCharacterExpressions(payload.expressions)
        }
      }),
      // LumiHub remote install notifications
      wsClient.on(EventType.LUMIHUB_INSTALL_STARTED, (payload: { characterName: string; source: string }) => {
        toast.info(i18n.t('common.toast.lumiHubInstalling', { name: payload.characterName }), { title: i18n.t('common.toast.lumiHubTitle') })
      }),
      wsClient.on(EventType.LUMIHUB_INSTALL_COMPLETED, (payload: { characterId: string; characterName: string; type?: string }) => {
        toast.success(i18n.t('common.toast.lumiHubInstalled', { name: payload.characterName }), { title: i18n.t('common.toast.lumiHubTitle') })
        if (payload.type === 'preset') {
          const state = store.getState()
          state.setLoomRegistry({
            ...state.loomRegistry,
            [payload.characterId]: {
              name: payload.characterName,
              blockCount: 0,
              coverUrl: null,
              updatedAt: Math.floor(Date.now() / 1000),
              isDefault: false,
            },
          })
          refreshLoomRegistry().catch((err) => {
            console.warn('[LumiHub] Failed to refresh Loom preset registry:', err)
          })
        } else if (payload.type === 'theme') {
          if (!hasUnsavedSettings()) {
            store.getState().loadSettings().catch((err) => {
              console.warn('[LumiHub] Failed to refresh theme settings:', err)
            })
          }
        }
      }),
      wsClient.on(EventType.LUMIHUB_INSTALL_FAILED, (payload: { characterName: string; error: string }) => {
        toast.error(i18n.t('common.toast.lumiHubInstallFailed', { name: payload.characterName, error: payload.error }), { title: i18n.t('common.toast.lumiHubTitle') })
      }),
      // SillyTavern Migration
      wsClient.on(EventType.MIGRATION_PROGRESS, (payload: any) => {
        store.getState().setMigrationProgress(payload)
      }),
      wsClient.on(EventType.MIGRATION_LOG, (payload: any) => {
        store.getState().addMigrationLog(payload)
      }),
      wsClient.on(EventType.MIGRATION_COMPLETED, (payload: any) => {
        store.getState().setMigrationCompleted(payload)
      }),
      wsClient.on(EventType.MIGRATION_FAILED, (payload: any) => {
        store.getState().setMigrationFailed(payload)
      }),
      // Operator panel
      wsClient.on(EventType.OPERATOR_LOG, (payload: any) => {
        if (payload?.entries) {
          store.getState().appendOperatorLogs(payload.entries)
        }
      }),
      wsClient.on(EventType.OPERATOR_STATUS, (payload: any) => {
        if (payload) {
          store.getState().setOperatorStatus(payload)
        }
      }),
      wsClient.on(EventType.OPERATOR_PROGRESS, (payload: any) => {
        if (payload) {
          const status = payload.status
          const inProgress = status !== 'complete' && status !== 'error'
          store.getState().setOperatorBusy(inProgress ? payload.operation : null)
          store.getState().setOperatorProgressMessage(inProgress ? (payload.message ?? null) : null)
        }
      }),
      wsClient.on(EventType.IMAGE_THUMBNAIL_QUEUE, (payload: { processed: number; remaining: number; total: number; active: number; queued: number }) => {
        if (payload && typeof payload.processed === 'number') {
          store.getState().setThumbnailQueue(payload)
        }
      }),

      // MCP Server events
      wsClient.on(EventType.MCP_SERVER_CONNECTED, (payload: { id: string; name: string; toolCount: number; tools: any[] }) => {
        store.getState().setMcpServerStatus(payload.id, {
          id: payload.id,
          connected: true,
          tool_count: payload.toolCount,
          tools: payload.tools,
        })
        toast.success(i18n.t('common.toast.mcpConnected', { count: payload.toolCount }), { title: i18n.t('common.toast.mcpServerTitle', { name: payload.name }) })
      }),
      wsClient.on(EventType.MCP_SERVER_DISCONNECTED, (payload: { id: string; name: string }) => {
        store.getState().setMcpServerStatus(payload.id, {
          id: payload.id,
          connected: false,
          tool_count: 0,
          tools: [],
        })
      }),
      wsClient.on(EventType.MCP_SERVER_ERROR, (payload: { id: string; name: string; error: string }) => {
        store.getState().setMcpServerStatus(payload.id, {
          id: payload.id,
          connected: false,
          tool_count: 0,
          tools: [],
          error: payload.error,
        })
        toast.error(payload.error, { title: i18n.t('common.toast.mcpServerTitle', { name: payload.name }) })
      }),
      wsClient.on(EventType.MCP_SERVER_CHANGED, (payload: { id: string; profile?: any; deleted?: boolean }) => {
        if (payload.deleted) {
          store.getState().removeMcpServer(payload.id)
        } else if (payload.profile) {
          store.getState().updateMcpServer(payload.id, payload.profile)
        }
      }),

      // Loom summary auto-summarization — backend summarize-pool signals so
      // the Summary UI flag stays in sync across tabs / chat switches.
      wsClient.on(EventType.SUMMARIZATION_STARTED, (payload: { chatId: string; generationId: string; startedAt: number }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setIsSummarizing(true)
        }
      }),
      wsClient.on(EventType.SUMMARIZATION_COMPLETED, (payload: { chatId: string; generationId: string }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setIsSummarizing(false)
        }
      }),
      wsClient.on(EventType.SUMMARIZATION_FAILED, (payload: { chatId: string; generationId: string; error: string }) => {
        const state = store.getState()
        if (payload.chatId === state.activeChatId) {
          state.setIsSummarizing(false)
        }
        console.warn(`[Summary] Generation failed for chat ${payload.chatId}:`, payload.error)
      }),

      // ── Multiplayer rooms ──
      // Peer chat messages and bot stream tokens arrive via the existing
      // MESSAGE_SENT / STREAM_TOKEN_RECEIVED handlers (re-broadcast to the room
      // topic, still carrying the real chatId). These only cover room lifecycle.
      wsClient.on(EventType.ROOM_STATUS, (payload: RoomStatusPayload) => {
        const state = store.getState()
        if (payload.room) {
          state.setRoomState(payload.room)
          // The host relays the bot avatar (peers can't fetch the owner-scoped
          // character-avatar endpoint) — stash it for useMessageCard.
          if (payload.characterAvatar !== undefined) {
            state.setCharacterAvatar(payload.characterAvatar)
          }
          syncMultiplayerChatHead(payload.room, {
            characterName: payload.chatName || payload.characterName,
            characterAvatar: payload.characterAvatar,
          })
          // A hydration snapshot for a PEER (we're not the host) means we just
          // joined — or rejoined — someone else's room: adopt it as the active
          // chat view and refresh the messages. The host owns the real chat, so
          // we never clobber the host's own messages with the tail snapshot.
          if (Array.isArray(payload.messages) && !state.mpIsHost) {
            state.setActiveChat(payload.chatId)
            store.getState().setMessages(payload.messages as Message[])
            // Mid-join: if the host had a reply streaming when we joined, resume
            // it from the embedded snapshot so it appears live (not just at
            // completion). Peers can't reach the host's pool endpoint
            // cross-instance, so the host hands us the in-flight snapshot here.
            // Mirrors recoverPooledGeneration's resume branch.
            const gen = payload.generation
            if (gen?.active && gen.generationId) {
              const st = store.getState()
              st.startStreaming(gen.generationId, gen.targetMessageId, gen.generationType, gen.renderMode)
              st.setStreamingSwipeId(gen.targetSwipeId ?? null, gen.backgroundSwipe === true)
              if (gen.content) st.reconcileStreamContent(gen.content, gen.contentOffset ?? 0)
              if (gen.reasoning) st.reconcileStreamReasoning(gen.reasoning, gen.reasoningOffset ?? 0)
              if (gen.reasoningDurationMs) store.setState({ streamingReasoningDuration: gen.reasoningDurationMs })
              else if (gen.reasoningStartedAt) st.setStreamingReasoningStartedAt(gen.reasoningStartedAt)
              st.addChatHead({
                generationId: gen.generationId,
                chatId: payload.chatId,
                characterName: gen.characterName || payload.characterName || payload.chatName || 'Assistant',
                characterId: gen.characterId,
                avatarUrl: payload.characterAvatar ?? st.mpCharacterAvatar,
                status: normalizeGenerationHeadStatus(gen.status),
                model: '',
                startedAt: Date.now(),
                subtitle: 'Generating reply',
              })
            }
            // Record this joined room in the user's own chat history (best-effort,
            // so it shows up in recent/manage chats with the multiplayer badge),
            // stashing the durable reconnect token so it can be rejoined later.
            multiplayerApi
              .saveShadow({
                chatId: payload.chatId,
                roomId: payload.roomId,
                name: payload.chatName,
                characterName: payload.characterName,
                messages: payload.messages,
                reconnectToken: relayClient.reconnectToken() ?? undefined,
              })
              .catch(() => {})
          }
        } else if (payload.status === 'closed' && payload.roomId === state.mpRoomId) {
          // Stop any relay auto-reconnect before clearing — the room is gone, so
          // we must not try to rejoin it.
          relayClient.disconnect()
          state.deleteChatHead(payload.chatId)
          state.clearRoom()
          toast.info(i18n.t('multiplayer.roomClosed', { defaultValue: 'The room was closed by the host' }))
        }
      }),

      wsClient.on(EventType.ROOM_JOIN_REJECTED, (payload: RoomJoinRejectedPayload) => {
        // The host refused our join (full / closed / banned / kicked). Tear down
        // the relay + clear so we don't sit "connected but never in the room".
        relayClient.disconnect()
        store.getState().clearRoom()
        const reason = payload.reason
        toast.error(
          reason === 'full'
            ? i18n.t('multiplayer.joinFull', { defaultValue: 'That room is full' })
            : reason === 'banned'
              ? i18n.t('multiplayer.joinBanned', { defaultValue: 'You are banned from that room' })
              : reason === 'kicked'
                ? i18n.t('multiplayer.joinKicked', { defaultValue: 'You were removed from that room' })
                : reason === 'closed'
                  ? i18n.t('multiplayer.joinClosed', { defaultValue: 'That room has closed' })
                  : i18n.t('multiplayer.joinRejected', { defaultValue: 'Could not join the room' }),
        )
      }),

      wsClient.on(EventType.ROOM_INVITE_CODE, (payload: RoomInviteCodePayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        // A guest redeemed the shared code → the host auto-rolled a fresh one.
        state.setRemoteCode(payload.code)
        toast.info(i18n.t('multiplayer.inviteRolled', { defaultValue: 'Invite used — a new code is ready to share' }))
      }),

      wsClient.on(EventType.ROOM_PARTICIPANT_JOINED, (payload: RoomParticipantJoinedPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.upsertParticipant(payload.participant)
      }),

      wsClient.on(EventType.ROOM_PARTICIPANT_LEFT, (payload: RoomParticipantLeftPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.removeParticipant(payload.participantId)
      }),

      wsClient.on(EventType.ROOM_PARTICIPANT_KICKED, (payload: RoomParticipantKickedPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        if (payload.participantId === state.mpMyParticipantId) {
          // Tear down the relay (and suppress auto-reconnect) before clearing —
          // we've been removed, so we must not try to rejoin.
          relayClient.disconnect()
          state.deleteChatHead(payload.chatId)
          state.clearRoom()
          toast.warning(
            payload.banned
              ? i18n.t('multiplayer.youWereBanned', { defaultValue: 'You were banned from the room' })
              : i18n.t('multiplayer.youWereRemoved', { defaultValue: 'You were removed from the room' }),
          )
        } else {
          state.removeParticipant(payload.participantId)
        }
      }),

      wsClient.on(EventType.ROOM_PERSONA_CHANGED, (payload: RoomPersonaChangedPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.setParticipantPersona(payload.participantId, payload.persona)
      }),

      wsClient.on(EventType.ROOM_TURN_CHANGED, (payload: RoomTurnChangedPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.setRoomTurn({
          currentTurnParticipantId: payload.currentTurnParticipantId,
          turnOrder: payload.turnOrder,
          round: payload.round,
          freeformDeadline: payload.freeformDeadline,
        })
        syncMultiplayerChatHeadFromStore()
        // The host opened a freeform window — let everyone know they can add to it.
        if (payload.windowOpen) {
          toast.info(
            i18n.t('multiplayer.freeformWindowOpen', {
              defaultValue: 'Freeform window open — add your message',
            }),
          )
        }
      }),

      wsClient.on(EventType.ROOM_TURN_SKIPPED, (payload: RoomTurnSkippedPayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.setRoomTurn({ currentTurnParticipantId: payload.currentTurnParticipantId })
        syncMultiplayerChatHeadFromStore()
      }),

      wsClient.on(EventType.ROOM_PRESENCE, (payload: RoomPresencePayload) => {
        const state = store.getState()
        if (payload.roomId !== state.mpRoomId) return
        state.setParticipantTyping(payload.participantId, payload.typing)
      }),
    ]

    // Re-sync the active chat whenever the app resumes. STREAM_TOKEN_RECEIVED
    // is only routed to the focused chat session, so desktop window blur can
    // drop live segments without ever flipping document.visibilityState to
    // hidden. After the pool recovery, re-fetch the idle chat tail so a missed
    // deferred METRICS_READY event (TTFT/TPS/model/provider) or a stale final
    // message snapshot is refreshed from the authoritative saved row.
    let resumeReconcileInFlight = false
    const isAppVisible = () => {
      const iosAppState = getIOSAppState()
      return iosAppState ? iosAppState === 'active' : document.visibilityState === 'visible'
    }
    const reconcileActiveChatOnResume = async () => {
      if (!isAppVisible()) return
      if (resumeReconcileInFlight) return
      resumeReconcileInFlight = true
      try {
        const activeChatId = store.getState().activeChatId
        if (!activeChatId) {
          store.getState().reconcileChatHeads().catch(() => { /* best-effort */ })
          return
        }

        await recoverPooledGeneration(activeChatId).catch(() => { /* best-effort */ })
        await store.getState().reconcileChatHeads().catch(() => { /* best-effort */ })

        const latest = store.getState()
        if (latest.activeChatId !== activeChatId) return
        if (latest.isStreaming) return
        if (latest.mpRoomId && !latest.mpIsHost && latest.mpChatId === activeChatId) return

        try {
          const fresh = await fetchLatestMessages(activeChatId)
          const after = store.getState()
          if (after.activeChatId === activeChatId && !after.isStreaming) {
            after.reconcileMessagesTail(fresh)
          }
        } catch {
          /* best-effort */
        }
      } finally {
        resumeReconcileInFlight = false
      }
    }
    const onResume = () => { void reconcileActiveChatOnResume() }
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('focus', onResume)
    const unsubscribeIOSAppState = subscribeIOSAppState(state => {
      if (state === 'active') onResume()
    })

    // Mobile browsers occasionally deliver the full token stream but miss or
    // delay the terminal WS event. While a chat is streaming, poll the pooled
    // status endpoint at a low frequency so a dropped GENERATION_ENDED/STOPPED
    // cannot leave the stop button stuck indefinitely.
    const recoveryWatchdog = window.setInterval(() => {
      if (!isAppVisible()) return
      const state = store.getState()
      if (!state.isStreaming || !state.activeChatId) return
      recoverPooledGeneration(state.activeChatId).catch(() => { /* best-effort */ })
    }, 4000)

    const chatHeadReconcile = window.setInterval(() => {
      if (!isAppVisible()) return
      const heads = store.getState().chatHeads
      if (!heads.some((h) => h.status === 'assembling' || h.status === 'council' || h.status === 'council_failed' || h.status === 'reasoning' || h.status === 'streaming')) return
      store.getState().reconcileChatHeads().catch(() => { /* best-effort */ })
    }, 4000)

    // Re-sync the drawer-tab registry whenever extensions register or remove
    // a tab. Selector compares by id+title shape so unrelated state churn
    // (e.g. badge updates) doesn't trigger a redundant WS round-trip.
    const drawerTabsKey = (tabs: ReadonlyArray<{ id: string; title: string; extensionId: string }>) =>
      tabs.map((t) => `${t.id}:${t.extensionId}:${t.title}`).join('|')
    let lastDrawerTabsKey = drawerTabsKey(store.getState().drawerTabs)
    const unsubDrawerTabs = store.subscribe((state) => {
      const key = drawerTabsKey(state.drawerTabs)
      if (key === lastDrawerTabsKey) return
      lastDrawerTabsKey = key
      sendDrawerTabRegistrySnapshot(state.drawerTabs)
    })

    // Multiplayer: relay the local persona to the room whenever it changes (or
    // on join). Phase 1 broadcasts the persona's existing same-origin avatar
    // URL; re-hosting for off-instance peers is a later phase.
    let lastRelayKey = ''
    let lastLorebookKey = ''
    const relayPersona = (state: ReturnType<typeof store.getState>) => {
      if (!state.mpRoomId || !state.activePersonaId) { lastRelayKey = ''; lastLorebookKey = ''; return }
      // Persona snapshot: re-send on a persona switch OR a real-time add-on
      // toggle (the add-on signature changes even when the persona id doesn't),
      // so the host's generation reflects the peer's currently-enabled add-ons.
      const personaKey = `${state.mpRoomId}:${state.activePersonaId}:${activePersonaAddonSignature()}`
      if (personaKey !== lastRelayKey) {
        lastRelayKey = personaKey
        // Compress + relay the active persona (name + effective description +
        // portable WebP data-URL avatar) so every client's member list + message
        // attribution show it and the host's prompt reflects enabled add-ons.
        void buildActivePersonaSnapshot().then((snap) => {
          if (snap) sendRoomAction({ type: 'room_persona_change', persona: snap })
        })
      }
      // Attached persona lorebook: tied to the persona itself (add-on toggles
      // don't change it), relayed host-only for generation. Re-send only when the
      // active persona changes; send null on a persona with no book so the host
      // clears the previous one.
      const lorebookKey = `${state.mpRoomId}:${state.activePersonaId}`
      if (lorebookKey !== lastLorebookKey) {
        lastLorebookKey = lorebookKey
        void buildActivePersonaLorebook().then((lorebook) => {
          sendRoomAction({ type: 'room_persona_lorebook', lorebook })
        })
      }
    }
    const unsubPersonaRelay = store.subscribe(relayPersona)
    relayPersona(store.getState())

    return () => {
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('focus', onResume)
      unsubscribeIOSAppState()
      clearInterval(recoveryWatchdog)
      clearInterval(chatHeadReconcile)
      unsubDrawerTabs()
      unsubPersonaRelay()
      regexRefresh.dispose()
      store.getState().setWsResumeRecovering(false)
      unsubs.forEach(unsub => unsub())
      wsClient.disconnect()
    }
  }, [isAuthenticated, userId, accountEpoch, store])

  useEffect(() => {
    wsClient.setFocusedChat(activeChatId)
  }, [activeChatId])
}
