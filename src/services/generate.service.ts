import { uuidv4 } from "../utils/uuid";
import { processResponseText, type PreparedResponseContext } from "./generation/response-processing";
import { readVariableValues } from "../utils/variable-checkpoint";
import { getActiveFrontendSession } from "../spindle/frontend-session";
import { describeGenerationStop } from "../llm/generation-stop";
import { omitDisabledPenalties } from "../llm/generation-parameters";
import { INLINE_TOOL_ROUND_LIMIT_SETTING, isAccountInlineToolRoundLimit } from "../shared/inline-tool-rounds";
import type { LlmProvider } from "../llm/provider";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import * as connectionsSvc from "./connections.service";
import * as chatsSvc from "./chats.service";
import * as presetsSvc from "./presets.service";
import * as presetProfilesSvc from "./preset-profiles.service";
import * as settingsSvc from "./settings.service";
import * as personasSvc from "./personas.service";
import { readGenerationVariableSeed } from "../db/swipe-variable-state";
import {
  assemblePrompt,
  collapseToSingleUserMessage,
  collectVectorActivatedWorldInfo,
  mergeActivatedWorldInfoEntries,
  isChatHistoryMessage,
  resolveContinuePostfix,
  type VectorActivatedEntry,
} from "./prompt-assembly.service";
import * as charactersSvc from "./characters.service";
import { getEffectiveCharacterName } from "../types/character";
import { isNoPresetChatMetadata, isTemporaryChatMetadata } from "../types/chat";
import {
  getTextContent,
  type LlmMessage,
  type GenerationParameters,
  type GenerationRequest,
  type GenerationResponse,
  type GenerationUsage,
  type StreamChunk,
  type GenerationType,
  type ImpersonateMode,
  type AssemblyBreakdownEntry,
  type ActivatedWorldInfoEntry,
  type ToolDefinition,
  type ToolCallResult,
  type LlmThinkingBlock,
  EditAndSendContextError,
  EDIT_AND_SEND_CONTEXT_ERROR_NAME,
  type EditAndSendContext,
} from "../llm/types";
import { trimIncompleteTrailingWord } from "../utils/trim-incomplete-word";
import { readMessageRevision } from "../utils/message-revision";
import {
  buildInlineToolContinuation,
  type InlineCouncilToolResult,
} from "./inline-tool-continuation";
import {
  applyInlineWebSearchContextSlots,
  formatInlineWebSearchContext,
  INLINE_WEB_SEARCH_MAX_QUERY_CHARS,
  INLINE_WEB_SEARCH_MAX_RESULTS,
  INLINE_WEB_SEARCH_TOOL,
  INLINE_WEB_SEARCH_TOOL_NAME,
  prepareInlineWebSearchMessagesForProvider,
} from "./inline-web-search";
import { getWebSearchSettings } from "./web-search-settings.service";
import type { Message } from "../types/message";
import { readPresetHistoryEntry, type PresetHistoryTarget } from "../types/preset-history";
import type { ConnectionProfile } from "../types/connection-profile";
import {
  interceptorPipeline,
  type InterceptorBreakdownEntry,
} from "../spindle/interceptor-pipeline";
import { contextHandlerChain } from "../spindle/context-handler";
import {
  executeCouncil,
  appendCouncilDeliberationHistory,
  collectWorldInfoForCouncil,
  formatDeliberation,
  selectCouncilContextMessages,
  type CouncilEnrichment,
  type CouncilExecutionResultWithHistory,
} from "./council/council-execution.service";
import {
  activateWorldInfo,
  type WorldInfoSettings,
} from "./world-info-activation.service";
import { getEmbeddingConfig } from "./embeddings.service";
import type {
  CachedCouncilResult,
  CouncilMember,
} from "lumiverse-spindle-types";
import {
  getCouncilSettings,
  getAvailableTools,
} from "./council/council-settings.service";
import * as councilProfilesSvc from "./council/council-profiles.service";
import * as tokenizerSvc from "./tokenizer.service";
import * as breakdownSvc from "./breakdown.service";
import * as regexScriptsSvc from "./regex-scripts.service";
import { makePromptActivationSource } from "./prompt-activation.service";
import { readPromptActivation } from "../utils/regex-prompt-activation";
import * as pool from "./generation-pool.service";
import * as summarizePool from "./summarize-pool.service";
import {
  getSummarizationPromptDefaults,
  buildSummarizationPrompt,
  selectSummarizationMessages,
} from "./summarization-prompts.service";
import {
  detectExpression,
  detectMultiCharacterExpressions,
  getExpressionDetectionSettings,
  resolveDetectedExpressionLabel,
  type ExpressionDetectionSettings,
} from "./expression-detection.service";
import {
  selectDecisionExpressions,
  selectVisibleDecisionCharacters,
  type ExpressionDecisionTarget,
} from "./expression-decisions.service";
import { getGalleryCaptions } from "./character-gallery.service";
import {
  hasExpressions,
  getExpressionConfig,
  getExpressionGroups,
} from "./expressions.service";
import { getSidecarSettings } from "./sidecar-settings.service";
import { abortChatBackground, getChatBackgroundSignal, trackChatBackgroundTask } from "./chat-background.service";
import {
  createCooperativeYielder,
  yieldToEventLoop,
} from "../llm/stream-utils";
import { getMcpClientManager } from "./mcp-client-manager";
import { getMcpInlineTools, parseMcpToolName } from "./council/mcp-tools";
import { toProviderToolName } from "../llm/tool-name";
import {
  buildCouncilMemberContext,
  getCouncilToolExecution,
  getExtensionToolRegistration,
  invokeExtensionCouncilTool,
  isCouncilToolInlineCallable,
  type RuntimeCouncilToolDefinition,
  getCouncilToolArgsSchema,
  normalizeToolJsonSchema,
} from "./council/tool-runtime";
import { toolRegistry } from "../spindle/tool-registry";
import { executeHostCouncilTool } from "./council/host-tools";
import { applyPromptCaching } from "./caching";
import type { GenerationCallOptions, ProviderRequestObserver, RequestOrigin } from "../llm/request-observer";
import { createRequestObserver } from "./request-history.service";
import {
  applyPersonaAddonStates,
  getChatPersonaAddonStates,
} from "./persona-addon-states";
import * as packsSvc from "./packs.service";
import {
  GuidedReasoningStreamParser,
  extractDelimitedReasoning,
  resolveReasoningDelimiters,
} from "../utils/reasoning-strip";
import {
  persistMacroVariableStateAsync,
  reconcileChatMessageMacros,
  resolveMessageMacroContent,
} from "./chat-macro-render.service";
import { shieldMessageLiterals, withMessageLiteralExtra } from "../macros/message-literals";
import { cloneEnv } from "../macros";
import {
  assemblePromptInWorker,
  canUsePromptAssemblyWorker,
} from "./prompt-assembly-worker-client";
import { isPromptRegexChatOwned } from "../spindle/prompt-regex-ownership";
import { isRunning as isExtensionRunning } from "../spindle/lifecycle";
import { clampErrorMessage, describeProviderError, ProviderRequestError } from "../utils/provider-errors";
import {
  resolveChatGenerationConnection,
  resolveConnection,
  resolveProviderAndKey,
} from "./generation/connection-resolution";
import { injectConnectionMetadataFlags } from "./generation/connection-metadata";
import {
  clearActiveChatGeneration,
  clearActiveChatGenerationById,
  GenerationIdleTimeoutError,
  getActiveChatGeneration,
  getActiveGeneration,
  registerActiveGeneration,
  removeActiveGeneration,
  setActiveChatGeneration,
  setActiveGenerationWaitingForInference,
  touchActiveGeneration,
} from "./generation/active-generation-registry";
import {
  clearCouncilRetry,
  waitForCouncilRetryDecision,
} from "./generation/council-retry";
import {
  withInferenceLease,
  withInferenceLeaseStream,
  withLeaseAbort,
} from "./inference-scheduler";
import {
  applyDelimitedReasoningParsing,
  applyEffectiveReasoningSettings,
  buildDryRunDisplayMessages,
  closeUnterminatedReasoningTags,
  extractReasoningDetailsText,
  extractThinkingBlockText,
  resolveDryRunMessageReasoning,
  type DryRunDisplayMessage,
} from "./generation/reasoning";
import {
  rawGenerate,
  type RawGenerateInput,
} from "./generation/direct-generation";
import {
  calculateGenerationTimingMetrics,
  resolveGenerationTokenCounts,
} from "./generation/metrics";

export {
  getActiveChatGeneration,
  getActiveGenerationCount,
  stopAllGenerations,
  stopChatGenerations,
  stopGeneration,
  stopGenerationSweep,
  stopUserGenerations,
  sweepInactiveGenerations,
} from "./generation/active-generation-registry";
export { resolveCouncilRetry } from "./generation/council-retry";
export type { DryRunDisplayMessage } from "./generation/reasoning";
export {
  quietGenerate,
  quietGenerateStream,
  rawGenerate,
  rawGenerateStream,
} from "./generation/direct-generation";
export type {
  QuietGenerateInput,
  RawGenerateInput,
} from "./generation/direct-generation";

interface GenerateInput {
  frontendSessionId?: string;
  userId: string;
  chat_id: string;
  connection_id?: string;
  persona_id?: string;
  persona_addon_states?: Record<string, boolean>;
  preset_id?: string;
  force_preset_id?: boolean;
  include_request_messages?: boolean;
  message_id?: string;
  messages?: LlmMessage[];
  parameters?: GenerationParameters;
  generation_type?: GenerationType;
  /** Append a swipe without selecting it. Only valid for swipe/regenerate. */
  background_swipe?: boolean;
  impersonate_mode?: ImpersonateMode;
  /** For impersonate: free-form text from the user's input box, appended to the impersonation prompt. */
  impersonate_input?: string;
  /** Exact input-bar draft snapshot captured when this generation started. */
  user_input?: string;
  /** For impersonate: stream tokens to the frontend but do NOT create a message. The user edits and sends manually. */
  impersonate_draft?: boolean;
  target_character_id?: string;
  regen_feedback?: string;
  regen_feedback_position?: "system" | "user";
  regen_feedback_format?: string;
  retain_council?: boolean;
  /** Dry-run only: reassemble as if this message were absent from history
   *  (used to reconstruct the prompt that produced an existing assistant turn). */
  exclude_message_id?: string;
  /** Optional abort signal — when fired, cancels an in-flight dry run. */
  signal?: AbortSignal;
  /** Deterministic id for edit-and-send replay; when set, skip minting a new UUID. */
  generationId?: string;
}

/**
 * The `editAndSendAlwaysUseActiveConnection` Productivity setting, used on the
 * LEGACY dispatch path — i.e. for outbox rows that recorded no
 * `connection_id`, either because they were committed before
 * `migrations/111_generation_outbox_connection_id.sql` or because resolution
 * came up empty at commit time. Rows that DID record one never reach this read:
 * the recorded value already baked the opt-in's answer in at commit time.
 *
 * The predicate itself now lives in `settings.service`, which owns it for BOTH
 * ends of the flow — `chats.service.editAndSend` (via
 * `connections.service.resolveEditAndSendConnectionId`) at commit time and this
 * module at dispatch time. The rejected alternative was keeping a second copy
 * here: two independent strict-read implementations for one setting is exactly
 * how the commit-time and dispatch-time answers would drift, which is the class
 * of bug this whole change exists to remove. This local alias is retained only
 * so the `__test__` seam below keeps its existing name and existing callers
 * (`connections.service.acting-connection.test.ts`,
 * `edit-and-send-active-connection-optin.property.test.ts`).
 */
const readEditAndSendAlwaysUseActiveConnection = (userId: string): boolean =>
  settingsSvc.readEditAndSendAlwaysUseActiveConnection(userId);

/** Lifecycle context passed from startGeneration → runGeneration */
interface GenerationLifecycle {
  variableStateId?: string;
  variableMessageId?: string;
  variableStateSeed?: import("../utils/variable-checkpoint").VariableStateSeed;
  deferredChatVariables?: Record<string, string>;
  frontendSessionId?: string;
  onProviderRequest?: ProviderRequestObserver;
  /** User-authored messages that immediately preceded this generation. */
  sourceUserMessageIds?: string[];
  /** For regenerate: update swipe on this message instead of creating new */
  targetMessageId?: string;
  /** For regenerate: index of the blank swipe to fill with generated content */
  targetSwipeIdx?: number;
  backgroundSwipe?: boolean;
  /** Index of the swipe being streamed into, surfaced to clients (GENERATION_STARTED /
   *  IN_PROGRESS / status) so they can gate the streaming buffer to that swipe and
   *  let the user navigate other swipes mid-generation. Set for all generation types
   *  (regenerate = blank swipe, normal = 0, continue = current swipe). */
  streamingSwipeId?: number;
  /** For sidecar council: pre-created empty message to fill with generated content */
  stagedMessageId?: string;
  /** For continue: append to this message's content */
  continueMessageId?: string;
  /** For continue: original content to prepend to generated text */
  continueOriginalContent?: string;
  /** For continue: separator between original content and generated text */
  continuePostfix?: string;
  /** Resolved character name for saved messages */
  characterName: string;
  /** Assembly breakdown for WS event */
  breakdown?: AssemblyBreakdownEntry[];
  /** Generation type used for this run */
  generationType: GenerationType;
  /** Active persona display name (for impersonate saves) */
  personaName?: string;
  /** Active persona id (for impersonate message metadata) */
  personaId?: string;
  /** For impersonate draft: stream tokens but do not create a message */
  impersonateDraft?: boolean;
  /** Target character id (for group chat message attribution) */
  targetCharacterId?: string;
  /** Chat history messages snapshot (used for accurate tokenization in breakdown) */
  chatHistoryMessages?: LlmMessage[];
  /** Full assembled outbound message list for prompt breakdown inspection. */
  messages?: LlmMessage[];
  /** Resolved connection display name, used to enrich a provider 401/403 that
   *  came back from a connection which sent no stored credential. */
  connectionName?: string;
  /** Model + provider + preset info for breakdown storage */
  model?: string;
  providerName?: string;
  presetName?: string;
  /** Resolved preset id */
  presetId?: string;
  /** Trim the final word after a directly word-terminated streamed response. */
  trimIncompleteWords?: boolean;
  /** Max context from connection parameters (for breakdown display) */
  maxContext?: number;
  /** Council named results (for expression detection and other post-generation hooks) */
  councilNamedResults?: Record<string, string>;
  /** Context-budget clipping stats (for GENERATION_IN_PROGRESS payload + breakdown). */
  contextClipStats?: import("../llm/types").ContextClipStats;
}

function collectTrailingUserMessageIds(userId: string, chatId: string): string[] {
  return chatsSvc.getTrailingVisibleUserMessageIds(userId, chatId);
}

function omitChatHistoryBreakdownEntries<
  T extends { type: string },
>(entries: T[]): T[] {
  return entries.filter((entry) => entry.type !== "chat_history");
}

function sumChatHistoryBreakdownTokens(
  entries: Array<{ type: string; tokens: number }>,
): number {
  return entries.reduce(
    (sum, entry) => sum + (entry.type === "chat_history" ? entry.tokens : 0),
    0,
  );
}

function omitChatHistoryTokenBreakdown(
  tokenCount: DryRunResult["tokenCount"],
): DryRunResult["tokenCount"] {
  if (!tokenCount) return tokenCount;
  return {
    ...tokenCount,
    breakdown: omitChatHistoryBreakdownEntries(tokenCount.breakdown),
  };
}

export const __test__ = {
  buildDryRunDisplayMessages,
  extractReasoningDetailsText,
  extractThinkingBlockText,
  fireExpressionDetection,
  injectConnectionMetadataFlags,
  omitChatHistoryBreakdownEntries,
  omitChatHistoryTokenBreakdown,
  readEditAndSendAlwaysUseActiveConnection,
  resolveChatGenerationConnection,
  resolveDryRunMessageReasoning,
  resolveProviderAndKey,
  sumChatHistoryBreakdownTokens,
};

/** Input for the /summarize endpoint — backend fetches messages and builds the prompt. */
export interface SummarizeGenerateInput {
  /** Chat ID to summarize. */
  chat_id: string;
  /** Number of recent messages to include in the prompt. */
  message_context: number;
  /** Number of newest messages to exclude from the prompt. */
  message_lag?: number;
  /** Previously stored summary text (may be empty). */
  existingSummary?: string;
  /** Active persona / user name. */
  userName: string;
  /** Active character name. */
  characterName: string;
  /** Optional custom system prompt template (falls back to backend default). */
  systemPromptOverride?: string | null;
  /** Optional custom user prompt template (falls back to backend default). */
  userPromptOverride?: string | null;
  /** Connection profile ID for the LLM call. */
  connection_id?: string;
  /** Optional abort signal. */
  signal?: AbortSignal;
}

export interface DryRunResult {
  request_messages?: LlmMessage[];
  variable_state?: import("../types/preset-context").MacroVariableSnapshot;
  messages: DryRunDisplayMessage[];
  breakdown: AssemblyBreakdownEntry[];
  parameters: Record<string, any>;
  assistantPrefill?: string;
  model: string;
  provider: string;
  tokenCount?: {
    total_tokens: number;
    breakdown: {
      name: string;
      type: string;
      tokens: number;
      role?: string;
      extensionId?: string;
      extensionName?: string;
    }[];
    tokenizer_id: string | null;
    tokenizer_name: string | null;
  };
  chatHistoryTokens?: number;
  worldInfoStats?: {
    totalCandidates: number;
    activatedBeforeBudget: number;
    activatedAfterBudget: number;
    evictedByBudget: number;
    evictedByMinPriority: number;
    estimatedTokens: number;
    recursionPassesUsed: number;
    keywordActivated: number;
    vectorActivated: number;
    totalActivated: number;
    queryPreview: string;
    vectorRetrieval?: {
      eligibleCount: number;
      hitsBeforeThreshold: number;
      hitsAfterThreshold: number;
      thresholdRejected: number;
      hitsAfterRerankCutoff: number;
      rerankRejected: number;
      topK: number;
      blockerMessages: string[];
      timingsMs?: {
        queryBuild: number;
        queryEmbed: number;
        search: number;
        ranking: number;
        merge: number;
        total: number;
      };
    };
  };
  memoryStats?: import("../llm/types").MemoryStats;
  databankStats?: import("../llm/types").DatabankStats;
  contextClipStats?: import("../llm/types").ContextClipStats;
}

export interface BatchGenerateInput {
  requests: RawGenerateInput[];
  concurrent?: boolean;
  /**
   * Optional abort signal — when fired, every still-pending sub-request is
   * cancelled. Already-completed sub-requests keep their results in the
   * returned array; cancelled ones surface as `{ success: false, error: "AbortError" }`.
   */
  signal?: AbortSignal;
}

export interface BatchResultItem {
  index: number;
  success: boolean;
  content?: string;
  finish_reason?: string;
  stop_details?: GenerationResponse["stop_details"];
  stop_sequence?: string | null;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  error?: string;
}

/** Context passed through the Spindle handler chain and interceptor pipeline. */
interface SpindleContext {
  chatId: string;
  connectionId?: string;
  personaId?: string;
  generationType: string;
  dryRun?: boolean;
  isDryRun?: boolean;
  userId?: string;
  cancelGeneration?: boolean;
  activatedWorldInfo?: ActivatedWorldInfoEntry[];
  __spindleWorldInfoCaptures?: Record<string, ActivatedWorldInfoEntry[]>;
  /** The name interceptors know `dryRun` by, in their context and in `match`. */
  isDryRun?: boolean;
  presetId?: string | null;
  __spindlePresetMetadata?: Record<string, unknown>;
  [key: string]: unknown;
}

class GenerationCancelledByExtensionError extends Error {
  constructor() {
    super("Generation cancelled by extension context handler");
    this.name = "GenerationCancelledByExtension";
  }
}

/** Result of assembling + post-processing the prompt pipeline. */
interface PromptPipelineResult {
  variableStateSeed?: import("../utils/variable-checkpoint").VariableStateSeed;
  messages: LlmMessage[];
  parameters: GenerationParameters;
  /** Preset selected by profile/request resolution for this generation. */
  resolvedPreset?: { id: string; name: string };
  breakdown?: AssemblyBreakdownEntry[];
  /** Snapshot of chat history messages taken before interceptors/post-processing,
   *  used as the shared tokenization source for both dry-run and generation breakdowns. */
  chatHistoryMessages?: LlmMessage[];
  /** The resolved assistant prefill text. When set, the generate service prepends
   *  this to the LLM response since the model continues after the prefill. */
  assistantPrefill?: string;
  /** The resolved Kimi reasoning prefix, surfaced before streamed reasoning. */
  assistantReasoningPrefill?: string;
  activatedWorldInfo?: ActivatedWorldInfoEntry[];
  worldInfoStats?: DryRunResult["worldInfoStats"];
  memoryStats?: import("../llm/types").MemoryStats;
  databankStats?: import("../llm/types").DatabankStats;
  contextClipStats?: import("../llm/types").ContextClipStats;
  deferredWiState?: { chatId: string; partial: Record<string, any> };
  spindleContext: SpindleContext;
  /** True if the {{lumiaCouncilDeliberation}} macro was resolved during assembly. */
  deliberationHandledByMacro?: boolean;
  /** The macro environment built during assembly — used for regex script macro substitution. */
  macroEnv?: import("../macros/types").MacroEnv;
  /** Snapshot of the macro environment before chat-history evaluation mutates it. */
  macroEnvSeed?: import("../macros/types").MacroEnv;
  /** Resolved per-preset setting for streamed response finalization. */
  trimIncompleteWords?: boolean;
}

function appendInterceptorBreakdownEntries(
  breakdown: AssemblyBreakdownEntry[] | undefined,
  interceptorBreakdown: InterceptorBreakdownEntry[] | undefined,
): AssemblyBreakdownEntry[] | undefined {
  if (!breakdown || !interceptorBreakdown || interceptorBreakdown.length === 0)
    return breakdown;
  const injected = interceptorBreakdown
    .slice()
    .sort((a, b) => a.messageIndex - b.messageIndex)
    .map((entry) => ({
      type: "extension" as const,
      name: entry.name,
      role: entry.role,
      content: entry.content,
      extensionId: entry.extensionId,
      extensionName: entry.extensionName,
    }));
  return [...breakdown, ...injected];
}

/**
 * Safely extract a human-readable message from a thrown value.
 * Bun's fetch/stream internals on Windows can reject with `null` when an
 * abort signal fires mid-stream, so `err.message` would throw a TypeError
 * and crash the server. Handles null, undefined, strings, and non-Error
 * objects gracefully.
 */
function errorMessage(err: unknown): string {
  const described = describeProviderError(err, "");
  if (described) return clampErrorMessage(described);
  if (err == null) return "Unknown error";
  if (typeof err === "string") return clampErrorMessage(err);
  if (
    typeof err === "object" &&
    "message" in err &&
    typeof (err as any).message === "string"
  ) {
    return clampErrorMessage((err as any).message);
  }
  try {
    return clampErrorMessage(String(err));
  } catch {
    return "Unknown error";
  }
}

/**
 * Preserve a stable, machine-readable code alongside the human-facing error.
 * Provider failures normally expose their upstream code; local/setup failures
 * use a generic code so every terminal error notification has one.
 */
function generationErrorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) {
      return clampErrorMessage(code.trim()).slice(0, 120);
    }
    if (typeof code === "number" && Number.isFinite(code)) return String(code);
  }
  if (err instanceof ProviderRequestError && err.status) {
    return `http_${err.status}`;
  }
  return "generation_failed";
}

function generationFailurePayload(
  err: unknown,
  message: string,
  connectionName?: string,
): {
  error: string;
  errorCode: string;
  errorMessage: string;
  connectionName?: string;
} {
  const name = connectionName?.trim();
  return {
    error: message,
    errorCode: generationErrorCode(err),
    errorMessage: message,
    ...(name ? { connectionName: name } : {}),
  };
}

/**
 * The residual keyless case the credential preflight deliberately leaves
 * permissive: a connection with `has_api_key = 0` on a provider that does not
 * declare a key as required sends no `Authorization` header at all (see
 * `OpenAICompatibleProvider.headers`). Legitimate for a local endpoint —
 * misconfiguration for a gateway that wants a key, and indistinguishable up
 * front. When such a call comes back 401/403, name the connection and say that
 * no stored key was sent, so the user gets a remedy instead of the raw provider
 * status line alone. `describeProviderError` has no connection context and is
 * left untouched.
 */
function enrichUnauthenticatedConnectionError(
  message: string,
  err: unknown,
  opts: { apiKey: string; connectionName?: string },
): string {
  if (opts.apiKey) return message;
  if (!(err instanceof ProviderRequestError)) return message;
  if (err.status !== 401 && err.status !== 403) return message;
  const connectionName = opts.connectionName?.trim();
  if (!connectionName) return message;
  return clampErrorMessage(
    `${message} No stored API key was sent for connection "${connectionName}" — add one via the connection settings, or switch this chat to a connection that has one.`,
  );
}

async function executeInlineCouncilToolCalls(
  userId: string,
  toolCalls: ToolCallResult[],
  timeoutMs: number,
  toolsByName: Map<string, RuntimeCouncilToolDefinition>,
  membersByToolName: Map<string, CouncilMember> | undefined,
  contextMessages: LlmMessage[],
  allowDirectWebSearch = false,
): Promise<InlineCouncilToolResult[]> {
  const results: InlineCouncilToolResult[] = [];
  let directWebSearchExecuted = false;

  for (const toolCall of toolCalls) {
    // Resolve the exact advertised alias; sanitization is not reversible.
    const tool = toolsByName.get(toolCall.name);
    if (!tool) continue;
    const member = membersByToolName?.get(toolCall.name);
    const resolvedQualifiedName = tool.name;
    const isCouncilQualifiedCall = !!member;
    const isDirectWebSearch =
      !isCouncilQualifiedCall &&
      toolCall.name === INLINE_WEB_SEARCH_TOOL_NAME &&
      resolvedQualifiedName === INLINE_WEB_SEARCH_TOOL_NAME;
    if (isDirectWebSearch && (!allowDirectWebSearch || directWebSearchExecuted)) {
      results.push({
        callId: toolCall.call_id,
        qualifiedName: resolvedQualifiedName,
        toolName: tool.name,
        toolDisplayName: tool.displayName,
        result: "Web search can be called only once per generation.",
        isError: true,
        isInlineWebSearch: true,
      });
      continue;
    }

    const directQuery = isDirectWebSearch && typeof toolCall.args?.query === "string"
      ? toolCall.args.query.trim().slice(0, INLINE_WEB_SEARCH_MAX_QUERY_CHARS)
      : undefined;
    if (isDirectWebSearch && (!directQuery || directQuery.length < 2)) {
      results.push({
        callId: toolCall.call_id,
        qualifiedName: resolvedQualifiedName,
        toolName: tool.name,
        toolDisplayName: tool.displayName,
        result: "Web search requires a query of at least two characters.",
        isError: true,
        isInlineWebSearch: true,
      });
      directWebSearchExecuted = true;
      continue;
    }

    const execution = getCouncilToolExecution(userId, tool);
    if (execution === "llm") continue;

    let result = "";

    if (execution === "mcp") {
      const mcpMatch = parseMcpToolName(userId, resolvedQualifiedName!);
      if (!mcpMatch) continue;

      result = await getMcpClientManager().callTool(
        userId,
        mcpMatch.serverId,
        mcpMatch.toolName,
        toolCall.args ?? {},
        timeoutMs,
      );
    } else if (execution === "extension") {
      // The dispatch map retains the original qualified registration name.
      // Provider aliases are not reversible (prefixes and __ may be added).
      const extToolReg = getExtensionToolRegistration(tool.name);
      if (!extToolReg) continue;

      let memberContext: import("lumiverse-spindle-types").CouncilMemberContext | undefined;
      if (member) {
        let lumiaItem: ReturnType<typeof packsSvc.getLumiaItem> = null;
        try {
          lumiaItem = packsSvc.getLumiaItem(userId, member.itemId);
        } catch {
          // Pack/item may have been removed mid-generation.
        }
        memberContext = buildCouncilMemberContext(member, lumiaItem);
      }

      const contextSummary = contextMessages
        .map((m) => {
          const prefix = m.role === "system" ? "" : `${m.role}: `;
          // getTextContent handles both string and multipart (tool_use/
          // tool_result) message content so structured interleaved-thinking
          // continuations still render a readable context for extension tools.
          return `${prefix}${getTextContent(m)}`;
        })
        .join("\n\n");

      result = await invokeExtensionCouncilTool(
        extToolReg.extension_id,
        extToolReg.name,
        {
          ...(toolCall.args ?? {}),
          context: contextSummary,
          __deadlineMs: Date.now() + timeoutMs,
        },
        timeoutMs,
        userId,
        memberContext,
        contextMessages,
      );
    } else if (execution === "host") {
      if (isCouncilQualifiedCall && !member) continue;
      let lumiaItem: ReturnType<typeof packsSvc.getLumiaItem> = null;
      if (member) {
        try {
          lumiaItem = packsSvc.getLumiaItem(userId, member.itemId);
        } catch {
          // Pack/item may have been removed mid-generation.
        }
      }

      try {
        const requestedCount = typeof toolCall.args?.result_count === "number"
          ? toolCall.args.result_count
          : Number(toolCall.args?.result_count);
        const args = isDirectWebSearch
          ? {
            ...(toolCall.args ?? {}),
            query: directQuery,
            result_count: Number.isFinite(requestedCount)
              ? Math.max(1, Math.min(INLINE_WEB_SEARCH_MAX_RESULTS, Math.round(requestedCount)))
              : INLINE_WEB_SEARCH_MAX_RESULTS,
          }
          : toolCall.args ?? {};
        result = await executeHostCouncilTool({
          userId,
          tool,
          args,
          member,
          memberContext: member ? buildCouncilMemberContext(member, lumiaItem) : undefined,
          contextMessages,
          timeoutMs,
        });
      } catch (err) {
        if (!isDirectWebSearch) throw err;
        results.push({
          callId: toolCall.call_id,
          qualifiedName: resolvedQualifiedName,
          toolName: tool.name,
          toolDisplayName: tool.displayName,
          result: `Web search failed: ${errorMessage(err)}`,
          isError: true,
          isInlineWebSearch: true,
        });
        directWebSearchExecuted = true;
        continue;
      }
    }

    results.push({
      callId: toolCall.call_id,
      qualifiedName: resolvedQualifiedName!,
      toolName: tool.name,
      toolDisplayName: tool.displayName,
      memberName: member?.itemName,
      // Keep the immediate result compact. The full, untrusted source text is
      // attached exactly once in the continuation using the provider-safe form.
      result: isDirectWebSearch
        ? "Web search completed. Retrieved reference context is available in the following system message."
        : result,
      ...(isDirectWebSearch ? {
        inlineWebSearchContext: result,
        isInlineWebSearch: true,
      } : {}),
    });
    if (isDirectWebSearch) directWebSearchExecuted = true;
  }

  return results;
}

/**
 * Race a promise against an AbortSignal. If the signal fires before the
 * promise settles, rejects with the signal's reason (or a standard AbortError).
 * Used to tear down long-running pipelines (prompt assembly, etc.) whose inner
 * awaits may not all be signal-aware — the race guarantees the caller unwinds
 * immediately on abort instead of stalling behind a blocking op.
 */
function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

const DEFAULT_INLINE_TOOL_ROUND_LIMIT = (() => {
  const rounds = Math.floor(Number(process.env.LUMIVERSE_INLINE_TOOL_MAX_ROUNDS));
  return Number.isSafeInteger(rounds) && rounds >= 1 ? rounds : 3;
})();

function resolveActivePresetId(userId: string): string | undefined {
  const activePresetSetting = settingsSvc.getSetting(
    userId,
    "activeLoomPresetId",
  );
  return typeof activePresetSetting?.value === "string"
    ? activePresetSetting.value
    : undefined;
}

type CouncilResultCache = CachedCouncilResult & {
  fingerprint?: string;
  historicalDeliberationBlock?: string;
  /** Set when the council was active but no member survived their dice roll, so
   *  the run produced no results. Retained so a regen/swipe with retain enabled
   *  reuses the "stayed silent" outcome instead of re-rolling. */
  emptyRoll?: boolean;
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }

  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`)
    .join(",")}}`;
}

function excludesLatestUserMessage(toolsSettings: unknown): boolean {
  return (toolsSettings as { excludeLatestUserMessage?: boolean })
    .excludeLatestUserMessage === true;
}

// Hash the council's view of the chat — the (id, content) pairs of the last
// `contextWindow` messages, the same slice council members consume in
// buildContextMessages. Mixed into the cache fingerprint so that editing or
// deleting any in-window message invalidates a stale deliberation block.
function hashCouncilContextMessages(
  messages: Message[],
  contextWindow: number,
  excludeLatestUserMessage: boolean,
): string {
  const window = selectCouncilContextMessages(
    messages,
    contextWindow,
    excludeLatestUserMessage,
  );
  const hasher = new Bun.CryptoHasher("sha256");
  for (const m of window) {
    hasher.update(m.id);
    hasher.update("\0");
    hasher.update(m.content);
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

function buildCouncilCacheFingerprint(
  councilSettings: import("lumiverse-spindle-types").CouncilSettings,
  sidecarSettings: import("lumiverse-spindle-types").SidecarConfig,
  contextHash: string,
): string {
  return stableJson({
    version: 2,
    members: councilSettings.members.map((member) => ({
      id: member.id,
      itemId: member.itemId,
      role: member.role,
      chance: member.chance,
      tools: member.tools,
      toolHistoryRetention: (member as any).toolHistoryRetention ?? {},
    })),
    toolsSettings: {
      mode: councilSettings.toolsSettings.mode,
      timeoutMs: councilSettings.toolsSettings.timeoutMs,
      sidecarContextWindow: councilSettings.toolsSettings.sidecarContextWindow,
      excludeLatestUserMessage: excludesLatestUserMessage(councilSettings.toolsSettings),
      includeUserPersona: councilSettings.toolsSettings.includeUserPersona,
      includeCharacterInfo: councilSettings.toolsSettings.includeCharacterInfo,
      includeWorldInfo: councilSettings.toolsSettings.includeWorldInfo,
      allowUserControl: councilSettings.toolsSettings.allowUserControl,
      maxWordsPerTool: councilSettings.toolsSettings.maxWordsPerTool,
    },
    sidecar: {
      connectionProfileId: sidecarSettings.connectionProfileId,
      model: sidecarSettings.model,
      temperature: sidecarSettings.temperature,
      topP: sidecarSettings.topP,
      maxTokens: sidecarSettings.maxTokens,
    },
    context: contextHash,
  });
}

function isReusableCouncilCache(
  cached: CouncilResultCache | undefined,
  fingerprint: string,
): boolean {
  if (!cached) return false;
  if (cached.fingerprint !== fingerprint) return false;
  // An empty-roll outcome (council was active but no member survived the dice
  // roll) is a valid result to retain — freezing "the council stayed silent"
  // keeps regens/swipes deterministic instead of re-rolling into a different
  // (or suddenly non-empty) outcome.
  if (cached.emptyRoll) return true;
  if (!cached.results?.length) return false;
  // Non-empty caches only ever store successful results (failures are dropped
  // at write time), so the run is reusable once the fingerprint matches.
  if (cached.results.some((result) => !result.success)) return false;
  return true;
}

/**
 * Shared prompt pipeline: build spindle context, assemble prompt, run
 * interceptors, apply post-processing, and merge parameters.
 */
async function runPromptPipeline(opts: {
  frontendSessionId?: string;
  userId: string;
  chatId: string;
  connectionId?: string;
  model?: string;
  presetId?: string;
  forcePresetId?: boolean;
  personaId?: string;
  personaAddonStates?: Record<string, boolean>;
  generationType: string;
  impersonateMode?: ImpersonateMode;
  impersonateInput?: string;
  userInput?: string;
  inputMessages?: LlmMessage[];
  inputParameters?: GenerationParameters;
  excludeMessageId?: string;
  /** Committed edit identity for assembly validation and history cutoff. */
  editAndSendContext?: EditAndSendContext;
  rejectedSwipe?: string;
  rejectedPresetHistory?: PresetHistoryTarget;
  continueMessageId?: string;
  continuePostfix?: string;
  targetCharacterId?: string;
  councilToolResults?: any[];
  councilNamedResults?: Record<string, string>;
  councilHistoricalDeliberationBlock?: string;
  mcpTools?: ToolDefinition[];
  precomputedVectorEntries?: VectorActivatedEntry[];
  regenFeedback?: string;
  regenFeedbackPosition?: "system" | "user";
  regenFeedbackFormat?: string;
  signal?: AbortSignal;
  isDryRun?: boolean;
}): Promise<PromptPipelineResult> {
  // Yield to the event loop before entering the assembly pipeline so a stop
  // clicked in the first few ticks after the generation starts can actually
  // be processed. Without this yield the pipeline runs back-to-back from the
  // caller's await through contextHandlerChain and the dynamic prefetch
  // import, synchronously blocking the HTTP server from picking up the stop
  // request.
  await new Promise<void>((r) => setTimeout(r, 0));
  if (opts.signal?.aborted)
    throw opts.signal.reason ?? new DOMException("Aborted", "AbortError");

  // Build spindle context
  let spindleContext: SpindleContext = {
    frontendSessionId: opts.frontendSessionId,
    chatId: opts.chatId,
    connectionId: opts.connectionId,
    personaId: opts.personaId,
    generationType: opts.generationType,
    dryRun: opts.isDryRun === true,
    isDryRun: opts.isDryRun === true,
    userId: opts.userId,
  };
  if (contextHandlerChain.count > 0) {
    const handled = (await contextHandlerChain.run(
      spindleContext,
      opts.userId,
      opts.signal,
    )) as SpindleContext | undefined;
    if (handled) spindleContext = {
      ...handled, frontendSessionId: opts.frontendSessionId,
      dryRun: opts.isDryRun === true, isDryRun: opts.isDryRun === true,
    };
    if (spindleContext.cancelGeneration === true) {
      throw new GenerationCancelledByExtensionError();
    }
  }

  // Build messages: use explicit messages if provided, otherwise assemble from preset
  let messages: LlmMessage[];
  let assembledParams: GenerationParameters = {};
  let breakdown: AssemblyBreakdownEntry[] | undefined;
  let interceptorBreakdown: InterceptorBreakdownEntry[] | undefined;
  let assistantPrefill: string | undefined;
  let assistantReasoningPrefill: string | undefined;
  let activatedWorldInfo: ActivatedWorldInfoEntry[] | undefined;
  let spindleWorldInfoCaptures:
    | Record<string, ActivatedWorldInfoEntry[]>
    | undefined;
  let worldInfoStats: DryRunResult["worldInfoStats"] | undefined;
  let memoryStats: import("../llm/types").MemoryStats | undefined;
  let databankStats: import("../llm/types").DatabankStats | undefined;
  let contextClipStats: import("../llm/types").ContextClipStats | undefined;
  let deferredWiState:
    | { chatId: string; partial: Record<string, any> }
    | undefined;
  let macroEnv: import("../macros/types").MacroEnv | undefined;
  let variableStateSeed: import("../utils/variable-checkpoint").VariableStateSeed | undefined;
  let trimIncompleteWords = false;
  let collapseMessages = false;
  let resolvedPreset:
    | { id: string; name: string; metadata?: Record<string, unknown> }
    | undefined;

  let deliberationHandledByMacro = false;

  if (opts.inputMessages) {
    messages = opts.inputMessages;
    const chat = await chatsSvc.getChatAsync(opts.userId, opts.chatId);
    if (chat) {
      const target = opts.excludeMessageId ? chatsSvc.getMessage(opts.userId, opts.excludeMessageId) : null;
      variableStateSeed = readGenerationVariableSeed(chat.metadata, target?.extra, target?.swipe_id,
        opts.generationType === "regenerate" || opts.generationType === "swipe");
    }
  } else {
    const assemblyCtx = {
      userId: opts.userId,
      chatId: opts.chatId,
      connectionId: opts.connectionId,
      presetId: opts.presetId,
      forcePresetId: opts.forcePresetId,
      personaId: opts.personaId,
      personaAddonStates: opts.personaAddonStates,
      generationType: opts.generationType as GenerationType,
      macroCommit: opts.isDryRun !== true,
      impersonateMode: opts.impersonateMode,
      impersonateInput: opts.impersonateInput,
      userInput: opts.userInput,
      excludeMessageId: opts.excludeMessageId,
      editAndSendContext: opts.editAndSendContext,
      rejectedSwipe: opts.rejectedSwipe,
      rejectedPresetHistory: opts.rejectedPresetHistory,
      continueMessageId: opts.continueMessageId,
      continuePostfix: opts.continuePostfix,
      targetCharacterId: opts.targetCharacterId,
      councilToolResults: opts.councilToolResults,
      councilNamedResults: opts.councilNamedResults,
      councilHistoricalDeliberationBlock: opts.councilHistoricalDeliberationBlock,
      // Snapshot the main process's connections before sending to a worker.
      mcpTools: opts.mcpTools ?? getMcpInlineTools(opts.userId).map((tool) => tool.definition),
      precomputedVectorEntries: opts.precomputedVectorEntries,
      regenFeedback: opts.regenFeedback,
      regenFeedbackPosition: opts.regenFeedbackPosition,
      regenFeedbackFormat: opts.regenFeedbackFormat,
      skipPromptRegex: isPromptRegexChatOwned(opts.chatId, isExtensionRunning),
      signal: opts.signal,
    };

    let assemblyResult: Awaited<ReturnType<typeof assemblePrompt>>;

    if (canUsePromptAssemblyWorker()) {
      try {
        assemblyResult = await assemblePromptInWorker(assemblyCtx);
      } catch (err: any) {
        if (opts.signal?.aborted || err?.name === "AbortError") throw err;
        // The worker preserves these error names; rejected edits and owned
        // preset evaluation failures are terminal and must not fall back.
        if (
          err?.name === EDIT_AND_SEND_CONTEXT_ERROR_NAME ||
          err?.name === "PresetPromptOwnerError" ||
          err?.name === "OwnedMacroResultError"
        ) {
          throw err;
        }
        console.warn(
          "[generate] Prompt assembly worker failed; falling back to in-process assembly:",
          err?.message || err,
        );
        const { prefetchAssemblyData } = await import("./prompt-assembly-prefetch");
        const prefetched = await prefetchAssemblyData(assemblyCtx);
        assemblyResult = await assemblePrompt({ ...assemblyCtx, prefetched });
      }
    } else {
      // Batch-prefetch all data the assembly pipeline needs in ~7 queries
      // instead of the ~35-40 scattered individual calls inside assemblePrompt.
      // Thread the signal so prefetch yields + bails out if the user aborts
      // during its synchronous DB reads.
      const { prefetchAssemblyData } = await import("./prompt-assembly-prefetch");
      const prefetched = await prefetchAssemblyData(assemblyCtx);

      // All presets (classic and lumi) go through the same assembly path
      assemblyResult = await assemblePrompt({ ...assemblyCtx, prefetched });
    }

    messages = assemblyResult.messages;
    assembledParams = assemblyResult.parameters;
    breakdown = assemblyResult.breakdown;
    assistantPrefill = assemblyResult.assistantPrefill;
    assistantReasoningPrefill = assemblyResult.assistantReasoningPrefill;
    activatedWorldInfo = assemblyResult.activatedWorldInfo;
    spindleWorldInfoCaptures = assemblyResult.spindleWorldInfoCaptures;
    worldInfoStats = assemblyResult.worldInfoStats;
    memoryStats = assemblyResult.memoryStats;
    databankStats = assemblyResult.databankStats;
    contextClipStats = assemblyResult.contextClipStats;
    deferredWiState = assemblyResult.deferredWiState;
    deliberationHandledByMacro = !!assemblyResult.deliberationHandledByMacro;
    macroEnv = assemblyResult.macroEnv;
    variableStateSeed = assemblyResult.variableStateSeed;
    trimIncompleteWords = assemblyResult.trimIncompleteWords === true;
    collapseMessages = assemblyResult.collapseMessages === true;
    resolvedPreset = assemblyResult.resolvedPreset;
  }

  // Snapshot chat history messages BEFORE interceptors/post-processing can
  // splice, merge, or reorder the array.  This snapshot is the shared
  // tokenization source used by both dry-run and generation breakdowns.
  // Filter by the chat-history identity marker rather than slicing by
  // breakdown bounds: depth-injected blocks (WI depth, Author's Note, depth
  // blocks, EM/AN-after) can splice non-history messages INTO the chat
  // history range, which would corrupt a slice-based snapshot.
  let chatHistoryMessages: LlmMessage[] | undefined;
  if (breakdown) {
    const filtered = messages.filter(isChatHistoryMessage);
    if (filtered.length > 0) chatHistoryMessages = filtered;
  }

  // Expose activated world info to spindle context
  if (activatedWorldInfo) {
    spindleContext.activatedWorldInfo = activatedWorldInfo;
  }
  delete spindleContext.__spindleWorldInfoCaptures;
  if (spindleWorldInfoCaptures) {
    spindleContext.__spindleWorldInfoCaptures = spindleWorldInfoCaptures;
  }
  spindleContext.isDryRun = opts.isDryRun === true;
  // Pin the preset assembly resolved for this generation. The full metadata
  // stays internal; worker hosts expose only each extension's own namespace.
  spindleContext.presetId = resolvedPreset?.id ?? null;
  delete spindleContext.__spindlePresetMetadata;
  if (resolvedPreset?.metadata) {
    spindleContext.__spindlePresetMetadata = resolvedPreset.metadata;
  }

  // Run Spindle interceptor pipeline on assembled messages
  // The pipeline uses LlmMessageDTO (string-only content) — at this stage
  // multimodal parts have already been serialised so the cast is safe.
  let interceptorParameters: Record<string, unknown> | undefined;
  if (interceptorPipeline.count > 0) {
    const interceptorResult = await interceptorPipeline.run(
      messages as import("lumiverse-spindle-types").LlmMessageDTO[],
      spindleContext,
      opts.userId,
      opts.signal,
    );
    messages = interceptorResult.messages as unknown as LlmMessage[];
    interceptorParameters = interceptorResult.parameters;
    interceptorBreakdown = interceptorResult.breakdown;
  }

  // Apply promptPostProcessing
  const postProcessing = await settingsSvc.getSettingAsync(
    opts.userId,
    "promptPostProcessing",
  );
  if (postProcessing?.value) {
    applyPostProcessing(messages, postProcessing.value);
  }

  // Normal assembly applies prompt-target regexes before context clipping.
  // Keep this fallback for raw/explicit message callers that bypass assembly.
  // When an extension owns this chat's prompt-regex it has already applied the
  // rules inline via the interceptor pipeline above; running this fallback too
  // would double-apply (non-idempotent rules compound). Mirror the assembly
  // pass's skip in prompt-assembly.service.ts (applyPromptRegexScriptsBeforeClipping).
  if (opts.inputMessages && !isPromptRegexChatOwned(opts.chatId, isExtensionRunning)) {
    const chatForRegex = await chatsSvc.getChatAsync(opts.userId, opts.chatId);
    const characterId = opts.targetCharacterId || chatForRegex?.character_id || undefined;
    const promptScripts = regexScriptsSvc.getActiveScripts(opts.userId, {
      characterId,
      chatId: opts.chatId,
      target: "prompt",
    });
    if (promptScripts.length > 0) {
      // Build a per-index depth map from the chat-history marker. Walk
      // messages in order, collect indices that carry the marker, then assign
      // depth = (totalChatHistory - 1 - positionInHistory) so the latest chat
      // history message gets depth 0 and the oldest gets depth N-1. This
      // works regardless of contiguity — depth-injected blocks splicing into
      // the chat history range no longer skew depth values.
      const chatHistoryDepth = new Map<number, number>();
      const hasRepeatBack = regexScriptsSvc.hasRegexMatchAction(
        promptScripts,
        "repeat_back",
      );
      const chatHistoryPosition = hasRepeatBack
        ? new Map<number, number>()
        : null;
      const chIndices: number[] = [];
      for (let i = 0; i < messages.length; i++) {
        if (isChatHistoryMessage(messages[i])) chIndices.push(i);
      }
      for (let pos = 0; pos < chIndices.length; pos++) {
        chatHistoryDepth.set(chIndices[pos], chIndices.length - 1 - pos);
        chatHistoryPosition?.set(chIndices[pos], pos);
      }
      const originalPromptContent = hasRepeatBack
        ? messages.map((message) => getTextContent(message))
        : [];
      const promptRegexOptionsFor = (index: number, message: LlmMessage) => {
        if (!hasRepeatBack) return { source: "prompt_backend" as const };
        const position = chatHistoryPosition!.get(index);
        let previousContent: string | undefined;
        if (position !== undefined && position > 0) {
          for (let previous = position! - 1; previous >= 1; previous--) {
            const previousIndex = chIndices[previous]!;
            if (messages[previousIndex]?.role === message.role) {
              previousContent = originalPromptContent[previousIndex];
              break;
            }
          }
          previousContent ??= originalPromptContent[chIndices[0]!];
        }
        return {
          source: "prompt_backend" as const,
          ...(previousContent !== undefined ? { previousContent } : {}),
        };
      };

      const regexedChatHistoryMessages: LlmMessage[] = [];

      for (let i = 0; i < messages.length; i++) {
        // Cooperative cancellation: applyRegexScripts runs every enabled
        // prompt-target script against every message (N scripts × M messages
        // regex executions). On long chats this can block the event loop for
        // hundreds of ms; yield every 16 messages so /generate/stop lands.
        if (i > 0 && (i & 15) === 0) {
          await new Promise<void>((r) => setTimeout(r, 0));
          if (opts.signal?.aborted) {
            throw (
              opts.signal.reason ?? new DOMException("Aborted", "AbortError")
            );
          }
        }
        const msg = messages[i];
        const wasChatHistory = isChatHistoryMessage(msg);
        const placement =
          msg.role === "user"
            ? ("user_input" as const)
            : msg.role === "assistant"
              ? ("ai_output" as const)
              : ("world_info" as const);

        const depth = chatHistoryDepth.get(i);

        if (typeof msg.content === "string") {
          messages[i] = {
            ...msg,
            content: await regexScriptsSvc.applyRegexScripts(
              msg.content,
              promptScripts,
              placement,
              depth,
              macroEnv,
              undefined,
              promptRegexOptionsFor(i, msg),
            ),
          };
        } else if (Array.isArray(msg.content)) {
          const resolvedParts = await Promise.all(
            msg.content.map(async (part: any) =>
              part.type === "text"
                ? {
                    ...part,
                    text: await regexScriptsSvc.applyRegexScripts(
                      part.text,
                      promptScripts,
                      placement,
                      depth,
                      macroEnv,
                      undefined,
                      promptRegexOptionsFor(i, msg),
                    ),
                  }
                : part,
            ),
          );
          messages[i] = { ...msg, content: resolvedParts };
        }

        if (wasChatHistory) {
          regexedChatHistoryMessages.push(messages[i]);
        }
      }

      if (regexedChatHistoryMessages.length > 0) {
        chatHistoryMessages = regexedChatHistoryMessages;
        const chatHistoryEntry = breakdown?.find(
          (e) => e.type === "chat_history",
        );
        if (chatHistoryEntry) delete chatHistoryEntry.preCountedTokens;
      }

      if (interceptorBreakdown && interceptorBreakdown.length > 0) {
        for (const entry of interceptorBreakdown) {
          const placement =
            entry.role === "user"
              ? ("user_input" as const)
              : entry.role === "assistant"
                ? ("ai_output" as const)
                : ("world_info" as const);
          entry.content = await regexScriptsSvc.applyRegexScripts(
            entry.content,
            promptScripts,
            placement,
            undefined,
            macroEnv,
            undefined,
            { source: "prompt_backend" },
          );
        }
      }
    }
  }

  // Filter out any messages that became entirely empty after interceptors/regex scripts.
  // Many providers and LLM proxies drop requests entirely or hang if they encounter empty messages.
  const hasNonEmptyContent = (msg: LlmMessage) => {
    if (typeof msg.content === "string") {
      return msg.content.trim().length > 0 || (msg.role === "assistant" && msg.partial === true);
    }
    if (Array.isArray(msg.content)) return msg.content.length > 0;
    return true;
  };
  messages = messages.filter(hasNonEmptyContent);
  if (chatHistoryMessages) {
    chatHistoryMessages = chatHistoryMessages.filter(hasNonEmptyContent);
  }

  // Preserve history identities until extensions finish replacing or editing turns.
  if (collapseMessages) collapseToSingleUserMessage(messages);

  breakdown = appendInterceptorBreakdownEntries(
    breakdown,
    interceptorBreakdown,
  );

  // Merge parameters: assembled (from preset) < interceptor overrides < request overrides
  const parameters: GenerationParameters = {
    ...assembledParams,
    ...interceptorParameters,
    ...opts.inputParameters,
  };
  const effectiveConnection = resolveConnection(
    opts.userId,
    spindleContext.connectionId || opts.connectionId,
  );
  applyEffectiveReasoningSettings(
    opts.userId,
    effectiveConnection,
    effectiveConnection.provider,
    opts.model || effectiveConnection.model || undefined,
    parameters,
    undefined,
    !!opts.inputMessages,
  );

  return {
    messages,
    parameters,
    resolvedPreset,
    breakdown,
    chatHistoryMessages,
    assistantPrefill,
    assistantReasoningPrefill,
    activatedWorldInfo,
    worldInfoStats,
    memoryStats,
    databankStats,
    contextClipStats,
    deferredWiState,
    spindleContext,
    deliberationHandledByMacro,
    macroEnv,
    variableStateSeed,
    trimIncompleteWords,
  };
}

function resolveStartGenerationId(input: GenerateInput): string {
  const requested = typeof input.generationId === "string" ? input.generationId.trim() : "";
  return requested || uuidv4();
}

function reusableStagedSwipeIndex(message: Message): number | undefined {
  if (!Array.isArray(message.swipes) || message.swipes.length === 0) return undefined;
  const lastIdx = message.swipes.length - 1;
  return message.swipes[lastIdx] === "" ? lastIdx : undefined;
}

/**
 * Out-of-band start options. Deliberately a SECOND POSITIONAL ARGUMENT rather
 * than a field on `GenerateInput`: `chatRoute` in `src/routes/generate.routes.ts`
 * builds its service input as `handler({ ...body, userId, signal, ...extras })`,
 * so any in-band field would be settable by any client on `POST /generate`,
 * `/regenerate`, and `/continue` — handing a forged interactive send the
 * Edit-and-Send override. `chatRoute` calls `handler(inputObject)` with exactly
 * one argument. Multiplayer and WorkerHost supply trusted `requestOrigin`
 * metadata separately; none of these options can come from body spreading.
 */
export interface StartGenerationOptions {
  requestOrigin?: RequestOrigin;
  origin?: "edit_and_send";
  /**
   * The connection profile the Edit-and-Send request was COMMITTED against, read
   * off `generation_outbox.connection_id` by the dispatcher. Authoritative: it is
   * the first rung of `resolveChatGenerationConnection`, ahead of the
   * active-profile opt-in and ahead of the chat's `connection_profile_id` pin, so
   * no live-state re-read on a retry tick or during crash recovery can retarget a
   * request the user already committed.
   *
   * In this out-of-band bag rather than on `GenerateInput` for the same security
   * reason as `origin` (see above): an in-band field would be spread out of the
   * request body by `chatRoute` and therefore forgeable by any client.
   */
  connectionId?: string;
  /** Trusted cursor identity, kept out of the client-controlled request body. */
  editAndSendContext?: EditAndSendContext;
}

/** Recheck the committed user turn and assistant target around async setup. */
function assertEditAndSendContextTarget(
  input: GenerateInput,
  context: EditAndSendContext,
): void {
  const edited = chatsSvc.getMessage(input.userId, context.editedUserMessageId);
  if (!edited || edited.chat_id !== input.chat_id || !edited.is_user) {
    throw new EditAndSendContextError(
      "Edit-and-Send target message is not part of this chat",
    );
  }
  if (readMessageRevision(edited) !== context.committedRevision) {
    throw new EditAndSendContextError(
      "Edit-and-Send message revision has changed since it was committed",
    );
  }
  // Validate the separate swipe target before staging a write.
  if (input.message_id) {
    const target = chatsSvc.getMessage(input.userId, input.message_id);
    if (!target || target.chat_id !== input.chat_id) {
      throw new EditAndSendContextError(
        "Edit-and-Send assistant target is not part of this chat",
      );
    }
  }
}

export async function startGeneration(
  input: GenerateInput,
  options?: StartGenerationOptions,
): Promise<{ generationId: string; status: string }> {
  input = { ...input, frontendSessionId: getActiveFrontendSession(input.userId) };
  const requestedGenerationId =
    typeof input.generationId === "string" ? input.generationId.trim() : "";
  const generationId = resolveStartGenerationId(input);
  let genType = input.generation_type || "normal";

  const editAndSendContext = options?.editAndSendContext;
  if (editAndSendContext) {
    assertEditAndSendContextTarget(input, editAndSendContext);
  }

  if (requestedGenerationId) {
    const existing = getActiveGeneration(generationId);
    if (existing && existing.userId === input.userId && existing.chatId === input.chat_id) {
      return { generationId, status: "streaming" };
    }
    const poolEntry = pool.getPoolEntry(generationId);
    if (poolEntry && poolEntry.userId === input.userId && poolEntry.chatId === input.chat_id) {
      return { generationId, status: "streaming" };
    }
  }

  // Safety fallback: regenerate/continue should only target an assistant
  // message when the latest chat message is assistant-authored.
  // If the latest message is user (common right after send), treat this as
  // normal generation so we create a new assistant reply instead of mutating
  // an older assistant message (e.g. greeting at index 0).
  // Skip this check when an explicit message_id is provided — the frontend
  // already validated the target.
  if (
    (genType === "regenerate" || genType === "swipe" || genType === "continue") &&
    !input.message_id
  ) {
    const lastMessage = chatsSvc.getLastMessage(input.userId, input.chat_id);
    if (!lastMessage || lastMessage.is_user) {
      genType = "normal";
    }
  }

  if (input.background_swipe !== undefined && typeof input.background_swipe !== "boolean") {
    throw new Error("background_swipe must be a boolean");
  }
  const backgroundSwipe = input.background_swipe === true;
  if (backgroundSwipe && genType !== "swipe" && genType !== "regenerate") {
    throw new Error("background_swipe requires an assistant swipe target");
  }
  if (backgroundSwipe) {
    const target = input.message_id ? chatsSvc.getMessage(input.userId, input.message_id) : chatsSvc.getLastAssistantMessage(input.userId, input.chat_id);
    if (!target || target.is_user || target.chat_id !== input.chat_id) throw new Error("Invalid background swipe target");
  }

  // --- Per-chat generation lock ---
  // Stop any existing generation for this chat (including in-flight council tools)
  // before proceeding. This prevents council re-firing and generation interruption.
  const existingGenId = getActiveChatGeneration(
    input.userId,
    input.chat_id,
  );
  if (backgroundSwipe && existingGenId) throw new Error("A generation is already running for this chat");
  if (existingGenId) {
    const existing = getActiveGeneration(existingGenId);
    if (existing) {
      console.debug(
        "[generate] Aborting existing generation %s for chat %s before starting new one",
        existingGenId,
        input.chat_id,
      );
      existing.controller.abort();
      // Wait for the previous generation's streaming teardown to complete
      // before starting the new one. This serializes the HTTP abort+connect
      // sequence, preventing two fetch operations from overlapping on Bun's
      // HTTPThread which has a known race on concurrent cancel+start. Bounded
      // at 2s so a hung generation can't deadlock regeneration permanently.
      await Promise.race([
        existing.completion,
        new Promise<void>((r) => setTimeout(r, 2000)),
      ]);
    }
    removeActiveGeneration(existingGenId);
    clearActiveChatGeneration(input.userId, input.chat_id, existingGenId);
  }

  // Register this generation early (before council) so it can be tracked and aborted.
  // The completion promise is created up-front (deferred) so a replacement
  // generation can always await teardown — even if it arrives during the setup
  // phase before the streaming IIFE has started.
  const abortController = new AbortController();
  let resolveCompletion!: () => void;
  const completion = new Promise<void>((r) => { resolveCompletion = r; });
  const generationStartedAt = Date.now();
  registerActiveGeneration(generationId, {
    controller: abortController,
    userId: input.userId,
    chatId: input.chat_id,
    startedAt: generationStartedAt,
    // Until the provider returns its first token, the generation start is the
    // last observed progress. This still protects requests that never begin
    // streaming while allowing long-running streams to continue indefinitely.
    lastTokenAt: generationStartedAt,
    completion,
  });
  setActiveChatGeneration(input.userId, input.chat_id, generationId);

  // Helper: bail out cleanly if aborted during the setup phase.
  // Throws the same DOMException shape that fetch / AbortSignal.any use so
  // intermediate catches that sniff `err.name === "AbortError"` re-throw
  // rather than swallowing it.
  const checkAborted = () => {
    if (abortController.signal.aborted) {
      throw (
        abortController.signal.reason ??
        new DOMException("Aborted", "AbortError")
      );
    }
  };

  // Hoisted so the catch block can clean up the staged message on abort
  let stagedMessageId: string | undefined;
  // Swipes are staged before the slower preflight work below. Keep both the
  // original snapshot and the staged result: the former is the response being
  // replaced, while the latter carries the new swipe index and active state.
  let stagedSwipeOriginal: Message | null = null;
  let stagedSwipe: Message | null = null;
  let stagedSwipeId: number | undefined;

  const removeEmptyStagedSwipe = () => {
    if (!stagedSwipeOriginal || stagedSwipeId == null) return;
    try {
      const current = chatsSvc.getMessage(input.userId, stagedSwipeOriginal.id);
      if (current?.swipes[stagedSwipeId] === "") {
        chatsSvc.deleteSwipe(input.userId, stagedSwipeOriginal.id, stagedSwipeId, {
          restoreSwipeId: stagedSwipeOriginal.swipe_id,
        });
      }
    } catch {
      /* best-effort cleanup */
    }
  };

  try {
    // Recheck after waiting for a previous generation; failures here must
    // release this generation's tracking and completion through the catch.
    if (editAndSendContext) {
      assertEditAndSendContextTarget(input, editAndSendContext);
    }
    // Stage a swipe before cancelling background work, resolving secrets, or
    // validating the preset. This is the user-visible part of the action, and
    // it must not wait behind cache-warming HTTP teardown (which is bounded at
    // two seconds) or any later prompt-assembly preflight.
    if (genType === "regenerate" || genType === "swipe") {
      const target = input.message_id
        ? chatsSvc.getMessage(input.userId, input.message_id)
        : chatsSvc.getLastAssistantMessage(input.userId, input.chat_id);
      if (target && !target.is_user) {
        const reuseIdx = requestedGenerationId && !backgroundSwipe ? reusableStagedSwipeIndex(target) : undefined;
        if (reuseIdx != null) {
          const priorIdx = reuseIdx > 0 ? reuseIdx - 1 : reuseIdx;
          stagedSwipeOriginal = {
            ...target,
            swipe_id: priorIdx,
            content: target.swipes[priorIdx] ?? target.content,
          };
          stagedSwipe = { ...target, swipe_id: reuseIdx };
          stagedSwipeId = reuseIdx;
        } else {
          stagedSwipeOriginal = target;
          stagedSwipe = chatsSvc.addSwipe(input.userId, target.id, "", { select: !backgroundSwipe });
          stagedSwipeId = stagedSwipe ? stagedSwipe.swipes.length - 1 : undefined;
        }
      }
    }

    // Tear down any fire-and-forget background work (cortex cache warming,
    // databank retrieval) left over from prior generations on this chat. The
    // user-visible swipe above is deliberately staged first; only the later
    // provider/prompt work needs to wait for this bounded HTTP teardown.
    await abortChatBackground(input.userId, input.chat_id);
    checkAborted();

    // Loaded before preset resolution: no-preset temp chats bypass the preset
    // requirement entirely (assertUsablePreset would otherwise reject them).
    const chat = await chatsSvc.getChatAsync(input.userId, input.chat_id);
    const connection = resolveChatGenerationConnection(
      input.userId,
      chat?.metadata,
      input.connection_id,
      {
        // The connection this request was COMMITTED against, forwarded from
        // `generation_outbox.connection_id` by the dispatcher. Gated on the
        // origin for the same reason as below — and because an interactive
        // caller must not be able to express it at all. `undefined` for
        // pre-migration rows and for commits where nothing resolved, which then
        // take the unchanged ladder.
        authoritativeConnectionId: options?.origin === "edit_and_send"
          ? options.connectionId
          : undefined,
        // Short-circuited on the origin: interactive paths never reach the
        // settings read, so they issue ZERO extra queries (and
        // `generate.service.edit-and-send.test.ts` runs startGeneration with no
        // database at all). Kept for the legacy path only: a row that recorded a
        // connection returns from rung 0 before this value is ever consulted.
        preferActiveConnection: options?.origin === "edit_and_send"
          && readEditAndSendAlwaysUseActiveConnection(input.userId),
      },
    );
    input.connection_id = connection.id;
    const isNoPresetChat = isNoPresetChatMetadata(chat?.metadata);
    if (isNoPresetChat) {
      input.preset_id = undefined;
      input.force_preset_id = false;
    } else {
      if (!input.preset_id) {
        input.preset_id = resolveActivePresetId(input.userId);
      }
      if (
        input.force_preset_id &&
        genType === "impersonate" &&
        (input.impersonate_mode === "oneliner" ||
          input.impersonate_mode === "preset") &&
        input.preset_id &&
        !(await presetsSvc.getPresetAsync(input.userId, input.preset_id))
      ) {
        console.warn(
          "[generate] Clearing stale chat impersonation preset override %s for chat %s",
          input.preset_id,
          input.chat_id,
        );
        await chatsSvc.mergeChatMetadataAsync(input.userId, input.chat_id, {
          impersonation_preset_id: undefined,
        });
        input.preset_id = undefined;
        input.force_preset_id = false;
      }
      await presetsSvc.assertUsablePresetAsync(
        input.userId,
        input.preset_id,
        connection.preset_id,
      );
    }
    const { provider, apiKey, apiUrl } = await resolveProviderAndKey(
      input.userId,
      connection.id,
    );

    // Resolve the assistant message being modified before choosing a character.
    // Group retries/continues are tied to the message's speaker, not the chat's
    // primary/greeting character.
    const isGroupChat = chat?.metadata?.group === true;
    const groupCharacterIds =
      isGroupChat && Array.isArray(chat?.metadata?.character_ids)
        ? (chat.metadata.character_ids as string[])
        : [];
    let targetAssistantMessage: Message | null = null;
    if (genType === "regenerate" || genType === "swipe") {
      // Reuse the pre-staging snapshot. Re-reading here would see the blank
      // active swipe and lose the original content for rejected-swipe macros.
      targetAssistantMessage = stagedSwipeOriginal ?? (input.message_id
        ? chatsSvc.getMessage(input.userId, input.message_id)
        : chatsSvc.getLastAssistantMessage(input.userId, input.chat_id));
    } else if (genType === "continue") {
      targetAssistantMessage = input.message_id
        ? chatsSvc.getMessage(input.userId, input.message_id)
        : chatsSvc.getLastAssistantMessage(input.userId, input.chat_id);
    }
    if (targetAssistantMessage?.is_user) targetAssistantMessage = null;

    if (genType === "normal") {
      const lastMessage = chatsSvc.getLastMessage(input.userId, input.chat_id);
      const attachments = Array.isArray(lastMessage?.extra?.attachments)
        ? lastMessage.extra.attachments
        : [];
      const hasAttachments = attachments.length > 0;
      if (
        lastMessage?.is_user &&
        lastMessage.content.trim().length === 0 &&
        !hasAttachments
      ) {
        throw new Error("Cannot generate from an empty user message.");
      }
    }
    let characterName = "Assistant";
    const requestedTargetCharId =
      input.target_character_id &&
      isGroupChat &&
      groupCharacterIds.includes(input.target_character_id)
        ? input.target_character_id
        : undefined;
    const messageTargetCharId =
      typeof targetAssistantMessage?.extra?.character_id === "string"
        ? targetAssistantMessage.extra.character_id
        : undefined;
    const inferredGroupTargetCharId =
      isGroupChat &&
      messageTargetCharId &&
      groupCharacterIds.includes(messageTargetCharId)
        ? messageTargetCharId
        : undefined;
    const targetExistingAssistant =
      genType === "regenerate" || genType === "swipe" || genType === "continue";
    const resolvedTargetCharId = targetExistingAssistant
      ? inferredGroupTargetCharId || requestedTargetCharId
      : requestedTargetCharId || inferredGroupTargetCharId;
    const targetCharId = resolvedTargetCharId || chat?.character_id || undefined;
    const pipelineTargetCharId = resolvedTargetCharId;
    if (targetCharId) {
      const character = await charactersSvc.getCharacterAsync(input.userId, targetCharId);
      if (character) characterName = getEffectiveCharacterName(character);
    }

    // Temporary chats are persona-less by contract — never fall back to the
    // active/default persona for them.
    const isTemporaryChat = isTemporaryChatMetadata(chat?.metadata);

    // Resolve persona_id from settings if not provided by the frontend, so the
    // persona's attached world book is always included regardless of UI state.
    if (!input.persona_id && !isTemporaryChat) {
      const activePersonaSetting = await settingsSvc.getSettingAsync(
        input.userId,
        "activePersonaId",
      );
      if (
        activePersonaSetting?.value &&
        typeof activePersonaSetting.value === "string"
      ) {
        input.persona_id = activePersonaSetting.value;
      }
    }

    // Resolve target message EARLY (before council) so we can visually clear the
    // message on the frontend before council tools start executing.
    let resolvedPersona = isTemporaryChat
      ? null
      : (await personasSvc.resolvePersonaOrDefaultAsync(input.userId, input.persona_id));
    if (!input.persona_addon_states) {
      input.persona_addon_states = getChatPersonaAddonStates(
        chat?.metadata,
        resolvedPersona?.id,
      );
    }
    resolvedPersona = applyPersonaAddonStates(
      resolvedPersona,
      input.persona_addon_states,
    );

    const lifecycle: GenerationLifecycle = {
      frontendSessionId: input.frontendSessionId,
      onProviderRequest: createRequestObserver(input.userId, options?.requestOrigin ?? {
        kind: "chat", name: "Chat", operation: options?.origin ?? genType,
      }, { chatId: input.chat_id, generationId, connectionId: connection.id }, [apiKey]),
      characterName,
      connectionName: connection.name,
      generationType: genType,
      personaId: resolvedPersona?.id,
      personaName: resolvedPersona?.name || "User",
      targetCharacterId: targetCharId,
      impersonateDraft: genType === "impersonate" && !!input.impersonate_draft,
    };
    if (genType === "normal") {
      lifecycle.sourceUserMessageIds = collectTrailingUserMessageIds(
        input.userId,
        input.chat_id,
      );
    }

    let excludeMessageId: string | undefined;
    let rejectedSwipe: string | undefined;
    // Index of the swipe this generation streams into. Sent to the frontend so
    // it can gate the streaming buffer to the correct swipe — letting the user
    // navigate to other (already-saved) swipes mid-generation without smearing
    // live tokens onto them. Distinct from lifecycle.targetSwipeIdx (which also
    // routes the completion write) so we don't perturb normal/continue saving.
    let targetSwipeId: number | undefined;

    // Recheck after credential resolution, before further writes.
    if (editAndSendContext) {
      assertEditAndSendContextTarget(input, editAndSendContext);
    }

    if (genType === "regenerate" || genType === "swipe") {
      const targetMsg = targetAssistantMessage;
      if (targetMsg) {
        lifecycle.targetMessageId = targetMsg.id;
        excludeMessageId = targetMsg.id;
        rejectedSwipe = targetMsg.content;
        // Stage a distinct output slot before council/assembly. Background
        // requests leave the reader's selected swipe and metrics intact.
        const withBlank = stagedSwipe ?? chatsSvc.addSwipe(input.userId, targetMsg.id, "", { select: !backgroundSwipe });
        lifecycle.targetSwipeIdx = stagedSwipeId ?? (withBlank ? withBlank.swipes.length - 1 : 0);
        targetSwipeId = lifecycle.targetSwipeIdx;
        // Clear stale generation metrics from the previous swipe so the pill
        // doesn't display outdated values while the new generation runs.
        // Uses patchMessageExtra to avoid triggering chunk rebuilds / WS events.
        const prevExtra = withBlank?.extra ?? targetMsg.extra;
        if (
          !backgroundSwipe && prevExtra &&
          (prevExtra.tokenCount != null ||
            prevExtra.generationMetrics ||
            prevExtra.usage ||
            prevExtra.reasoning ||
            prevExtra.reasoningDuration)
        ) {
          const {
            tokenCount: _,
            generationMetrics: _gm,
            usage: _u,
            reasoning: _r,
            reasoningDuration: _rd,
            ...cleanExtra
          } = prevExtra;
          chatsSvc.patchMessageExtra(input.userId, targetMsg.id, cleanExtra);
        }
      }
    } else if (genType === "continue") {
      const lastMsg = targetAssistantMessage;
      if (lastMsg) {
        lifecycle.continueMessageId = lastMsg.id;
        lifecycle.continueOriginalContent = lastMsg.content;
        // Continue appends to the currently-displayed swipe.
        targetSwipeId = lastMsg.swipe_id;
        // Resolve continuePostfix from the preset's completion settings so it can
        // be inserted between original content and generated text when saving.
        const cpPresetId = isNoPresetChat ? undefined : input.preset_id || connection.preset_id;
        const cpPreset = cpPresetId
          ? (await presetsSvc.getPresetAsync(input.userId, cpPresetId))
          : null;
        lifecycle.continuePostfix = resolveContinuePostfix(
          lastMsg.content,
          cpPreset?.prompts?.completionSettings?.continuePostfix || "",
        );
      }
    }

    // Stage an empty assistant message early for normal sends so the frontend
    // has a real message ID to attach to the streaming bubble via data-message-id.
    // This eliminates the duplicate ephemeral bubble and renders tokens in-place
    // on the message card, matching the regenerate/swipe UX.
    // Edit-and-send supplies a durable generationId and already owns the branch
    // target — do not pre-create a second placeholder on that path.
    if (genType === "normal" && !requestedGenerationId) {
      const extra: Record<string, any> = {};
      if (targetCharId) extra.character_id = targetCharId;
      const stagedMsg = chatsSvc.createMessage(
        input.chat_id,
        {
          is_user: false,
          name: characterName,
          content: "",
          extra: Object.keys(extra).length > 0 ? extra : undefined,
        },
        input.userId,
      );
      stagedMessageId = stagedMsg.id;
      lifecycle.targetMessageId = stagedMsg.id;
      excludeMessageId = stagedMsg.id;
      // A fresh message has a single swipe at index 0.
      targetSwipeId = 0;
    }

    // Carry the streaming swipe index into runGeneration so the GENERATION_IN_PROGRESS
    // emit (different scope) can surface it too.
    lifecycle.streamingSwipeId = targetSwipeId;
    lifecycle.backgroundSwipe = backgroundSwipe;
    const variableMessageId = lifecycle.continueMessageId ?? lifecycle.targetMessageId ?? lifecycle.stagedMessageId;
    if (chat && genType !== "impersonate" && variableMessageId && targetSwipeId !== undefined) {
      const source = stagedSwipeOriginal ?? targetAssistantMessage;
      const seed = readGenerationVariableSeed(chat.metadata, source?.extra, source?.swipe_id, genType === "regenerate" || genType === "swipe");
      lifecycle.variableStateId = chatsSvc.prepareNativeSwipeVariables(input.userId, input.chat_id, variableMessageId, targetSwipeId, seed, undefined, genType === "continue");
      if (lifecycle.variableStateId) lifecycle.variableMessageId = variableMessageId;
    }

    // Register pool entry for recovery — at this point we have all the metadata
    pool.createPoolEntry({
      frontendSessionId: input.frontendSessionId,
      generationId,
      userId: input.userId,
      chatId: input.chat_id,
      generationType: genType,
      characterName,
      characterId: targetCharId,
      model: connection.model,
      connectionName: connection.name,
      targetMessageId: lifecycle.targetMessageId,
      targetSwipeId,
      backgroundSwipe,
    });

    // Emit GENERATION_STARTED immediately so the frontend can show a chat head
    // and streaming indicator BEFORE prompt assembly (which may involve slow
    // embedding calls, council sidecar, etc.). Without this, navigating away
    // during assembly leaves no chat head and the UI appears stuck.
    eventBus.emit(
      EventType.GENERATION_STARTED,
      {
        generationId,
        chatId: input.chat_id,
        model: connection.model,
        targetMessageId: lifecycle.targetMessageId,
        targetSwipeId,
        backgroundSwipe,
        characterId: targetCharId,
        characterName,
        generationType: lifecycle.generationType,
        frontendSessionId: lifecycle.frontendSessionId,
      },
      input.userId,
    );

    // ── Return the HTTP response NOW ──────────────────────────────────────
    // Council execution, prompt assembly, and embedding calls can take 10-60s+.
    // Holding the HTTP response open for that duration blocks the frontend's
    // connection pool and makes the UI appear frozen when the user navigates
    // away. By returning immediately, the frontend gets the generationId and
    // can track progress via WS events + the pool status endpoint.
    //
    // The remaining heavy work (council → assembly → streaming) runs as a
    // detached async continuation. Errors are surfaced via GENERATION_ENDED
    // with an error payload. The promise is stored on activeGenerations so a
    // replacement generation (regenerate) can await teardown before starting.
    (async () => {
      // Yield to the macro task queue IMMEDIATELY so that the HTTP response
      // (`return { generationId, status: "streaming" }` below) is sent before
      // any assembly work begins.  Without this, JavaScript's async execution
      // model runs everything between here and the first internal `await`
      // synchronously — which can include council settings, all DB prefetch
      // queries, world-info activation, and more — blocking the event loop
      // and delaying the response (and every other request) until that first
      // internal `await` yields.
      await new Promise<void>((r) => setTimeout(r, 0));
      try {
        // Execute council if enabled (before prompt assembly so it doesn't slow the critical path visibly)
        const resolvedCouncilProfile = councilProfilesSvc.resolveProfile(
          input.userId,
          input.chat_id,
          chat?.character_id ?? null,
          { isGroup: chat?.metadata?.group === true },
        );
        const councilSettings = resolvedCouncilProfile.council_settings;
        let councilResult: CouncilExecutionResultWithHistory | null = null;
        // Hash of the council's view of the chat at fingerprint time. Hoisted
        // so the cache-store site (outside the if/else below) can stamp the
        // same value the cache-check used into the persisted entry.
        let councilContextHash: string | undefined;
        let inlineTools: ToolDefinition[] | undefined;
        let inlineToolDefsByName:
          | Map<string, RuntimeCouncilToolDefinition>
          | undefined;
        let inlineMembersByToolName: Map<string, CouncilMember> | undefined;
        let inlineWebSearchEnabled = false;
        let precomputedVectorEntries: VectorActivatedEntry[] | undefined;

        // Use the same preset selection as prompt assembly so profile bindings
        // cannot make native tools disagree with their prompt description.
        const requestedPresetId = input.preset_id || connection.preset_id || null;
        const inlinePresetId = isNoPresetChatMetadata(chat?.metadata)
          ? null
          : input.force_preset_id && input.preset_id
            ? input.preset_id
            : presetProfilesSvc.resolveProfile(
                input.userId,
                requestedPresetId,
                input.chat_id,
                targetCharId ?? null,
                {
                  isGroup: chat?.metadata?.group === true,
                  connectionId: connection.id,
                  personaId: resolvedPersona?.id ?? null,
                },
              ).preset_id;
        const inlinePreset = inlinePresetId
          ? await presetsSvc.getPresetAsync(input.userId, inlinePresetId)
          : null;
        const inlineFunctionCallingEnabled =
          inlinePreset?.prompts?.completionSettings?.enableFunctionCalling !== false;

        // Council is active when enabled with members. Tools run if any member has tools assigned.
        const councilActive =
          councilSettings.councilMode && councilSettings.members.length > 0;
        const councilHasTools =
          councilActive &&
          councilSettings.members.some((m) => m.tools.length > 0);

        if (councilHasTools && genType !== "impersonate") {
          pool.setPoolStatus(generationId, "council");
          if (councilSettings.toolsSettings.mode === "inline") {
            // Inline mode requires enableFunctionCalling in the preset's completion
            // settings — the tools are registered as native function calls with the
            // primary LLM. Sidecar mode has no such requirement.
            if (!inlineFunctionCallingEnabled) {
              console.warn(
                "[council] Inline tools skipped: enableFunctionCalling is disabled in preset '%s'",
                inlinePreset?.name,
              );
            } else {
              const availableTools = await getAvailableTools(input.userId);
              const activeMembers = councilSettings.members.filter(
                (m) => m.tools.length > 0,
              );
              inlineTools = [];
              inlineToolDefsByName = new Map<
                string,
                RuntimeCouncilToolDefinition
              >();
              inlineMembersByToolName = new Map<string, CouncilMember>();
              for (const member of activeMembers) {
                for (const toolName of member.tools) {
                  const toolDef = availableTools.find(
                    (t) => t.name === toolName,
                  );
                  if (!toolDef) continue;

                  if (!isCouncilToolInlineCallable(input.userId, toolDef)) {
                    continue;
                  }

                  const argsSchema = getCouncilToolArgsSchema(
                    input.userId,
                    toolDef,
                  );
                  if (!argsSchema) continue;

                  const alias = toProviderToolName(`${member.id.slice(0, 8)}_${toolDef.name}`);
                  inlineToolDefsByName.set(alias, toolDef);
                  inlineMembersByToolName.set(alias, member);
                  inlineTools.push({
                    name: alias,
                    description: `[${member.itemName}${member.role ? ` - ${member.role}` : ""}] ${toolDef.description}`,
                    parameters: argsSchema,
                    strict: toolDef.strict ?? true,
                    inputExamples: toolDef.inputExamples,
                  });
                }
              }
              if (inlineTools.length === 0) {
                inlineTools = undefined;
                inlineToolDefsByName = undefined;
                inlineMembersByToolName = undefined;
              }
            }
          } else {
            // Load the council's view of the chat now so we can both fingerprint
            // it for the cache check AND reuse the same list for enrichment if
            // we miss. The hash of these messages is mixed into the cache
            // fingerprint so editing or deleting any in-window message
            // invalidates a stale cached deliberation block.
            const fullCharacterId = targetCharId || chat?.character_id;
            const fullCharacter = chat && fullCharacterId
              ? (await charactersSvc.getCharacterAsync(input.userId, fullCharacterId))
              : null;
            const councilMessages = chatsSvc
              .getMessages(input.userId, input.chat_id)
              .filter(
                (m) => m.id !== excludeMessageId && m.id !== stagedMessageId,
              );
            // Cap council input at the committed turn before hashing or retrieval.
            const councilEditAndSendContext = editAndSendContext;
            const councilCappedMessages = councilEditAndSendContext
              ? (() => {
                  const at = councilMessages.findIndex(
                    (m) => m.id === councilEditAndSendContext.editedUserMessageId,
                  );
                  if (at < 0) {
                    throw new EditAndSendContextError(
                      "Edit-and-Send target message is no longer part of this chat",
                    );
                  }
                  const selected = councilMessages[at];
                  if (
                    !selected.is_user ||
                    selected.chat_id !== input.chat_id ||
                    readMessageRevision(selected) !== councilEditAndSendContext.committedRevision
                  ) {
                    throw new EditAndSendContextError(
                      "Edit-and-Send message revision has changed since it was committed",
                    );
                  }
                  assertEditAndSendContextTarget(input, councilEditAndSendContext);
                  return councilMessages.slice(0, at + 1);
                })()
              : councilMessages;
            councilContextHash = hashCouncilContextMessages(
              councilCappedMessages,
              councilSettings.toolsSettings.sidecarContextWindow,
              excludesLatestUserMessage(councilSettings.toolsSettings),
            );

            // Check if we can reuse cached council results for regens/swipes/continues
            const shouldRetain =
              councilSettings.toolsSettings.retainResultsForRegens &&
              (genType === "regenerate" ||
                genType === "swipe" ||
                genType === "continue" ||
                input.retain_council);
            const councilCacheFingerprint = buildCouncilCacheFingerprint(
              councilSettings,
              resolvedCouncilProfile.sidecar_settings,
              councilContextHash,
            );
            const cached = shouldRetain
              ? (chat?.metadata?.last_council_results as
                  | CouncilResultCache
                  | undefined)
              : undefined;

            if (cached && isReusableCouncilCache(cached, councilCacheFingerprint)) {
              // Reuse cached council results — skip execution entirely
              console.debug(
                "[council] Reusing cached results for %s (cachedAt=%d, results=%d)",
                genType,
                cached.cachedAt,
                cached.results.length,
              );
              councilResult = {
                results: cached.results,
                deliberationBlock: cached.deliberationBlock,
                ...(cached.historicalDeliberationBlock
                  ? { historicalDeliberationBlock: cached.historicalDeliberationBlock }
                  : {}),
                totalDurationMs: 0,
              };
            } else {
              if (cached?.results?.length) {
                console.debug(
                  "[council] Ignoring stale cached results for %s (cachedAt=%d, results=%d, fingerprint=%s)",
                  genType,
                  cached.cachedAt,
                  cached.results.length,
                  cached.fingerprint ? "mismatch" : "missing",
                );
              }

              // Sidecar mode: stage an empty assistant message BEFORE council execution
              // so the frontend has a real message bubble to stream tokens into. Without
              // this, the HTTP response (and thus startStreaming) arrives after council
              // completes, racing with WS events that may have already finished.
              // Guard: normal sends are already staged above. A swipe/regenerate
              // already has a blank target swipe, so do not create a duplicate
              // assistant message here.
              if (
                !stagedMessageId &&
                genType === "normal"
              ) {
                const extra: Record<string, any> = {};
                if (targetCharId) extra.character_id = targetCharId;
                const stagedMsg = chatsSvc.createMessage(
                  input.chat_id,
                  {
                    is_user: false,
                    name: characterName,
                    content: "",
                    extra: Object.keys(extra).length > 0 ? extra : undefined,
                  },
                  input.userId,
                );
                // Park the staged message ID so runGeneration updates it instead of
                // creating a second message. targetMessageId without targetSwipeIdx
                // signals a staged-message update (as opposed to regeneration).
                stagedMessageId = stagedMsg.id;
              }

              checkAborted();

              // Yield before the heavy council enrichment phase — the next section
              // collects world info entries and runs keyword activation
              // synchronously. Without a yield here the event loop is blocked
              // from the setTimeout at the top of the IIFE through all of this
              // sync work until the first real `await` (embedding API call).
              await new Promise<void>((r) => setTimeout(r, 0));
              checkAborted();

              // Pre-compute enrichment for council tools — resolve world info at the
              // top of the generation chain so tools receive proper world book context.
              // councilMessages was already loaded above (with the same
              // staged/excluded filter the council expects) so the fingerprint
              // and the enrichment see an identical view.
              const { entries: wiEntries, worldBookIds: wiBookIds } =
                collectWorldInfoForCouncil(
                  input.userId,
                  fullCharacter,
                  resolvedPersona,
                  input.chat_id,
                );
              const councilWorldInfoSettings =
                ((await settingsSvc.getSettingAsync(input.userId, "worldInfoSettings"))?.value as
                  | Partial<WorldInfoSettings>
                  | undefined) ?? {};
              let councilWiActivated =
                wiEntries.length > 0
                  ? activateWorldInfo({
                      entries: wiEntries,
                      messages: councilCappedMessages,
                      chatTurn: councilCappedMessages.length,
                      wiState: {},
                      settings: councilWorldInfoSettings,
                    }).activatedEntries
                  : [];

              // Run vector retrieval so council also sees vectorized world info entries.
              // Also cached for prompt assembly to reuse (avoids redundant embedding queries).
              const [vectorActivated, embeddingConfig] = await Promise.all([
                collectVectorActivatedWorldInfo(
                  input.userId,
                  input.chat_id,
                  wiBookIds,
                  wiEntries,
                  councilCappedMessages,
                  abortController.signal,
                  councilWorldInfoSettings,
                ),
                getEmbeddingConfig(input.userId),
              ]);
              councilWiActivated = mergeActivatedWorldInfoEntries(
                councilWiActivated,
                vectorActivated,
                councilWorldInfoSettings,
                undefined,
                undefined,
                undefined,
                undefined,
                { hybridWeightMode: embeddingConfig.hybrid_weight_mode },
              ).activatedEntries;

              // Cache for assembly to reuse
              precomputedVectorEntries = vectorActivated;

              console.debug(
                "[generate] Council enrichment: char=%s, persona=%s, messages=%d, wi=%d/%d, vector=%d",
                fullCharacter?.name ?? "none",
                resolvedPersona?.name ?? "none",
                councilCappedMessages.length,
                councilWiActivated.length,
                wiEntries.length,
                vectorActivated.length,
              );

              const councilEnrichment: CouncilEnrichment = {
                character: fullCharacter,
                persona: resolvedPersona,
                messages: councilCappedMessages,
                activatedWorldInfoEntries: councilWiActivated,
              };

              // Execute pre-generation tool calls (abort-aware)
              councilResult = await executeCouncil({
                generationId,
                userId: input.userId,
                chatId: input.chat_id,
                personaId: input.persona_id,
                connectionId: input.connection_id,
                settings: councilSettings,
                sidecarSettings: resolvedCouncilProfile.sidecar_settings,
                signal: abortController.signal,
                enrichment: councilEnrichment,
              });

              checkAborted();

              // Check for partial failures — if some tools failed, ask the user whether
              // to continue with partial results or retry the broken tools.
              if (councilResult) {
                const failedResults = councilResult.results.filter(
                  (r) => !r.success,
                );
                if (failedResults.length > 0) {
                  // Failure — emit event and wait for user decision. This covers
                  // both partial failures and all-tool failures (for example, a
                  // temporary sidecar/provider ban). The user must be able to
                  // retry after recovery instead of silently continuing with a
                  // failed council run.
                  eventBus.emit(
                    EventType.COUNCIL_TOOLS_FAILED,
                    {
                      generationId,
                      chatId: input.chat_id,
                      failedTools: failedResults.map((r) => ({
                        memberId: r.memberId,
                        memberName: r.memberName,
                        toolName: r.toolName,
                        toolDisplayName: r.toolDisplayName,
                        error: r.error,
                      })),
                      successCount:
                        councilResult.results.length - failedResults.length,
                      failedCount: failedResults.length,
                    },
                    input.userId,
                  );

                  // Mark pool entry so the active endpoint surfaces the pending state to chat heads
                  const poolEntry = pool.getPoolEntry(generationId);
                  if (poolEntry) {
                    poolEntry.councilRetryPending = true;
                    poolEntry.councilToolsFailure = {
                      generationId,
                      chatId: input.chat_id,
                      failedTools: failedResults.map((r) => ({
                        memberId: r.memberId,
                        memberName: r.memberName,
                        toolName: r.toolName,
                        toolDisplayName: r.toolDisplayName,
                        error: r.error,
                      })),
                      successCount:
                        councilResult.results.length - failedResults.length,
                      failedCount: failedResults.length,
                    };
                  }

                  // Pause indefinitely — no short timer. The frontend controls when to
                  // show the modal (only when the user navigates to this chat). A 10-minute
                  // safety cap prevents permanent resource hangs if the user never responds.
                  const decision = await waitForCouncilRetryDecision(
                    input.userId,
                    generationId,
                  );

                  checkAborted();

                  if (decision === "retry") {
                    console.debug(
                      "[council] User chose retry — re-executing %d failed tools",
                      failedResults.length,
                    );
                    // Re-execute only the failed tools by creating a retry run
                    const retryResult = await executeCouncil({
                      generationId,
                      userId: input.userId,
                      chatId: input.chat_id,
                      personaId: input.persona_id,
                      connectionId: input.connection_id,
                        settings: councilSettings,
                        sidecarSettings: resolvedCouncilProfile.sidecar_settings,
                        signal: abortController.signal,
                        enrichment: councilEnrichment,
                        retryToolNames: failedResults.map((r) => r.toolName),
                    });

                    checkAborted();

                    if (retryResult) {
                      // Merge: replace failed results with retry results, keep original successes
                      const retryResultMap = new Map(
                        retryResult.results.map((r) => [
                          `${r.memberId}:${r.toolName}`,
                          r,
                        ]),
                      );
                      const mergedResults = councilResult.results.map((r) => {
                        if (!r.success) {
                          const retried = retryResultMap.get(
                            `${r.memberId}:${r.toolName}`,
                          );
                          return retried ?? r;
                        }
                        return r;
                      });

                      // Rebuild the deliberation block from the full merged result set
                      const allTools = await getAvailableTools(input.userId);
                      const toolsMap = new Map(
                        allTools.map((t) => [t.name, t]),
                      );
                      councilResult = {
                        results: mergedResults,
                        deliberationBlock: formatDeliberation(
                          mergedResults,
                          toolsMap,
                        ),
                        ...(councilResult.historicalDeliberationBlock
                          ? { historicalDeliberationBlock: councilResult.historicalDeliberationBlock }
                          : {}),
                        totalDurationMs:
                          councilResult.totalDurationMs +
                          retryResult.totalDurationMs,
                      };
                    }
                  } else {
                    console.debug(
                      "[council] User chose continue — proceeding with %d successful results",
                      councilResult.results.length - failedResults.length,
                    );
                  }
                }
              }
            }
          }
        }

        // ── Extension Inline Tools (independent of Council) ──────────────
        // Extensions can register tools with `inline_available: true` to make
        // them callable by the primary model via native function calling, even
        // when no Council is configured. Gated by the same preset toggle.
        // Skip for impersonate — it generates user messages, not assistant
        // messages with tool-use capability.
        const extensionInlineTools =
          genType !== "impersonate"
            ? toolRegistry.getInlineAvailableTools()
            : [];
        if (extensionInlineTools.length > 0) {
          if (inlineFunctionCallingEnabled) {
            if (!inlineTools) inlineTools = [];
            if (!inlineToolDefsByName)
              inlineToolDefsByName = new Map<
                string,
                RuntimeCouncilToolDefinition
              >();

            for (const extTool of extensionInlineTools) {
              const qualifiedName = toolRegistry.getQualifiedName(extTool);
              // Some providers reject colons or a leading digit in function
              // names. Installation IDs are UUIDs, so they may start with a digit.
              const sanitizedName = qualifiedName.replace(/:/g, "__");
              const safeName = /^[a-zA-Z_]/.test(sanitizedName)
                ? sanitizedName
                : `_${sanitizedName}`;

              // Wrap as RuntimeCouncilToolDefinition for the dispatch lookup
              const runtimeDef: RuntimeCouncilToolDefinition = {
                name: qualifiedName,
                displayName: extTool.display_name,
                description: extTool.description,
                category: "extension",
                execution: "extension",
                inputSchema: extTool.parameters,
              };

              const argsSchema = normalizeToolJsonSchema(extTool.parameters);
              inlineToolDefsByName.set(safeName, runtimeDef);
              inlineTools.push({
                name: safeName,
                description: extTool.description,
                parameters: argsSchema,
              });
            }
          }
        }

        // Connected MCP tools are callable even when no Council is configured.
        if (genType !== "impersonate" && inlineFunctionCallingEnabled) {
          const mcpTools = getMcpInlineTools(input.userId);
          if (mcpTools.length > 0) {
            inlineTools ??= [];
            inlineToolDefsByName ??= new Map<string, RuntimeCouncilToolDefinition>();
            for (const { definition, runtimeDefinition } of mcpTools) {
              inlineTools.push(definition);
              inlineToolDefsByName.set(definition.name, runtimeDefinition);
            }
          }
        }

        // ── Built-in Inline Web Search (independent of Council) ──────────
        // This is intentionally separate from the preset's Google-native
        // grounding option. It uses the user's configured web-search
        // provider and is only offered when both web search and function
        // calling are explicitly available.
        if (genType !== "impersonate") {
          const webSearchSettings = await getWebSearchSettings(input.userId);
          const configured = webSearchSettings.enabled && !!webSearchSettings.apiUrl &&
            (webSearchSettings.provider === "searxng" || webSearchSettings.hasApiKey);
          if (configured && webSearchSettings.inlineToolEnabled && inlineFunctionCallingEnabled) {
            if (!inlineTools) inlineTools = [];
            if (!inlineToolDefsByName) {
              inlineToolDefsByName = new Map<string, RuntimeCouncilToolDefinition>();
            }
            inlineToolDefsByName.set(INLINE_WEB_SEARCH_TOOL_NAME, {
              name: INLINE_WEB_SEARCH_TOOL_NAME,
              displayName: "Web Search",
              description: INLINE_WEB_SEARCH_TOOL.description,
              category: "context",
              execution: "host",
              argsSchema: INLINE_WEB_SEARCH_TOOL.parameters,
              strict: true,
              inputExamples: INLINE_WEB_SEARCH_TOOL.inputExamples,
            });
            inlineTools.push(INLINE_WEB_SEARCH_TOOL);
            inlineWebSearchEnabled = true;
          }
        }

        // Wire staged message into lifecycle so GENERATION_STARTED includes it as
        // targetMessageId and runGeneration knows to update instead of create.
        if (stagedMessageId) {
          lifecycle.stagedMessageId = stagedMessageId;
          lifecycle.targetMessageId = stagedMessageId;
          // Exclude the staged (empty) message from prompt assembly so the LLM
          // doesn't see a blank assistant turn at the end of the conversation.
          excludeMessageId = stagedMessageId;
        }

        // Extract council results for macro access
        let councilToolResults: any[] | undefined;
        let councilNamedResults: Record<string, string> | undefined;
        if (councilResult?.results) {
          councilToolResults = councilResult.results;
          councilNamedResults = {};
          for (const r of councilResult.results) {
            if (r.success && (r as any).resultVariable) {
              councilNamedResults[(r as any).resultVariable] = r.content;
            }
          }

          if (councilResult.totalDurationMs > 0) {
            try {
              appendCouncilDeliberationHistory({
                userId: input.userId,
                chatId: input.chat_id,
                settings: councilSettings,
                results: councilResult.results,
              });
            } catch (err) {
              console.warn(
                "[council] Failed to append deliberation history:",
                err,
              );
            }
          }

          // Persist successful council results for potential reuse on
          // regens/swipes. Only cache freshly executed runs (totalDurationMs > 0
          // distinguishes a live execution from a cache hit, which sets it to 0).
          //
          // Cache the *successful subset* rather than requiring every tool to
          // succeed: failed results are already excluded from the deliberation
          // block (formatDeliberation skips them), so a single flaky tool no
          // longer prevents the whole council from being retained — which would
          // otherwise force a full re-execution on the next regen even with
          // "Retain results for regens" enabled. The failed tools still surface
          // the COUNCIL_TOOLS_FAILED retry prompt on the original run.
          const successfulResults = councilResult.results.filter(
            (result) => result.success,
          );
          if (
            councilResult.totalDurationMs > 0 &&
            successfulResults.length > 0 &&
            councilContextHash !== undefined
          ) {
            const cachedResult: CouncilResultCache = {
              results: successfulResults,
              deliberationBlock: councilResult.deliberationBlock,
              ...(councilResult.historicalDeliberationBlock
                ? { historicalDeliberationBlock: councilResult.historicalDeliberationBlock }
                : {}),
              namedResults: councilNamedResults,
              cachedAt: Date.now(),
              fingerprint: buildCouncilCacheFingerprint(
                councilSettings,
                resolvedCouncilProfile.sidecar_settings,
                councilContextHash,
              ),
            };
            try {
              // Atomic merge so we don't clobber concurrent user edits to chat
              // metadata (alternate field selections, world book attachments, etc.)
              // that landed while the council was running.
              await chatsSvc.mergeChatMetadataAsync(input.userId, input.chat_id, {
                last_council_results: cachedResult,
              });
            } catch (err) {
              console.warn(
                "[council] Failed to cache results to chat metadata:",
                err,
              );
            }
          }
        } else if (
          councilResult === null &&
          councilContextHash !== undefined
        ) {
          // Empty dice roll: the council was active (sidecar mode, tools
          // assigned) but no member survived their `chance` roll, so
          // executeCouncil returned null. Cache that "stayed silent" outcome
          // keyed by the same fingerprint so a retained regen/swipe reuses it
          // instead of silently re-rolling — the most common reason a regen
          // appeared to re-run the council despite Retain being on.
          // councilContextHash is only set on the sidecar execution path, so
          // this never fires for inline-mode or council-disabled generations.
          const emptyRollCache: CouncilResultCache = {
            results: [],
            deliberationBlock: "",
            namedResults: {},
            cachedAt: Date.now(),
            emptyRoll: true,
            fingerprint: buildCouncilCacheFingerprint(
              councilSettings,
              resolvedCouncilProfile.sidecar_settings,
              councilContextHash,
            ),
          };
          try {
            await chatsSvc.mergeChatMetadataAsync(input.userId, input.chat_id, {
              last_council_results: emptyRollCache,
            });
          } catch (err) {
            console.warn(
              "[council] Failed to cache empty-roll outcome to chat metadata:",
              err,
            );
          }
        }

        checkAborted();

        // Run shared prompt pipeline — cortex retrieval runs concurrently inside assembly.
        // Raced against the abort signal so a stop request tears down the setup phase
        // immediately, even when an inner await (e.g. databank mention resolution with
        // large docs) is sleeping on a non-signal-aware op. The race rejects with a
        // DOMException("Aborted","AbortError") which is caught below and converted into
        // a GENERATION_STOPPED event so the frontend clears its streaming state.
        const pipeline = await raceWithSignal(
          runPromptPipeline({
            frontendSessionId: input.frontendSessionId,
            userId: input.userId,
            chatId: input.chat_id,
            connectionId: input.connection_id,
            model: connection.model,
            presetId: input.preset_id,
            forcePresetId: input.force_preset_id,
            personaId: input.persona_id,
            personaAddonStates: input.persona_addon_states,
            generationType: genType,
            impersonateMode:
              genType === "impersonate"
                ? input.impersonate_mode || "prompts"
                : undefined,
            impersonateInput:
              genType === "impersonate" ? input.impersonate_input : undefined,
            userInput: input.user_input,
            inputMessages: input.messages,
            inputParameters: input.parameters,
            excludeMessageId,
            editAndSendContext,
            rejectedSwipe,
            rejectedPresetHistory: targetAssistantMessage && (genType === "regenerate" || genType === "swipe")
              ? { messageId: targetAssistantMessage.id, entry: readPresetHistoryEntry(targetAssistantMessage) } : undefined,
            continueMessageId: lifecycle.continueMessageId,
            continuePostfix: lifecycle.continuePostfix,
            targetCharacterId: pipelineTargetCharId,
            councilToolResults,
            councilNamedResults,
            mcpTools: inlineTools?.filter((tool) =>
              inlineToolDefsByName?.get(tool.name)?.execution === "mcp",
            ) ?? [],
            councilHistoricalDeliberationBlock:
              councilResult?.historicalDeliberationBlock,
            precomputedVectorEntries,
            regenFeedback: input.regen_feedback,
            regenFeedbackPosition: input.regen_feedback_position,
            regenFeedbackFormat: input.regen_feedback_format,
            signal: abortController.signal,
          }),
          abortController.signal,
        );

        let { messages } = pipeline;
        let { parameters: mergedParams } = pipeline;
        const {
          breakdown,
          activatedWorldInfo,
          deliberationHandledByMacro,
        } = pipeline;

        // A context anchor is a strict guardrail: older history may be clipped,
        // but the marked message and every newer turn must fit together. Abort
        // before the primary provider receives any prompt when that protected
        // tail exceeds the available history budget.
        if (pipeline.contextClipStats?.anchorOverflow) {
          const protectedTokens = pipeline.contextClipStats.protectedHistoryTokens ?? 0;
          const availableTokens = Math.max(
            0,
            pipeline.contextClipStats.remainingHistoryBudget,
          );
          throw new Error(
            `Protected context anchor needs ${protectedTokens.toLocaleString()} tokens, ` +
              `but only ${availableTokens.toLocaleString()} fit after prompt overhead. ` +
              `Increase Context Size or lower Max Response.`,
          );
        }

        // Persist deferred WI state and dirty chat variables after assembly.
        // Both go through mergeChatMetadata so that any user-driven metadata edits
        // (alternate field selections, world book attachments, etc.) that landed
        // during generation survive these background writes.
        {
          if (pipeline.variableStateSeed && genType !== "impersonate") {
            lifecycle.variableStateSeed = pipeline.variableStateSeed;
            const targetId = lifecycle.variableMessageId ?? lifecycle.continueMessageId ?? lifecycle.targetMessageId ?? lifecycle.stagedMessageId;
            if (targetId) {
              lifecycle.streamingSwipeId ??= 0;
              lifecycle.variableStateId = chatsSvc.prepareNativeSwipeVariables(input.userId, input.chat_id, targetId,
                lifecycle.streamingSwipeId, pipeline.variableStateSeed, lifecycle.variableStateId, genType === "continue");
              lifecycle.variableMessageId = targetId;
            }
          }
          const partial: Record<string, any> = {
            ...(pipeline.deferredWiState?.partial ?? {}),
          };
          if (pipeline.macroEnv?._chatVarsDirty) {
            partial.chat_variables = Object.fromEntries(
              pipeline.macroEnv.variables.chat,
            );
          }
          // Late-created replies own their prompt effects only after a message is saved.
          if (lifecycle.variableStateSeed && !lifecycle.variableStateId && partial.chat_variables) {
            lifecycle.deferredChatVariables = partial.chat_variables;
            delete partial.chat_variables;
          }
          if (Object.keys(partial).length > 0) {
            await chatsSvc.mergeChatMetadataAsync(
              input.userId,
              pipeline.deferredWiState?.chatId ?? input.chat_id,
              partial,
              lifecycle.variableStateId && partial.chat_variables ? { variableSource: {
                messageId: lifecycle.variableMessageId!, stateId: lifecycle.variableStateId,
                values: { chat: partial.chat_variables }, replaceScopes: ["chat"],
              } } : {},
            );
          }
        }

        // Emit activated world info event (always emit so UI can clear stale entries)
        if (activatedWorldInfo) {
          eventBus.emit(
            EventType.WORLD_INFO_ACTIVATED,
            {
              chatId: input.chat_id,
              entries: activatedWorldInfo,
              stats: pipeline.worldInfoStats,
            },
            input.userId,
          );
        }

        // Inject council deliberation block into assembled messages (fallback for presets
        // that don't use {{lumiaCouncilDeliberation}} macro)
        if (councilResult?.deliberationBlock && !deliberationHandledByMacro) {
          const insertIdx = Math.max(0, messages.length - 4);
          const deliberationContent = [
            councilResult.historicalDeliberationBlock,
            councilResult.deliberationBlock,
          ].filter(Boolean).join("\n\n");
          messages.splice(insertIdx, 0, {
            role: "system",
            content: deliberationContent,
          });
        }

        // Attach assembly metadata to lifecycle
        lifecycle.breakdown = breakdown;
        lifecycle.chatHistoryMessages = pipeline.chatHistoryMessages;
        lifecycle.messages = messages;
        lifecycle.model = connection.model;
        lifecycle.providerName = provider.name;
        lifecycle.maxContext = mergedParams.max_context_length as
          | number
          | undefined;
        lifecycle.councilNamedResults = councilNamedResults;
        lifecycle.contextClipStats = pipeline.contextClipStats;
        lifecycle.trimIncompleteWords = pipeline.trimIncompleteWords;

        // Strip internal-only keys before they reach the provider
        delete mergedParams.max_context_length;

        injectConnectionMetadataFlags(connection, mergedParams, input.chat_id);

        const cached = applyPromptCaching(
          {
            provider: provider.name,
            model: connection.model,
            metadata: connection.metadata,
          },
          { params: mergedParams, messages, tools: inlineTools },
        );
        mergedParams = cached.params;
        messages = cached.messages;
        inlineTools = cached.tools;

        // Per-swipe seed: a regenerate/swipe excludes the whole target message,
        // so the assembled prompt is byte-identical to the previous swipe. With
        // a user-pinned seed (advancedSettings.seed >= 0) that means a
        // seed-honoring backend returns byte-identical tokens every swipe. Offset
        // the seed by the swipe slot so each swipe is reproducible-but-distinct
        // while the first (normal) generation keeps the exact pinned seed. Modulo
        // the int32 ceiling so a seed pinned near the max can't overflow the
        // range some backends validate (the wrap keeps slots distinct).
        if (
          (genType === "regenerate" || genType === "swipe") &&
          typeof mergedParams.seed === "number" &&
          mergedParams.seed >= 0 &&
          typeof lifecycle.targetSwipeIdx === "number"
        ) {
          const MAX_SEED = 2147483647; // int32 max — widely accepted ceiling
          mergedParams.seed =
            (mergedParams.seed + lifecycle.targetSwipeIdx) % MAX_SEED;
        }

        // Use the preset assembly actually selected, including profile overrides.
        const presetId = isNoPresetChat
          ? undefined
          : pipeline.resolvedPreset?.id
            ?? (input.messages ? input.preset_id || connection.preset_id : undefined);
        if (presetId) {
          const presetName = pipeline.resolvedPreset?.name
            ?? (await presetsSvc.getPresetAsync(input.userId, presetId))?.name;
          lifecycle.presetId = presetId;
          if (presetName) lifecycle.presetName = presetName;
        }

        // Final abort checkpoint between assembly completion and runGeneration
        // entry. If the user stopped while prompt assembly was winding down,
        // bail out here instead of emitting GENERATION_STARTED (with breakdown)
        // and then tearing the stream down on the first iter.next() race.
        checkAborted();
        if (editAndSendContext) {
          assertEditAndSendContextTarget(input, editAndSendContext);
        }

        await runGeneration(
          generationId,
          provider,
          apiKey,
          apiUrl,
          connection.model,
          messages,
          mergedParams,
          input.userId,
          input.chat_id,
          lifecycle,
          abortController.signal,
          inlineTools,
          inlineToolDefsByName,
          inlineMembersByToolName,
          inlineWebSearchEnabled,
          councilSettings.toolsSettings.timeoutMs,
          pipeline.assistantPrefill,
          pipeline.assistantReasoningPrefill,
          pipeline.macroEnv,
          pipeline.macroEnvSeed,
        );
      } catch (err: any) {
        if (err?.name === EDIT_AND_SEND_CONTEXT_ERROR_NAME) {
          removeEmptyStagedSwipe();
        }
        // Clean up tracking maps if setup (council, assembly, etc.) fails or is aborted.
        // Only clear the per-chat mapping if it still points at THIS generation —
        // a newer startGeneration on the same chat may have already taken over the
        // chat lock, and wiping it would strand the new generation.
        removeActiveGeneration(generationId);
        clearActiveChatGeneration(input.userId, input.chat_id, generationId);

        // Clean up any pending council retry decision
        clearCouncilRetry(generationId);

        // User aborts and extension-requested cancels both emit stop events so
        // the frontend resets its streaming state.
        const reason: unknown = abortController.signal.reason;
        const timeout = reason instanceof GenerationIdleTimeoutError ? reason : undefined;
        if ((abortController.signal.aborted && !timeout) || err instanceof GenerationCancelledByExtensionError) {
          // Clean up staged message if one was created (sidecar council mode)
          if (stagedMessageId) {
            try {
              chatsSvc.deleteMessage(input.userId, stagedMessageId);
            } catch {
              /* best-effort cleanup */
            }
          }
          pool.stopPool(generationId);
          eventBus.emit(
            EventType.GENERATION_STOPPED,
            {
              generationId,
              chatId: input.chat_id,
              content: "",
            },
            input.userId,
          );
          return;
        }

        if (stagedMessageId) {
          try {
            chatsSvc.deleteMessage(input.userId, stagedMessageId);
          } catch {
            /* best-effort cleanup */
          }
        }

        abortChatBackground(input.userId, input.chat_id);

        const error = timeout ?? err;
        const msg = errorMessage(error);
        const failure = generationFailurePayload(error, msg, lifecycle.connectionName);
        pool.errorPool(generationId, msg, failure);
        eventBus.emit(
          EventType.GENERATION_ENDED,
          {
            generationId,
            chatId: input.chat_id,
            ...failure,
            generationType: lifecycle.generationType,
            frontendSessionId: lifecycle.frontendSessionId,
          },
          input.userId,
        );
      } finally {
        resolveCompletion();
      }
    })().catch((err) => {
      console.error("[generate] Detached generation continuation failed:", err);
      try {
        removeActiveGeneration(generationId);
        clearActiveChatGeneration(input.userId, input.chat_id, generationId);
      } catch { /* best-effort cleanup */ }
      try {
        pool.errorPool(generationId, errorMessage(err));
      } catch { /* best-effort cleanup */ }
      resolveCompletion();
    });

    return { generationId, status: "streaming" };
  } catch (err: any) {
    // Early setup failure (before the async continuation) — connection
    // resolution, character lookup, swipe creation, etc.
    if (stagedMessageId) {
      try {
        chatsSvc.deleteMessage(input.userId, stagedMessageId);
      } catch {
        /* best-effort cleanup */
      }
    }
    // No terminal event is emitted for early setup failures.
    removeEmptyStagedSwipe();
    removeActiveGeneration(generationId);
    clearActiveChatGeneration(input.userId, input.chat_id, generationId);
    resolveCompletion();
    pool.errorPool(generationId, errorMessage(err));
    throw err;
  }
}

/**
 * Dry-run generation: assemble the full prompt (with macro resolution,
 * world info, post-processing, interceptors) but stop before the LLM call.
 * Council is skipped because it is expensive and hits the LLM.
 */
export async function dryRunGeneration(
  input: GenerateInput,
  onPrepared?: (context: PreparedResponseContext) => void,
): Promise<DryRunResult> {
  if (
    input.include_request_messages !== undefined &&
    typeof input.include_request_messages !== "boolean"
  ) {
    throw new Error("include_request_messages must be a boolean");
  }
  input = { ...input, frontendSessionId: getActiveFrontendSession(input.userId) };
  const genType = input.generation_type || "normal";
  const sourceMessages = chatsSvc.getMessages(input.userId, input.chat_id);
  const sourceMessagesById = new Map(
    sourceMessages.map((message) => [message.id, message] as const),
  );
  const dryRunReasoningSettings =
    (await settingsSvc.getSettingAsync(input.userId, "reasoningSettings"))?.value ?? null;

  // No-preset temp chats bypass preset resolution/assertion (same as
  // startGeneration); assembly falls back to raw message mapping.
  const dryRunChat = await chatsSvc.getChatAsync(input.userId, input.chat_id);
  const dryRunIsGroupChat = dryRunChat?.metadata?.group === true;
  const dryRunGroupCharacterIds =
    dryRunIsGroupChat && Array.isArray(dryRunChat?.metadata?.character_ids)
      ? (dryRunChat.metadata.character_ids as string[])
      : [];
  const dryRunTargetCharacterId =
    dryRunIsGroupChat &&
    typeof input.target_character_id === "string" &&
    dryRunGroupCharacterIds.includes(input.target_character_id)
      ? input.target_character_id
      : undefined;
  const isNoPresetChat = isNoPresetChatMetadata(dryRunChat?.metadata);
  if (isNoPresetChat) {
    input.preset_id = undefined;
    input.force_preset_id = false;
  } else if (!input.preset_id) {
    input.preset_id = resolveActivePresetId(input.userId);
  }

  // Resolve persona_id from settings if not provided (same as startGeneration)
  if (!input.persona_id) {
    const activePersonaSetting = await settingsSvc.getSettingAsync(
      input.userId,
      "activePersonaId",
    );
    if (
      activePersonaSetting?.value &&
      typeof activePersonaSetting.value === "string"
    ) {
      input.persona_id = activePersonaSetting.value;
    }
  }

  const connection = resolveChatGenerationConnection(
    input.userId,
    dryRunChat?.metadata,
    input.connection_id,
  );
  input.connection_id = connection.id;
  if (!isNoPresetChat) {
    await presetsSvc.assertUsablePresetAsync(
      input.userId,
      input.preset_id,
      connection.preset_id,
    );
  }
  const { provider } = await resolveProviderAndKey(input.userId, connection.id);

  const dryRunContinueTarget =
    genType === "continue"
      ? input.message_id
        ? sourceMessagesById.get(input.message_id) ?? null
        : [...sourceMessages].reverse().find((message) => !message.is_user) ?? null
      : null;
  const dryRunPresetId = isNoPresetChat ? undefined : input.preset_id || connection.preset_id;
  const dryRunContinueConfiguredPostfix = dryRunPresetId
    ? (await presetsSvc.getPresetAsync(input.userId, dryRunPresetId))?.prompts
        ?.completionSettings?.continuePostfix || ""
    : "";
  const dryRunContinuePostfix = dryRunContinueTarget
    ? resolveContinuePostfix(
        dryRunContinueTarget.content,
        dryRunContinueConfiguredPostfix,
      )
    : undefined;

  const pipeline = await runPromptPipeline({
    frontendSessionId: input.frontendSessionId,
    userId: input.userId,
    chatId: input.chat_id,
    connectionId: input.connection_id,
    model: connection.model,
    presetId: input.preset_id,
    forcePresetId: input.force_preset_id,
    personaId: input.persona_id,
    personaAddonStates: input.persona_addon_states,
    generationType: genType,
    impersonateMode:
      genType === "impersonate"
        ? input.impersonate_mode || "prompts"
        : undefined,
    impersonateInput:
      genType === "impersonate" ? input.impersonate_input : undefined,
    userInput: input.user_input,
    inputMessages: input.messages,
    inputParameters: input.parameters,
    excludeMessageId: input.exclude_message_id,
    continueMessageId: dryRunContinueTarget?.id,
    continuePostfix: dryRunContinuePostfix,
    targetCharacterId: dryRunTargetCharacterId,
    signal: input.signal,
    isDryRun: true,
  });

  // Compute token counts for the breakdown
  let tokenCount: DryRunResult["tokenCount"];
  let chatHistoryTokens: number | undefined;
  if (pipeline.breakdown && pipeline.breakdown.length > 0) {
    try {
      tokenCount = await tokenizerSvc.countBreakdown(
        connection.model,
        pipeline.breakdown,
        pipeline.chatHistoryMessages,
      );
      chatHistoryTokens = sumChatHistoryBreakdownTokens(tokenCount.breakdown);
    } catch {
      // non-fatal: skip token count if tokenizer fails
    }
  }

  // Build ground-truth outbound parameters: strip internal-only keys that
  // never reach the provider, and inject defaults the provider would add.
  const outboundParams = omitDisabledPenalties(pipeline.parameters);
  delete outboundParams.max_context_length;
  delete outboundParams._include_usage;

  // Providers with requiresMaxTokens inject a default when max_tokens is absent
  if (
    provider.capabilities.requiresMaxTokens &&
    outboundParams.max_tokens === undefined
  ) {
    outboundParams.max_tokens =
      provider.capabilities.parameters.max_tokens?.default ?? 4096;
  }

  onPrepared?.({
    env: pipeline.macroEnv ? cloneEnv(pipeline.macroEnv) : undefined,
    model: connection.model,
    presetId: pipeline.resolvedPreset?.id,
    characterId: dryRunTargetCharacterId ?? dryRunChat?.character_id ?? undefined,
    before: readVariableValues(dryRunChat?.metadata ?? {}),
    revision: dryRunChat?.metadata?._swipe_variable_state?.revision ?? null,
    prefill: pipeline.assistantPrefill ?? "",
    reasoningPrefill: pipeline.assistantReasoningPrefill ?? "",
    trimIncompleteWords: pipeline.trimIncompleteWords === true,
  });
  return {
    // The dry-run viewer is display-only and assumes string content. Flatten
    // multimodal parts (image/audio/tool) to placeholder-annotated strings so
    // multipart turns don't crash the frontend (TypeError: e.replace is not a
    // function) when a chat message carries an attachment. Emit structured
    // non-text part counts alongside the flattened content so the viewer can
    // badge media-bearing turns without having to re-parse placeholder text.
    // When the source chat message preserved reasoning separately, attach it
    // alongside the flattened content so the viewer can show both. Token
    // counts come from the breakdown above, which is already computed from the
    // real parts.
    messages: buildDryRunDisplayMessages(
      pipeline.messages,
      sourceMessagesById,
      dryRunReasoningSettings,
    ),
    ...(input.include_request_messages ? { request_messages: pipeline.messages } : {}),
    breakdown: omitChatHistoryBreakdownEntries(pipeline.breakdown || []),
    parameters: outboundParams,
    assistantPrefill: pipeline.assistantPrefill,
    ...(input.force_preset_id ? { variable_state: {
      local: Object.fromEntries(pipeline.macroEnv?.variables.local ?? []),
      global: Object.fromEntries(pipeline.macroEnv?.variables.global ?? []),
      chat: Object.fromEntries(pipeline.macroEnv?.variables.chat ?? []),
      prompt_selections: pipeline.macroEnv?.extra.promptVariableSelections as Record<string, string[]> | undefined,
      prompt_defaults: Object.fromEntries(Object.entries(pipeline.macroEnv?.extra.promptVariableDefaults ?? {}).map(([key, value]) => [key, String(value)])),
    } } : {}),
    model: connection.model,
    provider: provider.name,
    tokenCount: omitChatHistoryTokenBreakdown(tokenCount),
    chatHistoryTokens,
    worldInfoStats: pipeline.worldInfoStats,
    memoryStats: pipeline.memoryStats,
    databankStats: pipeline.databankStats,
    contextClipStats: pipeline.contextClipStats,
  };
}

async function runGeneration(
  generationId: string,
  provider: import("../llm/provider").LlmProvider,
  apiKey: string,
  apiUrl: string,
  model: string,
  messages: LlmMessage[],
  parameters: GenerationParameters,
  userId: string,
  chatId: string,
  lifecycle: GenerationLifecycle,
  signal: AbortSignal,
  tools?: ToolDefinition[],
  inlineToolDefsByName?: Map<string, RuntimeCouncilToolDefinition>,
  inlineMembersByToolName?: Map<string, CouncilMember>,
  inlineWebSearchEnabled = false,
  inlineToolTimeoutMs?: number,
  assistantPrefill?: string,
  assistantReasoningPrefill?: string,
  macroEnv?: import("../macros/types").MacroEnv,
  macroEnvSeed?: import("../macros/types").MacroEnv,
): Promise<void> {
  // GENERATION_STARTED was already emitted when the pool entry was created
  // (before assembly). Once the provider stream is live, emit a lighter
  // progress event with the resolved breakdown metadata.
  // Pool status transitions to 'streaming' when the first actual token arrives
  // so that reconnecting clients see 'assembling' while waiting for TTFT.
  pool.setPoolStatus(generationId, "waiting");
  pool.markStreamingStarted(generationId);

  type PendingStreamSegment = {
    token: string;
    type?: "reasoning";
    // seq is the tokenSeq of the LAST token merged into this segment; startSeq
    // is the FIRST. Retained for Spindle extensions and stale (pre-refresh)
    // clients; the frontend now reconciles via `offset` instead.
    seq: number;
    startSeq: number;
    // Char position of this segment's first token within the cumulative pool
    // buffer for its stream type (content or reasoning). Lets clients dedupe
    // exactly against recovery snapshots (slice off the overlap) and detect
    // gaps (offset ahead of local buffer → re-poll immediately).
    offset: number;
  };

  const streamTopic = `stream:${userId}:${chatId}`;
  const STREAM_EMIT_INTERVAL_MS = 40;
  const STREAM_EMIT_MAX_CHARS = 768;
  let pendingStreamSegments: PendingStreamSegment[] = [];
  let pendingStreamChars = 0;
  let streamFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStreamFlushAt = 0;

  function flushPendingStreamSegments(): void {
    if (streamFlushTimer) {
      clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
    if (pendingStreamSegments.length === 0) return;

    const segments = pendingStreamSegments;
    pendingStreamSegments = [];
    pendingStreamChars = 0;
    lastStreamFlushAt = Date.now();

    for (const segment of segments) {
      eventBus.emit(
        EventType.STREAM_TOKEN_RECEIVED,
        {
          generationId,
          chatId,
          token: segment.token,
          ...(segment.type ? { type: segment.type } : {}),
          seq: segment.seq,
          startSeq: segment.startSeq,
          offset: segment.offset,
        },
        userId,
        { topic: streamTopic },
      );
    }
  }

  function schedulePendingStreamFlush(): void {
    if (streamFlushTimer) return;
    // Leading-edge after idle: if the last flush is older than the emit
    // interval, fire immediately (delay 0) instead of holding the buffer the
    // full interval. Takes ~40ms off TTFT and off every quiet-period
    // resumption (reasoning→content transitions) without raising the steady
    // emit rate.
    const elapsed = Date.now() - lastStreamFlushAt;
    const delay = Math.max(0, STREAM_EMIT_INTERVAL_MS - elapsed);
    streamFlushTimer = setTimeout(() => {
      flushPendingStreamSegments();
    }, delay);
  }

  function queueStreamSegment(token: string, seq: number, offset: number, type?: "reasoning"): void {
    const previous = pendingStreamSegments[pendingStreamSegments.length - 1];
    if (previous && previous.type === type) {
      previous.token += token;
      previous.seq = seq;
    } else {
      pendingStreamSegments.push({ token, seq, startSeq: seq, offset, ...(type ? { type } : {}) });
    }

    pendingStreamChars += token.length;
    if (pendingStreamChars >= STREAM_EMIT_MAX_CHARS) {
      flushPendingStreamSegments();
      return;
    }

    schedulePendingStreamFlush();
  }

  eventBus.emit(
    EventType.GENERATION_IN_PROGRESS,
    {
      generationId,
      chatId,
      model,
      targetMessageId: lifecycle.targetMessageId,
      targetSwipeId: lifecycle.streamingSwipeId,
      backgroundSwipe: lifecycle.backgroundSwipe,
      characterId: lifecycle.targetCharacterId,
      characterName: lifecycle.characterName,
      contextClipStats: lifecycle.contextClipStats,
    },
    userId,
  );

  let fullContent = "";
  let fullReasoning = "";
  const poolEntry = pool.getPoolEntry(generationId);
  let lastProviderContentAt: number | undefined;
  const trimIncompleteWords = lifecycle.trimIncompleteWords === true;
  let responseBehaviorOptions:
    | {
        source: "response_backend";
        previousContent?: string;
      }
    | undefined;
  const getResponseBehaviorOptions = () => {
    if (responseBehaviorOptions) return responseBehaviorOptions;
    const beforeMessageId =
      lifecycle.continueMessageId
      ?? lifecycle.targetMessageId
      ?? lifecycle.stagedMessageId;
    const previousContent = chatsSvc.getPreviousSameRoleContent(
      userId,
      chatId,
      false,
      beforeMessageId,
    );
    responseBehaviorOptions = {
      source: "response_backend",
      ...(previousContent !== undefined ? { previousContent } : {}),
    };
    return responseBehaviorOptions;
  };
  const responseOptionsFor = (scripts: readonly { metadata?: Record<string, any> }[]) =>
    regexScriptsSvc.hasRegexMatchAction(scripts, "repeat_back")
      ? getResponseBehaviorOptions()
      : { source: "response_backend" as const };

  let streamUsage: GenerationUsage | undefined;
  let finishReason: string | undefined;
  let stopDetails: GenerationResponse["stop_details"];
  let stopSequence: string | null | undefined;
  const stopMetadata = () => ({
    ...(finishReason ? { finish_reason: finishReason } : {}),
    ...(stopDetails !== undefined ? { stop_details: stopDetails } : {}),
    ...(stopSequence !== undefined ? { stop_sequence: stopSequence } : {}),
  });
  let reasoningStartedAt = 0;
  let reasoningDurationMs = 0;
  // Keep the provider-native carrier independently from the text shown in the
  // Reasoning tab. `fullReasoning` also contains parsed CoT, which must never
  // be replayed as API reasoning on a later assistant history turn.
  let nativeReasoningContent = "";
  let nativeThinkingBlocks: LlmThinkingBlock[] | undefined;
  let nativeReasoningDetails: Record<string, unknown>[] | undefined;
  let nativeThoughtSignature: string | undefined;

  function storedReasoningCarrier(): Record<string, unknown> | undefined {
    if (nativeThinkingBlocks?.length) {
      return { type: "thinking_blocks", blocks: nativeThinkingBlocks };
    }
    if (nativeReasoningDetails?.length) {
      return { type: "reasoning_details", details: nativeReasoningDetails, provider: provider.name, model };
    }
    if (nativeThoughtSignature) {
      return { type: "gemini_thought_signature", signature: nativeThoughtSignature };
    }
    if (nativeReasoningContent) {
      return { type: "reasoning_content", content: nativeReasoningContent };
    }
    return undefined;
  }

  // ── Guided CoT detection ───────────────────────────────────────────
  // When autoParse is enabled, detect the user's configured reasoning
  // prefix/suffix in the content stream. Separates guided CoT (prompt-
  // engineered reasoning tags) into fullReasoning + reasoning WS events,
  // keeping fullContent clean. Native provider reasoning (chunk.reasoning)
  // bypasses this — it's already separated at the provider level.
  const reasoningSetting = await settingsSvc.getSettingAsync(userId, "reasoningSettings");
  const cotAutoParse = reasoningSetting?.value?.autoParse === true;
  const cotDelimiters = resolveReasoningDelimiters(reasoningSetting?.value);
  const cotParser = new GuidedReasoningStreamParser(
    cotDelimiters,
    cotAutoParse,
  );
  let hasDelimitedReasoning = false;

  function emitContentToken(text: string) {
    if (!text) return;
    if (reasoningStartedAt && !reasoningDurationMs) {
      reasoningDurationMs = Date.now() - reasoningStartedAt;
    }
    fullContent += text;
    const appended = pool.appendPoolContent(generationId, text);
    queueStreamSegment(text, appended.seq, appended.offset);
  }

  function emitReasoningToken(text: string) {
    if (!text) return;
    if (!reasoningStartedAt) reasoningStartedAt = Date.now();
    fullReasoning += text;
    const appended = pool.appendPoolReasoning(generationId, text);
    queueStreamSegment(text, appended.seq, appended.offset, "reasoning");
  }

  function processContentToken(token: string, receivedAt?: number) {
    const parsed = cotParser.push(token);
    if (parsed.reasoning) {
      if (receivedAt != null) hasDelimitedReasoning = true;
      emitReasoningToken(parsed.reasoning);
    }
    // Some providers send structural whitespace in content while they are
    // still reasoning. Start response throughput when visible text arrives.
    if (/\S/.test(parsed.content) && receivedAt != null && poolEntry && poolEntry.firstContentTokenAt == null) {
      poolEntry.firstContentTokenAt = receivedAt;
    }
    if (parsed.content) emitContentToken(parsed.content);
  }

  function flushCotBuffers() {
    const parsed = cotParser.flush();
    if (parsed.reasoning) {
      if (lastProviderContentAt != null) hasDelimitedReasoning = true;
      emitReasoningToken(parsed.reasoning);
    }
    if (/\S/.test(parsed.content) && lastProviderContentAt != null && poolEntry && poolEntry.firstContentTokenAt == null) {
      poolEntry.firstContentTokenAt = lastProviderContentAt;
    }
    if (parsed.content) emitContentToken(parsed.content);
  }

  // Persist whatever was streamed before termination. Shared between user-
  // initiated abort and mid-stream errors (e.g. socket close) so the UI never
  // loses content that the user already saw. Routes to the same targets the
  // success path uses (regen swipe, continue merge, staged slot, or new row).
  function refreshVariableTarget(): void {
    if (!lifecycle.variableStateId) return;
    const message = chatsSvc.getMessage(userId, lifecycle.variableMessageId!);
    const records = message?.extra.variableStateBySwipe as Array<{ id: string } | null> | undefined;
    const index = records?.findIndex(record => record?.id === lifecycle.variableStateId) ?? -1;
    if (index < 0 || index >= message!.swipes.length) throw new Error("The generation's target swipe was deleted");
    lifecycle.streamingSwipeId = index;
    if (lifecycle.targetSwipeIdx !== undefined) lifecycle.targetSwipeIdx = index;
    if (poolEntry) poolEntry.targetSwipeId = index;
  }

  async function attachDeferredVariableState(messageId: string): Promise<void> {
    if (!lifecycle.variableStateSeed || lifecycle.variableStateId) return;
    lifecycle.streamingSwipeId ??= 0;
    lifecycle.variableStateId = chatsSvc.prepareNativeSwipeVariables(userId, chatId, messageId,
      lifecycle.streamingSwipeId, lifecycle.variableStateSeed);
    lifecycle.variableMessageId = messageId;
    if (lifecycle.variableStateId && lifecycle.deferredChatVariables) {
      await chatsSvc.mergeChatMetadataAsync(userId, chatId, {}, { variableSource: {
        messageId, stateId: lifecycle.variableStateId, values: { chat: lifecycle.deferredChatVariables }, replaceScopes: ["chat"],
      } });
      lifecycle.deferredChatVariables = undefined;
    }
    refreshVariableTarget();
  }

  async function persistPartialContent(): Promise<{
    messageId?: string;
    content: string;
  }> {
    flushCotBuffers();
    let closedContent = closeUnterminatedReasoningTags(userId, fullContent);
    if (useStreaming && trimIncompleteWords) {
      closedContent = trimIncompleteStreamTail(closedContent);
    }

    const responseScripts = regexScriptsSvc.getActiveScripts(userId, {
      characterId: lifecycle.targetCharacterId,
      chatId,
      target: "response",
    });
    ({ content: closedContent, reasoning: fullReasoning } = await processResponseText(
      closedContent, fullReasoning, responseScripts, macroEnv, responseOptionsFor(responseScripts),
    ));
    refreshVariableTarget();
    const carrier = storedReasoningCarrier();

    let messageId: string | undefined;
    if (lifecycle.targetMessageId && lifecycle.targetSwipeIdx != null) {
      const updated = chatsSvc.updateSwipe(
        userId,
        lifecycle.targetMessageId,
        lifecycle.targetSwipeIdx,
        closedContent,
      );
      messageId = updated?.id ?? lifecycle.targetMessageId;
      if (fullReasoning || carrier) {
        // Target the regenerated swipe, not the displayed one (the user may have
        // navigated away mid-stream before stopping).
        chatsSvc.setSwipeScopedExtra(
          userId,
          lifecycle.targetMessageId,
          lifecycle.streamingSwipeId,
          {
            ...(fullReasoning ? { reasoning: fullReasoning } : {}),
            ...(carrier ? { reasoningCarrier: carrier } : {}),
          },
        );
      }
    } else if (lifecycle.stagedMessageId) {
      if (!closedContent && !fullReasoning && !carrier) {
        try {
          chatsSvc.deleteMessage(userId, lifecycle.stagedMessageId);
        } catch {
          /* best-effort cleanup */
        }
        return { content: closedContent };
      }

      const existingStagedExtra =
        chatsSvc.getMessage(userId, lifecycle.stagedMessageId)?.extra || {};
      const partialExtra =
        fullReasoning || carrier
          ? {
              ...existingStagedExtra,
              ...(fullReasoning ? { reasoning: fullReasoning } : {}),
              ...(carrier ? { reasoningCarrier: carrier } : {}),
            }
          : existingStagedExtra;
      chatsSvc.updateMessage(userId, lifecycle.stagedMessageId, {
        content: closedContent,
        ...(lifecycle.variableStateId ? { contentSwipeId: lifecycle.streamingSwipeId } : {}),
        ...(Object.keys(partialExtra).length > 0
          ? { extra: partialExtra }
          : {}),
        skipCouncilCacheInvalidation: true,
        finalizesStaged: true,
      });
      messageId = lifecycle.stagedMessageId;
    } else if (lifecycle.continueMessageId && (closedContent || fullReasoning || carrier)) {
      const combined =
        (lifecycle.continueOriginalContent ?? "") +
        (lifecycle.continuePostfix ?? "") +
        closedContent;
      // Append onto the continued swipe (not the displayed one, in case the user
      // navigated away before stopping).
      chatsSvc.updateMessage(userId, lifecycle.continueMessageId, {
        content: combined,
        contentSwipeId: lifecycle.streamingSwipeId,
        skipCouncilCacheInvalidation: true,
      });
      if (fullReasoning || carrier) {
        chatsSvc.setSwipeScopedExtra(
          userId,
          lifecycle.continueMessageId,
          lifecycle.streamingSwipeId,
          {
            ...(fullReasoning ? { reasoning: fullReasoning } : {}),
            ...(carrier ? { reasoningCarrier: carrier } : {}),
          },
        );
      }
      messageId = lifecycle.continueMessageId;
    } else if (lifecycle.impersonateDraft) {
      // Impersonate draft: do not persist the partial content as a message.
      // The streamed text is already in the frontend's input box.
    } else if (closedContent || fullReasoning || carrier) {
      const isImpersonate = lifecycle.generationType === "impersonate";
      const extra: Record<string, any> = {};
      if (isImpersonate && lifecycle.personaId)
        extra.persona_id = lifecycle.personaId;
      if (!isImpersonate && lifecycle.targetCharacterId)
        extra.character_id = lifecycle.targetCharacterId;
      if (fullReasoning) extra.reasoning = fullReasoning;
      if (!isImpersonate && carrier) extra.reasoningCarrier = carrier;
      const created = chatsSvc.createMessage(
        chatId,
        {
          is_user: isImpersonate,
          name: isImpersonate
            ? lifecycle.personaName || "User"
            : lifecycle.characterName,
          content: closedContent,
          extra: Object.keys(extra).length > 0 ? extra : undefined,
        },
        userId,
      );
      messageId = created.id;
    }

    if (messageId && lifecycle.generationType !== "impersonate") {
      await attachDeferredVariableState(messageId);
      const saved = chatsSvc.getMessage(userId, messageId);
      const savedContent = saved?.swipes[lifecycle.streamingSwipeId ?? saved.swipe_id] ?? closedContent;
      chatsSvc.setSwipeScopedExtra(userId, messageId, lifecycle.streamingSwipeId, {
        promptActivation: makePromptActivationSource(savedContent, lifecycle.presetId, false),
        generationOutcome: finishReason ? stopMetadata() : null,
        ...(streamUsage ? { usage: streamUsage } : {}),
      });
    }
    return { messageId, content: closedContent };
  }

  // Route the assistant prefill ("Start Reply With") through the CoT detection
  // state machine before the model's stream begins. The model continues *after*
  // the prefill, so the prefill text is not included in the model's output —
  // we still need to surface it to the frontend and include it in the saved
  // content/reasoning. Running it through processContentToken ensures that if
  // the prefill is (or starts with) the configured reasoning prefix, it's
  // classified as reasoning from the first token instead of leaking into the
  // content bubble and then being re-extracted by the post-parse safety net.
  if (assistantReasoningPrefill) {
    emitReasoningToken(assistantReasoningPrefill);
  }
  if (assistantPrefill) {
    processContentToken(assistantPrefill);
  }

  // Prefill is explicitly authored and complete by definition. Only the
  // provider-produced tail is eligible for incomplete-word trimming.
  const assistantPrefillContentLength = fullContent.length;
  const trimIncompleteStreamTail = (content: string): string =>
    content.slice(0, assistantPrefillContentLength) +
    trimIncompleteTrailingWord(content.slice(assistantPrefillContentLength));

  // Determine streaming mode from _streaming parameter (defaults to true)
  const useStreaming = parameters._streaming !== false;
  delete parameters._streaming;

  // Record streaming mode on the pool entry for metrics
  if (poolEntry) poolEntry.wasStreaming = useStreaming;

  // Keep Bun's socket idle timer above the chat watchdog's 30-minute budget
  // so the generation can report a timeout and save any partial output first.
  const providerIdleTimeoutMs = 45 * 60_000;

  let emittedStopped = false;
  try {
    const inlineMcpTimeoutMs = tools?.length
      ? inlineToolTimeoutMs ?? getCouncilSettings(userId).toolsSettings.timeoutMs
      : 30_000;
    const accountRoundLimit = tools?.length
      ? (await settingsSvc.getSettingAsync(userId, INLINE_TOOL_ROUND_LIMIT_SETTING))?.value
      : null;
    const toolRoundLimit = isAccountInlineToolRoundLimit(accountRoundLimit)
      ? accountRoundLimit
      : DEFAULT_INLINE_TOOL_ROUND_LIMIT;
    let generationMessages = messages;

    // Providers that round-trip reasoning across tool calls (DeepSeek thinking
    // mode, etc.) get a native tool_use/tool_result continuation so the model
    // can keep reasoning between tool calls — interleaved thinking. Everything
    // else keeps the legacy text continuation (and providers like Anthropic
    // would *break* on structured tool_use without their thinking blocks, so
    // they must stay on the legacy path until their carrier is wired).
    const interleavedStructured =
      !!tools?.length && provider.capabilities.interleavedThinking === true;
    let inlineWebSearchUsed = false;

    // The budget counts tool execution rounds. The model gets another request
    // with the results of the last permitted round and its native tool history.
    for (let inlineRound = 0; inlineRound <= toolRoundLimit; inlineRound++) {
      finishReason = undefined;
      stopDetails = undefined;
      stopSequence = undefined;
      // fullContent/fullReasoning accumulate across rounds for the final
      // persisted message; capture the start offsets so we can slice out just
      // this round's delta for the continuation we feed back to the provider.
      const roundContentStart = fullContent.length;
      const roundReasoningStart = fullReasoning.length;
      let pendingToolCalls: ToolCallResult[] | undefined;
      // Provider-native reasoning blocks (Anthropic thinking blocks with
      // signatures) captured this round, replayed on the structured continuation.
      let pendingThinkingBlocks: LlmThinkingBlock[] | undefined;
      // OpenRouter reasoning_details captured this round, replayed likewise.
      let pendingReasoningDetails: Record<string, unknown>[] | undefined;
      let pendingThoughtSignature: string | undefined;

      // Non-streaming path: call generate() once, then synthesize a single-chunk stream.
      // Each tool round gets one provider attempt; failures surface without retries.
      //
      // The scheduler lease wraps the provider stream rather than the whole
      // tool loop: interactive chat preempts background cleanup, and the GPU is
      // released while tools run between rounds.
      setActiveGenerationWaitingForInference(generationId, true);
      const stream: AsyncGenerator<StreamChunk, void, unknown> = withInferenceLeaseStream(
        {
          userId,
          endpoint: apiUrl,
          requestClass: "interactive",
          purpose: "chat",
          signal,
        },
        (lease) => {
          setActiveGenerationWaitingForInference(generationId, false);
          const leasedSignal = withLeaseAbort(signal, lease);
          return useStreaming
            ? provider.generateStream(apiKey, apiUrl, {
                providerIdleTimeoutMs,
                onProviderRequest: lifecycle.onProviderRequest,
                messages: prepareInlineWebSearchMessagesForProvider(generationMessages),
                model,
                parameters,
                stream: true,
                tools,
                signal: leasedSignal,
              })
            : (async function* () {
                const result = await provider.generate(apiKey, apiUrl, {
                  providerIdleTimeoutMs,
                  onProviderRequest: lifecycle.onProviderRequest,
                  messages: prepareInlineWebSearchMessagesForProvider(generationMessages),
                  model,
                  parameters,
                  stream: false,
                  tools,
                  signal: leasedSignal,
                });
                yield {
                  token: result.content,
                  reasoning: result.reasoning,
                  finish_reason: result.finish_reason,
                  stop_details: result.stop_details,
                  stop_sequence: result.stop_sequence,
                  tool_calls: result.tool_calls,
                  thinking_blocks: result.thinking_blocks,
                  reasoning_details: result.reasoning_details,
                  thought_signature: result.thought_signature,
                  usage: result.usage,
                };
              })();
        },
      );

      const iter = stream[Symbol.asyncIterator]();

      // Drive the iterator manually so each `.next()` can be raced against the
      // abort signal. Streaming providers forward aborts only until response
      // headers arrive (so preflight stops cancel the upstream request), then
      // switch to user-space read cancellation to avoid Bun's mid-stream abort
      // crash on Windows.
      const maybeYieldDuringStream = createCooperativeYielder(32, signal);
      try {
        while (true) {
          let result: IteratorResult<StreamChunk, void>;
          try {
            result = await raceWithSignal(iter.next(), signal);
          } catch (err) {
            // Close the generator on abort or provider failure, then let the
            // outer catch surface the error and persist any partial output.
            try {
              await iter.return?.(undefined);
            } catch {
              /* best-effort */
            }
            throw err;
          }
          if (result.done) {
            if (poolEntry && !signal.aborted) poolEntry.responseStoppedAt = Date.now();
            break;
          }
          const chunk = result.value;
          const receivedAt = Date.now();

          if (signal.aborted) {
            if (signal.reason instanceof GenerationIdleTimeoutError) throw signal.reason;
            const persisted = await persistPartialContent();
            flushPendingStreamSegments();
            pool.stopPool(generationId);
            eventBus.emit(
              EventType.GENERATION_STOPPED,
              { generationId, chatId, content: persisted.content },
              userId,
            );
            emittedStopped = true;
            try {
              await iter.return?.(undefined);
            } catch {
              /* best-effort */
            }
            break;
          }

          // The generation watchdog is based on upstream token activity, not
          // total request age. Count reasoning as well as visible content: both
          // are streamed model output and demonstrate the provider is healthy.
          if (chunk.reasoning || chunk.token) {
            touchActiveGeneration(generationId);
            if (poolEntry && poolEntry.firstTokenAt == null) poolEntry.firstTokenAt = receivedAt;
          }

          // Emit reasoning tokens (provider thinking/extended thinking)
          if (chunk.reasoning) {
            if (!reasoningStartedAt) reasoningStartedAt = Date.now();
            fullReasoning += chunk.reasoning;
            nativeReasoningContent += chunk.reasoning;
            const appended = pool.appendPoolReasoning(generationId, chunk.reasoning);
            queueStreamSegment(chunk.reasoning, appended.seq, appended.offset, "reasoning");
          }

          if (chunk.token) {
            lastProviderContentAt = receivedAt;
            processContentToken(chunk.token, receivedAt);
          }

          if (chunk.tool_calls) {
            pendingToolCalls = chunk.tool_calls;
          }

          if (chunk.thinking_blocks) {
            pendingThinkingBlocks = chunk.thinking_blocks;
            nativeThinkingBlocks = [
              ...(nativeThinkingBlocks ?? []),
              ...chunk.thinking_blocks,
            ];
          }

          if (chunk.reasoning_details) {
            pendingReasoningDetails = chunk.reasoning_details;
            nativeReasoningDetails = [
              ...(nativeReasoningDetails ?? []),
              ...chunk.reasoning_details,
            ];
          }

          if (chunk.thought_signature) {
            pendingThoughtSignature = chunk.thought_signature;
            nativeThoughtSignature = chunk.thought_signature;
          }

          // Capture provider usage data (token counts) from the stream
          if (chunk.usage) {
            streamUsage = chunk.usage;
          }
          if (chunk.stop_details !== undefined) stopDetails = chunk.stop_details;
          if (chunk.stop_sequence !== undefined) stopSequence = chunk.stop_sequence;

          await maybeYieldDuringStream();

          if (chunk.finish_reason) {
            finishReason = chunk.finish_reason;
            if (poolEntry) poolEntry.responseStoppedAt = Math.max(chunk.stopReceivedAt ?? receivedAt, lastProviderContentAt ?? 0);
            await iter.return?.(undefined);
            break;
          }
        }
      } finally {
        setActiveGenerationWaitingForInference(generationId, false);
        // Abandoning the leased iterator without closing it would hold the
        // interactive admission lease forever. This runs on normal completion,
        // provider errors, and consumer throws such as Stop firing inside the
        // cooperative yielder.
        try {
          await iter.return?.(undefined);
        } catch {
          /* best-effort */
        }
      }

      if (signal.aborted) {
        break;
      }

      // A terminal API response can still be incomplete. Route these outcomes
      // through the existing partial-save/error UI before executing any tools.
      const stopError = describeGenerationStop(finishReason, stopDetails);
      if (stopError) {
        throw new ProviderRequestError({
          provider: provider.displayName,
          operation: "generation",
          code: stopDetails?.type === "failed"
            ? stopDetails.category || finishReason
            : finishReason,
          detail: stopError,
          retryable: false,
        });
      }

      if (inlineRound === toolRoundLimit) {
        if (pendingToolCalls?.length || finishReason === "tool_calls") {
          throw new Error(`The model requested another tool call after reaching the inline tool round limit (${toolRoundLimit}). You can change Max tool rounds in Settings → MCP Servers.`);
        }
        break;
      }

      // This round's freshly-streamed deltas (not the cross-round accumulation).
      const roundContent = fullContent.slice(roundContentStart);
      const roundReasoning = fullReasoning.slice(roundReasoningStart);

      // Reconstruct the full assistant output including any guided CoT
      // reasoning block so the model sees its own <think>...</think> on
      // continuation rounds and doesn't re-enter the planning phase. This text
      // rendering is used for the legacy continuation and as the context
      // summary handed to extension tools during execution.
      const fullAssistantOutput = fullReasoning
        ? `${cotDelimiters.prefix}${fullReasoning}${cotDelimiters.suffix}\n${fullContent}`
        : fullContent;

      const inlineContextMessages = [
        ...generationMessages,
        ...(fullAssistantOutput
          ? [{ role: "assistant", content: fullAssistantOutput } satisfies LlmMessage]
          : []),
      ];

      const inlineCouncilResults =
        pendingToolCalls?.length && inlineToolDefsByName
          ? await executeInlineCouncilToolCalls(
              userId,
              pendingToolCalls,
              inlineMcpTimeoutMs,
              inlineToolDefsByName,
              inlineMembersByToolName,
              inlineContextMessages,
              inlineWebSearchEnabled && !inlineWebSearchUsed,
            )
          : [];

      if (inlineCouncilResults.length === 0) {
        break;
      }

      const inlineWebSearchContexts = inlineCouncilResults
        .flatMap((result) => result.inlineWebSearchContext
          ? [formatInlineWebSearchContext(result.inlineWebSearchContext)]
          : []);
      if (inlineCouncilResults.some((result) => result.isInlineWebSearch)) {
        inlineWebSearchUsed = true;
      }

      // Prefer explicit {{webSearchContext}} slots captured from preset blocks.
      // If none exist, retain the safe end-of-context fallback from phase one.
      const manualPlacement = inlineWebSearchContexts.length > 0
        ? applyInlineWebSearchContextSlots(generationMessages, inlineWebSearchContexts.join("\n\n"))
        : { messages: generationMessages, placed: false };

      // Native tool-result protocols require the matching user tool_result to
      // immediately follow the assistant tool_use. When no manual slot exists,
      // put the bounded context in that result for structured providers; legacy
      // continuations retain the separate system-context fallback below.
      const manuallyPlacedResults = manualPlacement.placed
        ? inlineCouncilResults.map((result) => result.inlineWebSearchContext
          ? {
            ...result,
            result: "Web search completed. Retrieved reference context has been placed in the preset's webSearchContext slot.",
          }
          : result)
        : inlineCouncilResults;
      const continuationResults = interleavedStructured && !manualPlacement.placed
        ? inlineCouncilResults.map((result) => result.inlineWebSearchContext
          ? { ...result, result: formatInlineWebSearchContext(result.inlineWebSearchContext) }
          : result)
        : manuallyPlacedResults;

      generationMessages = [
        ...manualPlacement.messages,
        ...buildInlineToolContinuation({
          structured: interleavedStructured,
          legacyAssistantOutput: fullAssistantOutput,
          roundContent,
          roundReasoning,
          toolCalls: pendingToolCalls ?? [],
          results: continuationResults,
          thinkingBlocks: pendingThinkingBlocks,
          reasoningDetails: pendingReasoningDetails,
          thoughtSignature: pendingThoughtSignature,
        }),
        ...(!interleavedStructured && !manualPlacement.placed
          ? inlineWebSearchContexts.map((content) => ({ role: "system", content } satisfies LlmMessage))
          : []),
      ];
    }

    if (signal.reason instanceof GenerationIdleTimeoutError) throw signal.reason;

    // Clean exit after abort — the stream may have returned done:true via
    // readWithAbort without ever re-entering the for-await body, so the
    // in-loop STOPPED emission above never fired. Emit now so the frontend
    // gets its completion signal and can unblock its streaming UI.
    if (signal.aborted && !emittedStopped) {
      const persisted = await persistPartialContent();
      pool.stopPool(generationId);
      eventBus.emit(
        EventType.GENERATION_STOPPED,
        { generationId, chatId, content: persisted.content },
        userId,
      );
      emittedStopped = true;
    }

    if (!signal.aborted) {
      // Flush any remaining CoT detection buffers before saving
      flushCotBuffers();

      // Post-parse: extract any reasoning tags that slipped through streaming
      // detection. Handles edge cases where prefix/suffix split across chunks
      // in ways the streaming state machine didn't catch, and ensures the
      // saved message content is always clean of reasoning tag markup.
      {
        if (cotAutoParse) {
          const extracted = extractDelimitedReasoning(
            fullContent,
            cotDelimiters,
          );
          if (extracted.reasoning) {
            hasDelimitedReasoning = true;
            fullContent = extracted.cleaned;
            fullReasoning =
              (fullReasoning ? fullReasoning + "\n" : "") + extracted.reasoning;
          }
        }
      }

      // Throughput counts provider-produced response text, before authored
      // prefill, tail trimming, regex rewrites, or formatting can affect it.
      const responseContentForMetrics = fullContent.slice(assistantPrefillContentLength);

      if (useStreaming && trimIncompleteWords) {
        fullContent = trimIncompleteStreamTail(fullContent);
      }

      // Capture the complete, combined source before response regex can hide control blocks.
      const preserveActivationSource = lifecycle.presetId && (await regexScriptsSvc.getPresetActivationScriptsAsync(
        userId, lifecycle.presetId, { chatId, characterId: lifecycle.targetCharacterId },
      )).some((script) => readPromptActivation(script.metadata)?.source === "ai_output");
      const activationSource = preserveActivationSource
        ? (lifecycle.continueMessageId
          ? (lifecycle.continueOriginalContent ?? "") + (lifecycle.continuePostfix ?? "") + fullContent
          : fullContent)
        : undefined;

      // Apply regex scripts (response target) to completed content
      {
        const responseScripts = regexScriptsSvc.getActiveScripts(userId, {
          characterId: lifecycle.targetCharacterId,
          chatId,
          target: "response",
        });
        ({ content: fullContent, reasoning: fullReasoning } = await processResponseText(
          fullContent, fullReasoning, responseScripts, macroEnv, responseOptionsFor(responseScripts),
        ));
      }

      refreshVariableTarget();
      let messageId: string | undefined;

      if (lifecycle.targetMessageId && lifecycle.targetSwipeIdx != null) {
        // Regenerate: fill in the blank swipe that was created at generation start
        const updated = chatsSvc.updateSwipe(
          userId,
          lifecycle.targetMessageId,
          lifecycle.targetSwipeIdx,
          fullContent,
        );
        messageId = updated?.id ?? lifecycle.targetMessageId;
      } else if (lifecycle.continueMessageId) {
        // Continue: append generated text to existing assistant message,
        // inserting the continuePostfix separator (e.g. newline, double newline).
        // Target the continued swipe explicitly — the user may have navigated to a
        // different swipe while this streamed. Reasoning is persisted by the shared
        // swipe-scoped extra write below.
        const combined =
          (lifecycle.continueOriginalContent ?? "") +
          (lifecycle.continuePostfix ?? "") +
          fullContent;
        const updated = chatsSvc.updateMessage(
          userId,
          lifecycle.continueMessageId,
          {
            content: combined,
            contentSwipeId: lifecycle.streamingSwipeId,
            skipCouncilCacheInvalidation: true,
          },
        );
        messageId = updated?.id ?? lifecycle.continueMessageId;
      } else if (lifecycle.stagedMessageId) {
        // Staged (sidecar council): update the pre-created empty message
        // Merge with existing extra to preserve character_id etc. set during staging
        const existingStagedExtra =
          chatsSvc.getMessage(userId, lifecycle.stagedMessageId)?.extra || {};
        const stagedExtra = fullReasoning
          ? { ...existingStagedExtra, reasoning: fullReasoning }
          : Object.keys(existingStagedExtra).length > 0
            ? existingStagedExtra
            : undefined;
        chatsSvc.updateMessage(userId, lifecycle.stagedMessageId, {
          content: fullContent,
          ...(lifecycle.variableStateId ? { contentSwipeId: lifecycle.streamingSwipeId } : {}),
          ...(stagedExtra ? { extra: stagedExtra } : {}),
          skipCouncilCacheInvalidation: true,
          finalizesStaged: true,
        });
        messageId = lifecycle.stagedMessageId;
      } else if (lifecycle.impersonateDraft) {
        // Impersonate draft: tokens were streamed to the frontend but we do NOT
        // create a message. The user will edit the text in the input box and
        // send it manually. messageId stays undefined.
      } else {
        // Normal / swipe: create assistant message, impersonate: create user message
        const isImpersonate = lifecycle.generationType === "impersonate";
        const extra: Record<string, any> = {};
        if (isImpersonate && lifecycle.personaId)
          extra.persona_id = lifecycle.personaId;
        if (!isImpersonate && lifecycle.targetCharacterId)
          extra.character_id = lifecycle.targetCharacterId;
        if (fullReasoning) extra.reasoning = fullReasoning;

        const message = chatsSvc.createMessage(
          chatId,
          {
            is_user: isImpersonate,
            name: isImpersonate
              ? lifecycle.personaName || "User"
              : lifecycle.characterName,
            content: fullContent,
            extra: Object.keys(extra).length > 0 ? extra : undefined,
          },
          userId,
        );
        messageId = message.id;
      }

      if ((lifecycle.sourceUserMessageIds?.length ?? 0) > 0) {
        await reconcileChatMessageMacros({
          userId,
          chatId,
          messageIds: lifecycle.sourceUserMessageIds ?? [],
          macroEnvSeed,
          persistVariables: false,
        });
      }

      if (messageId) {
        await attachDeferredVariableState(messageId);
        const savedMessage = chatsSvc.getMessage(userId, messageId);
        // The generated content lives on the generation's swipe (streamingSwipeId),
        // which may differ from the displayed swipe_id if the user navigated
        // mid-stream. Read and rewrite that swipe so macro resolution targets the
        // right one (identical to the old path when not navigated, idx === swipe_id).
        let genSwipeId =
          lifecycle.streamingSwipeId != null &&
          savedMessage != null &&
          lifecycle.streamingSwipeId >= 0 &&
          lifecycle.streamingSwipeId < savedMessage.swipes.length
            ? lifecycle.streamingSwipeId
            : null;
        const baseContent =
          genSwipeId != null
            ? savedMessage!.swipes[genSwipeId]
            : (savedMessage?.content ?? fullContent);
        let resolvedMessage = baseContent ?? fullContent;
        let resolvedExtra = savedMessage?.extra;
        if (macroEnv || macroEnvSeed) {
          const assistantEnv = cloneEnv(macroEnv ?? macroEnvSeed!);
          const source = savedMessage
            ? shieldMessageLiterals(resolvedMessage, savedMessage)
            : resolvedMessage;
          const rendered = await resolveMessageMacroContent(source, assistantEnv);
          resolvedMessage = rendered.content;
          if (savedMessage) {
            resolvedExtra = withMessageLiteralExtra(savedMessage.extra, rendered);
          }
          await persistMacroVariableStateAsync(userId, chatId, assistantEnv, lifecycle.variableStateId
            ? { messageId: lifecycle.variableMessageId!, stateId: lifecycle.variableStateId } : undefined);
          if (lifecycle.variableStateId) { refreshVariableTarget(); genSwipeId = lifecycle.streamingSwipeId!; }
        }
        if (savedMessage && (baseContent !== resolvedMessage || JSON.stringify(resolvedExtra) !== JSON.stringify(savedMessage.extra))) {
          chatsSvc.updateMessage(userId, messageId, {
            content: resolvedMessage,
            extra: resolvedExtra,
            ...(genSwipeId != null ? { contentSwipeId: genSwipeId } : {}),
          });
        }
        fullContent = resolvedMessage;
      }

      // Compute reasoning duration if content tokens never arrived (reasoning-only response)
      if (reasoningStartedAt && !reasoningDurationMs) {
        reasoningDurationMs = Date.now() - reasoningStartedAt;
      }

      // Persist lightweight metadata needed for immediate message reconciliation
      // before we emit GENERATION_ENDED. Expensive bookkeeping (token counts,
      // breakdown tokenization) is deferred so the frontend can clear its stop
      // button as soon as the message itself is safely stored.
      {
        const immediateExtra: Record<string, any> = {
          generationOutcome: finishReason ? stopMetadata() : null,
        };
        if (lifecycle.generationType !== "impersonate") {
          immediateExtra.promptActivation = makePromptActivationSource(fullContent, lifecycle.presetId, true, activationSource);
        }
        if (fullReasoning) immediateExtra.reasoning = fullReasoning;
        const carrier = storedReasoningCarrier();
        if (carrier && lifecycle.generationType !== "impersonate") {
          immediateExtra.reasoningCarrier = carrier;
        }
        if (streamUsage) immediateExtra.usage = streamUsage;
        if (reasoningDurationMs > 0)
          immediateExtra.reasoningDuration = reasoningDurationMs;
        if (messageId && Object.keys(immediateExtra).length > 0) {
          // Anchor reasoning/usage to the generated swipe, not the displayed one —
          // the user may have navigated to another swipe while this streamed.
          chatsSvc.setSwipeScopedExtra(
            userId,
            messageId,
            lifecycle.streamingSwipeId,
            immediateExtra,
          );
        }
      }

      flushPendingStreamSegments();
      pool.completePool(generationId, messageId);
      eventBus.emit(
        EventType.GENERATION_ENDED,
        {
          generationId,
          chatId,
          messageId,
          content: fullContent,
          usage: streamUsage,
          ...stopMetadata(),
          generationType: lifecycle.generationType,
          frontendSessionId: lifecycle.frontendSessionId,
          impersonateDraft: lifecycle.impersonateDraft || undefined,
        },
        userId,
      );

      // Non-critical post-processing can be expensive on low-power/mobile
      // hosts (tokenizer startup, full breakdown counting). Run it after the
      // terminal WS event so the UI doesn't sit in a fake "still generating"
      // state after the final token already rendered.
      void (async () => {
        await yieldToEventLoop();

        // ── Generation metrics (tokenCount, TTFT, TPS) ───────────────────
        const finalPoolEntry = pool.getPoolEntry(generationId);
        let calculatedMessageTokenCount: number | undefined;
        let calculatedResponseTokenCount: number | undefined;
        const tokenCountOptions = {
          hasReasoning: !!(
            fullReasoning || finalPoolEntry?.reasoning ||
            nativeThinkingBlocks?.length || nativeReasoningDetails?.length
          ),
          hasDelimitedReasoning,
          providerRaw: streamUsage?.provider_raw,
        };
        const providerTokenCounts = resolveGenerationTokenCounts(
          streamUsage?.completion_tokens,
          undefined,
          tokenCountOptions,
        );
        // Preserve the existing final-report fallback: count the finalized
        // message, including authored prefill and response transformations.
        if (providerTokenCounts.messageTokenCount == null && fullContent.length > 0) {
          try {
            calculatedMessageTokenCount =
              (await tokenizerSvc.countForModel(model, fullContent)) ?? undefined;
          } catch {
            calculatedMessageTokenCount = undefined;
          }
        }

        // TPS counts only provider-produced visible text when usage cannot
        // separate reasoning. Reuse the local count when both texts match.
        if (
          useStreaming && providerTokenCounts.responseTokenCount == null &&
          /\S/.test(responseContentForMetrics)
        ) {
          if (providerTokenCounts.messageTokenCount == null && responseContentForMetrics === fullContent) {
            calculatedResponseTokenCount = calculatedMessageTokenCount;
          } else {
            try {
              calculatedResponseTokenCount =
                (await tokenizerSvc.countForModel(model, responseContentForMetrics)) ?? undefined;
            } catch {
              calculatedResponseTokenCount = undefined;
            }
          }
        }
        const {
          messageTokenCount: resolvedTokenCount,
          responseTokenCount,
        } = resolveGenerationTokenCounts(
          streamUsage?.completion_tokens,
          {
            messageTokenCount: calculatedMessageTokenCount,
            responseTokenCount: calculatedResponseTokenCount,
          },
          tokenCountOptions,
        );

        let generationMetrics:
          | {
              ttft?: number;
              tps?: number;
              durationMs: number;
              wasStreaming: boolean;
              model?: string;
              provider?: string;
              presetId?: string;
              presetName?: string;
            }
          | undefined;
        if (finalPoolEntry) {
          const timingMetrics = calculateGenerationTimingMetrics(
            finalPoolEntry,
            responseTokenCount,
          );

          generationMetrics = {
            ...timingMetrics,
            ...(lifecycle.model ? { model: lifecycle.model } : {}),
            ...(lifecycle.providerName
              ? { provider: lifecycle.providerName }
              : {}),
            ...(lifecycle.presetId ? { presetId: lifecycle.presetId } : {}),
            ...(lifecycle.presetName
              ? { presetName: lifecycle.presetName }
              : {}),
          };
        }

        if (messageId && (resolvedTokenCount || generationMetrics)) {
          const metricsExtra: Record<string, any> = {};
          if (resolvedTokenCount) metricsExtra.tokenCount = resolvedTokenCount;
          if (generationMetrics)
            metricsExtra.generationMetrics = generationMetrics;
          // Anchor metrics to the generated swipe, not the displayed one.
          chatsSvc.setSwipeScopedExtra(
            userId,
            messageId,
            lifecycle.streamingSwipeId,
            metricsExtra,
          );
          // GENERATION_ENDED already fired (and no longer carries these — they're
          // computed here, after the terminal event, so the stop button clears
          // immediately). Push a follow-up so the live detail pill / hover tooltip
          // fill in without waiting for a reload. swipeId lets the client gate the
          // patch to the swipe these belong to, in case the user navigated away
          // mid-stream.
          eventBus.emit(
            EventType.GENERATION_METRICS_READY,
            {
              generationId,
              chatId,
              messageId,
              swipeId: lifecycle.streamingSwipeId,
              ...(resolvedTokenCount ? { tokenCount: resolvedTokenCount } : {}),
              ...(generationMetrics ? { generationMetrics } : {}),
            },
            userId,
          );
        }

        if (
          lifecycle.breakdown &&
          lifecycle.breakdown.length > 0 &&
          lifecycle.model
        ) {
          try {
            const tokenResult = await tokenizerSvc.countBreakdown(
              lifecycle.model,
              lifecycle.breakdown,
              lifecycle.chatHistoryMessages,
            );
            const entries = tokenResult.breakdown.map((entry, index) => ({
              ...entry,
              content: lifecycle.breakdown?.[index]?.content,
            }));
            const chatHistoryTokens = sumChatHistoryBreakdownTokens(entries);
            const breakdownPayload = {
              entries: omitChatHistoryBreakdownEntries(entries),
              chatHistoryTokens,
              messages: (lifecycle.messages || []).map((message) => ({
                role: message.role,
                content:
                  typeof message.content === "string"
                    ? message.content
                    : message.content
                        .map((part) => (part.type === "text" ? part.text : ""))
                        .join(""),
              })),
              totalTokens: tokenResult.total_tokens,
              maxContext: lifecycle.maxContext || 0,
              model: lifecycle.model,
              provider: lifecycle.providerName || "",
              parameters,
              usage: streamUsage,
              presetName: lifecycle.presetName,
              presetId: lifecycle.presetId,
              tokenizer_name: tokenResult.tokenizer_name,
            };
            if (messageId) {
              breakdownSvc.storeBreakdown(
                userId,
                messageId,
                chatId,
                breakdownPayload,
              );
              // Push the breakdown so an opened Prompt Breakdown modal renders
              // from cache instead of re-fetching. GENERATION_ENDED stopped
              // carrying it (deferred, after the terminal event). Drop `messages`
              // — the modal derives chat-history messages from the store or
              // fetches raw on demand, so there's no need to send the largest
              // (duplicated) field over the socket.
              const { messages: _omitMessages, ...breakdownForClient } =
                breakdownPayload;
              eventBus.emit(
                EventType.GENERATION_BREAKDOWN_READY,
                { generationId, chatId, messageId, breakdown: breakdownForClient },
                userId,
              );
            }
          } catch {
            // non-fatal
          }
        }
      })().catch((err) => {
        console.warn("[generate] Deferred post-processing failed:", err);
      });

      // Fire-and-forget expression detection after successful generation
      fireExpressionDetection(userId, chatId, lifecycle, messageId).catch(() => {});
    }
  } catch (err: unknown) {
    // Inspect the signal because Bun on Windows can throw null on abort.
    // The watchdog uses a distinct reason so the timeout reaches clients.
    const timeout = signal.reason instanceof GenerationIdleTimeoutError ? signal.reason : undefined;
    if (signal.aborted && !timeout) {
      // Skip if the post-loop / in-loop branch already emitted — catches
      // the case where a later .next() race threw AFTER the loop body's
      // STOPPED emission had already fired.
      if (!emittedStopped) {
        // Persist whatever was already streamed — same recovery as the
        // non-abort error path. Without this, cancelling mid-stream wiped the
        // message even though the tokens had already rendered for the user.
        // Yield a macrotask first so the provider's stream teardown finishes
        // before we kick off SQLite writes; on Bun-Windows, interleaving DB
        // work with ReadableStream teardown was a reproducible panic trigger.
        await new Promise((resolve) => setTimeout(resolve, 0));
        let savedContent = fullContent;
        try {
          const persisted = await persistPartialContent();
          savedContent = persisted.content;
        } catch {
          /* best-effort; fall back to in-memory content */
        }
        flushPendingStreamSegments();
        pool.stopPool(generationId);
        eventBus.emit(
          EventType.GENERATION_STOPPED,
          {
            generationId,
            chatId,
            content: savedContent,
          },
          userId,
        );
        emittedStopped = true;
      }
    } else {
      const error = timeout ?? err;
      const msg = enrichUnauthenticatedConnectionError(errorMessage(error), error, {
        apiKey,
        connectionName: lifecycle.connectionName,
      });
      const failure = generationFailurePayload(error, msg, lifecycle.connectionName);
      abortChatBackground(userId, chatId);
      // Socket drops, provider 5xx mid-stream, etc. — persist whatever was
      // already streamed so the user keeps the visible content rather than
      // having the streaming bubble wiped on error.
      let savedMessageId: string | undefined;
      let savedContent = fullContent;
      try {
        const persisted = await persistPartialContent();
        savedMessageId = persisted.messageId;
        savedContent = persisted.content;
        if (savedMessageId) {
          chatsSvc.setSwipeScopedExtra(userId, savedMessageId, lifecycle.streamingSwipeId, {
            generationOutcome: { ...stopMetadata(), error: msg },
          });
        }
      } catch {
        /* best-effort; never let save failure shadow the original error */
      }
      flushPendingStreamSegments();
      pool.errorPool(generationId, msg, failure);
      eventBus.emit(
        EventType.GENERATION_ENDED,
        {
          generationId,
          chatId,
          messageId: savedMessageId,
          content: savedContent,
          ...failure,
          ...stopMetadata(),
          usage: streamUsage,
          generationType: lifecycle.generationType,
          frontendSessionId: lifecycle.frontendSessionId,
        },
        userId,
      );
    }
  } finally {
    flushPendingStreamSegments();
    removeActiveGeneration(generationId);
    // Clean up per-chat lock (only if this generation still owns it — a newer
    // generation may have already replaced it via startGeneration).
    clearActiveChatGenerationById(generationId);
  }
}

/**
 * Fire-and-forget expression detection after a successful generation.
 * Handles both standalone auto-detect mode and council tool result extraction.
 */
async function fireExpressionDetection(
  userId: string,
  chatId: string,
  lifecycle: GenerationLifecycle,
  messageId: string | undefined,
): Promise<void> {
  const detectionSettings = getExpressionDetectionSettings(userId);
  if (detectionSettings.mode === "auto" && detectionSettings.selector === "decision") {
    if (!messageId) return;
    const signal = getChatBackgroundSignal(userId, chatId);
    const task = fireDecisionExpressionDetection(userId, chatId, lifecycle, messageId, detectionSettings, signal).catch(() => {});
    trackChatBackgroundTask(userId, chatId, task);
    return task;
  }

  const chat = await chatsSvc.getChatAsync(userId, chatId);
  if (!chat) return;

  const characterId = lifecycle.targetCharacterId || chat.character_id;
  if (!characterId) return;

  // ── Multi-character expression groups ──────────────────────────────────────
  // Cards with expression_groups (e.g., multi-character RisuAI imports) use a
  // two-stage pipeline: identify every visible character, then detect each
  // expression within that character's own label set.
  const expressionGroups = getExpressionGroups(userId, characterId);
  if (expressionGroups && Object.keys(expressionGroups).length > 0) {
    if (detectionSettings.mode === "off") return;

    const allMessages = chatsSvc.getMessages(userId, chatId);
    const recentMessages: LlmMessage[] = allMessages
      .slice(-detectionSettings.contextWindow)
      .map((m) => ({
        role: m.is_user ? ("user" as const) : ("assistant" as const),
        content: m.content,
      }));

    const results = await detectMultiCharacterExpressions(
      {
        userId,
        chatId,
        characterId,
        groups: expressionGroups,
        recentMessages,
        connectionId: detectionSettings.connectionProfileId,
        modelOverride: detectionSettings.model,
      },
      rawGenerate,
    );

    if (results !== null) {
      emitMultiCharacterExpressionsChanged(userId, chatId, characterId, results);
    }
    return;
  }

  // ── Single-character expression detection (existing path) ─────────────────
  if (!hasExpressions(userId, characterId)) return;

  const expressionConfig = getExpressionConfig(userId, characterId);
  if (!expressionConfig?.enabled) return;

  const labels = Object.keys(expressionConfig.mappings);
  if (labels.length === 0) return;

  // Check if council already produced an expression result
  if (lifecycle.councilNamedResults?.["expression_data"]) {
    const matched = resolveDetectedExpressionLabel(lifecycle.councilNamedResults["expression_data"], labels);
    if (matched) {
      emitExpressionChanged(
        userId,
        chatId,
        chat,
        characterId,
        matched,
        expressionConfig.mappings[matched],
      );
      return;
    }
  }

  // Standalone auto-detect mode
  if (detectionSettings.mode === "off" || detectionSettings.mode === "council")
    return;

  const allMessages = chatsSvc.getMessages(userId, chatId);
  const recentMessages: LlmMessage[] = allMessages
    .slice(-detectionSettings.contextWindow)
    .map((m) => ({
      role: m.is_user ? ("user" as const) : ("assistant" as const),
      content: m.content,
    }));

  const detectedLabel = await detectExpression(
    {
      userId,
      chatId,
      characterId,
      labels,
      recentMessages,
      connectionId: detectionSettings.connectionProfileId,
      modelOverride: detectionSettings.model,
    },
    rawGenerate,
  );

  if (detectedLabel && expressionConfig.mappings[detectedLabel]) {
    emitExpressionChanged(
      userId,
      chatId,
      chat,
      characterId,
      detectedLabel,
      expressionConfig.mappings[detectedLabel],
    );
  }
}

async function fireDecisionExpressionDetection(
  userId: string,
  chatId: string,
  lifecycle: GenerationLifecycle,
  messageId: string,
  settings: ExpressionDetectionSettings,
  signal: AbortSignal,
): Promise<void> {
  const connectionId = settings.decisionConnectionProfileId;
  if (!connectionId) return;
  const latest = chatsSvc.getLastAssistantMessage(userId, chatId);
  const generatedSwipe = lifecycle.streamingSwipeId ?? latest?.swipe_id;
  if (latest?.id !== messageId || latest.swipe_id !== generatedSwipe || latest.extra.hidden === true) return;
  const latestText = latest.swipes[latest.swipe_id] ?? latest.content;
  if (!latestText.trim()) return;

  const chat = chatsSvc.getChat(userId, chatId);
  const characterId = lifecycle.targetCharacterId || chat?.character_id;
  if (!chat || !characterId) return;
  const groups = getExpressionGroups(userId, characterId);
  const config = groups ? null : getExpressionConfig(userId, characterId);
  if (!groups && (!config?.enabled || !Object.keys(config.mappings).length)) return;

  const contextWindow = Number.isFinite(settings.contextWindow) ? Math.max(1, Math.min(20, Math.floor(settings.contextWindow))) : 5;
  const recentMessages: LlmMessage[] = contextWindow === 1 ? []
    : chatsSvc.listMessagesTail(userId, chatId, contextWindow, { light: true }).data
      .filter((message) => message.index_in_chat < latest.index_in_chat && message.extra.hidden !== true)
      .map((message) => ({ role: message.is_user ? "user" : "assistant", content: message.swipes[message.swipe_id] ?? message.content }));
  recentMessages.push({ role: "assistant", content: latestText });
  const stillCurrent = () => {
    if (signal.aborted) return false;
    const current = chatsSvc.getLastAssistantMessage(userId, chatId);
    const activeSettings = getExpressionDetectionSettings(userId);
    return current?.id === latest.id && current.swipe_id === generatedSwipe && current.extra.hidden !== true
      && (current.swipes[current.swipe_id] ?? current.content) === latestText
      && readMessageRevision(current) === readMessageRevision(latest)
      && activeSettings.mode === "auto" && activeSettings.selector === "decision"
      && activeSettings.decisionConnectionProfileId === connectionId;
  };

  const decisionInput = {
    userId, connectionId, recentMessages, signal, maxInputTokens: settings.decisionMaxInputTokens ?? 16_384,
  };
  if (groups) {
    const names = Object.keys(groups).filter((name) => name !== "_default" && Object.keys(groups[name] ?? {}).length > 0);
    const visible = names.length > 0
      ? await selectVisibleDecisionCharacters({ ...decisionInput, characterNames: names })
      : Object.keys(groups._default ?? {}).length > 0 ? ["_default"] : null;
    if (!visible || !stillCurrent()) return;
    if (!visible.length) {
      if (getExpressionGroups(userId, characterId)) emitMultiCharacterExpressionsChanged(userId, chatId, characterId, []);
      return;
    }

    const targets: ExpressionDecisionTarget[] = visible.map((name) => ({
      name: name === "_default" ? lifecycle.characterName : name,
      mappings: groups[name]!,
      previous: chat.metadata?.multi_character_expressions?.[name],
    }));
    const selections = await selectDecisionExpressions({
      ...decisionInput, targets, captions: getGalleryCaptions(userId, characterId),
    });
    if (!stillCurrent()) return;
    const currentGroups = getExpressionGroups(userId, characterId);
    if (!currentGroups) return;
    const results = selections.flatMap((sprite, index) => {
      const characterGroup = visible[index]!;
      return sprite && currentGroups[characterGroup]?.[sprite.label] === sprite.imageId
        ? [{ characterGroup, expression: sprite.label, imageId: sprite.imageId }]
        : [];
    });
    if (results.length) emitMultiCharacterExpressionsChanged(userId, chatId, characterId, results);
    return;
  }

  if (!config) return;
  const previousLabel = chat.metadata?.active_expression;
  const previous = chat.metadata?.group === true
    ? chat.metadata.group_expressions?.[characterId]
    : typeof previousLabel === "string" && Object.hasOwn(config.mappings, previousLabel)
      ? { label: previousLabel, imageId: config.mappings[previousLabel]! }
      : undefined;
  const [sprite] = await selectDecisionExpressions({
    ...decisionInput,
    targets: [{ name: lifecycle.characterName, mappings: config.mappings, previous, defaultLabel: config.defaultExpression }],
    captions: getGalleryCaptions(userId, characterId),
  });
  if (!sprite || !stillCurrent() || getExpressionGroups(userId, characterId)) return;
  const current = getExpressionConfig(userId, characterId);
  if (current?.enabled && current.mappings[sprite.label] === sprite.imageId) {
    emitExpressionChanged(userId, chatId, chat, characterId, sprite.label, sprite.imageId);
  }
}

function emitMultiCharacterExpressionsChanged(
  userId: string,
  chatId: string,
  characterId: string,
  results: Array<{ characterGroup: string; expression: string; imageId: string }>,
): void {
  const expressions = Object.fromEntries(results.map((result) => [
    result.characterGroup,
    { label: result.expression, imageId: result.imageId },
  ]));
  const primary = results[0];

  // This is a snapshot of the characters visible in the latest response, not
  // an accumulating history. Replacing it removes sprites that left the scene.
  chatsSvc.mergeChatMetadata(userId, chatId, {
    multi_character_expressions: expressions,
    active_expression: primary?.expression ?? null,
    active_expression_group: primary?.characterGroup ?? null,
  });

  eventBus.emit(
    EventType.MULTI_CHARACTER_EXPRESSIONS_CHANGED,
    { chatId, characterId, expressions },
    userId,
  );

  // Keep the original single-expression signal for older clients and
  // extensions. New clients use the batch event above to render every result.
  if (primary) {
    eventBus.emit(
      EventType.EXPRESSION_CHANGED,
      {
        chatId,
        characterId,
        label: primary.expression,
        imageId: primary.imageId,
        expressionGroup: primary.characterGroup,
      },
      userId,
    );
  }
}

function emitExpressionChanged(
  userId: string,
  chatId: string,
  chat: { metadata: any },
  characterId: string,
  label: string,
  imageId: string,
  expressionGroup?: string,
): void {
  const isGroup = chat.metadata?.group === true;

  // Build only the keys this writer owns. The merge helper re-reads current
  // chat metadata so any user-driven changes that landed during generation
  // (alternate field selections, world books, etc.) are preserved.
  const partial: Record<string, any> = { active_expression: label };

  // Track which character group the expression belongs to (multi-character cards)
  if (expressionGroup) {
    partial.active_expression_group = expressionGroup;
  }

  if (isGroup) {
    // Re-read current group_expressions so we don't drop entries written by
    // concurrent expression detections for other group members.
    const latest = chatsSvc.getChat(userId, chatId);
    const existingGroup = (latest?.metadata?.group_expressions ?? {}) as Record<
      string,
      { label: string; imageId: string }
    >;
    partial.group_expressions = {
      ...existingGroup,
      [characterId]: { label, imageId },
    };
  }

  chatsSvc.mergeChatMetadata(userId, chatId, partial);
  // Emit to frontend
  eventBus.emit(
    EventType.EXPRESSION_CHANGED,
    {
      chatId,
      characterId,
      label,
      imageId,
      expressionGroup,
    },
    userId,
  );
}

/**
 * Summarize generation — used by the Loom Summary feature.
 * Accepts raw message data and builds the prompt internally using the shared
 * `buildSummarizationPrompt` function. Resolves connection via: explicit
 * connection_id → sidecar settings → default.
 */
export async function summarizeGenerate(
  userId: string,
  input: SummarizeGenerateInput,
): Promise<GenerationResponse> {
  const chatId = input.chat_id;
  // One generationId per summary invocation — tracked in summarize-pool so the
  // WS completion/failure events can be correlated by the frontend even when
  // multiple tabs kick off summaries for the same chat.
  const generationId = uuidv4();

  if (chatId) {
    summarizePool.startSummarizePool({ generationId, userId, chatId });
  }

  try {
    // Fetch messages from the database. A trailing lag keeps the newest
    // messages out of the summary until their swipes/edits have settled.
    const allMessages = chatsSvc.getMessages(userId, chatId);
    const visibleMessages = allMessages.filter((m) => m.extra?.hidden !== true);
    const recentMessages = selectSummarizationMessages(
      visibleMessages,
      input.message_context,
      input.message_lag,
    );

    if (recentMessages.length === 0) {
      throw new Error('No messages to summarize');
    }

    // Build the prompt using the shared backend function
    const defaults = getSummarizationPromptDefaults();
    const systemPrompt = input.systemPromptOverride && input.systemPromptOverride.trim().length > 0
      ? input.systemPromptOverride
      : defaults.systemPrompt;
    const userPrompt = input.userPromptOverride && input.userPromptOverride.trim().length > 0
      ? input.userPromptOverride
      : defaults.userPrompt;

    const prompt = buildSummarizationPrompt({
      messages: recentMessages,
      previousSummary: input.existingSummary || '',
      userName: input.userName,
      characterName: input.characterName,
      systemPromptTemplate: systemPrompt,
      userPromptTemplate: userPrompt,
    });

    if (!prompt) {
      throw new Error('No messages to summarize');
    }

    let connectionId = input.connection_id;
    let sidecarModel: string | undefined;
    let sidecarParams: Record<string, unknown> = {};

    // If no explicit connection, resolve via shared sidecar settings
    if (!connectionId) {
      const sidecar = getSidecarSettings(userId);
      if (sidecar.connectionProfileId) {
        connectionId = sidecar.connectionProfileId;
        if (sidecar.model) sidecarModel = sidecar.model;
        sidecarParams = {
          temperature: sidecar.temperature,
          top_p: sidecar.topP,
          max_tokens: sidecar.maxTokens ?? 8192,
        };
      }
    }

    const connection = resolveConnection(userId, connectionId);
    const { provider, apiKey, apiUrl } = await resolveProviderAndKey(
      userId,
      connection.id,
    );

    // Merge: preset defaults < sidecar overrides
    let mergedParams: GenerationParameters = {};
    if (connection.preset_id) {
      const preset = await presetsSvc.getPresetAsync(userId, connection.preset_id);
      if (preset) {
        mergedParams = { ...preset.parameters };
      }
    }
    mergedParams = { ...mergedParams, ...sidecarParams };
    // Ensure summary generation has enough tokens — presets may cap at 1024
    if ((mergedParams.max_tokens as number) < 4096) {
      mergedParams.max_tokens = 8192;
    }

    injectConnectionMetadataFlags(connection, mergedParams);

    applyEffectiveReasoningSettings(
      userId,
      connection,
      provider.name,
      sidecarModel || connection.model || undefined,
      mergedParams,
      undefined,
      true,
    );

    const resolvedModel = sidecarModel || connection.model;
    const summarizeMessages: LlmMessage[] = [
      { role: 'system', content: prompt.systemPrompt },
      { role: 'user', content: prompt.userPrompt },
    ];
    const cached = applyPromptCaching(
      {
        provider: provider.name,
        model: resolvedModel,
        metadata: connection.metadata,
      },
      { params: mergedParams, messages: summarizeMessages },
    );

    const request: GenerationRequest = {
      onProviderRequest: createRequestObserver(userId, { kind: "sidecar", name: "Loom Summary", operation: "summarize" }, {
        chatId, generationId, connectionId: connection.id,
      }, [apiKey]),
      messages: cached.messages,
      model: resolvedModel,
      parameters: cached.params,
    };

    const result = applyDelimitedReasoningParsing(
      userId,
      await withInferenceLease(
        {
          userId,
          endpoint: apiUrl,
          requestClass: "user",
          purpose: "chat-summary",
          signal: request.signal,
        },
        (lease) => provider.generate(apiKey, apiUrl, {
          ...request,
          signal: withLeaseAbort(request.signal, lease),
          stream: false,
        }),
      ),
    );

    if (chatId) {
      summarizePool.completeSummarizePool({ generationId, userId, chatId });
    }
    return result;
  } catch (err: any) {
    if (chatId) {
      summarizePool.failSummarizePool({
        generationId,
        userId,
        chatId,
        error: err?.message || "Summary generation failed",
      });
    }
    throw err;
  }
}

// ── Batch Rebuild Summary ────────────────────────────────────────────────

interface RebuildSummaryResult {
  generationId: string;
  totalBatches: number;
  totalMessages: number;
}

interface RebuildBatchContext {
  chatId: string;
  generationId: string;
  userId: string;
  batchSize: number;
  connection: ConnectionProfile;
  provider: LlmProvider;
  apiKey: string;
  apiUrl: string;
  sidecarModel: string | undefined;
  sidecarParams: Record<string, unknown>;
  systemPrompt: string;
  userPrompt: string;
  userName: string;
  characterName: string;
  presetParams: Record<string, unknown>;
}

/**
 * Process a single batch in the rebuild flow.
 */
async function processRebuildBatch(
  ctx: RebuildBatchContext,
  batch: Message[],
  batchIdx: number,
  totalBatches: number,
  messagesProcessed: number,
  currentSummary: string,
): Promise<{ summary: string; messagesProcessed: number; failed: boolean }> {
  const { chatId, generationId, userId, provider, apiKey, apiUrl, sidecarModel, sidecarParams, systemPrompt, userPrompt, userName, characterName, presetParams } = ctx;

  // Build prompt for this batch
  const prompt = buildSummarizationPrompt({
    messages: batch,
    previousSummary: currentSummary,
    userName,
    characterName,
    systemPromptTemplate: systemPrompt,
    userPromptTemplate: userPrompt,
  });

  if (!prompt) {
    // Empty batch, skip (not a failure)
    summarizePool.emitSummarizationProgress({
      chatId,
      generationId,
      batchNumber: batchIdx + 1,
      totalBatches,
      messagesProcessed: messagesProcessed + batch.length,
      userId,
    });
    return { summary: currentSummary, messagesProcessed: messagesProcessed + batch.length, failed: false };
  }

  // Merge parameters
  const mergedParams = { ...presetParams, ...sidecarParams };
  // Ensure summary generation has enough tokens — presets may cap at 1024
  if ((mergedParams.max_tokens as number) < 4096) {
    mergedParams.max_tokens = 8192;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  injectConnectionMetadataFlags(ctx.connection, mergedParams as any);

  console.log(
    `[rebuild] Batch ${batchIdx + 1}/${totalBatches}: model=${sidecarModel || ctx.connection.model}, max_tokens=${mergedParams.max_tokens ?? 'NOT SET'}`,
  );

  const rebuildMessages: LlmMessage[] = [
    { role: 'system' as const, content: prompt.systemPrompt },
    { role: 'user' as const, content: prompt.userPrompt },
  ];
  const cached = applyPromptCaching(
    {
      provider: provider.name,
      model: sidecarModel || ctx.connection.model,
      metadata: ctx.connection.metadata,
    },
    { params: mergedParams as GenerationParameters, messages: rebuildMessages },
  );

  const request = {
    onProviderRequest: createRequestObserver(userId, { kind: "sidecar", name: "Loom Summary", operation: `rebuild batch ${batchIdx + 1}/${totalBatches}` }, {
      chatId, generationId, connectionId: ctx.connection.id,
    }, [apiKey]),
    messages: cached.messages,
    model: sidecarModel || ctx.connection.model,
    parameters: cached.params,
    stream: false,
  };

  // Call LLM for this batch
  let result: GenerationResponse;
  try {
    result = applyDelimitedReasoningParsing(
      userId,
      await withInferenceLease(
        {
          userId,
          endpoint: apiUrl,
          requestClass: "user",
          purpose: "chat-summary-rebuild",
        },
        (lease) => provider.generate(apiKey, apiUrl, {
          ...request,
          signal: withLeaseAbort(undefined, lease),
        }),
      ),
    );
  } catch (err: any) {
    console.warn(
      `[rebuild] Batch ${batchIdx + 1}/${totalBatches} failed, keeping previous summary`,
      err?.message,
    );
    summarizePool.emitSummarizationProgress({
      chatId,
      generationId,
      batchNumber: batchIdx + 1,
      totalBatches,
      messagesProcessed: messagesProcessed + batch.length,
      userId,
    });
    return { summary: currentSummary, messagesProcessed: messagesProcessed + batch.length, failed: true };
  }

  const batchSummary = result.content?.trim();
  const newSummary = batchSummary || currentSummary;

  console.log(
    `[rebuild] Batch ${batchIdx + 1}/${totalBatches}: contentLen=${(result.content || '').length}, batchSummaryLen=${(batchSummary || '').length}, newSummaryLen=${newSummary.length}`,
  );

  // Emit progress event
  summarizePool.emitSummarizationProgress({
    chatId,
    generationId,
    batchNumber: batchIdx + 1,
    totalBatches,
    messagesProcessed: messagesProcessed + batch.length,
    userId,
  });

  return { summary: newSummary, messagesProcessed: messagesProcessed + batch.length, failed: false };
}

/**
 * Rebuild a chat summary by processing all messages in sequential batches.
 * Each batch's output feeds into the next as the "previous summary".
 *
 * This function is non-blocking: it resolves connection/settings, registers
 * in the pool, kicks off the batch processing as a fire-and-forget async
 * task, and returns immediately with metadata. The frontend tracks progress
 * via SUMMARIZATION_PROGRESS and SUMMARIZATION_COMPLETED WS events.
 */
export async function rebuildSummary(
  userId: string,
  input: {
    chat_id: string;
    batch_size: number;
    userName: string;
    system_prompt_override?: string | null;
    user_prompt_override?: string | null;
    connection_id?: string;
  },
): Promise<RebuildSummaryResult> {
  const chatId = input.chat_id;
  const generationId = uuidv4();
  const batchSize = Math.max(1, input.batch_size);

  // Resolve connection
  let connectionId = input.connection_id;
  if (!connectionId) {
    const sidecar = getSidecarSettings(userId);
    if (sidecar.connectionProfileId) {
      connectionId = sidecar.connectionProfileId;
    }
  }
  const connection = resolveConnection(userId, connectionId);
  const { provider, apiKey, apiUrl } = await resolveProviderAndKey(
    userId,
    connection.id,
  );

  // Resolve model and parameters
  let sidecarModel: string | undefined;
  let sidecarParams: Record<string, unknown> = {};
  if (!input.connection_id) {
    const sidecar = getSidecarSettings(userId);
    if (sidecar.model) sidecarModel = sidecar.model;
    sidecarParams = {
      temperature: sidecar.temperature,
      top_p: sidecar.topP,
      max_tokens: sidecar.maxTokens ?? 8192,
    };
  }

  // Get prompt defaults
  const defaults = getSummarizationPromptDefaults();
  const systemPrompt = input.system_prompt_override && input.system_prompt_override.trim().length > 0
    ? input.system_prompt_override
    : defaults.systemPrompt;
  const userPrompt = input.user_prompt_override && input.user_prompt_override.trim().length > 0
    ? input.user_prompt_override
    : defaults.userPrompt;

  // Get chat for character/user names
  const chat = await chatsSvc.getChatAsync(userId, chatId);
  const characterId = chat?.character_id;
  const character = characterId ? (await charactersSvc.getCharacterAsync(userId, characterId)) : null;
  const characterName = character?.name || 'Character';
  const userName = input.userName || 'User';

  // Fetch all messages ordered chronologically
  const allMessages = chatsSvc.getMessages(userId, chatId);
  const visibleMessages = allMessages.filter((m) => m.extra?.hidden !== true);

  if (visibleMessages.length === 0) {
    throw new Error('No messages to summarize');
  }

  // Get preset params
  let presetParams: Record<string, unknown> = {};
  if (connection.preset_id) {
    const preset = await presetsSvc.getPresetAsync(userId, connection.preset_id);
    if (preset) {
      presetParams = { ...preset.parameters };
    }
  }

  // Slice into batches
  const batches: Message[][] = [];
  for (let i = 0; i < visibleMessages.length; i += batchSize) {
    batches.push(visibleMessages.slice(i, i + batchSize));
  }

  // Return immediately — batch processing runs in background
  // (startRebuildSummary emits SUMMARIZATION_STARTED)
  return { generationId, totalBatches: batches.length, totalMessages: visibleMessages.length };
}

/**
 * Start the background batch processing for a rebuild summary.
 * Called by the route handler after rebuildSummary() returns.
 */
export async function startRebuildSummary(
  userId: string,
  input: {
    chat_id: string;
    batch_size: number;
    userName: string;
    system_prompt_override?: string | null;
    user_prompt_override?: string | null;
    connection_id?: string;
  },
): Promise<void> {
  const chatId = input.chat_id;
  const generationId = uuidv4();
  const batchSize = Math.max(1, input.batch_size);

  // Resolve connection
  let connectionId = input.connection_id;
  if (!connectionId) {
    const sidecar = getSidecarSettings(userId);
    if (sidecar.connectionProfileId) {
      connectionId = sidecar.connectionProfileId;
    }
  }
  const connection = resolveConnection(userId, connectionId);
  const { provider, apiKey, apiUrl } = await resolveProviderAndKey(
    userId,
    connection.id,
  );

  // Resolve model and parameters
  let sidecarModel: string | undefined;
  let sidecarParams: Record<string, unknown> = {};
  if (!input.connection_id) {
    const sidecar = getSidecarSettings(userId);
    if (sidecar.model) sidecarModel = sidecar.model;
    sidecarParams = {
      temperature: sidecar.temperature,
      top_p: sidecar.topP,
      max_tokens: sidecar.maxTokens ?? 8192,
    };
  }

  // Get prompt defaults
  const defaults = getSummarizationPromptDefaults();
  const systemPrompt = input.system_prompt_override && input.system_prompt_override.trim().length > 0
    ? input.system_prompt_override
    : defaults.systemPrompt;
  const userPrompt = input.user_prompt_override && input.user_prompt_override.trim().length > 0
    ? input.user_prompt_override
    : defaults.userPrompt;

  // Get chat for character/user names
  const chat = await chatsSvc.getChatAsync(userId, chatId);
  const characterId = chat?.character_id;
  const character = characterId ? (await charactersSvc.getCharacterAsync(userId, characterId)) : null;
  const characterName = character?.name || 'Character';
  const userName = input.userName || 'User';

  // Fetch all messages
  const allMessages = chatsSvc.getMessages(userId, chatId);
  const visibleMessages = allMessages.filter((m) => m.extra?.hidden !== true);

  if (visibleMessages.length === 0) {
    summarizePool.failSummarizePool({ generationId, userId, chatId, error: 'No messages to summarize' });
    return;
  }

  // Get preset params
  let presetParams: Record<string, unknown> = {};
  if (connection.preset_id) {
    const preset = await presetsSvc.getPresetAsync(userId, connection.preset_id);
    if (preset) {
      presetParams = { ...preset.parameters };
    }
  }

  // Slice into batches
  const batches: Message[][] = [];
  for (let i = 0; i < visibleMessages.length; i += batchSize) {
    batches.push(visibleMessages.slice(i, i + batchSize));
  }

  // Register in pool
  if (chatId) {
    summarizePool.startSummarizePool({ generationId, userId, chatId });
  }

  try {
    // Get existing summary
    const existingSummary = (chat?.metadata?.loom_summary as string) || '';
    console.log(
      `[rebuild] Starting rebuild for ${chatId}: existingSummary=${existingSummary ? existingSummary.slice(0, 80) + '…' : '(empty)'}, batches=${batches.length}`,
    );

    let currentSummary = existingSummary;
    let messagesProcessed = 0;
    let hadFailure = false;

    // Process each batch
    for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
      const batch = batches[batchIdx];
      const result = await processRebuildBatch(
        {
          chatId,
          generationId,
          userId,
          batchSize,
          connection,
          provider,
          apiKey,
          apiUrl,
          sidecarModel,
          sidecarParams,
          systemPrompt,
          userPrompt,
          userName,
          characterName,
          presetParams,
        },
        batch,
        batchIdx,
        batches.length,
        messagesProcessed,
        currentSummary,
      );
      currentSummary = result.summary;
      messagesProcessed = result.messagesProcessed;

      // Track whether this batch failed
      if (result.failed) {
        hadFailure = true;
      }

      console.log(
        `[rebuild] Batch ${batchIdx + 1}/${batches.length} done, summaryLen=${currentSummary.length}, failed=${result.failed}`,
      );

      // Small delay between batches
      if (batchIdx < batches.length - 1) {
        await new Promise<void>((r) => setTimeout(r, 500));
      }
    }

    // Rebuild is atomic: only commit if ALL batches succeeded.
    // If any batch failed, the chain is broken and the result is unreliable.
    const allBatchesSucceeded = !hadFailure;

    if (allBatchesSucceeded) {
      // All batches produced new content — commit the rebuilt summary
      console.log(
        `[rebuild] All ${batches.length} batches succeeded, committing summary (len=${currentSummary.length})`,
      );
      await chatsSvc.mergeChatMetadataAsync(userId, chatId, {
        loom_summary: currentSummary,
        loom_last_summarized_at: {
          messageCount: visibleMessages.length,
          timestamp: Date.now(),
        },
      });
      eventBus.emit(
        EventType.SUMMARIZATION_COMPLETED,
        { chatId, generationId, summaryText: currentSummary },
        userId,
      );
    } else {
      // At least one batch failed — keep existing summary, emit failure
      console.warn(
        `[rebuild] Rebuild aborted: at least one batch failed, keeping existing summary`,
      );
      eventBus.emit(
        EventType.SUMMARIZATION_FAILED,
        { chatId, generationId, error: 'One or more batches failed — rebuild aborted' },
        userId,
      );
    }
  } catch (err: any) {
    summarizePool.failSummarizePool({
      generationId,
      userId,
      chatId,
      error: err?.message || 'Rebuild summary failed',
    });
  }
}

/**
 * Apply prompt post-processing to the message array in place.
 * - "merge": merge consecutive messages with the same role
 * - "semi": merge consecutive same-role, but keep alternation between user/assistant
 * - "strict": enforce strict user/assistant alternation by merging violations
 * - "single": collapse entire prompt into a single system message
 */
function applyPostProcessing(messages: LlmMessage[], mode: string): void {
  if (mode === "merge" || mode === "semi" || mode === "strict") {
    let i = 1;
    while (i < messages.length) {
      if (messages[i].role === messages[i - 1].role) {
        messages[i - 1] = {
          ...messages[i - 1],
          content:
            getTextContent(messages[i - 1]) +
            "\n\n" +
            getTextContent(messages[i]),
        };
        messages.splice(i, 1);
      } else {
        i++;
      }
    }
  } else if (mode === "single") {
    if (messages.length > 1) {
      const combined = messages.map((m) => getTextContent(m)).join("\n\n");
      messages.length = 0;
      messages.push({ role: "system", content: combined });
    }
  }
}

export async function batchGenerate(
  userId: string,
  input: BatchGenerateInput,
  options?: GenerationCallOptions,
): Promise<BatchResultItem[]> {
  const processOne = async (
    req: RawGenerateInput,
    index: number,
  ): Promise<BatchResultItem> => {
    try {
      const result = await rawGenerate(userId, {
        ...req,
        signal: input.signal,
      }, { ...options, origin: options?.origin ?? { kind: "api", name: "Local API", operation: "batch" } });
      return {
        index,
        success: true,
        content: result.content,
        finish_reason: result.finish_reason,
        stop_details: result.stop_details,
        stop_sequence: result.stop_sequence,
        usage: result.usage,
      };
    } catch (err: unknown) {
      return { index, success: false, error: errorMessage(err) };
    }
  };

  if (input.concurrent) {
    return Promise.all(input.requests.map((req, i) => processOne(req, i)));
  }

  const results: BatchResultItem[] = [];
  for (let i = 0; i < input.requests.length; i++) {
    if (input.signal?.aborted) {
      results.push({
        index: i,
        success: false,
        error: "AbortError: Generation aborted",
      });
      continue;
    }
    results.push(await processOne(input.requests[i], i));
  }
  return results;
}
