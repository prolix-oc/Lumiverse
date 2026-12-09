ALTER TABLE chat_chunks ADD COLUMN cortex_live_attempted INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_cc_cortex_live_pending ON chat_chunks(chat_id)
  WHERE cortex_warmup_signature IS NULL AND cortex_live_attempted = 0;
