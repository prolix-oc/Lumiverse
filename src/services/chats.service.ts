import { searchableMessageText } from "../db/searchable-message";
import { groupMembershipPredicate, safeChatMetadata } from "../db/chat-history-scope";
import { uuidv4 } from "../utils/uuid";
import { isDeepStrictEqual } from "node:util";
import { mutateChatWithDb, rowToChat, parseMetadataObject, type ChatUpdateResult, type ChatMetadataMergeOptions } from "../db/chat-operations";
import { executeDatabaseOperation, type DatabaseExecutionOptions } from "../db/execution";
import { createHash } from "node:crypto";
import { shieldMessageLiterals, withMessageLiteralExtra, type MessageLiteralContent } from "../macros/message-literals";
import type { VariableValues } from "../utils/variable-checkpoint";
import { getDatabasePath, getDb, getDbGeneration, onDbReset } from "../db/connection";
import { healCorruptDatabase } from "../db/maintenance";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { getCharacter, LANDING_PERSPECTIVE_LAYERS_KEY, normalizeLandingPerspectiveLayers, getCharacterAsync } from "./characters.service";
import { getEffectiveCharacterName, makeAssistantCharacter } from "../types/character";
import type { Character } from "../types/character";
import type { Chat, ChatAppearanceAction, ConditionalChatMetadataInput, CreateChatInput, CreateGroupChatInput, UpdateChatInput, RecentChat, GroupedRecentChat, ChatSummary } from "../types/chat";
import { isTemporaryChatMetadata } from "../types/chat";
import type {
  Message,
  MessageAttachment,
  DisplayMessageSource,
  CreateMessageInput,
  UpdateMessageInput,
  ChatMessageSearchResult,
} from "../types/message";
import type { BulkMessageInput } from "../types/migrate";
import type { PaginationParams, PaginatedResult } from "../types/pagination";
import type { EditAndSendContext } from "../llm/types";
import { EditAndSendContextError } from "../llm/types";
import { readMessageRevision } from "../utils/message-revision";
import { prepareNativeSwipeVariablesWithDb, preserveSwipeVariablesSql, readSwipeVariableRecords, readVariableBoundary, remapSwipeVariableOwnerWithDb, reconcileSwipeVariablesWithDb, setSwipeVariablesWithDb, trackVariableWrite, type ReconcileVariableOptions, type VariableBoundary, type SetSwipeVariablesInput } from "../db/swipe-variable-state";
import { normalizeSpindleMessageMetadata } from "../utils/message-metadata";
import { getMessageRole } from "../utils/message-role";
import { paginatedQuery } from "./pagination";
import * as embeddingsSvc from "./embeddings.service";
import * as audioSvc from "./audio.service";
import * as memoryCortex from "./memory-cortex";
import { CORTEX_CHUNK_WITHIN_LAG, getCortexChunkEndLimit, hasCortexStartupMessages } from "./memory-cortex/message-lag";
import * as regexScriptsSvc from "./regex-scripts.service";
import * as breakdownSvc from "./breakdown.service";
import { removePoolEntriesForChat } from "./generation-pool.service";
import { invalidateChatMemoryCache, scheduleChatMemoryRefresh } from "./chat-memory-cache.service";
import { enqueueChatPipelineTask } from "./chat-pipeline-coordinator.service";
import { getReasoningStripOptions } from "../utils/reasoning-strip";
import { buildEnv, type MacroEnv } from "../macros";
import { resolvePersonaOrDefault, resolvePersonaOrDefaultAsync } from "./personas.service";
import { resolvePersonaForChatMacros } from "./persona-addon-states";
import { resolveAndSanitizeForVectorization, contentHasMacroHints } from "./vectorization-content.service";
import {
  AVATAR_BINDING_PRIMARY,
  AVATAR_BINDING_FIELDS,
  findAvatarForFieldBinding,
  findAvatarForGreetingBinding,
  getAvatarBindings,
  resolveAvatarImageId,
  type AvatarBindingField,
} from "./avatar-bindings";

// --- Chat helpers ---



const HIDDEN_FROM_RECENT_KEY = "hidden_from_recent";

function isHiddenFromRecent(metadata: Record<string, any>): boolean {
  return metadata[HIDDEN_FROM_RECENT_KEY] === true;
}

function isGroupMetadata(metadata: Record<string, any>): boolean {
  return metadata.group === true || metadata.group === 1;
}

/** Saved home visibility applies to every recent-chat consumer, including
 * native widgets and integrations that don't send landing-page query options.
 */
function readHiddenRecentCharacterIds(userId: string, additionalIds: string[] = []): Set<string> {
  const row = getDb().query("SELECT value FROM settings WHERE user_id = ? AND key = ?")
    .get(userId, "landingHiddenCharacterIds") as { value: string } | null;
  let saved: unknown;
  try { saved = row ? JSON.parse(row.value) : []; } catch { saved = []; }
  return new Set([
    ...(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string" && id.length > 0) : []),
    ...additionalIds,
  ]);
}

function getGroupMemberIds(metadata: Record<string, any>): string[] {
  return Array.isArray(metadata.character_ids)
    ? metadata.character_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
}

function getGroupMemberKey(metadata: Record<string, any>): string | null {
  const ids = getGroupMemberIds(metadata);
  if (ids.length === 0) return null;
  // Dedupe within the set so chats that picked up stray duplicate IDs (older
  // import paths, mid-stream races on addGroupMember) still cluster with
  // otherwise-identical member lists.
  return Array.from(new Set(ids)).sort().join("\0");
}

/**
 * Shape-check for a VoiceRef as stored in metadata or extensions. Returns
 * the parsed VoiceRef or null. Used by the metadata patch validator and
 * exported for any future server-side TTS resolution.
 */
export interface VoiceRef {
  connectionId: string;
  voice: string;
  parameters?: { speed?: number };
}

function parseVoiceRef(value: unknown): VoiceRef | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.connectionId !== "string" || !v.connectionId) return null;
  const voice = typeof v.voice === "string" ? v.voice : "";
  let parameters: VoiceRef["parameters"];
  if (v.parameters && typeof v.parameters === "object") {
    const p = v.parameters as Record<string, unknown>;
    const speed = typeof p.speed === "number" && Number.isFinite(p.speed) ? p.speed : undefined;
    parameters = speed !== undefined ? { speed } : undefined;
  }
  return { connectionId: v.connectionId, voice, parameters };
}

/**
 * Sanitize a `voiceOverrides` payload, dropping malformed entries. Returns
 * undefined when the result would be empty so callers can elide the key.
 */
export function sanitizeVoiceOverrides(
  raw: unknown,
): { narrator?: VoiceRef; characters?: Record<string, VoiceRef> } | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: { narrator?: VoiceRef; characters?: Record<string, VoiceRef> } = {};
  const narrator = parseVoiceRef(r.narrator);
  if (narrator) out.narrator = narrator;
  if (r.characters && typeof r.characters === "object" && !Array.isArray(r.characters)) {
    const chars: Record<string, VoiceRef> = {};
    for (const [id, ref] of Object.entries(r.characters as Record<string, unknown>)) {
      const parsed = parseVoiceRef(ref);
      if (parsed && typeof id === "string" && id) chars[id] = parsed;
    }
    if (Object.keys(chars).length > 0) out.characters = chars;
  }
  if (!out.narrator && !out.characters) return undefined;
  return out;
}

/**
 * Look up the per-chat narrator-voice override (if any). Backend resolver
 * hook — unused by current pipelines because TTS resolution is client-side,
 * but exposed for future server-side audio rendering.
 */
export function getNarratorVoiceOverride(
  metadata: Record<string, any>,
): VoiceRef | null {
  const overrides = metadata?.voiceOverrides;
  if (!overrides || typeof overrides !== "object") return null;
  return parseVoiceRef((overrides as any).narrator);
}

/**
 * Look up the per-chat voice override for a specific character (if any).
 */
export function getCharacterVoiceOverride(
  metadata: Record<string, any>,
  characterId: string,
): VoiceRef | null {
  const overrides = metadata?.voiceOverrides;
  if (!overrides || typeof overrides !== "object") return null;
  const chars = (overrides as any).characters;
  if (!chars || typeof chars !== "object") return null;
  return parseVoiceRef(chars[characterId]);
}

function isSqliteCorruptionError(err: any): boolean {
  return err?.errno === 11
    || (typeof err?.code === "string" && err.code.startsWith("SQLITE_CORRUPT"))
    || (typeof err?.message === "string" && /database disk image is malformed/i.test(err.message));
}

function withRecentChatRecovery<T>(label: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (!isSqliteCorruptionError(err)) throw err;
    console.warn(`[chats] SQLite corruption reported while ${label}; attempting database recovery before retrying.`, err);
    healCorruptDatabase(getDb(), getDatabasePath());
    return fn();
  }
}



function normalizeReasoningEntries(
  value: unknown,
  swipeCount: number,
): (string | null)[] {
  const normalized = Array.isArray(value)
    ? value.slice(0, swipeCount).map((entry) =>
        typeof entry === "string" && entry.length > 0 ? entry : null,
      )
    : [];
  while (normalized.length < swipeCount) normalized.push(null);
  return normalized;
}

function normalizeReasoningDurationEntries(
  value: unknown,
  swipeCount: number,
): (number | null)[] {
  const normalized = Array.isArray(value)
    ? value.slice(0, swipeCount).map((entry) =>
        typeof entry === "number" && Number.isFinite(entry) && entry >= 0
          ? entry
          : null,
      )
    : [];
  while (normalized.length < swipeCount) normalized.push(null);
  return normalized;
}

function normalizeNumericEntries(
  value: unknown,
  swipeCount: number,
): (number | null)[] {
  const normalized = Array.isArray(value)
    ? value.slice(0, swipeCount).map((entry) =>
        typeof entry === "number" && Number.isFinite(entry) && entry > 0
          ? entry
          : null,
      )
    : [];
  while (normalized.length < swipeCount) normalized.push(null);
  return normalized;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const ALTERNATE_FIELD_NAMES = new Set(["description", "personality", "scenario"]);

function hasAlternateVariant(character: any, field: string, variantId: string): boolean {
  const altFields = character?.extensions?.alternate_fields;
  if (!isPlainObject(altFields)) return false;
  const variants = altFields[field];
  return Array.isArray(variants) && variants.some((v) => isPlainObject(v) && v.id === variantId);
}

function normalizeObjectEntries(
  value: unknown,
  swipeCount: number,
): (Record<string, unknown> | null)[] {
  const normalized = Array.isArray(value)
    ? value.slice(0, swipeCount).map((entry) =>
        isPlainObject(entry) ? entry : null,
      )
    : [];
  while (normalized.length < swipeCount) normalized.push(null);
  return normalized;
}

function normalizeStoredMessageExtra(
  extra: Record<string, unknown> | null | undefined,
  swipeCount: number,
  legacySwipeId: number,
): Record<string, unknown> {
  const safeSwipeCount = Math.max(1, swipeCount);
  const safeLegacySwipeId =
    Number.isInteger(legacySwipeId) &&
    legacySwipeId >= 0 &&
    legacySwipeId < safeSwipeCount
      ? legacySwipeId
      : 0;
  const normalized: Record<string, unknown> = { ...(extra || {}) };
  const variableRecords = readSwipeVariableRecords(normalized);
  if (variableRecords) normalized.variableStateBySwipe = normalizeObjectEntries(variableRecords, safeSwipeCount);
  if (normalized.spindle_metadata !== undefined) normalized.spindle_metadata = normalizeSpindleMessageMetadata(normalized.spindle_metadata, safeSwipeCount);
  const reasoningBySwipe = normalizeReasoningEntries(
    normalized.reasoningBySwipe,
    safeSwipeCount,
  );
  const reasoningDurationBySwipe = normalizeReasoningDurationEntries(
    normalized.reasoningDurationBySwipe,
    safeSwipeCount,
  );
  const tokenCountBySwipe = normalizeNumericEntries(
    normalized.tokenCountBySwipe,
    safeSwipeCount,
  );
  const generationMetricsBySwipe = normalizeObjectEntries(
    normalized.generationMetricsBySwipe,
    safeSwipeCount,
  );
  const generationOutcomeBySwipe = normalizeObjectEntries(normalized.generationOutcomeBySwipe, safeSwipeCount);
  if (normalized.generationOutcome === null) generationOutcomeBySwipe[safeLegacySwipeId] = null;
  else if (isPlainObject(normalized.generationOutcome)) generationOutcomeBySwipe[safeLegacySwipeId] = normalized.generationOutcome;
  delete normalized.generationOutcome;
  if (generationOutcomeBySwipe.some((entry) => entry !== null)) normalized.generationOutcomeBySwipe = generationOutcomeBySwipe;
  else delete normalized.generationOutcomeBySwipe;
  const usageBySwipe = normalizeObjectEntries(
    normalized.usageBySwipe,
    safeSwipeCount,
  );
  const reasoningCarrierBySwipe = normalizeObjectEntries(
    normalized.reasoningCarrierBySwipe,
    safeSwipeCount,
  );
  const promptActivationBySwipe = normalizeObjectEntries(normalized.promptActivationBySwipe, safeSwipeCount);
  if (normalized.promptActivation === null) promptActivationBySwipe[safeLegacySwipeId] = null;
  else if (isPlainObject(normalized.promptActivation)) promptActivationBySwipe[safeLegacySwipeId] = normalized.promptActivation;
  delete normalized.promptActivation;
  if (promptActivationBySwipe.some((entry) => entry !== null)) normalized.promptActivationBySwipe = promptActivationBySwipe;
  else delete normalized.promptActivationBySwipe;

  if (normalized.reasoning === null) {
    reasoningBySwipe[safeLegacySwipeId] = null;
  } else if (typeof normalized.reasoning === "string") {
    reasoningBySwipe[safeLegacySwipeId] =
      normalized.reasoning.length > 0 ? normalized.reasoning : null;
  }

  if (normalized.reasoningDuration === null) {
    reasoningDurationBySwipe[safeLegacySwipeId] = null;
  } else if (
    typeof normalized.reasoningDuration === "number" &&
    Number.isFinite(normalized.reasoningDuration) &&
    normalized.reasoningDuration >= 0
  ) {
    reasoningDurationBySwipe[safeLegacySwipeId] = normalized.reasoningDuration;
  }

  if (normalized.tokenCount === null) {
    tokenCountBySwipe[safeLegacySwipeId] = null;
  } else if (
    typeof normalized.tokenCount === "number" &&
    Number.isFinite(normalized.tokenCount) &&
    normalized.tokenCount > 0
  ) {
    tokenCountBySwipe[safeLegacySwipeId] = normalized.tokenCount;
  }

  if (normalized.generationMetrics === null) {
    generationMetricsBySwipe[safeLegacySwipeId] = null;
  } else if (isPlainObject(normalized.generationMetrics)) {
    generationMetricsBySwipe[safeLegacySwipeId] = normalized.generationMetrics;
  }

  if (normalized.usage === null) {
    usageBySwipe[safeLegacySwipeId] = null;
  } else if (isPlainObject(normalized.usage)) {
    usageBySwipe[safeLegacySwipeId] = normalized.usage;
  }

  if (normalized.reasoningCarrier === null) {
    reasoningCarrierBySwipe[safeLegacySwipeId] = null;
  } else if (isPlainObject(normalized.reasoningCarrier)) {
    reasoningCarrierBySwipe[safeLegacySwipeId] = normalized.reasoningCarrier;
  }

  delete normalized.reasoning;
  delete normalized.reasoningDuration;
  delete normalized.tokenCount;
  delete normalized.generationMetrics;
  delete normalized.usage;
  delete normalized.reasoningCarrier;

  if (reasoningBySwipe.some((entry) => entry !== null)) {
    normalized.reasoningBySwipe = reasoningBySwipe;
  } else {
    delete normalized.reasoningBySwipe;
  }

  if (reasoningDurationBySwipe.some((entry) => entry !== null)) {
    normalized.reasoningDurationBySwipe = reasoningDurationBySwipe;
  } else {
    delete normalized.reasoningDurationBySwipe;
  }

  if (tokenCountBySwipe.some((entry) => entry !== null)) {
    normalized.tokenCountBySwipe = tokenCountBySwipe;
  } else {
    delete normalized.tokenCountBySwipe;
  }

  if (generationMetricsBySwipe.some((entry) => entry !== null)) {
    normalized.generationMetricsBySwipe = generationMetricsBySwipe;
  } else {
    delete normalized.generationMetricsBySwipe;
  }

  if (usageBySwipe.some((entry) => entry !== null)) {
    normalized.usageBySwipe = usageBySwipe;
  } else {
    delete normalized.usageBySwipe;
  }

  if (reasoningCarrierBySwipe.some((entry) => entry !== null)) {
    normalized.reasoningCarrierBySwipe = reasoningCarrierBySwipe;
  } else {
    delete normalized.reasoningCarrierBySwipe;
  }

  return normalized;
}

function projectActiveSwipeExtra(
  extra: Record<string, unknown>,
  swipeId: number,
): Record<string, unknown> {
  const projected: Record<string, unknown> = { ...extra };
  const outcome = Array.isArray(extra.generationOutcomeBySwipe) ? extra.generationOutcomeBySwipe[swipeId] : null;
  if (isPlainObject(outcome)) projected.generationOutcome = outcome;
  else delete projected.generationOutcome;
  const activation = Array.isArray(extra.promptActivationBySwipe) ? extra.promptActivationBySwipe[swipeId] : null;
  if (isPlainObject(activation)) projected.promptActivation = activation;
  else delete projected.promptActivation;
  const activeReasoning = Array.isArray(extra.reasoningBySwipe)
    ? extra.reasoningBySwipe[swipeId]
    : null;
  const activeReasoningDuration = Array.isArray(extra.reasoningDurationBySwipe)
    ? extra.reasoningDurationBySwipe[swipeId]
    : null;
  const activeTokenCount = Array.isArray(extra.tokenCountBySwipe)
    ? extra.tokenCountBySwipe[swipeId]
    : null;
  const activeGenerationMetrics = Array.isArray(extra.generationMetricsBySwipe)
    ? extra.generationMetricsBySwipe[swipeId]
    : null;
  const activeUsage = Array.isArray(extra.usageBySwipe)
    ? extra.usageBySwipe[swipeId]
    : null;
  const activeReasoningCarrier = Array.isArray(extra.reasoningCarrierBySwipe)
    ? extra.reasoningCarrierBySwipe[swipeId]
    : null;

  if (typeof activeReasoning === "string" && activeReasoning.length > 0) {
    projected.reasoning = activeReasoning;
  } else {
    delete projected.reasoning;
  }

  if (
    typeof activeReasoningDuration === "number" &&
    Number.isFinite(activeReasoningDuration) &&
    activeReasoningDuration >= 0
  ) {
    projected.reasoningDuration = activeReasoningDuration;
  } else {
    delete projected.reasoningDuration;
  }

  if (
    typeof activeTokenCount === "number" &&
    Number.isFinite(activeTokenCount) &&
    activeTokenCount > 0
  ) {
    projected.tokenCount = activeTokenCount;
  } else {
    delete projected.tokenCount;
  }

  if (isPlainObject(activeGenerationMetrics)) {
    projected.generationMetrics = activeGenerationMetrics;
  } else {
    delete projected.generationMetrics;
  }

  if (isPlainObject(activeUsage)) {
    projected.usage = activeUsage;
  } else {
    delete projected.usage;
  }

  if (isPlainObject(activeReasoningCarrier)) {
    projected.reasoningCarrier = activeReasoningCarrier;
  } else {
    delete projected.reasoningCarrier;
  }

  return projected;
}

function removeSwipeScopedExtraEntry(
  extra: Record<string, unknown> | null | undefined,
  swipeCount: number,
  legacySwipeId: number,
  removedSwipeId: number,
): Record<string, unknown> {
  const normalized = normalizeStoredMessageExtra(extra, swipeCount, legacySwipeId);
  if (Array.isArray(normalized.variableStateBySwipe)) {
    const records = [...normalized.variableStateBySwipe]; records.splice(removedSwipeId, 1);
    normalized.variableStateBySwipe = records;
  }
  const spindleMetadata = normalized.spindle_metadata as Record<string, unknown> | undefined;
  if (Array.isArray(spindleMetadata?.preset_contexts)) {
    const contexts = [...spindleMetadata.preset_contexts]; contexts.splice(removedSwipeId, 1);
    normalized.spindle_metadata = { ...spindleMetadata, preset_contexts: contexts };
  }
  if (Array.isArray(normalized.promptActivationBySwipe)) {
    const entries = [...normalized.promptActivationBySwipe];
    entries.splice(removedSwipeId, 1);
    if (entries.some((entry) => entry !== null)) normalized.promptActivationBySwipe = entries;
    else delete normalized.promptActivationBySwipe;
  }

  if (Array.isArray(normalized.reasoningBySwipe)) {
    const reasoningBySwipe = [
      ...(normalized.reasoningBySwipe as (string | null)[]),
    ];
    reasoningBySwipe.splice(removedSwipeId, 1);
    if (reasoningBySwipe.some((entry) => entry !== null)) {
      normalized.reasoningBySwipe = reasoningBySwipe;
    } else {
      delete normalized.reasoningBySwipe;
    }
  }

  if (Array.isArray(normalized.reasoningDurationBySwipe)) {
    const reasoningDurationBySwipe = [
      ...(normalized.reasoningDurationBySwipe as (number | null)[]),
    ];
    reasoningDurationBySwipe.splice(removedSwipeId, 1);
    if (reasoningDurationBySwipe.some((entry) => entry !== null)) {
      normalized.reasoningDurationBySwipe = reasoningDurationBySwipe;
    } else {
      delete normalized.reasoningDurationBySwipe;
    }
  }

  if (Array.isArray(normalized.tokenCountBySwipe)) {
    const tokenCountBySwipe = [
      ...(normalized.tokenCountBySwipe as (number | null)[]),
    ];
    tokenCountBySwipe.splice(removedSwipeId, 1);
    if (tokenCountBySwipe.some((entry) => entry !== null)) {
      normalized.tokenCountBySwipe = tokenCountBySwipe;
    } else {
      delete normalized.tokenCountBySwipe;
    }
  }

  if (Array.isArray(normalized.generationMetricsBySwipe)) {
    const generationMetricsBySwipe = [
      ...(normalized.generationMetricsBySwipe as (Record<string, unknown> | null)[]),
    ];
    generationMetricsBySwipe.splice(removedSwipeId, 1);
    if (generationMetricsBySwipe.some((entry) => entry !== null)) {
      normalized.generationMetricsBySwipe = generationMetricsBySwipe;
    } else {
      delete normalized.generationMetricsBySwipe;
    }
  }

  if (Array.isArray(normalized.generationOutcomeBySwipe)) {
    const outcomes = [...normalized.generationOutcomeBySwipe];
    outcomes.splice(removedSwipeId, 1);
    if (outcomes.some((entry) => entry !== null)) normalized.generationOutcomeBySwipe = outcomes;
    else delete normalized.generationOutcomeBySwipe;
  }

  if (Array.isArray(normalized.usageBySwipe)) {
    const usageBySwipe = [
      ...(normalized.usageBySwipe as (Record<string, unknown> | null)[]),
    ];
    usageBySwipe.splice(removedSwipeId, 1);
    if (usageBySwipe.some((entry) => entry !== null)) {
      normalized.usageBySwipe = usageBySwipe;
    } else {
      delete normalized.usageBySwipe;
    }
  }

  if (Array.isArray(normalized.reasoningCarrierBySwipe)) {
    const reasoningCarrierBySwipe = [
      ...(normalized.reasoningCarrierBySwipe as (Record<string, unknown> | null)[]),
    ];
    reasoningCarrierBySwipe.splice(removedSwipeId, 1);
    if (reasoningCarrierBySwipe.some((entry) => entry !== null)) {
      normalized.reasoningCarrierBySwipe = reasoningCarrierBySwipe;
    } else {
      delete normalized.reasoningCarrierBySwipe;
    }
  }

  return normalized;
}

function rowToMessage(row: any): Message {
  let swipes: string[];
  let swipe_dates: number[];
  let extra: Record<string, unknown>;
  try { swipes = JSON.parse(row.swipes); } catch { swipes = [row.content ?? ""]; }
  try { swipe_dates = JSON.parse(row.swipe_dates || '[]'); } catch { swipe_dates = []; }
  try { extra = JSON.parse(row.extra); } catch { extra = {}; }
  const storedExtra = normalizeStoredMessageExtra(extra, swipes.length, row.swipe_id);
  return {
    ...row,
    is_user: !!row.is_user,
    swipes,
    swipe_dates,
    extra: projectActiveSwipeExtra(storedExtra, row.swipe_id),
    parent_message_id: row.parent_message_id || null,
    branch_id: row.branch_id || null,
  };
}

const SWIPE_SCOPED_EXTRA_ARRAY_KEYS = [
  "promptActivationBySwipe",
  "reasoningBySwipe",
  "reasoningDurationBySwipe",
  "tokenCountBySwipe",
  "generationMetricsBySwipe",
  "generationOutcomeBySwipe",
  "usageBySwipe",
  "reasoningCarrierBySwipe",
  "variableStateBySwipe",
] as const;

/**
 * Light projection for chat-open / history-paging list responses. Non-active
 * swipe texts and per-swipe extra arrays dominate the payload (measured ~75%
 * of a 50-message tail) but the UI only renders the active swipe — its values
 * are already projected to top-level extra keys by projectActiveSwipeExtra.
 *
 * Keeps `swipes.length` intact (the n/m indicator and at-first/at-last checks
 * depend on it) by nulling the non-active slots. Any action that needs full
 * swipe data (cycle/add/delete swipe, single-message GET, WS events) goes
 * through rowToMessage and re-hydrates the client copy.
 */
/**
 * Light list payloads omit the *BySwipe arrays (see rowToMessageLight), so a
 * client echoing `message.extra` back on edit / hide-toggle would otherwise
 * wipe the stored per-swipe history. An omitted array key means "untouched",
 * not "delete" — seed it from the stored extra before normalization. Callers
 * that really want to clear an array must send it explicitly (e.g.
 * `reasoningBySwipe: []`); per-slot clearing still works via the top-level
 * projected keys (`reasoning: null`).
 */
function preserveSwipeScopedExtraArrays(
  incoming: Record<string, unknown>,
  stored: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!stored) return incoming;
  const merged = { ...incoming };
  // Variable checkpoints are host-owned; echoed message extras cannot replace them.
  if (stored.variableStateBySwipe !== undefined) merged.variableStateBySwipe = stored.variableStateBySwipe;
  else delete merged.variableStateBySwipe;
  for (const key of SWIPE_SCOPED_EXTRA_ARRAY_KEYS) {
    if (merged[key] === undefined && stored[key] !== undefined) {
      merged[key] = stored[key];
    }
  }
  return merged;
}

function rowToMessageLight(row: any): Message {
  const msg = rowToMessage(row);
  if (msg.swipes.length > 1) {
    // The active slot must stay populated: `content` usually mirrors it, but
    // extension rewrites can drift the two apart, and display prefers
    // `swipes[swipe_id]` over `content`. Non-active slots are only read by
    // swipe actions, which re-hydrate from full-message responses.
    const activeIdx =
      msg.swipe_id >= 0 && msg.swipe_id < msg.swipes.length ? msg.swipe_id : 0;
    const lightSwipes: (string | null)[] = new Array(msg.swipes.length).fill(null);
    lightSwipes[activeIdx] = msg.swipes[activeIdx] ?? null;
    msg.swipes = lightSwipes as string[];
  }
  for (const key of SWIPE_SCOPED_EXTRA_ARRAY_KEYS) delete msg.extra[key];
  return msg;
}

function rowToRecentChat(row: any): RecentChat {
  return {
    ...row,
    metadata: parseMetadataObject(row.metadata),
    character_name: row.character_name || "",
    character_avatar_path: row.character_avatar_path || null,
    character_image_id: row.character_image_id || null,
    message_count: row.message_count || 0,
    last_message_preview: row.last_message_preview || "",
  };
}

// --- Chat CRUD ---

export function listChats(userId: string, pagination: PaginationParams, characterId?: string): PaginatedResult<Chat> {
  if (characterId) {
    return paginatedQuery(
      "SELECT * FROM chats WHERE user_id = ? AND character_id = ? AND COALESCE(json_extract(metadata, '$.group'), 0) != 1 ORDER BY updated_at DESC",
      "SELECT COUNT(*) as count FROM chats WHERE user_id = ? AND character_id = ? AND COALESCE(json_extract(metadata, '$.group'), 0) != 1",
      [userId, characterId],
      pagination,
      rowToChat
    );
  }
  return paginatedQuery(
    "SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC",
    "SELECT COUNT(*) as count FROM chats WHERE user_id = ?",
    [userId],
    pagination,
    rowToChat
  );
}

export type RecentChatSort = 'name' | 'recent' | 'created';

export interface RecentChatOptions {
  search?: string;
  sort?: RecentChatSort;
  direction?: 'asc' | 'desc';
}

/**
 * Flat, one-row-per-chat recent list. Mirrors the landing semantics of
 * listRecentChatsGrouped (hidden-from-recent chats excluded, metadata parsed
 * in JS so a malformed row cannot abort the query) while keeping every chat
 * as its own row for ST-style chat browsers. `message_count` and the 280-char
 * `last_message_preview` ride along in the same query so list UIs never need
 * a per-row message fetch.
 */
export function listRecentChats(
  userId: string,
  pagination: PaginationParams,
  options: RecentChatOptions = {},
): PaginatedResult<RecentChat> {
  const db = getDb();
  const searchTerm = options.search?.trim().toLowerCase() ?? '';
  const sort: RecentChatSort = options.sort ?? 'recent';
  const direction = options.direction ?? (sort === 'name' ? 'asc' : 'desc');
  const hiddenCharacterIds = readHiddenRecentCharacterIds(userId);

  const rows = withRecentChatRecovery("loading recent chats", () =>
    db.query(`
      SELECT
        c.id, c.character_id, c.name, c.metadata, c.created_at, c.updated_at,
        ch.name AS character_name,
        ch.avatar_path AS character_avatar_path,
        ch.image_id AS character_image_id,
        (SELECT COUNT(*) FROM messages WHERE chat_id = c.id) as message_count,
        (SELECT substr(content, 1, 280) FROM messages
           WHERE chat_id = c.id
           ORDER BY index_in_chat DESC LIMIT 1) as last_message_preview
      FROM chats c LEFT JOIN characters ch ON ch.id = c.character_id
      WHERE c.user_id = ? AND c.character_id IS NOT NULL
      ORDER BY c.updated_at DESC
    `).all(userId) as any[]
  );

  const parsedRows = rows
    .map((row: any) => ({ ...row, metadata: parseMetadataObject(row.metadata) }))
    .filter((row: any) => !isHiddenFromRecent(row.metadata)
      && (isGroupMetadata(row.metadata) || !hiddenCharacterIds.has(row.character_id)));

  const filteredRows = searchTerm
    ? parsedRows.filter((row: any) => {
        const chatName = (row.name || '').toLowerCase();
        const charName = (row.character_name || '').toLowerCase();
        return chatName.includes(searchTerm) || charName.includes(searchTerm);
      })
    : parsedRows;

  const sign = direction === 'asc' ? 1 : -1;
  const sortedRows = [...filteredRows].sort((a: any, b: any) => {
    if (sort === 'name') {
      return sign * (a.name || a.character_name || '')
        .localeCompare(b.name || b.character_name || '', undefined, { sensitivity: 'base' });
    }
    const aVal = sort === 'created' ? (a.created_at ?? 0) : (a.updated_at ?? 0);
    const bVal = sort === 'created' ? (b.created_at ?? 0) : (b.updated_at ?? 0);
    return sign * (aVal - bVal);
  });

  const pageRows = sortedRows.slice(pagination.offset, pagination.offset + pagination.limit);

  return {
    data: pageRows.map(rowToRecentChat),
    total: sortedRows.length,
    limit: pagination.limit,
    offset: pagination.offset,
  };
}

export type GroupedRecentChatSort = 'name' | 'recent' | 'created';

export interface GroupedRecentChatOptions {
  search?: string;
  sort?: GroupedRecentChatSort;
  direction?: 'asc' | 'desc';
  favoriteCharacterIds?: string[];
  hiddenCharacterIds?: string[];
}

/** A chat explicitly removed from the landing-page recent list. */
export interface HiddenRecentChat {
  id: string;
  character_id: string;
  name: string;
  character_name: string;
  character_avatar_path: string | null;
  character_image_id: string | null;
  updated_at: number;
  is_group: boolean;
}

interface RecentChatCharacterInfo {
  name: string;
  avatar_path: string | null;
  image_id: string | null;
  perspective_layers?: GroupedRecentChat["character_perspective_layers"];
}

function readPerspectiveLayers(extensions: unknown): GroupedRecentChat["character_perspective_layers"] | undefined {
  let parsed = extensions;
  if (typeof extensions === "string") {
    try {
      parsed = JSON.parse(extensions || "{}");
    } catch {
      parsed = {};
    }
  }
  const ext = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  const layers = normalizeLandingPerspectiveLayers(ext[LANDING_PERSPECTIVE_LAYERS_KEY]);
  return layers.length >= 2 ? layers : undefined;
}

function loadRecentChatCharacterInfo(db: any, rows: any[]): Map<string, RecentChatCharacterInfo> {
  const ids = Array.from(new Set(
    rows
      .map((row) => row.character_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  ));
  if (ids.length === 0) return new Map();

  const placeholders = ids.map(() => "?").join(",");
  const characterRows = db.query(`
    SELECT id, name, avatar_path, image_id, extensions
    FROM characters
    WHERE id IN (${placeholders})
  `).all(...ids) as any[];

  return new Map(characterRows.map((row) => [row.id, {
    name: row.name || '',
    avatar_path: row.avatar_path || null,
    image_id: row.image_id || null,
    perspective_layers: readPerspectiveLayers(row.extensions),
  }]));
}

// A bounded, disposable read model. SQLite's connection change counter covers
// local writes; data_version covers supervised-worker and other connections.
// Unlike event-only invalidation this also sees imports, cascades and direct SQL.
const recentSummaryCache = new Map<string, { version: string; rows: any[] }>();
const recentSortedCache = new WeakMap<any[], Map<string, any[]>>();
onDbReset(() => recentSummaryCache.clear());

function recentChatSummaryRows(userId: string): any[] {
  const db = getDb();
  const changeState = db.query('SELECT total_changes() AS changes, data_version FROM pragma_data_version')
    .get() as { data_version: number; changes: number };
  const version = `${getDbGeneration()}:${changeState.data_version}:${changeState.changes}`;
  const cached = recentSummaryCache.get(userId);
  if (cached?.version === version) return cached.rows;
  const rows = withRecentChatRecovery("loading grouped recent chats", () => db.query(`
    SELECT c.id, c.character_id, c.name, c.metadata, c.created_at, c.updated_at,
      ch.name AS character_name
    FROM chats c LEFT JOIN characters ch ON ch.id = c.character_id
    WHERE c.user_id = ? AND c.character_id IS NOT NULL ORDER BY c.updated_at DESC
  `).all(userId) as any[]).map(row => {
    const metadata = parseMetadataObject(row.metadata);
    // Retain only the grouping/filter inputs, never arbitrary extension data.
    return { ...row, metadata: {
      group: metadata.group, character_ids: metadata.character_ids,
      branched_from: metadata.branched_from, hidden_from_recent: metadata.hidden_from_recent,
      multiplayer: metadata.multiplayer,
    } };
  });
  recentSummaryCache.delete(userId);
  // Bound cache memory independently of account/library size.
  if (rows.length <= 20_000 && JSON.stringify(rows).length <= 2_000_000) recentSummaryCache.set(userId, { version, rows });
  while (recentSummaryCache.size > 4) recentSummaryCache.delete(recentSummaryCache.keys().next().value!);
  return rows;
}

export function listRecentChatsGrouped(
  userId: string,
  pagination: PaginationParams,
  options: GroupedRecentChatOptions = {},
  /** Internal callers may reuse a just-read, server-owned settings snapshot. */
  savedHiddenCharacterIds?: string[],
): PaginatedResult<GroupedRecentChat> {
  const db = getDb();
  const searchTerm = options.search?.trim().toLowerCase() ?? '';
  const sort: GroupedRecentChatSort = options.sort ?? 'recent';
  const direction = options.direction ?? (sort === 'name' ? 'asc' : 'desc');
  const favoriteCharacterIds = new Set(options.favoriteCharacterIds ?? []);
  const hiddenCharacterIds = savedHiddenCharacterIds === undefined
    ? readHiddenRecentCharacterIds(userId, options.hiddenCharacterIds)
    : new Set([...savedHiddenCharacterIds, ...(options.hiddenCharacterIds ?? [])]);
  const isDefaultRecentSort = !searchTerm
    && favoriteCharacterIds.size === 0
    && sort === 'recent'
    && direction === 'desc';

  // Parse metadata in JS so a single malformed row cannot make SQLite abort
  // the landing-page recent-chat query while evaluating json_extract().
  const rows = recentChatSummaryRows(userId);

  // Parse metadata first, then filter out chats the user has explicitly
  // hidden from the landing-page recent list. Build the lineage lookup from
  // the full set so forking/grouping resolution stays correct even when a
  // hidden chat sits in a group's ancestry.
  const queryKey = JSON.stringify([searchTerm, sort, direction, [...favoriteCharacterIds].sort(), [...hiddenCharacterIds].sort()]);
  const sortedCache = recentSortedCache.get(rows) ?? new Map<string, any[]>();
  recentSortedCache.set(rows, sortedCache);
  const buildSortedRows = (): any[] => {
    const allParsedRows = rows.map((row) => {
      const metadata = row.metadata;
      const isGroup = isGroupMetadata(metadata);
      return { ...row, metadata, isGroup, groupKey: null as string | null };
    });
    const parsedRows = allParsedRows.filter((row) => {
      if (isHiddenFromRecent(row.metadata)) return false;
      // Character visibility applies only to solo cards. Group chats remain
      // chat-scoped entities even when one of their members is hidden from home.
      return row.isGroup || !hiddenCharacterIds.has(row.character_id);
    });

    const soloCounts = new Map<string, number>();
    const groupCounts = new Map<string, number>();
    for (const row of parsedRows) {
      if (!row.isGroup) soloCounts.set(row.character_id, (soloCounts.get(row.character_id) ?? 0) + 1);
    }

    // Build a metadata lookup so we can resolve each group chat's lineage root.
    // Branches inherit the root's member-set key — without this, mutating the
    // parent's membership (or a branch's) after forking pushes the branch into
    // a separate landing-page entry, which users perceive as "new group chats
    // spawning on every fork."
    const metadataById = new Map<string, Record<string, any>>();
    for (const row of allParsedRows) metadataById.set(row.id, row.metadata);

    const resolveGroupDedupKey = (rowId: string, metadata: Record<string, any>): string | null => {
      const visited = new Set<string>([rowId]);
      let currentMeta = metadata;
      for (let i = 0; i < 64; i++) {
        const parentId = typeof currentMeta?.branched_from === "string" ? currentMeta.branched_from : null;
        if (!parentId || visited.has(parentId)) break;
        const parentMeta = metadataById.get(parentId);
        if (!parentMeta || !isGroupMetadata(parentMeta)) break;
        visited.add(parentId);
        currentMeta = parentMeta;
      }
      return getGroupMemberKey(currentMeta);
    };

    for (const row of parsedRows) {
      if (!row.isGroup) continue;
      const groupKey = resolveGroupDedupKey(row.id, row.metadata);
      row.groupKey = groupKey;
      if (groupKey) groupCounts.set(groupKey, (groupCounts.get(groupKey) ?? 0) + 1);
    }

    // Dedup on the rows pre-sorted by updated_at DESC so the surviving row
    // is always the most recent chat per solo character / group member set.
    const seenSoloCharacterIds = new Set<string>();
    const seenGroupKeys = new Set<string>();
    const dedupedRows = parsedRows.filter((row) => {
      if (row.isGroup) {
        if (!row.groupKey) return true;
        if (seenGroupKeys.has(row.groupKey)) return false;
        seenGroupKeys.add(row.groupKey);
        return true;
      }
      if (seenSoloCharacterIds.has(row.character_id)) return false;
      seenSoloCharacterIds.add(row.character_id);
      return true;
    });

    const displayName = (row: any): string => {
      if (row.isGroup) return (row.name || row.character_name || '').toString();
      return (row.character_name || row.name || '').toString();
    };

    const filteredRows = searchTerm
      ? dedupedRows.filter((row) => {
          const chatName = (row.name || '').toLowerCase();
          const charName = (row.character_name || '').toLowerCase();
          return chatName.includes(searchTerm) || charName.includes(searchTerm);
        })
      : dedupedRows;

    const sign = direction === 'asc' ? 1 : -1;
    const sortedRows = isDefaultRecentSort ? filteredRows : [...filteredRows].sort((a, b) => {
      const aFavorite = !a.isGroup && favoriteCharacterIds.has(a.character_id) ? 1 : 0;
      const bFavorite = !b.isGroup && favoriteCharacterIds.has(b.character_id) ? 1 : 0;
      if (aFavorite !== bFavorite) return bFavorite - aFavorite;
      if (sort === 'name') {
        return sign * displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base' });
      }
      const aVal = sort === 'created' ? (a.created_at ?? 0) : (a.updated_at ?? 0);
      const bVal = sort === 'created' ? (b.created_at ?? 0) : (b.updated_at ?? 0);
      return sign * (aVal - bVal);
    });
    return sortedRows.map(row => ({ ...row, chat_count: row.isGroup
      ? (row.groupKey ? groupCounts.get(row.groupKey) ?? 1 : 1)
      : soloCounts.get(row.character_id) ?? 1 }));
  };
  let sortedRows = sortedCache.get(queryKey);
  if (!sortedRows) {
    sortedRows = buildSortedRows();
    if (sortedCache.size >= 4) sortedCache.delete(sortedCache.keys().next().value!);
    sortedCache.set(queryKey, sortedRows);
  }
  const pageRows = sortedRows.slice(pagination.offset, pagination.offset + pagination.limit);
  // Avatars and extension blobs do not participate in filtering or sorting.
  // Hydrate them once per returned character, including the favorites path.
  const characterInfoById = loadRecentChatCharacterInfo(db, pageRows);

  return {
    data: pageRows.map((row: any) => {
      const metadata = row.metadata;
      const isGroup = row.isGroup;
      const characterInfo = characterInfoById?.get(row.character_id);
      return {
        character_id: row.character_id,
        character_name: characterInfo?.name ?? row.character_name ?? '',
        character_avatar_path: characterInfo?.avatar_path ?? row.character_avatar_path ?? null,
        character_image_id: characterInfo?.image_id ?? row.character_image_id ?? null,
        character_perspective_layers: characterInfo?.perspective_layers ?? readPerspectiveLayers(row.character_extensions),
        latest_chat_id: row.id,
        latest_chat_name: row.name || '',
        updated_at: row.updated_at,
        chat_count: row.chat_count,
        is_group: isGroup,
        multiplayer: !!metadata?.multiplayer,
        ...(isGroup && getGroupMemberIds(metadata).length > 0 ? {
          group_character_ids: getGroupMemberIds(metadata),
          group_name: row.name || undefined,
        } : {}),
      };
    }),
    total: sortedRows.length,
    limit: pagination.limit,
    offset: pagination.offset,
  };
}

/**
 * Return only chats explicitly hidden from the landing-page recent list.
 * This intentionally does not consider `landingHiddenCharacterIds`: that
 * preference is client-owned and is managed separately from per-chat hides.
 */
export function listHiddenRecentChats(userId: string): HiddenRecentChat[] {
  const rows = getDb().query(`
    SELECT
      c.id,
      c.character_id,
      c.name,
      c.metadata,
      c.updated_at,
      ch.name AS character_name,
      ch.avatar_path AS character_avatar_path,
      ch.image_id AS character_image_id
    FROM chats c
    LEFT JOIN characters ch ON ch.id = c.character_id
    WHERE c.user_id = ? AND c.character_id IS NOT NULL
    ORDER BY c.updated_at DESC
  `).all(userId) as any[];

  return rows.flatMap((row): HiddenRecentChat[] => {
    const metadata = parseMetadataObject(row.metadata);
    if (!isHiddenFromRecent(metadata)) return [];
    return [{
      id: row.id,
      character_id: row.character_id,
      name: row.name || '',
      character_name: row.character_name || '',
      character_avatar_path: row.character_avatar_path || null,
      character_image_id: row.character_image_id || null,
      updated_at: row.updated_at,
      is_group: isGroupMetadata(metadata),
    }];
  });
}

export function listChatSummaries(userId: string, characterId: string): ChatSummary[] {
  const db = getDb();
  const rows = db.query(`
    SELECT
      c.id,
      c.name,
      c.created_at,
      c.updated_at,
      (SELECT COUNT(*) FROM messages WHERE chat_id = c.id) as message_count,
      json_extract(${safeChatMetadata}, '$.multiplayer') as multiplayer,
      (SELECT substr(content, 1, 280) FROM messages
         WHERE chat_id = c.id
         ORDER BY index_in_chat DESC LIMIT 1) as last_message_preview
    FROM chats c
    WHERE c.user_id = ? AND c.character_id = ?
      AND COALESCE(json_extract(${safeChatMetadata}, '$.group'), 0) != 1
    ORDER BY c.updated_at DESC
  `).all(userId, characterId) as any[];

  return rows.map((row: any) => ({
    id: row.id,
    name: row.name || '',
    message_count: row.message_count || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_message_preview: row.last_message_preview || '',
    multiplayer: !!row.multiplayer,
  }));
}

/**
 * Delete every non-group chat for a character in one call. Loops the
 * individual `deleteChat()` per chat (rather than a single bulk SQL DELETE) so
 * each chat still runs its full cleanup — audio attachments, LanceDB chunk
 * embeddings, memory-cortex caches/ingestion, generation pools, debounced
 * vectorizations, and the CHAT_DELETED event. Chat counts per character are
 * small, so N small deletes is a fine trade-off. Group chats are excluded,
 * matching `listChatSummaries`; they are managed separately. Returns the
 * number of chats actually deleted.
 */
export function deleteAllChatsForCharacter(userId: string, characterId: string): number {
  const rows = getDb().query(`
    SELECT c.id FROM chats c
    WHERE c.user_id = ? AND c.character_id = ?
      AND COALESCE(json_extract(${safeChatMetadata}, '$.group'), 0) != 1
  `).all(userId, characterId) as { id: string }[];

  let deleted = 0;
  for (const row of rows) {
    if (deleteChat(userId, row.id)) deleted++;
  }
  return deleted;
}

export function listGroupChatSummaries(userId: string, characterIds?: string[]): ChatSummary[] {
  const db = getDb();
  const normalizedIds = Array.isArray(characterIds)
    ? Array.from(new Set(characterIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)))
    : [];

  const selectClause = `
    SELECT
      c.id,
      c.name,
      c.created_at,
      c.updated_at,
      (SELECT COUNT(*) FROM messages WHERE chat_id = c.id) as message_count,
      json_extract(${safeChatMetadata}, '$.multiplayer') as multiplayer,
      (SELECT substr(content, 1, 280) FROM messages
         WHERE chat_id = c.id
         ORDER BY index_in_chat DESC LIMIT 1) as last_message_preview
    FROM chats c
  `;

  const rows = normalizedIds.length > 0
    ? db.query(`
        ${selectClause}
        WHERE c.user_id = ?
          AND json_extract(${safeChatMetadata}, '$.group') = 1
          AND ${groupMembershipPredicate(normalizedIds.length)}
        ORDER BY c.updated_at DESC
      `).all(userId, normalizedIds.length, ...normalizedIds) as any[]
    : db.query(`
        ${selectClause}
        WHERE c.user_id = ?
          AND json_extract(${safeChatMetadata}, '$.group') = 1
        ORDER BY c.updated_at DESC
      `).all(userId) as any[];

  return rows.map((row: any) => ({
    id: row.id,
    name: row.name || '',
    message_count: row.message_count || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_message_preview: row.last_message_preview || '',
    multiplayer: !!row.multiplayer,
  }));
}

// Prepared statement for hot-path chat fetch. We re-bind whenever the DB
// generation token changes (e.g. test teardown or migration reopens the
// database) — a statement bound to a closed Database silently fails.
let _stmtChatById: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtChatByIdGen = -1;

export async function getChatAsync(userId: string, id: string, options?: DatabaseExecutionOptions): Promise<Chat | null> {
  const row = await executeDatabaseOperation<any>({ kind: "read", statement: { sql: "SELECT * FROM chats WHERE id = ? AND user_id = ?", bindings: [id, userId], mode: "get" } }, options);
  return row ? rowToChat(row) : null;
}

export function getChat(userId: string, id: string): Chat | null {
  const gen = require("../db/connection").getDbGeneration() as number;
  if (!_stmtChatById || _stmtChatByIdGen !== gen) {
    _stmtChatById = getDb().query("SELECT * FROM chats WHERE id = ? AND user_id = ?");
    _stmtChatByIdGen = gen;
  }
  const row = _stmtChatById.get(id, userId) as any;
  if (!row) return null;
  return rowToChat(row);
}

export function createChat(userId: string, input: CreateChatInput): Chat {
  const id = uuidv4();
  const now = Math.floor(Date.now() / 1000);
  const requestedGreetingIndex = input.greeting_index
    ?? input.metadata?.activeGreetingIndex;
  const greetingIndex =
    Number.isInteger(requestedGreetingIndex) && requestedGreetingIndex >= 0
      ? requestedGreetingIndex
      : 0;
  const metadata = input.character_id
    ? { ...(input.metadata || {}), activeGreetingIndex: greetingIndex }
    : (input.metadata || {});

  // Auto-name with character name
  let chatName = input.name || "";
  if (!chatName && input.character_id) {
    const character = getCharacter(userId, input.character_id);
    if (character) chatName = getEffectiveCharacterName(character);
  }

  getDb()
    .query("INSERT INTO chats (id, user_id, character_id, name, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, userId, input.character_id ?? null, chatName, JSON.stringify(metadata), now, now);

  // Insert the character's greeting as the opening message
  const character = input.character_id ? getCharacter(userId, input.character_id) : null;
  if (character) {
    let greeting = character.first_mes;
    if (greetingIndex >= 1 && character.alternate_greetings?.length) {
      const altIdx = greetingIndex - 1;
      if (altIdx < character.alternate_greetings.length) {
        greeting = character.alternate_greetings[altIdx];
      }
    }
    if (greeting) {
      createMessage(id, {
        is_user: false,
        name: getEffectiveCharacterName(character),
        content: greeting,
        extra: {
          greeting: true,
          greeting_character_id: character.id,
          greeting_index: greetingIndex,
        },
      }, userId);
    }
  }

  const created = getChat(userId, id)!;
  let result = created;
  if (character && findAvatarForGreetingBinding(character, greetingIndex)) {
    result = applyChatAppearance(userId, id, {
      type: "greeting",
      greeting_index: greetingIndex,
      ...(metadata.group === true ? { character_id: character.id } : {}),
    })?.chat || created;
  }
  eventBus.emit(EventType.CHAT_CREATED, { id, chat: result }, userId);
  return result;
}

export function createGroupChat(userId: string, input: CreateGroupChatInput): Chat {
  const greetingCharId = input.greeting_character_id || input.character_ids[0];
  const metadata = { group: true, character_ids: input.character_ids };

  const chat = createChat(userId, {
    character_id: greetingCharId,
    name: input.name || "",
    metadata,
    greeting_index: input.greeting_index,
  });

  return chat;
}

export function convertSoloChatToGroup(userId: string, chatId: string): Chat | null {
  const source = getChat(userId, chatId);
  if (!source) return null;
  if (source.metadata?.group) throw new Error("Chat is already a group chat");
  if (!source.character_id) throw new Error("Temporary chats cannot be converted to group chats");

  // Conversion copies the conversation into a new, independently managed
  // group chat. A solo fork's lineage markers describe its relationship to
  // another solo chat; carrying them into the group makes the new group show
  // up in that solo branch tree and lets lineage-based consumers treat it as
  // another solo-character branch instead of a distinct group.
  const {
    branched_from: _branchedFrom,
    branch_at_message: _branchAtMessage,
    ...sourceMetadata
  } = source.metadata || {};

  const converted = createChatRaw(userId, {
    character_id: source.character_id,
    name: source.name,
    metadata: {
      ...sourceMetadata,
      group: true,
      character_ids: [source.character_id],
    },
  });

  const messages = getMessages(userId, chatId).map((message) => ({
    is_user: message.is_user,
    name: message.name,
    content: message.content,
    send_date: message.send_date,
    swipes: message.swipes,
    swipe_dates: message.swipe_dates,
    swipe_id: message.swipe_id,
    extra: message.extra,
  }));

  bulkInsertMessages(converted.id, messages, userId);

  const now = Math.floor(Date.now() / 1000);
  getDb().query("UPDATE chats SET updated_at = ? WHERE id = ? AND user_id = ?").run(now, converted.id, userId);

  const result = getChat(userId, converted.id)!;
  eventBus.emit(EventType.CHAT_CREATED, { id: result.id, chat: result }, userId);
  return result;
}

export function deleteChat(userId: string, id: string): boolean {
  // Snapshot attachments before the cascade DELETE wipes the messages rows —
  // we lose access to extras the moment the rows are gone.
  const attachments: any[] = [];
  try {
    const messageRows = getDb()
      .query("SELECT extra FROM messages WHERE chat_id = ?")
      .all(id) as any[];
    for (const row of messageRows) {
      attachments.push(...collectMessageAttachments(row));
    }
  } catch (err) {
    console.warn(`[chats] Failed to scan messages for attachment cleanup in chat ${id}:`, err);
  }

  const db = getDb();
  const result = db.transaction(() => {
    const deleted = db.query("DELETE FROM chats WHERE id = ? AND user_id = ?").run(id, userId);
    if (deleted.changes > 0) breakdownSvc.deleteBreakdownsForChat(userId, id);
    return deleted;
  })();
  if (result.changes > 0) {
    cleanupMessageAttachments(userId, attachments);
    finishChatDeletion(userId, id);
  }
  return result.changes > 0;
}

function finishChatDeletion(userId: string, id: string): void {
  invalidateChatMemoryCache(id);
  removePoolEntriesForChat(userId, id);

  // Clean up long-term chat memory (LanceDB vectors)
  embeddingsSvc.deleteChatChunkEmbeddings(userId, id).catch(err => {
    console.warn(`[chats] Failed to delete LanceDB chat_chunk vectors for chat ${id}:`, err);
  });

  try {
    memoryCortex.invalidateCortexCache(id);
    memoryCortex.invalidateLinkedCortexCache(id);
    memoryCortex.clearIngestionState(id);
  } catch { /* ignore if not loaded */ }

  // Drop any debounced vectorization timers tied to this chat — without
  // this the gc.dirtyChunks Map would hold timers for a chat that no longer
  // exists until they fire and quietly fail.
  try {
    const { clearDebouncedVectorizationsForChat } = require("./memory-cortex/gc") as
      typeof import("./memory-cortex/gc");
    clearDebouncedVectorizationsForChat(id);
  } catch { /* memory-cortex disabled or not loaded */ }
  eventBus.emit(EventType.CHAT_DELETED, { id }, userId);
}

/** Snapshot dependent rows and delete atomically, then perform external cleanup. */
export async function deleteChatAsync(userId: string, id: string): Promise<boolean> {
  const [messages, , result] = await executeDatabaseOperation<[any[], unknown, { changes: number }]>({
    kind: "transaction", statements: [
      { sql: "SELECT extra FROM messages WHERE chat_id = ? AND EXISTS (SELECT 1 FROM chats WHERE id = ? AND user_id = ?)", bindings: [id, id, userId], mode: "all" },
      { sql: "DELETE FROM message_breakdowns WHERE chat_id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM chats WHERE id = ? AND user_id = ?)", bindings: [id, userId, id, userId] },
      { sql: "DELETE FROM chats WHERE id = ? AND user_id = ?", bindings: [id, userId] },
    ],
  });
  if (result.changes > 0) {
    const attachments = messages.flatMap((row) => collectMessageAttachments(row));
    await cleanupMessageAttachmentsAsync(userId, attachments);
    finishChatDeletion(userId, id);
  }
  return result.changes > 0;
}

export async function deleteChatsAsync(userId: string, ids: string[]): Promise<string[]> {
  const deleted: string[] = [];
  for (const id of new Set(ids)) {
    if (await deleteChatAsync(userId, id)) deleted.push(id);
  }
  return deleted;
}

export async function deleteTemporaryChatsAsync(userId: string): Promise<number> {
  const rows = await executeDatabaseOperation<Array<{ id: string; metadata: string }>>({
    kind: "read", statement: { sql: "SELECT id, metadata FROM chats WHERE user_id = ? AND character_id IS NULL", bindings: [userId], mode: "all" },
  });
  const ids = rows.filter((row) => isTemporaryChatMetadata(parseMetadataObject(row.metadata))).map((row) => row.id);
  return (await deleteChatsAsync(userId, ids)).length;
}

/**
 * Delete an explicit set of chats while preserving the full per-chat cleanup
 * performed by deleteChat. Duplicate, missing, and cross-user IDs are ignored.
 */
export function deleteChats(userId: string, ids: string[]): string[] {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const ownedRows = getDb()
    .query(`SELECT id FROM chats WHERE user_id = ? AND id IN (${placeholders})`)
    .all(userId, ...uniqueIds) as Array<{ id: string }>;
  const ownedIds = new Set(ownedRows.map((row) => row.id));

  const deletedIds: string[] = [];
  for (const id of uniqueIds) {
    if (!ownedIds.has(id)) continue;
    if (deleteChat(userId, id)) deletedIds.push(id);
  }
  return deletedIds;
}

/**
 * Delete every temporary (character-less, metadata.temporary) chat the user
 * owns. Called when the user returns to the landing page — temp chats are
 * disposable by contract. Goes through deleteChat so audio/embedding/cortex
 * cleanup runs for each.
 */
export function deleteTemporaryChats(userId: string): number {
  const rows = getDb()
    .query("SELECT id, metadata FROM chats WHERE user_id = ? AND character_id IS NULL")
    .all(userId) as Array<{ id: string; metadata: string }>;

  let deleted = 0;
  for (const row of rows) {
    if (!isTemporaryChatMetadata(parseMetadataObject(row.metadata))) continue;
    if (deleteChat(userId, row.id)) deleted++;
  }
  return deleted;
}

function diffChatChangedFields(prev: Chat, next: Chat): string[] {
  const changed: string[] = [];

  if (prev.name !== next.name) changed.push("name");
  if (prev.character_id !== next.character_id) changed.push("character_id");

  const prevMeta = (prev.metadata ?? {}) as Record<string, unknown>;
  const nextMeta = (next.metadata ?? {}) as Record<string, unknown>;
  const allKeys = new Set([...Object.keys(prevMeta), ...Object.keys(nextMeta)]);
  for (const key of allKeys) {
    const a = prevMeta[key];
    const b = nextMeta[key];
    if (a === b) continue;
    if (!(key in prevMeta) || !(key in nextMeta)) {
      changed.push(`metadata.${key}`);
      if (key === "macro_variables" || key === "chat_variables") {
        diffVarBagInto(changed, a, b, `metadata.${key}`);
      }
      continue;
    }
    if (typeof a !== "object" && typeof b !== "object") {
      changed.push(`metadata.${key}`);
      continue;
    }
    let aStr: string;
    let bStr: string;
    try { aStr = JSON.stringify(a); } catch { aStr = String(a); }
    try { bStr = JSON.stringify(b); } catch { bStr = String(b); }
    if (aStr !== bStr) {
      changed.push(`metadata.${key}`);
      if (key === "macro_variables" || key === "chat_variables") {
        diffVarBagInto(changed, a, b, `metadata.${key}`);
      }
    }
  }

  return changed;
}

function diffVarBagInto(out: string[], prev: unknown, next: unknown, prefix: string): void {
  const a = (prev && typeof prev === "object" ? prev : {}) as Record<string, unknown>;
  const b = (next && typeof next === "object" ? next : {}) as Record<string, unknown>;

  if (prefix === "metadata.macro_variables") {
    for (const scope of ["local", "global", "chat"] as const) {
      diffLeafBagInto(out, a[scope], b[scope], `${prefix}.${scope}`);
    }
    return;
  }
  diffLeafBagInto(out, a, b, prefix);
}

function diffLeafBagInto(out: string[], prev: unknown, next: unknown, prefix: string): void {
  const a = (prev && typeof prev === "object" ? prev : {}) as Record<string, unknown>;
  const b = (next && typeof next === "object" ? next : {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (a[k] === b[k]) continue;
    if (typeof a[k] === "object" || typeof b[k] === "object") {
      let aStr: string;
      let bStr: string;
      try { aStr = JSON.stringify(a[k]); } catch { aStr = String(a[k]); }
      try { bStr = JSON.stringify(b[k]); } catch { bStr = String(b[k]); }
      if (aStr === bStr) continue;
    }
    out.push(`${prefix}.${k}`);
  }
}

export function prepareNativeSwipeVariables(userId: string, chatId: string, messageId: string, swipeId: number,
  seed?: import("../utils/variable-checkpoint").VariableStateSeed, stateId?: string, preserveBefore = false): string | undefined {
  const before = getChat(userId, chatId);
  if (!before) return;
  const id = prepareNativeSwipeVariablesWithDb(getDb(), userId, chatId, messageId, swipeId, seed, stateId, preserveBefore);
  const after = getChat(userId, chatId)!;
  if (!isDeepStrictEqual(before.metadata, after.metadata)) finishChatUpdate(userId, chatId, { before, after, changed: true });
  return id;
}

export function setSwipeVariables(userId: string, chatId: string, messageId: string, input: SetSwipeVariablesInput): boolean {
  const before = getChat(userId, chatId);
  if (!before) throw new Error("Chat not found");
  if (!setSwipeVariablesWithDb(getDb(), userId, chatId, messageId, input)) return false;
  const after = getChat(userId, chatId)!;
  finishChatUpdate(userId, chatId, { before, after, changed: true });
  eventBus.emit(EventType.MESSAGE_EDITED, { chatId, message: getMessage(userId, messageId)! }, userId);
  return true;
}

export function reconcileSwipeVariables(userId: string, chatId: string, options?: ReconcileVariableOptions): void {
  const chat = getChat(userId, chatId);
  if (!chat) return;
  const change = reconcileSwipeVariablesWithDb(getDb(), userId, chatId, options);
  if (change) finishChatUpdate(userId, chatId, { before: { ...chat, metadata: change.before }, after: { ...chat, metadata: change.after }, changed: true });
}

export interface GeneratedSwipeCommit {
  stateId: string;
  expectedContent: string;
  expectedReasoning: string;
  expectedContext: unknown;
  rendered: MessageLiteralContent;
  fields: Record<string, unknown>;
  variables?: VariableValues;
  presetContext?: unknown;
}

/** Final text, response variables and provenance commit together after asynchronous processing. */
export function commitGeneratedSwipe(userId: string, chatId: string, messageId: string, input: GeneratedSwipeCommit): boolean {
  let metadataChange: ChatUpdateResult | null | undefined;
  let selectedContentChanged = false;
  const committed = getDb().transaction(() => {
    let message = getMessage(userId, messageId);
    if (message?.chat_id !== chatId) return false;
    const index = message.extra.variableStateBySwipe?.findIndex((state: any) => state?.id === input.stateId) ?? -1;
    if (index < 0 || index >= message.swipes.length || message.swipes[index] !== input.expectedContent ||
        (message.extra.reasoningBySwipe?.[index] ?? "") !== input.expectedReasoning ||
        !isDeepStrictEqual(message.extra.spindle_metadata?.preset_contexts?.[index], input.expectedContext)) return false;
    if (input.variables) {
      metadataChange = mutateChatWithDb(getDb(), { action: "merge", userId, id: chatId, partial: {},
        variableSource: { messageId, stateId: input.stateId, values: input.variables, replaceScopes: ["global", "chat"] } });
      message = getMessage(userId, messageId)!;
    }
    const swipes = [...message.swipes]; swipes[index] = input.rendered.content;
    let extra = withMessageLiteralExtra(message.extra, input.rendered);
    if (input.presetContext !== undefined) {
      const contexts = [...(extra.spindle_metadata?.preset_contexts ?? [])]; contexts[index] = input.presetContext;
      extra = { ...extra, spindle_metadata: { ...extra.spindle_metadata, preset_contexts: contexts } };
    }
    const scoped = { ...extra };
    for (const key of SWIPE_SCOPED_EXTRA_KEYS) delete scoped[key];
    const normalized = normalizeStoredMessageExtra({ ...scoped, ...input.fields }, swipes.length, index);
    selectedContentChanged = message.content !== swipes[message.swipe_id];
    getDb().query(`UPDATE messages SET swipes = ?, content = ?, extra = ?${messagesHaveRevisionColumn() ? ", revision = revision + 1" : ""} WHERE id = ? AND chat_id = ?`)
      .run(JSON.stringify(swipes), swipes[message.swipe_id]!, JSON.stringify(normalized), messageId, chatId);
    return true;
  }).immediate();
  if (!committed) return false;
  if (metadataChange) finishChatUpdate(userId, chatId, metadataChange);
  eventBus.emit(EventType.MESSAGE_EDITED, { chatId, message: getMessage(userId, messageId)! }, userId);
  if (selectedContentChanged) scheduleMemoryRebuildForActiveMessageChange(userId, chatId, messageId, "generation completion");
  return true;
}

export function compareAndSetChatMetadata(userId: string, id: string, input: ConditionalChatMetadataInput): Chat | null {
  return finishChatUpdate(userId, id, mutateChatWithDb(getDb(), { action: "compare-metadata", userId, id, input }));
}

export function updateChat(
  userId: string,
  id: string,
  input: UpdateChatInput,
  opts: { touchUpdatedAt?: boolean } = {},
): Chat | null {
  return finishChatUpdate(userId, id, mutateChatWithDb(getDb(), { action: "update", userId, id, input, ...opts }));
}

/**
 * Atomically merge a partial metadata object into a chat's existing metadata.
 *
 * Background writers (post-generation expression detection, council result
 * caching, deferred WI/chat-var persistence, etc.) used to read `chat.metadata`
 * at the start of an operation and write it back later as a full replace via
 * `updateChat({ metadata })`. Any user-driven metadata changes that landed
 * mid-operation (alternate field selections, world book attachments, author's
 * notes) were silently clobbered.
 *
 * This helper re-reads the current chat row inside the same call so the merge
 * always sees the latest metadata. Callers only need to specify the keys they
 * actually want to change.
 *
 * Pass `undefined` for a key to delete it from metadata.
 */
export function mergeChatMetadata(
  userId: string,
  id: string,
  partial: Record<string, any>,
  opts: { touchUpdatedAt?: boolean } = {},
): Chat | null {
  return finishChatUpdate(userId, id, mutateChatWithDb(getDb(), { action: "merge", userId, id, partial, ...opts }));
}

// ---- Group chat muting ----

export function getGroupMutedIds(chat: Chat): string[] {
  if (!chat.metadata?.group) return [];
  return Array.isArray(chat.metadata.muted_character_ids)
    ? chat.metadata.muted_character_ids
    : [];
}

export function setGroupMute(userId: string, chatId: string, characterId: string, muted: boolean): Chat | null {
  const chat = getChat(userId, chatId);
  if (!chat || !chat.metadata?.group) return null;

  const characterIds: string[] = chat.metadata.character_ids || [];
  if (!characterIds.includes(characterId)) return null;

  const currentMuted: string[] = getGroupMutedIds(chat);
  let newMuted: string[];
  if (muted) {
    newMuted = currentMuted.includes(characterId) ? currentMuted : [...currentMuted, characterId];
  } else {
    newMuted = currentMuted.filter((id) => id !== characterId);
  }

  const newMetadata = { ...chat.metadata, muted_character_ids: newMuted };
  return updateChat(userId, chatId, { metadata: newMetadata });
}

export function setGroupMemberAlternateFields(
  userId: string,
  chatId: string,
  characterId: string,
  selections: Record<string, unknown>,
): Chat | null {
  const chat = getChat(userId, chatId);
  if (!chat || !chat.metadata?.group) return null;

  const characterIds: string[] = chat.metadata.character_ids || [];
  if (!characterIds.includes(characterId)) return null;

  const character = getCharacter(userId, characterId);
  if (!character) return null;

  const normalized: Record<string, string> = {};
  for (const [field, rawVariantId] of Object.entries(selections)) {
    if (!ALTERNATE_FIELD_NAMES.has(field)) return null;
    if (rawVariantId === null || rawVariantId === undefined || rawVariantId === "") continue;
    if (typeof rawVariantId !== "string") return null;
    if (!hasAlternateVariant(character, field, rawVariantId)) return null;
    normalized[field] = rawVariantId;
  }

  const currentByCharacter = isPlainObject(chat.metadata.group_alternate_field_selections)
    ? { ...chat.metadata.group_alternate_field_selections }
    : {};

  if (Object.keys(normalized).length > 0) {
    currentByCharacter[characterId] = normalized;
  } else {
    delete currentByCharacter[characterId];
  }

  const nextMetadata = { ...chat.metadata };
  if (Object.keys(currentByCharacter).length > 0) {
    nextMetadata.group_alternate_field_selections = currentByCharacter;
  } else {
    delete nextMetadata.group_alternate_field_selections;
  }

  return updateChat(userId, chatId, { metadata: nextMetadata });
}

export interface ChatAppearanceResult {
  chat: Chat;
  greeting_message?: Message;
}

function setCharacterMetadataValue(
  metadata: Record<string, any>,
  group: boolean,
  characterId: string,
  soloKey: string,
  groupKey: string,
  value: unknown,
): void {
  if (!group) {
    if (value === undefined || value === null) delete metadata[soloKey];
    else metadata[soloKey] = value;
    return;
  }

  const current = isPlainObject(metadata[groupKey]) ? { ...metadata[groupKey] } : {};
  if (value === undefined || value === null) delete current[characterId];
  else current[characterId] = value;
  if (Object.keys(current).length > 0) metadata[groupKey] = current;
  else delete metadata[groupKey];
}

function getCharacterSelections(
  metadata: Record<string, any>,
  group: boolean,
  characterId: string,
): Record<string, string> {
  if (!group) {
    return isPlainObject(metadata.alternate_field_selections)
      ? { ...metadata.alternate_field_selections } as Record<string, string>
      : {};
  }
  const byCharacter = isPlainObject(metadata.group_alternate_field_selections)
    ? metadata.group_alternate_field_selections
    : {};
  return isPlainObject(byCharacter[characterId])
    ? { ...byCharacter[characterId] } as Record<string, string>
    : {};
}

function setCharacterSelections(
  metadata: Record<string, any>,
  group: boolean,
  characterId: string,
  selections: Record<string, string>,
): void {
  setCharacterMetadataValue(
    metadata,
    group,
    characterId,
    "alternate_field_selections",
    "group_alternate_field_selections",
    Object.keys(selections).length > 0 ? selections : null,
  );
}

function applyAvatarEntryToMetadata(
  character: Character,
  metadata: Record<string, any>,
  group: boolean,
  characterId: string,
  avatarEntryId: string,
): boolean {
  const imageId = resolveAvatarImageId(character, avatarEntryId);
  if (imageId === undefined) return false;

  setCharacterMetadataValue(
    metadata,
    group,
    characterId,
    "active_avatar_id",
    "group_active_avatar_ids",
    avatarEntryId === AVATAR_BINDING_PRIMARY ? null : imageId,
  );
  setCharacterMetadataValue(
    metadata,
    group,
    characterId,
    "active_avatar_entry_id",
    "group_active_avatar_entry_ids",
    avatarEntryId,
  );

  const binding = getAvatarBindings(character)[avatarEntryId];
  if (!binding) return true;

  const selections = getCharacterSelections(metadata, group, characterId);
  for (const field of AVATAR_BINDING_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(binding, field)) continue;
    const variantId = binding[field];
    if (variantId === null) {
      delete selections[field];
    } else if (typeof variantId === "string" && hasAlternateVariant(character, field, variantId)) {
      selections[field] = variantId;
    }
  }
  setCharacterSelections(metadata, group, characterId, selections);

  if (Object.prototype.hasOwnProperty.call(binding, "greeting_index")) {
    const index = binding.greeting_index === null ? 0 : binding.greeting_index;
    if (!Number.isInteger(index) || index! < 0 || index! > character.alternate_greetings.length) return false;
    setCharacterMetadataValue(
      metadata,
      group,
      characterId,
      "activeGreetingIndex",
      "group_active_greeting_indices",
      index,
    );
  }
  return true;
}

function updateAppearanceGreetingMessage(
  userId: string,
  chatId: string,
  character: Character,
  greetingIndex: number,
  group: boolean,
): Message | undefined {
  const greeting = greetingIndex === 0
    ? character.first_mes
    : character.alternate_greetings[greetingIndex - 1];
  if (typeof greeting !== "string") return undefined;

  const message = getMessages(userId, chatId).find((candidate) =>
    candidate.extra?.greeting === true
    && (candidate.extra?.greeting_character_id === character.id
      || (!group && !candidate.extra?.greeting_character_id)),
  );
  if (!message) return undefined;
  return updateMessage(userId, message.id, {
    content: greeting,
    extra: { ...message.extra, greeting_index: greetingIndex },
  }) || undefined;
}

/**
 * Apply one appearance action using the latest chat row. Avatar bindings are
 * resolved server-side so all metadata keys change in one CHAT_CHANGED event.
 */
export function applyChatAppearance(
  userId: string,
  chatId: string,
  action: ChatAppearanceAction,
): ChatAppearanceResult | null {
  const chat = getChat(userId, chatId);
  if (!chat) return null;
  const group = chat.metadata?.group === true;
  const characterId = action.character_id || chat.character_id;
  if (!characterId) return null;
  if (group && !getGroupMemberIds(chat.metadata).includes(characterId)) return null;
  if (!group && characterId !== chat.character_id) return null;

  const character = getCharacter(userId, characterId);
  if (!character) return null;
  const metadata: Record<string, any> = { ...(chat.metadata || {}) };
  let greetingChanged = false;

  if (action.type === "avatar") {
    if (!applyAvatarEntryToMetadata(character, metadata, group, characterId, action.avatar_entry_id)) return null;
    greetingChanged = Object.prototype.hasOwnProperty.call(
      getAvatarBindings(character)[action.avatar_entry_id] || {},
      "greeting_index",
    );
  } else if (action.type === "field") {
    if (!AVATAR_BINDING_FIELDS.includes(action.field as AvatarBindingField)) return null;
    if (action.variant_id !== null && !hasAlternateVariant(character, action.field, action.variant_id)) return null;
    const selections = getCharacterSelections(metadata, group, characterId);
    if (action.variant_id === null) delete selections[action.field];
    else selections[action.field] = action.variant_id;
    setCharacterSelections(metadata, group, characterId, selections);

    const avatarEntryId = findAvatarForFieldBinding(character, action.field, action.variant_id);
    if (avatarEntryId) {
      if (!applyAvatarEntryToMetadata(character, metadata, group, characterId, avatarEntryId)) return null;
      greetingChanged = Object.prototype.hasOwnProperty.call(
        getAvatarBindings(character)[avatarEntryId] || {},
        "greeting_index",
      );
    }
  } else {
    if (!Number.isInteger(action.greeting_index)
      || action.greeting_index < 0
      || action.greeting_index > character.alternate_greetings.length) return null;
    setCharacterMetadataValue(
      metadata,
      group,
      characterId,
      "activeGreetingIndex",
      "group_active_greeting_indices",
      action.greeting_index,
    );
    const avatarEntryId = findAvatarForGreetingBinding(character, action.greeting_index);
    if (avatarEntryId && !applyAvatarEntryToMetadata(character, metadata, group, characterId, avatarEntryId)) return null;
    greetingChanged = true;
  }

  const updated = updateChat(userId, chatId, { metadata });
  if (!updated) return null;

  const greetingIndex = group
    ? (updated.metadata.group_active_greeting_indices?.[characterId] as number | undefined)
    : (updated.metadata.activeGreetingIndex as number | undefined);
  const greetingMessage = greetingChanged && Number.isInteger(greetingIndex)
    ? updateAppearanceGreetingMessage(userId, chatId, character, greetingIndex!, group)
    : undefined;
  return { chat: updated, ...(greetingMessage ? { greeting_message: greetingMessage } : {}) };
}

// ---- Group chat member management ----

export function addGroupMember(
  userId: string,
  chatId: string,
  characterId: string,
  options?: { skip_greeting?: boolean; greeting_index?: number }
): Chat | null {
  const chat = getChat(userId, chatId);
  if (!chat || !chat.metadata?.group) return null;

  const characterIds: string[] = chat.metadata.character_ids || [];
  if (characterIds.includes(characterId)) return null;

  const character = getCharacter(userId, characterId);
  if (!character) return null;

  const newMetadata = { ...chat.metadata, character_ids: [...characterIds, characterId] };
  const updated = updateChat(userId, chatId, { metadata: newMetadata });

  if (updated && !options?.skip_greeting) {
    let greeting = character.first_mes;
    if (options?.greeting_index !== undefined && options.greeting_index >= 1 && character.alternate_greetings?.length) {
      const altIdx = options.greeting_index - 1;
      if (altIdx < character.alternate_greetings.length) {
        greeting = character.alternate_greetings[altIdx];
      }
    }
    if (greeting) {
      createMessage(chatId, {
        is_user: false,
        name: getEffectiveCharacterName(character),
        content: greeting,
        extra: {
          greeting: true,
          greeting_character_id: character.id,
          greeting_index: options?.greeting_index ?? 0,
        },
      }, userId);
    }
    const greetingIndex = options?.greeting_index ?? 0;
    if (findAvatarForGreetingBinding(character, greetingIndex)) {
      return applyChatAppearance(userId, chatId, {
        type: "greeting",
        greeting_index: greetingIndex,
        character_id: character.id,
      })?.chat || updated;
    }
  }

  return updated;
}

export function removeGroupMember(userId: string, chatId: string, characterId: string): Chat | null {
  return finishChatUpdate(userId, chatId, mutateChatWithDb(getDb(), { action: "remove-group-member", userId, id: chatId, characterId }));
}

export function reattributeUserMessages(userId: string, chatId: string, personaId: string, personaName: string): number | null {
  const chat = getChat(userId, chatId);
  if (!chat) return null;

  const db = getDb();
  const rows = db
    .query("SELECT id, extra FROM messages WHERE chat_id = ? AND is_user = 1")
    .all(chatId) as Array<{ id: string; extra: string }>;

  const update = db.query("UPDATE messages SET name = ?, extra = ? WHERE id = ? AND chat_id = ?");
  // Wrap the per-message updates in a single transaction so a crash partway
  // through can never leave the chat in a half-renamed state.
  db.transaction(() => {
    for (const row of rows) {
      let extra: Record<string, any> = {};
      try {
        extra = row.extra ? JSON.parse(row.extra) : {};
      } catch {
        extra = {};
      }
      extra.persona_id = personaId;
      update.run(personaName, JSON.stringify(extra), row.id, chatId);
    }
  })();

  if (rows.length > 0) {
    eventBus.emit(EventType.CHAT_CHANGED, { chatId, reattributedUserMessages: rows.length }, userId);
  }

  return rows.length;
}

export function bulkReattributeByPersonaName(userId: string, personaMap: Map<string, { id: string; name: string }>): { chats_updated: number; messages_updated: number } {
  const db = getDb();

  // Find all user messages across all user's chats that lack a persona_id
  const rows = db
    .query(
      `SELECT m.id, m.chat_id, m.name, m.extra
       FROM messages m
       JOIN chats c ON m.chat_id = c.id
       WHERE c.user_id = ? AND m.is_user = 1`
    )
    .all(userId) as Array<{ id: string; chat_id: string; name: string; extra: string }>;

  const update = db.query("UPDATE messages SET name = ?, extra = ? WHERE id = ? AND chat_id = ?");
  let messagesUpdated = 0;
  const updatedChatIds = new Set<string>();

  const tx = db.transaction(() => {
    for (const row of rows) {
      let extra: Record<string, any> = {};
      try {
        extra = row.extra ? JSON.parse(row.extra) : {};
      } catch {
        extra = {};
      }

      // Skip if already attributed
      if (extra.persona_id) continue;

      const match = personaMap.get(row.name);
      if (!match) continue;

      extra.persona_id = match.id;
      update.run(match.name, JSON.stringify(extra), row.id, row.chat_id);
      messagesUpdated++;
      updatedChatIds.add(row.chat_id);
    }
  });
  tx();

  return { chats_updated: updatedChatIds.size, messages_updated: messagesUpdated };
}

export function getLastAssistantMessage(userId: string, chatId: string): Message | null {
  const row = getDb()
    .query("SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? AND m.is_user = 0 ORDER BY m.index_in_chat DESC LIMIT 1")
    .get(chatId, userId) as any;
  if (!row) return null;
  return rowToMessage(row);
}

export function getPreviousSameRoleContent(
  userId: string,
  chatId: string,
  isUser: boolean,
  beforeMessageId?: string,
): string | undefined {
  const boundary = beforeMessageId
    ? getDb()
        .query("SELECT m.index_in_chat FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.id = ? AND m.chat_id = ? AND c.user_id = ?")
        .get(beforeMessageId, chatId, userId) as { index_in_chat?: number } | null
    : null;
  const beforeIndex = typeof boundary?.index_in_chat === "number"
    ? boundary.index_in_chat
    : Number.MAX_SAFE_INTEGER;
  const prior = getDb()
    .query("SELECT m.content FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? AND m.is_user = ? AND m.index_in_chat < ? ORDER BY m.index_in_chat DESC LIMIT 1")
    .get(chatId, userId, isUser ? 1 : 0, beforeIndex) as { content?: string } | null;
  if (typeof prior?.content === "string") return prior.content;
  const greeting = getDb()
    .query("SELECT m.content FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat ASC LIMIT 1")
    .get(chatId, userId) as { content?: string } | null;
  return typeof greeting?.content === "string" ? greeting.content : undefined;
}

export function getLastMessage(userId: string, chatId: string): Message | null {
  const row = getDb()
    .query("SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat DESC LIMIT 1")
    .get(chatId, userId) as any;
  if (!row) return null;
  return rowToMessage(row);
}

// --- Message CRUD ---

// Prepared statements for hot-path message queries
let _stmtMsgAll: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtMsgCount: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtMsgTail: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtMsgById: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtMsgRolesBefore: ReturnType<ReturnType<typeof getDb>["query"]> | null = null;
let _stmtMsgGen = -1;

function getMsgStmts() {
  const gen = require("../db/connection").getDbGeneration() as number;
  const db = getDb();
  if (_stmtMsgGen !== gen) {
    _stmtMsgAll = null;
    _stmtMsgCount = null;
    _stmtMsgTail = null;
    _stmtMsgById = null;
    _stmtMsgRolesBefore = null;
    _stmtMsgGen = gen;
  }
  if (!_stmtMsgAll) _stmtMsgAll = db.query("SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat ASC");
  if (!_stmtMsgCount) _stmtMsgCount = db.query("SELECT COUNT(*) as count FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ?");
  if (!_stmtMsgTail) _stmtMsgTail = db.query("SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat DESC, m.id DESC LIMIT ?");
  if (!_stmtMsgById) _stmtMsgById = db.query("SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.id = ? AND c.user_id = ?");
  if (!_stmtMsgRolesBefore) _stmtMsgRolesBefore = db.query("SELECT m.id, m.index_in_chat, m.is_user, m.extra FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? AND m.index_in_chat < ? ORDER BY m.index_in_chat DESC LIMIT ?");
  return { all: _stmtMsgAll, count: _stmtMsgCount, tail: _stmtMsgTail, byId: _stmtMsgById, rolesBefore: _stmtMsgRolesBefore };
}

let _msgRevisionCol: boolean | null = null;
let _msgRevisionGen = -1;

export function messagesHaveRevisionColumn(): boolean {
  const gen = require("../db/connection").getDbGeneration() as number;
  if (_msgRevisionCol !== null && _msgRevisionGen === gen) return _msgRevisionCol;
  const columns = getDb().query("PRAGMA table_info('messages')").all() as Array<{ name: string }>;
  _msgRevisionCol = columns.some((column) => column.name === "revision");
  _msgRevisionGen = gen;
  return _msgRevisionCol;
}

export function getMessages(userId: string, chatId: string, opts?: { light?: boolean }): Message[] {
  const rows = getMsgStmts().all.all(chatId, userId) as any[];
  return rows.map(opts?.light ? rowToMessageLight : rowToMessage);
}

export function getMessageCount(userId: string, chatId: string): number {
  const row = getMsgStmts().count.get(chatId, userId) as { count: number } | null;
  return row?.count ?? 0;
}

/** Fill legacy attachment sizes on a freshly projected history page only.
 * Deferred thumbnail processing updates images, not the saved message JSON. */
export async function withChatImageDimensions<T extends { data: Message[] }>(userId: string, page: T): Promise<T> {
  const missing = new Map<string, MessageAttachment[]>();
  for (const message of page.data) {
    const attachments = message.extra?.attachments;
    if (!Array.isArray(attachments)) continue;
    for (const att of attachments) {
      if (att?.type !== "image" || typeof att.image_id !== "string" || (att.width > 0 && att.height > 0)) continue;
      const group = missing.get(att.image_id);
      if (group) group.push(att);
      else missing.set(att.image_id, [att]);
    }
  }
  if (!missing.size) return page;
  const sizes = await executeDatabaseOperation<Array<{ id: string; width: number; height: number }>>({
    kind: "read", statement: {
      sql: `SELECT id, width, height FROM images WHERE user_id = ?
        AND id IN (SELECT value FROM json_each(?)) AND width > 0 AND height > 0`,
      bindings: [userId, JSON.stringify([...missing.keys()])], mode: "all",
    },
  }, { priority: "interactive" }).catch((err) => {
    // A missing preview hint should never prevent opening the conversation.
    console.warn("[chats] Failed to look up attachment dimensions:", err);
    return [];
  });
  for (const { id, width, height } of sizes) {
    for (const att of missing.get(id) ?? []) Object.assign(att, { width, height });
  }
  return page;
}

/** Only display provenance crosses the database subprocess boundary. Message
 * bodies, other swipe text and unrelated extras are not inputs to this stage. */
export async function getDisplayMessageSourcesByIds(
  userId: string, chatId: string, ids: string[],
): Promise<Map<string, DisplayMessageSource>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const rows = await executeDatabaseOperation<any[]>({ kind: "read", statement: {
    sql: `SELECT m.id, m.chat_id, m.swipe_id,
       CASE WHEN json_valid(m.swipes) THEN
         CASE WHEN json_type(m.swipes) = 'array' THEN json_array_length(m.swipes) ELSE 1 END
         ELSE 1 END AS swipe_count,
       CASE WHEN json_valid(m.extra) THEN json_object(
         'macro_literal_braces', json_extract(m.extra, '$.macro_literal_braces'),
         'spindle_metadata', json_object(
           'preset_contexts', json_extract(m.extra, '$.spindle_metadata.preset_contexts')
         )
       ) ELSE '{}' END AS extra
     FROM messages m JOIN chats c ON m.chat_id = c.id
     WHERE c.user_id = ? AND m.chat_id = ? AND m.id IN (${uniqueIds.map(() => "?").join(",")})`,
    bindings: [userId, chatId, ...uniqueIds], mode: "all",
  } }, { priority: "interactive" });
  return new Map(rows.map((row): [string, DisplayMessageSource] => {
    const extra = JSON.parse(row.extra) as Record<string, unknown>;
    // Preserve the full-message reader's bounds for saved swipe contexts.
    extra.spindle_metadata = normalizeSpindleMessageMetadata(extra.spindle_metadata, row.swipe_count);
    return [row.id, { id: row.id, chat_id: row.chat_id, swipe_id: row.swipe_id, extra }];
  }));
}

/**
 * Return the visible user messages at the end of a chat without hydrating the
 * entire history (including swipe text and per-swipe metadata). Generation
 * uses this on every normal send to remember which queued user turns were
 * consumed by the eventual assistant response.
 */
export function getTrailingVisibleUserMessageIds(userId: string, chatId: string): string[] {
  const pageSize = 128;
  let beforeIndex = Number.MAX_SAFE_INTEGER;
  const ids: string[] = [];

  while (true) {
    const rows = getMsgStmts().rolesBefore.all(
      chatId,
      userId,
      beforeIndex,
      pageSize,
    ) as Array<{ id: string; index_in_chat: number; is_user: number; extra: string | null }>;
    if (rows.length === 0) break;

    for (const row of rows) {
      let hidden = false;
      try {
        const extra = JSON.parse(row.extra || "{}");
        hidden = extra?.hidden === true;
      } catch {
        // Match rowToMessage's malformed-extra fallback: treat it as visible.
      }
      if (hidden) continue;
      if (!row.is_user) {
        ids.reverse();
        return ids;
      }
      ids.push(row.id);
    }

    if (rows.length < pageSize) break;
    beforeIndex = rows[rows.length - 1].index_in_chat;
  }

  ids.reverse();
  return ids;
}

export function listMessages(userId: string, chatId: string, pagination: PaginationParams, opts?: { light?: boolean }): PaginatedResult<Message> {
  return paginatedQuery(
    "SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat ASC",
    "SELECT COUNT(*) as count FROM messages m JOIN chats c ON m.chat_id = c.id WHERE m.chat_id = ? AND c.user_id = ?",
    [chatId, userId],
    pagination,
    opts?.light ? rowToMessageLight : rowToMessage
  );
}

export function listMessagesTail(userId: string, chatId: string, limit: number, opts?: { light?: boolean }): PaginatedResult<Message> {
  const stmts = getMsgStmts();
  const total = getMessageCount(userId, chatId);

  // Fetch the last N messages by scanning the index in reverse, then reverse in memory
  const rows = stmts.tail.all(chatId, userId, limit) as any[];
  rows.reverse();

  const offset = Math.max(0, total - rows.length);
  return {
    data: rows.map(opts?.light ? rowToMessageLight : rowToMessage),
    total,
    limit,
    offset,
  };
}

/** Keyset history paging stays stable when messages after the boundary are added or deleted. */
export async function listMessagesBefore(
  userId: string, chatId: string, before: { index: number; id: string }, limit: number,
  opts?: { light?: boolean },
) {
  const rows = await executeDatabaseOperation<any[]>({
    kind: "read", statement: {
      sql: `SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id
        WHERE m.chat_id = ? AND c.user_id = ? AND m.index_in_chat <= ?
          AND (m.index_in_chat < ? OR m.id < ?)
        ORDER BY m.index_in_chat DESC, m.id DESC LIMIT ?`,
      bindings: [chatId, userId, before.index, before.index, before.id, limit + 1], mode: "all",
    },
  });
  const has_more = rows.length > limit;
  if (has_more) rows.length = limit;
  rows.reverse();
  return { data: rows.map(opts?.light ? rowToMessageLight : rowToMessage), has_more, limit };
}

const CHAT_FIND_MAX_RESULTS = 10_000;

/**
 * Find visible, active-swipe message text without loading the whole chat into
 * the browser. The response includes a stable persisted offset so the
 * virtualized client can page older history up to a selected result.
 */
export function searchMessages(userId: string, chatId: string, query: string): ChatMessageSearchResult {
  const needle = query.toLocaleLowerCase();
  if (!needle) {
    return { data: [], total: 0, message_total: 0, truncated: false };
  }

  const rows = getDb()
    .query(`
      SELECT m.id, m.index_in_chat, ${searchableMessageText} AS text
      FROM messages m
      JOIN chats c ON m.chat_id = c.id
      WHERE m.chat_id = ? AND c.user_id = ?
      ORDER BY m.index_in_chat ASC
    `)
    .iterate(chatId, userId) as Iterable<{ id: string; index_in_chat: number; text: string | null }>;

  const data: ChatMessageSearchResult["data"] = [];
  let total = 0;
  let messageTotal = 0;
  for (const row of rows) {
    const offset = messageTotal++;
    if (!row.text?.toLocaleLowerCase().includes(needle)) continue;
    total++;
    if (data.length < CHAT_FIND_MAX_RESULTS) data.push({ id: row.id, index_in_chat: row.index_in_chat, offset });
  }

  return {
    data,
    total,
    message_total: messageTotal,
    truncated: total > data.length,
  };
}

export function getMessage(userId: string, id: string): Message | null {
  const row = getMsgStmts().byId.get(id, userId) as any;
  if (!row) return null;
  return rowToMessage(row);
}

export interface AssociativeRegexActionUsage {
  script_id: string;
  action_id: string;
  used_at: number;
  /** Distinguish a source block from another block whose display offset overlaps it. */
  source_instance_id?: string;
}

const ASSOCIATIVE_REGEX_STATE_KEY_RE = /^[A-Za-z][A-Za-z0-9_:.-]{0,127}$/;
const MAX_ASSOCIATIVE_REGEX_STATE_VALUE_LENGTH = 10_000;

function hasValidAssociativeRegexStateEffects(
  effects: ReadonlyArray<{ key: string; value: string }> | undefined,
): boolean {
  return !effects || (
    effects.length <= 16 &&
    effects.every((effect) => (
      !!effect && typeof effect.key === "string" &&
      ASSOCIATIVE_REGEX_STATE_KEY_RE.test(effect.key) &&
      typeof effect.value === "string" &&
      effect.value.length <= MAX_ASSOCIATIVE_REGEX_STATE_VALUE_LENGTH
    ))
  );
}

export type ClaimAssociativeRegexActionResult =
  | { status: "claimed"; message: Message; usage: AssociativeRegexActionUsage; forkedChat?: Chat }
  | { status: "used"; message: Message; usage: AssociativeRegexActionUsage }
  | { status: "forbidden" }
  | { status: "not_found" };

export interface AssociativeRegexActionBatchInput {
  messageId: string;
  instanceId: string;
  /** Server-reconstructed identities for the same block after display transforms. */
  instanceAliases?: string[];
  usageInstanceId?: string;
  scriptId: string;
  actionId: string;
  multiSelect: boolean;
  stateEffects?: Array<{ key: string; value: string }>;
}

function regexActionInstances(input: { instanceId: string; instanceAliases?: string[]; usageInstanceId?: string }): string[] {
  return [...new Set([input.instanceId, ...(input.usageInstanceId ? [input.usageInstanceId] : []), ...(input.instanceAliases ?? [])])];
}

function priorRegexActionUsage(
  usage: Record<string, AssociativeRegexActionUsage>,
  input: { instanceId: string; instanceAliases?: string[]; usageInstanceId?: string; actionId: string; multiSelect?: boolean },
  includePartialBlock = true,
): AssociativeRegexActionUsage | undefined {
  for (const instance of regexActionInstances(input)) {
    const belongsToBlock = (prior: AssociativeRegexActionUsage | undefined) => prior && typeof prior === "object" && (
      !input.usageInstanceId || (prior.source_instance_id ? prior.source_instance_id === input.usageInstanceId
        // Pre-upgrade numeric keys came from the server's source coordinates.
        : instance !== input.instanceId || input.instanceAliases?.includes(instance))
    );
    const prior = usage[instance] ?? usage[`${instance}:${input.actionId}`]
      ?? (!input.multiSelect && includePartialBlock ? Object.entries(usage).find(([key, value]) => key.startsWith(`${instance}:`) && belongsToBlock(value))?.[1] : undefined);
    if (belongsToBlock(prior)) return prior;
  }
}

export type ClaimAssociativeRegexActionsResult =
  | { status: "claimed"; messages: Message[]; usages: AssociativeRegexActionUsage[]; chat?: Chat }
  | { status: "used"; messages: Message[]; usage: AssociativeRegexActionUsage }
  | { status: "forbidden"; messages: Message[] }
  | { status: "not_found"; messages: Message[] };

/** Atomically finalize a generation trigger and its provisional selections. */
export function claimAssociativeRegexActions(
  userId: string,
  chatId: string,
  inputs: AssociativeRegexActionBatchInput[],
): ClaimAssociativeRegexActionsResult {
  if (inputs.length === 0) return { status: "claimed", messages: [], usages: [] };
  const db = getDb();
  const outcome = db.transaction(() => {
    const chatBefore = getChat(userId, chatId);
    if (!chatBefore) return { status: "not_found" as const };
    const messages = new Map<string, Message>();
    const usageMaps = new Map<string, Record<string, AssociativeRegexActionUsage>>();
    const seenClaims = new Set<string>();

    for (const input of inputs) {
      if (!hasValidAssociativeRegexStateEffects(input.stateEffects)) return { status: "forbidden" as const };
      const existing = messages.get(input.messageId) ?? getMessage(userId, input.messageId);
      if (!existing || existing.chat_id !== chatId) return { status: "not_found" as const };
      if (input.stateEffects?.length && existing.is_user) return { status: "forbidden" as const };
      messages.set(input.messageId, existing);
      if (!usageMaps.has(input.messageId)) {
        const stored = existing.extra?.associative_regex_action_usage;
        usageMaps.set(input.messageId,
          stored && typeof stored === "object" && !Array.isArray(stored) ? { ...stored } : {},
        );
      }

      const usageByInstance = usageMaps.get(input.messageId)!;
      const instance = input.usageInstanceId ?? input.instanceId;
      const claimKey = input.multiSelect ? `${instance}:${input.actionId}` : instance;
      const uniqueKey = `${input.messageId}:${claimKey}`;
      if (seenClaims.has(uniqueKey)) continue;
      seenClaims.add(uniqueKey);
      const prior = priorRegexActionUsage(usageByInstance, input);
      if (prior && typeof prior === "object") return { status: "used" as const, usage: prior };
    }

    const usages: AssociativeRegexActionUsage[] = [];
    const chatVariables = {
      ...((chatBefore.metadata?.chat_variables as Record<string, string> | undefined) ?? {}),
    };
    let chatStateChanged = false;
    const now = Math.floor(Date.now() / 1000);
    for (const input of inputs) {
      const usageByInstance = usageMaps.get(input.messageId)!;
      if (priorRegexActionUsage(usageByInstance, input, false)) continue;
      const usage: AssociativeRegexActionUsage = {
        script_id: input.scriptId,
        action_id: input.actionId,
        used_at: now,
        ...(input.usageInstanceId ? { source_instance_id: input.usageInstanceId } : {}),
      };
      for (const instance of new Set([input.instanceId, input.usageInstanceId ?? input.instanceId])) {
        usageByInstance[input.multiSelect ? `${instance}:${input.actionId}` : instance] = usage;
      }
      usages.push(usage);
      for (const effect of input.stateEffects ?? []) {
        if (chatVariables[effect.key] === effect.value) continue;
        chatVariables[effect.key] = effect.value;
        chatStateChanged = true;
      }
    }

    for (const [messageId, usageByInstance] of usageMaps) {
      const existing = messages.get(messageId)!;
      const nextExtra = normalizeStoredMessageExtra(
        { ...(existing.extra || {}), associative_regex_action_usage: usageByInstance },
        existing.swipes.length,
        existing.swipe_id,
      );
      db.query("UPDATE messages SET extra = ? WHERE id = ? AND chat_id = ?")
        .run(JSON.stringify(nextExtra), messageId, chatId);
    }
    if (chatStateChanged) {
      const metadata = trackVariableWrite(db, chatId, chatBefore.metadata, { ...(chatBefore.metadata || {}), chat_variables: chatVariables });
      db.query("UPDATE chats SET metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?")
        .run(JSON.stringify(metadata), now, chatId, userId);
    }
    return { status: "claimed" as const, usages, chatBefore, chatStateChanged };
  })();

  const messageIds = [...new Set(inputs.map((input) => input.messageId))];
  const messages = messageIds
    .map((messageId) => getMessage(userId, messageId))
    .filter((message): message is Message => !!message);
  if (outcome.status === "not_found") return { status: "not_found", messages };
  if (outcome.status === "forbidden") return { status: "forbidden", messages };
  if (outcome.status === "used") return { ...outcome, messages };
  for (const message of messages) eventBus.emit(EventType.MESSAGE_EDITED, { chatId, message }, userId);
  const chat = outcome.chatStateChanged ? getChat(userId, chatId) ?? undefined : undefined;
  if (chat) {
    eventBus.emit(EventType.CHAT_CHANGED, {
      chat,
      changedFields: diffChatChangedFields(outcome.chatBefore, chat),
    }, userId);
  }
  return { status: "claimed", usages: outcome.usages, messages, ...(chat ? { chat } : {}) };
}

/**
 * Atomically claim one rendered regex-action block. Usage is stored on the
 * source message so it survives refreshes and is shared by every client.
 */
export function claimAssociativeRegexAction(
  userId: string,
  chatId: string,
  messageId: string,
  input: {
    instanceId: string;
    instanceAliases?: string[];
    usageInstanceId?: string;
    scriptId: string;
    actionId: string;
    multiSelect?: boolean;
    stateEffects?: Array<{ key: string; value: string }>;
    requiresAssistantSource?: boolean;
    fork?: boolean;
  },
): ClaimAssociativeRegexActionResult {
  const db = getDb();
  const outcome = db.transaction(() => {
    if (!hasValidAssociativeRegexStateEffects(input.stateEffects)) return { status: "forbidden" as const };
    const chatBefore = getChat(userId, chatId);
    if (!chatBefore) return { status: "not_found" as const };
    const existing = getMessage(userId, messageId);
    if (!existing || existing.chat_id !== chatId) return { status: "not_found" as const };
    if ((input.requiresAssistantSource || input.stateEffects?.length || input.fork) && existing.is_user) {
      return { status: "forbidden" as const };
    }

    const stored = existing.extra?.associative_regex_action_usage;
    const usageByInstance: Record<string, AssociativeRegexActionUsage> =
      stored && typeof stored === "object" && !Array.isArray(stored)
        ? { ...stored }
        : {};
    const prior = priorRegexActionUsage(usageByInstance, input);
    if (prior && typeof prior === "object") {
      return { status: "used" as const, usage: prior };
    }

    const usage: AssociativeRegexActionUsage = {
      script_id: input.scriptId,
      action_id: input.actionId,
      used_at: Math.floor(Date.now() / 1000),
      ...(input.usageInstanceId ? { source_instance_id: input.usageInstanceId } : {}),
    };
    for (const instance of new Set([input.instanceId, input.usageInstanceId ?? input.instanceId])) {
      usageByInstance[input.multiSelect ? `${instance}:${input.actionId}` : instance] = usage;
    }
    const nextExtra = normalizeStoredMessageExtra(
      { ...(existing.extra || {}), associative_regex_action_usage: usageByInstance },
      existing.swipes.length,
      existing.swipe_id,
    );
    db.query("UPDATE messages SET extra = ? WHERE id = ? AND chat_id = ?")
      .run(JSON.stringify(nextExtra), messageId, chatId);
    const chatVariables = {
      ...((chatBefore.metadata?.chat_variables as Record<string, string> | undefined) ?? {}),
    };
    let chatStateChanged = false;
    for (const effect of input.stateEffects ?? []) {
      if (chatVariables[effect.key] === effect.value) continue;
      chatVariables[effect.key] = effect.value;
      chatStateChanged = true;
    }
    const metadata = chatStateChanged
      ? trackVariableWrite(db, chatId, chatBefore.metadata, { ...(chatBefore.metadata || {}), chat_variables: chatVariables })
      : chatBefore.metadata;
    if (chatStateChanged) {
      db.query("UPDATE chats SET metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?")
        .run(JSON.stringify(metadata), usage.used_at, chatId, userId);
    }
    const branchCreated = input.fork
      ? createChatBranchRows(userId, { ...chatBefore, metadata }, existing)
      : undefined;
    return { status: "claimed" as const, usage, chatBefore, chatStateChanged, branchCreated };
  })();

  if (outcome.status === "not_found" || outcome.status === "forbidden") return outcome;
  const message = getMessage(userId, messageId);
  if (!message) return { status: "not_found" };
  if (outcome.status === "used") return { status: "used", usage: outcome.usage, message };
  if (outcome.status === "claimed") {
    eventBus.emit(EventType.MESSAGE_EDITED, { chatId, message }, userId);
    if (outcome.chatStateChanged) {
      const chat = getChat(userId, chatId);
      if (chat) {
        eventBus.emit(EventType.CHAT_CHANGED, {
          chat,
          changedFields: diffChatChangedFields(outcome.chatBefore, chat),
        }, userId);
      }
    }
  }
  const forkedChat = outcome.branchCreated
    ? emitCreatedChatBranch(userId, outcome.branchCreated) ?? undefined
    : undefined;
  return {
    status: "claimed",
    usage: outcome.usage,
    message,
    ...(forkedChat ? { forkedChat } : {}),
  };
}

export function createMessage(chatId: string, input: CreateMessageInput, userId: string, messageId?: string, beforeId?: string, authored = false): Message {
  const id = messageId ?? uuidv4();
  const now = Math.floor(Date.now() / 1000);

  const maxIndex = getDb()
    .query("SELECT COALESCE(MAX(index_in_chat), -1) as max_idx FROM messages WHERE chat_id = ?")
    .get(chatId) as any;
  const before = beforeId === undefined ? null : getMessage(userId, beforeId);
  if (beforeId !== undefined && (!before || before.chat_id !== chatId)) throw new Error('Insertion target is not in this chat');
  const nextIndex = before?.index_in_chat ?? (maxIndex?.max_idx ?? -1) + 1;

  const swipes = [input.content];
  const swipeDates = [now];

  const insert = () => {
    if (before) {
      getDb().query(`UPDATE messages SET index_in_chat = index_in_chat + 1${messagesHaveRevisionColumn() ? ', revision = revision + 1' : ''} WHERE chat_id = ? AND index_in_chat >= ?`).run(chatId, nextIndex);
    }
    getDb()
      .query(
        `INSERT INTO messages (id, chat_id, index_in_chat, is_user, name, content, send_date, swipe_id, swipes, swipe_dates, extra, parent_message_id, branch_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id, chatId, nextIndex, input.is_user ? 1 : 0, input.name, input.content,
        now, 0, JSON.stringify(swipes), JSON.stringify(swipeDates),
        JSON.stringify(normalizeStoredMessageExtra(input.extra || {}, swipes.length, 0)),
        input.parent_message_id || null, input.branch_id || null, now
      );
    getDb().query("UPDATE chats SET updated_at = ? WHERE id = ? AND user_id = ?").run(now, chatId, userId);
  };
  if (before) getDb().transaction(insert)();
  else insert();

  // getMessage without userId — internal use after validated chat
  const row = getDb().query("SELECT * FROM messages WHERE id = ?").get(id) as any;
  const message = rowToMessage(row);
  eventBus.emit(EventType.MESSAGE_SENT, { chatId, message, ...(authored ? { authored: true } : {}), ...(before ? { inserted: true } : {}) }, userId);

  if (userId) {
    if (before) scheduleMemoryRebuildForActiveMessageChange(userId, chatId, message.id, 'message insertion');
    else updateChatChunks(userId, chatId, message).catch(err => {
      console.warn("[chats] Failed to update chunks:", err);
    });
  }

  return message;
}

/**
 * Lightweight attachment append for flows like image-gen "attach to last
 * message". Does one read + one update + one MESSAGE_EDITED emit, skipping the
 * extra read-back, chunk rebuild gate, and chat-memory cache invalidation that
 * updateMessage performs. Returns the synthesized updated message so callers
 * can include it in their response payload.
 */
export function appendMessageAttachment(
  userId: string,
  messageId: string,
  attachment: Record<string, any>,
  extraMeta?: Record<string, any>,
): Message | null {
  const existing = getMessage(userId, messageId);
  if (!existing) return null;

  const existingExtra: Record<string, any> = existing.extra && typeof existing.extra === "object"
    ? existing.extra as Record<string, any>
    : {};
  const existingAttachments = Array.isArray(existingExtra.attachments) ? existingExtra.attachments : [];

  const nextExtra = {
    ...existingExtra,
    ...(extraMeta || {}),
    attachments: [...existingAttachments, attachment],
  };
  const normalizedExtra = normalizeStoredMessageExtra(nextExtra, existing.swipes.length, existing.swipe_id);

  getDb()
    .query(`UPDATE messages SET extra = ${preserveSwipeVariablesSql(existing.extra, existing.swipes.length)} WHERE id = ? AND chat_id = ?`)
    .run(JSON.stringify(normalizedExtra), messageId, existing.chat_id);

  const updated: Message = { ...existing, extra: projectActiveSwipeExtra(normalizedExtra, existing.swipe_id) };
  eventBus.emit(EventType.MESSAGE_EDITED, { chatId: updated.chat_id, message: updated }, userId);
  return updated;
}

/**
 * Best-effort cleanup of files referenced by message attachments. Audio files
 * are message-owned and can be deleted directly. Images and videos use the
 * shared image store, so they are deleted only after the message mutation and
 * only when no other persisted reference remains.
 */
function attachmentFileIds(attachments: any[]): { audioIds: Set<string>; imageIds: Set<string> } {
  const audioIds = new Set<string>();
  const imageIds = new Set<string>();

  for (const att of attachments) {
    if (!att || typeof att !== "object") continue;
    const id = typeof att.image_id === "string" ? att.image_id : null;
    if (!id) continue;

    if (att.type === "audio") audioIds.add(id);
    if (att.type === "image" || att.type === "video") imageIds.add(id);
  }
  return { audioIds, imageIds };
}

async function cleanupMessageAttachmentsAsync(userId: string, attachments: any[]): Promise<void> {
  const { audioIds, imageIds } = attachmentFileIds(attachments);
  for (const id of audioIds) {
    try { await audioSvc.deleteAudioAsync(userId, id); }
    catch (err) { console.warn(`[chats] Failed to delete audio file ${id} on cleanup:`, err); }
  }
  if (imageIds.size === 0) return;
  const images = await import("./images.service");
  for (const id of imageIds) {
    try { await images.deleteImageIfUnreferencedAsync(userId, id); }
    catch (err) { console.warn(`[chats] Failed to delete unreferenced image file ${id} on cleanup:`, err); }
  }
}

function cleanupMessageAttachments(userId: string, attachments: any[]): void {
  const { audioIds, imageIds } = attachmentFileIds(attachments);

  for (const id of audioIds) {
    try {
      audioSvc.deleteAudio(userId, id);
    } catch (err) {
      console.warn(`[chats] Failed to delete audio file ${id} on cleanup:`, err);
    }
  }

  if (imageIds.size === 0) return;

  // images.service imports chats.service for wallpaper reference cleanup, so
  // resolve it lazily here rather than introducing a module-initialization
  // cycle between the two services.
  let deleteImageIfUnreferenced: typeof import("./images.service")["deleteImageIfUnreferenced"];
  try {
    ({ deleteImageIfUnreferenced } = require("./images.service") as typeof import("./images.service"));
  } catch (err) {
    console.warn("[chats] Failed to load image attachment cleanup:", err);
    return;
  }

  for (const id of imageIds) {
    try {
      deleteImageIfUnreferenced(userId, id);
    } catch (err) {
      console.warn(`[chats] Failed to delete unreferenced image file ${id} on cleanup:`, err);
    }
  }
}

function collectMessageAttachments(messageRow: any): any[] {
  if (!messageRow) return [];
  let extra: any = messageRow.extra;
  if (typeof extra === "string") {
    try { extra = JSON.parse(extra); } catch { return []; }
  }
  if (!extra || typeof extra !== "object") return [];
  return Array.isArray(extra.attachments) ? extra.attachments : [];
}

/**
 * Removes a single attachment (by image_id) from a message's extra.attachments
 * array. Returns the updated Message if the attachment was found and removed,
 * null if the message doesn't exist, or the unchanged Message if the
 * attachment wasn't present. Emits MESSAGE_EDITED so chat clients re-render.
 * The underlying media is cleaned up after the message update. Shared images
 * and videos are retained while any other persisted reference remains.
 */
export function removeMessageAttachment(
  userId: string,
  messageId: string,
  imageId: string,
): Message | null {
  const existing = getMessage(userId, messageId);
  if (!existing) return null;

  const existingExtra: Record<string, any> = existing.extra && typeof existing.extra === "object"
    ? existing.extra as Record<string, any>
    : {};
  const existingAttachments = Array.isArray(existingExtra.attachments) ? existingExtra.attachments : [];
  const removed = existingAttachments.filter((a: any) => a && typeof a === "object" && a.image_id === imageId);
  const nextAttachments = existingAttachments.filter(
    (a: any) => a && typeof a === "object" && a.image_id !== imageId,
  );
  if (nextAttachments.length === existingAttachments.length) {
    // Nothing to remove — caller asked for an image_id this message doesn't have.
    return existing;
  }

  const nextExtra = { ...existingExtra, attachments: nextAttachments };
  const normalizedExtra = normalizeStoredMessageExtra(nextExtra, existing.swipes.length, existing.swipe_id);

  getDb()
    .query(`UPDATE messages SET extra = ${preserveSwipeVariablesSql(existing.extra, existing.swipes.length)} WHERE id = ? AND chat_id = ?`)
    .run(JSON.stringify(normalizedExtra), messageId, existing.chat_id);

  // Safe to call after the UPDATE: image cleanup can now determine whether a
  // different persisted reference still owns the media.
  cleanupMessageAttachments(userId, removed);

  const updated: Message = { ...existing, extra: projectActiveSwipeExtra(normalizedExtra, existing.swipe_id) };
  eventBus.emit(EventType.MESSAGE_EDITED, { chatId: updated.chat_id, message: updated }, userId);
  return updated;
}

/**
 * Lightweight extra-only update that skips chunk rebuilds, cache invalidation,
 * and MESSAGE_EDITED events. Use only for housekeeping (clearing stale fields)
 * where a full updateMessage would trigger expensive background work.
 */
export function patchMessageExtra(userId: string, id: string, extra: Record<string, any>): void {
  const existing = getMessage(userId, id);
  if (!existing) return;
  const normalizedExtra = normalizeStoredMessageExtra(
    extra,
    existing.swipes.length,
    existing.swipe_id,
  );
  getDb()
    .query(`UPDATE messages SET extra = ${preserveSwipeVariablesSql(existing.extra, existing.swipes.length)} WHERE id = ? AND chat_id = ?`)
    .run(JSON.stringify(normalizedExtra), id, existing.chat_id);
}

/** Top-level extra keys that are persisted per-swipe (folded into `*BySwipe[]`). */
export const SWIPE_SCOPED_EXTRA_KEYS = [
  "promptActivation",
  "reasoning",
  "reasoningDuration",
  "tokenCount",
  "generationMetrics",
  "generationOutcome",
  "usage",
  "reasoningCarrier",
] as const;

/**
 * Merge swipe-scoped extra fields (reasoning, usage, token metrics, …) into a
 * SPECIFIC swipe, independent of which swipe is currently displayed. A generation
 * can finish while the user is viewing a different swipe (swipe navigation during
 * streaming), so keying these writes off the live `swipe_id` — as
 * `patchMessageExtra` does — would land the result on the wrong swipe and clobber
 * that swipe's own reasoning/metrics.
 *
 * Only the provided fields are written; other swipes and other extra fields are
 * preserved. Falls back to the displayed swipe when `swipeId` is out of range.
 */
export function setSwipeScopedExtra(
  userId: string,
  id: string,
  swipeId: number | undefined,
  fields: Record<string, unknown>,
): void {
  const existing = getMessage(userId, id);
  if (!existing) return;
  const targetSwipeId =
    typeof swipeId === "number" &&
    Number.isInteger(swipeId) &&
    swipeId >= 0 &&
    swipeId < existing.swipes.length
      ? swipeId
      : existing.swipe_id;

  // `existing.extra` is projected for the *displayed* swipe, so its top-level
  // scoped fields belong to that swipe. Drop them before re-normalizing against
  // the target swipe; the canonical `*BySwipe[]` arrays (also present) are kept,
  // which preserves every other swipe's data.
  const base: Record<string, unknown> = { ...(existing.extra || {}) };
  for (const key of SWIPE_SCOPED_EXTRA_KEYS) delete base[key];
  for (const [key, value] of Object.entries(fields)) base[key] = value;

  const normalizedExtra = normalizeStoredMessageExtra(
    base,
    existing.swipes.length,
    targetSwipeId,
  );
  getDb()
    .query(`UPDATE messages SET extra = ${preserveSwipeVariablesSql(existing.extra, existing.swipes.length)} WHERE id = ? AND chat_id = ?`)
    .run(JSON.stringify(normalizedExtra), id, existing.chat_id);
}

export function updateMessage(userId: string, id: string, input: UpdateMessageInput): Message | null {
  const existing = getMessage(userId, id);
  if (!existing) return null;

  const patchedContent = input.content !== undefined;
  const patchedSwipes = input.swipes !== undefined;
  const patchedSwipeId = input.swipe_id !== undefined;
  const patchedDates = input.swipe_dates !== undefined;
  const swipeShapeTouched = patchedSwipes || patchedSwipeId || patchedDates;

  let newSwipes = patchedSwipes ? [...input.swipes!] : [...existing.swipes];
  let newSwipeId = patchedSwipeId ? input.swipe_id! : existing.swipe_id;
  let newDates = patchedDates ? [...input.swipe_dates!] : [...existing.swipe_dates];

  // If the swipes array was rewritten without an accompanying swipe_dates
  // rewrite, auto-align dates: pad new slots with the current timestamp,
  // truncate trailing dates if the array shrank. Keeps the REST-route
  // contract (lengths always match) without forcing every caller to
  // recompute dates themselves.
  if (patchedSwipes && !patchedDates) {
    const now = Math.floor(Date.now() / 1000);
    if (newSwipes.length > newDates.length) {
      while (newDates.length < newSwipes.length) newDates.push(now);
    } else if (newSwipes.length < newDates.length) {
      newDates = newDates.slice(0, newSwipes.length);
    }
  }

  // Which swipe slot receives `content`. Defaults to the active swipe; a caller
  // can target a different slot (e.g. the generation pipeline finalizing a swipe
  // the user navigated away from) without moving swipe_id.
  const contentSwipeId =
    patchedContent &&
    input.contentSwipeId !== undefined &&
    Number.isInteger(input.contentSwipeId) &&
    input.contentSwipeId >= 0 &&
    input.contentSwipeId < newSwipes.length
      ? input.contentSwipeId
      : newSwipeId;

  if (patchedContent) {
    if (!Number.isFinite(newSwipeId) || newSwipeId < 0 || newSwipeId >= newSwipes.length) {
      throw new Error("updateMessage: swipe_id out of range");
    }
    newSwipes[contentSwipeId] = input.content!;
  }

  if (newSwipes.length === 0) throw new Error("updateMessage: swipes must be non-empty");
  if (!Number.isFinite(newSwipeId) || newSwipeId < 0 || newSwipeId >= newSwipes.length) {
    throw new Error("updateMessage: swipe_id out of range");
  }
  if (newSwipes.length !== newDates.length) {
    throw new Error("updateMessage: swipes and swipe_dates length mismatch");
  }

  // The `content` column mirrors the ACTIVE swipe — which is `input.content` only
  // when the write targeted the active slot; otherwise it's the active slot's
  // (unchanged) text.
  const newContent = patchedContent
    ? newSwipes[newSwipeId]
    : swipeShapeTouched
      ? newSwipes[newSwipeId]
      : undefined;
  const normalizedExtra =
    input.extra !== undefined || swipeShapeTouched
      ? normalizeStoredMessageExtra(
          input.extra !== undefined
            ? preserveSwipeScopedExtraArrays(input.extra, existing.extra)
            : existing.extra,
          newSwipes.length,
          input.extra !== undefined ? newSwipeId : existing.swipe_id,
        )
      : undefined;

  const fields: string[] = [];
  const values: any[] = [];

  if (newContent !== undefined) {
    fields.push("content = ?");
    values.push(newContent);
  }
  if (patchedContent || swipeShapeTouched) {
    fields.push("swipes = ?");
    values.push(JSON.stringify(newSwipes));
    fields.push("swipe_dates = ?");
    values.push(JSON.stringify(newDates));
    fields.push("swipe_id = ?");
    values.push(newSwipeId);
  }
  if (input.name !== undefined) { fields.push("name = ?"); values.push(input.name); }
  if (input.is_user !== undefined) { fields.push("is_user = ?"); values.push(input.is_user ? 1 : 0); }
  if (normalizedExtra !== undefined) { fields.push(`extra = ${preserveSwipeVariablesSql(existing.extra, newSwipes.length)}`); values.push(JSON.stringify(normalizedExtra)); }

  if (fields.length === 0) return existing;
  if (messagesHaveRevisionColumn()) fields.push("revision = revision + 1");
  values.push(id);
  values.push(existing.chat_id);

  getDb().query(`UPDATE messages SET ${fields.join(", ")} WHERE id = ? AND chat_id = ?`).run(...values);
  if ((patchedSwipeId || newSwipes.length !== existing.swipes.length) && existing.extra.variableStateBySwipe) reconcileSwipeVariables(userId, existing.chat_id, { selectedMessageId: id });
  const updated = getMessage(userId, id)!;
  eventBus.emit(EventType.MESSAGE_EDITED, { chatId: updated.chat_id, message: updated }, userId);
  if (swipeShapeTouched) {
    eventBus.emit(
      EventType.SWIPE_EDITED,
      {
        chatId: updated.chat_id,
        message: updated,
        previousSwipeId: existing.swipe_id,
      },
      userId,
    );
  }
  invalidateChatMemoryCache(updated.chat_id);

  // Rebuild chunks when the active swipe's content changed. Chunks are built
  // from message content, so extra-only or name-only updates don't affect
  // chunk data. A swipes[] rewrite can also change the active slot's text,
  // even without a `content` patch — check the resolved active content
  // against the prior active content to catch that case.
  const activeContentChanged =
    getMessageRole(updated) !== getMessageRole(existing) ||
    (patchedContent && contentSwipeId === newSwipeId) ||
    (swipeShapeTouched && newSwipes[newSwipeId] !== existing.swipes[existing.swipe_id]);
  if (activeContentChanged && input.skipChunkRebuild !== true) {
    try {
      memoryCortex.invalidateCortexCache(updated.chat_id);
      memoryCortex.invalidateLinkedCortexCache(updated.chat_id);
    } catch { /* ignore if not loaded */ }

    const chunkUpdate = input.finalizesStaged && !existing.is_user && !existing.content
      ? finalizeStagedMessageChunks(userId, updated.chat_id, updated.id)
      : rebuildChatChunksFromMessages(userId, updated.chat_id, [updated.id]);
    chunkUpdate.catch(err => {
      console.warn("[chats] Failed to rebuild chunks after message edit:", err);
    });
  }

  // Drop any cached council deliberation when the user edits message content.
  // The fingerprint hash in generate.service already invalidates stale reuse,
  // but actively clearing the metadata avoids carrying dead state on the chat
  // row and frees space. Gated on existence to avoid spurious CHAT_CHANGED
  // events when no cache is present (which would re-render the frontend on
  // every edit). Skipped when the generation pipeline is finalizing its own
  // staged/continued message — the cache was just written during the same
  // generation and remains valid for the next regen/swipe.
  if (activeContentChanged && input.skipCouncilCacheInvalidation !== true) {
    try {
      const chatRow = getChat(userId, updated.chat_id);
      if (chatRow?.metadata?.last_council_results !== undefined) {
        mergeChatMetadata(userId, updated.chat_id, {
          last_council_results: undefined,
        });
      }
    } catch (err) {
      console.warn(
        "[chats] Failed to clear council cache after message edit:",
        err,
      );
    }
  }

  return updated;
}

export function bulkSetHidden(userId: string, chatId: string, messageIds: string[], hidden: boolean): Message[] {
  const chat = getChat(userId, chatId);
  if (!chat) throw new Error("Chat not found");

  if (messageIds.length > 500) throw new Error("Maximum 500 messages per batch");

  const db = getDb();
  const getStmt = db.query("SELECT * FROM messages WHERE id = ? AND chat_id = ?");
  const updateStmt = db.query("UPDATE messages SET extra = ? WHERE id = ? AND chat_id = ?");

  const updated: Message[] = [];

  const transaction = db.transaction(() => {
    for (const msgId of messageIds) {
      const row = getStmt.get(msgId, chatId) as any;
      if (!row) continue;

      const extra = JSON.parse(row.extra || "{}");
      if (hidden) {
        extra.hidden = true;
      } else {
        delete extra.hidden;
      }

      updateStmt.run(JSON.stringify(extra), msgId, chatId);
      const updatedRow = { ...row, extra: JSON.stringify(extra) };
      updated.push(rowToMessage(updatedRow));
    }
  });

  transaction();

  if (
    hidden &&
    typeof chat.metadata?.context_history_anchor_message_id === "string" &&
    messageIds.includes(chat.metadata.context_history_anchor_message_id)
  ) {
    mergeChatMetadata(userId, chatId, {
      context_history_anchor_message_id: undefined,
    });
  }

  // Emit events for WS sync
  for (const msg of updated) {
    eventBus.emit(EventType.MESSAGE_EDITED, { chatId, message: msg }, userId);
  }

  invalidateChatMemoryCache(chatId);

  try {
    memoryCortex.invalidateCortexCache(chatId);
    memoryCortex.invalidateLinkedCortexCache(chatId);
  } catch { /* ignore if not loaded */ }

  // Rebuild chunks once after all updates, from the earliest affected message
  // position. This also covers newly unhidden messages that had no old chunk.
  rebuildChatChunksFromMessages(userId, chatId, updated.map(m => m.id)).catch(err => {
    console.warn("[chats] Failed to rebuild chunks after bulk hide:", err);
  });

  return updated;
}

export function bulkDeleteMessages(userId: string, chatId: string, messageIds: string[]): number {
  const chat = getChat(userId, chatId);
  if (!chat) throw new Error("Chat not found");

  if (messageIds.length > 500) throw new Error("Maximum 500 messages per batch");

  const db = getDb();
  const getStmt = db.query("SELECT id, extra, swipe_id, index_in_chat FROM messages WHERE id = ? AND chat_id = ?");
  const deleteStmt = db.query("DELETE FROM messages WHERE id = ? AND chat_id = ?");

  let deleted = 0;
  const deletedIds: string[] = [];
  const discarded: VariableBoundary[] = [];
  const attachmentsToCleanup: any[] = [];
  let earliestDeletedIndex: number | null = null;

  const transaction = db.transaction(() => {
    for (const msgId of messageIds) {
      const row = getStmt.get(msgId, chatId) as any;
      if (!row) continue;

      attachmentsToCleanup.push(...collectMessageAttachments(row));
      const result = deleteStmt.run(msgId, chatId);
      if (result.changes > 0) {
        const boundary = readVariableBoundary(parseMetadataObject(row.extra), row.swipe_id, row.index_in_chat);
        if (boundary) discarded.push(boundary);
        breakdownSvc.deleteBreakdownForMessage(userId, msgId);
        earliestDeletedIndex = earliestDeletedIndex == null
          ? row.index_in_chat
          : Math.min(earliestDeletedIndex, row.index_in_chat);
        deleted++;
        deletedIds.push(msgId);
      }
    }
    if (earliestDeletedIndex != null) {
      breakdownSvc.deleteBreakdownsAfterMessage(userId, chatId, earliestDeletedIndex);
    }
  });

  transaction();

  if (
    typeof chat.metadata?.context_history_anchor_message_id === "string" &&
    deletedIds.includes(chat.metadata.context_history_anchor_message_id)
  ) {
    mergeChatMetadata(userId, chatId, {
      context_history_anchor_message_id: undefined,
    });
  }

  cleanupMessageAttachments(userId, attachmentsToCleanup);

  if (deleted > 0 && chat.metadata._swipe_variable_state) reconcileSwipeVariables(userId, chatId, { discarded });

  for (const msgId of deletedIds) {
    eventBus.emit(EventType.MESSAGE_DELETED, { chatId, messageId: msgId }, userId);
  }

  if (deleted > 0) {
    invalidateChatMemoryCache(chatId);

    try {
      memoryCortex.invalidateCortexCache(chatId);
      memoryCortex.invalidateLinkedCortexCache(chatId);
    } catch { /* ignore if not loaded */ }

    const rebuild = earliestDeletedIndex === null
      ? rebuildChatChunks(userId, chatId)
      : queueChatChunkRebuild(userId, chatId, {
          kind: "from_message_index",
          messageIndex: earliestDeletedIndex,
        });
    rebuild.catch(err => {
      console.warn("[chats] Failed to rebuild chunks after bulk delete:", err);
    });
  }

  return deleted;
}

export function deleteMessage(userId: string, id: string): boolean {
  const msg = getMessage(userId, id);
  if (!msg) return false;
  const attachmentsToCleanup = collectMessageAttachments(msg);
  const db = getDb();
  const result = db.transaction(() => {
    const deleted = db.query("DELETE FROM messages WHERE id = ? AND chat_id = ?").run(id, msg.chat_id);
    if (deleted.changes > 0) {
      breakdownSvc.deleteBreakdownForMessage(userId, id);
      breakdownSvc.deleteBreakdownsAfterMessage(userId, msg.chat_id, msg.index_in_chat);
    }
    return deleted;
  })();
  if (result.changes > 0) {
    const chat = getChat(userId, msg.chat_id);
    if (chat?.metadata._swipe_variable_state) {
      const boundary = readVariableBoundary(msg.extra, msg.swipe_id, msg.index_in_chat);
      reconcileSwipeVariables(userId, msg.chat_id, { discarded: boundary ? [boundary] : [] });
    }
    if (chat?.metadata?.context_history_anchor_message_id === id) {
      mergeChatMetadata(userId, msg.chat_id, {
        context_history_anchor_message_id: undefined,
      });
    }
    cleanupMessageAttachments(userId, attachmentsToCleanup);
    eventBus.emit(EventType.MESSAGE_DELETED, { chatId: msg.chat_id, messageId: id }, userId);
    invalidateChatMemoryCache(msg.chat_id);

    try {
      memoryCortex.invalidateCortexCache(msg.chat_id);
      memoryCortex.invalidateLinkedCortexCache(msg.chat_id);
    } catch { /* ignore if not loaded */ }

    queueChatChunkRebuild(userId, msg.chat_id, {
      kind: "from_message_index",
      messageIndex: msg.index_in_chat,
    }).catch(err => {
      console.warn("[chats] Failed to rebuild chunks after message delete:", err);
    });
  }
  return result.changes > 0;
}

function scheduleMemoryRebuildForActiveMessageChange(userId: string, chatId: string, messageId: string, reason: string): void {
  try {
    invalidateChatMemoryCache(chatId);
  } catch { /* test/minimal schemas may omit runtime cache tables */ }
  try {
    memoryCortex.invalidateCortexCache(chatId);
    memoryCortex.invalidateLinkedCortexCache(chatId);
  } catch { /* ignore if not loaded */ }

  const hasChatChunksTable = !!getDb()
    .query("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = 'chat_chunks'")
    .get();
  if (!hasChatChunksTable) return;

  rebuildChatChunksFromMessages(userId, chatId, [messageId]).catch(err => {
    console.warn(`[chats] Failed to rebuild chunks after ${reason}:`, err);
  });
}

// --- Swipes ---

function userContentRevisionSql(message: Message, content: string): string {
  // Assistant swipe staging is not persisted generation output.
  return message.is_user && content !== message.content && messagesHaveRevisionColumn()
    ? ", revision = revision + 1"
    : "";
}

export function addSwipe(userId: string, messageId: string, content: string, options?: { select?: boolean }): Message | null {
  const msg = getMessage(userId, messageId);
  if (!msg) return null;

  const now = Math.floor(Date.now() / 1000);
  const swipes = [...msg.swipes, content];
  const swipeDates = [...msg.swipe_dates, now];
  const newSwipeId = swipes.length - 1;
  const selectedSwipeId = options?.select === false ? msg.swipe_id : newSwipeId;
  const selectedContent = options?.select === false ? msg.content : content;
  const normalizedExtra = normalizeStoredMessageExtra(
    msg.extra,
    swipes.length,
    msg.swipe_id,
  );

  getDb()
    .query(`UPDATE messages SET swipes = ?, swipe_dates = ?, swipe_id = ?, content = ?, extra = ${preserveSwipeVariablesSql(msg.extra, swipes.length)}${userContentRevisionSql(msg, selectedContent)} WHERE id = ? AND chat_id = ?`)
    .run(
      JSON.stringify(swipes),
      JSON.stringify(swipeDates),
      selectedSwipeId,
      selectedContent,
      JSON.stringify(normalizedExtra),
      messageId,
      msg.chat_id,
    );

  const updated = getMessage(userId, messageId)!;
  eventBus.emit(
    EventType.MESSAGE_SWIPED,
    {
      chatId: updated.chat_id,
      message: updated,
      action: "added",
      swipeId: newSwipeId,
    },
    userId,
  );
  if (selectedContent !== msg.content) {
    scheduleMemoryRebuildForActiveMessageChange(userId, updated.chat_id, messageId, "swipe add");
  }
  return updated;
}

export function updateSwipe(userId: string, messageId: string, swipeIdx: number, content: string): Message | null {
  const msg = getMessage(userId, messageId);
  if (!msg || swipeIdx < 0 || swipeIdx >= msg.swipes.length) return null;

  const swipes = [...msg.swipes];
  swipes[swipeIdx] = content;
  const normalizedExtra = normalizeStoredMessageExtra(
    msg.extra,
    swipes.length,
    msg.swipe_id,
  );

  const updates = swipeIdx === msg.swipe_id
    ? `swipes = ?, content = ?, extra = ${preserveSwipeVariablesSql(msg.extra, swipes.length)}`
    : `swipes = ?, extra = ${preserveSwipeVariablesSql(msg.extra, swipes.length)}`;
  const values = swipeIdx === msg.swipe_id
    ? [JSON.stringify(swipes), content, JSON.stringify(normalizedExtra), messageId, msg.chat_id]
    : [JSON.stringify(swipes), JSON.stringify(normalizedExtra), messageId, msg.chat_id];

  const revisionSql = userContentRevisionSql(msg, swipes[msg.swipe_id]);
  getDb().query(`UPDATE messages SET ${updates}${revisionSql} WHERE id = ? AND chat_id = ?`).run(...values);
  const updated = getMessage(userId, messageId)!;
  eventBus.emit(
    EventType.MESSAGE_SWIPED,
    {
      chatId: updated.chat_id,
      message: updated,
      action: "updated",
      swipeId: swipeIdx,
    },
    userId,
  );

  if (swipeIdx === msg.swipe_id && content !== msg.content) {
    scheduleMemoryRebuildForActiveMessageChange(userId, updated.chat_id, messageId, "swipe update");
  }

  return updated;
}

export function deleteSwipe(
  userId: string,
  messageId: string,
  swipeIdx: number,
  options?: { restoreSwipeId: number },
): Message | null {
  const msg = getMessage(userId, messageId);
  if (!msg || msg.swipes.length <= 1) return null; // can't delete last swipe
  if (swipeIdx < 0 || swipeIdx >= msg.swipes.length) return null;

  const previousSwipeId = msg.swipe_id;

  const swipes = [...msg.swipes];
  swipes.splice(swipeIdx, 1);

  const swipeDates = [...msg.swipe_dates];
  swipeDates.splice(swipeIdx, 1);

  // Adjust swipe_id: if deleted swipe was before or at current, shift back (min 0)
  let newSwipeId = msg.swipe_id;
  if (swipeIdx < msg.swipe_id) {
    newSwipeId = msg.swipe_id - 1;
  } else if (swipeIdx === msg.swipe_id) {
    const restoreSwipeId = options?.restoreSwipeId;
    newSwipeId = restoreSwipeId != null && Number.isInteger(restoreSwipeId)
      && restoreSwipeId >= 0 && restoreSwipeId < swipes.length
      ? restoreSwipeId
      : Math.min(msg.swipe_id, swipes.length - 1);
  }

  const newContent = swipes[newSwipeId] ?? swipes[0];
  const normalizedExtra = removeSwipeScopedExtraEntry(
    msg.extra,
    msg.swipes.length,
    previousSwipeId,
    swipeIdx,
  );

  getDb()
    .query(`UPDATE messages SET swipes = ?, swipe_dates = ?, swipe_id = ?, content = ?, extra = ${preserveSwipeVariablesSql(msg.extra, swipes.length, swipeIdx)}${userContentRevisionSql(msg, newContent)} WHERE id = ? AND chat_id = ?`)
    .run(
      JSON.stringify(swipes),
      JSON.stringify(swipeDates),
      newSwipeId,
      newContent,
      JSON.stringify(normalizedExtra),
      messageId,
      msg.chat_id,
    );

  if (msg.extra.variableStateBySwipe) reconcileSwipeVariables(userId, msg.chat_id, { selectedMessageId: messageId });
  const updated = getMessage(userId, messageId)!;
  eventBus.emit(
    EventType.MESSAGE_SWIPED,
    {
      chatId: updated.chat_id,
      message: updated,
      action: "deleted",
      swipeId: swipeIdx,
      previousSwipeId,
    },
    userId,
  );
  if (newContent !== msg.content) {
    scheduleMemoryRebuildForActiveMessageChange(userId, updated.chat_id, messageId, "swipe delete");
  }
  return updated;
}

export function cycleSwipe(userId: string, messageId: string, direction: "left" | "right"): Message | null {
  const msg = getMessage(userId, messageId);
  if (!msg || msg.swipes.length <= 1) return msg;

  const nextIdx = direction === "left" ? msg.swipe_id - 1 : msg.swipe_id + 1;
  if (nextIdx < 0 || nextIdx >= msg.swipes.length) return msg;

  const previousSwipeId = msg.swipe_id;
  const nextContent = msg.swipes[nextIdx] ?? msg.content;
  const normalizedExtra = normalizeStoredMessageExtra(
    msg.extra,
    msg.swipes.length,
    previousSwipeId,
  );

  getDb()
    .query(`UPDATE messages SET swipe_id = ?, content = ?, extra = ${preserveSwipeVariablesSql(msg.extra, msg.swipes.length)}${userContentRevisionSql(msg, nextContent)} WHERE id = ? AND chat_id = ?`)
    .run(nextIdx, nextContent, JSON.stringify(normalizedExtra), messageId, msg.chat_id);

  if (msg.extra.variableStateBySwipe) reconcileSwipeVariables(userId, msg.chat_id, { selectedMessageId: messageId });

  const updated = getMessage(userId, messageId)!;
  eventBus.emit(
    EventType.MESSAGE_SWIPED,
    {
      chatId: updated.chat_id,
      message: updated,
      action: "navigated",
      swipeId: nextIdx,
      previousSwipeId,
    },
    userId,
  );
  if (nextContent !== msg.content) {
    scheduleMemoryRebuildForActiveMessageChange(userId, updated.chat_id, messageId, "swipe navigation");
  }
  return updated;
}

// --- Branching ---

interface CreatedChatBranch {
  sourceChatId: string;
  newChatId: string;
  branchId: string;
  atMessageId: string;
  atMessageIndex: number;
  idMap: Map<string, string>;
}

/** Insert a branch while participating in the caller's current transaction. */
function createChatBranchRows(userId: string, chat: Chat, msg: Message, requestedName?: string): CreatedChatBranch {
  const branchId = uuidv4();
  const newChatId = uuidv4();
  const now = Math.floor(Date.now() / 1000);

  const customName = requestedName?.trim();
  let newName = customName || "";

  if (!newName) {
    // Branch names: "{baseName} — Branch at #{msgIndex}"
    const character = chat.character_id ? getCharacter(userId, chat.character_id) : null;
    const baseName = (chat.name || character?.name || "Chat").replace(/\s+—\s+Branch.*$/i, "").replace(/\s+\(branch\s*\d*\)$/i, "");
    const branchLabel = `${baseName} — Branch at #${msg.index_in_chat}`;

    // De-duplicate automatically named branches at the same point.
    const existing = getDb()
      .query("SELECT COUNT(*) as count FROM chats WHERE user_id = ? AND name LIKE ?")
      .get(userId, `${branchLabel}%`) as { count: number };
    newName = existing.count > 0 ? `${branchLabel} (${existing.count + 1})` : branchLabel;
  }

  const metadata: Record<string, any> = {
    ...chat.metadata,
    branched_from: chat.id,
    branch_at_message: msg.id,
  };

  const db = getDb();
  db.query("INSERT INTO chats (id, user_id, character_id, name, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(newChatId, userId, chat.character_id, newName, JSON.stringify(metadata), now, now);

  const messages = db
    .query("SELECT * FROM messages WHERE chat_id = ? AND index_in_chat <= ? ORDER BY index_in_chat ASC")
    .all(chat.id, msg.index_in_chat) as any[];

  const idMap = new Map<string, string>();

  for (const m of messages) {
    const newMsgId = uuidv4();
    idMap.set(m.id, newMsgId);
    const parentId = m.parent_message_id ? (idMap.get(m.parent_message_id) || null) : null;

    db.query(
      `INSERT INTO messages (id, chat_id, index_in_chat, is_user, name, content, send_date, swipe_id, swipes, swipe_dates, extra, parent_message_id, branch_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newMsgId,
      newChatId,
      m.index_in_chat,
      m.is_user,
      m.name,
      m.content,
      m.send_date,
      m.swipe_id,
      m.swipes,
      m.swipe_dates,
      m.extra,
      parentId,
      branchId,
      now,
    );
  }

  const sourceAnchorId = typeof chat.metadata?.context_history_anchor_message_id === "string"
    ? chat.metadata.context_history_anchor_message_id
    : null;
  if (sourceAnchorId) {
    const mappedAnchorId = idMap.get(sourceAnchorId);
    if (mappedAnchorId) {
      metadata.context_history_anchor_message_id = mappedAnchorId;
    } else {
      delete metadata.context_history_anchor_message_id;
    }
    db.query("UPDATE chats SET metadata = ? WHERE id = ? AND user_id = ?")
      .run(JSON.stringify(metadata), newChatId, userId);
  }

  if (metadata._swipe_variable_state) {
    const next = db.query("SELECT extra, swipe_id, index_in_chat FROM messages WHERE chat_id = ? AND index_in_chat > ? AND EXISTS (SELECT 1 FROM json_each(json_extract(messages.extra, '$.variableStateBySwipe')) WHERE json_type(value, '$.before') = 'object') ORDER BY index_in_chat LIMIT 1")
      .get(chat.id, msg.index_in_chat) as { extra: string; swipe_id: number; index_in_chat: number } | null;
    const boundary = next && readVariableBoundary(parseMetadataObject(next.extra), next.swipe_id, next.index_in_chat);
    remapSwipeVariableOwnerWithDb(db, userId, newChatId);
    reconcileSwipeVariablesWithDb(db, userId, newChatId, { discarded: boundary ? [boundary] : [] });
  }
  return {
    sourceChatId: chat.id,
    newChatId,
    branchId,
    atMessageId: msg.id,
    atMessageIndex: msg.index_in_chat,
    idMap,
  };
}

function emitCreatedChatBranch(userId: string, created: CreatedChatBranch): Chat | null {
  const forkedChat = getChat(userId, created.newChatId);
  if (!forkedChat) return null;
  eventBus.emit(
    EventType.CHAT_FORKED,
    {
      sourceChatId: created.sourceChatId,
      forkedChatId: created.newChatId,
      chat: forkedChat,
      branchId: created.branchId,
      forkedAtMessageId: created.atMessageId,
      forkedAtMessageIndex: created.atMessageIndex,
      messageIdMap: Object.fromEntries(created.idMap),
    },
    userId,
  );
  return forkedChat;
}

export function branchChat(userId: string, chatId: string, atMessageId: string, requestedName?: string): Chat | null {
  let created: CreatedChatBranch | null;

  try {
    created = getDb().transaction(() => {
      const chat = getChat(userId, chatId);
      if (!chat) return null;
      const msg = getMessage(userId, atMessageId);
      if (!msg || msg.chat_id !== chatId) return null;
      return createChatBranchRows(userId, chat, msg, requestedName);
    }).immediate();
  } catch (err) {
    console.error("[chats] Branch failed:", err);
    return null;
  }
  return created ? emitCreatedChatBranch(userId, created) : null;
}

export type EditAndSendMode = "normal" | "swipe";

export interface EditAndSendInput {
  messageId: string;
  content: string;
  expectedVersion: number;
  requestId: string;
  branchChatOnEditAndSend?: boolean;
}

export interface EditAndSendGenerationCursor {
  generationId: string;
  chatId: string;
  requestId: string;
  mode: EditAndSendMode;
  /** Committed edit identity, preserved by replay and forwarded by the dispatcher. */
  editAndSendContext?: EditAndSendContext;
}

export interface EditAndSendSuccess {
  branchChatId: string;
  editedMessageId: string;
  immediateAssistantId: string | null;
  generationCursor: EditAndSendGenerationCursor;
}

export type EditAndSendResult =
  | { status: "ok"; replayed: boolean; payload: EditAndSendSuccess }
  | { status: "not_found"; error: string }
  | { status: "conflict"; error: string }
  | { status: "bad_request"; error: string };

function editAndSendFingerprint(input: EditAndSendInput): string {
  return createHash("sha256")
    .update(JSON.stringify({
      messageId: input.messageId,
      content: input.content,
      expectedVersion: input.expectedVersion,
      branchChatOnEditAndSend: input.branchChatOnEditAndSend ?? true,
    }))
    .digest("hex");
}

function parseStoredEditAndSendPayload(raw: string): EditAndSendSuccess | null {
  try {
    const parsed = JSON.parse(raw) as EditAndSendSuccess;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.branchChatId !== "string" || typeof parsed.editedMessageId !== "string") return null;
    if (!parsed.generationCursor || typeof parsed.generationCursor.generationId !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function withImmediateTransaction<T>(fn: () => T): T {
  const db = getDb();
  const txn = db.transaction(fn) as (() => T) & { immediate?: () => T };
  if (typeof txn.immediate === "function") return txn.immediate();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw err;
  }
}

function messageRevision(row: { revision?: unknown }): number {
  return typeof row.revision === "number" && Number.isInteger(row.revision) ? row.revision : 1;
}

class EditAndSendBranchMappingError extends Error {}

export function editAndSend(
  userId: string,
  chatId: string,
  input: EditAndSendInput,
): EditAndSendResult {
  if (typeof input.requestId !== "string" || input.requestId.trim().length === 0) {
    return { status: "bad_request", error: "requestId is required" };
  }
  if (typeof input.messageId !== "string" || input.messageId.trim().length === 0) {
    return { status: "bad_request", error: "messageId is required" };
  }
  if (typeof input.content !== "string") {
    return { status: "bad_request", error: "content is required" };
  }
  if (input.content.trim().length === 0) {
    return { status: "bad_request", error: "content must not be empty" };
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    return { status: "bad_request", error: "expectedVersion must be a positive integer" };
  }
  const branchChatOnEditAndSend = input.branchChatOnEditAndSend ?? true;

  const fingerprint = editAndSendFingerprint(input);
  const now = Date.now();
  // Holder object: assignments made inside the transaction callback are not
  // tracked by control-flow analysis on the bare `let`, which collapsed the
  // post-transaction guard to `never`.
  const branchRef: { current: CreatedChatBranch | null } = { current: null };
  let editedCopy: Message | null = null;

  let outcome: EditAndSendResult;
  try {
    outcome = withImmediateTransaction((): EditAndSendResult => {
    const db = getDb();
    const existingRequest = db.query(
      `SELECT request_fingerprint, response FROM edit_and_send_requests
       WHERE user_id = ? AND chat_id = ? AND request_id = ?`,
    ).get(userId, chatId, input.requestId) as { request_fingerprint: string; response: string } | null;
    if (existingRequest) {
      if (existingRequest.request_fingerprint !== fingerprint) {
        return { status: "conflict", error: "requestId already used with a different payload" };
      }
      const payload = parseStoredEditAndSendPayload(existingRequest.response);
      if (!payload) return { status: "conflict", error: "stored edit-and-send response is unreadable" };
      return { status: "ok", replayed: true, payload };
    }

    const chat = getChat(userId, chatId);
    if (!chat) return { status: "not_found", error: "Chat not found" };
    const source = getMessage(userId, input.messageId);
    if (!source || source.chat_id !== chatId) return { status: "not_found", error: "Message not found" };
    if (!source.is_user) return { status: "bad_request", error: "Only user messages can be edited and sent" };

    const hasRevision = messagesHaveRevisionColumn();
    if (hasRevision && messageRevision(source as Message & { revision?: number }) !== input.expectedVersion) {
      return { status: "conflict", error: "Message revision mismatch" };
    }

    // Deleting a message leaves its index vacant. Select the next stored turn.
    const subsequent = db.query(
      `SELECT * FROM messages WHERE chat_id = ? AND index_in_chat > ?
       ORDER BY index_in_chat ASC LIMIT 1`,
    ).get(chatId, source.index_in_chat) as any;
    const subsequentAssistant = subsequent && !subsequent.is_user ? rowToMessage(subsequent) : null;
    const branchAt = subsequentAssistant ?? source;
    const mode: EditAndSendMode = subsequentAssistant ? "swipe" : "normal";

    let targetChatId: string;
    let editedMessageId: string;
    let targetMessageId: string | null;

    if (branchChatOnEditAndSend) {
      const createdBranch = createChatBranchRows(userId, chat, branchAt);
      branchRef.current = createdBranch;

      const copiedUserMessageId = createdBranch.idMap.get(source.id);
      if (!copiedUserMessageId) {
        throw new EditAndSendBranchMappingError("Failed to copy edited message");
      }

      targetChatId = createdBranch.newChatId;
      editedMessageId = copiedUserMessageId;
      if (subsequentAssistant) {
        const copiedAssistantMessageId = createdBranch.idMap.get(subsequentAssistant.id);
        if (!copiedAssistantMessageId) {
          throw new EditAndSendBranchMappingError("Failed to copy immediate assistant message");
        }
        targetMessageId = copiedAssistantMessageId;
      } else {
        targetMessageId = null;
      }
    } else {
      targetChatId = chatId;
      editedMessageId = source.id;
      targetMessageId = subsequentAssistant?.id ?? null;
    }
    const targetSwipeIndex = subsequentAssistant ? subsequentAssistant.swipes.length : null;

    const copied = getMessage(userId, editedMessageId);
    if (!copied) return { status: "not_found", error: "Copied message not found" };
    const nextSwipes = [...copied.swipes];
    const swipeSlot =
      Number.isInteger(copied.swipe_id) && copied.swipe_id >= 0 && copied.swipe_id < nextSwipes.length
        ? copied.swipe_id
        : 0;
    nextSwipes[swipeSlot] = input.content;
    const nextDates = [...copied.swipe_dates];
    if (nextDates.length !== nextSwipes.length) {
      const stamp = Math.floor(now / 1000);
      while (nextDates.length < nextSwipes.length) nextDates.push(stamp);
      if (nextDates.length > nextSwipes.length) nextDates.length = nextSwipes.length;
    }
    const revisionSql = hasRevision ? ", revision = revision + 1" : "";
    db.query(
      `UPDATE messages SET content = ?, swipes = ?, swipe_id = ?, swipe_dates = ?${revisionSql}
       WHERE id = ? AND chat_id = ?`,
    ).run(
      input.content,
      JSON.stringify(nextSwipes),
      swipeSlot,
      JSON.stringify(nextDates),
      editedMessageId,
      targetChatId,
    );

    editedCopy = getMessage(userId, editedMessageId);
    const generationId = uuidv4();
    // Branch copies start at revision 1; read the written revision instead of
    // deriving it from the source message's expectedVersion.
    const committedRevision = readMessageRevision(editedCopy);
    if (committedRevision == null) {
      throw new EditAndSendContextError(
        "edited message revision is unreadable at commit",
      );
    }
    const editAndSendContext: EditAndSendContext = {
      editedUserMessageId: editedMessageId,
      committedRevision,
    };
    const payload: EditAndSendSuccess = {
      branchChatId: targetChatId,
      editedMessageId,
      immediateAssistantId: targetMessageId,
      generationCursor: {
        generationId,
        chatId: targetChatId,
        requestId: input.requestId,
        mode,
        editAndSendContext,
      },
    };
    const requestRowId = uuidv4();
    const cursorJson = JSON.stringify(payload.generationCursor);
    const responseJson = JSON.stringify(payload);

    db.query(
      `INSERT INTO edit_and_send_requests (
        id, user_id, chat_id, request_id, request_fingerprint, branch_chat_id,
        edited_message_id, target_message_id, target_swipe_index, generation_id,
        response, cursor, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      requestRowId,
      userId,
      chatId,
      input.requestId,
      fingerprint,
      targetChatId,
      editedMessageId,
      targetMessageId,
      targetSwipeIndex,
      generationId,
      responseJson,
      cursorJson,
      now,
      now,
    );
    // Resolve the connection ONCE, here, at COMMIT time, and store it on the
    // row. The outbox is durable but its dispatch is not a single event: the
    // same row can be dispatched from the POST handler, again from the periodic
    // retry tick after a backoff, and again from startup crash recovery, hours
    // apart. Re-reading `activeProfileId` / the opt-in / the chat pin on each of
    // those ticks means switching the active profile retargets a request the
    // user already committed. Recording the answer makes it immutable for the
    // life of the request.
    //
    // Note the replay short-circuit at the top of this transaction: an existing
    // `edit_and_send_requests` row returns the ORIGINAL stored payload and never
    // reaches this INSERT, so the value recorded on the FIRST commit is
    // automatically the one honored by every subsequent replay of the same
    // requestId. There is no second resolution to keep in sync.
    //
    // Lazily required rather than statically imported (existing precedent in
    // this file for `resolveConnection`): `chats.service` carries no static
    // connections/settings import today, and it must never gain a static import
    // of `generate.service`, which imports this module — that would be a cycle.
    // `resolveEditAndSendConnectionId` never throws and returns `undefined` when
    // nothing resolves (including in fixtures with no `settings` /
    // `connection_profiles` tables), so a connection lookup can never fail the
    // user's edit; a NULL column simply means "fall back to the legacy
    // resolve-at-dispatch ladder", exactly like pre-migration rows.
    const { resolveEditAndSendConnectionId } = require("./connections.service");
    const committedConnectionId: string | undefined = resolveEditAndSendConnectionId(
      userId,
      chat.metadata,
    );
    db.query(
      `INSERT INTO generation_outbox (
        id, request_id, user_id, chat_id, branch_chat_id, edited_message_id,
        target_message_id, target_swipe_index, expected_version, generation_id,
        mode, status, attempt_count, created_at, updated_at, connection_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
    ).run(
      uuidv4(),
      input.requestId,
      userId,
      chatId,
      targetChatId,
      editedMessageId,
      targetMessageId,
      targetSwipeIndex,
      input.expectedVersion,
      generationId,
      mode,
      now,
      now,
      committedConnectionId ?? null,
    );

      return { status: "ok", replayed: false, payload };
    });
  } catch (error) {
    if (error instanceof EditAndSendBranchMappingError) {
      return { status: "not_found", error: error.message };
    }
    throw error;
  }

  if (outcome.status === "ok" && !outcome.replayed) {
    if (branchRef.current) emitCreatedChatBranch(userId, branchRef.current);
    if (editedCopy) {
      const targetChatId = branchRef.current?.newChatId ?? chatId;
      eventBus.emit(EventType.MESSAGE_EDITED, { chatId: targetChatId, message: editedCopy }, userId);
      try { invalidateChatMemoryCache(targetChatId); } catch { /* optional in tests */ }
    }
  }

  return outcome;
}

// Branch tree

export type ChatTreeNode = {
  id: string
  name: string
  created_at: number
  updated_at: number
  message_count: number
  branch_at_message: string | null
  branch_message_index: number | null
  branch_message_preview: string | null
  children: ChatTreeNode[]
}

function buildSubTree(userId: string, chatId: string, visited: Set<string>, depth: number): ChatTreeNode | null {
  if (visited.has(chatId) || depth > 20) return null;
  visited.add(chatId);

  const chat = getChat(userId, chatId);
  if (!chat) return null;

  const db = getDb();
  const countRow = db.query("SELECT COUNT(*) as count FROM messages WHERE chat_id = ?").get(chatId) as { count: number } | null;
  const message_count = countRow?.count ?? 0;

  const childRows = db.query(
    `SELECT * FROM chats WHERE user_id = ? AND json_extract(metadata, '$.branched_from') = ? ORDER BY created_at ASC`
  ).all(userId, chatId) as any[];

  const children: ChatTreeNode[] = [];
  for (const row of childRows) {
    const child = buildSubTree(userId, row.id, visited, depth + 1);
    if (child) children.push(child);
  }

  const branchAtMessage = (chat.metadata.branch_at_message as string) ?? null;
  let branch_message_index: number | null = null;
  let branch_message_preview: string | null = null;

  if (branchAtMessage) {
    const branchMsg = db.query(
      "SELECT index_in_chat, content FROM messages WHERE (id = ? OR (chat_id = ? AND index_in_chat = (SELECT index_in_chat FROM messages WHERE id = ? LIMIT 1))) LIMIT 1"
    ).get(branchAtMessage, chatId, branchAtMessage) as { index_in_chat: number; content: string } | null;

    if (branchMsg) {
      branch_message_index = branchMsg.index_in_chat;
      // Msg preview first 80 chars, stripped of markdown/newlines
      const clean = branchMsg.content.replace(/[#*_~`>\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
      branch_message_preview = clean.length > 80 ? clean.slice(0, 77) + '...' : clean;
    }
  }

  return {
    id: chat.id,
    name: chat.name,
    created_at: chat.created_at,
    updated_at: chat.updated_at,
    message_count,
    branch_at_message: branchAtMessage,
    branch_message_index,
    branch_message_preview,
    children,
  };
}

export function getChatTree(userId: string, chatId: string): ChatTreeNode | null {
  const chat = getChat(userId, chatId);
  if (!chat) return null;

  const db = getDb();

  // Fast path: if this chat is not branched and has no children, return a simple leaf node
  if (!chat.metadata.branched_from) {
    const childCount = (db.query(
      "SELECT COUNT(*) as count FROM chats WHERE user_id = ? AND json_extract(metadata, '$.branched_from') = ?"
    ).get(userId, chatId) as { count: number })?.count ?? 0;

    if (childCount === 0) {
      const msgCount = (db.query("SELECT COUNT(*) as count FROM messages WHERE chat_id = ?").get(chatId) as { count: number })?.count ?? 0;
      return {
        id: chat.id,
        name: chat.name,
        created_at: chat.created_at,
        updated_at: chat.updated_at,
        message_count: msgCount,
        branch_at_message: null,
        branch_message_index: null,
        branch_message_preview: null,
        children: [],
      };
    }
  }

  // Full tree build: walk up to root, then recurse down
  let rootId = chatId;
  const ancestorVisited = new Set<string>();
  ancestorVisited.add(chatId);
  let current = chat;

  while (current.metadata.branched_from) {
    const parentId = current.metadata.branched_from as string;
    if (ancestorVisited.has(parentId)) break;
    ancestorVisited.add(parentId);
    const parent = getChat(userId, parentId);
    if (!parent) break;
    rootId = parentId;
    current = parent;
  }

  return buildSubTree(userId, rootId, new Set(), 0);
}

// --- Migration helpers ---

export function createChatRaw(userId: string, input: { character_id: string; name?: string; metadata?: Record<string, any>; created_at?: number; updated_at?: number }): Chat {
  const id = uuidv4();
  const now = Math.floor(Date.now() / 1000);
  const createdAt = input.created_at ?? now;
  const updatedAt = input.updated_at ?? createdAt;

  getDb()
    .query("INSERT INTO chats (id, user_id, character_id, name, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, userId, input.character_id, input.name || "", JSON.stringify(input.metadata || {}), createdAt, updatedAt);

  return getChat(userId, id)!;
}

/** Load migration identities once so a rerun does not re-import the same ST chat. */
export function listChatSourceFilenameIds(userId: string): Map<string, string> {
  const rows = getDb()
    .query(
      `SELECT id, json_extract(metadata, '$._lumiverse_source_filename') AS source_filename
       FROM chats
       WHERE user_id = ?
         AND json_type(metadata, '$._lumiverse_source_filename') = 'text'
       ORDER BY updated_at ASC`,
    )
    .all(userId) as Array<{ id: string; source_filename: string }>;

  const result = new Map<string, string>();
  for (const row of rows) result.set(row.source_filename, row.id);
  return result;
}

export function bulkInsertMessages(chatId: string, messages: BulkMessageInput[], userId: string): number {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  const insert = db.query(
    `INSERT INTO messages (id, chat_id, index_in_chat, is_user, name, content, send_date, swipe_id, swipes, swipe_dates, extra, parent_message_id, branch_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const tx = db.transaction(() => {
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const swipes = m.swipes && m.swipes.length > 0 ? m.swipes : [m.content];
      const swipeId = m.swipe_id ?? 0;
      const sendDate = m.send_date ?? now;
      // Use provided swipe_dates or fill all swipes with the message send_date
      const swipeDates = m.swipe_dates && m.swipe_dates.length === swipes.length
        ? m.swipe_dates
        : swipes.map(() => sendDate);

      insert.run(
        uuidv4(),
        chatId,
        i,
        m.is_user ? 1 : 0,
        m.name,
        m.content,
        sendDate,
        swipeId,
        JSON.stringify(swipes),
        JSON.stringify(swipeDates),
        JSON.stringify(m.extra || {}),
        null,
        null,
        sendDate
      );
    }
  });

  tx();

  // Update chat's updated_at to last message timestamp, clamped so it never
  // predates created_at. Migrated chats (e.g. SillyTavern group chats) can have
  // message send_dates older than the import-time created_at; an updated_at that
  // precedes created_at breaks updated_at DESC sorting in recent/search lists.
  if (messages.length > 0) {
    const lastDate = messages[messages.length - 1].send_date ?? now;
    db.query("UPDATE chats SET updated_at = MAX(?, created_at) WHERE id = ? AND user_id = ?").run(lastDate, chatId, userId);
  }

  return messages.length;
}

// --- Export ---

export function exportChat(userId: string, chatId: string): { chat: Chat; messages: Message[] } | null {
  const chat = getChat(userId, chatId);
  if (!chat) return null;
  const messages = getMessages(userId, chatId);
  return { chat, messages };
}

/** Match the single-chat export without materializing its message list. */
export function* streamChatJson(userId: string, chat: Chat, signal: AbortSignal): Generator<string> {
  yield '{\n  "chat": ' + JSON.stringify(chat, null, 2).replaceAll("\n", "\n  ") + ',\n  "messages": [';
  const statement = getDb().prepare(`SELECT m.* FROM messages m JOIN chats c ON m.chat_id = c.id
    WHERE m.chat_id = ? AND c.user_id = ? ORDER BY m.index_in_chat ASC`);
  let first = true;
  let chunk = "";
  try {
    for (const row of statement.iterate(chat.id, userId)) {
      signal.throwIfAborted();
      chunk += (first ? "\n    " : ",\n    ") + JSON.stringify(rowToMessage(row), null, 2).replaceAll("\n", "\n    ");
      first = false;
      if (chunk.length >= 64 * 1024) {
        yield chunk;
        chunk = "";
      }
    }
  } finally {
    statement.finalize();
  }
  yield chunk + (first ? "]\n}" : "\n  ]\n}");
}

// --- Chat Vectorization (Incremental) ---

import * as vectorizationQueue from "./vectorization-queue.service";

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

  export function stripReasoningTags(content: string): string {                                                                                                                       
    // Remove complete (closed) reasoning blocks                                                                                                                               
    let stripped = content.replace(                                                                                                                                            
      /\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/gi,                                                                                                                    
      ""                                                                                                                                                                       
    );                                                                                                                                                                         
    // Remove unclosed reasoning tags (interrupted generation)                                                                                                                 
    stripped = stripped.replace(/\s*<(think|thinking|reasoning)>[\s\S]*$/i, "");                                                                                               
    return stripped.trim();                                                                                                                                                    
  } 

interface ChatChunk {
  id: string;
  chat_id: string;
  start_message_id: string;
  end_message_id: string;
  message_ids: string[];
  content: string;
  token_count: number;
  vectorized_at: number | null;
  vector_model: string | null;
  retrieval_count: number;
  last_retrieved_at: number | null;
  message_count: number;
  message_range_start: number | null;
  message_range_end: number | null;
  created_at: number;
  updated_at: number;
}

function rowToChatChunk(row: any): ChatChunk {
  return {
    id: row.id,
    chat_id: row.chat_id,
    start_message_id: row.start_message_id,
    end_message_id: row.end_message_id,
    message_ids: JSON.parse(row.message_ids),
    content: row.content,
    token_count: row.token_count,
    vectorized_at: row.vectorized_at,
    vector_model: row.vector_model,
    retrieval_count: row.retrieval_count,
    last_retrieved_at: row.last_retrieved_at,
    message_count: row.message_count,
    message_range_start: row.message_range_start ?? null,
    message_range_end: row.message_range_end ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Get the last chunk for a chat, or null if no chunks exist.
 */
function getLastChatChunk(chatId: string): ChatChunk | null {
  const row = getDb()
    .query(
      `SELECT * FROM chat_chunks
       WHERE chat_id = ?
       ORDER BY message_range_start IS NULL ASC,
                message_range_start DESC,
                message_range_end DESC,
                id DESC
       LIMIT 1`,
    )
    .get(chatId) as any;
  return row ? rowToChatChunk(row) : null;
}

/**
 * Get all chunks for a chat.
 */
export function getChatChunks(userId: string, chatId: string): ChatChunk[] {
  const chat = getChat(userId, chatId);
  if (!chat) return [];

  const rows = getDb()
    .query(
      `SELECT * FROM chat_chunks
       WHERE chat_id = ?
       ORDER BY message_range_start IS NULL ASC,
                message_range_start ASC,
                message_range_end ASC,
                id ASC`,
    )
    .all(chatId) as any[];

  return rows.map(rowToChatChunk);
}

/**
 * Determine if we should start a new chunk based on the last chunk and new message.
 */
async function shouldStartNewChunk(lastChunk: ChatChunk, newMessage: Message, userId: string): Promise<boolean> {
  const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
  const chatMemSettings = embeddingsSvc.resolveEffectiveChatMemorySettings(
    embeddingsSvc.loadChatMemorySettings(userId),
    cfg,
  );

  const newMessageTokens = estimateTokens(`[${newMessage.is_user ? "USER" : "CHARACTER"} | ${newMessage.name}]: ${newMessage.content}`);
  const wouldExceedTarget = lastChunk.token_count + newMessageTokens > chatMemSettings.chunkTargetTokens;

  const lastMessageIds = lastChunk.message_ids;
  const lastMessages = lastMessageIds.map(id => getMessage(userId, id)).filter(Boolean) as Message[];

  // Role boundary: always split when switching between user and character
  if (lastMessages.length > 0) {
    const lastIsUser = lastMessages[0].is_user;
    if (lastIsUser !== newMessage.is_user) return true;
  }

  // Token target: split same-role chunks when exceeding target
  if (wouldExceedTarget) return true;

  // Scene break detection
  if (chatMemSettings.splitOnSceneBreaks) {
    const trimmed = newMessage.content.trimStart();
    if (/^(---|===|\*\*\*|<scene_break\s*\/?>)/i.test(trimmed)) {
      return true;
    }
  }

  // Time gap detection
  if (chatMemSettings.splitOnTimeGapMinutes > 0 && lastMessages.length > 0) {
    const lastMsg = lastMessages[lastMessages.length - 1];
    if (lastMsg.send_date && newMessage.send_date) {
      const gapMs = Math.abs(newMessage.send_date - lastMsg.send_date);
      if (gapMs > chatMemSettings.splitOnTimeGapMinutes * 60 * 1000) {
        return true;
      }
    }
  }

  // Max messages per chunk
  if (chatMemSettings.maxMessagesPerChunk > 0 && lastChunk.message_count >= chatMemSettings.maxMessagesPerChunk) {
    return true;
  }

  return false;
}

export function buildMacroEnvForChat(userId: string, chatId: string): MacroEnv | null {
  try {
    const chat = getChat(userId, chatId);
    if (!chat) return null;
    const character = chat.character_id
      ? getCharacter(userId, chat.character_id)
      : makeAssistantCharacter();
    if (!character) return null;
    const persona = isTemporaryChatMetadata(chat.metadata)
      ? null
      : resolvePersonaForChatMacros(
          userId,
          resolvePersonaOrDefault(userId),
          chat.metadata,
        );
    return buildEnv({
      character,
      persona,
      chat,
      messages: [],
      deferPresetHistory: true,
      generationType: "normal",
      userId,
      commit: false,
    });
  } catch {
    return null;
  }
}

function createChatChunk(chatId: string, messages: Message[], sanitizedContents: string[]): ChatChunk {
  const now = Math.floor(Date.now() / 1000);
  const id = uuidv4();
  const content = messages.map((m, i) =>
    `[${m.is_user ? "USER" : "CHARACTER"} | ${m.name}]: ${sanitizedContents[i] ?? ""}`
  ).join("\n");
  const tokenCount = estimateTokens(content);
  const messageIds = messages.map(m => m.id);

  getDb()
    .query(
      `INSERT INTO chat_chunks (
        id, chat_id, start_message_id, end_message_id, message_ids, content,
        token_count, message_count, message_range_start, message_range_end,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      chatId,
      messages[0].id,
      messages[messages.length - 1].id,
      JSON.stringify(messageIds),
      content,
      tokenCount,
      messages.length,
      messages[0].index_in_chat,
      messages[messages.length - 1].index_in_chat,
      now,
      now
    );

  return getDb().query("SELECT * FROM chat_chunks WHERE id = ?").get(id) as any;
}

function appendToChunk(chunkId: string, message: Message, sanitizedContent: string): void {
  const chunk = getDb().query("SELECT * FROM chat_chunks WHERE id = ?").get(chunkId) as any;
  if (!chunk) return;

  const messageIds = JSON.parse(chunk.message_ids);
  messageIds.push(message.id);

  const newContent = chunk.content + `\n[${message.is_user ? "USER" : "CHARACTER"} | ${message.name}]: ${sanitizedContent}`;
  const newTokenCount = estimateTokens(newContent);
  const now = Math.floor(Date.now() / 1000);

  getDb()
    .query(
      `UPDATE chat_chunks SET
        end_message_id = ?,
        message_ids = ?,
        content = ?,
        token_count = ?,
        message_count = ?,
        message_range_end = ?,
        updated_at = ?,
        vectorized_at = NULL,
        vector_model = NULL,
        cortex_warmup_signature = NULL,
        cortex_warmup_completed_at = NULL,
        cortex_live_attempted = 0
      WHERE id = ?`
    )
    .run(
      message.id,
      JSON.stringify(messageIds),
      newContent,
      newTokenCount,
      messageIds.length,
      message.index_in_chat,
      now,
      chunkId,
    );
}

type SalienceSnapshotRow = {
  score: number;
  score_source: string | null;
  emotional_tags: string | null;
  status_changes: string | null;
  narrative_flags: string | null;
  has_dialogue: number | null;
  has_action: number | null;
  has_internal_thought: number | null;
  word_count: number | null;
  scored_at: number;
  scored_by: string | null;
  created_at: number;
};

function snapshotSalienceByChunkContent(chatId: string): Map<string, SalienceSnapshotRow[]> {
  const rows = getDb().query(
    `SELECT cc.content,
            ms.score, ms.score_source, ms.emotional_tags, ms.status_changes,
            ms.narrative_flags, ms.has_dialogue, ms.has_action,
            ms.has_internal_thought, ms.word_count, ms.scored_at,
            ms.scored_by, ms.created_at
     FROM memory_salience ms
     JOIN chat_chunks cc ON cc.id = ms.chunk_id
     WHERE ms.chat_id = ?
     ORDER BY cc.message_range_start IS NULL ASC,
              cc.message_range_start ASC,
              cc.message_range_end ASC,
              cc.id ASC`,
  ).all(chatId) as Array<SalienceSnapshotRow & { content: string }>;

  const byContent = new Map<string, SalienceSnapshotRow[]>();
  for (const row of rows) {
    const { content, ...salience } = row;
    const bucket = byContent.get(content);
    if (bucket) bucket.push(salience);
    else byContent.set(content, [salience]);
  }
  return byContent;
}

function takeSalienceSnapshotForContent(content: string, salienceByContent: Map<string, SalienceSnapshotRow[]>): SalienceSnapshotRow | null {
  const exactBucket = salienceByContent.get(content);
  const exact = exactBucket?.shift();
  if (exact) {
    if (exactBucket && exactBucket.length === 0) salienceByContent.delete(content);
    return exact;
  }

  let prefixMatch: string | null = null;
  for (const previousContent of salienceByContent.keys()) {
    if (!content.startsWith(`${previousContent}\n[`)) continue;
    if (!prefixMatch || previousContent.length > prefixMatch.length) {
      prefixMatch = previousContent;
    }
  }
  if (!prefixMatch) return null;

  const prefixBucket = salienceByContent.get(prefixMatch);
  const prefix = prefixBucket?.shift() ?? null;
  if (prefixBucket && prefixBucket.length === 0) salienceByContent.delete(prefixMatch);
  return prefix;
}

function restoreSalienceForRebuiltChunk(chatId: string, chunk: ChatChunk, salienceByContent: Map<string, SalienceSnapshotRow[]>): void {
  // Exact matches preserve fully valid scores. Prefix matches preserve the old
  // score for an appended chunk until cortex replaces it, matching the normal
  // append path where salience remains visible while async scoring runs.
  const salience = takeSalienceSnapshotForContent(chunk.content, salienceByContent);
  if (!salience) return;

  getDb().transaction(() => {
    getDb().query(
      `INSERT INTO memory_salience
        (id, chunk_id, chat_id, score, score_source, emotional_tags, status_changes,
         narrative_flags, has_dialogue, has_action, has_internal_thought, word_count,
         scored_at, scored_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      uuidv4(), chunk.id, chatId,
      salience.score, salience.score_source,
      salience.emotional_tags ?? "[]",
      salience.status_changes ?? "[]",
      salience.narrative_flags ?? "[]",
      salience.has_dialogue ?? 0,
      salience.has_action ?? 0,
      salience.has_internal_thought ?? 0,
      salience.word_count ?? 0,
      salience.scored_at,
      salience.scored_by,
      salience.created_at,
    );
    getDb().query("UPDATE chat_chunks SET salience_score = ?, emotional_tags = ? WHERE id = ?").run(
      salience.score,
      salience.emotional_tags ?? "[]",
      chunk.id,
    );
  })();
}

/** Finalization shares the rebuild lane so an in-flight edit cannot discard it.
 * A preceding rebuild may already include the finished row; reuse that chunk. */
async function finalizeStagedMessageChunks(userId: string, chatId: string, messageId: string): Promise<void> {
  await enqueueChatPipelineTask({
    chatId,
    kind: "chunk_finalize",
    run: async () => {
      const message = getMessage(userId, messageId);
      if (!message || message.extra?.hidden === true || !message.content) return;
      if (!embeddingsSvc.isChatMemoryVectorizationEnabled(userId)) return;
      const findChunk = () => (getDb().query(
        `SELECT * FROM chat_chunks WHERE chat_id = ?
         AND (message_range_start IS NULL OR message_range_start <= ?)
         AND (message_range_end IS NULL OR message_range_end >= ?)`,
      ).all(chatId, message.index_in_chat, message.index_in_chat) as any[])
        .map(rowToChatChunk).find((candidate) => candidate.message_ids.includes(messageId));
      // Another message may have arrived while this task waited. Preserve the
      // chronological boundaries rather than appending behind a newer chunk.
      let chunk = findChunk();
      if (!chunk && (getLastChatChunk(chatId)?.message_range_end ?? -1) > message.index_in_chat) {
        await _rebuildChatChunksFromBody(userId, chatId, message.index_in_chat);
        chunk = findChunk();
      }
      if (chunk) scheduleChunkCortex(userId, chatId);
      else await updateChatChunks(userId, chatId, message);
    },
  });
}

async function updateChatChunks(userId: string, chatId: string, newMessage: Message): Promise<void> {
  // A staged reply has no text yet; updateMessage chunks it when it is finalized.
  if (newMessage.extra?.hidden === true || (!newMessage.is_user && !newMessage.content)) return;
  if (!embeddingsSvc.isChatMemoryVectorizationEnabled(userId)) return;

  const chat = getChat(userId, chatId);
  const characterId = chat?.character_id ?? null;

  // Strip "memory"-placement scripts before vectorizing; only this copy is
  // stripped, the stored message row stays intact for display.
  const memStripped = await regexScriptsSvc.applyMemoryIngestionRegex(
    userId,
    shieldMessageLiterals(newMessage.content, newMessage),
    { characterId, chatId },
  );

  const reasoningStrip = getReasoningStripOptions(userId);
  const env = contentHasMacroHints(memStripped) ? buildMacroEnvForChat(userId, chatId) : null;
  const sanitizedContent = await resolveAndSanitizeForVectorization(memStripped, env, reasoningStrip);
  const lastChunk = getLastChatChunk(chatId);

  const startNewChunk = !lastChunk || (await shouldStartNewChunk(lastChunk, newMessage, userId));
  // Sanitization and chunk-boundary resolution can outlive a settings change.
  if (!embeddingsSvc.isChatMemoryVectorizationEnabled(userId)) return;
  if (startNewChunk) {
    const newChunk = createChatChunk(chatId, [newMessage], [sanitizedContent]);
    vectorizationQueue.queueChunkVectorization(userId, chatId, newChunk.id, 5);
  } else {
    appendToChunk(lastChunk.id, newMessage, sanitizedContent);
    vectorizationQueue.queueChunkVectorization(userId, chatId, lastChunk.id, 5);
  }

  scheduleChatMemoryRefresh(userId, chatId, 8);

  scheduleChunkCortex(userId, chatId);
}

function scheduleChunkCortex(userId: string, chatId: string): void {
  // A new or revealed message can release an earlier chunk. Wait until the
  // next macrotask so message delivery finishes before Cortex starts.
  setTimeout(async () => {
    try {
      const chat = getChat(userId, chatId);
      if (!chat || !embeddingsSvc.isChatMemoryVectorizationEnabled(userId)) return;
      const cortexConfig = memoryCortex.getCortexConfig(userId);
      if (!memoryCortex.isCortexEnabledForChat(cortexConfig, chat.metadata)
        || !hasCortexStartupMessages(chatId, cortexConfig.startupMessageLag)) return;

      const endLimit = getCortexChunkEndLimit(chatId, cortexConfig.recentMessageLag);
      if (endLimit === -1) return;
      const chunks = getDb().query(`SELECT cc.* FROM chat_chunks cc
        WHERE cc.chat_id = ? AND cc.cortex_warmup_signature IS NULL AND cc.cortex_live_attempted = 0
          AND ${CORTEX_CHUNK_WITHIN_LAG}
        ORDER BY cc.message_range_start IS NULL, cc.message_range_start, cc.message_range_end, cc.id`)
        .all(chatId, endLimit, endLimit).map(rowToChatChunk);
      if (chunks.length === 0) return;

      const characterNames: string[] = [];
      const aliasMaps: Map<string, string>[] = [];
      const character = chat.character_id ? (await getCharacterAsync(userId, chat.character_id)) : null;
      if (character) {
        const names = memoryCortex.getCortexCharacterNames(character.name);
        characterNames.push(...names);
        // A shared description cannot supply aliases for just one member.
        if (names.length === 1) aliasMaps.push(memoryCortex.extractDescriptionAliases(
          names[0]!, character.description, character.personality, character.scenario,
        ));
      }
      // Group chat: add all character names + extract aliases
      if (chat.metadata?.character_ids) {
        for (const cid of chat.metadata.character_ids as string[]) {
          const c = await getCharacterAsync(userId, cid);
          if (!c) continue;
          const names = memoryCortex.getCortexCharacterNames(c.name);
          for (const name of names) if (!characterNames.includes(name)) characterNames.push(name);
          if (names.length === 1) aliasMaps.push(memoryCortex.extractDescriptionAliases(names[0]!, c.description, c.personality));
        }
      }
      // User's persona
      try {
        const persona = await resolvePersonaOrDefaultAsync(userId);
        if (persona?.name) {
          const normalized = memoryCortex.normalizeCharacterName(persona.name);
          if (!characterNames.includes(normalized)) {
            characterNames.push(normalized);
            aliasMaps.push(memoryCortex.extractDescriptionAliases(normalized, persona.description));
          }
        }
      } catch { /* non-fatal */ }
      // Merge aliases with collision detection (safe for group chats)
      const descriptionAliases = memoryCortex.mergeDescriptionAliases(...aliasMaps);

      // Resolve sidecar connection for Tier 2 features (LLM-assisted extraction).
      let sidecarConnectionId: string | undefined;

      // Resolve the provider from the connection profile for structured output injection
      let sidecarProvider: string | null = null;
      if (memoryCortex.shouldUseCortexSidecar(cortexConfig)) {
        const { resolveConnection } = require("./connections.service");
        const { getProvider } = require("../llm/registry");
        const requestedSidecarConnectionId = cortexConfig.sidecar.connectionProfileId || undefined;
        const conn = requestedSidecarConnectionId ? resolveConnection(userId, requestedSidecarConnectionId) : null;
        const provider = conn ? getProvider(conn.provider) : null;
        const apiKeyRequired = provider?.capabilities.apiKeyRequired ?? true;
        if (conn && provider && (!apiKeyRequired || conn.has_api_key)) {
          sidecarConnectionId = conn.id;
          sidecarProvider = conn.provider;
        }
      }

      // Build a generateRaw adapter. Injects structured output params (response_format /
      // responseMimeType + responseSchema) based on the provider so the LLM returns
      // valid JSON natively instead of relying on prompt engineering.
      const generateRawFn = sidecarConnectionId
        ? memoryCortex.createCortexSidecarGenerateRawAdapter({
            userId,
            sidecarProvider: sidecarProvider!,
            cortexConfig,
          })
        : undefined;

      const results = await Promise.allSettled(chunks.map((chunk) => memoryCortex.scheduleProcessChunk({
        chunkId: chunk.id,
        chatId,
        userId,
        characterId: chat.character_id,
        content: chunk.content,
        messageIds: chunk.message_ids,
        startMessageIndex: chunk.message_range_start ?? 0,
        endMessageIndex: chunk.message_range_end ?? 0,
        createdAt: chunk.created_at,
      }, characterNames, generateRawFn, sidecarConnectionId, descriptionAliases.size > 0 ? descriptionAliases : undefined)));
      for (const result of results) {
        if (result.status === "rejected") console.warn("[chats] Memory cortex processing failed:", result.reason);
      }
    } catch (err) {
      console.warn("[chats] Memory cortex processing failed:", err);
    }
  }, 0);
}

/**
 * Get vectorization status for a chat.
 */
export function getVectorizationStatus(userId: string, chatId: string): {
  totalChunks: number;
  vectorizedChunks: number;
  pendingChunks: number;
  queueStatus: any;
} {
  const chat = getChat(userId, chatId);
  if (!chat) {
    return { totalChunks: 0, vectorizedChunks: 0, pendingChunks: 0, queueStatus: {} };
  }

  const stats = getDb()
    .query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN vectorized_at IS NOT NULL THEN 1 ELSE 0 END) as vectorized
      FROM chat_chunks WHERE chat_id = ?`
    )
    .get(chatId) as any;

  return {
    totalChunks: stats?.total || 0,
    vectorizedChunks: stats?.vectorized || 0,
    pendingChunks: (stats?.total || 0) - (stats?.vectorized || 0),
    queueStatus: vectorizationQueue.getQueueStatus(),
  };
}

// ─── LTCM Config Hash — Stale Chunk Detection ────────────────

/**
 * Stamp the current LTCM config hash onto a chat's metadata.
 * Called after chunks are built/rebuilt so we can detect staleness later.
 */
async function stampChatMemoryHash(userId: string, chatId: string): Promise<void> {
  try {
    const hash = await getCurrentChatMemoryHash(userId);
    if (!hash) return;

    const chat = getChat(userId, chatId);
    if (!chat) return;
    getDb().query("UPDATE chats SET metadata = json_set(metadata, '$.ltcm_config_hash', ?) WHERE id = ? AND user_id = ?").run(hash, chatId, userId);
  } catch { /* non-fatal */ }
}

export async function getCurrentChatMemoryHash(userId: string): Promise<string | null> {
  const cfg = embeddingsSvc.loadChatMemorySettings(userId);
  const embCfg = await embeddingsSvc.getEmbeddingConfig(userId);
  if (!embCfg.enabled || !embCfg.vectorize_chat_messages) return null;

  const effective = embeddingsSvc.resolveEffectiveChatMemorySettings(cfg, embCfg);
  return embeddingsSvc.computeChatMemoryHash(effective, embCfg.model);
}

/**
 * Check if a chat's chunks are stale (compiled under different settings or code version).
 * If stale, triggers a synchronous rebuild so the current generation uses fresh data.
 *
 * Returns true if a rebuild was triggered.
 */
export async function ensureChatMemoryFresh(userId: string, chatId: string): Promise<boolean> {
  try {
    const chat = getChat(userId, chatId);
    if (!chat) return false;

    const storedHash = (chat.metadata as any)?.ltcm_config_hash;

    const currentHash = await getCurrentChatMemoryHash(userId);
    if (!currentHash) return false;

    if (storedHash === currentHash) return false;

    // Hash mismatch — chunks are stale. Rebuild.
    console.info(`[chats] LTCM config hash mismatch for chat ${chatId} (stored: ${storedHash ?? "none"}, current: ${currentHash}). Rebuilding chunks.`);
    await rebuildChatChunks(userId, chatId);
    return true;
  } catch (err) {
    console.warn("[chats] LTCM freshness check failed:", err);
    return false;
  }
}

type ChatChunkRebuildScope =
  | { kind: "full" }
  | { kind: "from_message_index"; messageIndex: number };

interface ChatChunkRebuildState {
  pending: ChatChunkRebuildScope | null;
  promise: Promise<void>;
}

/** Resolve IDs to a durable chat position. Live/hidden messages come directly
 * from messages.index_in_chat. The chunk lookup is a fallback for callers that
 * have already deleted a message but still have its stale chunk graph. */
function findEarliestAffectedMessageIndex(chatId: string, messageIds: Iterable<string>): number | null {
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return null;

  const db = getDb();
  const placeholders = ids.map(() => "?").join(",");
  const messageRows = db.query(
    `SELECT id, index_in_chat FROM messages WHERE chat_id = ? AND id IN (${placeholders})`,
  ).all(chatId, ...ids) as Array<{ id: string; index_in_chat: number }>;
  const resolvedIds = new Set(messageRows.map((row) => row.id));

  let earliest = messageRows.reduce<number | null>(
    (value, row) => value === null ? row.index_in_chat : Math.min(value, row.index_in_chat),
    null,
  );

  if (messageRows.length === ids.length) return earliest;

  const unresolvedIds = new Set(ids.filter((id) => !resolvedIds.has(id)));
  const chunkRows = db.query(
    `SELECT message_ids, message_range_start
     FROM chat_chunks
     WHERE chat_id = ?
     ORDER BY message_range_start IS NULL ASC,
              message_range_start ASC,
              message_range_end ASC,
              id ASC`,
  ).all(chatId) as Array<{ message_ids: string; message_range_start: number | null }>;
  for (const row of chunkRows) {
    let parsed: string[];
    try { parsed = JSON.parse(row.message_ids); } catch { continue; }
    const matchedIds = parsed.filter((id) => unresolvedIds.has(id));
    if (matchedIds.length === 0) continue;
    if (typeof row.message_range_start !== "number") return null;
    for (const id of matchedIds) resolvedIds.add(id);
    earliest = earliest === null
      ? row.message_range_start
      : Math.min(earliest, row.message_range_start);
  }
  // An unresolved ID could belong to an earlier part of the chat. A full
  // rebuild is the only safe fallback when its original position is unknown.
  return resolvedIds.size === ids.length ? earliest : null;
}

function snapshotSalienceForChunks(chatId: string, chunkIds: string[]): Map<string, SalienceSnapshotRow[]> {
  if (chunkIds.length === 0) return new Map();
  const placeholders = chunkIds.map(() => "?").join(",");
  const rows = getDb().query(
    `SELECT cc.content,
            ms.score, ms.score_source, ms.emotional_tags, ms.status_changes,
            ms.narrative_flags, ms.has_dialogue, ms.has_action,
            ms.has_internal_thought, ms.word_count, ms.scored_at,
            ms.scored_by, ms.created_at
     FROM memory_salience ms
     JOIN chat_chunks cc ON cc.id = ms.chunk_id
     WHERE ms.chat_id = ? AND cc.id IN (${placeholders})
     ORDER BY cc.message_range_start IS NULL ASC,
              cc.message_range_start ASC,
              cc.message_range_end ASC,
              cc.id ASC`,
  ).all(chatId, ...chunkIds) as Array<SalienceSnapshotRow & { content: string }>;

  const byContent = new Map<string, SalienceSnapshotRow[]>();
  for (const row of rows) {
    const { content, ...salience } = row;
    const bucket = byContent.get(content);
    if (bucket) bucket.push(salience);
    else byContent.set(content, [salience]);
  }
  return byContent;
}

/** One drain per chat. Pending scopes are merged while work is queued/running:
 * full dominates surgical, and surgical scopes retain the earliest position. */
const _rebuildStates = new Map<string, ChatChunkRebuildState>();

export function isChatChunkRebuildInProgress(chatId: string): boolean {
  return _rebuildStates.has(chatId);
}

function mergeChatChunkRebuildScope(
  current: ChatChunkRebuildScope | null,
  incoming: ChatChunkRebuildScope,
): ChatChunkRebuildScope {
  if (!current) return incoming;
  if (current.kind === "full" || incoming.kind === "full") return { kind: "full" };
  return {
    kind: "from_message_index",
    messageIndex: Math.min(current.messageIndex, incoming.messageIndex),
  };
}

function queueChatChunkRebuild(
  userId: string,
  chatId: string,
  scope: ChatChunkRebuildScope,
): Promise<void> {
  const existing = _rebuildStates.get(chatId);
  if (existing) {
    existing.pending = mergeChatChunkRebuildScope(existing.pending, scope);
    return existing.promise;
  }

  const state: ChatChunkRebuildState = {
    pending: scope,
    promise: Promise.resolve(),
  };
  _rebuildStates.set(chatId, state);
  state.promise = Promise.resolve()
    .then(() => drainChatChunkRebuilds(userId, chatId, state))
    .finally(() => {
      if (_rebuildStates.get(chatId) === state) _rebuildStates.delete(chatId);
    });
  return state.promise;
}

async function drainChatChunkRebuilds(
  userId: string,
  chatId: string,
  state: ChatChunkRebuildState,
): Promise<void> {
  while (state.pending) {
    await enqueueChatPipelineTask({
      chatId,
      kind: "chunk_rebuild",
      exclusive: true,
      run: async () => {
        // Consume at execution time so requests arriving while this task waits
        // behind Cortex are folded into the same rebuild.
        const scope = state.pending;
        state.pending = null;
        if (!scope) return;
        if (scope.kind === "full") {
          await _rebuildChatChunksBody(userId, chatId);
        } else {
          await _rebuildChatChunksFromBody(userId, chatId, scope.messageIndex);
          // Revealing or inserting a message can release a deferred chunk.
          scheduleChunkCortex(userId, chatId);
        }
      },
    });
  }
}

/**
 * Rebuild all chunks for a chat from scratch.
 * Used for migration or when chunk structure needs to be reset.
 *
 * Concurrent calls for the same chat are coalesced: the first runs
 * immediately, subsequent callers wait for it and then a single follow-up
 * rebuild runs to capture any changes that landed during the first.
 */
export async function rebuildChatChunks(userId: string, chatId: string): Promise<void> {
  return queueChatChunkRebuild(userId, chatId, { kind: "full" });
}

/**
 * Surgical rebuild scoped to chunks containing any of the given message IDs.
 * Chunks BEFORE the earliest affected chunk are left intact (keeping their
 * cortex_warmup_signature and salience), so a message edit no longer cascades
 * into a full-chat cortex rebuild.
 *
 * The durable message position survives deletion and chunk replacement, so an
 * overlapping request can remain surgical instead of falling back to full.
 */
export async function rebuildChatChunksFromMessages(
  userId: string,
  chatId: string,
  affectedMessageIds: Iterable<string>,
): Promise<void> {
  const messageIndex = findEarliestAffectedMessageIndex(chatId, affectedMessageIds);
  return messageIndex === null
    ? queueChatChunkRebuild(userId, chatId, { kind: "full" })
    : queueChatChunkRebuild(userId, chatId, { kind: "from_message_index", messageIndex });
}

async function _rebuildChatChunksBody(userId: string, chatId: string): Promise<void> {
  invalidateChatMemoryCache(chatId);

  // Clean up old vectors from LanceDB before wiping chat_chunks so they don't leak
  // and aren't retrieved by future LanceDB searches.
  try {
    await embeddingsSvc.deleteChatChunkEmbeddings(userId, chatId);
  } catch (err) {
    console.warn(`[chats] Failed to delete LanceDB chat_chunk vectors for chat ${chatId}:`, err);
  }

  const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
  if (!cfg.enabled || !cfg.vectorize_chat_messages) {
    getDb().query("DELETE FROM chat_chunks WHERE chat_id = ?").run(chatId);
    return;
  }

  const messages = getMessages(userId, chatId).filter(m => m.extra?.hidden !== true);
  if (messages.length === 0) {
    getDb().query("DELETE FROM chat_chunks WHERE chat_id = ?").run(chatId);
    return;
  }

  const salienceByContent = snapshotSalienceByChunkContent(chatId);
  getDb().query("DELETE FROM chat_chunks WHERE chat_id = ?").run(chatId);

  const chatMemSettings = embeddingsSvc.resolveEffectiveChatMemorySettings(
    embeddingsSvc.loadChatMemorySettings(userId),
    cfg,
  );
  await chunkAndPersistMessages(userId, chatId, messages, chatMemSettings, salienceByContent);

  // Stamp the config hash so we can detect staleness later
  stampChatMemoryHash(userId, chatId);
  scheduleChatMemoryRefresh(userId, chatId, 9);

  console.info(`[chats] Rebuilt chunks for chat ${chatId}`);
}

/**
 * Shared chunking pipeline used by both full and surgical rebuilds. Sanitizes
 * each message once, walks the standard boundary rules (role/token/scene/
 * time/max), and persists each completed chunk with restored salience and
 * a queued embedding job.
 */
async function chunkAndPersistMessages(
  userId: string,
  chatId: string,
  messages: Message[],
  chatMemSettings: embeddingsSvc.ChatMemorySettings,
  salienceByContent: Map<string, SalienceSnapshotRow[]>,
): Promise<void> {
  // A rebuild can run while a reply streams; its staged message is chunked at finalize.
  messages = messages.filter((m) => m.is_user || m.content);
  if (messages.length === 0) return;

  const targetTokens = chatMemSettings.chunkTargetTokens;
  const reasoningStrip = getReasoningStripOptions(userId);
  // Memory strip on rebuild too, else re-chunking raw messages bypasses it.
  // Scripts fetched once for the whole chat.
  const characterId = getChat(userId, chatId)?.character_id;
  const memoryScripts = regexScriptsSvc.getActiveMemoryScripts(userId, { characterId, chatId });
  const anyMessageHasMacros = messages.some((m) => contentHasMacroHints(m.content));
  const env = anyMessageHasMacros ? buildMacroEnvForChat(userId, chatId) : null;
  const sanitizedByMsgId = new Map<string, string>();
  for (const msg of messages) {
    const memStripped = memoryScripts.length > 0
      ? await regexScriptsSvc.applyRegexScripts(shieldMessageLiterals(msg.content, msg), memoryScripts, "memory", undefined, undefined, undefined, { source: "prompt_backend" })
      : shieldMessageLiterals(msg.content, msg);
    sanitizedByMsgId.set(msg.id, await resolveAndSanitizeForVectorization(memStripped, env, reasoningStrip));
  }

  let currentChunk: Message[] = [];
  let currentChunkSanitized: string[] = [];
  let currentTokens = 0;

  for (const msg of messages) {
    const sanitizedContent = sanitizedByMsgId.get(msg.id) ?? "";
    const msgTokens = estimateTokens(`[${msg.is_user ? "USER" : "CHARACTER"} | ${msg.name}]: ${sanitizedContent}`);
    const wouldExceedTarget = currentTokens + msgTokens > targetTokens;

    let forceNewChunk = false;

    // Role boundary: split when switching between user and character messages
    if (currentChunk.length > 0 && currentChunk[0].is_user !== msg.is_user) {
      forceNewChunk = true;
    }

    // Token target: split when chunk would exceed target (same-role consecutive messages)
    if (currentChunk.length > 0 && wouldExceedTarget) {
      forceNewChunk = true;
    }

    // Scene break detection
    if (chatMemSettings.splitOnSceneBreaks && currentChunk.length > 0) {
      const trimmed = msg.content.trimStart();
      if (/^(---|===|\*\*\*|<scene_break\s*\/?>)/i.test(trimmed)) {
        forceNewChunk = true;
      }
    }

    // Time gap detection
    if (chatMemSettings.splitOnTimeGapMinutes > 0 && currentChunk.length > 0) {
      const lastMsg = currentChunk[currentChunk.length - 1];
      if (lastMsg.send_date && msg.send_date) {
        const gapMs = Math.abs(msg.send_date - lastMsg.send_date);
        if (gapMs > chatMemSettings.splitOnTimeGapMinutes * 60 * 1000) {
          forceNewChunk = true;
        }
      }
    }

    // Max messages per chunk
    if (chatMemSettings.maxMessagesPerChunk > 0 && currentChunk.length >= chatMemSettings.maxMessagesPerChunk) {
      forceNewChunk = true;
    }

    if (forceNewChunk) {
      const chunk = createChatChunk(chatId, currentChunk, currentChunkSanitized);
      restoreSalienceForRebuiltChunk(chatId, chunk, salienceByContent);
      vectorizationQueue.queueChunkVectorization(userId, chatId, chunk.id, 3);
      currentChunk = [];
      currentChunkSanitized = [];
      currentTokens = 0;
    }

    currentChunk.push(msg);
    currentChunkSanitized.push(sanitizedContent);
    currentTokens += msgTokens;
  }

  if (currentChunk.length > 0) {
    const chunk = createChatChunk(chatId, currentChunk, currentChunkSanitized);
    restoreSalienceForRebuiltChunk(chatId, chunk, salienceByContent);
    vectorizationQueue.queueChunkVectorization(userId, chatId, chunk.id, 3);
  }
}

/**
 * Surgical rebuild: resolve the first affected chunk from a durable message
 * position, keep every earlier chunk intact, and re-chunk the remaining
 * messages. Preserved chunks retain their Cortex signatures and vectors.
 */
async function _rebuildChatChunksFromBody(userId: string, chatId: string, fromMessageIndex: number): Promise<void> {
  invalidateChatMemoryCache(chatId);

  const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
  if (!cfg.enabled || !cfg.vectorize_chat_messages) {
    // Without embeddings, chunks have no purpose — fall back to the full
    // rebuild path which handles the disabled-embeddings drop cleanly.
    return _rebuildChatChunksBody(userId, chatId);
  }

  const allChunks = getDb()
    .query(
      `SELECT * FROM chat_chunks
       WHERE chat_id = ?
       ORDER BY message_range_start IS NULL ASC,
                message_range_start ASC,
                message_range_end ASC,
                id ASC`,
    )
    .all(chatId) as Array<{
      id: string;
      message_range_start: number | null;
      message_range_end: number | null;
    }>;

  if (
    allChunks.length === 0
    || allChunks.some((chunk) => (
      typeof chunk.message_range_start !== "number"
      || typeof chunk.message_range_end !== "number"
    ))
  ) {
    return _rebuildChatChunksBody(userId, chatId);
  }

  let fromIdx = allChunks.findIndex((chunk) => chunk.message_range_end! >= fromMessageIndex);
  if (fromIdx < 0) {
    // A newly unhidden/appended message can sit beyond every stored range. Drop
    // the last chunk too so normal boundary rules decide whether it can append.
    fromIdx = allChunks.length - 1;
  }

  if (fromIdx <= 0) {
    // Preserving nothing is equivalent to a full rebuild.
    return _rebuildChatChunksBody(userId, chatId);
  }

  const lastPreserved = allChunks[fromIdx - 1];
  const discardedChunkIds = allChunks.slice(fromIdx).map((c) => c.id);

  const allMessages = getMessages(userId, chatId).filter((m) => m.extra?.hidden !== true);
  const messagesToChunk = allMessages.filter(
    (message) => message.index_in_chat > lastPreserved.message_range_end!,
  );

  const salienceByContent = snapshotSalienceForChunks(chatId, discardedChunkIds);

  try {
    await embeddingsSvc.deleteChatChunkEmbeddings(userId, chatId, discardedChunkIds);
  } catch (err) {
    console.warn(`[chats] Failed to delete LanceDB chat_chunk vectors for chat ${chatId}:`, err);
  }

  const placeholders = discardedChunkIds.map(() => "?").join(",");
  getDb().query(`DELETE FROM chat_chunks WHERE id IN (${placeholders})`).run(...discardedChunkIds);

  if (messagesToChunk.length === 0) {
    stampChatMemoryHash(userId, chatId);
    scheduleChatMemoryRefresh(userId, chatId, 9);
    console.info(`[chats] Surgically rebuilt chat ${chatId}: dropped ${discardedChunkIds.length} trailing chunks (no replacement messages)`);
    return;
  }

  const chatMemSettings = embeddingsSvc.resolveEffectiveChatMemorySettings(
    embeddingsSvc.loadChatMemorySettings(userId),
    cfg,
  );
  await chunkAndPersistMessages(userId, chatId, messagesToChunk, chatMemSettings, salienceByContent);

  stampChatMemoryHash(userId, chatId);
  scheduleChatMemoryRefresh(userId, chatId, 9);

  console.info(`[chats] Surgically rebuilt chat ${chatId}: ${discardedChunkIds.length} chunks → re-chunked ${messagesToChunk.length} messages (${fromIdx} chunks preserved)`);
}

function finishChatUpdate(userId: string, id: string, result: ChatUpdateResult | null): Chat | null {
  if (!result) return null;
  const { before: existing, after: updated } = result;
  if (!result.changed) return updated;
  const changedFields = diffChatChangedFields(existing, updated);
  eventBus.emit(EventType.CHAT_CHANGED, { chat: updated, changedFields }, userId);

  // Detect avatar switches and emit specific events for theme resampling / extensions.
  if (updated.metadata?.group === true) {
    const oldByCharacter = isPlainObject(existing.metadata?.group_active_avatar_ids)
      ? existing.metadata.group_active_avatar_ids
      : {};
    const newByCharacter = isPlainObject(updated.metadata?.group_active_avatar_ids)
      ? updated.metadata.group_active_avatar_ids
      : {};
    const characterIds = new Set([...Object.keys(oldByCharacter), ...Object.keys(newByCharacter)]);
    for (const characterId of characterIds) {
      if (oldByCharacter[characterId] === newByCharacter[characterId]) continue;
      eventBus.emit(EventType.CHARACTER_AVATAR_CHANGED, {
        chatId: id,
        characterId,
        imageId: typeof newByCharacter[characterId] === "string" ? newByCharacter[characterId] : null,
      }, userId);
    }
  } else {
    const oldAvatarId = existing.metadata?.active_avatar_id as string | undefined;
    const newAvatarId = updated.metadata?.active_avatar_id as string | undefined;
    if (oldAvatarId !== newAvatarId) {
      eventBus.emit(EventType.CHARACTER_AVATAR_CHANGED, {
        chatId: id,
        characterId: updated.character_id,
        imageId: newAvatarId || null,
      }, userId);
    }
  }

  return updated;
}

export async function updateChatAsync(userId: string, id: string, input: UpdateChatInput, opts: { touchUpdatedAt?: boolean } = {}): Promise<Chat | null> {
  const result = await executeDatabaseOperation<ChatUpdateResult | null>({ kind: "chat-mutation", mutation: { action: "update", userId, id, input, ...opts } });
  return finishChatUpdate(userId, id, result);
}
export async function mergeChatMetadataAsync(userId: string, id: string, partial: Record<string, any>, opts: ChatMetadataMergeOptions = {}): Promise<Chat | null> {
  const result = await executeDatabaseOperation<ChatUpdateResult | null>({ kind: "chat-mutation", mutation: { action: "merge", userId, id, partial, ...opts } });
  return finishChatUpdate(userId, id, result);
}
export async function removeGroupMemberAsync(userId: string, chatId: string, characterId: string): Promise<Chat | null> {
  const result = await executeDatabaseOperation<ChatUpdateResult | null>({ kind: "chat-mutation", mutation: { action: "remove-group-member", userId, id: chatId, characterId } });
  return finishChatUpdate(userId, chatId, result);
}

export async function setWorldBookAttachmentAsync(userId: string, chatId: string, bookId: string, attached: boolean) {
  const result = await executeDatabaseOperation<ChatUpdateResult | null>({
    kind: "chat-mutation", mutation: { action: "set-world-book-attachment", userId, id: chatId, bookId, attached },
  });
  if (!result) return null;
  finishChatUpdate(userId, chatId, result);
  return { chat: result.after, changed: result.changed };
}
