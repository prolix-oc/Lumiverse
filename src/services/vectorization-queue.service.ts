import * as embeddingsSvc from "./embeddings.service";
import { getDb } from "../db/connection";
import { isInferenceSchedulingEnabled, withInferenceLease } from "./inference-scheduler";
import { scheduleChatMemoryRefresh } from "./chat-memory-cache.service";
import {
  canUseChatChunkVectorizationSubprocess,
  isChatChunkVectorizationSubprocessStartupError,
  processChatChunkVectorizationBatchInSubprocess,
  shutdownChatChunkVectorizationSubprocess,
  warnChatChunkVectorizationFallback,
} from "./chat-chunk-vectorization-client";
import {
  processChatChunkVectorizationBatch,
  type ChatChunkVectorizationBatchResult,
  type ChatChunkVectorizationTask,
} from "./chat-chunk-vectorization-runner";
import { isLanceDbMaintenanceRunning } from "./lancedb-maintenance-supervisor";
import type { WorldBookEntry, WorldBookVectorIndexStatus } from "../types/world-book";
import {
  desiredWorldBookVectorIndexStatus,
  isWorldBookEntryVectorEligible,
  worldBookVectorSettingsFingerprint,
} from "./world-book-vector-state";
import { worldBookVectorRetryEligibleSql } from "./world-book-vector-retry";
import { loadWorldBookVectorSettings } from "./world-book-vector-settings.service";

interface VectorizationJob {
  type: "chunk" | "world_book_entry";
  priority: number;
  userId: string;
  chatId: string;
  chunkId?: string;
  worldBookEntryId?: string;
  supersedesIndexed?: boolean;
  queuedAt: number;
}

const WORLD_BOOK_SWEEP_INTERVAL_MS = 60_000;
const WORLD_BOOK_SWEEP_LIMIT_PER_USER = 100;
const CHAT_CHUNK_REQUEUE_LIMIT = 500;
/** Coalesce lorebook-edit reindexes so typing does not native-write LanceDB each save. */
const WORLD_BOOK_VECTOR_SETTLE_MS = 2_500;
const WORLD_BOOK_VECTOR_MAX_WAIT_MS = 15_000;
const WORLD_BOOK_MAINTENANCE_POLL_MS = 250;

function normalizeWorldBookVectorIndexStatus(row: any): WorldBookVectorIndexStatus {
  if (
    row.vector_index_status === "not_enabled" ||
    row.vector_index_status === "pending" ||
    row.vector_index_status === "indexed" ||
    row.vector_index_status === "error"
  ) {
    return row.vector_index_status;
  }
  return desiredWorldBookVectorIndexStatus({
    vectorized: !!row.vectorized,
    disabled: !!row.disabled,
    content: typeof row.content === "string" ? row.content : "",
  });
}
function mergeVectorizationJobs(existing: VectorizationJob, incoming: VectorizationJob): void {
  existing.priority = Math.max(existing.priority, incoming.priority);
  existing.supersedesIndexed = !!(existing.supersedesIndexed || incoming.supersedesIndexed);
}

function remainingWorldBookSettleMs(queuedAt: number, now: number): number {
  const age = now - queuedAt;
  if (age >= WORLD_BOOK_VECTOR_MAX_WAIT_MS) return 0;
  return Math.max(0, WORLD_BOOK_VECTOR_SETTLE_MS - age);
}

function worldBookJobsHaveSettled(jobs: Array<Pick<VectorizationJob, "type" | "queuedAt">>, now: number): boolean {
  const worldBookJobs = jobs.filter((job) => job.type === "world_book_entry");
  if (worldBookJobs.length === 0) return true;
  const oldest = Math.min(...worldBookJobs.map((job) => job.queuedAt));
  if (now - oldest >= WORLD_BOOK_VECTOR_MAX_WAIT_MS) return true;
  return worldBookJobs.every((job) => remainingWorldBookSettleMs(job.queuedAt, now) === 0);
}

function nextProcessDelayMs(jobs: Array<Pick<VectorizationJob, "type" | "queuedAt">>, now: number): number {
  let delay = 100;
  for (const job of jobs) {
    if (job.type !== "world_book_entry") continue;
    delay = Math.max(delay, remainingWorldBookSettleMs(job.queuedAt, now));
  }
  return delay;
}

function shouldProcessWorldBookVectorizationJob(row: any, job: VectorizationJob | undefined): boolean {
  return row.retry_eligible !== 0 &&
    (normalizeWorldBookVectorIndexStatus(row) !== "indexed" || job?.supersedesIndexed === true);
}

function rowToWorldBookEntry(row: any): WorldBookEntry {
  const extensions = JSON.parse(row.extensions);
  const outlet_name = typeof extensions?.outlet_name === "string" && extensions.outlet_name.trim().length > 0
    ? extensions.outlet_name.trim()
    : typeof extensions?.outletName === "string" && extensions.outletName.trim().length > 0
      ? extensions.outletName.trim()
      : null;
  if (extensions && typeof extensions === "object") {
    delete extensions.outlet_name;
    delete extensions.outletName;
  }
  return {
    ...row,
    outlet_name,
    key: JSON.parse(row.key),
    keysecondary: JSON.parse(row.keysecondary),
    role: row.role || null,
    selective: !!row.selective,
    constant: !!row.constant,
    disabled: !!row.disabled,
    group_override: !!row.group_override,
    case_sensitive: !!row.case_sensitive,
    match_whole_words: !!row.match_whole_words,
    use_regex: !!row.use_regex,
    prevent_recursion: !!row.prevent_recursion,
    exclude_recursion: !!row.exclude_recursion,
    delay_until_recursion: !!row.delay_until_recursion,
    use_probability: !!row.use_probability,
    vectorized: !!row.vectorized,
    vector_index_status: normalizeWorldBookVectorIndexStatus(row),
    vector_indexed_at: row.vector_indexed_at ?? null,
    vector_index_error: row.vector_index_error || null,
    scan_depth: row.scan_depth ?? null,
    automation_id: row.automation_id || null,
    extensions,
  };
}

class VectorizationQueue {
  private queue: VectorizationJob[] = [];
  private processing = false;
  private processingTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Add a job to the vectorization queue with priority-based ordering.
   */
  add(job: VectorizationJob) {
    const existing = this.queue.findIndex(
      (j) =>
        j.type === job.type &&
        j.userId === job.userId &&
        j.chatId === job.chatId &&
        j.chunkId === job.chunkId &&
        j.worldBookEntryId === job.worldBookEntryId,
    );

    if (existing >= 0) {
      mergeVectorizationJobs(this.queue[existing], job);
      this.queue[existing].queuedAt = job.queuedAt;
      this.scheduleProcessing();
      return;
    }

    this.queue.push(job);
    this.queue.sort((a, b) => b.priority - a.priority);
    this.scheduleProcessing();
  }

  private scheduleProcessing() {
    if (this.processingTimer) {
      clearTimeout(this.processingTimer);
      this.processingTimer = null;
    }
    const delayMs = nextProcessDelayMs(this.queue, Date.now());
    this.processingTimer = setTimeout(() => {
      this.processingTimer = null;
      this.processQueue();
    }, delayMs);
  }

  private async awaitLanceMaintenanceIdle(): Promise<void> {
    while (isLanceDbMaintenanceRunning()) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, WORLD_BOOK_MAINTENANCE_POLL_MS);
      await promise;
    }
  }

  private async processQueue() {
    if (this.processing || this.queue.length === 0) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        if (this.queue[0].type === "world_book_entry") {
          if (!worldBookJobsHaveSettled(this.queue, Date.now())) {
            this.scheduleProcessing();
            return;
          }
          await this.awaitLanceMaintenanceIdle();
          if (this.queue.length === 0 || this.queue[0].type !== "world_book_entry") continue;
          if (!worldBookJobsHaveSettled(this.queue, Date.now())) {
            this.scheduleProcessing();
            return;
          }
        }
        const userId = this.queue[0].userId;
        let maxBatch = 10;
        try {
          const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
          maxBatch = Math.max(1, Math.min(cfg.batch_size, 200));
        } catch {}
        const batch = this.takeBatch(maxBatch);

        if (batch[0].type === "chunk") {
          await this.processChunkBatch(batch);
        } else {
          await this.processWorldBookEntryBatch(batch);
        }

        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 100);
        await promise;
      }
    } finally {
      this.processing = false;
    }
  }

  private takeBatch(maxSize: number): VectorizationJob[] {
    if (this.queue.length === 0) return [];

    const firstType = this.queue[0].type;
    const firstUserId = this.queue[0].userId;

    const batch: VectorizationJob[] = [];
    let i = 0;

    while (i < this.queue.length && batch.length < maxSize) {
      if (this.queue[i].type === firstType && this.queue[i].userId === firstUserId) {
        batch.push(this.queue.splice(i, 1)[0]);
      } else {
        i++;
      }
    }

    return batch;
  }

  private async processChunkBatch(jobs: VectorizationJob[]) {
    try {
      const tasks = jobs
        .filter((job): job is VectorizationJob & { chunkId: string } => typeof job.chunkId === "string" && job.chunkId.length > 0)
        .map<ChatChunkVectorizationTask>((job) => ({
          userId: job.userId,
          chatId: job.chatId,
          chunkId: job.chunkId,
        }));
      if (tasks.length === 0) return;

      let result: ChatChunkVectorizationBatchResult;
      if (canUseChatChunkVectorizationSubprocess()) {
        try {
          // The subprocess performs the embedding HTTP call, so lease the
          // batch from the host while it runs. One dispatch is bounded by the
          // queue's batch size, which keeps interactive preemption responsive.
          result = await withInferenceLease(
            {
              userId: jobs[0].userId,
              endpoint: isInferenceSchedulingEnabled(jobs[0].userId)
                ? embeddingsSvc.resolvePrimaryEmbeddingEndpoint(jobs[0].userId)
                : null,
              requestClass: "bulk",
              purpose: "chat-chunk-vectorization",
            },
            (lease) => processChatChunkVectorizationBatchInSubprocess(tasks, {
              signal: lease.signal,
            }),
          );
        } catch (err) {
          if (!isChatChunkVectorizationSubprocessStartupError(err)) throw err;
          warnChatChunkVectorizationFallback();
          result = await processChatChunkVectorizationBatch(tasks);
        }
      } else {
        warnChatChunkVectorizationFallback();
        result = await processChatChunkVectorizationBatch(tasks);
      }

      const failedChunkIds = new Set(result.failedChunkIds);

      for (const job of jobs) {
        if (job.chunkId && failedChunkIds.has(job.chunkId) && job.priority > 0) {
          this.add({ ...job, priority: job.priority - 1 });
        }
      }

      for (const chatId of result.refreshedChatIds) {
        scheduleChatMemoryRefresh(jobs[0].userId, chatId, 7);
      }

      if (result.processedCount > 0) {
        console.info(`[vectorization] Processed ${result.processedCount} chunk(s)`);
      }
    } catch (err) {
      // Preemption is deliberate, not a failure: requeue at the same priority
      // so interactive traffic can use the model without decaying this work.
      if ((err as { code?: string } | null)?.code === "INFERENCE_PREEMPTED") {
        for (const job of jobs) this.add(job);
        return;
      }
      console.warn("[vectorization] Chunk batch failed, requeueing with lower priority", err);
      for (const job of jobs) {
        if (job.priority > 0) {
          this.add({ ...job, priority: job.priority - 1 });
        }
      }
    }
  }

  private async processWorldBookEntryBatch(jobs: VectorizationJob[]) {
    const entryIds = Array.from(new Set(jobs.map((job) => job.worldBookEntryId).filter((id): id is string => !!id)));
    if (entryIds.length === 0) return;

    const placeholders = entryIds.map(() => "?").join(", ");
    const rows = getDb()
      .query(`
        SELECT e.*, wb.name AS world_book_name, ${worldBookVectorRetryEligibleSql("e")} AS retry_eligible
        FROM world_book_entries e
        JOIN world_books wb ON wb.id = e.world_book_id
        WHERE wb.user_id = ?
          AND e.id IN (${placeholders})
        ORDER BY wb.name COLLATE NOCASE, e.updated_at ASC
      `)
      .all(jobs[0].userId, ...entryIds) as any[];

    const jobsByEntryId = new Map(jobs.map((job) => [job.worldBookEntryId, job] as const));
    const rowsToProcess = rows.filter((row) => shouldProcessWorldBookVectorizationJob(row, jobsByEntryId.get(String(row.id))));
    if (rows.length === 0) return;

    const entries = rowsToProcess.map(rowToWorldBookEntry);
    const userId = jobs[0].userId;
    const bookCounts = new Map<string, number>();
    for (const row of rows) {
      const name = String(row.world_book_name || "Untitled world book");
      bookCounts.set(name, (bookCounts.get(name) ?? 0) + 1);
    }
    const bookParts = Array.from(bookCounts.entries()).map(([name, count]) => `${name} (${count})`);
    const bookLabel = bookParts.length === 1
      ? bookParts[0]
      : `${bookParts.slice(0, 5).join(", ")}${bookParts.length > 5 ? `, +${bookParts.length - 5} more books` : ""}`;
    let indexed = 0;
    let failed = 0;
    let deferred = entryIds.length - entries.length;
    let removed = 0;
    if (entries.length > 0) {
      const settingsFingerprint = worldBookVectorSettingsFingerprint(loadWorldBookVectorSettings(userId));
      let configFingerprint: string | undefined;
      try {
        configFingerprint = embeddingsSvc.getWorldBookReindexConfigFingerprint(userId);
        const result = await embeddingsSvc.reindexWorldBookEntries(userId, entries, {
          force: true,
          optimizeAfter: false,
          rebuildVectorIndex: false,
          background: true,
        });
        ({ indexed, failed, removed } = result);
        deferred += result.deferred;
      } catch (err) {
        console.warn("[vectorization] World-book reindex failed:", err);
        if (configFingerprint) {
          try {
            failed = await embeddingsSvc.markWorldBookEntriesVectorErrorIfCurrent(
              userId,
              entries.filter(isWorldBookEntryVectorEligible),
              err,
              settingsFingerprint,
              configFingerprint,
              true,
            );
          } catch (stateError) {
            console.warn("[vectorization] Failed to record world-book indexing error:", stateError);
          }
        }
        deferred += entries.length - failed;
      }
    }
    console[failed > 0 ? "warn" : "info"](
      `[vectorization] World book indexing for ${bookLabel}: indexed ${indexed}, failed ${failed}, deferred ${deferred}, removed ${removed}`,
    );
  }

  getStatus() {
    return {
      queueLength: this.queue.length,
      processing: this.processing,
      chunkJobs: this.queue.filter((j) => j.type === "chunk").length,
      worldBookJobs: this.queue.filter((j) => j.type === "world_book_entry").length,
    };
  }
}

const queue = new VectorizationQueue();

export function queueChunkVectorization(userId: string, chatId: string, chunkId: string, priority = 5) {
  queue.add({
    type: "chunk",
    priority,
    userId,
    chatId,
    chunkId,
    queuedAt: Date.now(),
  });
}

export function queuePendingChatChunkVectorization(userId: string, chatId: string, priority = 4): number {
  const rows = getDb().query(
    `SELECT id
     FROM chat_chunks
     WHERE chat_id = ? AND vectorized_at IS NULL
     ORDER BY updated_at ASC,
              message_range_start IS NULL ASC,
              message_range_start ASC,
              message_range_end ASC,
              id ASC`,
  ).all(chatId) as Array<{ id: string }>;

  for (const row of rows) {
    queueChunkVectorization(userId, chatId, row.id, priority);
  }

  return rows.length;
}

export async function queueStaleChatChunkVectorization(limit = CHAT_CHUNK_REQUEUE_LIMIT, priority = 2): Promise<number> {
  const rows = getDb().query(
    `SELECT cc.id, cc.chat_id, c.user_id
     FROM chat_chunks cc
     JOIN chats c ON c.id = cc.chat_id
     WHERE cc.vectorized_at IS NULL
     ORDER BY c.updated_at DESC,
              cc.updated_at ASC,
              cc.message_range_start IS NULL ASC,
              cc.message_range_start ASC,
              cc.message_range_end ASC,
              cc.id ASC
     LIMIT ?`,
  ).all(Math.max(1, limit)) as Array<{ id: string; chat_id: string; user_id: string }>;

  const eligibleUsers = new Map<string, boolean>();
  let queued = 0;
  for (const row of rows) {
    let eligible = eligibleUsers.get(row.user_id);
    if (eligible === undefined) {
      const cfg = await embeddingsSvc.getEmbeddingConfig(row.user_id);
      eligible = !!(cfg.enabled && cfg.vectorize_chat_messages && cfg.has_api_key);
      eligibleUsers.set(row.user_id, eligible);
    }
    if (!eligible) continue;
    queueChunkVectorization(row.user_id, row.chat_id, row.id, priority);
    queued++;
  }

  return queued;
}

export function queueWorldBookEntryVectorization(
  userId: string,
  entryId: string,
  priority = 4,
  supersedesIndexed = false,
) {
  queue.add({
    type: "world_book_entry",
    priority,
    userId,
    chatId: "",
    worldBookEntryId: entryId,
    supersedesIndexed,
    queuedAt: Date.now(),
  });
}

async function sweepWorldBookVectorizationQueue() {
  try {
    const users = getDb().query(
      `SELECT DISTINCT wb.user_id AS user_id
       FROM world_book_entries e
       JOIN world_books wb ON wb.id = e.world_book_id
       WHERE e.vectorized = 1`
    ).all() as Array<{ user_id: string }>;

    for (const { user_id: userId } of users) {
      const cfg = await embeddingsSvc.getEmbeddingConfig(userId);
      if (!cfg.enabled || !cfg.vectorize_world_books || !cfg.has_api_key) continue;

      const rows = getDb().query(
        `SELECT e.id
         FROM world_book_entries e
         JOIN world_books wb ON wb.id = e.world_book_id
         WHERE wb.user_id = ?
           AND e.vectorized = 1
           AND e.disabled = 0
           AND length(trim(e.content)) > 0
           AND e.vector_index_status IN ('pending', 'error', 'not_enabled')
           AND ${worldBookVectorRetryEligibleSql("e")}
         ORDER BY CASE e.vector_index_status
           WHEN 'pending' THEN 0
           WHEN 'error' THEN 1
           ELSE 2
         END,
         COALESCE(e.vector_indexed_at, 0) ASC,
         e.updated_at ASC
         LIMIT ?`
      ).all(userId, WORLD_BOOK_SWEEP_LIMIT_PER_USER) as Array<{ id: string }>;

      for (const row of rows) {
        queueWorldBookEntryVectorization(userId, row.id, 2);
      }
    }
  } catch (err) {
    console.warn("[vectorization] World book sweep failed:", err);
  }
}

export function getQueueStatus() {
  return queue.getStatus();
}

export const __test__ = {
  sweepWorldBookVectorizationQueue,
  mergeVectorizationJobs,
  shouldProcessWorldBookVectorizationJob,
  WORLD_BOOK_VECTOR_SETTLE_MS,
  WORLD_BOOK_VECTOR_MAX_WAIT_MS,
  worldBookJobsHaveSettled,
  remainingWorldBookSettleMs,
  nextProcessDelayMs,
};

/**
 * Clean up expired query vector cache entries.
 * Should be called periodically (e.g., every hour).
 */
export function cleanupQueryCache() {
  const now = Math.floor(Date.now() / 1000);
  const result = getDb().query("DELETE FROM query_vector_cache WHERE expires_at < ?").run(now);
  if (result.changes > 0) {
    console.info(`[vectorization] Cleaned up ${result.changes} expired query cache entries`);
  }
}

let _queryCacheCleanupTimer: ReturnType<typeof setInterval> | null = null;
let _worldBookSweepTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Timer callbacks must never throw: an uncaught error inside setInterval takes
 * down the whole process (a locked database did exactly that during the hourly
 * query-cache cleanup). Log and let the next tick retry instead.
 */
function runMaintenanceJob(name: string, job: () => unknown): void {
  try {
    const result = job();
    if (result instanceof Promise) {
      result.catch((err) => console.error(`[vectorization] ${name} failed:`, err));
    }
  } catch (err) {
    console.error(`[vectorization] ${name} failed:`, err);
  }
}

export function startVectorizationQueueMaintenance(): void {
  if (!_queryCacheCleanupTimer) {
    _queryCacheCleanupTimer = setInterval(
      () => runMaintenanceJob("query cache cleanup", cleanupQueryCache),
      3600_000,
    );
  }
  if (!_worldBookSweepTimer) {
    _worldBookSweepTimer = setInterval(
      () => runMaintenanceJob("world book sweep", sweepWorldBookVectorizationQueue),
      WORLD_BOOK_SWEEP_INTERVAL_MS,
    );
  }

  // Kick off a passive startup scan so pre-existing pending entries don't have to
  // wait for the first interval tick before being picked up.
  runMaintenanceJob("world book sweep", sweepWorldBookVectorizationQueue);
}

export function stopQueryCacheCleanup(): void {
  if (_queryCacheCleanupTimer) {
    clearInterval(_queryCacheCleanupTimer);
    _queryCacheCleanupTimer = null;
  }
}

export function stopWorldBookVectorizationSweep(): void {
  if (_worldBookSweepTimer) {
    clearInterval(_worldBookSweepTimer);
    _worldBookSweepTimer = null;
  }
}

export function stopChatChunkVectorizationWorker(): Promise<void> {
  return shutdownChatChunkVectorizationSubprocess();
}
