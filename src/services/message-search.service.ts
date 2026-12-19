import { getDb } from "../db/connection";
import type {
  GlobalSearchMode,
  MessageSearchHit,
  MessageSearchResponse,
  MessageSearchRole,
} from "../shared/global-search";

export type { MessageSearchHit, MessageSearchRole } from "../shared/global-search";

export interface MessageSearchOptions {
  query: string;
  limit?: number;
  offset?: number;
  chatId?: string;
  characterId?: string;
  role?: MessageSearchRole;
}

export class MessageSearchValidationError extends Error {
  readonly code = "INVALID_MESSAGE_SEARCH";
}

export const MESSAGE_SEARCH_DEFAULT_LIMIT = 20;
export const MESSAGE_SEARCH_MAX_LIMIT = 50;
const EXCERPT_LENGTH = 200;
const EXCERPT_LEAD = 70;

export function parseMessageSearchTerms(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean);
}

/** MATCH phrases keep user input literal, including quotes and FTS operators. */
export function buildMessageSearchMatch(terms: string[]): string {
  return terms.map(term => `"${term.replaceAll('"', '""')}"`).join(" ");
}

function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return MESSAGE_SEARCH_DEFAULT_LIMIT;
  return Math.min(MESSAGE_SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
}

/**
 * Cross-chat message search over the trigram `messages_fts` index. Queries with
 * a word under three characters cannot be answered by trigram tokens, so they
 * fall back to a LIKE scan of the same projection — mirroring character search.
 *
 * Ranking and paging happen against ids only, then the page is hydrated; joining
 * message metadata for every match of a common word costs an order of magnitude
 * more than the index lookup itself.
 */
export function searchMessagesGlobal(userId: string, options: MessageSearchOptions): MessageSearchResponse {
  const query = options.query.trim();
  const terms = parseMessageSearchTerms(query);
  const limit = clampLimit(options.limit);
  const offset = clampOffset(options.offset);
  const role = options.role;
  if (role !== undefined && role !== "user" && role !== "character") {
    throw new MessageSearchValidationError('role must be "user" or "character"');
  }
  const empty: MessageSearchResponse = { query, mode: "word", total: 0, hits: [], has_more: false };
  if (!terms.length) return empty;

  const mode: GlobalSearchMode = terms.some(term => Array.from(term).length < 3) ? "substring" : "word";
  const filters: string[] = ["c.user_id = ?"];
  const filterParams: Array<string | number> = [userId];
  if (options.chatId) {
    filters.push("t.chat_id = ?");
    filterParams.push(options.chatId);
  }
  if (options.characterId) {
    filters.push("c.character_id = ?");
    filterParams.push(options.characterId);
  }
  if (role) {
    filters.push("t.is_user = ?");
    filterParams.push(role === "user" ? 1 : 0);
  }
  const where = filters.join(" AND ");
  const db = getDb();

  const matchParams: string[] = [];
  let from = "message_search_text t";
  let matchClause: string;
  if (mode === "word") {
    from = "messages_fts JOIN message_search_text t ON t.rowid = messages_fts.rowid";
    matchClause = "messages_fts MATCH ?";
    matchParams.push(buildMessageSearchMatch(terms));
  } else {
    matchClause = terms.map(() => "t.text LIKE ? ESCAPE '\\'").join(" AND ");
    matchParams.push(...terms.map(likePattern));
  }
  // Recency beats bm25 here: trigram relevance mostly restates document length,
  // and ranking every match of a common word costs more than the lookup itself.
  const order = "t.send_date DESC, t.rowid DESC";

  const total = (db.query(`SELECT COUNT(*) AS count FROM ${from} JOIN chats c ON c.id = t.chat_id WHERE ${matchClause} AND ${where}`)
    .get(...matchParams, ...filterParams) as { count: number }).count;
  if (!total) return { ...empty, mode };

  const candidates = db.query(`SELECT t.rowid AS rowid FROM ${from}
      JOIN chats c ON c.id = t.chat_id
      WHERE ${matchClause} AND ${where}
      ORDER BY ${order}
      LIMIT ? OFFSET ?`)
    .all(...matchParams, ...filterParams, limit, offset) as Array<{ rowid: number }>;
  if (!candidates.length) return { ...empty, mode, total };

  const needle = terms[0].toLocaleLowerCase();
  const rows = db.query(`
      SELECT t.rowid AS rowid, m.id, m.chat_id, m.index_in_chat, m.is_user, m.name, m.send_date,
        c.name AS chat_name, c.character_id, ch.name AS character_name,
        CASE WHEN instr(lower(t.text), ?) > 0
          THEN substr(t.text, max(1, instr(lower(t.text), ?) - ${EXCERPT_LEAD}), ${EXCERPT_LENGTH})
          ELSE substr(t.text, 1, ${EXCERPT_LENGTH}) END AS excerpt
      FROM message_search_text t
      JOIN messages m ON m.id = t.message_id
      JOIN chats c ON c.id = t.chat_id
      LEFT JOIN characters ch ON ch.id = c.character_id
      WHERE t.rowid IN (${candidates.map(() => "?").join(",")})`)
    .all(needle, needle, ...candidates.map(row => row.rowid)) as Array<MessageSearchHit & { rowid: number }>;

  const byRowid = new Map(rows.map(row => [row.rowid, row]));
  const hits = candidates.flatMap(({ rowid }) => {
    const row = byRowid.get(rowid);
    if (!row) return [];
    const { rowid: _rowid, ...hit } = row;
    return [hit];
  });
  return { query, mode, total, hits, has_more: offset + hits.length < total };
}
