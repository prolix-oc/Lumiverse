import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import type { DecisionEvaluationInput } from "../decision/contract";
import { inspectDecisionAnswers } from "../decision/validation";
import * as chats from "./chats.service";
import { abortAllBackgrounds } from "./chat-background.service";
import * as decisions from "./decisions.service";
import { __test__ } from "./generate.service";
import * as generation from "./generation/direct-generation";

const user = "user";
const chatId = "chat";
const messageId = "reply";
const lifecycle = { characterName: "Mira", generationType: "normal", streamingSwipeId: 0 } as const;
const flat = { enabled: true, defaultExpression: "neutral", mappings: { laughing: "laugh", neutral: "neutral" } };

beforeEach(async () => {
  closeDatabase();
  const db = initDatabase(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query("INSERT INTO characters (id, user_id, name, extensions) VALUES ('card', ?, 'Mira', ?)").run(user, JSON.stringify({ expressions: flat }));
  db.query("INSERT INTO chats (id, user_id, character_id, metadata) VALUES (?, ?, 'card', ?)").run(chatId, user, '{"active_expression":"neutral","other":true}');
  db.query("INSERT INTO messages (id, chat_id, index_in_chat, content, swipes) VALUES (?, ?, 0, ?, ?)")
    .run(messageId, chatId, "Mira laughed.", '["Mira laughed.","Mira frowned."]');
  db.query("INSERT INTO connection_profiles (id, name, provider, model, is_default, user_id) VALUES ('sidecar', 'Sidecar', 'openai', 'mock', 1, ?)").run(user);
  db.query("INSERT INTO settings (key, value, user_id) VALUES ('expressionDetection', ?, ?)")
    .run(JSON.stringify({ mode: "auto", selector: "decision", decisionConnectionProfileId: "decision" }), user);
});

afterEach(() => {
  abortAllBackgrounds();
  mock.restore();
  closeDatabase();
});

const run = () => __test__.fireExpressionDetection(user, chatId, lifecycle, messageId);

function pickFirst(request: DecisionEvaluationInput) {
  expect(request.connection_id).toBe("decision");
  return inspectDecisionAnswers({ model: "fixture", answers: Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
    if (question.type !== "choice") throw new Error("Expected Choice");
    const keys = Object.keys(question.criteria);
    return [id, { type: "choice", choice: keys[0], confidence: 1, probabilities: Object.fromEntries(keys.map((key, index) => [key, index === 0 ? 1 : 0])) }];
  })) }, request.questions);
}

function groupedExpressions() {
  getDb().query("UPDATE characters SET extensions = ? WHERE id = 'card'").run(JSON.stringify({
    expression_groups: {
      Mira: flat.mappings,
      Rowan: { sad: "rowan-sad", happy: "rowan-happy" },
      Absent: { neutral: "other-neutral" },
    },
  }));
}

test("legacy Auto settings still select through the sidecar", async () => {
  getDb().query("UPDATE settings SET value = ? WHERE key = 'expressionDetection'").run('{"mode":"auto"}');
  const raw = spyOn(generation, "rawGenerate").mockResolvedValue({ content: "laughing", finish_reason: "stop" });
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers");
  await run();
  expect(raw).toHaveBeenCalledTimes(1);
  expect(evaluate).not.toHaveBeenCalled();
  expect(chats.getChat(user, chatId)?.metadata.active_expression).toBe("laughing");
});

test("the generation hook skips presence for a flat card and writes the selected sprite", async () => {
  const raw = spyOn(generation, "rawGenerate");
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementation(async (_user, request) => {
    expect(request.state).toMatchObject({
      latest_assistant_message: "Mira laughed.",
      current_sprites: { character_1: { label: "neutral", description: "neutral" } },
    });
    expect(Object.keys(request.questions)).toEqual(["character_1"]);
    return pickFirst(request);
  });
  await run();
  expect(raw).not.toHaveBeenCalled();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata).toMatchObject({ active_expression: "laughing", other: true });
});

test("one presence call feeds a single Decision batch and replaces the visible cast", async () => {
  groupedExpressions();
  const scene = "Mira laughed while Rowan frowned sadly.";
  getDb().query("UPDATE messages SET content = ?, swipes = ? WHERE id = ?").run(scene, JSON.stringify([scene]), messageId);
  chats.mergeChatMetadata(user, chatId, {
    multi_character_expressions: {
      Mira: { label: "neutral", imageId: "neutral" },
      Absent: { label: "neutral", imageId: "other-neutral" },
    },
  });
  const raw = spyOn(generation, "rawGenerate").mockResolvedValue({ content: '["Mira","Rowan"]', finish_reason: "stop" });
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementation(async (_user, request) => {
    expect(raw).toHaveBeenCalledTimes(1);
    expect(request.state).toEqual({
      latest_assistant_message: scene,
      previous_messages: [],
      current_sprites: { character_1: { label: "neutral", description: "neutral" } },
    });
    expect(request.questions).toMatchObject({
      character_1: {
        instructions: expect.stringContaining('Choose one option for "Mira"'),
        criteria: { sprite_1: "laughing", sprite_2: "neutral" },
      },
      character_2: {
        instructions: expect.stringContaining('Choose one option for "Rowan"'),
        criteria: { sprite_1: "sad", sprite_2: "happy" },
      },
    });
    expect(Object.keys(request.questions)).toHaveLength(2);
    return pickFirst(request);
  });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual({
    Mira: { label: "laughing", imageId: "laugh" },
    Rowan: { label: "sad", imageId: "rowan-sad" },
  });
  raw.mockResolvedValue({ content: "[]", finish_reason: "stop" });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual({});
});

test("an unavailable presence result preserves the current cast", async () => {
  groupedExpressions();
  const current = { Mira: { label: "neutral", imageId: "neutral" } };
  chats.mergeChatMetadata(user, chatId, { multi_character_expressions: current });
  getDb().query("UPDATE messages SET content = 'Quiet.', swipes = '[\"Quiet.\"]' WHERE id = ?").run(messageId);
  spyOn(generation, "rawGenerate").mockRejectedValue(new Error("connection failure"));
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers");
  await run();
  expect(evaluate).not.toHaveBeenCalled();
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual(current);
});

test("a late result cannot overwrite the expression after the active swipe changes", async () => {
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementation(async (_user, request) => {
    await Promise.resolve();
    getDb().query("UPDATE messages SET swipe_id = 1, content = 'Mira frowned.' WHERE id = ?").run(messageId);
    return pickFirst(request);
  });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata.active_expression).toBe("neutral");
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
});
