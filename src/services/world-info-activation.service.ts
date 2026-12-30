import type { WorldBookEntry } from "../types/world-book";
import type { WorldInfoCache } from "../types/world-book";
import type { Message } from "../types/message";
import {
  projectActivationProvenance,
  type ActivationProvenance,
} from "../spindle/activation-provenance";
import {
  WorldInfoMatcher,
  makeScanState,
  type ScanState,
} from "./world-info-matcher.service";
import { maskWorldInfoScanExclusions } from "../utils/world-info-scan-exclusion";

/**
 * Per-entry sticky/cooldown/delay tracking state, stored in chat.metadata.wi_state.
 * Keyed by entry UID.
 */
export interface WiEntryState {
  stickyLeft: number;   // turns remaining while sticky-active after keywords stop matching
  cooldownLeft: number; // turns remaining before re-activation allowed
  delayCount: number;   // consecutive turns keyword matched (for delay threshold)
  active: boolean;      // currently contributing to prompt
}

export type WiState = Record<string, WiEntryState>;

/**
 * Global world info activation settings. Stored as the `worldInfoSettings`
 * settings key. All fields have safe defaults that preserve backwards
 * compatibility (no limits applied when unset).
 */
export interface WorldInfoSettings {
  /** Force case-sensitive keyword matching for every entry. */
  forceCaseSensitive: boolean;
  /** Force whole-word keyword matching for every non-regex entry. */
  forceMatchWholeWords: boolean;
  /** Default scan depth for entries with scan_depth=null. null = scan all messages. */
  globalScanDepth: number | null;
  /** Max recursion passes for keyword chaining (0 = no recursion). */
  maxRecursionPasses: number;
  /** Max total activated entries, including constants (0 = unlimited).
   *  Constants are counted but never evicted — they take priority over conditional entries. */
  maxActivatedEntries: number;
  /** Approximate max total WI content in tokens (0 = unlimited). Uses chars/4 estimate. */
  maxTokenBudget: number;
  /** Minimum entry priority to be eligible for activation (0 = no filter). */
  minPriority: number;
}

export const DEFAULT_WORLD_INFO_SETTINGS: WorldInfoSettings = {
  forceCaseSensitive: false,
  forceMatchWholeWords: false,
  globalScanDepth: null,
  maxRecursionPasses: 3,
  maxActivatedEntries: 0,
  maxTokenBudget: 0,
  minPriority: 0,
};

function nonNegativeInteger(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export function normalizeWorldInfoSettings(
  settingsInput?: Partial<WorldInfoSettings>,
): WorldInfoSettings {
  const input = settingsInput ?? {};
  const defaultScanDepth = DEFAULT_WORLD_INFO_SETTINGS.globalScanDepth;
  const rawScanDepth = input.globalScanDepth;
  const globalScanDepth =
    typeof rawScanDepth === "number" && Number.isFinite(rawScanDepth) && rawScanDepth > 0
      ? Math.floor(rawScanDepth)
      : defaultScanDepth;

  return {
    forceCaseSensitive: input.forceCaseSensitive === true,
    forceMatchWholeWords: input.forceMatchWholeWords === true,
    globalScanDepth,
    maxRecursionPasses: nonNegativeInteger(
      input.maxRecursionPasses,
      DEFAULT_WORLD_INFO_SETTINGS.maxRecursionPasses,
    ),
    maxActivatedEntries: nonNegativeInteger(
      input.maxActivatedEntries,
      DEFAULT_WORLD_INFO_SETTINGS.maxActivatedEntries,
    ),
    maxTokenBudget: nonNegativeInteger(
      input.maxTokenBudget,
      DEFAULT_WORLD_INFO_SETTINGS.maxTokenBudget,
    ),
    minPriority: nonNegativeInteger(
      input.minPriority,
      DEFAULT_WORLD_INFO_SETTINGS.minPriority,
    ),
  };
}

export interface ActivationInput {
  entries: WorldBookEntry[];
  messages: Message[];
  chatTurn: number;           // current turn number (messages.length)
  wiState: WiState;           // mutable — updated in place
  /** Optional output for a committing owner. Includes successful matches before grouping and budget limits. */
  matchedIds?: Set<string>;
  settings?: Partial<WorldInfoSettings>;
  scanCache?: WorldInfoActivationScanCache;
  random?: () => number;
  selectionContentByEntryId?: ReadonlyMap<string, string>;
  namedOutletIds?: ReadonlySet<string>;
  sourceTokenBudget?: number;
}

export interface WorldInfoActivationScanCache {
  messages?: readonly Message[];
  messageSignature?: string;
  baseStates: Map<string, ScanState>;
  plan?: WorldInfoActivationScanPlan;
}

interface WorldInfoActivationScanPlan {
  views: WorldBookEntry[][];
  unionEntries: WorldBookEntry[];
  settings: WorldInfoSettings;
}

export function createWorldInfoActivationScanCache(): WorldInfoActivationScanCache {
  return { baseStates: new Map() };
}

export function primeWorldInfoActivationScanCache(
  cache: WorldInfoActivationScanCache,
  entryViews: readonly WorldBookEntry[][],
  settingsInput?: Partial<WorldInfoSettings>,
): void {
  cache.messages = undefined;
  cache.messageSignature = undefined;
  cache.baseStates.clear();
  const settings = normalizeWorldInfoSettings(settingsInput);
  const views = entryViews.map((entries) => conditionalEntriesForScan(entries, settings));
  const union = new Map<string, WorldBookEntry>();
  const signatures = new Map<string, string>();
  for (const entries of views) {
    for (const entry of entries) {
      const signature = scanEntrySignature(entry);
      const existing = signatures.get(entry.uid);
      if (existing !== undefined && existing !== signature) {
        cache.plan = undefined;
        return;
      }
      signatures.set(entry.uid, signature);
      if (!union.has(entry.uid)) union.set(entry.uid, entry);
    }
  }
  cache.plan = { views, unionEntries: [...union.values()], settings };
}

/** Statistics about the activation run, useful for dry-run / debugging. */
export interface ActivationStats {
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
  deduplicated: number;
  queryPreview: string;
}

export interface ActivationResult {
  cache: WorldInfoCache;
  activatedEntries: WorldBookEntry[];
  wiState: WiState;
  stats: ActivationStats;
  activationProvenanceById: Map<string, ActivationProvenance>;
  activationOrderById?: Map<string, number>;
  firstTriggeredForBookById: Map<string, boolean>;
}

export interface FinalizedWorldInfoEntries {
  cache: WorldInfoCache;
  activatedEntries: WorldBookEntry[];
  activatedBeforeBudget: number;
  activatedAfterBudget: number;
  evictedByBudget: number;
  estimatedTokens: number;
}

export interface FinalizeWorldInfoOptions {
  activationOrderById?: ReadonlyMap<string, number>;
  skipGroupLogic?: boolean;
  preserveOrder?: boolean;
  random?: () => number;
  /** Internal competition priorities used only for budget ordering. */
  budgetPriorityById?: ReadonlyMap<string, number>;
  /** Prompt-local content used only for selection and token accounting. */
  selectionContentByEntryId?: ReadonlyMap<string, string>;
  namedOutletIds?: ReadonlySet<string>;
  sourceTokenBudget?: number;
}

// ─── Activation cache (short-TTL for rapid dry-run optimization) ───

const WI_ACTIVATION_CACHE_TTL_MS = 30_000;
const WI_ACTIVATION_CACHE_MAX_ENTRIES = 256;

interface CachedActivationResult {
  result: ActivationResult;
  cachedAt: number;
}

const wiActivationCache = new Map<string, CachedActivationResult>();

/** Drop cloned activation results without affecting prompt-local scan state. */
export function clearWorldInfoActivationCache(): void {
  wiActivationCache.clear();
}

function cloneActivationProvenance(value: ActivationProvenance): ActivationProvenance {
  const clone = projectActivationProvenance(value);
  if (!clone) throw new Error("Invalid activation provenance in cache");
  return clone;
}

function cloneActivationProvenanceMap(
  source: ReadonlyMap<string, ActivationProvenance>,
): Map<string, ActivationProvenance> {
  return new Map(
    [...source].map(([id, provenance]) => [id, cloneActivationProvenance(provenance)] as const),
  );
}

function pruneWiActivationCache(now = Date.now()): void {
  for (const [key, cached] of wiActivationCache) {
    if (now - cached.cachedAt > WI_ACTIVATION_CACHE_TTL_MS) {
      wiActivationCache.delete(key);
    }
  }

  while (wiActivationCache.size >= WI_ACTIVATION_CACHE_MAX_ENTRIES) {
    const oldest = wiActivationCache.keys().next();
    if (oldest.done) break;
    wiActivationCache.delete(oldest.value);
  }
}

function conditionalEntriesForScan(
  entries: readonly WorldBookEntry[],
  settings: WorldInfoSettings,
): WorldBookEntry[] {
  return entries.filter((entry) =>
    !entry.disabled && !entry.constant &&
    (settings.minPriority === 0 || entry.priority >= settings.minPriority));
}

function computeMessageSignature(messages: readonly Message[]): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const message of messages) {
    hasher.update(JSON.stringify({ id: message.id, content: message.content, greeting: message.extra?.greeting === true }));
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

function hasSourceProbability(entry: WorldBookEntry): boolean {
  return entry.runtimeScan?.sourceOrder !== undefined && entry.use_probability &&
    (entry.runtimeScan.probabilities?.some(value => value < 100) ?? entry.probability < 100);
}

function computeWiActivationCacheKey(input: ActivationInput): string | null {
  const entries = input.entries;
  const messages = input.messages;
  const wiState = input.wiState;
  const settings = normalizeWorldInfoSettings(input.settings);
  // An owner must roll again on generation even when a preview used the same scan.
  if (entries.some(e => !e.disabled && hasSourceProbability(e) &&
      (e.constant || e.key.length > 0))) return null;
  const entrySig = entries
    .map((e) => JSON.stringify({
      id: e.id,
      uid: e.uid,
      world_book_id: e.world_book_id,
      key: e.key,
      keysecondary: e.keysecondary,
      content: e.content,
      position: e.position,
      depth: e.depth,
      role: e.role,
      order_value: e.order_value,
      selective: e.selective,
      constant: e.constant,
      disabled: e.disabled,
      group_name: e.group_name,
      group_override: e.group_override,
      group_weight: e.group_weight,
      probability: e.probability,
      scan_depth: e.scan_depth,
      exclude_greeting: e.exclude_greeting,
      scan: e.runtimeScan,
      namedOutlet: input.namedOutletIds?.has(e.id) || undefined,
      case_sensitive: e.case_sensitive,
      match_whole_words: e.match_whole_words,
      use_regex: e.use_regex,
      prevent_recursion: e.prevent_recursion,
      exclude_recursion: e.exclude_recursion,
      delay_until_recursion: e.delay_until_recursion,
      priority: e.priority,
      sticky: e.sticky,
      cooldown: e.cooldown,
      delay: e.delay,
      selective_logic: e.selective_logic,
      use_probability: e.use_probability,
      vectorized: e.vectorized,
    }))
    .join("|");
  const readsMessages = conditionalEntriesForScan(entries, settings).some((entry) => entry.key.length > 0);
  let msgSig = "";
  if (readsMessages) {
    msgSig = input.scanCache?.messageSignature ?? "";
    if (!msgSig) {
      msgSig = computeMessageSignature(messages);
      if (input.scanCache) input.scanCache.messageSignature = msgSig;
    }
  }
  const stateSig = JSON.stringify(wiState);
  const settingsSig = JSON.stringify([settings, input.sourceTokenBudget]);
  const selectionSig = JSON.stringify([...input.selectionContentByEntryId ?? []]);
  return `${entrySig}::${msgSig}::${stateSig}::${settingsSig}::${selectionSig}`;
}

function bindWorldInfoActivationScanCache(
  cache: WorldInfoActivationScanCache,
  messages: readonly Message[],
): void {
  if (cache.messages === messages) return;
  if (cache.messages !== undefined) {
    cache.messageSignature = undefined;
    cache.baseStates.clear();
    cache.plan = undefined;
  }
  cache.messages = messages;
}

function deepCloneWiState(state: WiState): WiState {
  return JSON.parse(JSON.stringify(state));
}

function getCachedActivationResult(cacheKey: string, candidates: readonly WorldBookEntry[]): ActivationResult | null {
  const cached = wiActivationCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() - cached.cachedAt > WI_ACTIVATION_CACHE_TTL_MS) {
    wiActivationCache.delete(cacheKey);
    return null;
  }
  // Reuse the selection with current entry metadata, including pins and owner extensions.
  const byId = new Map(candidates.map(entry => [entry.id, entry]));
  const activatedEntries = cached.result.activatedEntries.map(entry => byId.get(entry.id)!);
  return {
    ...cached.result,
    activatedEntries,
    cache: bucketByPosition(activatedEntries),
    wiState: deepCloneWiState(cached.result.wiState),
    activationProvenanceById: cloneActivationProvenanceMap(cached.result.activationProvenanceById),
    ...(cached.result.activationOrderById && { activationOrderById: new Map(cached.result.activationOrderById) }),
    firstTriggeredForBookById: new Map(cached.result.firstTriggeredForBookById),
  };
}

function setCachedActivationResult(cacheKey: string, result: ActivationResult): void {
  pruneWiActivationCache();
  wiActivationCache.set(cacheKey, {
    result: {
      ...result,
      wiState: deepCloneWiState(result.wiState),
      activationProvenanceById: cloneActivationProvenanceMap(result.activationProvenanceById),
      ...(result.activationOrderById && { activationOrderById: new Map(result.activationOrderById) }),
      firstTriggeredForBookById: new Map(result.firstTriggeredForBookById),
    },
    cachedAt: Date.now(),
  });
}

/**
 * Run full World Info activation pipeline.
 *
 * Order: filter disabled → filter minPriority → separate constants →
 * keyword match (with global scan depth fallback) → selective logic →
 * probability → sticky/cooldown/delay → group logic → sort →
 * budget enforcement → bucket by position.
 */
export function activateWorldInfo(input: ActivationInput): ActivationResult {
  if (input.scanCache) bindWorldInfoActivationScanCache(input.scanCache, input.messages);
  // A cached result only contains entries that survived the budget.
  const cacheKey = input.random || input.matchedIds ? null : computeWiActivationCacheKey(input);
  const cached = cacheKey ? getCachedActivationResult(cacheKey, input.entries) : null;
  if (cached) return cached;

  const { entries, messages, wiState } = input;
  const settings = normalizeWorldInfoSettings(input.settings);

  // 0. Cleanup wiState: Remove any keys that are no longer in the candidates list.
  // This prevents hidden sticky/active entries from persisting after a lorebook is removed.
  const entryUids = new Set(entries.map(e => e.uid));
  for (const uid in wiState) {
    if (!entryUids.has(uid)) {
      delete wiState[uid];
    }
  }

  // 1. Filter disabled entries
  const enabledEntries = entries.filter(e => !e.disabled);

  // 1b. Filter by minimum priority threshold
  let evictedByMinPriority = 0;
  const candidates = enabledEntries.filter(e => {
    if (settings.minPriority > 0 && e.priority < settings.minPriority && !e.constant) {
      evictedByMinPriority++;
      return false;
    }
    return true;
  });

  // 2. Constants bypass keyword matching. Source-ordered probabilities still roll in the scan.
  const constants: WorldBookEntry[] = [];
  const conditional: WorldBookEntry[] = [];
  for (const e of candidates) {
    if (e.constant) constants.push(e);
    else conditional.push(e);
  }

  // 3. Evaluate conditional entries
  const activated: WorldBookEntry[] = constants.filter(e => !hasSourceProbability(e));
  const activationProvenanceById = new Map<string, ActivationProvenance>();
  const firstTriggeredForBookById = new Map<string, boolean>();
  const triggeredBooks = new Set<string>();
  for (const entry of activated) {
    activationProvenanceById.set(entry.id, { origin: "constant" });
    firstTriggeredForBookById.set(entry.id, !triggeredBooks.has(entry.world_book_id));
    triggeredBooks.add(entry.world_book_id);
  }

  const blockedByCooldown = new Set<string>();
  const matchedThisTurn = new Set<string>();
  const delayIncremented = new Set<string>();

  for (const entry of conditional) {
    const state = wiState[entry.uid];
    if (!state || state.cooldownLeft <= 0) continue;
    state.cooldownLeft--;
    state.active = false;
    blockedByCooldown.add(entry.uid);
  }

  const activatedUids = new Set<string>();
  for (const entry of activated) {
    activatedUids.add(entry.uid);
  }

  const maxPasses = settings.maxRecursionPasses;
  const activationOrderById = candidates.some(e => e.runtimeScan?.sourceOrder !== undefined)
    ? new Map<string, number>() : undefined;
  const recursionPassesUsed = runAhoCorasickPasses({
    activationOrderById,
    conditional, constants, messages, settings, wiState,
    activated, activatedUids, blockedByCooldown, matchedThisTurn, delayIncremented,
    maxPasses, activationProvenanceById, firstTriggeredForBookById, triggeredBooks,
    scanCache: input.scanCache, random: input.random ?? Math.random,
  });

  for (const entry of conditional) {
    if (activatedUids.has(entry.uid)) continue;
    if (blockedByCooldown.has(entry.uid)) continue;
    if (matchedThisTurn.has(entry.uid)) continue;
    const state = wiState[entry.uid];
    if (!state) continue;
    handleNoMatch(state, entry);
  }

  // Also re-activate sticky entries that are still in their sticky window
  for (const entry of conditional) {
    if (activated.includes(entry)) continue;
    const state = wiState[entry.uid];
    if (state && state.stickyLeft > 0) {
      state.stickyLeft--;
      state.active = true;
      activated.push(entry);
      activationProvenanceById.set(entry.id, { origin: "sticky" });
      firstTriggeredForBookById.set(entry.id, !triggeredBooks.has(entry.world_book_id));
      triggeredBooks.add(entry.world_book_id);
      // When sticky expires, start cooldown
      if (state.stickyLeft === 0 && entry.cooldown > 0) {
        state.cooldownLeft = entry.cooldown;
      }
    }
  }

  if (input.matchedIds) for (const entry of activated) input.matchedIds.add(entry.id);
  const finalized = finalizeActivatedWorldInfoEntries(activated, settings, {
    random: input.random,
    selectionContentByEntryId: input.selectionContentByEntryId,
    namedOutletIds: input.namedOutletIds,
    sourceTokenBudget: input.sourceTokenBudget,
    activationOrderById,
  });

  const stats: ActivationStats = {
    totalCandidates: candidates.length,
    activatedBeforeBudget: finalized.activatedBeforeBudget,
    activatedAfterBudget: finalized.activatedAfterBudget,
    evictedByBudget: finalized.evictedByBudget,
    evictedByMinPriority,
    estimatedTokens: finalized.estimatedTokens,
    recursionPassesUsed,
    keywordActivated: finalized.activatedEntries.length,
    vectorActivated: 0,
    totalActivated: finalized.activatedEntries.length,
    deduplicated: 0,
    queryPreview: "",
  };

  const survivingIds = new Set(finalized.activatedEntries.map((entry) => entry.id));
  for (const id of [...activationProvenanceById.keys()]) {
    if (!survivingIds.has(id)) {
      activationProvenanceById.delete(id);
      activationOrderById?.delete(id);
    }
  }
  const finalFirstTriggeredForBookById = new Map<string, boolean>();
  const survivingBooks = new Set<string>();
  for (const entry of finalized.activatedEntries) {
    finalFirstTriggeredForBookById.set(
      entry.id,
      !survivingBooks.has(entry.world_book_id),
    );
    survivingBooks.add(entry.world_book_id);
  }
  const result: ActivationResult = {
    cache: finalized.cache,
    activatedEntries: finalized.activatedEntries,
    wiState,
    stats,
    activationProvenanceById,
    ...(activationOrderById && { activationOrderById }),
    firstTriggeredForBookById: finalFirstTriggeredForBookById,
  };
  if (cacheKey) setCachedActivationResult(cacheKey, result);
  return result;
}

export function finalizeActivatedWorldInfoEntries(
  entries: WorldBookEntry[],
  settingsInput?: Partial<WorldInfoSettings>,
  options: FinalizeWorldInfoOptions = {},
): FinalizedWorldInfoEntries {
  const settings = normalizeWorldInfoSettings(settingsInput);

  const afterGroups = options.skipGroupLogic
    ? [...entries]
    : applyWorldInfoGroupLogic([...entries], options.random);
  const insertableEntries = afterGroups.filter((entry) => {
    // The preset owner can still edit an empty target or resolve it inside another block.
    if (entry.runtimeScan?.sourceOrder !== undefined) return true;
    const content = options.namedOutletIds?.has(entry.id)
      ? entry.content : selectionContentFor(entry, options.selectionContentByEntryId);
    return hasMeaningfulWorldInfoContent({ content });
  });

  if (!options.preserveOrder) {
    insertableEntries.sort((a, b) => {
      const aPriority = options.budgetPriorityById?.get(a.id) ?? a.priority;
      const bPriority = options.budgetPriorityById?.get(b.id) ?? b.priority;
      if (bPriority !== aPriority) return bPriority - aPriority;
      if (options.activationOrderById && (settings.maxTokenBudget > 0 || options.sourceTokenBudget !== undefined)) {
        const left = options.activationOrderById.get(a.id);
        const right = options.activationOrderById.get(b.id);
        if (left !== undefined && right !== undefined) return left - right;
        if (left !== undefined || right !== undefined) return left === undefined ? -1 : 1;
      }
      return a.order_value - b.order_value;
    });
  }

  const activatedBeforeBudget = insertableEntries.length;
  const activatedEntries = enforceBudget(insertableEntries, settings, options.selectionContentByEntryId, options.sourceTokenBudget);
  const evictedByBudget = activatedBeforeBudget - activatedEntries.length;

  return {
    cache: bucketByPosition(activatedEntries),
    activatedEntries,
    activatedBeforeBudget,
    activatedAfterBudget: activatedEntries.length,
    evictedByBudget,
    estimatedTokens: estimateTokens(activatedEntries, options.selectionContentByEntryId),
  };
}

// ---------------------------------------------------------------------------
// Budget enforcement
// ---------------------------------------------------------------------------

/** Rough token estimate: chars / 4 is a reasonable heuristic for English text. */
export function estimateWorldInfoEntryTokens(content: string, sourceOrdered = false): number {
  return Math.max(sourceOrdered ? 1 : 0, Math.ceil(content.length / 4));
}

function selectionContentFor(
  entry: Pick<WorldBookEntry, "id" | "content">,
  selectionContentByEntryId?: ReadonlyMap<string, string>,
): string {
  return selectionContentByEntryId?.get(entry.id) ?? entry.content;
}

function estimateTokens(
  entries: WorldBookEntry[],
  selectionContentByEntryId?: ReadonlyMap<string, string>,
): number {
  let total = 0;
  for (const e of entries) {
    const content = selectionContentFor(e, selectionContentByEntryId);
    total += estimateWorldInfoEntryTokens(content, e.runtimeScan?.sourceOrder !== undefined);
  }
  return total;
}

/**
 * Enforce global budget limits on activated entries.
 * Entries are already sorted by priority desc, order_value asc.
 * Native constants stay protected. Source-ordered rows compete for tokens even when always active.
 */
function enforceBudget(
  entries: WorldBookEntry[],
  settings: WorldInfoSettings,
  selectionContentByEntryId?: ReadonlyMap<string, string>,
  sourceTokenBudget?: number,
): WorldBookEntry[] {
  let result = entries;
  const protectedConstant = (entry: WorldBookEntry) => entry.constant && entry.runtimeScan?.sourceOrder === undefined;

  // Max activated entries cap
  if (settings.maxActivatedEntries > 0 && result.length > settings.maxActivatedEntries) {
    // Reserve every constant's slot without promoting source constants above higher-ranked matches.
    const constants = result.filter(entry => entry.constant);
    let remaining = settings.maxActivatedEntries - constants.length;
    const kept = constants.filter(protectedConstant);
    for (const entry of result) {
      if (protectedConstant(entry)) continue;
      if (!entry.constant) {
        if (remaining <= 0) continue;
        remaining--;
      }
      kept.push(entry);
    }
    result = kept;
  }

  // Token budget cap
  if (settings.maxTokenBudget > 0 || sourceTokenBudget !== undefined) {
    const hostLimit = settings.maxTokenBudget || Infinity;
    let totalTokens = 0;
    let sourceTokens = 0;
    const kept: WorldBookEntry[] = [];

    for (const e of result) {
      if (protectedConstant(e)) {
        const content = selectionContentFor(e, selectionContentByEntryId);
        totalTokens += content ? estimateWorldInfoEntryTokens(content) : 0;
        kept.push(e);
      }
    }

    for (const e of result) {
      if (protectedConstant(e)) continue;
      const content = selectionContentFor(e, selectionContentByEntryId);
      const ordered = e.runtimeScan?.sourceOrder !== undefined;
      const tokens = estimateWorldInfoEntryTokens(content, ordered);
      if (ordered && sourceTokenBudget !== undefined && sourceTokens + tokens > sourceTokenBudget) continue;
      if (totalTokens + tokens > hostLimit) continue;
      if (ordered) sourceTokens += tokens;
      totalTokens += tokens;
      kept.push(e);
    }

    result = kept;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface AhoCorasickPassArgs {
  conditional: WorldBookEntry[];
  constants: WorldBookEntry[];
  messages: Message[];
  settings: WorldInfoSettings;
  wiState: WiState;
  activated: WorldBookEntry[];
  activatedUids: Set<string>;
  blockedByCooldown: Set<string>;
  matchedThisTurn: Set<string>;
  delayIncremented: Set<string>;
  maxPasses: number;
  activationProvenanceById: Map<string, ActivationProvenance>;
  activationOrderById?: Map<string, number>;
  firstTriggeredForBookById: Map<string, boolean>;
  triggeredBooks: Set<string>;
  scanCache?: WorldInfoActivationScanCache;
  random: () => number;
}

function keywordProvenance(
  entry: WorldBookEntry,
  activationPass: number,
  state: ScanState,
): ActivationProvenance {
  const primaryIndexes = state.primaryHits.get(entry.uid) ?? new Set<number>();
  const secondaryIndexes = state.secondaryHits.get(entry.uid) ?? new Set<number>();
  const exactMatches = state.exactMatches.get(entry.uid) ?? [];
  const exact = exactMatches[0];
  const source = exactMatches.length === 1 && exact
    ? exact.source.kind === "message"
      ? {
          kind: "message" as const,
          messageId: exact.source.messageId,
          messageOffset: exact.source.messageOffset,
          start: exact.start,
          end: exact.end,
        }
      : {
          kind: "recursive_entry" as const,
          entryId: exact.source.entryId,
          start: exact.start,
          end: exact.end,
        }
    : { kind: "mixed_or_unavailable" as const };
  return {
    origin: "keyword",
    activationPass,
    matchedPrimaryKeys: [...primaryIndexes].sort((a, b) => a - b).map((index) => entry.key[index]).filter((key): key is string => typeof key === "string"),
    matchedSecondaryKeys: [...secondaryIndexes].sort((a, b) => a - b).map((index) => entry.keysecondary[index]).filter((key): key is string => typeof key === "string"),
    ...(exact ? { exactMatch: { configuredPattern: exact.configuredPattern, source } } : {}),
  };
}

function cloneScanState(state: ScanState, include?: ReadonlySet<string>): ScanState {
  const selected = <T>(entries: Iterable<[string, T]>): Array<[string, T]> =>
    [...entries].filter(([uid]) => !include || include.has(uid));
  return {
    primaryHits: new Map(selected(state.primaryHits).map(([uid, hits]) => [uid, new Set(hits)])),
    secondaryHits: new Map(selected(state.secondaryHits).map(([uid, hits]) => [uid, new Set(hits)])),
    excluded: new Map(selected(state.excluded).map(([uid, groups]) => [uid, new Set(groups)])),
    regexCache: new Map(),
    exactMatches: new Map(selected(state.exactMatches).map(([uid, matches]) =>
      [uid, matches.map((match) => ({ ...match, source: { ...match.source } }))])),
  };
}

function baseScanCacheKey(
  conditional: readonly WorldBookEntry[],
  settings: WorldInfoSettings,
): string {
  return JSON.stringify({
    forceCaseSensitive: settings.forceCaseSensitive,
    forceMatchWholeWords: settings.forceMatchWholeWords,
    globalScanDepth: settings.globalScanDepth,
    entries: conditional.map(scanEntryCacheValue),
  });
}

function scanEntryCacheValue(entry: WorldBookEntry): object {
  return {
    uid: entry.uid,
    key: entry.key,
    keysecondary: entry.keysecondary,
    selective: entry.selective,
    scan_depth: entry.scan_depth,
    exclude_greeting: entry.exclude_greeting,
    scan: entry.runtimeScan,
    case_sensitive: entry.case_sensitive,
    match_whole_words: entry.match_whole_words,
    use_regex: entry.use_regex,
  };
}

function scanEntrySignature(entry: WorldBookEntry): string {
  return JSON.stringify(scanEntryCacheValue(entry));
}

function scanBaseState(
  matcher: WorldInfoMatcher,
  conditional: readonly WorldBookEntry[],
  messages: Message[],
  settings: WorldInfoSettings,
): ScanState {
  const state = makeScanState();
  const depthBuckets = new Map<string, { start: number; skipGreeting: boolean; scope: Set<string> }>();
  for (const entry of conditional) {
    if (entry.key.length === 0) continue;
    const depth = entry.scan_depth ?? settings.globalScanDepth;
    const skipGreeting = entry.exclude_greeting;
    const start = entry.runtimeScan?.messageStart ?? (depth !== null && depth > 0 ? -depth : 0);
    const key = `${start}:${skipGreeting}`;
    let bucket = depthBuckets.get(key);
    if (!bucket) {
      bucket = { start, skipGreeting, scope: new Set() };
      depthBuckets.set(key, bucket);
    }
    bucket.scope.add(entry.uid);
  }
  let withoutGreeting: Message[] | undefined;
  for (const { start, skipGreeting, scope } of depthBuckets.values()) {
    const history = skipGreeting ? (withoutGreeting ??= messages.filter(m => m.extra?.greeting !== true)) : messages;
    const selectedMessages = start === 0 ? history : history.slice(start);
    for (const message of selectedMessages) {
      matcher.scanChunk(maskWorldInfoScanExclusions(message.content), state, scope, {
        kind: "message",
        messageId: message.id,
        messageOffset: message.index_in_chat,
      });
    }
  }
  return state;
}

function materializeScanPlan(cache: WorldInfoActivationScanCache, messages: Message[]): void {
  const plan = cache.plan;
  if (!plan) return;
  cache.plan = undefined;
  const matcher = new WorldInfoMatcher(plan.unionEntries, {
    forceCaseSensitive: plan.settings.forceCaseSensitive,
    forceMatchWholeWords: plan.settings.forceMatchWholeWords,
  });
  const unionState = scanBaseState(matcher, plan.unionEntries, messages, plan.settings);
  for (const entries of plan.views) {
    cache.baseStates.set(
      baseScanCacheKey(entries, plan.settings),
      cloneScanState(unionState, new Set(entries.map((entry) => entry.uid))),
    );
  }
}

function runAhoCorasickPasses(args: AhoCorasickPassArgs): number {
  const { conditional, constants, messages, settings, wiState,
    activated, activatedUids, blockedByCooldown, matchedThisTurn, delayIncremented,
    maxPasses, activationProvenanceById, firstTriggeredForBookById, triggeredBooks,
    scanCache, random } = args;

  const matcher = new WorldInfoMatcher(conditional, {
    forceCaseSensitive: settings.forceCaseSensitive,
    forceMatchWholeWords: settings.forceMatchWholeWords,
  });
  if (scanCache?.plan) materializeScanPlan(scanCache, messages);
  const scanKey = scanCache ? baseScanCacheKey(conditional, settings) : null;
  const cachedBaseState = scanKey === null ? undefined : scanCache?.baseStates.get(scanKey);
  const state = cachedBaseState
    ? cloneScanState(cachedBaseState)
    : scanBaseState(matcher, conditional, messages, settings);
  if (!cachedBaseState && scanKey !== null) scanCache?.baseStates.set(scanKey, cloneScanState(state));

  // Source-ordered rows see earlier matches in the same pass. Native rows still consume a batch per pass.
  const order = args.activationOrderById;
  const rows = order
    ? [...conditional, ...constants.filter(e => e.runtimeScan?.sourceOrder !== undefined)].sort((a, b) =>
        (a.runtimeScan?.sourceOrder ?? Infinity) - (b.runtimeScan?.sourceOrder ?? Infinity))
    : conditional;
  const pending = order && maxPasses > 0 ? new Set(conditional.filter(e =>
    e.runtimeScan?.sourceOrder !== undefined && !e.exclude_recursion && !e.vectorized).map(e => e.uid)) : undefined;
  const batch = pending ? new Set(conditional.filter(e => e.runtimeScan?.sourceOrder === undefined).map(e => e.uid)) : undefined;
  const discover = (entry: WorldBookEntry) => {
    if (!order || entry.runtimeScan?.sourceOrder === undefined) return;
    order.set(entry.id, order.size);
    if (!pending) return;
    pending.delete(entry.uid);
    if (pending.size && entry.content && !entry.prevent_recursion && !entry.vectorized) {
      matcher.scanChunk(entry.content, state, pending, { kind: "recursive_entry", entryId: entry.id });
    }
  };
  let recursionPassesUsed = 0;
  // An empty ordered row can still request a new pass for previously unsuccessful rolls.
  const propagates = (entry: WorldBookEntry) => !entry.prevent_recursion && !entry.vectorized &&
    (entry.content.length > 0 || entry.runtimeScan?.sourceOrder !== undefined);
  const passesProbability = (entry: WorldBookEntry) => {
    if (!entry.use_probability) return true;
    if (entry.runtimeScan?.sourceOrder === undefined) return entry.probability >= 100 || random() * 100 < entry.probability;
    if (!hasSourceProbability(entry)) return true;
    // Consume all rolls in source order even when an earlier gate failed.
    let passed = true;
    for (const chance of entry.runtimeScan.probabilities ?? [entry.probability]) {
      if (random() * 100 > chance || chance <= 0) passed = false;
    }
    return passed;
  };
  let newContent = activated.filter(propagates);
  const admit = (entry: WorldBookEntry, pass: number) => {
    activated.push(entry);
    activatedUids.add(entry.uid);
    activationProvenanceById.set(entry.id, entry.constant ? { origin: "constant" } : keywordProvenance(entry, pass, state));
    firstTriggeredForBookById.set(entry.id, !triggeredBooks.has(entry.world_book_id));
    triggeredBooks.add(entry.world_book_id);
    if (order) discover(entry);
    if (propagates(entry)) newContent.push(entry);
  };

  for (let pass = 0; pass <= maxPasses; pass++) {
    const scanNative = pass === 0 || newContent.some(chunk => chunk.content.length > 0);
    if (pass > 0) {
      if (newContent.length === 0) break;
      for (const chunk of newContent) {
        const scope = chunk.runtimeScan?.sourceOrder !== undefined ? batch : undefined;
        if (!chunk.content || scope?.size === 0) continue;
        matcher.scanChunk(chunk.content, state, scope, {
          kind: "recursive_entry",
          entryId: chunk.id,
        });
      }
      newContent = [];
    }

    let activatedThisPass = false;

    for (const entry of rows) {
      if (!scanNative && entry.runtimeScan?.sourceOrder === undefined) continue;
      if (entry.constant) {
        if (activatedUids.has(entry.uid)) {
          if (pass === 0) discover(entry);
        } else if (passesProbability(entry)) {
          admit(entry, pass);
          activatedThisPass = true;
        }
        continue;
      }
      if (activatedUids.has(entry.uid)) continue;
      if (blockedByCooldown.has(entry.uid)) continue;
      if (pass === 0 && entry.delay_until_recursion) continue;
      // A chat-only source row can retry its original match without seeing recursive text.
      const retryChatMatch = pass > 0 && entry.exclude_recursion;
      if (retryChatMatch && !(hasSourceProbability(entry) && matchedThisTurn.has(entry.uid))) continue;
      if (pass > 0 && entry.vectorized) continue;
      if (entry.key.length === 0) continue;

      if (!retryChatMatch && !matcher.shouldActivate(entry, state)) continue;

      const entryState = getOrInitState(wiState, entry);
      matchedThisTurn.add(entry.uid);

      if (entry.delay > 0 && !delayIncremented.has(entry.uid)) {
        entryState.delayCount++;
        delayIncremented.add(entry.uid);
      }
      if (entry.delay > 0 && entryState.delayCount < entry.delay) continue;

      if (!passesProbability(entry)) continue;

      entryState.active = true;
      entryState.delayCount = 0;
      if (entry.sticky > 0) entryState.stickyLeft = entry.sticky;

      admit(entry, pass);
      activatedThisPass = true;
    }

    if (activatedThisPass && pass > 0) recursionPassesUsed = pass;
    if (!activatedThisPass && (pass > 0 || newContent.length === 0 || pass >= maxPasses)) break;
  }

  return recursionPassesUsed;
}

function getOrInitState(wiState: WiState, entry: WorldBookEntry): WiEntryState {
  if (!wiState[entry.uid]) {
    wiState[entry.uid] = { stickyLeft: 0, cooldownLeft: 0, delayCount: 0, active: false };
  }
  return wiState[entry.uid];
}

function handleNoMatch(state: WiEntryState, entry: WorldBookEntry): void {
  // If was previously active with sticky, let sticky handler deal with it
  if (state.active && state.stickyLeft <= 0) {
    state.active = false;
    state.delayCount = 0;
    if (entry.cooldown > 0) state.cooldownLeft = entry.cooldown;
  }
  // Reset delay count on non-match (must be consecutive)
  if (entry.delay > 0) {
    state.delayCount = 0;
  }
}

/**
 * Apply group logic: entries with the same group_name compete.
 * - group_override: highest priority entry wins
 * - Otherwise: weighted random selection by group_weight
 */
export function applyWorldInfoGroupLogic(
  entries: WorldBookEntry[],
  random: () => number = Math.random,
): WorldBookEntry[] {
  const grouped = new Map<string, WorldBookEntry[]>();
  const ungrouped: WorldBookEntry[] = [];

  for (const entry of entries) {
    if (entry.group_name) {
      const list = grouped.get(entry.group_name) || [];
      list.push(entry);
      grouped.set(entry.group_name, list);
    } else {
      ungrouped.push(entry);
    }
  }

  const result = [...ungrouped];

  for (const [, group] of grouped) {
    if (group.length === 1) {
      result.push(group[0]);
      continue;
    }

    // Check for override entries
    const overrides = group.filter(e => e.group_override);
    if (overrides.length > 0) {
      // Highest priority override wins
      overrides.sort((a, b) => b.priority - a.priority);
      result.push(overrides[0]);
      continue;
    }

    // Weighted random selection
    const totalWeight = group.reduce((sum, e) => sum + (e.group_weight || 1), 0);
    if (totalWeight <= 0) {
      result.push(group[0]);
      continue;
    }

    let roll = random() * totalWeight;
    for (const entry of group) {
      roll -= entry.group_weight || 1;
      if (roll <= 0) {
        result.push(entry);
        break;
      }
    }
  }

  return result;
}

/**
 * Bucket activated entries into WorldInfoCache positions:
 *  0 = before, 1 = after, 2 = AN before, 3 = AN after,
 *  4 = depth-based, 5 = EM before, 6 = EM after, 7 = at-marker,
 *  8 = outlet-only (excluded from all position buckets; surfaces only via {{outlet::name}})
 */
function bucketByPosition(entries: WorldBookEntry[]): WorldInfoCache {
  const cache: WorldInfoCache = {
    before: [],
    after: [],
    anBefore: [],
    anAfter: [],
    depth: [],
    emBefore: [],
    emAfter: [],
    atMarker: [],
    pinnedMarkers: [],
  };

  for (const entry of entries) {
    const content = entry.content;
    if (!hasMeaningfulWorldInfoContent(entry)) continue;
    const role = normalizeRole(entry.role);
    const entryLabel = getWorldInfoEntryLabel(entry);

    switch (entry.position) {
      case 0:
        cache.before.push({ content, role, entryLabel });
        break;
      case 1:
        cache.after.push({ content, role, entryLabel });
        break;
      case 2:
        cache.anBefore.push({ content, role, entryLabel });
        break;
      case 3:
        cache.anAfter.push({ content, role, entryLabel });
        break;
      case 4:
        cache.depth.push({
          content,
          depth: entry.depth,
          role,
          entryLabel,
        });
        break;
      case 5:
        cache.emBefore.push({ content, role, entryLabel });
        break;
      case 6:
        cache.emAfter.push({ content, role, entryLabel });
        break;
      case 7:
        if (typeof entry.wi_marker === "string" && entry.wi_marker.length > 0) {
          // Marker-pinned: splice adjacent to the loom block whose marker
          // matches, instead of joining the legacy {{wi_marker}} pool.
          cache.pinnedMarkers.push({
            content,
            role,
            entryLabel,
            marker: entry.wi_marker,
            side: entry.wi_marker_side === "before" ? "before" : "after",
          });
        } else {
          // Legacy: position-7 entries without a pin join the {{wi_marker}} pool.
          cache.atMarker.push({ content, role, entryLabel });
        }
        break;
      case 8:
        // Outlet-only: not injected at any position; resolved solely via the
        // {{outlet::name}} macro from `activatedEntries`.
        break;
      default:
        // Unknown position — treat as "before"
        cache.before.push({ content, role, entryLabel });
        break;
    }
  }
  return cache;
}

/** Materialize an already-selected entry list into prompt insertion buckets. */
export function materializeWorldInfoCache(entries: WorldBookEntry[]): WorldInfoCache {
  return bucketByPosition(entries);
}

function hasMeaningfulWorldInfoContent(entry: Pick<WorldBookEntry, "content">): boolean {
  return typeof entry.content === "string" && entry.content.trim().length > 0;
}

function getWorldInfoEntryLabel(entry: Pick<WorldBookEntry, "id" | "comment" | "key" | "keysecondary">): string {
  const comment = entry.comment?.trim();
  if (comment) return comment;

  const primaryKeys = entry.key?.map((key) => key.trim()).filter(Boolean) ?? [];
  if (primaryKeys.length > 0) return primaryKeys.join(", ");

  const secondaryKeys = entry.keysecondary?.map((key) => key.trim()).filter(Boolean) ?? [];
  if (secondaryKeys.length > 0) return secondaryKeys.join(", ");

  return `(unnamed entry ${entry.id.slice(0, 8)})`;
}

function normalizeRole(role: string | null): "system" | "user" | "assistant" {
  if (role === "user" || role === "assistant") return role;
  return "system";
}
