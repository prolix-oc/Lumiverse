import { uuidv4 } from "../utils/uuid";
import { getDb } from "../db/connection";
import { eventBus } from '../ws/bus';
import { EventType } from '../ws/events';
import type { EmbeddingConnectionDTO, EmbeddingsEmbedResult } from "lumiverse-spindle-types";
import {
  withInferenceLease,
  withLeaseAbort,
  type InferenceRequestClass,
} from "./inference-scheduler";
import * as settingsSvc from "./settings.service";
import * as secretsSvc from "./secrets.service";
import type {
  WorldBookEntry,
  WorldBookReindexProgress,
  WorldBookReindexResult,
  WorldBookVectorIndexStatus
} from "../types/world-book";
import { embeddingCache, computeCacheKey, type ModelFingerprint } from "./embedding-cache";
import {
  parseServiceAccount,
  getAccessToken,
  vertexHostForLocation,
} from "../llm/providers/google-vertex";
import { getProvider } from "../llm/registry";
import { getFirstUserId } from "../auth/seed";
import { sanitizeForVectorization } from "../utils/content-sanitizer";
import { describeProviderError, fetchProviderJson, parseRetryAfterMs, ProviderRequestError, readBoundedText } from "../utils/provider-errors";
import { fetchWithPreflightAbort, readJsonWithAbort } from "../llm/stream-utils";
import {
  buildChatChunkEmbeddingSlices,
  collapseVectorHitsBySourceId,
  estimateChatChunkTokens,
  hashChatChunkContent,
  type ChatChunkEmbeddingMetadata,
} from "./chat-chunk-embedding";
import { chunkDocument } from "./databank/document-chunker.service";
import {
  providerRegistry,
  type HostScopeContext,
  type ProviderDescriptor,
  type RegisteredProvider,
} from "../spindle/provider-registry";
import { emitProviderRegistryChanged } from "../ws/bus";
import { loadWorldBookVectorSettings, type WorldBookVectorSettings } from "./world-book-vector-settings.service";
import {
  desiredWorldBookVectorIndexStatus,
  isWorldBookEntryVectorEligible,
  worldBookVectorDesiredStatusSql,
  worldBookVectorSettingsFingerprint,
  worldBookVectorTrackingFingerprint,
} from "./world-book-vector-state";
import {
  recordWorldBookVectorFailures,
  worldBookVectorRetryEligibleSql,
  type WorldBookVectorFailure,
} from "./world-book-vector-retry";
import { getActiveVectorStore } from "./vector-store";
import { getResolvedVectorStoreConfig } from "./vector-store-config.service";
import {
  MAX_SOURCE_FILTER_IDS,
  andFilter,
  cosineSimilarity,
  distanceFromSimilarity,
  eq,
  idsIn,
  inSet,
  mmrSelect,
  notInSet,
  ownerScope,
  ownersScope,
  reciprocalRankFusion,
  rowId,
  sourceIdsIn,
  sourceIdsNotIn,
} from "./vector-store/addressing";
import type {
  CollectionName,
  LexicalSearchOptions,
  SearchOptions,
  VectorFilter,
  VectorHit,
  VectorRow,
} from "./vector-store/types";
import {
  EMBEDDINGS_TABLE,
  WORLD_BOOK_EMBEDDINGS_TABLE,
  asLanceRows,
  coerceLanceVector,
  ensureFtsIndex,
  ensureScalarIndexes,
  ensureVectorIndex,
  getOrCreateTable,
  getTableIfExists,
  getTableState,
  getVectorStoreHealth,
  getWorldBookTableForRead,
  isLanceReadRaceError,
  optimizeTable,
  raceWithSignal,
  retryAfterSchemaDriftReset,
  runStartupVectorMaintenance,
  safeTableDelete,
  scheduleOptimize,
  sqlValue,
  stopIndexHealthMonitor,
  upsertEmbeddingRows,
  withReadRetry,
  withWriteLock,
  type EmbeddingRow,
  type Table,
} from "./vector-store/providers/lancedb";

// LanceDB infrastructure now lives in the provider module. Re-export the symbols
// that other modules import through the embeddings.service namespace (main.ts,
// routes) so their existing import paths keep working unchanged.
export {
  getVectorStoreHealth,
  optimizeTable,
  runStartupVectorMaintenance,
  stopIndexHealthMonitor,
};

export const EMBEDDING_SETTINGS_KEY = "embeddingConfig";
const EMBEDDING_SECRET_KEY = "embedding_api_key";
const EMBEDDING_PROFILE_SECRET_PREFIX = "embedding-profile";
const PROFILE_SECRET_FIELD_API_KEY = "apiKey";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORLD_BOOK_VECTOR_VERSION = 4;
const WORLD_BOOK_VECTOR_VERSION_KEY = "worldBookVectorVersion";
const worldBookVectorConnectionRevisions = new Map<string, number>();
const WORLD_BOOK_ROW_SCAN_FALLBACK_LIMIT = 10_000;
/** Default safety timeout for embedding API requests. Prevents a hanging
 *  upstream server from stalling the entire generation pipeline.
 *  User-configurable via EmbeddingConfig.request_timeout (seconds). */
const DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS = 120_000; // 120 seconds

export const EMBEDDING_ERROR_CODES = {
  PROVIDER_UNAVAILABLE: "embedding_provider_unavailable",
  FALLBACK_EXHAUSTED: "embedding_fallback_exhausted",
} as const;

export type EmbeddingErrorCode = typeof EMBEDDING_ERROR_CODES[keyof typeof EMBEDDING_ERROR_CODES];

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;
  constructor(code: EmbeddingErrorCode, message: string, readonly retry: WorldBookVectorFailure = { retryable: false }) {
    super(message);
    this.name = "EmbeddingError";
    this.code = code;
  }
}

function getWorldBookVectorFailure(err: unknown): WorldBookVectorFailure {
  if (err instanceof EmbeddingError) return err.retry;
  if (err instanceof ProviderRequestError) return err;
  // Network, timeouts, and unclassified failures get a bounded retry budget.
  return { retryable: true };
}

class WorldBookReindexDeferredError extends Error {}

export function isEmbeddingAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  if (name === "AbortError") return true;
  // A background embedding preempted by interactive work is a cancellation,
  // not a provider failure: do not burn the fallback chain on it.
  if ((err as { code?: string }).code === "INFERENCE_PREEMPTED") return true;
  const message = (err as { message?: string }).message || "";
  return name === "DOMException" && /abort/i.test(message);
}

function embeddingProviderSecretKey(provider: string): string {
  return `${EMBEDDING_SECRET_KEY}_${provider}`;
}

/** Host-only secret path. Never include this string in DTOs, logs, or errors. */
export function embeddingProfileSecretKey(profileId: string, field = PROFILE_SECRET_FIELD_API_KEY): string {
  return `${EMBEDDING_PROFILE_SECRET_PREFIX}/${profileId}/${field}`;
}

export function isUsableProfileId(id: unknown): id is string {
  return typeof id === "string" && UUID_RE.test(id);
}

function ensureProfileId(id: unknown): string {
  return isUsableProfileId(id) ? id : uuidv4();
}

async function readEmbeddingSecret(
  userId: string,
  provider: string,
  readSecret: (userId: string, key: string) => Promise<string | null>,
): Promise<string | null> {
  const scopedKey = embeddingProviderSecretKey(provider);
  const scoped = await readSecret(userId, scopedKey);
  if (scoped && scoped.length > 0) return scoped;
  // AI Studio had no flat configuration before it had provider-scoped keys.
  if (provider === "google") return null;

  const legacy = await readSecret(userId, EMBEDDING_SECRET_KEY);
  if (!legacy || legacy.length === 0) return null;

  await secretsSvc.putSecret(userId, scopedKey, legacy);
  secretsSvc.deleteSecret(userId, EMBEDDING_SECRET_KEY);
  return legacy;
}

async function getEmbeddingSecret(userId: string, provider: string): Promise<string | null> {
  return readEmbeddingSecret(userId, provider, secretsSvc.getSecret);
}

async function hasEmbeddingSecret(userId: string, provider: string): Promise<boolean> {
  const secret = await readEmbeddingSecret(userId, provider, secretsSvc.getSecretForStatus);
  return !!secret && secret.length > 0;
}

async function putEmbeddingSecret(userId: string, provider: string, value: string): Promise<void> {
  await secretsSvc.putSecret(userId, embeddingProviderSecretKey(provider), value);
  secretsSvc.deleteSecret(userId, EMBEDDING_SECRET_KEY);
}

function deleteEmbeddingSecret(userId: string, provider: string): void {
  secretsSvc.deleteSecret(userId, embeddingProviderSecretKey(provider));
  secretsSvc.deleteSecret(userId, EMBEDDING_SECRET_KEY);
}

async function hasProfileSecret(userId: string, profile: Pick<EmbeddingConnectionProfile, "id" | "provider">): Promise<boolean> {
  if (isUsableProfileId(profile.id)) {
    const scoped = await secretsSvc.getSecretForStatus(userId, embeddingProfileSecretKey(profile.id));
    if (scoped && scoped.length > 0) return true;
    // PR 309 briefly sourced embedding profiles from the general LLM
    // Connections list. Keep those users working while the snapshot is moved
    // into the dedicated embedding-connection workflow.
    const legacyConnectionSecret = profile.provider === "google" ? null
      : await secretsSvc.getSecretForStatus(userId, `connection_${profile.id}_api_key`);
    if (legacyConnectionSecret && legacyConnectionSecret.length > 0) return true;
  }
  return hasEmbeddingSecret(userId, profile.provider);
}

async function resolveProfileSecret(
  userId: string,
  profile: Pick<EmbeddingConnectionProfile, "id" | "provider">,
): Promise<string | null> {
  if (isUsableProfileId(profile.id)) {
    const scoped = await secretsSvc.getSecret(userId, embeddingProfileSecretKey(profile.id));
    if (scoped && scoped.length > 0) return scoped;
    const legacyConnectionSecret = profile.provider === "google" ? null
      : await secretsSvc.getSecret(userId, `connection_${profile.id}_api_key`);
    if (legacyConnectionSecret && legacyConnectionSecret.length > 0) {
      // Copy instead of moving: the original LLM connection may still be in
      // active use for chat generation.
      await putProfileSecret(userId, profile.id, legacyConnectionSecret);
      return legacyConnectionSecret;
    }
  }
  return getEmbeddingSecret(userId, profile.provider);
}

async function putProfileSecret(userId: string, profileId: string, value: string): Promise<void> {
  await secretsSvc.putSecret(userId, embeddingProfileSecretKey(profileId), value);
}

function deleteProfileSecret(userId: string, profileId: string): void {
  secretsSvc.deleteSecret(userId, embeddingProfileSecretKey(profileId));
}

/** Combine an optional external abort signal with an internal timeout into a
 *  single signal. Used so callers (like an active generation) can cancel an
 *  in-flight embedding request without waiting for its own timeout. */
function linkTimeoutSignal(
  external: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutController = new AbortController();
  const timer = timeoutMs > 0
    ? setTimeout(() => timeoutController.abort(), timeoutMs)
    : null;
  const combined = external
    ? AbortSignal.any([external, timeoutController.signal])
    : timeoutController.signal;
  return {
    signal: combined,
    cleanup: () => { if (timer) clearTimeout(timer); },
  };
}

function resolveAbortError(signal: AbortSignal | undefined, fallbackMessage = "Aborted"): Error {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) return signal.reason;
    if (signal.reason != null) return new Error(String(signal.reason));
  }
  return new DOMException(fallbackMessage, "AbortError");
}

export type EmbeddingProvider =
  | "openai-compatible"
  | "openai"
  | "mistral"
  | "cohere"
  | "openrouter"
  | "electronhub"
  | "bananabread"
  | "nanogpt"
  | "nvidia-nim"
  | "google"
  | "google_vertex";

/**
 * Connection and retrieval options remembered for each embedding provider.
 * `enabled` remains global: the active embedding model is shared by the
 * vector store, while switching providers should not discard its setup.
 */
export interface EmbeddingProviderProfile {
  api_url: string;
  model: string;
  dimensions: number | null;
  send_dimensions: boolean;
  retrieval_top_k: number;
  hybrid_weight_mode: "keyword_first" | "balanced" | "vector_first";
  preferred_context_size: number;
  batch_size: number;
  similarity_threshold: number;
  rerank_cutoff: number;
  vectorize_world_books: boolean;
  vectorize_chat_messages: boolean;
  vectorize_chat_documents: boolean;
  chat_memory_mode: "conservative" | "balanced" | "aggressive";
  request_timeout: number;
  vertex_region?: string;
}

export interface EmbeddingProviderProfileWithStatus extends EmbeddingProviderProfile {
  has_api_key: boolean;
}

export interface EmbeddingConnectionProfile {
  id: string;
  /** User-facing label for this dedicated embedding connection. */
  name?: string;
  provider: string;
  model: string;
  api_url: string;
  dimensions: number | null;
  enabled: boolean;
  /** Google Vertex AI region. Ignored for non-Vertex providers. */
  vertex_region?: string;
  /** Google Vertex project id. Host-resolved; never a secret. */
  vertex_project?: string;
}

export interface EmbeddingConnectionProfileStatus extends EmbeddingConnectionProfile {
  hasSecret: boolean;
}

export interface EmbeddingConfig {
  enabled: boolean;
  provider: EmbeddingProvider;
  api_url: string;
  model: string;
  dimensions: number | null;
  send_dimensions: boolean;
  retrieval_top_k: number;
  hybrid_weight_mode: "keyword_first" | "balanced" | "vector_first";
  preferred_context_size: number;
  batch_size: number;
  similarity_threshold: number;
  rerank_cutoff: number;
  vectorize_world_books: boolean;
  vectorize_chat_messages: boolean;
  vectorize_chat_documents: boolean;
  chat_memory_mode: "conservative" | "balanced" | "aggressive";
  /** Timeout in seconds for individual embedding API requests.
   *  0 = no timeout. Default: 60. */
  request_timeout: number;
  /** Google Vertex AI region. Only used when `provider === "google_vertex"`.
   *  The `api_url` field is ignored for Vertex — host is derived from this. */
  vertex_region?: string;
  /** Saved, non-secret settings for each provider. API keys live in the
   * encrypted secret store under provider-specific keys. */
  provider_profiles?: Partial<Record<EmbeddingProvider, EmbeddingProviderProfile>>;
  vertex_project?: string;
  connectionProfiles?: EmbeddingConnectionProfile[];
  primaryProfileId?: string | null;
  fallbackProfileIds?: string[];
}

export interface EmbeddingConfigWithStatus extends EmbeddingConfig {
  has_api_key: boolean;
  provider_profiles?: Partial<Record<EmbeddingProvider, EmbeddingProviderProfileWithStatus>>;
  /** True when the returned config belongs to the server owner and the caller
   *  is a non-owner receiving it by inheritance. Non-owners cannot mutate an
   *  inherited config and share the owner's API key / billing. */
  inherited?: boolean;
  connectionProfiles: EmbeddingConnectionProfileStatus[];
  primaryProfileId: string | null;
  fallbackProfileIds: string[];
}

export interface EmbeddingModelsPreviewInput {
  profile_id?: string;
  provider?: EmbeddingProvider;
  api_url?: string;
  api_key?: string;
}

export interface WorldBookEmbeddingMetadata {
  comment?: string;
  key?: string[];
  keysecondary?: string[];
  world_book_id?: string;
  search_text?: string;
  vector_version?: number;
  chunk_index?: number;
  chunk_count?: number;
}

export interface WorldBookSearchCandidate {
  entry_id: string;
  distance: number;
  lexical_score: number | null;
  /** Bounded, provider-scale-independent BM25 evidence used by reranking. */
  lexical_strength?: number;
  content: string;
  searchTextPreview: string;
  metadata: WorldBookEmbeddingMetadata;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

/**
 * Convert provider-specific positive BM25 magnitudes into a bounded robust
 * signal. Log centering makes the result exactly invariant to uniform positive
 * scaling; median/MAD keeps isolated score outliers from setting the scale.
 */
export function normalizeBm25Scores(
  scores: Array<number | null | undefined>,
): number[] {
  const positiveLogs = scores
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score) && score > 0)
    .map((score) => Math.log(score));
  if (positiveLogs.length === 0) return scores.map(() => 0);

  const center = median(positiveLogs);
  const mad = median(positiveLogs.map((value) => Math.abs(value - center)));
  const scale = Math.max(1.4826 * mad, 0.25);
  return scores.map((score) => {
    if (typeof score !== "number" || !Number.isFinite(score) || score <= 0) return 0;
    const z = Math.max(-6, Math.min(6, (Math.log(score) - center) / scale));
    return 1 / (1 + Math.exp(-z));
  });
}

// ---------------------------------------------------------------------------
// Chat Memory Settings — fine-grained control over long-term memory
// ---------------------------------------------------------------------------

export interface ChatMemorySettings {
  /** Automatically warm chat chunks when a chat is opened */
  autoWarmup: boolean;

  // --- Chunking ---
  chunkTargetTokens: number;      // Default 800. Range: 200–2000
  chunkMaxTokens: number;         // Default 1600. Range: chunkTargetTokens–4000
  chunkOverlapTokens: number;     // Default 120. Range: 0–500

  // --- Exclusion ---
  exclusionWindow: number;        // Default 20. Range: 5–50. Recent messages skipped during search

  // --- Retrieval ---
  queryContextSize: number;       // Default 6. Range: 1–64. Messages used to build query vector
  retrievalTopK: number;          // Default 4. Range: 1+
  similarityThreshold: number;    // Maximum cosine distance (lower = closer). Default 0 (disabled). Range: 0–2

  // --- Query ---
  queryStrategy: "recent_messages" | "last_user_message" | "weighted_recent";
  queryMaxTokens: number;         // Default 8000

  // --- Formatting ---
  memoryHeaderTemplate: string;   // Wraps entire block. Default below
  chunkTemplate: string;          // Per-chunk. Default: "{{content}}". Supports: {{content}}, {{score}}, {{startIndex}}, {{endIndex}}
  chunkSeparator: string;         // Default: "\n---\n"

  // --- Chunk Splitting ---
  splitOnSceneBreaks: boolean;    // Default true. Force split at ---, ***, <scene_break>
  splitOnTimeGapMinutes: number;  // Default 0 (disabled). Force split after N minutes idle
  maxMessagesPerChunk: number;    // Default 0 (unlimited)

  // --- Quick Mode ---
  quickMode: "conservative" | "balanced" | "aggressive" | null; // Default "balanced". null = manual

  // --- Injection Strategy ---
  injectionStrategy: "fallback" | "macro_only" | "disabled"; // Default "macro_only"
}

export interface PerChatMemoryOverrides {
  enabled?: boolean;          // false = disable memory for this chat
  retrievalTopK?: number;     // Override retrieval count
  exclusionWindow?: number;   // Override exclusion window
}

const LEGACY_CHAT_MEMORY_HEADER_TEMPLATE = "Relevant context from earlier in this conversation:\n{{memories}}";
const LEGACY_CHAT_MEMORY_CHUNK_TEMPLATE = "{{content}}";

export const DEFAULT_CHAT_MEMORY_HEADER_TEMPLATE = `Long-term continuity notes from earlier in this conversation.
These are retrieval results, not live chat history.
Use them only to preserve continuity.
Do not quote, continue, imitate, or replay their wording, actions, emotional beats, or dialogue.
If an event appears complete, treat it as background consequence rather than repeating it.

{{memories}}`;

export const DEFAULT_CHAT_MEMORY_CHUNK_TEMPLATE = `Earlier retrieved context:
{{content}}

Use only the continuity-relevant facts/state above. Do not reuse its phrasing.`;

export const DEFAULT_CHAT_MEMORY_SETTINGS: ChatMemorySettings = {
  autoWarmup: false,
  chunkTargetTokens: 800,
  chunkMaxTokens: 1600,
  chunkOverlapTokens: 120,
  exclusionWindow: 20,
  queryContextSize: 6,
  retrievalTopK: 4,
  similarityThreshold: 0,
  queryStrategy: "recent_messages",
  queryMaxTokens: 8000,
  memoryHeaderTemplate: DEFAULT_CHAT_MEMORY_HEADER_TEMPLATE,
  chunkTemplate: DEFAULT_CHAT_MEMORY_CHUNK_TEMPLATE,
  chunkSeparator: "\n---\n",
  splitOnSceneBreaks: true,
  splitOnTimeGapMinutes: 0,
  maxMessagesPerChunk: 0,
  quickMode: "balanced",
  injectionStrategy: "macro_only",
};

const CHAT_MEMORY_SETTINGS_KEY = "chatMemorySettings";

/**
 * Normalize user-provided ChatMemorySettings, filling in defaults.
 */
export function normalizeChatMemorySettings(input: any): ChatMemorySettings {
  const d = DEFAULT_CHAT_MEMORY_SETTINGS;
  return {
    autoWarmup: input?.autoWarmup !== undefined ? !!input.autoWarmup : d.autoWarmup,
    chunkTargetTokens: clampInt(input?.chunkTargetTokens, 200, 2000, d.chunkTargetTokens),
    chunkMaxTokens: clampInt(input?.chunkMaxTokens, 400, 4000, d.chunkMaxTokens),
    chunkOverlapTokens: clampInt(input?.chunkOverlapTokens, 0, 500, d.chunkOverlapTokens),
    exclusionWindow: clampInt(input?.exclusionWindow, 5, 50, d.exclusionWindow),
    queryContextSize: clampInt(input?.queryContextSize, 1, 64, d.queryContextSize),
    retrievalTopK: clampInt(input?.retrievalTopK, 1, Infinity, d.retrievalTopK),
    similarityThreshold: clampFloat(input?.similarityThreshold, 0, 2, d.similarityThreshold),
    queryStrategy: ["recent_messages", "last_user_message", "weighted_recent"].includes(input?.queryStrategy)
      ? input.queryStrategy : d.queryStrategy,
    queryMaxTokens: clampInt(input?.queryMaxTokens, 1000, 32000, d.queryMaxTokens),
    memoryHeaderTemplate: typeof input?.memoryHeaderTemplate === "string"
      ? (input.memoryHeaderTemplate === LEGACY_CHAT_MEMORY_HEADER_TEMPLATE ? d.memoryHeaderTemplate : input.memoryHeaderTemplate)
      : d.memoryHeaderTemplate,
    chunkTemplate: typeof input?.chunkTemplate === "string"
      ? (input.chunkTemplate === LEGACY_CHAT_MEMORY_CHUNK_TEMPLATE ? d.chunkTemplate : input.chunkTemplate)
      : d.chunkTemplate,
    chunkSeparator: typeof input?.chunkSeparator === "string" ? input.chunkSeparator : d.chunkSeparator,
    splitOnSceneBreaks: input?.splitOnSceneBreaks !== undefined ? !!input.splitOnSceneBreaks : d.splitOnSceneBreaks,
    splitOnTimeGapMinutes: clampInt(input?.splitOnTimeGapMinutes, 0, 1440, d.splitOnTimeGapMinutes),
    maxMessagesPerChunk: clampInt(input?.maxMessagesPerChunk, 0, 100, d.maxMessagesPerChunk),
    quickMode: input?.quickMode === null ? null
      : ["conservative", "balanced", "aggressive"].includes(input?.quickMode) ? input.quickMode
      : d.quickMode,
    injectionStrategy: ["fallback", "macro_only", "disabled"].includes(input?.injectionStrategy)
      ? input.injectionStrategy
      : d.injectionStrategy,
  };
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function clampFloat(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

// ─── LTCM Config Hash ─────────────────────────────────────────
// Detects when chunking settings or compilation logic change so stale
// chunks can be lazily rebuilt per-chat at the next generation.

/**
 * Bump this when the chunk compilation logic changes in a breaking way.
 * Any chat whose stored hash doesn't match the current hash will get
 * its chunks rebuilt on the next generation.
 */
export const LTCM_FORMAT_VERSION = 4;

/**
 * Compute a deterministic hash from the settings that affect how chunks
 * are compiled. Changes to retrieval-only settings (topK, exclusionWindow,
 * templates) do NOT trigger a rebuild — only structural chunking params.
 */
export function computeChatMemoryHash(
  settings: ChatMemorySettings,
  embeddingModel?: string,
): string {
  const input = JSON.stringify({
    v: LTCM_FORMAT_VERSION,
    ct: settings.chunkTargetTokens,
    cm: settings.chunkMaxTokens,
    co: settings.chunkOverlapTokens,
    sb: settings.splitOnSceneBreaks,
    tg: settings.splitOnTimeGapMinutes,
    mm: settings.maxMessagesPerChunk,
    em: embeddingModel || "",
  });
  // FNV-1a 32-bit — fast, deterministic, good enough for config comparison
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Resolve effective chat memory parameters. When quickMode is active,
 * the preset map values override the fine-grained fields (backward compat).
 * Falls back to legacy EmbeddingConfig fields when chatMemorySettings doesn't exist.
 */
export function resolveEffectiveChatMemorySettings(
  chatMemorySettings: ChatMemorySettings | null,
  legacyCfg: EmbeddingConfig,
): ChatMemorySettings {
  // Start from explicit settings or defaults
  let settings = chatMemorySettings ?? { ...DEFAULT_CHAT_MEMORY_SETTINGS };

  // If no explicit settings exist, derive from legacy EmbeddingConfig
  if (!chatMemorySettings) {
    settings = {
      ...DEFAULT_CHAT_MEMORY_SETTINGS,
      retrievalTopK: legacyCfg.retrieval_top_k,
      queryContextSize: legacyCfg.preferred_context_size || DEFAULT_CHAT_MEMORY_SETTINGS.queryContextSize,
      similarityThreshold: legacyCfg.similarity_threshold,
      quickMode: legacyCfg.chat_memory_mode,
    };
  }

  // When quickMode is active, overlay the preset values
  if (settings.quickMode) {
    const presetParams = getChatMemoryParams(settings.quickMode);
    settings = {
      ...settings,
      chunkTargetTokens: presetParams.chunkTargetTokens,
      chunkMaxTokens: presetParams.chunkMaxTokens,
      chunkOverlapTokens: presetParams.chunkOverlapTokens,
      exclusionWindow: presetParams.exclusionWindow,
    };
  }

  return settings;
}

/**
 * Load ChatMemorySettings from the settings table for a user.
 */
export function loadChatMemorySettings(userId: string): ChatMemorySettings | null {
  const setting = settingsSvc.getSetting(userId, CHAT_MEMORY_SETTINGS_KEY);
  if (!setting?.value) return null;
  return normalizeChatMemorySettings(setting.value);
}

/** Shared by basic recall and Cortex, including users with only legacy settings. */
export async function getChatMemoryDistanceThreshold(
  userId: string,
  settings: ChatMemorySettings | null = loadChatMemorySettings(userId),
): Promise<number> {
  return settings?.similarityThreshold ?? (await getEmbeddingConfig(userId)).similarity_threshold;
}

/**
 * Save ChatMemorySettings to the settings table for a user.
 */
export function saveChatMemorySettings(userId: string, input: any): ChatMemorySettings {
  const normalized = normalizeChatMemorySettings(input);
  settingsSvc.putSetting(userId, CHAT_MEMORY_SETTINGS_KEY, normalized);
  return normalized;
}

const PROVIDER_DEFAULT_URL: Record<EmbeddingProvider, string> = {
  "openai-compatible": "https://api.openai.com/v1/embeddings",
  openai: "https://api.openai.com/v1/embeddings",
  mistral: "https://api.mistral.ai/v1/embeddings",
  cohere: "https://api.cohere.com/v2/embed",
  openrouter: "https://openrouter.ai/api/v1/embeddings",
  electronhub: "https://api.electronhub.top/v1/embeddings",
  bananabread: "http://localhost:8008/v1/embeddings",
  nanogpt: "https://nano-gpt.com/api/v1/embeddings",
  "nvidia-nim": "https://integrate.api.nvidia.com/v1/embeddings",
  google: "https://generativelanguage.googleapis.com/v1beta",
  // Vertex derives its host from vertex_region — this is a cosmetic default.
  google_vertex: "https://aiplatform.googleapis.com",
};

function isKnownEmbeddingProvider(provider: string): provider is EmbeddingProvider {
  return VALID_EMBEDDING_PROVIDERS.includes(provider as EmbeddingProvider);
}

function providerDefaultModel(provider: string): string {
  if (provider === "mistral") return "mistral-embed";
  if (provider === "cohere") return "embed-v4.0";
  if (provider === "bananabread") return "mixedbread-ai/mxbai-embed-large-v1";
  if (provider === "nanogpt") return "text-embedding-3-small";
  if (provider === "openrouter") return "text-embedding-3-small";
  if (provider === "electronhub") return "text-embedding-3-small";
  if (provider === "openai") return "text-embedding-3-small";
  if (provider === "nvidia-nim") return "nvidia/nemotron-3-embed-1b";
  if (provider === "google") return "gemini-embedding-2";
  if (provider === "google_vertex") return "gemini-embedding-001";
  return "text-embedding-3-small";
}

function providerAllowsCustomApiUrl(provider: string): boolean {
  // NIM's hosted API is the default, but self-hosted NIM deployments expose
  // the same OpenAI-compatible endpoint and may offer additional models.
  return provider === "openai-compatible" || provider === "bananabread" || provider === "nvidia-nim" || !isKnownEmbeddingProvider(provider);
}

function providerDefaultUrl(provider: string): string {
  if (isKnownEmbeddingProvider(provider)) return PROVIDER_DEFAULT_URL[provider];
  return PROVIDER_DEFAULT_URL["openai-compatible"];
}

function defaultConfig(provider: EmbeddingProvider = "openai-compatible"): EmbeddingConfig {
  return {
    enabled: false,
    provider,
    api_url: PROVIDER_DEFAULT_URL[provider],
    model: providerDefaultModel(provider),
    dimensions: null,
    send_dimensions: false,
    retrieval_top_k: 4,
    hybrid_weight_mode: "balanced",
    preferred_context_size: 6,
    batch_size: 50,
    similarity_threshold: 0,
    rerank_cutoff: 0,
    vectorize_world_books: true,
    vectorize_chat_messages: false,
    vectorize_chat_documents: true,
    chat_memory_mode: "balanced",
    request_timeout: 120,
    vertex_region: provider === "google_vertex" ? "global" : undefined,
    connectionProfiles: [],
    primaryProfileId: null,
    fallbackProfileIds: [],
  };
}

const VALID_EMBEDDING_PROVIDERS: EmbeddingProvider[] = [
  "openai-compatible", "openai", "mistral", "cohere", "openrouter", "electronhub", "bananabread", "nanogpt", "nvidia-nim", "google", "google_vertex",
];

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeProfileDimensions(value: unknown): number | null {
  return Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : null;
}

export function areProfileDimensionsCompatible(
  primary: Pick<EmbeddingConnectionProfile, "dimensions"> | null | undefined,
  candidate: Pick<EmbeddingConnectionProfile, "dimensions">,
): boolean {
  if (!primary) return true;
  if (primary.dimensions == null || candidate.dimensions == null) return true;
  return primary.dimensions === candidate.dimensions;
}

function stripProfileSecrets<T extends Record<string, any>>(profile: T): EmbeddingConnectionProfile {
  const rawProvider = typeof profile.provider === "string" && profile.provider.trim()
    ? profile.provider.trim()
    : "openai-compatible";
  // General Connections calls its arbitrary OpenAI-compatible provider
  // "custom". Embedding drivers call the same protocol
  // "openai-compatible"; canonicalize snapshots created by the brief shared
  // workflow so they remain runnable after becoming dedicated connections.
  const provider = rawProvider === "custom" ? "openai-compatible" : rawProvider;
  return {
    id: ensureProfileId(profile.id),
    name: typeof profile.name === "string" && profile.name.trim()
      ? profile.name.trim()
      : embeddingProviderDisplayName(provider),
    provider,
    model: typeof profile.model === "string" && profile.model.trim()
      ? profile.model.trim()
      : providerDefaultModel(typeof profile.provider === "string" ? profile.provider : "openai-compatible"),
    api_url: provider !== "google" && typeof profile.api_url === "string" && profile.api_url.trim()
      ? profile.api_url.trim()
      : providerDefaultUrl(provider),
    dimensions: normalizeProfileDimensions(profile.dimensions),
    enabled: profile.enabled !== undefined ? !!profile.enabled : true,
    vertex_region: normalizeOptionalString(profile.vertex_region),
    vertex_project: normalizeOptionalString(profile.vertex_project),
  };
}

function embeddingProviderDisplayName(provider: string): string {
  const names: Record<string, string> = {
    "openai-compatible": "OpenAI Compatible",
    openai: "OpenAI",
    mistral: "Mistral",
    cohere: "Cohere",
    openrouter: "OpenRouter",
    electronhub: "ElectronHub",
    bananabread: "BananaBread",
    nanogpt: "Nano-GPT",
    "nvidia-nim": "NVIDIA NIM",
    google: "Google AI Studio",
    google_vertex: "Google Vertex AI",
  };
  return names[provider] ?? provider;
}

function profileFromLegacyFields(input: {
  provider: string;
  api_url: string;
  model: string;
  dimensions: number | null;
  vertex_region?: string;
  vertex_project?: string;
}, existingId?: unknown): EmbeddingConnectionProfile {
  return stripProfileSecrets({
    id: existingId,
    provider: input.provider,
    api_url: input.api_url,
    model: input.model,
    dimensions: input.dimensions,
    enabled: true,
    vertex_region: input.vertex_region,
    vertex_project: input.vertex_project,
  });
}

export function selectFallbackChain(cfg: {
  connectionProfiles?: EmbeddingConnectionProfile[] | null;
  primaryProfileId?: string | null;
  fallbackProfileIds?: string[] | null;
}): EmbeddingConnectionProfile[] {
  const profiles = Array.isArray(cfg.connectionProfiles) ? cfg.connectionProfiles : [];
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const chain: EmbeddingConnectionProfile[] = [];
  const seen = new Set<string>();

  const push = (profile: EmbeddingConnectionProfile | undefined, requireCompatWith?: EmbeddingConnectionProfile) => {
    if (!profile || !profile.enabled || seen.has(profile.id)) return;
    if (requireCompatWith && !areProfileDimensionsCompatible(requireCompatWith, profile)) return;
    seen.add(profile.id);
    chain.push(profile);
  };

  const primary = (cfg.primaryProfileId && byId.get(cfg.primaryProfileId)) || profiles[0];
  push(primary);

  const fallbackIds = Array.isArray(cfg.fallbackProfileIds) ? cfg.fallbackProfileIds : [];
  for (const id of fallbackIds) {
    push(byId.get(id), chain[0]);
  }

  return chain;
}

function storedBlobHasProfiles(value: unknown): boolean {
  return !!value && typeof value === "object" && Array.isArray((value as { connectionProfiles?: unknown }).connectionProfiles)
    && (value as { connectionProfiles: unknown[] }).connectionProfiles.length > 0;
}

function persistableConfig(cfg: EmbeddingConfig): EmbeddingConfig {
  return {
    ...cfg,
    connectionProfiles: (cfg.connectionProfiles ?? []).map((profile) => stripProfileSecrets(profile)),
    primaryProfileId: cfg.primaryProfileId ?? null,
    fallbackProfileIds: Array.isArray(cfg.fallbackProfileIds) ? cfg.fallbackProfileIds.filter(isUsableProfileId) : [],
  };
}

function sanitizeEmbeddingError(err: unknown, secrets: Array<string | null | undefined> = []): Error {
  const original = err instanceof Error ? err : new Error(String(err));
  let message = original.message || "Embedding request failed";
  message = message.replace(/embedding-profile\/[^\s"'\\]+/gi, "[redacted]");
  for (const secret of secrets) {
    if (secret && secret.length > 0) message = message.split(secret).join("[redacted]");
  }
  message = message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  if (err instanceof EmbeddingError) return new EmbeddingError(err.code, message, err.retry);
  const out = new Error(message);
  out.name = original.name;
  return out;
}

function resolveStoredProvider(rawProvider: unknown, fallback: EmbeddingProvider): EmbeddingProvider {
  if (typeof rawProvider !== "string" || !rawProvider.trim()) return fallback;
  const trimmed = rawProvider.trim();
  return isKnownEmbeddingProvider(trimmed) ? trimmed : fallback;
}

function toProviderProfile(config: EmbeddingConfig): EmbeddingProviderProfile {
  const {
    enabled: _enabled,
    provider: _provider,
    provider_profiles: _providerProfiles,
    ...profile
  } = config;
  return profile;
}

function normalizeProviderProfiles(input: any): Partial<Record<EmbeddingProvider, EmbeddingProviderProfile>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const profiles: Partial<Record<EmbeddingProvider, EmbeddingProviderProfile>> = {};
  for (const provider of VALID_EMBEDDING_PROVIDERS) {
    if (!input[provider] || typeof input[provider] !== "object" || Array.isArray(input[provider])) continue;
    profiles[provider] = toProviderProfile(normalizeConfig({ ...input[provider], provider }));
  }
  return profiles;
}

function normalizeConfig(input: any): EmbeddingConfig {
  const rawProvider = typeof input?.provider === "string" ? input.provider.trim() : "";
  // Preserve unknown provider ids on the stored blob; only fill a missing provider.
  const provider: EmbeddingProvider = rawProvider
    ? (isKnownEmbeddingProvider(rawProvider) ? rawProvider : rawProvider as EmbeddingProvider)
    : "openai-compatible";
  const base = defaultConfig(resolveStoredProvider(provider, "openai-compatible"));
  const api_url = providerAllowsCustomApiUrl(provider)
    ? (typeof input?.api_url === "string" && input.api_url.trim() ? input.api_url.trim() : providerDefaultUrl(provider))
    : providerDefaultUrl(provider);
  const model = typeof input?.model === "string" && input.model.trim() ? input.model.trim() : providerDefaultModel(provider);
  const dimensions = Number.isFinite(input?.dimensions) && input.dimensions > 0 ? Math.floor(input.dimensions) : null;
  const vertex_region = provider === "google_vertex" || typeof input?.vertex_region === "string"
    ? (normalizeOptionalString(input?.vertex_region) ?? (provider === "google_vertex" ? base.vertex_region : undefined))
    : undefined;
  const vertex_project = normalizeOptionalString(input?.vertex_project);

  const rawProfiles: any[] = Array.isArray(input?.connectionProfiles) ? input.connectionProfiles : [];
  let connectionProfiles = rawProfiles
    .filter((profile: unknown) => profile && typeof profile === "object")
    .map((profile: any) => stripProfileSecrets(profile));

  if (connectionProfiles.length === 0) {
    connectionProfiles = [profileFromLegacyFields({
      provider,
      api_url,
      model,
      dimensions,
      vertex_region,
      vertex_project,
    })];
  }

  const usableIds = new Set(connectionProfiles.map((profile) => profile.id));
  let primaryProfileId = isUsableProfileId(input?.primaryProfileId) && usableIds.has(input.primaryProfileId)
    ? input.primaryProfileId
    : connectionProfiles[0].id;
  const fallbackProfileIds = (Array.isArray(input?.fallbackProfileIds) ? input.fallbackProfileIds : [])
    .filter((id: unknown): id is string => isUsableProfileId(id) && usableIds.has(id) && id !== primaryProfileId);

  const primary = connectionProfiles.find((profile) => profile.id === primaryProfileId) ?? connectionProfiles[0];
  primaryProfileId = primary.id;

  const normalized: EmbeddingConfig = {
    enabled: input?.enabled !== undefined ? !!input.enabled : base.enabled,
    provider: (isKnownEmbeddingProvider(primary.provider) ? primary.provider : provider) as EmbeddingProvider,
    api_url: primary.api_url || api_url,
    model: primary.model || model,
    dimensions: primary.dimensions ?? dimensions,
    send_dimensions: input?.send_dimensions !== undefined ? !!input.send_dimensions : base.send_dimensions,
    retrieval_top_k:
      Number.isFinite(input?.retrieval_top_k) && input.retrieval_top_k > 0
        ? Math.floor(input.retrieval_top_k)
        : base.retrieval_top_k,
    hybrid_weight_mode:
      input?.hybrid_weight_mode === "keyword_first" ||
      input?.hybrid_weight_mode === "balanced" ||
      input?.hybrid_weight_mode === "vector_first"
        ? input.hybrid_weight_mode
        : base.hybrid_weight_mode,
    preferred_context_size:
      Number.isFinite(input?.preferred_context_size) && input.preferred_context_size > 0
        ? Math.min(64, Math.floor(input.preferred_context_size))
        : base.preferred_context_size,
    batch_size:
      Number.isFinite(input?.batch_size) && input.batch_size > 0
        ? Math.min(200, Math.max(1, Math.floor(input.batch_size)))
        : base.batch_size,
    similarity_threshold:
      Number.isFinite(input?.similarity_threshold) && input.similarity_threshold >= 0
        ? Math.min(2, input.similarity_threshold)
        : base.similarity_threshold,
    rerank_cutoff:
      Number.isFinite(input?.rerank_cutoff) && input.rerank_cutoff >= 0
        ? Math.min(2, input.rerank_cutoff)
        : base.rerank_cutoff,
    vectorize_world_books:
      input?.vectorize_world_books !== undefined ? !!input.vectorize_world_books : base.vectorize_world_books,
    vectorize_chat_messages:
      input?.vectorize_chat_messages !== undefined ? !!input.vectorize_chat_messages : base.vectorize_chat_messages,
    vectorize_chat_documents:
      input?.vectorize_chat_documents !== undefined ? !!input.vectorize_chat_documents : base.vectorize_chat_documents,
    chat_memory_mode:
      input?.chat_memory_mode === "conservative" ||
      input?.chat_memory_mode === "balanced" ||
      input?.chat_memory_mode === "aggressive"
        ? input.chat_memory_mode
        : base.chat_memory_mode,
    request_timeout:
      Number.isFinite(input?.request_timeout) && input.request_timeout >= 0
        ? Math.min(300, input.request_timeout)
        : base.request_timeout,
    vertex_region: primary.provider === "google_vertex"
      ? (primary.vertex_region || vertex_region || "global")
      : (primary.vertex_region || vertex_region),
    vertex_project: primary.vertex_project || vertex_project,
    connectionProfiles,
    primaryProfileId,
    fallbackProfileIds,
  };
  const profiles = normalizeProviderProfiles(input?.provider_profiles);
  // Existing installs only have the legacy flat config. Surface it as this
  // provider's first profile so the UI can switch away and back without a
  // migration step or a first-save data loss.
  if (!profiles[provider]) profiles[provider] = toProviderProfile(normalized);
  normalized.provider_profiles = profiles;
  return normalized;
}

/**
 * Resolve the final embedding request URL from user-provided api_url.
 *
 * - Already ends with /embeddings or /embed → use as-is
 * - No path or just "/"                     → append /v1/embeddings
 * - Has a partial path (e.g. /v1)           → append /embeddings
 */
function resolveEmbeddingUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    // Already ends with an embedding endpoint — use as-is
    if (/\/(embeddings|embed)$/.test(path)) {
      return trimmed;
    }
    if (!path || path === "/") {
      // Bare base URL — add full /v1/embeddings
      parsed.pathname = "/v1/embeddings";
    } else {
      // Partial path (e.g. /v1, /api/v1, /proxy) — append /embeddings
      parsed.pathname = path + "/embeddings";
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    // Malformed URL — best-effort append
    return `${trimmed}/v1/embeddings`;
  }
}

export function getChatMemoryParams(mode: "conservative" | "balanced" | "aggressive") {
  switch (mode) {
    case "conservative":
      return {
        exclusionWindow: 30,
        chunkTargetTokens: 600,
        chunkMaxTokens: 1200,
        chunkOverlapTokens: 100,
        syncDebounceMs: 1000,
      };
    case "aggressive":
      return {
        exclusionWindow: 15,
        chunkTargetTokens: 1000, 
        chunkMaxTokens: 2000,
        chunkOverlapTokens: 200,
        syncDebounceMs: 300,
      };
    case "balanced":
    default:
      return {
        exclusionWindow: 20,
        chunkTargetTokens: 800,
        chunkMaxTokens: 1600,
        chunkOverlapTokens: 120,
        syncDebounceMs: 500,
      };
  }
}

function getWorldBookVectorVersionCacheKey(userId: string): string {
  return `${userId}:${WORLD_BOOK_VECTOR_VERSION}`;
}

const worldBookVectorVersionChecked = new Set<string>();

// Periodically clear the version-check cache so it doesn't grow unbounded.
// Re-checking is cheap (single DB read per user), so hourly clearing is fine.
let _versionCheckCleanupTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
  worldBookVectorVersionChecked.clear();
}, 3600_000);

export function stopVersionCheckCleanup(): void {
  if (_versionCheckCleanupTimer) {
    clearInterval(_versionCheckCleanupTimer);
    _versionCheckCleanupTimer = null;
  }
}

function normalizeVectorSearchText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function uniqueNonEmpty(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function buildWorldBookEntrySearchText(entry: WorldBookEntry): string {
  const content = sanitizeForVectorization(entry.content || "");
  if (!content) return "";
  return normalizeVectorSearchText([
    ...buildWorldBookChunkLead(entry),
    `Content:\n${content}`,
  ].join("\n\n"));
}

function buildWorldBookChunkLead(entry: WorldBookEntry): string[] {
  const primaryKeys = uniqueNonEmpty(entry.key || []);
  const secondaryKeys = uniqueNonEmpty(entry.keysecondary || []);
  const comment = (entry.comment || "").trim();
  const sections: string[] = [];

  if (comment) sections.push(`Entry title: ${comment}`);
  if (primaryKeys.length > 0) sections.push(`Primary keys: ${primaryKeys.join(", ")}`);
  if (secondaryKeys.length > 0) sections.push(`Secondary keys: ${secondaryKeys.join(", ")}`);
  return sections;
}

function buildWorldBookEntryEmbeddingChunks(
  entry: WorldBookEntry,
  settings: WorldBookVectorSettings,
): Array<{ chunkIndex: number; content: string; searchText: string; chunkCount: number }> {
  const content = sanitizeForVectorization(entry.content || "");
  if (!content) return [];

  const chunked = chunkDocument(content, {
    targetTokens: settings.chunkTargetTokens,
    maxTokens: settings.chunkMaxTokens,
    overlapTokens: settings.chunkOverlapTokens,
  });
  const limited = (chunked.length > 0 ? chunked : [{ index: 0, content, tokenCount: 0, metadata: { startOffset: 0, endOffset: content.length } }])
    .slice(0, settings.maxChunksPerEntry)
    .filter((chunk) => chunk.content.trim().length > 0);
  const leadSections = buildWorldBookChunkLead(entry);
  const chunkCount = limited.length;

  return limited.map((chunk, index) => {
    const sections = [...leadSections];
    if (chunkCount > 1) sections.push(`Chunk ${index + 1} of ${chunkCount}`);
    sections.push(`Content:\n${chunk.content.trim()}`);
    return {
      chunkIndex: index,
      content: chunk.content.trim(),
      searchText: normalizeVectorSearchText(sections.join("\n\n")),
      chunkCount,
    };
  });
}

function buildWorldBookEmbeddingMetadata(
  entry: WorldBookEntry,
  searchText: string,
  chunkIndex: number,
  chunkCount: number,
): WorldBookEmbeddingMetadata {
  return {
    comment: entry.comment,
    key: entry.key,
    keysecondary: entry.keysecondary,
    world_book_id: entry.world_book_id,
    search_text: searchText,
    vector_version: WORLD_BOOK_VECTOR_VERSION,
    chunk_index: chunkIndex,
    chunk_count: chunkCount,
  };
}

function parseWorldBookEmbeddingMetadata(raw: unknown): WorldBookEmbeddingMetadata {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as WorldBookEmbeddingMetadata;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function parseChatChunkEmbeddingMetadata(raw: unknown): ChatChunkEmbeddingMetadata {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as ChatChunkEmbeddingMetadata;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function buildChatChunkEmbeddingRows(
  userId: string,
  chatId: string,
  chunkId: string,
  sourceContent: string,
  leaves: Array<{ content: string; vector: number[] }>,
  metadata?: Record<string, any>,
  now = Math.floor(Date.now() / 1000),
  sourceTokenCount?: number,
): EmbeddingRow[] {
  const normalizedSource = sourceContent.trim();
  const normalizedMetadata = metadata || {};
  const metadataSourceTokenCount = Number(normalizedMetadata.sourceTokenCount);
  const resolvedSourceTokenCount = Math.max(
    0,
    sourceTokenCount
      ?? (Number.isFinite(metadataSourceTokenCount) ? metadataSourceTokenCount : estimateChatChunkTokens(normalizedSource)),
  );
  const sourceContentHash = hashChatChunkContent(normalizedSource);
  const chunkCount = leaves.length;

  return leaves.map((leaf, chunkIndex) => ({
    id: rowId(userId, "chat_chunk", chunkId, chunkIndex),
    user_id: userId,
    source_type: "chat_chunk",
    source_id: chunkId,
    owner_id: chatId,
    chunk_index: chunkIndex,
    content: leaf.content.trim(),
    vector: leaf.vector,
    metadata_json: JSON.stringify({
      ...normalizedMetadata,
      autoSplit: chunkCount > 1,
      splitIndex: chunkIndex,
      splitCount: chunkCount,
      sourceCharCount: normalizedSource.length,
      sourceTokenCount: resolvedSourceTokenCount,
      sourceContentHash,
    }),
    updated_at: now,
  }));
}

function buildVaultChunkEmbeddingRows(
  userId: string,
  vaultId: string,
  vaultChunkId: string,
  sourceContent: string,
  leaves: Array<{ content: string; vector: number[] }>,
  metadata?: Record<string, any>,
  now = Math.floor(Date.now() / 1000),
  sourceTokenCount?: number,
): EmbeddingRow[] {
  const normalizedSource = sourceContent.trim();
  const normalizedMetadata = metadata || {};
  const metadataSourceTokenCount = Number(normalizedMetadata.sourceTokenCount);
  const resolvedSourceTokenCount = Math.max(
    0,
    sourceTokenCount
      ?? (Number.isFinite(metadataSourceTokenCount) ? metadataSourceTokenCount : estimateChatChunkTokens(normalizedSource)),
  );
  const sourceContentHash = hashChatChunkContent(normalizedSource);
  const chunkCount = leaves.length;

  return leaves.map((leaf, chunkIndex) => ({
    id: rowId(userId, "vault_chunk", vaultChunkId, chunkIndex),
    user_id: userId,
    source_type: "vault_chunk",
    source_id: vaultChunkId,
    owner_id: vaultId,
    chunk_index: chunkIndex,
    content: leaf.content.trim(),
    vector: leaf.vector,
    metadata_json: JSON.stringify({
      ...normalizedMetadata,
      autoSplit: chunkCount > 1,
      splitIndex: chunkIndex,
      splitCount: chunkCount,
      sourceCharCount: normalizedSource.length,
      sourceTokenCount: resolvedSourceTokenCount,
      sourceContentHash,
    }),
    updated_at: now,
  }));
}

async function replaceChatChunkEmbeddingRows(
  userId: string,
  targets: Array<{ chatId: string; chunkId: string }>,
  rows: EmbeddingRow[],
): Promise<void> {
  if (targets.length > 0) {
    const chunkIdsByChat = new Map<string, string[]>();
    for (const target of targets) {
      const bucket = chunkIdsByChat.get(target.chatId);
      if (bucket) bucket.push(target.chunkId);
      else chunkIdsByChat.set(target.chatId, [target.chunkId]);
    }
    for (const [chatId, chunkIds] of chunkIdsByChat) {
      await deleteStoreRows("embeddings", andFilter([
        ownerScope(userId, "chat_chunk", chatId),
        inSet("source_id", Array.from(new Set(chunkIds))),
      ]));
    }
  }
  if (rows.length > 0) {
    await upsertStoreRows("embeddings", rows);
  }
}

async function replaceVaultChunkEmbeddingRows(
  userId: string,
  vaultId: string,
  vaultChunkIds: string[],
  rows: EmbeddingRow[],
): Promise<void> {
  if (vaultChunkIds.length > 0) {
    await deleteStoreRows("embeddings", andFilter([
      ownerScope(userId, "vault_chunk", vaultId),
      inSet("source_id", Array.from(new Set(vaultChunkIds))),
    ]));
  }
  if (rows.length > 0) {
    await upsertStoreRows("embeddings", rows);
  }
}

function loadChatChunkMessageIds(chunkId: string): string[] {
  const row = getDb().query("SELECT message_ids FROM chat_chunks WHERE id = ?").get(chunkId) as { message_ids: string | null } | null;
  if (!row?.message_ids) return [];
  try {
    const parsed = JSON.parse(row.message_ids);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

async function embedChatChunkContentLeaves(
  userId: string,
  content: string,
  options?: { signal?: AbortSignal },
): Promise<Array<{ content: string; vector: number[] }>> {
  const text = content.trim();
  if (!text) return [];
  const leaves: Array<{ content: string; vector: number[] }> = [];
  // Split before dispatch using the normal chunk limits. A failed slice is
  // never resubmitted or split again in response to a provider error.
  for (const slice of buildChatChunkEmbeddingSlices(text)) {
    if (options?.signal?.aborted) throw resolveAbortError(options.signal);
    const [vector] = await cachedEmbedTexts(userId, [slice.content], { signal: options?.signal });
    if (!vector || vector.length === 0) throw new Error("No embedding vector returned");
    leaves.push({ content: slice.content, vector });
  }
  return leaves;
}

async function deleteStoreRows(collection: CollectionName, filter: VectorFilter): Promise<void> {
  const store = await getActiveVectorStore();
  await store.deleteByFilter(collection, filter);
}

async function upsertStoreRows(collection: CollectionName, rows: EmbeddingRow[]): Promise<void> {
  if (rows.length === 0) return;
  const store = await getActiveVectorStore();
  await store.upsert(collection, rows);
}

async function scheduleStoreOptimize(reason: "general" | "chat_chunk" | "world_book" = "general"): Promise<void> {
  const store = await getActiveVectorStore();
  if (store.capabilities.supportsOptimize) {
    scheduleOptimize(reason);
    return;
  }
  if (store.capabilities.requiresExplicitFlush) {
    const collections: CollectionName[] = reason === "world_book" ? ["embeddings_world_books"] : ["embeddings"];
    await store.optimize(collections);
  }
}

async function ensureWorldBookVectorVersion(userId: string): Promise<void> {
  const cacheKey = getWorldBookVectorVersionCacheKey(userId);
  if (worldBookVectorVersionChecked.has(cacheKey)) return;

  const setting = await settingsSvc.getSettingAsync(userId, WORLD_BOOK_VECTOR_VERSION_KEY);
  const storedValue = typeof setting?.value === "number"
    ? setting.value
    : Number(setting?.value);

  if (storedValue === WORLD_BOOK_VECTOR_VERSION) {
    worldBookVectorVersionChecked.add(cacheKey);
    return;
  }

  try {
    await deleteStoreRows("embeddings_world_books", andFilter([eq("user_id", userId), eq("source_type", "world_book_entry")]));
  } catch (err) {
    console.warn("[embeddings] Failed to invalidate legacy world-book vectors:", err);
  }

  try {
    getDb().query(
      `UPDATE world_book_entries
       SET vector_index_status = ${worldBookVectorDesiredStatusSql()},
           vector_indexed_at = NULL,
           vector_index_error = NULL
       WHERE world_book_id IN (SELECT id FROM world_books WHERE user_id = ?)`
    ).run(userId);
  } catch (err) {
    console.warn("[embeddings] Failed to reset world-book vector state for new schema:", err);
  }

  await settingsSvc.putSettingAsync(userId, WORLD_BOOK_VECTOR_VERSION_KEY, WORLD_BOOK_VECTOR_VERSION);
  worldBookVectorVersionChecked.add(cacheKey);
}

export function getProviderDefaults(provider: EmbeddingProvider) {
  return {
    api_url: PROVIDER_DEFAULT_URL[provider],
    model: providerDefaultModel(provider),
  };
}

const NVIDIA_NIM_EMBEDDING_MODELS = [
  "nvidia/llama-nemotron-embed-1b-v2",
  "nvidia/llama-nemotron-embed-vl-1b-v2",
  "nvidia/nemotron-3-embed-1b",
  "nvidia/nemotron-3.5-embed-1b",
  "nvidia/nv-embed-v1",
  "nvidia/nv-embedqa-e5-v5",
];

const MISTRAL_EMBEDDING_MODELS = [
  "codestral-embed-2505",
  "mistral-embed",
];

type EmbeddingInputType = "query" | "passage";

function isLikelyEmbeddingModel(model: string): boolean {
  return /(?:embed|retriev)/i.test(model);
}

function bearerHeaders(apiKey: string): Record<string, string> {
  const token = apiKey.trim().replace(/^Bearer\s+/i, "");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchMistralEmbeddingModels(apiKey: string, apiUrl: string): Promise<string[]> {
  const base = normalizeEmbeddingApiUrlForModelListing(apiUrl);
  const url = `${base || "https://api.mistral.ai/v1"}/models`;
  const res = await fetch(url, { headers: bearerHeaders(apiKey) });
  if (!res.ok) throw new Error(`Mistral model listing failed with ${res.status}`);

  const payload = await res.json() as {
    data?: Array<{ id?: unknown }>;
  } | Array<{ id?: unknown }>;
  const entries = Array.isArray(payload) ? payload : payload.data;
  const discovered = Array.isArray(entries)
    ? entries
      .map((entry) => typeof entry?.id === "string" ? entry.id.trim() : "")
      .filter((id) => id && isLikelyEmbeddingModel(id))
    : [];
  return Array.from(new Set([...MISTRAL_EMBEDDING_MODELS, ...discovered])).sort();
}

function resolveCohereModelsUrl(apiUrl: string): string {
  try {
    const parsed = new URL(apiUrl);
    const url = new URL("/v1/models", parsed.origin);
    url.searchParams.set("endpoint", "embed");
    url.searchParams.set("page_size", "1000");
    return url.toString();
  } catch {
    return "https://api.cohere.com/v1/models?endpoint=embed&page_size=1000";
  }
}

async function fetchCohereEmbeddingModels(apiKey: string, apiUrl: string): Promise<string[]> {
  const res = await fetch(resolveCohereModelsUrl(apiUrl), { headers: bearerHeaders(apiKey) });
  if (!res.ok) throw new Error(`Cohere model listing failed with ${res.status}`);

  const payload = await res.json() as {
    models?: Array<{ name?: unknown; is_deprecated?: unknown }>;
  };
  return Array.isArray(payload.models)
    ? payload.models
      .filter((entry) => entry?.is_deprecated !== true)
      .map((entry) => typeof entry?.name === "string" ? entry.name.trim() : "")
      .filter(Boolean)
      .sort()
    : [];
}

async function fetchNvidiaNimEmbeddingModels(apiKey: string, apiUrl: string): Promise<string[]> {
  const fallback = NVIDIA_NIM_EMBEDDING_MODELS;
  const providerImpl = getProvider("custom");
  if (!providerImpl) return fallback;
  try {
    const models = await providerImpl.listModels(apiKey, normalizeEmbeddingApiUrlForModelListing(apiUrl));
    // A private/self-hosted NIM may serve Qwen or a newer Nemotron embedding
    // model before it appears in the hosted catalogue. Only include likely
    // embedding models; the form still permits an explicit model ID.
    return Array.from(new Set([...fallback, ...models.filter(isLikelyEmbeddingModel)])).sort();
  } catch {
    // Keep known hosted choices usable when /models needs a different scope
    // or is disabled by a self-hosted NIM gateway.
    return fallback;
  }
}

async function fetchGoogleEmbeddingModels(apiKey: string): Promise<string[]> {
  if (!apiKey) return ["gemini-embedding-2", "gemini-embedding-001"];
  const url = new URL(`${PROVIDER_DEFAULT_URL.google}/models`);
  url.searchParams.set("pageSize", "1000");
  const models = new Set<string>();
  const seenTokens = new Set<string>();
  const signal = AbortSignal.timeout(15_000);
  for (;;) {
    const page = await fetchProviderJson<{
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      nextPageToken?: string;
    }>("Google AI Studio", "embedding model listing", url, {
      headers: { "x-goog-api-key": apiKey }, redirect: "error", signal,
    });
    for (const model of page.models ?? []) {
      if (typeof model?.name !== "string" || !model.name.startsWith("models/")) continue;
      if (model.supportedGenerationMethods?.includes("embedContent")) models.add(model.name.slice("models/".length));
    }
    const token = page.nextPageToken;
    if (!token) return [...models].sort();
    if (seenTokens.has(token)) throw new Error("Google AI Studio returned a repeated model catalog page token");
    seenTokens.add(token);
    url.searchParams.set("pageToken", token);
  }
}

export type EmbeddingDriverSource = "builtin" | "registry";
export type EmbeddingDriverStatus = "ok" | "unavailable" | "timeout";

export interface EmbeddingDriverInfo {
  id: string;
  name: string;
  kind: "embedding";
  source: EmbeddingDriverSource;
  status: EmbeddingDriverStatus;
  installationId?: string;
}

const CONSUMER_PROVIDER_SCOPE = "frontend";
const embeddingConsumerRevisions = new Map<string, number>();

function embeddingConsumerRevision(userId: string): { generation: number; revision: number } {
  const revision = (embeddingConsumerRevisions.get(userId) ?? 0) + 1;
  embeddingConsumerRevisions.set(userId, revision);
  return { generation: 1, revision };
}

function embeddingDriverName(record: RegisteredProvider): string {
  const description = record.descriptor.description;
  if (description && typeof description === "object" && !Array.isArray(description)) {
    const name = (description as Record<string, unknown>).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return record.key.id;
}

function embeddingDriverStatus(record: RegisteredProvider): EmbeddingDriverStatus | "denied" {
  const description = record.descriptor.description;
  if (description && typeof description === "object" && !Array.isArray(description)) {
    const rec = description as Record<string, unknown>;
    if (rec.denied === true || rec.visible === false || rec.status === "denied") return "denied";
    if (rec.status === "timeout" || rec.availability === "timeout") return "timeout";
    if (rec.status === "unavailable" || rec.availability === "unavailable") return "unavailable";
  }
  return "ok";
}

function visibleEmbeddingRecords(userId?: string): RegisteredProvider[] {
  const scopes = userId
    ? [`user:${userId}`, "system"] as const
    : ["system"] as const;
  return providerRegistry.listVisible([...scopes]);
}

/** Built-in embedding engines plus live spindle-registered embedding drivers. */
export function listEmbeddingDrivers(viewer?: { userId?: string }): EmbeddingDriverInfo[] {
  const builtins: EmbeddingDriverInfo[] = VALID_EMBEDDING_PROVIDERS.map((id) => ({
    id,
    name: id,
    kind: "embedding",
    source: "builtin",
    status: "ok",
  }));
  const extra: EmbeddingDriverInfo[] = [];
  try {
    for (const record of visibleEmbeddingRecords(viewer?.userId)) {
      try {
        if (record.key.kind !== "embedding") continue;
        const status = embeddingDriverStatus(record);
        if (status === "denied") continue;
        extra.push({
          id: record.key.id,
          name: embeddingDriverName(record),
          kind: "embedding",
          source: "registry",
          status,
          installationId: record.key.installationId,
        });
      } catch {
        // One bad descriptor must not hide the rest of the menu.
      }
    }
  } catch {
    return builtins;
  }
  return [...builtins, ...extra];
}

export function publishEmbeddingProviderRegistryChanged(args: {
  userId: string;
  action: "add" | "remove" | "change";
  payload: unknown;
}): void {
  const clock = embeddingConsumerRevision(args.userId);
  emitProviderRegistryChanged({
    userId: args.userId,
    scope: CONSUMER_PROVIDER_SCOPE,
    action: args.action,
    generation: clock.generation,
    revision: clock.revision,
    payload: args.payload,
  });
}

export function commitEmbeddingRegistryProvider(
  descriptor: ProviderDescriptor,
  host: HostScopeContext & { installationId: string },
  userId: string,
): RegisteredProvider {
  const record = providerRegistry.register(descriptor, host);
  publishEmbeddingProviderRegistryChanged({
    userId,
    action: "add",
    payload: {
      id: record.key.id,
      kind: record.key.kind,
      name: embeddingDriverName(record),
      installationId: record.key.installationId,
    },
  });
  return record;
}

export function revokeEmbeddingRegistryProvider(
  ref: { kind: string; id: string },
  host: HostScopeContext & { installationId: string },
  userId: string,
): boolean {
  const removed = providerRegistry.unregister(ref, host);
  if (removed) {
    publishEmbeddingProviderRegistryChanged({
      userId,
      action: "remove",
      payload: { id: ref.id, kind: ref.kind },
    });
  }
  return removed;
}

export type HostEmbeddingDriver = Omit<ProviderDescriptor, "kind" | "id"> & Partial<HostScopeContext> & {
  installationId?: string;
};

function hostScopeFromEmbeddingDriver(driver: HostEmbeddingDriver): HostScopeContext & { installationId: string } {
  const installationId = typeof driver.installationId === "string" && driver.installationId.trim()
    ? driver.installationId.trim()
    : "host";
  const installScope = driver.installScope === "user" || driver.installScope === "operator" || driver.installScope === "system"
    ? driver.installScope
    : "system";
  return {
    installationId,
    installScope,
    installedByUserId: driver.installedByUserId,
    authenticatedSubject: driver.authenticatedSubject,
  };
}

export function registerEmbeddingDriver(id: string, driver: HostEmbeddingDriver): () => void {
  const host = hostScopeFromEmbeddingDriver(driver);
  providerRegistry.register({
    kind: "embedding",
    id,
    description: driver.description ?? driver,
    broker: driver.broker,
    generation: driver.generation,
    revision: driver.revision,
    owner: driver.owner,
  }, host);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    providerRegistry.unregister({ kind: "embedding", id }, host);
  };
}

function normalizeEmbeddingApiUrlForModelListing(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return "";

  try {
    const parsed = new URL(trimmed);
    let path = parsed.pathname.replace(/\/+$/, "");
    if (/\/(embeddings|embed)$/.test(path)) {
      path = path.replace(/\/(embeddings|embed)$/, "");
    }
    parsed.pathname = path || "/v1";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    const stripped = trimmed.replace(/\/(embeddings|embed)$/, "");
    return stripped || trimmed;
  }
}

function resolveNanoGptEmbeddingModelsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return "https://nano-gpt.com/api/v1/embedding-models";

  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (/\/embedding-models$/.test(path)) {
      return trimmed;
    }
    if (/\/(embeddings|embed)$/.test(path)) {
      parsed.pathname = path.replace(/\/(embeddings|embed)$/, "/embedding-models");
    } else if (!path || path === "/") {
      parsed.pathname = "/api/v1/embedding-models";
    } else {
      parsed.pathname = `${path}/embedding-models`;
    }
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    const stripped = trimmed.replace(/\/(embeddings|embed)$/, "");
    return `${stripped || trimmed}/embedding-models`;
  }
}

async function fetchNanoGptEmbeddingModels(
  apiKey: string,
  rawUrl: string,
): Promise<{ models: string[]; model_labels?: Record<string, string> }> {
  const url = resolveNanoGptEmbeddingModelsUrl(rawUrl);
  const res = await fetch(url, {
    headers: {
      ...(apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim().replace(/^Bearer\s+/i, "")}` } : {}),
    },
  });

  if (!res.ok) {
    throw new Error(`NanoGPT model listing failed with ${res.status}`);
  }

  const payload = await res.json() as { data?: Array<{ id?: unknown; name?: unknown }> };
  const labels: Record<string, string> = {};
  const models = Array.isArray(payload?.data)
    ? payload.data
      .map((entry) => {
        const id = typeof entry?.id === "string" ? entry.id.trim() : "";
        const name = typeof entry?.name === "string" ? entry.name.trim() : "";
        if (id && name && name !== id) {
          labels[id] = name;
        }
        return id;
      })
      .filter(Boolean)
      .sort()
    : [];

  return {
    models,
    model_labels: Object.keys(labels).length > 0 ? labels : undefined,
  };
}

export async function previewEmbeddingModels(
  userId: string,
  input: EmbeddingModelsPreviewInput,
): Promise<{ models: string[]; model_labels?: Record<string, string>; provider: EmbeddingProvider; error?: string }> {
  const ctx = resolveEmbeddingUserContext(userId);
  const base = readRawEmbeddingConfig(ctx.userId);
  const selectedProfile = isUsableProfileId(input.profile_id)
    ? base.connectionProfiles?.find((profile) => profile.id === input.profile_id)
    : undefined;
  const provider = input.provider ?? selectedProfile?.provider ?? base.provider;
  const cfg = normalizeConfig({
    ...base,
    connectionProfiles: undefined,
    primaryProfileId: undefined,
    fallbackProfileIds: [],
    ...selectedProfile,
    ...input,
    provider,
  });

  let apiKey = input.api_key?.trim() || "";
  if (!apiKey) {
    const savedProfile = selectedProfile ?? base.connectionProfiles?.find((profile) => profile.id === base.primaryProfileId);
    if (savedProfile?.provider === cfg.provider &&
        normalizeEmbeddingApiUrlForModelListing(savedProfile.api_url) === normalizeEmbeddingApiUrlForModelListing(cfg.api_url)) {
      apiKey = (await resolveProfileSecret(ctx.userId, savedProfile)) || "";
    } else if (!selectedProfile && base.provider_profiles?.[cfg.provider]?.api_url === cfg.api_url) {
      apiKey = (await getEmbeddingSecret(ctx.userId, cfg.provider)) || "";
    }
  }

  try {
    if (cfg.provider === "google") {
      return { models: await fetchGoogleEmbeddingModels(apiKey), provider: cfg.provider };
    }

    if (cfg.provider === "mistral") {
      return {
        models: await fetchMistralEmbeddingModels(apiKey, cfg.api_url),
        provider: cfg.provider,
      };
    }

    if (cfg.provider === "cohere") {
      return {
        models: await fetchCohereEmbeddingModels(apiKey, cfg.api_url),
        provider: cfg.provider,
      };
    }

    if (cfg.provider === "nvidia-nim") {
      return {
        models: await fetchNvidiaNimEmbeddingModels(apiKey, cfg.api_url),
        provider: cfg.provider,
      };
    }

    if (cfg.provider === "nanogpt") {
      const result = await fetchNanoGptEmbeddingModels(apiKey, cfg.api_url);
      return { ...result, provider: cfg.provider };
    }

    if (cfg.provider === "openrouter") {
      const providerImpl = getProvider("openrouter");
      const { OpenRouterProvider } = await import("../llm/providers/openrouter");
      if (providerImpl instanceof OpenRouterProvider) {
        const richModels = await providerImpl.fetchModelsWithMetadata(apiKey, normalizeEmbeddingApiUrlForModelListing(cfg.api_url), {
          outputModalities: "embeddings",
        });
        const models = richModels.map((m) => m.id).sort();
        const model_labels: Record<string, string> = {};
        for (const model of richModels) {
          if (model.name && model.name !== model.id) model_labels[model.id] = model.name;
        }
        return {
          models,
          model_labels: Object.keys(model_labels).length > 0 ? model_labels : undefined,
          provider: cfg.provider,
        };
      }
    }

    const providerName = cfg.provider === "openai-compatible" || cfg.provider === "bananabread"
      ? "custom"
      : cfg.provider;
    const providerImpl = getProvider(providerName);
    if (!providerImpl) {
      return { models: [], provider: cfg.provider, error: `Unknown provider: ${cfg.provider}` };
    }

    const models = await providerImpl.listModels(apiKey, normalizeEmbeddingApiUrlForModelListing(cfg.api_url));
    return { models, provider: cfg.provider };
  } catch (err) {
    return {
      models: [],
      provider: cfg.provider,
      error: describeProviderError(sanitizeEmbeddingError(err, [apiKey]), "Failed to fetch embedding models"),
    };
  }
}

/** Raw per-user embedding config (no inheritance resolution). */
function readRawEmbeddingConfig(userId: string, persistMigration = true): EmbeddingConfig {
  const setting = settingsSvc.getSetting(userId, EMBEDDING_SETTINGS_KEY);
  const cfg = normalizeConfig(setting?.value);
  const rawProfiles = Array.isArray((setting?.value as any)?.connectionProfiles)
    ? (setting?.value as any).connectionProfiles as Array<Record<string, unknown>>
    : [];
  const profilesMissingNames = rawProfiles.length > 0 && rawProfiles.some((profile) => (
    typeof profile?.name !== "string" || !profile.name.trim()
  ));
  const profilesNeedingProviderMigration = rawProfiles.some((profile) => profile?.provider === "custom");

  if (profilesMissingNames) {
    // Preserve names for users who selected a general OpenAI-compatible
    // connection during the short-lived shared-profile workflow.
    for (const profile of cfg.connectionProfiles ?? []) {
      try {
        const row = getDb().query(
          "SELECT name FROM connection_profiles WHERE id = ? AND user_id = ?",
        ).get(profile.id, userId) as { name?: string } | null;
        if (row?.name?.trim()) profile.name = row.name.trim();
      } catch {
        // A missing/older connection table must not block embedding startup.
      }
    }
  }

  if (persistMigration && (!setting?.value || !storedBlobHasProfiles(setting.value) || profilesMissingNames || profilesNeedingProviderMigration)) {
    settingsSvc.putSetting(userId, EMBEDDING_SETTINGS_KEY, persistableConfig(cfg), { suppressBroadcast: true });
    eventBus.emit(EventType.CONNECTION_ORGANIZATION_CHANGED, { kind: 'embedding' });
  }
  return cfg;
}

async function migrateLegacyConnectionSecrets(userId: string, cfg: EmbeddingConfig): Promise<void> {
  for (const profile of cfg.connectionProfiles ?? []) {
    if (profile.provider === "google" || !isUsableProfileId(profile.id)) continue;
    const scoped = await secretsSvc.getSecretForStatus(userId, embeddingProfileSecretKey(profile.id));
    if (scoped) continue;
    const legacyConnectionSecret = await secretsSvc.getSecret(userId, `connection_${profile.id}_api_key`);
    if (legacyConnectionSecret) await putProfileSecret(userId, profile.id, legacyConnectionSecret);
  }
}

/** Config whose connection-profile status fields are resolved;
 *  provider_profiles key status is applied separately by
 *  withEmbeddingSecretStatus. */
type EmbeddingConfigPreStatus = Omit<EmbeddingConfigWithStatus, "provider_profiles"> & {
  provider_profiles?: EmbeddingConfig["provider_profiles"];
};

async function withEmbeddingSecretStatus(
  userId: string,
  config: EmbeddingConfigPreStatus,
  inherited = false,
): Promise<EmbeddingConfigWithStatus> {
  const profiles = config.provider_profiles ?? {};
  const profilesWithStatus = Object.fromEntries(await Promise.all(
    Object.entries(profiles).map(async ([provider, profile]) => [
      provider,
      { ...profile, has_api_key: await hasEmbeddingSecret(userId, provider as EmbeddingProvider) },
    ] as const),
  )) as Partial<Record<EmbeddingProvider, EmbeddingProviderProfileWithStatus>>;
  // toConfigWithStatus already resolved has_api_key from the selected
  // connection profile's secret; only fall back to provider-key lookups when
  // that signal is absent (e.g. legacy configs without connection profiles).
  const has_api_key = config.has_api_key
    || profilesWithStatus[config.provider]?.has_api_key === true
    || await hasEmbeddingSecret(userId, config.provider);
  return {
    ...config,
    has_api_key,
    provider_profiles: profilesWithStatus,
    ...(inherited ? { inherited: true } : {}),
  };
}

function mergeEmbeddingConfigUpdate(
  current: EmbeddingConfig,
  input: Partial<EmbeddingConfig>,
): EmbeddingConfig {
  const requestedProvider = input.provider && VALID_EMBEDDING_PROVIDERS.includes(input.provider)
    ? input.provider
    : current.provider;
  // A partial API caller can change only `provider`; in that case restore the
  // selected provider's saved profile before applying its patch.
  const selectedBase = requestedProvider === current.provider
    ? current
    : { ...current, ...current.provider_profiles?.[requestedProvider], provider: requestedProvider };
  const merged = normalizeConfig({ ...selectedBase, ...input });
  return {
    ...merged,
    provider_profiles: {
      ...current.provider_profiles,
      ...merged.provider_profiles,
      [merged.provider]: toProviderProfile(merged),
    },
  };
}

/**
 * Owner gate: LanceDB stores one table with a dimension locked at creation,
 * so a multi-user box cannot support different embedding models per user
 * without dim mismatches. When the owner has enabled embeddings, every
 * non-owner inherits that config (and the owner's API key / billing). When
 * the owner has embeddings disabled, users fall back to their own config.
 *
 * Returns the userId whose settings + secret should drive embedding
 * operations, and whether inheritance is active for the caller.
 */
function resolveEmbeddingUserContext(callerUserId: string, persistMigration = true): { userId: string; inherited: boolean } {
  const ownerId = getFirstUserId();
  if (!ownerId || ownerId === callerUserId) {
    return { userId: callerUserId, inherited: false };
  }
  const ownerCfg = readRawEmbeddingConfig(ownerId, persistMigration);
  if (ownerCfg.enabled) {
    return { userId: ownerId, inherited: true };
  }
  return { userId: callerUserId, inherited: false };
}

async function toConfigWithStatus(
  userId: string,
  cfg: EmbeddingConfig,
  inherited?: boolean,
): Promise<EmbeddingConfigPreStatus> {
  const profiles = await Promise.all((cfg.connectionProfiles ?? []).map(async (profile) => ({
    ...stripProfileSecrets(profile),
    hasSecret: await hasProfileSecret(userId, profile),
  })));
  const primary = profiles.find((profile) => profile.id === cfg.primaryProfileId) ?? profiles[0];
  const has_api_key = primary
    ? primary.hasSecret
    : await hasEmbeddingSecret(userId, cfg.provider);
  return {
    ...cfg,
    connectionProfiles: profiles,
    primaryProfileId: cfg.primaryProfileId ?? primary?.id ?? null,
    fallbackProfileIds: cfg.fallbackProfileIds ?? [],
    has_api_key,
    ...(inherited ? { inherited: true } : {}),
  };
}

export async function getEmbeddingConfig(userId: string): Promise<EmbeddingConfigWithStatus> {
  const ctx = resolveEmbeddingUserContext(userId);
  const cfg = readRawEmbeddingConfig(ctx.userId);
  await migrateLegacyConnectionSecrets(ctx.userId, cfg);
  return withEmbeddingSecretStatus(ctx.userId, await toConfigWithStatus(ctx.userId, cfg, ctx.inherited || undefined), ctx.inherited);
}

/** Read the current effective opt-in without awaiting secret status or writing
 * config migrations. Queue admission must not use a snapshot captured before
 * a user disabled chat vectorization. */
export function isChatMemoryVectorizationEnabled(userId: string): boolean {
  const ctx = resolveEmbeddingUserContext(userId, false);
  const cfg = readRawEmbeddingConfig(ctx.userId, false);
  return cfg.enabled && cfg.vectorize_chat_messages;
}

function applyLegacyConnectionPatch(current: EmbeddingConfig, input: Record<string, any>): Record<string, any> {
  if (Array.isArray(input.connectionProfiles)) return input;
  const profiles = current.connectionProfiles ?? [];
  if (profiles.length === 0) return input;
  const primaryId = isUsableProfileId(input.primaryProfileId) ? input.primaryProfileId : current.primaryProfileId;
  const primary = profiles.find((profile) => profile.id === primaryId);
  const provider = input.provider;
  if (primary && typeof provider === "string" && provider !== primary.provider && isKnownEmbeddingProvider(provider)) {
    const defaults = current.provider_profiles?.[provider] ?? defaultConfig(provider);
    input = {
      api_url: defaults.api_url,
      model: defaults.model,
      dimensions: defaults.dimensions,
      send_dimensions: defaults.send_dimensions,
      ...input,
    };
  }
  return {
    ...input,
    connectionProfiles: profiles.map((profile) => {
      if (profile.id !== primaryId) return profile;
      return {
        ...profile,
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.api_url !== undefined ? { api_url: input.api_url } : {}),
        ...(input.dimensions !== undefined ? { dimensions: input.dimensions } : {}),
        ...(input.vertex_region !== undefined ? { vertex_region: input.vertex_region } : {}),
        ...(input.vertex_project !== undefined ? { vertex_project: input.vertex_project } : {}),
      };
    }),
  };
}

export async function updateEmbeddingConfig(
  userId: string,
  input: Partial<EmbeddingConfig> & {
    api_key?: string | null;
    connectionProfiles?: Array<EmbeddingConnectionProfile & { api_key?: string | null; hasSecret?: boolean }>;
  },
): Promise<EmbeddingConfigWithStatus> {
  const ownerId = getFirstUserId();
  const callerIsOwner = ownerId !== null && ownerId === userId;

  // Reject non-owner writes while the gate is active — the config they'd see
  // is inherited from the owner, so a per-user write would be silently shadowed.
  if (!callerIsOwner && ownerId) {
    const ownerCfg = readRawEmbeddingConfig(ownerId);
    if (ownerCfg.enabled) {
      throw new Error("Embedding configuration is managed by the server owner and cannot be overridden.");
    }
  }

  const current = readRawEmbeddingConfig(userId);
  const incomingProfiles: Array<EmbeddingConnectionProfile & { api_key?: string | null; hasSecret?: boolean }> | undefined =
    Array.isArray(input.connectionProfiles)
      ? input.connectionProfiles.map((profile) => ({ ...profile, id: ensureProfileId(profile.id) }))
      : undefined;
  // Keep the caller's omission of connectionProfiles observable here. The
  // legacy settings form still writes the flat provider/model/url fields; if
  // we spread `current` into this object first, its stored profile array makes
  // applyLegacyConnectionPatch think the caller supplied dedicated profiles
  // and the flat changes are silently discarded.
  const patched = applyLegacyConnectionPatch(current, {
    ...input,
    ...(incomingProfiles ? { connectionProfiles: incomingProfiles } : {}),
  });
  const merged = mergeEmbeddingConfigUpdate(current, patched);
  const priorProviders = new Map(current.connectionProfiles?.map((profile) => [profile.id, profile.provider]));
  const switchedProfiles = (merged.connectionProfiles ?? []).filter((profile) => {
    const priorProvider = priorProviders.get(profile.id);
    return priorProvider && priorProvider !== profile.provider;
  });
  if (switchedProfiles.length) {
    // Keep the provider change and removal of its old credential atomic.
    getDb().transaction(() => {
      settingsSvc.putSetting(userId, EMBEDDING_SETTINGS_KEY, merged, { suppressBroadcast: true });
      for (const profile of switchedProfiles) deleteProfileSecret(userId, profile.id);
    }).immediate();
    eventBus.emit(EventType.SETTINGS_UPDATED, { key: EMBEDDING_SETTINGS_KEY, value: merged }, userId);
  } else {
    await settingsSvc.putSettingAsync(userId, EMBEDDING_SETTINGS_KEY, merged);
  }

  for (const profile of incomingProfiles ?? []) {
    if (profile.api_key === undefined) continue;
    const next = (profile.api_key || "").trim();
    if (next) await putProfileSecret(userId, profile.id, next);
    else deleteProfileSecret(userId, profile.id);
  }

  const keptIds = new Set((merged.connectionProfiles ?? []).map((profile) => profile.id));
  for (const profile of current.connectionProfiles ?? []) {
    if (!keptIds.has(profile.id)) deleteProfileSecret(userId, profile.id);
  }

  if (input.api_key !== undefined) {
    const next = (input.api_key || "").trim();
    const primaryId = merged.primaryProfileId;
    if (next) {
      await putEmbeddingSecret(userId, merged.provider, next);
      if (primaryId) await putProfileSecret(userId, primaryId, next);
    } else {
      deleteEmbeddingSecret(userId, merged.provider);
      if (primaryId) deleteProfileSecret(userId, primaryId);
    }
  }

  const activeProfileIds = new Set(selectFallbackChain(merged).map((profile) => profile.id));
  if (
    worldBookVectorConnectionFingerprint(current) !== worldBookVectorConnectionFingerprint(merged) ||
    input.api_key !== undefined ||
    incomingProfiles?.some((profile) => profile.api_key !== undefined && activeProfileIds.has(profile.id))
  ) {
    worldBookVectorConnectionRevisions.set(userId, (worldBookVectorConnectionRevisions.get(userId) ?? 0) + 1);
    if (callerIsOwner && (current.enabled || merged.enabled)) {
      getDb().run("DELETE FROM world_book_vector_retries");
    } else {
      getDb().query(`DELETE FROM world_book_vector_retries WHERE entry_id IN (
        SELECT e.id FROM world_book_entries e JOIN world_books w ON w.id = e.world_book_id WHERE w.user_id = ?
      )`).run(userId);
    }
  }

  const oldFp = getModelFingerprint(current);
  const newFp = getModelFingerprint(merged);
  const fingerprintChanged =
    oldFp.provider !== newFp.provider ||
    oldFp.model !== newFp.model ||
    oldFp.dimensions !== newFp.dimensions ||
    oldFp.api_url !== newFp.api_url;

  // When the owner flips the gate or changes their fingerprint while enabled,
  // every user's vectors become stale at once — nuke the shared LanceDB store
  // so everyone re-vectorizes against the new config. For non-owner edits
  // (only reachable when the gate was inactive), scope invalidation to caller.
  const ownerGateTransition = callerIsOwner && current.enabled !== merged.enabled;
  const ownerFingerprintChanged = callerIsOwner && merged.enabled && fingerprintChanged;
  if (ownerGateTransition || ownerFingerprintChanged) {
    await forceResetLanceDB();
  } else if (!callerIsOwner && fingerprintChanged) {
    await invalidateAllVectors(userId);
  }

  return withEmbeddingSecretStatus(userId, await toConfigWithStatus(userId, merged));
}

/**
 * Parse embedding responses from OpenAI-compatible, Ollama /api/embed, and Ollama /api/embeddings formats.
 */
function parseEmbeddingResponse(payload: any, expectedCount: number): number[][] {
  // Some providers (notably OpenRouter) return HTTP 200 with an error envelope
  // like `{ error: { message, code } }` when the request was shaped correctly
  // but couldn't be served (unsupported model, no routing provider, etc.).
  // Surface that instead of the generic "Unrecognized" error.
  if (payload && typeof payload === "object" && payload.error) {
    const err = payload.error;
    const msg = typeof err === "string"
      ? err
      : (err.message || err.code || JSON.stringify(err));
    throw new Error(`Embedding provider returned an error: ${msg}`);
  }
  // NVIDIA NIM catalogue routing can use RFC 7807-style error envelopes even
  // when the HTTP status is successful. Surface the useful provider detail
  // instead of an opaque response-format error.
  if (typeof payload?.detail === "string" && payload.detail.trim()) {
    throw new Error(`Embedding provider returned an error: ${payload.detail}`);
  }

  // OpenAI format: { data: [{ embedding: number[] }, ...] }
  if (Array.isArray(payload.data) && payload.data.length > 0 && payload.data[0].embedding) {
    const vectors = payload.data.map((d: any) => d.embedding || []);
    if (vectors.length !== expectedCount) {
      throw new Error(`Embedding provider returned ${vectors.length} vectors, expected ${expectedCount}`);
    }
    return vectors;
  }

  // Cohere v2 format: { embeddings: { float: number[][] } }
  if (Array.isArray(payload?.embeddings?.float)) {
    const vectors = payload.embeddings.float;
    if (vectors.length !== expectedCount) {
      throw new Error(`Embedding provider returned ${vectors.length} vectors, expected ${expectedCount}`);
    }
    return vectors;
  }

  // Ollama /api/embed format: { embeddings: number[][] }
  if (Array.isArray(payload.embeddings) && Array.isArray(payload.embeddings[0])) {
    if (payload.embeddings.length !== expectedCount) {
      throw new Error(`Embedding provider returned ${payload.embeddings.length} vectors, expected ${expectedCount}`);
    }
    return payload.embeddings;
  }

  // Ollama /api/embeddings (legacy single): { embedding: number[] }
  if (Array.isArray(payload.embedding)) {
    if (expectedCount !== 1) {
      throw new Error(`Ollama /api/embeddings only supports single inputs, but ${expectedCount} texts were sent`);
    }
    return [payload.embedding];
  }

  const preview = (() => {
    try {
      const s = JSON.stringify(payload);
      return s.length > 400 ? `${s.slice(0, 400)}…` : s;
    } catch {
      return String(payload);
    }
  })();
  throw new Error(`Unrecognized embedding response format — payload: ${preview}`);
}

// ---------------------------------------------------------------------------
// Google Vertex AI embeddings
// ---------------------------------------------------------------------------

/**
 * Vertex splits embeddings across two endpoints. Rule mirrors the
 * @google/genai SDK's `tIsVertexEmbedContentModel()`:
 *   - `:embedContent` when the model contains "gemini" (but isn't
 *     `gemini-embedding-001`) OR contains "maas"
 *   - `:predict` for everything else (incl. `text-embedding-*`,
 *     `text-multilingual-embedding-*`, `textembedding-gecko*`,
 *     and `gemini-embedding-001`)
 */
function isVertexEmbedContentModel(model: string): boolean {
  return (model.includes("gemini") && model !== "gemini-embedding-001")
      || model.includes("maas");
}

type EmbeddingDriverConfig = {
  provider: string;
  api_url: string;
  model: string;
  dimensions: number | null;
  send_dimensions: boolean;
  request_timeout: number;
  vertex_region?: string;
  vertex_project?: string;
};

async function requestGoogleEmbeddings(
  driver: EmbeddingDriverConfig,
  apiKey: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  const modelId = driver.model.replace(/^models\//, "");
  const model = `models/${modelId}`;
  const endpoint = `${PROVIDER_DEFAULT_URL.google}/models/${encodeURIComponent(modelId)}`;
  const isLegacyModel = modelId === "gemini-embedding-001";
  const isQuery = options?.inputType === "query";
  const dimensions = !options?.omitDimensions && driver.send_dimensions ? driver.dimensions : null;
  const timeoutMs = driver.request_timeout > 0 ? driver.request_timeout * 1000 : DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;
  const vectors: number[][] = [];
  const batchLimit = 100;

  for (let offset = 0; offset < texts.length; offset += batchLimit) {
    const requests = texts.slice(offset, offset + batchLimit).map((text) => ({
      model,
      content: { parts: [{ text: isLegacyModel ? text : isQuery ? `task: search result | query: ${text}` : `title: none | text: ${text}` }] },
      ...(isLegacyModel ? { taskType: isQuery ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" } : {}),
      ...(dimensions ? { outputDimensionality: dimensions } : {}),
    }));
    const single = requests.length === 1;
    const { signal, cleanup } = linkTimeoutSignal(options?.signal, timeoutMs);
    try {
      if (options?.signal?.aborted) throw resolveAbortError(options.signal);
      options?.beforeRequest?.();
      const payload = await fetchProviderJson<{
        embedding?: { values?: number[] }; embeddings?: Array<{ values?: number[] }>;
      }>("Google AI Studio", "embedding request", `${endpoint}:${single ? "embedContent" : "batchEmbedContents"}`, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(single ? requests[0] : { requests }),
      });
      signal.throwIfAborted();
      const results = single ? [payload?.embedding] : payload?.embeddings;
      if (!Array.isArray(results) || results.length !== requests.length) {
        throw new Error(`Google AI Studio returned ${results?.length ?? 0} embeddings, expected ${requests.length}`);
      }
      for (const result of results) {
        const values = result?.values;
        if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) {
          throw new Error("Google AI Studio returned an invalid embedding vector");
        }
        vectors.push(values);
      }
    } catch (error) {
      if (options?.signal?.aborted) throw resolveAbortError(options.signal);
      if (signal.aborted) throw new Error(`Google AI Studio embedding request timed out after ${timeoutMs / 1000}s`);
      if (error instanceof ProviderRequestError) {
        throw new ProviderRequestError({
          provider: error.provider, operation: error.operation, status: error.status,
          detail: sanitizeEmbeddingError(error.detail || error.message, [apiKey]).message,
          retryable: error.retryable, retryAfterMs: error.retryAfterMs,
        });
      }
      throw error;
    } finally {
      cleanup();
    }
  }
  return vectors;
}

function profileToDriverConfig(
  cfg: EmbeddingConfig,
  profile: EmbeddingConnectionProfile,
): EmbeddingDriverConfig {
  return {
    provider: profile.provider,
    api_url: profile.api_url || cfg.api_url,
    model: profile.model || cfg.model,
    dimensions: profile.dimensions ?? cfg.dimensions,
    send_dimensions: cfg.send_dimensions,
    request_timeout: cfg.request_timeout,
    vertex_region: profile.vertex_region || cfg.vertex_region,
    vertex_project: profile.vertex_project || cfg.vertex_project,
  };
}

async function requestVertexEmbeddings(
  cfg: EmbeddingDriverConfig,
  apiKey: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  options?.beforeRequest?.();
  let sa: ReturnType<typeof parseServiceAccount>;
  try {
    sa = parseServiceAccount(apiKey);
  } catch (err) {
    throw new EmbeddingError(EMBEDDING_ERROR_CODES.PROVIDER_UNAVAILABLE, (err as Error).message);
  }
  const accessToken = await getAccessToken(sa);
  const location = cfg.vertex_region || "global";
  const host = vertexHostForLocation(location);
  const projectId = cfg.vertex_project || sa.project_id;
  const model = cfg.model;
  const useEmbedContent = isVertexEmbedContentModel(model);
  const dims = !options?.omitDimensions && cfg.send_dimensions && cfg.dimensions
    ? cfg.dimensions
    : undefined;

  const timeoutMs = cfg.request_timeout > 0
    ? cfg.request_timeout * 1000
    : DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;

  const base = `${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}`;

  // The `:embedContent` endpoint accepts exactly one content per call.
  // Serialize the batch to match the SDK's behavior.
  if (useEmbedContent) {
    const results: number[][] = [];
    for (const text of texts) {
      if (options?.signal?.aborted) throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
      const body: Record<string, any> = {
        content: { role: "user", parts: [{ text }] },
      };
      if (dims) body.embedContentConfig = { outputDimensionality: dims };
      const vec = await postVertex<{ embedding?: { values?: number[] } }>(
        `${base}:embedContent`,
        accessToken,
        body,
        timeoutMs,
        options,
      );
      const values = vec?.embedding?.values;
      if (!Array.isArray(values)) {
        throw new Error("Vertex embedContent response missing embedding.values");
      }
      results.push(values);
    }
    return results;
  }

  // `:predict` supports batched inputs via `instances[]`.
  const body: Record<string, any> = {
    instances: texts.map((text) => ({ content: text })),
  };
  if (dims) body.parameters = { outputDimensionality: dims };
  const payload = await postVertex<{ predictions?: Array<{ embeddings?: { values?: number[] } }> }>(
    `${base}:predict`,
    accessToken,
    body,
    timeoutMs,
    options,
  );
  const preds = payload?.predictions;
  if (!Array.isArray(preds) || preds.length !== texts.length) {
    throw new Error(
      `Vertex predict returned ${preds?.length ?? 0} predictions, expected ${texts.length}`,
    );
  }
  return preds.map((p, i) => {
    const values = p?.embeddings?.values;
    if (!Array.isArray(values)) {
      throw new Error(`Vertex predict response missing embeddings.values at index ${i}`);
    }
    return values;
  });
}

async function postVertex<T>(url: string, accessToken: string, body: Record<string, any>, timeoutMs: number, options?: EmbeddingRequestOptions): Promise<T> {
  const externalSignal = options?.signal;
  const { signal, cleanup } = linkTimeoutSignal(externalSignal, timeoutMs);
  const mapAbortError = (err: any): Error => {
    if (err?.name === "AbortError") {
      if (externalSignal?.aborted) return resolveAbortError(externalSignal);
      return new Error(`Vertex embedding request timed out after ${timeoutMs / 1000}s`);
    }
    return err;
  };
  try {
    let res: Response;
    try {
      options?.beforeRequest?.();
      res = await fetchWithPreflightAbort(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(body),
      }, signal);
    } catch (err: any) {
      throw mapAbortError(err);
    }
    if (!res.ok) {
      const msg = (await readBoundedText(res)) || "Vertex embedding request failed";
      throw new ProviderRequestError({
        provider: "Vertex embedding",
        operation: "request",
        status: res.status,
        detail: msg,
        retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
      });
    }
    try {
      return await readJsonWithAbort<T>(res, signal);
    } catch (err: any) {
      throw mapAbortError(err);
    }
  } finally {
    cleanup();
  }
}

export interface EmbeddingRequestOptions {
  omitDimensions?: boolean;
  signal?: AbortSignal;
  inputType?: EmbeddingInputType;
  /** Local-inference scheduling class for the resource this request hits. */
  leaseClass?: InferenceRequestClass;
  /** Short diagnostics label for the scheduler queue entry. */
  leasePurpose?: string;
  /** Synchronous admission check after scheduling, immediately before the HTTP request. */
  beforeRequest?: () => void;
}

/**
 * Gate the driver call on the local-inference resource that owns its endpoint.
 * Vertex is remote and keeps its original path.
 */
async function requestEmbeddingsWithDriver(
  userId: string,
  driver: EmbeddingDriverConfig,
  apiKey: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  if (!texts.length) return [];
  if (options?.signal?.aborted) throw resolveAbortError(options.signal);

  if (driver.provider === "google_vertex") {
    return requestEmbeddingsWithDriverInner(driver, apiKey, texts, options, userId);
  }

  const requestClass: InferenceRequestClass = options?.leaseClass
    ?? (options?.inputType === "query" ? "retrieval" : "bulk");
  return withInferenceLease(
    {
      userId,
      endpoint: driver.api_url,
      requestClass,
      purpose: options?.leasePurpose ?? "embeddings",
      signal: options?.signal,
    },
    (lease) => requestEmbeddingsWithDriverInner(
      driver,
      apiKey,
      texts,
      { ...options, signal: withLeaseAbort(options?.signal, lease) },
      userId,
    ),
  );
}

async function requestEmbeddingsWithDriverInner(
  driver: EmbeddingDriverConfig,
  apiKey: string,
  texts: string[],
  options: EmbeddingRequestOptions | undefined,
  userId: string,
): Promise<number[][]> {
  if (!texts.length) return [];
  if (options?.signal?.aborted) throw resolveAbortError(options.signal);

  if (driver.provider === "google_vertex") {
    return requestVertexEmbeddings(driver, apiKey, texts, options);
  }
  if (driver.provider === "google") {
    return requestGoogleEmbeddings(driver, apiKey, texts, options);
  }

  if (!isKnownEmbeddingProvider(driver.provider)) {
    throw new EmbeddingError(
      EMBEDDING_ERROR_CODES.PROVIDER_UNAVAILABLE,
      "Embedding provider is unavailable",
    );
  }

  // Cohere accepts at most 96 texts per v2 embed request. Lumiverse allows a
  // larger global batch size, so preserve that setting by chunking here.
  if (driver.provider === "cohere" && texts.length > 96) {
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += 96) {
      vectors.push(...await requestEmbeddingsWithDriver(
        userId,
        driver,
        apiKey,
        texts.slice(offset, offset + 96),
        options,
      ));
    }
    return vectors;
  }

  const url = resolveEmbeddingUrl(driver.api_url);

  // Detect Ollama endpoints from the resolved URL (not the raw user input)
  // so that partial paths like /api → /api/embeddings are caught correctly.
  const isOllamaNative = /\/api\/(embed|embeddings)\b/.test(url);
  // Ollama's legacy /api/embeddings endpoint only supports single inputs.
  // The modern /api/embed endpoint supports batch natively.
  const isOllamaLegacySingleOnly = /\/api\/embeddings\b/.test(url);

  // If using the legacy single-input Ollama endpoint with multiple texts,
  // send them sequentially instead of as a batch to avoid the
  // "only supports single inputs" error.
  if (isOllamaLegacySingleOnly && texts.length > 1) {
    const results: number[][] = [];
    for (const text of texts) {
      const [vec] = await requestEmbeddingsWithDriver(userId, driver, apiKey, [text], options);
      results.push(vec);
    }
    return results;
  }

  const body: Record<string, any> = driver.provider === "cohere"
    ? {
        model: driver.model,
        texts,
        input_type: options?.inputType === "query" ? "search_query" : "search_document",
        embedding_types: ["float"],
      }
    : {
        model: driver.model,
        input: isOllamaLegacySingleOnly ? texts[0] : texts,
      };
  if (!isOllamaNative && driver.provider !== "cohere") {
    body.encoding_format = "float";
  }
  // NIM accepts query/passage roles at the provider level. Do not gate this on
  // model IDs: newer Nemotron models and custom served names need it too.
  if (driver.provider === "nvidia-nim") {
    body.input_type = options?.inputType ?? "passage";
  }
  if (!options?.omitDimensions && driver.send_dimensions && driver.dimensions) {
    if (driver.provider === "mistral" || driver.provider === "cohere") {
      body.output_dimension = driver.dimensions;
    } else {
      body.dimensions = driver.dimensions;
    }
  }
  const timeoutMs = driver.request_timeout > 0
    ? driver.request_timeout * 1000
    : DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;
  const { signal, cleanup } = linkTimeoutSignal(options?.signal, timeoutMs);
  const mapAbortError = (err: any): Error => {
    if (err?.name === "AbortError") {
      // Distinguish external cancel (caller-initiated) from our own timeout.
      if (options?.signal?.aborted) return resolveAbortError(options.signal);
      return new Error(`Embedding request timed out after ${timeoutMs / 1000}s`);
    }
    return err;
  };
  try {
    let res: Response;
    try {
      options?.beforeRequest?.();
      res = await fetchWithPreflightAbort(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      }, signal);
    } catch (err: any) {
      throw mapAbortError(err);
    }

    if (!res.ok) {
      const msg = (await readBoundedText(res)) || "Embedding request failed";
      throw new ProviderRequestError({
        provider: "Embedding",
        operation: "request",
        status: res.status,
        detail: msg,
        retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
      });
    }

    let payload: any;
    try {
      payload = await readJsonWithAbort<any>(res, signal);
    } catch (err: any) {
      throw mapAbortError(err);
    }
    return parseEmbeddingResponse(payload, texts.length);
  } finally {
    cleanup();
  }
}

async function requestEmbeddings(
  userId: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  // Resolve which user's settings + API key actually drive this call. In gate
  // mode non-owners inherit the owner's config and use the owner's key.
  const ctx = resolveEmbeddingUserContext(userId);
  const cfg = readRawEmbeddingConfig(ctx.userId);
  if (!cfg.enabled) throw new Error("Embeddings are disabled for this user");
  if (!texts.length) return [];
  if (options?.signal?.aborted) throw resolveAbortError(options.signal);

  const chain = selectFallbackChain(cfg);
  if (chain.length === 0) {
    throw new EmbeddingError(
      EMBEDDING_ERROR_CODES.PROVIDER_UNAVAILABLE,
      "Embedding provider is unavailable",
    );
  }

  let lastError: Error | null = null;
  let retryable = false;
  let retryAfterMs = 0;
  let attemptedFallback = false;
  const primaryId = cfg.primaryProfileId ?? chain[0]?.id;

  for (const profile of chain) {
    if (options?.signal?.aborted) throw resolveAbortError(options.signal);
    const isFallback = profile.id !== primaryId;
    try {
      const driver = profileToDriverConfig(cfg, profile);
      // Host-only: resolve the opaque secret immediately before driver invocation.
      const apiKey = await resolveProfileSecret(ctx.userId, profile);
      if (options?.signal?.aborted) throw resolveAbortError(options.signal);
      if (!apiKey) {
        throw new EmbeddingError(
          EMBEDDING_ERROR_CODES.PROVIDER_UNAVAILABLE,
          "Embedding API key is not configured",
        );
      }
      const vectors = await requestEmbeddingsWithDriver(ctx.userId, driver, apiKey, texts, options);
      if (options?.signal?.aborted) throw resolveAbortError(options.signal);
      return vectors;
    } catch (err) {
      if (err instanceof WorldBookReindexDeferredError) throw err;
      if (options?.signal?.aborted || isEmbeddingAbortError(err)) {
        throw resolveAbortError(options?.signal);
      }
      const failure = getWorldBookVectorFailure(err);
      if (failure.retryable) {
        retryable = true;
        retryAfterMs = Math.max(retryAfterMs, failure.retryAfterMs ?? 0);
      }
      lastError = sanitizeEmbeddingError(err);
      if (isFallback) attemptedFallback = true;
    }
  }

  const sanitized = lastError ? sanitizeEmbeddingError(lastError) : new Error("Embedding provider is unavailable");
  throw new EmbeddingError(
    attemptedFallback ? EMBEDDING_ERROR_CODES.FALLBACK_EXHAUSTED : EMBEDDING_ERROR_CODES.PROVIDER_UNAVAILABLE,
    sanitized.message,
    { retryable, retryAfterMs },
  );
}

export async function embedTexts(
  userId: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  return requestEmbeddings(userId, texts, options);
}

function getModelFingerprint(
  cfg: Pick<EmbeddingDriverConfig, "provider" | "model" | "dimensions" | "api_url" | "vertex_region" | "vertex_project">,
): ModelFingerprint {
  // For Vertex the `api_url` field is cosmetic — the effective endpoint is
  // derived from `vertex_region`. Encode it into the fingerprint so a region
  // change still invalidates cached vectors.
  const api_url = cfg.provider === "google_vertex"
    ? `vertex:${cfg.vertex_region || "global"}${cfg.vertex_project ? `:${cfg.vertex_project}` : ""}`
    : cfg.api_url;
  return { provider: cfg.provider, model: cfg.model, dimensions: cfg.dimensions, api_url };
}

function worldBookVectorConnectionFingerprint(cfg: EmbeddingConfig): string {
  return JSON.stringify({
    enabled: !!cfg.enabled,
    vectorize_world_books: !!cfg.vectorize_world_books,
    connections: selectFallbackChain(cfg).map((profile) => [profile.id, profileToDriverConfig(cfg, profile)]),
  });
}

export function getWorldBookVectorWriteFingerprint(
  cfg: Pick<EmbeddingConfig, "enabled" | "vectorize_world_books" | "provider" | "model" | "dimensions" | "api_url" | "vertex_region">,
): string {
  return JSON.stringify({
    enabled: !!cfg.enabled,
    vectorize_world_books: !!cfg.vectorize_world_books,
    vector_version: WORLD_BOOK_VECTOR_VERSION,
    ...getModelFingerprint(cfg),
  });
}

export function getWorldBookReindexConfigFingerprint(userId: string, cfg?: EmbeddingConfig): string {
  const configUser = resolveEmbeddingUserContext(userId, false).userId;
  return JSON.stringify([
    configUser,
    worldBookVectorConnectionRevisions.get(configUser) ?? 0,
    worldBookVectorConnectionFingerprint(cfg ?? readRawEmbeddingConfig(configUser, false)),
  ]);
}

/**
 * In-flight dedup with ref-counted abort: prevents concurrent
 * requestEmbeddings() calls for the same text AND lets the shared upstream
 * fetch be torn down when every caller has aborted.
 *
 * - `controller` aborts the shared upstream fetch.
 * - `liveJoiners` is the number of joiners that haven't aborted yet.
 * - `hasUncancellableJoiner` pins the fetch as unabortable when at least
 *   one joiner passed no signal — otherwise an aborting joiner could
 *   starve a no-signal caller (e.g. a background vectorization batch).
 */
interface InflightEmbeddingEntry {
  promise: Promise<number[]>;
  controller: AbortController;
  liveJoiners: number;
  hasUncancellableJoiner: boolean;
}
const inflightEmbeddings = new Map<string, InflightEmbeddingEntry>();

/**
 * Cache-aware embedding. Checks in-memory LRU cache first, batches only
 * uncached texts to the upstream API, then stores results.
 *
 * Single-text calls are deduped: if another caller is already fetching the
 * same text, we share its promise instead of making a second API call.
 */
export async function cachedEmbedTexts(
  userId: string,
  texts: string[],
  options?: EmbeddingRequestOptions,
): Promise<number[][]> {
  if (!texts.length) return [];
  if (options?.signal?.aborted) throw resolveAbortError(options.signal);
  const cfg = await getEmbeddingConfig(userId);
  const fingerprint = getModelFingerprint(cfg);
  // Asymmetric embedding models produce distinct vectors for the exact same
  // text when used as a query versus a stored passage. Keep cache and
  // in-flight dedup entries separate for those two roles.
  const inputType = options?.inputType ?? "passage";
  const cacheFingerprint: ModelFingerprint = {
    ...fingerprint,
    api_url: `${fingerprint.api_url}|input_type:${inputType}`,
  };

  // Fast path for single-text calls (the common case for cortex + chat memory retrieval)
  // A job-specific admission guard must not cancel other callers' shared fetch.
  if (texts.length === 1 && !options?.beforeRequest) {
    const key = computeCacheKey(texts[0], cacheFingerprint);
    const cached = embeddingCache.get(key);
    if (cached) return [cached];

    const vec = await joinOrStartInflight(
      userId,
      texts,
      key,
      options?.signal,
      inputType,
      options?.leaseClass,
      options?.leasePurpose,
    );
    return [vec];
  }

  // Multi-text path: LRU cache check, batch uncached
  const results: (number[] | null)[] = new Array(texts.length).fill(null);
  const uncachedIndices: number[] = [];

  for (let i = 0; i < texts.length; i++) {
    const key = computeCacheKey(texts[i], cacheFingerprint);
    const cached = embeddingCache.get(key);
    if (cached) {
      results[i] = cached;
    } else {
      uncachedIndices.push(i);
    }
  }

  if (uncachedIndices.length > 0) {
    const uncachedTexts = uncachedIndices.map((i) => texts[i]);
    const vectors = await requestEmbeddings(userId, uncachedTexts, { ...options, inputType });
    if (options?.signal?.aborted) throw resolveAbortError(options.signal);
    const cacheEntries: Array<{ key: string; vector: number[] }> = [];
    for (let j = 0; j < uncachedIndices.length; j++) {
      const idx = uncachedIndices[j];
      results[idx] = vectors[j];
      cacheEntries.push({ key: computeCacheKey(texts[idx], cacheFingerprint), vector: vectors[j] });
    }
    embeddingCache.setMany(cacheEntries);
  }

  return results as number[][];
}

/** Embed the retrieval query once per configured connection. */
export async function embedQuery(
  userId: string,
  text: string,
  options?: { signal?: AbortSignal },
): Promise<number[]> {
  const [vector] = await cachedEmbedTexts(userId, [text], {
    signal: options?.signal,
    inputType: "query",
    leaseClass: "retrieval",
    leasePurpose: "embeddings-query",
  });
  return vector ?? [];
}

/** Embed configured batches once and report failed items without resubmitting them. */
export async function embedInBatches<T>(
  userId: string,
  items: T[],
  initialBatchSize: number,
  getText: (item: T) => string,
  onBatchReady: (items: T[], texts: string[], vectors: number[][]) => Promise<void>,
  onItemFailed: (items: T[], error: Error) => void | Promise<void>,
  options?: {
    signal?: AbortSignal;
    label?: string;
    leaseClass?: InferenceRequestClass;
    leasePurpose?: string;
  },
): Promise<void> {
  if (items.length === 0) return;
  const bs = Math.max(1, Math.min(initialBatchSize, 200));

  const process = async (batch: T[]): Promise<void> => {
    if (options?.signal?.aborted) {
      await onItemFailed(batch, resolveAbortError(options.signal));
      return;
    }
    const texts = batch.map(getText);
    try {
      const vectors = await cachedEmbedTexts(userId, texts, {
        signal: options?.signal,
        leaseClass: options?.leaseClass ?? "bulk",
        leasePurpose: options?.leasePurpose ?? options?.label ?? "embeddings-batch",
      });
      await onBatchReady(batch, texts, vectors);
    } catch (err) {
      if (options?.signal?.aborted) {
        await onItemFailed(batch, resolveAbortError(options.signal));
        return;
      }
      const e = err instanceof Error ? err : new Error(String(err));
      await onItemFailed(batch, e);
    }
  };

  for (let i = 0; i < items.length; i += bs) {
    await process(items.slice(i, i + bs));
  }
}

/**
 * Attach to an in-flight shared fetch or start a new one. The shared fetch's
 * own AbortController is aborted only when every cancellable joiner has
 * aborted AND no uncancellable joiner is attached.
 */
function joinOrStartInflight(
  userId: string,
  texts: string[],
  key: string,
  signal: AbortSignal | undefined,
  inputType: EmbeddingInputType,
  leaseClass: InferenceRequestClass | undefined,
  leasePurpose: string | undefined,
): Promise<number[]> {
  const existing = inflightEmbeddings.get(key);
  if (existing) {
    return attachJoiner(existing, signal);
  }

  const controller = new AbortController();
  const entry: InflightEmbeddingEntry = {
    promise: null as unknown as Promise<number[]>,
    controller,
    liveJoiners: 0,
    hasUncancellableJoiner: false,
  };

  entry.promise = requestEmbeddings(userId, texts, {
    signal: controller.signal,
    inputType,
    leaseClass,
    leasePurpose,
  }).then(
    (vecs) => {
      if (controller.signal.aborted) {
        inflightEmbeddings.delete(key);
        throw resolveAbortError(controller.signal);
      }
      const vec = vecs[0];
      embeddingCache.set(key, vec);
      inflightEmbeddings.delete(key);
      return vec;
    },
    (err) => {
      inflightEmbeddings.delete(key);
      throw err;
    },
  );
  inflightEmbeddings.set(key, entry);

  return attachJoiner(entry, signal);
}

function attachJoiner(
  entry: InflightEmbeddingEntry,
  signal: AbortSignal | undefined,
): Promise<number[]> {
  if (!signal) {
    entry.hasUncancellableJoiner = true;
    return entry.promise;
  }

  entry.liveJoiners++;
  const onAbort = () => {
    entry.liveJoiners--;
    // Tear down the shared upstream only when every cancellable joiner has
    // aborted and no uncancellable joiner is waiting on the result.
    if (!entry.hasUncancellableJoiner && entry.liveJoiners <= 0) {
      entry.controller.abort();
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });

  // Wrap the shared promise so this caller's await rejects on their own abort
  // without waiting for the shared work. The shared work may still continue
  // for other joiners; refcount decides when to actually cancel upstream.
  return new Promise<number[]>((resolve, reject) => {
    const onLocalAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onLocalAbort, { once: true });
    entry.promise.then(
      (v) => {
        signal.removeEventListener("abort", onLocalAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onLocalAbort);
        reject(e);
      },
    );
  });
}

// ---------------------------------------------------------------------------
// Query vector cache — read/write
// ---------------------------------------------------------------------------

const QUERY_CACHE_TTL_SECONDS = 300; // 5 minutes

function computeQueryHash(queryText: string): string {
  return Bun.hash(queryText).toString(36);
}

/**
 * Look up a previously-cached query vector for a chat. Returns the vector if
 * found and not expired, otherwise null.
 */
export async function getCachedQueryVector(
  chatId: string,
  queryText: string,
): Promise<number[] | null> {
  try {
    const db = getDb();
    const hash = computeQueryHash(queryText);
    const now = Math.floor(Date.now() / 1000);

    const row = db.query<{ vector_json: string }, [string, string, number]>(
      `SELECT vector_json FROM query_vector_cache
       WHERE chat_id = ? AND query_hash = ? AND expires_at > ?`
    ).get(chatId, hash, now);

    if (!row) return null;

    // Update hit stats
    db.query(
      `UPDATE query_vector_cache
       SET hit_count = hit_count + 1, last_used_at = ?
       WHERE chat_id = ? AND query_hash = ?`
    ).run(now, chatId, hash);

    return JSON.parse(row.vector_json);
  } catch {
    return null;
  }
}

/**
 * Persist a query vector so future generations for the same chat + query text
 * can skip the embedding API call entirely.
 */
export function cacheQueryVector(
  chatId: string,
  queryText: string,
  vector: number[],
): void {
  try {
    const db = getDb();
    const hash = computeQueryHash(queryText);
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + QUERY_CACHE_TTL_SECONDS;

    db.query(
      `INSERT INTO query_vector_cache
       (id, chat_id, query_hash, query_text, vector_json, hit_count, created_at, last_used_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
       ON CONFLICT(chat_id, query_hash) DO UPDATE SET
         vector_json = excluded.vector_json,
         query_text = excluded.query_text,
         last_used_at = excluded.last_used_at,
         expires_at = excluded.expires_at`
    ).run(
      uuidv4(),
      chatId,
      hash,
      queryText,
      JSON.stringify(vector),
      now,
      now,
      expiresAt,
    );
  } catch {
    // Non-critical cache write failure — silently ignore
  }
}

export async function testEmbeddingConfig(
  userId: string,
  text: string
): Promise<{ dimension: number; config: EmbeddingConfigWithStatus }> {
  // Deliberately omit dimensions so providers return native/default dimensionality.
  const vectors = await requestEmbeddings(userId, [text], { omitDimensions: true });
  const first = vectors[0] || [];
  if (!first.length) throw new Error("No embedding vector returned");

  // In gate mode non-owners get a read-only test — verify the inherited config
  // works for them without mutating the owner's stored dimension.
  const ctx = resolveEmbeddingUserContext(userId);
  if (ctx.inherited) {
    const ownerCfg = readRawEmbeddingConfig(ctx.userId);
    return {
      dimension: first.length,
      config: await withEmbeddingSecretStatus(ctx.userId, await toConfigWithStatus(ctx.userId, ownerCfg, true), true),
    };
  }

  const current = readRawEmbeddingConfig(userId);
  const updated = mergeEmbeddingConfigUpdate(current, {
    ...current,
    dimensions: first.length,
    connectionProfiles: (current.connectionProfiles ?? []).map((profile) => (
      profile.id === current.primaryProfileId
        ? { ...profile, dimensions: first.length }
        : profile
    )),
  });
  await settingsSvc.putSettingAsync(userId, EMBEDDING_SETTINGS_KEY, updated);
  return {
    dimension: first.length,
    config: await withEmbeddingSecretStatus(userId, await toConfigWithStatus(userId, updated)),
  };
}

/** Test one saved embedding connection without changing the active chain. */
export async function testEmbeddingConnection(
  userId: string,
  profileId: string,
  text: string,
): Promise<{ dimension: number; provider: string }> {
  const ctx = resolveEmbeddingUserContext(userId);
  const cfg = readRawEmbeddingConfig(ctx.userId);
  const profile = cfg.connectionProfiles?.find((entry) => entry.id === profileId);
  if (!profile) throw new Error("Embedding connection not found");
  const apiKey = await resolveProfileSecret(ctx.userId, profile);
  if (!apiKey) throw new Error("No API key is configured for this embedding connection");
  const vectors = await requestEmbeddingsWithDriver(
    ctx.userId,
    profileToDriverConfig(cfg, profile),
    apiKey,
    [text],
    { omitDimensions: true, leaseClass: "retrieval", leasePurpose: "embeddings-test" },
  );
  const first = vectors[0] || [];
  if (!first.length) throw new Error("No embedding vector returned");
  return { dimension: first.length, provider: profile.provider };
}

/** Limits for embeddings requested by extensions (spindle.embeddings.embed). */
export const EXTENSION_EMBED_MAX_TEXTS = 256;
export const EXTENSION_EMBED_MAX_TEXT_CHARS = 8192;

/** The effective user's embedding connections, without URLs or secrets. */
/** Ensure legacy configurations use the same persistent IDs as the native manager. */
export function prepareEmbeddingOrganization(userId: string): void {
  // Use the existing legacy migration before opening the snapshot read transaction.
  const context = resolveEmbeddingUserContext(userId);
  readRawEmbeddingConfig(context.userId);
}

/** Read-only effective profile summaries; does not migrate or load credentials. */
export function embeddingOrganizationProfiles(userId: string) {
  const effectiveUser = resolveEmbeddingUserContext(userId, false).userId;
  const stored = settingsSvc.getSetting(effectiveUser, EMBEDDING_SETTINGS_KEY)?.value as { connectionProfiles?: Array<{ id?: unknown }> } | undefined;
  const savedIds = new Set((Array.isArray(stored?.connectionProfiles) ? stored.connectionProfiles : [])
    .map(profile => profile?.id).filter(isUsableProfileId));
  const cfg = readRawEmbeddingConfig(effectiveUser, false);
  const primaryId = cfg.primaryProfileId ?? cfg.connectionProfiles?.[0]?.id;
  return (cfg.connectionProfiles ?? []).filter(profile => savedIds.has(profile.id)).map(profile => ({
    id: profile.id, kind: 'embedding' as const,
    name: profile.name || embeddingProviderDisplayName(profile.provider),
    provider: profile.provider, model: profile.model, active: profile.id === primaryId,
  }));
}

export async function listEmbeddingConnections(userId: string): Promise<EmbeddingConnectionDTO[]> {
  const cfg = await getEmbeddingConfig(userId);
  return cfg.connectionProfiles.map((profile) => ({
    id: profile.id,
    name: profile.name || embeddingProviderDisplayName(profile.provider),
    provider: profile.provider,
    model: profile.model,
    dimensions: profile.dimensions,
    enabled: profile.enabled,
    is_primary: profile.id === cfg.primaryProfileId,
    has_api_key: profile.hasSecret,
  }));
}

/**
 * Embed texts with exactly one connection: `connectionId`, or the primary one.
 * Unlike the chain used for retrieval, fallbacks are never used, so every
 * vector in one result (and across calls) comes from the same model.
 * Uses connection-scoped cache entries: host retrieval can cache fallback
 * vectors under its primary fingerprint, which cannot identify their source.
 */
export async function embedTextsWithConnection(
  userId: string,
  texts: string[],
  options: { connectionId?: string; inputType?: EmbeddingInputType; signal?: AbortSignal } = {},
): Promise<EmbeddingsEmbedResult> {
  if (options.signal?.aborted) throw resolveAbortError(options.signal);
  if (!Array.isArray(texts) || texts.length === 0) throw new Error("texts must be a non-empty array");
  if (texts.length > EXTENSION_EMBED_MAX_TEXTS) throw new Error(`At most ${EXTENSION_EMBED_MAX_TEXTS} texts per request`);
  for (const text of texts) {
    if (typeof text !== "string" || !text.trim()) throw new Error("Each text must be a non-empty string");
    if (text.length > EXTENSION_EMBED_MAX_TEXT_CHARS) throw new Error(`Each text must be at most ${EXTENSION_EMBED_MAX_TEXT_CHARS} characters`);
  }
  const inputType: EmbeddingInputType = options.inputType ?? "passage";
  if (inputType !== "query" && inputType !== "passage") throw new Error('input_type must be "query" or "passage"');

  const ctx = resolveEmbeddingUserContext(userId);
  const cfg = readRawEmbeddingConfig(ctx.userId);
  if (!cfg.enabled) throw new Error("Embeddings are disabled for this user");
  const connectionId = options.connectionId ?? cfg.primaryProfileId;
  const profile = cfg.connectionProfiles?.find((entry) => entry.id === connectionId);
  if (!profile) throw new Error("Embedding connection not found");
  if (!profile.enabled) throw new Error("Embedding connection is disabled");

  const driver: EmbeddingDriverConfig = {
    provider: profile.provider,
    api_url: profile.api_url,
    model: profile.model,
    dimensions: profile.dimensions,
    send_dimensions: cfg.send_dimensions,
    request_timeout: cfg.request_timeout,
    vertex_region: profile.vertex_region,
    vertex_project: profile.vertex_project,
  };
  const fingerprint = getModelFingerprint(driver);
  const cacheFingerprint: ModelFingerprint = {
    ...fingerprint,
    api_url: `${fingerprint.api_url}|input_type:${inputType}|connection_id:${profile.id}`,
  };
  const keys = texts.map((text) => computeCacheKey(text, cacheFingerprint));
  const embeddings: Array<number[] | null> = keys.map((key) => embeddingCache.get(key));
  const missing = embeddings.flatMap((vector, index) => (vector ? [] : [index]));

  if (missing.length > 0) {
    const apiKey = await resolveProfileSecret(ctx.userId, profile);
    if (!apiKey) throw new Error("No API key is configured for this embedding connection");
    const batchSize = Math.max(1, Math.min(cfg.batch_size, 200));
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      if (options.signal?.aborted) throw resolveAbortError(options.signal);
      const indices = missing.slice(offset, offset + batchSize);
      let vectors: number[][];
      try {
        vectors = await requestEmbeddingsWithDriver(ctx.userId, driver, apiKey, indices.map((index) => texts[index]), {
          inputType,
          signal: options.signal,
          leaseClass: "bulk",
          leasePurpose: "embeddings-batch",
        });
      } catch (err) {
        if (options.signal?.aborted || isEmbeddingAbortError(err)) throw resolveAbortError(options.signal);
        throw sanitizeEmbeddingError(err, [apiKey]);
      }
      if (options.signal?.aborted) throw resolveAbortError(options.signal);
      indices.forEach((index, j) => {
        embeddings[index] = vectors[j];
      });
    }
  }

  const dimensions = Array.isArray(embeddings[0]) ? embeddings[0].length : 0;
  if (!dimensions || embeddings.some((vector) => (
    !Array.isArray(vector)
    || vector.length !== dimensions
    || vector.some((value) => typeof value !== "number" || !Number.isFinite(value))
  ))) {
    throw new Error("Embedding provider returned invalid vectors");
  }
  const result = embeddings as number[][];
  embeddingCache.setMany(missing.map((index) => ({ key: keys[index], vector: result[index] })));
  return { embeddings: result, connection_id: profile.id, model: driver.model, dimensions };
}

export async function deleteWorldBookEntryEmbeddings(userId: string, entryId: string): Promise<void> {
  await deleteWorldBookEntryEmbeddingsBeforeSourceDelete(userId, [entryId], () => {});
}

const worldBookEntryVectorCommitTails = new Map<string, Promise<void>>();

async function acquireWorldBookEntryVectorCommitLock(key: string): Promise<() => void> {
  const previous = worldBookEntryVectorCommitTails.get(key) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.then(() => current, () => current);
  worldBookEntryVectorCommitTails.set(key, tail);
  await previous.catch(() => {});

  return () => {
    releaseCurrent();
    if (worldBookEntryVectorCommitTails.get(key) === tail) {
      worldBookEntryVectorCommitTails.delete(key);
    }
  };
}

async function withWorldBookEntryVectorCommitLocks<T>(
  userId: string,
  entryIds: string[],
  fn: () => Promise<T>,
): Promise<T> {
  const keys = Array.from(new Set(entryIds.map((entryId) => JSON.stringify([userId, entryId])))).sort();
  const releases: Array<() => void> = [];
  try {
    for (const key of keys) {
      releases.push(await acquireWorldBookEntryVectorCommitLock(key));
    }
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) releases[i]();
  }
}

async function deleteWorldBookEntryRowsUnlocked(userId: string, entryIds: string[]): Promise<void> {
  if (entryIds.length === 0) return;
  await deleteStoreRows("embeddings_world_books", andFilter([
    eq("user_id", userId),
    eq("source_type", "world_book_entry"),
    inSet("source_id", entryIds),
  ]));
}

async function deleteWorldBookRowsUnlocked(userId: string, worldBookIds: string[]): Promise<void> {
  if (worldBookIds.length === 0) return;
  await deleteStoreRows("embeddings_world_books", andFilter([
    eq("user_id", userId),
    eq("source_type", "world_book_entry"),
    inSet("owner_id", worldBookIds),
  ]));
}

async function coordinateWorldBookVectorAndSourceDelete<T>(
  userId: string,
  lockEntryIds: string[],
  deleteVectors: () => Promise<void>,
  deleteSource: () => T | Promise<T>,
): Promise<T> {
  return withWorldBookEntryVectorCommitLocks(userId, lockEntryIds, async () => {
    await deleteVectors();
    return await deleteSource();
  });
}

export async function deleteWorldBookEntryEmbeddingsBeforeSourceDelete<T>(
  userId: string,
  entryIds: string[],
  deleteSource: () => T | Promise<T>,
): Promise<T> {
  const uniqueEntryIds = Array.from(new Set(entryIds));
  return coordinateWorldBookVectorAndSourceDelete(
    userId,
    uniqueEntryIds,
    () => deleteWorldBookEntryRowsUnlocked(userId, uniqueEntryIds),
    deleteSource,
  );
}

export async function deleteWorldBookEmbeddingsBeforeSourceDelete<T>(
  userId: string,
  worldBookIds: string[],
  lockEntryIds: string[],
  deleteSource: () => T | Promise<T>,
): Promise<T> {
  const uniqueWorldBookIds = Array.from(new Set(worldBookIds));
  return coordinateWorldBookVectorAndSourceDelete(
    userId,
    Array.from(new Set(lockEntryIds)),
    () => deleteWorldBookRowsUnlocked(userId, uniqueWorldBookIds),
    deleteSource,
  );
}

function getDesiredWorldBookVectorStatus(entry: WorldBookEntry): WorldBookVectorIndexStatus {
  return desiredWorldBookVectorIndexStatus(entry);
}

function updateWorldBookEntryVectorState(
  entryId: string,
  status: WorldBookVectorIndexStatus,
  indexedAt: number | null,
  error: string | null,
): void {
  const exists = getDb().query("SELECT 1 AS found FROM world_book_entries WHERE id = ?").get(entryId) as { found: number } | null;
  getDb().query(
    `UPDATE world_book_entries
     SET vector_index_status = ?, vector_indexed_at = ?, vector_index_error = ?
     WHERE id = ?`
  ).run(status, indexedAt, error, entryId);
  if (!exists) {
    console.warn(`[embeddings] World-book vector status update matched no entry: id=${entryId}, status=${status}`);
  }
}

function updateWorldBookEntriesVectorState(
  entryIds: string[],
  status: WorldBookVectorIndexStatus,
  indexedAt: number | null,
  error: string | null,
): void {
  if (entryIds.length === 0) return;
  const placeholders = entryIds.map(() => "?").join(", ");
  const matched = getDb().query(
    `SELECT COUNT(*) AS count FROM world_book_entries WHERE id IN (${placeholders})`
  ).get(...entryIds) as { count: number };
  getDb().query(
    `UPDATE world_book_entries
     SET vector_index_status = ?, vector_indexed_at = ?, vector_index_error = ?
     WHERE id IN (${placeholders})`
  ).run(status, indexedAt, error, ...entryIds);
  if ((matched.count ?? 0) !== entryIds.length) {
    console.warn(`[embeddings] World-book vector batch status update matched ${matched.count ?? 0}/${entryIds.length} entries (status=${status})`);
  }
}

function isEligibleWorldBookEntry(entry: WorldBookEntry): boolean {
  return isWorldBookEntryVectorEligible(entry);
}

function buildWorldBookEmbeddingRows(
  userId: string,
  entry: WorldBookEntry,
  chunks: Array<{ chunkIndex: number; content: string; searchText: string; chunkCount: number }>,
  vectors: number[][],
  now: number,
): EmbeddingRow[] {
  return chunks.map((chunk, idx) => ({
    id: rowId(userId, "world_book_entry", entry.id, chunk.chunkIndex),
    user_id: userId,
    source_type: "world_book_entry",
    source_id: entry.id,
    owner_id: entry.world_book_id,
    chunk_index: chunk.chunkIndex,
    content: chunk.content,
    vector: vectors[idx],
    metadata_json: JSON.stringify(buildWorldBookEmbeddingMetadata(entry, chunk.searchText, chunk.chunkIndex, chunk.chunkCount)),
    updated_at: now,
  }));
}

type WorldBookVectorTrackedEntry = Pick<
  WorldBookEntry,
  "id" | "world_book_id" | "content" | "comment" | "key" | "keysecondary" | "vectorized" | "disabled" | "updated_at" | "vector_index_status"
>;

function parseTrackedKeywordArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => typeof item === "string" ? item : "");
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((item) => typeof item === "string" ? item : "") : [];
  } catch {
    return [];
  }
}

function rowToTrackedWorldBookEntry(row: any): WorldBookVectorTrackedEntry {
  return {
    id: String(row.id),
    world_book_id: String(row.world_book_id || ""),
    content: String(row.content || ""),
    comment: String(row.comment || ""),
    key: parseTrackedKeywordArray(row.key),
    keysecondary: parseTrackedKeywordArray(row.keysecondary),
    vectorized: !!row.vectorized,
    disabled: !!row.disabled,
    updated_at: Number(row.updated_at ?? 0),
    vector_index_status: row.vector_index_status,
  };
}

function loadTrackedWorldBookEntriesForWrite(
  userId: string,
  entryIds: string[],
  background: boolean,
): Map<string, WorldBookVectorTrackedEntry> {
  if (entryIds.length === 0) return new Map();
  const placeholders = entryIds.map(() => "?").join(", ");
  const rows = getDb().query(
    `SELECT e.id, e.world_book_id, e.content, e.comment, e.key, e.keysecondary, e.vectorized, e.disabled, e.updated_at,
            e.vector_index_status
     FROM world_book_entries e
     JOIN world_books w ON w.id = e.world_book_id
     WHERE w.user_id = ? AND e.id IN (${placeholders})
       ${background ? `AND ${worldBookVectorRetryEligibleSql("e")}` : ""}`
  ).all(userId, ...entryIds) as any[];
  return new Map(rows.map((row) => {
    const tracked = rowToTrackedWorldBookEntry(row);
    return [tracked.id, tracked] as const;
  }));
}

function filterCurrentWorldBookEntriesForWrite(
  userId: string,
  entries: WorldBookEntry[],
  settingsFingerprint: string,
  configFingerprint: string,
  background = false,
): WorldBookEntry[] {
  if (entries.length === 0) return [];
  try {
    const currentConfigFingerprint = getWorldBookReindexConfigFingerprint(userId);
    if (currentConfigFingerprint !== configFingerprint) return [];
  } catch (err) {
    console.warn("[embeddings] Failed to verify current world-book embedding config before write:", err);
    return [];
  }
  const currentSettingsFingerprint = worldBookVectorSettingsFingerprint(loadWorldBookVectorSettings(userId));
  if (currentSettingsFingerprint !== settingsFingerprint) return [];

  const currentEntries = loadTrackedWorldBookEntriesForWrite(userId, entries.map((entry) => entry.id), background);
  return entries.filter((entry) => {
    const current = currentEntries.get(entry.id);
    if (background && current?.vector_index_status === "indexed" && entry.vector_index_status !== "indexed") return false;
    return !!current && worldBookVectorTrackingFingerprint(current) === worldBookVectorTrackingFingerprint(entry);
  });
}

function updateWorldBookEntriesVectorStateIfCurrent(
  userId: string,
  entries: WorldBookEntry[],
  status: WorldBookVectorIndexStatus,
  indexedAt: number | null,
  error: string | null,
  failure?: { policy: WorldBookVectorFailure; background: boolean },
): string[] {
  if (entries.length === 0) return [];
  const db = getDb();
  const updatedIds: string[] = [];
  const stmt = db.query(
    `UPDATE world_book_entries
     SET vector_index_status = ?, vector_indexed_at = ?, vector_index_error = ?
     WHERE id = ?
       AND world_book_id = ?
       AND content = ?
       AND comment = ?
       AND key = ?
       AND keysecondary = ?
       AND vectorized = ?
       AND disabled = ?
       AND updated_at = ?
       AND world_book_id IN (SELECT id FROM world_books WHERE user_id = ?)
       ${failure?.background ? `AND ${worldBookVectorRetryEligibleSql("world_book_entries")}
         AND (vector_index_status <> 'indexed' OR ? = 'indexed')` : ""}`
  );
  const apply = db.transaction(() => {
    for (const entry of entries) {
      const result = stmt.run(
        status,
        indexedAt,
        error,
        entry.id,
        entry.world_book_id,
        String(entry.content || ""),
        String(entry.comment || ""),
        JSON.stringify(Array.isArray(entry.key) ? entry.key : []),
        JSON.stringify(Array.isArray(entry.keysecondary) ? entry.keysecondary : []),
        entry.vectorized ? 1 : 0,
        entry.disabled ? 1 : 0,
        Number(entry.updated_at ?? 0),
        userId,
        ...(failure?.background ? [entry.vector_index_status] : []),
      );
      if (result.changes > 0) updatedIds.push(entry.id);
    }
    if (failure && updatedIds.length > 0) {
      recordWorldBookVectorFailures(db, updatedIds, failure.policy, !failure.background);
    }
  });
  apply();
  return updatedIds;
}

interface WorldBookVectorCommitWrite {
  entry: WorldBookEntry;
  rows: EmbeddingRow[];
}

interface WorldBookVectorCommitDependencies {
  filterCurrent: (
    userId: string,
    entries: WorldBookEntry[],
    settingsFingerprint: string,
    configFingerprint: string,
  ) => Promise<WorldBookEntry[]> | WorldBookEntry[];
  deleteRows: (userId: string, entryIds: string[]) => Promise<void>;
  upsertRows: (rows: EmbeddingRow[]) => Promise<void>;
  markIndexedIfCurrent: (userId: string, entries: WorldBookEntry[], indexedAt: number) => Promise<string[]> | string[];
}

interface WorldBookVectorCommitResult {
  indexedIds: string[];
  staleIds: string[];
}

const defaultWorldBookVectorCommitDependencies: WorldBookVectorCommitDependencies = {
  filterCurrent: filterCurrentWorldBookEntriesForWrite,
  deleteRows: deleteWorldBookEntryRowsUnlocked,
  upsertRows: (rows) => upsertStoreRows("embeddings_world_books", rows),
  markIndexedIfCurrent: (userId, entries, indexedAt) =>
    updateWorldBookEntriesVectorStateIfCurrent(userId, entries, "indexed", indexedAt, null),
};

async function commitWorldBookVectorWritesIfCurrent(
  userId: string,
  writes: WorldBookVectorCommitWrite[],
  settingsFingerprint: string,
  configFingerprint: string,
  indexedAt: number,
  dependencies: WorldBookVectorCommitDependencies = defaultWorldBookVectorCommitDependencies,
): Promise<WorldBookVectorCommitResult> {
  const writesByEntryId = new Map(writes.map((write) => [write.entry.id, write] as const));
  const requestedIds = Array.from(writesByEntryId.keys());
  if (requestedIds.length === 0) return { indexedIds: [], staleIds: [] };

  return withWorldBookEntryVectorCommitLocks(userId, requestedIds, async () => {
    const requestedEntries = Array.from(writesByEntryId.values()).map((write) => write.entry);
    const stableBeforeWrite = await dependencies.filterCurrent(
      userId,
      requestedEntries,
      settingsFingerprint,
      configFingerprint,
    );
    const stableBeforeIds = new Set(stableBeforeWrite.map((entry) => entry.id));
    const staleIds = requestedIds.filter((entryId) => !stableBeforeIds.has(entryId));
    if (stableBeforeWrite.length === 0) return { indexedIds: [], staleIds };

    const rows = stableBeforeWrite.flatMap((entry) => writesByEntryId.get(entry.id)?.rows ?? []);
    const writtenIds = stableBeforeWrite.map((entry) => entry.id);
    await dependencies.deleteRows(userId, writtenIds);
    await dependencies.upsertRows(rows);

    const stableAfterWrite = await dependencies.filterCurrent(
      userId,
      stableBeforeWrite,
      settingsFingerprint,
      configFingerprint,
    );
    const indexedIds = await dependencies.markIndexedIfCurrent(userId, stableAfterWrite, indexedAt);
    const indexedIdSet = new Set(indexedIds);
    const staleAfterWrite = writtenIds.filter((entryId) => !indexedIdSet.has(entryId));
    if (staleAfterWrite.length > 0) {
      await dependencies.deleteRows(userId, staleAfterWrite);
      staleIds.push(...staleAfterWrite);
    }

    return { indexedIds, staleIds: Array.from(new Set(staleIds)) };
  });
}

export const __test__ = {
  normalizeConfig,
  mergeEmbeddingConfigUpdate,
  putEmbeddingSecret,
  NVIDIA_NIM_EMBEDDING_MODELS,
  parseEmbeddingResponse,
  collectWorldBookHitsByUniqueSource,
  collapseWorldBookHitsBySource,
  hasEmbeddingSecret,
  hasProfileSecret,
  resolveProfileSecret,
  embeddingProfileSecretKey,
  persistableConfig,
  profileToDriverConfig,
  stripProfileSecrets,
  worldBookSourceExclusionFilters,
  commitWorldBookVectorWritesIfCurrent,
  coordinateWorldBookVectorAndSourceDelete,
  updateWorldBookEntriesVectorStateIfCurrent,
  withWorldBookEntryVectorCommitLocks,
};

export async function markWorldBookEntriesVectorErrorIfCurrent(
  userId: string,
  entries: WorldBookEntry[],
  error: unknown,
  settingsFingerprint: string,
  configFingerprint: string,
  background = false,
): Promise<number> {
  return withWorldBookEntryVectorCommitLocks(userId, entries.map((entry) => entry.id), async () => {
    const stableEntries = filterCurrentWorldBookEntriesForWrite(userId, entries, settingsFingerprint, configFingerprint, background);
    if (stableEntries.length === 0) return 0;
    const stableIds = stableEntries.map((entry) => entry.id);
    try {
      await deleteWorldBookEntryRowsUnlocked(userId, stableIds);
    } catch (err) {
      console.warn("[embeddings] Failed to delete stale world-book vectors while marking error:", err);
    }
    const currentAfterDelete = filterCurrentWorldBookEntriesForWrite(
      userId,
      stableEntries,
      settingsFingerprint,
      configFingerprint,
      background,
    );
    const message = error instanceof Error ? error.message : String(error);
    return updateWorldBookEntriesVectorStateIfCurrent(userId, currentAfterDelete, "error", null, message, {
      policy: getWorldBookVectorFailure(error),
      background,
    }).length;
  });
}

export async function syncWorldBookEntryEmbedding(userId: string, entry: WorldBookEntry): Promise<void> {
  await ensureWorldBookVectorVersion(userId);
  const desiredStatus = getDesiredWorldBookVectorStatus(entry);
  if (!entry.vectorized) {
    await deleteWorldBookEntryEmbeddings(userId, entry.id);
    updateWorldBookEntryVectorState(entry.id, desiredStatus, null, null);
    return;
  }

  const cfg = await getEmbeddingConfig(userId);
  const configFingerprint = getWorldBookReindexConfigFingerprint(userId, cfg);
  const worldBookSettings = loadWorldBookVectorSettings(userId, {
    retrievalTopK: cfg.retrieval_top_k,
  });
  const settingsFingerprint = worldBookVectorSettingsFingerprint(worldBookSettings);
  const chunks = buildWorldBookEntryEmbeddingChunks(entry, worldBookSettings);
  if (!cfg.enabled || !cfg.vectorize_world_books || entry.disabled || chunks.length === 0) {
    await deleteWorldBookEntryEmbeddings(userId, entry.id);
    updateWorldBookEntryVectorState(entry.id, "not_enabled", null, null);
    return;
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    const vectors = await cachedEmbedTexts(userId, chunks.map((chunk) => chunk.searchText));
    const [stableEntry] = filterCurrentWorldBookEntriesForWrite(userId, [entry], settingsFingerprint, configFingerprint);
    if (!stableEntry) {
      console.info("[embeddings] Skipping stale world-book vector write for entry=%s", entry.id.slice(0, 8));
      return;
    }
    const rows = buildWorldBookEmbeddingRows(userId, stableEntry, chunks, vectors, now);
    const commit = await commitWorldBookVectorWritesIfCurrent(
      userId,
      [{ entry: stableEntry, rows }],
      settingsFingerprint,
      configFingerprint,
      now,
    );
    if (commit.indexedIds.length === 0) {
      console.info("[embeddings] Discarded stale world-book vector commit for entry=%s", entry.id.slice(0, 8));
      return;
    }
    await scheduleStoreOptimize("world_book");
  } catch (err) {
    await markWorldBookEntriesVectorErrorIfCurrent(userId, [entry], err, settingsFingerprint, configFingerprint);
    throw err;
  }
}

export async function reindexWorldBookEntries(
  userId: string,
  entries: WorldBookEntry[],
  options?: {
    batchSize?: number;
    force?: boolean;
    optimizeAfter?: boolean;
    rebuildVectorIndex?: boolean;
    background?: boolean;
    onProgress?: (progress: WorldBookReindexProgress) => void;
  }
) : Promise<WorldBookReindexResult> {
  const force = options?.force ?? false;
  const optimizeAfter = options?.optimizeAfter ?? true;
  const rebuildVectorIndex = options?.rebuildVectorIndex ?? optimizeAfter;
  const background = options?.background ?? false;
  const progress: WorldBookReindexResult = {
    total: entries.length,
    current: 0,
    eligible: 0,
    indexed: 0,
    removed: 0,
    skipped_not_enabled: 0,
    skipped_disabled_or_empty: 0,
    failed: 0,
    deferred: 0,
  };
  const emitProgress = () => {
    if (!options?.onProgress) return;
    try {
      options.onProgress({ ...progress });
    } catch (err) {
      console.warn("[embeddings] Progress callback failed:", err);
    }
  };
  const toIndex: WorldBookEntry[] = [];
  const notEnabled: WorldBookEntry[] = [];
  const disabledOrEmpty: WorldBookEntry[] = [];
  const alreadyIndexed: WorldBookEntry[] = [];

  for (const entry of entries) {
    if (!force && entry.vector_index_status === "indexed") {
      alreadyIndexed.push(entry);
      progress.skipped_not_enabled += 1;
    } else if (!entry.vectorized) {
      notEnabled.push(entry);
      progress.skipped_not_enabled += 1;
    } else if (!isEligibleWorldBookEntry(entry)) {
      disabledOrEmpty.push(entry);
      progress.skipped_disabled_or_empty += 1;
    } else {
      toIndex.push(entry);
    }
  }
  progress.eligible = toIndex.length;

  for (const entry of notEnabled) {
    await deleteWorldBookEntryEmbeddings(userId, entry.id);
    updateWorldBookEntryVectorState(entry.id, "not_enabled", null, null);
    progress.removed += 1;
    progress.current += 1;
    emitProgress();
  }

  for (const entry of disabledOrEmpty) {
    await deleteWorldBookEntryEmbeddings(userId, entry.id);
    updateWorldBookEntryVectorState(entry.id, "not_enabled", null, null);
    progress.removed += 1;
    progress.current += 1;
    emitProgress();
  }

  for (const entry of alreadyIndexed) {
    progress.current += 1;
    emitProgress();
  }

  const cfg = await getEmbeddingConfig(userId);
  const batchSize = Math.max(1, Math.min(options?.batchSize ?? (background ? cfg.batch_size : 50), 200));
  const configFingerprint = getWorldBookReindexConfigFingerprint(userId, cfg);
  if (background && (!cfg.enabled || !cfg.vectorize_world_books)) {
    progress.deferred += toIndex.length;
    progress.current += toIndex.length;
    emitProgress();
    return progress;
  }
  if (!cfg.enabled || !cfg.vectorize_world_books) {
    for (const entry of toIndex) {
      await deleteWorldBookEntryEmbeddings(userId, entry.id);
      updateWorldBookEntryVectorState(entry.id, "not_enabled", null, null);
      progress.removed += 1;
      progress.current += 1;
      emitProgress();
    }
    return progress;
  }

  await ensureWorldBookVectorVersion(userId);
  const worldBookSettings = loadWorldBookVectorSettings(userId, {
    retrievalTopK: cfg.retrieval_top_k,
  });
  const settingsFingerprint = worldBookVectorSettingsFingerprint(worldBookSettings);
  const allEntryGroups = toIndex.map((entry) => ({
    entry,
    chunks: buildWorldBookEntryEmbeddingChunks(entry, worldBookSettings),
  }));
  const entryGroups = allEntryGroups.filter((group) => group.chunks.length > 0);
  const emptiedEntries = allEntryGroups.filter((group) => group.chunks.length === 0);
  progress.eligible = entryGroups.length;

  for (const group of emptiedEntries) {
    await deleteWorldBookEntryEmbeddings(userId, group.entry.id);
    updateWorldBookEntryVectorState(group.entry.id, "not_enabled", null, null);
    progress.removed += 1;
    progress.current += 1;
    emitProgress();
  }

  const filterCurrent = (entries: WorldBookEntry[]) =>
    filterCurrentWorldBookEntriesForWrite(userId, entries, settingsFingerprint, configFingerprint, background);
  const commitDependencies: WorldBookVectorCommitDependencies | undefined = background ? {
    ...defaultWorldBookVectorCommitDependencies,
    filterCurrent: (...args) => filterCurrentWorldBookEntriesForWrite(...args, true),
  } : undefined;

  const processGroupBatch = async (candidates: typeof entryGroups): Promise<void> => {
    let groups = candidates;
    try {
      if (background) {
        const currentIds = new Set(filterCurrent(candidates.map((group) => group.entry)).map((entry) => entry.id));
        groups = candidates.filter((group) => currentIds.has(group.entry.id));
        progress.deferred += candidates.length - groups.length;
      }
      if (groups.length === 0) return;
      const groupEntries = groups.map((group) => group.entry);
      const beforeRequest = background ? () => {
        // The input may change while waiting for a lease. The next sweep can
        // rebuild the batch from current rows and leave blocked entries out.
        if (filterCurrent(groupEntries).length !== groupEntries.length) {
          throw new WorldBookReindexDeferredError();
        }
      } : undefined;
      const vectors = await cachedEmbedTexts(
        userId,
        groups.flatMap((group) => group.chunks.map((chunk) => chunk.searchText)),
        { beforeRequest },
      );
      const now = Math.floor(Date.now() / 1000);
      const vectorSlices = new Map<string, number[][]>();
      let offset = 0;
      for (const group of groups) {
        const slice = vectors.slice(offset, offset + group.chunks.length);
        vectorSlices.set(group.entry.id, slice);
        offset += group.chunks.length;
      }

      const stableEntries = filterCurrent(groupEntries);
      const stableIds = new Set(stableEntries.map((entry) => entry.id));
      const stableGroups = groups.filter((group) => stableIds.has(group.entry.id));
      if (stableGroups.length === 0) {
        console.info("[embeddings] Skipping stale world-book reindex batch of %d entr%s", groups.length, groups.length === 1 ? "y" : "ies");
        progress.deferred += groups.length;
        return;
      }
      if (stableGroups.length !== groups.length) {
        console.info(
          "[embeddings] Skipping %d stale world-book entr%s during reindex batch",
          groups.length - stableGroups.length,
          groups.length - stableGroups.length === 1 ? "y" : "ies",
        );
      }

      const writes = stableGroups.map((group) => ({
        entry: group.entry,
        rows: buildWorldBookEmbeddingRows(
          userId,
          group.entry,
          group.chunks,
          vectorSlices.get(group.entry.id) ?? [],
          now,
        ),
      }));
      const commit = await commitWorldBookVectorWritesIfCurrent(
        userId,
        writes,
        settingsFingerprint,
        configFingerprint,
        now,
        commitDependencies,
      );
      if (commit.staleIds.length > 0) {
        console.info(
          "[embeddings] Discarded %d stale world-book vector commit%s after write validation",
          commit.staleIds.length,
          commit.staleIds.length === 1 ? "" : "s",
        );
      }
      progress.indexed += commit.indexedIds.length;
      progress.deferred += groups.length - commit.indexedIds.length;
    } catch (err) {
      if (background && (err instanceof WorldBookReindexDeferredError || isEmbeddingAbortError(err))) {
        progress.deferred += groups.length;
        return;
      }
      const error = err instanceof Error ? err : new Error(String(err));
      console.warn("[embeddings] Batch embedding failed:", error);
      const failed = await markWorldBookEntriesVectorErrorIfCurrent(
        userId,
        groups.map((group) => group.entry),
        error,
        settingsFingerprint,
        configFingerprint,
        background,
      );
      progress.failed += failed;
      progress.deferred += groups.length - failed;
    } finally {
      progress.current += candidates.length;
      emitProgress();
    }
  };

  for (let i = 0; i < entryGroups.length; i += batchSize) {
    await processGroupBatch(entryGroups.slice(i, i + batchSize));
  }

  // Compact all fragments into fewer files, prune old versions, and optionally
  // rebuild the vector index. Automatic edit indexing uses deferred maintenance
  // so a burst of edited entries does not repeatedly rewrite a large index.
  if (optimizeAfter) {
    try {
      const store = await getActiveVectorStore();
      if (store.id === "lancedb" && rebuildVectorIndex) {
        getTableState(WORLD_BOOK_EMBEDDINGS_TABLE).vectorIndexReady = false;
      }
      await store.optimize(["embeddings_world_books"]);
    } catch (err) {
      console.warn("[embeddings] Post-reindex optimize failed:", err);
    }
  } else if (progress.indexed + progress.failed + progress.removed > 0) {
    try {
      await scheduleStoreOptimize("world_book");
    } catch (err) {
      console.warn("[embeddings] Post-reindex maintenance scheduling failed:", err);
    }
  }

  return progress;
}

export async function searchWorldBookEntries(
  userId: string,
  worldBookId: string,
  query: string,
  limit = 8
): Promise<Array<{ entry_id: string; score: number; content: string }>> {
  const cfg = await getEmbeddingConfig(userId);
  if (!cfg.enabled || !cfg.vectorize_world_books) return [];
  const text = query.trim();
  if (!text) return [];

  const [vector] = await cachedEmbedTexts(userId, [text], { inputType: "query" });
  const rows = await searchWorldBookEntriesHybridWithVector(userId, worldBookId, text, vector, limit, cfg.hybrid_weight_mode);
  return rows.map((row) => ({
    entry_id: row.entry_id,
    score: row.distance,
    content: row.content,
  }));
}

function worldBookSourceExclusionFilters(sourceIds: Set<string>): VectorFilter[] {
  const ids = Array.from(sourceIds);
  const filters: VectorFilter[] = [];
  for (let i = 0; i < ids.length; i += MAX_SOURCE_FILTER_IDS) {
    filters.push(notInSet("source_id", ids.slice(i, i + MAX_SOURCE_FILTER_IDS)));
  }
  return filters;
}

async function collectWorldBookHitsByUniqueSource(
  baseFilter: VectorFilter,
  targetLimit: number,
  search: (filter: VectorFilter) => Promise<VectorHit[]>,
  signal?: AbortSignal,
): Promise<VectorHit[]> {
  const hits: VectorHit[] = [];
  const seenSourceIds = new Set<string>();

  while (seenSourceIds.size < targetLimit && !signal?.aborted) {
    const filter = andFilter([
      baseFilter,
      ...worldBookSourceExclusionFilters(seenSourceIds),
    ]);
    const batch = await search(filter);
    if (batch.length === 0 || signal?.aborted) break;

    let addedSource = false;
    for (const hit of batch) {
      const sourceId = String(hit.source_id || "");
      if (!sourceId || seenSourceIds.has(sourceId)) continue;
      seenSourceIds.add(sourceId);
      addedSource = true;
    }
    hits.push(...batch);

    // A provider that ignores the exclusion filter would otherwise loop
    // forever on the same entry's chunks.
    if (!addedSource) break;
  }

  return hits;
}

function collapseWorldBookHitsBySource(
  hits: VectorHit[],
  score: "similarity" | "lexicalScore",
): VectorHit[] {
  const strongest = new Map<string, VectorHit>();
  for (const hit of hits) {
    const sourceId = String(hit.source_id || "");
    if (!sourceId) continue;
    const existing = strongest.get(sourceId);
    const value = hit[score] ?? Number.NEGATIVE_INFINITY;
    const existingValue = existing?.[score] ?? Number.NEGATIVE_INFINITY;
    if (!existing || value > existingValue) strongest.set(sourceId, hit);
  }
  return Array.from(strongest.values());
}

/**
 * Search world book entries using a pre-computed vector and optional query text,
 * returning enough metadata to rerank candidates deterministically.
 */
export async function searchWorldBookEntriesHybridWithVector(
  userId: string,
  worldBookId: string,
  queryText: string | string[],
  vector: number[],
  requestedLimit = 8,
  hybridWeightMode?: EmbeddingConfig["hybrid_weight_mode"],
  signal?: AbortSignal,
  options?: { expandLimit?: boolean },
): Promise<WorldBookSearchCandidate[]> {
  await ensureWorldBookVectorVersion(userId);
  if (signal?.aborted) return [];

  const lexicalQueries = (Array.isArray(queryText) ? queryText : [queryText])
    .map((value) => value.trim())
    .filter((value, index, values) => value.length > 0 && values.indexOf(value) === index);
  const fallbackQuery = lexicalQueries[0] ?? "";
  const filter = ownerScope(userId, "world_book_entry", worldBookId);
  const finalLimit = Math.max(
    1,
    Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 8,
  );
  // Some callers (notably prompt assembly) already expand topK to a wider
  // candidate pool before calling this helper. Allow them to opt out of a
  // second 3x expansion so providers like Milvus do not multiply candidates at
  // multiple layers and turn an 8-hit request into a 72/200-hit search.
  const candidateLimit = options?.expandLimit === false
    ? finalLimit
    : Math.min(200, Math.max(finalLimit * 3, finalLimit));

  const store = await getActiveVectorStore();
  let vectorRows = await collectWorldBookHitsByUniqueSource(
    filter,
    candidateLimit,
    (searchFilter) => store.vectorSearch({
        collection: "embeddings_world_books",
        vector,
        filter: searchFilter,
        limit: candidateLimit,
        withVector: false,
        refine: true,
        signal,
      }),
    signal,
  );

  if (vectorRows.length === 0 && !signal?.aborted) {
    const fallback = await recoverWorldBookScopedRowsFromStore(
      store,
      filter,
      vector,
      candidateLimit,
      fallbackQuery,
      signal,
    );

    if (fallback.scopedRowCount > 0) {
      vectorRows = fallback.hits;
      console.warn(
        "[embeddings] WI vector search returned 0 direct rows for book=%s (provider=%s, limit=%d) but %d scoped row(s) exist; row-scan fallback recovered %d row(s)%s",
        worldBookId.slice(0, 8),
        store.id,
        finalLimit,
        fallback.scopedRowCount,
        vectorRows.length,
        fallback.truncated ? ` (scan capped at ${WORLD_BOOK_ROW_SCAN_FALLBACK_LIMIT})` : "",
      );
    } else {
      console.log(
        "[embeddings] WI vector search: 0 rows from vector store for book=%s (limit=%d, provider=%s)",
        worldBookId.slice(0, 8),
        finalLimit,
        store.id,
      );
    }
  }

  const merged = new Map<string, WorldBookSearchCandidate>();

  for (const row of vectorRows) {
    const metadata = parseWorldBookEmbeddingMetadata(row.metadata_json);
    const entryId = String(row.source_id);
    const distance = distanceFromSimilarity(row.similarity);
    const existing = merged.get(entryId);
    if (!existing || distance < existing.distance) {
      merged.set(entryId, {
        entry_id: entryId,
        distance,
        lexical_score: existing?.lexical_score ?? null,
        lexical_strength: existing?.lexical_strength ?? 0,
        content: String(row.content || ""),
        searchTextPreview: typeof metadata.search_text === "string" ? metadata.search_text : existing?.searchTextPreview || "",
        metadata: { ...(existing?.metadata ?? {}), ...metadata },
      });
    }
  }

  if (lexicalQueries.length > 0 && hybridWeightMode !== "vector_first" && store.capabilities.nativeLexical && !signal?.aborted) {
    for (const lexicalQuery of lexicalQueries) {
      try {
        const lexicalRows = collapseWorldBookHitsBySource(
          await collectWorldBookHitsByUniqueSource(
            filter,
            candidateLimit,
            (searchFilter) => store.lexicalSearch({
              collection: "embeddings_world_books",
              queryText: lexicalQuery,
              filter: searchFilter,
              limit: candidateLimit,
              withVector: false,
              signal,
            }),
            signal,
          ),
          "lexicalScore",
        );
        const strengths = normalizeBm25Scores(lexicalRows.map((row) => row.lexicalScore));

        for (let index = 0; index < lexicalRows.length; index += 1) {
          const row = lexicalRows[index];
          const lexicalStrength = strengths[index] ?? 0;
        const entryId = String(row.source_id);
        const metadata = parseWorldBookEmbeddingMetadata(row.metadata_json);
        const lexicalScore = row.lexicalScore;
        const existing = merged.get(entryId);

        if (existing) {
          if (lexicalScore !== null && (existing.lexical_score === null || lexicalScore > existing.lexical_score)) {
            existing.lexical_score = lexicalScore;
          }
          existing.lexical_strength = Math.max(existing.lexical_strength ?? 0, lexicalStrength);
          if (!existing.searchTextPreview && typeof metadata.search_text === "string") {
            existing.searchTextPreview = metadata.search_text;
          }
          if ((!existing.content || existing.content.length === 0) && typeof row.content === "string") {
            existing.content = row.content;
          }
          if (!existing.metadata.search_text && metadata.search_text) {
            existing.metadata = { ...existing.metadata, ...metadata };
          }
        } else {
          merged.set(entryId, {
            entry_id: entryId,
            distance: Number.POSITIVE_INFINITY,
            lexical_score: lexicalScore,
            lexical_strength: lexicalStrength,
            content: String(row.content || ""),
            searchTextPreview: typeof metadata.search_text === "string" ? metadata.search_text : "",
            metadata,
          });
        }
        }
      } catch (err) {
        if (!signal?.aborted && (err as any)?.name !== "AbortError") {
          console.warn("[embeddings] World-book FTS candidate fetch failed:", err);
        }
      }
    }
  }

  const rankedCandidates = Array.from(merged.values())
    .sort((a, b) => {
      if (a.distance !== b.distance) return a.distance - b.distance;
      if ((b.lexical_strength ?? 0) !== (a.lexical_strength ?? 0)) {
        return (b.lexical_strength ?? 0) - (a.lexical_strength ?? 0);
      }
      return a.entry_id.localeCompare(b.entry_id);
    });
  return options?.expandLimit === false
    ? rankedCandidates
    : rankedCandidates.slice(0, finalLimit);
}

async function recoverWorldBookScopedRowsFromStore(
  store: Awaited<ReturnType<typeof getActiveVectorStore>>,
  filter: VectorFilter,
  queryVector: number[],
  limit: number,
  queryText: string,
  signal?: AbortSignal,
): Promise<{ hits: VectorHit[]; scopedRowCount: number; truncated: boolean }> {
  const scopedRowCount = await store.countRows("embeddings_world_books", filter).catch(() => 0);
  if (scopedRowCount <= 0 || signal?.aborted) {
    return { hits: [], scopedRowCount, truncated: false };
  }

  const scanLimit = Math.min(
    WORLD_BOOK_ROW_SCAN_FALLBACK_LIMIT,
    Math.max(limit, scopedRowCount),
  );
  const storedRows = await store.getRowsByFilter(
    "embeddings_world_books",
    filter,
    scanLimit,
  ).catch(() => [] as VectorRow[]);

  const denseHits = collapseWorldBookHitsBySource(storedRows
    .filter((row) => row.vector.length === queryVector.length && row.vector.length > 0)
    .map((row) => ({
      id: row.id,
      source_id: row.source_id,
      content: row.content,
      metadata_json: row.metadata_json,
      similarity: cosineSimilarity(queryVector, row.vector),
      lexicalScore: null,
      vector: null,
    } satisfies VectorHit)), "similarity")
    .sort((a, b) => (b.similarity ?? Number.NEGATIVE_INFINITY) - (a.similarity ?? Number.NEGATIVE_INFINITY))
    .slice(0, limit);

  if (!queryText || !store.capabilities.nativeLexical || signal?.aborted) {
    return {
      hits: denseHits,
      scopedRowCount,
      truncated: scopedRowCount > scanLimit,
    };
  }

  const lexicalHits = await collectWorldBookHitsByUniqueSource(
    filter,
    limit,
    (searchFilter) => store.lexicalSearch({
      collection: "embeddings_world_books",
      queryText,
      filter: searchFilter,
      limit,
      withVector: false,
      signal,
    }),
    signal,
  ).catch(() => [] as VectorHit[]);

  return {
    hits: reciprocalRankFusion(
      denseHits,
      collapseWorldBookHitsBySource(lexicalHits, "lexicalScore"),
    ).slice(0, limit),
    scopedRowCount,
    truncated: scopedRowCount > scanLimit,
  };
}

/**
 * Search world book entries using a pre-computed vector, skipping the embedding step.
 */
export async function searchWorldBookEntriesWithVector(
  userId: string,
  worldBookId: string,
  vector: number[],
  limit = 8
): Promise<Array<{ entry_id: string; score: number; content: string }>> {
  const rows = await searchWorldBookEntriesHybridWithVector(userId, worldBookId, "", vector, limit, "vector_first");
  return rows.map((row) => ({
    entry_id: row.entry_id,
    score: row.distance,
    content: row.content,
  }));
}

/**
 * Invalidate all vectors for a user when their embedding model changes.
 * Clears in-memory cache, deletes LanceDB rows, and resets index state while
 * preserving semantic opt-in.
 */
export async function invalidateAllVectors(userId: string): Promise<void> {
  embeddingCache.clear();

  try {
    await Promise.all([
      deleteStoreRows("embeddings", eq("user_id", userId)),
      deleteStoreRows("embeddings_world_books", eq("user_id", userId)),
    ]);
  } catch (err) {
    console.warn("[embeddings] Failed to delete vector rows during invalidation:", err);
  }

  try {
    const db = getDb();
    db.run(
      `UPDATE world_book_entries
       SET vector_index_status = ${worldBookVectorDesiredStatusSql()},
           vector_indexed_at = NULL,
           vector_index_error = NULL
       WHERE world_book_id IN (SELECT id FROM world_books WHERE user_id = ?)`,
      [userId]
    );
  } catch (err) {
    console.warn("[embeddings] Failed to reset world book vector index state:", err);
  }

  await settingsSvc.putSettingAsync(userId, WORLD_BOOK_VECTOR_VERSION_KEY, WORLD_BOOK_VECTOR_VERSION);
  worldBookVectorVersionChecked.add(getWorldBookVectorVersionCacheKey(userId));

  resetLanceDbIndexState();
}

function resetLanceDbIndexState(): void {
  if (getResolvedVectorStoreConfig().provider !== "lancedb") return;
  for (const tableName of [EMBEDDINGS_TABLE, WORLD_BOOK_EMBEDDINGS_TABLE]) {
    const state = getTableState(tableName);
    state.vectorIndexReady = false;
    state.scalarIndexReady = false;
    state.ftsIndexReady = false;
    state.lastIndexRebuildAt = 0;
    state.unindexedRowEstimate = 0;
  }
  stopIndexHealthMonitor();
}

/**
 * Drop every LanceDB vector belonging to a user. Used by user-purge so the
 * embeddings tables don't keep rows pointing at a tombstoned user_id. Does not
 * touch SQLite or settings — caller is responsible for the surrounding wipe.
 */
export async function deleteUserVectors(userId: string): Promise<void> {
  embeddingCache.clear();
  worldBookVectorVersionChecked.delete(getWorldBookVectorVersionCacheKey(userId));

  try {
    await Promise.all([
      deleteStoreRows("embeddings", eq("user_id", userId)),
      deleteStoreRows("embeddings_world_books", eq("user_id", userId)),
    ]);
  } catch (err) {
    console.warn(`[embeddings] Failed to delete vector rows for user ${userId}:`, err);
  }
}

function markAllVectorStateStaleAfterReset(): void {
  embeddingCache.clear();
  worldBookVectorVersionChecked.clear();

  const db = getDb();
  try {
    db.transaction(() => {
      db.run(
        `UPDATE world_book_entries
         SET vector_index_status = ${worldBookVectorDesiredStatusSql()},
             vector_indexed_at = NULL,
             vector_index_error = NULL`
      );
      db.run("UPDATE chat_chunks SET vectorized_at = NULL, vector_model = NULL");
      db.run("UPDATE databank_chunks SET vectorized_at = NULL, vector_model = NULL");
      db.run("UPDATE memory_consolidations SET vectorized_at = NULL, vector_model = NULL");
      db.run("DELETE FROM query_vector_cache");
      db.run("DELETE FROM chat_memory_cache");
    })();
  } catch (err) {
    console.warn("[embeddings] Failed to mark vector state stale after reset:", err);
  }

  resetLanceDbIndexState();
}

/**
 * Force reset the entire vector store.
 * Nukes the on-disk LanceDB directory, resets all module state, clears caches,
 * and resets vector index state in SQLite. This is the nuclear option for
 * recovering from corruption (e.g. "vector not divisible by 8" errors).
 *
 * Delegates to the active vector store's `reset()`. Keeps the historical name +
 * `{ deleted, path }` return shape so existing callers don't change.
 */
export async function forceResetLanceDB(): Promise<{ deleted: boolean; path: string }> {
  const store = await getActiveVectorStore();
  const { deleted, location } = await store.reset();
  markAllVectorStateStaleAfterReset();
  const { queueStaleChatChunkVectorization } = await import("./vectorization-queue.service");
  await queueStaleChatChunkVectorization().catch((err) => {
    console.warn("[embeddings] Failed to queue stale chat chunks after vector reset:", err);
  });
  return { deleted, path: location };
}

// --- Chat Vectorization ---

export async function deleteChatChunkEmbeddings(
  userId: string,
  chatId: string,
  chunkIds?: string | string[],
): Promise<void> {
  const idList = chunkIds === undefined
    ? null
    : (Array.isArray(chunkIds) ? chunkIds : [chunkIds]);
  if (idList && idList.length === 0) return;

  await deleteStoreRows("embeddings", andFilter([
    ownerScope(userId, "chat_chunk", chatId),
    idList ? inSet("source_id", idList) : null,
  ]));
  await scheduleStoreOptimize("chat_chunk");
}

/**
 * Delete chat-chunk vectors whose source_id is no longer a live chunk.
 * Chunk rebuilds mint fresh chunk UUIDs and clear the chat's vectors up
 * front, but the vectorization queue writes asynchronously — a batch that
 * was mid-flight during a rebuild can land its vectors *after* that delete,
 * leaving orphans keyed to chunk UUIDs that no longer exist. Those orphans
 * carry the same content as the rebuilt chunks, so retrieval surfaces them
 * as duplicate memory-injection entries. This reconciles LanceDB against the
 * authoritative chat_chunks set and removes the strays.
 *
 * `validChunkIds` MUST be the current chat_chunks ids. An empty set is
 * treated as "unknown" and skipped so we never wipe a chat that is mid-
 * rebuild (between its DELETE and its re-insert).
 */
export async function reconcileChatChunkEmbeddings(
  userId: string,
  chatId: string,
  validChunkIds: Iterable<string>,
): Promise<number> {
  const valid = new Set(validChunkIds);
  if (valid.size === 0) return 0;

  const store = await getActiveVectorStore();
  const rows = await store.getRowsByFilter("embeddings", ownerScope(userId, "chat_chunk", chatId));

  const orphanIds = Array.from(
    new Set((rows as any[]).map((r) => String(r.source_id)).filter((id) => !valid.has(id))),
  );
  if (orphanIds.length === 0) return 0;

  await deleteChatChunkEmbeddings(userId, chatId, orphanIds);
  console.info(`[embeddings] Reconciled chat ${chatId.split("-")[0]}…: removed ${orphanIds.length} orphaned chunk vector(s)`);
  return orphanIds.length;
}

export async function syncChatChunkEmbedding(
  userId: string,
  chatId: string,
  chunkId: string,
  content: string,
  metadata?: Record<string, any>
): Promise<void> {
  const cfg = await getEmbeddingConfig(userId);
  if (!cfg.enabled || !cfg.vectorize_chat_messages) {
    await deleteChatChunkEmbeddings(userId, chatId, chunkId);
    return;
  }
  
  const text = content.trim();
  if (!text) {
    await deleteChatChunkEmbeddings(userId, chatId, chunkId);
    return;
  }

  const baseMetadata = {
    chunkId,
    messageIds: loadChatChunkMessageIds(chunkId),
    ...(metadata || {}),
  };
  const leaves = await embedChatChunkContentLeaves(userId, text);
  if (leaves.length === 0) return;
  const rows = buildChatChunkEmbeddingRows(
    userId,
    chatId,
    chunkId,
    text,
    leaves,
    baseMetadata,
  );
  await replaceChatChunkEmbeddingRows(userId, [{ chatId, chunkId }], rows);

  console.info(
    `[embeddings] Vectorized chat chunk ${chunkId} for chat ${chatId}${rows.length > 1 ? ` (${rows.length} split rows)` : ""}`,
  );

  await scheduleStoreOptimize("chat_chunk");
}

/**
 * Batch upsert multiple chunk vectors in a single mergeInsert call.
 * Avoids creating one Lance fragment per chunk (the main cause of slow queries
 * after accumulating tens of thousands of embeddings via individual upserts).
 */
export async function batchUpsertChunkVectors(
  userId: string,
  chunks: Array<{ chatId: string; chunkId: string; vector: number[]; content: string; metadata?: Record<string, any> }>,
): Promise<void> {
  if (chunks.length === 0) return;

  const now = Math.floor(Date.now() / 1000);
  const rows: EmbeddingRow[] = chunks.flatMap((c) => buildChatChunkEmbeddingRows(
    userId,
    c.chatId,
    c.chunkId,
    c.content,
    [{ content: c.content, vector: c.vector }],
    { chunkId: c.chunkId, ...(c.metadata || {}) },
    now,
  ));

  await replaceChatChunkEmbeddingRows(
    userId,
    chunks.map((chunk) => ({ chatId: chunk.chatId, chunkId: chunk.chunkId })),
    rows,
  );

  console.info(`[embeddings] Batch-vectorized ${rows.length} chat chunk(s)`);
  await scheduleStoreOptimize("chat_chunk");
}

async function getExistingChatChunks(userId: string, chatId: string): Promise<Record<string, string>> {
  const store = await getActiveVectorStore();
  const rows = await store.getRowsByFilter("embeddings", ownerScope(userId, "chat_chunk", chatId));
  const map: Record<string, string> = {};
  for (const r of rows) {
    const meta = parseChatChunkEmbeddingMetadata(r.metadata_json);
    map[r.source_id] = typeof meta.sourceContentHash === "string" && meta.sourceContentHash.length > 0
      ? meta.sourceContentHash
      : hashChatChunkContent(r.content);
  }
  return map;
}

export async function reindexChatMessages(
  userId: string,
  chatId: string,
  chunks: Array<{ chunkId: string; content: string; metadata?: Record<string, any> }>
): Promise<void> {
  const cfg = await getEmbeddingConfig(userId);
  if (!cfg.enabled || !cfg.vectorize_chat_messages) {
    // If disabled, just ensure it's wiped
    await deleteChatChunkEmbeddings(userId, chatId);
    return;
  }

  const validChunks = chunks.filter(c => c.content.trim().length > 0);
  
  // Smart Diffing: Query LanceDB for the chunks we already know about.
  const existingChunks = await getExistingChatChunks(userId, chatId);
  const chunksToUpsert: Array<{ chunkId: string; content: string; metadata?: Record<string, any> }> = [];
  const validChunkIds = new Set<string>();

  // 1. Find chunks that are entirely new OR have changed content.
  for (const chunk of validChunks) {
    validChunkIds.add(chunk.chunkId);
    const existingContentHash = existingChunks[chunk.chunkId];
    if (existingContentHash !== hashChatChunkContent(chunk.content.trim())) {
      chunksToUpsert.push(chunk);
    }
  }

  // 2. Find "orphaned" chunks.
  const chunksToDelete: string[] = [];
  for (const existingId of Object.keys(existingChunks)) {
    if (!validChunkIds.has(existingId)) {
      chunksToDelete.push(existingId);
    }
  }

  // Delete orphaned chunks in a single call (the helper accepts a string[]).
  if (chunksToDelete.length > 0) {
    await deleteChatChunkEmbeddings(userId, chatId, chunksToDelete);
  }

  const batchSize = Math.max(1, Math.min(cfg.batch_size, 200));
  await embedInBatches(
    userId,
    chunksToUpsert,
    batchSize,
    (c) => c.content.trim(),
    async (batch, _texts, vectors) => {
      const now = Math.floor(Date.now() / 1000);
      const rows: EmbeddingRow[] = batch.flatMap((c, idx) => buildChatChunkEmbeddingRows(
        userId,
        chatId,
        c.chunkId,
        c.content,
        [{ content: c.content, vector: vectors[idx] }],
        { chunkId: c.chunkId, ...(c.metadata || {}) },
        now,
      ));

      await replaceChatChunkEmbeddingRows(
        userId,
        batch.map((chunk) => ({ chatId, chunkId: chunk.chunkId })),
        rows,
      );
    },
    async (_failedBatch, err) => {
      console.warn("[embeddings] Batch chat embedding failed:", err);
    },
    { label: "chat memory" },
  );

  if (chunksToDelete.length > 0 || chunksToUpsert.length > 0) {
    console.info(`[embeddings] Synced chat memory for ${chatId.split('-')[0]}... (+${chunksToUpsert.length} updated, -${chunksToDelete.length} removed)`);
  }

  await scheduleStoreOptimize("chat_chunk");
}

export async function searchChatChunks(
  userId: string,
  chatId: string,
  vector: number[],
  excludeIds: Set<string>,
  requestedLimit = 8,
  queryText?: string,
  hybridWeightMode?: "keyword_first" | "balanced" | "vector_first",
  allowedChunkIds?: Set<string>,
  signal?: AbortSignal,
  options?: { skipVectorFetch?: boolean },
): Promise<Array<{ chunk_id: string; score: number | null; content: string; metadata: any }>> {
  if (signal?.aborted) return [];

  const skipVectorFetch = options?.skipVectorFetch === true;

  // Resolve excluded message IDs to chunk IDs so the store can filter at the
  // storage layer instead of us over-fetching and post-discarding. Massive
  // payload reduction when the exclusion set actually overlaps cached chunks.
  const excludedChunkIds = excludeIds.size > 0
    ? resolveExcludedChunkIds(chatId, excludeIds)
    : null;

  // sourceIdsIn / sourceIdsNotIn return null when the candidate set exceeds
  // MAX_SOURCE_FILTER_IDS; the query then searches the whole chat partition and
  // we client-side filter (preserving the historical filterWasScoped path).
  const allowedClause = allowedChunkIds && allowedChunkIds.size > 0
    ? sourceIdsIn(allowedChunkIds)
    : null;
  const excludedClause = excludedChunkIds && excludedChunkIds.size > 0
    ? sourceIdsNotIn(excludedChunkIds)
    : null;
  const filterWasScoped = allowedClause != null || excludedClause != null;

  const filter = andFilter([
    ownerScope(userId, "chat_chunk", chatId),
    allowedClause,
    excludedClause,
  ]);

  // When the source filter was dropped (candidate set > MAX_SOURCE_FILTER_IDS),
  // the query searches the entire chat partition and results are client-side
  // filtered. Increase candidateLimit to compensate for post-filter loss, but skip
  // refineFactor since re-scanning 5x results on a large unscoped partition is
  // the biggest cost.
  const candidateLimit = filterWasScoped
    ? Math.max(1, Math.min(requestedLimit + 50, 150))
    : Math.max(1, Math.min(requestedLimit * 4, 300));

  // The vector column is only needed for MMR diversity selection downstream.
  // When the caller opts out, we skip the column entirely — that's the bulk of
  // the per-row payload on high-dim embeddings (3072 floats × 4 bytes = 12 KB
  // each) and Float32Array marshaling through Lance/Arrow has been a tender spot
  // in Bun 1.3.12+.
  const withVector = !skipVectorFetch;

  // Refine with full vectors after PQ approximate search for better accuracy.
  // Skip refineFactor for unscoped queries — prohibitive on large partitions.
  const refine = filterWasScoped;

  // Providers may expose native dense+sparse fusion (Milvus BM25). LanceDB keeps
  // the existing app-side split vector/FTS legs and RRF fusion.
  const useHybrid = !!queryText?.trim() && hybridWeightMode !== "vector_first";

  const store = await getActiveVectorStore();
  const nativeHybridSearch = store.hybridSearch?.bind(store);

  let hits: VectorHit[];
  if (useHybrid && store.capabilities.nativeLexical && nativeHybridSearch) {
    hits = await nativeHybridSearch({
      collection: "embeddings",
      queryText: queryText!.trim(),
      vector,
      filter,
      limit: candidateLimit,
      withVector,
      refine,
      signal,
    });
  } else if (useHybrid && store.capabilities.nativeLexical) {
    const searchOpts: SearchOptions = {
      collection: "embeddings",
      vector,
      filter,
      limit: candidateLimit,
      withVector,
      refine,
      signal,
    };
    const lexicalOpts: LexicalSearchOptions = {
      collection: "embeddings",
      queryText: queryText!.trim(),
      filter,
      limit: candidateLimit,
      withVector,
      signal,
    };
    const [vectorHits, lexicalHits] = await Promise.all([
      store.vectorSearch(searchOpts),
      store.lexicalSearch(lexicalOpts),
    ]);
    if (signal?.aborted) return [];
    hits = reciprocalRankFusion(vectorHits, lexicalHits);
  } else {
    hits = await store.vectorSearch({
      collection: "embeddings",
      vector,
      filter,
      limit: candidateLimit,
      withVector,
      refine,
      signal,
    });
  }
  hits = collapseVectorHitsBySourceId(hits);

  if (signal?.aborted) return [];

  // Parse metadata and collect chunks needing a message-id lookup.
  const parsed: Array<{ chunkId: string; meta: any; hit: VectorHit }> = [];
  const needMessageIdLookup: string[] = [];

  for (const hit of hits) {
    const chunkId = String(hit.source_id);
    let meta: any = {};
    try {
      meta = JSON.parse(hit.metadata_json || "{}");
    } catch {
      // Treat as empty metadata
    }

    parsed.push({ chunkId, meta, hit });
    if (!meta.messageIds || !Array.isArray(meta.messageIds)) {
      needMessageIdLookup.push(chunkId);
    }
  }

  // Batch-load message_ids for chunks missing them in metadata (replaces N+1 individual queries)
  const messageIdsByChunk = new Map<string, string[]>();
  if (needMessageIdLookup.length > 0) {
    const db = getDb();
    for (let i = 0; i < needMessageIdLookup.length; i += 500) {
      const batch = needMessageIdLookup.slice(i, i + 500);
      const placeholders = batch.map(() => "?").join(",");
      try {
        const chunkRows = db.query(`SELECT id, message_ids FROM chat_chunks WHERE id IN (${placeholders})`).all(...batch) as any[];
        for (const cr of chunkRows) {
          if (cr.message_ids) {
            try { messageIdsByChunk.set(cr.id, JSON.parse(cr.message_ids)); } catch { /* non-fatal */ }
          }
        }
      } catch { /* non-fatal */ }
    }
  }

  // Exclude and build candidate VectorHits (clip oversized content + carry
  // normalized similarity through to MMR).
  const candidates: VectorHit[] = [];
  for (const { chunkId, meta, hit } of parsed) {
    const chunkMessageIds: string[] = (meta.messageIds && Array.isArray(meta.messageIds))
      ? meta.messageIds
      : (messageIdsByChunk.get(chunkId) ?? []);

    const shouldExclude = chunkMessageIds.length > 0 && chunkMessageIds.some((id: string) => excludeIds.has(id));
    if (shouldExclude) continue;

    candidates.push({
      ...hit,
      content: clipOversizedChunkContent(hit.content, chunkId),
    });
  }

  if (candidates.length === 0) return [];

  // Apply MMR diversity selection on the canonical VectorHit list.
  const selected = mmrSelect(candidates, vector, requestedLimit, 0.7);

  // Adapt back to the historical distance-shaped contract: lexical-only hits
  // (similarity == null) keep score: null, otherwise distance = 1 - similarity.
  return selected.map((hit) => {
    let meta: any = {};
    try { meta = JSON.parse(hit.metadata_json || "{}"); } catch { /* empty */ }
    return {
      chunk_id: String(hit.source_id),
      score: hit.similarity == null ? null : distanceFromSimilarity(hit.similarity),
      content: hit.content,
      metadata: meta,
    };
  });
}

/** Resolve a set of excluded message IDs into the chunks that hold them.
 *  Returns null when nothing maps (so the caller can skip building a filter). */
function resolveExcludedChunkIds(chatId: string, excludedMessageIds: Set<string>): Set<string> | null {
  if (excludedMessageIds.size === 0) return null;
  const rows = getDb()
    .query("SELECT id, message_ids FROM chat_chunks WHERE chat_id = ?")
    .all(chatId) as Array<{ id: string; message_ids: string | null }>;
  const chunkIds = new Set<string>();
  for (const row of rows) {
    if (!row.message_ids) continue;
    let parsed: string[];
    try { parsed = JSON.parse(row.message_ids); } catch { continue; }
    for (const mid of parsed) {
      if (excludedMessageIds.has(mid)) {
        chunkIds.add(row.id);
        break;
      }
    }
  }
  return chunkIds.size > 0 ? chunkIds : null;
}

/**
 * Sanity ceiling for a single chunk's content after retrieval. A well-formed
 * chunk respects `chunkMaxTokens` (default 1600 ≈ 6.4 KB); anything over the
 * cap indicates a single oversized message overflowed the chunk and is
 * sitting in the candidate list with a payload large enough to stress
 * downstream string handling. Truncates with a marker so the prompt builder
 * gets a usable fragment instead of nothing.
 */
const MAX_CHUNK_CONTENT_CHARS = 65536;
function clipOversizedChunkContent(content: string, chunkId: string): string {
  if (content.length <= MAX_CHUNK_CONTENT_CHARS) return content;
  console.warn(
    `[embeddings] Clipping oversized chunk content (chat_chunks.id=${chunkId}, ${content.length} chars). `
      + `Consider lowering chunkMaxTokens or splitting the underlying message.`,
  );
  return `${content.slice(0, MAX_CHUNK_CONTENT_CHARS)}\n…[content clipped]`;
}

/**
 * Upsert a single chunk vector into LanceDB.
 * Used by the vectorization queue for incremental updates.
 */
export async function upsertChunkVector(
  userId: string,
  chatId: string,
  chunkId: string,
  vector: number[],
  content: string
): Promise<void> {
  const rows = buildChatChunkEmbeddingRows(
    userId,
    chatId,
    chunkId,
    content,
    [{ content, vector }],
    { chunkId, messageIds: loadChatChunkMessageIds(chunkId) },
  );
  await replaceChatChunkEmbeddingRows(userId, [{ chatId, chunkId }], rows);

  await scheduleStoreOptimize("chat_chunk");
}

/**
 * Delete a specific chunk's vector from LanceDB.
 */
export async function deleteChunkVector(userId: string, chunkId: string): Promise<void> {
  await deleteStoreRows("embeddings", andFilter([
    eq("user_id", userId),
    eq("source_type", "chat_chunk"),
    eq("source_id", chunkId),
  ]));
  await scheduleStoreOptimize("chat_chunk");
}

// ─── Vault Chunk Vector Operations ─────────────────────────────
// Vaults are self-contained salience sources. Their embedding rows live in
// the same LanceDB table with source_type='vault_chunk' and owner_id=vaultId.
// Copy-from-chat reuses existing chat_chunk vectors (no re-embedding cost),
// while rebuild-from-content handles recovery after forceResetLanceDB wipes
// the table out from under us.

/**
 * Copy chat_chunk LanceDB rows into vault_chunk rows for a new vault.
 * Reuses existing vectors — no re-embedding. `chunkIdMap` maps the source
 * chat_chunk id → the newly-minted cortex_vault_chunks row id.
 */
export async function copyChunksToVault(
  userId: string,
  sourceChatId: string,
  vaultId: string,
  chunkIdMap: Map<string, string>,
): Promise<{ copied: number }> {
  if (chunkIdMap.size === 0) return { copied: 0 };

  const sourceIds = [...chunkIdMap.keys()];
  const now = Math.floor(Date.now() / 1000);
  let copied = 0;
  const store = await getActiveVectorStore();

  // Read source rows in batches to avoid blowing up the filter string.
  for (let i = 0; i < sourceIds.length; i += 200) {
    const batch = sourceIds.slice(i, i + 200);
    const rows = await store.getRowsByFilter("embeddings", andFilter([
      ownerScope(userId, "chat_chunk", sourceChatId),
      inSet("source_id", batch),
    ]));

    const outRows: EmbeddingRow[] = [];
    for (const row of rows as any[]) {
      const sourceId = String(row.source_id);
      const vaultChunkId = chunkIdMap.get(sourceId);
      if (!vaultChunkId) continue;
      const vector = row.vector;
      if (!vector || vector.length === 0) continue;

      let meta: any = {};
      const rawMeta = row.metadata_json;
      try {
        if (typeof rawMeta === "string") meta = JSON.parse(rawMeta);
        else if (rawMeta && typeof rawMeta === "object") meta = rawMeta;
      } catch { /* ignore — use empty metadata */ }

      outRows.push({
        id: rowId(userId, "vault_chunk", vaultChunkId, Number(row.chunk_index ?? 0)),
        user_id: userId,
        source_type: "vault_chunk",
        source_id: vaultChunkId,
        owner_id: vaultId,
        chunk_index: Number(row.chunk_index ?? 0),
        content: String(row.content || ""),
        vector,
        metadata_json: JSON.stringify({ ...meta, sourceChatId, sourceChunkId: sourceId, vaultId }),
        updated_at: now,
      });
    }

    if (outRows.length === 0) continue;

    await upsertStoreRows("embeddings", outRows);
    copied += outRows.length;
  }

  if (copied > 0) await scheduleStoreOptimize();
  return { copied };
}

/**
 * Re-embed vault chunks from their stored content. Used when LanceDB was
 * reset (e.g. embedding config change) but the cortex_vault_chunks SQLite
 * rows survived. Caller passes (vaultChunkId, content) pairs.
 */
export async function rebuildVaultEmbeddings(
  userId: string,
  vaultId: string,
  chunks: Array<{ vaultChunkId: string; content: string }>,
): Promise<{ embedded: number }> {
  if (chunks.length === 0) return { embedded: 0 };

  const cfg = await getEmbeddingConfig(userId);
  if (!cfg.enabled) return { embedded: 0 };

  const valid = chunks.filter((c) => c.content.trim().length > 0);
  if (valid.length === 0) return { embedded: 0 };

  const batchSize = Math.max(1, Math.min(cfg.batch_size, 200));
  const embeddedChunkIds = new Set<string>();

  await embedInBatches(
    userId,
    valid,
    batchSize,
    (c) => c.content.trim(),
    async (batch, _texts, vectors) => {
      const now = Math.floor(Date.now() / 1000);
      const rows: EmbeddingRow[] = batch.flatMap((c, idx) => buildVaultChunkEmbeddingRows(
        userId,
        vaultId,
        c.vaultChunkId,
        c.content,
        [{ content: c.content, vector: vectors[idx] }],
        { vaultId, rebuiltAt: now, vaultChunkId: c.vaultChunkId },
        now,
      ));

      await replaceVaultChunkEmbeddingRows(
        userId,
        vaultId,
        batch.map((chunk) => chunk.vaultChunkId),
        rows,
      );
      for (const chunk of batch) embeddedChunkIds.add(chunk.vaultChunkId);
    },
    async (_failedBatch, err) => {
      console.warn("[embeddings] Batch vault rebuild failed:", err);
    },
    { label: "vault rebuild" },
  );

  if (embeddedChunkIds.size > 0) await scheduleStoreOptimize();
  return { embedded: embeddedChunkIds.size };
}

/**
 * Search vault chunks in LanceDB scoped to a single vault. Mirrors
 * searchChatChunks but filters on source_type='vault_chunk' AND owner_id.
 */
export async function searchVaultChunks(
  userId: string,
  vaultId: string,
  vector: number[],
  limit = 8,
  allowedChunkIds?: Set<string>,
  signal?: AbortSignal,
): Promise<Array<{ chunk_id: string; score: number; content: string; metadata: any }>> {
  if (signal?.aborted) return [];

  const allowedClause = allowedChunkIds && allowedChunkIds.size > 0
    ? sourceIdsIn(allowedChunkIds)
    : null;
  const filter = andFilter([ownerScope(userId, "vault_chunk", vaultId), allowedClause]);

  const store = await getActiveVectorStore();
  const hits = await store.vectorSearch({
    collection: "embeddings",
    vector,
    filter,
    limit: Math.max(1, Math.min(limit * 3, 200)),
    withVector: false,
    refine: true,
    signal,
  });

  if (signal?.aborted) return [];
  const collapsed = collapseVectorHitsBySourceId(hits);

  return collapsed.map((hit) => {
    let meta: any = {};
    try { meta = JSON.parse(hit.metadata_json || "{}"); } catch { /* use empty */ }
    return {
      chunk_id: String(hit.source_id),
      // Historical contract: cosine distance (lower = better); 0 when absent.
      score: hit.similarity == null ? 0 : distanceFromSimilarity(hit.similarity),
      content: hit.content,
      metadata: meta,
    };
  });
}

/**
 * Delete all LanceDB rows belonging to a vault. Called during vault deletion
 * and before a reindex replaces the snapshot.
 */
export async function deleteVaultChunks(userId: string, vaultId: string): Promise<void> {
  await deleteStoreRows("embeddings", ownerScope(userId, "vault_chunk", vaultId));
  await scheduleStoreOptimize();
}

// ─── Databank Vector Operations ─────────────────────────────────

/**
 * Batch upsert databank chunk vectors into LanceDB.
 * Uses source_type "databank" and owner_id = databankId for scope filtering.
 */
export async function batchUpsertDatabankVectors(
  userId: string,
  chunks: Array<{ chatId: string; chunkId: string; vector: number[]; content: string; metadata?: Record<string, any> }>,
): Promise<void> {
  if (chunks.length === 0) return;

  const now = Math.floor(Date.now() / 1000);
  const rows: EmbeddingRow[] = chunks.map((c) => ({
    id: rowId(userId, "databank", c.chunkId, 0),
    user_id: userId,
    source_type: "databank",
    source_id: c.chunkId,
    owner_id: c.chatId, // owner_id = databankId for databank chunks
    chunk_index: 0,
    content: c.content.trim(),
    vector: c.vector,
    metadata_json: JSON.stringify(c.metadata || {}),
    updated_at: now,
  }));

  await upsertStoreRows("embeddings", rows);

  console.info(`[embeddings] Batch-vectorized ${rows.length} databank chunk(s)`);
  await scheduleStoreOptimize();
}

/**
 * Delete all databank embeddings for a specific bank from LanceDB.
 * Uses owner_id = databankId for efficient filtering.
 * For per-document deletion, use deleteDatabankChunksByIds() instead.
 */
export async function deleteDatabankEmbeddings(
  userId: string,
  databankId: string,
): Promise<void> {
  await deleteStoreRows("embeddings", ownerScope(userId, "databank", databankId));
  await scheduleStoreOptimize();
}

/**
 * Delete specific databank chunk vectors by their chunk IDs.
 * More precise than filtering by owner_id — avoids deleting unrelated documents.
 */
export async function deleteDatabankChunksByIds(userId: string, chunkIds: string[]): Promise<void> {
  if (chunkIds.length === 0) return;
  const store = await getActiveVectorStore();
  const ids = chunkIds.map((id) => rowId(userId, "databank", id, 0));
  for (let i = 0; i < ids.length; i += 500) {
    await store.deleteByIds("embeddings", ids.slice(i, i + 500));
  }
  await scheduleStoreOptimize();
}

/**
 * Re-point existing databank chunk vectors to a different owner (target databank).
 *
 * Used when fusing databanks: chunk IDs and vectors stay the same, only the
 * owner_id (and metadata.databankId) changes so retrieval filtered by the new
 * owner picks them up. mergeInsert by id preserves the existing vector — we
 * fetch the row first to keep the embedding without re-vectorizing.
 */
export async function moveDatabankChunkVectorsToOwner(
  userId: string,
  chunkIds: string[],
  newOwnerId: string,
): Promise<void> {
  if (chunkIds.length === 0) return;

  const store = await getActiveVectorStore();
  const BATCH = 500;
  for (let i = 0; i < chunkIds.length; i += BATCH) {
    const batch = chunkIds.slice(i, i + BATCH);
    const ids = batch.map((id) => rowId(userId, "databank", id, 0));
    const existing = await store.getRowsByFilter("embeddings", idsIn(ids));
    if (existing.length === 0) continue;

    const now = Math.floor(Date.now() / 1000);
    const updated: EmbeddingRow[] = existing.map((row) => {
        let meta: Record<string, unknown> = {};
        try {
          const raw = typeof row.metadata_json === "string" ? row.metadata_json : JSON.stringify(row.metadata_json ?? {});
          meta = JSON.parse(raw || "{}");
        } catch {
          meta = {};
        }
        meta.databankId = newOwnerId;

        return {
          id: String(row.id),
          user_id: String(row.user_id),
          source_type: String(row.source_type),
          source_id: String(row.source_id),
          owner_id: newOwnerId,
          chunk_index: Number(row.chunk_index ?? 0),
          content: String(row.content || ""),
          vector: row.vector,
          metadata_json: JSON.stringify(meta),
          updated_at: now,
        };
      }).filter((r) => r.vector.length > 0);

    if (updated.length === 0) continue;
    await store.upsert("embeddings", updated);
  }
  await scheduleStoreOptimize();
}

/**
 * Search databank chunks in LanceDB by vector similarity.
 * Filters by source_type="databank" and owner_id IN (databankIds).
 */
export async function searchDatabankChunks(
  userId: string,
  databankIds: string[],
  vector: number[],
  requestedLimit = 4,
  queryText?: string,
  signal?: AbortSignal,
): Promise<Array<{ chunk_id: string; score: number | null; content: string; metadata: any }>> {
  if (databankIds.length === 0) return [];
  if (signal?.aborted) return [];

  const filter = ownersScope(userId, "databank", databankIds);
  const candidateLimit = Math.max(1, Math.min(requestedLimit + 20, 100));

  const store = await getActiveVectorStore();
  const nativeHybridSearch = store.hybridSearch?.bind(store);

  let hits: VectorHit[];
  if (queryText?.trim() && store.capabilities.nativeLexical && nativeHybridSearch) {
    hits = await nativeHybridSearch({
      collection: "embeddings",
      queryText: queryText.trim(),
      vector,
      filter,
      limit: candidateLimit,
      withVector: false,
      refine: true,
      signal,
    });
  } else if (queryText?.trim() && store.capabilities.nativeLexical) {
    // Existing LanceDB path: split vector/FTS legs and fuse with RRF in app code.
    const [vectorHits, lexicalHits] = await Promise.all([
      store.vectorSearch({
        collection: "embeddings",
        vector,
        filter,
        limit: candidateLimit,
        withVector: false,
        refine: true,
        signal,
      }),
      store.lexicalSearch({
        collection: "embeddings",
        queryText: queryText.trim(),
        filter,
        limit: candidateLimit,
        withVector: false,
        signal,
      }),
    ]);
    if (signal?.aborted) return [];
    hits = reciprocalRankFusion(vectorHits, lexicalHits);
  } else {
    hits = await store.vectorSearch({
      collection: "embeddings",
      vector,
      filter,
      limit: candidateLimit,
      withVector: false,
      refine: true,
      signal,
    });
  }

  if (signal?.aborted) return [];

  return mapDatabankSearchHits(hits, requestedLimit);
}

export function mapDatabankSearchHits(
  hits: VectorHit[],
  requestedLimit: number,
): Array<{ chunk_id: string; score: number | null; content: string; metadata: any }> {
  // Databanks are presented to users as documents, but the vector store ranks
  // chunks. A broad query can therefore put several chunks from one document
  // ahead of the first chunk from every other relevant document. Keep the
  // provider's ranked order for each document's best hit, while using the
  // available slots to cover as many documents as possible before admitting
  // second and subsequent chunks from one document.
  //
  // Metadata written by vectorization always contains documentId. Treat a
  // legacy/malformed row without it as unique to its source instead of
  // collapsing every such row into a single synthetic document.
  const selected: VectorHit[] = [];
  const overflow: VectorHit[] = [];
  const selectedDocumentIds = new Set<string>();

  for (const hit of hits) {
    let documentId: string | null = null;
    try {
      const metadata = JSON.parse(hit.metadata_json || "{}");
      if (typeof metadata?.documentId === "string" && metadata.documentId) {
        documentId = metadata.documentId;
      }
    } catch {
      // A malformed legacy metadata value still gets a deterministic slot.
    }

    const documentKey = documentId ?? `source:${String(hit.source_id)}`;
    if (!selectedDocumentIds.has(documentKey)) {
      selectedDocumentIds.add(documentKey);
      selected.push(hit);
    } else {
      overflow.push(hit);
    }
  }

  const diversifiedHits = [...selected, ...overflow].slice(0, requestedLimit);
  const results: Array<{ chunk_id: string; score: number | null; content: string; metadata: any }> = [];

  for (const hit of diversifiedHits) {
    let meta: any = {};
    try { meta = JSON.parse(hit.metadata_json || "{}"); } catch { /* empty */ }

    // Preserve the provider/fusion order. Re-sorting by vector similarity here
    // discards RRF/native-hybrid ranking and makes lexical-only hits dominate.
    // A lexical-only hit has no meaningful cosine score, so expose null rather
    // than presenting it as a perfect 1.000 match.
    const score = hit.similarity == null ? null : Math.max(0, hit.similarity);

    results.push({
      chunk_id: String(hit.source_id),
      score,
      content: hit.content,
      metadata: meta,
    });
  }

  return results;
}

/**
 * Endpoint the active embedding chain will contact first. Used by the
 * inference scheduler to pick the resource for work that is dispatched to a
 * worker or subprocess, where the request itself is not visible to the host.
 */
export function resolvePrimaryEmbeddingEndpoint(userId: string): string | null {
  try {
    const ctx = resolveEmbeddingUserContext(userId);
    const cfg = readRawEmbeddingConfig(ctx.userId);
    const chain = selectFallbackChain(cfg);
    const profile = chain[0];
    const endpoint = profile ? profile.api_url || cfg.api_url : cfg.api_url;
    return endpoint || null;
  } catch {
    return null;
  }
}
