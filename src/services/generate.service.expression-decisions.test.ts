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

function answerChoices(request: DecisionEvaluationInput, choose = (_id: string, keys: string[]) => keys[0]!) {
  expect(request.connection_id).toBe("decision");
  return inspectDecisionAnswers({ model: "fixture", answers: Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
    if (question.type !== "choice") throw new Error("Expected Choice");
    const keys = Object.keys(question.criteria);
    const choice = choose(id, keys);
    return [id, { type: "choice", choice, confidence: 1, probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? 1 : 0])) }];
  })) }, request.questions);
}

function groupedExpressions() {
  getDb().query("UPDATE characters SET extensions = ? WHERE id = 'card'").run(JSON.stringify({
    expression_groups: {
      Mira: flat.mappings,
      Rowan: { sad: "rowan-sad", happy: "rowan-happy", crying: "rowan-crying" },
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
    return answerChoices(request);
  });
  await run();
  expect(raw).not.toHaveBeenCalled();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata).toMatchObject({ active_expression: "laughing", other: true });
});

test("a Decision presence batch feeds one expression batch and replaces the visible cast", async () => {
  groupedExpressions();
  const scene = "Mira laughed while Rowan frowned sadly.";
  getDb().query("UPDATE messages SET content = ?, swipes = ? WHERE id = ?").run(scene, JSON.stringify([scene]), messageId);
  chats.mergeChatMetadata(user, chatId, {
    multi_character_expressions: {
      Mira: { label: "neutral", imageId: "neutral" },
      Absent: { label: "neutral", imageId: "other-neutral" },
    },
  });
  const raw = spyOn(generation, "rawGenerate");
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers")
    .mockImplementationOnce(async (_user, request) => {
      expect(request.state).toEqual({ latest_assistant_message: scene, previous_messages: [] });
      expect(Object.keys(request.questions)).toEqual(["presence_1", "presence_2", "presence_3"]);
      expect(request.questions).toMatchObject({
        presence_1: { instructions: expect.stringContaining('"Mira"') },
        presence_2: { instructions: expect.stringContaining('"Rowan"') },
        presence_3: { instructions: expect.stringContaining('"Absent"') },
      });
      return answerChoices(request, (id) => id === "presence_3" ? "not_visible" : "visible");
    })
    .mockImplementationOnce(async (_user, request) => {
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
      return answerChoices(request);
    })
    .mockImplementationOnce(async (_user, request) => answerChoices(request, () => "not_visible"));
  await run();
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual({
    Mira: { label: "laughing", imageId: "laugh" },
    Rowan: { label: "sad", imageId: "rowan-sad" },
  });

  await run();
  expect(evaluate).toHaveBeenCalledTimes(3);
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual({});
  expect(raw).not.toHaveBeenCalled();
});

test("offscreen and unclear characters are excluded from the expression batch and display", async () => {
  groupedExpressions();
  const scene = "Hours after Mira left, Rowan sits alone, wiping tears from his cheeks. Mira is offscreen throughout.";
  getDb().query("UPDATE messages SET content = ?, swipes = ? WHERE id = ?").run(scene, JSON.stringify([scene]), messageId);
  chats.mergeChatMetadata(user, chatId, {
    multi_character_expressions: {
      Mira: { label: "neutral", imageId: "neutral" },
      Absent: { label: "neutral", imageId: "other-neutral" },
    },
  });
  const raw = spyOn(generation, "rawGenerate");
  const presence = { presence_1: "not_visible", presence_2: "visible", presence_3: "unclear" };
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers")
    .mockImplementationOnce(async (_user, request) => {
      expect(request.state).toEqual({ latest_assistant_message: scene, previous_messages: [] });
      expect(Object.keys(request.questions)).toEqual(Object.keys(presence));
      return answerChoices(request, (id) => presence[id as keyof typeof presence]);
    })
    .mockImplementationOnce(async (_user, request) => {
      expect(Object.keys(request.questions)).toEqual(["character_1"]);
      expect(request.questions.character_1).toMatchObject({
        instructions: expect.stringContaining('Choose one option for "Rowan"'),
        criteria: { sprite_3: "crying" },
      });
      return answerChoices(request, () => "sprite_3");
    });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(raw).not.toHaveBeenCalled();
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual({
    Rowan: { label: "crying", imageId: "rowan-crying" },
  });
});

test.each(["unavailable", "malformed"] as const)("%s Decision presence preserves the current cast", async (failure) => {
  groupedExpressions();
  const scene = "Mira left, and Rowan sits alone at the table.";
  getDb().query("UPDATE messages SET content = ?, swipes = ? WHERE id = ?").run(scene, JSON.stringify([scene]), messageId);
  const current = { Mira: { label: "neutral", imageId: "neutral" } };
  chats.mergeChatMetadata(user, chatId, { multi_character_expressions: current });
  const raw = spyOn(generation, "rawGenerate");
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementationOnce(async (_user, request) => {
    if (failure === "unavailable") throw new Error("connection failure");
    return answerChoices(request, (id) => id === "presence_1" ? "invalid" : "not_visible");
  });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(raw).not.toHaveBeenCalled();
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toEqual(current);
});

test("a late Decision presence result cannot start expression selection after a swipe changes", async () => {
  groupedExpressions();
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementationOnce(async (_user, request) => {
    getDb().query("UPDATE messages SET swipe_id = 1, content = 'Mira frowned.' WHERE id = ?").run(messageId);
    return answerChoices(request, () => "visible");
  });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata.multi_character_expressions).toBeUndefined();
});

test("a late result cannot overwrite the expression after the active swipe changes", async () => {
  const evaluate = spyOn(decisions, "evaluateDecisionAnswers").mockImplementation(async (_user, request) => {
    await Promise.resolve();
    getDb().query("UPDATE messages SET swipe_id = 1, content = 'Mira frowned.' WHERE id = ?").run(messageId);
    return answerChoices(request);
  });
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(chats.getChat(user, chatId)?.metadata.active_expression).toBe("neutral");
  await run();
  expect(evaluate).toHaveBeenCalledTimes(1);
});
