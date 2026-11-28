import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { OpenRouterProvider } from "./openrouter";
import type { GenerationRequest, StreamChunk } from "../types";

const provider = new OpenRouterProvider();
let fetchSpy: ReturnType<typeof spyOn>;
afterEach(() => fetchSpy?.mockRestore());
const checkpoint = (data = "opaque-token") => ({
  type: "reasoning.encrypted", id: "gemini-continuation", format: "google-gemini-v1", data, index: 0,
});
const reasoning = { type: "reasoning.encrypted", data: "opaque-reasoning", format: "google-gemini-v1", index: 1 };
const usage = (completion = 8) => ({ prompt_tokens: 10, completion_tokens: completion, total_tokens: 10 + completion,
  cost: 0.02, completion_tokens_details: { reasoning_tokens: 3 } });

type Hop = {
  content?: string; reason?: string; native?: string; details?: Record<string, unknown>[];
  usage?: ReturnType<typeof usage>; tools?: unknown[];
};
function mockHops(stream: boolean, hops: Hop[]) {
  const bodies: any[] = [];
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
    const hop = hops[bodies.length];
    bodies.push(JSON.parse(String(init?.body)));
    if (!hop) throw new Error("Unexpected extra request");
    const choice = { finish_reason: hop.reason ?? "stop", native_finish_reason: hop.native };
    const message = { content: hop.content ?? "", reasoning: "thinking", reasoning_details: hop.details, tool_calls: hop.tools };
    return stream ? new Response([
      { choices: [{ delta: message }] },
      { choices: [{ ...choice, delta: {} }] },
      { choices: [], usage: hop.usage },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n")
      : Response.json({ choices: [{ ...choice, message }], usage: hop.usage });
  }) as typeof fetch);
  return bodies;
}
function request(limit = 30): GenerationRequest {
  return {
    model: "google/gemini-4-argon",
    messages: [{ role: "system", content: "System" }, { role: "user", content: "Question" }],
    parameters: { max_tokens: 8, temperature: 0.7, reasoning: { effort: "high" }, _openrouter: {
      auto_continue: true, continuation_max_tokens: limit, provider_routing: { only: ["google-vertex"] },
    } },
  };
}
async function run(stream: boolean, req: GenerationRequest) {
  if (!stream) return provider.generate("placeholder", "", req);
  const chunks: StreamChunk[] = [];
  // Match real consumers: stop reading as soon as the logical response finishes.
  for await (const chunk of provider.generateStream("placeholder", "", req)) {
    chunks.push(chunk);
    if (chunk.finish_reason) break;
  }
  expect(chunks.filter((chunk) => chunk.finish_reason)).toHaveLength(1);
  return { ...chunks.at(-1)!, content: chunks.map((c) => c.token).join(""), reasoning: chunks.map((c) => c.reasoning ?? "").join("") };
}

for (const stream of [false, true]) describe(stream ? "streamed OpenRouter continuation" : "JSON OpenRouter continuation", () => {
  test("replaces checkpoints, raises cumulative budgets, and combines text and billed usage", async () => {
    const bodies = mockHops(stream, [
      { content: "First ", reason: "length", native: "MAX_TOKENS", details: [checkpoint("first")], usage: usage() },
      { content: "second ", reason: "length", native: "MAX_TOKENS", details: [checkpoint("second")], usage: usage() },
      { content: "last.", details: [checkpoint("finished"), reasoning], usage: usage(4) },
    ]);
    const req = request();
    const original = structuredClone(req);
    const result = await run(stream, req);
    expect(result.content).toBe("First second last.");
    expect(result.reasoning).toBe("thinkingthinkingthinking");
    expect(result.finish_reason).toBe("stop");
    expect(result.reasoning_details).toEqual([reasoning]);
    expect(result.usage).toMatchObject({ prompt_tokens: 30, completion_tokens: 20, total_tokens: 50,
      provider_raw: { cost: 0.06, completion_tokens_details: { reasoning_tokens: 9 } } });
    expect(bodies.map((b) => b.max_tokens)).toEqual([8, 16, 24]);
    for (let i = 1; i < bodies.length; i++) {
      expect(bodies[i]).toEqual({ ...bodies[0], max_tokens: (i + 1) * 8, messages: [
        ...bodies[0].messages, { role: "assistant", content: "", reasoning_details: [checkpoint(i === 1 ? "first" : "second")] },
      ] });
    }
    expect(bodies[0]._openrouter).toBeUndefined();
    if (stream) expect(bodies[0].stream_options).toEqual({ include_usage: true });
    expect(req).toEqual(original);
  });

  test("reasoning-only CONTINUATION keeps its remaining total budget", async () => {
    const bodies = mockHops(stream, [
      { reason: "length", native: "CONTINUATION", details: [checkpoint()], usage: usage(3) },
      { content: "Answer", usage: usage(2) },
    ]);
    expect((await run(stream, request())).content).toBe("Answer");
    expect(bodies.map((b) => b.max_tokens)).toEqual([8, 8]);
  });

  test("stops at the configured total budget and retains a length outcome", async () => {
    const bodies = mockHops(stream, [
      { content: "A", reason: "length", native: "MAX_TOKENS", details: [checkpoint("a")], usage: usage() },
      { content: "B", reason: "length", native: "MAX_TOKENS", details: [checkpoint("b")], usage: usage(2) },
    ]);
    const result = await run(stream, request(10));
    expect(result.content).toBe("AB");
    expect(result.finish_reason).toBe("length");
    expect(bodies.map((b) => b.max_tokens)).toEqual([8, 10]);
  });

  for (const scenario of ["disabled", "no token", "completed checkpoint", "filtered", "repeated token"]) {
    test(`does not continue: ${scenario}`, async () => {
      const first: Hop = { content: "Partial", reason: "length", details: [checkpoint()], usage: usage() };
      if (scenario === "no token") first.details = [reasoning];
      if (scenario === "completed checkpoint") first.reason = "stop";
      if (scenario === "filtered") first.reason = "content_filter";
      const bodies = mockHops(stream, scenario === "repeated token" ? [first, first] : [first]);
      const req = request();
      if (scenario === "disabled") req.parameters!._openrouter.auto_continue = false;
      await run(stream, req);
      expect(bodies).toHaveLength(scenario === "repeated token" ? 2 : 1);
    });
  }

  test("keeps final tool calls and their reasoning available to the outer tool loop", async () => {
    mockHops(stream, [
      { reason: "length", details: [checkpoint()], usage: usage() },
      { reason: "tool_calls", details: [reasoning], tools: [{ index: 0, id: "call_1", type: "function", function: { name: "lookup", arguments: "{}" } }] },
    ]);
    const result = await run(stream, request());
    expect(result.tool_calls).toEqual([{ name: "lookup", args: {}, call_id: "call_1" }]);
    expect(result.reasoning_details).toEqual([reasoning]);
  });

  test("enforces a hop bound even if a provider omits usage", async () => {
    const bodies = mockHops(stream, Array.from({ length: 17 }, (_, i) => ({ reason: "length", native: "CONTINUATION", details: [checkpoint(String(i))] })));
    expect((await run(stream, request())).finish_reason).toBe("length");
    expect(bodies).toHaveLength(17);
  });

  test("uses OpenRouter's default budget when no initial max_tokens was configured", async () => {
    const bodies = mockHops(stream, [
      { reason: "length", native: "MAX_TOKENS", details: [checkpoint()], usage: usage(65536) },
      { content: "Answer", usage: usage(1) },
    ]);
    const req = request(262144);
    delete req.parameters!.max_tokens;
    expect((await run(stream, req)).content).toBe("Answer");
    expect(bodies[0].max_tokens).toBeUndefined();
    expect(bodies[1].max_tokens).toBe(131072);
  });

  test("records each request and surfaces a later failure without retrying", async () => {
    mockHops(stream, []);
    fetchSpy.mockResolvedValueOnce(stream ? new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Partial", reasoning_details: [checkpoint()] }, finish_reason: "length" }], usage: usage() })}\n\ndata: [DONE]\n\n`,
    ) : Response.json({ choices: [{ message: { content: "Partial", reasoning_details: [checkpoint()] }, finish_reason: "length" }], usage: usage() }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Upstream unavailable" } }, { status: 503 }));
    const snapshots: any[] = [];
    const seen: string[] = [];
    const req = { ...request(), onProviderRequest: (snapshot: { body: BodyInit | null | undefined }) => {
      snapshots.push(JSON.parse(String(snapshot.body)));
    } };
    if (stream) {
      await expect((async () => {
        for await (const chunk of provider.generateStream("placeholder", "", req)) seen.push(chunk.token);
      })()).rejects.toThrow("Upstream unavailable");
      expect(seen.join("")).toBe("Partial");
    } else {
      await expect(provider.generate("placeholder", "", req)).rejects.toThrow("Upstream unavailable");
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(snapshots.map((s) => s.max_tokens)).toEqual([8, 16]);
  });
});

test("stream checkpoints sharing an index keep the latest opaque token intact", async () => {
  const bodies = mockHops(true, [
    { reason: "length", details: [checkpoint("old"), checkpoint("latest")], usage: usage() },
    { content: "Answer" },
  ]);
  await run(true, request());
  expect(bodies[1].messages.at(-1).reasoning_details).toEqual([checkpoint("latest")]);
});

test("cancelling after the first hop prevents another provider request", async () => {
  const bodies = mockHops(true, [{ content: "Partial", reason: "length", details: [checkpoint()], usage: usage() }]);
  const controller = new AbortController();
  for await (const chunk of provider.generateStream("placeholder", "", { ...request(), signal: controller.signal })) {
    if (chunk.token) controller.abort();
  }
  expect(bodies).toHaveLength(1);
});
