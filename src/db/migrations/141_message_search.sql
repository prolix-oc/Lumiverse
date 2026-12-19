-- Global message search: one trigram FTS index over every message's active
-- swipe text, independent of chat. Find-in-chat and history search keep their
-- scoped queries; this index answers "where did anyone say X".
--
-- The indexed text is the shared active-swipe projection from
-- src/db/searchable-message.ts: the selected swipe when it holds text, else
-- `content`, and NULL for Loom-injected messages (they are not real turns).
-- Keep this view text byte-identical to `searchableMessageText`; a unit test
-- asserts the stored view contains that expression.
--
-- FTS5 external content points at `message_search_text`, never at a view with
-- JSON table-valued functions inside (see 137 for why), so MATCH stays a pure
-- index lookup. Rows exist only for searchable messages, and the triggers keep
-- the projection and the index in lockstep for edits, swipes, and deletes.
CREATE VIEW message_search_source AS
SELECT m.id AS message_id, m.chat_id AS chat_id, m.is_user AS is_user, m.send_date AS send_date, CASE WHEN CASE WHEN m.extra='{}' OR NOT json_valid(m.extra) THEN 0
  ELSE CASE json_type(m.extra,'$._loom_inject')
    WHEN 'object' THEN 1 WHEN 'array' THEN 1 WHEN 'true' THEN 1
    WHEN 'text' THEN json_extract(m.extra,'$._loom_inject')!=''
    WHEN 'integer' THEN json_extract(m.extra,'$._loom_inject')!=0
    WHEN 'real' THEN json_extract(m.extra,'$._loom_inject')!=0
    ELSE 0 END END THEN NULL ELSE CASE
  WHEN m.swipes='[]' OR NOT json_valid(m.swipes) THEN m.content
  WHEN json_type(m.swipes)!='array' OR (typeof(m.swipe_id)='integer' AND m.swipe_id<0) THEN m.content
  WHEN json_type(m.swipes, '$[' || CASE WHEN typeof(m.swipe_id)='integer' THEN m.swipe_id ELSE 0 END || ']')='text' THEN json_extract(m.swipes, '$[' || CASE WHEN typeof(m.swipe_id)='integer' THEN m.swipe_id ELSE 0 END || ']')
  ELSE m.content END END AS text
FROM messages m;

CREATE TABLE message_search_text (
  rowid INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL,
  is_user INTEGER NOT NULL,
  send_date INTEGER NOT NULL,
  text TEXT NOT NULL
);

CREATE INDEX idx_message_search_text_chat ON message_search_text(chat_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  text,
  content='message_search_text',
  content_rowid='rowid',
  tokenize='trigram'
);

-- One transactional backfill at upgrade; a failed migration rolls back in full.
INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
  SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
  WHERE text IS NOT NULL AND text <> '';
INSERT INTO messages_fts(messages_fts) VALUES('rebuild');

CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = new.id;
  DELETE FROM message_search_text WHERE message_id = new.id;
  INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
    SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
    WHERE message_id = new.id AND text IS NOT NULL AND text <> '';
  INSERT INTO messages_fts(rowid, text)
    SELECT rowid, text FROM message_search_text WHERE message_id = new.id;
END;

CREATE TRIGGER messages_search_delete BEFORE DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = old.id;
  DELETE FROM message_search_text WHERE message_id = old.id;
END;

CREATE TRIGGER messages_search_update BEFORE UPDATE OF id, chat_id, send_date, content, swipes, swipe_id, extra ON messages
WHEN old.id IS NOT new.id
  OR old.chat_id IS NOT new.chat_id
  OR old.send_date IS NOT new.send_date
  OR old.content IS NOT new.content
  OR old.swipes IS NOT new.swipes
  OR old.swipe_id IS NOT new.swipe_id
  OR old.extra IS NOT new.extra
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE message_id = old.id;
  DELETE FROM message_search_text WHERE message_id = old.id;
END;

CREATE TRIGGER messages_search_update_after AFTER UPDATE OF id, chat_id, send_date, content, swipes, swipe_id, extra ON messages
WHEN old.id IS NOT new.id
  OR old.chat_id IS NOT new.chat_id
  OR old.send_date IS NOT new.send_date
  OR old.content IS NOT new.content
  OR old.swipes IS NOT new.swipes
  OR old.swipe_id IS NOT new.swipe_id
  OR old.extra IS NOT new.extra
BEGIN
  INSERT INTO message_search_text(message_id, chat_id, is_user, send_date, text)
    SELECT message_id, chat_id, is_user, send_date, text FROM message_search_source
    WHERE message_id = new.id AND text IS NOT NULL AND text <> '';
  INSERT INTO messages_fts(rowid, text)
    SELECT rowid, text FROM message_search_text WHERE message_id = new.id;
END;

-- Chat deletion cascades into messages; whether SQLite runs the message delete
-- trigger for foreign-key cascades depends on the pragmas in play, so clean up
-- any projection rows the cascade left behind. Idempotent when it already ran.
CREATE TRIGGER messages_search_chat_delete AFTER DELETE ON chats BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text)
    SELECT 'delete', rowid, text FROM message_search_text WHERE chat_id = old.id;
  DELETE FROM message_search_text WHERE chat_id = old.id;
END;
