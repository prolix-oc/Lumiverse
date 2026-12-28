import type { DecisionDescription, DecisionEvaluationInput, DecisionQuestion } from "./contract";
import { DecisionValidationError, isRecord } from "./validation";

function asText(value: DecisionDescription): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function geminiQuestion(question: DecisionQuestion) {
  const { type } = question;
  const instructions = asText(question.instructions);
  switch (type) {
    case "choice":
      return { type, instructions, criteria: Object.fromEntries(Object.entries(question.criteria)
        .map(([value, description]) => [value, description === null ? "" : asText(description)])) };
    case "score":
      return { type, instructions, criteria: question.criteria.map(asText) };
    case "noul":
      return { type, instructions, ...(question.criteria && { criteria: {
        true_description: asText(question.criteria.true), false_description: asText(question.criteria.false),
      } }) };
    case "box":
      throw new DecisionValidationError("Box questions need a TypeSafe Decision connection");
  }
}

export function geminiDecisionRequest(model: string, input: DecisionEvaluationInput) {
  const modelId = model.replace(/^models\//, "");
  // Gemini limits question keys to short ASCII identifiers. Keep callers' names in the public result.
  const names = new Map<string, string>();
  const questions = Object.fromEntries(Object.entries(input.questions).map(([name, question], index) => {
    const key = `q${index}`;
    names.set(key, name);
    return [key, geminiQuestion(question)];
  }));
  return {
    body: { model: modelId, input: asText(input.state), questions },
    normalizeResponse(value: unknown): unknown {
      if (!isRecord(value) || !isRecord(value.answers)) return value;
      const answers = Object.fromEntries(Object.entries(value.answers).map(([key, answer]) => {
        const name = names.get(key);
        if (name === undefined) throw new DecisionValidationError("Provider returned invalid Decision answers");
        return [name, answer];
      }));
      const usage = isRecord(value.usage) ? {
        ...value.usage,
        ...(value.usage.total_input_tokens !== undefined ? { input_tokens: value.usage.total_input_tokens } : {}),
        ...(value.usage.total_output_tokens !== undefined ? { output_tokens: value.usage.total_output_tokens } : {}),
      } : value.usage;
      return { ...value, model: value.model === undefined ? modelId : value.model, answers, usage };
    },
  };
}

function openAIQuestion(name: string, question: DecisionQuestion) {
  const { type } = question;
  const instructions = asText(question.instructions);
  switch (type) {
    case "choice":
      return { name, type, instructions, choices: Object.entries(question.criteria)
        .map(([value, description]) => description === null ? { value } : { value, description: asText(description) }) };
    case "score":
      return { name, type, instructions, levels: question.criteria.map((level) => ({ label: asText(level) })) };
    case "noul":
      return {
        name, type: "predicate",
        instructions: question.criteria
          ? `${instructions}\nYes (true): ${asText(question.criteria.true)}\nNo (false): ${asText(question.criteria.false)}`
          : instructions,
      };
    case "box":
      throw new DecisionValidationError("Box questions need a TypeSafe Decision connection");
  }
}

function normalizeOpenAIAnswer(answer: Record<string, unknown>): unknown {
  const { type, confidence } = answer;
  if (type === "predicate") return { type: "noul", noul: answer.probability };
  if (type === "refusal") return { type };
  if ((type !== "choice" && type !== "score") || !Array.isArray(answer.probabilities)) return null;

  const probabilities: Record<string, unknown> = Object.create(null);
  const legend: Record<string, unknown> = Object.create(null);
  for (const entry of answer.probabilities) {
    if (!isRecord(entry)) return null;
    const { value } = entry;
    if (type === "choice" ? typeof value !== "string" : !Number.isInteger(value)) return null;
    const key = String(value);
    // Leave malformed answers for the shared validator, which can reject just this question.
    if (Object.hasOwn(probabilities, key)) return null;
    probabilities[key] = entry.probability;
    if (type === "score") legend[key] = entry.label;
  }
  return type === "choice"
    ? { type, confidence, choice: answer.choice, probabilities }
    : { type, confidence, score: answer.score, probabilities, legend };
}

export function openAIDecisionRequest(model: string, input: DecisionEvaluationInput) {
  return {
    // A string also represents JSON arrays with scalar elements, which input_json does not accept.
    body: { model, input: asText(input.state), questions: Object.entries(input.questions)
      .map(([name, question]) => openAIQuestion(name, question)) },
    normalizeResponse(value: unknown): unknown {
      if (!isRecord(value) || !Array.isArray(value.answers)) throw new DecisionValidationError("Provider returned invalid Decision answers");
      const answers: Record<string, unknown> = Object.create(null);
      for (const answer of value.answers) {
        if (!isRecord(answer) || typeof answer.name !== "string" || Object.hasOwn(answers, answer.name)) {
          throw new DecisionValidationError("Provider returned invalid Decision answers");
        }
        answers[answer.name] = normalizeOpenAIAnswer(answer);
      }
      return { ...value, answers };
    },
  };
}
