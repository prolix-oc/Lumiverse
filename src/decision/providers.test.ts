import { afterEach, describe, expect, test } from "bun:test";
import { decisionEvaluationUrl, fetchDecisionModels, evaluateProviderDecision, evaluateProviderDecisionAnswers, listProviders, validateDecisionParameters } from "./providers";
import type { DecisionEvaluationInput, DecisionResult } from "./contract";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
describe("Decision provider adapters", () => {
  test("discovers Inception decisions by endpoint support, not text output modality", async () => {
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://api.inceptionlabs.ai/v1/models");
      expect(init.headers.Authorization).toBe("Bearer inception-key");
      return Response.json({ data: [
        { id: "mercury-decide", name: "Inception: Mercury Decide", description: "Typed decisions", supported_endpoints: ["decisions"], input_modalities: ["text"], output_modalities: ["text"], context_length: 65536, pricing: { prompt: "0.00000002", completion: "0" } },
        { id: "mercury-3", supported_endpoints: ["chat.completions"], output_modalities: ["text"] },
        { id: "unknown", output_modalities: ["decisions"] },
      ] });
    }) as unknown as typeof fetch;
    expect(await fetchDecisionModels({ provider: "inception" }, "inception-key")).toEqual([{
      id: "mercury-decide", label: "Inception: Mercury Decide", description: "Typed decisions", input_modalities: ["text"], output_modalities: ["text"],
      context_length: 65536, pricing: { prompt: "0.00000002", completion: "0" }, protocol: "supported",
    }]);
  });
  test("Inception posts typed questions and preserves native answers and usage", async () => {
    const input: DecisionEvaluationInput = { state: { message: "Billing request" }, questions: {
      billing: { type: "noul", instructions: "Is this about billing?" },
      team: { type: "choice", instructions: "Pick a team", criteria: { billing: "Payments", support: "Technical" } },
      urgency: { type: "score", instructions: "Urgency", criteria: ["Routine", "Urgent"] },
    }, userId: "private-owner", connection_id: "private-profile" };
    const answers: DecisionResult["answers"] = {
      billing: { type: "noul", noul: 0.97 },
      team: { type: "choice", choice: "billing", confidence: 0.9, probabilities: { billing: 0.9, support: 0.1 } },
      urgency: { type: "score", score: 0.25, confidence: 0.75, probabilities: { "0": 0.75, "1": 0.25 }, legend: { "0": "Routine", "1": "Urgent" } },
    };
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://api.inceptionlabs.ai/v1/decisions");
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer inception-key");
      expect(init.headers["HTTP-Referer"]).toBeUndefined();
      expect(JSON.parse(init.body)).toEqual({ model: "mercury-decide", state: input.state, questions: input.questions });
      return Response.json({ model: "mercury-decide", answers, usage: { input_tokens: 48, output_tokens: 3 }, arbitrary: "not relayed" });
    }) as unknown as typeof fetch;
    expect(await evaluateProviderDecision({ provider: "inception", model: "mercury-decide", default_parameters: {} }, "inception-key", input)).toEqual({
      model: "mercury-decide", answers, usage: { input_tokens: 48, output_tokens: 3 },
    });
  });
  test("resolves provider endpoints and proxy prefixes without duplicating v1", () => {
    expect(decisionEvaluationUrl({ provider: "inception" })).toBe("https://api.inceptionlabs.ai/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "inception", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "typesafe" })).toBe("https://api.typesafe.ai/v1/systemone");
    expect(decisionEvaluationUrl({ provider: "openrouter" })).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(decisionEvaluationUrl({ provider: "openrouter", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/alpha/decisions");
    expect(decisionEvaluationUrl({ provider: "nanogpt" })).toBe("https://nano-gpt.com/api/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "nanogpt", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "nvidia-nim" })).toBe("https://integrate.api.nvidia.com/v1/systemone");
    expect(decisionEvaluationUrl({ provider: "nvidia-nim", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/v1/systemone");
    expect(decisionEvaluationUrl({ provider: "google" })).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(decisionEvaluationUrl({ provider: "google", api_url: "https://proxy.test/root" })).toBe("https://proxy.test/root/v1beta/decisions");
    expect(decisionEvaluationUrl({ provider: "google", api_url: "https://proxy.test/root/v1beta/" })).toBe("https://proxy.test/root/v1beta/decisions");
    expect(decisionEvaluationUrl({ provider: "google", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "openai" })).toBe("https://api.openai.com/v1/decisions");
    expect(decisionEvaluationUrl({ provider: "openai", api_url: "https://proxy.test/root/v1/" })).toBe("https://proxy.test/root/v1/decisions");
    expect(() => decisionEvaluationUrl({ provider: "typesafe", api_url: "https://key@provider.test/v1" })).toThrow();
  });
  test("lists the built-in Decision providers", () => {
    expect(listProviders().map((provider) => provider.id)).toEqual(["openrouter", "typesafe", "nanogpt", "inception", "nvidia-nim", "google", "openai"]);
    expect(listProviders().find((provider) => provider.id === "nanogpt")?.capabilities).toEqual({
      apiKeyRequired: true, defaultUrl: "https://nano-gpt.com/api/v1", suggestedModel: "typesafe/jev-latest", modelListStyle: "dynamic",
    });
    expect(listProviders().find((provider) => provider.id === "nvidia-nim")).toEqual({
      id: "nvidia-nim", name: "NVIDIA NIM", capabilities: {
        apiKeyRequired: true, defaultUrl: "https://integrate.api.nvidia.com/v1", suggestedModel: "nvidia/nemotron-3.5-decision-8b", modelListStyle: "dynamic",
      },
    });
  });
  test("discovers NVIDIA Build models that advertise the System One route", async () => {
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://integrate.api.nvidia.com/v1/models");
      expect(init.headers.Authorization).toBe("Bearer nvidia-key");
      return Response.json({ object: "list", data: [
        { id: "nvidia/nemotron-3.5-decision-8b", supported_endpoints: ["/v1/decisions", "/v1/systemone"] },
        { id: "perplexity-ai/pplx-decider-v1.3", supported_endpoints: ["/v1/decisions", "/v1/systemone"] },
        { id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
        { id: "decision-only/model", supported_endpoints: ["/v1/decisions"] },
      ] });
    }) as unknown as typeof fetch;
    const models = await fetchDecisionModels({ provider: "nvidia-nim" }, "nvidia-key");
    expect(models.map(({ id }) => id)).toEqual(["nvidia/nemotron-3.5-decision-8b", "perplexity-ai/pplx-decider-v1.3"]);
    expect(models[0]).toEqual({
      id: "nvidia/nemotron-3.5-decision-8b", label: "nvidia/nemotron-3.5-decision-8b",
      protocol: "supported", input_modalities: ["text"], output_modalities: ["decisions"],
    });
  });
  test("NVIDIA NIM sends JSON state as text and preserves typed answers and usage", async () => {
    const model = "nvidia/nemotron-3.5-decision-8b";
    const input: DecisionEvaluationInput = {
      state: { ticket: "My card was charged twice." }, assets: {}, questions: {
        duplicate: { type: "noul", instructions: "Was there a duplicate charge?" },
        team: { type: "choice", instructions: "Pick a team", criteria: { billing: "Payments", support: "Technical" } },
        urgency: { type: "score", instructions: "Rate urgency", criteria: ["Routine", "Urgent"] },
      },
    };
    const result = { model, answers: {
      duplicate: { type: "noul", noul: 0.97, probabilities: { yes: 0.97, no: 0.03 }, confidence: 0.97 },
      team: { type: "choice", choice: "billing", probabilities: { billing: 0.9, support: 0.1 }, confidence: 0.9 },
      urgency: { type: "score", score: 0.25, legend: { "0": "Routine", "1": "Urgent" }, probabilities: { "0": 0.75, "1": 0.25 }, confidence: 0.75 },
    }, usage: { input_tokens: 48, output_tokens: 3 } } as const;
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://integrate.api.nvidia.com/v1/systemone");
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer nvidia-key");
      expect(JSON.parse(init.body)).toEqual({ model, state: JSON.stringify(input.state), questions: input.questions });
      return Response.json(result);
    }) as unknown as typeof fetch;
    expect(await evaluateProviderDecision({ provider: "nvidia-nim", model, default_parameters: {} }, "nvidia-key", input)).toEqual(result);
  });
  test("normalizes TypeSafe model names without synthesizing versioned IDs", async () => {
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://api.typesafe.ai/v1/models");
      expect(init.headers.Authorization).toBe("Bearer test-key");
      return Response.json({ models: [{ name: "jev-latest", description: "Alias" }, { name: "jev-preview" }] });
    }) as unknown as typeof fetch;
    const models = await fetchDecisionModels({ provider: "typesafe" }, "test-key");
    expect(models.map((m) => m.id)).toEqual(["jev-latest", "jev-preview"]);
    expect(models[0].input_modalities).toEqual(["text", "image"]);
  });
  test("filters OpenRouter by modality and flags incompatible protocols", async () => {
    globalThis.fetch = (async (url: any) => {
      expect(String(url)).toBe("https://openrouter.ai/api/v1/models?output_modalities=decisions");
      return Response.json({ data: [
        { id: "~typesafe/jev-latest", name: "Jev Latest", architecture: { output_modalities: ["decisions"] } },
        { id: "togethercomputer/tev1-4b-experimental", name: "Tev1", architecture: { output_modalities: ["decisions"] } },
        { id: "new/decision", name: "New", architecture: { output_modalities: ["decisions"], input_modalities: ["text", "image"] }, pricing: { prompt: "0.01" } },
        { id: "chat/model", architecture: { output_modalities: ["text"] } },
      ] });
    }) as unknown as typeof fetch;
    const models = await fetchDecisionModels({ provider: "openrouter" }, "key");
    expect(models).toHaveLength(3);
    expect(models.find((m) => m.id.startsWith("~"))?.protocol).toBe("supported");
    expect(models.find((m) => m.id.startsWith("together"))?.protocol).toBe("unsupported");
    expect(models.find((m) => m.id === "new/decision")?.protocol).toBe("unverified");
    expect(models.find((m) => m.id === "new/decision")?.output_modalities).toEqual(["decisions"]);
  });
  test("discovers NanoGPT decision models from the detailed catalog", async () => {
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://nano-gpt.com/api/v1/models?detailed=true");
      expect(init.headers.Authorization).toBe("Bearer nano-key");
      return Response.json({ object: "list", data: [
        { id: "typesafe/jev-latest", name: "Jev Latest", architecture: { input_modalities: ["text"], output_modalities: ["decisions"] } },
        { id: "cloudflare/clef", name: "Clef", description: "Cloudflare's decision model", context_length: 1800, architecture: { input_modalities: ["text", "image"], output_modalities: ["decisions"] }, pricing: { prompt: 0.05, completion: 0, currency: "USD" } },
        { id: "llmtech/decider-2b-fp8", name: "Decider 2B", architecture: { output_modalities: ["decisions"] } },
        { id: "openai/gpt-6.1-sol", name: "GPT 6.1 Sol", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
        { id: "no-architecture-model", name: "No Architecture" },
      ] });
    }) as unknown as typeof fetch;
    const models = await fetchDecisionModels({ provider: "nanogpt" }, "nano-key");
    expect(models.map((m) => m.id)).toEqual(["cloudflare/clef", "llmtech/decider-2b-fp8", "typesafe/jev-latest"]);
    expect(models.every((m) => m.protocol === "supported")).toBe(true);
    expect(models.find((m) => m.id === "cloudflare/clef")).toMatchObject({
      label: "Clef", description: "Cloudflare's decision model", context_length: 1800,
      input_modalities: ["text", "image"], output_modalities: ["decisions"], pricing: { prompt: "0.05", completion: "0", currency: "USD" },
    });
  });
  test("posts native JSON and preserves usage, IDs and resolved model", async () => {
    const input: DecisionEvaluationInput = { state: "Lumiverse", questions: { yes: { type: "noul", instructions: "Mentioned?" } }, userId: "must-not-forward" };
    globalThis.fetch = (async (url: any, init: any) => {
      expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
      expect(JSON.parse(init.body)).toEqual({ model: "~typesafe/jev-latest", state: input.state, questions: input.questions });
      expect(init.redirect).toBe("error");
      expect(init.headers).not.toHaveProperty("TypeSafe-Danger-Zone-Images");
      return Response.json({ model: "typesafe/resolved", answers: { yes: { type: "noul", noul: 0.81234 } }, usage: { input_tokens: null, cost: 0.00001 }, id: "request-id", provider: "TypeSafe", secret_extra: "hidden" });
    }) as unknown as typeof fetch;
    const result = await evaluateProviderDecision({ provider: "openrouter", model: "~typesafe/jev-latest", default_parameters: {} }, "key", input);
    expect(result.usage).toEqual({ input_tokens: null, cost: 0.00001 });
    expect(result.id).toBe("request-id");
    expect(result).not.toHaveProperty("secret_extra");
  });
  test("evaluates NanoGPT decisions through the native endpoint", async () => {
    const input: DecisionEvaluationInput = {
      state: { ticket: "I was charged twice." },
      questions: { route: { type: "choice", instructions: "Which team?", criteria: { billing: null, technical: null } } },
    };
    globalThis.fetch = (async (url: any, init: any) => {
      expect(String(url)).toBe("https://nano-gpt.com/api/v1/decisions");
      expect(init.headers.Authorization).toBe("Bearer nano-key");
      expect(init.headers).not.toHaveProperty("HTTP-Referer");
      expect(init.headers).not.toHaveProperty("TypeSafe-Danger-Zone-Images");
      expect(JSON.parse(init.body)).toEqual({ model: "typesafe/jev-1.13", state: input.state, questions: input.questions });
      return Response.json({
        id: "decision_1", model: "typesafe/jev-1.13",
        answers: { route: { type: "choice", choice: "billing", confidence: 0.9, probabilities: { billing: 0.9, technical: 0.1 } } },
        usage: { input_tokens: 126, output_tokens: 1, estimated_cost: 0.000005292 },
      });
    }) as unknown as typeof fetch;
    const result = await evaluateProviderDecision({ provider: "nanogpt", model: "typesafe/jev-1.13", default_parameters: {} }, "nano-key", input);
    expect(result.answers).toEqual({ route: { type: "choice", choice: "billing", confidence: 0.9, probabilities: { billing: 0.9, technical: 0.1 } } });
    expect(result.usage).toEqual({ input_tokens: 126, output_tokens: 1, estimated_cost: 0.000005292 });
    expect(result.id).toBe("decision_1");
  });
  test("sends TypeSafe image assets and Box questions with the images header", async () => {
    const input: DecisionEvaluationInput = {
      state: { page: "ref-page" }, assets: { "ref-page": { type: "image", format: "jpg", data_base64: "/9j/" } },
      questions: { face: { type: "box", instructions: "the face in `page`" } },
    };
    globalThis.fetch = (async (url: any, init: any) => {
      expect(url).toBe("https://api.typesafe.ai/v1/systemone");
      expect(init.headers["TypeSafe-Danger-Zone-Images"]).toBe("true");
      expect(JSON.parse(init.body)).toEqual({ model: "jev-preview", state: input.state, questions: input.questions, assets: input.assets });
      return Response.json({ model: "jev-1.14.0", answers: { face: { type: "box", box: { top: 0.1, bottom: 0.5, left: 0.2, right: 0.4 }, confidence: 0.66 } } });
    }) as unknown as typeof fetch;
    const result = await evaluateProviderDecision({ provider: "typesafe", model: "jev-preview", default_parameters: {} }, "key", input);
    expect(result.answers.face).toEqual({ type: "box", box: { top: 0.1, bottom: 0.5, left: 0.2, right: 0.4 }, confidence: 0.66 });
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return Response.json({}); }) as unknown as typeof fetch;
    await expect(evaluateProviderDecision({ provider: "openrouter", model: "~typesafe/jev-latest", default_parameters: {} }, "key", input)).rejects.toThrow("TypeSafe Decision connection");
    await expect(evaluateProviderDecision({ provider: "nanogpt", model: "cloudflare/clef", default_parameters: {} }, "key", input)).rejects.toThrow("TypeSafe Decision connection");
    expect(calls).toBe(0);
  });
  test("rejects arbitrary defaults and preserves permitted routing", () => {
    expect(() => validateDecisionParameters("openrouter", { model: "override" })).toThrow();
    expect(() => validateDecisionParameters("typesafe", { temperature: 0 })).toThrow();
    expect(() => validateDecisionParameters("nanogpt", { provider: { only: ["cloudflare"] } })).toThrow("OpenRouter");
    expect(validateDecisionParameters("openrouter", { provider: { only: ["TypeSafe"], allow_fallbacks: false } })).toEqual({ provider: { only: ["TypeSafe"], allow_fallbacks: false } });
  });
  test("invalid provider answers are errors, never fabricated decisions", async () => {
    globalThis.fetch = (async () => Response.json({ model: "x", answers: {} })) as unknown as typeof fetch;
    await expect(evaluateProviderDecision({ provider: "typesafe", model: "jev-latest", default_parameters: {} }, "key", { state: "text", questions: { check: { type: "noul", instructions: "Check?" } } })).rejects.toThrow("invalid Decision answers");
  });
});

describe("Google Gemini and OpenAI Decisions", () => {
  const input: DecisionEvaluationInput = {
    state: { message: "I was charged twice", order: 83 },
    questions: {
      "duplicate charge?": { type: "noul", instructions: "Did the report mention a duplicate charge?",
        criteria: { true: { observedCharges: 2 }, false: "No repeat charge" } },
      queue: { type: "choice", instructions: { task: "Assign a queue" }, criteria: { billing: null, support: ["Technical issues"] } },
      urgency: { type: "score", instructions: "Rate urgency", criteria: ["Routine", { level: "Urgent" }] },
    },
    userId: "private-user", connection_id: "private-profile",
  };
  const queue = { type: "choice", choice: "billing", probabilities: { billing: 0.9, support: 0.1 }, confidence: 0.9 } as const;
  const urgency = { type: "score", score: 0.25, probabilities: { 0: 0.75, 1: 0.25 },
    confidence: 0.71, legend: { 0: "Routine", 1: '{"level":"Urgent"}' } } as const;
  const gemini = { provider: "google", model: "gemini-decision-2", default_parameters: {} };
  const openai = { provider: "openai", model: "gpt-6-luna", default_parameters: {} };

  test("lists Gemini Decision models from the paginated Gemini catalog", async () => {
    const pages: string[] = [];
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      expect(url.origin + url.pathname).toBe("https://generativelanguage.googleapis.com/v1beta/models");
      expect(new Headers(init.headers).get("x-goog-api-key")).toBe("gemini-key");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
      expect(init.redirect).toBe("error");
      expect(url.searchParams.get("pageSize")).toBe("1000");
      pages.push(url.searchParams.get("pageToken") ?? "");
      return pages.length === 1
        ? Response.json({ models: [{ name: "models/gemini-4-hydrogen" }, { name: "models/gemini-decision-1", displayName: "Gemini Decision 1" }], nextPageToken: "next" })
        : Response.json({ models: [{ name: "models/gemini-decision-2", displayName: "Gemini Decision 2", inputTokenLimit: 262144 }] });
    }) as typeof fetch;
    const models = await fetchDecisionModels(gemini, "gemini-key");
    expect(pages).toEqual(["", "next"]);
    expect(models.map(({ id }) => id)).toEqual(["gemini-decision-1", "gemini-decision-2"]);
    expect(models[1]).toMatchObject({ label: "Gemini Decision 2", context_length: 262144, protocol: "supported" });
  });

  test("sends Gemini-format questions and normalizes answer names and usage", async () => {
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
      expect(new Headers(init.headers).get("x-goog-api-key")).toBe("gemini-key");
      expect(JSON.parse(init.body as string)).toEqual({
        model: "gemini-decision-1", input: JSON.stringify(input.state),
        questions: {
          q0: { type: "noul", instructions: "Did the report mention a duplicate charge?",
            criteria: { true_description: '{"observedCharges":2}', false_description: "No repeat charge" } },
          q1: { type: "choice", instructions: '{"task":"Assign a queue"}', criteria: { billing: "", support: '["Technical issues"]' } },
          q2: { type: "score", instructions: "Rate urgency", criteria: ["Routine", '{"level":"Urgent"}'] },
        },
      });
      return Response.json({ answers: { q2: urgency, q1: queue, q0: { type: "noul", noul: 0.82, confidence: 0.82 } },
        usage: { total_input_tokens: 98, total_output_tokens: 0, total_tokens: 98 } });
    }) as typeof fetch;
    const expected = {
      model: "gemini-decision-1",
      answers: { "duplicate charge?": { type: "noul", noul: 0.82, confidence: 0.82 }, queue, urgency },
      usage: { input_tokens: 98, output_tokens: 0, total_input_tokens: 98, total_output_tokens: 0, total_tokens: 98 },
    } as const;
    expect(await evaluateProviderDecision(gemini, "gemini-key", { ...input, model: "models/gemini-decision-1" })).toEqual(expected);
  });

  test("lists only OpenAI's Decision model from its general model catalog", async () => {
    globalThis.fetch = (async (url: URL, init: RequestInit) => {
      expect(url.toString()).toBe("https://api.openai.com/v1/models");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer openai-key");
      return Response.json({ data: [{ id: "gpt-6.2-sol" }, { id: "gpt-6-luna" }] });
    }) as typeof fetch;
    expect(await fetchDecisionModels(openai, "openai-key")).toEqual([{
      id: "gpt-6-luna", label: "GPT-6 Luna", input_modalities: ["text"], output_modalities: ["decisions"], protocol: "supported",
    }]);
  });

  const openAIAnswers = [
    { name: "urgency", type: "score", score: 0.25, confidence: 0.71, probabilities: [
      { value: 0, label: "Routine", probability: 0.75 }, { value: 1, label: '{"level":"Urgent"}', probability: 0.25 },
    ] },
    { name: "queue", type: "choice", choice: "billing", confidence: 0.9, probabilities: [
      { value: "billing", probability: 0.9 }, { value: "support", probability: 0.1 },
    ] },
    { name: "duplicate charge?", type: "predicate", probability: 0.82 },
  ];

  test("sends OpenAI-format questions and converts named answers and probability lists", async () => {
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.openai.com/v1/decisions");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer openai-key");
      expect(JSON.parse(init.body as string)).toEqual({
        model: "gpt-6-luna", input: JSON.stringify(input.state),
        questions: [
          { name: "duplicate charge?", type: "predicate", instructions: 'Did the report mention a duplicate charge?\nYes (true): {"observedCharges":2}\nNo (false): No repeat charge' },
          { name: "queue", type: "choice", instructions: '{"task":"Assign a queue"}',
            choices: [{ value: "billing" }, { value: "support", description: '["Technical issues"]' }] },
          { name: "urgency", type: "score", instructions: "Rate urgency", levels: [{ label: "Routine" }, { label: '{"level":"Urgent"}' }] },
        ],
      });
      return Response.json({ model: "resolved-model", answers: openAIAnswers, usage: { input_tokens: 39, output_tokens: 0 } });
    }) as typeof fetch;
    expect(await evaluateProviderDecision(openai, "openai-key", input)).toEqual({
      model: "resolved-model", answers: { "duplicate charge?": { type: "noul", noul: 0.82 }, queue, urgency },
      usage: { input_tokens: 39, output_tokens: 0 },
    });
  });

  test("reports OpenAI refusals per question without fabricating probabilities", async () => {
    globalThis.fetch = (async () => Response.json({ model: "gpt-6-luna", answers: [
      ...openAIAnswers.slice(0, 2), { type: "refusal", name: "duplicate charge?" },
    ] })) as unknown as typeof fetch;
    await expect(evaluateProviderDecision(openai, "openai-key", input)).rejects.toThrow("Provider refused to answer");
    const report = await evaluateProviderDecisionAnswers(openai, "openai-key", input);
    expect(report.result.answers).toEqual({ queue, urgency });
    expect(report.issues).toEqual([{ questionId: "duplicate charge?", message: "Provider refused to answer duplicate charge?" }]);
  });

  test("rejects duplicate OpenAI answer names and duplicate probability values", async () => {
    globalThis.fetch = (async () => Response.json({ model: "gpt-6-luna", answers: [
      ...openAIAnswers, openAIAnswers[0],
    ] })) as unknown as typeof fetch;
    await expect(evaluateProviderDecision(openai, "openai-key", input)).rejects.toThrow("invalid Decision answers");

    globalThis.fetch = (async () => Response.json({ model: "gpt-6-luna", answers: [
      openAIAnswers[0], { ...openAIAnswers[1], probabilities: [
        { value: "billing", probability: 0.8 }, { value: "billing", probability: 0.9 }, { value: "support", probability: 0.1 },
      ] }, openAIAnswers[2],
    ] })) as unknown as typeof fetch;
    const report = await evaluateProviderDecisionAnswers(openai, "openai-key", input);
    expect(report.result.answers).not.toHaveProperty("queue");
    expect(report.issues.map(({ questionId }) => questionId)).toEqual(["queue"]);
  });
});
