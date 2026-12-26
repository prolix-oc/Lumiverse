import { registerFrontendSession } from "../spindle/frontend-session";
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { contextHandlerChain } from '../spindle/context-handler';
import { interceptorPipeline } from '../spindle/interceptor-pipeline';
import { INTERNAL_PRESET_METADATA_KEY } from '../spindle/preset-metadata-context';
import * as chats from "./chats.service";
import * as connections from "./connections.service";
import * as secrets from "./secrets.service";
import * as settings from "./settings.service";
import * as pool from "./generation-pool.service";
import * as presets from "./presets.service";
import * as tokenizer from "./tokenizer.service";
import * as regexScripts from "./regex-scripts.service";
import { dryRunGeneration, startGeneration, stopAllGenerations, stopGenerationSweep } from "./generate.service";

const userId = "provider-outcomes-test";
const ended: any[] = [];
const metricsReady: any[] = [];
const chatChanges: any[] = [];
const origins: Array<{ chatId: string; phase: string; session: unknown }> = [];
let fetchSpy: ReturnType<typeof spyOn> | undefined;
let secretSpy: ReturnType<typeof spyOn>;
let eventSpy: ReturnType<typeof spyOn>;
let removeFrontend: () => void;
beforeAll(async () => {
  removeFrontend = registerFrontendSession(userId, "0123456789abcdef0123456789abcdef", { send() {}, close() {}, closed() {} });
  contextHandlerChain.register({ extensionId: 'origin-test', priority: 100, handler: async (context: any) => {
    origins.push({ chatId: context.chatId, phase: 'context', session: context.frontendSessionId }); return context;
  } });
  interceptorPipeline.register({ extensionId: 'origin-test', priority: 100, handler: async (messages, context: any) => {
    origins.push({ chatId: context.chatId, phase: 'interceptor', session: context.frontendSessionId }); return { messages };
  } });
  closeDatabase();
  initDatabase(":memory:");
  getDb().run("PRAGMA foreign_keys = OFF");
  getDb().run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  secretSpy = spyOn(secrets, "getSecret").mockResolvedValue("test-key");
  eventSpy = spyOn(eventBus, "emit").mockImplementation((type, payload) => {
    if (type === EventType.GENERATION_ENDED) ended.push(payload);
    if (type === EventType.GENERATION_METRICS_READY) metricsReady.push(payload);
    if (type === EventType.CHAT_CHANGED) chatChanges.push(payload);
  });
});
afterEach(async () => {
  await Bun.sleep(5);
  fetchSpy?.mockRestore();
  settings.deleteSetting(userId, "reasoningSettings");
});
afterAll(() => {
  removeFrontend();
  contextHandlerChain.unregisterByExtension('origin-test'); interceptorPipeline.unregisterByExtension('origin-test');
  stopAllGenerations(); stopGenerationSweep(); pool.stopPoolSweep(); pool.clearAllPoolEntries();
  secretSpy.mockRestore(); eventSpy.mockRestore(); closeDatabase();
});

async function run(provider: string, body: object[], options: { responses?: boolean; nonStreaming?: boolean; presetName?: string; presetMetadata?: Record<string, unknown>; chunkDelayMs?: number; assistantPrefill?: string; promptContent?: string } = {}) {
  const connection = await connections.createConnection(userId, {
    name: "Mock", provider, model: "test-model", api_url: "https://example.test",
  });
  const preset = options.presetName
    ? presets.createPreset(userId, {
        name: options.presetName,
        provider,
        prompt_order: options.assistantPrefill || options.promptContent ? [{
          id: "main", name: "Main", content: options.promptContent ?? "Be brief.", role: "system", enabled: true, position: "pre_history",
          depth: 0, marker: null, isLocked: false, color: null, injectionTrigger: [], group: null,
        }] : [],
        ...(options.assistantPrefill ? { prompts: { completionSettings: { assistantPrefill: options.assistantPrefill } } } : {}),
        ...(options.presetMetadata ? { metadata: options.presetMetadata } : {}),
      })
    : null;
  const chat = chats.createChat(userId, {
    character_id: null,
    name: "Test",
    metadata: { temporary: true, ...(preset ? {} : { no_preset: true }) },
  });
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hello." }, userId);
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => options.nonStreaming
    ? Response.json(body[0])
    : options.chunkDelayMs
      ? new Response(new ReadableStream({
          async start(controller) {
            const encoder = new TextEncoder();
            for (const [index, chunk] of body.entries()) {
              if (index > 0 && options.chunkDelayMs) await Bun.sleep(options.chunkDelayMs);
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            }
            controller.close();
          },
        }))
      : new Response(body.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""))) as unknown as typeof fetch);
  const result = await startGeneration({
    userId, chat_id: chat.id, connection_id: connection.id, generation_type: "normal",
    ...(preset ? { preset_id: preset.id } : {}),
    parameters: { ...(options.responses ? { use_responses_api: true } : {}), ...(options.nonStreaming ? { _streaming: false } : {}) },
  });
  const deadline = Date.now() + 3000;
  while (!ended.some(e => e.generationId === result.generationId) && Date.now() < deadline) await Bun.sleep(5);
  const event = ended.find(e => e.generationId === result.generationId);
  expect(event).toBeDefined();
  expect(event.frontendSessionId).toBe('0123456789abcdef0123456789abcdef');
  expect(origins.filter(value => value.chatId === chat.id)).toEqual([
    { chatId: chat.id, phase: 'context', session: '0123456789abcdef0123456789abcdef' },
    { chatId: chat.id, phase: 'interceptor', session: '0123456789abcdef0123456789abcdef' },
  ]);
  return { event, generationId: result.generationId, preset, connection, chat };
}

test.each([false, true])("native generations preserve before and after variables through regeneration, continuation, old swipes and forks (encoded: %s)", async (encoded) => {
  const { event, chat, preset, connection } = await run("openai", [
    { choices: [{ delta: { content: "{{addchatvar::count::1}}Reply." }, finish_reason: "stop" }] },
  ], { presetName: "Variable history", promptContent: "{{addchatvar::count::1}}Before response: {{getchatvar::count}}" });
  const encode = (id: string) => {
    if (!encoded) return;
    const extra = chats.getMessage(userId, id)!.extra;
    getDb().query("UPDATE messages SET extra=? WHERE id=?").run(JSON.stringify({ ...extra,
      variableStateBySwipe: JSON.stringify(extra.variableStateBySwipe) }), id);
  };
  expect(event.error).toBeUndefined();
  encode(event.messageId);
  const count = () => chats.getChat(userId, chat.id)!.metadata.chat_variables.count;
  const generate = async (generation_type: "normal" | "regenerate" | "continue", message_id?: string) => {
    const result = await startGeneration({ userId, chat_id: chat.id, connection_id: connection.id,
      preset_id: preset!.id, force_preset_id: true, generation_type, message_id });
    const deadline = Date.now() + 3000;
    while (!ended.some(value => value.generationId === result.generationId) && Date.now() < deadline) await Bun.sleep(5);
    const completed = ended.find(value => value.generationId === result.generationId);
    expect(completed?.error).toBeUndefined(); expect(completed?.messageId).toBeString();
    encode(completed.messageId);
    return chats.getMessage(userId, completed.messageId)!;
  };
  expect(count()).toBe("2");
  const first = chats.getMessage(userId, event.messageId)!;
  expect(first.extra.variableStateBySwipe[0].before.values.chat.count).toBeUndefined();
  expect(first.extra.variableStateBySwipe[0].values.chat.count).toBe("2");
  const alternate = await generate("regenerate", first.id);
  expect(count()).toBe("2");
  expect(alternate.extra.variableStateBySwipe[1].before.values.chat.count).toBeUndefined();
  await generate("continue", first.id);
  expect(count()).toBe("4");
  expect(chats.getMessage(userId, first.id)!.extra.variableStateBySwipe[1].before.values.chat.count).toBeUndefined();
  const laterUser = chats.createMessage(chat.id, { is_user: true, name: "User", content: "Continue." }, userId);
  chats.cycleSwipe(userId, first.id, "left");
  expect(count()).toBe("4");
  const second = await generate("normal");
  expect(count()).toBe("6");
  expect(second.extra.variableStateBySwipe[0].before.values.chat.count).toBe("4");
  chats.cycleSwipe(userId, first.id, "right"); chats.cycleSwipe(userId, first.id, "left");
  expect(count()).toBe("6");
  encode(first.id);
  const fork = chats.branchChat(userId, chat.id, first.id)!;
  expect(fork.metadata.chat_variables.count).toBe("2");
  expect(count()).toBe("6");
  const copied = chats.getMessages(userId, fork.id).at(-1)!;
  chats.cycleSwipe(userId, copied.id, "right");
  expect(chats.getChat(userId, fork.id)!.metadata.chat_variables.count).toBe("4");
  chats.addSwipe(userId, second.id, "Manual alternative.");
  encode(second.id);
  const userFork = chats.branchChat(userId, chat.id, laterUser.id)!;
  expect(userFork.metadata.chat_variables.count).toBe("4");
  encode(second.id);
  expect(chats.bulkDeleteMessages(userId, chat.id, [second.id])).toBe(1);
  expect(count()).toBe("4");
  chats.deleteMessage(userId, laterUser.id);
  expect(count()).toBe("2");
  chats.cycleSwipe(userId, first.id, "right"); expect(count()).toBe("4");
});

for (const explicitMessages of [false, true]) {
  test(`regeneration with no variable writes retains its starting state after a partial response (explicit messages: ${explicitMessages})`, async () => {
    const { event, chat, connection } = await run("openai", [
      { choices: [{ delta: { content: "{{addchatvar::count::1}}Original." }, finish_reason: "stop" }] },
    ]);
    expect(chats.getChat(userId, chat.id)!.metadata.chat_variables.count).toBe("1");
    const changeStart = chatChanges.length;
    fetchSpy!.mockImplementation((async () => new Response(`data: ${JSON.stringify({
      choices: [{ delta: { content: "Partial." }, finish_reason: "length" }],
    })}\n\n`)) as unknown as typeof fetch);
    const result = await startGeneration({ userId, chat_id: chat.id, connection_id: connection.id,
      generation_type: "regenerate", message_id: event.messageId,
      ...(explicitMessages ? { messages: [{ role: "user" as const, content: "Another reply." }] } : {}),
    });
    const deadline = Date.now() + 3000;
    while (!ended.some(value => value.generationId === result.generationId) && Date.now() < deadline) await Bun.sleep(5);
    expect(ended.find(value => value.generationId === result.generationId)).toBeDefined();
    expect(chats.getMessage(userId, event.messageId)!.content).toBe("Partial.");
    expect(chats.getChat(userId, chat.id)!.metadata.chat_variables.count).toBeUndefined();
    expect(chatChanges.slice(changeStart).some(change => change.chat?.id === chat.id && change.changedFields.includes("metadata.chat_variables.count"))).toBe(true);
    chats.cycleSwipe(userId, event.messageId, "left");
    expect(chats.getChat(userId, chat.id)!.metadata.chat_variables.count).toBe("1");
    chats.cycleSwipe(userId, event.messageId, "right");
    expect(chats.getChat(userId, chat.id)!.metadata.chat_variables.count).toBeUndefined();
  });
}
const chatThought = { choices: [{ delta: { reasoning_content: "A thought." } }] };
const responseThought = { type: "response.reasoning_summary_text.delta", delta: "A thought." };
const googleThought = { candidates: [{ content: { parts: [{ thought: true, text: "A thought." }] } }] };

const cases = [
  { name: "Chat Completions token limit", provider: "openai", reason: "length", error: "output token limit", body: [chatThought, { choices: [{ delta: {}, finish_reason: "length" }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 } }] },
  { name: "Chat Completions filter", provider: "openai", reason: "content_filter", error: "content filter", body: [chatThought, { choices: [{ delta: { content: "Partial answer." }, finish_reason: "content_filter" }] }] },
  { name: "Responses token limit", provider: "openai", responses: true, reason: "max_output_tokens", error: "output token limit", body: [responseThought, { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } }] },
  { name: "Responses failure", provider: "openai", responses: true, reason: "failed", error: "Upstream failed", body: [responseThought, { type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "Upstream failed" } } }] },
  { name: "Gemini token limit", provider: "google", reason: "MAX_TOKENS", error: "output token limit", body: [googleThought, { candidates: [{ finishReason: "MAX_TOKENS" }] }] },
  { name: "Gemini filter", provider: "google", reason: "SAFETY", error: "Provider explanation", body: [googleThought, { candidates: [{ content: { parts: [{ text: "Partial answer." }] }, finishReason: "SAFETY", finishMessage: "Provider explanation" }] }] },
  { name: "Gemini tool error", provider: "google", reason: "MALFORMED_FUNCTION_CALL", error: "tool call", body: [googleThought, { candidates: [{ content: { parts: [{ functionCall: { name: "lookup", args: {} } }] }, finishReason: "MALFORMED_FUNCTION_CALL" }] }] },
];
for (const fixture of cases) {
  test(`${fixture.name} reaches the error UI and saves partial output with diagnostics`, async () => {
    const { event, generationId } = await run(fixture.provider, fixture.body, fixture);
    expect(event.finish_reason).toBe(fixture.reason);
    expect(event.error).toContain(fixture.error);
    expect(event.errorMessage).toBe(event.error);
    expect(event.connectionName).toBe("Mock");
    expect(event.errorCode).toBe(
      fixture.name === "Responses failure" ? "server_error" : fixture.reason,
    );
    expect(pool.getPoolEntry(generationId)?.status).toBe("error");
    const saved = chats.getMessage(userId, event.messageId)!;
    expect(saved.extra.reasoning).toBe("A thought.");
    expect(saved.extra.generationOutcome).toMatchObject({ finish_reason: fixture.reason, error: event.error });
    if (event.stop_details) expect(saved.extra.generationOutcome.stop_details).toEqual(event.stop_details);
    if (fixture.name === "Chat Completions token limit") expect(saved.extra.usage.completion_tokens).toBe(128);
    expect(fetchSpy!.mock.calls).toHaveLength(1);
  });
}
for (const provider of ["openai", "google"]) {
  test(`${provider} non-streaming token limit uses the same error path`, async () => {
    const body = provider === "openai"
      ? { choices: [{ message: { reasoning_content: "A thought." }, finish_reason: "length" }] }
      : { candidates: [{ content: { parts: [{ thought: true, text: "A thought." }] }, finishReason: "MAX_TOKENS" }] };
    const { event } = await run(provider, [body], { nonStreaming: true });
    expect(event.error).toContain("output token limit");
    expect(chats.getMessage(userId, event.messageId)?.extra.reasoning).toBe("A thought.");
  });
}
test("Gemini prompt blocks with no candidate produce a clear error and diagnostics", async () => {
  const { event, generationId } = await run("google", [{ promptFeedback: { blockReason: "SAFETY" } }]);
  expect(event.error).toContain("blocked the prompt");
  expect(event.finish_reason).toBe("SAFETY");
  expect(event.stop_details.type).toBe("blocked_prompt");
  expect(pool.getPoolEntry(generationId)?.status).toBe("error");
});
test("OpenAI refusal fields are surfaced even when finish_reason is stop", async () => {
  const { event } = await run("openai", [{ choices: [{ delta: { refusal: "Cannot answer." }, finish_reason: "stop" }] }]);
  expect(event.error).toContain("Cannot answer.");
  expect(event.finish_reason).toBe("stop");
  expect(event.stop_details.type).toBe("refusal");
  expect(chats.getMessage(userId, event.messageId)?.content).toBe("Cannot answer.");
});
for (const fixture of [
  { provider: "openai", body: [chatThought] },
  { provider: "openai", responses: true, body: [responseThought] },
  { provider: "google", body: [googleThought] },
]) {
  test(`${fixture.provider}${fixture.responses ? " Responses" : ""} EOF after reasoning is an error without replaying the request`, async () => {
    const { event } = await run(fixture.provider, fixture.body, fixture);
    expect(event.error).toContain("terminal response");
    expect(chats.getMessage(userId, event.messageId)?.extra.reasoning).toBe("A thought.");
    expect(fetchSpy!.mock.calls).toHaveLength(1);
  });
}

test("generation metrics retain the preset used for the generated swipe", async () => {
  const { generationId, preset } = await run(
    "openai",
    [{ choices: [{ delta: { content: "Hello." }, finish_reason: "stop" }] }],
    { presetName: "Raven" },
  );
  const deadline = Date.now() + 3000;
  while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
  expect(metricsEvent?.generationMetrics).toMatchObject({
    presetId: preset!.id,
    presetName: "Raven",
  });
  expect(chats.getMessage(userId, metricsEvent.messageId)?.extra.generationMetrics).toMatchObject({
    presetId: preset!.id,
    presetName: "Raven",
  });
});
test("generation meta token count falls back to visible response tokenization", async () => {
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { generationId } = await run("openai", [
      chatThought,
      { choices: [{ delta: { content: "Visible answer." }, finish_reason: "stop" }] },
    ]);
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    expect(tokenizerSpy).toHaveBeenCalledWith("test-model", "Visible answer.");
    expect(metricsEvent?.tokenCount).toBe(4);
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test("generation meta token count uses provider usage without local tokenization", async () => {
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { generationId } = await run("openai", [
      { choices: [{ delta: { content: "Visible answer." }, finish_reason: "stop" }] },
      {
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 },
      },
    ]);
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    expect(tokenizerSpy).not.toHaveBeenCalled();
    expect(metricsEvent?.tokenCount).toBe(128);
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test("whitespace during native reasoning does not start the response TPS timer", async () => {
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { generationId } = await run("openai", [
      { choices: [{ delta: { content: "\n", reasoning_content: "A thought." } }] },
      chatThought,
      { choices: [{ delta: { content: "Visible answer." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 } },
    ], { chunkDelayMs: 30 });
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const entry = pool.getPoolEntry(generationId)!;
    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    expect(entry.firstContentTokenAt! - entry.firstTokenAt!).toBeGreaterThanOrEqual(50);
    expect(tokenizerSpy).toHaveBeenCalledWith("test-model", "\nVisible answer.");
    expect(metricsEvent?.tokenCount).toBe(128);
    expect(metricsEvent?.generationMetrics.tps).toBe(
      Math.round(40_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10,
    );
    expect(chats.getMessage(userId, metricsEvent.messageId)?.extra.generationMetrics).toEqual(metricsEvent.generationMetrics);
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test("reasoning with whitespace-only content does not report response TPS", async () => {
  const { generationId } = await run("openai", [
    { choices: [{ delta: { content: "\n", reasoning_content: "A thought." } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 } },
  ], { chunkDelayMs: 30 });
  const deadline = Date.now() + 3000;
  while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  expect(pool.getPoolEntry(generationId)?.firstContentTokenAt).toBeUndefined();
  expect(metricsReady.find((event) => event.generationId === generationId)?.generationMetrics.tps).toBeUndefined();
});
test("TPS excludes guided reasoning split across content chunks", async () => {
  settings.putSetting(userId, "reasoningSettings", { autoParse: true, prefix: "<think>", suffix: "</think>" });
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { generationId } = await run("openai", [
      { choices: [{ delta: { content: "<thi" } }] },
      { choices: [{ delta: { content: "nk>A thought.</thi" } }] },
      { choices: [{ delta: { content: "nk>\n" } }] },
      { choices: [{ delta: { content: "Visible answer." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138, completion_tokens_details: { reasoning_tokens: 0 } } },
    ], { chunkDelayMs: 30 });
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const entry = pool.getPoolEntry(generationId)!;
    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    expect(entry.firstContentTokenAt! - entry.firstTokenAt!).toBeGreaterThanOrEqual(80);
    expect(tokenizerSpy).toHaveBeenCalledWith("test-model", "Visible answer.");
    expect(metricsEvent?.tokenCount).toBe(128);
    expect(metricsEvent?.generationMetrics.tps).toBe(
      Math.round(40_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10,
    );
    expect(chats.getMessage(userId, metricsEvent.messageId)?.extra.reasoning).toBe("A thought.");
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test.each([false, true])("TPS uses reported reasoning usage without local tokenization (Responses API: %s)", async (responses) => {
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { generationId } = await run("openai", responses ? [
      { type: "response.output_text.delta", delta: "Visible answer." },
      { type: "response.completed", response: {
        status: "completed",
        usage: { input_tokens: 10, output_tokens: 128, total_tokens: 138, output_tokens_details: { reasoning_tokens: 108 } },
      } },
    ] : [
      chatThought,
      { choices: [{ delta: { content: "Visible answer." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138, completion_tokens_details: { reasoning_tokens: 108 } } },
    ], { responses, chunkDelayMs: 30 });
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const entry = pool.getPoolEntry(generationId)!;
    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    expect(tokenizerSpy).not.toHaveBeenCalled();
    expect(metricsEvent?.tokenCount).toBe(128);
    expect(metricsEvent?.generationMetrics.tps).toBe(
      Math.round(200_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10,
    );
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test("Gemini saves reported thinking and response tokens while TPS uses the candidate count", async () => {
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockResolvedValue(4);
  try {
    const { event, generationId } = await run("google", [
      { candidates: [{ content: { parts: [{ thought: true, text: "A thought summary." }] } }] },
      { candidates: [{ content: { parts: [{ text: "Visible answer." }] } }] },
      { candidates: [{ finishReason: "STOP" }] },
      { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 108, totalTokenCount: 138 } },
    ], { chunkDelayMs: 30 });
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const entry = pool.getPoolEntry(generationId)!;
    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    const saved = chats.getMessage(userId, event.messageId)!;
    expect(tokenizerSpy).not.toHaveBeenCalled();
    expect(event.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 });
    expect(saved.extra.usage).toEqual(event.usage);
    expect(saved.extra.tokenCount).toBe(128);
    expect(metricsEvent?.tokenCount).toBe(128);
    expect(metricsEvent?.generationMetrics.tps).toBe(
      Math.round(200_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10,
    );
  } finally {
    tokenizerSpy.mockRestore();
  }
});
test.each([true, false])("reported token count preserves provider or finalized-message totals while TPS excludes prefill and edits (provider usage: %s)", async (providerUsage) => {
  const script = regexScripts.createRegexScript(userId, {
    name: "Response rewrite",
    find_regex: "Visible answer\\.",
    replace_string: "Rewritten answer with additional text.",
    placement: ["ai_output"],
    target: ["response"],
  });
  if (typeof script === "string") throw new Error(script);
  const tokenizerSpy = spyOn(tokenizer, "countForModel").mockImplementation(async (_model, text) =>
    text === "Visible answer." ? 4 : 12,
  );
  try {
    const { generationId } = await run("openai", [
      chatThought,
      { choices: [{ delta: { content: "Visible answer." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      ...(providerUsage ? [{ choices: [], usage: { prompt_tokens: 10, completion_tokens: 128, total_tokens: 138 } }] : []),
    ], { presetName: "Prefill metrics", assistantPrefill: "Prefill. ", chunkDelayMs: 30 });
    const deadline = Date.now() + 3000;
    while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
      await Bun.sleep(5);
    }

    const entry = pool.getPoolEntry(generationId)!;
    const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
    const saved = chats.getMessage(userId, metricsEvent.messageId)!;
    expect(saved.content).toBe("Prefill. Rewritten answer with additional text.");
    expect(metricsEvent?.tokenCount).toBe(providerUsage ? 128 : 12);
    expect(saved.extra.tokenCount).toBe(providerUsage ? 128 : 12);
    if (!providerUsage) expect(tokenizerSpy).toHaveBeenCalledWith("test-model", saved.content);
    expect(entry.firstContentTokenAt).toBeGreaterThan(entry.firstTokenAt!);
    expect(tokenizerSpy).toHaveBeenCalledWith("test-model", "Visible answer.");
    expect(metricsEvent?.generationMetrics.tps).toBe(
      Math.round(40_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10,
    );
  } finally {
    tokenizerSpy.mockRestore();
    regexScripts.deleteRegexScript(userId, script.id);
  }
});
test("non-streaming generation metrics retain identity without TTFT or TPS", async () => {
  const { generationId } = await run("openai", [{
    choices: [{ message: { content: "Visible answer." }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  }], { nonStreaming: true });
  const deadline = Date.now() + 3000;
  while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  const metricsEvent = metricsReady.find((event) => event.generationId === generationId);
  expect(metricsEvent?.generationMetrics).toMatchObject({ wasStreaming: false, model: "test-model" });
  expect(metricsEvent?.generationMetrics.ttft).toBeUndefined();
  expect(metricsEvent?.generationMetrics.tps).toBeUndefined();
  expect(chats.getMessage(userId, metricsEvent.messageId)?.extra.generationMetrics).toEqual(metricsEvent.generationMetrics);
});
test("TPS is measured between provider content and stop, before message completion", async () => {
  const { generationId } = await run("openai", [
    { choices: [{ delta: { content: "Visible answer." }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    {
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    },
  ], { chunkDelayMs: 30 });
  const deadline = Date.now() + 3000;
  while (!metricsReady.some((event) => event.generationId === generationId) && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  const entry = pool.getPoolEntry(generationId)!;
  const metrics = metricsReady.find((event) => event.generationId === generationId)?.generationMetrics;
  expect(entry.firstTokenAt).toBeGreaterThanOrEqual(entry.streamingStartedAt!);
  expect(entry.firstContentTokenAt).toBeGreaterThanOrEqual(entry.firstTokenAt!);
  expect(entry.responseStoppedAt).toBeGreaterThan(entry.firstContentTokenAt!);
  expect(entry.completedAt! - entry.responseStoppedAt!).toBeGreaterThanOrEqual(15);
  expect(metrics?.tps).toBe(Math.round(200_000 / (entry.responseStoppedAt! - entry.firstContentTokenAt!)) / 10);
});
for (const fixture of [
  { provider: "openai", body: [{ choices: [{ delta: { content: "Hello." }, finish_reason: "stop" }] }] },
  { provider: "google", body: [{ candidates: [{ content: { parts: [{ text: "Hello." }] }, finishReason: "STOP" }] }] },
]) {
  test(`${fixture.provider} normal stop remains successful`, async () => {
    const { event, generationId } = await run(fixture.provider, fixture.body);
    expect(event.error).toBeUndefined();
    expect(pool.getPoolEntry(generationId)?.status).toBe("completed");
    expect(chats.getMessage(userId, event.messageId)?.content).toBe("Hello.");
  });
}

test.each(["backend", "http"])("%s prompt previews select the active frontend without caller routing", async (mode) => {
  const connection = await connections.createConnection(userId, { name: "Preview", provider: "openai", model: "test-model", api_url: "https://example.test" });
  const chat = chats.createChat(userId, { character_id: null, name: "Preview", metadata: { no_preset: true } });
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hello." }, userId);
  const preset = presets.createPreset(userId, { name: "Preview", provider: "openai", prompt_order: [] });
  const input = { userId, chat_id: chat.id, connection_id: connection.id, preset_id: preset.id };
  if (mode === "backend") await dryRunGeneration(input);
  else {
    const { Hono } = await import("hono");
    const { generateRoutes } = await import("../routes/generate.routes");
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("userId", userId); await next(); });
    app.route("/generate", generateRoutes);
    const response = await app.request("/generate/dry-run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    expect(response.status).toBe(200);
  }
  expect(origins.filter(value => value.chatId === chat.id)).toEqual([
    { chatId: chat.id, phase: "context", session: "0123456789abcdef0123456789abcdef" },
    { chatId: chat.id, phase: "interceptor", session: "0123456789abcdef0123456789abcdef" },
  ]);
});

test("live and dry-run interceptors receive the resolved preset id and its internal metadata", async () => {
  const contexts: any[] = [];
  const remove = interceptorPipeline.register({ extensionId: "preset-context-test", priority: 200, handler: async (messages, context: any) => {
    contexts.push({ presetId: context.presetId, metadata: context[INTERNAL_PRESET_METADATA_KEY], shared: context.presetMetadata });
    return { messages };
  } });
  try {
    const presetMetadata = { lumirealm: { chatRanges: [{ start: -4, end: 0 }] }, other_ext: { secret: "other" } };
    const { preset } = await run("openai", [{ choices: [{ delta: { content: "Hi." }, finish_reason: "stop" }] }], { presetName: "Ranges", presetMetadata });
    await run("openai", [{ choices: [{ delta: { content: "Hi." }, finish_reason: "stop" }] }]);

    const connection = await connections.createConnection(userId, { name: "Dry", provider: "openai", model: "test-model", api_url: "https://example.test" });
    const chat = chats.createChat(userId, { character_id: null, name: "Dry", metadata: { temporary: true } });
    chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hello." }, userId);
    // A block preset takes the Loom assembly path; the live preset above has no blocks.
    const blockPreset = presets.createPreset(userId, { name: "Blocks", provider: "openai", metadata: presetMetadata, prompt_order: [{
      id: "main", name: "Main", content: "Be brief.", role: "system", enabled: true, position: "pre_history",
      depth: 0, marker: null, isLocked: false, color: null, injectionTrigger: [], group: null,
    }] });
    const input = { userId, chat_id: chat.id, connection_id: connection.id, preset_id: blockPreset.id };
    expect((await dryRunGeneration(input)).breakdown.some((entry) => entry.name === "Main")).toBe(true);
    await dryRunGeneration({ ...input, messages: [{ role: "user", content: "Explicit." }] });

    expect(contexts).toEqual([
      { presetId: preset!.id, metadata: presetMetadata, shared: undefined },
      { presetId: null, metadata: undefined, shared: undefined },
      { presetId: blockPreset.id, metadata: presetMetadata, shared: undefined },
      { presetId: null, metadata: undefined, shared: undefined },
    ]);
  } finally { remove(); }
});

test("interceptors are told whether a generation is a dry run and can match on it", async () => {
  const calls: Array<{ match: string; isDryRun: unknown; dryRun: unknown }> = [];
  const removers = [undefined, false, true].map((isDryRun) => interceptorPipeline.register({
    extensionId: "dry-run-match-test", priority: 200, ...(isDryRun === undefined ? {} : { match: { isDryRun } }),
    handler: async (messages, context: any) => {
      calls.push({ match: String(isDryRun), isDryRun: context.isDryRun, dryRun: context.dryRun });
      return { messages };
    },
  }));
  try {
    await run("openai", [{ choices: [{ delta: { content: "Hi." }, finish_reason: "stop" }] }]);
    expect(calls).toEqual([
      { match: "undefined", isDryRun: false, dryRun: false },
      { match: "false", isDryRun: false, dryRun: false },
    ]);

    calls.length = 0;
    const connection = await connections.createConnection(userId, { name: "Dry match", provider: "openai", model: "test-model", api_url: "https://example.test" });
    const chat = chats.createChat(userId, { character_id: null, name: "Dry match", metadata: { temporary: true } });
    chats.createMessage(chat.id, { is_user: true, name: "User", content: "Hello." }, userId);
    const preset = presets.createPreset(userId, { name: "Dry match", provider: "openai", prompt_order: [] });
    await dryRunGeneration({ userId, chat_id: chat.id, connection_id: connection.id, preset_id: preset.id });
    expect(calls).toEqual([
      { match: "undefined", isDryRun: true, dryRun: true },
      { match: "true", isDryRun: true, dryRun: true },
    ]);
  } finally { for (const remove of removers) remove(); }
});

test("takeover and context replacement cannot retarget a generation already started", async () => {
  let removeReplacement: (() => void) | undefined;
  const removeHandler = contextHandlerChain.register({ extensionId: "takeover", priority: 200, handler: async (ctx: any) => {
    removeReplacement = registerFrontendSession(userId, "f".repeat(32), { send() {}, close() {}, closed() {} });
    return { ...ctx, frontendSessionId: "f".repeat(32) };
  } });
  try {
    await run("openai", [{ choices: [{ delta: { content: "Answer" }, finish_reason: "stop" }] }]);
  } finally { removeHandler(); removeReplacement?.(); }
});
