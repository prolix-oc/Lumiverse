import { getDb } from "../db/connection";
import type {
  CharacterSearchHit,
  ChatSearchHit,
  GlobalSearchResponse,
  SearchGroup,
  SearchKind,
  WorldBookSearchHit,
} from "../shared/global-search";
import { SEARCH_KINDS } from "../shared/global-search";
import { searchMessagesGlobal, type MessageSearchOptions, type MessageSearchRole } from "./message-search.service";
import { listCharacterSummaries } from "./characters.service";

export class GlobalSearchValidationError extends Error {
  readonly code = "INVALID_GLOBAL_SEARCH";
}

export const GLOBAL_SEARCH_DEFAULT_LIMIT = 5;
export const GLOBAL_SEARCH_MAX_LIMIT = 50;
const EXCERPT_LENGTH = 200;

export interface GlobalSearchOptions {
  query: string;
  kinds?: SearchKind[];
  limit?: number;
  chatId?: string;
  characterId?: string;
  role?: MessageSearchRole;
}

export function parseSearchKinds(raw: string | undefined): SearchKind[] {
  if (raw === undefined || !raw.trim()) return [...SEARCH_KINDS];
  const kinds: SearchKind[] = [];
  for (const part of raw.split(",")) {
    const kind = part.trim();
    if (!kind) continue;
    if (!(SEARCH_KINDS as readonly string[]).includes(kind)) {
      throw new GlobalSearchValidationError(`Unknown search kind: ${kind}`);
    }
    if (!kinds.includes(kind as SearchKind)) kinds.push(kind as SearchKind);
  }
  return kinds.length ? kinds : [...SEARCH_KINDS];
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return GLOBAL_SEARCH_DEFAULT_LIMIT;
  return Math.min(GLOBAL_SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function emptyGroup<T>(): SearchGroup<T> {
  return { total: 0, hits: [] };
}

/** Chats whose own name or character name matches; newest activity first. */
export function searchChats(userId: string, query: string, limit: number): SearchGroup<ChatSearchHit> {
  const like = `%${escapeLike(query)}%`;
  const db = getDb();
  const where = `c.user_id = ? AND (c.name LIKE ? ESCAPE '\\' OR ch.name LIKE ? ESCAPE '\\')`;
  const from = "chats c LEFT JOIN characters ch ON ch.id = c.character_id";
  const total = (db.query(`SELECT COUNT(*) AS count FROM ${from} WHERE ${where}`).get(userId, like, like) as { count: number }).count;
  if (!total) return emptyGroup();
  const hits = db.query(`
      SELECT c.id, c.name, c.character_id, ch.name AS character_name, ch.image_id, c.updated_at
      FROM ${from} WHERE ${where}
      ORDER BY c.updated_at DESC
      LIMIT ?`).all(userId, like, like, limit) as ChatSearchHit[];
  return { total, hits };
}

/** Characters matching name, creator, or tags through the existing metadata index. */
export function searchCharacters(userId: string, query: string, limit: number): SearchGroup<CharacterSearchHit> {
  const page = listCharacterSummaries(userId, { limit, offset: 0 }, { search: query });
  const hits = page.data.map(character => ({
    id: character.id,
    name: character.name,
    creator: character.creator,
    tags: character.tags,
    description: character.preview_description || character.description,
    image_id: character.image_id,
    updated_at: character.updated_at,
  }));
  return { total: page.total, hits };
}

/**
 * Lorebook matches: the book itself when its name matches, then entries whose
 * keys, comment, or content match. Entries use the trigram entry index, with the
 * LIKE fallback the entry browser already uses for sub-three-character queries.
 */
export function searchWorldBooks(userId: string, query: string, limit: number): SearchGroup<WorldBookSearchHit> {
  const db = getDb();
  const like = `%${escapeLike(query)}%`;
  const bookRows = db.query(`
      SELECT id, name FROM world_books
      WHERE user_id = ? AND name LIKE ? ESCAPE '\\'
      ORDER BY updated_at DESC
      LIMIT ?`).all(userId, like, limit) as Array<{ id: string; name: string }>;
  const bookTotal = (db.query("SELECT COUNT(*) AS count FROM world_books WHERE user_id = ? AND name LIKE ? ESCAPE '\\'")
    .get(userId, like) as { count: number }).count;

  const bookHits: WorldBookSearchHit[] = bookRows.map(book => ({
    book_id: book.id,
    book_name: book.name,
    entry_id: null,
    label: book.name,
    excerpt: "",
  }));

  const terms = query.trim().split(/\s+/).filter(Boolean);
  const ftsQuery = terms.length && terms.every(term => Array.from(term).length >= 3)
    ? terms.map(term => `"${term.replaceAll('"', '""')}"`).join(" ")
    : "";
  const from = ftsQuery
    ? "world_book_entries_fts JOIN world_book_entries e ON e.rowid = world_book_entries_fts.rowid JOIN world_books b ON b.id = e.world_book_id"
    : "world_book_entries e JOIN world_books b ON b.id = e.world_book_id";
  const match = ftsQuery
    ? "world_book_entries_fts MATCH ? AND b.user_id = ?"
    : "b.user_id = ? AND (e.comment LIKE ? ESCAPE '\\' OR e.content LIKE ? ESCAPE '\\' OR e.key LIKE ? ESCAPE '\\' OR e.keysecondary LIKE ? ESCAPE '\\')";
  const params = ftsQuery ? [ftsQuery, userId] : [userId, like, like, like, like];

  const entryTotal = (db.query(`SELECT COUNT(*) AS count FROM ${from} WHERE ${match}`).get(...params) as { count: number }).count;
  const remaining = Math.max(0, limit - bookHits.length);
  const entryRows = remaining
    ? db.query(`
        SELECT e.id, e.world_book_id, b.name AS book_name, e.comment, e.key, e.keysecondary,
          substr(e.content, 1, ${EXCERPT_LENGTH}) AS excerpt
        FROM ${from} WHERE ${match}
        ORDER BY ${ftsQuery ? "bm25(world_book_entries_fts)," : ""} e.order_value ASC, e.id ASC
        LIMIT ?`).all(...params, remaining) as Array<{
          id: string; world_book_id: string; book_name: string; comment: string; key: string; keysecondary: string; excerpt: string;
        }>
    : [];
  const entryHits: WorldBookSearchHit[] = entryRows.map(entry => ({
    book_id: entry.world_book_id,
    book_name: entry.book_name,
    entry_id: entry.id,
    label: entry.comment || entry.key || entry.id,
    excerpt: entry.excerpt,
  }));

  return { total: bookTotal + entryTotal, hits: [...bookHits, ...entryHits] };
}

/** One round trip for every result kind the caller asked for. */
export function searchEverything(userId: string, options: GlobalSearchOptions): GlobalSearchResponse {
  const query = options.query.trim();
  const kinds = options.kinds?.length ? options.kinds : [...SEARCH_KINDS];
  const limit = clampLimit(options.limit);
  const response: GlobalSearchResponse = { query, limit };
  if (!query) {
    for (const kind of kinds) {
      if (kind === "messages") response.messages = { query, mode: "word", total: 0, hits: [], has_more: false };
      else if (kind === "chats") response.chats = emptyGroup();
      else if (kind === "characters") response.characters = emptyGroup();
      else response.world_books = emptyGroup();
    }
    return response;
  }
  for (const kind of kinds) {
    if (kind === "messages") {
      const messageOptions: MessageSearchOptions = { query, limit, chatId: options.chatId, characterId: options.characterId, role: options.role };
      response.messages = searchMessagesGlobal(userId, messageOptions);
    } else if (kind === "chats") {
      response.chats = searchChats(userId, query, limit);
    } else if (kind === "characters") {
      response.characters = searchCharacters(userId, query, limit);
    } else {
      response.world_books = searchWorldBooks(userId, query, limit);
    }
  }
  return response;
}
