import type { Database, SQLQueryBindings } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { ChatHistoryHit, ChatHistoryPage, ChatHistoryScope, ChatHistoryWindow, HistoryTurn } from "../shared/chat-history-search";
import { groupMembershipPredicate, safeChatMetadata } from "./chat-history-scope";
import { searchableMessageText } from "./searchable-message";

export type HistoryRequest =
  | { kind: "search"; userId: string; scope: ChatHistoryScope; mode: "chats" | "messages"; query: string; cursor?: string }
  | { kind: "window"; userId: string; chatId: string; messageId: string };
export type HistoryResponse = ChatHistoryPage | ChatHistoryWindow | null;
export type HistorySlice = HistoryResponse | { hits: ChatHistoryHit[]; resume: string };
export const HISTORY_PAGE_SIZE = 25;

interface ChatRow { id: string; name: string; character_name: string; created_at: number; updated_at: number }
interface MessageRow { id: string; index_in_chat: number; name: string; is_user: number; text: string | null }
interface Cursor { key: string; time: number; chat: string; index: number | null; id: string; inclusive?: boolean }
interface SearchRow { id: string; index: number; name: string; text: string; folded: string }
const columns = `m.id,m.index_in_chat,m.name,m.is_user,${searchableMessageText} AS text`;
const cacheLimit = 4 * 1024 * 1024;

export class InvalidHistoryCursor extends Error {}
function readCursor(token: string, key: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(token, "base64url").toString());
    if (c.key === key && Number.isSafeInteger(c.time) && typeof c.chat === "string" &&
      (c.index === null || Number.isSafeInteger(c.index)) && typeof c.id === "string" &&
      (c.inclusive === undefined || c.inclusive === true)) return c;
  } catch {}
  throw new InvalidHistoryCursor("Invalid search cursor");
}

function scopeFilter(scope: ChatHistoryScope, bindings: SQLQueryBindings[]): string {
  if ("characterId" in scope) {
    bindings.push(scope.characterId);
    return `c.character_id = ? AND COALESCE(json_extract(${safeChatMetadata},'$.group'),0) != 1`;
  }
  if ("memberIds" in scope) {
    bindings.push(scope.memberIds.length, ...scope.memberIds);
    return `json_extract(${safeChatMetadata},'$.group') = 1 AND ${groupMembershipPredicate(scope.memberIds.length)}`;
  }
  // Global discovery follows the landing page's saved visibility settings.
  return `c.character_id IS NOT NULL AND COALESCE(json_extract(${safeChatMetadata},'$.temporary'),0) != 1
    AND COALESCE(json_extract(${safeChatMetadata},'$.hidden_from_recent'),0) != 1
    AND (json_extract(${safeChatMetadata},'$.group') = 1 OR c.character_id NOT IN (
      SELECT h.value FROM settings s, json_each(CASE WHEN json_valid(s.value) THEN s.value ELSE '[]' END) h
      WHERE s.user_id=?1 AND s.key='landingHiddenCharacterIds' AND h.type='text'))`;
}

// Some case mappings expand a character (for example İ). Locate the original
// UTF-16 offset before slicing the excerpt when the folded lengths differ.
function excerptStart(row: SearchRow, at: number): number {
  if (row.folded.length === row.text.length) return at;
  let low = 0, high = row.text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (row.text.slice(0, middle).toLocaleLowerCase().length <= at) low = middle;
    else high = middle - 1;
  }
  return low;
}

function turn(row: MessageRow): HistoryTurn {
  return { id: row.id, speaker: row.name, isUser: !!row.is_user, text: row.text ?? "" };
}

function contextWindow(db: Database, req: Extract<HistoryRequest, { kind: "window" }>, cancelled: () => boolean): ChatHistoryWindow | null {
  const anchor = db.query(`SELECT ${columns}, c.name AS chat_name, ch.name AS character_name
    FROM messages m JOIN chats c ON c.id=m.chat_id LEFT JOIN characters ch ON ch.id=c.character_id AND ch.user_id=c.user_id
    WHERE c.user_id=? AND c.id=? AND m.id=?`).get(req.userId, req.chatId, req.messageId) as (MessageRow & {chat_name: string; character_name: string | null}) | null;
  if (!anchor || anchor.text === null) return null;
  function neighbors(older: boolean) {
    const op = older ? "<" : ">", dir = older ? "DESC" : "ASC";
    const rows = db.query(`SELECT ${columns} FROM messages m WHERE chat_id=? AND (index_in_chat,id) ${op} (?,?)
      ORDER BY index_in_chat ${dir}, id ${dir}`).iterate(req.chatId, anchor!.index_in_chat, anchor!.id) as Iterable<MessageRow>;
    const result: HistoryTurn[] = [];
    for (const row of rows) {
      if (cancelled()) throw new Error("History request cancelled");
      if (row.text !== null) result.push(turn(row));
      if (result.length === 6) break;
    }
    return result;
  }
  const before = neighbors(true), after = neighbors(false);
  const older = before.length === 6 ? before.pop()!.id : null;
  const newer = after.length === 6 ? after.pop()!.id : null;
  return { name: anchor.chat_name, characterName: anchor.character_name, turns: [...before.reverse(), turn(anchor), ...after], older, newer };
}

/** Owned exclusively by one reader connection. All entries expire together on any external commit. */
export class ChatHistoryReader {
  private version = -1;
  private cache = new Map<string, { rows: SearchRow[]; bytes: number }>();
  private bytes = 0;
  constructor(private db: Database, private readonly sliceMs = 80) {}

  run(req: HistoryRequest, cancelled = () => false, remaining = HISTORY_PAGE_SIZE): HistorySlice {
    return this.db.transaction(() => {
      if (req.kind === "window") return contextWindow(this.db, req, cancelled);
      const { data_version } = this.db.query("PRAGMA data_version").get() as { data_version: number };
      if (this.version !== data_version) {
        this.cache.clear();
        this.bytes = 0;
        this.version = data_version;
      }
      return this.search(req, cancelled, remaining);
    })();
  }

  private search(req: Extract<HistoryRequest, { kind: "search" }>, cancelled: () => boolean, remaining: number): HistorySlice {
    const needle = req.query.trim().toLocaleLowerCase();
    const key = createHash("sha256").update(JSON.stringify([req.userId, req.scope, req.mode, needle])).digest("base64url");
    const cursor = req.cursor ? readCursor(req.cursor, key) : null;
    const bindings: SQLQueryBindings[] = [req.userId];
    const filter = scopeFilter(req.scope, bindings);
    const select = `SELECT c.id,c.name,c.updated_at,c.created_at,ch.name AS character_name
      FROM chats c LEFT JOIN characters ch ON ch.id=c.character_id AND ch.user_id=c.user_id
      WHERE c.user_id=? AND ${filter}`;
    // Resume an unfinished chat by ID even if new messages moved it up the
    // recents list. Keep the original sort boundary when continuing onward.
    const unfinished = cursor && (cursor.index !== null || cursor.inclusive)
      ? this.db.query(`${select} AND c.id=?`).get(...bindings, cursor.chat) as ChatRow | null
      : null;
    const boundary = cursor ? "AND (c.updated_at,c.id) < (?,?) AND c.id != ?" : "";
    if (cursor) bindings.push(cursor.time, cursor.chat, cursor.chat);
    const rest = this.db.query(`${select} ${boundary} ORDER BY c.updated_at DESC,c.id DESC`).iterate(...bindings) as Iterable<ChatRow>;
    function* chats() {
      if (unfinished) yield unfinished;
      yield* rest;
    }
    const hits: ChatHistoryHit[] = [];
    const deadline = performance.now() + this.sliceMs;
    const token = (position: Cursor) => Buffer.from(JSON.stringify(position)).toString("base64url");
    // A public cursor includes the verified next hit. An internal cursor skips
    // the last inspected row when the worker yields its read transaction.
    const nextPage = (position: Cursor) => ({ hits, next: token({ ...position, inclusive: true }) });
    for (const chat of chats()) {
      if (cancelled()) throw new Error("Search cancelled");
      const base = { chatId: chat.id, chatName: chat.name, createdAt: chat.created_at, characterName: chat.character_name || "" };
      const position: Cursor = { key, time: cursor?.chat === chat.id ? cursor.time : chat.updated_at, chat: chat.id, index: null, id: "" };
      if (req.mode === "chats") {
        if ([base.chatName, base.characterName].some(name => name.toLocaleLowerCase().includes(needle))) {
          if (hits.length === remaining) return nextPage(position);
          hits.push(base);
        }
      } else {
        const resume = cursor?.chat === chat.id && cursor.index !== null ? cursor : null;
        const cached = this.cache.get(chat.id);
        const rows = cached ? cached.rows : this.readRows(chat.id, resume);
        let buffered: SearchRow[] | null = cached || resume ? null : [];
        let bytes = 0;
        for (const row of rows) {
          // Match the SQLite BINARY tie-breaker when paging through cached rows.
          if (cached && resume && row.index >= resume.index!) {
            if (row.index > resume.index!) continue;
            const order = Buffer.compare(Buffer.from(row.id), Buffer.from(resume.id));
            if (order > 0 || (order === 0 && !resume.inclusive)) continue;
          }
          if (cancelled()) throw new Error("Search cancelled");
          if (buffered) {
            bytes += 160 + 2 * (row.text.length + row.folded.length + row.id.length + row.name.length);
            if (bytes <= cacheLimit) buffered.push(row);
            else buffered = null;
          }
          const at = row.folded.indexOf(needle);
          if (at >= 0) {
            if (hits.length === remaining) return nextPage({ ...position, index: row.index, id: row.id });
            const start = excerptStart(row, at);
            hits.push({ ...base, messageId: row.id, speaker: row.name,
              excerpt: row.text.slice(Math.max(0, start - 55), start + Math.min(needle.length, 160) + 85).trim() });
          }
          if (performance.now() >= deadline) return { hits, resume: token({ ...position, index: row.index, id: row.id }) };
        }
        if (buffered && buffered.length) {
          while (this.bytes + bytes > cacheLimit) {
            const first = this.cache.keys().next().value!;
            this.bytes -= this.cache.get(first)!.bytes;
            this.cache.delete(first);
          }
          this.cache.set(chat.id, { rows: buffered, bytes });
          this.bytes += bytes;
        }
      }
      if (performance.now() >= deadline) return { hits, resume: token(position) };
    }
    return { hits, next: null };
  }

  private *readRows(chatId: string, resume: Cursor | null): Generator<SearchRow> {
    const boundary = resume ? `AND (index_in_chat,id) ${resume.inclusive ? "<=" : "<"} (?,?)` : "";
    const args = resume ? [chatId, resume.index, resume.id] : [chatId];
    const rows = this.db.query(`SELECT ${columns} FROM messages m WHERE chat_id=? ${boundary}
      ORDER BY index_in_chat DESC,id DESC`).iterate(...args) as Iterable<MessageRow>;
    for (const row of rows) {
      const text = row.text ?? "";
      yield { id: row.id, index: row.index_in_chat, name: row.name, text, folded: text.toLocaleLowerCase() };
    }
  }
}
