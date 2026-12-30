import { Hono } from "hono";
import * as svc from "../services/world-books.service";
import * as charSvc from "../services/characters.service";
import * as chatsSvc from "../services/chats.service";
import * as embeddingsSvc from "../services/embeddings.service";
import * as personasSvc from "../services/personas.service";
import * as settingsSvc from "../services/settings.service";
import { parsePagination } from "../services/pagination";
import { REVALIDATE_PRIVATE, ifNoneMatchSatisfies } from "../utils/http-cache";
import {
  collectVectorActivatedWorldInfoDetailed,
  getWorldInfoVectorQueryDetails,
  mergeActivatedWorldInfoEntries,
} from "../services/prompt-assembly.service";
import {
  collectWorldInfoSources,
  resolveWorldInfoCharacters,
} from "../services/world-info-sources.service";
import { activateWorldInfo, type WiState, type WorldInfoSettings } from "../services/world-info-activation.service";
import type { WorldBookEntry } from "../types/world-book";
import { makeAssistantCharacter } from "../types/character";
import { safeFetch, SSRFError } from "../utils/safe-fetch";
import { rewriteBotBooruUrl } from "../utils/botbooru";
import { getCharacterWorldBookIds, setCharacterWorldBookIds } from "../utils/character-world-books";
import { loadWorldBookVectorSettings } from "../services/world-book-vector-settings.service";
import { preparedZipDownloads, zipDownloadResponse } from "../utils/zip-download";

const MAX_IMPORT_RESPONSE_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_BULK_WORLD_BOOKS = 1000;
const WORLD_BOOK_EXPORT_FORMATS: svc.WorldBookExportFormat[] = ["lumiverse", "character_book", "sillytavern"];
const worldBookExports = preparedZipDownloads<{ ids: string[]; format: svc.WorldBookExportFormat }>("/api/v1/world-books/bulk-export");

function parseBulkWorldBookIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BULK_WORLD_BOOKS) return null;
  return value.every((id) => typeof id === "string") ? value : null;
}

function isWorldBookExportFormat(value: unknown): value is svc.WorldBookExportFormat {
  return typeof value === "string" && WORLD_BOOK_EXPORT_FORMATS.includes(value as svc.WorldBookExportFormat);
}

function parseBulkWorldBookExportFormat(value: unknown): svc.WorldBookExportFormat | null {
  if (value === undefined) return "lumiverse";
  return isWorldBookExportFormat(value) ? value : null;
}


const app = new Hono();

type DiagnosticVectorHitOutcomeCode =
  | "injected_vector"
  | "already_keyword"
  | "blocked_by_group"
  | "blocked_by_min_priority"
  | "blocked_by_max_entries"
  | "blocked_by_token_budget"
  | "deduplicated"
  | "blocked_during_final_assembly"
  | "trimmed_by_top_k"
  | "rejected_by_rerank_cutoff"
  | "rejected_by_similarity_threshold";

interface DiagnosticVectorHitOutcome {
  code: DiagnosticVectorHitOutcomeCode;
  label: string;
  reason: string;
}

type VectorHitEntry = Awaited<ReturnType<typeof collectVectorActivatedWorldInfoDetailed>>["candidateTrace"][number];
type VectorTraceEntry = Awaited<ReturnType<typeof collectVectorActivatedWorldInfoDetailed>>["candidateTrace"][number];

function formatDiagnosticMetric(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(3) : "0.000";
}

function buildRerankLead(options: {
  rerankRank?: number | null;
  finalScore?: number | null;
  distance?: number | null;
}): string {
  const score = typeof options.finalScore === "number" && Number.isFinite(options.finalScore)
    ? `rerank ${formatDiagnosticMetric(options.finalScore)}`
    : null;
  const distance = typeof options.distance === "number" && Number.isFinite(options.distance)
    ? `distance ${formatDiagnosticMetric(options.distance)}`
    : null;
  const metrics = [score, distance].filter((value): value is string => Boolean(value));
  const metricText = metrics.length > 0 ? ` (${metrics.join(", ")})` : "";
  if (typeof options.rerankRank === "number" && Number.isFinite(options.rerankRank)) {
    return `It ranked #${options.rerankRank} after reranking${metricText}.`;
  }
  return `This candidate was pulled from vector search${metricText}.`;
}

function buildDiagnosticVectorOutcome(
  code: DiagnosticVectorHitOutcomeCode,
  options: {
    entry?: WorldBookEntry;
    maxActivatedEntries?: number;
    minPriority?: number;
    conflictingEntry?: WorldBookEntry;
    conflictingSource?: "keyword" | "vector";
    keptEntryComment?: string;
    dedupTier?: "exact" | "near-exact" | "fuzzy";
    rerankRank?: number | null;
    finalScore?: number | null;
    distance?: number | null;
    topK?: number;
    rerankCutoff?: number;
    similarityThreshold?: number;
  } = {},
): DiagnosticVectorHitOutcome {
  const rerankLead = buildRerankLead({
    rerankRank: options.rerankRank,
    finalScore: options.finalScore,
    distance: options.distance,
  });
  switch (code) {
    case "injected_vector":
      return {
        code,
        label: "Made final prompt",
        reason: `${rerankLead} It survived final prompt assembly as a vector-activated entry.`,
      };
    case "already_keyword":
      return {
        code,
        label: "Already keyword-active",
        reason: `${rerankLead} The same entry was already activated by keyword logic, so vector retrieval did not add a second copy.`,
      };
    case "blocked_by_group": {
      const conflicting = options.conflictingEntry?.comment?.trim() || "another entry";
      const source = options.conflictingSource === "vector" ? "another vector hit" : "keyword activation";
      const groupName = options.entry?.group_name?.trim() || "this mutually exclusive group";
      return {
        code,
        label: "Blocked by group rule",
        reason: `${rerankLead} ${groupName} was already occupied by "${conflicting}" via ${source}.`,
      };
    }
    case "blocked_by_min_priority":
      return {
        code,
        label: "Below minimum priority",
        reason: `${rerankLead} Its priority (${options.entry?.priority ?? 0}) is below the current World Info minimum priority (${options.minPriority ?? 0}).`,
      };
    case "blocked_by_max_entries":
      return {
        code,
        label: "No room under entry cap",
        reason: `${rerankLead} The final World Info list had already reached the ${options.maxActivatedEntries ?? 0}-entry cap before this entry could be added.`,
      };
    case "blocked_by_token_budget":
      return {
        code,
        label: "No room under token budget",
        reason: `${rerankLead} Adding it would have pushed the World Info prompt past the current token budget, so earlier entries kept the room.`,
      };
    case "deduplicated": {
      const kept = options.keptEntryComment?.trim() || "another entry";
      const tier = options.dedupTier === "exact"
        ? "exact duplicate"
        : options.dedupTier === "near-exact"
          ? "near-exact duplicate"
          : "fuzzy duplicate";
      return {
        code,
        label: "Removed as duplicate",
        reason: `${rerankLead} It initially made the merged set, but it was removed as a ${tier} of "${kept}".`,
      };
    }
    case "trimmed_by_top_k":
      return {
        code,
        label: "Outside returned top-k",
        reason: `${rerankLead} It cleared the rerank cutoff, but only the top ${options.topK ?? 0} reranked candidates are kept in the shortlist shown here.`,
      };
    case "rejected_by_rerank_cutoff":
      return {
        code,
        label: "Below rerank cutoff",
        reason: `It was pulled from vector search (rerank ${formatDiagnosticMetric(options.finalScore)}, distance ${formatDiagnosticMetric(options.distance)}), but the rerank score stayed below the current cutoff (${formatDiagnosticMetric(options.rerankCutoff)}).`,
      };
    case "rejected_by_similarity_threshold":
      return {
        code,
        label: "Above similarity threshold",
        reason: `It was pulled from vector search at distance ${formatDiagnosticMetric(options.distance)}, but that exceeded the current similarity threshold (${formatDiagnosticMetric(options.similarityThreshold)}), so reranking never got a chance to keep it.`,
      };
    case "blocked_during_final_assembly":
    default:
      return {
        code: "blocked_during_final_assembly",
        label: "Lost during final assembly",
        reason: `${rerankLead} Later prompt-assembly rules still left no room for it in the final World Info list.`,
      };
  }
}

function traceDiagnosticVectorHitOutcomes(
  vectorEntries: VectorHitEntry[],
  dispositions: ReturnType<typeof mergeActivatedWorldInfoEntries>["vectorDispositions"],
  settingsInput?: Partial<WorldInfoSettings>,
): Map<string, DiagnosticVectorHitOutcome> {
  const outcomes = new Map<string, DiagnosticVectorHitOutcome>();

  for (const item of vectorEntries) {
    const disposition = dispositions.get(item.entry.id);
    const common = {
      entry: item.entry,
      rerankRank: item.rerankRank,
      finalScore: item.finalScore,
      distance: item.distance,
    };
    switch (disposition?.code) {
      case "activated":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("injected_vector", common));
        break;
      case "already_keyword":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("already_keyword", common));
        break;
      case "blocked_by_min_priority":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("blocked_by_min_priority", {
          ...common,
          minPriority: settingsInput?.minPriority,
        }));
        break;
      case "blocked_by_group":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("blocked_by_group", {
          ...common,
          conflictingEntry: disposition.conflictingEntry,
          conflictingSource: disposition.conflictingSource,
        }));
        break;
      case "blocked_by_max_entries":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("blocked_by_max_entries", {
          ...common,
          maxActivatedEntries: settingsInput?.maxActivatedEntries,
        }));
        break;
      case "blocked_by_token_budget":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("blocked_by_token_budget", common));
        break;
      case "deduplicated":
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("deduplicated", {
          ...common,
          keptEntryComment: disposition.dedupRecord?.keptEntryComment,
          dedupTier: disposition.dedupRecord?.tier,
        }));
        break;
      default:
        outcomes.set(item.entry.id, buildDiagnosticVectorOutcome("blocked_during_final_assembly", common));
        break;
    }
  }

  return outcomes;
}

function resolveDiagnosticVectorTraceOutcome(
  item: VectorTraceEntry,
  shortlistedOutcomes: Map<string, DiagnosticVectorHitOutcome>,
  options: {
    topK: number;
    rerankCutoff: number;
    similarityThreshold: number;
  },
): DiagnosticVectorHitOutcome {
  if (item.retrievalStage === "rejected_by_similarity_threshold") {
    return buildDiagnosticVectorOutcome("rejected_by_similarity_threshold", {
      entry: item.entry,
      distance: item.distance,
      similarityThreshold: options.similarityThreshold,
    });
  }

  if (item.retrievalStage === "rejected_by_rerank_cutoff") {
    return buildDiagnosticVectorOutcome("rejected_by_rerank_cutoff", {
      entry: item.entry,
      distance: item.distance,
      finalScore: item.finalScore,
      rerankCutoff: options.rerankCutoff,
    });
  }

  if (item.retrievalStage === "trimmed_by_top_k") {
    return buildDiagnosticVectorOutcome("trimmed_by_top_k", {
      entry: item.entry,
      rerankRank: item.rerankRank,
      finalScore: item.finalScore,
      distance: item.distance,
      topK: options.topK,
    });
  }

  return shortlistedOutcomes.get(item.entry.id) ?? buildDiagnosticVectorOutcome("blocked_during_final_assembly", {
    entry: item.entry,
    rerankRank: item.rerankRank,
    finalScore: item.finalScore,
    distance: item.distance,
  });
}

app.get("/", (c) => {
  const userId = c.get("userId");
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"));

  // ETag off a cheap list signature so re-opening the Lorebook tab returns 304
  // (no body) until a book or any entry changes.
  const sig = svc.getWorldBookListSignature(userId);
  const etag = `"wb-list-${sig.count}-${sig.maxUpdatedAt}-${pagination.limit}-${pagination.offset}"`;
  if (ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": REVALIDATE_PRIVATE } });
  }
  c.header("ETag", etag);
  c.header("Cache-Control", REVALIDATE_PRIVATE);
  return c.json(svc.listWorldBooks(userId, pagination));
});

app.get("/catalog", async (c) => c.json(await svc.listLorebookCatalog(
  c.get("userId"), c.req.query("search") ?? "", parsePagination(c.req.query("limit"), c.req.query("offset")),
)));

app.post("/", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  if (!body.name) return c.json({ error: "name is required" }, 400);
  return c.json(svc.createWorldBook(userId, body), 201);
});

app.get("/:id", (c) => {
  const userId = c.get("userId");
  const book = svc.getWorldBook(userId, c.req.param("id"));
  if (!book) return c.json({ error: "Not found" }, 404);
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"));

  // book.updated_at is bumped on any entry mutation (touchWorldBook), and the
  // entries signature covers count/content; together they version the embedded
  // entries page so an unchanged book+page returns 304 without re-serializing.
  const sig = svc.getWorldBookEntriesSignature(book.id);
  const etag = `"wb-${book.id}-${book.updated_at}-${sig.count}-${sig.maxUpdatedAt}-${sig.revisionSum}-${pagination.limit}-${pagination.offset}"`;
  if (ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": REVALIDATE_PRIVATE } });
  }
  c.header("ETag", etag);
  c.header("Cache-Control", REVALIDATE_PRIVATE);
  const entries = svc.listEntriesPaginated(userId, book.id, pagination);
  return c.json({ ...book, entries });
});

app.get("/:id/export", (c) => {
  const userId = c.get("userId");
  const formatValue = c.req.query("format") || "lumiverse";
  if (!isWorldBookExportFormat(formatValue)) {
    return c.json({ error: `Invalid format. Must be one of: ${WORLD_BOOK_EXPORT_FORMATS.join(", ")}` }, 400);
  }
  const format = formatValue;
  const result = svc.exportWorldBook(userId, c.req.param("id"), format);
  if (!result) return c.json({ error: "Not found" }, 404);
  return c.json(result);
});

app.post("/bulk-delete", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ ids?: unknown }>().catch(() => null);
  const ids = body ? parseBulkWorldBookIds(body.ids) : null;
  if (!ids) return c.json({ error: "ids must be a non-empty array of strings" }, 400);

  const result = await svc.bulkDeleteWorldBooks(userId, ids);
  return c.json({ deleted: result.deleted });
});

async function exportWorldBooks(c: import("hono").Context, prepare: boolean) {
  const userId = c.get("userId");
  const body = await c.req.json<{ ids?: unknown; format?: unknown }>().catch(() => null);
  const ids = body ? parseBulkWorldBookIds(body.ids) : null;
  if (!ids) return c.json({ error: "ids must be a non-empty array of strings" }, 400);

  const format = parseBulkWorldBookExportFormat(body?.format);
  if (!format) {
    return c.json({ error: `Invalid format. Must be one of: ${WORLD_BOOK_EXPORT_FORMATS.join(", ")}` }, 400);
  }

  const filename = svc.buildWorldBooksExportFilename();
  if (prepare) return c.json(worldBookExports.prepare(userId, filename, { ids, format }));
  return zipDownloadResponse(svc.bulkExportWorldBooks(userId, ids, format, c.req.raw.signal), filename);
}

app.post("/bulk-export", c => exportWorldBooks(c, false));
app.post("/bulk-export/prepare", c => exportWorldBooks(c, true));
app.get("/bulk-export/:downloadId", (c) => {
  const userId = c.get("userId");
  const head = c.req.raw.method === "HEAD";
  const prepared = worldBookExports.get(userId, c.req.param("downloadId"), !head);
  if (!prepared) return c.json({ error: "Export session not found. Prepare the export again." }, 404);
  const { ids, format } = prepared.input;
  return zipDownloadResponse(head ? null : svc.bulkExportWorldBooks(userId, ids, format, c.req.raw.signal), prepared.filename);
});

app.post("/bulk-move-folder", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ ids?: unknown; folder?: unknown }>().catch(() => null);
  const ids = body ? parseBulkWorldBookIds(body.ids) : null;
  if (!ids) return c.json({ error: "ids must be a non-empty array of strings" }, 400);
  if (typeof body?.folder !== "string") return c.json({ error: "folder must be a string" }, 400);

  const result = svc.bulkUpdateWorldBooksFolder(userId, ids, body.folder);
  return c.json({ updated: result.updated });
});

app.post("/folders/rename", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ old_name?: unknown; new_name?: unknown }>().catch(() => null);
  const oldName = typeof body?.old_name === "string" ? body.old_name.trim() : "";
  const newName = typeof body?.new_name === "string" ? body.new_name.trim() : "";
  if (!oldName) return c.json({ error: "old_name is required" }, 400);
  if (!newName) return c.json({ error: "new_name is required" }, 400);

  const updated = svc.renameWorldBookFolder(userId, oldName, newName);
  return c.json({ updated, count: updated.length });
});

app.post("/folders/delete", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ name?: unknown }>().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return c.json({ error: "name is required" }, 400);

  const updated = svc.deleteWorldBookFolder(userId, name);
  return c.json({ updated, count: updated.length });
});

app.put("/:id", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  const book = svc.updateWorldBook(userId, c.req.param("id"), body);
  if (!book) return c.json({ error: "Not found" }, 404);
  return c.json(book);
});

app.delete("/:id", async (c) => {
  const userId = c.get("userId");
  if (!(await svc.deleteWorldBook(userId, c.req.param("id")))) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

app.get("/:id/vector-summary", (c) => {
  const userId = c.get("userId");
  const summary = svc.getWorldBookVectorSummary(userId, c.req.param("id"));
  if (!summary) return c.json({ error: "World book not found" }, 404);
  return c.json(summary);
});

app.post("/:id/semantic-activation", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ enabled?: boolean }>().catch(() => ({} as { enabled?: boolean }));
  if (typeof body.enabled !== "boolean") {
    return c.json({ error: "enabled must be a boolean" }, 400);
  }
  const result = svc.setWorldBookSemanticActivation(userId, c.req.param("id"), body.enabled);
  if (!result) return c.json({ error: "World book not found" }, 404);
  return c.json(result);
});

app.get("/:id/convert-to-vectorized/preview", (c) => {
  const userId = c.get("userId");
  const preview = svc.getConvertToVectorizedPreview(userId, c.req.param("id"));
  if (!preview) return c.json({ error: "World book not found" }, 404);
  return c.json(preview);
});

app.post("/:id/convert-to-vectorized", (c) => {
  const userId = c.get("userId");
  const result = svc.convertToVectorized(userId, c.req.param("id"));
  if (!result) return c.json({ error: "World book not found" }, 404);
  return c.json(result);
});

app.post("/:id/diagnostics", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  const body = await c.req.json<{ chatId?: string }>().catch(() => ({} as { chatId?: string }));
  if (!body.chatId) return c.json({ error: "chatId is required" }, 400);

  const book = svc.getWorldBook(userId, bookId);
  if (!book) return c.json({ error: "World book not found" }, 404);

  const chat = await chatsSvc.getChatAsync(userId, body.chatId);
  if (!chat) return c.json({ error: "Chat not found" }, 404);

  const character = chat.character_id
    ? (await charSvc.getCharacterAsync(userId, chat.character_id))
    : makeAssistantCharacter();
  if (!character) return c.json({ error: "Character not found" }, 404);

  const persona = await personasSvc.resolvePersonaOrDefaultAsync(userId);
  const globalWorldBooks = ((await settingsSvc.getSettingAsync(userId, "globalWorldBooks"))?.value as string[] | undefined) ?? [];
  const chatWorldBookIds = (chat.metadata?.chat_world_book_ids as string[] | undefined) ?? [];
  const messages = chatsSvc.getMessages(userId, chat.id);
  const vectorSummary = svc.getWorldBookVectorSummary(userId, bookId)!;
  const worldInfoCharacters = resolveWorldInfoCharacters(userId, character, chat);
  const attachmentSources = {
    character: worldInfoCharacters.some((sourceCharacter) =>
      getCharacterWorldBookIds(sourceCharacter.extensions).includes(bookId)
    ),
    persona: persona?.attached_world_book_id === bookId,
    global: globalWorldBooks.includes(bookId),
    chat: chatWorldBookIds.includes(bookId),
  };
  const isAttached = attachmentSources.character || attachmentSources.persona || attachmentSources.global || attachmentSources.chat;

  const embeddings = await embeddingsSvc.getEmbeddingConfig(userId);
  const worldBookVectorSettings = loadWorldBookVectorSettings(userId, {
    retrievalTopK: embeddings.retrieval_top_k,
  });
  const worldInfoSettings = ((await settingsSvc.getSettingAsync(userId, "worldInfoSettings"))?.value as Partial<WorldInfoSettings> | undefined) ?? {};
  const queryDetails = await getWorldInfoVectorQueryDetails(
    userId,
    messages,
    chat.id,
    worldInfoSettings,
  );
  const queryPreview = queryDetails.queryPreview;
  const blockerMessages: string[] = [];

  if (!isAttached) {
    blockerMessages.push("This world book is not attached to the active group lorebook scope, active persona, global world books, or this chat's world books.");
  }

  const wiState: WiState = (chat.metadata?.wi_state as WiState) ?? {};
  const wiSources = collectWorldInfoSources(
    userId,
    character,
    persona,
    globalWorldBooks,
    chatWorldBookIds,
    { chat },
  );
  const bookEntries = wiSources.entries.filter((entry) => entry.world_book_id === bookId);
  const selectedEligibleEntries = bookEntries.filter((entry) =>
    entry.vectorized && !entry.disabled && (entry.content || "").trim().length > 0
  );

  const wiResult = isAttached
    ? activateWorldInfo({
        entries: wiSources.entries,
        messages,
        chatTurn: messages.length,
        wiState: JSON.parse(JSON.stringify(wiState)),
        settings: worldInfoSettings,
      })
    : activateWorldInfo({
        entries: [],
        messages,
        chatTurn: messages.length,
        wiState: {},
        settings: worldInfoSettings,
      });

  const vectorDetail = isAttached
    ? await collectVectorActivatedWorldInfoDetailed(
        userId,
        chat.id,
        wiSources.worldBookIds,
        wiSources.entries,
        messages,
        undefined,
        worldInfoSettings,
      )
      : {
        entries: [],
        candidateTrace: [],
        queryPreview,
        queryScope: queryDetails.queryScope,
        lexicalQueryPreviews: [],
        eligibleCount: 0,
        hitsBeforeThreshold: 0,
        hitsAfterThreshold: 0,
        thresholdRejected: 0,
        hitsAfterRerankCutoff: 0,
        rerankRejected: 0,
        topK: Math.max(1, worldBookVectorSettings.retrievalTopK || embeddings.retrieval_top_k || 4),
        cap: Math.max(1, worldBookVectorSettings.retrievalTopK || embeddings.retrieval_top_k || 4),
        blockerMessages: [] as string[],
        timingsMs: {
          queryBuildMs: 0,
          queryEmbedMs: 0,
          searchMs: 0,
          rankingMs: 0,
          totalMs: 0,
        },
      };

  blockerMessages.push(...vectorDetail.blockerMessages);

  const mergedWorldInfo = mergeActivatedWorldInfoEntries(
    wiResult.activatedEntries,
    vectorDetail.entries,
    worldInfoSettings,
    wiSources.bookSourceMap,
    wiSources.bookNameMap,
    undefined,
    undefined,
    { hybridWeightMode: embeddings.hybrid_weight_mode },
  );
  const vectorHitOutcomes = traceDiagnosticVectorHitOutcomes(
    vectorDetail.candidateTrace.filter((item) => item.retrievalStage === "shortlisted"),
    mergedWorldInfo.vectorDispositions,
    worldInfoSettings,
  );
  const selectedCandidateTrace = vectorDetail.candidateTrace.filter((item) => item.entry.world_book_id === bookId);
  const selectedVectorEntries = vectorDetail.entries.filter((item) => item.entry.world_book_id === bookId);
  const vectorTrace = selectedCandidateTrace.map((item) => {
    const outcome = resolveDiagnosticVectorTraceOutcome(item, vectorHitOutcomes, {
      topK: vectorDetail.topK,
      rerankCutoff: embeddings.rerank_cutoff,
      similarityThreshold: embeddings.similarity_threshold,
    });
    return {
      entry_id: item.entry.id,
      comment: item.entry.comment || "",
      score: item.score,
      distance: item.distance,
      final_score: item.finalScore,
      lexical_candidate_score: item.lexicalCandidateScore,
      matched_primary_keys: item.matchedPrimaryKeys,
      matched_secondary_keys: item.matchedSecondaryKeys,
      matched_comment: item.matchedComment,
      score_breakdown: item.scoreBreakdown,
      search_text_preview: item.searchTextPreview,
      rerank_rank: item.rerankRank,
      final_outcome_code: outcome.code,
      final_outcome_label: outcome.label,
      final_outcome_reason: outcome.reason,
    };
  });

  const selectedActivatedWorldInfo = mergedWorldInfo.activatedWorldInfo.filter((entry) => entry.bookId === bookId);
  const selectedKeywordActivated = selectedActivatedWorldInfo.filter((entry) => entry.source === "keyword").length;
  const selectedVectorActivated = selectedActivatedWorldInfo.filter((entry) => entry.source === "vector").length;
  const keywordHits = mergedWorldInfo.activatedWorldInfo
    .filter((entry) => entry.source === "keyword" && entry.bookId === bookId)
    .map((entry) => ({
      entry_id: entry.id,
      comment: entry.comment || "",
    }));
  const keywordHitIds = new Set(keywordHits.map((entry) => entry.entry_id));
  const vectorKeywordOverlapCount = selectedVectorEntries.reduce(
    (count, item) => count + (keywordHitIds.has(item.entry.id) ? 1 : 0),
    0,
  );
  const displacedFreshVectorHits = selectedVectorEntries.filter((item) => {
    if (keywordHitIds.has(item.entry.id)) return false;
    const outcome = vectorHitOutcomes.get(item.entry.id);
    return outcome?.code !== "injected_vector";
  });

  if (selectedCandidateTrace.some((item) => item.retrievalStage === "rejected_by_similarity_threshold") && selectedVectorEntries.length === 0) {
    blockerMessages.push("Vector matches were found, but all of them were rejected by the current similarity threshold.");
  }

  if (selectedCandidateTrace.some((item) => item.retrievalStage === "rejected_by_rerank_cutoff") && selectedVectorEntries.length === 0) {
    blockerMessages.push("Vector matches survived raw similarity filtering, but all of them were rejected by the current rerank cutoff.");
  }

  if (worldInfoSettings.minPriority && worldInfoSettings.minPriority > 0) {
    const belowMinPriority = bookEntries.some((entry) => !entry.disabled && !entry.constant && entry.priority < worldInfoSettings.minPriority!);
    if (belowMinPriority && selectedActivatedWorldInfo.length === 0) {
      blockerMessages.push("Entry priority is below the current World Info minimum priority setting.");
    }
  }

  if (
    mergedWorldInfo.evictedByBudget > 0 &&
    selectedActivatedWorldInfo.length === 0 &&
    bookEntries.some((entry) => !entry.disabled && (entry.content || "").trim().length > 0)
  ) {
    blockerMessages.push("World Info budget limits may be crowding this book out of the final prompt.");
  }

  if (
    selectedVectorEntries.length > 0 &&
    selectedVectorActivated === 0 &&
    mergedWorldInfo.evictedByBudget > 0
  ) {
    blockerMessages.push("Vector matches were found, but the World Info max-activated or token budget limits left no room for them after keyword activation.");
  }

  if (
    selectedVectorEntries.length > 0 &&
    selectedVectorActivated === 0 &&
    selectedActivatedWorldInfo.length === 0
  ) {
    blockerMessages.push("Vector candidates were found, but they lost to group, minimum-priority, or budget rules before final injection.");
  }

  if (
    selectedVectorEntries.length > 0 &&
    selectedVectorActivated === 0 &&
    keywordHits.length > 0 &&
    mergedWorldInfo.evictedByBudget === 0 &&
    vectorKeywordOverlapCount === selectedVectorEntries.length
  ) {
    blockerMessages.push("Vector matches were found, but the top vector hits were already activated by keyword, so the final list still counts them as keyword entries.");
  }

  if (mergedWorldInfo.deduplicationDetails.some(d => d.removedEntryBookId === bookId)) {
    const dedupCount = mergedWorldInfo.deduplicationDetails.filter(d => d.removedEntryBookId === bookId).length;
    blockerMessages.push(`${dedupCount} entry/entries from this book were removed as content duplicates of entries from other books.`);
  }

  if (displacedFreshVectorHits.length > 0) {
    const grouped = new Map<string, { outcome: DiagnosticVectorHitOutcome; count: number }>();
    for (const item of displacedFreshVectorHits) {
      const outcome = vectorHitOutcomes.get(item.entry.id);
      if (!outcome) continue;
      const existing = grouped.get(outcome.code);
      if (existing) existing.count += 1;
      else grouped.set(outcome.code, { outcome, count: 1 });
    }
    for (const { outcome, count } of grouped.values()) {
      blockerMessages.push(`${count} fresh vector candidate${count === 1 ? "" : "s"}: ${outcome.reason}`);
    }
  }

  return c.json({
    book_id: bookId,
    chat_id: chat.id,
    attachment_sources: attachmentSources,
    embeddings: {
      enabled: embeddings.enabled,
      has_api_key: embeddings.has_api_key,
      dimensions: embeddings.dimensions,
      vectorize_world_books: embeddings.vectorize_world_books,
      similarity_threshold: embeddings.similarity_threshold,
      rerank_cutoff: embeddings.rerank_cutoff,
      ready: embeddings.enabled && embeddings.has_api_key && !!embeddings.dimensions && embeddings.vectorize_world_books,
    },
    vector_summary: vectorSummary,
    query_preview: vectorDetail.queryPreview || queryPreview,
    query_scope: {
      configured_scan_depth: vectorDetail.queryScope.configuredScanDepth,
      visible_messages_available: vectorDetail.queryScope.visibleMessagesAvailable,
      vector_messages_selected: vectorDetail.queryScope.messagesSelected,
      max_tokens: vectorDetail.queryScope.maxTokens,
      token_truncated: vectorDetail.queryScope.tokenTruncated,
    },
    lexical_query_previews: vectorDetail.lexicalQueryPreviews,
    eligible_entries: isAttached ? selectedEligibleEntries.length : 0,
    retrieval: {
      top_k: vectorDetail.topK,
      hits_before_threshold: selectedCandidateTrace.length,
      hits_after_threshold: selectedCandidateTrace.filter((item) => item.retrievalStage !== "rejected_by_similarity_threshold").length,
      threshold_rejected: selectedCandidateTrace.filter((item) => item.retrievalStage === "rejected_by_similarity_threshold").length,
      hits_after_rerank_cutoff: selectedCandidateTrace.filter((item) => item.retrievalStage === "shortlisted" || item.retrievalStage === "trimmed_by_top_k").length,
      rerank_rejected: selectedCandidateTrace.filter((item) => item.retrievalStage === "rejected_by_rerank_cutoff").length,
      timings_ms: {
        query_build: vectorDetail.timingsMs?.queryBuildMs ?? 0,
        query_embed: vectorDetail.timingsMs?.queryEmbedMs ?? 0,
        search: vectorDetail.timingsMs?.searchMs ?? 0,
        ranking: vectorDetail.timingsMs?.rankingMs ?? 0,
        merge: mergedWorldInfo.mergeDurationMs ?? 0,
        total: (vectorDetail.timingsMs?.totalMs ?? 0) + (mergedWorldInfo.mergeDurationMs ?? 0),
      },
    },
    keyword_hits: keywordHits,
    vector_hits: vectorTrace.filter((item) =>
      item.final_outcome_code !== "rejected_by_similarity_threshold" &&
      item.final_outcome_code !== "rejected_by_rerank_cutoff" &&
      item.final_outcome_code !== "trimmed_by_top_k"
    ),
    vector_trace: vectorTrace,
    blocker_messages: Array.from(new Set(blockerMessages)),
    deduplication: mergedWorldInfo.deduplicated > 0 ? {
      removed_count: mergedWorldInfo.deduplicated,
      removed: mergedWorldInfo.deduplicationDetails.map(d => ({
        removed_entry_id: d.removedEntryId,
        removed_entry_comment: d.removedEntryComment,
        kept_entry_id: d.keptEntryId,
        kept_entry_comment: d.keptEntryComment,
        tier: d.tier,
        similarity: d.similarity,
      })),
    } : undefined,
    stats: {
      ...wiResult.stats,
      activatedBeforeBudget: mergedWorldInfo.activatedBeforeBudget,
      activatedAfterBudget: mergedWorldInfo.activatedAfterBudget,
      evictedByBudget: mergedWorldInfo.evictedByBudget,
      estimatedTokens: mergedWorldInfo.estimatedTokens,
      keywordActivated: selectedKeywordActivated,
      vectorActivated: selectedVectorActivated,
      totalActivated: selectedActivatedWorldInfo.length,
      deduplicated: mergedWorldInfo.deduplicated,
      queryPreview: vectorDetail.queryPreview || queryPreview,
    },
  });
});

// --- World Book Import ---

app.post("/import", async (c) => {
  const userId = c.get("userId");
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON file" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "Invalid world book JSON" }, 400);
  }
  const fallbackName = c.req.query("originalName")?.trim();
  if (!body.name && !body.originalName && fallbackName) {
    body.originalName = fallbackName;
  }
  const fallbackDescription = c.req.query("defaultDescription")?.trim();
  if (!body.description && fallbackDescription) {
    body.description = fallbackDescription;
  }
  try {
    const payload = body;
    body = null;
    const result = await svc.importWorldBookAsync(userId, payload, {
      signal: c.req.raw.signal,
      releasePayload: true,
    });
    return c.json({ world_book: result.worldBook, entry_count: result.entryCount }, 201);
  } catch (err: any) {
    return c.json({ error: err?.message || "Import failed" }, 400);
  }
});

/**
 * Accept either a lorebook-shaped payload ({ entries, ... }) or a character
 * card, reducing the latter to its embedded lorebook. This lets a pasted
 * character source (e.g. a BotBooru card JSON) import as a world book rather
 * than failing with zero entries.
 */
function coerceLorebookPayload(payload: any): any {
  if (!payload || typeof payload !== "object") return payload;
  if (payload.entries) return payload; // already lorebook-shaped

  const card = payload.data && typeof payload.data === "object" ? payload.data : payload;
  const book = card.character_book ?? card.extensions?.character_book ?? payload.character_book;
  if (book && typeof book === "object" && book.entries) {
    return {
      name: book.name || (card.name ? `${card.name} Lorebook` : undefined),
      description: book.description || "",
      entries: book.entries,
    };
  }
  return payload;
}

app.post("/import-url", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  if (!body.url) return c.json({ error: "url is required" }, 400);

  // BotBooru hosts character cards; rewrite to the JSON download so the embedded
  // lorebook can be extracted below. Other URLs are fetched as-is.
  const fetchUrl = rewriteBotBooruUrl(body.url, "json") ?? body.url;

  let payload: any;
  try {
    const res = await safeFetch(fetchUrl, {
      maxBytes: MAX_IMPORT_RESPONSE_BYTES,
      timeoutMs: 10_000,
    });
    if (!res.ok) return c.json({ error: `Failed to fetch URL: ${res.status}` }, 400);

    const text = await res.text();
    if (text.length > MAX_IMPORT_RESPONSE_BYTES) {
      return c.json({ error: "Response too large" }, 400);
    }
    payload = coerceLorebookPayload(JSON.parse(text));
  } catch (err: any) {
    if (err instanceof SSRFError) {
      return c.json({ error: err.message }, 400);
    }
    return c.json({ error: "Failed to fetch or parse URL" }, 400);
  }

  if (svc.countImportedWorldBookEntries(payload?.entries) === 0) {
    return c.json({ error: "No lorebook entries found at that URL" }, 400);
  }

  try {
    const result = await svc.importWorldBookAsync(userId, payload, {
      signal: c.req.raw.signal,
      releasePayload: true,
    });
    return c.json({ world_book: result.worldBook, entry_count: result.entryCount }, 201);
  } catch (err: any) {
    return c.json({ error: err.message || "Import failed" }, 400);
  }
});

// --- Character Book Import ---

app.post("/import-character-book", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  const { characterId } = body;
  if (!characterId) return c.json({ error: "characterId is required" }, 400);

  const character = await charSvc.getCharacterAsync(userId, characterId);
  if (!character) return c.json({ error: "Character not found" }, 404);

  const characterBook = character.extensions?.character_book;
  if (svc.countImportedWorldBookEntries(characterBook?.entries) === 0) {
    return c.json({ error: "No embedded character book found" }, 400);
  }

  const currentIds = getCharacterWorldBookIds(character.extensions);
  const existing = svc.findImportedCharacterBookWorldBook(userId, characterId, currentIds);
  if (existing) {
    if (!currentIds.includes(existing.id)) {
      const nextExtensions = setCharacterWorldBookIds(
        { ...(character.extensions || {}) },
        [...currentIds, existing.id],
      );
      await charSvc.updateCharacterAsync(userId, characterId, { extensions: nextExtensions });
    }
    return c.json({ world_book: existing, entry_count: svc.listEntries(userId, existing.id).length });
  }

  const result = svc.importCharacterBook(userId, characterId, character.name, characterBook, {
    signal: c.req.raw.signal,
  });
  const nextExtensions = setCharacterWorldBookIds(
    { ...(character.extensions || {}) },
    [...currentIds, result.worldBook.id],
  );
  await charSvc.updateCharacterAsync(userId, characterId, { extensions: nextExtensions });
  return c.json({ world_book: result.worldBook, entry_count: result.entryCount }, 201);
});

// --- Entry endpoints ---

const VALID_ENTRY_SORT_KEYS = new Set(["order", "priority", "created", "updated", "name"]);

app.get("/:id/entry-toggles", async (c) => {
  const book = await svc.getWorldBookAsync(c.get("userId"), c.req.param("id"));
  if (!book) return c.json({ error: "World book not found" }, 404);
  return c.json(await svc.listLorebookEntryToggles(
    book.id, c.req.query("search") ?? "", parsePagination(c.req.query("limit"), c.req.query("offset")),
  ));
});

app.get("/:id/entries", (c) => {
  const userId = c.get("userId");
  const book = svc.getWorldBook(userId, c.req.param("id"));
  if (!book) return c.json({ error: "World book not found" }, 404);
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const rawSortBy = c.req.query("sort_by");
  const rawSortDir = c.req.query("sort_dir");
  const sortBy = rawSortBy && VALID_ENTRY_SORT_KEYS.has(rawSortBy) ? (rawSortBy as svc.EntrySortKey) : undefined;
  const sortDir = rawSortDir === "desc" || rawSortDir === "asc" ? rawSortDir : undefined;
  const search = c.req.query("search") || undefined;

  // Selecting a book for edit loads a page of (full-content) entries — the
  // heavy read. ETag from book.updated_at (bumped on any entry mutation) + the
  // entries signature + the safe sort/page params lets a re-select return 304.
  // The search string is omitted from the ETag on purpose (the browser cache is
  // keyed by the full URL, so distinct searches never collide), keeping any
  // user input out of the response header.
  const sig = svc.getWorldBookEntriesSignature(book.id);
  const etag = `"wb-entries-${book.id}-${book.updated_at}-${sig.count}-${sig.maxUpdatedAt}-${sig.revisionSum}-${pagination.limit}-${pagination.offset}-${sortBy ?? ""}-${sortDir ?? ""}"`;
  if (ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": REVALIDATE_PRIVATE } });
  }
  c.header("ETag", etag);
  c.header("Cache-Control", REVALIDATE_PRIVATE);
  const folder = c.req.query("folder");
  const tags = c.req.queries("tag");
  const rawType = c.req.query("type");
  const type = rawType === "trigger" || rawType === "constant" || rawType === "vector" ? rawType : undefined;
  return c.json(svc.listEntriesPaginated(userId, book.id, pagination, { sortBy, sortDir, search, folder, tags, type }));
});

app.get("/:id/entry-organization", (c) => {
  const summary = svc.getEntryOrganizationSummary(c.get("userId"), c.req.param("id"));
  if (!summary) return c.json({ error: "World book not found" }, 404);
  return c.json(summary);
});

app.post("/:id/entry-folders", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  if (!svc.getWorldBook(userId, bookId)) return c.json({ error: "World book not found" }, 404);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "JSON object required" }, 400);
  try {
    const result = svc.operateEntryFolder(userId, bookId, body);
    if (!result) return c.json({ error: "World book not found" }, 404);
    return c.json(result);
  } catch (error) {
    if (error instanceof svc.WorldBookEntryOrganizationError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

app.post("/:id/entries", async (c) => {
  const userId = c.get("userId");
  const book = svc.getWorldBook(userId, c.req.param("id"));
  if (!book) return c.json({ error: "World book not found" }, 404);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "JSON object required" }, 400);
  try {
    const entry = svc.createEntry(userId, book.id, body);
    if (!entry) return c.json({ error: "World book not found" }, 404);
    return c.json(entry, 201);
  } catch (error) {
    if (error instanceof svc.WorldBookEntryOrganizationError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

app.post("/:id/entries/reorder", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  const book = svc.getWorldBook(userId, bookId);
  if (!book) return c.json({ error: "World book not found" }, 404);
  const body = await c.req.json();
  if (!Array.isArray(body?.ordered_ids) || body.ordered_ids.length === 0) {
    return c.json({ error: "ordered_ids is required" }, 400);
  }
  try {
    const success = svc.reorderEntries(userId, bookId, body.ordered_ids, body.expected_revisions);
    if (!success) return c.json({ error: "Unable to reorder entries" }, 400);
    return c.json({ success: true, count: body.ordered_ids.length });
  } catch (error) {
    if (error instanceof svc.WorldBookEntryConflictError) {
      return c.json(error.payload, 409);
    }
    if (error instanceof svc.WorldBookEntryRevisionInvalidError) {
      return c.json({ error: error.code, code: error.code, field: error.field }, 428);
    }
    throw error;
  }
});

app.post("/:id/entries/bulk", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  const book = svc.getWorldBook(userId, bookId);
  if (!book) return c.json({ error: "World book not found" }, 404);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "JSON object required" }, 400);
  if (!body?.action) return c.json({ error: "action is required" }, 400);
  if (!Array.isArray(body?.entry_ids) || body.entry_ids.length === 0) {
    return c.json({ error: "entry_ids is required" }, 400);
  }
  try {
    const result = await svc.bulkOperateEntries(userId, bookId, body);
    if (!result) return c.json({ error: "World book not found" }, 404);
    return c.json(result);
  } catch (error) {
    if (error instanceof svc.WorldBookEntryOrganizationError) return c.json({ error: error.message }, error.status);
    if (error instanceof svc.WorldBookEntryConflictError) {
      return c.json(error.payload, 409);
    }
    if (error instanceof svc.WorldBookEntryRevisionInvalidError) {
      return c.json({ error: error.code, code: error.code, field: error.field }, 428);
    }
    throw error;
  }
});

app.get("/:id/entries/:eid", async (c) => {
  const entry = await svc.getEntryAsync(c.get("userId"), c.req.param("eid"));
  if (!entry || entry.world_book_id !== c.req.param("id")) return c.json({ error: "Not found" }, 404);
  return c.json(entry);
});

app.put("/:id/entries/:eid", async (c) => {
  const userId = c.get("userId");
  const existing = svc.getEntry(userId, c.req.param("eid"));
  if (!existing || existing.world_book_id !== c.req.param("id")) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "JSON object required" }, 400);
  try {
    const entry = svc.updateEntry(userId, c.req.param("eid"), body);
    if (!entry) return c.json({ error: "Not found" }, 404);
    return c.json(entry);
  } catch (error) {
    if (error instanceof svc.WorldBookEntryOrganizationError) return c.json({ error: error.message }, error.status);
    if (error instanceof svc.WorldBookEntryConflictError) {
      return c.json(error.payload, 409);
    }
    if (error instanceof svc.WorldBookEntryRevisionInvalidError) {
      return c.json({ error: error.code, code: error.code, field: error.field }, 428);
    }
    throw error;
  }
});

app.post("/:id/entries/:eid/duplicate", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  const book = svc.getWorldBook(userId, bookId);
  if (!book) return c.json({ error: "World book not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const entry = svc.getEntry(userId, c.req.param("eid"));
  if (!entry || entry.world_book_id !== bookId) return c.json({ error: "Not found" }, 404);
  try {
    const duplicated = svc.duplicateEntry(userId, entry.id, body);
    if (!duplicated) return c.json({ error: "Target world book not found" }, 404);
    return c.json(duplicated, 201);
  } catch (error) {
    if (error instanceof svc.WorldBookEntryConflictError) {
      return c.json(error.payload, 409);
    }
    if (error instanceof svc.WorldBookEntryRevisionInvalidError) {
      return c.json({ error: error.code, code: error.code, field: error.field }, 428);
    }
    throw error;
  }
});

app.patch("/:id/entries/:eid/extensions/:namespace", async (c) => {
  const userId = c.get("userId");
  const bookId = c.req.param("id");
  const entry = svc.getEntry(userId, c.req.param("eid"));
  if (!entry || entry.world_book_id !== bookId) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json();
  try {
    const result = svc.setEntityExtensionNamespace(
      userId,
      "world_book_entry",
      entry.id,
      c.req.param("namespace"),
      body?.value,
    );
    if (!result) return c.json({ error: "Not found" }, 404);
    return c.json(result);
  } catch (error) {
    if (error instanceof svc.EntityExtensionNamespaceError) {
      return c.json({ error: error.code }, 400);
    }
    throw error;
  }
});

app.delete("/:id/entries/:eid", async (c) => {
  const userId = c.get("userId");
  const revision = c.req.query("expected_revision");
  try {
    if (revision !== undefined && (revision === "" || /\D/.test(revision))) {
      throw new svc.WorldBookEntryRevisionInvalidError("expected_revision");
    }
    const expectedRevision = revision === undefined ? undefined : Number(revision);
    if (!(await svc.deleteEntry(userId, c.req.param("eid"), expectedRevision, c.req.param("id")))) {
      return c.json({ error: "Not found" }, 404);
    }
    return c.json({ success: true });
  } catch (error) {
    if (error instanceof svc.WorldBookEntryConflictError) {
      return c.json(error.payload, 409);
    }
    if (error instanceof svc.WorldBookEntryRevisionInvalidError) {
      return c.json({ error: error.code, code: error.code, field: error.field }, 428);
    }
    throw error;
  }
});

export { app as worldBooksRoutes };
