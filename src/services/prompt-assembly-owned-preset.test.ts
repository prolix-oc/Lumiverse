import { uuidv4 } from "../utils/uuid";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { buildEnv, evaluate, initMacros, registry, withPromptBlockContext } from "../macros";
import {
  macroInterceptorChain,
  OwnedMacroResultError,
  PresetPromptOwnerError,
  resolvePresetSourceOwner,
  type MacroInterceptorCtx,
  type MacroInterceptorResult,
} from "../spindle/macro-interceptor";
import { worldInfoInterceptorChain } from "../spindle/world-info-interceptor";
import type { PromptBlock } from "../types/preset";
import { setCharacterWorldBookIds } from "../utils/character-world-books";
import { createCharacter } from "./characters.service";
import { createChat, createMessage, getMessages } from "./chats.service";
import { createConnection } from "./connections.service";
import { dryRunGeneration, stopGenerationSweep } from "./generate.service";
import { createPersona } from "./personas.service";
import { createPreset } from "./presets.service";
import { assemblePrompt, isChatHistoryMessage, isOpaqueMacroOutputMessage } from "./prompt-assembly.service";
import * as assemblyWorker from "./prompt-assembly-worker-client";
import { createRegexScript } from "./regex-scripts.service";
import { putSetting } from "./settings.service";
import { createEntry, createWorldBook } from "./world-books.service";

const USER_ID = "owned-preset-user";
const OWNER_ID = "org.example.cbs-owner";

function block(overrides: Partial<PromptBlock> = {}): PromptBlock {
  return {
    id: uuidv4(),
    name: "Block",
    content: "",
    role: "system",
    enabled: true,
    position: "pre_history",
    depth: 0,
    marker: null,
    isLocked: false,
    color: null,
    injectionTrigger: [],
    group: null,
    ...overrides,
  };
}

describe("owned preset evaluation contract", () => {
  const cleanups: Array<() => void> = [];

  beforeEach(async () => {
    closeDatabase();
    const db = initDatabase(":memory:");
    db.run("PRAGMA foreign_keys = OFF");
    db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
    initMacros();
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
    closeDatabase();
  });

  function registerOwner(
    handler: (ctx: MacroInterceptorCtx) => Promise<MacroInterceptorResult>,
    opts: { extensionIdentifier?: string; userId?: string | null; handlesOwnedSources?: boolean; priority?: number } = {},
  ) {
    const extensionIdentifier = opts.extensionIdentifier ?? OWNER_ID;
    const unregister = macroInterceptorChain.register({
      extensionId: `install-${extensionIdentifier}`,
      extensionIdentifier,
      handlesOwnedSources: opts.handlesOwnedSources ?? true,
      userId: opts.userId === undefined ? USER_ID : opts.userId,
      priority: opts.priority ?? 100,
      handler,
    });
    cleanups.push(unregister);
    return unregister;
  }

  describe("resolvePresetSourceOwner", () => {
    test("returns null for unowned presets and ignores Loom-owned metadata keys", () => {
      const preset = {
        metadata: {
          promptVariables: { prompt_owner: true },
          source: { prompt_owner: true },
          _lumiverse_internal: { prompt_owner: true },
          otherExt: { prompt_owner: false },
        },
      };
      expect(resolvePresetSourceOwner(preset, USER_ID)).toBeNull();
      expect(resolvePresetSourceOwner(null, USER_ID)).toBeNull();
    });

    test("resolves a single active opted-in owner", () => {
      registerOwner(async (ctx) => ctx.template);
      const preset = {
        metadata: {
          [OWNER_ID]: { prompt_owner: true },
        },
      };
      expect(resolvePresetSourceOwner(preset, USER_ID)).toEqual({
        extensionIdentifier: OWNER_ID,
      });
    });

    test("rejects loudly when multiple extensions claim prompt_owner", () => {
      registerOwner(async (ctx) => ctx.template, { extensionIdentifier: "ext.a" });
      registerOwner(async (ctx) => ctx.template, { extensionIdentifier: "ext.b" });
      const preset = {
        metadata: {
          "ext.a": { prompt_owner: true },
          "ext.b": { prompt_owner: true },
        },
      };
      expect(() => resolvePresetSourceOwner(preset, USER_ID)).toThrow(PresetPromptOwnerError);
    });

    test("fails loudly when claiming owner is inactive or has not opted into handlesOwnedSources", () => {
      const preset = {
        metadata: {
          [OWNER_ID]: { prompt_owner: true },
        },
      };
      // Not registered at all
      expect(() => resolvePresetSourceOwner(preset, USER_ID)).toThrow(PresetPromptOwnerError);

      // Registered without handlesOwnedSources
      registerOwner(async (ctx) => ctx.template, { handlesOwnedSources: false });
      expect(() => resolvePresetSourceOwner(preset, USER_ID)).toThrow(PresetPromptOwnerError);

      // Registered for another user only
      registerOwner(async (ctx) => ctx.template, { userId: "other-user", handlesOwnedSources: true });
      expect(() => resolvePresetSourceOwner(preset, USER_ID)).toThrow(PresetPromptOwnerError);
    });

    test("allows explicit prompt_owner_fallback: 'host' when owner is inactive", () => {
      const preset = {
        metadata: {
          [OWNER_ID]: { prompt_owner: true, prompt_owner_fallback: "host" },
        },
      };
      expect(resolvePresetSourceOwner(preset, USER_ID)).toBeNull();
    });
  });

  describe("MacroEvaluator alwaysDispatchOwned and lean promptBlock snapshot", () => {
    test("dispatches empty strings and plain text without host macro syntax and preserves lean promptBlock + assemblyId", async () => {
      const seen: MacroInterceptorCtx[] = [];
      registerOwner(async (ctx) => {
        seen.push(ctx);
        return `owned:${ctx.template}:${ctx.env.promptBlock?.marker ?? "none"}:${ctx.assemblyId}`;
      });

      const character = createCharacter(USER_ID, { name: "Lyra" });
      const chat = createChat(USER_ID, { character_id: character.id });
      const env = buildEnv({
        userId: USER_ID,
        character,
        persona: null,
        chat,
        messages: [],
        generationType: "normal",
        connection: null,
      });

      const fullBlock = block({
        id: "b-1",
        name: "Description",
        marker: "char_description",
        role: "system",
        position: "pre_history",
        depth: 0,
        content: "should-not-leak-into-promptBlock",
      });

      const emptyRes = await withPromptBlockContext(env, fullBlock, () =>
        evaluate("", env, registry, {
          phase: "prompt",
          sourceHint: "prompt_source:preset_block",
          sourceOwner: { extensionIdentifier: OWNER_ID },
          alwaysDispatchOwned: true,
          assemblyId: "asm-1",
        }),
      );
      const plainRes = await withPromptBlockContext(env, fullBlock, () =>
        evaluate("plain text with no braces", env, registry, {
          phase: "prompt",
          sourceHint: "prompt_source:preset_block",
          sourceOwner: { extensionIdentifier: OWNER_ID },
          alwaysDispatchOwned: true,
          assemblyId: "asm-1",
        }),
      );

      expect(emptyRes.text).toBe("owned::char_description:asm-1");
      expect(plainRes.text).toBe("owned:plain text with no braces:char_description:asm-1");
      expect(seen).toHaveLength(2);
      expect(seen[0].env.promptBlock).toEqual({
        id: "b-1",
        name: "Description",
        marker: "char_description",
        role: "system",
        position: "pre_history",
        depth: 0,
      });
      expect("content" in (seen[0].env.promptBlock as unknown as Record<string, unknown>)).toBe(false);
    });

    test("fails loudly with OwnedMacroResultError when alwaysDispatchOwned owner is missing or throws", async () => {
      const character = createCharacter(USER_ID, { name: "Lyra" });
      const chat = createChat(USER_ID, { character_id: character.id });
      const env = buildEnv({
        userId: USER_ID,
        character,
        persona: null,
        chat,
        messages: [],
        generationType: "normal",
        connection: null,
      });

      await expect(
        evaluate("hello", env, registry, {
          phase: "prompt",
          sourceOwner: { extensionIdentifier: OWNER_ID },
          alwaysDispatchOwned: true,
        }),
      ).rejects.toThrow(OwnedMacroResultError);

      registerOwner(async () => {
        throw new Error("CBS syntax explosion");
      });
      await expect(
        evaluate("hello", env, registry, {
          phase: "prompt",
          sourceOwner: { extensionIdentifier: OWNER_ID },
          alwaysDispatchOwned: true,
        }),
      ).rejects.toThrow(/CBS syntax explosion/);
    });
  });

  describe("assemblePrompt end-to-end owned preset evaluation", () => {
    test("preserves opaque output, bypasses whitespace normalization, suppresses card/AN auto-injection, and protects against squashSystemMessages mixing", async () => {
      const seenContexts: MacroInterceptorCtx[] = [];
      registerOwner(async (ctx) => {
        seenContexts.push(ctx);
        if (ctx.env.promptBlock?.id === "blk-1") {
          return "  Line 1\n\n\nLine 2 {{slot}} {{user}} <tag> <b>unclosed  ";
        }
        if (ctx.env.promptBlock?.id === "blk-2") {
          return "Second owned {{user}}";
        }
        if (ctx.env.promptBlock?.id === "blk-blank") {
          return "   \n\t  ";
        }
        if (ctx.env.promptBlock?.id === "blk-depth") {
          return "Depth owned {{slot}}";
        }
        return ctx.template;
      });

      const book = createWorldBook(USER_ID, { name: "Native WI" });
      createEntry(USER_ID, book.id, {
        constant: true,
        position: 0,
        content: "Native WI before {{user}}",
      });

      const character = createCharacter(USER_ID, {
        name: "Seraph",
        system_prompt: "Card system prompt should be suppressed",
        post_history_instructions: "Card PHI should be suppressed",
        extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      createPersona(USER_ID, { name: "Kael", is_default: true });
      const chat = createChat(USER_ID, {
        character_id: character.id,
        metadata: {
          authors_note: { content: "Card AN should be suppressed", depth: 1, role: "system" },
        },
      });
      createMessage(chat.id, { is_user: false, name: "Seraph", content: "Greeting", extra: { greeting: true, greeting_index: 2 } }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "Kael", content: "Hi there" }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "Kael", content: "Hidden draft", extra: { hidden: true } }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Owned Preset",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: {
          promptBehavior: { emptySendNudge: "" },
          completionSettings: { squashSystemMessages: true },
        },
        prompt_order: [
          block({ id: "blk-1", name: "Main", content: "plain main", role: "system", position: "pre_history" }),
          block({ id: "blk-2", name: "Second", content: "second", role: "system", position: "pre_history" }),
          block({ id: "blk-blank", name: "Whitespace Only", content: "ignored", role: "system", position: "pre_history" }),
          block({ id: "wi-before", marker: "world_info_before", name: "WI Before" }),
          block({ id: "history", marker: "chat_history", name: "History" }),
          block({ id: "blk-depth", name: "In History", content: "depth", role: "system", position: "in_history", depth: 1 }),
        ],
      });

      const assembled = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: false,
        skipPromptRegex: true,
      });

      const contents = assembled.messages.map((m) => m.content);
      // Consecutive owned system messages squashed together, preserving exact whitespace, literal macros, and skipping format healing!
      expect(contents[0]).toBe(
        "  Line 1\n\n\nLine 2 {{slot}} {{user}} <tag> <b>unclosed  \n\nSecond owned {{user}}",
      );
      // Non-owned WI system message was NOT squashed into the owned opaque system message!
      expect(contents[1]).toBe("Native WI before Kael");
      // Whitespace-only owned block was dropped
      expect(contents.some((c) => typeof c === "string" && c.trim() === "")).toBe(false);
      // Auto-injected system_prompt, post_history_instructions, and authors_note were suppressed
      expect(contents.join("\n")).not.toContain("Card system prompt should be suppressed");
      expect(contents.join("\n")).not.toContain("Card PHI should be suppressed");
      expect(contents.join("\n")).not.toContain("Card AN should be suppressed");
      // Depth owned block kept literal {{slot}}
      expect(contents).toContain("Depth owned {{slot}}");

      // Enriched env.extra.messages and env.extra.authorsNote were exposed
      const mainCtx = seenContexts.find((c) => c.env.promptBlock?.id === "blk-1")!;
      expect(mainCtx.env.extra.authorsNote).toEqual({
        content: "Card AN should be suppressed",
        depth: 1,
        role: "system",
      });
      expect(mainCtx.env.extra.messages).toEqual([
        expect.objectContaining({
          role: "assistant",
          content: "Greeting",
          is_user: false,
          is_greeting: true,
          greeting_index: 2,
          index_in_chat: 0,
          hidden: false,
        }),
        expect.objectContaining({
          role: "user",
          content: "Hi there",
          is_user: true,
          is_greeting: false,
          index_in_chat: 1,
          hidden: false,
        }),
        expect.objectContaining({
          role: "user",
          content: "Hidden draft",
          is_user: true,
          is_greeting: false,
          index_in_chat: 2,
          hidden: true,
        }),
      ]);
      // All real owned blocks share one assemblyId (non-owned WI evaluations have no sourceOwner/assemblyId)
      const ownedContexts = seenContexts.filter((c) => c.sourceOwner?.extensionIdentifier === OWNER_ID);
      expect(ownedContexts.length).toBeGreaterThanOrEqual(4);
      const ids = new Set(ownedContexts.map((c) => c.assemblyId));
      expect(ids.size).toBe(1);
      expect([...ids][0]).toBeTruthy();
    });

    test("dispatches structural markers verbatim while preserving pinned World Info around char_description", async () => {
      const seenMarkers: Array<{ marker: string | null | undefined; template: string }> = [];
      registerOwner(async (ctx) => {
        seenMarkers.push({ marker: ctx.env.promptBlock?.marker, template: ctx.template });
        if (ctx.env.promptBlock?.marker === "char_description") {
          return ctx.template
            ? ctx.template.replace("{{slot}}", `${ctx.env.character.description} + ${ctx.env.character.personality}`)
            : `DEFAULT:${ctx.env.character.description}`;
        }
        return ctx.template;
      });

      const book = createWorldBook(USER_ID, { name: "Pinned Lore" });
      createEntry(USER_ID, book.id, {
        constant: true,
        position: 7,
        wi_marker: "char_description",
        wi_marker_side: "before",
        content: "Pinned BEFORE desc",
      });
      createEntry(USER_ID, book.id, {
        constant: true,
        position: 7,
        wi_marker: "char_description",
        wi_marker_side: "after",
        content: "Pinned AFTER desc",
      });

      const character = createCharacter(USER_ID, {
        name: "Aria",
        description: "DescBody",
        personality: "PersBody",
        extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "Hello" }, USER_ID);

      // Test custom innerFormat content on char_description
      const presetWithContent = createPreset(USER_ID, {
        name: "Owned Structural Custom",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({
            id: "desc",
            name: "Character Description",
            marker: "char_description",
            content: "<card>{{slot}}</card>",
          }),
          block({ id: "hist", marker: "chat_history", name: "Chat History" }),
        ],
      });

      const res1 = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: presetWithContent,
        macroCommit: false,
        skipPromptRegex: true,
      });

      expect(res1.messages.map((m) => m.content)).toEqual([
        "Pinned BEFORE desc",
        "<card>DescBody + PersBody</card>",
        "Pinned AFTER desc",
        "Hello",
      ]);
      expect(seenMarkers[0]).toEqual({
        marker: "char_description",
        template: "<card>{{slot}}</card>",
      });

      // Test empty block.content on char_description still dispatches via alwaysDispatchOwned
      seenMarkers.length = 0;
      const presetEmpty = createPreset(USER_ID, {
        name: "Owned Structural Empty",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({
            id: "desc-empty",
            name: "Character Description",
            marker: "char_description",
            content: "",
          }),
          block({ id: "hist", marker: "chat_history", name: "Chat History" }),
        ],
      });

      const res2 = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: presetEmpty,
        macroCommit: false,
        skipPromptRegex: true,
      });

      expect(res2.messages.map((m) => m.content)).toEqual([
        "Pinned BEFORE desc",
        "DEFAULT:DescBody",
        "Pinned AFTER desc",
        "Hello",
      ]);
      expect(seenMarkers[0]).toEqual({
        marker: "char_description",
        template: "",
      });
    });

    test("publishes unmutated post-recursion, post-budget activatedWorldInfoEntries and honors outlet_only placement without double-insertion", async () => {
      let capturedEntries: any[] = [];
      const nativeSnapshots: MacroInterceptorCtx[] = [];
      registerOwner(async (ctx) => {
        nativeSnapshots.push(ctx);
      }, { extensionIdentifier: "org.example.native-observer", handlesOwnedSources: false });
      registerOwner(async (ctx) => {
        if (ctx.env.promptBlock?.id === "lore-consumer") {
          capturedEntries = (ctx.env.extra.activatedWorldInfoEntries as any[]) ?? [];
          return capturedEntries.map((e) => `${e.comment}@pos${e.position}:${e.content}`).join(" | ");
        }
        return ctx.template;
      });

      const book = createWorldBook(USER_ID, { name: "Lorebook" });
      const entryA = createEntry(USER_ID, book.id, {
        comment: "EntryA",
        key: ["dragon"],
        content: "Triggers phoenix {{user}}",
        position: 0,
        outlet_name: "slot-a",
        priority: 300,
        order_value: 300,
      })!;
      const twin = createEntry(USER_ID, book.id, {
        comment: "Twin", key: ["dragon"], content: entryA.content, position: 0,
      })!;
      const routed = createEntry(USER_ID, book.id, {
        comment: "Routed", key: ["dragon"], content: entryA.content, position: 0,
      })!;
      const initializer = createEntry(USER_ID, book.id, {
        comment: "Init", key: ["dragon"], content: "{{initialize}}", position: 0,
      })!;
      const entryB = createEntry(USER_ID, book.id, {
        comment: "EntryB",
        key: ["phoenix"],
        content: "Recursive {{char}}",
        position: 1,
        priority: 250,
        order_value: 250,
      })!;
      createEntry(USER_ID, book.id, {
        comment: "EntryEvicted",
        key: ["dragon"],
        content: "Too huge ".repeat(500),
        position: 0,
        priority: 1,
        order_value: 1,
      });
      const entryPtSlot = createEntry(USER_ID, book.id, {
        comment: "EntryPtSlot",
        constant: true,
        position: 8,
        outlet_name: null,
        content: "Custom pt_slot {{user}}",
        priority: 200,
        order_value: 200,
        extensions: { custom_slot: "pt_world" },
      })!;

      putSetting(USER_ID, "worldInfoSettings", {
        maxTokenBudget: 80,
        maxRecursionPasses: 3,
      });

      const unregisterWi = worldInfoInterceptorChain.register({
        extensionId: OWNER_ID,
        extensionIdentifier: OWNER_ID,
        userId: USER_ID,
        priority: 100,
        handler: async (ctx) => {
          expect(ctx.entries.find((e) => e.id === entryPtSlot.id)?.outlet_name).toBeNull();
          return {
            mutated: [
              { id: entryA.id, scan: { sourceOrder: 2 }, placement: { type: "outlet_only", slotName: "first" } },
              { id: routed.id, placement: { type: "outlet_only", ownerData: { target: "EntryA" } } },
              { id: twin.id, placement: { type: "outlet_only", slotName: "second" } },
              { id: initializer.id, selectionContent: "", placement: { type: "outlet_only", slotName: "init" } },
              { id: entryB.id, scan: { sourceOrder: 1 }, placement: { type: "outlet_only" } },
            ],
          };
        },
      });
      cleanups.push(unregisterWi);

      const character = createCharacter(USER_ID, {
        name: "Ember",
        extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      createPersona(USER_ID, { name: "Rowan", is_default: true });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "Rowan", content: "Tell me about the dragon" }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Owned Lore Preset",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({ id: "lore-consumer", name: "Lore Consumer", content: "render lore" }),
          block({ id: "hist", marker: "chat_history", name: "Chat History" }),
        ],
      });

      const assembled = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: false,
        skipPromptRegex: true,
      });

      const comments = capturedEntries.map((e) => e.comment);
      expect(comments).toContain("EntryA");
      expect(comments).toContain("EntryB");
      expect(comments).toContain("EntryPtSlot");
      expect(comments).not.toContain("EntryEvicted");

      const snapA = capturedEntries.find((e) => e.comment === "EntryA")!;
      expect(snapA.position).toBe(8); // outlet_only effective position
      expect(snapA.content).toBe("Triggers phoenix {{user}}"); // unmutated by native WI macro pass
      expect(snapA.book_source).toBe("character");
      expect(snapA.slotName).toBe("first");
      expect(snapA.sourceOrder).toBe(2);
      expect(capturedEntries.find(e => e.comment === "EntryB")?.sourceOrder).toBe(1);
      expect(capturedEntries.find(e => e.comment === "Routed")).not.toHaveProperty("sourceOrder");
      expect(snapA.activationOrder).toBe(0);
      expect(capturedEntries.find(e => e.comment === "EntryB")?.activationOrder).toBe(1);
      expect(capturedEntries.find((e) => e.comment === "Routed")).toMatchObject({
        position: 8, content: snapA.content, ownerData: { target: "EntryA" },
      });
      expect(capturedEntries.find((e) => e.slotName === "second")?.content).toBe(snapA.content);
      expect(capturedEntries.find((e) => e.slotName === "init")?.content).toBe("{{initialize}}");
      expect(snapA.outlet_name).toBe("slot-a");

      const snapPt = capturedEntries.find((e) => e.comment === "EntryPtSlot")!;
      expect(snapPt.position).toBe(8);
      expect(snapPt.outlet_name).toBeNull();
      expect(snapPt.extensions).toEqual({ custom_slot: "pt_world" });
      expect(nativeSnapshots.length).toBeGreaterThan(0);
      expect(nativeSnapshots.every(({ env }) => env.extra.activatedWorldInfoEntries === undefined)).toBe(true);

      // Zero double-injection into assembled messages: only lore-consumer + user history message
      expect(assembled.messages).toHaveLength(2);
      expect(assembled.messages[1].content).toBe("Tell me about the dragon");
    });

    test("uses a distinct assemblyId and commit=false on token-count dry pass for blocks mentioning wi_marker", async () => {
      const invocations: Array<{ assemblyId?: string; commit: boolean; blockId?: string }> = [];
      registerOwner(async (ctx) => {
        invocations.push({
          assemblyId: ctx.assemblyId,
          commit: ctx.commit,
          blockId: ctx.env.promptBlock?.id,
        });
        return `resolved:${ctx.commit}`;
      });

      const character = createCharacter(USER_ID, { name: "Tessa" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "Hi" }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Owned Dry Pass",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({ id: "blk-wi", name: "WI Block", content: "Header {{wi_marker}}" }),
          block({ id: "blk-next", name: "Next", content: "Footer" }),
          block({ id: "hist", marker: "chat_history", name: "History" }),
        ],
      });

      await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: true,
        skipPromptRegex: true,
      });

      const wiCalls = invocations.filter((i) => i.blockId === "blk-wi");
      const nextCalls = invocations.filter((i) => i.blockId === "blk-next");
      expect(wiCalls).toHaveLength(2);
      expect(nextCalls).toHaveLength(1);
      // First call is dry pass: commit=false and distinct assemblyId
      expect(wiCalls[0].commit).toBe(false);
      expect(wiCalls[1].commit).toBe(true);
      expect(wiCalls[0].assemblyId).toBeTruthy();
      expect(wiCalls[1].assemblyId).toBeTruthy();
      expect(wiCalls[0].assemblyId).not.toBe(wiCalls[1].assemblyId);
      // Live calls share the exact same assemblyId
      expect(wiCalls[1].assemblyId).toBe(nextCalls[0].assemblyId);
    });

    test("owned user_append preserves opacity, owned prompt regex preserves opacity, and non-owned modifying prompt regex clears opacity", async () => {
      registerOwner(async (ctx) => {
        if (ctx.env.promptBlock?.id === "sys-untouched") return "Untouched {{user}}";
        if (ctx.env.promptBlock?.id === "sys-owned-rx") return "OwnedRegexTarget {{user}}";
        if (ctx.env.promptBlock?.id === "sys-unowned-rx") return "UnownedRegexTarget";
        if (ctx.env.promptBlock?.id === "append-u") return "Appended {{slot}} {{user}}";
        return ctx.template;
      });

      const character = createCharacter(USER_ID, { name: "Nora" });
      createPersona(USER_ID, { name: "Devon", is_default: true });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "Devon", content: "Hello world" }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Owned Regex & Append",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({ id: "sys-untouched", name: "Untouched", content: "a" }),
          block({ id: "sys-owned-rx", name: "Owned RX", content: "b" }),
          block({ id: "sys-unowned-rx", name: "Unowned RX", content: "c" }),
          block({ id: "hist", marker: "chat_history", name: "History" }),
          block({ id: "append-u", name: "User Append", role: "user_append", depth: 0, content: "d" }),
        ],
      });

      // Owned prompt regex modifies sys-owned-rx (should preserve opacity so {{user}} stays literal)
      const ownedRx = createRegexScript(
        USER_ID,
        {
          name: "Owned prompt regex",
          find_regex: "OwnedRegexTarget",
          replace_string: "OwnedModified",
          flags: "g",
          placement: ["world_info"],
          scope: "global",
          target: ["prompt"],
          substitute_macros: "none",
        },
        { extensionIdentifier: OWNER_ID },
      );
      expect(typeof ownedRx).not.toBe("string");
      expect((ownedRx as any).owner_extension_identifier).toBe(OWNER_ID);

      // Non-owned prompt regex modifies sys-unowned-rx and injects native {{user}} (should clear opacity so {{user}} resolves to Devon!)
      const unownedRx = createRegexScript(USER_ID, {
        name: "Unowned prompt regex",
        find_regex: "UnownedRegexTarget",
        replace_string: "UnownedModified {{user}}",
        flags: "g",
        placement: ["world_info"],
        scope: "global",
        target: ["prompt"],
        substitute_macros: "none",
      });
      expect(typeof unownedRx).not.toBe("string");

      const assembled = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: false,
        skipPromptRegex: false,
      });

      const contents = assembled.messages.map((m) => m.content);
      expect(contents).toEqual([
        "Untouched {{user}}",
        "OwnedModified {{user}}",
        "UnownedModified Devon",
        "Hello world\nAppended {{slot}} {{user}}",
      ]);
    });

    test("only the preset owner can render activated entries around a block, preserving roles and opaque text", async () => {
      const seen: string[] = [];
      registerOwner(async ctx => {
        const id = ctx.env.extra.worldInfoEntryId;
        if (typeof id !== "string") return ctx.template;
        const entry = (ctx.env.extra.activatedWorldInfoEntries as any[]).find(e => e.id === id);
        seen.push(entry.comment);
        return ctx.template.replace("<slot>", entry.content);
      });
      const book = createWorldBook(USER_ID, { name: "Sections" });
      const before = createEntry(USER_ID, book.id, {
        comment: "Before", constant: true, position: 0, content: "Keep {{user}}",
      })!;
      const after = createEntry(USER_ID, book.id, {
        comment: "After", constant: true, position: 1, content: "End", role: "assistant",
      })!;
      const inactive = createEntry(USER_ID, book.id, {
        comment: "Inactive", key: ["absent"], content: "Should not render", position: 0,
      })!;
      const native = createEntry(USER_ID, book.id, {
        comment: "Unowned", constant: true, position: 0, content: "Native",
      })!;
      const target = { type: "preset_block", marker: "char_description", side: "before" } as const;
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "other", extensionIdentifier: "other", priority: 10,
        handler: async () => ({ mutated: [{ id: native.id, placement: target }] }),
      }));
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
        handler: async ctx => ctx.ownsPreset ? { mutated: [
          { id: before.id, placement: target },
          { id: after.id, placement: { ...target, side: "after" } },
          { id: inactive.id, placement: target },
        ] } : {},
      }));
      const character = createCharacter(USER_ID, {
        name: "Ember", extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "Kai", content: "Hi" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "Sections", provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true, blockMeta: { repeat: { type: "description" } } } },
        prompts: { completionSettings: { squashSystemMessages: true }, promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({ id: "wi", marker: "world_info_before" }),
          block({ id: "intro", content: "Head" }),
          block({ id: "desc", marker: "char_description", role: "user", content: "[<slot>]" }),
          block({ id: "tail", role: "user", content: "Tail" }),
          block({ id: "repeat", marker: null, role: "user", content: "(<slot>)" }),
        ],
      });
      const { messages } = await assemblePrompt({
        userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset, macroCommit: false,
      });
      expect(seen).toEqual(["Before", "After", "Before", "After"]);
      expect(messages.map(m => [m.role, m.content])).toEqual([
        ["system", "Native"], ["system", "Head\n\n[Keep {{user}}]"], ["user", "[<slot>]"],
        ["assistant", "[End]"], ["user", "Tail"],
        ["system", "(Keep {{user}})"], ["user", "(<slot>)"], ["assistant", "(End)"],
      ]);
    });

    test("repeats owner placements but consumes native world info and marker pins once", async () => {
      const book = createWorldBook(USER_ID, { name: "Repeated lore" });
      const routed = createEntry(USER_ID, book.id, { constant: true, position: 0, content: "Shared" })!;
      createEntry(USER_ID, book.id, { constant: true, position: 0, content: "Native" });
      for (const side of ["before", "after"] as const) {
        createEntry(USER_ID, book.id, {
          constant: true, position: 7, wi_marker: "world_info_before", wi_marker_side: side, content: "Pinned " + side,
        });
      }
      let calls = 0;
      registerOwner(async ctx => ctx.env.extra.worldInfoEntryId === routed.id ? "Shared " + ++calls : ctx.template);
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
        handler: async () => ({ mutated: [
          { id: routed.id, placement: { type: "preset_block", marker: "world_info_before", side: "before", shared: true } },
        ] }),
      }));
      const character = createCharacter(USER_ID, {
        name: "Aria", extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "Kai", content: "Hi" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "Repeated lore", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" }, completionSettings: { squashSystemMessages: false } },
        prompt_order: [
          block({ id: "first", marker: "world_info_before" }),
          block({ id: "hist", marker: "chat_history" }),
          block({ id: "second", marker: "world_info_before", position: "post_history" }),
        ],
      });
      const { messages } = await assemblePrompt({
        userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset, macroCommit: false,
      });
      expect(messages.map(m => m.content)).toEqual(["Pinned before", "Shared 1", "Native", "Pinned after", "Hi", "Shared 1"]);
      expect(calls).toBe(1);
    });

    test("ordered description slots break insertion ties by priority and discovery across constants", async () => {
      const book = createWorldBook(USER_ID, { name: "Description order" });
      const rows = ["A", "B", "C"].map((content, index) => createEntry(USER_ID, book.id, {
        comment: content, key: ["dragon"], content, constant: index === 1,
        priority: index === 2 ? 50 : 10, order_value: 10,
      })!);
      registerOwner(async ctx => rows.find(row => row.id === ctx.env.extra.worldInfoEntryId)?.content ?? ctx.template);
      const character = createCharacter(USER_ID, {
        name: "Ember", extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "Kai", content: "dragon" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "Descriptions", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { emptySendNudge: "" }, completionSettings: { squashSystemMessages: true } },
        prompt_order: [block({ id: "desc", marker: "char_description", role: "user", content: "Base" })],
      });
      for (const side of ["after", "before"] as const) {
        const unregister = worldInfoInterceptorChain.register({
          extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
          handler: async () => ({ mutated: rows.map(({ id }, sourceOrder) => ({
            id, outputOrder: "insertion" as const, scan: { sourceOrder },
            placement: { type: "preset_block" as const, marker: "char_description", side,
              ...(side === "before" ? { prepend: true as const } : {}) },
          })) }),
        });
        try {
          const { messages } = await assemblePrompt({
            userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset, macroCommit: false,
          });
          expect(messages.map(m => m.content)).toEqual(side === "after"
            ? ["Base", "B\n\nA\n\nC"] : ["C\n\nA\n\nB", "Base"]);
        } finally { unregister(); }
      }
    });

    test("owned history prefixes repeat on existing chats, remain standalone and belong to the slice", async () => {
      registerOwner(async ctx => ctx.template);
      const character = createCharacter(USER_ID, { name: "Guide" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: false, name: "Guide", content: "Answer" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "Sliced history", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: {
          promptBehavior: { newChatPrompt: "[Opening]", includeNewChatPromptInHistory: true, emptySendNudge: "" },
          completionSettings: { squashSystemMessages: true },
        },
        prompt_order: [
          block({ id: "first", content: "First" }),
          block({ id: "hist", marker: "chat_history", name: "History" }),
        ],
      });
      const run = () => assemblePrompt({
        userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset, macroCommit: false,
      });
      const { messages } = await run();
      expect(messages.map(m => m.content)).toEqual(["First", "[Opening]", "Answer"]);
      expect(messages[1]).toMatchObject({ __isHistoryPrefix: true });
      expect(messages.filter(isChatHistoryMessage).map(m => m.content)).toEqual(["Answer"]);
      preset.prompts.promptBehavior.includeNewChatPromptInHistory = false;
      expect((await run()).messages.map(m => m.content)).toEqual(["First", "Answer"]);
    });

    test("owner scans ignore hidden drafts before taking the last turn, even without a history expansion", async () => {
      const book = createWorldBook(USER_ID, { name: "Drafts" });
      for (const key of ["Shown", "Hidden"]) {
        createEntry(USER_ID, book.id, { content: key, key: [key], position: 8, scan_depth: 1 });
      }
      const character = createCharacter(USER_ID, { name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]) });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: false, name: "Guide", content: "Hi", extra: { greeting: true } }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "Shown" }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "Hidden", extra: { hidden: true } }, USER_ID);
      registerOwner(async ctx => {
        if (ctx.sourceHint === "prompt_source:preset_history") {
          const turns = ctx.env.extra.presetHistoryTurns as import("../macros/types").OwnedPresetHistory["turns"];
          return { text: "", history: { examples: [], turns } };
        }
        return ctx.env.promptBlock?.id === "rule"
          ? (ctx.env.extra.activatedWorldInfoEntries as { content: string }[]).map(e => e.content).join(",")
          : ctx.template;
      });
      const preset = createPreset(USER_ID, {
        name: "Drafts", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "all", ownerMessageFrame: true, newChatPrompt: "", emptySendNudge: "" } },
        prompt_order: [block({ id: "rule", content: "Summary" }), block({ marker: "chat_history" })],
      });
      const input = { userId: USER_ID, chatId: chat.id, generationType: "normal" as const, presetOverride: preset };
      const preview = await assemblePrompt({ ...input, worldInfoQuery: { ownedPresetSnapshot: true }, macroCommit: false });
      const active = await assemblePrompt(input);
      expect(preview.ownedPresetWorldInfoEntries?.map(m => m.content)).toEqual(["Shown"]);
      expect(active.messages.map(m => m.content)).toEqual(["Shown", "Hi", "Shown"]);
      preset.prompts.promptBehavior.ownerMessageFrame = false;
      expect((await assemblePrompt(input)).messages[0]?.content).toBe("Hidden");
    });

    test("shares a read-only owner message frame between lore, previews, blocks and history", async () => {
      let frames = 0;
      let invalid = false;
      registerOwner(async ctx => {
        if (ctx.sourceHint === "prompt_source:preset_history") {
          const turns = ctx.env.extra.presetHistoryTurns as import("../macros/types").OwnedPresetHistory["turns"];
          if (ctx.env.extra.presetHistoryFrame) {
            frames++;
            expect(ctx.commit).toBe(false);
            expect(turns.map(m => m.content)).toEqual(["{{turn}}"]);
            return { text: "", history: {
              examples: [], turns: [{ role: "user", content: "Found" }],
              variables: invalid ? { x: 4 as any } : { x: "changed" },
            } };
          }
          return { text: "", history: { examples: [], turns } };
        }
        if (ctx.env.promptBlock?.id !== "rule") return ctx.template;
        const items = ctx.env.extra.messages as { hidden?: boolean; content: string }[];
        const last = items.filter(m => !m.hidden).at(-1)!;
        return last.content + "/" + ctx.env.variables.chat.x + "/" + (ctx.env.extra.activatedWorldInfoEntries as unknown[]).length;
      });
      const book = createWorldBook(USER_ID, { name: "Frame" });
      createEntry(USER_ID, book.id, { content: "Selected", key: ["Found"], position: 8, scan_depth: 1 });
      const character = createCharacter(USER_ID, { name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]) });
      const chat = createChat(USER_ID, { character_id: character.id, metadata: { chat_variables: { x: "saved" } } });
      createMessage(chat.id, { is_user: false, name: "Guide", content: "Hi", extra: { greeting: true } }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "{{turn}}" }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "{{hidden}}", extra: { hidden: true } }, USER_ID);
      const ownerViews: string[][] = [];
      const otherViews: string[][] = [];
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 10, userId: USER_ID,
        handler: async ctx => { ownerViews.push(ctx.messages.map(m => m.content)); },
      }));
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-other", extensionIdentifier: "other", priority: 20, userId: USER_ID,
        handler: async ctx => { otherViews.push(ctx.messages.map(m => m.content)); },
      }));
      const preset = createPreset(USER_ID, {
        name: "Frames", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "all", ownerMessageFrame: true, newChatPrompt: "", emptySendNudge: "" } },
        prompt_order: [block({ id: "rule", content: "Summary" }), block({ marker: "chat_history" })],
      });
      const input = { userId: USER_ID, chatId: chat.id, generationType: "normal" as const, presetOverride: preset };
      const preview = await assemblePrompt({ ...input, worldInfoQuery: { ownedPresetSnapshot: true }, macroCommit: false });
      const active = await assemblePrompt(input);
      expect(preview.ownedPresetWorldInfoEntries?.map(m => m.content)).toEqual(["Selected"]);
      expect(preview.ownedPresetFrame?.variables).toEqual({ x: "changed" });
      expect(ownerViews).toEqual([["Hi", "Found"], ["Hi", "Found"]]);
      expect(otherViews).toEqual([["Hi", "{{turn}}", "{{hidden}}"], ["Hi", "{{turn}}", "{{hidden}}"]]);
      expect(active.messages.map(m => m.content)).toEqual(["Found/changed/1", "Hi", "Found"]);
      expect(frames).toBe(2);
      expect(getMessages(USER_ID, chat.id).map(m => m.content)).toContain("{{turn}}");
      invalid = true;
      await expect(assemblePrompt(input)).rejects.toThrow(OwnedMacroResultError);
      preset.prompts.promptBehavior.ownerMessageFrame = false;
      expect((await assemblePrompt(input)).messages[0]?.content).toBe("{{turn}}/saved/0");
      expect(frames).toBe(3);
    });

    test("renders examples and visible turns once with the owner, preserving only real message identities", async () => {
      const batches: unknown[] = [];
      let invalid = false;
      registerOwner(async ctx => {
        if (ctx.sourceHint !== "prompt_source:preset_history") return ctx.template;
        batches.push([ctx.template, ctx.env.extra.presetHistoryTurns]);
        return {
          text: "",
          history: {
            examples: [{ role: "user" as const, name: "example_user", content: "Example", sourceMessageId: "unknown" }],
            turns: invalid ? [] : [
              { role: "assistant" as const, content: "Guide: Hello", nameAdded: true },
              { role: "system" as const, content: "{{user}}" },
              { role: "user" as const, content: "" },
            ],
          },
        };
      });
      const character = createCharacter(USER_ID, { name: "Guide", mes_example: "Samples" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: false, name: "Guide", content: "Hello", extra: { greeting: true } }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "Hidden", extra: { hidden: true } }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "{{raw}}" }, USER_ID);
      createMessage(chat.id, { is_user: true, name: "User", content: "{{comment}}" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "History", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "all", newChatPrompt: "[Start]", includeNewChatPromptInHistory: true, emptySendNudge: "" } },
        prompt_order: [block({ marker: "chat_history" })],
      });
      const run = () => assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      const { messages } = await run();
      expect(batches).toEqual([["Samples", [
        { role: "assistant", content: "Hello", greeting: true },
        { role: "user", content: "{{raw}}", greeting: false },
        { role: "user", content: "{{comment}}", greeting: false },
      ]]]);
      expect(messages.map(m => m.content)).toEqual(["Example", "[Start]", "Guide: Hello", "{{user}}"]);
      expect(messages[0]).toMatchObject({ name: "example_user", __isHistoryItem: true });
      expect(messages[0]).not.toHaveProperty("sourceMessageId");
      expect(messages[2]).toMatchObject({ __historyNameAdded: true, __isHistoryGreeting: true });
      expect(messages[3]).not.toHaveProperty("__isHistoryGreeting");
      expect(messages[3].role).toBe("system");
      expect(messages.filter(isChatHistoryMessage).map(m => m.content)).toEqual(["Guide: Hello", "{{user}}"]);
      invalid = true;
      await expect(run()).rejects.toThrow(OwnedMacroResultError);
    });

    test("supports a rendered empty opening in the full history without inventing a stored message", async () => {
      const batches: unknown[] = [];
      registerOwner(async ctx => {
        if (ctx.sourceHint !== "prompt_source:preset_history") return ctx.template;
        batches.push(ctx.env.extra.presetHistoryTurns);
        return { text: "", history: { examples: [], turns: [
          { role: "assistant" as const, content: "Guide: ", nameAdded: true },
          { role: "user" as const, content: "One" },
        ] } };
      });
      const character = createCharacter(USER_ID, { name: "Guide", first_mes: "" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "One" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "History", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "all", newChatPrompt: "[Start]", includeNewChatPromptInHistory: true, emptySendNudge: "" } },
        prompt_order: [block({ marker: "chat_history" })],
      });
      const { messages } = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(batches).toEqual([[
        { role: "assistant", content: "", greeting: true },
        { role: "user", content: "One", greeting: false },
      ]]);
      expect(messages.map(m => m.content)).toEqual(["[Start]", "Guide: ", "One"]);
      expect(messages[1]).toMatchObject({ __isHistoryItem: true, __historyNameAdded: true });
      expect(messages.filter(isChatHistoryMessage).map(m => m.content)).toEqual(["One"]);
    });

    test("dispatches legacy conditionals and angle tags even without double braces", async () => {
      const batches: unknown[] = [];
      registerOwner(async ctx => {
        if (ctx.sourceHint !== "prompt_source:preset_history") return ctx.template;
        const turns = ctx.env.extra.presetHistoryTurns;
        if (!Array.isArray(turns)) throw new Error("Missing history turns");
        batches.push(turns);
        return { text: "", history: { examples: [], turns: turns.map(() => ({ role: "user" as const, content: "Expanded" })) } };
      });
      const character = createCharacter(USER_ID, { name: "Guide" });
      const chat = createChat(USER_ID, { character_id: character.id });
      for (const content of ["Hi <CHAR>", "A{#if 0\nHidden#}B", "Plain"]) {
        createMessage(chat.id, { is_user: true, name: "User", content }, USER_ID);
      }
      const preset = createPreset(USER_ID, {
        name: "History", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "macros", newChatPrompt: "", emptySendNudge: "" } },
        prompt_order: [block({ marker: "chat_history" })],
      });
      const result = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(batches).toEqual([[
        { role: "user", content: "Hi <CHAR>", greeting: false },
        { role: "user", content: "A{#if 0\nHidden#}B", greeting: false },
      ]]);
      expect(result.messages.map(m => m.content)).toEqual(["Expanded", "Expanded", "Plain"]);
    });

    test("keeps consecutive owner turns distinct without changing the native queue", async () => {
      const batches: unknown[] = [];
      registerOwner(async ctx => {
        if (ctx.sourceHint === "prompt_source:preset_history") batches.push(ctx.env.extra.presetHistoryTurns);
        return ctx.template;
      });
      const character = createCharacter(USER_ID, { name: "Guide" });
      const chat = createChat(USER_ID, { character_id: character.id });
      for (const content of ["First", "Second"]) {
        createMessage(chat.id, { is_user: true, name: "User", content }, USER_ID);
      }
      const preset = createPreset(USER_ID, {
        name: "History", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { ownerHistory: "macros", newChatPrompt: "", emptySendNudge: "" } },
        prompt_order: [block({ marker: "chat_history" })],
      });
      const run = () => assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect((await run()).messages.map(m => m.content)).toEqual(["First", "Second"]);
      expect(batches).toHaveLength(0);
      preset.metadata = {};
      expect((await run()).messages.map(m => m.content)).toEqual(["First\n\nSecond"]);
    });

    test("repeats shared lore in its owner slot, with merged system text retained", async () => {
      registerOwner(async ctx => ctx.env.extra.worldInfoEntryId ? "End" : ctx.template);
      const book = createWorldBook(USER_ID, { name: "Ending" });
      const row = createEntry(USER_ID, book.id, { constant: true, position: 4, depth: 0, content: "Native" })!;
      const character = createCharacter(USER_ID, {
        name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "You", content: "Question" }, USER_ID);
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
        handler: async () => ({ mutated: [{ id: row.id, placement: {
          type: "preset_block", marker: "closing", side: "before", shared: true,
        } }] }),
      }));
      const preset = createPreset(USER_ID, {
        name: "Shared", provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true, blockMeta: { one: { type: "closing" }, two: { type: "closing" } } } },
        prompts: { completionSettings: { squashSystemMessages: true }, promptBehavior: { newChatPrompt: "", emptySendNudge: "" } },
        prompt_order: [
          block({ marker: "chat_history" }),
          block({ id: "one", position: "post_history", content: "Final" }),
          block({ role: "user", position: "post_history", content: "Tail" }),
          block({ id: "two", position: "post_history", content: "Final" }),
        ],
      });
      const { messages } = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(messages.map(m => m.content)).toEqual(["Question", "End\n\nFinal\n\nFinal", "Tail", "End\n\nFinal\n\nFinal"]);
    });

    test("world info errors abort only the active owner's prompt", async () => {
      registerOwner(async ctx => ctx.template);
      const character = createCharacter(USER_ID, { name: "Guide" });
      const chat = createChat(USER_ID, { character_id: character.id });
      const preset = createPreset(USER_ID, {
        name: "Owned", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompt_order: [block({ content: "Keep" })],
      });
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
        handler: async () => { throw new Error("selection failed"); },
      }));
      const run = () => assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      await expect(run()).rejects.toThrow(OwnedMacroResultError);
      preset.metadata = {};
      expect((await run()).messages.map(m => m.content)).toContain("Keep");
    });

    test("owned depth placement counts the standalone prefix without assigning a source ID", async () => {
      let rendered = "Owned {{user}}";
      registerOwner(async ctx => ctx.env.extra.worldInfoEntryId === row.id ? rendered : ctx.template);
      const book = createWorldBook(USER_ID, { name: "Depth" });
      const row = createEntry(USER_ID, book.id, { constant: true, content: "Depth" })!;
      cleanups.push(worldInfoInterceptorChain.register({
        extensionId: "install-owner", extensionIdentifier: OWNER_ID, priority: 20,
        handler: async () => ({ mutated: [{ id: row.id, placement: {
          type: "chat_depth", direction: "from_start", role: "system", depth: 1,
        } }] }),
      }));
      const character = createCharacter(USER_ID, {
        name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]),
      });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "One" }, USER_ID);
      createMessage(chat.id, { is_user: false, name: "Guide", content: "Two" }, USER_ID);
      const preset = createPreset(USER_ID, {
        name: "Depth", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: { promptBehavior: { newChatPrompt: "[Opening]", includeNewChatPromptInHistory: true, emptySendNudge: "" } },
        prompt_order: [block({ marker: "chat_history" })],
      });
      const { messages } = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(messages.map(m => m.content)).toEqual(["[Opening]", "Owned {{user}}", "One", "Two"]);
      expect(messages[1]).toMatchObject({ role: "system", __isHistoryItem: true });
      expect(isOpaqueMacroOutputMessage(messages[1])).toBe(true);
      expect(messages.filter(isChatHistoryMessage).map(m => m.content)).toEqual(["One", "Two"]);

      rendered = "";
      const empty = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(empty.messages.map(m => m.content)).toEqual(["[Opening]", "", "One", "Two"]);
      expect(empty.messages[1]).toMatchObject({ __isHistoryItem: true, __opaqueMacroOutput: true });
      expect(empty.messages.filter(isChatHistoryMessage).map(m => m.content)).toEqual(["One", "Two"]);

      preset.prompts.promptBehavior.includeNewChatPromptInHistory = false;
      const untagged = await assemblePrompt({ userId: USER_ID, chatId: chat.id, generationType: "normal", presetOverride: preset });
      expect(untagged.messages.map(m => m.content)).not.toContain("");
    });

    test("routes preset utility and prefill strings to owner while keeping host promptBias native", async () => {
      const seenHints: Array<{ template: string; sourceHint?: string }> = [];
      registerOwner(async (ctx) => {
        seenHints.push({ template: ctx.template, sourceHint: ctx.sourceHint });
        return `OWNED(${ctx.template})`;
      });

      const character = createCharacter(USER_ID, { name: "Mira" });
      createPersona(USER_ID, { name: "Alex", is_default: true });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(
        chat.id,
        { is_user: false, name: "Mira", content: "Opening line", extra: { greeting: true } },
        USER_ID,
      );

      // Host setting promptBias should stay native (not dispatched to preset owner)
      putSetting(USER_ID, "promptBias", "HostBias {{user}} ");

      const preset = createPreset(USER_ID, {
        name: "Owned Utility Strings",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompts: {
          promptBehavior: {
            newChatPrompt: "Start {{slot}}",
            emptySendNudge: "Nudge {{user}}",
          },
          completionSettings: {
            assistantPrefill: "Prefill {{slot}}",
          },
        },
        prompt_order: [
          block({ id: "hist", marker: "chat_history", name: "History" }),
        ],
      });

      const assembled = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: false,
        skipPromptRegex: true,
      });

      expect(seenHints).toEqual([
        { template: "Start {{slot}}", sourceHint: "prompt_source:preset_setting" },
        { template: "Nudge {{user}}", sourceHint: "prompt_source:preset_setting" },
        { template: "Prefill {{slot}}", sourceHint: "prompt_source:preset_setting" },
      ]);
      expect(assembled.messages.map((m) => m.content)).toEqual([
        "OWNED(Start {{slot}})",
        "Opening line",
        "OWNED(Nudge {{user}})",
        "HostBias Alex OWNED(Prefill {{slot}})",
      ]);
    });

    test("fails assemblePrompt loudly if owned preset extension is inactive", async () => {
      const character = createCharacter(USER_ID, { name: "Mira" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "Hello" }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Missing Owner Preset",
        provider: "openai",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompt_order: [
          block({ id: "main", content: "Hello" }),
          block({ id: "hist", marker: "chat_history" }),
        ],
      });

      await expect(
        assemblePrompt({
          userId: USER_ID,
          chatId: chat.id,
          generationType: "normal",
          presetOverride: preset,
          macroCommit: false,
          skipPromptRegex: true,
        }),
      ).rejects.toThrow(PresetPromptOwnerError);
    });

    test("generate.service short-circuits worker fallback on PresetPromptOwnerError and OwnedMacroResultError without retrying in-process", async () => {
      const character = createCharacter(USER_ID, { name: "Mira" });
      const chat = createChat(USER_ID, { character_id: character.id });
      createMessage(chat.id, { is_user: true, name: "User", content: "Hello" }, USER_ID);
      const connection = await createConnection(USER_ID, {
        name: "Worker Short-Circuit Test",
        provider: "custom",
        model: "test-model",
        api_url: "https://example.test",
      });
      const preset = createPreset(USER_ID, {
        name: "Owned Worker Error Preset",
        provider: "custom",
        metadata: { [OWNER_ID]: { prompt_owner: true } },
        prompt_order: [
          block({ id: "main", content: "Hello" }),
          block({ id: "hist", marker: "chat_history" }),
        ],
      });

      const canUseSpy = spyOn(assemblyWorker, "canUsePromptAssemblyWorker").mockReturnValue(true);
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
      cleanups.push(() => {
        canUseSpy.mockRestore();
        warnSpy.mockRestore();
        stopGenerationSweep();
      });

      for (const workerErr of [
        new PresetPromptOwnerError("owner disabled"),
        new OwnedMacroResultError(OWNER_ID, "syntax failure"),
      ]) {
        const workerCallSpy = spyOn(assemblyWorker, "assemblePromptInWorker").mockRejectedValueOnce(workerErr);
        try {
          await expect(
            dryRunGeneration({
              userId: USER_ID,
              chat_id: chat.id,
              connection_id: connection.id,
              preset_id: preset.id,
              force_preset_id: true,
            }),
          ).rejects.toThrow(workerErr.message);
          expect(workerCallSpy).toHaveBeenCalledTimes(1);
          expect(
            warnSpy.mock.calls.some((args) =>
              String(args[0] ?? "").includes("Prompt assembly worker failed; falling back"),
            ),
          ).toBe(false);
        } finally {
          workerCallSpy.mockRestore();
        }
      }
    });

    test("unowned presets remain completely unchanged even when an owned-source extension is registered", async () => {
      let ownedCalls = 0;
      registerOwner(async (ctx) => {
        if (ctx.sourceOwner) {
          ownedCalls++;
          return "SHOULD NOT RUN";
        }
        return undefined;
      });

      const character = createCharacter(USER_ID, {
        name: "Elara",
        system_prompt: "Card sys for {{char}}",
        post_history_instructions: "Card PHI for {{char}}",
      });
      createPersona(USER_ID, { name: "Sam", is_default: true });
      const chat = createChat(USER_ID, {
        character_id: character.id,
        metadata: {
          authors_note: { content: "Note for {{user}}", depth: 0, role: "system" },
        },
      });
      createMessage(chat.id, { is_user: true, name: "Sam", content: "Hello" }, USER_ID);

      const preset = createPreset(USER_ID, {
        name: "Unowned Native Preset",
        provider: "openai",
        prompts: { promptBehavior: { emptySendNudge: "" } },
        prompt_order: [
          block({ id: "main", content: "  Hi {{user}}\n\n\nEnd  " }),
          block({ id: "hist", marker: "chat_history" }),
        ],
      });

      const assembled = await assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: "normal",
        presetOverride: preset,
        macroCommit: false,
        skipPromptRegex: true,
      });

      expect(ownedCalls).toBe(0);
      expect(assembled.messages.map((m) => m.content)).toEqual([
        "Card sys for Elara",
        "Hi Sam\n\nEnd",
        "Hello",
        "Note for Sam",
        "Card PHI for Elara",
      ]);
    });
  });
});
