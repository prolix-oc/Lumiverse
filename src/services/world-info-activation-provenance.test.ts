import { describe, expect, spyOn, test } from "bun:test";

import type { Message } from "../types/message";
import type { WorldBookEntry } from "../types/world-book";
import { activateWorldInfo, createWorldInfoActivationScanCache, primeWorldInfoActivationScanCache, type WiState } from "./world-info-activation.service";
import { WorldInfoMatcher, makeScanState } from "./world-info-matcher.service";

function entry(partial: Partial<WorldBookEntry>): WorldBookEntry {
  return {
    folder: "", tags: [],
    id: "entry-1",
    world_book_id: "book-1",
    uid: "uid-1",
    outlet_name: null,
    wi_marker: null,
    wi_marker_side: null,
    key: [],
    keysecondary: [],
    content: "lore",
    comment: "",
    position: 0,
    depth: 0,
    role: null,
    order_value: 0,
    selective: false,
    constant: false,
    disabled: false,
    group_name: "",
    group_override: false,
    group_weight: 0,
    probability: 100,
    scan_depth: null,
    case_sensitive: false,
    match_whole_words: false,
    automation_id: null,
    use_regex: false,
    prevent_recursion: false,
    exclude_recursion: false,
    delay_until_recursion: false,
    priority: 0,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    selective_logic: 0,
    use_probability: false,
    vectorized: false,
    vector_index_status: "not_enabled",
    vector_indexed_at: null,
    vector_index_error: null,
    extensions: {},
    created_at: 0,
    updated_at: 0,
    ...partial,
    exclude_greeting: partial.exclude_greeting ?? false,
    revision: partial.revision ?? 1,
  };
}

function message(id: string, index: number, content: string): Message {
  return {
    id,
    chat_id: "chat-1",
    index_in_chat: index,
    is_user: true,
    name: "User",
    content,
    send_date: index,
    swipe_id: 0,
    swipes: [content],
    swipe_dates: [index],
    extra: {},
    parent_message_id: null,
    branch_id: null,
    created_at: index,
  };
}

describe("world-info admission provenance", () => {
  test("keeps native batch discovery distinct from source-ordered admission and isolates cached results", () => {
    const first = entry({ id: "a", uid: "a", key: ["dragon"], content: "phoenix" });
    const recursive = entry({ id: "b", uid: "b", key: ["phoenix"], content: "nest" });
    const last = entry({ id: "c", uid: "c", key: ["dragon"], content: "other" });
    const run = (order: string, maxRecursionPasses = 3, maxActivatedEntries = 0) => activateWorldInfo({
      entries: [last, recursive, first].map(row => order
        ? { ...row, runtimeScan: { sourceOrder: order.indexOf(row.id) } } : row),
      messages: [message("m", 1, "dragon")], chatTurn: 1, wiState: {}, settings: { maxRecursionPasses, maxActivatedEntries },
    });
    const baseline = run("");
    expect(baseline.activationOrderById).toBeUndefined();
    const forward = run("abc");
    expect(baseline.activatedEntries.map(e => e.id)).toEqual(["c", "a", "b"]);
    expect(forward.activatedEntries.map(e => e.id)).toEqual(["a", "b", "c"]);
    expect(baseline.activationProvenanceById.get("b")).toMatchObject({ origin: "keyword", activationPass: 1 });
    const samePass = new Map(baseline.activationProvenanceById);
    const match = samePass.get("b");
    if (match?.origin !== "keyword") throw new Error("Missing recursive match");
    samePass.set("b", { ...match, activationPass: 0 });
    expect(forward.activationProvenanceById).toEqual(samePass);
    expect([...forward.activationOrderById!.keys()]).toEqual(["a", "b", "c"]);
    forward.activationOrderById!.clear();
    expect([...run("abc").activationOrderById!.keys()]).toEqual(["a", "b", "c"]);
    expect([...run("bac").activationOrderById!.keys()]).toEqual(["a", "c", "b"]);
    expect([...run("bac", 0).activationOrderById!.keys()]).toEqual(["a", "c"]);
    const capped = run("abc", 3, 1);
    expect(run("", 3, 1).activatedEntries.map(e => e.id)).toEqual(["c"]);
    expect(capped.activatedEntries.map(e => e.id)).toEqual(["a"]);
    expect([...capped.activationOrderById!.keys()]).toEqual(["a"]);
  });

  test("forward chains see each source-ordered match immediately with or without an unrelated exclusion", () => {
    const ids = ["dragon", "phoenix", "castle", "bridge", "island"];
    const rows = ids.map((id, sourceOrder) => entry({
      id, uid: id, key: [id], content: ids[sourceOrder + 1] ?? "storm", runtimeScan: { sourceOrder },
    }));
    const unused = entry({ id: "unused", uid: "unused", key: ["missing"],
      runtimeScan: { sourceOrder: 5, excludedGroups: [{ keys: ["other"] }] } });
    const run = (entries: WorldBookEntry[], maxRecursionPasses = 3) => activateWorldInfo({
      entries, messages: [message("m", 1, "dragon")], chatTurn: 1, wiState: {}, settings: { maxRecursionPasses },
    });
    for (const entries of [rows, [...rows, unused]]) {
      expect([...run(entries).activationOrderById!.keys()]).toEqual(ids);
      expect([...run(entries, 0).activationOrderById!.keys()]).toEqual(["dragon"]);
      expect([...run(entries, 1).activationOrderById!.keys()]).toEqual(ids);
    }
    const native = rows.map(row => entry({ id: row.id, uid: row.uid, key: row.key, content: row.content }));
    expect(run(native).activatedEntries.map(e => e.id)).toEqual(ids.slice(0, 4));
    expect(run(native, 0).activatedEntries.map(e => e.id)).toEqual(["dragon"]);
    const reverse = rows.map((row, index) => ({ ...row, runtimeScan: { sourceOrder: ids.length - index } }));
    expect([...run(reverse, 1).activationOrderById!.keys()]).toEqual(ids.slice(0, 2));
  });

  test("earlier owned results can exclude later matches without retroactively removing an activated row", () => {
    const run = (order: string, constant: boolean, excludeRecursion = false, maxRecursionPasses = 3) => {
      const seed = entry({ id: "a", uid: "a", constant, key: ["dragon"], content: "moon" });
      const target = entry({ id: "b", uid: "b", key: ["dragon"], content: "phoenix", exclude_recursion: excludeRecursion });
      const follow = entry({ id: "c", uid: "c", key: ["phoenix"] });
      const rows = [follow, target, seed].map(row => ({ ...row, runtimeScan: {
        sourceOrder: order.indexOf(row.id), literalMode: "risu" as const,
        ...(row === target ? { excludedGroups: [{ keys: ["moon"] }] } : {}),
      } }));
      return activateWorldInfo({ entries: rows, messages: [message("m", 1, "dragon")], chatTurn: 1,
        wiState: {}, settings: { maxRecursionPasses } });
    };
    for (const constant of [true, false]) {
      expect(run("abc", constant).activatedEntries.map(e => e.id)).toEqual(["a"]);
      expect([...run("bac", constant).activationOrderById!.keys()]).toEqual(["b", "a", "c"]);
      expect([...run("abc", constant, true).activationOrderById!.keys()]).toEqual(["a", "b", "c"]);
      expect([...run("abc", constant, false, 0).activationOrderById!.keys()]).toEqual(["a", "b"]);
    }
  });

  test("keeps exclusions local to each cached view and preserves native recursion in a mixed book", () => {
    const owned = entry({ id: "owned", uid: "owned", key: ["dragon"], runtimeScan: {
      sourceOrder: 1, literalMode: "risu", excludedGroups: [{ keys: ["moon"] }],
    } });
    const native = entry({ id: "native", uid: "native", key: ["moon"] });
    const seed = entry({ id: "seed", uid: "seed", constant: true, content: "moon", runtimeScan: { sourceOrder: 0 } });
    const scanCache = createWorldInfoActivationScanCache();
    const messages = [message("m", 1, "dragon")];
    const run = (entries: WorldBookEntry[]) =>
      activateWorldInfo({ entries, messages, scanCache, chatTurn: 1, wiState: {} });
    primeWorldInfoActivationScanCache(scanCache, [[owned, native, seed], [owned]]);
    const mixed = run([owned, native, seed]);
    expect(mixed.activationProvenanceById.has("owned")).toBe(false);
    expect(mixed.activationProvenanceById.get("native")).toMatchObject({ origin: "keyword", activationPass: 1 });
    expect(run([owned]).activationProvenanceById.get("owned")).toMatchObject({
      matchedPrimaryKeys: ["dragon"], matchedSecondaryKeys: [], exactMatch: { configuredPattern: "dragon" },
    });
    expect(run([owned, seed]).activationProvenanceById.has("owned")).toBe(false);
  });

  test("source-ordered rows compete by priority and discovery while native constants remain protected", () => {
    const owned = (id: string, sourceOrder: number, constant: boolean, content: string, order: number, priority = 1) =>
      entry({ id, uid: id, constant, key: ["dragon"], content, priority, order_value: order, runtimeScan: { sourceOrder } });
    const big = owned("big", 0, true, "too large", 0, 100);
    const first = owned("first", 1, false, "ABCD", 50);
    const other = owned("other", 2, true, "EFGH", 2);
    const native = entry({ id: "native", uid: "native", constant: true, content: "1" });
    const run = (rows: WorldBookEntry[], maxTokenBudget: number, sourceTokenBudget?: number, maxActivatedEntries = 0) =>
      activateWorldInfo({ entries: rows, messages: [message("m", 1, "dragon")], chatTurn: 1,
        wiState: {}, settings: { maxTokenBudget, maxActivatedEntries }, sourceTokenBudget,
      }).activatedEntries.map(e => e.id);
    expect(run([other, first, big], 1)).toEqual(["first"]);
    expect(run([other, first, big, native], 2)).toEqual(["native", "first"]);
    expect(run([other, first, big], 0, 1)).toEqual(["first"]);
    expect(run([other, first, big], 0, 0)).toEqual([]);
    expect(run([other, first, big], 0, 5)).toEqual(["big", "first", "other"]);
    expect(run([other, first, big], 0, 1)).toEqual(["first"]);
    expect(run([other, first, big, native], 0, 0)).toEqual(["native"]);
    expect(run([native, { ...big, runtimeScan: undefined }], 1)).toEqual(["big", "native"]);
    const high = { ...first, priority: 30 };
    const middle = { ...other, priority: 20 };
    const low = owned("low", 3, false, "LAST", 100, 10);
    expect(run([low, middle, high], 0, 1, 2)).toEqual(["first"]);
    expect(run([low, middle, high], 1, undefined, 2)).toEqual(["first"]);
    expect(run([low, middle, high, native], 2, 1, 3)).toEqual(["native", "first"]);
    expect(run([low, middle, high], 0, 1, 1)).toEqual(["other"]);
    expect(run([other, first, { ...low, priority: 1 }], 0, 1, 2)).toEqual(["first"]);
  });

  test("consecutive previews see renamed source-ordered injection targets", () => {
    const scanCache = createWorldInfoActivationScanCache();
    const messages = [message("rename", 1, "dragon")];
    const run = (comment: string) => activateWorldInfo({
      entries: [entry({ id: "target", uid: "target", constant: true, comment, runtimeScan: { sourceOrder: 0 } })],
      messages, scanCache, wiState: {}, chatTurn: 1,
    }).activatedEntries[0]?.comment;
    expect(run("original")).toBe("original");
    expect(run("renamed")).toBe("renamed");
    expect(run("original")).toBe("original");
  });

  test("cached selection uses the current pins and extension data", () => {
    const run = (marker: string) => activateWorldInfo({
      entries: [entry({
        id: "cache-current-entry", uid: "cache-current-entry", constant: true,
        position: 7, wi_marker: marker, wi_marker_side: "before",
        comment: marker, extensions: { owner: { marker } },
      })],
      messages: [], wiState: {}, chatTurn: 0,
    });
    expect(run("old").cache.pinnedMarkers[0]?.marker).toBe("old");
    const current = run("current");
    expect(current.cache.pinnedMarkers[0]).toMatchObject({ marker: "current", entryLabel: "current" });
    expect(current.activatedEntries[0]?.extensions).toEqual({ owner: { marker: "current" } });
  });

  test("source-ordered probabilities roll again after preview while native results stay cached", () => {
    const scanCache = createWorldInfoActivationScanCache();
    const messages = [message("chance", 1, "dragon")];
    const run = (owned: boolean) => activateWorldInfo({
      entries: [entry({ id: "chance", uid: "chance", key: ["dragon"], use_probability: true, probability: 20,
        ...(owned ? { runtimeScan: { sourceOrder: 0 } } : {}) })],
      messages, scanCache, wiState: {}, chatTurn: 1, settings: { maxRecursionPasses: 0 },
    }).activatedEntries.length;
    const roll = spyOn(Math, "random").mockReturnValue(0.1);
    try {
      expect(run(false)).toBe(1);
      expect(run(true)).toBe(1);
      roll.mockReturnValue(0.9);
      expect(run(false)).toBe(1);
      expect(run(true)).toBe(0);
      roll.mockReturnValue(0.1);
      expect(run(true)).toBe(1);
      roll.mockReturnValue(0.2);
      expect(run(true)).toBe(1);
      expect(roll).toHaveBeenCalledTimes(5);
    } finally {
      roll.mockRestore();
    }
  });

  test("source rolls retry only when another admitted entry requests a recursive pass", () => {
    const chance = entry({ id: "chance", uid: "chance", constant: true, content: "phoenix",
      use_probability: true, probability: 20, runtimeScan: { sourceOrder: 0 } });
    const seed = entry({ id: "seed", uid: "seed", constant: true, content: "fire", runtimeScan: { sourceOrder: 1 } });
    const tail = entry({ id: "tail", uid: "tail", key: ["phoenix"], runtimeScan: { sourceOrder: 2 } });
    const run = (row: WorldBookEntry, control: WorldBookEntry, maxRecursionPasses = 3) => {
      const values = [0.8, 0.1];
      let rolls = 0;
      const result = activateWorldInfo({
        entries: [row, control, tail], messages: [message("chat", 1, "dragon")], chatTurn: 1, wiState: {},
        settings: { maxRecursionPasses }, random: () => values[rolls++] ?? 0.9,
      });
      return { rows: [...result.activationOrderById!.keys()], origin: result.activationProvenanceById.get(row.id)?.origin, rolls };
    };
    const retry = { rows: ["seed", "chance", "tail"], origin: "constant" as const, rolls: 2 };
    expect(run(chance, seed)).toEqual(retry);
    expect(run(chance, { ...seed, content: "" })).toEqual(retry);
    const noRetry = { rows: ["seed"], origin: undefined, rolls: 1 };
    expect(run(chance, seed, 0)).toEqual(noRetry);
    expect(run(chance, { ...seed, prevent_recursion: true })).toEqual(noRetry);
    const chatOnly = { ...chance, constant: false, key: ["dragon"], exclude_recursion: true };
    expect(run(chatOnly, seed)).toEqual({ ...retry, origin: "keyword" });
    expect(run({ ...chatOnly, key: ["fire"] }, seed)).toEqual({ ...noRetry, rolls: 0 });
    const native = { ...chatOnly, exclude_recursion: false, runtimeScan: undefined };
    expect(run(native, { ...seed, content: "" }).rolls).toBe(1);
    expect(run({ ...chatOnly, key: ["fire"] }, { ...seed, runtimeScan: undefined }).rolls).toBe(0);
  });

  test("a preview cannot settle a source constant probability for the next request", () => {
    const row = entry({ id: "coin", uid: "coin", constant: true, use_probability: true, probability: 20 });
    const run = (owned: boolean) => activateWorldInfo({
      entries: [owned ? { ...row, runtimeScan: { sourceOrder: 0 } } : row],
      messages: [], wiState: {}, chatTurn: 0,
    }).activatedEntries.length;
    const roll = spyOn(Math, "random").mockReturnValue(0.9);
    try {
      expect(run(false)).toBe(1);
      expect(run(true)).toBe(0);
      roll.mockReturnValue(0.1);
      expect(run(true)).toBe(1);
      roll.mockReturnValue(0.2);
      expect(run(true)).toBe(1);
      expect(roll).toHaveBeenCalledTimes(3);
    } finally {
      roll.mockRestore();
    }
  });

  test("ordered probability checks all run on each eligible pass, including the final gate", () => {
    const card = entry({ id: "card", uid: "card", key: ["dragon"], use_probability: true, probability: 100,
      runtimeScan: { sourceOrder: 0, probabilities: [20, 100] } });
    const seed = entry({ id: "seed", uid: "seed", constant: true, runtimeScan: { sourceOrder: 1 } });
    const run = (row: WorldBookEntry, rolls: number[], retry = false) => {
      let count = 0;
      const result = activateWorldInfo({
        entries: retry ? [row, seed] : [row], messages: [message("chat", 1, "dragon")], chatTurn: 1, wiState: {},
        random: () => rolls[count++] ?? 0.9,
      });
      return { admitted: result.activationOrderById!.has(row.id), count };
    };
    for (const constant of [false, true]) {
      const row = { ...card, constant };
      expect(run(row, [0.8, 0.1])).toEqual({ admitted: false, count: 2 });
      expect(run(row, [0.8, 0.1, 0.1, 0.8], true)).toEqual({ admitted: true, count: 4 });
      const both = { ...row, probability: 40, runtimeScan: { sourceOrder: 0, probabilities: [20, 40] } };
      expect(run(both, [0.1, 0.8])).toEqual({ admitted: false, count: 2 });
      expect(run(both, [0.2, 0.4])).toEqual({ admitted: true, count: 2 });
      expect(run({ ...both, use_probability: false }, [0.9, 0.9])).toEqual({ admitted: true, count: 0 });
    }
    const roll = spyOn(Math, "random").mockReturnValue(0.8);
    const preview = () => activateWorldInfo({ entries: [card], messages: [message("chat", 1, "dragon")],
      chatTurn: 1, wiState: {} }).activatedEntries.length;
    try {
      expect(preview()).toBe(0);
      roll.mockReturnValue(0.1);
      expect(preview()).toBe(1);
      expect(roll).toHaveBeenCalledTimes(4);
    } finally {
      roll.mockRestore();
    }
  });

  test("reports successful activations before applying the budget and without extra probability rolls", () => {
    const winner = entry({ id: "hit", uid: "hit", key: ["dragon"], content: "oversized".repeat(30) });
    const skipped = entry({ id: "skip", uid: "skip", key: ["dragon"], use_probability: true, probability: 10 });
    const miss = entry({ id: "miss", uid: "miss", key: ["absent"] });
    const base = { entries: [winner, skipped, miss], messages: [message("m", 1, "dragon")], chatTurn: 1,
      settings: { maxTokenBudget: 4, maxRecursionPasses: 0 } };
    let rolls = 0;
    const matchedIds = new Set<string>();
    const result = activateWorldInfo({ ...base, wiState: {}, matchedIds, random: () => { rolls++; return 0.9; } });
    expect(result.activatedEntries).toEqual([]);
    expect([...matchedIds]).toEqual(["hit"]);
    expect(rolls).toBe(1);
    const request = { ...base, entries: [winner] };
    activateWorldInfo({ ...request, wiState: {} });
    const again = new Set<string>();
    activateWorldInfo({ ...request, wiState: {}, matchedIds: again });
    expect([...again]).toEqual(["hit"]);
  });

  test("captures constants and exact keyword message locators without content", () => {
    const constant = entry({ id: "constant", uid: "constant", constant: true, content: "always" });
    const keyword = entry({ id: "keyword", uid: "keyword", key: ["dragon"], content: "secret lore" });
    const result = activateWorldInfo({
      entries: [constant, keyword],
      messages: [message("message-7", 7, "A dragon appears")],
      chatTurn: 1,
      wiState: {},
    });

    expect(result.activationProvenanceById.get("constant")).toEqual({ origin: "constant" });
    expect(result.firstTriggeredForBookById.get("constant")).toBe(true);
    expect(result.firstTriggeredForBookById.get("keyword")).toBe(false);
    expect(result.activationProvenanceById.get("keyword")).toEqual({
      origin: "keyword",
      activationPass: 0,
      matchedPrimaryKeys: ["dragon"],
      matchedSecondaryKeys: [],
      exactMatch: {
        configuredPattern: "dragon",
        source: { kind: "message", messageId: "message-7", messageOffset: 7, start: 2, end: 8 },
      },
    });
    expect(JSON.stringify(result.activationProvenanceById)).not.toMatch(/secret lore|messageContent|regex/);
  });

  test("uses sticky provenance without inventing a locator", () => {
    const sticky = entry({ id: "sticky", uid: "sticky", key: ["dragon"], sticky: 2 });
    const wiState: WiState = {};
    activateWorldInfo({ entries: [sticky], messages: [message("message-1", 1, "dragon")], chatTurn: 1, wiState });
    const result = activateWorldInfo({ entries: [sticky], messages: [message("message-2", 2, "quiet")], chatTurn: 2, wiState });

    expect(result.activationProvenanceById.get("sticky")).toEqual({ origin: "sticky" });
  });

  test.each([0, 1])("blocks reactivation for the full cooldown with sticky=%i", (sticky) => {
    const lore = entry({ id: `cooldown-${sticky}`, uid: `cooldown-${sticky}`, key: ["dragon"], sticky, cooldown: 3 });
    let wiState: WiState = {};
    function activate(chatTurn: number, content: string) {
      const result = activateWorldInfo({
        entries: [lore], messages: [message(`message-${chatTurn}`, chatTurn, content)], chatTurn, wiState,
      });
      wiState = result.wiState;
      return result.activatedEntries;
    }

    expect(activate(1, "dragon")).toEqual([lore]);
    expect(activate(2, "dragon")).toEqual([lore]);
    expect(activate(3, "quiet")).toEqual(sticky ? [lore] : []);
    expect(wiState[lore.uid].cooldownLeft).toBe(3);
    for (let turn = 4; turn <= 6; turn++) {
      expect(activate(turn, "dragon")).toEqual([]);
      expect(wiState[lore.uid].cooldownLeft).toBe(6 - turn);
    }
    expect(activate(7, "dragon")).toEqual([lore]);
  });

  test("records recursive-entry locators and mixed evidence explicitly", () => {
    const constant = entry({ id: "seed", uid: "seed", constant: true, content: "dragon" });
    const recursive = entry({ id: "recursive", uid: "recursive", key: ["dragon"], content: "recursive lore" });
    const recursiveResult = activateWorldInfo({ entries: [constant, recursive], messages: [], chatTurn: 0, wiState: {} });

    expect(recursiveResult.activationProvenanceById.get("recursive")).toEqual({
      origin: "keyword",
      activationPass: 1,
      matchedPrimaryKeys: ["dragon"],
      matchedSecondaryKeys: [],
      exactMatch: {
        configuredPattern: "dragon",
        source: { kind: "recursive_entry", entryId: "seed", start: 0, end: 6 },
      },
    });

    const mixed = entry({ id: "mixed", uid: "mixed", key: ["dragon"] });
    const mixedResult = activateWorldInfo({
      entries: [mixed],
      messages: [message("message-1", 1, "dragon"), message("message-2", 2, "dragon")],
      chatTurn: 2,
      wiState: {},
    });
    expect(mixedResult.activationProvenanceById.get("mixed")).toMatchObject({
      origin: "keyword",
      exactMatch: { configuredPattern: "dragon", source: { kind: "mixed_or_unavailable" } },
    });
  });

  test("deep-clones nested provenance at the activation cache boundary", () => {
    const keyword = entry({ id: "cached", uid: "cached", key: ["dragon"] });
    const wiState: WiState = {};
    const first = activateWorldInfo({
      entries: [keyword],
      messages: [message("message-1", 1, "dragon")],
      chatTurn: 1,
      wiState,
    });
    const firstProvenance = first.activationProvenanceById.get("cached");
    if (!firstProvenance || firstProvenance.origin !== "keyword" || !firstProvenance.exactMatch) {
      throw new Error("expected keyword provenance");
    }
    const mutableProvenance = firstProvenance as any;
    mutableProvenance.matchedPrimaryKeys[0] = "mutated";
    mutableProvenance.exactMatch.source.kind = "mixed_or_unavailable";
    delete wiState.cached;

    const second = activateWorldInfo({
      entries: [keyword],
      messages: [message("message-1", 1, "dragon")],
      chatTurn: 1,
      wiState,
    });
    expect(second.activationProvenanceById.get("cached")).toEqual({
      origin: "keyword",
      activationPass: 0,
      matchedPrimaryKeys: ["dragon"],
      matchedSecondaryKeys: [],
      exactMatch: {
        configuredPattern: "dragon",
        source: { kind: "message", messageId: "message-1", messageOffset: 1, start: 0, end: 6 },
      },
    });
  });

  test("marks exactly one first entry per book in final survivor order", () => {
    const entries = [
      entry({ id: "a-low", uid: "a-low", world_book_id: "book-a", key: ["trigger"], priority: 1, order_value: 1 }),
      entry({ id: "a-high", uid: "a-high", world_book_id: "book-a", key: ["trigger"], priority: 20, order_value: 2 }),
      entry({ id: "b", uid: "b", world_book_id: "book-b", key: ["trigger"], priority: 5, order_value: 3 }),
    ];
    const result = activateWorldInfo({
      entries,
      messages: [message("message-1", 1, "trigger")],
      chatTurn: 1,
      wiState: {},
    });

    expect(result.activatedEntries.map((item) => item.id)).toEqual(["a-high", "b", "a-low"]);
    expect([...result.firstTriggeredForBookById]).toEqual([
      ["a-high", true],
      ["b", true],
      ["a-low", false],
    ]);
  });

  test("maps length-changing case folds back to original UTF-16 offsets", () => {
    const matcher = new WorldInfoMatcher([entry({ uid: "unicode", key: ["i\u0307"] })]);
    const state = makeScanState();
    matcher.scanChunk("x\u0130y", state, undefined, {
      kind: "message",
      messageId: "message-unicode",
      messageOffset: 4,
    });

    expect(state.primaryHits.get("unicode")).toEqual(new Set([0]));
    expect(state.exactMatches.get("unicode")).toEqual([{
      configuredPattern: "i\u0307",
      source: { kind: "message", messageId: "message-unicode", messageOffset: 4 },
      start: 1,
      end: 2,
    }]);
  });

  test("bounds repeated exact-match evidence once provenance is ambiguous", () => {
    const matcher = new WorldInfoMatcher([entry({ uid: "repeated", key: ["Alice"] })]);
    const state = makeScanState();
    const content = Array(20).fill("Alice").join(" ");

    for (let index = 0; index < 600; index++) {
      matcher.scanChunk(content, state, undefined, {
        kind: "message",
        messageId: `message-${index}`,
        messageOffset: index,
      });
    }

    expect(state.primaryHits.get("repeated")).toEqual(new Set([0]));
    expect(state.exactMatches.get("repeated")).toEqual([
      {
        configuredPattern: "Alice",
        source: { kind: "message", messageId: "message-0", messageOffset: 0 },
        start: 0,
        end: 5,
      },
      {
        configuredPattern: "Alice",
        source: { kind: "message", messageId: "message-0", messageOffset: 0 },
        start: 6,
        end: 11,
      },
    ]);
  });

  test("ignores keywords inside scan-exclusion markup and keeps exact offsets", () => {
    const offscene = entry({ id: "offscene", uid: "offscene", key: ["Zebulon"] });
    const dragon = entry({ id: "dragon", uid: "dragon", key: ["dragon"] });
    const later = '<div class="tracker" wi-exclude>🐉 Off-scene: Zebulon</div>\nA dragon lands.';
    const start = later.indexOf("dragon");
    const result = activateWorldInfo({
      entries: [offscene, dragon],
      messages: [
        message("message-1", 1, "Rain falls. <wi-exclude>A dragon sleeps"),
        message("message-2", 2, later),
      ],
      chatTurn: 1,
      wiState: {},
    });

    expect(result.activatedEntries.map((item) => item.id)).toEqual(["dragon"]);
    expect(result.activationProvenanceById.has("offscene")).toBe(false);
    expect(result.activationProvenanceById.get("dragon")).toEqual({
      origin: "keyword",
      activationPass: 0,
      matchedPrimaryKeys: ["dragon"],
      matchedSecondaryKeys: [],
      exactMatch: {
        configuredPattern: "dragon",
        source: { kind: "message", messageId: "message-2", messageOffset: 2, start, end: start + 6 },
      },
    });
  });

  test("does not scan messages that are entirely excluded", () => {
    const anything = entry({ id: "anything", uid: "anything", key: [".{10,}"], use_regex: true });
    const result = activateWorldInfo({
      entries: [anything],
      messages: [
        message("message-1", 1, "<wi-exclude>Off-scene: Zebulon, Mordecai</wi-exclude>"),
        message("message-2", 2, "!--WI_EXCLUDE_START--!\nTracker: Mira\n!--WI_EXCLUDE_END--!\n"),
      ],
      chatTurn: 1,
      wiState: {},
    });

    expect(result.activatedEntries).toEqual([]);
  });
});
