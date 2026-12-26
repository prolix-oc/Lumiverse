import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { join } from "node:path";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { initMacros } from "../macros";
import * as charactersSvc from "../services/characters.service";
import * as connectionsSvc from "../services/connections.service";
import * as personasSvc from "../services/personas.service";
import * as presetsSvc from "../services/presets.service";
import { macroInterceptorChain, type MacroInterceptorCtx } from "../spindle/macro-interceptor";
import type { PromptBlock } from "../types/preset";
import { createChat, createMessage, getChat } from "../services/chats.service";
import { createEntry, createWorldBook } from "../services/world-books.service";
import { worldInfoInterceptorChain } from "../spindle/world-info-interceptor";
import { setCharacterWorldBookIds } from "../utils/character-world-books";
import { macrosRoutes } from "./macros.routes";

const USER_ID = "macros-route-owned-user";
const OWNER_ID = "org.example.cbs-preview";

const app = new Hono();
app.use("*", async (c, next) => {
  c.set("userId", USER_ID);
  await next();
});
app.route("/macros", macrosRoutes);

function makeBlock(overrides: Partial<PromptBlock> = {}): PromptBlock {
  return {
    id: "blk-1",
    name: "Description",
    content: "",
    role: "system",
    enabled: true,
    position: "pre_history",
    depth: 0,
    marker: "char_description",
    isLocked: false,
    color: null,
    injectionTrigger: [],
    group: null,
    ...overrides,
  };
}

describe("macrosRoutes owned preset preview routing", () => {
  const cleanups: Array<() => void> = [];

  beforeEach(async () => {
    closeDatabase();
    initDatabase(":memory:");
    getDb().run("PRAGMA foreign_keys = OFF");
    getDb().run(await Bun.file(join(import.meta.dir, "../db/baseline.sql")).text());
    initMacros();
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    closeDatabase();
  });

  test("standalone macro resolves use the explicitly selected connection", async () => {
    await connectionsSvc.createConnection(USER_ID, {
      name: "Default", provider: "openai", model: "default-model", is_default: true,
    });
    const selected = await connectionsSvc.createConnection(USER_ID, {
      name: "Selected", provider: "openai", model: "selected-model",
    });

    const resolve = async (path: string, body: object) => {
      const response = await app.request(`/macros/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await resolve("resolve", { template: "{{model}}" })).toMatchObject({ text: "default-model" });
    expect(await resolve("resolve", { template: "{{model}}", connection_id: selected.id }))
      .toMatchObject({ text: "selected-model" });
    expect(await resolve("resolve-batch", { templates: { model: "{{model}}" }, connection_id: selected.id }))
      .toMatchObject({ resolved: { model: "selected-model" } });
  });

  test("only the owner receives stored and unsaved preview variables before lore selection", async () => {
    const book = createWorldBook(USER_ID, { name: "Preview" });
    const row = createEntry(USER_ID, book.id, { constant: true, content: "live" })!;
    const character = charactersSvc.createCharacter(USER_ID, {
      name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = createChat(USER_ID, { character_id: character.id });
    const persona = personasSvc.createPersona(USER_ID, { name: "Harper", description: "Visitor" });
    await connectionsSvc.createConnection(USER_ID, { name: "Default", provider: "openai", model: "default", is_default: true });
    const selected = await connectionsSvc.createConnection(USER_ID, { name: "Selected", provider: "openai", model: "chosen" });
    const toggle = makeBlock({ marker: "category", variables: [
      { id: "v", type: "switch", name: "toggle_show", label: "Show", defaultValue: 0 },
    ] });
    const preset = presetsSvc.createPreset(USER_ID, {
      name: "Preview", provider: "openai", prompt_order: [toggle],
      metadata: { [OWNER_ID]: { prompt_owner: true, defaultVariables: "mood=calm" },
        other: { enabled: true }, promptVariables: { [toggle.id]: { toggle_show: 1 } } },
    });
    const seen: unknown[] = [];
    const others: unknown[] = [];
    cleanups.push(worldInfoInterceptorChain.register({
      extensionId: "observe", extensionIdentifier: "other", priority: 90, userId: USER_ID,
      handler: async ctx => { others.push(ctx.ownedPreset); },
    }));
    cleanups.push(worldInfoInterceptorChain.register({
      extensionId: "install-preview", extensionIdentifier: OWNER_ID, priority: 100, userId: USER_ID,
      handler: async ctx => {
        seen.push(ctx.ownedPreset);
        if (!ctx.ownedPreset?.promptVariables.toggle_show) return { disabled: [row.id] };
      },
    }));
    cleanups.push(macroInterceptorChain.register({
      extensionId: "install-preview", extensionIdentifier: OWNER_ID, handlesOwnedSources: true,
      userId: USER_ID, priority: 100, handler: async ctx => {
        const entries = ctx.env.extra.activatedWorldInfoEntries as unknown[];
        return String((ctx.env.extra.promptVariables as any).toggle_show) + "/" + entries.length;
      },
    }));
    const resolve = async (batch: boolean, off: boolean) => {
      const response = await app.request("/macros/" + (batch ? "resolve-batch" : "resolve"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat.id, preset_id: preset.id, persona_id: persona.id,
          ...(off ? { connection_id: selected.id } : {}),
          ...(batch ? { templates: { a: "a" } } : { template: "a" }),
          ...(off ? { prompt_blocks: [toggle], prompt_variables: { [toggle.id]: { toggle_show: 0 } } } : {}),
        }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await resolve(false, false)).toMatchObject({ text: "1/1" });
    expect(await resolve(true, true)).toMatchObject({ resolved: { a: "0/0" } });
    expect(await resolve(false, false)).toMatchObject({ text: "1/1" });
    expect(others).toEqual([undefined, undefined, undefined]);
    expect(seen).toEqual([1, 0, 1].map(toggle_show => ({
      id: preset.id, metadata: { prompt_owner: true, defaultVariables: "mood=calm" },
      promptVariables: { toggle_show }, promptVariableDefaults: { toggle_show: 0 },
      userName: "Harper", personaText: "Visitor", charName: "Guide", model: toggle_show ? "default" : "chosen",
    })));
  });

  test("single and batch previews use the current activated lore without persisting a query", async () => {
    const book = createWorldBook(USER_ID, { name: "Preview" });
    createEntry(USER_ID, book.id, { key: ["dragon"], content: "live", sticky: 3 });
    createEntry(USER_ID, book.id, { key: ["absent"], content: "inactive" });
    const character = charactersSvc.createCharacter(USER_ID, {
      name: "Guide", extensions: setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = createChat(USER_ID, { character_id: character.id });
    const preset = presetsSvc.createPreset(USER_ID, {
      name: "Preview", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
    });
    const purposes: unknown[] = [];
    cleanups.push(worldInfoInterceptorChain.register({
      extensionId: "observe", priority: 100, userId: USER_ID,
      handler: async ctx => { purposes.push(ctx.purpose); },
    }));
    cleanups.push(macroInterceptorChain.register({
      extensionId: "install-preview", extensionIdentifier: OWNER_ID, handlesOwnedSources: true,
      userId: USER_ID, priority: 100, handler: async ctx => {
        const entries = ctx.env.extra.activatedWorldInfoEntries as { content: string }[] | undefined;
        return entries ? "[" + entries.map(e => e.content).join(",") + "]" : "missing snapshot";
      },
    }));
    const resolve = async (path: string, body: object) => {
      const response = await app.request("/macros/" + path, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat.id, preset_id: preset.id, ...body }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await resolve("resolve", { template: "first" })).toMatchObject({ text: "[]" });
    createMessage(chat.id, { is_user: true, name: "User", content: "dragon" }, USER_ID);
    expect(await resolve("resolve-batch", { templates: { a: "a", b: "b" } }))
      .toMatchObject({ resolved: { a: "[live]", b: "[live]" } });
    expect(purposes).toEqual(["query", "query"]);
    expect(getChat(USER_ID, chat.id)?.metadata.wi_state).toBeUndefined();
  });

  test("single and batch previews stop before evaluation on an owner lore error", async () => {
    const character = charactersSvc.createCharacter(USER_ID, { name: "Guide" });
    const chat = createChat(USER_ID, { character_id: character.id });
    const preset = presetsSvc.createPreset(USER_ID, {
      name: "Owned", provider: "openai", metadata: { [OWNER_ID]: { prompt_owner: true } },
    });
    cleanups.push(worldInfoInterceptorChain.register({
      extensionId: "install-preview", extensionIdentifier: OWNER_ID, priority: 100, userId: USER_ID,
      handler: async () => { throw new Error("selection failed"); },
    }));
    let evaluated = false;
    cleanups.push(macroInterceptorChain.register({
      extensionId: "install-preview", extensionIdentifier: OWNER_ID, handlesOwnedSources: true,
      userId: USER_ID, priority: 100, handler: async ctx => { evaluated = true; return ctx.template; },
    }));
    for (const path of ["resolve", "resolve-batch"]) {
      const response = await app.request("/macros/" + path, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat.id, preset_id: preset.id, template: "a", templates: { a: "a" } }),
      });
      expect(response.status).toBe(500);
      expect((await response.json()).error).toContain("selection failed");
    }
    expect(evaluated).toBe(false);
  });

  test("POST /macros/resolve routes owned presets including empty templates and preserves whitespace", async () => {
    const seen: MacroInterceptorCtx[] = [];
    cleanups.push(
      macroInterceptorChain.register({
        extensionId: "install-preview",
        extensionIdentifier: OWNER_ID,
        handlesOwnedSources: true,
        userId: USER_ID,
        priority: 100,
        handler: async (ctx) => {
          seen.push(ctx);
          if (ctx.template === "whitespace") return "   \n  ";
          return `  OWNED(${ctx.template})[${ctx.env.promptBlock?.marker ?? "none"}]\n\n\n{{slot}}  `;
        },
      }),
    );

    const char = charactersSvc.createCharacter(USER_ID, { name: "Kira" });
    const preset = presetsSvc.createPreset(USER_ID, {
      name: "Owned Preview",
      provider: "openai",
      metadata: {
        [OWNER_ID]: { prompt_owner: true, format: "test" },
        otherExtension: { format: "other" },
      },
    });

    // Empty template + trim:true still dispatches to owner and preserves whitespace/literal {{slot}}
    const res1 = await app.request("http://localhost/macros/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        template: "",
        preset_id: preset.id,
        character_id: char.id,
        prompt_blocks: [makeBlock()],
        prompt_block_id: "blk-1",
        trim: true,
      }),
    });
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.text).toBe("  OWNED()[char_description]\n\n\n{{slot}}  ");
    expect(seen).toHaveLength(1);
    expect(seen[0].commit).toBe(false);
    expect(seen[0].env.commit).toBe(false);
    expect(seen[0].phase).toBe("prompt");
    expect(seen[0].sourceHint).toBe("prompt_source:preset_block");
    expect(seen[0].env.extra.presetMetadata).toEqual({ [OWNER_ID]: { prompt_owner: true, format: "test" } });
    expect(seen[0].assemblyId).toBeTruthy();
    expect(seen[0].env.promptBlock).toEqual({
      id: "blk-1",
      name: "Description",
      marker: "char_description",
      role: "system",
      position: "pre_history",
      depth: 0,
    });

    // Whitespace-only owned output drops to "" when trim:true
    const res2 = await app.request("http://localhost/macros/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        template: "whitespace",
        preset_id: preset.id,
        trim: true,
      }),
    });
    expect(res2.status).toBe(200);
    expect((await res2.json()).text).toBe("");
  });

  test("POST /macros/resolve returns 400 when owned preset owner is inactive and 500 when owner throws", async () => {
    const preset = presetsSvc.createPreset(USER_ID, {
      name: "Inactive Owner Preset",
      provider: "openai",
      metadata: { [OWNER_ID]: { prompt_owner: true } },
    });

    const inactiveRes = await app.request("http://localhost/macros/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: "hi", preset_id: preset.id }),
    });
    expect(inactiveRes.status).toBe(400);
    expect((await inactiveRes.json()).error).toContain(OWNER_ID);

    cleanups.push(
      macroInterceptorChain.register({
        extensionId: "install-preview-fail",
        extensionIdentifier: OWNER_ID,
        handlesOwnedSources: true,
        userId: USER_ID,
        priority: 100,
        handler: async () => {
          throw new Error("preview eval crashed");
        },
      }),
    );

    const crashRes = await app.request("http://localhost/macros/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: "hi", preset_id: preset.id }),
    });
    expect(crashRes.status).toBe(500);
    expect((await crashRes.json()).error).toContain("preview eval crashed");
  });

  test("POST /macros/resolve-batch shares assemblyId across owned preset templates and keeps unowned presets native", async () => {
    const assemblyIds: Array<string | undefined> = [];
    const commits: boolean[] = [];
    cleanups.push(
      macroInterceptorChain.register({
        extensionId: "install-batch",
        extensionIdentifier: OWNER_ID,
        handlesOwnedSources: true,
        userId: USER_ID,
        priority: 100,
        handler: async (ctx) => {
          if (ctx.sourceOwner?.extensionIdentifier !== OWNER_ID) return undefined;
          assemblyIds.push(ctx.assemblyId);
          commits.push(ctx.commit);
          return `B:${ctx.template}`;
        },
      }),
    );

    const ownedPreset = presetsSvc.createPreset(USER_ID, {
      name: "Owned Batch",
      provider: "openai",
      metadata: { [OWNER_ID]: { prompt_owner: true } },
    });
    const batchRes = await app.request("http://localhost/macros/resolve-batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        preset_id: ownedPreset.id,
        templates: { a: "one", b: "" },
      }),
    });
    expect(batchRes.status).toBe(200);
    expect((await batchRes.json()).resolved).toEqual({ a: "B:one", b: "B:" });
    expect(assemblyIds).toHaveLength(2);
    expect(assemblyIds[0]).toBeTruthy();
    expect(assemblyIds[0]).toBe(assemblyIds[1]);
    expect(commits).toEqual([false, false]);

    // Unowned preset stays completely native
    personasSvc.createPersona(USER_ID, { name: "Robin", is_default: true });
    const nativePreset = presetsSvc.createPreset(USER_ID, {
      name: "Native",
      provider: "openai",
    });
    const nativeRes = await app.request("http://localhost/macros/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        preset_id: nativePreset.id,
        template: "  Hi {{user}}\n\n\nBye  ",
        trim: true,
      }),
    });
    expect(nativeRes.status).toBe(200);
    expect((await nativeRes.json()).text).toBe("Hi Robin\n\nBye");
  });
});
