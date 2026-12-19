CREATE TABLE world_book_vector_retries (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES world_book_entries(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL,
  retry_at INTEGER
);

CREATE TRIGGER world_book_vector_retries_reset AFTER UPDATE OF vector_index_status ON world_book_entries
WHEN OLD.vector_index_status = 'error' AND NEW.vector_index_status <> 'error' BEGIN
  DELETE FROM world_book_vector_retries WHERE entry_id = NEW.id;
END;
