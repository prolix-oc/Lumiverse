import { OwnedMacroResultError } from "./macro-interceptor";
import type { WorldBookEntry, WorldInfoScanOptions } from "../types/world-book";
import type { BookSource } from "../services/world-info-sources.service";
import type {
  WorldInfoInterceptorCtxDTO as PublishedWorldInfoInterceptorCtxDTO,
  WorldInfoInterceptorPlacementDTO,
} from "lumiverse-spindle-types";

export type { WorldInfoInterceptorPlacementDTO } from "lumiverse-spindle-types";

export interface WorldInfoInterceptorOutletOnlyPlacementDTO {
  readonly type: "outlet_only";
  readonly slotName?: string;
  readonly ownerData?: Readonly<Record<string, string>>;
}

export type WorldInfoRuntimePlacementDTO = (
  | (WorldInfoInterceptorPlacementDTO & { readonly owned?: true })
  | WorldInfoInterceptorOutletOnlyPlacementDTO
  | {
      readonly type: "preset_block";
      readonly marker: string;
      readonly side: "before" | "after";
      readonly prepend?: boolean;
      readonly last?: true;
      readonly shared?: true;
    }
) & { readonly ownerData?: Readonly<Record<string, string>> };

export interface WorldInfoInterceptorEntryDTO {
  readonly id: string;
  readonly world_book_id: string;
  readonly comment: string;
  readonly disabled: boolean;
  readonly constant: boolean;
  readonly extensions: Readonly<Record<string, unknown>>;
  readonly key: readonly string[];
  readonly keysecondary: readonly string[];
  readonly position: number;
  readonly depth: number;
  readonly role: string | null;
  readonly priority: number;
  readonly outlet_name?: string | null;
  readonly probability: number;
  readonly use_probability: boolean;
  readonly content: string;
  readonly automation_id: string | null;
  readonly selective: boolean;
  readonly selective_logic: number;
  readonly group_name: string;
  readonly group_override: boolean;
  readonly group_weight: number;
  readonly match_whole_words: boolean;
  readonly case_sensitive: boolean;
  readonly use_regex: boolean;
  readonly prevent_recursion: boolean;
  readonly exclude_recursion: boolean;
  readonly delay_until_recursion: boolean;
  readonly exclude_greeting: boolean;
  readonly scan_depth: number | null;
  readonly order_value: number;
  readonly sticky: number;
  readonly cooldown: number;
  readonly delay: number;
  readonly placement?: WorldInfoRuntimePlacementDTO;
  readonly outputOrder?: "selection" | "insertion";
  readonly scan?: WorldInfoScanOptions;
  readonly book_source?: BookSource;
}

export interface WorldInfoInterceptorMessageDTO {
  readonly id: string;
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
  readonly is_user: boolean;
  readonly is_greeting: boolean;
  readonly greeting_index?: number;
  readonly swipe_id: number;
  readonly index_in_chat: number;
}

export interface WorldInfoActivationSettingsDTO {
  /** Default entry scan depth, or null to scan all available messages. */
  readonly globalScanDepth: number | null;
  readonly maxRecursionPasses: number;
}

export interface WorldInfoActivationOverridesDTO {
  readonly disableRecursion?: true;
  readonly sourceTokenBudget?: number;
}

export interface WorldInfoInterceptorCtxDTO extends Pick<PublishedWorldInfoInterceptorCtxDTO, "purpose"> {
  readonly chatId: string;
  readonly characterId: string;
  readonly userId?: string;
  readonly entries: readonly WorldInfoInterceptorEntryDTO[];
  readonly messages: readonly WorldInfoInterceptorMessageDTO[];
  readonly ownsPreset?: true;
  readonly matchedTags?: readonly string[];
  readonly ownedPreset?: {
    readonly id: string;
    readonly metadata: unknown;
    readonly promptVariables: Readonly<Record<string, string | number>>;
    readonly promptVariableDefaults: Readonly<Record<string, string | number>>;
    readonly userName: string;
    readonly charName: string;
    readonly personaText: string;
    readonly model: string;
    readonly frameVariables?: Readonly<Record<string, string>>;
  };
  readonly dryRun?: boolean;
  readonly chatTurn: number;
  readonly chatMetadata: Readonly<Record<string, unknown>>;
  readonly activationSettings: WorldInfoActivationSettingsDTO;
}

export interface WorldInfoInterceptorMutationDTO {
  readonly id: string;
  /** Prompt-local replacement used for final insertion. */
  readonly content?: string;
  /** Prompt-local alternate used only by host selection and token accounting. */
  readonly selectionContent?: string;
  /** Only the preset owner can bind an entry to a preset block. */
  readonly placement?: WorldInfoRuntimePlacementDTO;
  /** Prompt-local output ordering; never changes activation or budget competition. */
  readonly outputOrder?: "selection" | "insertion";
  readonly scan?: WorldInfoScanOptions;
}

export interface WorldInfoInterceptorResultDTO {
  readonly additionalEntries?: readonly WorldInfoInterceptorEntryDTO[];
  readonly disabled?: readonly string[];
  readonly enabled?: readonly string[];
  readonly forced?: readonly string[];
  readonly mutated?: readonly WorldInfoInterceptorMutationDTO[];
  readonly captured?: readonly string[];
  readonly notifyOnMatch?: readonly { readonly id: string; readonly tag: string }[];
  readonly activationOverrides?: WorldInfoActivationOverridesDTO;
}

export interface WorldInfoInterceptorChainResult {
  readonly additionalEntries?: readonly WorldBookEntry[];
  readonly additionalBookSources?: ReadonlyMap<string, BookSource>;
  readonly entries: WorldBookEntry[];
  readonly captureRequests: Map<string, Set<string>>;
  readonly notifyMatches?: (matchedIds: ReadonlySet<string>) => Promise<void>;
  readonly activationOverrides: WorldInfoActivationOverridesDTO;
  readonly selectionContentByEntryId: ReadonlyMap<string, string>;
  readonly placementByEntryId: ReadonlyMap<
    string,
    WorldInfoRuntimePlacementDTO
  >;
  readonly insertionOrderByEntryId: ReadonlyMap<string, string>;
}

export class WorldInfoCandidateError extends Error {
  constructor(field: string) { super(`Invalid prompt-local world info field: ${field}`); this.name = 'WorldInfoCandidateError'; }
}

function promptLocalEntry(value: WorldInfoInterceptorEntryDTO, extensionId: string, chatId: string): WorldBookEntry {
  if (!value || typeof value.id !== 'string' || !value.id) throw new WorldInfoCandidateError('id');
  for (const key of ['content', 'comment', 'group_name'] as const) if (typeof value[key] !== 'string') throw new WorldInfoCandidateError(key);
  for (const key of ['key', 'keysecondary'] as const) if (!Array.isArray(value[key]) || value[key].some(item => typeof item !== 'string')) throw new WorldInfoCandidateError(key);
  for (const key of ['position', 'depth', 'priority', 'probability', 'selective_logic', 'group_weight', 'order_value', 'sticky', 'cooldown', 'delay'] as const) {
    if (!Number.isFinite(value[key])) throw new WorldInfoCandidateError(key);
  }
  if (value.role !== null && !['system', 'user', 'assistant'].includes(value.role)) throw new WorldInfoCandidateError('role');
  if (value.outlet_name !== undefined && value.outlet_name !== null && typeof value.outlet_name !== 'string') throw new WorldInfoCandidateError('outlet_name');
  if (value.scan_depth !== null && (!Number.isFinite(value.scan_depth) || value.scan_depth < 0)) throw new WorldInfoCandidateError('scan_depth');
  for (const key of ['disabled', 'constant', 'use_probability', 'selective', 'group_override', 'match_whole_words', 'case_sensitive', 'use_regex', 'prevent_recursion', 'exclude_recursion', 'delay_until_recursion', 'exclude_greeting'] as const) {
    if (typeof value[key] !== 'boolean') throw new WorldInfoCandidateError(key);
  }
  const id = JSON.stringify(['spindle', extensionId, chatId, value.id]);
  return {
    id, uid: id, world_book_id: JSON.stringify(['spindle', extensionId, chatId]),
    folder: '', tags: [], outlet_name: typeof value.outlet_name === 'string' ? value.outlet_name : null, wi_marker: null, wi_marker_side: null,
    content: value.content, comment: value.comment, key: [...value.key], keysecondary: [...value.keysecondary],
    position: value.position, depth: value.depth, role: value.role, priority: value.priority,
    order_value: value.order_value, disabled: value.disabled, constant: value.constant,
    probability: value.probability, use_probability: value.use_probability,
    selective: value.selective, selective_logic: value.selective_logic,
    group_name: value.group_name, group_override: value.group_override, group_weight: value.group_weight,
    match_whole_words: value.match_whole_words, case_sensitive: value.case_sensitive, use_regex: value.use_regex,
    prevent_recursion: value.prevent_recursion, exclude_recursion: value.exclude_recursion,
    delay_until_recursion: value.delay_until_recursion, exclude_greeting: value.exclude_greeting,
    scan_depth: value.scan_depth, sticky: value.sticky, cooldown: value.cooldown, delay: value.delay,
    automation_id: value.automation_id, extensions: { ...value.extensions },
    vectorized: false, vector_index_status: 'not_enabled', vector_indexed_at: null, vector_index_error: null,
    revision: 0, created_at: 0, updated_at: 0,
  };
}

function normalizeScan(scan: WorldInfoScanOptions, ownsPreset: boolean): WorldInfoScanOptions {
  if (!scan || typeof scan !== "object" || Array.isArray(scan)) throw new WorldInfoCandidateError("scan");
  const { excludeGreeting, messageStart, primaryKeys, secondaryGroups, excludedGroups, matchWholeWords, regexLiterals, literalMode } = scan;
  const sourceOrder = ownsPreset ? scan.sourceOrder : undefined;
  const probabilities = sourceOrder !== undefined ? scan.probabilities : undefined;
  const priority = sourceOrder !== undefined ? scan.priority : undefined;
  const excludeRecursion = sourceOrder !== undefined ? scan.excludeRecursion : undefined;
  if (priority !== undefined && !Number.isSafeInteger(priority)) throw new WorldInfoCandidateError("priority");
  if (excludeRecursion !== undefined && excludeRecursion !== true) throw new WorldInfoCandidateError("excludeRecursion");
  if (probabilities !== undefined && (!Array.isArray(probabilities) || !probabilities.length ||
      !probabilities.every(value => Number.isFinite(value) && value >= 0 && value <= 100))) {
    throw new WorldInfoCandidateError("probabilities");
  }
  if (sourceOrder !== undefined && (!Number.isSafeInteger(sourceOrder) || sourceOrder < 0)) {
    throw new WorldInfoCandidateError("sourceOrder");
  }
  if (matchWholeWords !== undefined && typeof matchWholeWords !== "boolean") throw new WorldInfoCandidateError("matchWholeWords");
  if (literalMode !== undefined && literalMode !== "risu") throw new WorldInfoCandidateError("literalMode");
  if (excludeGreeting !== undefined && typeof excludeGreeting !== "boolean") throw new WorldInfoCandidateError("excludeGreeting");
  if (messageStart !== undefined && !Number.isSafeInteger(messageStart)) throw new WorldInfoCandidateError("messageStart");
  if (regexLiterals !== undefined && typeof regexLiterals !== "boolean") throw new WorldInfoCandidateError("regexLiterals");
  if (primaryKeys !== undefined && (!Array.isArray(primaryKeys) || primaryKeys.some(key => typeof key !== "string" || !key))) {
    throw new WorldInfoCandidateError("primaryKeys");
  }
  if (secondaryGroups !== undefined && (!Array.isArray(secondaryGroups) ||
    secondaryGroups.some(group => !Array.isArray(group) || !group.length || group.some(key => typeof key !== "string" || !key)))) {
    throw new WorldInfoCandidateError("secondaryGroups");
  }
  if (excludedGroups !== undefined && (!Array.isArray(excludedGroups) ||
    excludedGroups.some(group => !group || !Array.isArray(group.keys) ||
      group.keys.some((key: unknown) => typeof key !== "string" || !key) ||
      (group.all !== undefined && typeof group.all !== "boolean")))) {
    throw new WorldInfoCandidateError("excludedGroups");
  }
  return {
    ...(sourceOrder !== undefined ? { sourceOrder } : {}),
    ...(probabilities ? { probabilities: probabilities.slice() } : {}),
    ...(sourceOrder !== undefined && scan.preventRecursion === true ? { preventRecursion: true } : {}),
    ...(excludeRecursion ? { excludeRecursion } : {}),
    ...(priority !== undefined ? { priority } : {}),
    excludeGreeting, messageStart, literalMode, regexLiterals, matchWholeWords,
    excludedGroups: excludedGroups?.map(({ keys, all }) => ({ keys: [...keys], all })),
    primaryKeys: primaryKeys?.slice(), secondaryGroups: secondaryGroups?.map(group => [...group]),
  };
}

function normalizePlacement(
  value: unknown,
  ownsPreset: boolean,
): WorldInfoRuntimePlacementDTO | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  // Routing data belongs to the selected entry even when it also has a normal insertion point.
  const data = ownsPreset ? candidate.ownerData : undefined;
  if (data !== undefined && (!data || typeof data !== "object" ||
      Array.isArray(data) || Object.values(data).some(value => typeof value !== "string"))) {
    throw new WorldInfoCandidateError("ownerData");
  }
  const routing = data ? { ownerData: { ...data } as Record<string, string> } : {};
  if (candidate.type === "preset_block" &&
    typeof candidate.marker === "string" && /^[a-z0-9_]{1,64}$/i.test(candidate.marker) &&
    (candidate.side === "before" || candidate.side === "after")) {
    return {
      type: "preset_block", marker: candidate.marker, side: candidate.side,
      ...routing,
      ...(candidate.prepend === true ? { prepend: true } : {}),
      ...(candidate.last === true ? { last: true } : {}),
      ...(candidate.shared === true ? { shared: true } : {}),
    };
  }
  if (candidate.type === "outlet_only") {
    const slotName = ownsPreset ? candidate.slotName : undefined;
    return {
      type: "outlet_only",
      ...(typeof slotName === "string" && slotName ? { slotName } : {}),
      ...routing,
    };
  }
  if (
    candidate.type !== "chat_depth" ||
    (candidate.role !== "system" &&
      candidate.role !== "user" &&
      candidate.role !== "assistant") ||
    (candidate.direction !== "from_start" &&
      candidate.direction !== "from_end") ||
    typeof candidate.depth !== "number" ||
    !Number.isFinite(candidate.depth) ||
    !Number.isInteger(candidate.depth) ||
    candidate.depth < 0
  ) {
    return null;
  }
  return {
    type: "chat_depth",
    ...routing,
    role: candidate.role,
    depth: candidate.depth,
    direction: candidate.direction,
  };
}

function projectPlacement(
  placement: WorldInfoRuntimePlacementDTO | undefined,
  ownsPreset: boolean,
): Pick<WorldInfoInterceptorEntryDTO, "placement"> {
  if (!placement) return {};
  if (ownsPreset) return { placement };
  if (placement.type === "preset_block") return {};
  if (placement.type === "outlet_only") return { placement: { type: "outlet_only" } };
  const { ownerData, owned, ...publicPlacement } = placement;
  return { placement: publicPlacement };
}

export interface WorldInfoInterceptor {
  extensionId: string;
  extensionIdentifier?: string;
  userId?: string | null;
  priority: number;
  handler: (
    ctx: WorldInfoInterceptorCtxDTO
  ) => Promise<WorldInfoInterceptorResultDTO | void>;
}

export class WorldInfoInterceptorChain {
  private handlers: WorldInfoInterceptor[] = [];

  register(handler: WorldInfoInterceptor): () => void {
    this.handlers.push(handler);
    this.handlers.sort((a, b) => a.priority - b.priority);

    return () => {
      const idx = this.handlers.indexOf(handler);
      if (idx !== -1) this.handlers = this.handlers.toSpliced(idx, 1);
    };
  }

  unregisterByExtension(extensionId: string): void {
    this.handlers = this.handlers.filter((h) => h.extensionId !== extensionId);
  }

  async run(
    entries: readonly WorldBookEntry[],
    { ownerMessages, ...ctx }: Omit<WorldInfoInterceptorCtxDTO, "entries" | "ownsPreset" | "ownedPreset" | "matchedTags"> & {
      ownerMessages?: readonly WorldInfoInterceptorMessageDTO[];
    },
    userId?: string | null,
    bookSourceMap?: ReadonlyMap<string, BookSource>,
    presetOwnerIdentifier?: string,
    ownedPreset?: WorldInfoInterceptorCtxDTO["ownedPreset"],
  ): Promise<WorldInfoInterceptorChainResult> {
    if (this.handlers.length === 0) {
      return {
        entries: [...entries],
        captureRequests: new Map(),
        activationOverrides: {},
        selectionContentByEntryId: new Map(),
        placementByEntryId: new Map(),
        insertionOrderByEntryId: new Map(),
      };
    }

    const placementByEntryId = new Map<
      string,
      WorldInfoRuntimePlacementDTO
    >();
    const insertionOrderByEntryId = new Map<string, string>();
    const additionalBookSources = new Map<string, BookSource>();
    const scanById = new Map<string, WorldInfoScanOptions>();
    const sourceEntries = [...entries];
    const buildDto = (
      src: readonly WorldBookEntry[],
      ownsPreset: boolean,
    ): WorldInfoInterceptorEntryDTO[] =>
      src.map((e) => ({
        id: e.id,
        world_book_id: e.world_book_id,
        comment: e.comment,
        disabled: e.disabled,
        constant: e.constant,
        extensions: e.extensions ?? {},
        key: e.key,
        keysecondary: e.keysecondary,
        position: e.position,
        depth: e.depth,
        role: e.role,
        priority: e.priority,
        outlet_name: e.outlet_name,
        probability: e.probability,
        use_probability: e.use_probability,
        content: e.content,
        automation_id: e.automation_id,
        selective: e.selective,
        selective_logic: e.selective_logic,
        group_name: e.group_name,
        group_override: e.group_override,
        group_weight: e.group_weight,
        match_whole_words: e.match_whole_words,
        case_sensitive: e.case_sensitive,
        use_regex: e.use_regex,
        prevent_recursion: e.prevent_recursion,
        exclude_recursion: e.exclude_recursion,
        delay_until_recursion: e.delay_until_recursion,
        exclude_greeting: e.exclude_greeting,
        scan_depth: e.scan_depth,
        order_value: e.order_value,
        sticky: e.sticky,
        cooldown: e.cooldown,
        delay: e.delay,
        ...(e.runtimeScan ? { scan: e.runtimeScan } : {}),
        ...projectPlacement(placementByEntryId.get(e.id), ownsPreset),
        ...(insertionOrderByEntryId.has(e.id)
          ? { outputOrder: "insertion" as const }
          : {}),
        book_source: additionalBookSources.get(e.world_book_id) ?? bookSourceMap?.get(e.world_book_id),
      }));

    const disabledByChain = new Set<string>();
    const enabledByChain = new Set<string>();
    const forcedByChain = new Set<string>();
    const contentOverrides = new Map<string, string>();
    const captureRequests = new Map<string, Set<string>>();
    const candidateIds = new Set(entries.map((entry) => entry.id));
    const selectionContentByEntryId = new Map<string, string>();
    let disableRecursion = false;
    let sourceTokenBudget: number | undefined;
    let notifyMatches: WorldInfoInterceptorChainResult["notifyMatches"];

    let working: WorldBookEntry[] = [...entries];

    const rebuildWorking = (): WorldBookEntry[] =>
      sourceEntries.map((e) => {
        const isDisabled = disabledByChain.has(e.id);
        const wantsEnable = !isDisabled && enabledByChain.has(e.id) && e.disabled;
        const wantsForce = !isDisabled && forcedByChain.has(e.id);
        const newContent = contentOverrides.get(e.id);
        const scan = scanById.get(e.id);
        if (!isDisabled && !wantsEnable && !wantsForce && newContent === undefined && !scan) {
          return e;
        }
        return {
          ...e,
          ...(scan ? {
            runtimeScan: scan,
            ...(scan.probabilities ? { use_probability: true } : {}),
            ...(scan.sourceOrder !== undefined && scan.regexLiterals ? { use_regex: true } : {}),
            ...(scan.preventRecursion ? { prevent_recursion: true } : {}),
            ...(scan.excludeRecursion ? { exclude_recursion: true } : {}),
            priority: scan.priority ?? e.priority,
            exclude_greeting: scan.excludeGreeting ?? e.exclude_greeting,
            match_whole_words: scan.matchWholeWords ?? e.match_whole_words,
            ...(scan.primaryKeys ? { key: [...scan.primaryKeys] } : {}),
            ...(scan.secondaryGroups ? { keysecondary: scan.secondaryGroups.flat(), selective: scan.secondaryGroups.length > 0 } : {}),
          } : {}),
          ...(isDisabled ? { disabled: true } : {}),
          ...(wantsEnable ? { disabled: false } : {}),
          ...(wantsForce ? { constant: true, ...(scan?.sourceOrder !== undefined ? { use_probability: false } : {}) } : {}),
          ...(newContent !== undefined ? { content: newContent } : {}),
        };
      });

    for (const handler of this.handlers) {
      if (handler.userId && handler.userId !== userId) continue;
      const ownsPreset = !!presetOwnerIdentifier && handler.extensionIdentifier === presetOwnerIdentifier;
      try {
        const result = await handler.handler({
          ...ctx,
          ...(ownsPreset ? { ownsPreset: true } : {}),
          ...(ownsPreset && ownedPreset ? { ownedPreset } : {}),
          ...(ownsPreset && ownerMessages ? { messages: ownerMessages, chatTurn: ownerMessages.length } : {}),
          entries: buildDto(working, ownsPreset),
          activationSettings: {
            globalScanDepth: ctx.activationSettings.globalScanDepth,
            maxRecursionPasses: disableRecursion
              ? 0
              : ctx.activationSettings.maxRecursionPasses,
          },
        });
        const supplied = result?.additionalEntries ?? [];
        const additional = supplied.map(entry => promptLocalEntry(entry, handler.extensionId, ctx.chatId));
        const localIds = new Map(supplied.map((entry, index) => [entry.id, additional[index]!.id]));
        if (supplied.some(entry => candidateIds.has(entry.id))) throw new WorldInfoCandidateError('ambiguous id');
        const resolveId = (id: string) => localIds.get(id) ?? id;
        const addedIds = new Set<string>();
        for (const entry of additional) {
          if (candidateIds.has(entry.id) || addedIds.has(entry.id)) throw new WorldInfoCandidateError('duplicate id');
          addedIds.add(entry.id);
        }
        for (const entry of additional) {
          candidateIds.add(entry.id); sourceEntries.push(entry); additionalBookSources.set(entry.world_book_id, 'chat');
        }
        const disabledList = (result?.disabled ?? []).map(resolveId);
        const enabledList = (result?.enabled ?? []).map(resolveId);
        const forcedList = (result?.forced ?? []).map(resolveId);
        const mutatedList = (result?.mutated ?? []).map(mutation => ({ ...mutation, id: resolveId(mutation.id) }));
        if (ownsPreset && ctx.purpose === "prompt" && !ctx.dryRun && result?.notifyOnMatch !== undefined) {
          if (!Array.isArray(result.notifyOnMatch)) throw new WorldInfoCandidateError("notifyOnMatch");
          const requested = result.notifyOnMatch.map(item => {
            if (typeof item?.id !== "string" || typeof item.tag !== "string") {
              throw new WorldInfoCandidateError("notifyOnMatch");
            }
            return { id: resolveId(item.id), tag: item.tag };
          }).filter(item => candidateIds.has(item.id));
          if (requested.length) {
            notifyMatches = async ids => {
              const matchedTags = requested.filter(item => ids.has(item.id)).map(item => item.tag);
              if (!matchedTags.length) return;
              try {
                await handler.handler({ ...ctx, ownsPreset: true, matchedTags, messages: [], entries: [], chatMetadata: {} });
              } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                throw new OwnedMacroResultError(presetOwnerIdentifier!, `World info matches: ${detail}`);
              }
            };
          }
        }
        const capturedList = result?.captured?.map(resolveId);
        if (capturedList !== undefined) {
          const requested = captureRequests.get(handler.extensionId) ?? new Set<string>();
          for (const id of capturedList) {
            if (candidateIds.has(id)) requested.add(id);
          }
          captureRequests.set(handler.extensionId, requested);
        }
        const activationOverrides = result?.activationOverrides;
        const disablesRecursion = activationOverrides?.disableRecursion === true;
        if (ownsPreset && activationOverrides?.sourceTokenBudget !== undefined) {
          const limit = activationOverrides.sourceTokenBudget;
          if (!Number.isSafeInteger(limit) || limit < 0) throw new WorldInfoCandidateError("sourceTokenBudget");
          sourceTokenBudget = limit;
        }
        if (
          disabledList.length === 0 &&
          enabledList.length === 0 &&
          forcedList.length === 0 &&
          mutatedList.length === 0 &&
          additional.length === 0 &&
          !disablesRecursion
        ) {
          continue;
        }

        for (const id of disabledList) disabledByChain.add(id);
        for (const id of enabledList) enabledByChain.add(id);
        for (const id of forcedList) forcedByChain.add(id);
        for (const m of mutatedList) {
          if (!candidateIds.has(m.id)) continue;
          if (m.content !== undefined) contentOverrides.set(m.id, m.content);
          if (m.selectionContent !== undefined) {
            selectionContentByEntryId.set(m.id, m.selectionContent);
          }
          if (m.scan !== undefined) scanById.set(m.id, normalizeScan(m.scan, ownsPreset));
          const placement = normalizePlacement(m.placement, ownsPreset);
          if (placement && (placement.type !== "preset_block" || ownsPreset)) {
            placementByEntryId.set(m.id, ownsPreset && placement.type === "chat_depth"
              ? { ...placement, owned: true }
              : placement);
          }
          if (m.outputOrder === "insertion") {
            insertionOrderByEntryId.set(m.id, handler.extensionId);
          } else if (m.outputOrder === "selection") {
            insertionOrderByEntryId.delete(m.id);
          }
        }
        disableRecursion ||= disablesRecursion;

        if (
          disabledList.length > 0 ||
          enabledList.length > 0 ||
          forcedList.length > 0 ||
          mutatedList.length > 0
          || additional.length > 0
        ) {
          working = rebuildWorking();
        }
      } catch (err) {
        if (ownsPreset) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new OwnedMacroResultError(presetOwnerIdentifier, `World info: ${detail}`);
        }
        if (err instanceof WorldInfoCandidateError) throw err;
        console.error(
          `[Spindle] World-info interceptor error from ${handler.extensionId}: ${err instanceof Error ? err.message : String(err)}`
        );
        if (err instanceof Error && err.stack) {
          console.error(err.stack);
        }
      }
    }

    return {
      additionalBookSources,
      additionalEntries: sourceEntries.slice(entries.length),
      entries: working,
      captureRequests,
      ...(notifyMatches ? { notifyMatches } : {}),
      activationOverrides: {
        ...(disableRecursion ? { disableRecursion: true as const } : {}),
        ...(sourceTokenBudget !== undefined ? { sourceTokenBudget } : {}),
      },
      selectionContentByEntryId,
      placementByEntryId,
      insertionOrderByEntryId,
    };
  }

  get count(): number {
    return this.handlers.length;
  }
}

export const worldInfoInterceptorChain = new WorldInfoInterceptorChain();
