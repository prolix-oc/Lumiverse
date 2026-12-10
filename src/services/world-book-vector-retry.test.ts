import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import {
  EMBEDDING_SETTINGS_KEY,
  embeddingProfileSecretKey,
  reindexWorldBookEntries,
  updateEmbeddingConfig,
} from "./embeddings.service";
import { embeddingCache } from "./embedding-cache";
import { DEFAULT_INFERENCE_SCHEDULER_CONFIG } from "./inference-scheduler/config";
import { __test__ as scheduler, getInferenceSchedulerStatus, withInferenceLease } from "./inference-scheduler/scheduler";
import * as secrets from "./secrets.service";
import { putSetting } from "./settings.service";
import { stubVectorStore } from "./test-fixtures/vector-store";
import { __test__ as queue, getQueueStatus } from "./vectorization-queue.service";
import * as vectorStores from "./vector-store";
import { getEntry, updateEntry } from "./world-books.service";
import * as vectorizationQueue from "./vectorization-queue.service";

const USER = "owner";
const ENTRY = "entry";
const PROFILE = "55555555-5555-4555-8555-555555555555";
const ENDPOINT = "http://127.0.0.1:5999/v1/embeddings";
const baseline = await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text();
const spies: Array<{ mockRestore(): void }> = [];

function currentEntry() {
  const entry = getEntry(USER, ENTRY);
  if (!entry) throw new Error("Missing fixture entry");
  return entry;
}

function retryState() {
  return getDb().query("SELECT attempts, retry_at FROM world_book_vector_retries WHERE entry_id = ?")
    .get(ENTRY) as { attempts: number; retry_at: number | null } | null;
}

function reindex(background: boolean) {
  return reindexWorldBookEntries(USER, [currentEntry()], { force: true, optimizeAfter: false, background });
}

function mockEmbeddingResponse(status: number, headers?: HeadersInit) {
  const mock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () =>
    status === 200
      ? Response.json({ data: [{ embedding: [0.5, 0.25] }] })
      : Response.json({ error: { message: "Fixture provider error" } }, { status, headers }),
  { preconnect() {} }) as typeof fetch);
  spies.push(mock);
  return mock;
}

async function waitUntil(condition: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await Bun.sleep(10);
  expect(condition()).toBe(true);
}

beforeEach(() => {
  const db = initDatabase(":memory:");
  db.run(baseline);
  db.query("INSERT INTO user (id, name, email) VALUES (?, 'Owner', 'owner@example.test')").run(USER);
  db.query("INSERT INTO world_books (id, user_id, name) VALUES ('book', ?, 'Fixture book')").run(USER);
  db.query(`INSERT INTO world_book_entries (id, world_book_id, uid, content, vectorized, vector_index_status)
    VALUES (?, 'book', 'fixture', 'There is a library near the capital.', 1, 'pending')`).run(ENTRY);
  const profile = {
    id: PROFILE, name: "Fixture", provider: "openai-compatible", model: "text-embedding-3-small",
    api_url: ENDPOINT, dimensions: 2, enabled: true,
  };
  putSetting(USER, EMBEDDING_SETTINGS_KEY, {
    ...profile, vectorize_world_books: true, connectionProfiles: [profile], primaryProfileId: PROFILE,
  });
  const store = stubVectorStore({ deleteByFilter: async () => {}, upsert: async () => {} });
  store.capabilities.supportsOptimize = false;
  const mockSecret = async (_userId: string, key: string) =>
    key === embeddingProfileSecretKey(PROFILE) ? "fixture-key" : null;
  spies.push(
    spyOn(secrets, "getSecret").mockImplementation(mockSecret),
    spyOn(secrets, "getSecretForStatus").mockImplementation(mockSecret),
    spyOn(secrets, "putSecret").mockResolvedValue(undefined),
    spyOn(vectorStores, "getActiveVectorStore").mockResolvedValue(store),
    spyOn(console, "warn").mockImplementation(() => {}),
  );
  scheduler.reset();
  embeddingCache.clear();
});

afterEach(() => {
  while (spies.length) spies.pop()?.mockRestore();
  scheduler.reset();
  closeDatabase();
});

test("the passive sweep logs a failed batch and respects backoff and exhaustion", async () => {
  const fetch = mockEmbeddingResponse(503, { "Retry-After": "180" });
  const warn = spyOn(console, "warn");
  await queue.sweepWorldBookVectorizationQueue();
  expect(getQueueStatus().worldBookJobs).toBe(1);
  await waitUntil(() => getQueueStatus().queueLength === 0 && !getQueueStatus().processing, 4000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(currentEntry().vector_index_status).toBe("error");
  expect(retryState()).toMatchObject({ attempts: 1 });
  expect(retryState()?.retry_at ?? 0).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 179);
  expect(warn).toHaveBeenCalledWith(
    "[vectorization] World book indexing for Fixture book (1): indexed 0, failed 1, deferred 0, removed 0",
  );

  await queue.sweepWorldBookVectorizationQueue();
  expect(getQueueStatus().worldBookJobs).toBe(0);
  expect(await reindex(true)).toMatchObject({ current: 1, indexed: 0, failed: 0, deferred: 1 });
  expect(fetch).toHaveBeenCalledTimes(1);

  for (const [attempts, delay] of [[2, 240], [3, 480], [4, 960], [5, null]] as const) {
    getDb().run("UPDATE world_book_vector_retries SET retry_at = unixepoch() - 1");
    const before = Math.floor(Date.now() / 1000);
    expect(await reindex(true)).toMatchObject({ current: 1, indexed: 0, failed: 1, deferred: 0 });
    const state = retryState();
    expect(state?.attempts).toBe(attempts);
    if (delay === null) {
      expect(state?.retry_at).toBeNull();
    } else {
      expect(state?.retry_at ?? 0).toBeGreaterThanOrEqual(before + delay);
    }
  }
  await queue.sweepWorldBookVectorizationQueue();
  expect(getQueueStatus().worldBookJobs).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(5);

  mockEmbeddingResponse(200);
  expect(await reindex(false)).toMatchObject({ indexed: 1, failed: 0, deferred: 0 });
  expect(currentEntry().vector_index_status).toBe("indexed");
  expect(retryState()).toBeNull();
});

test("credential failures wait for a connection fix or a relevant entry edit", async () => {
  const fetch = mockEmbeddingResponse(401);
  expect(await reindex(true)).toMatchObject({ failed: 1, deferred: 0 });
  expect(retryState()).toEqual({ attempts: 1, retry_at: null });
  expect(await reindex(true)).toMatchObject({ failed: 0, deferred: 1 });
  expect(fetch).toHaveBeenCalledTimes(1);

  await updateEmbeddingConfig(USER, { api_key: "replacement-key" });
  expect(retryState()).toBeNull();
  expect(await reindex(true)).toMatchObject({ failed: 1, deferred: 0 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(retryState()).toEqual({ attempts: 1, retry_at: null });

  spies.push(spyOn(vectorizationQueue, "queueWorldBookEntryVectorization").mockImplementation(() => {}));
  updateEntry(USER, ENTRY, { content: "The library has moved to another city." });
  expect(currentEntry().vector_index_status).toBe("pending");
  expect(retryState()).toBeNull();
});

test("a retry blocked while waiting for an inference lease sends no request", async () => {
  scheduler.setHost(true);
  scheduler.setConfig({
    ...DEFAULT_INFERENCE_SCHEDULER_CONFIG,
    enabled: true, unifiedLocalPool: true, concurrency: 1, preemptBackground: false,
  });
  const fetch = mockEmbeddingResponse(200);
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const slot = withInferenceLease(
    { userId: USER, endpoint: ENDPOINT, requestClass: "interactive" },
    async () => {
      started.resolve();
      await held.promise;
    },
  );
  await started.promise;
  let result: ReturnType<typeof reindex> | undefined;
  try {
    result = reindex(true);
    await waitUntil(() => getInferenceSchedulerStatus(USER).resources.some(
      (resource) => resource.waiting.length > 0,
    ), 1000);
    getDb().transaction(() => {
      getDb().run("UPDATE world_book_entries SET vector_index_status = 'error' WHERE id = 'entry'");
      getDb().run("INSERT INTO world_book_vector_retries (entry_id, attempts, retry_at) VALUES ('entry', 1, NULL)");
    })();
  } finally {
    held.resolve();
    await slot;
  }
  expect(await result).toMatchObject({ current: 1, indexed: 0, failed: 0, deferred: 1 });
  expect(retryState()).toEqual({ attempts: 1, retry_at: null });
  expect(fetch).toHaveBeenCalledTimes(0);
});
