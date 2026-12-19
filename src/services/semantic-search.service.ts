import { getDb } from "../db/connection";
import type {
  MessageSearchRole,
  SemanticSearchHit,
  SemanticSearchResponse,
} from "../shared/global-search";
import { embedQuery, isChatMemoryVectorizationEnabled } from "./embeddings.service";
import { andFilter, eq, getActiveVectorStore, inSet, MAX_SOURCE_FILTER_IDS, type VectorFilter } from "./vector-store";

export interface SemanticSearchOptions {
  query: string;
  limit?: number;
  chatId?: string;
  characterId?: string;
  role?: MessageSearchRole;
}

export const SEMANTIC_SEARCH_DEFAULT_LIMIT = 10;
export const SEMANTIC_SEARCH_MAX_LIMIT = 30;
const EXCERPT_LENGTH = 220;
/** Chunks are coarser than messages, so over-fetch to survive dedupe and filters. */
const CANDIDATE_FACTOR = 6;

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return SEMANTIC_SEARCH_DEFAULT_LIMIT;
  return Math.min(SEMANTIC_SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

interface ChunkRow {
  id: string;
  chat_id: string;
  start_message_id: string;
  content: string;
  index_in_chat: number | null;
  is_user: number | null;
  name: string | null;
  send_date: number | null;
  chat_name: string;
  character_id: string | null;
  character_name: string | null;
}

/**
 * Meaning-based message search over the chunks the Cortex vectorizer already
 * stored. Chunks cover runs of consecutive messages, so a hit resolves to the
 * chunk's first message: that is where the client scrolls to and what the
 * excerpt describes.
 *
 * Only chats with chat vectorization enabled carry vectors, so the caller gets
 * `available: false` (rather than an empty result) when nothing could match.
 */
export async function searchMessagesSemantic(
  userId: string,
  options: SemanticSearchOptions,
): Promise<SemanticSearchResponse> {
  const query = options.query.trim();
  const limit = clampLimit(options.limit);
  if (!isChatMemoryVectorizationEnabled(userId)) return { available: false, reason: "disabled", query, hits: [] };
  if (!query) return { available: true, query, hits: [] };

  let vector: number[];
  try {
    vector = await embedQuery(userId, query);
  } catch {
    return { available: true, reason: "failed", query, hits: [] };
  }
  if (!Array.isArray(vector) || vector.length === 0) return { available: true, reason: "failed", query, hits: [] };

  const filters: VectorFilter[] = [eq("user_id", userId), eq("source_type", "chat_chunk")];
  if (options.chatId) {
    filters.push(eq("owner_id", options.chatId));
  } else if (options.characterId) {
    const chats = getDb()
      .query("SELECT id FROM chats WHERE user_id = ? AND character_id = ? LIMIT ?")
      .all(userId, options.characterId, MAX_SOURCE_FILTER_IDS + 1) as Array<{ id: string }>;
    if (!chats.length) return { available: true, query, hits: [] };
    filters.push(inSet("owner_id", chats.slice(0, MAX_SOURCE_FILTER_IDS).map(row => row.id)));
  }

  const store = await getActiveVectorStore();
  const hits = await store.vectorSearch({
    collection: "embeddings",
    vector,
    filter: andFilter(filters),
    limit: Math.min(200, Math.max(limit * CANDIDATE_FACTOR, limit)),
    withVector: false,
  });
  if (!hits.length) return { available: true, query, hits: [] };

  const chunkIds = hits.map(hit => String(hit.source_id));
  const rows = getDb().query(`
      SELECT k.id, k.chat_id, k.start_message_id, k.content,
        m.index_in_chat, m.is_user, m.name, m.send_date,
        c.name AS chat_name, c.character_id, ch.name AS character_name
      FROM chat_chunks k
      JOIN chats c ON c.id = k.chat_id AND c.user_id = ?
      LEFT JOIN messages m ON m.id = k.start_message_id
      LEFT JOIN characters ch ON ch.id = c.character_id
      WHERE k.id IN (${chunkIds.map(() => "?").join(",")})`)
    .all(userId, ...chunkIds) as ChunkRow[];
  const byChunk = new Map(rows.map(row => [row.id, row]));

  const seen = new Set<string>();
  const results: SemanticSearchHit[] = [];
  for (const hit of hits) {
    const row = byChunk.get(String(hit.source_id));
    if (!row || row.index_in_chat === null || row.send_date === null) continue;
    if (seen.has(row.start_message_id)) continue;
    if (options.role === "user" && row.is_user !== 1) continue;
    if (options.role === "character" && row.is_user !== 0) continue;
    seen.add(row.start_message_id);
    results.push({
      id: row.start_message_id,
      chat_id: row.chat_id,
      chat_name: row.chat_name,
      character_id: row.character_id,
      character_name: row.character_name,
      index_in_chat: row.index_in_chat,
      is_user: row.is_user ?? 0,
      name: row.name ?? "",
      send_date: row.send_date,
      excerpt: row.content.slice(0, EXCERPT_LENGTH),
      chunk_id: row.id,
      score: Math.round((hit.similarity ?? 0) * 1000) / 1000,
    });
    if (results.length >= limit) break;
  }

  return { available: true, query, hits: results };
}
