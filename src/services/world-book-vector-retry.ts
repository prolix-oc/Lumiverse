import type { Database } from "bun:sqlite";

const MAX_ATTEMPTS = 5;
const INITIAL_RETRY_DELAY_SECONDS = 120;

export interface WorldBookVectorFailure {
  retryable: boolean;
  retryAfterMs?: number;
}

export function worldBookVectorRetryEligibleSql(entryAlias: string): string {
  return `(${entryAlias}.vector_index_status <> 'error' OR NOT EXISTS (
    SELECT 1 FROM world_book_vector_retries retry
    WHERE retry.entry_id = ${entryAlias}.id AND (retry.retry_at IS NULL OR retry.retry_at > unixepoch())
  ))`;
}

/** Call in the same transaction that marks the entries as failed. */
export function recordWorldBookVectorFailures(
  db: Database,
  entryIds: string[],
  failure: WorldBookVectorFailure,
  restartAttempts: boolean,
): void {
  const now = Math.floor(Date.now() / 1000);
  const providerDelay = Math.ceil((failure.retryAfterMs ?? 0) / 1000);
  const retryAfterSeconds = Number.isSafeInteger(now + providerDelay) ? providerDelay : 0;
  const previous = db.query("SELECT attempts FROM world_book_vector_retries WHERE entry_id = ?");
  const write = db.query(`INSERT INTO world_book_vector_retries (entry_id, attempts, retry_at) VALUES (?, ?, ?)
    ON CONFLICT(entry_id) DO UPDATE SET attempts = excluded.attempts, retry_at = excluded.retry_at`);

  for (const id of entryIds) {
    const retry = restartAttempts ? null : previous.get(id) as { attempts: number } | null;
    const attempts = (retry?.attempts ?? 0) + 1;
    const retryAt = failure.retryable && attempts < MAX_ATTEMPTS
      ? now + Math.max(INITIAL_RETRY_DELAY_SECONDS * 2 ** (attempts - 1), retryAfterSeconds)
      : null;
    write.run(id, attempts, retryAt);
  }
}
