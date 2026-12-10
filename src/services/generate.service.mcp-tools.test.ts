import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { INLINE_TOOL_ROUND_LIMIT_SETTING } from "../shared/inline-tool-rounds";
import type { McpDiscoveredTool } from "../types/mcp-server";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import * as chats from "./chats.service";
import * as connections from "./connections.service";
import * as secrets from "./secrets.service";
import * as presets from "./presets.service";
import * as settings from "./settings.service";
import { setChatBinding } from "./preset-profiles.service";
import * as pool from "./generation-pool.service";
import * as assemblyWorker from "./prompt-assembly-worker-client";
import { getMcpClientManager } from "./mcp-client-manager";
import { putCouncilSettings } from "./council/council-settings.service";
import { dryRunGeneration, startGeneration, stopAllGenerations, stopGenerationSweep } from "./generate.service";

const userId = "mcp-inline-test";
const serverId = "23d97e36-8f87-48cd-81ea-13c04ef947c5";
const otherServerId = "ab8b914a-e262-478e-a28f-ea86bc344f78";
const schema = {
  type: "object" as const,
  properties: { query: { type: "string" }, limit: { type: "integer" } },
  required: ["query"],
};
function tool(name = "lookup", id = serverId): McpDiscoveredTool {
  return { server_id: id, server_name: id === serverId ? "Reference server" : "Other server",
    name, description: `Find references with ${name}.`, input_schema: schema };
}

let discovered = [tool()];
const ended: Array<{ generationId: string; content?: string; error?: string }> = [];
const configuredToolRounds = Number(process.env.LUMIVERSE_INLINE_TOOL_MAX_ROUNDS);
const toolRoundLimit = Number.isFinite(configuredToolRounds) && configuredToolRounds >= 1
  ? Math.floor(configuredToolRounds)
  : 3;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
let secretSpy: ReturnType<typeof spyOn<typeof secrets, "getSecret">>;
let eventSpy: ReturnType<typeof spyOn<typeof eventBus, "emit">>;
let assemblySpy: ReturnType<typeof spyOn<typeof assemblyWorker, "canUsePromptAssemblyWorker">>;
const manager = getMcpClientManager();
let toolsSpy: ReturnType<typeof spyOn<typeof manager, "getDiscoveredTools">>;
let connectedSpy: ReturnType<typeof spyOn<typeof manager, "getAllConnected">>;
let callSpy: ReturnType<typeof spyOn<typeof manager, "callTool">>;

beforeAll(async () => {
  closeDatabase();
  initDatabase(":memory:");
  getDb().run("PRAGMA foreign_keys = OFF");
  getDb().run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  secretSpy = spyOn(secrets, "getSecret").mockResolvedValue("test-key");
  eventSpy = spyOn(eventBus, "emit").mockImplementation((type, payload) => {
    if (type === EventType.GENERATION_ENDED) ended.push(payload);
  });
  assemblySpy = spyOn(assemblyWorker, "canUsePromptAssemblyWorker").mockReturnValue(false);
  toolsSpy = spyOn(manager, "getDiscoveredTools").mockImplementation((id) => id === userId ? discovered : []);
  connectedSpy = spyOn(manager, "getAllConnected").mockImplementation((id) => id === userId
    ? [...new Set(discovered.map((value) => value.server_id))].map((id) => ({
        id, connected: true, tool_count: 1, tools: discovered.filter((value) => value.server_id === id),
      })) : []);
  callSpy = spyOn(manager, "callTool").mockResolvedValue("MCP_RESULT");
});

afterEach(async () => {
  await Bun.sleep(5);
  fetchSpy?.mockRestore();
  callSpy.mockReset().mockResolvedValue("MCP_RESULT");
  discovered = [tool()];
  putCouncilSettings(userId, { councilMode: false, members: [] });
});

afterAll(() => {
  stopAllGenerations();
  stopGenerationSweep();
  pool.stopPoolSweep();
  pool.clearAllPoolEntries();
  for (const spy of [secretSpy, eventSpy, assemblySpy, toolsSpy, connectedSpy, callSpy]) spy.mockRestore();
  closeDatabase();
});

type Provider = "google" | "anthropic" | "openai" | "zai";
function definitions(request: any, provider: Provider): any[] {
  if (provider === "google") return request.tools?.[0]?.functionDeclarations ?? [];
  if (provider === "openai" || provider === "zai") return (request.tools ?? []).map((value: any) => value.function);
  return request.tools ?? [];
}

async function run(options: {
  provider?: Provider; functionCalling?: boolean; macro?: string; noPreset?: boolean;
  impersonate?: boolean; owner?: string; councilOnly?: boolean; dryRun?: boolean;
  boundFunctionCalling?: boolean; forcePreset?: boolean; streamToolCalls?: boolean;
  toolRounds?: number; expectedError?: RegExp;
} = {}) {
  const provider = options.provider ?? "google";
  const owner = options.owner ?? userId;
  const connection = await connections.createConnection(owner, {
    name: "MCP mock", provider, model: provider === "zai" ? "glm-5.4" : "test-model", api_url: "https://example.test",
    metadata: options.streamToolCalls ? {
      reasoningBindings: { settings: { streamToolCalls: true, apiReasoning: false } },
    } : undefined,
  });
  const preset = options.noPreset ? null : presets.createPreset(owner, {
    name: "MCP test", provider,
    prompts: { completionSettings: { enableFunctionCalling: options.functionCalling ?? true } },
    prompt_order: [
      { id: "history", name: "History", content: "", enabled: true, role: "user", marker: "chat_history",
        position: "pre_history", depth: 0, isLocked: false, color: null, injectionTrigger: [], group: null },
      ...(options.macro ? [{
        id: "tools", name: "Tools", content: `BEGIN ${options.macro} END`, enabled: true,
        role: "system", marker: null, position: "post_history", depth: 0,
        isLocked: false, color: null, injectionTrigger: [], group: null,
      }] : []),
    ],
  });
  const chat = chats.createChat(owner, {
    character_id: null, name: "Test", metadata: { temporary: true, ...(preset ? {} : { no_preset: true }) },
  });
  chats.createMessage(chat.id, { is_user: true, name: "User", content: "Find a reference." }, owner);
  if (options.boundFunctionCalling !== undefined) {
    const boundPreset = presets.createPreset(owner, {
      name: "Chat-bound MCP preset", provider, prompt_order: preset!.prompt_order,
      prompts: { completionSettings: { enableFunctionCalling: options.boundFunctionCalling } },
    });
    setChatBinding(owner, chat.id, boundPreset.id, {});
  }
  const input = {
    userId: owner, chat_id: chat.id, connection_id: connection.id, preset_id: preset?.id,
    force_preset_id: options.forcePreset,
    parameters: { _streaming: options.streamToolCalls === true },
    ...(options.impersonate ? { generation_type: "impersonate" as const } : {}),
  };
  if (options.dryRun) return { requests: [], preview: await dryRunGeneration(input) };

  const requests: any[] = [];
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
    const request = JSON.parse(init?.body as string);
    requests.push(request);
    const available = definitions(request, provider);
    const round = requests.length;
    const calls = round <= (options.toolRounds ?? 1)
      ? available.filter((value) => !options.councilOnly || value.description.startsWith("[Mira]"))
        .map((value, index) => ({ name: value.name, id: `call_${round - 1}_${index}`, args: { query: `Query ${index}` } }))
      : [];
    const answer = JSON.stringify(request).includes("MCP_RESULT") ? "Done with MCP_RESULT." : "Done.";
    if (provider === "google") return Response.json({
      candidates: [{ content: { parts: calls.length ? calls.map(({ name, args }) => ({ functionCall: { name, args } })) : [{ text: answer }] }, finishReason: "STOP" }],
    });
    if (provider === "anthropic") return Response.json({
      content: calls.length ? calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.args })) : [{ type: "text", text: answer }],
      stop_reason: calls.length ? "tool_use" : "end_turn", usage: { input_tokens: 5, output_tokens: 7 },
    });
    if (request.stream) {
      const deltas = calls.flatMap((call, index) => {
        const args = JSON.stringify(call.args);
        return [
          { tool_calls: [{ index, id: call.id, function: { name: call.name, arguments: args.slice(0, 3) } }] },
          { tool_calls: [{ index, function: { arguments: args.slice(3) } }] },
        ];
      });
      const chunks = calls.length
        ? deltas.map((delta) => ({ delta, finish_reason: null }))
        : [{ delta: { content: answer }, finish_reason: null }];
      const events = [...chunks, { delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }];
      const body = events.map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join("");
      return new Response(`${body}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({
      choices: [{ message: calls.length ? { content: "", tool_calls: calls.map((call) => ({
        id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) },
      })) } : { content: answer }, finish_reason: calls.length ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
    });
  }) as typeof fetch);
  const generation = await startGeneration(input);
  const deadline = Date.now() + 3_000;
  while (!ended.some((event) => event.generationId === generation.generationId) && Date.now() < deadline) await Bun.sleep(5);
  const event = ended.find((value) => value.generationId === generation.generationId);
  expect(event).toBeDefined();
  if (options.expectedError) expect(event?.error).toMatch(options.expectedError);
  else expect(event?.error).toBeUndefined();
  return { requests, preview: undefined, content: event?.content };
}

describe("MCP tools in primary generation", () => {
  for (const provider of ["google", "anthropic", "openai"] as const) {
    test(`advertises tools and returns their results through ${provider} without Council`, async () => {
      const { requests } = await run({ provider });
      expect(requests).toHaveLength(2);
      const [definition] = definitions(requests[0], provider);
      expect(definition.name).toMatch(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/);
      expect(definition.description).toContain("Find references");
      expect(definition.parameters ?? definition.input_schema).toEqual(schema);
      if (provider !== "google") expect(definition.strict).toBe(false);
      expect(callSpy.mock.calls).toEqual([[userId, serverId, "lookup", { query: "Query 0" }, expect.any(Number)]]);
      expect(JSON.stringify(requests[1])).toContain("MCP_RESULT");
    });
  }

  test("uses the bound Z.ai streaming switch and executes a tool with fragmented arguments", async () => {
    const { requests } = await run({ provider: "zai", streamToolCalls: true });

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ stream: true, tool_stream: true, reasoning_effort: "low" });
    expect(requests[0]._zai_tool_stream).toBeUndefined();
    expect(callSpy.mock.calls).toEqual([[userId, serverId, "lookup", { query: "Query 0" }, expect.any(Number)]]);
    expect(requests[1].messages.at(-1)).toEqual({ role: "tool", tool_call_id: "call_0_0", content: "MCP_RESULT" });
  });

  test.each(["zai", "anthropic", "openai", "google"] as const)("%s receives and uses the result from every allowed round", async (provider) => {
    for (let round = 1; round <= toolRoundLimit; round++) {
      callSpy.mockResolvedValueOnce(`MCP_RESULT_${round}`);
    }
    const { requests, content } = await run({ provider, toolRounds: toolRoundLimit });
    expect(callSpy).toHaveBeenCalledTimes(toolRoundLimit);
    expect(requests).toHaveLength(toolRoundLimit + 1);
    for (let round = 1; round <= toolRoundLimit; round++) {
      const request = JSON.stringify(requests[round]);
      expect(request.split("MCP_RESULT").length - 1).toBe(round);
      expect(request).toContain(`MCP_RESULT_${round}`);
    }
    expect(content).toBe("Done with MCP_RESULT.");
  });

  test("reports an extra tool request without executing another round", async () => {
    const { requests } = await run({ provider: "zai", toolRounds: toolRoundLimit + 1, expectedError: /inline tool round limit/i });
    expect(callSpy).toHaveBeenCalledTimes(toolRoundLimit);
    expect(requests).toHaveLength(toolRoundLimit + 1);
  });

  test("uses the account round limit and restores the server default when cleared", async () => {
    const accountLimit = toolRoundLimit === 1 ? 2 : 1;
    const verifyLimit = async (limit: number) => {
      const { requests } = await run({
        provider: "zai", toolRounds: limit + 1,
        expectedError: new RegExp(`inline tool round limit \\(${limit}\\)`),
      });
      expect(requests).toHaveLength(limit + 1);
      expect(callSpy).toHaveBeenCalledTimes(limit);
    };
    try {
      await settings.putSettingAsync(userId, INLINE_TOOL_ROUND_LIMIT_SETTING, accountLimit);
      await verifyLimit(accountLimit);

      fetchSpy?.mockRestore();
      callSpy.mockClear();
      await settings.putSettingAsync(userId, INLINE_TOOL_ROUND_LIMIT_SETTING, null);
      await verifyLimit(toolRoundLimit);
    } finally {
      await settings.deleteSettingAsync(userId, INLINE_TOOL_ROUND_LIMIT_SETTING);
    }
  });

  test("forwards an MCP result that contains only structured data", async () => {
    const connect = spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
    const list = spyOn(Client.prototype, "listTools").mockResolvedValue({ tools: [{ name: "lookup", inputSchema: schema }] });
    const call = spyOn(Client.prototype, "callTool").mockResolvedValue({
      content: [],
      structuredContent: { title: "Reference", id: 42 },
    });
    callSpy.mockRestore();
    try {
      const status = await manager.connect(userId, {
        id: serverId, name: "Reference server", transport_type: "stdio", url: "",
        command: "node", args: [], env: {}, has_headers: false, is_enabled: true,
        auto_connect: false, metadata: {}, last_connected_at: null, last_error: null,
        created_at: 0, updated_at: 0,
      });
      expect(status.connected).toBe(true);

      const { requests } = await run({ provider: "zai" });
      expect(call).toHaveBeenCalledTimes(1);
      expect(requests[1].messages.at(-1)).toEqual({
        role: "tool", tool_call_id: "call_0_0", content: '{"title":"Reference","id":42}',
      });
    } finally {
      await manager.disconnect(userId, serverId);
      call.mockRestore();
      list.mockRestore();
      connect.mockRestore();
      callSpy = spyOn(manager, "callTool").mockResolvedValue("MCP_RESULT");
    }
  });

  test("routes identically named tools to their own servers", async () => {
    discovered = [tool(), tool("lookup", otherServerId)];
    const { requests } = await run();
    expect(new Set(definitions(requests[0], "google").map((value) => value.name)).size).toBe(2);
    expect(callSpy.mock.calls.map((call) => call.slice(1, 3))).toEqual([[serverId, "lookup"], [otherServerId, "lookup"]]);
  });

  test("preserves distinct dotted, underscored, and long tool names", async () => {
    discovered = [tool("reference.lookup"), tool("reference_lookup"), tool(`lookup_${"x".repeat(100)}`)];
    const { requests } = await run();
    const aliases = definitions(requests[0], "google").map((value) => value.name);
    expect(new Set(aliases).size).toBe(3);
    for (const alias of aliases) expect(alias).toMatch(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/);
    expect(callSpy.mock.calls.map((call) => call[2])).toEqual(discovered.map((value) => value.name));
  });

  for (const options of [{ functionCalling: false }, { impersonate: true }, { owner: "other-user" }]) {
    test(`omits MCP tools and their prompt list for ${JSON.stringify(options)}`, async () => {
      const { requests } = await run({ ...options, macro: "{{mcpToolsActive}} {{mcpTools}}" });
      expect(requests).toHaveLength(1);
      expect(definitions(requests[0], "google")).toEqual([]);
      expect(JSON.stringify(requests[0])).not.toContain("Find references");
      expect(callSpy).not.toHaveBeenCalled();
    });
  }

  test("omits disconnected tools", async () => {
    discovered = [];
    const { requests } = await run({ macro: "{{mcpTools}}" });
    expect(definitions(requests[0], "google")).toEqual([]);
    expect(callSpy).not.toHaveBeenCalled();
  });

  test("supports no-preset temporary chats", async () => {
    const { requests } = await run({ noPreset: true });
    expect(definitions(requests[0], "google")).toHaveLength(1);
    expect(callSpy).toHaveBeenCalledTimes(1);
  });

  test("places MCP descriptions only in the requested preset block", async () => {
    const { requests } = await run({ macro: "{{if::{{mcpToolsActive}}}}{{mcpTools}}{{/if}}" });
    const alias = definitions(requests[0], "google")[0].name;
    const contents = requests[0].contents;
    expect(contents[0].parts[0].text).toBe("Find a reference.");
    expect(contents[1].role).toBe("user"); // Gemini carries system blocks after history as user content.
    expect(contents[1].parts[0].text).toContain(`BEGIN **Available MCP tools:**\n- **${alias}**:`);
    expect(contents[1].parts[0].text).toContain("Reference server");
    expect(contents[1].parts[0].text).toContain("Find references");
    expect(contents[1].parts[0].text).toEndWith(" END");
    expect(JSON.stringify(contents).match(/Available MCP tools/g)).toHaveLength(1);
  });

  test("keeps server descriptions literal during macro evaluation", async () => {
    discovered[0]!.description = "Literal {{user}} {{setvar::mcpInjected::yes}}";
    const { requests } = await run({ macro: "{{mcpTools}} {{getvar::mcpInjected}}" });
    const text = JSON.stringify(requests[0].contents);
    expect(text).toContain("Literal {{user}} {{setvar::mcpInjected::yes}}");
    expect(text).toContain(" END");
    expect(text).not.toContain("yes END");
  });

  test("renders the same tool descriptions in prompt previews", async () => {
    const { preview } = await run({ macro: "{{mcpTools}}", dryRun: true });
    expect(JSON.stringify(preview)).toContain("Available MCP tools");
    expect(JSON.stringify(preview)).toContain("Find references");
    expect(callSpy).not.toHaveBeenCalled();
  });

  test("follows a chat-bound preset that enables function calling", async () => {
    const { requests } = await run({ functionCalling: false, boundFunctionCalling: true, macro: "{{mcpTools}}" });
    expect(definitions(requests[0], "google")).toHaveLength(1);
    expect(JSON.stringify(requests[0].contents)).toContain("Available MCP tools");
    expect(callSpy).toHaveBeenCalledTimes(1);
  });

  test("follows a chat-bound preset that disables function calling", async () => {
    const { requests } = await run({ boundFunctionCalling: false, macro: "{{mcpTools}}" });
    expect(definitions(requests[0], "google")).toEqual([]);
    expect(JSON.stringify(requests[0].contents)).not.toContain("Available MCP tools");
    expect(callSpy).not.toHaveBeenCalled();
  });

  test("respects an explicitly forced preset over the chat binding", async () => {
    const { requests } = await run({ boundFunctionCalling: false, forcePreset: true, macro: "{{mcpTools}}" });
    expect(definitions(requests[0], "google")).toHaveLength(1);
    expect(JSON.stringify(requests[0].contents)).toContain("Available MCP tools");
    expect(callSpy).toHaveBeenCalledTimes(1);
  });

  test("advertises and dispatches Council MCP aliases with digit-leading member IDs", async () => {
    putCouncilSettings(userId, {
      councilMode: true,
      members: [{ id: "23d97e36-member", itemId: "missing-item", itemName: "Mira", packId: "missing-pack", packName: "Test",
        role: "", chance: 100, tools: [`mcp:${serverId.slice(0, 8)}:lookup`] }],
      toolsSettings: { mode: "inline" } as never,
    });
    const { requests } = await run({ councilOnly: true });
    const available = definitions(requests[0], "google");
    expect(available).toHaveLength(2);
    for (const value of available) expect(value.name).toMatch(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/);
    expect(callSpy.mock.calls).toEqual([[userId, serverId, "lookup", { query: "Query 0" }, expect.any(Number)]]);
  });
});
