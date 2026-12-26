import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { createPreset, getPreset, updatePreset } from "../services/presets.service";
import { createRegexScript, getRegexScript, getRegexScriptsByPresetId } from "../services/regex-scripts.service";
import { validateInstallPresetPayload } from "./payload-validation";
import { installPreset as installPresetForUser, type InstallPresetDependencies } from "./installer";
import type { InstallPresetPayload } from "./types";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";

const USER_ID = "owner-1";
const TENANT_USER_ID = "tenant-1";

function installPreset(
  requestId: string,
  payload: InstallPresetPayload,
  userId = USER_ID,
  dependencies: InstallPresetDependencies = {},
) {
  return installPresetForUser(requestId, userId, payload, dependencies);
}

function initInstallerTestDb(): void {
  closeDatabase();
  initDatabase(":memory:");
  const db = getDb();
  db.run(`CREATE TABLE "user" (
    id TEXT PRIMARY KEY,
    createdAt INTEGER NOT NULL
  )`);
  db.run(`INSERT INTO "user" (id, createdAt) VALUES (?, ?)` , [USER_ID, 1]);
  db.run(`INSERT INTO "user" (id, createdAt) VALUES (?, ?)` , [TENANT_USER_ID, 2]);
  db.run(`CREATE TABLE presets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    parameters TEXT NOT NULL DEFAULT '{}',
    prompt_order TEXT NOT NULL DEFAULT '[]',
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    prompts TEXT NOT NULL DEFAULT '{}',
    user_id TEXT,
    engine TEXT NOT NULL DEFAULT 'classic',
    cache_revision INTEGER NOT NULL DEFAULT 0
  )`);
  db.run(`CREATE TABLE settings (
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    user_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (key, user_id)
  )`);
  db.run(`CREATE TABLE regex_scripts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    script_id TEXT NOT NULL DEFAULT '',
    find_regex TEXT NOT NULL,
    replace_string TEXT NOT NULL DEFAULT '',
    actions TEXT NOT NULL DEFAULT '[]',
    flags TEXT NOT NULL DEFAULT 'gi',
    placement TEXT NOT NULL,
    scope TEXT NOT NULL,
    scope_id TEXT,
    target TEXT NOT NULL,
    min_depth INTEGER,
    max_depth INTEGER,
    trim_strings TEXT NOT NULL,
    run_on_edit INTEGER NOT NULL DEFAULT 0,
    substitute_macros TEXT NOT NULL DEFAULT 'none',
    disabled INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    folder TEXT NOT NULL DEFAULT '',
    pack_id TEXT,
    preset_id TEXT,
    character_id TEXT,
    owner_extension_identifier TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.run(`CREATE UNIQUE INDEX idx_regex_scripts_script_id
    ON regex_scripts(user_id, script_id)
    WHERE script_id != ''`);
}

function installPayload(
  presetId: string,
  preset: Record<string, unknown>,
): InstallPresetPayload {
  return {
    source: "lumihub",
    presetId,
    presetName: "Hub preset",
    presetVersion: "1.0.0",
    presetCreator: "creator",
    presetSlug: "creator/hub-preset",
    presetData: {
      type: "lumiverse_preset",
      preset,
    },
  };
}

beforeEach(initInstallerTestDb);
afterEach(() => closeDatabase());

describe("LumiHub preset installer metadata", () => {
  test("announces a newly installed preset once", async () => {
    const announced: string[] = [];
    const off = eventBus.on(EventType.PRESET_CHANGED, ({ payload }) => { announced.push(payload.id); });
    try {
      const result = await installPreset("request-announce", installPayload("hub-announce", {
        name: "Announced preset",
        blocks: [],
      }));

      // Listeners are called on a later timer tick.
      await Bun.sleep(5);

      expect(result.success).toBe(true);
      expect(announced).toEqual([result.presetId!]);
    } finally {
      off();
    }
  });

  test("imports a cover URL embedded in the preset payload", async () => {
    const result = await installPreset("request-cover", installPayload("hub-cover", {
      name: "Covered preset",
      blocks: [],
      coverUrl: "https://cdn.example.test/cover.webp",
    }));

    expect(result.success).toBe(true);
    expect(getPreset(USER_ID, result.presetId!)?.metadata.coverUrl).toBe("https://cdn.example.test/cover.webp");
  });

  test("keeps older bundled regexes disabled without touching a same-named local folder", async () => {
    const firstPayload = installPayload("hub-regex-history", {
      name: "Hub preset",
      presetVersion: "1.0.0",
      blocks: [],
    });
    firstPayload.presetData.regex_scripts = [{
      name: "Bundled v1",
      find_regex: "v1",
      disabled: false,
    }];
    const first = await installPreset("request-regex-v1", firstPayload);
    expect(first.success).toBe(true);

    const local = createRegexScript(USER_ID, {
      name: "Local same-folder regex",
      find_regex: "local",
      folder: "Hub preset",
      disabled: false,
    });
    expect(typeof local).not.toBe("string");

    const secondPayload = installPayload("hub-regex-history", {
      name: "Hub preset",
      presetVersion: "2.0.0",
      blocks: [],
    });
    secondPayload.presetVersion = "2.0.0";
    secondPayload.presetData.regex_scripts = [{
      name: "Bundled v2",
      find_regex: "v2",
      folder: "Hub preset",
      disabled: false,
    }];
    const second = await installPreset("request-regex-v2", secondPayload);
    expect(second.success).toBe(true);
    expect(second.presetId).toBe(first.presetId);

    const bundled = getRegexScriptsByPresetId(USER_ID, first.presetId!);
    const v1 = bundled.find((script) => script.metadata._lumiverse_lumihub_preset?.version === "1.0.0");
    const v2 = bundled.find((script) => script.metadata._lumiverse_lumihub_preset?.version === "2.0.0");
    expect(v1).toMatchObject({ disabled: true, folder: "Hub preset · v1.0.0" });
    expect(v2).toMatchObject({ disabled: true, folder: "Hub preset · LumiHub" });
    expect(getRegexScript(USER_ID, (local as { id: string }).id)).toMatchObject({
      disabled: false,
      folder: "Hub preset",
      preset_id: null,
      metadata: {},
    });
  });

  test("imports and versions Illarin-packaged regexes with Illarin provenance", async () => {
    const illarinPayload = (version: string, findRegex: string): InstallPresetPayload => ({
      source: "illarin",
      presetId: "illarin-asset-1",
      presetName: "Illarin preset",
      presetVersion: version,
      presetData: {
        preset: {
          name: "Illarin preset",
          presetVersion: version,
          blocks: [],
          regex_scripts: [{
            name: `Bundled ${version}`,
            find_regex: findRegex,
            folder: "Publisher scripts",
            disabled: false,
          }],
        },
      },
    });

    const first = await installPreset("illarin-v1", illarinPayload("1.0.0", "v1"));
    expect(first.success).toBe(true);
    const local = createRegexScript(USER_ID, {
      name: "Local publisher script",
      find_regex: "local",
      folder: "Publisher scripts",
      disabled: false,
    });
    expect(typeof local).not.toBe("string");

    const second = await installPreset("illarin-v2", illarinPayload("2.0.0", "v2"));
    expect(second.success).toBe(true);
    expect(second.presetId).toBe(first.presetId);

    const preset = getPreset(USER_ID, first.presetId!);
    expect(preset?.metadata).toMatchObject({
      _lumiverse_install_source: "illarin",
      _lumiverse_illarin_asset_id: "illarin-asset-1",
      _lumiverse_preset_version: "2.0.0",
    });
    expect(preset?.metadata._lumiverse_lumihub_id).toBeUndefined();

    const bundled = getRegexScriptsByPresetId(USER_ID, first.presetId!);
    const v1 = bundled.find((script) => script.metadata._lumiverse_illarin_preset?.version === "1.0.0");
    const v2 = bundled.find((script) => script.metadata._lumiverse_illarin_preset?.version === "2.0.0");
    expect(v1).toMatchObject({
      disabled: true,
      folder: "Publisher scripts · v1.0.0",
      metadata: { _lumiverse_illarin_preset: { id: "illarin-asset-1", folderName: "Publisher scripts" } },
    });
    expect(v2).toMatchObject({
      folder: "Publisher scripts · Illarin",
      metadata: { _lumiverse_illarin_preset: { id: "illarin-asset-1", folderName: "Publisher scripts" } },
    });
    expect(getRegexScript(USER_ID, (local as { id: string }).id)).toMatchObject({
      disabled: false,
      folder: "Publisher scripts",
      preset_id: null,
      metadata: {},
    });
  });

  test("marks Illarin-installed sealed blocks as protected remote content", async () => {
    const result = await installPreset("illarin-sealed", {
      source: "illarin",
      presetId: "illarin-sealed-asset",
      presetName: "Illarin sealed preset",
      presetVersion: "3.0.0",
      presetData: {
        preset: {
          name: "Illarin sealed preset",
          blocks: [{
            id: "publisher-instructions",
            name: "Publisher instructions",
            content: "private Illarin content",
            sealed: true,
            sealedKey: "publisher.instructions",
          }],
        },
      },
    });

    expect(result.success).toBe(true);
    expect(getPreset(USER_ID, result.presetId!)?.prompt_order[0]).toMatchObject({
      content: "private Illarin content",
      sealed: true,
      sealedKey: "publisher.instructions",
      sealedSource: "illarin",
      sealedOriginPresetId: "illarin-sealed-asset",
      sealedOriginVersion: "3.0.0",
    });
  });

  test("fails an Illarin install when its packaged regex set is incomplete", async () => {
    const result = await installPreset("illarin-invalid-regex", {
      source: "illarin",
      presetId: "illarin-asset-invalid",
      presetName: "Broken Illarin preset",
      presetVersion: "1.0.0",
      presetData: {
        preset: {
          name: "Broken Illarin preset",
          presetVersion: "1.0.0",
          blocks: [],
          regex_scripts: [null],
        },
      },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Illarin preset regex import was incomplete");
  });

  test("preserves internal passthrough metadata on create and serialized metadata on update", async () => {
    const first = await installPreset("request-1", installPayload("hub-1", {
      name: "Hub preset",
      blocks: [],
      source: { kind: "loom" },
      description: "Native description",
      passthroughMetadata: {
        agentic_preset_composer: { mode: "single", revision: 1 },
        unrelated_extension: { enabled: true },
        source: { attempted: "override" },
        description: "attempted override",
        _lumiverse_lumihub_id: "attempted override",
      },
    }));

    expect(first.success).toBe(true);
    expect(first.presetId).toBeString();
    const created = getPreset(USER_ID, first.presetId!);
    expect(created?.metadata).toMatchObject({
      agentic_preset_composer: { mode: "single", revision: 1 },
      unrelated_extension: { enabled: true },
      source: { kind: "loom" },
      description: "Native description",
      _lumiverse_lumihub_id: "hub-1",
      _lumiverse_install_source: "lumihub",
    });

    const second = await installPreset("request-2", installPayload("hub-1", {
      name: "Hub preset updated",
      blocks: [],
      source: { kind: "loom-updated" },
      description: "Native updated description",
      metadata: {
        agentic_preset_composer: { mode: "parallel", revision: 2 },
        unrelated_extension: { enabled: false, revision: 2 },
        _lumiverse_lumihub_id: "attempted override",
        description: "attempted override",
      },
    }));

    expect(second.success).toBe(true);
    expect(second.presetId).toBe(first.presetId);
    const updated = getPreset(USER_ID, first.presetId!);
    expect(updated?.name).toBe("Hub preset updated");
    expect(updated?.metadata).toMatchObject({
      agentic_preset_composer: { mode: "parallel", revision: 2 },
      unrelated_extension: { enabled: false, revision: 2 },
      source: { kind: "loom-updated" },
      description: "Native updated description",
      _lumiverse_lumihub_id: "hub-1",
      _lumiverse_install_source: "lumihub",
    });
  });

  test("preserves a locally-added passthrough key when an update omits it", async () => {
    const first = await installPreset("request-3", installPayload("hub-3", {
      name: "Hub preset",
      blocks: [],
      passthroughMetadata: {
        agentic_preset_composer: { mode: "parallel", graph: true },
      },
    }));
    expect(first.success).toBe(true);

    const updated = await installPreset("request-4", installPayload("hub-3", {
      name: "Hub preset update",
      blocks: [],
      metadata: {
        unrelated_extension: { retained: true },
      },
    }));
    expect(updated.success).toBe(true);
    const saved = getPreset(USER_ID, first.presetId!);
    expect(saved?.metadata).toMatchObject({
      agentic_preset_composer: { mode: "parallel", graph: true },
      unrelated_extension: { retained: true },
    });
  });

  test("rejects metadata with an arbitrary prototype", () => {
    const metadata = Object.create({ inherited: true }) as Record<string, unknown>;
    metadata.agentic_preset_composer = { mode: "single" };
    const validation = validateInstallPresetPayload(installPayload("hub-2", {
      name: "Malformed",
      blocks: [],
      passthroughMetadata: metadata,
    }));

    expect(validation.ok).toBe(false);
    if (!validation.ok) expect(validation.error).toContain("passthroughMetadata");
  });

  test("rejects accessor-backed metadata before it can execute", async () => {
    const preset = {
      name: "Accessor-backed",
      blocks: [],
    } as Record<string, unknown>;
    Object.defineProperty(preset, "passthroughMetadata", {
      enumerable: true,
      get() {
        throw new Error("metadata getter executed");
      },
    });

    const validation = validateInstallPresetPayload(installPayload("hub-4", preset));
    expect(validation.ok).toBe(false);

    const result = await installPreset("request-5", installPayload("hub-4", preset));
    expect(result.success).toBe(false);
    expect(result.error).toContain("passthroughMetadata");
  });

  test("rejects hidden metadata serialization hooks", () => {
    const metadata = {
      agentic_preset_composer: { mode: "single" },
    };
    Object.defineProperty(metadata, "toJSON", {
      enumerable: false,
      value: () => ({ injected: true }),
    });

    const validation = validateInstallPresetPayload(installPayload("hub-5", {
      name: "Hidden hook",
      blocks: [],
      passthroughMetadata: metadata,
    }));
    expect(validation.ok).toBe(false);
  });

  test("updates the installed row while retaining user configuration", async () => {
    const first = await installPreset("request-config-1", installPayload("hub-config", {
      name: "Configurable preset",
      samplerOverrides: { enabled: true, temperature: 0.2 },
      customBody: { enabled: false, rawJson: "{}" },
      blocks: [
        {
          id: "category-old",
          name: "Old category",
          content: "",
          marker: "category",
          categoryMode: "checkbox",
        },
        {
          id: "block-1",
          name: "Original prompt",
          content: "Original content",
          group: "category-old",
          variables: [
            { id: "var-text", name: "instruction", label: "Instruction", type: "text", defaultValue: "Default" },
            { name: "legacyText", label: "Legacy text", type: "text", defaultValue: "Legacy default" },
            { id: "var-number", name: "creativity", label: "Creativity", type: "number", defaultValue: 2, min: 0, max: 10 },
            { id: "var-range", name: "window", label: "Window", type: "range", defaultValue: [10, 50], min: 0, max: 100 },
            {
              id: "var-select",
              name: "style",
              label: "Style",
              type: "select",
              defaultValue: "warm-old",
              options: [{ id: "warm-old", label: "Warm", value: "Warm style" }],
            },
            {
              id: "var-multi",
              name: "guides",
              label: "Guides",
              type: "multiselect",
              defaultValue: [],
              options: [
                { id: "concise-old", label: "Concise", value: "Be concise" },
                { id: "polite-old", label: "Polite", value: "Be polite" },
              ],
            },
            { id: "var-switch", name: "legacyToggle", label: "Toggle", type: "switch", defaultValue: 0 },
          ],
        },
      ],
      promptVariables: { "block-1": { instruction: "Publisher's saved instruction" } },
    }));
    expect(first.success).toBe(true);

    const installed = getPreset(USER_ID, first.presetId!)!;
    expect(installed.metadata.promptVariables).toEqual({});
    const userSamplerOverrides = { enabled: true, temperature: 0.83, topP: 0.91 };
    const userCustomBody = { enabled: true, rawJson: "{\"provider_setting\":true}" };
    updatePreset(USER_ID, installed.id, {
      parameters: {
        samplerOverrides: userSamplerOverrides,
        customBody: userCustomBody,
      },
      metadata: {
        ...installed.metadata,
        promptVariables: {
          "block-1": {
            instruction: "User instruction",
            legacyText: "",
            creativity: 8,
            window: [20, 80],
            style: "warm-old",
            guides: ["concise-old", "polite-old"],
            legacyToggle: 1,
          },
        },
      },
    });
    const binding = {
      preset_id: installed.id,
      block_states: { "block-1": false },
      prompt_variables: { "block-1": { creativity: 3 } },
      captured_at: 123,
    };
    getDb().query(
      "INSERT INTO settings (key, value, user_id, updated_at) VALUES (?, ?, ?, ?)",
    ).run("presetProfileDefaults:" + installed.id, JSON.stringify(binding), USER_ID, 123);

    const second = await installPreset("request-config-2", installPayload("hub-config", {
      name: "Configurable preset v2",
      samplerOverrides: { enabled: true, temperature: 0.4 },
      customBody: { enabled: false, rawJson: "{\"publisher\":true}" },
      blocks: [
        {
          id: "category-new",
          name: "Adjusted category",
          content: "",
          marker: "category",
          categoryMode: "radio",
        },
        {
          id: "block-1",
          name: "Updated prompt",
          content: "Updated content",
          group: "category-new",
          variables: [
            { id: "var-text", name: "directive", label: "Directive", type: "textarea", defaultValue: "New default" },
            { id: "var-reused-name", name: "instruction", label: "Instruction", type: "text", defaultValue: "Separate default" },
            { id: "var-legacy-text", name: "legacyText", label: "Legacy text", type: "text", defaultValue: "New legacy default" },
            { id: "var-number", name: "creativity", label: "Creativity", type: "slider", defaultValue: 2, min: 0, max: 5 },
            { id: "var-range", name: "window", label: "Window", type: "range", defaultValue: [5, 30], min: 0, max: 60 },
            {
              id: "var-select",
              name: "style",
              label: "Style",
              type: "select",
              defaultValue: "warm-new",
              options: [{ id: "warm-new", label: "Warm", value: "Warm style" }],
            },
            {
              id: "var-multi",
              name: "guides",
              label: "Guides",
              type: "multiselect",
              defaultValue: [],
              options: [{ id: "concise-new", label: "Concise", value: "Be concise" }],
            },
            {
              id: "var-switch",
              name: "mode",
              label: "Mode",
              type: "select",
              defaultValue: "default-mode",
              options: [
                { id: "default-mode", label: "Default", value: "Default" },
                { id: "publisher-mode", label: "Publisher", value: "Publisher" },
              ],
            },
          ],
        },
        {
          id: "block-2",
          name: "New prompt",
          content: "New block content",
          group: "category-new",
          variables: [
            { id: "var-new", name: "newVariable", label: "New", type: "text", defaultValue: "new" },
          ],
        },
      ],
      promptVariables: {
        "block-1": {
          directive: "Publisher instruction",
          instruction: "Publisher instruction under the reused name",
          legacyText: "Publisher legacy text",
          creativity: 2,
          window: [5, 30],
          style: "warm-new",
          guides: [],
          mode: "publisher-mode",
        },
        "block-2": { newVariable: "Publisher new value" },
      },
    }));

    expect(second.success).toBe(true);
    expect(second.presetId).toBe(first.presetId);
    const updated = getPreset(USER_ID, first.presetId!)!;
    expect(updated.name).toBe("Configurable preset v2");
    expect(updated.parameters).toEqual({
      samplerOverrides: userSamplerOverrides,
      customBody: userCustomBody,
    });
    expect(updated.prompt_order.map((block) => ({
      id: block.id,
      name: block.name,
      content: block.content,
      group: block.group,
      categoryMode: block.categoryMode,
    }))).toEqual([
      { id: "category-new", name: "Adjusted category", content: "", group: undefined, categoryMode: "radio" },
      { id: "block-1", name: "Updated prompt", content: "Updated content", group: "category-new", categoryMode: undefined },
      { id: "block-2", name: "New prompt", content: "New block content", group: "category-new", categoryMode: undefined },
    ]);
    expect(updated.metadata.promptVariables).toEqual({
      "block-1": {
        directive: "User instruction",
        legacyText: "",
        creativity: 5,
        window: [20, 60],
        style: "warm-new",
        guides: ["concise-new"],
      },
    });
    expect(updated.prompt_order[2].variables[0].defaultValue).toBe("new");
    const savedBinding = getDb().query(
      "SELECT value FROM settings WHERE key = ? AND user_id = ?",
    ).get("presetProfileDefaults:" + installed.id, USER_ID) as { value: string };
    expect(JSON.parse(savedBinding.value)).toEqual(binding);
  });

  test("uses the manifest slug to update a LumiHub install whose Hub id changed", async () => {
    const first = await installPreset("request-identity-1", installPayload("old-hub-id", {
      name: "Hub preset",
      blocks: [],
    }));
    expect(first.success).toBe(true);

    const second = await installPreset("request-identity-2", installPayload("new-hub-id", {
      name: "Hub preset migrated",
      blocks: [],
    }));

    expect(second.success).toBe(true);
    expect(second.presetId).toBe(first.presetId);
    expect(getPreset(USER_ID, first.presetId!)?.metadata._lumiverse_lumihub_id).toBe("new-hub-id");
    const count = getDb().query("SELECT COUNT(*) AS count FROM presets WHERE user_id = ?").get(USER_ID) as { count: number };
    expect(count.count).toBe(1);
  });

  test("does not claim a local preset that happens to share the manifest slug", async () => {
    const local = createPreset(USER_ID, {
      name: "Local lookalike",
      provider: "loom",
      metadata: {
        _lumiverse_install_source: "local",
        _lumiverse_preset_slug: "creator/hub-preset",
      },
    });

    const installed = await installPreset("request-local-lookalike", installPayload("hub-lookalike", {
      name: "Hub preset",
      blocks: [],
    }));

    expect(installed.success).toBe(true);
    expect(installed.presetId).not.toBe(local.id);
    const count = getDb().query("SELECT COUNT(*) AS count FROM presets WHERE user_id = ?").get(USER_ID) as { count: number };
    expect(count.count).toBe(2);
  });

  test("does not claim a local import that retains the Hub preset id", async () => {
    const local = createPreset(USER_ID, {
      name: "Imported local copy",
      provider: "loom",
      metadata: {
        _lumiverse_install_source: "local",
        _lumiverse_lumihub_id: "hub-local-copy",
        _lumiverse_preset_version: "1.0.0",
      },
    });

    const installed = await installPreset("request-local-id", installPayload("hub-local-copy", {
      name: "Hub preset",
      blocks: [],
    }));

    expect(installed.success).toBe(true);
    expect(installed.presetId).not.toBe(local.id);
    const count = getDb().query("SELECT COUNT(*) AS count FROM presets WHERE user_id = ?").get(USER_ID) as { count: number };
    expect(count.count).toBe(2);
  });

  test("installs into the linked tenant user's library instead of the owner library", async () => {
    const installed = await installPreset("request-tenant", installPayload("hub-tenant", {
      name: "Tenant preset",
      blocks: [],
    }), TENANT_USER_ID);

    expect(installed.success).toBe(true);
    expect(getPreset(TENANT_USER_ID, installed.presetId!)).not.toBeNull();
    expect(getPreset(USER_ID, installed.presetId!)).toBeNull();
  });

  test("smoke-tests an embedded manifest through verified sealed-block materialization", async () => {
    const secret = "Private publisher prompt\nwith exact whitespace.";
    const digest = createHash("sha256").update(secret, "utf8").digest("hex");
    const payload = installPayload("hub-sealed", {
      name: "Sealed preset",
      blocks: [{ id: "private", name: "Private", content: "{{presetBlock::dialogue.frame}}" }],
    });
    payload.sealedPreset = undefined;
    payload.presetData.compatibility = {
      lumiverse: {
        sealedPreset: {
          version: "1.0.0",
          blocks: [{ key: "dialogue.frame", sha256: digest }],
        },
      },
    };

    const installed = await installPreset("request-sealed", payload, TENANT_USER_ID, {
      resolveSealedBlocks: async (userId, presetId, version, manifest) => {
        expect(userId).toBe(TENANT_USER_ID);
        expect(presetId).toBe("hub-sealed");
        expect(version).toBe("1.0.0");
        expect(manifest.blocks).toEqual([{ key: "dialogue.frame", sha256: digest }]);
        return { "dialogue.frame": secret };
      },
    });

    expect(installed.success).toBe(true);
    const saved = getPreset(TENANT_USER_ID, installed.presetId!);
    expect(saved?.prompt_order).toEqual([expect.objectContaining({
      content: secret,
      sealed: true,
      sealedKey: "dialogue.frame",
      sealedSource: "lumihub",
      sealedSha256: digest,
    })]);
  });

  test("fails closed instead of saving an unresolved sealed placeholder", async () => {
    const payload = installPayload("hub-broken-sealed", {
      name: "Broken sealed preset",
      blocks: [{ id: "private", content: "{{presetBlock::missing.block}}" }],
    });

    const installed = await installPreset("request-broken-sealed", payload);

    expect(installed.success).toBe(false);
    expect(installed.error).toContain("no sealed manifest");
    const count = getDb().query("SELECT COUNT(*) AS count FROM presets WHERE user_id = ?").get(USER_ID) as { count: number };
    expect(count.count).toBe(0);
  });
});
