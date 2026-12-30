import { describe, expect, test } from "bun:test";
import type { WorldBookEntry, WorldInfoScanOptions } from "../types/world-book";
import { activateWorldInfo } from '../services/world-info-activation.service';
import { buildWorldInfoCaptureMap } from './world-info-capture';
import {
  WorldInfoInterceptorChain,
  worldInfoInterceptorChain,
  type WorldInfoInterceptor,
} from "./world-info-interceptor";

function makeEntry(id: string): WorldBookEntry {
  return {
    folder: "", tags: [],
    id,
    world_book_id: "book",
    uid: id,
    outlet_name: null,
    wi_marker: null,
    wi_marker_side: null,
    key: [id],
    keysecondary: [],
    content: `content-${id}`,
    comment: id,
    position: 0,
    depth: 4,
    role: null,
    order_value: 100,
    selective: false,
    constant: false,
    disabled: false,
    group_name: "",
    group_override: false,
    group_weight: 100,
    probability: 100,
    scan_depth: null,
    exclude_greeting: false,
    case_sensitive: false,
    match_whole_words: false,
    automation_id: null,
    use_regex: false,
    prevent_recursion: true,
    exclude_recursion: false,
    delay_until_recursion: false,
    priority: 10,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    selective_logic: 0,
    use_probability: true,
    vectorized: false,
    vector_index_status: "not_enabled",
    vector_indexed_at: null,
    vector_index_error: null,
    revision: 1,
    extensions: {},
    created_at: 0,
    updated_at: 0,
  };
}

const context = {
  chatId: "chat",
  characterId: "character",
  messages: [],
  chatTurn: 1,
  chatMetadata: {},
  activationSettings: {
    globalScanDepth: null,
    maxRecursionPasses: 3,
  },
};

describe("prompt-local scan options", () => {
  async function project(row: WorldBookEntry, scan: WorldInfoScanOptions) {
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "reader", priority: 10, handler: async () => ({
      mutated: [{ id: row.id, scan }],
    }) });
    return (await chain.run([row], context)).entries[0]!;
  }

  const matches = (row: WorldBookEntry, ...contents: string[]) => {
    const messages = contents.map((content, index) => ({
      id: String(index), content, index_in_chat: index, extra: { greeting: index === 0 },
      chat_id: "chat", name: "User", is_user: index !== 0, send_date: 0, swipe_id: 0, swipes: [content],
      swipe_dates: [0], parent_message_id: null, branch_id: null, created_at: 0,
    }));
    return activateWorldInfo({ entries: [row], messages, chatTurn: 1, wiState: {} }).activatedEntries.length > 0;
  };

  test("only the owner can limit its source rows and zero is distinct from an omitted budget", async () => {
    const chain = new WorldInfoInterceptorChain();
    let cap = 0;
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 5, handler: async () => ({
      activationOverrides: { sourceTokenBudget: cap },
    }) });
    const run = (owner?: string) => chain.run([makeEntry("one")], context, null, undefined, owner);
    expect((await run()).activationOverrides).toEqual({});
    expect((await run("owner")).activationOverrides).toEqual({ sourceTokenBudget: 0 });
    cap = -1;
    await expect(run("owner")).rejects.toThrow(/sourceTokenBudget/);
  });

  test("notifies only the committing owner for real matches using prompt-local IDs", async () => {
    const chain = new WorldInfoInterceptorChain();
    const row = makeEntry("dragon");
    const extra = makeEntry("local");
    const receipts: Array<readonly string[]> = [];
    chain.register({ extensionId: "id", extensionIdentifier: "owner", priority: 1, handler: async ctx => {
      if (ctx.matchedTags) {
        receipts.push(ctx.matchedTags);
        expect(ctx.chatId).toBe("chat");
        expect(ctx.entries).toEqual([]);
        expect(ctx.messages).toEqual([]);
        return;
      }
      return { additionalEntries: [extra], notifyOnMatch: [
        { id: row.id, tag: "saved" }, { id: extra.id, tag: "added" }, { id: "other", tag: "unknown" },
      ] };
    } });
    const prompt = { ...context, purpose: "prompt" as const };
    const run = () => chain.run([row], prompt, null, undefined, "owner");
    expect((await chain.run([row], prompt)).notifyMatches).toBeUndefined();
    for (const view of [{ ...prompt, dryRun: true }, { ...prompt, purpose: "query" as const }]) {
      expect((await chain.run([row], view, null, undefined, "owner")).notifyMatches).toBeUndefined();
    }
    const first = await run();
    const second = await run();
    expect(first.notifyMatches).toBeFunction();
    await second.notifyMatches!(new Set([row.id, "other"]));
    await first.notifyMatches!(new Set([first.additionalEntries![0]!.id]));
    await (await run()).notifyMatches!(new Set());
    expect(receipts).toEqual([["saved"], ["added"]]);
  });

  test("propagates errors from an owner match callback", async () => {
    const chain = new WorldInfoInterceptorChain();
    const entry = makeEntry("one");
    chain.register({ extensionId: "id", extensionIdentifier: "owner", priority: 1, handler: async ctx => {
      if (ctx.matchedTags) throw new Error("Could not persist match");
      return { notifyOnMatch: [{ id: entry.id, tag: "remember" }] };
    } });
    const result = await chain.run([entry], { ...context, purpose: "prompt" }, null, undefined, "owner");
    expect(result.notifyMatches).toBeFunction();
    await expect(result.notifyMatches!(new Set(["one"]))).rejects.toThrow(/Could not persist match/);
  });

  test("owner recursion restrictions and forced probability are local to the intercepted row", async () => {
    const source = { ...makeEntry("src"), constant: true, prevent_recursion: false, probability: 20, use_probability: true };
    const forced = { ...makeEntry("forced"), probability: 20, use_probability: true };
    const target = { ...makeEntry("target"), key: [source.content] };
    const rows = [source, forced, target];
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 10, handler: async () => ({
      forced: [forced.id],
      mutated: rows.map(({ id }, sourceOrder) => ({
        id, scan: { sourceOrder, ...(id === source.id ? { preventRecursion: true as const } : {}) },
      })),
    }) });
    const run = async (owner?: string) => (await chain.run(rows, context, null, undefined, owner)).entries;
    const native = await run();
    expect(native[0]!.prevent_recursion).toBe(false);
    expect(native[1]!.use_probability).toBe(true);
    const owned = await run("owner");
    expect(owned[0]).toMatchObject({ prevent_recursion: true, use_probability: true });
    expect(owned[1]).toMatchObject({ constant: true, use_probability: false });
    expect(source.prevent_recursion).toBe(false);
    expect(forced.use_probability).toBe(true);
  });

  test("owner scans can restore chat-only matches and budget priority without editing the book", async () => {
    const source = { ...makeEntry("source"), constant: true, prevent_recursion: false, content: "trigger" };
    const target = makeEntry("trigger");
    const rows = [source, target];
    const scan = { sourceOrder: 1, excludeRecursion: true as const, priority: 0 };
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "id", extensionIdentifier: "owner", priority: 1, handler: async () => ({
      mutated: [{ id: source.id, scan: { sourceOrder: 0 } }, { id: target.id, scan }],
    }) });
    const run = async (owner?: string) => (await chain.run(rows, context, null, undefined, owner)).entries;
    expect((await run())[1]).toMatchObject({ exclude_recursion: false, priority: 10 });
    const owned = await run("owner");
    expect(owned[1]).toMatchObject({ exclude_recursion: true, priority: 0 });
    expect(matches(owned[1]!, "trigger")).toBe(true);
    expect(activateWorldInfo({ entries: owned, messages: [], chatTurn: 1, wiState: {} })
      .activatedEntries.map(e => e.id)).toEqual([source.id]);
    expect(target).toMatchObject({ exclude_recursion: false, priority: 10 });
    scan.priority = -1000;
    expect((await run("owner"))[1]!.priority).toBe(-1000);
    scan.priority = 1.5;
    await expect(run("owner")).rejects.toThrow(/priority/);
    scan.priority = 10;
    Object.assign(scan, { excludeRecursion: "true" });
    await expect(run("owner")).rejects.toThrow(/excludeRecursion/);
  });

  test("only the owner can request a source sequence for resolved entries", async () => {
    const row = makeEntry("one");
    const scan = { sourceOrder: 3 };
    expect((await project(row, scan)).runtimeScan?.sourceOrder).toBeUndefined();
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 10, handler: async () => ({
      mutated: [{ id: row.id, scan }],
    }) });
    const run = () => chain.run([row], context, null, undefined, "owner");
    expect((await run()).entries[0]!.runtimeScan?.sourceOrder).toBe(3);
    expect(row.runtimeScan).toBeUndefined();
    scan.sourceOrder = -1;
    await expect(run()).rejects.toThrow(/sourceOrder/);
  });

  test("only the owner can enable archived regex keys on a literal entry for this request", async () => {
    const row = { ...makeEntry("one"), key: ["/drag[o]n/i"] };
    const scan = { sourceOrder: 0, primaryKeys: row.key, regexLiterals: true };
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 10, handler: async () => ({
      mutated: [{ id: row.id, scan }],
    }) });
    const run = async (owner?: string) => (await chain.run([row], context, null, undefined, owner)).entries[0]!;
    expect(matches(await run("owner"), "DRAGON")).toBe(true);
    expect(matches(await run(), "dragon")).toBe(false);
    expect(row.use_regex).toBe(false);
  });

  test("an empty set of required groups replaces a saved condition when it becomes an exclusion", async () => {
    const row = { ...makeEntry("dragon"), keysecondary: ["castle"], selective: true };
    const current = await project(row, { secondaryGroups: [], excludedGroups: [{ keys: ["castle"] }] });
    expect(current.selective).toBe(false);
    expect(matches(current, "dragon")).toBe(true);
    expect(matches(current, "dragon castle")).toBe(false);
    expect(row.selective).toBe(true);
  });

  test("only the owner may project an ordered list of probability checks", async () => {
    const row = { ...makeEntry("one"), use_probability: false };
    const scan = { sourceOrder: 0, probabilities: [20, 100] };
    expect((await project(row, scan)).runtimeScan?.probabilities).toBeUndefined();
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 10, handler: async () => ({
      mutated: [{ id: row.id, scan }],
    }) });
    const run = () => chain.run([row], context, null, undefined, "owner");
    const current = (await run()).entries[0]!;
    scan.probabilities[0] = NaN;
    expect(current.runtimeScan?.probabilities).toEqual([20, 100]);
    expect(current.use_probability).toBe(true);
    expect(row.use_probability).toBe(false);
    await expect(run()).rejects.toThrow(/probabilities/);
    scan.probabilities = [];
    await expect(run()).rejects.toThrow(/probabilities/);
  });

  test("requires at least one hit per secondary group across messages and keeps the base view intact", async () => {
    const base = makeEntry("dragon");
    const row = await project(base, { secondaryGroups: [["castle", "forest"], ["moon"]] });
    expect(matches(row, "dragon forest")).toBe(false);
    expect(matches(row, "dragon forest", "moon")).toBe(true);
    expect(matches(row, "dragon moon")).toBe(false);
    expect(matches(row, "moon forest")).toBe(false);
    expect(matches(base, "dragon forest")).toBe(true);
    expect(base.keysecondary).toEqual([]);
    await expect(project(base, { secondaryGroups: [[]] })).rejects.toThrow(/secondaryGroups/);
  });

  test("separates collapsed primary and secondary keys for one activation without modifying the stored row", async () => {
    const base = { ...makeEntry("dragon"), key: ["dragon", "castle"] };
    const keys = ["dragon"];
    const row = await project(base, { primaryKeys: keys, secondaryGroups: [["castle"]] });
    keys[0] = "castle";
    expect(row.key).toEqual(["dragon"]);
    expect(matches(row, "castle")).toBe(false);
    expect(matches(row, "dragon")).toBe(false);
    expect(matches(row, "castle dragon")).toBe(true);
    expect(matches(base, "castle")).toBe(true);
    expect(base.key).toEqual(["dragon", "castle"]);
    expect(matches(await project(base, { primaryKeys: [] }), "castle dragon")).toBe(false);
    await expect(project(base, { primaryKeys: [""] })).rejects.toThrow(/primaryKeys/);
  });

  test("Risu literal matching removes comments and spaces but only splits whole words at spaces", async () => {
    const native = makeEntry("dragon");
    const partial = await project(native, { literalMode: "risu" });
    const whole = await project({ ...native, match_whole_words: true }, { literalMode: "risu" });
    expect(matches(partial, "DR A GON")).toBe(true);
    expect(matches(partial, "DRA\nGON")).toBe(false);
    expect(matches(partial, "{{//dragon}} {{COMMENT:dragon}}")).toBe(false);
    expect(matches(whole, "one dragon, two")).toBe(false);
    expect(matches(whole, "some\ndragon")).toBe(false);
    expect(matches(whole, "one DRAGON two")).toBe(true);
    expect(matches({ ...native, match_whole_words: true }, "dragon,")).toBe(true);
    expect(matches(native, "DRA GON")).toBe(false);
    const city = await project({ ...native, key: ["New York"] }, {
      literalMode: "risu", secondaryGroups: [["River Side"], ["Park"]],
    });
    expect(matches(city, "NewYork", "riverside", "pa rk")).toBe(true);
    expect(matches(city, "NewYork", "riverside", "{{//park}}")).toBe(false);
    await expect(project(native, { literalMode: "other" } as unknown as WorldInfoScanOptions)).rejects.toThrow(/literalMode/);
  });

  test("uses the same word and comment rules for required and excluded keys only in the requested view", async () => {
    const base = makeEntry("dragon");
    const keys = ["moon"];
    const scan = { literalMode: "risu" as const, matchWholeWords: true, excludedGroups: [{ keys }] };
    const row = await project(base, scan);
    keys[0] = "sun";
    expect(matches(row, "dragons")).toBe(false);
    expect(matches(row, "dragon moon")).toBe(false);
    expect(matches(row, "dragon moonlight")).toBe(true);
    expect(matches(row, "dragon {{//moon}}")).toBe(true);
    expect(matches(row, "dragon sun")).toBe(true);
    expect(matches(await project(row, { ...scan, matchWholeWords: false }), "dragons su n")).toBe(false);
    expect(matches(base, "dragons moon")).toBe(true);
    expect(base.match_whole_words).toBe(false);
    await expect(project(base, { excludedGroups: [{ keys: [""] }] })).rejects.toThrow(/excludedGroups/);
    await expect(project(base, { excludedGroups: [{ keys, all: 1 } as any] })).rejects.toThrow(/excludedGroups/);
    await expect(project(base, { matchWholeWords: 1 as any })).rejects.toThrow(/matchWholeWords/);
  });

  test("evaluates regex exclusions independently and keeps invalid alternatives local to one group", async () => {
    const base = { ...makeEntry("rule"), key: ["/dragon/i"], use_regex: true };
    const row = await project(base, { regexLiterals: true, excludedGroups: [
      { keys: ["/light/", "/[/"] }, { keys: ["/sun/", "/moon/gi"], all: true },
    ] });
    expect(matches(row, "dragon MOON")).toBe(false);
    expect(matches(row, "dragon", "moon")).toBe(false);
    expect(matches(row, "dragon SUN light")).toBe(true);
    expect(matches(row, "DRAGON sun")).toBe(false);
  });

  test("requires every literal in every selected chunk for an all-key exclusion", async () => {
    const row = await project(makeEntry("dragon"), { literalMode: "risu", excludeGreeting: true,
      excludedGroups: [{ keys: ["moon", "sun"], all: true }, { keys: ["castle"] }],
    });
    expect(matches(row, "castle", "dragon moon sun", "sun moon")).toBe(false);
    expect(matches(row, "hello", "dragon moon", "sun")).toBe(true);
    expect(matches(row, "hello", "dragon moon sun", "sun")).toBe(true);
    expect(matches(row, "hello", "dragon", "moon sun")).toBe(true);
    expect(matches(row, "hello", "dragon", "cas tle")).toBe(false);
    expect(matches(row, "hello", "dragon moon sun", "")).toBe(true);
  });

  test("Risu recursive literal hits keep their original offsets", async () => {
    const seed = { ...makeEntry("seed"), constant: true, prevent_recursion: false, content: "a {{//noise}} New York." };
    const target = await project(makeEntry("newyork"), { literalMode: "risu" });
    const result = activateWorldInfo({ entries: [seed, target], messages: [], chatTurn: 1, wiState: {} });
    expect(result.activatedEntries.map(row => row.id)).toContain(target.id);
    const start = seed.content.indexOf("New York");
    expect(result.activationProvenanceById.get(target.id)).toMatchObject({
      exactMatch: { source: { kind: "recursive_entry", start, end: start + "New York".length } },
    });
  });

  test("ignores disabled secondary regex literals even when reusing a scan cache", async () => {
    const base = { ...makeEntry("stale"), key: ["/dragon/i"], keysecondary: ["old"], use_regex: true };
    const optional = await project({ ...base, selective: false }, { regexLiterals: true });
    const required = await project({ ...base, selective: true }, { regexLiterals: true });
    expect(matches(optional, "DRAGON")).toBe(true);
    expect(matches(required, "DRAGON")).toBe(false);
    expect(matches(optional, "DRAGON")).toBe(true);
  });

  test("literal regex flags are scoped to the requesting view and invalid literals never match", async () => {
    const base = { ...makeEntry("pat"), key: ["/drag[o]n/i"], use_regex: true };
    const row = await project(base, { regexLiterals: true });
    expect(matches(row, "DRAGON")).toBe(true);
    expect(matches(base, "DRAGON")).toBe(false);
    expect(matches(await project({ ...base, key: ["/dragon/"] }, { regexLiterals: true }), "DRAGON")).toBe(false);
    expect(matches(await project({ ...base, key: ["dragon"] }, { regexLiterals: true }), "dragon")).toBe(false);
    expect(matches(await project({ ...base, key: ["/dragon/", "/[/"] }, { regexLiterals: true }), "dragon")).toBe(false);
    expect(matches({ ...base, key: ["dragon"] }, "DRAGON")).toBe(true);
  });

  test("slice offsets count from the greeting-filtered message list, including negative offsets", async () => {
    const base = makeEntry("dragon");
    const last = await project(base, { excludeGreeting: true, messageStart: -1 });
    expect(matches(last, "dragon", "dragon", "none")).toBe(false);
    expect(matches(last, "none", "none", "dragon")).toBe(true);
    const fromStart = await project(base, { excludeGreeting: true, messageStart: 0 });
    expect(matches(fromStart, "dragon", "none", "none")).toBe(false);
    expect(matches(fromStart, "none", "dragon", "none")).toBe(true);
    expect(matches(base, "dragon", "none", "none")).toBe(true);
  });
});

describe('prompt-local world info candidates', () => {
  test('same-result decorations and captures resolve local IDs without changing raw capture contents', async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: 'extension', priority: 100, handler: async () => ({
      additionalEntries: [{ ...makeEntry('local'), constant: true }],
      mutated: [{ id: 'local', content: 'decorated', selectionContent: 'selected', outputOrder: 'insertion' }],
      captured: ['local'],
    }) });
    const result = await chain.run([], context);
    const id = result.entries[0]!.id;
    expect(result.entries[0]!.content).toBe('decorated');
    expect(result.selectionContentByEntryId.get(id)).toBe('selected');
    expect(result.insertionOrderByEntryId.get(id)).toBe('extension');
    const raw = activateWorldInfo({ entries: [...(result.additionalEntries ?? [])], messages: [], chatTurn: 1, wiState: {} });
    expect(raw.activatedEntries[0]!.content).toBe('content-local');
    const captures = buildWorldInfoCaptureMap(result.captureRequests, raw.activatedEntries.map(entry => ({
      id: entry.id, comment: entry.comment, keys: entry.key, source: 'keyword' as const,
    })));
    expect(captures.extension.map(entry => entry.id)).toEqual([id]);
  });
  test('scopes candidates by extension and chat and applies later interceptors before activation', async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: 'first', userId: 'owner', priority: 0, handler: async () => ({
      additionalEntries: [{ ...makeEntry('local'), constant: true }],
    }) });
    chain.register({ extensionId: 'second', userId: 'owner', priority: 1, handler: async ctx => {
      expect(ctx.entries[0]?.book_source).toBe('chat');
      return { mutated: [{ id: ctx.entries[0]!.id, content: 'resolved content' }] };
    } });
    const result = await chain.run([], context, 'owner');
    const activated = activateWorldInfo({ entries: result.entries, messages: [], chatTurn: 1, wiState: {} });
    expect(activated.activatedEntries.map(entry => entry.content)).toEqual(['resolved content']);
    expect(result.entries[0]!.id).toBe(JSON.stringify(['spindle', 'first', 'chat', 'local']));
    const otherChat = await chain.run([], { ...context, chatId: 'other' }, 'owner');
    expect(otherChat.entries[0]!.id).not.toBe(result.entries[0]!.id);
    expect((await chain.run([], context, 'unrelated')).entries).toEqual([]);
  });

  test('native activation excludes unmatched and disabled local candidates', async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: 'extension', priority: 0, handler: async () => ({ additionalEntries: [
      makeEntry('unmatched'), { ...makeEntry('disabled'), constant: true, disabled: true },
    ] }) });
    const result = await chain.run([], context);
    expect(activateWorldInfo({ entries: result.entries, messages: [], chatTurn: 1, wiState: {} }).activatedEntries).toEqual([]);
  });

  test('invalid candidate batches fail without mutating stored entries', async () => {
    const chain = new WorldInfoInterceptorChain();
    const original = [makeEntry('stored')];
    const before = structuredClone(original);
    chain.register({ extensionId: 'extension', priority: 0, handler: async () => ({ additionalEntries: [makeEntry('same'), makeEntry('same')] }) });
    await expect(chain.run(original, context)).rejects.toThrow('duplicate id');
    expect(original).toEqual(before);
  });
});

describe("world info output ordering", () => {
  test("keeps ordering prompt-local and attributes it to the registering extension", async () => {
    const chain = new WorldInfoInterceptorChain();
    const entries = [makeEntry("a"), makeEntry("b")];
    chain.register({ extensionId: "first", priority: 0, handler: async () => ({
      mutated: [{ id: "a", outputOrder: "insertion" }, { id: "missing", outputOrder: "insertion" }],
    }) });
    chain.register({ extensionId: "second", priority: 1, handler: async (ctx) => {
      expect(ctx.entries[0]?.outputOrder).toBe("insertion");
      return { mutated: [{ id: "b", outputOrder: "insertion" }] };
    } });
    const result = await chain.run(entries, context);
    expect([...result.insertionOrderByEntryId]).toEqual([["a", "first"], ["b", "second"]]);
    expect(result.entries).toEqual(entries);
    expect(result.entries[0]).toBe(entries[0]);
    expect(entries[0]).not.toHaveProperty("outputOrder");
  });

  test("last valid request wins; selection resets; invalid and foreign-user requests do not apply", async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({ extensionId: "first", priority: 0, handler: async () => ({
      mutated: ["a", "b", "c"].map(id => ({ id, outputOrder: "insertion" as const })),
    }) });
    chain.register({ extensionId: "second", priority: 1, handler: async () => ({ mutated: [
      { id: "a", outputOrder: "selection" },
      { id: "b", outputOrder: "insertion" },
      { id: "c", outputOrder: "unknown" as never },
    ] }) });
    chain.register({ extensionId: "foreign", userId: "other", priority: 2, handler: async () => ({
      mutated: [{ id: "c", outputOrder: "selection" }],
    }) });
    const result = await chain.run([makeEntry("a"), makeEntry("b"), makeEntry("c")], context, "user");
    expect([...result.insertionOrderByEntryId]).toEqual([["b", "second"], ["c", "first"]]);
    expect((await chain.run([], context, "user")).insertionOrderByEntryId.size).toBe(0);
    expect((await new WorldInfoInterceptorChain().run([], context)).insertionOrderByEntryId.size).toBe(0);
  });
});

describe("WorldInfoInterceptorChain activation capture", () => {
  test("collects raw capture requests per extension without changing vote behavior", async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({
      extensionId: "one",
      priority: 0,
      handler: async () => ({
        captured: ["a", "missing"],
        disabled: ["a"],
      }),
    });
    chain.register({
      extensionId: "two",
      priority: 1,
      handler: async () => ({
        captured: ["a", "b"],
      }),
    });

    const result = await chain.run(
      [makeEntry("a"), makeEntry("b")],
      context,
    );

    expect(result.entries.map(({ id, disabled }) => ({ id, disabled }))).toEqual([
      { id: "a", disabled: true },
      { id: "b", disabled: false },
    ]);
    expect([...result.captureRequests.get("one")!]).toEqual(["a"]);
    expect([...result.captureRequests.get("two")!]).toEqual(["a", "b"]);
  });

  test("retains an explicit empty request", async () => {
    const chain = new WorldInfoInterceptorChain();
    chain.register({
      extensionId: "empty",
      priority: 0,
      handler: async () => ({ captured: [] }),
    });

    const result = await chain.run([makeEntry("a")], context);

    expect(result.captureRequests.has("empty")).toBe(true);
    expect([...result.captureRequests.get("empty")!]).toEqual([]);
    expect(result.entries[0].disabled).toBe(false);
  });
});

describe("world info interceptor activation settings", () => {
  test("passes the normalized global scan depth to each handler", async () => {
    const seen: Array<number | null> = [];
    const interceptor: WorldInfoInterceptor = {
      extensionId: "world-info-settings-test",
      priority: 0,
      handler: async (ctx) => {
        seen.push(ctx.activationSettings.globalScanDepth);
      },
    };
    const unregister = worldInfoInterceptorChain.register(interceptor);

    try {
      await worldInfoInterceptorChain.run(
        [],
        {
          chatId: "chat-1",
          characterId: "character-1",
          messages: [],
          chatTurn: 0,
          chatMetadata: {},
          activationSettings: {
            globalScanDepth: null,
            maxRecursionPasses: 3,
          },
        },
      );
      await worldInfoInterceptorChain.run(
        [],
        {
          chatId: "chat-1",
          characterId: "character-1",
          messages: [],
          chatTurn: 0,
          chatMetadata: {},
          activationSettings: {
            globalScanDepth: 7,
            maxRecursionPasses: 3,
          },
        },
      );
    } finally {
      unregister();
    }

    expect(seen).toEqual([null, 7]);
  });
});

describe("world info interceptor runtime placement", () => {
  test("chains validated prompt-local placement without changing stored rows", async () => {
    const chain = new WorldInfoInterceptorChain();
    let placementSeenBySecondHandler: unknown;
    chain.register({
      extensionId: "first",
      priority: 0,
      handler: async () => ({
        mutated: [{
          id: "a",
          placement: {
            type: "chat_depth",
            role: "assistant",
            depth: 3,
            direction: "from_start",
            owned: true,
          },
        }],
      }),
    });
    chain.register({
      extensionId: "second",
      priority: 1,
      handler: async (ctx) => {
        placementSeenBySecondHandler = ctx.entries[0]?.placement;
        return {
          mutated: [{
            id: "b",
            placement: {
              type: "chat_depth",
              role: "system",
              depth: -1,
              direction: "from_end",
            },
          }],
        };
      },
    });

    const result = await chain.run(
      [makeEntry("a"), makeEntry("b")],
      context,
    );

    expect(placementSeenBySecondHandler).toEqual({
      type: "chat_depth",
      role: "assistant",
      depth: 3,
      direction: "from_start",
    });
    expect([...result.placementByEntryId]).toEqual([[
      "a",
      {
        type: "chat_depth",
        role: "assistant",
        depth: 3,
        direction: "from_start",
      },
    ]]);
    expect(result.entries[0]?.position).toBe(0);
  });

  test("only the preset owner can attach string metadata to an activated outlet", async () => {
    const chain = new WorldInfoInterceptorChain();
    const ownerData = { target: "Entry" };
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 5, handler: async () => ({
      mutated: [{ id: "one", placement: { type: "outlet_only", ownerData } }],
    }) });
    const run = () => chain.run([makeEntry("one")], context, null, undefined, "owner");
    const result = await run();
    ownerData.target = "changed";
    expect(result.placementByEntryId.get("one")).toEqual({ type: "outlet_only", ownerData: { target: "Entry" } });
    Object.assign(ownerData, { target: 1 });
    await expect(run()).rejects.toThrow(/ownerData/);
  });

  test("the owner can also annotate a block or depth entry without losing the placement", async () => {
    const chain = new WorldInfoInterceptorChain();
    const ownerData = { target: "Rule" };
    const block = { type: "preset_block", marker: "description", side: "after" } as const;
    const depth = { type: "chat_depth", depth: 2, role: "user", direction: "from_end" } as const;
    const outlet = { type: "outlet_only", slotName: "private-slot", ownerData } as const;
    chain.register({ extensionId: "owner", extensionIdentifier: "owner", priority: 5, handler: async () => ({
      mutated: [
        { id: "a", placement: { ...block, ownerData } },
        { id: "b", placement: { ...depth, ownerData } },
        { id: "c", placement: outlet },
      ],
    }) });
    let observedPlacements: unknown[] = [];
    chain.register({ extensionId: "other", priority: 10, handler: async ctx => {
      observedPlacements = ctx.entries.map(e => e.placement);
    } });
    const run = (owner?: string) => chain.run([makeEntry("a"), makeEntry("b"), makeEntry("c")], context, null, undefined, owner);
    const result = await run("owner");
    expect(observedPlacements).toEqual([undefined, depth, { type: "outlet_only" }]);
    expect(result.placementByEntryId.get("c")).toEqual(outlet);
    ownerData.target = "changed";
    expect(result.placementByEntryId.get("a")).toEqual({ ...block, ownerData: { target: "Rule" } });
    expect(result.placementByEntryId.get("b")).toEqual({ ...depth, owned: true, ownerData: { target: "Rule" } });
    const native = await run();
    expect(native.placementByEntryId.has("a")).toBe(false);
    expect(native.placementByEntryId.get("b")).toEqual(depth);
    Object.assign(ownerData, { target: 1 });
    await expect(run("owner")).rejects.toThrow(/ownerData/);
  });

  test("exposes outlet_name on DTOs and supports outlet_only runtime placement", async () => {
    const chain = new WorldInfoInterceptorChain();
    let seenOutletName: string | null | undefined;
    let seenPlacement: unknown;

    chain.register({
      extensionId: "first",
      priority: 10,
      handler: async (ctx) => {
        seenOutletName = ctx.entries.find((e) => e.id === "a")?.outlet_name;
        return {
          additionalEntries: [{
            id: "local-outlet",
            world_book_id: "",
            comment: "local",
            disabled: false,
            constant: true,
            extensions: {},
            key: [],
            keysecondary: [],
            position: 8,
            depth: 0,
            role: null,
            priority: 100,
            outlet_name: "slot_a",
            probability: 100,
            use_probability: false,
            content: "local content",
            automation_id: null,
            selective: false,
            selective_logic: 0,
            group_name: "",
            group_override: false,
            group_weight: 100,
            match_whole_words: false,
            case_sensitive: false,
            use_regex: false,
            prevent_recursion: false,
            exclude_recursion: false,
            delay_until_recursion: false,
            exclude_greeting: false,
            scan_depth: null,
            order_value: 100,
            sticky: 0,
            cooldown: 0,
            delay: 0,
          }],
          mutated: [{ id: "a", placement: { type: "outlet_only", slotName: "unowned", ownerData: { target: "unowned" } } }],
        };
      },
    });

    chain.register({
      extensionId: "second",
      priority: 20,
      handler: async (ctx) => {
        seenPlacement = ctx.entries.find((e) => e.id === "a")?.placement;
      },
    });

    const entryA = { ...makeEntry("a"), outlet_name: "pt_lore" };
    const result = await chain.run([entryA], context);

    expect(seenOutletName).toBe("pt_lore");
    expect(seenPlacement).toEqual({ type: "outlet_only" });
    expect(result.placementByEntryId.get("a")).toEqual({ type: "outlet_only" });
    expect(result.additionalEntries?.[0]?.outlet_name).toBe("slot_a");
  });
});
