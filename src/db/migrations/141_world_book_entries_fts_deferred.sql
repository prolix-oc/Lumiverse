-- 141: Defer world_book_entries_fts trigram maintenance to a durable dirty queue
-- drained in bounded slices by the database subprocess. Large lorebook imports
-- and deletes no longer block the HTTP/WebSocket event loop on synchronous
-- trigram indexing while preserving full trigram search accuracy.

CREATE TABLE IF NOT EXISTS world_book_entries_fts_dirty (
  entry_rowid INTEGER PRIMARY KEY,
  world_book_id TEXT NOT NULL,
  indexed INTEGER NOT NULL DEFAULT 0 CHECK(indexed IN (0, 1)),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1)),
  old_comment TEXT,
  old_content TEXT,
  old_key TEXT,
  old_keysecondary TEXT
);

CREATE INDEX IF NOT EXISTS idx_wbe_fts_dirty_book ON world_book_entries_fts_dirty(world_book_id);

INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('automerge', 0);
INSERT INTO world_book_entries_fts(world_book_entries_fts, rank) VALUES('usermerge', 4);

DROP TRIGGER IF EXISTS world_book_entries_fts_insert;
DROP TRIGGER IF EXISTS world_book_entries_fts_delete;
DROP TRIGGER IF EXISTS world_book_entries_fts_update;
DROP TRIGGER IF EXISTS world_book_entries_fts_update_after;
DROP TRIGGER IF EXISTS world_book_entries_fts_move;

CREATE TRIGGER world_book_entries_fts_insert AFTER INSERT ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts_dirty(entry_rowid, world_book_id, indexed, deleted)
    VALUES (NEW.rowid, NEW.world_book_id, 0, 0)
    ON CONFLICT(entry_rowid) DO UPDATE SET
      world_book_id = excluded.world_book_id,
      deleted = 0;
END;

CREATE TRIGGER world_book_entries_fts_delete BEFORE DELETE ON world_book_entries BEGIN
  INSERT INTO world_book_entries_fts_dirty(
    entry_rowid, world_book_id, indexed, deleted, old_comment, old_content, old_key, old_keysecondary
  )
    VALUES (OLD.rowid, OLD.world_book_id, 1, 1, OLD.comment, OLD.content, OLD.key, OLD.keysecondary)
    ON CONFLICT(entry_rowid) DO UPDATE SET
      deleted = 1;
  DELETE FROM world_book_entries_fts_dirty
    WHERE entry_rowid = OLD.rowid AND indexed = 0;
END;

CREATE TRIGGER world_book_entries_fts_update
BEFORE UPDATE OF comment, content, key, keysecondary ON world_book_entries
WHEN OLD.comment IS NOT NEW.comment
  OR OLD.content IS NOT NEW.content
  OR OLD.key IS NOT NEW.key
  OR OLD.keysecondary IS NOT NEW.keysecondary
BEGIN
  INSERT INTO world_book_entries_fts_dirty(
    entry_rowid, world_book_id, indexed, deleted, old_comment, old_content, old_key, old_keysecondary
  )
    VALUES (OLD.rowid, NEW.world_book_id, 1, 0, OLD.comment, OLD.content, OLD.key, OLD.keysecondary)
    ON CONFLICT(entry_rowid) DO UPDATE SET
      world_book_id = excluded.world_book_id,
      deleted = 0;
END;

CREATE TRIGGER world_book_entries_fts_move
AFTER UPDATE OF world_book_id ON world_book_entries
WHEN OLD.world_book_id IS NOT NEW.world_book_id
BEGIN
  UPDATE world_book_entries_fts_dirty
    SET world_book_id = NEW.world_book_id
    WHERE entry_rowid = NEW.rowid AND deleted = 0;
END;
