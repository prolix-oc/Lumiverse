import { getDb } from "../../db/connection";

const FINALIZED_VISIBLE_MESSAGE = `(is_user = 1 OR content <> '')
  AND CASE WHEN json_valid(extra) THEN json_type(extra, '$.hidden') IS NOT 'true' ELSE 1 END`;

export function hasCortexStartupMessages(chatId: string, lag: number): boolean {
  if (lag === 0) return true;
  return getDb().query(`SELECT 1 FROM messages
    WHERE chat_id = ? AND ${FINALIZED_VISIBLE_MESSAGE}
    ORDER BY index_in_chat LIMIT 1 OFFSET ?`).get(chatId, lag - 1) !== null;
}

/** Newest eligible message position, or -1 if the buffer covers the whole chat. */
export function getCortexChunkEndLimit(chatId: string, lag: number): number | null {
  if (lag === 0) return null;
  const row = getDb().query(`SELECT index_in_chat FROM messages
    WHERE chat_id = ? AND ${FINALIZED_VISIBLE_MESSAGE}
    ORDER BY index_in_chat DESC LIMIT 1 OFFSET ?`).get(chatId, lag) as { index_in_chat: number } | null;
  return row?.index_in_chat ?? -1;
}

// Bind the limit twice. Use the current end message position so an insertion
// cannot make a chunk eligible while its stored range is waiting to be rebuilt.
export const CORTEX_CHUNK_WITHIN_LAG = `(? IS NULL OR EXISTS (
  SELECT 1 FROM messages
  WHERE id = cc.end_message_id AND chat_id = cc.chat_id AND index_in_chat <= ?
    AND ${FINALIZED_VISIBLE_MESSAGE}
))`;

export function isCortexChunkWithinLag(chatId: string, chunkId: string, limit: number | null): boolean {
  if (limit === null) return true;
  return getDb().query(`SELECT 1 FROM chat_chunks cc
    WHERE cc.chat_id = ? AND cc.id = ? AND ${CORTEX_CHUNK_WITHIN_LAG}`)
    .get(chatId, chunkId, limit, limit) !== null;
}

export function hasCortexChunksWithinLag(chatId: string, limit: number | null): boolean {
  return getDb().query(`SELECT 1 FROM chat_chunks cc
    WHERE cc.chat_id = ? AND ${CORTEX_CHUNK_WITHIN_LAG} LIMIT 1`)
    .get(chatId, limit, limit) !== null;
}
