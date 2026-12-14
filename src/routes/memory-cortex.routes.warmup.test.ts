import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";

mock.module("../auth/index", () => ({ auth: { api: {} } }));
mock.module("../services/connections.service", () => ({
  resolveConnection: (_user: string, id?: string) => id ? { id, provider: "fixture", has_api_key: true } : null,
  testConnection: async () => ({ success: true }),
}));
mock.module("../llm/registry", () => ({ getProvider: () => ({ capabilities: { apiKeyRequired: false } }) }));

const { closeDatabase, getDb, initDatabase } = await import("../db/connection");
const embeddings = await import("../services/embeddings.service");
const chats = await import("../services/chats.service");
const cortex = await import("../services/memory-cortex");
const { DEFAULT_CORTEX_CONFIG } = await import("../services/memory-cortex/config");
const cache = await import("../services/chat-memory-cache.service");
const vectors = await import("../services/vectorization-queue.service");
const regex = await import("../services/regex-scripts.service");
const { putSetting } = await import("../services/settings.service");
const { eventBus } = await import("../ws/bus");
const { memoryCortexRoutes } = await import("./memory-cortex.routes");
const { getCortexActivity } = await import("../services/memory-cortex/activity");
const { enqueueChatPipelineTask, getChatPipelineStatus, resetChatPipelineCoordinatorForTests } = await import("../services/chat-pipeline-coordinator.service");

const userId = "warmup-owner";
const restore: Array<() => void> = [];
let rebuild: ReturnType<typeof spyOn>;
let resume: ReturnType<typeof spyOn>;
let rebuildChunks: ReturnType<typeof spyOn>;
const generate = mock(async (_request: { messages: Array<{ content: string }> }) => ({ content: JSON.stringify({ importance: 5, key_facts: [], entities_present: [],
  relationships_shown: [], emotional_tones: [], narrative_flags: [], status_changes: [],
  color_attributions: [], discovered_aliases: [] }) }));

function vectorization(enabled: boolean) {
  putSetting(userId, "embeddingConfig", { enabled: true, vectorize_chat_messages: enabled });
}
function chatMemory(autoWarmup: boolean) {
  putSetting(userId, "chatMemorySettings", { autoWarmup, injectionStrategy: "disabled" });
}
function seedChat(greeting = false, messageCount = 6) {
  const chat = chats.createChat(userId, greeting ? { character_id: "warmup-character" } : { name: "Warmup test" });
  if (!greeting) {
    for (let i = 0; i < messageCount; i++) {
      getDb().query("INSERT INTO messages (id, chat_id, index_in_chat, content) VALUES (?, ?, ?, 'Earlier conversation')")
        .run(`${chat.id}-message-${i}`, chat.id, i);
    }
    for (let i = 0; i < Math.min(3, messageCount); i++) {
      const messageId = `${chat.id}-message-${i}`;
      getDb().query(`INSERT INTO chat_chunks
        (id, chat_id, start_message_id, end_message_id, message_ids, content, token_count, message_count, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'Earlier conversation', 10, 1, 1, 1)`)
        .run(`${chat.id}-${i}`, chat.id, messageId, messageId, JSON.stringify([messageId]));
    }
  }
  chats.updateChat(userId, chat.id, { metadata: { ltcm_config_hash: "current-hash" } });
  return chat;
}

test("the static needs-facts route and entity-by-ID route both resolve", async () => {
  const chat = seedChat(false, 0);
  getDb().query(`INSERT INTO memory_entities (id, chat_id, name, entity_type, salience_avg, created_at, updated_at)
    VALUES ('entity', ?, 'Mara', 'character', 0.8, 1, 1)`).run(chat.id);
  const needsFacts = await app().request(`/chats/${chat.id}/entities/needs-facts`);
  expect(needsFacts.status).toBe(200);
  expect(await needsFacts.json()).toMatchObject({ data: [{ id: "entity" }], total: 1 });
  const entity = await app().request(`/chats/${chat.id}/entities/entity`);
  expect(entity.status).toBe(200);
  expect(await entity.json()).toMatchObject({ id: "entity" });
  expect((await app().request(`/chats/${chat.id}/entities/Mara`)).status).toBe(200);
  const otherChat = seedChat(false, 0);
  expect((await app().request(`/chats/${otherChat.id}/entities/entity`)).status).toBe(404);
});

function app() {
  const instance = new Hono();
  instance.use("*", async (c, next) => { c.set("userId", userId); await next(); });
  instance.route("/", memoryCortexRoutes);
  return instance;
}
async function request(chatId: string, endpoint = "warm", force = false) {
  const response = await app().request(`/chats/${chatId}/${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force }),
  });
  expect(response.status).toBe(200);
  return await response.json() as any;
}
async function until(done: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (done()) return;
    await Bun.sleep(5);
  }
  throw new Error("Timed out waiting for Cortex work");
}
function blockLane(chatId: string) {
  const held = Promise.withResolvers<void>();
  const task = enqueueChatPipelineTask({ chatId, kind: "chunk_rebuild", run: () => held.promise });
  return { release: held.resolve, done: task };
}

beforeEach(async () => {
  closeDatabase();
  const db = initDatabase(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query(`INSERT INTO "user" (id, name, email, emailVerified) VALUES (?, 'Owner', 'warmup@example.test', 1)`).run(userId);
  db.query("INSERT INTO characters (id, user_id, name, first_mes) VALUES ('warmup-character', ?, 'Mara', 'Mara opened the observatory.')").run(userId);
  vectorization(true);
  chatMemory(false);
  cortex.putCortexConfig(userId, { ...DEFAULT_CORTEX_CONFIG, enabled: true, autoWarmup: false, recentMessageLag: 0,
    entityTracking: false, salienceScoring: true, salienceScoringMode: "sidecar",
    consolidation: { ...DEFAULT_CORTEX_CONFIG.consolidation, enabled: false },
    sidecar: { ...DEFAULT_CORTEX_CONFIG.sidecar, connectionProfileId: "sidecar", model: "fixture" },
    queryGeneration: { primary: { connectionProfileId: "sidecar", model: "fixture" }, secondary: null },
  });
  const spies = [
    spyOn(chats, "getCurrentChatMemoryHash").mockResolvedValue("current-hash"),
    spyOn(chats, "ensureChatMemoryFresh").mockResolvedValue(false),
    rebuildChunks = spyOn(chats, "rebuildChatChunks").mockResolvedValue(undefined),
    spyOn(cache, "scheduleChatMemoryRefresh").mockImplementation(() => {}),
    spyOn(vectors, "queueChunkVectorization").mockImplementation(() => {}),
    resume = spyOn(vectors, "queuePendingChatChunkVectorization").mockReturnValue(0),
    spyOn(embeddings, "reconcileChatChunkEmbeddings").mockResolvedValue(0),
    rebuild = spyOn(cortex, "rebuildCortex").mockResolvedValue({ chunksProcessed: 3, entitiesFound: 0, relationsFound: 0 }),
    spyOn(cortex, "createCortexSidecarGenerateRawAdapter").mockReturnValue(generate),
    spyOn(eventBus, "emit").mockImplementation(() => {}),
  ];
  restore.push(...spies.map((spy) => () => spy.mockRestore()));
  generate.mockClear();
});
afterEach(async () => {
  await Bun.sleep(0); // Flush coalesced progress broadcasts before closing SQLite.
  restore.splice(0).reverse().forEach((reset) => reset());
  resetChatPipelineCoordinatorForTests();
  closeDatabase();
});

test("passive warmup skips both opted-out components without creating activity", async () => {
  const chat = seedChat();
  const result = await request(chat.id);
  expect(result).toMatchObject({ status: "skipped",
    chatMemory: { status: "skipped", reason: "chat_memory_auto_warmup_disabled" },
    cortex: { status: "skipped", reason: "cortex_auto_warmup_disabled" },
  });
  expect(getCortexActivity(chat.id).runs).toEqual([]);
  expect(rebuild).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});

test("disabled vectorization prevents passive work even with both warmups opted in", async () => {
  vectorization(false); chatMemory(true); cortex.putCortexConfig(userId, { autoWarmup: true });
  const chat = seedChat();
  expect(await request(chat.id)).toMatchObject({ status: "skipped",
    chatMemory: { status: "skipped", reason: "chat_vectorization_disabled" },
    cortex: { status: "skipped", reason: "chat_vectorization_disabled" },
  });
  expect(getCortexActivity(chat.id).runs).toEqual([]);
});

test("LTCM-only warmup leaves Cortex skipped in the response and does not rebuild it", async () => {
  chatMemory(true);
  const chat = seedChat();
  expect(await request(chat.id)).toMatchObject({ status: "started", chatMemory: { status: "started" },
    cortex: { status: "skipped", reason: "cortex_auto_warmup_disabled" } });
  await until(() => resume.mock.calls.length > 0);
  expect(rebuild).not.toHaveBeenCalled();
  expect(getCortexActivity(chat.id).runs).toEqual([]);
});

test("a duplicate LTCM-only request reports the eligible warmup already in progress", async () => {
  chatMemory(true);
  const chat = seedChat();
  await request(chat.id);
  expect(await request(chat.id)).toMatchObject({ status: "skipped", reason: "warmup_in_progress",
    chatMemory: { status: "skipped", reason: "warmup_in_progress" },
    cortex: { status: "skipped", reason: "cortex_auto_warmup_disabled" } });
  await until(() => resume.mock.calls.length > 0);
  expect(rebuild).not.toHaveBeenCalled();
});

test("Cortex-only warmup leaves LTCM skipped and starts a resumable build", async () => {
  cortex.putCortexConfig(userId, { autoWarmup: true });
  const chat = seedChat();
  expect(await request(chat.id)).toMatchObject({ status: "started", cortex: { status: "started" },
    chatMemory: { status: "skipped", reason: "chat_memory_auto_warmup_disabled" } });
  await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "complete"));
  expect(rebuild.mock.calls[0][7]).toMatchObject({ resumable: true });
  expect(resume).not.toHaveBeenCalled();
});

test("passive Cortex warmup waits for the startup threshold even on an older short chat", async () => {
  cortex.putCortexConfig(userId, { autoWarmup: true });
  chatMemory(true);
  const chat = seedChat(false, 5);
  getDb().query("UPDATE chats SET updated_at = unixepoch() - 60 WHERE id = ?").run(chat.id);
  expect(await request(chat.id)).toMatchObject({ status: "started", chatMemory: { status: "started" },
    cortex: { status: "skipped", reason: "cortex_startup_lag" } });
  await until(() => resume.mock.calls.length > 0);
  expect(rebuild).not.toHaveBeenCalled();
  expect(getCortexActivity(chat.id).runs).toEqual([]);
});

test.each(["rebuild", "warm"])("manual %s remains available with automatic warmup off", async (endpoint) => {
  const chat = seedChat(false, 1);
  expect((await request(chat.id, endpoint, true)).status).toBe("started");
  await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "complete"));
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(rebuild.mock.calls[0][7]).toMatchObject({ resumable: false });
});

test.each(["rebuild", "warm"])("manual %s respects disabled vectorization", async (endpoint) => {
  vectorization(false);
  const chat = seedChat();
  expect(await request(chat.id, endpoint, true)).toMatchObject({ status: "skipped", reason: "chat_vectorization_disabled" });
  expect(rebuild).not.toHaveBeenCalled();
  expect(rebuildChunks).not.toHaveBeenCalled();
  expect(getCortexActivity(chat.id).runs).toEqual([]);
});

describe("queued Cortex rebuilds", () => {
  test.each(["warmup", "vectorization", "cortex", "chat", "startup lag", "recent lag"])("rechecks %s before running", async (setting) => {
    cortex.putCortexConfig(userId, { autoWarmup: true });
    const chat = seedChat();
    const lane = blockLane(chat.id);
    try {
      await request(chat.id);
      await until(() => (getChatPipelineStatus(chat.id)?.queuedCounts.cortex_warmup ?? 0) > 0);
      if (setting === "warmup") cortex.putCortexConfig(userId, { autoWarmup: false });
      if (setting === "vectorization") vectorization(false);
      if (setting === "cortex") cortex.putCortexConfig(userId, { enabled: false });
      if (setting === "chat") chats.updateChat(userId, chat.id, { metadata: { cortex_settings: { enabled: false } } });
      if (setting === "startup lag") cortex.putCortexConfig(userId, { startupMessageLag: 7 });
      if (setting === "recent lag") cortex.putCortexConfig(userId, { recentMessageLag: 6 });
    } finally { lane.release(); await lane.done; }
    await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "cancelled"));
    expect(rebuild).not.toHaveBeenCalled();
  });

  test("a queued manual rebuild also respects vectorization being disabled", async () => {
    const chat = seedChat();
    const lane = blockLane(chat.id);
    try {
      await request(chat.id, "rebuild");
      await until(() => (getChatPipelineStatus(chat.id)?.queuedCounts.cortex_rebuild ?? 0) > 0);
      vectorization(false);
    } finally { lane.release(); await lane.done; }
    await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "cancelled"));
    expect(rebuild).not.toHaveBeenCalled();
  });
});

test("creating a greeting with vectorization off creates no chunks or Cortex activity", async () => {
  vectorization(false);
  const chat = seedChat(true);
  expect(getDb().query("SELECT id FROM chat_chunks WHERE chat_id = ?").all(chat.id)).toEqual([]);
  expect(getCortexActivity(chat.id).runs).toEqual([]);
  expect(generate).not.toHaveBeenCalled();
});

test("disabling vectorization during greeting preparation prevents chunk creation", async () => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const strip = spyOn(regex, "applyMemoryIngestionRegex").mockImplementation(async (_user, content) => {
    started.resolve(); await release.promise; return content;
  });
  restore.push(() => strip.mockRestore());
  const chat = seedChat(true);
  await started.promise;
  vectorization(false); release.resolve();
  await Bun.sleep(0);
  expect(getDb().query("SELECT id FROM chat_chunks WHERE chat_id = ?").all(chat.id)).toEqual([]);
  expect(getCortexActivity(chat.id).runs).toEqual([]);
  expect(generate).not.toHaveBeenCalled();
});

test.each(["vectorization", "startup lag", "recent lag"])("queued ingestion rechecks %s before any provider call", async (setting) => {
  const chat = seedChat();
  const lane = blockLane(chat.id);
  try {
    chats.createMessage(chat.id, { is_user: false, name: "Mara", content: "Mara opened the observatory." }, userId);
    await until(() => (getChatPipelineStatus(chat.id)?.queuedCounts.cortex_ingest ?? 0) > 0);
    if (setting === "vectorization") vectorization(false);
    if (setting === "startup lag") cortex.putCortexConfig(userId, { startupMessageLag: 8 });
    if (setting === "recent lag") cortex.putCortexConfig(userId, { recentMessageLag: 7 });
  } finally { lane.release(); await lane.done; }
  await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "cancelled"));
  expect(generate).not.toHaveBeenCalled();
});

test("ingestion submitted after vectorization is disabled does not create queued activity", async () => {
  const chat = seedChat();
  vectorization(false);
  const result = await cortex.scheduleProcessChunk({ chunkId: `${chat.id}-0`, chatId: chat.id, userId,
    characterId: null, content: "Earlier conversation", messageIds: [], startMessageIndex: 0, endMessageIndex: 0, createdAt: 1,
  }, ["Mara"], generate, "sidecar");
  expect(result).toMatchObject({ status: "skipped", reason: "chat_vectorization_disabled" });
  expect(getCortexActivity(chat.id).runs).toEqual([]);
  expect(getChatPipelineStatus(chat.id)).toBeNull();
  expect(generate).not.toHaveBeenCalled();
});

test("zero startup lag allows immediate greeting ingestion with warmup and injection disabled", async () => {
  cortex.putCortexConfig(userId, { startupMessageLag: 0 });
  const chat = seedChat(true);
  await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "complete"));
  expect(generate).toHaveBeenCalledTimes(1);
  expect(getCortexActivity(chat.id).runs[0].kind).toBe("ingestion");
  expect(rebuild).not.toHaveBeenCalled();
});

test("live Cortex catches up its opening history when the sixth visible message is finalized", async () => {
  const chat = seedChat(true);
  const chunks = () => chats.getChatChunks(userId, chat.id);
  const chunked = (id: string) => chunks().some((chunk) => chunk.message_ids.includes(id));
  await until(() => chunks().length === 1);
  const openingIds = [...chunks()[0]!.message_ids];
  for (const [index, isUser] of [true, false, true, true].entries()) {
    const message = chats.createMessage(chat.id, {
      is_user: isUser, name: isUser ? "User" : "Mara", content: `Mara checked window ${index + 1}.`,
    }, userId);
    await until(() => chunked(message.id));
    openingIds.push(message.id);
  }
  const hidden = chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hidden text", extra: { hidden: true } }, userId);
  const staged = chats.createMessage(chat.id, { is_user: false, name: "Mara", content: "" }, userId);
  await Bun.sleep(10);
  expect(chunked(hidden.id)).toBe(false);
  expect(chunked(staged.id)).toBe(false);
  expect(getCortexActivity(chat.id).runs).toEqual([]);
  expect(generate).not.toHaveBeenCalled();

  chats.updateMessage(userId, staged.id, { content: "Mara closed the window.", finalizesStaged: true });
  const signature = cortex.getCortexStructuralSignature(cortex.getCortexConfig(userId));
  await until(() => chunked(staged.id) && cortex.getCortexWarmupCoverage(chat.id, signature, null).pendingChunks === 0);
  expect(chunks().flatMap((chunk) => chunk.message_ids)).toEqual([...openingIds, staged.id]);
  expect(cortex.getCortexWarmupCoverage(chat.id, signature, null).pendingChunks).toBe(0);
  expect(generate).toHaveBeenCalledTimes(chunks().length);
  expect(rebuild).not.toHaveBeenCalled();

  const priorRequests = generate.mock.calls.length;
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "What did Mara see?" }, userId);
  await until(() => chunks().length === priorRequests + 1 && cortex.getCortexWarmupCoverage(chat.id, signature, null).pendingChunks === 0);
  expect(generate).toHaveBeenCalledTimes(priorRequests + 1);
});

test("revealing a message can reach a customized startup threshold", async () => {
  cortex.putCortexConfig(userId, { startupMessageLag: 2 });
  const deleteEmbeddings = spyOn(embeddings, "deleteChatChunkEmbeddings").mockResolvedValue(undefined);
  restore.push(() => deleteEmbeddings.mockRestore());
  const chat = seedChat(true);
  await until(() => chats.getChatChunks(userId, chat.id).length === 1);
  const hidden = chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hello Mara.", extra: { hidden: true } }, userId);
  expect(generate).not.toHaveBeenCalled();

  chats.bulkSetHidden(userId, chat.id, [hidden.id], false);
  await until(() => generate.mock.calls.length === 2);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(rebuild).not.toHaveBeenCalled();
});

test("a recent swiped reply waits for newer visible messages to clear its whole chunk", async () => {
  cortex.putCortexConfig(userId, { startupMessageLag: 3, recentMessageLag: 2 });
  const deleteEmbeddings = spyOn(embeddings, "deleteChatChunkEmbeddings").mockResolvedValue(undefined);
  restore.push(() => deleteEmbeddings.mockRestore());
  const chat = seedChat(true);
  const chunks = () => chats.getChatChunks(userId, chat.id);
  await until(() => chunks().length === 1);
  const reply = chats.createMessage(chat.id, { is_user: false, name: "Mara", content: "Original reply" }, userId);
  await until(() => chunks()[0]?.message_ids.includes(reply.id) === true);
  chats.updateMessage(userId, reply.id, { content: "Updated reply", swipes: ["Original reply", "Updated reply"], swipe_id: 1 });
  await until(() => chunks()[0]?.content.includes("Updated reply") === true);

  const userMessage = chats.createMessage(chat.id, { is_user: true, name: "User", content: "What happened next?" }, userId);
  await until(() => chunks().some((chunk) => chunk.message_ids.includes(userMessage.id)));
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hidden text", extra: { hidden: true } }, userId);
  const staged = chats.createMessage(chat.id, { is_user: false, name: "Mara", content: "" }, userId);
  await Bun.sleep(15);
  expect(generate).not.toHaveBeenCalled();

  chats.updateMessage(userId, staged.id, { content: "Newest reply", finalizesStaged: true });
  await until(() => getCortexActivity(chat.id).runs.some((run) => run.status === "complete"));
  expect(generate).toHaveBeenCalledTimes(1);
  const providerInput = JSON.stringify(generate.mock.calls[0]);
  expect(providerInput).toContain("Updated reply");
  expect(providerInput).not.toContain("Original reply");
  expect(providerInput).not.toContain("Newest reply");
});

test.each(["rebuild", "warm"])("manual %s analyzes only chunks beyond the recent buffer", async (endpoint) => {
  cortex.putCortexConfig(userId, { recentMessageLag: 2 });
  const chat = seedChat(false, 3);
  rebuild.mockRestore();
  expect((await request(chat.id, endpoint, true)).status).toBe("started");
  await until(() => cortex.getRebuildStatus(chat.id)?.status === "complete");
  expect(cortex.getRebuildStatus(chat.id)?.result?.chunksProcessed).toBe(1);
  expect(getDb().query("SELECT id FROM chat_chunks WHERE chat_id = ? AND cortex_warmup_signature IS NOT NULL").all(chat.id))
    .toEqual([{ id: `${chat.id}-0` }]);
});

test("new messages release pending chunks without retrying a failed live request", async () => {
  const currentConfig = cortex.getCortexConfig(userId);
  cortex.putCortexConfig(userId, { startupMessageLag: 0, recentMessageLag: 1,
    sidecarReliability: { ...currentConfig.sidecarReliability, fallback: "skip" } });
  const chat = seedChat(true);
  await until(() => chats.getChatChunks(userId, chat.id).length === 1);
  generate.mockRejectedValueOnce(new Error("Fixture provider failure"));
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "Next user message" }, userId);
  await until(() => getDb().query("SELECT 1 FROM chat_chunks WHERE chat_id = ? AND cortex_live_attempted = 1").get(chat.id) !== null);
  expect(generate).toHaveBeenCalledTimes(1);

  chats.createMessage(chat.id, { is_user: false, name: "Mara", content: "Latest reply" }, userId);
  await until(() => getDb().query("SELECT 1 FROM chat_chunks WHERE chat_id = ? AND cortex_warmup_signature IS NOT NULL").get(chat.id) !== null);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(generate.mock.calls[1])).toContain("Next user message");
});
