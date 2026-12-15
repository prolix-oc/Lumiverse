import { expect, mock, test } from "bun:test";
import type { DecisionEvaluationInput } from "../decision/contract";
import { inspectDecisionAnswers, validateDecisionInput } from "../decision/validation";
import { ProviderRequestError } from "../utils/provider-errors";
import { selectDecisionExpressions } from "./expression-decisions.service";

const input = {
  userId: "user",
  connectionId: "decision",
  maxInputTokens: 16_384,
  recentMessages: [{ role: "assistant" as const, content: "At the counter, Mira was laughing in her red apron." }],
  signal: new AbortController().signal,
};

function model(select: (options: Record<string, unknown>) => string = (options) => Object.keys(options)[0]!) {
  return mock(async (_user: string, request: DecisionEvaluationInput) => {
    validateDecisionInput(request);
    return inspectDecisionAnswers({
      model: "fixture",
      answers: Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
        if (question.type !== "choice") throw new Error("Expected Choice");
        const pick = select(question.criteria);
        return [id, {
          type: "choice", choice: pick, confidence: 1,
          probabilities: Object.fromEntries(Object.keys(question.criteria).map((key) => [key, key === pick ? 1 : 0])),
        }];
      })),
    }, request.questions);
  });
}

test("batches a Choice and current sprite context for each visible character", async () => {
  const evaluate = model();
  const selected = await selectDecisionExpressions({
    ...input,
    targets: [
      { name: "Mira", mappings: { "001": "red-apron", neutral: "neutral" }, previous: { label: "neutral", imageId: "neutral" } },
      { name: "Rowan", mappings: { worried: "rowan-worried", calm: "rowan-calm" }, previous: { label: "calm", imageId: "rowan-calm" } },
    ],
    captions: new Map([
      ["red-apron", "Leaning forward and laughing in a red apron"],
      ["neutral", "Standing with a relaxed face"],
    ]),
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(1);
  const request = evaluate.mock.calls[0]![1];
  expect(request.state).toMatchObject({
    current_sprites: {
      character_1: { label: "neutral", description: "neutral: Standing with a relaxed face" },
      character_2: { label: "calm", description: "calm" },
    },
  });
  expect(request.questions).toMatchObject({
    character_1: { instructions: expect.stringContaining('Choose one option for "Mira"'), criteria: {
      sprite_1: expect.stringContaining("red apron"), sprite_2: "neutral: Standing with a relaxed face",
    } },
    character_2: { instructions: expect.stringContaining('Choose one option for "Rowan"'), criteria: {
      sprite_1: "worried", sprite_2: "calm",
    } },
  });
  expect(selected).toEqual([{ label: "001", imageId: "red-apron" }, { label: "worried", imageId: "rowan-worried" }]);
});

test("associates current sprites with the right question when names cannot distinguish targets", async () => {
  const evaluate = model(() => "keep_current");
  const targets = [
    { name: "Mira", previous: { label: "sad", imageId: "mira-sad" } },
    { name: "Mira", previous: { label: "calm", imageId: "other-calm" } },
    { name: "character_1", previous: { label: "laughing", imageId: "other-laughing" } },
    { previous: { label: "worried", imageId: "unnamed-worried" } },
  ].map((target) => ({
    ...target, mappings: { neutral: "neutral", [target.previous.label]: target.previous.imageId },
  }));
  const selections = await selectDecisionExpressions({ ...input, targets }, evaluate);
  const request = evaluate.mock.calls[0]![1];
  expect(request.state).toEqual({
    latest_assistant_message: input.recentMessages[0]!.content,
    previous_messages: [],
    current_sprites: {
      character_1: { label: "sad", description: "sad" },
      character_2: { label: "calm", description: "calm" },
      character_3: { label: "laughing", description: "laughing" },
      character_4: { label: "worried", description: "worried" },
    },
  });
  for (const [id, question] of Object.entries(request.questions)) {
    expect(question.instructions).toContain(`current_sprites.${id}`);
  }
  expect(selections).toEqual(targets.map(({ previous }) => previous));
});

test("handles empty, single, and opaque packs without making a Decision request", async () => {
  const evaluate = model();
  expect(await selectDecisionExpressions({
    ...input,
    targets: [
      { mappings: {} },
      { mappings: { "001": "only" } },
      { mappings: { sprite001: "a", frame_002: "b" }, defaultLabel: "frame_002" },
    ],
  }, evaluate)).toEqual([null, { label: "001", imageId: "only" }, { label: "frame_002", imageId: "b" }]);
  expect(evaluate).not.toHaveBeenCalled();
});

test("keeps the previous sprite for an abstention and preserves valid answers from the same batch", async () => {
  const simulate = model((options) => options.sprite_1 === "happy" ? "keep_current" : "sprite_1");
  const evaluate: Parameters<typeof selectDecisionExpressions>[1] = async (user, request) => {
    const report = await simulate(user, request);
    delete report.result.answers.character_2;
    return { ...report, issues: [{ questionId: "character_2", message: "Invalid answer" }] };
  };
  const selections = await selectDecisionExpressions({
    ...input, targets: [
      { mappings: { happy: "a", sad: "b" }, previous: { label: "sad", imageId: "b" } },
      { mappings: { calm: "c", neutral: "d" }, previous: { label: "calm", imageId: "old" }, defaultLabel: "neutral" },
      { mappings: { laugh: "e", grin: "f" } },
    ],
  }, evaluate);
  expect(simulate.mock.calls[0]![1].state).toEqual({
    latest_assistant_message: input.recentMessages[0]!.content,
    previous_messages: [],
    current_sprites: { character_1: { label: "sad", description: "sad" } },
  });
  expect(selections).toEqual([
    { label: "sad", imageId: "b" }, { label: "neutral", imageId: "d" }, { label: "laugh", imageId: "e" },
  ]);
});

test("shortlists a match from the end of a dense pack in one call", async () => {
  const mappings = Object.fromEntries(Array.from({ length: 650 }, (_, index) => [`uniform_standing_pose_${index}`, `id-${index}`]));
  mappings.redApron_laughing = "end";
  const evaluate = model((options) => Object.keys(options).find((key) => String(options[key]).includes("redApron"))!);
  const selections = await selectDecisionExpressions({ ...input, targets: [{ mappings }] }, evaluate);
  expect(selections).toEqual([{ label: "redApron_laughing", imageId: "end" }]);
  expect(evaluate).toHaveBeenCalledTimes(1);
  const question = evaluate.mock.calls[0]![1].questions.character_1!;
  expect(question.type === "choice" && Object.keys(question.criteria)).toHaveLength(49);
});

test("ranks every described sprite in an affordable tournament and compares the finalists together", async () => {
  const mappings = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`violet_pose_${index}`, `id-${index}`]));
  const evaluate = model((options) => Object.keys(options).find((key) => options[key] === "violet pose 599") ?? Object.keys(options)[0]!);
  const previous = { label: "violet_pose_350", imageId: "id-350" };
  const selections = await selectDecisionExpressions({ ...input, targets: [{ mappings, previous }] }, evaluate);
  const requests = evaluate.mock.calls.map(([, request]) => request);
  expect(requests).toHaveLength(3);
  for (const request of requests) {
    expect(request.state).toEqual({
      latest_assistant_message: input.recentMessages[0]!.content,
      previous_messages: [],
      current_sprites: { character_1: { label: previous.label, description: "violet pose 350" } },
    });
  }
  const firstRound = requests.slice(0, -1).flatMap((request) => Object.values(request.questions));
  expect(firstRound).toHaveLength(15);
  expect(firstRound.flatMap((question) => question.type === "choice" ? Object.keys(question.criteria).slice(0, -1) : [])).toHaveLength(600);
  const final = requests.at(-1)!.questions.character_1!;
  expect(final.type === "choice" && Object.keys(final.criteria)).toHaveLength(31);
  expect(selections).toEqual([{ label: "violet_pose_599", imageId: "id-599" }]);
});

test("keeps the current sprite in a smaller request after a provider context rejection", async () => {
  const simulate = model();
  const mappings = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`apron_${index}`, `id-${index}`]));
  const evaluate = mock(async (user: string, request: DecisionEvaluationInput) => {
    const question = request.questions.character_1!;
    if (question.type === "choice" && Object.keys(question.criteria).length > 50) {
      throw new ProviderRequestError({ provider: "fixture", operation: "decision evaluation", status: 400, code: "max_tokens_exceeded" });
    }
    return simulate(user, request);
  });
  const prior = { role: "user" as const, content: "Which apron did Mira put on?" };
  const selections = await selectDecisionExpressions({
    ...input, recentMessages: [prior, ...input.recentMessages],
    targets: [{ mappings, previous: { label: "apron_70", imageId: "id-70" } }],
  }, evaluate);
  expect(selections).toEqual([{ label: "apron_0", imageId: "id-0" }]);
  expect(evaluate).toHaveBeenCalledTimes(2);
  const current_sprites = { character_1: { label: "apron_70", description: "apron 70" } };
  expect(evaluate.mock.calls[0]![1].state).toMatchObject({
    previous_messages: [{ role: prior.role, text: prior.content }], current_sprites,
  });
  expect(evaluate.mock.calls[1]![1].state).toMatchObject({ previous_messages: [], current_sprites });
});

const stagedMappings = {
  "hero-clothed-joy": "c-joy",
  "hero-clothed-anger": "c-anger",
  "hero-clothed-neutral": "c-neutral",
  "hero-nude-joy": "n-joy",
  "hero-nude-anger": "n-anger",
  "hero-nude-neutral": "n-neutral",
};

function stagedChoice(choose: (questionId: string, request: DecisionEvaluationInput) => string) {
  return mock(async (_user: string, request: DecisionEvaluationInput) => {
    validateDecisionInput(request);
    return inspectDecisionAnswers({
      model: "fixture",
      answers: Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
        if (question.type !== "choice") throw new Error("Expected Choice");
        const keys = Object.keys(question.criteria);
        const pick = choose(id, request);
        if (!keys.includes(pick)) throw new Error(`Choice ${pick} not in ${keys.join(",")}`);
        return [id, {
          type: "choice", choice: pick, confidence: 1,
          probabilities: Object.fromEntries(keys.map((key) => [key, key === pick ? 1 : 0])),
        }];
      })),
    }, request.questions);
  });
}

test("stages a structured sprite pack by state before choosing its emotion", async () => {
  const evaluate = stagedChoice((id) => id === "character_1_state" ? "state_1" : id === "character_1_tone" ? "neutral" : "sprite_1");
  const selections = await selectDecisionExpressions({
    ...input,
    recentMessages: [{ role: "assistant", content: "She laughed happily at his joke." }],
    targets: [{ name: "Hero", mappings: stagedMappings, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  const [stateRequest, expressionRequest] = evaluate.mock.calls.map(([, request]) => request);
  expect(stateRequest!.questions).toEqual({
    character_1_state: {
      type: "choice",
      instructions: expect.stringContaining("independent visual states"),
      criteria: { state_1: "clothed", state_2: "nude" },
    },
    character_1_tone: {
      type: "choice",
      instructions: expect.stringContaining("calm, ordinary moment"),
      criteria: {
        neutral: expect.stringContaining("calm, ordinary"),
        emotional: expect.stringContaining("specific emotion"),
      },
    },
  });
  expect(stateRequest!.state).not.toHaveProperty("current_sprites");
  expect(stateRequest!.questions.character_1_state).toMatchObject({
    instructions: expect.stringContaining("clothed = fully or mostly dressed"),
  });
  expect(expressionRequest!.questions).toEqual({
    character_1: {
      type: "choice",
      instructions: expect.stringContaining("The character's state in this scene is clothed."),
      criteria: {
        sprite_1: "joy", sprite_2: "anger", sprite_3: "neutral",
        keep_current: expect.stringContaining("default"),
      },
    },
  });
  expect(expressionRequest!.state).not.toHaveProperty("current_sprites");
  expect(selections).toEqual([{ label: "hero-clothed-joy", imageId: "c-joy" }]);
});

test("keeps a structured pack's current state and sprite when the model abstains", async () => {
  const evaluate = stagedChoice((id) => id === "character_1_tone" ? "neutral" : "keep_current");
  const previous = { label: "hero-clothed-neutral", imageId: "c-neutral" };
  const selections = await selectDecisionExpressions({
    ...input,
    targets: [{ name: "Hero", mappings: stagedMappings, previous, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  const [stateRequest, expressionRequest] = evaluate.mock.calls.map(([, request]) => request);
  expect(stateRequest!.state).toMatchObject({
    current_sprites: { character_1: { label: previous.label, description: "hero clothed neutral" } },
  });
  expect(stateRequest!.questions.character_1_state).toMatchObject({
    criteria: { keep_current: expect.stringContaining("current state group") },
  });
  expect(expressionRequest!.state).toMatchObject({
    current_sprites: { character_1: { label: previous.label, description: "hero clothed neutral" } },
  });
  expect(expressionRequest!.questions.character_1).toMatchObject({
    criteria: { sprite_1: "joy", sprite_2: "anger", sprite_3: "neutral", keep_current: expect.any(String) },
  });
  expect(selections).toEqual([previous]);
});

test("drops keep_current and current state after a staged state change", async () => {
  const evaluate = stagedChoice((id) => id === "character_1_state" ? "state_2" : id === "character_1_tone" ? "neutral" : "sprite_4");
  const previous = { label: "hero-clothed-neutral", imageId: "c-neutral" };
  const selections = await selectDecisionExpressions({
    ...input,
    recentMessages: [{ role: "assistant", content: "She lay naked on the bed, smiling at him." }],
    targets: [{ name: "Hero", mappings: stagedMappings, previous, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  const expressionRequest = evaluate.mock.calls[1]![1];
  expect(expressionRequest.state).not.toHaveProperty("current_sprites");
  const question = expressionRequest.questions.character_1!;
  expect(question.type === "choice" && question.criteria).toEqual({
    sprite_4: "joy", sprite_5: "anger", sprite_6: "neutral",
  });
  expect(question.instructions).toContain("changes their state to nude");
  expect(question.instructions).toContain("Do not keep the previous sprite");
  expect(selections).toEqual([{ label: "hero-nude-joy", imageId: "n-joy" }]);
});

test("resolves keep_current within the selected state group instead of the global default", async () => {
  const evaluate = stagedChoice((id) => id === "character_1_state" ? "state_2" : id === "character_1_tone" ? "neutral" : "keep_current");
  const selections = await selectDecisionExpressions({
    ...input,
    recentMessages: [{ role: "assistant", content: "She stood naked in the doorway." }],
    targets: [{ name: "Hero", mappings: stagedMappings, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  const expressionRequest = evaluate.mock.calls[1]![1];
  expect(expressionRequest.questions.character_1).toMatchObject({
    criteria: { keep_current: expect.stringContaining("default option") },
  });
  expect(selections).toEqual([{ label: "hero-nude-neutral", imageId: "n-neutral" }]);
});

test("does not stage packs that only share a common word", async () => {
  const mappings = { red_apron: "a", blue_apron: "b", green_apron: "c", yellow_apron: "d" };
  const evaluate = model();
  const selections = await selectDecisionExpressions({
    ...input,
    targets: [{ mappings }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(Object.keys(evaluate.mock.calls[0]![1].questions)).toEqual(["character_1"]);
  expect(selections).toEqual([{ label: "red_apron", imageId: "a" }]);
});

test("promotes the strongest non-neutral choice when the tone gate detects emotion", async () => {
  const evaluate = mock(async (_user: string, request: DecisionEvaluationInput) => {
    validateDecisionInput(request);
    const answers: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(request.questions)) {
      if (question.type !== "choice") throw new Error("Expected Choice");
      if (id === "character_1_state") {
        answers[id] = { type: "choice", choice: "state_1", confidence: 1, probabilities: { state_1: 1, state_2: 0 } };
      } else if (id === "character_1_tone") {
        answers[id] = { type: "choice", choice: "emotional", confidence: 1, probabilities: { neutral: 0, emotional: 1 } };
      } else {
        answers[id] = {
          type: "choice", choice: "sprite_3", confidence: 0.4,
          probabilities: { sprite_1: 0.2, sprite_2: 0.3, sprite_3: 0.4, keep_current: 0.1 },
        };
      }
    }
    return inspectDecisionAnswers({ model: "fixture", answers }, request.questions);
  });
  const selections = await selectDecisionExpressions({
    ...input,
    recentMessages: [{ role: "assistant", content: "She looked up at him with longing and pulled him close." }],
    targets: [{ name: "Hero", mappings: stagedMappings, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(selections).toEqual([{ label: "hero-clothed-anger", imageId: "c-anger" }]);
});

test("leaves neutral selected when the tone gate says neutral", async () => {
  const evaluate = mock(async (_user: string, request: DecisionEvaluationInput) => {
    validateDecisionInput(request);
    const answers: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(request.questions)) {
      if (question.type !== "choice") throw new Error("Expected Choice");
      if (id === "character_1_state") {
        answers[id] = { type: "choice", choice: "state_1", confidence: 1, probabilities: { state_1: 1, state_2: 0 } };
      } else if (id === "character_1_tone") {
        answers[id] = { type: "choice", choice: "neutral", confidence: 1, probabilities: { neutral: 1, emotional: 0 } };
      } else {
        answers[id] = {
          type: "choice", choice: "sprite_3", confidence: 0.4,
          probabilities: { sprite_1: 0.2, sprite_2: 0.3, sprite_3: 0.4, keep_current: 0.1 },
        };
      }
    }
    return inspectDecisionAnswers({ model: "fixture", answers }, request.questions);
  });
  const selections = await selectDecisionExpressions({
    ...input,
    recentMessages: [{ role: "assistant", content: "She sat quietly by the window." }],
    targets: [{ name: "Hero", mappings: stagedMappings, defaultLabel: "hero-clothed-neutral" }],
  }, evaluate);

  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(selections).toEqual([{ label: "hero-clothed-neutral", imageId: "c-neutral" }]);
});
