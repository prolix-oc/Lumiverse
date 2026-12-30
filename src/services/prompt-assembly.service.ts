import { readGenerationVariableSeed } from "../db/swipe-variable-state";
import { CHAT_HISTORY_KEY, isChatHistoryMessage } from "../llm/chat-history";
import { omitDisabledPenalties } from "../llm/generation-parameters";
import { openRouterHistoryReasoning } from "../llm/providers/openrouter-continuation";
import { isGeminiHelium, supportsGeminiXhigh } from "../shared/gemini-model";
import { zaiRequiresThinking } from "../shared/zai-model";
import { uuidv4 } from "../utils/uuid";
import { withVariableValues } from "../utils/variable-checkpoint";
import {
  getTextContent,
  type LlmMessage,
  type AssemblyContext,
  type AssemblyResult,
  type AssemblyBreakdownEntry,
  type GenerationType,
  type ActivatedWorldInfoEntry,
  type MemoryStats,
  type DatabankStats,
  type ContextClipStats,
  EditAndSendContextError,
} from "../llm/types";
import {
  resolveCounter,
  APPROXIMATE_TOKENIZER_NAME,
  warmTokenizerForModel,
  tokenizerRuntime,
  type TokenCounterMetrics,
} from "./tokenizer.service";
import type {
  PromptBlock,
  PromptBehavior,
  CompletionSettings,
  SamplerOverrides,
  CustomBody,
  AuthorsNote,
  AdvancedSettings,
  PromptVariableValue,
  PromptVariableValues,
} from "../types/preset";
import type { WorldInfoCache, WorldBookEntry } from "../types/world-book";
import type { Character } from "../types/character";
import { getEffectiveCharacterName, makeAssistantCharacter } from "../types/character";
import type { Persona } from "../types/persona";
import type { Chat } from "../types/chat";
import { isNoPresetChatMetadata, isTemporaryChatMetadata } from "../types/chat";
import type { Message, MessageAttachment } from "../types/message";
import type { Preset } from "../types/preset";
import type { ConnectionProfile } from "../types/connection-profile";
import {
  normalizeGuidedGenerations,
  type GuidedGeneration,
} from "./guided-generations";
import {
  evaluate,
  buildEnv,
  cloneEnv,
  resolveGroupCharacterNames,
  registry,
  initMacros,
  withPromptBlockContext,
  restoreLiteralBraces,
} from "../macros";
import type { AstNode, MacroEnv, OwnedPresetHistory } from "../macros/types";
import { parse } from "../macros/MacroParser";
import { withJsonBlocksProtected } from "../macros/json-blocks";
import { shieldMessageLiterals } from "../macros/message-literals";
import { coercePromptVariable } from "../utils/prompt-variable-values";
import { readMessageRevision } from "../utils/message-revision";
import {
  isClaudeOpusAtLeast,
  supportsClaudeOpusXhigh,
} from "../utils/claude-model";
import { createActivationInputSnapshot } from "../utils/regex-activation-inputs";
import { maskWorldInfoScanExclusions } from "../utils/world-info-scan-exclusion";
import {
  activateWorldInfo,
  applyWorldInfoGroupLogic,
  createWorldInfoActivationScanCache,
  estimateWorldInfoEntryTokens,
  finalizeActivatedWorldInfoEntries,
  materializeWorldInfoCache,
  primeWorldInfoActivationScanCache,
  type WiState,
  type WorldInfoSettings,
  type FinalizedWorldInfoEntries,
  normalizeWorldInfoSettings,
} from "./world-info-activation.service";
import { orderWorldInfoForOutput, sortForInsertion } from "./world-info-output-order";
import { resolveChatGenerationConnection } from "./generation/connection-resolution";
import { getMessageRole } from "../utils/message-role";
import {
  worldInfoInterceptorChain,
  type WorldInfoInterceptorMessageDTO,
  type WorldInfoRuntimePlacementDTO,
} from "../spindle/world-info-interceptor";
import {
  resolvePresetSourceOwner,
  OwnedMacroResultError,
  type PresetPromptOwner,
} from "../spindle/macro-interceptor";
import { buildWorldInfoCaptureMap } from "../spindle/world-info-capture";
import {
  getSourceMessageMetadata,
  stampSourceMessageMetadata,
} from "../spindle/source-message-metadata";
import * as chatsSvc from "./chats.service";
import { stripReasoningTags, buildMacroEnvForChat } from "./chats.service";
import { getMcpInlineTools } from "./council/mcp-tools";
import {
  contentHasMacroHints,
  resolveAndSanitizeForVectorization,
} from "./vectorization-content.service";
import {
  stripDetailsBlocks as _stripDetailsBlocks,
  stripLoomTags as _stripLoomTags,
  stripHtmlFormattingTags as _stripHtmlFormattingTags,
  collapseExcessiveNewlines as _collapseExcessiveNewlines,
  sanitizeForVectorization,
  type SanitizeOptions,
} from "../utils/content-sanitizer";
import { healFormattingArtifacts } from "../utils/format-healing";
import {
  getReasoningStripOptions,
  hasReasoningDelimiters,
  resolveReasoningDelimiters,
} from "../utils/reasoning-strip";
import * as charactersSvc from "./characters.service";
import * as personasSvc from "./personas.service";
import * as globalAddonsSvc from "./global-addons.service";
import { applyPersonaAddonStates, getChatPersonaAddonStates } from "./persona-addon-states";
import * as connectionsSvc from "./connections.service";
import * as presetsSvc from "./presets.service";
import * as worldBooksSvc from "./world-books.service";
import * as settingsSvc from "./settings.service";
import * as packsSvc from "./packs.service";
import * as embeddingsSvc from "./embeddings.service";
import {
  loadWorldBookVectorSettings,
  type WorldBookVectorSettings,
} from "./world-book-vector-settings.service";
import {
  getResolvedVectorStoreConfig,
  type VectorStoreConfig,
} from "./vector-store-config.service";
import { isWorldBookEntryVectorSearchReady } from "./world-book-vector-state";
import * as imagesSvc from "./images.service";
import * as audioSvc from "./audio.service";
import * as presetProfilesSvc from "./preset-profiles.service";
import * as councilProfilesSvc from "./council/council-profiles.service";
import { readCachedChatMemory } from "./chat-memory-cache.service";
import { capturePresetHistory, type PresetHistorySnapshot } from "../types/preset-history";
import { deduplicateWorldInfoEntries } from "./world-info-dedup.service";
import * as memoryCortex from "./memory-cortex";
import { buildEmotionalContext } from "./memory-cortex";
import { buildCortexHistoryPlan, selectCortexHistoryMessages, type CortexHistoryPlan } from "./memory-cortex/history-replacement";
import { filterCortexMemoriesForPrompt } from "./memory-cortex/prompt-memory-filter";
import { filterLinkedCortexByDistance, passesMemoryDistanceThreshold } from "./chat-memory-distance";
import { scheduleCortexPromptWarm } from "./cortex-prompt-warm.service";
import type { CortexWarmJob } from "./cortex-warm-worker";
import * as databankSvc from "./databank";
import { getCharacterDatabankIds } from "../utils/character-databanks";
import { getSidecarSettings } from "./sidecar-settings.service";
import { getChatBackgroundSignal, trackChatBackgroundTask } from "./chat-background.service";
import * as regexScriptsSvc from "./regex-scripts.service";
import { applyPromptActivations } from "./prompt-activation.service";
import { createPromptAssemblyProfiler } from "./prompt-assembly-profiler";
import { rankVectorWorldInfoCandidatesInWorker } from "./world-info-vector-ranking-worker-host";
import {
  buildWorldInfoLexicalQueryBatches,
  getWorldInfoVectorCandidateRecallLimit,
  type VectorActivatedEntry,
  type VectorRetrievalTraceEntry,
  type WorldInfoVectorQueryScope,
  type VectorWorldInfoRetrievalResult,
} from "./world-info-vector-ranking";
import {
  collectWorldInfoSources,
  getGroupCardMode,
  type BookSource,
} from "./world-info-sources.service";
import { promptBlockMatchesCharacterTags } from "../utils/prompt-block-character-tags";
import {
  captureInlineWebSearchContextSlot,
  stripInlineWebSearchContextSlot,
} from "./inline-web-search";
import {
  isGenuinelyNewChat,
  resolveNewChatPromptConfig,
  resolvePromptBehavior,
  shouldInjectEmptySendNudge,
  shouldInjectGroupNudge,
} from "./prompt-behavior";

export type {
  VectorActivatedEntry,
  VectorRetrievalTraceEntry,
  VectorRetrievalTraceStage,
  VectorScoreBreakdown,
} from "./world-info-vector-ranking";

// ---------------------------------------------------------------------------
// Chat history and World Info identity markers
// ---------------------------------------------------------------------------
// LlmMessages that originate from the user's chat history or standalone World
// Info entries are tagged with source properties. Downstream consumers (regex
// script depth filters, tokenizer breakdown snapshots, Spindle interceptors)
// use these tags to identify source messages regardless of where they end up in
// the final assembled array, since later insertions/merges can shift positions
// and even break contiguity.
//
// The tag is preserved by every mutation that uses object spread
// (`{ ...result[i], content: ... }`). The merge function — which constructs
// new message objects without spreading — is updated to preserve the tag
// explicitly.
//
// Tag is a regular string property to survive worker structured cloning.
// Providers explicitly destructure {role, content} when building
// outbound requests, so the tag never leaks to the LLM.

const CORTEX_HISTORY_SUMMARY_KEY = "__cortexHistorySummary";
const WORLD_INFO_KEY = "__worldInfoSource";
const RUNTIME_WORLD_INFO_PLACEMENT_KEY = "__runtimeWorldInfoPlacementId";
const SOURCE_ID_KEY = "__sourceMessageId";
const SOURCE_INDEX_KEY = "__sourceIndexInChat";
const CONTEXT_ANCHOR_PROTECTED_KEY = "__contextAnchorProtected";
const PRESERVE_DISPLAY_REASONING_DELIMS_KEY =
  "__preserveDisplayReasoningDelimiters";
const CONTINUE_NUDGE_KEY = "__continueNudge";
const OPAQUE_MACRO_OUTPUT_KEY = "__opaqueMacroOutput";

function markAsOpaqueMacroOutput(msg: LlmMessage): LlmMessage {
  (msg as any)[OPAQUE_MACRO_OUTPUT_KEY] = true;
  return msg;
}

export function isOpaqueMacroOutputMessage(msg: LlmMessage): boolean {
  return (msg as any)[OPAQUE_MACRO_OUTPUT_KEY] === true;
}

function clearOpaqueMacroOutput(msg: LlmMessage): void {
  if (OPAQUE_MACRO_OUTPUT_KEY in (msg as any)) {
    delete (msg as any)[OPAQUE_MACRO_OUTPUT_KEY];
  }
}

function markAsChatHistory(
  msg: LlmMessage,
  source?: { id: string; index_in_chat: number; metadata?: unknown },
  contextAnchorProtected = false,
): LlmMessage {
  (msg as any)[CHAT_HISTORY_KEY] = true;
  if (contextAnchorProtected) {
    (msg as any)[CONTEXT_ANCHOR_PROTECTED_KEY] = true;
  }
  if (source) {
    (msg as any)[SOURCE_ID_KEY] = source.id;
    (msg as any)[SOURCE_INDEX_KEY] = source.index_in_chat;
    stampSourceMessageMetadata(msg, source.metadata);
  }
  return msg;
}

function isContextAnchorProtected(msg: LlmMessage): boolean {
  return (msg as any)[CONTEXT_ANCHOR_PROTECTED_KEY] === true;
}

function markAsWorldInfoEntry(msg: LlmMessage): LlmMessage {
  (msg as any)[WORLD_INFO_KEY] = true;
  return msg;
}

function markRuntimeWorldInfoPlacement(
  msg: LlmMessage,
  entryId: string,
): LlmMessage {
  markAsWorldInfoEntry(msg);
  (msg as any)[RUNTIME_WORLD_INFO_PLACEMENT_KEY] = entryId;
  return msg;
}

function getRuntimeWorldInfoPlacementId(
  msg: LlmMessage,
): string | undefined {
  const value = (msg as any)[RUNTIME_WORLD_INFO_PLACEMENT_KEY];
  return typeof value === "string" ? value : undefined;
}

export function isWorldInfoEntryMessage(msg: LlmMessage): boolean {
  return (msg as any)[WORLD_INFO_KEY] === true;
}

export function getSourceMessageId(msg: LlmMessage): string | undefined {
  const v = (msg as any)[SOURCE_ID_KEY];
  return typeof v === "string" ? v : undefined;
}

export function getSourceIndexInChat(msg: LlmMessage): number | undefined {
  const v = (msg as any)[SOURCE_INDEX_KEY];
  return typeof v === "number" ? v : undefined;
}

export { getSourceMessageMetadata, isChatHistoryMessage };

/**
 * Native reasoning is persisted separately from the display-only `extra.reasoning`
 * string. Keeping the carrier name and opaque payload lets prompt history replay
 * what the provider actually returned instead of converting it into CoT tags.
 */
function getStoredReasoningCarrier(message: Message, connection?: ConnectionProfile | null): Pick<
  LlmMessage,
  "reasoning_content" | "thinking_blocks" | "reasoning_details" | "thought_signature"
> {
  if (getMessageRole(message) !== "assistant") return {};
  const carrier = message.extra?.reasoningCarrier;
  if (!carrier || typeof carrier !== "object" || Array.isArray(carrier)) {
    return {};
  }

  const value = carrier as Record<string, unknown>;
  if (
    value.type === "thinking_blocks" &&
    Array.isArray(value.blocks) &&
    value.blocks.length > 0
  ) {
    return { thinking_blocks: value.blocks as LlmMessage["thinking_blocks"] };
  }
  if (
    value.type === "reasoning_details" &&
    Array.isArray(value.details) &&
    value.details.length > 0
  ) {
    const details = openRouterHistoryReasoning(value.details as Record<string, unknown>[], connection, {
      provider: value.provider ?? message.extra?.generationMetrics?.provider,
      model: value.model ?? message.extra?.generationMetrics?.model,
    });
    return {
      ...(details.length ? { reasoning_details: details } : {}),
    };
  }
  if (
    value.type === "reasoning_content" &&
    typeof value.content === "string" &&
    value.content.length > 0
  ) {
    return { reasoning_content: value.content };
  }
  if (
    value.type === "gemini_thought_signature" &&
    typeof value.signature === "string" &&
    value.signature.length > 0
  ) {
    return { thought_signature: value.signature };
  }
  return {};
}

function hasNativeReasoningCarrier(message: LlmMessage): boolean {
  return Boolean(
      message.reasoning_content ||
      message.thinking_blocks?.length ||
      message.reasoning_details?.length ||
      message.thought_signature,
  );
}

function omitNativeReasoningCarrier(message: LlmMessage): LlmMessage {
  const { reasoning_content, thinking_blocks, reasoning_details, thought_signature, ...withoutCarrier } =
    message;
  return withoutCarrier;
}

function markPreserveDisplayReasoningDelimiters(msg: LlmMessage): LlmMessage {
  (msg as any)[PRESERVE_DISPLAY_REASONING_DELIMS_KEY] = true;
  return msg;
}

export function shouldPreserveDisplayReasoningDelimiters(
  msg: LlmMessage,
): boolean {
  return (msg as any)[PRESERVE_DISPLAY_REASONING_DELIMS_KEY] === true;
}

function isHistorySliceItem(message: LlmMessage): boolean {
  return isChatHistoryMessage(message) || message.__isHistoryPrefix === true || message.__isHistoryItem === true;
}

export function resolveChatHistoryInsertionIndex(
  messages: LlmMessage[],
  depth: number,
  fallbackIndex = messages.length,
): number {
  const clampedDepth = Math.max(0, depth);
  const historyIndices: number[] = [];

  for (let i = 0; i < messages.length; i++) {
    if (isHistorySliceItem(messages[i])) historyIndices.push(i);
  }

  if (historyIndices.length === 0) return fallbackIndex;

  const offsetFromStart = Math.max(0, historyIndices.length - clampedDepth);
  if (offsetFromStart >= historyIndices.length) {
    return historyIndices[historyIndices.length - 1] + 1;
  }

  return historyIndices[offsetFromStart];
}

// Assembly-local, including object spreads made by prompt regex and completion settings.
const sliceDepth = Symbol("sliceDepth");
type SliceBlock = LlmMessage & { [sliceDepth]?: number };

export function insertBlocksIntoTaggedHistory(
  messages: LlmMessage[],
  blocks: Array<
    Pick<LlmMessage, "role" | "content"> & {
      depth: number;
      worldInfo?: boolean;
      opaque?: boolean;
    }
  >,
  retainSliceDepth = false,
): void {
  const tagged = blocks.map(block => {
    const message: SliceBlock = { role: block.role, content: block.content };
    if (block.worldInfo) markAsWorldInfoEntry(message);
    if (block.opaque) {
      markAsOpaqueMacroOutput(message);
      if (retainSliceDepth) message[sliceDepth] = block.depth;
    }
    return { message, depth: block.depth };
  });
  placeHistoryBlocks(messages, tagged);
}

function placeHistoryBlocks(
  messages: LlmMessage[],
  blocks: { message: LlmMessage; depth: number }[],
  fallbackIndex = messages.length,
): void {
  // Resolve every boundary before splicing, then insert from the last boundary
  // back so earlier indices stay valid. Within one boundary the later block goes
  // in first, so blocks sharing a boundary keep their prompt_order sequence.
  const placements = blocks.map((block, order) => ({
    block,
    order,
    insertAt: resolveChatHistoryInsertionIndex(messages, block.depth, fallbackIndex),
  }));
  placements.sort((a, b) => b.insertAt - a.insertAt || b.order - a.order);
  for (const { block, insertAt } of placements) {
    messages.splice(insertAt, 0, block.message);
  }
}

export interface RuntimeWorldInfoChatPlacementEntry {
  readonly id: string;
  content: string;
  readonly entryLabel: string;
  readonly orderValue: number;
  readonly placement: Extract<WorldInfoRuntimePlacementDTO, { type: "chat_depth" }>;
}

export function buildRuntimeWorldInfoChatPlacements(
  entries: readonly WorldBookEntry[],
  placementByEntryId: ReadonlyMap<
    string,
    WorldInfoRuntimePlacementDTO
  >,
  activationOrderById?: ReadonlyMap<string, number>,
): RuntimeWorldInfoChatPlacementEntry[] {
  const selected = entries.filter(e => placementByEntryId.get(e.id)?.type === "chat_depth");
  return sortForInsertion(selected, activationOrderById).map(entry => ({
    id: entry.id,
    content: entry.content,
    entryLabel: getRuntimeWorldInfoEntryLabel(entry),
    orderValue: entry.order_value,
    placement: placementByEntryId.get(entry.id) as RuntimeWorldInfoChatPlacementEntry["placement"],
  }));
}

function placeRuntimeWorldInfoIntoTaggedHistory(
  messages: LlmMessage[],
  entries: readonly RuntimeWorldInfoChatPlacementEntry[],
  messageByEntryId: ReadonlyMap<string, LlmMessage>,
  fallbackIndex = messages.length,
): void {
  const historySequence = new Set<LlmMessage>(
    messages.filter(isHistorySliceItem),
  );
  const emptyHistoryFallback = Math.max(
    0,
    Math.min(Math.trunc(fallbackIndex), messages.length),
  );

  for (const entry of entries) {
    const sequenceIndices: number[] = [];
    for (let index = 0; index < messages.length; index++) {
      if (historySequence.has(messages[index])) sequenceIndices.push(index);
    }

    const sequenceLength = sequenceIndices.length;
    // Preserve sequential Array.splice semantics. Entries inserted earlier in
    // this loop become part of the sequence used to place later entries.
    const spliceStart =
      entry.placement.direction === "from_start"
        ? entry.placement.depth
        : sequenceLength - entry.placement.depth;
    // Array.splice treats a negative start as an offset from the current end.
    const boundary =
      spliceStart < 0
        ? Math.max(sequenceLength + spliceStart, 0)
        : Math.min(spliceStart, sequenceLength);
    const insertAt =
      sequenceLength === 0
        ? emptyHistoryFallback
        : boundary === sequenceLength
          ? sequenceIndices[sequenceLength - 1] + 1
          : sequenceIndices[boundary];
    const message = messageByEntryId.get(entry.id);
    if (!message) continue;
    markRuntimeWorldInfoPlacement(message, entry.id);
    messages.splice(insertAt, 0, message);
    historySequence.add(message);
  }
}

/**
 * Apply prompt-local placement relative to tagged chat history.
 */
export function insertRuntimeWorldInfoIntoTaggedHistory(
  messages: LlmMessage[],
  entries: readonly RuntimeWorldInfoChatPlacementEntry[],
  fallbackIndex = messages.length,
  includeInHistory = false,
): void {
  const messageByEntryId = new Map<string, LlmMessage>();
  for (const entry of entries) {
    const message: LlmMessage = {
      role: entry.placement.role,
      content: entry.content,
      ...(includeInHistory ? { __isHistoryItem: true } : {}),
    };
    if (entry.placement.owned) markAsOpaqueMacroOutput(message);
    messageByEntryId.set(entry.id, message);
  }
  placeRuntimeWorldInfoIntoTaggedHistory(
    messages,
    entries,
    messageByEntryId,
    fallbackIndex,
  );
}

/**
 * Reapply placement after context clipping changes the selected history.
 */
export function repositionRuntimeWorldInfoInTaggedHistory(
  messages: LlmMessage[],
  entries: readonly RuntimeWorldInfoChatPlacementEntry[],
): void {
  const blocks: { message: LlmMessage; depth: number }[] = [];
  const entryIds = new Set(entries.map((entry) => entry.id));
  const messageByEntryId = new Map<string, LlmMessage>();
  let fallbackIndex = messages.length;
  let write = 0;
  for (let read = 0; read < messages.length; read++) {
    const message: SliceBlock = messages[read];
    if (message[sliceDepth] !== undefined) {
      blocks.push({ message, depth: message[sliceDepth] });
      delete message[sliceDepth];
      fallbackIndex = Math.min(fallbackIndex, write);
      continue;
    }
    const entryId = getRuntimeWorldInfoPlacementId(message);
    if (entryId && entryIds.has(entryId)) {
      if (messageByEntryId.size === 0) fallbackIndex = write;
      messageByEntryId.set(entryId, message);
      continue;
    }
    messages[write++] = message;
  }
  if (!messageByEntryId.size && !blocks.length) return;
  messages.length = write;
  if (messageByEntryId.size) {
    placeRuntimeWorldInfoIntoTaggedHistory(messages, entries, messageByEntryId, fallbackIndex);
  }
  // Risu inserts depth lore before slicing. Surviving boundaries count those entries too.
  if (blocks.length) placeHistoryBlocks(messages, blocks, fallbackIndex);
}

function getRuntimeWorldInfoEntryLabel(
  entry: Pick<WorldBookEntry, "id" | "comment" | "key" | "keysecondary">,
): string {
  const comment = entry.comment?.trim();
  if (comment) return comment;
  const keys = [...(entry.key ?? []), ...(entry.keysecondary ?? [])]
    .map((key) => key.trim())
    .filter(Boolean);
  return keys.length > 0
    ? keys.join(", ")
    : `(unnamed entry ${entry.id.slice(0, 8)})`;
}

// ---------------------------------------------------------------------------
// Cooperative cancellation helper
// ---------------------------------------------------------------------------
// Assembly runs several synchronous CPU-bound phases (macro evaluation across
// 20+ blocks, Aho-Corasick keyword scanning, context-budget tokenization) that
// would otherwise monopolise the event loop on constrained runtimes (Termux,
// low-end mobile). Without periodic macrotask yields, a user's `/generate/stop`
// HTTP request queues behind the work and the stop button feels dead.
//
// `yieldAndCheckAbort` performs a setTimeout(0) macrotask yield so Bun's HTTP
// dispatcher can land a pending stop request on the AbortController, then
// checks the signal. Cheap: roughly one event-loop tick per call (~0ms on
// desktop, few-ms on Termux). Call at phase boundaries and inside tight loops.
async function yieldAndCheckAbort(signal?: AbortSignal): Promise<void> {
  await new Promise<void>((r) => setTimeout(r, 0));
  if (signal?.aborted)
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

const REGEX_APPEND_ITEM_MAX = 10_000;
const REGEX_APPEND_TOTAL_MAX = 50_000;

/** Read the client-selected, chat-invisible appendix attached to a user turn. */
export function getAssociativeRegexAppend(extra: Record<string, any> | null | undefined): string {
  const raw = extra?.associative_regex_append;
  if (!Array.isArray(raw)) return "";
  const parts: string[] = [];
  let total = 0;
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== "object" || typeof item.content !== "string") continue;
    const content = item.content.trim().slice(0, REGEX_APPEND_ITEM_MAX);
    if (!content) continue;
    const remaining = REGEX_APPEND_TOTAL_MAX - total;
    if (remaining <= 0) break;
    const bounded = content.slice(0, remaining);
    parts.push(bounded);
    total += bounded.length;
  }
  return parts.join("\n");
}

function appendAssociativeRegexContext(content: string, msg: Message): string {
  if (!msg.is_user) return content;
  const appendix = getAssociativeRegexAppend(msg.extra);
  return appendix ? `${content}\n\n${appendix}` : content;
}

/** True when assemblePrompt is executing inside the prompt-assembly worker
 *  isolate (flag set by prompt-assembly-worker.ts at module load). */
function runningInAssemblyWorker(): boolean {
  return (
    (globalThis as { __LUMIVERSE_ASSEMBLY_WORKER?: boolean })
      .__LUMIVERSE_ASSEMBLY_WORKER === true
  );
}

function normalizeWorldInfoOutletName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Strip whitespace-only text parts from any multipart message. Strict providers
 * (Anthropic, some OpenAI-compat) reject text content blocks that contain only
 * whitespace; filtering at the assembly boundary keeps every downstream provider
 * safe without per-provider defensive code.
 *
 * If a multipart message ends up with zero parts after filtering (all text was
 * blank and no media survived), the message is collapsed to a string so the
 * outbound request at least carries an empty-but-valid content field.
 */
function stripEmptyTextParts(result: LlmMessage[]): void {
  let write = 0;
  for (let read = 0; read < result.length; read++) {
    const msg = result[read];

    if (typeof msg.content === "string") {
      // The owner slices tagged depth entries before discarding blank output.
      if (msg.content.trim().length > 0 ||
          (msg.__isHistoryItem && isOpaqueMacroOutputMessage(msg) && getRuntimeWorldInfoPlacementId(msg))) {
        result[write++] = msg;
      }
      continue;
    }

    if (!Array.isArray(msg.content)) {
      result[write++] = msg;
      continue;
    }

    const parts = msg.content as import("../llm/types").LlmMessagePart[];
    const cleaned = parts.filter(
      (p) => p.type !== "text" || p.text.trim().length > 0,
    );

    if (cleaned.length === 0) {
      continue; // Drop the message entirely if it has no content left
    }

    if (cleaned.length === parts.length) {
      result[write++] = msg;
      continue;
    }

    const replacement: LlmMessage = { ...msg, content: cleaned };
    if (isChatHistoryMessage(msg)) markAsChatHistory(replacement);
    result[write++] = replacement;
  }
  result.length = write;
}

export function resolveContinuePostfix(
  originalContent: string,
  configuredPostfix: string,
): string {
  if (!configuredPostfix || originalContent.endsWith(configuredPostfix)) {
    return "";
  }
  return configuredPostfix;
}

export function rtrimLastHistoryAssistant(
  result: LlmMessage[],
  preserveSourceMessageId?: string,
): void {
  for (let i = result.length - 1; i >= 0; i--) {
    const msg = result[i];
    if (msg.role !== "assistant" || !isChatHistoryMessage(msg)) continue;
    if (
      preserveSourceMessageId &&
      getSourceMessageId(msg) === preserveSourceMessageId
    ) {
      return;
    }

    if (typeof msg.content === "string") {
      const trimmed = msg.content.replace(/\s+$/, "");
      if (trimmed !== msg.content) {
        result[i] = { ...msg, content: trimmed };
        markAsChatHistory(result[i]);
      }
    } else if (Array.isArray(msg.content)) {
      const parts = msg.content as import("../llm/types").LlmMessagePart[];
      for (let j = parts.length - 1; j >= 0; j--) {
        const p = parts[j];
        if (p.type !== "text") continue;
        const trimmed = p.text.replace(/\s+$/, "");
        if (trimmed !== p.text) {
          const newParts = [...parts];
          newParts[j] = { type: "text", text: trimmed };
          result[i] = { ...msg, content: newParts };
          markAsChatHistory(result[i]);
        }
        break;
      }
    }
    return;
  }
}

function markAsContinueNudge(msg: LlmMessage): LlmMessage {
  (msg as any)[CONTINUE_NUDGE_KEY] = true;
  return msg;
}

function isContinueNudge(msg: LlmMessage): boolean {
  return (msg as any)[CONTINUE_NUDGE_KEY] === true;
}

function appendTextToMessage(message: LlmMessage, text: string): LlmMessage {
  if (!text) return message;
  if (typeof message.content === "string") {
    return { ...message, content: message.content + text };
  }

  const parts = [...message.content];
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.type !== "text") continue;
    parts[i] = { ...part, text: part.text + text };
    return { ...message, content: parts };
  }
  parts.push({ type: "text", text });
  return { ...message, content: parts };
}

/**
 * Put the actual assistant turn being continued at the end of the assembled
 * request. This preserves its postfix, keeps it adjacent to the continuation
 * nudge, and lets continuePrefill use it as a real assistant prefill.
 */
export function finalizeContinuePrompt(
  result: LlmMessage[],
  continueMessageId: string | undefined,
  continuePostfix: string,
  useNativePrefill = false,
): boolean {
  let targetIndex = -1;
  for (let i = result.length - 1; i >= 0; i--) {
    const message = result[i];
    if (message.role !== "assistant" || !isChatHistoryMessage(message)) continue;
    if (continueMessageId && getSourceMessageId(message) !== continueMessageId) continue;
    targetIndex = i;
    break;
  }
  if (targetIndex < 0) return false;

  const [target] = result.splice(targetIndex, 1);
  const continued = {
    ...appendTextToMessage(target, continuePostfix),
    ...(useNativePrefill ? { partial: true } : {}),
  };
  // It is now fixed prompt overhead rather than chat history, so it survives
  // history clipping and is not trimmed after we deliberately add a postfix.
  delete (continued as any)[CHAT_HISTORY_KEY];
  delete (continued as any)[CONTEXT_ANCHOR_PROTECTED_KEY];
  result.push(continued);

  const nudgeIndex = result.findIndex(isContinueNudge);
  if (nudgeIndex >= 0) {
    const [nudge] = result.splice(nudgeIndex, 1);
    result.push(nudge);
  }
  return true;
}

async function applyPromptRegexScriptsBeforeClipping(
  result: LlmMessage[],
  ctx: AssemblyContext,
  characterId: string | null,
  macroEnv: MacroEnv,
): Promise<void> {
  if (ctx.skipPromptRegex) return;

  const options = {
    characterId: characterId ?? undefined,
    chatId: ctx.chatId,
    target: "prompt" as const,
  };
  const presetId = macroEnv.extra.presetId;
  const scripts = ctx.forcePresetId && typeof presetId === "string"
    ? regexScriptsSvc.getActiveScriptsForPreset(ctx.userId, { ...options, presetId })
    : regexScriptsSvc.getActiveScripts(ctx.userId, options);
  if (scripts.length === 0) return;

  const chatHistoryDepth = new Map<number, number>();
  const hasRepeatBack = regexScriptsSvc.hasRegexMatchAction(
    scripts,
    "repeat_back",
  );
  const chatHistoryPosition = hasRepeatBack
    ? new Map<number, number>()
    : null;
  const chIndices: number[] = [];
  for (let i = 0; i < result.length; i++) {
    if (isChatHistoryMessage(result[i])) chIndices.push(i);
  }
  for (let pos = 0; pos < chIndices.length; pos++) {
    chatHistoryDepth.set(chIndices[pos], chIndices.length - 1 - pos);
    chatHistoryPosition?.set(chIndices[pos], pos);
  }
  const originalContent = hasRepeatBack
    ? result.map((message) => getTextContent(message))
    : [];
  const regexOptionsFor = (index: number, message: LlmMessage) => {
    if (!hasRepeatBack) return { source: "prompt_backend" as const };
    const position = chatHistoryPosition!.get(index);
    let previousContent: string | undefined;
    if (position !== undefined && position > 0) {
      for (let previous = position! - 1; previous >= 1; previous--) {
        const previousIndex = chIndices[previous]!;
        if (result[previousIndex]?.role === message.role) {
          previousContent = originalContent[previousIndex];
          break;
        }
      }
      previousContent ??= originalContent[chIndices[0]!];
    }
    return {
      source: "prompt_backend" as const,
      ...(previousContent !== undefined ? { previousContent } : {}),
    };
  };

  for (let i = 0; i < result.length; i++) {
    if (i > 0 && (i & 15) === 0) await yieldAndCheckAbort(ctx.signal);

    const msg = result[i];
    if ((msg as any)[CORTEX_HISTORY_SUMMARY_KEY]) continue;
    const placement =
      msg.role === "user"
        ? ("user_input" as const)
        : msg.role === "assistant"
          ? ("ai_output" as const)
          : ("world_info" as const);
    const depth = chatHistoryDepth.get(i);

    if (typeof msg.content === "string") {
      const mutationInfo = { modified: false, modifiedByUnowned: false };
      result[i] = {
        ...msg,
        content: await regexScriptsSvc.applyRegexScripts(
          msg.content,
          scripts,
          placement,
          depth,
          macroEnv,
          undefined,
          { ...regexOptionsFor(i, msg), outMutationInfo: mutationInfo },
        ),
      };
      if (isChatHistoryMessage(msg)) markAsChatHistory(result[i]);
      if (mutationInfo.modifiedByUnowned) clearOpaqueMacroOutput(result[i]);
    } else if (Array.isArray(msg.content)) {
      const mutationInfo = { modified: false, modifiedByUnowned: false };
      const resolvedParts = await Promise.all(
        msg.content.map(async (part: any) =>
          part.type === "text"
            ? {
                ...part,
                text: await regexScriptsSvc.applyRegexScripts(
                  part.text,
                  scripts,
                  placement,
                  depth,
                  macroEnv,
                  undefined,
                  { ...regexOptionsFor(i, msg), outMutationInfo: mutationInfo },
                ),
              }
            : part,
        ),
      );
      result[i] = { ...msg, content: resolvedParts };
      if (isChatHistoryMessage(msg)) markAsChatHistory(result[i]);
      if (mutationInfo.modifiedByUnowned) clearOpaqueMacroOutput(result[i]);
    }
  }
}

/**
 * Restore the braces a {{#escape}} body was shielded with. The sentinels only
 * exist to keep that body inert while macro passes run, so this must be the
 * last text transformation applied to prompt content — every caller of
 * `resolvePromptMacrosAfterRegexPass` gets the model-facing form.
 */
function restoreEscapeLiteralBraces(result: LlmMessage[]): void {
  for (let i = 0; i < result.length; i++) {
    const msg = result[i];
    let content = msg.content;
    let changed = false;

    if (typeof msg.content === "string") {
      const restored = restoreLiteralBraces(msg.content);
      if (restored !== msg.content) {
        content = restored;
        changed = true;
      }
    } else if (Array.isArray(msg.content)) {
      const parts = msg.content.map((part: any) => {
        if (part?.type !== "text" || typeof part.text !== "string") return part;
        const text = restoreLiteralBraces(part.text);
        if (text === part.text) return part;
        changed = true;
        return { ...part, text };
      });
      if (changed) content = parts;
    }

    const reasoningContent = typeof msg.reasoning_content === "string"
      ? restoreLiteralBraces(msg.reasoning_content)
      : msg.reasoning_content;
    if (reasoningContent !== msg.reasoning_content) changed = true;
    if (!changed) continue;

    const replacement: LlmMessage = {
      ...msg,
      content,
      ...(reasoningContent !== undefined
        ? { reasoning_content: reasoningContent }
        : {}),
    };
    if (isChatHistoryMessage(msg)) markAsChatHistory(replacement);
    result[i] = replacement;
  }
}

/**
 * Same restoration for the prompt breakdown, which snapshots block content
 * between the two macro passes and feeds prompt display and token counts.
 */
function restoreEscapeLiteralBracesInBreakdown(
  breakdown: AssemblyBreakdownEntry[],
): void {
  for (const entry of breakdown) {
    if (typeof entry.content === "string") {
      entry.content = restoreLiteralBraces(entry.content);
    }
    if (typeof entry.tokenCountContent === "string") {
      entry.tokenCountContent = restoreLiteralBraces(entry.tokenCountContent);
    }
  }
}

export async function resolvePromptMacrosAfterRegexPass(
  result: LlmMessage[],
  macroEnv: MacroEnv,
): Promise<void> {
  // Valid <json> blocks stay verbatim in every message: whatever the first
  // pass or a regex script left in a block must not be expanded or healed here.
  for (let i = 0; i < result.length; i++) {
    const msg = result[i];
    if ((msg as any)[CORTEX_HISTORY_SUMMARY_KEY]) continue;
    if (isOpaqueMacroOutputMessage(msg)) continue;
    if (typeof msg.content === "string") {
      if (!msg.content.includes("{{") && !msg.content.includes("<")) continue;
      const resolved = await withJsonBlocksProtected(msg.content, macroEnv, async (protectedContent) =>
        healFormattingArtifacts((await evaluate(protectedContent, macroEnv, registry)).text),
      );
      if (resolved !== msg.content) {
        result[i] = { ...msg, content: resolved };
        if (isChatHistoryMessage(msg)) markAsChatHistory(result[i]);
      }
      continue;
    }

    if (!Array.isArray(msg.content)) continue;
    let changed = false;
    const parts = await Promise.all(
      msg.content.map(async (part: any) => {
        if (part.type !== "text") return part;
        if (!part.text.includes("{{") && !part.text.includes("<")) return part;
        const text = await withJsonBlocksProtected(part.text, macroEnv, async (protectedContent) =>
          healFormattingArtifacts((await evaluate(protectedContent, macroEnv, registry)).text),
        );
        if (text !== part.text) changed = true;
        return text !== part.text ? { ...part, text } : part;
      }),
    );
    if (changed) {
      result[i] = { ...msg, content: parts };
      if (isChatHistoryMessage(msg)) markAsChatHistory(result[i]);
    }
  }

  // Last macro pass: the braces that {{#escape}} shielded come back now, so no
  // pass above this point can re-expand them.
  restoreEscapeLiteralBraces(result);
}

function isDecorativeNewChatSeparator(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "[Start a new Chat]") return true;
  return /^\[Start a new group chat(?:\. Group members:.*)?\]$/i.test(trimmed);
}

// ---------------------------------------------------------------------------
// Attachment resolution — read image/audio files from disk into base64
// ---------------------------------------------------------------------------

async function resolveAttachmentBase64(
  userId: string,
  attachment: Pick<MessageAttachment, "type" | "image_id">,
): Promise<string | null> {
  const filePath = attachment.type === "audio"
    ? (await audioSvc.getAudioFilePathAsync(userId, attachment.image_id))
    : await imagesSvc.getImageFilePath(userId, attachment.image_id);
  if (!filePath) return null;
  try {
    const buffer = await Bun.file(filePath).arrayBuffer();
    return Buffer.from(buffer).toString("base64");
  } catch {
    return null;
  }
}

function attachmentCacheKey(attachment: Pick<MessageAttachment, "type" | "image_id">): string {
  return `${attachment.type}:${attachment.image_id}`;
}

interface GeneratedImageContextPolicy {
  recycleGeneratedImages: boolean;
  recycledImageLimit: number;
  allowedGeneratedImageIds: Set<string>;
}

function resolveGeneratedImageContextPolicy(
  settings: any,
  messages: Message[],
): GeneratedImageContextPolicy {
  const recycleGeneratedImages = settings?.recycleGeneratedImages === true;
  const rawLimit = Number(settings?.recycledImageLimit ?? 1);
  const recycledImageLimit = Math.max(
    1,
    Math.min(20, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 1),
  );
  const allowedGeneratedImageIds = new Set<string>();

  if (!recycleGeneratedImages) {
    return { recycleGeneratedImages, recycledImageLimit, allowedGeneratedImageIds };
  }

  for (let i = messages.length - 1; i >= 0 && allowedGeneratedImageIds.size < recycledImageLimit; i--) {
    const msg = messages[i];
    if (msg.extra?.hidden === true || !msg.extra?.image_gen) continue;
    const attachments = Array.isArray(msg.extra?.attachments) ? msg.extra.attachments : [];
    for (let j = attachments.length - 1; j >= 0 && allowedGeneratedImageIds.size < recycledImageLimit; j--) {
      const att = attachments[j];
      if (att?.type === "image" && att.image_id) allowedGeneratedImageIds.add(att.image_id);
    }
  }

  return { recycleGeneratedImages, recycledImageLimit, allowedGeneratedImageIds };
}

function attachmentsForContext(msg: Message, policy: GeneratedImageContextPolicy): MessageAttachment[] {
  const attachments = Array.isArray(msg.extra?.attachments)
    ? (msg.extra.attachments as MessageAttachment[])
    : [];
  // Saved TTS is attached to assistant messages for playback, but it is not
  // model input. User-uploaded audio belongs on user messages and is included.
  const contextualAttachments = attachments.filter(
    (att) => att?.type !== "audio" || msg.is_user,
  );
  if (!msg.extra?.image_gen) return contextualAttachments;
  return contextualAttachments.filter(
    (att) => att?.type !== "image" || policy.allowedGeneratedImageIds.has(att.image_id),
  );
}

// ---------------------------------------------------------------------------
// Alternate field resolution — per-chat variant overrides
// ---------------------------------------------------------------------------

const ALTERNATE_FIELD_NAMES = [
  "description",
  "personality",
  "scenario",
] as const;

const GROUP_CARD_FIELDS = [
  "description",
  "personality",
  "scenario",
  "mes_example",
  "system_prompt",
  "post_history_instructions",
  "creator_notes",
] as const;

function replaceCharPlaceholders(text: string, character: Character): string {
  if (!text) return "";
  const name = getEffectiveCharacterName(character);
  return text.replace(/{{\s*char(?:Name)?\s*}}/gi, name);
}

function joinCardFields(values: string[]): string {
  return values.map((value) => value.trim()).filter(Boolean).join("\n\n");
}

function buildGroupMergedCharacter(
  baseCharacter: Character,
  chat: Chat,
  userId: string,
  groupCharacters?: Map<string, Character>,
): Character {
  if (chat.metadata?.group !== true) return baseCharacter;

  const mode = getGroupCardMode(chat);
  if (mode === "swap") return baseCharacter;

  const characterIds = Array.isArray(chat.metadata.character_ids)
    ? (chat.metadata.character_ids as string[])
    : [];
  if (characterIds.length === 0) return baseCharacter;

  const mutedIds = mode === "merge_ignore_muted"
    ? new Set(chatsSvc.getGroupMutedIds(chat))
    : undefined;
  const members = characterIds
    .filter((id) => !mutedIds?.has(id))
    .map((id) => groupCharacters?.get(id) ?? charactersSvc.getCharacter(userId, id))
    .filter((character): character is Character => !!character)
    .map((character) => resolveCharacterWithAlternateFields(character, chat));

  if (members.length === 0) return baseCharacter;

  const merged: Character = {
    ...baseCharacter,
    extensions: { ...(baseCharacter.extensions || {}) },
  };

  for (const field of GROUP_CARD_FIELDS) {
    (merged as any)[field] = joinCardFields(
      members.map((member) => replaceCharPlaceholders(String((member as any)[field] ?? ""), member)),
    );
  }

  const depthPrompts = members.map((member) =>
    replaceCharPlaceholders(String(member.extensions?.depth_prompt ?? ""), member),
  );
  merged.extensions = {
    ...(merged.extensions || {}),
    depth_prompt: joinCardFields(depthPrompts),
  };

  return merged;
}

function getAlternateFieldSelections(
  character: Character,
  chat: Chat,
): Record<string, string> | undefined {
  if (chat.metadata?.group === true) {
    const byCharacter = chat.metadata.group_alternate_field_selections as
      | Record<string, Record<string, string>>
      | undefined;
    const memberSelections = byCharacter?.[character.id];
    if (memberSelections && typeof memberSelections === "object") {
      return memberSelections;
    }

    // Legacy compatibility: flat selections predate per-member group bindings.
    // Apply them only to the primary group character, never to every member.
    return chat.character_id === character.id
      ? (chat.metadata.alternate_field_selections as Record<string, string> | undefined)
      : undefined;
  }

  return chat.metadata?.alternate_field_selections as
    | Record<string, string>
    | undefined;
}

/**
 * Resolves per-chat alternate field selections onto a character object.
 * Returns a shallow copy with overridden fields, or the original if no overrides apply.
 */
function resolveCharacterWithAlternateFields(
  character: Character,
  chat: Chat,
): Character {
  const selections = getAlternateFieldSelections(character, chat);
  if (!selections) return character;

  const altFields = character.extensions?.alternate_fields as
    | Record<string, Array<{ id: string; label: string; content: string }>>
    | undefined;
  if (!altFields) return character;

  let hasOverride = false;
  const overrides: Record<string, string> = {};

  for (const field of ALTERNATE_FIELD_NAMES) {
    const variantId = selections[field];
    if (!variantId) continue;
    const variants = altFields[field];
    if (!Array.isArray(variants)) continue;
    const variant = variants.find((v) => v.id === variantId);
    if (variant) {
      overrides[field] = variant.content;
      hasOverride = true;
    }
  }

  return hasOverride ? { ...character, ...overrides } : character;
}

// ---------------------------------------------------------------------------
// Group scenario override — replace scenario with a group-level value
// ---------------------------------------------------------------------------

interface GroupScenarioOverride {
  mode: "individual" | "member" | "custom";
  member_character_id?: string;
  content?: string;
}

function resolveGroupScenarioOverride(
  character: Character,
  chat: Chat,
  userId: string,
): Character {
  const override = chat.metadata?.group_scenario_override as
    | GroupScenarioOverride
    | undefined;
  if (!override || override.mode === "individual") return character;

  if (override.mode === "member" && override.member_character_id) {
    const memberChar = charactersSvc.getCharacter(
      userId,
      override.member_character_id,
    );
    if (memberChar) {
      return { ...character, scenario: memberChar.scenario || "" };
    }
  }

  if (override.mode === "custom" && override.content !== undefined) {
    return { ...character, scenario: override.content };
  }

  return character;
}

// ---------------------------------------------------------------------------
// Structural / content marker sets (mirrors frontend loom/constants.ts)
// ---------------------------------------------------------------------------

const STRUCTURAL_MARKERS = new Set([
  "chat_history",
  "world_info_before",
  "world_info_after",
  "char_description",
  "char_personality",
  "persona_description",
  "scenario",
  "dialogue_examples",
  "system_prompt",
  "post_history_instructions",
]);

const CONTENT_BEARING_MARKERS = new Set([
  "main_prompt",
  "enhance_definitions",
  "jailbreak",
  "nsfw_prompt",
]);

/** Maps structural markers to the macro that resolves their content. */
const MARKER_TO_MACRO: Record<string, string> = {
  char_description: "{{description}}",
  char_personality: "{{personality}}",
  persona_description: "{{persona}}",
  scenario: "{{scenario}}",
  dialogue_examples: "{{mesExamples}}",
  system_prompt: "{{system}}",
  post_history_instructions: "{{charPostHistoryInstructions}}",
};

/** Sampler override camelCase → API snake_case mapping. */
const SAMPLER_KEY_MAP: Record<string, string> = {
  maxTokens: "max_tokens",
  contextSize: "max_context_length",
  temperature: "temperature",
  topP: "top_p",
  minP: "min_p",
  topK: "top_k",
  frequencyPenalty: "frequency_penalty",
  presencePenalty: "presence_penalty",
  repetitionPenalty: "repetition_penalty",
};

/**
 * Sampler keys where a value of 0 means "exclude from request".
 * This lets users disable individual samplers to avoid provider conflicts
 * (e.g. Claude rejects requests that set both temperature and top_p).
 * topK is intentionally excluded here: the Loom Builder exposes an explicit
 * include toggle for it, so users can choose between omitting `top_k` entirely
 * and intentionally sending `top_k: 0`.
 * maxTokens and contextSize are excluded — 0 is never a valid intent for those.
 */
const ZERO_EXCLUDES_SAMPLER = new Set([
  "temperature",
  "topP",
  "minP",
  "frequencyPenalty",
  "presencePenalty",
  "repetitionPenalty",
]);

/**
 * Default sampler values — mirrors the frontend's `defaultHint` from SAMPLER_PARAMS.
 * When samplerOverrides is enabled but a value is null, these are sent for
 * controls without an include toggle so generation behavior matches the UI.
 *
 * Only includes params that should ALWAYS be sent when enabled. Opt-in params
 * (frequencyPenalty, presencePenalty, repetitionPenalty) are excluded — a null
 * value means the user hasn't opted in, so we don't send them.
 */
const SAMPLER_DEFAULTS: Record<string, number> = {
  maxTokens: 16384,
  temperature: 1.0,
};

function isAppendRole(role: string): boolean {
  return role === "user_append" || role === "assistant_append";
}

/**
 * Reorder non-marker blocks so their `position` field is respected relative
 * to the chat_history marker.  Blocks with position "post_history" (or
 * "in_history") that sit before the marker are moved to just after it, and
 * blocks with position "pre_history" that sit after the marker are moved to
 * just before it.  Marker blocks and append-role blocks are left in place.
 */
function reorderBlocksByPosition(blocks: PromptBlock[]): void {
  const chatHistoryIdx = blocks.findIndex((b) => b.marker === "chat_history");
  if (chatHistoryIdx < 0) return;

  // Identify misplaced content blocks
  const moveToAfter: Set<number> = new Set();
  const moveToBefore: Set<number> = new Set();

  for (let i = 0; i < blocks.length; i++) {
    if (i === chatHistoryIdx) continue;
    const b = blocks[i];
    if (b.marker || isAppendRole(b.role)) continue;

    if (
      i < chatHistoryIdx &&
      (b.position === "post_history" || b.position === "in_history")
    ) {
      moveToAfter.add(i);
    } else if (i > chatHistoryIdx && b.position === "pre_history") {
      moveToBefore.add(i);
    }
  }

  if (moveToAfter.size === 0 && moveToBefore.size === 0) return;

  // Rebuild: blocks before chat_history (minus those moving after)
  const result: PromptBlock[] = [];
  for (let i = 0; i < chatHistoryIdx; i++) {
    if (!moveToAfter.has(i)) result.push(blocks[i]);
  }
  // Pre-history blocks that were after chat_history (preserve their relative order)
  for (const idx of moveToBefore) result.push(blocks[idx]);
  // chat_history marker
  result.push(blocks[chatHistoryIdx]);
  // Post-history blocks that were before chat_history (preserve their relative order)
  for (const idx of moveToAfter) result.push(blocks[idx]);
  // Remaining blocks after chat_history (minus those moved before)
  for (let i = chatHistoryIdx + 1; i < blocks.length; i++) {
    if (!moveToBefore.has(i)) result.push(blocks[i]);
  }

  blocks.length = 0;
  blocks.push(...result);
}

function appendBaseRole(role: string): "user" | "assistant" {
  return role === "user_append" ? "user" : "assistant";
}

function definePromptVariableEntry<T extends object>(target: T, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * A resolved profile is an override layer over the preset's configured values.
 * Missing profile blocks and keys inherit from the preset, including legacy
 * bindings created before prompt-variable snapshots existed.
 */
export function resolveStoredPromptVariableValues(
  presetValues: Record<string, Record<string, PromptVariableValue>>,
  profileValues?: PromptVariableValues,
): Record<string, Record<string, PromptVariableValue>> {
  if (profileValues === undefined) return presetValues;

  const merged: Record<string, Record<string, PromptVariableValue>> = {};
  for (const [blockId, values] of Object.entries(presetValues)) {
    const bucket: Record<string, PromptVariableValue> = {};
    for (const [name, value] of Object.entries(values)) {
      definePromptVariableEntry(bucket, name, value);
    }
    definePromptVariableEntry(merged, blockId, bucket);
  }
  for (const [blockId, values] of Object.entries(profileValues)) {
    const inherited = Object.hasOwn(merged, blockId) ? merged[blockId] : undefined;
    const bucket: Record<string, PromptVariableValue> = {};
    if (inherited) {
      for (const [name, value] of Object.entries(inherited)) {
        definePromptVariableEntry(bucket, name, value);
      }
    }
    for (const [name, value] of Object.entries(values)) {
      definePromptVariableEntry(bucket, name, value);
    }
    definePromptVariableEntry(merged, blockId, bucket);
  }
  return merged;
}

/**
 * Resolve one preset block within its own placement context. This deliberately
 * wraps the existing single macro evaluation rather than scheduling a second
 * pass, so the placement macros are strictly observational.
 */
async function evaluateHostPromptSource(
  content: string,
  macroEnv: MacroEnv,
  sourceHint = "prompt_source:preset_setting",
): Promise<string> {
  return (await evaluateForPromptAssembly(content, macroEnv, {
    phase: "prompt",
    sourceHint,
    sourceOwner: "host",
  })).text;
}

function evaluateForPromptAssembly(
  content: string,
  macroEnv: MacroEnv,
  options: NonNullable<Parameters<typeof evaluate>[3]> = {},
) {
  return evaluate(content, macroEnv, registry, {
    ...options,
    deferLiteralBraceRestore: true,
  });
}

export const DEFAULT_REGEN_FEEDBACK_FORMAT = "[OOC: {{$regenInput}}]";
const REGEN_INPUT_PLACEHOLDER = "{{$regenInput}}";

/**
 * Resolve macros in a freeform regen-feedback template without treating the
 * submitted feedback itself as macro source. The placeholder is masked for
 * the full evaluation and restored only after macro expansion completes.
 */
export async function resolveRegenFeedbackPrompt(
  format: string | undefined,
  regenInput: string,
  macroEnv: MacroEnv,
): Promise<string> {
  const template = format ?? DEFAULT_REGEN_FEEDBACK_FORMAT;
  let guard = "\u0000LUMIVERSE_REGEN_INPUT\u0000";
  while (template.includes(guard) || regenInput.includes(guard)) guard += "_";

  const guardedTemplate = template.split(REGEN_INPUT_PLACEHOLDER).join(guard);
  const resolved = (
    await evaluateForPromptAssembly(guardedTemplate, macroEnv, {
      phase: "prompt",
      sourceHint: "prompt_source:regen_feedback",
    })
  ).text;
  return resolved.split(guard).join(regenInput);
}

async function evaluatePresetPromptSource(
  content: string,
  macroEnv: MacroEnv,
  sourceHint = "prompt_source:preset_setting",
  presetOwner?: PresetPromptOwner | null,
  assemblyId?: string,
): Promise<string> {
  if (presetOwner) {
    return (await evaluateForPromptAssembly(content, macroEnv, {
      phase: "prompt",
      sourceHint,
      sourceOwner: { extensionIdentifier: presetOwner.extensionIdentifier },
      alwaysDispatchOwned: true,
      assemblyId,
    })).text;
  }
  return evaluateHostPromptSource(content, macroEnv, sourceHint);
}

async function evaluatePresetHistory(
  examples: string,
  messages: Message[],
  includeEmptyOpening: boolean,
  macroEnv: MacroEnv,
  extensionIdentifier: string,
  assemblyId?: string,
  prepareFrame = false,
): Promise<OwnedPresetHistory> {
  const presetHistoryTurns = messages.map(msg => ({
    role: getMessageRole(msg),
    content: macroEnv.ownedPresetFrame?.contents.get(msg.id) ?? shieldMessageLiterals(msg.content, msg),
    greeting: msg.extra?.greeting === true,
  }));
  if (includeEmptyOpening) presetHistoryTurns.unshift({ role: "assistant", content: "", greeting: true });
  const { history } = await evaluateForPromptAssembly(examples, {
    ...macroEnv,
    ...(prepareFrame ? { commit: false } : {}),
    extra: { ...macroEnv.extra, presetHistoryTurns, ...(prepareFrame ? { presetHistoryFrame: true } : {}) },
  }, {
    phase: "prompt",
    sourceHint: "prompt_source:preset_history",
    sourceOwner: { extensionIdentifier },
    alwaysDispatchOwned: true,
    assemblyId,
  });
  const valid = (turn: { role: string; content: string }) => typeof turn?.content === "string"
    && (turn.role === "system" || turn.role === "user" || turn.role === "assistant");
  if (!history || !Array.isArray(history.examples) || !Array.isArray(history.turns)
    || history.turns.length !== presetHistoryTurns.length
    || ![...history.examples].every(e => valid(e) && (e.name === undefined || typeof e.name === "string"))
    || ![...history.turns].every(t => valid(t) && (t.nameAdded === undefined || typeof t.nameAdded === "boolean"))) {
    throw new OwnedMacroResultError(extensionIdentifier, "Invalid history result or mismatched turn count");
  }
  return history;
}

async function evaluatePromptBlockContent(
  content: string,
  macroEnv: MacroEnv,
  block: Pick<PromptBlock, "id" | "role" | "position" | "depth"> & {
    name?: string;
    marker?: string | null;
  },
  presetOwner?: PresetPromptOwner | null,
  assemblyId?: string,
): Promise<string> {
  return withPromptBlockContext(
    macroEnv,
    block,
    async () =>
      evaluatePresetPromptSource(
        content,
        macroEnv,
        "prompt_source:preset_block",
        presetOwner,
        assemblyId,
      ),
  );
}

const WI_MARKER_MACRO_RE = /\{\{\s*wi_?marker\s*(?:\}\}|::)/i;

/**
 * Resolve the same block with marker-mode WI suppressed for breakdown
 * accounting. The clone keeps this diagnostic pass from mutating the live
 * block-local variables or persisted macro state.
 */
export async function evaluatePromptBlockTokenCountContent(
  content: string,
  macroEnv: MacroEnv,
  block: Pick<PromptBlock, "id" | "role" | "position" | "depth"> & {
    name?: string;
    marker?: string | null;
  },
  presetOwner?: PresetPromptOwner | null,
): Promise<string | undefined> {
  if (!WI_MARKER_MACRO_RE.test(content)) return undefined;

  const tokenCountEnv = cloneEnv(macroEnv);
  tokenCountEnv.commit = false;
  tokenCountEnv.extra.worldInfoAtMarker = "";
  const tokenCountAssemblyId = presetOwner ? uuidv4() : undefined;
  return evaluatePromptBlockContent(
    content,
    tokenCountEnv,
    block,
    presetOwner,
    tokenCountAssemblyId,
  );
}

export function attributeExpandedMarkerWorldInfoTokens(
  breakdown: AssemblyBreakdownEntry[],
): void {
  const markerWorldInfoWasExpanded = breakdown.some(
    (entry) => entry.attributesWorldInfoMarkerTokens === true,
  );
  if (!markerWorldInfoWasExpanded) return;

  for (const entry of breakdown) {
    if (entry.type === "world_info" && entry.marker === "wi_marker") {
      delete entry.excludeFromTotal;
    }
  }
}

/**
 * Walk enabled prompt blocks, merge stored overrides over creator defaults,
 * coerce + clamp per variable type, and publish the result on env.extra so
 * {{var::name}} / {{hasVar::name}} / {{varDefault::name}} resolve consistently
 * across every block in the assembly.
 *
 * Policy: disabled blocks are skipped entirely — their variables aren't "in play"
 * for this generation. Values in preset.metadata.promptVariables persist so they
 * reappear on re-enable. On a variable-name collision across enabled blocks the
 * last block in prompt_order wins; the UI warns creators about shadowing.
 */
export function resolvePromptVariables(
  env: MacroEnv,
  blocks: PromptBlock[],
  preset: Preset | null,
  profileValues?: PromptVariableValues,
): void {
  applyPromptVariables(env, collectPromptVariables(blocks, preset, profileValues));
}

function collectPromptVariables(blocks: PromptBlock[], preset: Preset | null, profileValues?: PromptVariableValues) {
  const presetValues = (preset?.metadata?.promptVariables ?? {}) as PromptVariableValues;
  const stored = resolveStoredPromptVariableValues(presetValues, profileValues);

  const values: Record<string, string | number> = {};
  const defaults: Record<string, string | number> = {};
  const byBlock: Record<string, Record<string, string | number>> = {};
  const defaultsByBlock: Record<string, Record<string, string | number>> = {};
  const selections: Record<string, string[]> = {};
  const selectionsByBlock: Record<string, Record<string, string[]>> = {};

  for (const block of blocks) {
    if (!block.enabled || !block.variables?.length) continue;
    const bucket = stored[block.id] ?? {};
    const perBlock: Record<string, string | number> = {};
    const perBlockDefaults: Record<string, string | number> = {};
    const perBlockSelections: Record<string, string[]> = {};
    for (const def of block.variables) {
      if (!def?.name) continue;
      const override = Object.prototype.hasOwnProperty.call(bucket, def.name)
        ? bucket[def.name]
        : undefined;
      const resolved = coercePromptVariable(def, override);
      perBlock[def.name] = resolved.rendered;
      values[def.name] = resolved.rendered;
      const defaultValue = coercePromptVariable(def, undefined).rendered;
      perBlockDefaults[def.name] = defaultValue;
      defaults[def.name] = defaultValue;
      if (def.type === "multiselect") {
        perBlockSelections[def.name] = resolved.selectedIds;
        selections[def.name] = resolved.selectedIds;
      }
    }
    if (Object.keys(perBlock).length) {
      byBlock[block.id] = perBlock;
      defaultsByBlock[block.id] = perBlockDefaults;
    }
    if (Object.keys(perBlockSelections).length) {
      selectionsByBlock[block.id] = perBlockSelections;
    }
  }

  return {
    promptVariables: values, promptVariablesByBlock: byBlock,
    promptVariableDefaults: defaults, promptVariableDefaultsByBlock: defaultsByBlock,
    promptVariableSelections: selections, promptVariableSelectionsByBlock: selectionsByBlock,
  };
}

function applyPromptVariables(env: MacroEnv, snapshot: ReturnType<typeof collectPromptVariables>) {
  Object.assign(env.extra, snapshot);
  const values = snapshot.promptVariables;

  // Seed the local-variables Map so {{getvar::name}} resolves to the same
  // value as {{var::name}} outside a defining block. While a block renders,
  // withPromptBlockContext overlays that block's own resolved values so a
  // same-named definition elsewhere cannot shadow it. In-block
  // {{setvar::name::…}} writes still win for the rest of that block.
  //
  // Local variables are transient per assembly, so this is the only seed source
  // for preset variables; nothing is rehydrated from chat state.
  for (const [name, value] of Object.entries(values)) {
    env.variables.local.set(name, String(value));
  }
}

export { coercePromptVariable } from "../utils/prompt-variable-values";

const PROMPT_BLOCK_ROLES = new Set<PromptBlock["role"]>([
  "system",
  "user",
  "assistant",
  "user_append",
  "assistant_append",
]);
const PROMPT_BLOCK_POSITIONS = new Set<PromptBlock["position"]>([
  "pre_history",
  "post_history",
  "in_history",
]);
const MEMORY_CONTENT_MACROS = new Set([
  "memories",
  "memoriesraw",
  "entities",
  "entityfacts",
  "relationships",
  "arc",
  "memorysalience",
  "charactercolors",
]);
const DATABANK_CONTENT_MACROS = new Set(["databank", "databankraw"]);

function detectPromptContentPlacements(
  blocks: PromptBlock[],
  generationType: GenerationType,
  characterTags: string[],
  ownerMetadata?: { blockMeta?: Record<string, { type?: string }> },
): { memory: boolean; databank: boolean; systemPrompt: boolean; postHistoryInstructions: boolean } {
  const usage = { memory: false, databank: false, systemPrompt: false, postHistoryInstructions: false };
  for (const block of blocks) {
    // Explicit character slots own inclusion, even when disabled or filtered.
    // This lets presets suppress a card field without fallback re-injecting it.
    if (block.marker === "system_prompt") usage.systemPrompt = true;
    if (block.marker === "post_history_instructions") usage.postHistoryInstructions = true;
    if (!block.enabled) continue;
    if (block.injectionTrigger?.length && !block.injectionTrigger.includes(generationType)) continue;
    if (!promptBlockMatchesCharacterTags(block.characterTagTrigger, characterTags)) continue;
    if (ownerMetadata) {
      // An owned memory slot can have an empty template. Only active slots suppress fallback.
      if (ownerMetadata.blockMeta?.[block.id]?.type === "memory") usage.memory = true;
      continue;
    }
    if (!block.content || (block.marker && STRUCTURAL_MARKERS.has(block.marker))) continue;

    const pendingNodes: AstNode[] = [...parse(block.content)];
    while (pendingNodes.length > 0) {
      const node = pendingNodes.pop()!;
      if (node.type === "text" || node.flags.close) continue;
      const name = (registry.getMacro(node.name)?.name ?? node.name).toLowerCase();
      if (name === "escape" || name === "comment" || name === "//") continue;
      if (MEMORY_CONTENT_MACROS.has(name)) usage.memory = true;
      if (DATABANK_CONTENT_MACROS.has(name)) usage.databank = true;
      if (name === "system") usage.systemPrompt = true;
      if (name === "charposthistoryinstructions") usage.postHistoryInstructions = true;
      for (const argument of node.args) pendingNodes.push(...argument);
      if (node.type === "scoped_macro") pendingNodes.push(...node.body);
    }
    if (usage.memory && usage.databank && usage.systemPrompt && usage.postHistoryInstructions) break;
  }
  return usage;
}

function isPromptBlockPlacement(value: unknown): value is Pick<PromptBlock, "role" | "position" | "depth"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const placement = value as Partial<Pick<PromptBlock, "role" | "position" | "depth">>;
  return (
    typeof placement.role === "string" &&
    PROMPT_BLOCK_ROLES.has(placement.role as PromptBlock["role"]) &&
    typeof placement.position === "string" &&
    PROMPT_BLOCK_POSITIONS.has(placement.position as PromptBlock["position"]) &&
    typeof placement.depth === "number" &&
    Number.isFinite(placement.depth) &&
    placement.depth >= 0
  );
}

/**
 * Resolve select-variable placement bindings without rendering any macros.
 * This is deliberately a lightweight configuration projection before the
 * existing single content-render pass; the persisted block remains unchanged.
 */
export function resolvePromptBlockPlacements(
  blocks: PromptBlock[],
  preset: Pick<Preset, "metadata"> | null,
  profileValues?: PromptVariableValues,
): PromptBlock[] {
  const presetValues = (preset?.metadata?.promptVariables ?? {}) as Record<
    string,
    Record<string, PromptVariableValue>
  >;
  const stored = resolveStoredPromptVariableValues(presetValues, profileValues);

  return blocks.map((block) => {
    const binding = block.placementBinding;
    if (
      !binding ||
      typeof binding.variableId !== "string" ||
      !binding.variableId ||
      !binding.options ||
      typeof binding.options !== "object" ||
      Array.isArray(binding.options)
    ) {
      return block;
    }
    const selector = block.variables?.find(
      (variable) => variable.id === binding.variableId && variable.type === "select",
    );
    if (!selector) return block;

    const selectedId = coercePromptVariable(
      selector,
      stored[block.id]?.[selector.name],
    ).selectedIds[0];
    if (!selectedId || !Object.prototype.hasOwnProperty.call(binding.options, selectedId)) {
      return block;
    }
    const placement = binding.options[selectedId];
    if (!isPromptBlockPlacement(placement)) return block;

    return {
      ...block,
      role: placement.role,
      position: placement.position,
      depth: Math.floor(placement.depth),
    };
  });
}

interface PendingAppend {
  baseRole: "user" | "assistant";
  depth: number;
  content: string;
  tokenCountContent?: string;
  attributesWorldInfoMarkerTokens?: boolean;
  blockName: string;
  blockId: string;
  opaque?: boolean;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Assemble the full LLM prompt from the Loom preset, character data,
 * persona, world info, and chat history.
 *
 * Falls back to legacy simple message mapping if no preset/blocks are found.
 */
// ── Multiplayer participant personas ──
// Registered by the multiplayer service (initMultiplayer). Returns the active
// PEER personas for a room's chat so assembly can tell the model who else is in
// the conversation. Inverted dependency: assembly never imports the multiplayer
// service, so there is no import cycle.
type MultiplayerPersonaProvider = (chatId: string) => Array<{ name: string; description?: string }>;
let multiplayerPersonaProvider: MultiplayerPersonaProvider | null = null;
export function setMultiplayerPersonaProvider(fn: MultiplayerPersonaProvider | null): void {
  multiplayerPersonaProvider = fn;
}

// ── Multiplayer participant lorebooks ──
// Each peer can have an attached persona lorebook (world book) that lives on
// THEIR instance — the host has no row for it. The multiplayer service relays a
// sanitized copy and materializes it into runtime world-info entries, exposed
// here so assembly can splice them into the normal world-info pipeline (keyword
// scan / positions / budgeting all apply unchanged). Returns null for non-room
// chats. `bookIds` are synthetic per-participant ids for source attribution.
type MultiplayerWorldInfoProvider = (
  chatId: string,
) => { entries: import("../types/world-book").WorldBookEntry[]; bookIds: string[] } | null;
let multiplayerWorldInfoProvider: MultiplayerWorldInfoProvider | null = null;
export function setMultiplayerWorldInfoProvider(fn: MultiplayerWorldInfoProvider | null): void {
  multiplayerWorldInfoProvider = fn;
}

// ── Multiplayer room macro context ──
// Registered by the multiplayer service (initMultiplayer). Returns a live
// snapshot of the room (roster, host, whose turn it is) so the multiplayer
// macros — {{isMultiplayer}}, {{players}}, {{playerCount}}, etc. — can read it
// off env.extra. Same inverted dependency as the providers above: assembly never
// imports the multiplayer service, so there is no import cycle. Null for
// non-room chats.
export interface MultiplayerMacroContext {
  /** Number of active participants (host + peers). */
  playerCount: number;
  /** Active participant display names in join order (host first). */
  playerNames: string[];
  /** Host's display name ("" if somehow absent). */
  hostName: string;
  /** Display name of whoever's turn it is, or "" (freeform / unknown). */
  currentTurnName: string;
  /** Room turn strategy ("round_robin" | "freeform"). */
  turnStrategy: string;
}
type MultiplayerMacroContextProvider = (chatId: string) => MultiplayerMacroContext | null;
let multiplayerMacroContextProvider: MultiplayerMacroContextProvider | null = null;
export function setMultiplayerMacroContextProvider(
  fn: MultiplayerMacroContextProvider | null,
): void {
  multiplayerMacroContextProvider = fn;
}

export async function assemblePrompt(
  ctx: AssemblyContext,
): Promise<AssemblyResult> {
  const profiler = createPromptAssemblyProfiler("assembly", {
    chatId: ctx.chatId,
    generationType: ctx.generationType,
    prefetched: !!ctx.prefetched,
  });

  // Releases the deferred cortex warm-cache task (built in the pre-flight
  // below). Declared outside the try so the finally can fire it on every exit
  // path. Firing only after assembly's hot path completes keeps the task's
  // CPU-bound work off the cooperatively-yielding assembly loop, where it
  // would otherwise be charged to the assembly-loop phase.
  let resolveCortexGate: (() => void) | undefined;

  try {
  // Macrotask yield + abort check at the entry point so the event loop can
  // process pending HTTP requests (crucially `/generate/stop`) before we
  // enter the long stretch of synchronous block iteration, macro evaluation,
  // and regex script application below. Without this, a stop clicked during
  // the first ~200ms of assembly stayed queued behind our sync work and the
  // user perceived the stop button as unresponsive.
  await profiler.measure(
    "entry-yield",
    () => new Promise<void>((r) => setTimeout(r, 0)),
  );
  if (ctx.signal?.aborted)
    throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");

  const pf = ctx.prefetched; // shorthand for prefetched data
  let phaseStartedAt = performance.now();

  // ---- Load data (use prefetched when available, fallback to DB) ----
  let chat = pf?.chat ?? (await chatsSvc.getChatAsync(ctx.userId, ctx.chatId));
  if (!chat) throw new Error("Chat not found");

  const allMessages =
    pf?.messages ?? chatsSvc.getMessages(ctx.userId, ctx.chatId);
  const variableTarget = allMessages.find(message => message.id === ctx.excludeMessageId);
  const variableStateSeed = structuredClone(pf?.variableStateSeed ?? readGenerationVariableSeed(chat.metadata, variableTarget?.extra,
    variableTarget?.swipe_id, ctx.generationType === "regenerate" || ctx.generationType === "swipe"));
  chat = { ...chat, metadata: withVariableValues(chat.metadata, variableStateSeed.values) };

  // Validate the snapshot and live row, then cap history at the committed turn
  // before WI, macros, and MessageLimit. Context errors survive the worker boundary.
  let editedContextMessages = allMessages;
  const editAndSendContext = ctx.editAndSendContext;
  if (editAndSendContext) {
    const selectedIndex = allMessages.findIndex(
      (m) => m.id === editAndSendContext.editedUserMessageId,
    );
    if (selectedIndex < 0) {
      throw new EditAndSendContextError(
        "Edit-and-Send target message is no longer part of this chat",
      );
    }
    const selected = allMessages[selectedIndex];
    if (selected.is_user !== true) {
      throw new EditAndSendContextError(
        "Edit-and-Send target message is not a user message",
      );
    }
    const snapshotRevision = readMessageRevision(selected);
    if (snapshotRevision !== editAndSendContext.committedRevision) {
      throw new EditAndSendContextError(
        "Edit-and-Send message revision has changed since it was committed",
      );
    }
    // Prefetch may predate a concurrent edit, so also check the live row.
    const live = chatsSvc.getMessage(ctx.userId, editAndSendContext.editedUserMessageId);
    if (!live || live.chat_id !== ctx.chatId || live.is_user !== true) {
      throw new EditAndSendContextError(
        "Edit-and-Send target message is no longer part of this chat",
      );
    }
    const liveRevision = readMessageRevision(live);
    if (liveRevision !== editAndSendContext.committedRevision) {
      throw new EditAndSendContextError(
        "Edit-and-Send message revision has changed since it was committed",
      );
    }
    editedContextMessages = allMessages.slice(0, selectedIndex + 1);
  }

  // Filter out the excluded message (e.g. regenerate/swipe target with a blank swipe)
  // so it doesn't appear in macros, WI scanning, or any assembly path.
  const messages = ctx.excludeMessageId
    ? editedContextMessages.filter((m) => m.id !== ctx.excludeMessageId)
    : editedContextMessages;
  // Attribution follows the committed branch, including the original selection of a replaced response.
  const presetHistory = capturePresetHistory(editedContextMessages, ctx.rejectedPresetHistory);
  const contextAnchorMessageId =
    typeof chat.metadata?.context_history_anchor_message_id === "string"
      ? chat.metadata.context_history_anchor_message_id
      : null;
  const contextAnchorMessage = contextAnchorMessageId
    ? allMessages.find(
        (message) =>
          message.id === contextAnchorMessageId && message.extra?.hidden !== true,
      )
    : undefined;
  // Use the stored chat index rather than the filtered-message position so an
  // anchor still protects following history during regenerate/swipe, where the
  // target message itself is temporarily excluded from prompt assembly.
  const contextAnchorIndex = contextAnchorMessage?.index_in_chat;
  // For group chats, resolve the target character; fall back to the chat's primary character
  const characterId = ctx.targetCharacterId || chat.character_id;
  // Temporary chats have no character: a synthetic "Assistant" stands in so
  // assembly/macros run unchanged, and the persona is skipped entirely
  // (temp chats are persona-less by contract).
  const character =
    pf?.character ??
    (characterId
      ? (await charactersSvc.getCharacterAsync(ctx.userId, characterId))
      : makeAssistantCharacter());
  if (!character) throw new Error("Character not found");

  let persona = isTemporaryChatMetadata(chat.metadata)
    ? null
    : pf?.persona !== undefined
      ? pf.persona
      : (await personasSvc.resolvePersonaOrDefaultAsync(ctx.userId, ctx.personaId));
  if (!pf) {
    // Prefetch already applies add-on states + resolves global add-ons; only do
    // it here for the non-prefetched path so {{persona}} includes global add-ons.
    persona = applyPersonaAddonStates(persona, ctx.personaAddonStates ?? (ctx.worldInfoQuery ? getChatPersonaAddonStates(chat.metadata, persona?.id) : undefined));
    persona = (await globalAddonsSvc.resolvePersonaGlobalAddonsAsync(ctx.userId, persona));
  }

  // Resolve connection
  const connection =
    pf?.connection !== undefined
      ? pf.connection
      : ctx.worldInfoQuery && connectionsSvc.resolveActingConnectionId(ctx.userId)
        ? resolveChatGenerationConnection(ctx.userId, chat.metadata, ctx.connectionId)
        : connectionsSvc.resolveConnection(ctx.userId, ctx.connectionId);

  // Start cold file loading while the rest of assembly resolves its inputs.
  // Clipping joins this pending load in the same runtime if it is not ready.
  if (connection?.model) void warmTokenizerForModel(connection.model);

  // Resolve preset: request presetId takes priority, then connection's
  // preset_id, then any more-specific preset-profile binding can override that
  // preset selection for the active chat/character context. No-preset temp
  // chats opt out entirely — no preset blocks or parameters, no bindings, no
  // fallback — so assembly drops to the raw legacy message mapping below.
  const noPreset = isNoPresetChatMetadata(chat.metadata) && !ctx.presetOverride;
  const requestedPresetId = noPreset ? null : ctx.presetId || connection?.preset_id || null;
  const resolvedProfile =
    ctx.presetOverride || ctx.skipPresetProfileBinding
      ? { preset_id: ctx.presetOverride?.id ?? requestedPresetId, binding: null, source: "none" as const }
      : noPreset
      ? { preset_id: null, binding: null, source: "none" as const }
      : ctx.forcePresetId && ctx.presetId
        ? { preset_id: ctx.presetId, binding: null, source: "none" as const }
        : presetProfilesSvc.resolveProfile(
            ctx.userId,
            requestedPresetId,
            chat.id,
            characterId,
            {
              isGroup: chat.metadata?.group === true,
              connectionId: connection?.id ?? null,
              personaId: persona?.id ?? null,
            },
          );
  const resolvedPresetId = resolvedProfile.preset_id;

  let preset: Preset | null = ctx.presetOverride ?? null;
  const prefetchedPreset = noPreset ? null : pf?.preset !== undefined ? pf.preset : null;
  if (ctx.presetOverride) {
    preset = ctx.presetOverride;
  } else if (resolvedPresetId) {
    preset =
      prefetchedPreset?.id === resolvedPresetId
        ? prefetchedPreset
        : (await presetsSvc.getPresetAsync(ctx.userId, resolvedPresetId));
  } else {
    preset = prefetchedPreset;
  }

  const presetOwner = ctx.worldInfoQuery && !ctx.worldInfoQuery.ownedPresetSnapshot
    ? null
    : resolvePresetSourceOwner(preset, ctx.userId);
  const assemblyId = presetOwner ? uuidv4() : undefined;

  // Extract Loom structures from preset
  const blocks: PromptBlock[] = (preset?.prompt_order ?? []).map(
    (b: PromptBlock) => ({ ...b }),
  );
  const prompts = preset?.prompts ?? {};
  // Presets may predate a behavior field, arrive from a partial import, or
  // never have been opened by the Loom editor. Resolve their behavior values
  // at the generation boundary so every mode shares the same reliable defaults.
  const promptBehavior = resolvePromptBehavior(prompts.promptBehavior);
  const importedFromSillyTavern = preset?.metadata?.source?.type === "st_import";
  const completionSettings: CompletionSettings =
    prompts.completionSettings ?? {};
  const samplerOverrides: SamplerOverrides | null =
    preset?.parameters?.samplerOverrides ?? null;

  // Apply preset profile binding after the effective preset has been resolved.
  if (resolvedProfile.binding && blocks.length) {
    presetProfilesSvc.applyProfileToBlocks(blocks, resolvedProfile.binding);
  }
  const activationScripts = preset && blocks.length
    ? (await regexScriptsSvc.getPresetActivationScriptsAsync(ctx.userId, preset.id, { chatId: chat.id, characterId })) : [];
  const activationInputs = createActivationInputSnapshot({
    characterName: getEffectiveCharacterName(character),
    userName: persona?.name || "User",
    chatVariables: chat.metadata?.chat_variables,
    preset,
    profileValues: resolvedProfile.binding?.prompt_variables,
    patterns: activationScripts.map((script) => script.find_regex),
  });
  const promptActivation = preset && blocks.length
    ? await applyPromptActivations(
        blocks,
        activationScripts,
        messages,
        preset.id,
        ctx.signal,
        activationInputs,
      )
    : { states: [], errors: [] };
  presetProfilesSvc.normalizeCategoryBlockStates(blocks);

  profiler.addPhase("load-core-data", performance.now() - phaseStartedAt);

  // If no blocks, fall back to legacy mapping
  if (!blocks.length && !ctx.worldInfoQuery) {
    const legacyResult = await legacyAssembly(
      messages,
      ctx.generationType,
      character,
      persona,
      chat,
      connection,
      ctx.userId,
      ctx.userInput,
      ctx.signal,
      presetHistory,
    );
    return {
      ...legacyResult,
      variableStateSeed,
      ...(preset
        ? { resolvedPreset: { id: preset.id, name: preset.name, metadata: preset.metadata } }
        : {}),
    };
  }

  // ---- Pre-flight: prepare deferred cortex warm-cache task ----
  // The cortex warm-cache task is BUILT here but DEFERRED (see cortexGate
  // below): it parks until the function's finally releases it, so its
  // CPU-bound work (query embedding, LanceDB Arrow marshaling, cross-chat
  // linked retrieval) never interleaves with the cooperatively-yielding
  // assembly loop on this single thread — where it would otherwise be charged
  // to the assembly-loop phase. Prompt assembly only ever consumes warm-cache
  // hits on this request path; on a cold miss we use saved graph context and
  // available basic recall so vector retrieval never blocks generation.
  const cortexConfig =
    pf?.cortexConfig ?? memoryCortex.getCortexConfig(ctx.userId);
  const cortexEnabledForChat = memoryCortex.isCortexEnabledForChat(
    cortexConfig,
    chat.metadata,
  );
  let cortexChatMemSettings:
    | import("./embeddings.service").ChatMemorySettings
    | null = null;
  let cortexPerChatOverrides:
    | import("./embeddings.service").PerChatMemoryOverrides
    | null = null;

  let prepareCortexWarmJob: ((signal?: AbortSignal) => Promise<CortexWarmJob | undefined>) | undefined;
  if (cortexEnabledForChat && !ctx.worldInfoQuery) {
    const cmRaw =
      pf?.allSettings.get("chatMemorySettings") ??
      (await settingsSvc.getSettingAsync(ctx.userId, "chatMemorySettings"))?.value ??
      null;
    cortexChatMemSettings = cmRaw
      ? embeddingsSvc.normalizeChatMemorySettings(cmRaw)
      : null;
    cortexPerChatOverrides =
      (chat.metadata?.memory_settings as
        | import("./embeddings.service").PerChatMemoryOverrides
        | undefined) ?? null;
    const embCfgPromise = pf?.embeddingConfig
      ? Promise.resolve(pf.embeddingConfig)
      : embeddingsSvc.getEmbeddingConfig(ctx.userId);

    prepareCortexWarmJob = async (signal) => {
      if (signal?.aborted) return undefined;
      const embCfg = await embCfgPromise;
      if (signal?.aborted) return undefined;
      const effective = embeddingsSvc.resolveEffectiveChatMemorySettings(cortexChatMemSettings, embCfg);

      const cortexQueryText = await buildQueryText(
        messages,
        effective,
        buildMacroEnvForChat(ctx.userId, ctx.chatId),
        getReasoningStripOptions(ctx.userId),
      );
      const recentContent = messages
        .slice(-6)
        .map((m) => m.content)
        .join(" ");
      const emotionalContext = buildEmotionalContext(recentContent);

      const excludeMessageIds = buildMemoryExcludeMessageIds(
        messages,
        effective,
        cortexPerChatOverrides,
        ctx.excludeMessageId,
      );
      const mainQueryParams = {
        chatId: ctx.chatId,
        userId: ctx.userId,
        queryText: cortexQueryText,
        emotionalContext,
        generationType: ctx.generationType,
        topK: cortexPerChatOverrides?.retrievalTopK ?? effective.retrievalTopK,
        maxDistance: effective.similarityThreshold,
        includeConsolidations: cortexConfig.consolidation.enabled,
        includeRelationships: cortexConfig.retrieval.relationshipInjection,
        excludeMessageIds,
      };

      return {
        chatId: ctx.chatId,
        userId: ctx.userId,
        cortexConfig,
        mainQuery: mainQueryParams,
        linkedQueryText: cortexQueryText,
      };
    };

    if (!runningInAssemblyWorker()) {
      // Keep retrieval behind assembly completion. Worker assembly returns the
      // same prepared job below, and the host schedules it in its own process.
      const cortexGate = new Promise<void>((resolve) => { resolveCortexGate = resolve; });
      const prepare = prepareCortexWarmJob;
      scheduleCortexPromptWarm(ctx.userId, ctx.chatId, async (signal) => {
        await cortexGate;
        return prepare(signal);
      }, ctx.signal);
    }
  }

  // ---- Pre-flight: kick off databank retrieval ----
  // When chat.metadata.memory_isolation is set, the chat opts out of every
  // character-scoped memory source so a "fresh" chat can share a character
  // without inheriting prior conversation knowledge. We still honour chat-scoped
  // and global databanks, world books remain untouched (they read as lore, not
  // memory), and the character's own prompt fields (description, personality,
  // scenario, etc.) are always used — isolation only hides long-term recall.
  const memoryIsolated = chat.metadata?.memory_isolation === true;
  const databankCharIds =
    memoryIsolated || !character?.id ? [] : [character.id];
  const databankCrossRefs = {
    characterDatabankIds: memoryIsolated
      ? []
      : getCharacterDatabankIds(character?.extensions),
    chatDatabankIds:
      (chat.metadata?.chat_databank_ids as string[] | undefined) ?? [],
  };
  const activeDatabankIds = databankSvc.resolveActiveDatabankIds(
    ctx.userId,
    ctx.chatId,
    databankCharIds,
    databankCrossRefs,
  );
  const databankQueryPreview = messages
    .slice(-6)
    .map((m) => m.content)
    .join(" ");
  let assemblyEmbeddingConfigPromise: Promise<
    Awaited<ReturnType<typeof embeddingsSvc.getEmbeddingConfig>>
  > | null = null;
  const getAssemblyEmbeddingConfig = () => {
    if (pf?.embeddingConfig) {
      return Promise.resolve(pf.embeddingConfig);
    }
    if (!assemblyEmbeddingConfigPromise) {
      assemblyEmbeddingConfigPromise = embeddingsSvc.getEmbeddingConfig(
        ctx.userId,
      );
    }
    return assemblyEmbeddingConfigPromise;
  };
  let databankPrefetchPromise: Promise<
    import("./databank").DatabankRetrievalResult
  > | null = null;
  {
    if (activeDatabankIds.length > 0 && !ctx.worldInfoQuery) {
      const chatBgSignal = getChatBackgroundSignal(ctx.userId, ctx.chatId);
      const dbSignal = ctx.signal
        ? AbortSignal.any([ctx.signal, chatBgSignal])
        : chatBgSignal;

      databankPrefetchPromise = (async () => {
        const embCfg = await getAssemblyEmbeddingConfig();
        if (!embCfg.enabled) return { chunks: [], formatted: "", count: 0 };
        if (dbSignal.aborted) return { chunks: [], formatted: "", count: 0 };
        const retrievalTopK = databankSvc.loadDatabankSettings(
          ctx.userId,
        ).retrievalTopK;
        return await databankSvc.searchDatabanks(
          ctx.userId,
          ctx.chatId,
          activeDatabankIds,
          databankQueryPreview,
          retrievalTopK,
          dbSignal,
          (phase, ms) => profiler.addPhase(phase, ms),
        );
      })();

      const dbBgTask = databankPrefetchPromise.then(() => {}, () => {});
      trackChatBackgroundTask(ctx.userId, ctx.chatId, dbBgTask);

      void databankPrefetchPromise.catch((err) => {
        if (dbSignal.aborted) return;
        console.warn(
          "[prompt-assembly] Background databank query failed:",
          err,
        );
      });
    }
  }

  // ---- World Info activation ----
  phaseStartedAt = performance.now();
  const globalWorldBooks =
    pf?.allSettings.get("globalWorldBooks") ??
    ((await settingsSvc.getSettingAsync(ctx.userId, "globalWorldBooks"))?.value as
      | string[]
      | undefined) ??
    [];
  const chatWorldBookIds =
    (chat.metadata?.chat_world_book_ids as string[] | undefined) ?? [];
  const wiSources =
    pf?.worldInfoSources ??
    collectWorldInfoSources(
      ctx.userId,
      character,
      persona,
      globalWorldBooks,
      chatWorldBookIds,
      { chat, groupCharacters: pf?.groupCharacters },
    );
  let wiEntries = wiSources.entries;
  // Multiplayer: splice in active peers' attached persona lorebooks (relayed
  // from each peer's own instance, materialized into runtime entries). No-op for
  // single-user chats (provider returns null). These flow through the normal
  // interceptor + activation path below, so keyword matching / positions / token
  // budgeting all apply identically to host-owned world info.
  const mpWorldInfo = multiplayerWorldInfoProvider?.(ctx.chatId);
  if (mpWorldInfo && mpWorldInfo.entries.length > 0) {
    wiEntries = wiEntries.concat(mpWorldInfo.entries);
    for (const bookId of mpWorldInfo.bookIds) wiSources.bookSourceMap.set(bookId, "peer");
  }
  const wiState: WiState = (chat.metadata?.wi_state as WiState) ?? {};
  const configuredWorldInfoSettings =
    pf?.allSettings.get("worldInfoSettings") ??
    ((await settingsSvc.getSettingAsync(ctx.userId, "worldInfoSettings"))?.value as
      | Partial<WorldInfoSettings>
      | undefined) ??
    {};
  const normalizedWorldInfoSettings = normalizeWorldInfoSettings(
    configuredWorldInfoSettings,
  );
  // Lore selection and block evaluation must see the same request-local values.
  const profilePromptVariables = resolvedProfile.binding?.prompt_variables;
  const promptVariables = collectPromptVariables(blocks, preset, profilePromptVariables);
  initMacros();
  const groupCharsMap = pf?.groupCharacters;
  const resolveCharName = (cid: string) => {
    const char =
      groupCharsMap?.get(cid) ?? charactersSvc.getCharacter(ctx.userId, cid);
    return char ? getEffectiveCharacterName(char) : undefined;
  };
  const groupCharacterNames = resolveGroupCharacterNames(chat, resolveCharName);
  const mutedIds = chatsSvc.getGroupMutedIds(chat);
  const groupNotMutedNames =
    groupCharacterNames && mutedIds.length > 0
      ? resolveGroupCharacterNames(chat, (cid) =>
          mutedIds.includes(cid) ? undefined : resolveCharName(cid),
        )
      : undefined;
  const focusedCharacter = resolveCharacterWithAlternateFields(character, chat);
  // Resolve alternate field overrides, apply group card merge/swap mode, then
  // group scenario override. This is done at assembly time so chat settings and
  // mute state cannot be ignored by an older client payload.
  const effectiveCharacter = resolveGroupScenarioOverride(
    buildGroupMergedCharacter(
      focusedCharacter,
      chat,
      ctx.userId,
      groupCharsMap,
    ),
    chat,
    ctx.userId,
  );

  const macroEnv: MacroEnv = buildEnv({
    userId: ctx.userId,
    presetHistory,
    character: effectiveCharacter,
    focusedCharacter,
    persona,
    chat,
    messages,
    generationType: ctx.generationType,
    commit: ctx.worldInfoQuery ? false : ctx.macroCommit,
    connection,
    rejectedSwipe: ctx.rejectedSwipe,
    userInput: ctx.userInput,
    groupCharacterNames,
    groupNotMutedNames,
    targetCharacterId: ctx.targetCharacterId,
    targetCharacterName: ctx.targetCharacterId
      ? getEffectiveCharacterName(focusedCharacter)
      : undefined,
    signal: ctx.signal,
  });
  if (preset) {
    macroEnv.extra.presetId = preset.id;
    macroEnv.extra.presetMetadata = preset.metadata || {};
  }
  macroEnv.extra.promptActivation = promptActivation;
  macroEnv.extra.activationInputSnapshots = new Map(preset ? [[preset.id, activationInputs]] : []);

  // Prompt variables — resolve creator-defined schemas + end-user overrides and
  // surface them on env.extra so {{var::name}} / {{hasVar::name}} / {{varDefault::name}}
  // can read consistent values across every block in this assembly.
  applyPromptVariables(macroEnv, promptVariables);

  // A preset may read a turn before the history block renders it. Keep the source and the request-local frame separate.
  let scanMessages = messages;
  if (presetOwner && promptBehavior.ownerMessageFrame) {
    scanMessages = messages.filter(m => m.extra?.hidden !== true);
    const visible = scanMessages.filter(m => m.extra?.greeting !== true);
    if (visible.some(m => /\{[{#]|<(?:user|bot|char)>/i.test(m.content))) {
      const frame = await evaluatePresetHistory("", visible, false, macroEnv, presetOwner.extensionIdentifier, assemblyId, true);
      const variables = frame.variables === undefined ? {} : frame.variables;
      if (!variables || typeof variables !== "object" || Array.isArray(variables) ||
          Object.values(variables).some(value => typeof value !== "string")) {
        throw new OwnedMacroResultError(presetOwner.extensionIdentifier, "Invalid history frame variables");
      }
      const contents = new Map(visible.map((m, i) => [m.id, frame.turns[i].content]));
      macroEnv.ownedPresetFrame = { contents, variables: { ...variables } };
      scanMessages = scanMessages.map(m => contents.has(m.id) ? { ...m, content: contents.get(m.id)! } : m);
    }
  }
  const projectScanMessage = (m: Message): WorldInfoInterceptorMessageDTO => {
    const extra = (m.extra ?? {}) as { greeting?: unknown; greeting_index?: unknown };
    const isGreeting = extra.greeting === true;
    const greetingIndex = isGreeting && typeof extra.greeting_index === "number" ? extra.greeting_index : undefined;
    return {
      id: m.id,
      role: getMessageRole(m),
      content: m.content,
      is_user: m.is_user,
      is_greeting: isGreeting,
      ...(greetingIndex !== undefined ? { greeting_index: greetingIndex } : {}),
      swipe_id: m.swipe_id,
      index_in_chat: m.index_in_chat,
    };
  };
  const interception = await worldInfoInterceptorChain.run(
    wiEntries,
    {
      purpose: ctx.worldInfoQuery ? "query" : "prompt",
      dryRun: !!ctx.worldInfoQuery || ctx.macroCommit === false,
      chatId: ctx.chatId,
      characterId: character.id,
      userId: ctx.userId,
      messages: messages.map(projectScanMessage),
      chatTurn: messages.length,
      ...(scanMessages === messages ? {} : { ownerMessages: scanMessages.map(projectScanMessage) }),
      chatMetadata: chat.metadata ?? {},
      activationSettings: {
        globalScanDepth: normalizedWorldInfoSettings.globalScanDepth,
        maxRecursionPasses: normalizedWorldInfoSettings.maxRecursionPasses,
      },
    },
    ctx.userId,
    wiSources.bookSourceMap,
    presetOwner?.extensionIdentifier,
    presetOwner && preset ? {
      id: preset.id,
      metadata: preset.metadata?.[presetOwner.extensionIdentifier],
      userName: macroEnv.names.user,
      charName: macroEnv.names.char,
      personaText: macroEnv.character.persona,
      model: macroEnv.system.model,
      promptVariables: { ...promptVariables.promptVariables },
      promptVariableDefaults: { ...promptVariables.promptVariableDefaults },
      ...(macroEnv.ownedPresetFrame ? { frameVariables: macroEnv.ownedPresetFrame.variables } : {}),
    } : undefined,
  );
  for (const [bookId, source] of interception.additionalBookSources ?? []) wiSources.bookSourceMap.set(bookId, source);
  const worldInfoSettings: WorldInfoSettings = {
    ...normalizedWorldInfoSettings,
    maxRecursionPasses:
      interception.activationOverrides.disableRecursion === true
        ? 0
        : normalizedWorldInfoSettings.maxRecursionPasses,
  };
  const intercepted = interception.entries;
  const rawWiEntries = [...wiEntries, ...(interception.additionalEntries ?? [])];
  const hasCaptureRequests = interception.captureRequests.size > 0;
  const hasCapturedIds = [...interception.captureRequests.values()].some(
    (ids) => ids.size > 0,
  );
  const captureWiState =
    hasCapturedIds ? structuredClone(wiState) : null;
  const activationScanCache =
    captureWiState ? createWorldInfoActivationScanCache() : undefined;
  if (activationScanCache) {
    primeWorldInfoActivationScanCache(
      activationScanCache,
      [intercepted, rawWiEntries],
      worldInfoSettings,
    );
  }
  const namedOutletIds = new Set<string>();
  for (const [id, target] of interception.placementByEntryId) {
    if (target.ownerData || (target.type === "outlet_only" && target.slotName)) namedOutletIds.add(id);
  }
  const matchedIds = interception.notifyMatches ? new Set<string>() : undefined;
  const wiResult = profiler.measureSync(
    "world-info-keyword",
    () => activateWorldInfo({
      entries: intercepted,
      messages: scanMessages,
      chatTurn: scanMessages.length,
      wiState,
      settings: worldInfoSettings,
      scanCache: activationScanCache,
      matchedIds,
      sourceTokenBudget: interception.activationOverrides.sourceTokenBudget,
      selectionContentByEntryId: interception.selectionContentByEntryId,
      namedOutletIds,
    }),
  );

  if (matchedIds) await interception.notifyMatches!(matchedIds);

  // Yield after world-info activation — the keyword scanning loop above is
  // synchronous and can block for 50-200ms on large setups (hundreds of
  // entries × thousands of messages). Yielding here lets Bun drain its I/O
  // queue before the next heavy phase (vector retrieval, macro evaluation).
  if (wiEntries.length > 50) {
    await new Promise<void>((r) => setTimeout(r, 0));
  }

  // Optional vector retrieval for vectorized world book entries.
  // These entries are merged with keyword-activated entries when enabled.
  // When pre-computed results are available (from the generation pipeline's
  // council enrichment phase), reuse them to avoid redundant embedding queries.
  let vectorQueryPreview = "";
  let vectorRetrievalDetails: VectorWorldInfoRetrievalResult | null = null;
  let captureVectorQuery: PreparedWorldInfoVectorQuery | undefined;
  const vectorViewsEquivalent = areWorldInfoVectorViewsEquivalent(
    rawWiEntries,
    intercepted,
  );
  const captureVectorViewCanShareNative =
    captureWiState !== null && vectorViewsEquivalent;
  const nativeWorldInfoEntryIds = new Set(
    intercepted.map((entry) => entry.id),
  );
  let vectorActivated =
    ctx.precomputedVectorEntries &&
      !hasCaptureRequests &&
      vectorViewsEquivalent
      ? projectVectorActivatedEntries(
          ctx.precomputedVectorEntries.filter((item) =>
            nativeWorldInfoEntryIds.has(item.entry.id),
          ),
          intercepted,
        )
      : null;
  let rawVectorActivated: VectorActivatedEntry[] | null = null;
  if (!vectorActivated) {
    try {
      const detailed = await profiler.measure(
        "world-info-vector",
        () => collectVectorActivatedWorldInfoDetailed(
          ctx.userId,
          ctx.chatId,
          wiSources.worldBookIds,
          intercepted,
          messages,
          ctx.signal,
          worldInfoSettings,
        ),
      );
      vectorActivated = detailed.entries;
      vectorRetrievalDetails = detailed;
      vectorQueryPreview = detailed.queryPreview;
      if (detailed.queryPreview.length > 0) {
        captureVectorQuery = {
          queryPreview: detailed.queryPreview,
          queryScope: detailed.queryScope,
        };
      }
      if (captureVectorViewCanShareNative) {
        rawVectorActivated = projectVectorActivatedEntries(
          detailed.entries,
          rawWiEntries,
        );
      }

      if (detailed.blockerMessages.length > 0 && detailed.eligibleCount > 0) {
        console.log(
          "[prompt-assembly] Vector WI blocked: %s (eligible=%d, books=%d)",
          detailed.blockerMessages.join("; "),
          detailed.eligibleCount,
          wiSources.worldBookIds.length,
        );
      } else if (detailed.blockerMessages.length === 0) {
        console.log(
          "[prompt-assembly] Vector WI retrieval: eligible=%d, hits=%d, afterThreshold=%d, afterRerank=%d, shortlisted=%d (topK=%d, timingsMs queryBuild=%d embed=%d search=%d rank=%d total=%d)",
          detailed.eligibleCount,
          detailed.hitsBeforeThreshold,
          detailed.hitsAfterThreshold,
          detailed.hitsAfterRerankCutoff,
          detailed.entries.length,
          detailed.topK,
          Math.round(detailed.timingsMs?.queryBuildMs ?? 0),
          Math.round(detailed.timingsMs?.queryEmbedMs ?? 0),
          Math.round(detailed.timingsMs?.searchMs ?? 0),
          Math.round(detailed.timingsMs?.rankingMs ?? 0),
          Math.round(detailed.timingsMs?.totalMs ?? 0),
        );
      }
    } catch (err) {
      // Propagate aborts so the entire assembly unwinds instead of silently
      // continuing with keyword-only results after the user stopped generation.
      if (ctx.signal?.aborted || (err as any)?.name === "AbortError") throw err;
      console.warn(
        "[prompt-assembly] Vector world info activation failed, continuing with keyword-only:",
        err,
      );
      vectorActivated = [];
      if (captureVectorViewCanShareNative) rawVectorActivated = [];
    }
  }
  const worldInfoMergeOptions: WorldInfoMergeOptions = {
    hybridWeightMode: (await getAssemblyEmbeddingConfig()).hybrid_weight_mode,
  };
  const mergedWorldInfo = profiler.measureSync(
    "world-info-merge",
    () => mergeActivatedWorldInfoEntries(
      wiResult.activatedEntries,
      vectorActivated ?? [],
      worldInfoSettings,
      wiSources.bookSourceMap,
      wiSources.bookNameMap,
      undefined,
      interception.selectionContentByEntryId,
      { ...worldInfoMergeOptions, namedOutletIds, sourceTokenBudget: interception.activationOverrides.sourceTokenBudget },
    ),
  );
  const runtimeWorldInfoPlacements = buildRuntimeWorldInfoChatPlacements(
    mergedWorldInfo.activatedEntries,
    interception.placementByEntryId,
    wiResult.activationOrderById,
  );
  const runtimePlacementIds = new Set(
    runtimeWorldInfoPlacements.map((entry) => entry.id),
  );
  const outletOnlySlots = new Set<string>();
  const ownerRouting = new Map<string, Omit<Extract<WorldInfoRuntimePlacementDTO, { type: "outlet_only" }>, "type">>();
  for (const entry of mergedWorldInfo.activatedEntries) {
    const target = interception.placementByEntryId.get(entry.id);
    if (target?.type === "outlet_only") {
      outletOnlySlots.add(entry.id);
      const { type: _, ...routing } = target;
      ownerRouting.set(entry.id, routing);
    } else if (target?.ownerData) {
      ownerRouting.set(entry.id, { ownerData: target.ownerData });
    }
  }
  const outputWorldInfo = orderWorldInfoForOutput(
    mergedWorldInfo.activatedEntries,
    interception.insertionOrderByEntryId,
    ctx.worldInfoQuery && !ctx.worldInfoQuery.ownedPresetSnapshot ? new Set<string>() : runtimePlacementIds,
    wiResult.activationOrderById,
  );
  const ownedPresetWorldInfoEntries = presetOwner || ctx.worldInfoQuery?.ownedPresetSnapshot ? outputWorldInfo.map((entry) => ({
    id: entry.id,
    uid: entry.uid,
    world_book_id: entry.world_book_id,
    book_source: wiSources.bookSourceMap.get(entry.world_book_id) ?? null,
    comment: entry.comment,
    content: entry.content,
    position: outletOnlySlots.has(entry.id) ? 8 : entry.position,
    ...ownerRouting.get(entry.id),
    ...(entry.runtimeScan?.sourceOrder !== undefined ? { sourceOrder: entry.runtimeScan.sourceOrder } : {}),
    ...(wiResult.activationOrderById?.has(entry.id) ? { activationOrder: wiResult.activationOrderById.get(entry.id) } : {}),
    depth: entry.depth,
    role: entry.role,
    priority: entry.priority,
    order_value: entry.order_value,
    outlet_name: entry.outlet_name,
    constant: entry.constant,
    extensions: entry.extensions ?? {},
  })) : undefined;

  if (ctx.worldInfoQuery?.ownedPresetSnapshot) {
    return { messages: [], breakdown: [], parameters: {}, ownedPresetWorldInfoEntries, ownedPresetFrame: macroEnv.ownedPresetFrame };
  }
  // Owner-rendered entries stay in the snapshot and budget, bypassing the native macro pass.
  const ownedSlots = new Map<string, { before: WorldBookEntry[]; after: WorldBookEntry[] }>();
  if (presetOwner) {
    const lastInSlot = new Set<string>();
    for (const entry of outputWorldInfo) {
      const target = interception.placementByEntryId.get(entry.id);
      if (target?.type !== "preset_block") continue;
      const slot = ownedSlots.get(target.marker) ?? { before: [], after: [] };
      if (target.prepend) slot[target.side].unshift(entry);
      else slot[target.side].push(entry);
      ownedSlots.set(target.marker, slot);
      if (target.last) lastInSlot.add(entry.id);
      runtimePlacementIds.add(entry.id);
    }
    if (lastInSlot.size) {
      for (const slot of ownedSlots.values()) {
        for (const entries of [slot.before, slot.after]) {
          entries.sort((a, b) => Number(lastInSlot.has(a.id)) - Number(lastInSlot.has(b.id)));
        }
      }
    }
  }
  const excludedFromCacheIds =
    runtimePlacementIds.size === 0 && outletOnlySlots.size === 0
      ? null
      : new Set<string>([...runtimePlacementIds, ...outletOnlySlots]);
  const wiCache =
    excludedFromCacheIds === null && outputWorldInfo === mergedWorldInfo.activatedEntries
      ? mergedWorldInfo.cache
      : materializeWorldInfoCache(
          excludedFromCacheIds === null
            ? outputWorldInfo
            : outputWorldInfo.filter((entry) => !excludedFromCacheIds.has(entry.id)),
        );
  wiResult.activatedEntries = mergedWorldInfo.activatedEntries;
  const activatedWorldInfo = mergedWorldInfo.activatedWorldInfo;
  let spindleWorldInfoCaptures:
    | Record<string, ActivatedWorldInfoEntry[]>
    | undefined;
  if (hasCaptureRequests && !captureWiState) {
    spindleWorldInfoCaptures = buildWorldInfoCaptureMap(
      interception.captureRequests,
      [],
    );
  } else if (captureWiState) {
    const captureRandom = createWorldInfoCaptureRandom();
    const captureKeywordResult = profiler.measureSync(
      "world-info-capture-keyword",
      () => activateWorldInfo({
        entries: rawWiEntries,
        messages,
        chatTurn: messages.length,
        wiState: captureWiState,
        settings: worldInfoSettings,
        scanCache: activationScanCache,
        random: captureRandom,
      }),
    );
    if (!rawVectorActivated) {
      try {
        rawVectorActivated = (
          await profiler.measure(
            "world-info-capture-vector",
            () => collectVectorActivatedWorldInfoDetailed(
              ctx.userId,
              ctx.chatId,
              wiSources.worldBookIds,
              rawWiEntries,
              messages,
              ctx.signal,
              worldInfoSettings,
              captureVectorQuery,
            ),
          )
        ).entries;
      } catch (err) {
        if (ctx.signal?.aborted || (err as any)?.name === "AbortError") {
          throw err;
        }
        console.warn(
          "[prompt-assembly] Raw capture vector activation failed, continuing with keyword-only:",
          err,
        );
        rawVectorActivated = [];
      }
    }
    const capturedMergedWorldInfo = profiler.measureSync(
      "world-info-capture-merge",
      () => mergeActivatedWorldInfoEntries(
        captureKeywordResult.activatedEntries,
        rawVectorActivated ?? [],
        worldInfoSettings,
        wiSources.bookSourceMap,
        wiSources.bookNameMap,
        captureRandom,
        undefined,
        worldInfoMergeOptions,
      ),
    );
    spindleWorldInfoCaptures = buildWorldInfoCaptureMap(
      interception.captureRequests,
      capturedMergedWorldInfo.activatedWorldInfo,
    );
  }

  const worldInfoStats = {
    ...wiResult.stats,
    activatedBeforeBudget: mergedWorldInfo.activatedBeforeBudget,
    activatedAfterBudget: mergedWorldInfo.activatedAfterBudget,
    evictedByBudget: mergedWorldInfo.evictedByBudget,
    estimatedTokens: mergedWorldInfo.estimatedTokens,
    keywordActivated: mergedWorldInfo.keywordActivated,
    vectorActivated: mergedWorldInfo.vectorActivated,
    totalActivated: mergedWorldInfo.totalActivated,
    deduplicated: mergedWorldInfo.deduplicated,
    queryPreview: vectorQueryPreview,
    vectorRetrieval: vectorRetrievalDetails
      ? {
          eligibleCount: vectorRetrievalDetails.eligibleCount,
          hitsBeforeThreshold: vectorRetrievalDetails.hitsBeforeThreshold,
          hitsAfterThreshold: vectorRetrievalDetails.hitsAfterThreshold,
          thresholdRejected: vectorRetrievalDetails.thresholdRejected,
          hitsAfterRerankCutoff: vectorRetrievalDetails.hitsAfterRerankCutoff,
          rerankRejected: vectorRetrievalDetails.rerankRejected,
          topK: vectorRetrievalDetails.topK,
          blockerMessages: vectorRetrievalDetails.blockerMessages,
          timingsMs: {
            queryBuild: vectorRetrievalDetails.timingsMs?.queryBuildMs ?? 0,
            queryEmbed: vectorRetrievalDetails.timingsMs?.queryEmbedMs ?? 0,
            search: vectorRetrievalDetails.timingsMs?.searchMs ?? 0,
            ranking: vectorRetrievalDetails.timingsMs?.rankingMs ?? 0,
            merge: mergedWorldInfo.mergeDurationMs ?? 0,
            total:
              (vectorRetrievalDetails.timingsMs?.totalMs ?? 0) +
              (mergedWorldInfo.mergeDurationMs ?? 0),
          },
        }
      : undefined,
  };
  profiler.addPhase("world-info", performance.now() - phaseStartedAt);

  // ---- Defer WI state persistence to after generation ----
  // Only carry the keys this writer owns. The post-generation save uses
  // mergeChatMetadata so any user-driven changes (alt field selections, world
  // book attachments, author's notes) that landed during generation survive.
  const deferredWiState = {
    chatId: chat.id,
    partial: { wi_state: wiResult.wiState } as Record<string, any>,
  };

  // ---- Macro engine ----
  phaseStartedAt = performance.now();
  macroEnv.ownedPresetWorldInfoEntries = ownedPresetWorldInfoEntries;

  // A select variable may choose an in-memory insertion profile for its own
  // block. Project that configuration before ordering/rendering, rather than
  // asking macro output to mutate placement during the render pass.
  const effectiveBlocks = resolvePromptBlockPlacements(blocks, preset, profilePromptVariables);
  reorderBlocksByPosition(effectiveBlocks);

  // Use prefetched settings or batch-load all needed settings in a single query
  const settingsMap =
    pf?.allSettings ??
    (await settingsSvc.getSettingsByKeysAsync(ctx.userId, [
      "reasoningSettings",
      "selectedDefinition",
      "selectedBehaviors",
      "selectedPersonalities",
      "chimeraMode",
      "lumiaQuirks",
      "lumiaQuirksEnabled",
      "oocEnabled",
      "lumiaOOCInterval",
      "lumiaOOCStyle",
      "sovereignHand",
      "selectedLoomStyles",
      "selectedLoomUtils",
      "selectedLoomRetrofits",
      "guidedGenerations",
      "promptBias",
      "theme",
      "contextFilters",
      "summarization",
      "imageGeneration",
      "chatMemorySettings",
      "databankSettings",
      "council_settings",
    ]));

  // A connection's reasoning binding is the effective source for all
  // reasoning settings, including its custom request body. Fall back to the
  // user's global setting when the connection is unbound.
  const reasoningVal = resolveEffectiveReasoningSettings(
    connection,
    settingsMap.get("reasoningSettings"),
  );

  // Populate reasoning macros from the effective settings.
  if (reasoningVal) {
    macroEnv.extra.reasoningPrefix = reasoningVal.prefix ?? "";
    macroEnv.extra.reasoningSuffix = reasoningVal.suffix ?? "";
  }

  // Populate theme info for {{userColorMode}} macro
  const themeVal = settingsMap.get("theme");
  if (themeVal) {
    macroEnv.extra.theme = { mode: themeVal.mode ?? "dark" };
  }

  // Populate multiplayer room state for {{isMultiplayer}} / {{players}} /
  // {{playerCount}} / {{hostName}} / {{currentPlayer}}. Resolved via the
  // inverted provider so assembly stays decoupled from the multiplayer service.
  const multiplayerContext = multiplayerMacroContextProvider?.(ctx.chatId) ?? null;
  if (multiplayerContext) {
    macroEnv.extra.multiplayer = multiplayerContext;
  }

  // Populate Lumia / Loom / Council / OOC / Sovereign Hand context for macros
  populateLumiaLoomContext(macroEnv, ctx.userId, chat, ctx, settingsMap);
  macroEnv.extra.mcpTools = ctx.generationType !== "impersonate" &&
    completionSettings.enableFunctionCalling !== false
      ? ctx.mcpTools ?? getMcpInlineTools(ctx.userId).map((tool) => tool.definition)
      : [];
  const macroEnvSeed = cloneEnv(macroEnv);
  profiler.addPhase("macro-setup", performance.now() - phaseStartedAt);

  if (ctx.worldInfoQuery) {
    await resolveWorldInfoOutlets(outputWorldInfo, macroEnv, ctx.signal);
    const parameters = buildParameters(samplerOverrides, preset, reasoningVal, connection?.provider, connection?.model);
    const reserve = ctx.worldInfoQuery.reserveTokens;
    const contextSize = parameters.max_context_length;
    // Without a context size, prompt clipping has no limit either.
    const limit = reserve !== undefined && typeof contextSize === "number" && Number.isFinite(contextSize) && contextSize > 0
      ? contextSize - reserve
      : Infinity;
    const counter = limit === Infinity ? null : await resolveCounter(connection?.model || "");
    const resolved: LlmMessage[] = [];
    let tokens = 0;
    for (const [index, entry] of outputWorldInfo.entries()) {
      if (index % 32 === 0) await yieldAndCheckAbort(ctx.signal);
      const content = restoreLiteralBraces((await evaluateForPromptAssembly(entry.content, macroEnv)).text).trim();
      if (!content) continue;
      const size = counter?.count(content) ?? 0;
      if (tokens + size > limit) break;
      tokens += size;
      const entryPlacement = interception.placementByEntryId.get(entry.id);
      const role = entryPlacement?.type === "chat_depth" ? entryPlacement.role : entry.role;
      resolved.push({ content, role: role === "assistant" || role === "user" ? role : "system" });
    }
    return { messages: resolved, breakdown: [], parameters, activatedWorldInfo };
  }

  // ---- Impersonate one-liner mode: skip preset blocks, just chat history + impersonation prompt ----
  if (
    ctx.generationType === "impersonate" &&
    ctx.impersonateMode === "oneliner"
  ) {
    return await onelinerImpersonation(
      messages,
      character,
      persona,
      chat,
      connection,
      preset,
      promptBehavior,
      completionSettings,
      samplerOverrides,
      ctx,
      macroEnv,
      reasoningVal,
      presetOwner,
      assemblyId,
    );
  }

  // `preset` intentionally continues through the normal full-assembly path.
  // Its only difference from `prompts` is that the caller force-selects the
  // chat's dedicated impersonation preset.

  // ---- Pre-loop: retrieve chat vector memories ----
  phaseStartedAt = performance.now();
  // Reuse settings resolved during cortex pre-flight (avoids duplicate DB reads).
  // Fall back to batch-loaded settings for the non-cortex path.
  const chatMemSettingsRaw = settingsMap.get("chatMemorySettings") ?? null;
  const chatMemSettings =
    cortexChatMemSettings ??
    (chatMemSettingsRaw
      ? embeddingsSvc.normalizeChatMemorySettings(chatMemSettingsRaw)
      : null);
  const databankSettings = databankSvc.normalizeDatabankSettings(
    settingsMap.get("databankSettings"),
  );
  const perChatOverrides =
    cortexPerChatOverrides ??
    (chat.metadata?.memory_settings as
      | import("./embeddings.service").PerChatMemoryOverrides
      | undefined) ??
    null;

  const effectiveHistoryMessages = selectCortexHistoryMessages(
    messages,
    settingsMap.get("summarization") as { messageLimitEnabled?: boolean; messageLimitCount?: number } | undefined,
    contextAnchorIndex,
  );
  const hasActiveHistoryBlock = effectiveBlocks.some((block) => block.enabled && block.marker === "chat_history" &&
    (!block.injectionTrigger?.length || block.injectionTrigger.includes(ctx.generationType)) &&
    promptBlockMatchesCharacterTags(block.characterTagTrigger, focusedCharacter.tags));
  const cortexHistoryPlan = cortexEnabledForChat && hasActiveHistoryBlock
    ? buildCortexHistoryPlan(chat.id, effectiveHistoryMessages, cortexConfig, contextAnchorIndex, ctx.continueMessageId)
    : undefined;

  const {
    memoryResult,
    combinedFormatted,
    effectiveMemoryEnabled,
    memoryFallbackAllowed,
  } = await populateMemoryMacroContext({
    userId: ctx.userId,
    chat,
    character,
    messages,
    macroEnv,
    chatMemorySettings: chatMemSettings,
    perChatOverrides,
    cortexConfig,
    excludeMessageId: ctx.excludeMessageId,
    cortexCache: ctx.cortexCache,
    historyPlan: cortexHistoryPlan ?? null,
  });
  profiler.addPhase("memory-retrieval", performance.now() - phaseStartedAt);

  // ---- Databank retrieval ----
  phaseStartedAt = performance.now();
  // Use the warm-cache pattern: check if a previous generation cached results.
  // On a cold miss, await the pre-flight query so the current generation still
  // gets databank context instead of only warming the cache for the next send.
  const databankEmbCfg = await getAssemblyEmbeddingConfig();
  let databankResult = databankSvc.getCachedDatabankResult(
    ctx.userId,
    ctx.chatId,
    activeDatabankIds,
    databankQueryPreview,
    databankSettings.retrievalTopK,
  );
  let databankRetrievalState: DatabankStats["retrievalState"] =
    "skipped_no_active_banks";
  if (activeDatabankIds.length === 0) {
    databankResult = { chunks: [], formatted: "", count: 0 };
  } else if (!databankEmbCfg.enabled) {
    databankRetrievalState = "skipped_embeddings_disabled";
    databankResult = { chunks: [], formatted: "", count: 0 };
  } else if (databankResult) {
    databankRetrievalState = "cache_hit";
  } else if (databankPrefetchPromise) {
    databankResult = await databankPrefetchPromise;
    databankRetrievalState = "awaited_prefetch";
  } else {
    databankResult = await databankSvc.searchDatabanks(
      ctx.userId,
      ctx.chatId,
      activeDatabankIds,
      databankQueryPreview,
      databankSettings.retrievalTopK,
      ctx.signal,
      (phase, ms) => profiler.addPhase(phase, ms),
    );
    databankRetrievalState = "awaited_direct";
  }

  macroEnv.extra.databank = {
    chunks: databankResult?.chunks ?? [],
    formatted: databankResult?.formatted ?? "",
    count: databankResult?.count ?? 0,
    enabled: activeDatabankIds.length > 0,
  };
  profiler.addPhase("databank-retrieval", performance.now() - phaseStartedAt);

  const ownerMetadata = presetOwner ? (preset?.metadata?.[presetOwner.extensionIdentifier] ?? {}) : undefined;
  const {
    memory: macroHandlesMemory,
    databank: macroHandlesDatabank,
    systemPrompt: hasSystemPromptPlacement,
    postHistoryInstructions: hasPostHistoryInstructionsPlacement,
  } = detectPromptContentPlacements(
    effectiveBlocks,
    ctx.generationType,
    focusedCharacter.tags,
    ownerMetadata,
  );

  // ---- Resolve #mentions in user messages ----
  phaseStartedAt = performance.now();
  // Two-phase, deduped across history:
  //   1. Extract slugs from every user message (pure regex, no I/O).
  //   2. Single sync batch lookup: which slugs map to valid docs in active scope.
  //   3. Strip resolved #tags from every user message.
  //   4. Full document content is fetched ONCE, only for the LAST user
  //      message's slugs (the only ones that contribute to the appendix).
  let databankMentionAppendix = "";
  {
    const charIds = databankCharIds;
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].is_user) {
        lastUserIdx = i;
        break;
      }
    }

    const perMessageSlugs: Array<Set<string> | null> = new Array(messages.length).fill(null);
    const allSlugs = new Set<string>();
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (!msg.is_user || !msg.content.includes("#")) continue;
      const slugs = databankSvc.extractMentionSlugs(msg.content);
      if (slugs.size === 0) continue;
      perMessageSlugs[i] = slugs;
      for (const s of slugs) allSlugs.add(s);
    }

    if (allSlugs.size > 0) {
      try {
        const { validSlugs, docs } = databankSvc.lookupSlugsInScope(
          ctx.userId,
          allSlugs,
          ctx.chatId,
          charIds,
        );

        if (validSlugs.size > 0) {
          let mentionYieldCounter = 0;
          for (let i = 0; i < messages.length; i++) {
            const slugs = perMessageSlugs[i];
            if (!slugs) continue;
            if ((mentionYieldCounter++ & 15) === 0) {
              await yieldAndCheckAbort(ctx.signal);
            } else if (ctx.signal?.aborted) {
              throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
            }
            const stripped = databankSvc.stripMentions(messages[i].content, validSlugs);
            if (stripped !== messages[i].content) {
              messages[i].content = stripped;
            }
          }

          const lastSlugs = lastUserIdx >= 0 ? perMessageSlugs[lastUserIdx] : null;
          if (lastSlugs && lastSlugs.size > 0) {
            const lastValid = new Set<string>();
            for (const s of lastSlugs) if (validSlugs.has(s)) lastValid.add(s);
            if (lastValid.size > 0) {
              const resolved = await databankSvc.resolveSlugContent(
                ctx.userId,
                ctx.chatId,
                lastValid,
                docs,
                ctx.signal,
              );
              if (resolved.length > 0) {
                databankMentionAppendix = databankSvc.formatMentionsAsAppendix(resolved);
              }
            }
          }
        }
      } catch (err) {
        console.warn(
          "[prompt-assembly] Databank mention resolution failed:",
          err,
        );
      }
    }
  }
  profiler.addPhase("databank-mentions", performance.now() - phaseStartedAt);

  phaseStartedAt = performance.now();
  await resolveWorldInfoOutlets(
    outputWorldInfo,
    macroEnv,
    ctx.signal,
  );

  // ---- Resolve macros in world info entries ----
  // WI entry content may contain macros (e.g. {{user}}, {{char}}, {{time}}).
  // Resolve them before injection so all positions get macro-evaluated content.
  // Flattened into a single loop across all buckets with cooperative yields
  // every 8 entries so /generate/stop can land during large lorebooks.
  {
    const allWiEntries: Array<{ content: string } | RuntimeWorldInfoChatPlacementEntry>[] = [
      wiCache.before,
      wiCache.after,
      wiCache.anBefore,
      wiCache.anAfter,
      wiCache.emBefore,
      wiCache.emAfter,
      wiCache.depth,
      wiCache.atMarker,
      wiCache.pinnedMarkers,
      runtimeWorldInfoPlacements,
    ];
    let wiEvalCounter = 0;
    for (const bucket of allWiEntries) {
      for (const entry of bucket) {
        if ((wiEvalCounter++ & 7) === 0) {
          await yieldAndCheckAbort(ctx.signal);
        } else if (ctx.signal?.aborted) {
          throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        if (presetOwner && "placement" in entry && entry.placement.owned) {
          entry.content = await evaluatePresetPromptSource(
            entry.content,
            { ...macroEnv, extra: { ...macroEnv.extra, worldInfoEntryId: entry.id } },
            "prompt_source:preset_setting", presetOwner, assemblyId,
          );
        } else {
          entry.content = (await evaluateForPromptAssembly(entry.content, macroEnv)).text;
        }
      }
    }
  }
  pruneEmptyWorldInfoCacheEntries(wiCache);
  const historyPrefix = !!presetOwner && promptBehavior.includeNewChatPromptInHistory === true;
  for (let index = runtimeWorldInfoPlacements.length - 1; index >= 0; index--) {
    const entry = runtimeWorldInfoPlacements[index];
    if (!(historyPrefix && entry.placement.owned) && !entry.content.trim()) {
      runtimeWorldInfoPlacements.splice(index, 1);
    }
  }

  // Populate {{wi_marker}} — all position-7 entries joined by double newlines
  if (wiCache.atMarker.length > 0) {
    macroEnv.extra.worldInfoAtMarker = wiCache.atMarker
      .map((e) => e.content)
      .join("\n\n");
  } else {
    macroEnv.extra.worldInfoAtMarker = "";
  }

  profiler.addPhase("macro-prepass", performance.now() - phaseStartedAt);

  // Yield before the main block iteration — WI macro evaluation above can run
  // 100s of macro expansions back-to-back with only microtask yields between
  // them. A macrotask yield here gives /generate/stop a window to land.
  await yieldAndCheckAbort(ctx.signal);

  // ---- Assembly loop ----
  const result: LlmMessage[] = [];
  const breakdown: AssemblyBreakdownEntry[] = [];
  const pendingAppends: PendingAppend[] = [];
  const pendingDepthBlocks: {
    role: LlmMessage["role"];
    depth: number;
    content: string;
    tokenCountContent?: string;
    attributesWorldInfoMarkerTokens?: boolean;
    blockName: string;
    blockId: string;
    marker?: string;
    worldInfo?: boolean;
    opaque?: boolean;
  }[] = [];
  let chatHistoryInserted = false;
  let chatHistoryCount = 0;
  let hasWiBefore = false;
  let hasWiAfter = false;
  let firstChatIdx = -1;
  const standaloneHistorySeparators = new WeakSet<LlmMessage>();
  let blockYieldCounter = 0;
  phaseStartedAt = performance.now();

  // Older presets have no character-instruction slots. Keep populated card
  // fields useful by default while allowing explicit markers/macros to place
  // them (or disabled markers to suppress them).
  if (!presetOwner && !hasSystemPromptPlacement && effectiveCharacter.system_prompt) {
    const resolved = normalizePromptBlockText(await evaluateHostPromptSource(
      "{{system}}", macroEnv, "prompt_source:character_wrapper",
    ));
    if (resolved) {
      result.push({ role: "system", content: resolved });
      breakdown.push({
        type: "block", name: "Character System Prompt", role: "system",
        content: resolved, marker: "system_prompt",
      });
    }
  }
  // Marker-pinned WI entries (position-7 entries whose wi_marker targets a
  // specific loom block): splice adjacent to that block rather than joining
  // the legacy {{wi_marker}} macro pool. Group by target marker, then by side.
  type PinnedMarkerEntry = WorldInfoCache["pinnedMarkers"][number];
  const pinnedByMarker = new Map<
    string,
    { before: PinnedMarkerEntry[]; after: PinnedMarkerEntry[] }
  >();
  for (const pin of wiCache.pinnedMarkers) {
    let slot = pinnedByMarker.get(pin.marker);
    if (!slot) {
      slot = { before: [], after: [] };
      pinnedByMarker.set(pin.marker, slot);
    }
    slot[pin.side].push(pin);
  }
  // "After" entries for a block are flushed at the top of the NEXT iteration
  // so they always trail the block's full output — including multi-message
  // blocks like chat_history, which push several messages before the loop
  // advances. The final block's after-entries are flushed after the loop.
  let pendingPinnedAfter: PinnedMarkerEntry[] | null = null;
  let pendingOwnedAfter: { block: PromptBlock; entries: WorldBookEntry[] } | undefined;
  const sharedEntries = new Map<string, LlmMessage>();
  const emitOwnedEntries = async (block: PromptBlock, entries: WorldBookEntry[]) => {
    for (const entry of entries) {
      ctx.signal?.throwIfAborted();
      const shared = sharedEntries.get(entry.id);
      const content = shared && typeof shared.content === "string" ? shared.content : await evaluatePromptBlockContent(
        block.content || "",
        { ...macroEnv, extra: { ...macroEnv.extra, worldInfoEntryId: entry.id } },
        block, presetOwner, assemblyId,
      );
      if (!content.trim()) continue;
      const role = entry.role === "user" || entry.role === "assistant" ? entry.role : "system";
      const name = formatWorldInfoBreakdownName(`WI @ ${block.marker ?? block.name}`, getRuntimeWorldInfoEntryLabel(entry));
      if (block.position === "in_history") {
        pendingDepthBlocks.push({
          role, content, depth: Math.max(0, block.depth || 0), blockName: name, blockId: block.id,
          worldInfo: true, opaque: true,
        });
      } else {
        const message = shared ?? markAsWorldInfoEntry({ role, content });
        const target = interception.placementByEntryId.get(entry.id);
        if (target?.type === "preset_block" && target.shared) sharedEntries.set(entry.id, message);
        markAsOpaqueMacroOutput(message);
        result.push(message);
        breakdown.push({ type: "world_info", name, role, content });
      }
    }
  };

  for (const block of effectiveBlocks) {
    // Flush the previous block's marker-pinned "after" entries before this
    // iteration emits anything. Runs unconditionally — it belongs to the
    // previous block, so it must land even if this block is skipped below.
    if (pendingOwnedAfter) {
      await emitOwnedEntries(pendingOwnedAfter.block, pendingOwnedAfter.entries);
      pendingOwnedAfter = undefined;
    }
    if (pendingPinnedAfter) {
      pushPinnedMarkerEntries(result, breakdown, pendingPinnedAfter);
      pendingPinnedAfter = null;
    }
    // Skip disabled blocks
    if (!block.enabled) continue;

    // Cooperative cancellation: yield every 4 enabled blocks so a pending
    // /generate/stop can interrupt the chain of macro evaluations below.
    // Microtask awaits in each handler don't drain Bun's HTTP queue on
    // constrained runtimes — we need a real macrotask tick.
    if ((blockYieldCounter++ & 3) === 0) {
      await yieldAndCheckAbort(ctx.signal);
    } else if (ctx.signal?.aborted) {
      throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    // Skip category markers only if they carry no content
    if (block.marker === "category" && !block.content?.trim()) continue;

    // Injection trigger filtering — if block specifies triggers, skip if current
    // generation type is not in the list
    if (block.injectionTrigger && block.injectionTrigger.length > 0) {
      if (!block.injectionTrigger.includes(ctx.generationType)) continue;
    }
    if (!promptBlockMatchesCharacterTags(block.characterTagTrigger, focusedCharacter.tags)) {
      continue;
    }
    // Native markers and their pins run once. Owned placements follow every authored block.
    const repeatedWorldInfo = (block.marker === "world_info_before" && hasWiBefore)
      || (block.marker === "world_info_after" && hasWiAfter);
    const pin = block.marker && !repeatedWorldInfo ? pinnedByMarker.get(block.marker) : undefined;
    if (pin) {
      pushPinnedMarkerEntries(result, breakdown, pin.before);
      if (pin.after.length > 0) {
        pendingPinnedAfter = pin.after;
      }
    }

    // Only the first description may carry a native marker. Its owned siblings have independent wrappers.
    const ownerBlockType = ownerMetadata?.blockMeta?.[block.id]?.type;
    const slotMarker = block.marker ?? (ownerBlockType === "description" ? "char_description" : ownerBlockType);
    const slot = slotMarker ? ownedSlots.get(slotMarker) : undefined;
    if (slot) {
      if (slot.before.length) await emitOwnedEntries(block, slot.before);
      if (slot.after.length) pendingOwnedAfter = { block, entries: slot.after };
    }

    if (repeatedWorldInfo) continue;

    // ---- Handle by marker type ----

    if (block.marker === "chat_history") {
      // Inject memories as system message ONLY if no macro handles them AND
      // the global injection strategy allows fallback injection.
      if (
        !macroHandlesMemory &&
        effectiveMemoryEnabled &&
        combinedFormatted &&
        memoryFallbackAllowed
      ) {
        const memoryContent = combinedFormatted;
        result.push({ role: "system", content: memoryContent });
        breakdown.push({
          type: "long_term_memory",
          name: "Long-Term Memory",
          role: "system",
          content: memoryContent,
        });
      }

      // Inject databank content as system message ONLY if no macro handles it
      if (!macroHandlesDatabank && macroEnv.extra.databank?.count > 0) {
        const databankContent = macroEnv.extra.databank.formatted;
        result.push({ role: "system", content: databankContent });
        breakdown.push({
          type: "databank",
          name: "Databank",
          role: "system",
          content: databankContent,
        });
      }

      const historyMode = promptBehavior.ownerHistory;
      const renderedTurns = new Map<string, OwnedPresetHistory["turns"][number]>();
      let renderedOpening: OwnedPresetHistory["turns"][number] | undefined;
      const ownerHistory = presetOwner && (historyMode === "all" || historyMode === "macros");
      if (ownerHistory) {
        const selected = effectiveHistoryMessages.filter(msg =>
          msg.extra?.hidden !== true && !cortexHistoryPlan?.replacedMessageIds.has(msg.id)
          && !cortexHistoryPlan?.replacements.has(msg.id)
          && (historyMode === "all" || /\{[{#]|<(?:user|bot|char|Thoughts)>/i.test(msg.content)));
        const examples = effectiveCharacter.mes_example ?? "";
        // A full-history template may add a name to the otherwise empty opening of a solo card.
        const emptyOpening = historyMode === "all" && !effectiveCharacter.first_mes && chat.metadata?.group !== true
          && !messages.some(msg => msg.extra?.greeting === true);
        if (examples.trim() || selected.length || emptyOpening) {
          const history = await evaluatePresetHistory(examples, selected, emptyOpening, macroEnv, presetOwner.extensionIdentifier, assemblyId);
          for (const { role, content, name } of history.examples) {
            if (!content.trim()) continue;
            result.push(markAsOpaqueMacroOutput({
              role, content, ...(name ? { name } : {}), __isHistoryItem: true,
              ...(role === "system" ? { __isHistoryPrefix: true } : {}),
            }));
            breakdown.push({ type: "block", name: "Example", role, content });
          }
          if (emptyOpening) renderedOpening = history.turns[0];
          selected.forEach((msg, i) => renderedTurns.set(msg.id, history.turns[i + Number(emptyOpening)]));
        }
      }

      // Some owners slice the prompt prefix and the real turns as one history.
      const repeatSeparator = importedFromSillyTavern || historyPrefix;
      if (repeatSeparator || isGenuinelyNewChat(messages)) {
        const {
          prompt: newChatPrompt,
          label: newChatPromptLabel,
        } = resolveNewChatPromptConfig(
          promptBehavior,
          chat.metadata?.group === true,
        );
        if (newChatPrompt) {
          const resolved = await evaluatePresetPromptSource(
            newChatPrompt,
            macroEnv,
            "prompt_source:preset_setting",
            presetOwner,
            assemblyId,
          );
          const trimmed = resolved.trim();
          if (trimmed && (repeatSeparator || !isDecorativeNewChatSeparator(trimmed))) {
            const content = importedFromSillyTavern || presetOwner ? resolved : trimmed;
            const msg: LlmMessage = { role: "system", content };
            if (repeatSeparator) standaloneHistorySeparators.add(msg);
            // A synthetic prefix has no persisted ID. Preserve it across source metadata validation.
            if (historyPrefix) msg.__isHistoryPrefix = true;
            if (presetOwner) markAsOpaqueMacroOutput(msg);
            result.push(msg);
            breakdown.push({
              type: "separator",
              name: newChatPromptLabel,
              role: "system",
              content,
            });
          }
        }
      }

      if (renderedOpening?.content.trim()) {
        const { role, content, nameAdded } = renderedOpening;
        result.push(markAsOpaqueMacroOutput({
          role, content, __isHistoryItem: true, ...(nameAdded ? { __historyNameAdded: true } : {}),
        }));
        breakdown.push({ type: "block", name: "Opening", role, content });
      }

      // Multiplayer: inject the cast of remote participants (name + persona)
      // just before chat history, so the model can tell the co-located humans
      // apart. No-op for normal single-user chats (provider returns []).
      const mpCast = multiplayerPersonaProvider?.(ctx.chatId);
      if (mpCast && mpCast.length > 0) {
        const castContent =
          "[Other people in this chat]\n" +
          mpCast
            .map((p) => (p.description ? `- ${p.name}: ${p.description}` : `- ${p.name}`))
            .join("\n");
        result.push({ role: "system", content: castContent });
        breakdown.push({
          type: "separator",
          name: "Multiplayer Participants",
          role: "system",
          content: castContent,
        });
      }

      firstChatIdx = result.length;

      // Select original turns before compression so a summary cannot pull
      // history back across the message limit or a regeneration boundary.
      const effectiveMessages = effectiveHistoryMessages;
      const generatedImageContextPolicy = resolveGeneratedImageContextPolicy(
        settingsMap.get("imageGeneration"),
        effectiveMessages,
      );

      // Insert chat messages — evaluate macros in each message's content
      // Skip messages marked as hidden drafts (extra.hidden === true)
      // (excludeMessageId is already filtered out at the top of assemblePrompt)
      // Pre-resolve all attachment files in parallel so the per-message loop
      // doesn't pay sequential file I/O costs per attachment.
      const attachmentSources = new Map<string, MessageAttachment>();
      for (const msg of effectiveMessages) {
        if (msg.extra?.hidden === true) continue;
        if (cortexHistoryPlan?.replacedMessageIds.has(msg.id)) continue;
        const atts = attachmentsForContext(msg, generatedImageContextPolicy);
        for (const att of atts) {
          if (att.image_id) attachmentSources.set(attachmentCacheKey(att), att);
        }
      }
      const attachmentCache = new Map<string, string | null>();
      if (attachmentSources.size > 0) {
        const entries = await Promise.all(
          [...attachmentSources].map(
            async ([key, attachment]) =>
              [key, await resolveAttachmentBase64(ctx.userId, attachment)] as const,
          ),
        );
        for (const [key, b64] of entries) attachmentCache.set(key, b64);
      }

      let historyCount = 0;
      let chatHistoryYieldCounter = 0;
      for (const msg of effectiveMessages) {
        if (msg.extra?.hidden === true) continue;
        // Cooperative yield every 16 messages. The previous fix yielded once
        // per block (≈30 times across the whole assembly), but long chats do
        // all their macro work inside THIS single block and only yielded once
        // before entering the loop. On a 200-message chat that's 200 sequential
        // awaits on microtasks — Bun's HTTP queue never drains and the stop
        // button is dead until the loop completes.
        if ((chatHistoryYieldCounter++ & 15) === 0) {
          await yieldAndCheckAbort(ctx.signal);
        } else if (ctx.signal?.aborted) {
          throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        const rendered = renderedTurns.get(msg.id);
        const role = rendered?.role ?? getMessageRole(msg);
        const replacement = cortexHistoryPlan?.replacements.get(msg.id);
        if (replacement) {
          result.push(markAsChatHistory({
            role, content: replacement.content, [CORTEX_HISTORY_SUMMARY_KEY]: true,
          } as LlmMessage, { id: msg.id, index_in_chat: msg.index_in_chat }));
          historyCount++;
          continue;
        }
        if (cortexHistoryPlan?.replacedMessageIds.has(msg.id)) continue;
        // Inline fast-path: most stored messages contain no macro markers.
        // Skip the full evaluate() call (lex → parse → AST walk → diagnostics
        // alloc) when no markers are present. This mirrors the evaluator's own
        // fast-path but avoids the function-call overhead and 4 string scans
        // that evaluate() performs before reaching its early return.
        const rawContent = rendered?.content ?? shieldMessageLiterals(msg.content, msg);
        const needsEval =
          rawContent.includes("{{") ||
          rawContent.includes("<USER>") ||
          rawContent.includes("<BOT>") ||
          rawContent.includes("<CHAR>");
        const visibleResolvedContent = !rendered && needsEval
          ? await withJsonBlocksProtected(rawContent, macroEnv, async (protectedContent) =>
              healFormattingArtifacts(
                (await evaluateForPromptAssembly(protectedContent, macroEnv)).text,
              ),
            )
          : rawContent;
        const resolvedContent = appendAssociativeRegexContext(visibleResolvedContent, msg);
        const attachments = attachmentsForContext(msg, generatedImageContextPolicy);
        if ((rendered || msg.extra?.image_gen) && resolvedContent.trim().length === 0 && attachments.length === 0) {
          continue;
        }

        // Multiplayer: prefix peer-authored turns with the speaker name so the
        // model can attribute messages to the right person. Guarded by
        // extra.mp (set only on peer messages), so normal chats are untouched.
        const mpSpeaker =
          msg.is_user && msg.extra?.mp && typeof msg.name === "string" && msg.name.length > 0
            ? msg.name
            : null;
        const contentForPrompt = mpSpeaker ? `${mpSpeaker}: ${resolvedContent}` : resolvedContent;
        const reasoning = role === "assistant" ? getStoredReasoningCarrier(msg, connection) : {};

        if (attachments.length > 0) {
          // Build multipart content: text + attachment parts. Skip the text part
          // when it's blank so strict providers (Anthropic et al) don't reject
          // the request for empty content blocks.
          const parts: import("../llm/types").LlmMessagePart[] = [];
          if (contentForPrompt.trim().length > 0) {
            parts.push({ type: "text", text: contentForPrompt });
          }
          for (const att of attachments) {
            const b64 = attachmentCache.get(attachmentCacheKey(att)) ?? null;
            if (!b64) continue;
            if (att.type === "image") {
              parts.push({
                type: "image",
                data: b64,
                mime_type: att.mime_type,
              });
            } else if (att.type === "audio") {
              parts.push({
                type: "audio",
                data: b64,
                mime_type: att.mime_type,
              });
            } else if (att.type === "video") {
              parts.push({
                type: "video",
                data: b64,
                mime_type: att.mime_type,
              });
            }
          }
          const source = {
            id: msg.id,
            index_in_chat: msg.index_in_chat,
            metadata: msg.extra?.spindle_metadata,
          };
          const contextAnchorProtected =
            contextAnchorIndex != null &&
            msg.index_in_chat >= contextAnchorIndex;
          if (parts.length > 0) {
            result.push(
              markAsChatHistory(
                { role, content: parts, ...reasoning },
                source,
                contextAnchorProtected,
              ),
            );
          } else {
            result.push(
              markAsChatHistory(
                {
                  role,
                  content: contentForPrompt,
                  ...reasoning,
                },
                source,
                contextAnchorProtected,
              ),
            );
          }
        } else {
          result.push(
            markAsChatHistory(
              {
                role,
                content: contentForPrompt,
                ...reasoning,
              },
              {
                id: msg.id,
                index_in_chat: msg.index_in_chat,
                metadata: msg.extra?.spindle_metadata,
              },
              contextAnchorIndex != null &&
                msg.index_in_chat >= contextAnchorIndex,
            ),
          );
        }
        if (ownerHistory && msg.extra?.greeting === true) {
          result[result.length - 1].__isHistoryGreeting = true;
        }
        if (rendered) {
          const message = markAsOpaqueMacroOutput(result[result.length - 1]);
          if (rendered.nameAdded) message.__historyNameAdded = true;
          if (role === "system") standaloneHistorySeparators.add(message);
        }
        historyCount++;
      }
      breakdown.push({
        type: "chat_history",
        name: "Chat History",
        messageCount: historyCount,
        firstMessageIndex: firstChatIdx,
        // Intentionally omit content. The assembled messages are the canonical
        // history snapshot used for token counting and prompt inspection. A
        // second joined copy made long-chat worker results and generation WS
        // events grow by multiple megabytes without adding information.
      });

      // Append databank #mention context to the last user message
      if (databankMentionAppendix) {
        for (let i = result.length - 1; i >= firstChatIdx; i--) {
          if (result[i].role === "user") {
            if (typeof result[i].content === "string") {
              result[i] = {
                ...result[i],
                content: result[i].content + databankMentionAppendix,
              };
            } else {
              const parts = [
                ...(result[i]
                  .content as import("../llm/types").LlmMessagePart[]),
              ];
              const textIdx = parts.findIndex((p) => p.type === "text");
              if (textIdx >= 0) {
                const tp = parts[textIdx] as import("../llm/types").LlmTextPart;
                parts[textIdx] = {
                  type: "text",
                  text: tp.text + databankMentionAppendix,
                };
              } else {
                parts.unshift({ type: "text", text: databankMentionAppendix });
              }
              result[i] = { ...result[i], content: parts };
            }
            breakdown.push({
              type: "databank_mention",
              name: "Databank Reference",
              role: "user",
              content: databankMentionAppendix,
            });
            break;
          }
        }
      }

      // A preset owner may slice individual turns or deliberately assign consecutive user roles.
      if (!ownerHistory) {
        historyCount = mergeConsecutiveUserMessages(result, firstChatIdx, historyCount);
      }

      chatHistoryInserted = true;
      chatHistoryCount = historyCount;

      // Strip reasoning from older chat history messages based on keepInHistory
      if (reasoningVal) {
        stripReasoningFromChatHistory(
          result,
          firstChatIdx,
          historyCount,
          reasoningVal,
        );
      }

      // Apply context filters (details blocks, loom tags, HTML tags)
      const contextFiltersVal = settingsMap.get("contextFilters") as
        | ContextFilters
        | undefined;
      if (contextFiltersVal) {
        applyContextFilters(
          result,
          firstChatIdx,
          historyCount,
          contextFiltersVal,
        );
      }
      continue;
    }

    if (block.marker === "world_info_before") {
      hasWiBefore = true;
      if (wiCache.before.length > 0) {
        for (const entry of wiCache.before) {
          const role = (block.role as LlmMessage["role"]) || entry.role;
          // In-history markers splice their entries into chat history at the
          // block depth, like other in-history blocks.
          if (block.position === "in_history") {
            pendingDepthBlocks.push({
              role,
              depth: Math.max(0, block.depth || 0),
              content: entry.content,
              blockName: formatWorldInfoBreakdownName(
                "World Info Before",
                entry.entryLabel,
              ),
              blockId: block.id,
              worldInfo: true,
            });
            continue;
          }
          result.push(markAsWorldInfoEntry({ role, content: entry.content }));
          breakdown.push({
            type: "world_info",
            name: formatWorldInfoBreakdownName(
              "World Info Before",
              entry.entryLabel,
            ),
            role,
            content: entry.content,
          });
        }
      }
      continue;
    }

    if (block.marker === "world_info_after") {
      hasWiAfter = true;
      if (wiCache.after.length > 0) {
        for (const entry of wiCache.after) {
          const role = (block.role as LlmMessage["role"]) || entry.role;
          // In-history markers splice their entries into chat history at the
          // block depth, like other in-history blocks.
          if (block.position === "in_history") {
            pendingDepthBlocks.push({
              role,
              depth: Math.max(0, block.depth || 0),
              content: entry.content,
              blockName: formatWorldInfoBreakdownName(
                "World Info After",
                entry.entryLabel,
              ),
              blockId: block.id,
              worldInfo: true,
            });
            continue;
          }
          result.push(markAsWorldInfoEntry({ role, content: entry.content }));
          breakdown.push({
            type: "world_info",
            name: formatWorldInfoBreakdownName(
              "World Info After",
              entry.entryLabel,
            ),
            role,
            content: entry.content,
          });
        }
      }
      continue;
    }

    // Structural markers → resolve via macro (or verbatim owner dispatch)
    if (
      block.marker &&
      STRUCTURAL_MARKERS.has(block.marker) &&
      MARKER_TO_MACRO[block.marker]
    ) {
      const template = presetOwner
        ? block.content || ""
        : MARKER_TO_MACRO[block.marker];
      const rawResolved = await evaluatePromptBlockContent(
        template,
        macroEnv,
        block,
        presetOwner,
        assemblyId,
      );
      const resolved = presetOwner
        ? rawResolved.trim().length > 0
          ? rawResolved
          : ""
        : normalizePromptBlockText(rawResolved);
      if (resolved) {
        const role = (block.role || "system") as LlmMessage["role"];
        if (block.position === "in_history") {
          pendingDepthBlocks.push({
            role,
            depth: Math.max(0, block.depth || 0),
            content: resolved,
            blockName: block.name,
            blockId: block.id,
            marker: block.marker,
            opaque: presetOwner !== null,
          });
        } else {
          const message: LlmMessage = { role, content: resolved };
          if (presetOwner) markAsOpaqueMacroOutput(message);
          result.push(message);
          breakdown.push({
            type: "block",
            name: block.name,
            role: block.role,
            content: resolved,
            blockId: block.id,
            marker: block.marker,
          });
        }
      }
      continue;
    }

    // Content-bearing markers and regular blocks → resolve block.content
    const content = block.content || "";
    const rawTokenCountContent = await evaluatePromptBlockTokenCountContent(
      content,
      macroEnv,
      block,
      presetOwner,
    );
    delete macroEnv.extra._worldInfoAtMarkerMacroUsed;
    const rawResolved = await evaluatePromptBlockContent(
      content,
      macroEnv,
      block,
      presetOwner,
      assemblyId,
    );
    const attributesWorldInfoMarkerTokens =
      macroEnv.extra._worldInfoAtMarkerMacroUsed === true
      && rawTokenCountContent !== undefined;
    delete macroEnv.extra._worldInfoAtMarkerMacroUsed;

    // Append roles: collect for deferred application after full assembly.
    // Check BEFORE the trim gate so whitespace-only appends (e.g. lone
    // newlines the user deliberately placed between other appends) are kept.
    if (isAppendRole(block.role)) {
      if (rawResolved) {
        pendingAppends.push({
          baseRole: appendBaseRole(block.role),
          depth: block.depth || 0,
          content: rawResolved,
          tokenCountContent: attributesWorldInfoMarkerTokens
            ? rawTokenCountContent
            : undefined,
          attributesWorldInfoMarkerTokens,
          blockName: block.name,
          blockId: block.id,
          opaque: presetOwner !== null,
        });
      }
      continue;
    }

    const resolved = presetOwner
      ? rawResolved.trim().length > 0
        ? rawResolved
        : ""
      : normalizePromptBlockText(rawResolved);
    const tokenCountContent = !attributesWorldInfoMarkerTokens
      || rawTokenCountContent === undefined
      ? undefined
      : presetOwner
        ? rawTokenCountContent.trim().length > 0
          ? rawTokenCountContent
          : ""
        : normalizePromptBlockText(rawTokenCountContent);
    if (resolved) {
      const role: LlmMessage["role"] =
        (block.role as LlmMessage["role"]) || "system";

      // Blocks with position "in_history" are always inserted relative to the
      // tagged chat-history messages, including depth 0.
      if (block.position === "in_history") {
        pendingDepthBlocks.push({
          role,
          depth: Math.max(0, block.depth || 0),
          content: resolved,
          tokenCountContent,
          attributesWorldInfoMarkerTokens,
          blockName: block.name,
          blockId: block.id,
          marker: block.marker ?? undefined,
          opaque: presetOwner !== null,
        });
      } else {
        const message: LlmMessage = { role, content: resolved };
        if (presetOwner) markAsOpaqueMacroOutput(message);
        result.push(message);
        breakdown.push({
          type: "block",
          name: block.name,
          role,
          content: resolved,
          tokenCountContent,
          attributesWorldInfoMarkerTokens,
          blockId: block.id,
          marker: block.marker ?? undefined,
        });
      }
    }
  }
  // Trailing flush: the final emitting block's marker-pinned "after" entries.
  if (pendingOwnedAfter) await emitOwnedEntries(pendingOwnedAfter.block, pendingOwnedAfter.entries);
  if (pendingPinnedAfter) {
    pushPinnedMarkerEntries(result, breakdown, pendingPinnedAfter);
    pendingPinnedAfter = null;
  }
  profiler.addPhase("assembly-loop", performance.now() - phaseStartedAt);

  // ---- Post-history instructions ----
  phaseStartedAt = performance.now();
  if (!presetOwner && !hasPostHistoryInstructionsPlacement && effectiveCharacter.post_history_instructions) {
    const resolved = (await evaluateHostPromptSource(
      "{{charPostHistoryInstructions}}",
      macroEnv,
      "prompt_source:character_wrapper",
    )).trim();
    if (resolved) {
      result.push({ role: "system", content: resolved });
      breakdown.push({
        type: "block",
        name: "Post-History Instructions",
        role: "system",
        content: resolved,
        marker: "post_history_instructions",
      });
    }
  }

  // ---- Long-Term Memory breakdown entry (macro path) ----
  // When memories are injected via {{memories}} macro, their content is embedded
  // inside a block. Add a separate breakdown entry so the prompt breakdown UI
  // shows memories as their own group.
  if (macroHandlesMemory && effectiveMemoryEnabled && combinedFormatted) {
    breakdown.push({
      type: "long_term_memory",
      name: "Long-Term Memory",
      role: "system",
      content: combinedFormatted,
      excludeFromTotal: true, // tokens already counted in the block containing {{memories}}
    });
  }

  // ---- WI auto-injection (if no explicit marker blocks) ----
  //
  // WI position semantics:
  //   0 = "before" → just before chat history
  //   1 = "after"  → just after chat history
  //   2 = AN before, 3 = AN after → around first chat message
  //   4 = depth-based → N messages from the end
  //   5 = EM before, 6 = EM after → around first chat message (example messages area)
  //
  // firstChatIdx = index of the first chat message in `result[]`.
  // We need to compute lastChatIdx = index AFTER the last chat message.

  // Use the count tracked during chat_history insertion (respects message limit + exclusions)
  const lastChatIdx =
    firstChatIdx >= 0 ? firstChatIdx + chatHistoryCount : result.length;

  // Position 0: "before" — insert just before chat history
  if (!hasWiBefore && wiCache.before.length > 0) {
    const insertAt = firstChatIdx >= 0 ? firstChatIdx : 0;
    const inserted = injectWorldInfoAt(
      result,
      breakdown,
      wiCache.before,
      insertAt,
      "World Info Before (auto)",
    );
    // Shift all subsequent anchors since we inserted before the chat block
    if (firstChatIdx >= 0) firstChatIdx += inserted;
  }

  // Position 1: "after" — insert just after chat history
  if (!hasWiAfter && wiCache.after.length > 0) {
    const insertAt =
      firstChatIdx >= 0 ? firstChatIdx + chatHistoryCount : result.length;
    injectWorldInfoAt(
      result,
      breakdown,
      wiCache.after,
      Math.min(insertAt, result.length),
      "World Info After (auto)",
    );
  }

  // Positions 2-3 (AN before/after): inject around the start of chat history
  if (wiCache.anBefore.length > 0 && firstChatIdx >= 0) {
    const inserted = injectWorldInfoAt(
      result,
      breakdown,
      wiCache.anBefore,
      firstChatIdx,
      "WI AN Before",
    );
    firstChatIdx += inserted;
  }
  if (wiCache.anAfter.length > 0 && firstChatIdx >= 0) {
    const insertAt = firstChatIdx + 1;
    injectWorldInfoAt(
      result,
      breakdown,
      wiCache.anAfter,
      Math.min(insertAt, result.length),
      "WI AN After",
    );
  }

  // Positions 5-6 (EM before/after): inject around the start of chat history
  if (wiCache.emBefore.length > 0 && firstChatIdx >= 0) {
    injectWorldInfoAt(
      result,
      breakdown,
      wiCache.emBefore,
      firstChatIdx,
      "WI EM Before",
    );
  }
  if (wiCache.emAfter.length > 0 && firstChatIdx >= 0) {
    const insertAt = firstChatIdx + 1;
    injectWorldInfoAt(
      result,
      breakdown,
      wiCache.emAfter,
      Math.min(insertAt, result.length),
      "WI EM After",
    );
  }

  // Position 4 (depth-based): insert at result.length - depth
  for (const depthEntry of wiCache.depth) {
    const insertAt = Math.max(0, result.length - depthEntry.depth);
    const role = depthEntry.role as LlmMessage["role"];
    result.splice(
      insertAt,
      0,
      markAsWorldInfoEntry({ role, content: depthEntry.content }),
    );
    breakdown.push({
      type: "world_info",
      name: formatWorldInfoBreakdownName(
        `WI Depth ${depthEntry.depth}`,
        depthEntry.entryLabel,
      ),
      role: depthEntry.role,
      content: depthEntry.content,
    });
  }

  insertRuntimeWorldInfoIntoTaggedHistory(
    result,
    runtimeWorldInfoPlacements,
    firstChatIdx >= 0 ? firstChatIdx : result.length,
    historyPrefix,
  );
  for (const entry of runtimeWorldInfoPlacements) {
    breakdown.push({
      type: "world_info",
      name: formatWorldInfoBreakdownName(
        `WI Chat Depth ${entry.placement.direction} ${entry.placement.depth}`,
        entry.entryLabel,
      ),
      role: entry.placement.role,
      content: entry.content,
    });
  }

  // Position 7 (at marker): injected via {{wi_marker}} macro, add breakdown only
  for (const markerEntry of wiCache.atMarker) {
    breakdown.push({
      type: "world_info",
      name: formatWorldInfoBreakdownName("WI At Marker", markerEntry.entryLabel),
      role: markerEntry.role,
      content: markerEntry.content,
      marker: "wi_marker",
      excludeFromTotal: true,
    });
  }

  // ---- Author's Note injection ----
  const authorsNote: AuthorsNote | null = chat.metadata?.authors_note ?? null;
  if (!presetOwner && authorsNote && authorsNote.content) {
    const resolvedAN = (
      await evaluateForPromptAssembly(authorsNote.content, macroEnv)
    ).text;
    if (resolvedAN) {
      // Count backward from the latest chat message, ignoring other prompt
      // content. Depth 0 belongs immediately after the latest chat message.
      const insertAt = resolveChatHistoryInsertionIndex(
        result,
        authorsNote.depth ?? 4,
      );
      result.splice(insertAt, 0, {
        role: authorsNote.role || "system",
        content: resolvedAN,
      });
      breakdown.push({
        type: "authors_note",
        name: "Author's Note",
        role: authorsNote.role,
        content: resolvedAN,
      });
    }
  }

  // ---- Depth-based block injection ----
  // Blocks with position "in_history" and depth > 0 are inserted relative to
  // the actual tagged chat-history messages, not the tail of the full prompt.
  // This keeps them inside chat history even when post-history/system utility
  // blocks have already been appended around it.
  insertBlocksIntoTaggedHistory(result, pendingDepthBlocks, historyPrefix);

  for (const depthBlock of pendingDepthBlocks) {
    if (depthBlock.worldInfo) {
      breakdown.push({
        type: "world_info",
        name: depthBlock.blockName,
        role: depthBlock.role,
        content: depthBlock.content,
      });
      continue;
    }
    breakdown.push({
      type: "block",
      name: depthBlock.blockName,
      role: depthBlock.role,
      content: depthBlock.content,
      tokenCountContent: depthBlock.tokenCountContent,
      attributesWorldInfoMarkerTokens:
        depthBlock.attributesWorldInfoMarkerTokens,
      blockId: depthBlock.blockId,
      marker: depthBlock.marker,
    });
  }

  // ---- Utility prompt injection ----

  // Guided generations (from batch-loaded settings)
  const guided = normalizeGuidedGenerations(
    settingsMap.get("guidedGenerations"),
    {
      connectionProfileId: connection?.id ?? null,
      chatId: chat.id,
      characterId,
    },
  );
  if (guided.length > 0) {
    await applyGuidedGenerations(result, guided, macroEnv, breakdown);
  }

  // Regen feedback injection (user-provided guidance for regeneration)
  if (ctx.regenFeedback) {
    const feedbackContent = await resolveRegenFeedbackPrompt(
      ctx.regenFeedbackFormat,
      ctx.regenFeedback,
      macroEnv,
    );
    if (ctx.regenFeedbackPosition === "system") {
      // Append as a system message at the end
      result.push({ role: "system", content: feedbackContent });
      breakdown.push({
        type: "utility",
        name: "Regen Feedback",
        role: "system",
        content: feedbackContent,
      });
    } else {
      // Append to the last real chat-history user message so preset-added
      // user prompts (e.g. CoT instructions placed after history) don't steal it.
      let injected = false;
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i].role === "user" && isChatHistoryMessage(result[i])) {
          if (typeof result[i].content === "string") {
            result[i] = {
              ...result[i],
              content: result[i].content + "\n" + feedbackContent,
            };
          } else {
            const parts = [
              ...(result[i].content as import("../llm/types").LlmMessagePart[]),
            ];
            const textIdx = parts.findIndex((p) => p.type === "text");
            if (textIdx >= 0) {
              const tp = parts[textIdx] as import("../llm/types").LlmTextPart;
              parts[textIdx] = {
                type: "text",
                text: tp.text + "\n" + feedbackContent,
              };
            } else {
              parts.unshift({ type: "text", text: feedbackContent });
            }
            result[i] = { ...result[i], content: parts };
          }
          injected = true;
          breakdown.push({
            type: "utility",
            name: "Regen Feedback",
            role: "user",
            content: feedbackContent,
          });
          break;
        }
      }
      // Fallback: if no user message found, add as a user message
      if (!injected) {
        result.push({ role: "user", content: feedbackContent });
        breakdown.push({
          type: "utility",
          name: "Regen Feedback",
          role: "user",
          content: feedbackContent,
        });
      }
    }
  }

  // Continue nudge is tagged now and moved after the continued assistant turn
  // once prompt regexes/macros have run. Keeping it in the assembly until then
  // preserves normal prompt-regex behavior without letting later prompt blocks
  // separate it from the message it refers to.
  if (
    ctx.generationType === "continue" &&
    !completionSettings.continuePrefill
  ) {
    const nudge = promptBehavior.continueNudge;
    if (nudge) {
      const resolved = await evaluatePresetPromptSource(
        nudge,
        macroEnv,
        "prompt_source:preset_setting",
        presetOwner,
        assemblyId,
      );
      if (resolved) {
        const msg = markAsContinueNudge({ role: "system", content: resolved });
        if (presetOwner) markAsOpaqueMacroOutput(msg);
        result.push(msg);
        breakdown.push({
          type: "utility",
          name: "Continue Nudge",
          role: "system",
          content: resolved,
        });
      }
    }
  }

  // Impersonate type: append impersonation prompt
  if (ctx.generationType === "impersonate") {
    const prompt = promptBehavior.impersonationPrompt;
    const userInput =
      typeof ctx.impersonateInput === "string"
        ? ctx.impersonateInput.trim()
        : "";
    let resolved = "";
    if (prompt) {
      resolved = await evaluatePresetPromptSource(
        prompt,
        macroEnv,
        "prompt_source:preset_setting",
        presetOwner,
        assemblyId,
      );
    }
    if (userInput) {
      resolved = resolved ? `${resolved}\n\n${userInput}` : userInput;
    }
    if (resolved) {
      // Without a native assistant prefill, finish on a conventional user
      // turn so providers that reject or mishandle prefills still receive an
      // explicit request to answer. Prefill mode retains the system
      // instruction followed by the partial assistant message below.
      const role = completionSettings.continuePrefill === true
        ? "system"
        : "user";
      const msg: LlmMessage = { role, content: resolved };
      if (presetOwner && prompt) markAsOpaqueMacroOutput(msg);
      result.push(msg);
      breakdown.push({
        type: "utility",
        name: "Impersonation Prompt",
        role,
        content: resolved,
      });
    }
  }

  // sendIfEmpty: if last message in result is assistant role and content is blank-ish
  if (promptBehavior.sendIfEmpty && result.length > 0) {
    const last = result[result.length - 1];
    if (
      last.role === "assistant" &&
      typeof last.content === "string" &&
      !last.content.trim()
    ) {
      const resolved = await evaluatePresetPromptSource(
        promptBehavior.sendIfEmpty,
        macroEnv,
        "prompt_source:preset_setting",
        presetOwner,
        assemblyId,
      );
      if (resolved) {
        const msg: LlmMessage = { role: "user", content: resolved };
        if (presetOwner) markAsOpaqueMacroOutput(msg);
        result.push(msg);
        breakdown.push({
          type: "utility",
          name: "Send If Empty",
          role: "user",
          content: resolved,
        });
      }
    }
  }

  // Empty-send nudge: normal generations that start from an assistant-ending
  // chat need a fresh user turn so providers produce a new reply instead of
  // relying on continue semantics. Group/member-targeted nudges use groupNudge.
  if (
    result.length > 0 &&
    shouldInjectEmptySendNudge({
      generationType: ctx.generationType,
      targetCharacterId: ctx.targetCharacterId,
      messages,
    })
  ) {
    const nudge = promptBehavior.emptySendNudge;
    if (nudge) {
      const resolved = await evaluatePresetPromptSource(
        nudge,
        macroEnv,
        "prompt_source:preset_setting",
        presetOwner,
        assemblyId,
      );
      if (resolved) {
        const msg: LlmMessage = { role: "user", content: resolved };
        if (presetOwner) markAsOpaqueMacroOutput(msg);
        result.push(msg);
        breakdown.push({
          type: "utility",
          name: "Empty Send Nudge",
          role: "user",
          content: resolved,
        });
      }
    }
  }

  // ---- Build group nudge (user message) + assistant prefill ----
  let assistantPrefill: string | undefined;

  // Group chat nudge from preset (e.g. "[Write next reply only as {{char}}]")
  if (
    shouldInjectGroupNudge({
      isGroupChat: chat.metadata?.group === true,
      groupCharacterIds: Array.isArray(chat.metadata?.character_ids)
        ? (chat.metadata.character_ids as string[])
        : [],
      targetCharacterId: ctx.targetCharacterId,
    })
  ) {
    const groupNudge = promptBehavior.groupNudge;
    if (groupNudge) {
      const resolved = await evaluatePresetPromptSource(
        groupNudge,
        macroEnv,
        "prompt_source:preset_setting",
        presetOwner,
        assemblyId,
      );
      if (resolved) {
        const msg: LlmMessage = { role: "user", content: resolved };
        if (presetOwner) markAsOpaqueMacroOutput(msg);
        result.push(msg);
        breakdown.push({
          type: "utility",
          name: "Group Nudge",
          role: "user",
          content: resolved,
        });
      }
    }
  }

  // A continuation owns its assistant prefill: the assistant turn being
  // continued is moved to the end of the request below. Adding a second generic
  // assistant prefill would make the provider continue that text instead, while
  // the response still gets appended to the original chat message.
  const prefillParts: string[] = [];
  let hasOwnedPrefill = false;
  let assistantReasoningPrefill: string | undefined;
  const impersonationPrefillEnabled =
    ctx.generationType !== "impersonate" ||
    completionSettings.continuePrefill === true;

  // A connection profile can bind its own Start Reply With value alongside its
  // reasoning settings (metadata.reasoningBindings.promptBias). When present,
  // it overrides the global promptBias setting — even when set to an empty
  // string, which means "explicitly suppress the global prefill".
  const boundPromptBias = connection?.metadata?.reasoningBindings?.promptBias;
  const promptBiasVal = typeof boundPromptBias === "string"
    ? boundPromptBias
    : settingsMap.get("promptBias");
  if (
    impersonationPrefillEnabled &&
    ctx.generationType !== "continue" &&
    promptBiasVal &&
    typeof promptBiasVal === "string" &&
    promptBiasVal.trim()
  ) {
    const resolvedBias = await evaluateHostPromptSource(
      promptBiasVal,
      macroEnv,
      "prompt_source:host_setting",
    );
    if (resolvedBias) prefillParts.push(resolvedBias);
  }

  const csPrefill =
    ctx.generationType === "continue" || !impersonationPrefillEnabled
      ? ""
      : ctx.generationType === "impersonate" && completionSettings.assistantImpersonation
        ? completionSettings.assistantImpersonation
        : completionSettings.assistantPrefill;
  if (csPrefill) {
    const resolvedPrefill = await evaluatePresetPromptSource(
      csPrefill,
      macroEnv,
      "prompt_source:preset_setting",
      presetOwner,
      assemblyId,
    );
    if (resolvedPrefill) {
      prefillParts.push(resolvedPrefill);
      if (presetOwner) hasOwnedPrefill = true;
    }
  }

  // Moonshot/Kimi Partial Mode and DeepSeek Chat Prefix Completion can continue
  // an explicitly supplied reasoning prefix via the assistant message's
  // `reasoning_content`. Keep it separate from the visible assistant prefix;
  // the generation service displays it in the reasoning pane.
  if (
    impersonationPrefillEnabled &&
    ctx.generationType !== "continue" &&
    (connection?.provider === "moonshot" || connection?.provider === "deepseek") &&
    completionSettings.reasoningPrefill
  ) {
    const resolvedReasoningPrefill = await evaluatePresetPromptSource(
      completionSettings.reasoningPrefill,
      macroEnv,
      "prompt_source:preset_setting",
      presetOwner,
      assemblyId,
    );
    if (resolvedReasoningPrefill) {
      assistantReasoningPrefill = resolvedReasoningPrefill;
      if (presetOwner) hasOwnedPrefill = true;
    }
  }

  if (prefillParts.length > 0 || assistantReasoningPrefill) {
    assistantPrefill = prefillParts.length > 0 ? prefillParts.join("") : undefined;
    const prefillMsg: LlmMessage = {
      role: "assistant",
      content: assistantPrefill ?? "",
      partial: true,
      ...(assistantReasoningPrefill
        ? { reasoning_content: assistantReasoningPrefill }
        : {}),
    };
    if (hasOwnedPrefill) markAsOpaqueMacroOutput(prefillMsg);
    result.push(prefillMsg);
    breakdown.push({
      type: "utility",
      name: "Assistant Prefill",
      role: "assistant",
      content: assistantPrefill ?? "",
    });
    if (assistantReasoningPrefill) {
      breakdown.push({
        type: "utility",
        name: "Reasoning Prefill",
        role: "assistant",
        content: assistantReasoningPrefill,
      });
    }
  }

  // ---- Apply CompletionSettings post-processing ----
  applyCompletionSettings(
    result,
    completionSettings,
    character,
    persona,
    standaloneHistorySeparators,
    sharedEntries.size ? new Set(sharedEntries.values()) : undefined,
  );

  // ---- Apply pending append blocks ----
  // Group appends by target (baseRole + depth) so every append for the same
  // target message is applied in a single atomic operation, preserving relative
  // order from the preset's prompt_order and all intermediate whitespace.
  const appendGroups = new Map<string, PendingAppend[]>();
  for (const append of pendingAppends) {
    const key = `${append.baseRole}:${append.depth}`;
    let group = appendGroups.get(key);
    if (!group) {
      group = [];
      appendGroups.set(key, group);
    }
    group.push(append);
  }
  for (const group of appendGroups.values()) {
    applyAppendGroup(result, breakdown, group);
  }

  // At-marker entries are absent from the outbound prompt unless an emitted
  // block actually expanded {{wiMarker}}. Once that happens, the block's
  // tokenCountContent owns only its non-WI wrapper and these rows own the WI
  // tokens. Keep the old exclusion when the macro appeared only in a skipped
  // branch/block, or was not present at all.
  attributeExpandedMarkerWorldInfoTokens(breakdown);

  // Strip trailing whitespace from the last chat-history assistant message.
  // Anthropic (and other strict providers) reject turns ending in whitespace;
  // explicit prefills are left alone so users can intentionally seed responses.
  rtrimLastHistoryAssistant(
    result,
    ctx.generationType === "continue" ? ctx.continueMessageId : undefined,
  );

  // Drop blank text parts from multipart messages — caption-less attachments,
  // fully-stripped regex output, etc. can otherwise produce empty content blocks
  // that Anthropic/Vertex-Anthropic reject with "text content blocks must
  // contain non-whitespace text".
  stripEmptyTextParts(result);
  profiler.addPhase("post-assembly-injections", performance.now() - phaseStartedAt);

  // ---- Build parameters from sampler overrides + advanced settings + reasoning + custom body ----
  const parameters = buildParameters(
    samplerOverrides,
    preset,
    reasoningVal,
    connection?.provider,
    connection?.model,
  );

  // Include Usage: internal flag so providers request token usage data in streams
  if (completionSettings.includeUsage) {
    parameters._include_usage = true;
  }

  // Prompt-target regex scripts can materially shrink or expand chat history;
  // run them before the token-budget clipper so clipping uses final content.
  await profiler.measure("prompt-regex", () =>
    applyPromptRegexScriptsBeforeClipping(
      result,
      ctx,
      characterId,
      macroEnv,
    )
  );
  await profiler.measure("post-regex-macros", () =>
    resolvePromptMacrosAfterRegexPass(result, macroEnv)
  );
  if (assistantPrefill !== undefined) {
    assistantPrefill = restoreLiteralBraces(assistantPrefill);
  }
  if (assistantReasoningPrefill !== undefined) {
    assistantReasoningPrefill = restoreLiteralBraces(assistantReasoningPrefill);
  }
  stripEmptyTextParts(result);

  // {{webSearchContext}} resolves to a private token while prompt blocks are
  // assembled. Retain the original message as an internal template, but strip
  // the token from normal prompt display and the first model request. If the
  // model later calls web_search, generate.service replays this exact location
  // with bounded result context instead of using the fallback end block.
  for (const message of result) {
    captureInlineWebSearchContextSlot(message);
  }
  // The breakdown snapshots block content as it looked between the two macro
  // passes, so it carries {{#escape}} sentinels too. Restore them here: the
  // breakdown feeds prompt display and block token counts.
  restoreEscapeLiteralBracesInBreakdown(breakdown);
  for (let index = breakdown.length - 1; index >= 0; index--) {
    const entry = breakdown[index];
    if (typeof entry.content !== "string") continue;
    entry.content = stripInlineWebSearchContextSlot(entry.content);
    if (entry.type === "block" && entry.content.trim().length === 0) {
      breakdown.splice(index, 1);
    }
  }

  if (ctx.generationType === "continue") {
    const finalized = finalizeContinuePrompt(
      result,
      ctx.continueMessageId,
      ctx.continuePostfix ?? "",
      completionSettings.continuePrefill === true,
    );
    if (finalized) {
      const continued = [...result].reverse().find(
        (message) =>
          message.role === "assistant" &&
          !isChatHistoryMessage(message) &&
          (!ctx.continueMessageId ||
            getSourceMessageId(message) === ctx.continueMessageId),
      );
      if (continued) {
        breakdown.push({
          type: "utility",
          name: "Continue Target",
          role: "assistant",
          content: getTextContent(continued),
        });
      }
    }
  }

  // ---- Context budget clipping ----
  // A context anchor excludes all earlier chat history; otherwise drop the
  // oldest history until the assembly fits under the configured
  // `max_context_length` (minus response headroom + safety margin).
  // Runs AFTER all WI / AN / depth / prefill insertions so fixed overhead is
  // accurately measured. The breakdown recompute below picks up the new
  // chat-history bounds from the mutated `result` array.
  // Yield before the sync tokenization loop below — on long chats this can
  // count thousands of messages in a tight loop and monopolise the event loop.
  await yieldAndCheckAbort(ctx.signal);
  const contextClipStats = await profiler.measure("context-clip", () =>
    clipToContextBudget(
      result,
      connection?.model ?? null,
      parameters.max_context_length as number | null | undefined,
      parameters.max_tokens as number | null | undefined,
      ctx.signal,
    )
  );
  if (runtimeWorldInfoPlacements.length || (historyPrefix && pendingDepthBlocks.length)) {
    repositionRuntimeWorldInfoInTaggedHistory(result, runtimeWorldInfoPlacements);
  }

  // Build memory stats for dry-run diagnostics
  const memoryStats: MemoryStats = {
    enabled: effectiveMemoryEnabled,
    chunksRetrieved: memoryResult.count,
    chunksAvailable: memoryResult.chunksAvailable,
    chunksPending: memoryResult.chunksPending,
    injectionMethod: !effectiveMemoryEnabled
      ? "disabled"
      : macroHandlesMemory
        ? "macro"
        : memoryFallbackAllowed
          ? "fallback"
          : "disabled",
    retrievedChunks: memoryResult.chunks.map((c) => ({
      score: c.score,
      tokenEstimate: Math.ceil(c.content.length / 4),
      messageRange: [
        c.metadata?.startIndex ?? 0,
        c.metadata?.endIndex ?? 0,
      ] as [number, number],
      preview: c.content,
    })),
    queryPreview: memoryResult.queryPreview,
    settingsSource: memoryResult.settingsSource,
    retrievalMode: memoryResult.retrievalMode,
  };
  const databankStats: DatabankStats = {
    enabled: activeDatabankIds.length > 0,
    embeddingsEnabled: databankEmbCfg.enabled,
    activeBankCount: activeDatabankIds.length,
    activeDatabankIds,
    chunksRetrieved: databankResult.count,
    injectionMethod:
      activeDatabankIds.length === 0 || !databankEmbCfg.enabled
        ? "disabled"
        : databankResult.count > 0
          ? macroHandlesDatabank
            ? "macro"
            : "fallback"
          : "none",
    retrievalState: databankRetrievalState,
    retrievedChunks: databankResult.chunks.map((c) => ({
      score: c.score,
      tokenEstimate: Math.ceil(c.content.length / 4),
      documentName: c.documentName,
      databankId: c.databankId,
      preview: c.content,
    })),
    queryPreview: databankQueryPreview,
  };

  // Recompute the chat_history breakdown entry's bounds from the actual final
  // message positions. The entry was pushed during the chat history loop with
  // pre-mutation values; downstream insertions (WI before/AN before/EM
  // before/depth-injected blocks/Author's Note/depth blocks) and mutations
  // (mergeConsecutiveUserMessages) shift indices and change counts.
  // Without this, regex-script depth filtering and the tokenizer snapshot in
  // generate.service.ts would use stale bounds and either skip messages they
  // should match or include non-history messages they shouldn't.
  const chatHistoryEntry = breakdown.find((e) => e.type === "chat_history");
  if (chatHistoryEntry) {
    let firstIdx = -1;
    let count = 0;
    for (let i = 0; i < result.length; i++) {
      if (isChatHistoryMessage(result[i])) {
        if (firstIdx === -1) firstIdx = i;
        count++;
      }
    }
    chatHistoryEntry.firstMessageIndex = firstIdx >= 0 ? firstIdx : undefined;
    chatHistoryEntry.messageCount = count;
    // Clip already tokenized every remaining history message with the same
    // model → same tokenizer as countBreakdown will resolve. Hand the sum
    // over so the downstream snapshot doesn't retokenize.
    if (contextClipStats.enabled && !contextClipStats.budgetInvalid) {
      chatHistoryEntry.preCountedTokens =
        contextClipStats.chatHistoryTokensAfter;
    }
  }

  return {
    messages: result,
    breakdown,
    parameters,
    ...(preset
      ? { resolvedPreset: { id: preset.id, name: preset.name, metadata: preset.metadata } }
      : {}),
    trimIncompleteWords: prompts.advancedSettings?.trimIncompleteWords === true,
    collapseMessages: prompts.advancedSettings?.collapseMessages === true,
    assistantPrefill,
    assistantReasoningPrefill,
    activatedWorldInfo:
      activatedWorldInfo.length > 0 ? activatedWorldInfo : undefined,
    spindleWorldInfoCaptures,
    worldInfoStats,
    memoryStats,
    databankStats,
    contextClipStats,
    deferredWiState,
    deferredCortexWarmJob: runningInAssemblyWorker() && prepareCortexWarmJob
      ? await prepareCortexWarmJob().catch((err) => {
          console.warn("[prompt-assembly] Preparing Cortex warm job failed:", err);
          return undefined;
        })
      : undefined,
    deliberationHandledByMacro: !!(macroEnv.extra as any)
      ._deliberationMacroUsed,
    macroEnv,
    macroEnvSeed,
    variableStateSeed,
  };
  } finally {
    // Release the deferred cortex warm-cache task now that the hot path is
    // complete (or aborted — it self-cancels via cortexSignal). Runs on every
    // exit path, including the abort throw, so the parked task never leaks.
    resolveCortexGate?.();
    profiler.finish();
  }
}

async function applyGuidedGenerations(
  result: LlmMessage[],
  guides: GuidedGeneration[],
  macroEnv: MacroEnv,
  breakdown: AssemblyBreakdownEntry[],
): Promise<void> {
  const systemInjections: string[] = [];
  const prefixes: string[] = [];
  const suffixes: string[] = [];

  for (const guide of guides) {
    const resolved = (
      await evaluateForPromptAssembly(guide.content, macroEnv)
    ).text.trim();
    if (!resolved) continue;
    if (guide.position === "system") systemInjections.push(resolved);
    if (guide.position === "user_prefix") prefixes.push(resolved);
    if (guide.position === "user_suffix") suffixes.push(resolved);
  }

  if (systemInjections.length > 0) {
    const insertIdx = result.findIndex((m) => m.role !== "system");
    result.splice(insertIdx >= 0 ? insertIdx : result.length, 0, {
      role: "system",
      content: systemInjections.join("\n\n"),
    });
    breakdown.push({
      type: "utility",
      name: "Guided Generations (system)",
      role: "system",
      content: systemInjections.join("\n\n"),
    });
  }

  if (prefixes.length > 0 || suffixes.length > 0) {
    for (let i = result.length - 1; i >= 0; i--) {
      if (result[i].role !== "user") continue;
      const prefix = prefixes.length > 0 ? `${prefixes.join("\n")}\n` : "";
      const suffix = suffixes.length > 0 ? `\n${suffixes.join("\n")}` : "";
      if (typeof result[i].content === "string") {
        result[i] = {
          ...result[i],
          content: `${prefix}${result[i].content}${suffix}`,
        };
      } else {
        // Multipart: prepend/append to the text part
        const parts = [
          ...(result[i].content as import("../llm/types").LlmMessagePart[]),
        ];
        const textIdx = parts.findIndex((p) => p.type === "text");
        if (textIdx >= 0) {
          const tp = parts[textIdx] as import("../llm/types").LlmTextPart;
          parts[textIdx] = {
            type: "text",
            text: `${prefix}${tp.text}${suffix}`,
          };
        } else {
          parts.unshift({ type: "text", text: `${prefix}${suffix}` });
        }
        result[i] = { ...result[i], content: parts };
      }
      breakdown.push({
        type: "utility",
        name: "Guided Generations (user)",
        role: "user",
      });
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Lumia / Loom context loader
// ---------------------------------------------------------------------------

/**
 * Load all Lumia, Loom, Council, OOC, and Sovereign Hand settings and inject
 * them into macroEnv.extra so the lumia/loom macro definitions can read them.
 *
 * When `settingsMap` is provided (from batch load), settings are read from it
 * instead of individual DB queries.
 */
export function populateLumiaLoomContext(
  macroEnv: MacroEnv,
  userId: string,
  chat: Chat,
  ctx?: AssemblyContext,
  settingsMap?: Map<string, any>,
): void {
  // Helper to read from batch map or fall back to individual query
  const s = (key: string, fallback: any = null) => {
    if (settingsMap) return settingsMap.get(key) ?? fallback;
    return settingsSvc.getSetting(userId, key)?.value ?? fallback;
  };

  // ---- Lumia selections (persisted by frontend as full LumiaItem objects) ----
  const selectedDef = s("selectedDefinition");
  const selectedChimeraDefinitions = s("selectedChimeraDefinitions", []);
  const selectedBehaviors = s("selectedBehaviors", []);
  const selectedPersonalities = s("selectedPersonalities", []);
  const chimeraMode = s("chimeraMode", false);

  // ---- Quirks ----
  const lumiaQuirks = s("lumiaQuirks", "");
  const lumiaQuirksEnabled = s("lumiaQuirksEnabled", true);

  // ---- OOC ----
  const oocEnabled = s("oocEnabled", true);
  const lumiaOOCInterval = s("lumiaOOCInterval");
  const lumiaOOCStyle = s("lumiaOOCStyle", "social");

  // ---- Sovereign Hand ----
  const sovereignHand = s("sovereignHand", {
    enabled: false,
    excludeLastMessage: true,
    includeMessageInPrompt: true,
  });

  // ---- Council ----
  const councilSettings = councilProfilesSvc.resolveProfile(
    userId,
    chat.id,
    chat.character_id,
    { isGroup: chat.metadata?.group === true },
  ).council_settings;

  // Batch-load full Lumia items for council members (single query)
  const memberItemIds = councilSettings.members.map((m: any) => m.itemId);
  const memberItemsMap =
    memberItemIds.length > 0
      ? packsSvc.getLumiaItemsByIds(userId, memberItemIds)
      : new Map<string, any>();
  const memberItems: Record<string, any> = {};
  for (const [id, item] of memberItemsMap) {
    memberItems[id] = item;
  }

  // ---- Loom selections (may not exist yet — future frontend feature) ----
  const selectedLoomStyles = s("selectedLoomStyles", []);
  const selectedLoomUtils = s("selectedLoomUtils", []);
  const selectedLoomRetrofits = s("selectedLoomRetrofits", []);

  // ---- Loom summary from chat metadata ----
  const loomSummary = (chat.metadata?.loom_summary as string) ?? "";

  // ---- Lazy-load all Lumia items (only fetched if {{randomLumia}} is evaluated) ----
  let _allLumiaItems: any[] | null = null;
  const allItemsLoader = () => {
    if (_allLumiaItems === null)
      _allLumiaItems = packsSvc.getAllLumiaItems(userId);
    return _allLumiaItems;
  };

  // ---- Inject into env.extra ----
  macroEnv.extra.lumia = {
    selectedDefinition: selectedDef,
    selectedChimeraDefinitions,
    selectedBehaviors,
    selectedPersonalities,
    chimeraMode,
    quirks: lumiaQuirks,
    quirksEnabled: lumiaQuirksEnabled,
    get allItems() {
      return allItemsLoader();
    },
  };

  macroEnv.extra.loom = {
    selectedStyles: selectedLoomStyles,
    selectedUtils: selectedLoomUtils,
    selectedRetrofits: selectedLoomRetrofits,
    summary: loomSummary,
  };

  macroEnv.extra.council = {
    councilMode: councilSettings.councilMode,
    members: councilSettings.members,
    toolsSettings: councilSettings.toolsSettings,
    memberItems,
    // Council tool results — injected from AssemblyContext if available
    toolResults: ctx?.councilToolResults ?? [],
    namedResults: ctx?.councilNamedResults ?? {},
    historicalDeliberationBlock: ctx?.councilHistoricalDeliberationBlock ?? "",
  };

  macroEnv.extra.ooc = {
    enabled: oocEnabled,
    interval: lumiaOOCInterval,
    style: lumiaOOCStyle,
  };

  macroEnv.extra.sovereignHand = sovereignHand;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type WorldBookEntryModel = import("../types/world-book").WorldBookEntry;

export interface MergedWorldInfoEntriesResult {
  cache: WorldInfoCache;
  activatedEntries: WorldBookEntryModel[];
  activatedWorldInfo: ActivatedWorldInfoEntry[];
  keywordActivated: number;
  vectorActivated: number;
  totalActivated: number;
  estimatedTokens: number;
  activatedBeforeBudget: number;
  activatedAfterBudget: number;
  evictedByBudget: number;
  deduplicated: number;
  deduplicationDetails: import("./world-info-dedup.service").DedupRemovalRecord[];
  vectorDispositions: Map<string, WorldInfoVectorMergeDisposition>;
  mergeDurationMs?: number;
}

export async function resolveWorldInfoOutlets(
  entries: WorldBookEntryModel[],
  macroEnv: MacroEnv,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const templates = new Map<string, string>();

  for (const entry of entries) {
    const outletName = normalizeWorldInfoOutletName(entry.outlet_name);
    if (!outletName) continue;
    if (typeof entry.content !== "string" || entry.content.trim().length === 0)
      continue;
    if (templates.has(outletName)) {
      templates.set(
        outletName,
        templates.get(outletName) + "\n\n" + entry.content,
      );
    } else {
      templates.set(outletName, entry.content);
    }
  }

  if (templates.size === 0) {
    macroEnv.extra.worldInfoOutlets = {};
    return macroEnv.extra.worldInfoOutlets as Record<string, string>;
  }

  const resolved = new Map<string, string>(templates);
  macroEnv.extra.worldInfoOutlets = Object.fromEntries(resolved);

  // Build a dependency map: for each template, record which outlet names it
  // references via {{outlet::name}}. On subsequent passes we only re-evaluate
  // templates that depend on an outlet whose resolved value changed.
  const dependsOn = new Map<string, Set<string>>();
  for (const [name, template] of templates) {
    const deps = new Set<string>();
    const outletPattern = /\{\{outlet::([^}]+)\}\}/gi;
    let match: RegExpExecArray | null;
    while ((match = outletPattern.exec(template)) !== null) {
      const dep = match[1].trim().toLowerCase();
      if (dep && dep !== name.toLowerCase()) deps.add(dep);
    }
    dependsOn.set(name, deps);
  }

  // Track which outlets changed in the previous pass. On pass 0, evaluate all.
  let changedOutlets: Set<string> | null = null; // null = evaluate all

  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    let index = 0;
    const newlyChanged = new Set<string>();

    for (const [name, template] of templates) {
      if ((index++ & 15) === 0) {
        await yieldAndCheckAbort(signal);
      } else if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }

      // On passes after the first, skip templates that don't depend on any
      // outlet that changed in the previous pass.
      if (changedOutlets !== null) {
        const deps = dependsOn.get(name);
        if (deps && deps.size > 0) {
          let hasDirtyDep = false;
          for (const dep of deps) {
            if (changedOutlets.has(dep)) {
              hasDirtyDep = true;
              break;
            }
          }
          if (!hasDirtyDep) continue;
        } else if (deps) {
          // No deps and not the first pass — skip
          continue;
        }
      }

      const next = (await evaluateForPromptAssembly(template, macroEnv)).text;
      if (resolved.get(name) !== next) {
        resolved.set(name, next);
        changed = true;
        newlyChanged.add(name.toLowerCase());
      }
    }

    macroEnv.extra.worldInfoOutlets = Object.fromEntries(resolved);
    if (!changed) break;
    // Next pass only re-evaluates templates that depend on outlets changed THIS pass
    changedOutlets = newlyChanged;
  }

  return macroEnv.extra.worldInfoOutlets as Record<string, string>;
}

/**
 * Upper bound on the priority uplift a vector candidate can receive from its
 * finalScore. Keeps vectors competitive with equal-priority keyword entries
 * (so a good vector hit doesn't silently lose the order_value tiebreaker)
 * without letting a single strong hit override a user-chosen priority gap.
 * finalScore is typically in [0, 3]; with a 10x factor and a 20-point cap,
 * a score of ≥2.0 saturates the boost.
 */
export const VECTOR_PRIORITY_BOOST_MAX = 20;
export const VECTOR_PRIORITY_BOOST_SCALE = 10;

export function vectorPriorityBoost(finalScore: number | undefined): number {
  if (
    typeof finalScore !== "number" ||
    !Number.isFinite(finalScore) ||
    finalScore <= 0
  )
    return 0;
  const raw = Math.round(finalScore * VECTOR_PRIORITY_BOOST_SCALE);
  return Math.max(0, Math.min(VECTOR_PRIORITY_BOOST_MAX, raw));
}

export type WorldInfoVectorMergeDispositionCode =
  | "already_keyword"
  | "blocked_by_min_priority"
  | "blocked_by_group"
  | "blocked_by_max_entries"
  | "blocked_by_token_budget"
  | "deduplicated"
  | "activated";

export interface WorldInfoVectorMergeDisposition {
  code: WorldInfoVectorMergeDispositionCode;
  conflictingEntry?: WorldBookEntryModel;
  conflictingSource?: "keyword" | "vector";
  dedupRecord?: import("./world-info-dedup.service").DedupRemovalRecord;
}

export interface WorldInfoMergeSelection {
  finalized: FinalizedWorldInfoEntries;
  sources: Map<string, { source: "keyword" | "vector"; score?: number }>;
  dedupResult: ReturnType<typeof deduplicateWorldInfoEntries>;
  dispositions: Map<string, WorldInfoVectorMergeDisposition>;
}

export interface WorldInfoMergeOptions {
  sourceTokenBudget?: number;
  namedOutletIds?: ReadonlySet<string>;
  hybridWeightMode?: embeddingsSvc.EmbeddingConfig["hybrid_weight_mode"];
}

export function selectMergedWorldInfoEntries(
  keywordEntries: WorldBookEntryModel[],
  vectorEntries: VectorActivatedEntry[],
  settingsInput?: Partial<WorldInfoSettings>,
  bookSourceMap?: Map<string, BookSource>,
  random?: () => number,
  selectionContentByEntryId?: ReadonlyMap<string, string>,
  options: WorldInfoMergeOptions = {},
): WorldInfoMergeSelection {
  const settings = normalizeWorldInfoSettings(settingsInput);
  const vectorFirst = options.hybridWeightMode === "vector_first";
  const mergedEntries: WorldBookEntryModel[] = [];
  const sources = new Map<string, { source: "keyword" | "vector"; score?: number }>();
  const dispositions = new Map<string, WorldInfoVectorMergeDisposition>();
  const seen = new Set<string>();
  const vectorEntryIds = new Set(vectorEntries.map((item) => item.entry.id));
  const vectorById = new Map(vectorEntries.map((item) => [item.entry.id, item]));

  for (const entry of keywordEntries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    mergedEntries.push(entry);
    sources.set(entry.id, { source: "keyword" });
  }

  for (const item of vectorEntries) {
    if (seen.has(item.entry.id)) {
      if (sources.get(item.entry.id)?.source === "keyword") {
        if (vectorFirst && !item.entry.constant) {
          sources.set(item.entry.id, { source: "vector", score: item.finalScore });
        } else {
          dispositions.set(item.entry.id, { code: "already_keyword" });
        }
      }
      continue;
    }
    if (
      settings.minPriority > 0 &&
      item.entry.priority < settings.minPriority &&
      !item.entry.constant
    ) {
      dispositions.set(item.entry.id, { code: "blocked_by_min_priority" });
      continue;
    }
    seen.add(item.entry.id);
    mergedEntries.push(item.entry);
    sources.set(item.entry.id, { source: "vector", score: item.finalScore });
  }

  const compareVectorRetrieval = (a: WorldBookEntryModel, b: WorldBookEntryModel): number => {
    const aVector = sources.get(a.id)?.source === "vector" ? vectorById.get(a.id) : undefined;
    const bVector = sources.get(b.id)?.source === "vector" ? vectorById.get(b.id) : undefined;
    if (aVector && !bVector) return -1;
    if (bVector && !aVector) return 1;
    if (aVector && bVector) {
      if (aVector.distance !== bVector.distance) return aVector.distance - bVector.distance;
      if (aVector.finalScore !== bVector.finalScore) return bVector.finalScore - aVector.finalScore;
    }
    return 0;
  };

  const entriesForDedup = selectionContentByEntryId?.size
    ? mergedEntries.map((entry) => {
        const content = selectionContentByEntryId.get(entry.id);
        return content === undefined ? entry : { ...entry, content };
      })
    : mergedEntries;
  const selectedDedupResult = deduplicateWorldInfoEntries(
    entriesForDedup,
    sources,
    bookSourceMap,
    vectorFirst ? compareVectorRetrieval : undefined,
    options.namedOutletIds,
  );
  const mergedEntryById = new Map(mergedEntries.map((entry) => [entry.id, entry]));
  const dedupResult = {
    ...selectedDedupResult,
    entries: selectedDedupResult.entries.map(
      (entry) => mergedEntryById.get(entry.id) ?? entry,
    ),
  };
  for (const removed of dedupResult.removed) {
    sources.delete(removed.removedEntryId);
    if (vectorEntryIds.has(removed.removedEntryId)) {
      dispositions.set(removed.removedEntryId, {
        code: "deduplicated",
        dedupRecord: removed,
      });
    }
  }

  // Group selection uses configured priorities and weights. Retrieval-score
  // boosts are intentionally introduced only after this step.
  const groupSelected = applyWorldInfoGroupLogic(
    dedupResult.entries,
    random,
  );
  const groupSelectedIds = new Set(groupSelected.map((entry) => entry.id));
  for (const item of vectorEntries) {
    if (dispositions.has(item.entry.id) || groupSelectedIds.has(item.entry.id)) continue;
    const conflictingEntry = groupSelected.find(
      (entry) => entry.group_name && entry.group_name === item.entry.group_name,
    );
    dispositions.set(item.entry.id, {
      code: "blocked_by_group",
      conflictingEntry,
      conflictingSource: conflictingEntry
        ? sources.get(conflictingEntry.id)?.source
        : undefined,
    });
  }

  const hasBudget = settings.maxActivatedEntries > 0 || settings.maxTokenBudget > 0;
  const budgetPriorityById = new Map<string, number>();
  if (hasBudget) {
    for (const entry of groupSelected) {
      const source = sources.get(entry.id);
      budgetPriorityById.set(
        entry.id,
        entry.priority + (source?.source === "vector" ? vectorPriorityBoost(source.score) : 0),
      );
    }
  }

  const competitionOrder = [...groupSelected].sort((a, b) => {
    if (vectorFirst) {
      const retrievalOrder = compareVectorRetrieval(a, b);
      if (retrievalOrder !== 0) return retrievalOrder;
    }
    const aPriority = budgetPriorityById.get(a.id) ?? a.priority;
    const bPriority = budgetPriorityById.get(b.id) ?? b.priority;
    if (bPriority !== aPriority) return bPriority - aPriority;
    return a.order_value - b.order_value;
  });
  let entryCapSurvivorIds = new Set(competitionOrder.map((entry) => entry.id));
  if (settings.maxActivatedEntries > 0 && competitionOrder.length > settings.maxActivatedEntries) {
    const constants = competitionOrder.filter((entry) => entry.constant);
    const nonConstants = competitionOrder.filter((entry) => !entry.constant);
    const remaining = Math.max(0, settings.maxActivatedEntries - constants.length);
    entryCapSurvivorIds = new Set([
      ...constants,
      ...nonConstants.slice(0, remaining),
    ].map((entry) => entry.id));
  }

  const finalized = finalizeActivatedWorldInfoEntries(
    hasBudget || vectorFirst ? competitionOrder : groupSelected,
    settings,
    {
      skipGroupLogic: true,
      // Selection order already includes the retrieval mode and budget priorities.
      preserveOrder: true,
      selectionContentByEntryId,
      namedOutletIds: options.namedOutletIds,
      sourceTokenBudget: options.sourceTokenBudget,
    },
  );
  const activatedIds = new Set(finalized.activatedEntries.map((entry) => entry.id));
  for (const item of vectorEntries) {
    if (dispositions.has(item.entry.id)) continue;
    if (activatedIds.has(item.entry.id)) {
      dispositions.set(item.entry.id, { code: "activated" });
    } else if (!entryCapSurvivorIds.has(item.entry.id)) {
      dispositions.set(item.entry.id, { code: "blocked_by_max_entries" });
    } else {
      dispositions.set(item.entry.id, { code: "blocked_by_token_budget" });
    }
  }

  return { finalized, sources, dedupResult, dispositions };
}

export function mergeActivatedWorldInfoEntries(
  keywordEntries: WorldBookEntryModel[],
  vectorEntries: VectorActivatedEntry[],
  settingsInput?: Partial<WorldInfoSettings>,
  bookSourceMap?: Map<string, BookSource>,
  bookNameMap?: Map<string, string>,
  random?: () => number,
  selectionContentByEntryId?: ReadonlyMap<string, string>,
  options: WorldInfoMergeOptions = {},
): MergedWorldInfoEntriesResult {
  const mergeStartedAt = performance.now();
  const selection = selectMergedWorldInfoEntries(
    keywordEntries,
    vectorEntries,
    settingsInput,
    bookSourceMap,
    random,
    selectionContentByEntryId,
    options,
  );
  const { finalized, sources, dedupResult, dispositions } = selection;

  if (vectorEntries.length > 0) {
    const count = (code: WorldInfoVectorMergeDispositionCode) =>
      Array.from(dispositions.values()).filter((item) => item.code === code).length;
    const accepted = count("activated");
    console.log(
      "[WI merge] vector candidates=%d → accepted=%d, skipped: dedup=%d, minPriority=%d, group=%d, budgetCap=%d, budgetSim=%d",
      vectorEntries.length,
      accepted,
      count("already_keyword") + count("deduplicated"),
      count("blocked_by_min_priority"),
      count("blocked_by_group"),
      count("blocked_by_max_entries"),
      count("blocked_by_token_budget"),
    );
  }

  const activatedWorldInfo: ActivatedWorldInfoEntry[] =
    finalized.activatedEntries.map((entry) => {
      const source = sources.get(entry.id);
      return {
        id: entry.id,
        comment: entry.comment || "",
        keys: entry.key || [],
        source: source?.source ?? "keyword",
        score: source?.score,
        bookId: entry.world_book_id,
        bookSource: bookSourceMap?.get(entry.world_book_id),
        bookName: bookNameMap?.get(entry.world_book_id),
        estimatedTokens: estimateWorldInfoEntryTokens(
          selectionContentByEntryId?.get(entry.id) ?? entry.content,
          entry.runtimeScan?.sourceOrder !== undefined,
        ),
      };
    });

  const keywordActivated = activatedWorldInfo.filter(
    (entry) => entry.source === "keyword",
  ).length;
  const vectorActivated = activatedWorldInfo.length - keywordActivated;

  return {
    cache: finalized.cache,
    activatedEntries: finalized.activatedEntries,
    activatedWorldInfo,
    keywordActivated,
    vectorActivated,
    totalActivated: finalized.activatedEntries.length,
    estimatedTokens: finalized.estimatedTokens,
    activatedBeforeBudget: finalized.activatedBeforeBudget,
    activatedAfterBudget: finalized.activatedAfterBudget,
    evictedByBudget: finalized.evictedByBudget,
    deduplicated: dedupResult.removed.length,
    deduplicationDetails: dedupResult.removed,
    vectorDispositions: dispositions,
    mergeDurationMs: performance.now() - mergeStartedAt,
  };
}

function truncateToContextSizeWithStatus(
  text: string,
  maxTokens: number,
): { text: string; truncated: boolean } {
  const maxChars = maxTokens * 3;
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(-maxChars), truncated: true };
}

function truncateToContextSize(text: string, maxTokens: number): string {
  return truncateToContextSizeWithStatus(text, maxTokens).text;
}

const WORLD_INFO_VECTOR_QUERY_MAX_TOKENS = 8000;

interface PreparedWorldInfoVectorQuery {
  queryPreview: string;
  queryScope: WorldInfoVectorQueryScope;
}

function selectWorldInfoVectorQueryMessages(
  messages: Message[],
  globalScanDepth: number | null,
): { visibleMessages: Message[]; queryMessages: Message[] } {
  // The vector query is a World Info scan input, so it honours scan-exclusion markup.
  const visibleMessages: Message[] = [];
  for (const message of messages) {
    if (message.extra?.hidden) continue;
    const content = maskWorldInfoScanExclusions(message.content);
    if (content.trim().length === 0) continue;
    // Formatting must read the original text with its saved literal provenance.
    // Mask only after that protection is restored, immediately before evaluation.
    visibleMessages.push(message);
  }
  return {
    visibleMessages,
    queryMessages: globalScanDepth === null
      ? visibleMessages
      : visibleMessages.slice(-globalScanDepth),
  };
}

async function formatWorldInfoVectorQueryMessage(
  message: Message,
  env: MacroEnv | null,
  reasoningStrip?: SanitizeOptions,
): Promise<string> {
  const sanitized = await resolveAndSanitizeForVectorization(
    stripReasoningTags(shieldMessageLiterals(message.content, message)),
    env,
    reasoningStrip,
    maskWorldInfoScanExclusions,
  );
  return sanitized.trim()
    ? `[${message.is_user ? "USER" : "CHARACTER"} | ${message.name}]: ${sanitized}`
    : "";
}

async function buildWorldInfoVectorQueryTextReference(
  queryMessages: Message[],
  env: MacroEnv | null,
  reasoningStrip?: SanitizeOptions,
): Promise<{ text: string; truncated: boolean }> {
  const parts = await Promise.all(
    queryMessages.map((message) =>
      formatWorldInfoVectorQueryMessage(message, env, reasoningStrip)
    ),
  );
  return truncateToContextSizeWithStatus(
    parts.filter(Boolean).join("\n").trim(),
    WORLD_INFO_VECTOR_QUERY_MAX_TOKENS,
  );
}

const DEFAULT_REASONING_OPEN_TAG_RE = /<(?:think|thinking|reasoning)>/i;
const HTML_LIKE_VECTOR_HINT_RE = /<\s*\/?\s*[a-zA-Z]/;

function worldInfoVectorMessageHasMacroHints(message: Message): boolean {
  const content = maskWorldInfoScanExclusions(message.content);
  if (contentHasMacroHints(content)) return true;
  return (
    DEFAULT_REASONING_OPEN_TAG_RE.test(content) &&
    contentHasMacroHints(stripReasoningTags(content))
  );
}

function hasPlainVectorSuffix(
  content: string,
  reasoningStrip?: SanitizeOptions,
): boolean {
  if (HTML_LIKE_VECTOR_HINT_RE.test(content)) return false;
  const prefix = reasoningStrip?.reasoningPrefix?.replace(/^\n+|\n+$/g, "");
  const suffix = reasoningStrip?.reasoningSuffix?.replace(/^\n+|\n+$/g, "");
  return !(prefix && suffix && content.includes(prefix));
}

function isPlainVectorHorizontalWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0c || code === 0x0b;
}

function normalizePlainVectorQuerySuffix(
  content: string,
  maxChars: number,
): { text: string; fillsLimit: boolean } {
  const trimmed = content.trim();
  const reversed: string[] = [];
  let index = trimmed.length - 1;

  while (index >= 0 && reversed.length < maxChars) {
    const code = trimmed.charCodeAt(index);
    if (code === 0x0a || isPlainVectorHorizontalWhitespace(code)) {
      let newlineCount = 0;
      while (index >= 0) {
        const runCode = trimmed.charCodeAt(index);
        if (
          runCode !== 0x0a &&
          !isPlainVectorHorizontalWhitespace(runCode)
        ) {
          break;
        }
        if (runCode === 0x0a) newlineCount++;
        index--;
      }
      const outputCount = newlineCount > 0
        ? Math.min(newlineCount, 2)
        : 1;
      const output = newlineCount > 0 ? "\n" : " ";
      for (
        let count = 0;
        count < outputCount && reversed.length < maxChars;
        count++
      ) {
        reversed.push(output);
      }
      continue;
    }
    reversed.push(trimmed[index]);
    index--;
  }

  return {
    text: reversed.reverse().join(""),
    fillsLimit: reversed.length === maxChars,
  };
}

function buildPlainVectorQueryMessageSuffix(
  message: Message,
  content: string,
  maxChars: number,
  reasoningStrip?: SanitizeOptions,
): { part: string; truncated: boolean } | null {
  if (
    content.length <= maxChars ||
    !hasPlainVectorSuffix(content, reasoningStrip)
  ) {
    return null;
  }

  const normalized = normalizePlainVectorQuerySuffix(
    content,
    maxChars,
  );
  if (normalized.fillsLimit) {
    return {
      part: normalized.text,
      truncated: true,
    };
  }
  return {
    part: `[${message.is_user ? "USER" : "CHARACTER"} | ${message.name}]: ${normalized.text}`,
    truncated: false,
  };
}

async function buildWorldInfoVectorQueryTextBounded(
  queryMessages: Message[],
  env: MacroEnv | null,
  reasoningStrip?: SanitizeOptions,
): Promise<{ text: string; truncated: boolean }> {
  if (
    env &&
    queryMessages.some(worldInfoVectorMessageHasMacroHints)
  ) {
    return buildWorldInfoVectorQueryTextReference(
      queryMessages,
      env,
      reasoningStrip,
    );
  }

  const maxChars = WORLD_INFO_VECTOR_QUERY_MAX_TOKENS * 3;
  const reverseParts: string[] = [];
  let suffix = "";
  let firstIncludedIndex = queryMessages.length;

  for (let index = queryMessages.length - 1; index >= 0; index--) {
    const remainingChars =
      maxChars - suffix.length - (suffix ? 1 : 0);
    if (remainingChars <= 0) {
      return {
        text: `\n${suffix}`.slice(-maxChars),
        truncated: true,
      };
    }
    const messageSuffix = buildPlainVectorQueryMessageSuffix(
      queryMessages[index],
      maskWorldInfoScanExclusions(queryMessages[index].content),
      remainingChars,
      reasoningStrip,
    );
    if (messageSuffix?.truncated) {
      const text = suffix
        ? `${messageSuffix.part}\n${suffix}`
        : messageSuffix.part;
      return { text: text.slice(-maxChars), truncated: true };
    }
    const part =
      messageSuffix?.part ??
      await formatWorldInfoVectorQueryMessage(
        queryMessages[index],
        env,
        reasoningStrip,
      );
    firstIncludedIndex = index;
    if (!part) continue;
    reverseParts.push(part);
    suffix = suffix ? `${part}\n${suffix}` : part;
    if (suffix.trim().length >= maxChars) break;
  }

  const text = reverseParts.reverse().join("\n").trim();
  const omittedOlderMessages = firstIncludedIndex > 0;
  return {
    text: text.length <= maxChars ? text : text.slice(-maxChars),
    truncated: omittedOlderMessages || text.length > maxChars,
  };
}

export async function buildWorldInfoVectorQuery(
  messages: Message[],
  globalScanDepth: number | null,
  env: MacroEnv | null,
  reasoningStrip?: SanitizeOptions,
): Promise<{ queryPreview: string; queryScope: WorldInfoVectorQueryScope }> {
  const { visibleMessages, queryMessages } =
    selectWorldInfoVectorQueryMessages(messages, globalScanDepth);
  const truncated = await buildWorldInfoVectorQueryTextBounded(
    queryMessages,
    env,
    reasoningStrip,
  );
  return {
    queryPreview: truncated.text,
    queryScope: {
      configuredScanDepth: globalScanDepth,
      visibleMessagesAvailable: visibleMessages.length,
      messagesSelected: queryMessages.length,
      maxTokens: WORLD_INFO_VECTOR_QUERY_MAX_TOKENS,
      tokenTruncated: truncated.truncated,
    },
  };
}

export const __worldInfoVectorQueryTest = {
  buildReference: buildWorldInfoVectorQueryTextReference,
  selectMessages: selectWorldInfoVectorQueryMessages,
};

function resolveWorldInfoVectorSettings(
  userId: string,
  settingsInput?: Partial<WorldInfoSettings>,
): WorldInfoSettings {
  if (settingsInput !== undefined) {
    return normalizeWorldInfoSettings(settingsInput);
  }
  const stored = settingsSvc.getSetting(userId, "worldInfoSettings")?.value as
    | Partial<WorldInfoSettings>
    | undefined;
  return normalizeWorldInfoSettings(stored);
}

export async function getWorldInfoVectorQueryDetails(
  userId: string,
  messages: Message[],
  chatId?: string,
  settingsInput?: Partial<WorldInfoSettings>,
): Promise<{ queryPreview: string; queryScope: WorldInfoVectorQueryScope }> {
  const worldInfoSettings = resolveWorldInfoVectorSettings(userId, settingsInput);
  const env = chatId ? buildMacroEnvForChat(userId, chatId) : null;
  return buildWorldInfoVectorQuery(
    messages,
    worldInfoSettings.globalScanDepth,
    env,
    getReasoningStripOptions(userId),
  );
}

export async function getWorldInfoVectorQueryPreview(
  userId: string,
  messages: Message[],
  chatId?: string,
  settingsInput?: Partial<WorldInfoSettings>,
): Promise<string> {
  return (
    await getWorldInfoVectorQueryDetails(userId, messages, chatId, settingsInput)
  ).queryPreview;
}

function isVectorEligibleWorldInfoEntry(
  entry: import("../types/world-book").WorldBookEntry,
): boolean {
  return isWorldBookEntryVectorSearchReady(entry);
}

function areWorldInfoVectorViewsEquivalent(
  source: readonly WorldBookEntryModel[],
  effective: readonly WorldBookEntryModel[],
): boolean {
  const sourceEligible = source.filter(isVectorEligibleWorldInfoEntry);
  const effectiveEligible = effective.filter(isVectorEligibleWorldInfoEntry);
  if (sourceEligible.length !== effectiveEligible.length) return false;
  return sourceEligible.every(
    (entry, index) => effectiveEligible[index] === entry,
  );
}

function createWorldInfoCaptureRandom(): () => number {
  const seed = new Uint32Array(1);
  crypto.getRandomValues(seed);
  let state = seed[0] || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function projectVectorActivatedEntries(
  activated: readonly VectorActivatedEntry[],
  entries: readonly WorldBookEntryModel[],
): VectorActivatedEntry[] {
  const byId = new Map(
    entries
      .filter(isVectorEligibleWorldInfoEntry)
      .map((entry) => [entry.id, entry] as const),
  );
  return activated.flatMap((item) => {
    const entry = byId.get(item.entry.id);
    return entry ? [{ ...item, entry }] : [];
  });
}

function getVectorSearchableWorldBookIds(
  worldBookIds: string[],
  entries: WorldBookEntryModel[],
): string[] {
  const eligibleBookIds = new Set(
    entries
      .filter(isVectorEligibleWorldInfoEntry)
      .map((entry) => entry.world_book_id),
  );
  return worldBookIds.filter((bookId) => eligibleBookIds.has(bookId));
}

// ─── Vector WI retrieval cache (short-TTL for rapid dry-run optimization) ───

const VECTOR_WI_CACHE_TTL_MS = 30_000;
const VECTOR_WI_CACHE_MAX_ENTRIES = 128;

interface CachedVectorWiResult {
  result: VectorWorldInfoRetrievalResult;
  cachedAt: number;
}

const vectorWiCache = new Map<string, CachedVectorWiResult>();

interface VectorWiCacheFingerprintInput {
  userId: string;
  chatId: string;
  worldBookIds: string[];
  entries: WorldBookEntryModel[];
  queryText: string;
  queryScope: WorldInfoVectorQueryScope;
  embeddingConfig: embeddingsSvc.EmbeddingConfigWithStatus;
  worldBookVectorSettings: WorldBookVectorSettings;
  vectorStoreConfig: VectorStoreConfig;
}

function stableVectorWiCacheValue(value: unknown): string {
  if (value === undefined) return "u;";
  if (value === null) return "l;";
  if (typeof value === "string") return `s${value.length}:${value};`;
  if (typeof value === "number") {
    return `n${Number.isFinite(value) ? value : String(value)};`;
  }
  if (typeof value === "boolean") return value ? "b1;" : "b0;";
  if (Array.isArray(value)) {
    return `a${value.length}[${value.map(stableVectorWiCacheValue).join("")}]`;
  }
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    const keys = Object.keys(object).sort();
    return `o${keys.length}{${keys
      .map((key) => `${stableVectorWiCacheValue(key)}${stableVectorWiCacheValue(object[key])}`)
      .join("")}}`;
  }
  return `${typeof value}:${String(value)};`;
}

function buildVectorWiCacheFingerprint(input: VectorWiCacheFingerprintInput): string {
  const snapshot = {
    userId: input.userId,
    chatId: input.chatId,
    worldBookIds: [...input.worldBookIds].sort(),
    queryText: input.queryText,
    queryScope: input.queryScope,
    embeddingConfig: input.embeddingConfig,
    worldBookVectorSettings: input.worldBookVectorSettings,
    vectorStoreConfig: input.vectorStoreConfig,
    worldBookVectorWriteFingerprint:
      embeddingsSvc.getWorldBookVectorWriteFingerprint(input.embeddingConfig),
  };
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(stableVectorWiCacheValue(snapshot));
  for (const entry of [...input.entries].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  )) {
    hasher.update(stableVectorWiCacheValue(entry));
  }
  return hasher.digest("hex");
}

function cloneVectorWiResult(
  result: VectorWorldInfoRetrievalResult,
): VectorWorldInfoRetrievalResult {
  return structuredClone(result);
}

function pruneVectorWiCache(now = Date.now()): void {
  for (const [key, cached] of vectorWiCache) {
    if (now - cached.cachedAt > VECTOR_WI_CACHE_TTL_MS) {
      vectorWiCache.delete(key);
    }
  }

  while (vectorWiCache.size >= VECTOR_WI_CACHE_MAX_ENTRIES) {
    const oldest = vectorWiCache.keys().next();
    if (oldest.done) break;
    vectorWiCache.delete(oldest.value);
  }
}

function getCachedVectorWiResult(
  cacheKey: string,
): VectorWorldInfoRetrievalResult | null {
  const cached = vectorWiCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() - cached.cachedAt > VECTOR_WI_CACHE_TTL_MS) {
    vectorWiCache.delete(cacheKey);
    return null;
  }
  return cloneVectorWiResult(cached.result);
}

function setCachedVectorWiResult(
  cacheKey: string,
  result: VectorWorldInfoRetrievalResult,
): void {
  pruneVectorWiCache();
  vectorWiCache.set(cacheKey, {
    result: cloneVectorWiResult(result),
    cachedAt: Date.now(),
  });
}

export const __vectorWiCacheTest = {
  buildFingerprint: buildVectorWiCacheFingerprint,
  clear: clearVectorWorldInfoCache,
  get: getCachedVectorWiResult,
  set: setCachedVectorWiResult,
};

/** Drop reconstructable vector world-info results under host memory pressure. */
export function clearVectorWorldInfoCache(): void {
  vectorWiCache.clear();
}

export const __vectorWiRetrievalTest = {
  getSearchableWorldBookIds: getVectorSearchableWorldBookIds,
  viewsEquivalent: areWorldInfoVectorViewsEquivalent,
};

export async function collectVectorActivatedWorldInfoDetailed(
  userId: string,
  chatId: string,
  worldBookIds: string[],
  entries: WorldBookEntryModel[],
  messages: Message[],
  signal?: AbortSignal,
  settingsInput?: Partial<WorldInfoSettings>,
  preparedQuery?: PreparedWorldInfoVectorQuery,
): Promise<VectorWorldInfoRetrievalResult> {
  const startedAt = performance.now();
  const emptyResult: VectorWorldInfoRetrievalResult = {
    entries: [],
    candidateTrace: [],
    queryPreview: "",
    queryScope: {
      configuredScanDepth: null,
      visibleMessagesAvailable: 0,
      messagesSelected: 0,
      maxTokens: WORLD_INFO_VECTOR_QUERY_MAX_TOKENS,
      tokenTruncated: false,
    },
    lexicalQueryPreviews: [],
    eligibleCount: 0,
    hitsBeforeThreshold: 0,
    hitsAfterThreshold: 0,
    thresholdRejected: 0,
    hitsAfterRerankCutoff: 0,
    rerankRejected: 0,
    topK: 0,
    cap: 0,
    blockerMessages: [],
    timingsMs: {
      queryBuildMs: 0,
      queryEmbedMs: 0,
      searchMs: 0,
      rankingMs: 0,
      totalMs: 0,
    },
  };

  if (worldBookIds.length === 0) {
    return {
      ...emptyResult,
      blockerMessages: ["No attached world books are active for this chat."],
    };
  }

  const eligibleEntries = entries.filter(isVectorEligibleWorldInfoEntry);
  const searchableWorldBookIds = getVectorSearchableWorldBookIds(
    worldBookIds,
    entries,
  );
  const worldInfoSettings = resolveWorldInfoVectorSettings(userId, settingsInput);
  if (
    eligibleEntries.length === 0 ||
    searchableWorldBookIds.length === 0
  ) {
    return {
      ...emptyResult,
      queryScope: {
        ...emptyResult.queryScope,
        configuredScanDepth: worldInfoSettings.globalScanDepth,
      },
      eligibleCount: eligibleEntries.length,
      blockerMessages: [
        eligibleEntries.length === 0
          ? "This chat has no indexed, vector-enabled, non-disabled, non-empty lorebook entries to search."
          : "No attached world book has a search-ready vector entry.",
      ],
      timingsMs: {
        ...emptyResult.timingsMs!,
        totalMs: performance.now() - startedAt,
      },
    };
  }
  const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
  const worldBookVectorSettings = loadWorldBookVectorSettings(userId, {
    retrievalTopK: cfg.retrieval_top_k,
  });
  const blockerMessages: string[] = [];
  const topK = Math.max(1, worldBookVectorSettings.retrievalTopK || cfg.retrieval_top_k || 4);
  if (!cfg.enabled)
    blockerMessages.push(
      "Embeddings are disabled, so lorebooks will use keyword matching only.",
    );
  if (!cfg.has_api_key)
    blockerMessages.push("No embedding API key is configured.");
  if (!cfg.dimensions)
    blockerMessages.push(
      "Embeddings have not been tested yet, so dimensions are still unknown.",
    );
  if (!cfg.vectorize_world_books)
    blockerMessages.push(
      "World-book vectorization is disabled in embeddings settings.",
    );
  if (blockerMessages.length > 0) {
    return {
      ...emptyResult,
      queryScope: {
        ...emptyResult.queryScope,
        configuredScanDepth: worldInfoSettings.globalScanDepth,
      },
      eligibleCount: eligibleEntries.length,
      topK,
      cap: topK,
      blockerMessages,
      timingsMs: {
        queryBuildMs: 0,
        queryEmbedMs: 0,
        searchMs: 0,
        rankingMs: 0,
        totalMs: performance.now() - startedAt,
      },
    };
  }

  const queryBuildStartedAt = performance.now();
  const query =
    preparedQuery ??
    (await buildWorldInfoVectorQuery(
      messages,
      worldInfoSettings.globalScanDepth,
      buildMacroEnvForChat(userId, chatId),
      getReasoningStripOptions(userId),
  ));
  const { queryPreview: queryText, queryScope } = query;
  const queryBuildMs = preparedQuery
    ? 0
    : performance.now() - queryBuildStartedAt;
  const lexicalQueryPreviews = buildWorldInfoLexicalQueryBatches(
    queryText,
    eligibleEntries,
  );

  // Check short-TTL cache for rapid dry-run reuse. Hash the complete retrieval
  // snapshot so same-length lore edits, activation fields, index commits, and
  // provider/config changes cannot reuse stale candidates.
  const cacheKey = buildVectorWiCacheFingerprint({
    userId,
    chatId,
    worldBookIds,
    entries,
    queryText,
    queryScope,
    embeddingConfig: cfg,
    worldBookVectorSettings,
    vectorStoreConfig: getResolvedVectorStoreConfig(),
  });
  const cached = getCachedVectorWiResult(cacheKey);
  if (cached) {
    console.debug("[prompt-assembly] Vector WI cache hit for chat %s", chatId);
    return cached;
  }

  if (!queryText)
    blockerMessages.push(
      "The current chat does not have enough visible recent text to build a vector query.",
    );

  if (blockerMessages.length > 0) {
    const result = {
      ...emptyResult,
      queryPreview: queryText,
      queryScope,
      lexicalQueryPreviews,
      eligibleCount: eligibleEntries.length,
      topK,
      cap: topK,
      blockerMessages,
      timingsMs: {
        queryBuildMs,
        queryEmbedMs: 0,
        searchMs: 0,
        rankingMs: 0,
        totalMs: performance.now() - startedAt,
      },
    };
    setCachedVectorWiResult(cacheKey, result);
    return result;
  }

  try {
    if (signal?.aborted)
      throw signal.reason ?? new DOMException("Aborted", "AbortError");

    const queryEmbedStartedAt = performance.now();
    // Attempt to reuse a previously cached query vector for this chat.
    // The cache is keyed by chat + query text hash and has a 5-minute TTL.
    let queryVector = await embeddingsSvc.getCachedQueryVector(
      chatId,
      queryText,
    );
    if (!queryVector) {
      const [vec] = await embeddingsSvc.cachedEmbedTexts(userId, [queryText], {
        signal,
        inputType: "query",
      });
      queryVector = vec;
      if (queryVector && queryVector.length > 0) {
        try {
          embeddingsSvc.cacheQueryVector(chatId, queryText, queryVector);
        } catch {
          // Non-critical cache write failure
        }
      }
    }
    const queryEmbedMs = performance.now() - queryEmbedStartedAt;

    if (signal?.aborted)
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    if (!queryVector || queryVector.length === 0) {
      const result = {
        ...emptyResult,
        queryPreview: queryText,
        queryScope,
        lexicalQueryPreviews,
        eligibleCount: eligibleEntries.length,
        topK,
        cap: topK,
        blockerMessages: [
          "The embedding provider returned an empty query vector.",
        ],
        timingsMs: {
          queryBuildMs,
          queryEmbedMs,
          searchMs: 0,
          rankingMs: 0,
          totalMs: performance.now() - startedAt,
        },
      };
      setCachedVectorWiResult(cacheKey, result);
      return result;
    }

    const byId = new Map(eligibleEntries.map((entry) => [entry.id, entry]));
    const candidateLimit = getWorldInfoVectorCandidateRecallLimit(
      cfg.hybrid_weight_mode,
      topK,
      eligibleEntries.length,
    );
    const candidates = new Map<
      string,
      {
        entry: WorldBookEntryModel;
        candidate: embeddingsSvc.WorldBookSearchCandidate;
      }
    >();

    const searchStartedAt = performance.now();
    // Search only books represented by a search-ready SQLite entry. Attached
    // keyword-only/pending books cannot contribute a usable hit and querying
    // them produces misleading zero-row provider diagnostics.
    //
    // Bound how many world-book vector searches run concurrently. A small
    // worker pool caps in-flight native queries while preserving the
    // PromiseSettledResult[] shape the loop below expects.
    const WI_VECTOR_SEARCH_CONCURRENCY = 4;
    const searchResults: PromiseSettledResult<
      Awaited<ReturnType<typeof embeddingsSvc.searchWorldBookEntriesHybridWithVector>>
    >[] = new Array(searchableWorldBookIds.length);
    {
      let nextIdx = 0;
      const runWorker = async () => {
        for (let i = nextIdx++; i < searchableWorldBookIds.length; i = nextIdx++) {
          try {
            const value = await embeddingsSvc.searchWorldBookEntriesHybridWithVector(
              userId,
              searchableWorldBookIds[i],
              lexicalQueryPreviews.map((batch) => batch.text),
              queryVector,
              candidateLimit,
              cfg.hybrid_weight_mode,
              signal,
              { expandLimit: false },
            );
            searchResults[i] = { status: "fulfilled", value };
          } catch (reason) {
            searchResults[i] = { status: "rejected", reason };
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(WI_VECTOR_SEARCH_CONCURRENCY, searchableWorldBookIds.length) },
          runWorker,
        ),
      );
    }
    const searchMs = performance.now() - searchStartedAt;

    for (const result of searchResults) {
      if (result.status === "rejected") {
        if (signal?.aborted || (result.reason as any)?.name === "AbortError") continue;
        console.warn("[WI] Vector search failed:", result.reason);
        continue;
      }
      for (const hit of result.value) {
        const entry = byId.get(hit.entry_id);
        if (!entry) continue;
        const existing = candidates.get(entry.id);
        if (!existing || hit.distance < existing.candidate.distance) {
          candidates.set(entry.id, { entry, candidate: hit });
        }
      }
    }

    const pooledCandidates = Array.from(candidates.values());
    const rankingStartedAt = performance.now();
    const {
      shortlistedEntries,
      candidateTrace,
      hitsBeforeThreshold,
      hitsAfterThreshold,
      thresholdRejected,
      hitsAfterRerankCutoff,
      rerankRejected,
    } = await rankVectorWorldInfoCandidatesInWorker(
      {
        eligibleEntries,
        pooledCandidates,
        queryText,
        hybridWeightMode: cfg.hybrid_weight_mode,
        similarityThreshold: cfg.similarity_threshold,
        rerankCutoff: cfg.rerank_cutoff,
        topK,
      },
      signal,
    );
    const rankingMs = performance.now() - rankingStartedAt;

    const cap = topK;

    const result = {
      entries: shortlistedEntries,
      candidateTrace,
      queryPreview: queryText,
      queryScope,
      lexicalQueryPreviews,
      eligibleCount: eligibleEntries.length,
      hitsBeforeThreshold,
      hitsAfterThreshold,
      thresholdRejected,
      hitsAfterRerankCutoff,
      rerankRejected,
      topK,
      cap,
      blockerMessages,
      timingsMs: {
        queryBuildMs,
        queryEmbedMs,
        searchMs,
        rankingMs,
        totalMs: performance.now() - startedAt,
      },
    };
    setCachedVectorWiResult(cacheKey, result);
    return result;
  } catch (err) {
    // Caller-initiated abort bubbles up so the whole pipeline can unwind
    // instead of silently returning an empty result and continuing.
    if (signal?.aborted || (err as any)?.name === "AbortError") throw err;
    console.warn("[prompt] Vector activated world info retrieval failed:", err);
    return {
      ...emptyResult,
      queryPreview: queryText,
      queryScope,
      lexicalQueryPreviews,
      eligibleCount: eligibleEntries.length,
      topK,
      cap: topK,
      blockerMessages: [
        err instanceof Error
          ? err.message
          : "Vector activated world info retrieval failed.",
      ],
      timingsMs: {
        queryBuildMs,
        queryEmbedMs: 0,
        searchMs: 0,
        rankingMs: 0,
        totalMs: performance.now() - startedAt,
      },
    };
  }
}

export async function collectVectorActivatedWorldInfo(
  userId: string,
  chatId: string,
  worldBookIds: string[],
  entries: import("../types/world-book").WorldBookEntry[],
  messages: Message[],
  signal?: AbortSignal,
  settingsInput?: Partial<WorldInfoSettings>,
): Promise<VectorActivatedEntry[]> {
  const result = await collectVectorActivatedWorldInfoDetailed(
    userId,
    chatId,
    worldBookIds,
    entries,
    messages,
    signal,
    settingsInput,
  );
  return result.entries;
}

/**
 * Run WI activation (keyword + vector) for a chat and return the full merge
 * result — both the lightweight `activatedWorldInfo` DTO (for the Spindle
 * bridge) and the full `activatedEntries` models (with content + outlet_name),
 * which `resolveWorldInfoOutlets` needs to populate `{{outlet::name}}`.
 */
async function prepareWorldInfoActivationForChat(
  userId: string,
  chatId: string,
): Promise<() => Promise<MergedWorldInfoEntriesResult>> {
  const chat = await chatsSvc.getChatAsync(userId, chatId);
  if (!chat) throw new Error("Chat not found");

  const character = chat.character_id
    ? (await charactersSvc.getCharacterAsync(userId, chat.character_id))
    : makeAssistantCharacter();
  if (!character) throw new Error("Character not found");

  const persona = isTemporaryChatMetadata(chat.metadata)
    ? null
    : (await personasSvc.resolvePersonaOrDefaultAsync(userId));

  const globalWorldBookIds =
    ((await settingsSvc.getSettingAsync(userId, "globalWorldBooks"))?.value as
      | string[]
      | undefined) ?? [];
  const chatWorldBookIds =
    (chat.metadata?.chat_world_book_ids as string[] | undefined) ?? [];
  const wiSources = collectWorldInfoSources(
    userId,
    character,
    persona,
    globalWorldBookIds,
    chatWorldBookIds,
    { chat },
  );
  const wiState: WiState = (chat.metadata?.wi_state as WiState) ?? {};
  const worldInfoSettings =
    ((await settingsSvc.getSettingAsync(userId, "worldInfoSettings"))?.value as
      | Partial<WorldInfoSettings>
      | undefined) ?? {};

  // Empty sources cannot activate anything. Avoid hydrating all stored swipes
  // and history, and avoid querying embedding providers, for ordinary chats.
  if (!wiSources.entries.some((entry) => !entry.disabled)) {
    return async () => mergeActivatedWorldInfoEntries([], [], worldInfoSettings);
  }
  const messages = chatsSvc.getMessages(userId, chatId);
  const loadVectorInputs = () => Promise.all([
    collectVectorActivatedWorldInfo(
      userId,
      chatId,
      wiSources.worldBookIds,
      wiSources.entries,
      messages,
      undefined,
      worldInfoSettings,
    ),
    embeddingsSvc.getEmbeddingConfig(userId),
  ]);
  let vectorInputs: ReturnType<typeof loadVectorInputs> | undefined;
  return async () => {
    // Keep chance/group selection and mutable activation state per message.
    // Only the immutable database and vector inputs are shared by a batch.
    const wiResult = activateWorldInfo({
      entries: wiSources.entries,
      messages,
      chatTurn: messages.length,
      wiState: structuredClone(wiState),
      settings: worldInfoSettings,
    });
    const [vectorActivated, embeddingConfig] = await (vectorInputs ??= loadVectorInputs());
    return mergeActivatedWorldInfoEntries(
      wiResult.activatedEntries,
      vectorActivated,
      worldInfoSettings,
      wiSources.bookSourceMap,
      wiSources.bookNameMap,
      undefined,
      undefined,
      { hybridWeightMode: embeddingConfig.hybrid_weight_mode },
    );
  };
}

/** Shares read inputs only within one request; never caches activation results. */
export function createWorldInfoEntriesLoaderForChat(userId: string, chatId: string) {
  let prepared: ReturnType<typeof prepareWorldInfoActivationForChat> | undefined;
  return async () => {
    prepared ??= prepareWorldInfoActivationForChat(userId, chatId);
    return (await (await prepared)()).activatedEntries;
  };
}

async function computeActivatedWorldInfoForChat(userId: string, chatId: string) {
  return (await prepareWorldInfoActivationForChat(userId, chatId))();
}

/**
 * Get all activated world info entries for a chat (keyword + vector).
 * Standalone helper for the Spindle RPC bridge — runs WI activation
 * without the full prompt assembly pipeline.
 */
export async function getActivatedWorldInfoForChat(
  userId: string,
  chatId: string,
): Promise<ActivatedWorldInfoEntry[]> {
  return (await computeActivatedWorldInfoForChat(userId, chatId)).activatedWorldInfo;
}

export async function getResolvedWorldInfoForChat(
  userId: string, chatId: string, reserveTokens?: number,
): Promise<{ content: string; role: "system" | "user" | "assistant" }[]> {
  if (reserveTokens !== undefined && !Number.isFinite(reserveTokens)) {
    throw new TypeError("World info reserve must be a finite number");
  }
  const result = await assemblePrompt({ userId, chatId, generationType: "normal", macroCommit: false, worldInfoQuery: { reserveTokens } });
  return result.messages as { content: string; role: "system" | "user" | "assistant" }[];
}

/**
 * Full activated world-info entry models for a chat (keyword + vector).
 * Used to populate `{{outlet::name}}` outside prompt assembly — e.g. the
 * display-preprocess path that resolves macros in rendered chat messages,
 * so what the user sees matches what the model receives.
 */
export async function getActivatedWorldInfoEntriesForChat(
  userId: string,
  chatId: string,
): Promise<WorldBookEntryModel[]> {
  return (await computeActivatedWorldInfoForChat(userId, chatId)).activatedEntries;
}

/**
 * Retrieve relevant memories from vectorized chat history for long-term context.
 *
 * What i went with:
 * 1. Take the most recent N messages as a query (based on preferred_context_size)
 * 2. Checks for cached query vector first (fast path)
 * 3. If chunks aren't vectorized yet, falls back to SQLite recency-based retrieval
 * 4. Excludes recent messages (within exclusionWindow) to avoid redundancy
 * 5. Returns the most semantically relevant past memories
 */

export interface MemoryRetrievalResult {
  chunks: Array<{ content: string; score: number | null; metadata: any }>;
  formatted: string;
  count: number;
  enabled: boolean;
  queryPreview: string;
  settingsSource: "global" | "per_chat";
  chunksAvailable: number;
  chunksPending: number;
  /** How chunks were retrieved (vector search vs. recency fallback). */
  retrievalMode?: "vector" | "recency" | "empty" | "disabled";
}

async function buildQueryText(
  messages: Message[],
  settings: import("./embeddings.service").ChatMemorySettings,
  env: MacroEnv | null,
  reasoningStrip?: SanitizeOptions,
): Promise<string> {
  const visibleMessages = messages.filter(
    (m) => !m.extra?.hidden && m.content.trim().length > 0,
  );
  const contextSize = Math.max(1, settings.queryContextSize);

  switch (settings.queryStrategy) {
    case "last_user_message": {
      const lastUser = [...visibleMessages].reverse().find((m) => m.is_user);
      if (!lastUser) return "";
      const sanitized = await resolveAndSanitizeForVectorization(shieldMessageLiterals(lastUser.content, lastUser), env, reasoningStrip);
      return truncateToContextSize(
        `[USER | ${lastUser.name}]: ${sanitized}`,
        settings.queryMaxTokens,
      );
    }
    case "weighted_recent": {
      const queryMessages = visibleMessages.slice(-contextSize);
      const parts = await Promise.all(queryMessages.map(async (m) => {
        const sanitized = await resolveAndSanitizeForVectorization(shieldMessageLiterals(m.content, m), env, reasoningStrip);
        return `[${m.is_user ? "USER" : "CHARACTER"} | ${m.name}]: ${sanitized}`;
      }));
      if (parts.length > 0) parts.push(parts[parts.length - 1]);
      return truncateToContextSize(
        parts.join("\n").trim(),
        settings.queryMaxTokens,
      );
    }
    case "recent_messages":
    default: {
      const queryMessages = visibleMessages.slice(-contextSize);
      const parts = await Promise.all(queryMessages.map(async (m) => {
        const sanitized = await resolveAndSanitizeForVectorization(shieldMessageLiterals(m.content, m), env, reasoningStrip);
        return `[${m.is_user ? "USER" : "CHARACTER"} | ${m.name}]: ${sanitized}`;
      }));
      return truncateToContextSize(
        parts.join("\n").trim(),
        settings.queryMaxTokens,
      );
    }
  }
}

function buildMemoryExcludeMessageIds(
  messages: Message[],
  settings: import("./embeddings.service").ChatMemorySettings,
  perChatOverrides?: import("./embeddings.service").PerChatMemoryOverrides | null,
  explicitMessageId?: string,
): string[] {
  const rawWindow = perChatOverrides?.exclusionWindow ?? settings.exclusionWindow;
  const exclusionWindow = Math.max(5, Math.min(50, rawWindow));
  const ids = new Set<string>();
  for (const message of messages
    .filter((m) => !m.extra?.hidden && m.content.trim().length > 0)
    .slice(-exclusionWindow)) {
    ids.add(message.id);
  }
  if (explicitMessageId) ids.add(explicitMessageId);
  return [...ids];
}

function formatMemoryOutput(
  chunks: Array<{ content: string; score: number | null; metadata: any }>,
  settings: import("./embeddings.service").ChatMemorySettings,
): string {
  if (chunks.length === 0) return "";

  const renderedChunks = chunks.map((c) => {
    let rendered = settings.chunkTemplate;
    rendered = rendered.replace(/\{\{content\}\}/g, c.content);
    rendered = rendered.replace(/\{\{score\}\}/g, c.score != null ? c.score.toFixed(4) : "n/a");
    const meta = c.metadata ?? {};
    rendered = rendered.replace(
      /\{\{startIndex\}\}/g,
      String(meta.startIndex ?? "?"),
    );
    rendered = rendered.replace(
      /\{\{endIndex\}\}/g,
      String(meta.endIndex ?? "?"),
    );
    return rendered;
  });

  const joined = renderedChunks.join(settings.chunkSeparator);
  return settings.memoryHeaderTemplate.replace(/\{\{memories\}\}/g, joined);
}

/**
 * Populate combined memory and Cortex macros from the same cached retrieval
 * context for prompt assembly and macro previews. This does not start Cortex
 * warming, extraction, or rebuilds. Persisted graph context is available even
 * with a cold vector cache, alongside available basic recall.
 */
export async function populateMemoryMacroContext({
  userId,
  chat,
  character,
  messages,
  macroEnv,
  chatMemorySettings: chatMemSettings,
  perChatOverrides = (chat.metadata?.memory_settings as
    import("./embeddings.service").PerChatMemoryOverrides | undefined) ?? null,
  cortexConfig = memoryCortex.getCortexConfig(userId),
  excludeMessageId,
  cortexCache,
  historyPlan,
}: {
  userId: string;
  chat: Chat;
  character: Character | null;
  messages: Message[];
  macroEnv: MacroEnv;
  chatMemorySettings: import("./embeddings.service").ChatMemorySettings | null;
  perChatOverrides?: import("./embeddings.service").PerChatMemoryOverrides | null;
  cortexConfig?: memoryCortex.MemoryCortexConfig;
  excludeMessageId?: string;
  cortexCache?: import("./memory-cortex/types").CortexCacheSnapshot;
  historyPlan?: CortexHistoryPlan | null;
}) {
  const cortexEnabledForChat = memoryCortex.isCortexEnabledForChat(cortexConfig, chat.metadata);
  const memorySettings = chatMemSettings ?? embeddingsSvc.DEFAULT_CHAT_MEMORY_SETTINGS;
  const maxDistance = cortexEnabledForChat
    ? await embeddingsSvc.getChatMemoryDistanceThreshold(userId, chatMemSettings) : 0;
  if (historyPlan === undefined && cortexEnabledForChat &&
      (cortexConfig.replaceConsolidatedMessagesInContext || cortexConfig.replaceArcSummariesInContext)) {
    const anchorId = chat.metadata?.context_history_anchor_message_id;
    const anchorIndex = messages.find((m) => m.id === anchorId && m.extra?.hidden !== true)?.index_in_chat;
    historyPlan = buildCortexHistoryPlan(chat.id, selectCortexHistoryMessages(messages,
      settingsSvc.getSetting(userId, "summarization")?.value, anchorIndex), cortexConfig, anchorIndex);
  }
  // Revalidate retrieved sources against this turn's tail; read saved graph
  // context locally when no usable vector result is cached.
  const cortexResult = cortexEnabledForChat
    ? memoryCortex.readCortexPromptContext(
        {
          chatId: chat.id,
          queryText: await buildQueryText(
            messages, memorySettings, buildMacroEnvForChat(userId, chat.id), getReasoningStripOptions(userId),
          ),
        },
        cortexConfig,
        buildMemoryExcludeMessageIds(messages, memorySettings, perChatOverrides, excludeMessageId),
        cortexCache,
        maxDistance,
      )
    : null;
  if (cortexResult && historyPlan?.replacedMessageIds.size) {
    cortexResult.memories = filterCortexMemoriesForPrompt(chat.id, cortexResult.memories, [...historyPlan.replacedMessageIds]);
  }
  if (cortexResult && historyPlan?.suppressArcContext) cortexResult.arcContext = null;
  let memoryResult: MemoryRetrievalResult | null = null;
  if (cortexResult) {
    const cortexMemoryResult = formatCortexForAssembly(
      cortexResult,
      cortexConfig,
      character,
      macroEnv,
      chat.id,
      chatMemSettings ?? embeddingsSvc.DEFAULT_CHAT_MEMORY_SETTINGS,
    );
    if (hasCortexContent(cortexResult, macroEnv)) memoryResult = cortexMemoryResult;
  }

  // Graph-only Cortex context can accompany ordinary cached chunk recall.
  if (!memoryResult || cortexResult?.memories.length === 0) {
    const basicRecall = await safeCollectChatVectorMemory(
      userId, chat.id, messages, chatMemSettings, perChatOverrides, excludeMessageId, historyPlan?.replacedMessageIds,
    );
    memoryResult = memoryResult
      ? {
          ...basicRecall,
          enabled: true,
          formatted: [basicRecall.formatted, memoryResult.formatted].filter(Boolean).join("\n\n"),
        }
      : basicRecall;
  }

  // Merge linked cortex data (vaults + interlinks) if available
  const cachedLinkedCortexResult = cortexEnabledForChat
    ? memoryCortex.getCachedLinkedCortexResult(chat.id, cortexCache)
    : null;
  const linkedCortexResult = cachedLinkedCortexResult ? filterLinkedCortexByDistance(cachedLinkedCortexResult, maxDistance) : null;
  let linkedMemoryText = "";
  if (
    linkedCortexResult &&
    (linkedCortexResult.vaults.length > 0 ||
      linkedCortexResult.interlinks.length > 0)
  ) {
    const linkedBudget = Math.floor(cortexConfig.contextTokenBudget * 0.3);
    const linkedFormatted = memoryCortex.formatLinkedCortexSection(
      linkedCortexResult.vaults,
      linkedCortexResult.interlinks,
      {
        mode: cortexConfig.formatterMode,
        tokenBudget: linkedBudget,
        currentSpeakerName: character?.name,
      },
    );
    linkedMemoryText = linkedFormatted.text;
  }

  // Store in macroEnv for {{memories}} macro access
  const combinedFormatted = linkedMemoryText
    ? memoryResult.formatted
      ? memoryResult.formatted + "\n\n" + linkedMemoryText
      : linkedMemoryText
    : memoryResult.formatted;

  const memoryInjectionStrategy =
    chatMemSettings?.injectionStrategy ??
    embeddingsSvc.DEFAULT_CHAT_MEMORY_SETTINGS.injectionStrategy;
  const effectiveMemoryEnabled =
    (memoryResult.enabled || !!linkedMemoryText) && memoryInjectionStrategy !== "disabled";
  const memoryFallbackAllowed =
    memoryInjectionStrategy === "fallback" ||
    !!macroEnv.extra.cortex?.formatted ||
    !!linkedMemoryText;

  macroEnv.extra.memory = {
    chunks: memoryResult.chunks,
    formatted: combinedFormatted,
    count: memoryResult.count,
    enabled: effectiveMemoryEnabled,
    settings: chatMemSettings ?? embeddingsSvc.DEFAULT_CHAT_MEMORY_SETTINGS,
  };

  return { memoryResult, combinedFormatted, effectiveMemoryEnabled, memoryFallbackAllowed };
}

/**
 * Format a CortexResult into a MemoryRetrievalResult and populate the macro
 * environment for the shared memory context setup.
 */
function formatCortexForAssembly(
  cortexResult: memoryCortex.CortexResult,
  cortexConfig: memoryCortex.MemoryCortexConfig,
  character: Character | null,
  macroEnv: MacroEnv,
  chatId: string,
  chatMemorySettings: import("./embeddings.service").ChatMemorySettings,
): Awaited<ReturnType<typeof collectChatVectorMemory>> {
  const shadowResult = memoryCortex.formatShadowPrompt(
    cortexResult.memories,
    cortexResult.entityContext,
    cortexResult.activeRelationships,
    cortexResult.arcContext,
    {
      mode: cortexConfig.formatterMode as any,
      tokenBudget: cortexConfig.contextTokenBudget,
      currentSpeakerName: character?.name,
    },
  );

  const colorMapText = memoryCortex.formatColorMapForPrompt(chatId);
  macroEnv.extra.cortex = {
    memories: cortexResult.memories,
    entityContext: cortexResult.entityContext,
    activeRelationships: cortexResult.activeRelationships,
    arcContext: cortexResult.arcContext,
    formatted: colorMapText
      ? shadowResult.text + "\n\n" + colorMapText
      : shadowResult.text,
    colorMap: colorMapText,
  };

  if (cortexConfig.useChatMemoryFormatting) {
    // Preserve the user's Long-Term Memory templates for raw retrieved chunks.
    // Cortex-owned scene consolidations, entities, relationships, and arcs
    // still use the selected Cortex formatter mode.
    const rawMemoryResult = {
      ...cortexResult,
      memories: cortexResult.memories.filter((memory) => memory.source === "chunk"),
    };
    const consolidationMemories = cortexResult.memories.filter(
      (memory) => memory.source === "consolidation",
    );
    const memResult = memoryCortex.cortexToMemoryResult(rawMemoryResult, chatMemorySettings);

    // Append Cortex-owned context so the LLM still benefits from consolidation
    // and graph signals even when raw memories use chat-memory templates.
    const contextBudget = Math.floor(cortexConfig.contextTokenBudget * 0.55);
    const contextText = memoryCortex.formatShadowPrompt(
      consolidationMemories,
      cortexResult.entityContext,
      cortexResult.activeRelationships,
      cortexResult.arcContext,
      {
        mode: cortexConfig.formatterMode as any,
        tokenBudget: contextBudget,
        currentSpeakerName: character?.name,
      },
    ).text;
    if (contextText) {
      memResult.formatted = memResult.formatted
        ? memResult.formatted + "\n\n" + contextText
        : contextText;
    }
    if (colorMapText) {
      memResult.formatted = memResult.formatted
        ? memResult.formatted + "\n\n" + colorMapText
        : colorMapText;
    }

    return memResult;
  }

  return {
    chunks: cortexResult.memories.map((m) => ({
      content: m.content,
      score: m.finalScore,
      metadata: {
        components: m.components,
        entityNames: m.entityNames,
        messageRange: m.messageRange,
      },
    })),
    formatted: macroEnv.extra.cortex.formatted,
    count: cortexResult.memories.length,
    enabled: true,
    queryPreview: "",
    settingsSource: "global" as const,
    chunksAvailable: 0,
    chunksPending: 0,
  };
}

function hasCortexContent(
  cortexResult: memoryCortex.CortexResult,
  macroEnv: MacroEnv,
): boolean {
  return (
    cortexResult.memories.length > 0 ||
    cortexResult.entityContext.length > 0 ||
    cortexResult.activeRelationships.length > 0 ||
    !!cortexResult.arcContext ||
    !!macroEnv.extra.cortex?.colorMap
  );
}

/** Fault-tolerant wrapper: embedding timeouts or failures should never kill generation. */
async function safeCollectChatVectorMemory(
  ...args: Parameters<typeof collectChatVectorMemory>
): Promise<Awaited<ReturnType<typeof collectChatVectorMemory>>> {
  try {
    return await collectChatVectorMemory(...args);
  } catch (err) {
    console.warn(
      "[prompt-assembly] Chat vector memory retrieval failed, continuing without memories:",
      err,
    );
    return {
      chunks: [],
      formatted: "",
      count: 0,
      enabled: false,
      queryPreview: "",
      settingsSource: "global",
      chunksAvailable: 0,
      chunksPending: 0,
    };
  }
}

export async function collectChatVectorMemory(
  userId: string,
  chatId: string,
  messages: Message[],
  chatMemorySettings?: import("./embeddings.service").ChatMemorySettings | null,
  perChatOverrides?:
    | import("./embeddings.service").PerChatMemoryOverrides
    | null,
  excludeMessageId?: string,
  additionalExcludedMessageIds?: ReadonlySet<string>,
): Promise<MemoryRetrievalResult> {
  const result = await readCachedChatMemory(
    userId,
    chatId,
    messages,
    chatMemorySettings ?? null,
    perChatOverrides ?? null,
    excludeMessageId,
  );

  if (result.chunks.length > 0) {
    const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
    const settings = embeddingsSvc.resolveEffectiveChatMemorySettings(chatMemorySettings ?? null, cfg);
    const excludedIds = new Set(buildMemoryExcludeMessageIds(messages, settings, perChatOverrides, excludeMessageId));
    for (const id of additionalExcludedMessageIds ?? []) excludedIds.add(id);
    const filteredChunks = result.chunks.filter((chunk) => {
      const messageIds = Array.isArray(chunk.metadata?.messageIds)
        ? (chunk.metadata.messageIds as string[])
        : null;
      return passesMemoryDistanceThreshold(chunk.score, settings.similarityThreshold) &&
        !messageIds?.some((id) => excludedIds.has(id));
    });

    if (filteredChunks.length !== result.chunks.length) {
      return {
        chunks: filteredChunks,
        formatted: formatMemoryOutput(filteredChunks, settings),
        count: filteredChunks.length,
        enabled: result.enabled,
        queryPreview: result.queryPreview,
        settingsSource: result.settingsSource,
        chunksAvailable: result.chunksAvailable,
        chunksPending: result.chunksPending,
        retrievalMode: result.retrievalMode,
      };
    }
  }

  return {
    chunks: result.chunks,
    formatted: result.formatted,
    count: result.count,
    enabled: result.enabled,
    queryPreview: result.queryPreview,
    settingsSource: result.settingsSource,
    chunksAvailable: result.chunksAvailable,
    chunksPending: result.chunksPending,
    retrievalMode: result.retrievalMode,
  };
}

function injectWorldInfoAt(
  result: LlmMessage[],
  breakdown: AssemblyBreakdownEntry[],
  entries: Array<{
    content: string;
    role: "system" | "user" | "assistant";
    entryLabel: string;
  }>,
  insertAt: number,
  name: string,
): number {
  if (entries.length === 0) return 0;
  let idx = Math.max(0, Math.min(insertAt, result.length));
  for (const entry of entries) {
    result.splice(
      idx,
      0,
      markAsWorldInfoEntry({ role: entry.role, content: entry.content }),
    );
    breakdown.push({
      type: "world_info",
      name: formatWorldInfoBreakdownName(name, entry.entryLabel),
      role: entry.role,
      content: entry.content,
    });
    idx++;
  }
  return entries.length;
}

function formatWorldInfoBreakdownName(
  positionLabel: string,
  entryLabel: string,
): string {
  return `${positionLabel}: ${entryLabel}`;
}
function pushPinnedMarkerEntries(
  result: LlmMessage[],
  breakdown: AssemblyBreakdownEntry[],
  entries: WorldInfoCache["pinnedMarkers"],
): void {
  for (const entry of entries) {
    result.push(
      markAsWorldInfoEntry({ role: entry.role, content: entry.content }),
    );
    breakdown.push({
      type: "world_info",
      name: formatWorldInfoBreakdownName(`WI @ ${entry.marker}`, entry.entryLabel),
      role: entry.role,
      content: entry.content,
    });
  }
}

function pruneEmptyWorldInfoEntriesInPlace<T extends { content: string }>(
  entries: T[],
): void {
  const filtered = entries.filter((entry) => entry.content.trim().length > 0);
  if (filtered.length === entries.length) return;
  entries.length = 0;
  entries.push(...filtered);
}

function pruneEmptyWorldInfoCacheEntries(cache: WorldInfoCache): void {
  pruneEmptyWorldInfoEntriesInPlace(cache.before);
  pruneEmptyWorldInfoEntriesInPlace(cache.after);
  pruneEmptyWorldInfoEntriesInPlace(cache.anBefore);
  pruneEmptyWorldInfoEntriesInPlace(cache.anAfter);
  pruneEmptyWorldInfoEntriesInPlace(cache.depth);
  pruneEmptyWorldInfoEntriesInPlace(cache.emBefore);
  pruneEmptyWorldInfoEntriesInPlace(cache.emAfter);
  pruneEmptyWorldInfoEntriesInPlace(cache.atMarker);
  pruneEmptyWorldInfoEntriesInPlace(cache.pinnedMarkers);
}

function injectPromptBlocksAt(
  result: LlmMessage[],
  breakdown: AssemblyBreakdownEntry[],
  entries: Array<{ content: string; role: LlmMessage["role"]; name: string }>,
  insertAt: number,
): number {
  if (entries.length === 0) return 0;
  let idx = Math.max(0, Math.min(insertAt, result.length));
  for (const entry of entries) {
    result.splice(idx, 0, { role: entry.role, content: entry.content });
    breakdown.push({
      type: "block",
      name: entry.name,
      role: entry.role,
      content: entry.content,
    });
    idx++;
  }
  return entries.length;
}

/**
 * Apply a group of appends that share the same target (baseRole + depth)
 * in a single pass. Contents are concatenated in prompt_order sequence
 * with no extra separator — each rawResolved already carries whatever
 * whitespace the user placed around it.
 */
function applyAppendGroup(
  result: LlmMessage[],
  breakdown: AssemblyBreakdownEntry[],
  group: PendingAppend[],
): void {
  if (group.length === 0) return;
  const { baseRole, depth } = group[0];

  // Join all raw contents in order — the first gets a "\n" separator from the
  // base message, subsequent appends are separated from each other directly
  // so user-controlled whitespace (leading/trailing newlines) is the only
  // thing between them.
  const combinedContent = group.map((a) => a.content).join("");

  let roleCount = 0;
  for (let i = result.length - 1; i >= 0; i--) {
    if (result[i].role === baseRole && isChatHistoryMessage(result[i])) {
      if (roleCount === depth) {
        if (typeof result[i].content === "string") {
          result[i] = {
            ...result[i],
            content: result[i].content + "\n" + combinedContent,
          };
        } else {
          // Multipart: append to the text part
          const parts = [
            ...(result[i].content as import("../llm/types").LlmMessagePart[]),
          ];
          const textIdx = parts.findIndex((p) => p.type === "text");
          if (textIdx >= 0) {
            const tp = parts[textIdx] as import("../llm/types").LlmTextPart;
            parts[textIdx] = {
              type: "text",
              text: tp.text + "\n" + combinedContent,
            };
          } else {
            parts.unshift({ type: "text", text: combinedContent });
          }
          result[i] = { ...result[i], content: parts };
        }
        markPreserveDisplayReasoningDelimiters(result[i]);
        if (group.some((append) => append.opaque)) {
          markAsOpaqueMacroOutput(result[i]);
        }
        for (const append of group) {
          breakdown.push({
            type: "append",
            name: `${append.blockName} → ${baseRole}@${depth}`,
            role: baseRole,
            content: append.content,
            tokenCountContent: append.tokenCountContent,
            attributesWorldInfoMarkerTokens:
              append.attributesWorldInfoMarkerTokens,
            blockId: append.blockId,
          });
        }
        return;
      }
      roleCount++;
    }
  }
  // Target not found — skip silently
}

/**
 * Merge consecutive user messages in the chat history range into single messages,
 * joining their text content with double newlines. This collapses "queued" user
 * messages into one LLM turn so providers that disallow consecutive same-role
 * messages don't reject the request.
 *
 * Mutates `result` in-place and returns the new history count (may be smaller
 * than the original if merges occurred).
 */
function mergeConsecutiveUserMessages(
  result: LlmMessage[],
  startIdx: number,
  count: number,
): number {
  let remaining = count;
  let i = startIdx;
  while (i < startIdx + remaining - 1) {
    if (result[i].role === "user" && result[i + 1]?.role === "user" &&
        !(result[i] as any)[CORTEX_HISTORY_SUMMARY_KEY] && !(result[i + 1] as any)[CORTEX_HISTORY_SUMMARY_KEY]) {
      const a = result[i].content;
      const b = result[i + 1].content;

      // Extract text from each message (string or multipart)
      const aText =
        typeof a === "string"
          ? a
          : a
              .filter(
                (p): p is import("../llm/types").LlmTextPart =>
                  p.type === "text",
              )
              .map((p) => p.text)
              .join("");
      const bText =
        typeof b === "string"
          ? b
          : b
              .filter(
                (p): p is import("../llm/types").LlmTextPart =>
                  p.type === "text",
              )
              .map((p) => p.text)
              .join("");
      const mergedText = aText + "\n\n" + bText;

      // Collect non-text parts (images, audio) from both messages
      const aParts =
        typeof a === "string" ? [] : a.filter((p) => p.type !== "text");
      const bParts =
        typeof b === "string" ? [] : b.filter((p) => p.type !== "text");
      const allParts = [...aParts, ...bParts];

      // Preserve source markers if either source message carried them.
      const wasChatHistory =
        isChatHistoryMessage(result[i]) || isChatHistoryMessage(result[i + 1]);
      const wasWorldInfo =
        isWorldInfoEntryMessage(result[i]) ||
        isWorldInfoEntryMessage(result[i + 1]);
      const wasContextAnchorProtected =
        isContextAnchorProtected(result[i]) ||
        isContextAnchorProtected(result[i + 1]);
      const mergedSource = [result[i], result[i + 1]]
        .map((message) => {
          const id = getSourceMessageId(message);
          const index_in_chat = getSourceIndexInChat(message);
          return id !== undefined && index_in_chat !== undefined
            ? {
                id,
                index_in_chat,
                metadata: getSourceMessageMetadata(message),
              }
            : undefined;
        })
        .find((source) => source !== undefined);
      if (allParts.length > 0) {
        result[i] = {
          role: "user",
          content: [{ type: "text" as const, text: mergedText }, ...allParts],
        };
      } else {
        result[i] = { role: "user", content: mergedText };
      }
      if (wasChatHistory) {
        markAsChatHistory(
          result[i],
          mergedSource,
          wasContextAnchorProtected,
        );
      }
      if (wasWorldInfo) markAsWorldInfoEntry(result[i]);
      result.splice(i + 1, 1);
      remaining--;
      // Don't increment — next element slid into i+1, check again
    } else {
      i++;
    }
  }
  return remaining;
}

export const __sourceMessageMetadataTest = {
  mergeConsecutiveUserMessages,
};

/**
 * Strip reasoning tags (and surrounding whitespace) from older assistant messages
 * in the assembled prompt history range based on reasoningSettings.keepInHistory.
 * This does not control how saved chat messages are rendered in the UI.
 *
 *   keepInHistory = -1  → keep all (no-op)
 *   keepInHistory =  0  → strip reasoning from every message
 *   keepInHistory =  N  → keep only the N most recent reasoning blocks
 */
function stripReasoningFromChatHistory(
  result: LlmMessage[],
  firstChatIdx: number,
  historyCount: number,
  reasoningSettings: {
    prefix?: string;
    suffix?: string;
    keepInHistory?: number;
  },
): void {
  const keepInHistory = reasoningSettings.keepInHistory ?? -1;
  if (keepInHistory === -1) return;

  const delimiters = resolveReasoningDelimiters(reasoningSettings);
  const hasDelimitedReasoning = hasReasoningDelimiters(delimiters);
  const pattern = hasDelimitedReasoning
    ? new RegExp(
        `\\s*${delimiters.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[\\s\\S]*?${delimiters.suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`,
        "g",
      )
    : undefined;

  const endIdx = firstChatIdx + historyCount;
  let reasoningBlocksSeen = 0;

  for (let i = endIdx - 1; i >= firstChatIdx; i--) {
    if ((result[i] as any)[CORTEX_HISTORY_SUMMARY_KEY]) continue;
    if (result[i].role !== "assistant") continue;
    const content = result[i].content;
    const stripped =
      typeof content === "string" && pattern
        ? content.replace(pattern, "").trim()
        : content;
    const hasDelimitedBlock =
      typeof content === "string" && stripped !== content.trim();
    const hasNativeBlock = hasNativeReasoningCarrier(result[i]);
    if (!hasDelimitedBlock && !hasNativeBlock) continue;

    reasoningBlocksSeen++;
    if (reasoningBlocksSeen > keepInHistory) {
      result[i] = omitNativeReasoningCarrier({
        ...result[i],
        ...(hasDelimitedBlock ? { content: stripped } : {}),
      });
    }
  }
}

export const __reasoningHistoryTest = {
  getStoredReasoningCarrier,
  stripReasoningFromChatHistory,
};

// ---------------------------------------------------------------------------
// Context Filters — strip or keep-only details blocks, loom tags, HTML tags
// ---------------------------------------------------------------------------

interface ContextFilterConfig {
  enabled: boolean;
  keepDepth: number;
  /** When true, past keepDepth: keep ONLY matching content, strip everything else */
  keepOnly?: boolean;
}

interface ContextFilterHtmlConfig extends ContextFilterConfig {
  stripFonts?: boolean;
  fontKeepDepth?: number;
}

interface ContextFilters {
  htmlTags?: ContextFilterHtmlConfig;
  detailsBlocks?: ContextFilterConfig;
  loomItems?: ContextFilterConfig;
}

// Loom-related tags to match
const LOOM_TAGS = [
  "loom_sum",
  "loom_if",
  "loom_else",
  "loom_endif",
  "lumia_ooc",
  "lumiaooc",
  "lumio_ooc",
  "lumioooc",
  "loom_state",
  "loom_memory",
  "loom_context",
  "loom_inject",
  "loom_var",
  "loom_set",
  "loom_get",
  "loom_record",
  "loomrecord",
  "loom_ledger",
  "loomledger",
];

// Pre-compiled regexes for loom tags (paired + self-closing)
const LOOM_TAG_REGEXES = LOOM_TAGS.map((tag) => ({
  paired: new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"),
  self: new RegExp(`<${tag}(?:\\s[^>]*)?\\/?>`, "gi"),
}));

// HTML formatting tags to strip (preserves inner text)
const HTML_FORMAT_TAGS = [
  "span",
  "b",
  "i",
  "u",
  "em",
  "strong",
  "s",
  "strike",
  "sub",
  "sup",
  "mark",
  "small",
  "big",
];
const HTML_TAG_REGEXES = HTML_FORMAT_TAGS.map((tag) => ({
  open: new RegExp(`<${tag}(?:\\s[^>]*)?>`, "gi"),
  close: new RegExp(`</${tag}>`, "gi"),
}));

const MAX_FILTER_ITERATIONS = 20;

// Use shared implementations from content-sanitizer.ts
const stripDetailsBlocks = _stripDetailsBlocks;
const stripLoomTags = _stripLoomTags;
const stripHtmlFormattingTags = _stripHtmlFormattingTags;
const collapseExcessiveNewlines = _collapseExcessiveNewlines;

/**
 * Normalize resolved preset-block text for assembled prompts.
 *
 * Optional macros commonly sit on their own lines with paragraph spacing
 * between them. When they resolve to "", they can leave large newline piles
 * inside a block. Keep ordinary paragraph breaks, but collapse 3+ newlines
 * back to a standard blank line.
 */
export function normalizePromptBlockText(content: string): string {
  return collapseExcessiveNewlines(content).trim();
}

/** Extract only the inner text of <details>...</details> blocks, discard everything else. */
function keepOnlyDetailsBlocks(content: string): string {
  const parts: string[] = [];
  const pattern = /<details(?:\s[^>]*)?>([\s\S]*?)<\/details>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const inner = match[1].trim();
    if (inner) parts.push(inner);
  }
  return parts.join("\n\n");
}

/** Extract only the inner text of loom-related tags, discard everything else. */
function keepOnlyLoomTags(content: string): string {
  const parts: string[] = [];
  for (const { paired } of LOOM_TAG_REGEXES) {
    paired.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = paired.exec(content)) !== null) {
      const inner = match[1].trim();
      if (inner) parts.push(inner);
    }
  }
  return parts.join("\n\n");
}

/** Strip <font> tags (preserving inner text). */
function stripFontTags(content: string): string {
  return content.replace(/<font(?:\s[^>]*)?>/gi, "").replace(/<\/font>/gi, "");
}

/**
 * Apply context filters to chat history messages.
 * For each filter, messages within keepDepth of the end are untouched.
 * Older messages have the matching content stripped (normal mode) or
 * everything EXCEPT the matching content stripped (keepOnly mode).
 */
function applyContextFilters(
  result: LlmMessage[],
  firstChatIdx: number,
  historyCount: number,
  filters: ContextFilters,
): void {
  const html = filters.htmlTags;
  const details = filters.detailsBlocks;
  const loom = filters.loomItems;

  const htmlEnabled = html?.enabled ?? false;
  const fontEnabled = html?.stripFonts ?? false;
  const detailsEnabled = details?.enabled ?? false;
  const loomEnabled = loom?.enabled ?? false;

  if (!htmlEnabled && !detailsEnabled && !loomEnabled) return;

  const htmlKeepDepth = html?.keepDepth ?? 3;
  const fontKeepDepth = html?.fontKeepDepth ?? 3;
  const detailsKeepDepth = details?.keepDepth ?? 3;
  const loomKeepDepth = loom?.keepDepth ?? 5;

  const detailsKeepOnly = details?.keepOnly ?? false;
  const loomKeepOnly = loom?.keepOnly ?? false;

  const endIdx = firstChatIdx + historyCount;

  for (let i = firstChatIdx; i < endIdx; i++) {
    if ((result[i] as any)[CORTEX_HISTORY_SUMMARY_KEY]) continue;
    const content = result[i].content;
    if (typeof content !== "string") continue;

    const depthFromEnd = endIdx - 1 - i;
    let filtered = content;

    const applyDetails = detailsEnabled && depthFromEnd >= detailsKeepDepth;
    const applyLoom = loomEnabled && depthFromEnd >= loomKeepDepth;
    const applyHtml = htmlEnabled && depthFromEnd >= htmlKeepDepth;
    const applyFonts =
      htmlEnabled && fontEnabled && depthFromEnd >= fontKeepDepth;

    // Phase 1: keepOnly extractions from ORIGINAL content, unioned if both active.
    // This must run before HTML stripping so inner HTML is still intact for matching.
    const hasKeepOnly =
      (applyDetails && detailsKeepOnly) || (applyLoom && loomKeepOnly);

    if (hasKeepOnly) {
      const parts: string[] = [];
      if (applyDetails && detailsKeepOnly) {
        const extracted = keepOnlyDetailsBlocks(content);
        if (extracted) parts.push(extracted);
      }
      if (applyLoom && loomKeepOnly) {
        const extracted = keepOnlyLoomTags(content);
        if (extracted) parts.push(extracted);
      }
      filtered = parts.join("\n\n");
    }

    // Phase 2: strip modes (applied to extracted content or original)
    if (applyDetails && !detailsKeepOnly) {
      filtered = stripDetailsBlocks(filtered);
    }
    if (applyLoom && !loomKeepOnly) {
      filtered = stripLoomTags(filtered);
    }

    // Phase 3: HTML tag stripping AFTER content extraction, so it cleans kept content too
    if (applyHtml) {
      filtered = stripHtmlFormattingTags(filtered);
    }
    if (applyFonts) {
      filtered = stripFontTags(filtered);
    }

    // Clean up excessive newlines left by removals
    if (filtered !== content) {
      filtered = collapseExcessiveNewlines(filtered).trim();
      result[i] = { ...result[i], content: filtered };
    }
  }
}

/**
 * Apply CompletionSettings as a post-processing pass on the assembled messages.
 * Handles squashSystemMessages, useSystemPrompt, and namesBehavior
 * in a single O(n) pass using write-pointer compaction for system message
 * squashing (avoids O(n²) splice-in-loop).
 */
function applyCompletionSettings(
  result: LlmMessage[],
  settings: CompletionSettings,
  character: Character,
  persona: Persona | null,
  standaloneHistorySeparators: WeakSet<LlmMessage>,
  sharedMessages?: ReadonlySet<LlmMessage>,
): void {
  const squash = settings.squashSystemMessages;
  const noSystem = settings.useSystemPrompt === false;
  const namesBehavior = settings.namesBehavior ?? 0;

  // When squashing, use write-pointer compaction to avoid O(n²) splices.
  // Read pointer advances through every message; write pointer only advances
  // when we emit a message. Consecutive system messages are merged into the
  // write-pointer's current position.
  let write = 0;
  let previousWasMergeableSystem = false;
  for (let read = 0; read < result.length; read++) {
    let msg = result[read];

    // Track the original role so role conversion still permits system squashing.
    const isSystem = msg.role === "system";
    const isMergeableSystem = isSystem && !(sliceDepth in msg) && !msg.__isHistoryItem && !msg.__isHistoryPrefix && !standaloneHistorySeparators.has(msg);

    if (
      squash &&
      isMergeableSystem &&
      !isContinueNudge(msg) &&
      previousWasMergeableSystem &&
      isOpaqueMacroOutputMessage(msg) ===
        isOpaqueMacroOutputMessage(result[write - 1])
    ) {
      const prev = result[write - 1];
      let newContent = "";
      if (typeof prev.content === "string") {
        newContent =
          prev.content +
          "\n\n" +
          (typeof msg.content === "string" ? msg.content : "");
      } else {
        // Fallback if it was an array for some reason
        const prevText =
          prev.content.find((p) => p.type === "text")?.text || "";
        newContent =
          prevText +
          "\n\n" +
          (typeof msg.content === "string" ? msg.content : "");
      }
      // A shared owner slot reuses one message across occurrences, including merged text.
      if (sharedMessages?.has(prev)) prev.content = newContent;
      else result[write - 1] = { ...prev, content: newContent };
      continue; // don't advance write pointer
    }

    // useSystemPrompt false: convert system → user
    if (noSystem && isSystem) {
      msg = { ...msg, role: "user" };
    }

    // namesBehavior: 1 = add name field, 2 = prepend "Name: " to content
    if (
      namesBehavior === 1 &&
      (msg.role === "user" || msg.role === "assistant")
    ) {
      const name =
        msg.role === "user"
          ? (persona?.name ?? "User")
          : getEffectiveCharacterName(character);
      msg = { ...msg, name };
    } else if (
      namesBehavior === 2 &&
      (msg.role === "user" || msg.role === "assistant")
    ) {
      const name =
        msg.role === "user"
          ? (persona?.name ?? "User")
          : getEffectiveCharacterName(character);
      if (typeof msg.content === "string") {
        msg = { ...msg, content: `${name}: ${msg.content}` };
      } else {
        const parts = [
          ...(msg.content as import("../llm/types").LlmMessagePart[]),
        ];
        const textIdx = parts.findIndex((p) => p.type === "text");
        if (textIdx >= 0) {
          const tp = parts[textIdx] as import("../llm/types").LlmTextPart;
          parts[textIdx] = { type: "text", text: `${name}: ${tp.text}` };
        }
        msg = { ...msg, content: parts };
      }
    }

    if (write !== read) result[write] = msg;
    else if (msg !== result[read]) result[write] = msg;
    previousWasMergeableSystem = isMergeableSystem;
    write++;
  }

  // Truncate the array to the compacted length
  if (write < result.length) {
    result.length = write;
  }
}

/**
 * Collapse all assembled messages into a single `user` message.
 *
 * Concatenates text content from every message with double-newline separators.
 * Media parts (images/audio) are collected into a single multipart message.
 * Best used alongside `namesBehavior: 2` ("In Content") so user/assistant turns
 * are visually separated by name prefixes within the collapsed text.
 *
 * Mutates the `result` array in place.
 */
export function collapseToSingleUserMessage(result: LlmMessage[]): void {
  if (result.length <= 1) return;

  const textChunks: string[] = [];
  const mediaParts: import("../llm/types").LlmMessagePart[] = [];

  for (const msg of result) {
    if (typeof msg.content === "string") {
      if (msg.content) textChunks.push(msg.content);
    } else {
      // Multipart: collect text and media separately
      for (const part of msg.content) {
        if (part.type === "text") {
          if (part.text) textChunks.push(part.text);
        } else {
          mediaParts.push(part);
        }
      }
    }
  }

  const collapsed = textChunks.join("\n\n");

  // Replace entire array with a single user message
  result.length = 0;
  if (mediaParts.length > 0) {
    // Multipart: text first, then media
    const parts: import("../llm/types").LlmMessagePart[] = [
      { type: "text", text: collapsed },
      ...mediaParts,
    ];
    result.push({ role: "user", content: parts });
  } else {
    result.push({ role: "user", content: collapsed });
  }
}

// ---------------------------------------------------------------------------
// Context budget clipping
// ---------------------------------------------------------------------------

/**
 * Minimum safety margin in tokens. Even on tiny context windows we want some
 * headroom for later mutations (council deliberation splice, interceptor
 * parameter injection, tokenizer variance between our count and provider count).
 */
const MIN_CLIP_SAFETY_MARGIN = 256;
/** Safety margin as a fraction of `contextSize`. `max(MIN, ratio * contextSize)` wins. */
const CLIP_SAFETY_MARGIN_RATIO = 0.02;
/** Fallback response headroom when `max_tokens` is unset. Matches the industry default. */
const FALLBACK_MAX_RESPONSE_TOKENS = 4096;
const CLIP_YIELD_CHAR_BUDGET = 262_144;

/**
 * Clip chat-history messages from the assembled prompt so the total fits
 * within the preset's `contextSize` (minus response headroom + margin). A
 * manually set context anchor is a hard history start: history before it is
 * always excluded, then the anchored tail must fit as a whole.
 *
 * Lazy newest→oldest tokenization: fixed (always-included) overhead is counted
 * up front, then chat-history messages are tokenized newest→oldest only until
 * the budget is hit. History older than the cut point is never tokenized —
 * tokenizing carries significant per-call cost (regex preprocessing, BPE
 * merges, array alloc), so skipping the clipped-away prefix is the main speed
 * win on long chats. Chat-history messages are identified by the
 * `__chatHistorySource` marker (survives all spread-based mutations). The kept
 * run is counted exactly; the dropped prefix's token total is a char/4 estimate
 * used only for the display-only "N messages dropped" stats. Surviving messages
 * are compacted into `result` in place.
 *
 * Mutates `result` in place when clipping occurs. Returns stats so the caller
 * can emit them on `GENERATION_STARTED` / dry-run so the UI can surface a
 * "N messages hidden" indicator.
 */
export async function clipToContextBudget(
  result: LlmMessage[],
  modelId: string | null,
  maxContext: number | null | undefined,
  maxResponseTokens: number | null | undefined,
  signal?: AbortSignal,
): Promise<ContextClipStats> {
  const meta: Record<string, string | number | boolean | undefined> = { model: modelId ?? undefined, runtime: tokenizerRuntime() };
  const clipProfiler = createPromptAssemblyProfiler("context-clip", meta);
  let metrics: TokenCounterMetrics | undefined;
  let countingStarted: number | undefined;
  try {
  const resolvedContext =
    typeof maxContext === "number" && maxContext > 0 ? maxContext : 0;
  const resolvedResponse =
    typeof maxResponseTokens === "number" && maxResponseTokens > 0
      ? maxResponseTokens
      : FALLBACK_MAX_RESPONSE_TOKENS;

  if (resolvedContext <= 0) {
    // A context anchor is meaningful even when automatic context clipping is
    // disabled. It explicitly defines the first chat message the model may
    // read, so apply that manual cut without requiring a tokenizer or budget.
    const historyIndices = result.flatMap((message, index) =>
      isChatHistoryMessage(message) ? [index] : [],
    );
    const protectedHistoryStart = historyIndices.findIndex((index) =>
      isContextAnchorProtected(result[index]),
    );
    const anchorActive = protectedHistoryStart >= 0;
    const messagesDropped = anchorActive ? protectedHistoryStart : 0;
    let chatHistoryTokensBefore = 0;
    let tokensDropped = 0;
    for (let i = 0; i < historyIndices.length; i++) {
      const message = result[historyIndices[i]];
      const estimatedTokens = Math.ceil(
        (message.role.length + 1 + getTextContent(message).length) / 4,
      );
      chatHistoryTokensBefore += estimatedTokens;
      if (i < messagesDropped) tokensDropped += estimatedTokens;
    }

    if (messagesDropped > 0) {
      const firstKeptRawIdx = historyIndices[protectedHistoryStart];
      let write = 0;
      for (let read = 0; read < result.length; read++) {
        const message = result[read];
        if (isChatHistoryMessage(message) && read < firstKeptRawIdx) continue;
        if (write !== read) result[write] = message;
        write++;
      }
      result.length = write;
    }

    return {
      enabled: false,
      maxContext: 0,
      maxResponseTokens: resolvedResponse,
      safetyMargin: 0,
      inputBudget: 0,
      fixedTokens: 0,
      remainingHistoryBudget: 0,
      chatHistoryTokensBefore,
      chatHistoryTokensAfter: chatHistoryTokensBefore - tokensDropped,
      messagesDropped,
      tokensDropped,
      tokenizerUsed: APPROXIMATE_TOKENIZER_NAME,
      anchorActive,
    };
  }

  const safetyMargin = Math.max(
    MIN_CLIP_SAFETY_MARGIN,
    Math.floor(resolvedContext * CLIP_SAFETY_MARGIN_RATIO),
  );
  const inputBudget = resolvedContext - resolvedResponse - safetyMargin;

  const counter = await clipProfiler.measure("tokenizer-wait", () => resolveCounter(modelId || ""));
  metrics = counter.metrics;
  meta.tokenizer = counter.name;
  countingStarted = performance.now();

  // Tokenizing every message is the dominant cost on long chats. The clip only
  // ever keeps the newest run of history that fits the budget, so we tokenize
  // lazily newest→oldest and stop at the cut point — history older than the cut
  // is never fed to the (per-call-expensive) tokenizer. Fixed (always-included)
  // overhead must be measured in full, so those are counted up front.
  const n = result.length;
  const historyIndices: number[] = [];
  let fixedTokens = 0;
  let charsSinceYield = 0;
  const yieldWhenDue = async (): Promise<void> => {
    if (charsSinceYield < CLIP_YIELD_CHAR_BUDGET) return;
    charsSinceYield = 0;
    await new Promise<void>((r) => setTimeout(r, 0));
    if (signal?.aborted)
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
  };
  for (let i = 0; i < n; i++) {
    const msg = result[i];
    if (isChatHistoryMessage(msg)) {
      historyIndices.push(i);
      continue;
    }
    const text = `${msg.role}\n${getTextContent(msg)}`;
    charsSinceYield += text.length;
    await yieldWhenDue();
    fixedTokens += counter.count(text);
  }

  const remainingHistoryBudget = inputBudget - fixedTokens;
  const protectedHistoryStart = historyIndices.findIndex((index) =>
    isContextAnchorProtected(result[index]),
  );
  const anchorActive = protectedHistoryStart >= 0;

  // char/4 approximation for history we intentionally never tokenize (the
  // clipped-away prefix). Feeds the display-only "N messages / ~M tokens
  // dropped" stats; the kept run below is always counted exactly.
  const approxHistoryTokens = (from: number, to: number): number => {
    let sum = 0;
    for (let k = from; k < to; k++) {
      const msg = result[historyIndices[k]];
      sum += Math.ceil((msg.role.length + 1 + getTextContent(msg).length) / 4);
    }
    return sum;
  };

  const makeStats = (
    overrides: Partial<ContextClipStats>,
  ): ContextClipStats => ({
    enabled: true,
    maxContext: resolvedContext,
    maxResponseTokens: resolvedResponse,
    safetyMargin,
    inputBudget,
    fixedTokens,
    remainingHistoryBudget,
    chatHistoryTokensBefore: 0,
    chatHistoryTokensAfter: 0,
    messagesDropped: 0,
    tokensDropped: 0,
    tokenizerUsed: counter.name,
    anchorActive,
    protectedHistoryTokens: 0,
    remainingBeforeAnchor: remainingHistoryBudget,
    ...overrides,
  });

  const countProtectedHistory = async (): Promise<number> => {
    if (!anchorActive) return 0;
    let tokens = 0;
    for (let i = protectedHistoryStart; i < historyIndices.length; i++) {
      const msg = result[historyIndices[i]];
      const text = `${msg.role}\n${getTextContent(msg)}`;
      charsSinceYield += text.length;
      await yieldWhenDue();
      tokens += counter.count(text);
    }
    return tokens;
  };

  const anchorPrefixCount = anchorActive ? protectedHistoryStart : 0;
  const anchorPrefixTokens = anchorActive
    ? approxHistoryTokens(0, protectedHistoryStart)
    : 0;
  const dropHistoryBefore = (historyStart: number): void => {
    if (historyStart <= 0) return;
    const firstKeptRawIdx = historyIndices[historyStart];
    let write = 0;
    for (let read = 0; read < n; read++) {
      const msg = result[read];
      if (isChatHistoryMessage(msg) && read < firstKeptRawIdx) continue;
      if (write !== read) result[write] = msg;
      write++;
    }
    result.length = write;
  };

  // Misconfigured budget (e.g. maxContext smaller than max_tokens + margin).
  // Don't clip silently — surface the misconfiguration via `budgetInvalid`.
  if (inputBudget <= 0) {
    const protectedHistoryTokens = await countProtectedHistory();
    if (anchorActive) dropHistoryBefore(anchorPrefixCount);
    const allHistory = anchorActive
      ? anchorPrefixTokens + protectedHistoryTokens
      : approxHistoryTokens(0, historyIndices.length);
    return makeStats({
      budgetInvalid: true,
      chatHistoryTokensBefore: allHistory,
      chatHistoryTokensAfter: anchorActive ? protectedHistoryTokens : allHistory,
      messagesDropped: anchorPrefixCount,
      tokensDropped: anchorPrefixTokens,
      protectedHistoryTokens,
      remainingBeforeAnchor: remainingHistoryBudget - protectedHistoryTokens,
      anchorOverflow: anchorActive && protectedHistoryTokens > 0,
    });
  }

  if (remainingHistoryBudget <= 0) {
    const protectedHistoryTokens = await countProtectedHistory();
    if (anchorActive && protectedHistoryTokens > 0) {
      dropHistoryBefore(anchorPrefixCount);
      const allHistory = anchorPrefixTokens + protectedHistoryTokens;
      return makeStats({
        chatHistoryTokensBefore: allHistory,
        chatHistoryTokensAfter: protectedHistoryTokens,
        messagesDropped: anchorPrefixCount,
        tokensDropped: anchorPrefixTokens,
        protectedHistoryTokens,
        remainingBeforeAnchor: remainingHistoryBudget - protectedHistoryTokens,
        anchorOverflow: true,
        fixedOverBudget: remainingHistoryBudget < 0,
      });
    }
    // Measure history before compaction — the in-place drop below truncates
    // `result`, after which `historyIndices` no longer addresses valid entries.
    const allHistory = approxHistoryTokens(0, historyIndices.length);

    let write = 0;
    for (let read = 0; read < n; read++) {
      const msg = result[read];
      if (isChatHistoryMessage(msg)) continue;
      if (write !== read) result[write] = msg;
      write++;
    }
    result.length = write;

    return makeStats({
      chatHistoryTokensBefore: allHistory,
      chatHistoryTokensAfter: 0,
      messagesDropped: historyIndices.length,
      tokensDropped: allHistory,
      fixedOverBudget: remainingHistoryBudget < 0,
    });
  }

  // Walk history newest→oldest, tokenizing each message only as we reach it.
  // The first message that would overflow the budget stops the walk; every
  // older message is dropped without ever being tokenized.
  const protectedHistoryTokens = await countProtectedHistory();
  const remainingBeforeAnchor = remainingHistoryBudget - protectedHistoryTokens;
  if (anchorActive && remainingBeforeAnchor < 0) {
    dropHistoryBefore(anchorPrefixCount);
    const allHistory = anchorPrefixTokens + protectedHistoryTokens;
    return makeStats({
      chatHistoryTokensBefore: allHistory,
      chatHistoryTokensAfter: protectedHistoryTokens,
      messagesDropped: anchorPrefixCount,
      tokensDropped: anchorPrefixTokens,
      protectedHistoryTokens,
      remainingBeforeAnchor,
      anchorOverflow: true,
    });
  }

  let accHistoryTokens = protectedHistoryTokens;
  let oldestKeptHistoryIdx = anchorActive ? protectedHistoryStart : -1;
  if (!anchorActive) {
    for (let i = historyIndices.length - 1; i >= 0; i--) {
      const msg = result[historyIndices[i]];
      const text = `${msg.role}\n${getTextContent(msg)}`;
      charsSinceYield += text.length;
      await yieldWhenDue();
      const t = counter.count(text);
      if (accHistoryTokens + t > remainingHistoryBudget) break;
      accHistoryTokens += t;
      oldestKeptHistoryIdx = i;
    }
  }

  if (oldestKeptHistoryIdx === 0 || historyIndices.length === 0) {
    return makeStats({
      chatHistoryTokensBefore: accHistoryTokens,
      chatHistoryTokensAfter: accHistoryTokens,
      protectedHistoryTokens,
      remainingBeforeAnchor,
    });
  }

  const droppedCount =
    oldestKeptHistoryIdx === -1 ? historyIndices.length : oldestKeptHistoryIdx;
  const tokensDropped = approxHistoryTokens(0, droppedCount);

  // historyIndices is monotonically increasing, so messages with raw index
  // below `firstKeptRawIdx` are exactly the dropped history messages. Using
  // a boundary comparison avoids allocating a Set per generation.
  const firstKeptRawIdx =
    oldestKeptHistoryIdx === -1
      ? Number.POSITIVE_INFINITY
      : historyIndices[oldestKeptHistoryIdx];
  let write = 0;
  for (let read = 0; read < n; read++) {
    const msg = result[read];
    if (isChatHistoryMessage(msg) && read < firstKeptRawIdx) continue;
    if (write !== read) result[write] = msg;
    write++;
  }
  result.length = write;

  return makeStats({
    chatHistoryTokensBefore: accHistoryTokens + tokensDropped,
    chatHistoryTokensAfter: accHistoryTokens,
    messagesDropped: droppedCount,
    tokensDropped,
    protectedHistoryTokens,
    remainingBeforeAnchor,
  });
  } finally {
    if (countingStarted !== undefined) clipProfiler.addPhase("count-and-clip", performance.now() - countingStarted);
    if (metrics) {
      meta.instance = metrics.instance;
      meta.cacheHits = metrics.hits;
      meta.cacheMisses = metrics.misses;
      clipProfiler.addPhase("encode", metrics.encodeMs);
    }
    clipProfiler.finish();
  }
}

/**
 * Map SamplerOverrides + advanced settings + reasoning + customBody to API-compatible parameter object.
 *
 * Priority (lowest → highest): sampler overrides → advanced settings → reasoning settings → custom body.
 * Request-level overrides (merged by the caller) take the highest priority.
 */
export function applyGoogleSearchPresetSetting(
  params: Record<string, any>,
  enabled: boolean | undefined,
  providerName?: string | null,
): void {
  if (
    enabled === true &&
    (providerName === "google" || providerName === "google_vertex")
  ) {
    params.enable_web_search = true;
  }
}

type ReasoningParameterSettings = {
  prefix?: string;
  suffix?: string;
  autoParse?: boolean;
  apiReasoning?: boolean;
  reasoningEffort?: string;
  keepInHistory?: number;
  thinkingDisplay?: string;
  /** Z.AI-only. When set, forwards to `thinking.clear_thinking`. */
  clearThinking?: boolean;
  /** Google Gemini / Vertex only. Replays optional non-tool thought signatures. */
  replayThoughtSignatures?: boolean;
  /** When present, supersedes the legacy preset-level custom body. */
  customBody?: CustomBody;
};

function resolveEffectiveReasoningSettings(
  connection: ConnectionProfile | null | undefined,
  globalSettings: unknown,
): ReasoningParameterSettings | null {
  const boundSettings = connection?.metadata?.reasoningBindings?.settings;
  if (
    boundSettings &&
    typeof boundSettings === "object" &&
    !Array.isArray(boundSettings)
  ) {
    return boundSettings as ReasoningParameterSettings;
  }
  if (
    globalSettings &&
    typeof globalSettings === "object" &&
    !Array.isArray(globalSettings)
  ) {
    return globalSettings as ReasoningParameterSettings;
  }
  return null;
}

function hasOwnCustomBody(
  settings: ReasoningParameterSettings | null | undefined,
): boolean {
  return !!settings && Object.hasOwn(settings, "customBody");
}

/**
 * Spread a valid enabled custom body onto request parameters. Invalid JSON or
 * non-object JSON is intentionally ignored, matching the legacy behavior.
 */
export function applyCustomBodyParameters(
  params: Record<string, any>,
  customBody: CustomBody | null | undefined,
): void {
  if (!customBody?.enabled || !customBody.rawJson) return;
  try {
    const parsed = JSON.parse(customBody.rawJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      Object.assign(params, parsed);
    }
  } catch {
    // Invalid JSON — skip silently. The UI prevents saving invalid values.
  }
}

export function buildParameters(
  overrides: SamplerOverrides | null,
  preset: Preset | null,
  reasoningSettings?: ReasoningParameterSettings | null,
  providerName?: string | null,
  modelName?: string | null,
): Record<string, any> {
  const params: Record<string, any> = {};

  // The Loom "Use web search" checkbox is provider-agnostic in storage, but
  // Google AI Studio and Vertex expose it as the native google_search tool.
  // Other providers must not receive this internal compatibility key.
  applyGoogleSearchPresetSetting(
    params,
    preset?.prompts?.completionSettings?.enableWebSearch,
    providerName,
  );

  // Streaming toggle — transport-level concern, orthogonal to sampler tuning.
  // Applied regardless of overrides.enabled so users can disable streaming without
  // also opting into sampler overrides. The `_streaming` key is consumed by
  // generate.service.ts and stripped before reaching providers (also in each
  // provider's INTERNAL_PARAMS allowlist as a safety net).
  if (overrides && overrides.streaming === false) {
    params._streaming = false;
  }

  // Sampler overrides — when enabled, apply user values (or defaults for
  // controls without an include toggle).
  // A value of 0 on selected sampling params means "exclude from request", allowing
  // users to avoid provider conflicts (e.g. Claude rejects requests with both
  // temperature and top_p). top_k is handled separately via an explicit UI toggle.
  if (overrides?.enabled) {
    for (const [camelKey, apiKey] of Object.entries(SAMPLER_KEY_MAP)) {
      const val = (overrides as any)[camelKey];
      if (val !== null && val !== undefined) {
        if (val === 0 && ZERO_EXCLUDES_SAMPLER.has(camelKey)) continue;
        params[apiKey] = val;
      } else if (camelKey in SAMPLER_DEFAULTS) {
        // Core params: use the visual default so the request matches what the UI shows
        params[apiKey] = SAMPLER_DEFAULTS[camelKey];
      }
    }
  }

  // Advanced settings from preset.prompts.advancedSettings
  const advancedSettings = preset?.prompts?.advancedSettings;
  if (advancedSettings) {
    if (
      Array.isArray(advancedSettings.customStopStrings) &&
      advancedSettings.customStopStrings.length > 0
    ) {
      params.stop = advancedSettings.customStopStrings;
    }
    if (
      typeof advancedSettings.seed === "number" &&
      advancedSettings.seed >= 0
    ) {
      params.seed = advancedSettings.seed;
    }
  }

  // API-level reasoning: inject provider-specific params when enabled.
  // Placed before custom body so custom body can override with more specific config.
  // For providers that require an explicit on-switch (Moonshot, Z.AI), always inject
  // when apiReasoning is on.
  if (reasoningSettings?.apiReasoning && providerName) {
    const effort = reasoningSettings.reasoningEffort || "auto";
    const requiresExplicitOnSwitch =
      providerName === "moonshot" || providerName === "zai";
    if (effort !== "auto" || requiresExplicitOnSwitch) {
      injectReasoningParams(
        params,
        providerName,
        effort,
        modelName || undefined,
        reasoningSettings.thinkingDisplay,
        reasoningSettings.clearThinking,
      );
    }
    if (
      reasoningSettings.replayThoughtSignatures === true &&
      (providerName === "google" || providerName === "google_vertex")
    ) {
      params._replay_thought_signatures = true;
    }
  }

  // Custom bodies now live with reasoning so connection reasoning bindings can
  // snapshot and apply them. Older presets continue to work until a user saves
  // the new setting; an explicitly saved disabled body cleanly turns off the
  // old preset-level value.
  const customBody = hasOwnCustomBody(reasoningSettings)
    ? reasoningSettings?.customBody
    : preset?.parameters?.customBody;
  applyCustomBodyParameters(params, customBody);

  // Authoritative off-switch: when the user has disabled API reasoning, strip every
  // provider-specific reasoning field — including anything a customBody spread in —
  // so native thinking is never requested. Most providers use omission as their
  // documented "no extended thinking" default; Claude 4.6/4.7 uses an explicit
  // `thinking: { type: "disabled" }` off-switch below.
  if (reasoningSettings && reasoningSettings.apiReasoning === false) {
    applyProviderReasoningOffSwitch(params, providerName, modelName);
  }

  return omitDisabledPenalties(params);
}

/**
 * Inject provider-specific reasoning/thinking parameters based on the
 * user's reasoning effort setting. Does NOT override if the parameter
 * is already set (e.g. by a prior custom body or explicit override).
 *
 * Provider mapping:
 * - Anthropic:   thinking + output_config (adaptive 4.6+) or thinking.budget_tokens (legacy).
 *                Opus 4.7 and Opus 4.8+ additionally support an "xhigh" tier between high and max.
 *                Anthropic-only: `thinkingDisplay` ('summarized' | 'omitted') maps to the
 *                `thinking.display` field. On Opus 4.7+ the API defaults to 'omitted' when
 *                unset, so users must opt in to 'summarized' to receive summary text.
 * - Google:      thinkingConfig.thinkingLevel (3.x/4.x) or thinkingBudget (2.5).
 *                Gemini 4 Hydrogen and Neon additionally support "xhigh".
 *                Gemini Helium supports "minimal" through "xhigh".
 * - DeepSeek:    thinking + reasoning_effort (OpenAI-format API). Effort is
 *                normalized to high/max per the official docs.
 * - OpenRouter:  reasoning: { effort } with values: none/minimal/low/medium/high/xhigh
 * - NanoGPT:     reasoning: { effort } with values: none/minimal/low/medium/high/xhigh.
 *                Object form is used so `reasoning.exclude = true` can suppress
 *                thinking on `:thinking`-suffixed models when the user disables
 *                API reasoning (the `:thinking` suffix activates reasoning
 *                server-side regardless of `reasoning_effort`).
 * - Bedrock:     reasoning_effort (top-level OpenAI Chat Completions string).
 *                Bedrock maps it to each model's native mechanism (gpt-oss
 *                reasoning, Claude thinking, etc.). Valid: none/minimal/low/medium/high.
 * - Moonshot:    model-dependent. Kimi K3 uses top-level reasoning_effort (only
 *                "max" at present). K2.7-code uses thinking: { type: "enabled",
 *                keep: "all" } (or omit, since thinking is always on). K2.6/K2.5
 *                use thinking: { type: "enabled" }.
 * - Z.AI:        thinking: { type: "enabled" } plus an optional user-selected
 *                `clear_thinking` value and reasoning_effort for GLM-5.x models.
 *                GLM-5.3 and GLM-5.4 accept low/high/max. Older GLM-5 models
 *                retain their compatibility values. GLM-4.5+ supports
 *                user-selected clear-thinking behaviour.
 * - Others:      reasoning: { effort } (generic OpenAI-compatible passthrough)
 */
export function injectReasoningParams(
  params: Record<string, any>,
  providerName: string,
  effort: string,
  model?: string,
  thinkingDisplay?: string,
  clearThinking?: boolean,
): void {
  if (providerName === "anthropic") {
    if (!params.thinking) {
      // Opus 4.6+ and Claude 5 models support adaptive thinking (recommended over manual budget)
      const isAdaptiveModel =
        model &&
        (isClaudeOpusAtLeast(model, 4, 6) ||
          /claude-sonnet-4[-.](6|7|8)/i.test(model) ||
          /claude-[a-z0-9][a-z0-9-]*-5(?:$|[-.:@])/i.test(model));
      if (isAdaptiveModel) {
        // Adaptive thinking: Claude decides when/how much to think
        params.thinking = { type: "adaptive" };
        // Opus 4.7 remains eligible; all Opus 4.8+ releases are matched by version.
        const supportsXhigh = supportsClaudeOpusXhigh(model);
        const validEfforts = supportsXhigh
          ? new Set(["low", "medium", "high", "xhigh", "max"])
          : new Set(["low", "medium", "high", "max"]);
        const mappedEffort = validEfforts.has(effort) ? effort : "high";
        const existingOutputConfig =
          params.output_config &&
          typeof params.output_config === "object" &&
          !Array.isArray(params.output_config)
            ? params.output_config
            : {};
        if (existingOutputConfig.effort === undefined) {
          params.output_config = {
            ...existingOutputConfig,
            effort: mappedEffort,
          };
        }
      } else {
        // Legacy extended thinking for older Claude models
        const budgetMap: Record<string, number> = {
          low: 2048,
          medium: 8192,
          high: 16384,
          max: 32768,
        };
        const budget = budgetMap[effort] || 8192;
        params.thinking = { type: "enabled", budget_tokens: budget };
      }
    }
    if (thinkingDisplay === "summarized" || thinkingDisplay === "omitted") {
      if (
        params.thinking &&
        typeof params.thinking === "object" &&
        params.thinking.display === undefined
      ) {
        params.thinking.display = thinkingDisplay;
      }
    }
  } else if (providerName === "google" || providerName === "google_vertex") {
    // Google Gemini / Vertex AI: thinkingConfig with thinkingLevel
    const validLevels = isGeminiHelium(model)
      ? ["minimal", "low", "medium", "high", "xhigh"]
      : supportsGeminiXhigh(model)
        ? ["low", "medium", "high", "xhigh"]
        : ["minimal", "low", "medium", "high"];
    const existing =
      params.thinkingConfig && typeof params.thinkingConfig === "object"
        ? params.thinkingConfig
        : {};
    // Merge: preserve any user-supplied thinkingLevel/thinkingBudget, but
    // always set includeThoughts: true so the API actually returns thought
    // summary parts (without this flag, Gemini reasons internally but
    // emits zero `part.thought` parts and our parser sees nothing).
    params.thinkingConfig = {
      ...existing,
      thinkingLevel:
        existing.thinkingLevel ?? (validLevels.includes(effort) ? effort : "medium"),
      includeThoughts: true,
    };
  } else if (providerName === "openrouter") {
    // OpenRouter: unified reasoning object with effort levels
    // Valid: none, minimal, low, medium, high, xhigh
    if (!params.reasoning) {
      const validEfforts = new Set([
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
      ]);
      params.reasoning = { effort: validEfforts.has(effort) ? effort : "high" };
    }
  } else if (providerName === "deepseek") {
    // DeepSeek's official OpenAI-format API expects a top-level `thinking`
    // toggle and top-level `reasoning_effort`, not Anthropic-style
    // `output_config` and not the generic `reasoning: { effort }` object.
    // Docs: low/medium -> high, xhigh -> max.
    if (!params.thinking) {
      params.thinking = { type: "enabled" };
    }

    if (params.reasoning_effort === undefined) {
      let mappedEffort = "high";
      if (effort === "max" || effort === "xhigh") mappedEffort = "max";
      else if (effort === "high" || effort === "medium" || effort === "low")
        mappedEffort = "high";
      params.reasoning_effort = mappedEffort;
    }

    // Avoid sending the generic compatibility shape alongside DeepSeek's
    // official reasoning controls.
    delete params.reasoning;
  } else if (providerName === "nanogpt") {
    // NanoGPT: object form `reasoning: { effort }` — docs state top-level
    // `reasoning_effort` and nested `reasoning.effort` are equivalent, but the
    // object form is the only one that also exposes `exclude` (strip reasoning
    // from the response) and `delta_field` (legacy `reasoning_content` streams).
    // Valid efforts: none, minimal, low, medium, high, xhigh.
    const validEfforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);
    const mappedEffort = validEfforts.has(effort) ? effort : "high";
    const existing =
      params.reasoning && typeof params.reasoning === "object"
        ? params.reasoning
        : {};
    if (existing.effort === undefined) {
      params.reasoning = { ...existing, effort: mappedEffort };
    }
    // Avoid sending both forms — the object form we just set is authoritative.
    delete params.reasoning_effort;
  } else if (providerName === "moonshot") {
    // Moonshot model families use different reasoning controls:
    // - Kimi K3: top-level reasoning_effort (currently only "max");
    //   the K2.x `thinking` parameter must NOT be sent.
    // - Kimi K2.7 Code: thinking is always on and Preserved Thinking is always on.
    //   If explicitly set, only {"type":"enabled","keep":"all"} is accepted.
    // - Kimi K2.6 / K2.5: thinking.type enabled/disabled toggles reasoning.
    const modelId = model || "";
    const isK3 = /^kimi-k3/i.test(modelId);
    const isK27Code = /^kimi-k2\.7-code/i.test(modelId);

    if (isK3) {
      if (params.reasoning_effort === undefined) {
        params.reasoning_effort = "max";
      }
    } else if (isK27Code) {
      if (!params.thinking) {
        params.thinking = { type: "enabled", keep: "all" };
      }
    } else {
      // K2.6, K2.5, or unknown Moonshot model.
      if (!params.thinking) {
        params.thinking = { type: "enabled" };
      }
    }
  } else if (providerName === "zai") {
    // Z.AI (Zhipu GLM): thinking.type controls CoT; GLM-5.x additionally
    // supports reasoning_effort (GLM-5.2+ officially, GLM-5/5.1 support max/high
    // per the GLM-5 repo). `clear_thinking` is intentionally only sent when
    // the user configures it on the connection's Reasoning tab; omitting it
    // leaves Z.AI's model/API default in control.
    if (!params.thinking) {
      params.thinking = {
        type: "enabled",
        ...(typeof clearThinking === "boolean"
          ? { clear_thinking: clearThinking }
          : {}),
      };
    }

    const isGlm5 = model ? /^glm-5/i.test(model) : false;
    if (isGlm5 && params.reasoning_effort === undefined) {
      const validEfforts = zaiRequiresThinking(model)
        ? new Set(["low", "high", "max"])
        : new Set(["max", "xhigh", "high", "medium", "low", "minimal", "none"]);
      // "auto" and unsupported values map to Z.ai's default effort.
      params.reasoning_effort =
        effort === "auto" ? "max" : validEfforts.has(effort) ? effort : "max";
    }
  } else if (providerName === "bedrock") {
    // Bedrock's OpenAI-compatible Chat Completions endpoint exposes a single
    // top-level `reasoning_effort` string that it maps to each model family's
    // native mechanism (gpt-oss reasoning; Claude thinking.budget_tokens or
    // adaptive thinking; etc.). Valid values: none/minimal/low/medium/high — our
    // higher tiers (xhigh/max) clamp down to high.
    if (params.reasoning_effort === undefined) {
      const validEfforts = new Set(["none", "minimal", "low", "medium", "high"]);
      params.reasoning_effort = validEfforts.has(effort) ? effort : "high";
    }
    // The generic `reasoning: { effort }` object isn't part of the Chat
    // Completions schema Bedrock accepts — make sure it isn't sent.
    delete params.reasoning;
  } else {
    // Generic OpenAI-compatible providers (OpenAI, xAI, etc.)
    // reasoning: { effort } is the standard format for reasoning-capable models.
    if (!params.reasoning) {
      params.reasoning = { effort };
    }
  }
}

function stripAnthropicReasoningOutputConfig(
  outputConfig: unknown,
): Record<string, any> | undefined {
  if (
    !outputConfig ||
    typeof outputConfig !== "object" ||
    Array.isArray(outputConfig)
  )
    return undefined;
  const next = { ...(outputConfig as Record<string, any>) };
  delete next.effort;
  return Object.keys(next).length > 0 ? next : undefined;
}

export function applyProviderReasoningOffSwitch(
  params: Record<string, any>,
  providerName?: string | null,
  modelName?: string | null,
): void {
  delete params.thinking;
  delete params.thinkingConfig;
  delete params.reasoning;
  delete params.reasoning_effort;

  if (providerName === "anthropic") {
    const nextOutputConfig = stripAnthropicReasoningOutputConfig(
      params.output_config,
    );
    if (nextOutputConfig) params.output_config = nextOutputConfig;
    else delete params.output_config;

    params.thinking = { type: "disabled" };
    return;
  }

  delete params.output_config;

  if (providerName === "bedrock") {
    // Bedrock reasoning models (gpt-oss, Claude, …) default to low reasoning
    // when `reasoning_effort` is omitted, so explicitly send "none" to disable.
    params.reasoning_effort = "none";
    return;
  }

  if (providerName === "deepseek") {
    params.thinking = { type: "disabled" };
    return;
  }

  if (providerName === "zai") {
    if (zaiRequiresThinking(modelName)) {
      // Use the lightest supported effort when the model requires thinking.
      params.thinking = { type: "enabled" };
      params.reasoning_effort = "low";
      return;
    }

    params.thinking = { type: "disabled" };
    return;
  }

  if (providerName === "moonshot") {
    const modelId = modelName || "";
    const isK3 = /^kimi-k3/i.test(modelId);
    const isK27Code = /^kimi-k2\.7-code/i.test(modelId);

    if (isK3 || isK27Code) {
      // K3 and K2.7-code always think; sending a disabled config errors or is
      // ignored. Stripping reasoning params is the best we can do for "off".
      return;
    }

    // K2.6 / K2.5 support an explicit disabled toggle.
    params.thinking = { type: "disabled" };
    return;
  }

  if (providerName === "nanogpt") {
    params.reasoning = { exclude: true };
  }
}

/**
 * One-liner impersonation: skip all preset blocks, include only chat history
 * and the impersonation prompt from preset behaviors. Optionally includes the
 * assistantImpersonation prefill as a trailing assistant message when the
 * preset's prefill checkbox is enabled.
 */
async function onelinerImpersonation(
  messages: Message[],
  character: Character,
  persona: Persona | null,
  chat: Chat,
  connection: ConnectionProfile | null,
  preset: Preset | null,
  promptBehavior: PromptBehavior,
  completionSettings: CompletionSettings,
  samplerOverrides: SamplerOverrides | null,
  ctx: AssemblyContext,
  macroEnv: MacroEnv,
  reasoningSettings?: {
    apiReasoning?: boolean;
    reasoningEffort?: string;
    thinkingDisplay?: string;
  } | null,
  presetOwner?: PresetPromptOwner | null,
  assemblyId?: string,
): Promise<AssemblyResult> {
  const result: LlmMessage[] = [];
  const breakdown: AssemblyBreakdownEntry[] = [];
  const contextAnchorMessageId =
    typeof chat.metadata?.context_history_anchor_message_id === "string"
      ? chat.metadata.context_history_anchor_message_id
      : null;
  const contextAnchorIndex = contextAnchorMessageId
    ? messages.find(
        (message) =>
          message.id === contextAnchorMessageId && message.extra?.hidden !== true,
      )?.index_in_chat
    : undefined;

  const cortexConfig = memoryCortex.getCortexConfig(ctx.userId);
  const historyPlan = memoryCortex.isCortexEnabledForChat(cortexConfig, chat.metadata)
    ? buildCortexHistoryPlan(chat.id, messages, cortexConfig, contextAnchorIndex) : null;
  // Chat history
  let messageCount = 0;
  let impHistYieldCounter = 0;
  for (const msg of messages) {
    if (msg.extra?.hidden === true) continue;
    if ((impHistYieldCounter++ & 15) === 0) {
      await yieldAndCheckAbort(ctx.signal);
    } else if (ctx.signal?.aborted) {
      throw ctx.signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    const role = getMessageRole(msg);
    const replacement = historyPlan?.replacements.get(msg.id);
    if (replacement) {
      result.push(markAsChatHistory({ role, content: replacement.content,
        [CORTEX_HISTORY_SUMMARY_KEY]: true } as LlmMessage, { id: msg.id, index_in_chat: msg.index_in_chat }));
      messageCount++;
      continue;
    }
    if (historyPlan?.replacedMessageIds.has(msg.id)) continue;
    const visibleResolvedContent = await withJsonBlocksProtected(shieldMessageLiterals(msg.content, msg), macroEnv, async (protectedContent) =>
      healFormattingArtifacts((await evaluate(protectedContent, macroEnv, registry)).text),
    );
    const resolvedContent = appendAssociativeRegexContext(visibleResolvedContent, msg);
    result.push(
      markAsChatHistory(
        { role, content: resolvedContent },
        {
          id: msg.id,
          index_in_chat: msg.index_in_chat,
          metadata: msg.extra?.spindle_metadata,
        },
        contextAnchorIndex != null && msg.index_in_chat >= contextAnchorIndex,
      ),
    );
    messageCount++;
  }
  breakdown.push({
    type: "chat_history",
    name: "Chat History",
    messageCount,
  });

  // Impersonation prompt
  const prompt = promptBehavior.impersonationPrompt;
  const userInput =
    typeof ctx.impersonateInput === "string" ? ctx.impersonateInput.trim() : "";
  let resolved = "";
  if (prompt) {
    resolved = await evaluatePresetPromptSource(
      prompt,
      macroEnv,
      "prompt_source:preset_setting",
      presetOwner,
      assemblyId,
    );
  }
  if (userInput) {
    resolved = resolved ? `${resolved}\n\n${userInput}` : userInput;
  }
  if (resolved) {
    const role = completionSettings.continuePrefill === true
      ? "system"
      : "user";
    const msg: LlmMessage = { role, content: resolved };
    if (presetOwner && prompt) markAsOpaqueMacroOutput(msg);
    result.push(msg);
    breakdown.push({
      type: "utility",
      name: "Impersonation Prompt",
      role,
      content: resolved,
    });
  }

  // assistantImpersonation prefill — sent as an actual assistant message only
  // when the preset explicitly opts into native prefilling.
  let assistantPrefill: string | undefined;
  let assistantReasoningPrefill: string | undefined;
  const prefillEnabled = completionSettings.continuePrefill === true;
  const csPrefill =
    completionSettings.assistantImpersonation ||
    completionSettings.assistantPrefill;
  if (prefillEnabled && csPrefill) {
    const resolvedPrefill = await evaluatePresetPromptSource(
      csPrefill,
      macroEnv,
      "prompt_source:preset_setting",
      presetOwner,
      assemblyId,
    );
    if (resolvedPrefill) {
      assistantPrefill = resolvedPrefill;
      const prefillMsg: LlmMessage = { role: "assistant", content: assistantPrefill, partial: true };
      if (presetOwner) markAsOpaqueMacroOutput(prefillMsg);
      result.push(prefillMsg);
      breakdown.push({
        type: "utility",
        name: "Assistant Prefill",
        role: "assistant",
        content: assistantPrefill,
      });
    }
  }

  if (
    prefillEnabled &&
    (connection?.provider === "moonshot" || connection?.provider === "deepseek") &&
    completionSettings.reasoningPrefill
  ) {
    const resolvedReasoningPrefill = await evaluatePresetPromptSource(
      completionSettings.reasoningPrefill,
      macroEnv,
      "prompt_source:preset_setting",
      presetOwner,
      assemblyId,
    );
    if (resolvedReasoningPrefill) {
      assistantReasoningPrefill = resolvedReasoningPrefill;
      const prefillMessage = result.findLast(
        (message) => message.role === "assistant" && message.partial,
      );
      if (prefillMessage) {
        prefillMessage.reasoning_content = assistantReasoningPrefill;
        if (presetOwner) markAsOpaqueMacroOutput(prefillMessage);
      } else {
        const prefillMsg: LlmMessage = {
          role: "assistant",
          content: "",
          partial: true,
          reasoning_content: assistantReasoningPrefill,
        };
        if (presetOwner) markAsOpaqueMacroOutput(prefillMsg);
        result.push(prefillMsg);
      }
      breakdown.push({
        type: "utility",
        name: "Reasoning Prefill",
        role: "assistant",
        content: assistantReasoningPrefill,
      });
    }
  }

  restoreEscapeLiteralBraces(result);
  restoreEscapeLiteralBracesInBreakdown(breakdown);
  if (assistantPrefill !== undefined) {
    assistantPrefill = restoreLiteralBraces(assistantPrefill);
  }
  if (assistantReasoningPrefill !== undefined) {
    assistantReasoningPrefill = restoreLiteralBraces(assistantReasoningPrefill);
  }

  // Build parameters from sampler overrides + reasoning settings
  const parameters = buildParameters(
    samplerOverrides,
    preset,
    reasoningSettings,
    connection?.provider,
    connection?.model,
  );

  // One-liner impersonation bypasses the normal preset-block assembly path,
  // but it must obey the same context budget. Without this, a long chat was
  // sent to the provider in full even though ordinary generation clipped it.
  await yieldAndCheckAbort(ctx.signal);
  const contextClipStats = await clipToContextBudget(
    result,
    connection?.model ?? null,
    parameters.max_context_length as number | null | undefined,
    parameters.max_tokens as number | null | undefined,
    ctx.signal,
  );
  const historyEntry = breakdown.find((entry) => entry.type === "chat_history");
  if (historyEntry) {
    let firstMessageIndex = -1;
    let retainedMessageCount = 0;
    for (let index = 0; index < result.length; index++) {
      if (!isChatHistoryMessage(result[index])) continue;
      if (firstMessageIndex < 0) firstMessageIndex = index;
      retainedMessageCount++;
    }
    historyEntry.firstMessageIndex =
      firstMessageIndex >= 0 ? firstMessageIndex : undefined;
    historyEntry.messageCount = retainedMessageCount;
    if (contextClipStats.enabled && !contextClipStats.budgetInvalid) {
      historyEntry.preCountedTokens = contextClipStats.chatHistoryTokensAfter;
    }
  }

  return {
    messages: result,
    breakdown,
    parameters,
    ...(preset
      ? { resolvedPreset: { id: preset.id, name: preset.name, metadata: preset.metadata } }
      : {}),
    trimIncompleteWords: preset?.prompts?.advancedSettings?.trimIncompleteWords === true,
    assistantPrefill,
    assistantReasoningPrefill,
    contextClipStats,
    macroEnv,
  };
}

/**
 * Legacy assembly: simple message mapping with no preset.
 * Includes character card as system prompt for usable generation.
 */
async function legacyAssembly(
  messages: Message[],
  generationType: GenerationType,
  character?: Character | null,
  persona?: Persona | null,
  chat?: Chat | null,
  connection?: ConnectionProfile | null,
  userId?: string,
  userInput?: string,
  signal?: AbortSignal,
  presetHistory?: PresetHistorySnapshot,
): Promise<AssemblyResult> {
  const llmMessages: LlmMessage[] = [];
  const breakdown: AssemblyBreakdownEntry[] = [];
  const cortexConfig = userId ? memoryCortex.getCortexConfig(userId) : null;
  const anchorIndex = messages.find((m) => m.id === chat?.metadata?.context_history_anchor_message_id && m.extra?.hidden !== true)?.index_in_chat;
  const historyPlan = chat && cortexConfig && memoryCortex.isCortexEnabledForChat(cortexConfig, chat.metadata)
    ? buildCortexHistoryPlan(chat.id, messages, cortexConfig, anchorIndex) : null;

  // Initialize macros for legacy path too
  initMacros();
  let macroEnv: MacroEnv | null = null;
  if (character && chat) {
    const chatObj = chat as Chat;
    const groupNames = userId
      ? resolveGroupCharacterNames(chatObj, (cid) => {
          const char = charactersSvc.getCharacter(userId, cid);
          return char ? getEffectiveCharacterName(char) : undefined;
        })
      : undefined;
    const isGroup = !!chatObj.metadata?.group;
    const legacyMutedIds = userId ? chatsSvc.getGroupMutedIds(chatObj) : [];
    const legacyNotMuted =
      groupNames && legacyMutedIds.length > 0 && userId
        ? resolveGroupCharacterNames(chatObj, (cid) => {
            if (legacyMutedIds.includes(cid)) return undefined;
            const char = charactersSvc.getCharacter(userId, cid);
            return char ? getEffectiveCharacterName(char) : undefined;
          })
        : undefined;
    // Resolve alternate field overrides, group card mode, and group scenario
    // override (legacy path)
    const legacyFocusedChar = resolveCharacterWithAlternateFields(
      character as Character,
      chatObj,
    );
    const legacyEffectiveChar = userId
      ? resolveGroupScenarioOverride(
          buildGroupMergedCharacter(
            legacyFocusedChar,
            chatObj,
            userId,
          ),
          chatObj,
          userId,
        )
      : resolveCharacterWithAlternateFields(character as Character, chatObj);

    macroEnv = buildEnv({
      userId,
      presetHistory,
      character: legacyEffectiveChar,
      focusedCharacter: legacyFocusedChar,
      persona: persona ?? null,
      chat: chatObj,
      messages,
      generationType,
      connection: connection ?? null,
      userInput,
      groupCharacterNames: groupNames,
      groupNotMutedNames: legacyNotMuted,
      targetCharacterName: isGroup
        ? getEffectiveCharacterName(legacyFocusedChar)
        : undefined,
      signal,
    });
    // Populate reasoning macros
    if (userId) {
      const reasoningSetting = await settingsSvc.getSettingAsync(
        userId,
        "reasoningSettings",
      );
      const effectiveReasoning = resolveEffectiveReasoningSettings(
        connection,
        reasoningSetting?.value,
      );
      if (effectiveReasoning) {
        macroEnv.extra.reasoningPrefix = effectiveReasoning.prefix ?? "";
        macroEnv.extra.reasoningSuffix = effectiveReasoning.suffix ?? "";
      }
      // Populate theme info for {{userColorMode}} macro (legacy path)
      const themeSetting = await settingsSvc.getSettingAsync(userId, "theme");
      if (themeSetting?.value) {
        macroEnv.extra.theme = { mode: themeSetting.value.mode ?? "dark" };
      }
      // Populate Lumia / Loom context (legacy path)
      if (chat) populateLumiaLoomContext(macroEnv, userId, chat as Chat);
    }
  }

  const resolveMacros = async (text: string): Promise<string> => {
    if (macroEnv) return (await evaluate(text, macroEnv, registry)).text;
    return text;
  };

  // Build a system prompt from the character card (use effective character for
  // alternate fields, group card mode, and group scenario)
  let legacyChar =
    character && chat
      ? resolveCharacterWithAlternateFields(
          character as Character,
          chat as Chat,
        )
      : character;
  if (legacyChar && chat && userId) {
    legacyChar = buildGroupMergedCharacter(
      legacyChar as Character,
      chat as Chat,
      userId,
    );
    legacyChar = resolveGroupScenarioOverride(
      legacyChar as Character,
      chat as Chat,
      userId,
    );
  }
  const systemParts: string[] = [];
  if (legacyChar?.description) systemParts.push(legacyChar.description);
  if (legacyChar?.personality)
    systemParts.push(`Personality: ${legacyChar.personality}`);
  if (legacyChar?.scenario)
    systemParts.push(`Scenario: ${legacyChar.scenario}`);
  if (persona?.description)
    systemParts.push(`[User persona: ${persona.description}]`);

  if (systemParts.length > 0) {
    const systemContent = await resolveMacros(systemParts.join("\n\n"));
    llmMessages.push({ role: "system", content: systemContent });
    breakdown.push({
      type: "block",
      name: "Character Card (legacy)",
      role: "system",
      content: systemContent,
    });
  }

  // Add dialogue examples if present
  if (character?.mes_example) {
    const examples = character.mes_example.trim();
    if (examples) {
      const resolvedExamples = await resolveMacros(
        `Example dialogue:\n${examples}`,
      );
      llmMessages.push({ role: "system", content: resolvedExamples });
      breakdown.push({
        type: "block",
        name: "Dialogue Examples (legacy)",
        role: "system",
        content: resolvedExamples,
      });
    }
  }

  if (userId && chat) {
    const legacyMemoryResult = await safeCollectChatVectorMemory(
      userId,
      chat.id,
      messages,
      undefined, undefined, undefined, historyPlan?.replacedMessageIds,
    );
    if (legacyMemoryResult.count > 0) {
      const memoryContent = legacyMemoryResult.formatted;
      llmMessages.push({ role: "system", content: memoryContent });
      breakdown.push({
        type: "long_term_memory",
        name: "Long-Term Memory",
        role: "system",
        content: memoryContent,
      });
    }
  }

  // Chat history — evaluate macros in each message
  // Skip messages marked as hidden drafts (extra.hidden === true)
  // Pre-resolve all attachment files in parallel (same pattern as main assembly)
  const legacyGeneratedImageContextPolicy = resolveGeneratedImageContextPolicy(
    userId ? (await settingsSvc.getSettingAsync(userId, "imageGeneration"))?.value : null,
    messages,
  );
  const legacyAttachmentSources = new Map<string, MessageAttachment>();
  for (const m of messages) {
    if (m.extra?.hidden === true) continue;
    if (historyPlan?.replacedMessageIds.has(m.id)) continue;
    const atts = attachmentsForContext(m, legacyGeneratedImageContextPolicy);
    for (const att of atts) {
      if (att.image_id) legacyAttachmentSources.set(attachmentCacheKey(att), att);
    }
  }
  const legacyAttachmentCache = new Map<string, string | null>();
  if (legacyAttachmentSources.size > 0 && userId) {
    const entries = await Promise.all(
      [...legacyAttachmentSources].map(
        async ([key, attachment]) => [key, await resolveAttachmentBase64(userId, attachment)] as const,
      ),
    );
    for (const [key, b64] of entries) legacyAttachmentCache.set(key, b64);
  }

  const legacyFirstChatIdx = llmMessages.length;
  let legacyHistoryCount = 0;
  let legacyHistYieldCounter = 0;
  for (const m of messages) {
    if (m.extra?.hidden === true) continue;
    const replacement = historyPlan?.replacements.get(m.id);
    if (replacement) {
      llmMessages.push(markAsChatHistory({ role: getMessageRole(m), content: replacement.content,
        [CORTEX_HISTORY_SUMMARY_KEY]: true } as LlmMessage, { id: m.id, index_in_chat: m.index_in_chat }));
      legacyHistoryCount++;
      continue;
    }
    if (historyPlan?.replacedMessageIds.has(m.id)) continue;
    if ((legacyHistYieldCounter++ & 15) === 0) {
      await yieldAndCheckAbort(signal);
    } else if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    // Without an env no macro runs, and healing skips valid blocks itself.
    const visibleResolved = macroEnv
      ? await withJsonBlocksProtected(shieldMessageLiterals(m.content, m), macroEnv, async (protectedContent) =>
          healFormattingArtifacts(await resolveMacros(protectedContent)),
        )
      : healFormattingArtifacts(m.content);
    const resolved = appendAssociativeRegexContext(visibleResolved, m);
    const attachments = attachmentsForContext(m, legacyGeneratedImageContextPolicy);
    if (m.extra?.image_gen && resolved.trim().length === 0 && attachments.length === 0) {
      continue;
    }

    if (attachments.length > 0) {
      const parts: import("../llm/types").LlmMessagePart[] = [];
      if (resolved.trim().length > 0) {
        parts.push({ type: "text", text: resolved });
      }
      for (const att of attachments) {
        if (!att.image_id || !userId) continue;
        const b64 = legacyAttachmentCache.get(attachmentCacheKey(att)) ?? null;
        if (!b64) continue;
        if (att.type === "image") {
          parts.push({ type: "image", data: b64, mime_type: att.mime_type });
        } else if (att.type === "audio") {
          parts.push({ type: "audio", data: b64, mime_type: att.mime_type });
        } else if (att.type === "video") {
          parts.push({ type: "video", data: b64, mime_type: att.mime_type });
        }
      }
      llmMessages.push(
        markAsChatHistory(
          {
            role: getMessageRole(m),
            content: parts.length > 0 ? parts : resolved,
            ...getStoredReasoningCarrier(m, connection),
          },
          {
            id: m.id,
            index_in_chat: m.index_in_chat,
            metadata: m.extra?.spindle_metadata,
          },
        ),
      );
    } else {
      llmMessages.push(
        markAsChatHistory(
          {
            role: getMessageRole(m),
            content: resolved,
            ...getStoredReasoningCarrier(m, connection),
          },
          {
            id: m.id,
            index_in_chat: m.index_in_chat,
            metadata: m.extra?.spindle_metadata,
          },
        ),
      );
    }
    legacyHistoryCount++;
  }
  breakdown.push({
    type: "chat_history",
    name: "Chat History (legacy)",
    messageCount: legacyHistoryCount,
  });

  // Merge consecutive user messages (queued messages) into single LLM turns
  legacyHistoryCount = mergeConsecutiveUserMessages(
    llmMessages,
    legacyFirstChatIdx,
    legacyHistoryCount,
  );

  // Strip reasoning from older chat history messages based on keepInHistory
  let reasoningVal: ReasoningParameterSettings | null = null;
  if (userId) {
    const reasoningSetting = await settingsSvc.getSettingAsync(
      userId,
      "reasoningSettings",
    );
    const effectiveReasoning = resolveEffectiveReasoningSettings(
      connection,
      reasoningSetting?.value,
    );
    if (effectiveReasoning) {
      stripReasoningFromChatHistory(
        llmMessages,
        legacyFirstChatIdx,
        legacyHistoryCount,
        effectiveReasoning,
      );
      reasoningVal = effectiveReasoning;
    }

    // Apply context filters (details blocks, loom tags, HTML tags)
    const contextFiltersSetting = await settingsSvc.getSettingAsync(
      userId,
      "contextFilters",
    );
    if (contextFiltersSetting?.value) {
      applyContextFilters(
        llmMessages,
        legacyFirstChatIdx,
        legacyHistoryCount,
        contextFiltersSetting.value as ContextFilters,
      );
    }
  }

  // This path has no post-regex macro pass, so the {{#escape}} restoration that
  // pass performs for the preset path happens here instead.
  restoreEscapeLiteralBraces(llmMessages);
  restoreEscapeLiteralBracesInBreakdown(breakdown);

  // Drop empty text parts or empty messages to avoid proxy/provider errors
  stripEmptyTextParts(llmMessages);

  // Build parameters with reasoning settings so API-level reasoning is injected
  const parameters = buildParameters(
    null,
    null,
    reasoningVal,
    connection?.provider,
    connection?.model,
  );

  return {
    messages: llmMessages,
    breakdown,
    parameters,
    macroEnv: macroEnv ?? undefined,
    macroEnvSeed: macroEnv ? cloneEnv(macroEnv) : undefined,
  };
}
