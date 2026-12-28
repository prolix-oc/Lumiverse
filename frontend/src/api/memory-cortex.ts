import { uuidv4 } from "../lib/uuid";
import { get, put, post, del, patch } from "./client";
import {
  createProviderRegistryProjection,
  FRONTEND_PROVIDER_SCOPE,
  type ProviderRegistryChangedPayload,
  type ProviderRegistryEntry,
} from "@/ws/provider-registry-projection";

// ─── Types ─────────────────────────────────────────────────────

export const CORTEX_REQUEST_EVENT = "lumiverse:cortex-request";
export interface CortexActivityRequest {
  id: string; batch: number | null; chunks: number; purpose: string; model?: string;
  phase: "queued" | "waiting" | "thinking" | "responding";
  queuedAt: number; sentAt?: number; firstContentAt?: number; updatedAt: number;
}
export interface CortexActivityRun {
  id: string; chatId: string; kind: "rebuild" | "warmup" | "ingestion";
  status: "processing" | "complete" | "error" | "cancelled"; phase: string;
  requestedAt: number; startedAt?: number; updatedAt: number;
  clientRequestedAt?: number; clientRequestId?: string;
  completedChunks: number; totalChunks: number; completedBatches: number; failedBatches: number; totalBatches: number;
  activeBatches: Array<{ batch: number; chunks: number; phase: string }>;
  requests: CortexActivityRequest[];
}
export interface CortexActivitySnapshot { chatId: string; revision: number; runs: CortexActivityRun[] }

async function announceCortexRequest<T>(chatId: string,
  send: (timing: { requestId: string; initiatedAt: number }) => Promise<T>,
  accepted: (result: T) => { status: string; activity?: CortexActivitySnapshot },
): Promise<T> {
  const id = uuidv4();
  const requestedAt = Date.now();
  const notify = (status: string, activity?: CortexActivitySnapshot) => {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CORTEX_REQUEST_EVENT, {
      detail: { chatId, id, requestedAt, status, activity },
    }));
  };
  notify("requested");
  try {
    const result = await send({ requestId: id, initiatedAt: requestedAt });
    const state = accepted(result);
    notify(state.status, state.activity);
    return result;
  } catch (error) { notify("error"); throw error; }
}

function requestCortexRebuild(chatId: string) {
  return announceCortexRequest(chatId,
    (timing) => post<{ status: string; reason?: string; chatId: string; activity?: CortexActivitySnapshot }>(`${BASE}/chats/${chatId}/rebuild`, timing),
    (result) => result);
}

function requestCortexWarmup(chatId: string, options?: { force?: boolean }): Promise<CortexWarmupResponse> {
  if (!options?.force) return post<CortexWarmupResponse>(`${BASE}/chats/${chatId}/warm`, {});
  return announceCortexRequest(chatId,
    (timing) => post<CortexWarmupResponse>(`${BASE}/chats/${chatId}/warm`, { force: true, ...timing }),
    (result) => ({ status: result.cortex.status, activity: result.activity }));
}

export interface CortexModelEndpoint {
  connectionProfileId: string | null;
  model: string | null;
}

export interface CortexModelFallbackPair {
  primary: CortexModelEndpoint;
  secondary: CortexModelEndpoint | null;
  fallbacks?: CortexModelEndpoint[];
}

export interface CortexConfig {
  enabled: boolean;
  autoWarmup: boolean;
  startupMessageLag: number;
  recentMessageLag: number;
  presetMode: "simple" | "standard" | "advanced" | null;
  entityTracking: boolean;
  entityExtractionMode: "heuristic" | "sidecar" | "off";
  thoughtMarkers: {
    prefix: string;
    suffix: string;
  };
  salienceScoring: boolean;
  salienceScoringMode: "heuristic" | "sidecar";
  queryGeneration: CortexModelFallbackPair;
  memorySummarization: CortexModelFallbackPair;
  sidecar: {
    connectionProfileId: string | null;
    model: string | null;
    temperature: number;
    topP: number;
    maxTokens: number;
    chunkBatchSize: number;
    rebuildConcurrency: number;
    requestsPerMinute: number;
  };
  formatterMode: "shadow" | "attributed" | "clinical" | "minimal";
  useChatMemoryFormatting: boolean;
  replaceConsolidatedMessagesInContext: boolean;
  replaceArcSummariesInContext: boolean;
  contextTokenBudget: number;
  retrievalTimeoutMs: number;
  sidecarTimeoutMs: number;
  sidecarReliability: {
    fallback: "heuristic" | "skip";
    arbitratesHeuristics: boolean;
    gradesExistingRecords: boolean;
  };
  arbitration?: {
    backend: "decision";
    connectionProfileId: string | null;
    model: string | null;
    timeoutMs: number;
    maxInputTokens?: number;
    requestsPerMinute: number;
    minConfidence: number;
  };
  consolidation: {
    enabled: boolean;
    chunkThreshold: number;
    chunksPerConsolidation: number;
    arcThreshold: number;
    useSidecar: boolean;
    maxTokensPerSummary: number;
  };
  retrieval: {
    useFusedScoring: boolean;
    emotionalResonance: boolean;
    diversitySelection: boolean;
    entityContextInjection: boolean;
    relationshipInjection: boolean;
    arcInjection: boolean;
    maxEntitySnapshots: number;
    maxRelationships: number;
  };
  decay: {
    halfLifeTurns: number;
    reinforcementWeight: number;
    coreMemoryThreshold: number;
    coreMemoryFlags: string[];
  };
  entityPruning: {
    enabled: boolean;
    staleAfterMessages: number;
    minConfidence: number;
  };
  entityWhitelist: string[];
  nonProseScaffoldTags: string[];
  entityExtractionFilters: Record<
    "character" | "location" | "item" | "faction" | "concept" | "event",
    {
      protectedTerms: string[];
      rejectedTerms: string[];
      cleanupPatterns: string[];
    }
  >;
}

export interface CortexChatSettings {
  /** Effective state after applying global config and this chat's override. */
  enabled: boolean;
  globalEnabled: boolean;
  disabledByChat: boolean;
}

export interface SalienceBreakdown {
  mentionComponent: number;
  arcComponent: number;
  graphComponent: number;
  frequencyFloor: number;
  total: number;
}

export interface CortexEntity {
  id: string;
  chatId: string;
  name: string;
  entityType: string;
  aliases: string[];
  description: string;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  mentionCount: number;
  salienceAvg: number;
  status: string;
  facts: string[];
  emotionalValence: Record<string, number>;
  // Heuristics engine fields
  factExtractionStatus: "never" | "attempted_empty" | "ok";
  factExtractionLastAttempt: number | null;
  salienceBreakdown: SalienceBreakdown;
  lastMentionTimestamp: number | null;
  recentMentionCount: number;
  confidence: "confirmed" | "provisional";
  userEditedAt: number | null;
  saliencePeak: number;
  // Enriched by route: excerpt from the most recent mention (display only)
  latestExcerpt?: string | null;
  /** Source chat messages for the latest excerpt, with archived-ID fallback. */
  latestMessageReferences?: CortexChunkMessageReference[];
}

export interface CortexRelation {
  id: string;
  chatId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  relationLabel: string | null;
  strength: number;
  sentiment: number;
  evidenceChunkIds: string[];
  firstEstablishedAt: number | null;
  lastReinforcedAt: number | null;
  status: string;
  // Heuristics engine fields
  contradictionFlag: "none" | "temporal" | "complex" | "suspect";
  contradictionPeerId: string | null;
  sentimentRange: [number, number] | null;
  supersededBy: string | null;
  edgeSalience: number;
  decayRate: number;
  labelAliases: string[];
  mergedInto: string | null;
  userEditedAt: number | null;
  // Enriched by route
  sourceName?: string;
  targetName?: string;
}

export interface CortexChunkMessageReference {
  /** Persistent ID retained as a fallback for archived source messages. */
  messageId: string;
  /** The source chat's displayed message number, if the message still exists. */
  messageNumber: number | null;
}

export interface CortexChunk {
  id: string;
  chat_id: string;
  content: string;
  token_count: number;
  message_count: number;
  retrieval_count: number;
  last_retrieved_at: number | null;
  vectorized_at: number | null;
  salience_score: number | null;
  emotional_tags: string | null;
  entity_ids: string | null;
  created_at: number;
  updated_at: number;
  messageReferences: CortexChunkMessageReference[];
}

export interface CortexConsolidation {
  id: string;
  tier: number;
  title: string | null;
  summary: string;
  messageRangeStart: number | null;
  messageRangeEnd: number | null;
  entityIds: string[];
  salienceAvg: number | null;
  emotionalTags: string[];
  messageReferences: CortexChunkMessageReference[];
}

export type CortexRelationType =
  | "ally" | "enemy" | "lover" | "parent" | "child" | "sibling"
  | "mentor" | "rival" | "owns" | "member_of" | "located_in"
  | "fears" | "serves" | "custom";

export type CortexRelationStatus = "active" | "broken" | "dormant" | "former";

export interface CreateRelationInput {
  sourceEntityId: string;
  targetEntityId: string;
  relationType: CortexRelationType;
  relationLabel?: string | null;
  strength?: number;
  sentiment?: number;
  status?: CortexRelationStatus;
}

export interface UpdateRelationInput {
  relationType?: CortexRelationType;
  relationLabel?: string | null;
  strength?: number;
  sentiment?: number;
  status?: CortexRelationStatus;
}

export interface CortexUsageStats {
  chunkCount: number;
  vectorizedChunkCount: number;
  entityCount: number;
  activeEntityCount: number;
  consolidationCount: number;
  salienceRecordCount: number;
  mentionCount: number;
  relationCount: number;
  estimatedEmbeddingCalls: number;
  ingestionTelemetry: CortexIngestionTelemetry;
}

export interface CortexIngestionTimings {
  mode: "heuristic" | "sidecar" | "mixed";
  fontMs: number;
  heuristicMs: number;
  heuristicSalienceMs: number;
  heuristicEntityMs: number;
  heuristicRelationshipMs: number;
  heuristicAliasMs: number;
  sidecarMs: number;
  graphMs: number;
  dbMs: number;
  totalMs: number;
  completedAt: number;
  chunkId: string;
}

export interface CortexIngestionTelemetry {
  samples: number;
  last: CortexIngestionTimings | null;
  averages: {
    fontMs: number;
    heuristicMs: number;
    sidecarMs: number;
    graphMs: number;
    dbMs: number;
    totalMs: number;
  };
}

export interface CortexIngestionStatus {
  chatId: string;
  status: "idle" | "processing" | "complete" | "error";
  phase: "queued" | "font" | "heuristics" | "sidecar" | "persisting" | "complete" | "error";
  chunkId: string | null;
  startedAt: number | null;
  updatedAt: number;
  pendingJobs: number;
  error?: string;
  sidecarState?: "ok" | "unavailable" | "timeout" | "aborted" | null;
  /** Historical diagnostic only; it does not mean ingestion is still active. */
  lastError?: {
    message: string;
    sidecarState: "ok" | "unavailable" | "timeout" | "aborted" | null;
    occurredAt: number;
    chunkId: string | null;
  } | null;
  timings?: CortexIngestionTimings | null;
}

export interface CortexHealthCheck {
  key: string;
  label: string;
  status: "pass" | "warn" | "fail" | "info";
  message: string;
}

export interface CortexProbeStatus {
  attempted: boolean;
  success: boolean | null;
  message: string;
  durationMs?: number | null;
  timedOut?: boolean;
  error?: string | null;
}

export interface CortexSidecarEndpointHealth {
  connectionProfileId: string | null;
  connectionName: string | null;
  provider: string | null;
  model: string | null;
  hasApiKey: boolean;
  ready: boolean;
  unavailableReason?: string;
}

export interface CortexWarmupResponse {
  activity?: CortexActivitySnapshot;
  status: "started" | "complete" | "skipped";
  reason: string;
  chatId: string;
  chatMemory: {
    status: "started" | "complete" | "skipped";
    reason: string;
  };
  cortex: {
    status: "started" | "complete" | "skipped";
    reason: string;
  };
}

export interface CortexHealthReport {
  generatedAt: string;
  healthy: boolean;
  summary: {
    failures: number;
    warnings: number;
    passes: number;
    info: number;
  };
  config: {
    enabled: boolean;
    presetMode: "simple" | "standard" | "advanced" | null;
    formatterMode: "shadow" | "attributed" | "clinical" | "minimal";
    entityExtractionMode: "heuristic" | "sidecar" | "off";
    salienceScoringMode: "heuristic" | "sidecar";
    sidecarConnectionProfileId: string | null;
  };
  embeddings: {
    enabled: boolean;
    hasApiKey: boolean;
    vectorizeChatMessages: boolean;
    provider: string;
    model: string;
    dimensions: number | null;
    ready: boolean;
    connectivity: CortexProbeStatus & {
      dimension: number | null;
    };
  };
  sidecar: {
    required: boolean;
    configured: boolean;
    connectionProfileId: string | null;
    connectionName: string | null;
    provider: string | null;
    model: string | null;
    hasApiKey: boolean;
    ready: boolean;
    availability?: "ok" | "unavailable" | "timeout";
    queryGeneration?: {
      primary: CortexSidecarEndpointHealth;
      secondary: CortexSidecarEndpointHealth | null;
      fallbacks?: CortexSidecarEndpointHealth[];
    };
    memorySummarization?: {
      primary: CortexSidecarEndpointHealth;
      secondary: CortexSidecarEndpointHealth | null;
      fallbacks?: CortexSidecarEndpointHealth[];
    };
    connectivity: CortexProbeStatus;
  };
  arbitration?: {
    enabled: boolean;
    backend: "decision";
    ready: boolean;
    connectionProfileId: string | null;
    model: string | null;
    minConfidence: number;
    timeoutMs: number;
  };
  chat: {
    id: string;
    name: string | null;
    exists: boolean;
    messageCount: number;
    chunkCount: number;
    vectorizedChunkCount: number;
    pendingChunkCount: number;
    entityCount: number;
    activeEntityCount: number;
    relationCount: number;
    consolidationCount: number;
    rebuildStatus: {
      status: string;
      current?: number;
      total?: number;
      percent?: number;
      error?: string;
    };
  } | null;
  checks: CortexHealthCheck[];
}

// ─── Vault & Interlink Types ──────────────────────────────────

export interface CortexVault {
  id: string;
  userId: string;
  sourceChatId: string | null;
  sourceChatName: string | null;
  name: string;
  description: string;
  entityCount: number;
  relationCount: number;
  createdAt: number;
}

export interface CortexChatLink {
  id: string;
  userId: string;
  chatId: string;
  linkType: "vault" | "interlink";
  vaultId: string | null;
  vaultName: string | null;
  vaultEntityCount: number | null;
  vaultRelationCount: number | null;
  targetChatId: string | null;
  targetChatName: string | null;
  targetChatExists: boolean;
  label: string;
  enabled: boolean;
  priority: number;
  createdAt: number;
}

export interface CortexFontColor {
  id: string;
  chatId: string;
  entityId: string | null;
  characterName: string | null;
  entityName: string | null;
  displayName: string | null;
  hexColor: string;
  usageType: string;
  confidence: number;
  sampleCount: number;
  sampleExcerpt: string | null;
}

export function emptyCortexModelEndpoint(): CortexModelEndpoint {
  return { connectionProfileId: null, model: null };
}

export function normalizeCortexModelEndpoint(raw: unknown): CortexModelEndpoint {
  if (!raw || typeof raw !== "object") return emptyCortexModelEndpoint();
  const record = raw as Record<string, unknown>;
  return {
    connectionProfileId: typeof record.connectionProfileId === "string" && record.connectionProfileId.trim()
      ? record.connectionProfileId.trim()
      : null,
    model: typeof record.model === "string" && record.model.trim() ? record.model.trim() : null,
  };
}

export function migrateSidecarIntoEndpointPairs(
  sidecar: { connectionProfileId?: string | null; model?: string | null } | undefined,
  queryGeneration?: Partial<CortexModelFallbackPair> | null,
  memorySummarization?: Partial<CortexModelFallbackPair> | null,
): { queryGeneration: CortexModelFallbackPair; memorySummarization: CortexModelFallbackPair } {
  const migratedPrimary: CortexModelEndpoint = {
    connectionProfileId: sidecar?.connectionProfileId ?? null,
    model: sidecar?.model ?? null,
  };
  const normalizePair = (input: Partial<CortexModelFallbackPair> | null | undefined): CortexModelFallbackPair => {
    const primary = input?.primary
      ? {
          connectionProfileId: input.primary.connectionProfileId ?? migratedPrimary.connectionProfileId,
          model: input.primary.model ?? migratedPrimary.model,
        }
      : { ...migratedPrimary };
    const extras: CortexModelEndpoint[] = [];
    const seen = new Set<string>();
    const push = (raw: unknown) => {
      const endpoint = normalizeCortexModelEndpoint(raw);
      if (!endpoint.connectionProfileId || seen.has(endpoint.connectionProfileId)) return;
      seen.add(endpoint.connectionProfileId);
      extras.push(endpoint);
    };
    push(input?.secondary);
    for (const extra of input?.fallbacks ?? []) push(extra);
    const fallbacks = extras.slice(1);
    return fallbacks.length > 0
      ? { primary, secondary: extras[0] ?? null, fallbacks }
      : { primary, secondary: extras[0] ?? null };
  };
  return {
    queryGeneration: normalizePair(queryGeneration),
    memorySummarization: normalizePair(memorySummarization),
  };
}

export type SidecarProviderOption = {
  id: string;
  kind: "sidecar";
  name: string;
  source: "registry";
  status: "ok" | "unavailable" | "timeout";
};

const sidecarListeners = new Set<() => void>();
let sidecarProjection = createProviderRegistryProjection({
  authorizedUserId: "local",
  authorizedScope: FRONTEND_PROVIDER_SCOPE,
});

function sidecarEntryDenied(entry: ProviderRegistryEntry): boolean {
  return entry.denied === true || entry.visible === false || entry.status === "denied";
}

function sidecarEntryStatus(entry: ProviderRegistryEntry): "ok" | "unavailable" | "timeout" {
  if (entry.status === "timeout" || entry.availability === "timeout") return "timeout";
  if (entry.status === "unavailable" || entry.availability === "unavailable") return "unavailable";
  return "ok";
}

export function resetSidecarProviderProjection(userId = "local"): void {
  sidecarProjection = createProviderRegistryProjection({
    authorizedUserId: userId,
    authorizedScope: FRONTEND_PROVIDER_SCOPE,
  });
}

export function applySidecarProviderRegistryEvent(
  event: ProviderRegistryChangedPayload,
): "applied" | "queued" | "ignored" {
  try {
    const result = sidecarProjection.applyEvent(event);
    if (result === "applied") {
      for (const listener of sidecarListeners) listener();
    }
    return result;
  } catch {
    return "ignored";
  }
}

export function subscribeSidecarProviders(listener: () => void): () => void {
  sidecarListeners.add(listener);
  return () => { sidecarListeners.delete(listener); };
}

/** Live spindle-registered sidecar drivers from the frontend projection. */
export function listSidecarProviders(): SidecarProviderOption[] {
  const extras: SidecarProviderOption[] = [];
  for (const entry of sidecarProjection.list()) {
    try {
      if (entry.kind != null && entry.kind !== "sidecar") continue;
      if (sidecarEntryDenied(entry)) continue;
      extras.push({
        id: entry.id,
        kind: "sidecar",
        name: typeof entry.name === "string" && entry.name ? entry.name : entry.id,
        source: "registry",
        status: sidecarEntryStatus(entry),
      });
    } catch {
      // Isolated: one bad sidecar row cannot hide the others.
    }
  }
  return extras;
}

export function resolveCortexSidecarVisibility(options: {
  health?: Pick<CortexHealthReport["sidecar"], "availability" | "ready" | "connectivity"> | null;
  ingestion?: Pick<CortexIngestionStatus, "sidecarState" | "error"> | null;
  profileMissing?: boolean;
}): "ok" | "unavailable" | "timeout" | null {
  if (options.ingestion?.sidecarState === "timeout" || options.health?.availability === "timeout" || options.health?.connectivity?.timedOut) {
    return "timeout";
  }
  if (
    options.profileMissing
    || options.ingestion?.sidecarState === "unavailable"
    || options.health?.availability === "unavailable"
    || options.health?.ready === false
  ) {
    return "unavailable";
  }
  if (options.ingestion?.sidecarState === "ok" || options.health?.availability === "ok") return "ok";
  return null;
}

function normalizeOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeFontColor(raw: any): CortexFontColor {
  const characterName = normalizeOptionalString(raw.characterName ?? raw.character_name);
  const entityName = normalizeOptionalString(raw.entityName ?? raw.entity_name);

  return {
    id: String(raw.id),
    chatId: String(raw.chatId ?? raw.chat_id ?? ""),
    entityId: raw.entityId ?? raw.entity_id ?? null,
    characterName,
    entityName,
    displayName: characterName || entityName,
    hexColor: String(raw.hexColor ?? raw.hex_color ?? ""),
    usageType: String(raw.usageType ?? raw.usage_type ?? "unknown"),
    confidence: Number(raw.confidence ?? 0),
    sampleCount: Number(raw.sampleCount ?? raw.sample_count ?? 0),
    sampleExcerpt: raw.sampleExcerpt ?? raw.sample_excerpt ?? null,
  };
}

// ─── API ───────────────────────────────────────────────────────

const BASE = "/memory-cortex";

export const memoryCortexApi = {
  // Config
  getConfig: () => get<CortexConfig>(`${BASE}/config`),
  providers: () => get<{ providers: SidecarProviderOption[] }>(`${BASE}/providers`),
  updateConfig: (data: Partial<CortexConfig>) => put<CortexConfig>(`${BASE}/config`, data),
  applyPreset: (mode: string) => post<CortexConfig>(`${BASE}/config/preset`, { mode }),
  getHealth: (options?: { chatId?: string; probeConnectivity?: boolean }) =>
    get<CortexHealthReport>(`${BASE}/health`, {
      chatId: options?.chatId,
      probeConnectivity: options?.probeConnectivity ? "1" : undefined,
    }),

  // Entities
  getEntities: (chatId: string, status?: string, signal?: AbortSignal) =>
    get<{ data: CortexEntity[]; total: number }>(`${BASE}/chats/${chatId}/entities`, status ? { status } : undefined, { signal }),
  updateEntity: (chatId: string, entityId: string, data: Partial<CortexEntity>) =>
    put<CortexEntity>(`${BASE}/chats/${chatId}/entities/${entityId}`, data),
  deleteEntity: (chatId: string, entityId: string) =>
    del<{ success: boolean }>(`${BASE}/chats/${chatId}/entities/${entityId}`),
  bulkDeleteEntities: (chatId: string, entityIds: string[]) =>
    post<{ success: boolean; deletedCount: number }>(`${BASE}/chats/${chatId}/entities/bulk-delete`, { entityIds }),
  mergeEntities: (chatId: string, sourceId: string, targetId: string) =>
    post<CortexEntity>(`${BASE}/chats/${chatId}/entities/merge`, { sourceId, targetId }),

  // Font Colors
  getColors: async (chatId: string): Promise<{ data: CortexFontColor[]; total: number }> => {
    const res = await get<{ data: any[]; total: number }>(`${BASE}/chats/${chatId}/colors`);
    return {
      ...res,
      data: res.data.map(normalizeFontColor),
    };
  },
  deleteColor: (chatId: string, colorId: string) =>
    del<{ success: boolean }>(`${BASE}/chats/${chatId}/colors/${colorId}`),
  reattributeColor: (chatId: string, colorId: string, entityId: string | null) =>
    put<{ success: boolean }>(`${BASE}/chats/${chatId}/colors/${colorId}`, { entityId }),
  updateColor: (
    chatId: string,
    colorId: string,
    patch: { entityId?: string | null; usageType?: string; hexColor?: string; confidence?: number },
  ) => put<{ success: boolean }>(`${BASE}/chats/${chatId}/colors/${colorId}`, patch),

  // Relations
  getRelations: (chatId: string, signal?: AbortSignal) =>
    get<{ data: CortexRelation[]; total: number }>(`${BASE}/chats/${chatId}/relations`, undefined, { signal }),
  getAllRelations: (chatId: string) =>
    get<{ data: CortexRelation[]; total: number }>(`${BASE}/chats/${chatId}/relations/all`),
  createRelation: (chatId: string, data: CreateRelationInput) =>
    post<CortexRelation>(`${BASE}/chats/${chatId}/relations`, data),
  updateRelation: (chatId: string, relationId: string, data: UpdateRelationInput) =>
    put<CortexRelation>(`${BASE}/chats/${chatId}/relations/${relationId}`, data),
  deleteRelation: (chatId: string, relationId: string) =>
    del<{ success: boolean }>(`${BASE}/chats/${chatId}/relations/${relationId}`),

  // Heuristics engine
  migrateHeuristics: (chatId: string) =>
    post<{ status: string; edgesRekeyed: number; strengthsRecomputed: number; contradictionsDetected: number; edgesConsolidated: number; salienceBreakdownsComputed: number }>(`${BASE}/chats/${chatId}/migrate-heuristics`),
  getEntitiesNeedingFacts: (chatId: string) =>
    get<{ data: CortexEntity[]; total: number }>(`${BASE}/chats/${chatId}/entities/needs-facts`),

  // Consolidations
  getConsolidations: (chatId: string, tier?: number) =>
    get<{ data: CortexConsolidation[]; total: number }>(`${BASE}/chats/${chatId}/consolidations`, tier != null ? { tier } : undefined),

  // Chunks
  getChunks: (chatId: string, limit = 50, offset = 0) =>
    get<{ data: CortexChunk[]; total: number }>(`${BASE}/chats/${chatId}/chunks`, { limit, offset }),

  // Salience
  getSalience: (chatId: string, limit = 50, offset = 0) =>
    get<{ data: any[]; total: number }>(`${BASE}/chats/${chatId}/salience`, { limit, offset }),

  // Stats
  getStats: (chatId: string) => get<CortexUsageStats>(`${BASE}/chats/${chatId}/cortex-stats`),
  getChatSettings: (chatId: string) => get<CortexChatSettings>(`${BASE}/chats/${chatId}/settings`),
  updateChatSettings: (chatId: string, enabled: boolean) =>
    put<CortexChatSettings>(`${BASE}/chats/${chatId}/settings`, { enabled }),

  // Rebuild
  rebuild: requestCortexRebuild,
  getActivity: (chatId: string) => get<CortexActivitySnapshot>(`${BASE}/chats/${chatId}/activity`),
  getChatStatus: (chatId: string) => get<{
    activity: CortexActivitySnapshot | null;
    ingestion: CortexIngestionStatus | null;
    rebuild: { status: string; current?: number; total?: number; percent?: number; result?: any; error?: string } | null;
  }>(`${BASE}/chats/${chatId}/status`),
  getRebuildStatus: (chatId: string) =>
    get<{ status: string; current?: number; total?: number; percent?: number; result?: any; error?: string }>(`${BASE}/chats/${chatId}/rebuild-status`),
  getIngestionStatus: (chatId: string) =>
    get<CortexIngestionStatus>(`${BASE}/chats/${chatId}/ingestion-status`),
  warm: requestCortexWarmup,

  // Vaults
  createVault: (chatId: string, name: string, description?: string) =>
    post<CortexVault>(`${BASE}/vaults`, { chatId, name, description }),
  listVaults: () =>
    get<{ data: CortexVault[] }>(`${BASE}/vaults`),
  getVault: (vaultId: string) =>
    get<{ vault: CortexVault; entities: any[]; relations: any[] }>(`${BASE}/vaults/${vaultId}`),
  renameVault: (vaultId: string, name: string) =>
    put<{ success: boolean }>(`${BASE}/vaults/${vaultId}`, { name }),
  deleteVault: (vaultId: string) =>
    del<{ success: boolean }>(`${BASE}/vaults/${vaultId}`),

  // Chat Links
  getChatLinks: (chatId: string) =>
    get<{ data: CortexChatLink[] }>(`${BASE}/chats/${chatId}/links`),
  attachLink: (chatId: string, body: {
    linkType: "vault" | "interlink";
    vaultId?: string;
    targetChatId?: string;
    label?: string;
    bidirectional?: boolean;
  }) =>
    post<{ data: CortexChatLink[] }>(`${BASE}/chats/${chatId}/links`, body),
  toggleLink: (chatId: string, linkId: string, enabled: boolean) =>
    patch<{ success: boolean }>(`${BASE}/chats/${chatId}/links/${linkId}`, { enabled }),
  removeLink: (chatId: string, linkId: string) =>
    del<{ success: boolean }>(`${BASE}/chats/${chatId}/links/${linkId}`),
};
