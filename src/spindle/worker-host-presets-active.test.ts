import { afterEach, expect, spyOn, test } from "bun:test";
import { closeDatabase, initDatabase } from "../db/connection";
import { addPromptBlockToStash } from "../services/prompt-stash.service";
import { createPreset, getPreset } from "../services/presets.service";
import type { PromptBlock } from "../types/preset";
import * as presetProfiles from "../services/preset-profiles.service";
import { WorkerHostStateApi } from "./worker-host-state-api";

let resolveSpy: ReturnType<typeof spyOn> | undefined;
afterEach(() => resolveSpy?.mockRestore());

function createApi(allow: boolean) {
  const responses: Array<{ requestId: string; result?: any; error?: string }> = [];
  const api = new WorkerHostStateApi({
    getChatOwnerId: () => "owner",
    enforceScopedUser: (id) => { if (id !== "owner") throw new Error("Wrong user"); },
    resolveEffectiveUserId: (id) => id ?? "owner",
    hasPermission: () => allow,
    postResponse: (message) => responses.push(message),
  });
  return { api, responses };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("preset upgrades carry native placement bindings and stash links by ID without editing shared payloads", async () => {
  const db = initDatabase(":memory:");
  try {
    db.run("PRAGMA foreign_keys = OFF");
    db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
    const shared: PromptBlock = {
      id: "shared", name: "Shared", content: "original", role: "system",
      enabled: true, position: "pre_history", depth: 0, marker: null, isLocked: false,
      color: null, injectionTrigger: [], group: null,
    };
    const stash = addPromptBlockToStash("owner", shared);
    const binding = { variableId: "var", options: { a: { position: "in_history", role: "user", depth: 2 } } };
    const preset = createPreset("owner", {
      name: "Related slots", provider: "loom",
      prompt_order: [{ ...shared, stashId: stash.id }, { ...shared, id: "bound", placementBinding: binding }],
    });
    const { api, responses } = createApi(true);
    const update = (revision: number, sharedContent: string) => {
      api.dispatch({ type: "presets_update", requestId: "upgrade", presetId: preset.id, input: {
        expected_cache_revision: revision, preserve_block_links: true,
        prompt_order: [{ ...shared, id: "bound", content: "verbatim" }, { ...shared, content: sharedContent }],
      } });
      return responses.at(-1)!;
    };
    const first = update(preset.cache_revision!, shared.content);
    expect(first.error).toBeUndefined();
    const saved = getPreset("owner", preset.id)!;
    expect(saved.prompt_order[0]).toMatchObject({ content: "verbatim", placementBinding: binding });
    expect(saved.prompt_order[1]).toMatchObject({ stashId: stash.id, content: shared.content });
    expect(update(saved.cache_revision!, "edited").error).toContain("shared");
    expect(getPreset("owner", preset.id)!.cache_revision).toBe(saved.cache_revision);
    expect(update(preset.cache_revision!, shared.content).error).toMatchObject({ code: "PRESET_REVISION_CONFLICT" });
  } finally {
    closeDatabase();
  }
});

test("presets.getActive requires the presets permission", async () => {
  resolveSpy = spyOn(presetProfiles, "resolveActivePreset");
  const { api, responses } = createApi(false);
  expect(api.dispatch({ type: "presets_get_active", requestId: "denied", chatId: "chat-1" })).toBe(true);
  await settle();
  expect(responses[0].error).toContain("presets");
  expect(resolveSpy).not.toHaveBeenCalled();
});

test("presets.getActive returns the resolved preset, scope and block states", async () => {
  resolveSpy = spyOn(presetProfiles, "resolveActivePreset").mockResolvedValue({
    preset_id: "preset-2",
    binding: { preset_id: "preset-2", block_states: { a: false }, captured_at: 1 },
    source: "chat",
    source_id: "chat-1",
  });
  const { api, responses } = createApi(true);
  api.dispatch({ type: "presets_get_active", requestId: "ok", chatId: "chat-1" });
  await settle();
  expect(resolveSpy).toHaveBeenCalledWith("owner", "chat-1");
  expect(responses[0].result).toEqual({
    preset_id: "preset-2", source: "chat", source_id: "chat-1", block_states: { a: false },
  });
});

test("presets.getActive reports unknown chats and other users", async () => {
  resolveSpy = spyOn(presetProfiles, "resolveActivePreset").mockResolvedValue(null);
  const { api, responses } = createApi(true);
  api.dispatch({ type: "presets_get_active", requestId: "missing", chatId: "missing" });
  api.dispatch({ type: "presets_get_active", requestId: "foreign", chatId: "chat-1", userId: "other" });
  await settle();
  expect(responses.find((r) => r.requestId === "missing")?.error).toBe("Chat not found");
  expect(responses.find((r) => r.requestId === "foreign")?.error).toBe("Wrong user");
});
