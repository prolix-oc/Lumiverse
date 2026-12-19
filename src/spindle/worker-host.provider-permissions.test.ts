import { uuidv4 } from "../utils/uuid";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionInfo, SpindleManifest } from "lumiverse-spindle-types";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { WorkerHost } from "./worker-host";
import { providerRegistry } from "./provider-registry";
import { listProviders } from "../services/decision-connections.service";
import { revokePermission } from "./manager.service";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { env } from "../env";
import sharp from "../utils/sharp-config";
import {
  invalidateCortexCache,
  invalidateLinkedCortexCache,
  primeCortexCache,
  primeLinkedCortexCache,
} from "../services/memory-cortex";

const DB_DIR = join(tmpdir(), "lumiverse-worker-host-provider-perms-test-");
const DB_PATH = join(DB_DIR, "test.db");

beforeAll(async () => {
  initDatabase(DB_PATH);
  await runMigrations(getDb());
  getDb().run(
    `INSERT OR IGNORE INTO "user" (id, name, email) VALUES
      ('alice', 'Alice', 'alice@example.test'),
      ('op-1', 'Operator', 'op@example.test')`,
  );
});

afterAll(() => {
  closeDatabase();
  rmSync(DB_DIR, { recursive: true, force: true });
});

afterEach(() => {
  providerRegistry.reset();
  providerRegistry.configure({ timeoutMs: 30_000 });
  const db = getDb();
  db.run("DELETE FROM extension_grants");
  db.run("DELETE FROM extensions");
  db.run("DELETE FROM decision_connections");
});

function manifest(identifier: string): SpindleManifest {
  return {
    identifier,
    name: identifier,
    version: "1.0.0",
    author: "test",
    description: "",
  } as SpindleManifest;
}

function extensionInfo(id: string, scope: "user" | "operator", userId: string | null): ExtensionInfo {
  return {
    id,
    identifier: id,
    name: id,
    version: "0.0.0",
    author: "",
    description: "",
    github: "",
    homepage: "",
    permissions: [],
    granted_permissions: [],
    enabled: true,
    installed_at: 0,
    updated_at: 0,
    has_frontend: false,
    has_backend: false,
    status: "stopped",
    metadata: {
      install_scope: scope,
      installed_by_user_id: userId,
    },
  };
}

function seedExtension(
  identifier: string,
  scope: "user" | "operator",
  userId: string | null,
  permissions: Array<{ permission: string; scope: string }> = [],
): void {
  const db = getDb();
  db.run(
    `INSERT INTO extensions (id, identifier, name, version, author, github, install_scope, installed_by_user_id)
     VALUES (?, ?, ?, '1.0.0', 'test', 'https://example.test/ext', ?, ?)`,
    [identifier, identifier, identifier, scope, userId],
  );
  for (const grant of permissions) {
    db.run(
      `INSERT INTO extension_grants (id, extension_id, permission, scope)
       VALUES (?, (SELECT id FROM extensions WHERE identifier = ?), ?, ?)`,
      [uuidv4(), identifier, grant.permission, grant.scope],
    );
  }
}

function attachRuntime(host: WorkerHost): unknown[] {
  const posted: unknown[] = [];
  (host as unknown as { runtime: { mode: string; pid: null; postMessage(message: unknown): void; terminate(): void } }).runtime = {
    mode: "worker",
    pid: null,
    postMessage(message: unknown) {
      posted.push(message);
    },
    terminate() {},
  };
  return posted;
}

function handle(host: WorkerHost, message: unknown): void {
  (host as unknown as { handleMessage(msg: unknown): void }).handleMessage(message);
}

function findDenied(posted: unknown[], permission: string, operation: string): unknown {
  return posted.find(
    (message) =>
      (message as { type?: string; permission?: string; operation?: string }).type ===
        "permission_denied" &&
      (message as { permission?: string }).permission === permission &&
      (message as { operation?: string }).operation === operation,
  );
}

describe("worker-host provider register permission enforcement", () => {
  test("denies provider_register without the scoped register grant", () => {
    seedExtension("ext.a", "user", "alice");

    const host = new WorkerHost("inst-a", manifest("ext.a"), extensionInfo("ext.a", "user", "alice"));
    const posted = attachRuntime(host);
    handle(host, { type: "provider_register", phase: "register", kind: "embedding", id: "foo" });

    expect(findDenied(posted, "providers.embedding.register", "provider_register")).toBeDefined();
    expect(providerRegistry.list("user:alice")).toHaveLength(0);
  });

  test("grants register into the worker's own scope while an ungranted operator scope stays isolated", () => {
    seedExtension("ext.a", "user", "alice", [
      { permission: "providers.embedding.register", scope: "user:alice" },
    ]);
    seedExtension("ext.op", "operator", "op-1");

    const userHost = new WorkerHost("inst-a", manifest("ext.a"), extensionInfo("ext.a", "user", "alice"));
    attachRuntime(userHost);
    handle(userHost, {
      type: "provider_register",
      phase: "register",
      kind: "embedding",
      id: "foo",
    });
    expect(providerRegistry.list("user:alice").map((row) => row.key.id)).toEqual(["foo"]);

    const operatorHost = new WorkerHost("inst-op", manifest("ext.op"), extensionInfo("ext.op", "operator", "op-1"));
    const operatorPosted = attachRuntime(operatorHost);
    handle(operatorHost, {
      type: "provider_register",
      phase: "register",
      kind: "embedding",
      id: "foo",
    });
    expect(
      findDenied(operatorPosted, "providers.embedding.register", "provider_register"),
    ).toBeDefined();
    expect(providerRegistry.list("operator:op-1")).toHaveLength(0);
  });

  test("invalid or missing provider kind gets a clean invalid-request denial, not a malformed permission string", () => {
    seedExtension("ext.a", "user", "alice", [
      { permission: "providers.embedding.register", scope: "user:alice" },
    ]);

    const host = new WorkerHost("inst-a", manifest("ext.a"), extensionInfo("ext.a", "user", "alice"));
    const posted = attachRuntime(host);

    handle(host, { type: "provider_register", phase: "register", kind: "", id: "foo" });
    handle(host, { type: "provider_register", phase: "register", kind: "bogus", id: "foo" } as never);
    handle(host, { type: "provider_unregister", phase: "unregister", kind: "", id: "foo" });

    for (const message of posted) {
      const m = message as { permission?: string };
      expect(m.permission).not.toBe("providers..register");
      expect(m.permission).not.toMatch(/\.\./);
    }
    const denials = posted.filter(
      (message) => (message as { type?: string }).type === "permission_denied",
    ) as Array<{ permission: string; operation: string }>;
    expect(denials).toHaveLength(3);
    expect(denials.every((d) => d.permission === "providers.register")).toBe(true);
    expect(denials.map((d) => d.operation)).toEqual([
      "provider_register",
      "provider_register",
      "provider_unregister",
    ]);
    expect(providerRegistry.list("user:alice")).toHaveLength(0);
  });

  test("revoking a provider grant removes registrations for that kind only", () => {
    seedExtension("ext.a", "user", "alice", [
      { permission: "providers.tts.register", scope: "user:alice" },
      { permission: "providers.embedding.register", scope: "user:alice" },
    ]);

    const host = new WorkerHost("inst-a", manifest("ext.a"), extensionInfo("ext.a", "user", "alice"));
    const posted = attachRuntime(host);
    handle(host, { type: "provider_register", phase: "register", kind: "tts", id: "voice" });
    handle(host, { type: "provider_register", phase: "register", kind: "embedding", id: "embed" });
    expect(providerRegistry.list("user:alice")).toHaveLength(2);

    revokePermission("ext.a", "providers.tts.register");
    host.notifyPermissionChanged("providers.tts.register", false, ["providers.embedding.register"]);
    handle(host, { type: "provider_unregister", phase: "unregister", kind: "tts", id: "voice" });

    expect(findDenied(posted, "providers.tts.register", "provider_unregister")).toBeDefined();
    expect(providerRegistry.list("user:alice").map(({ key }) => key.id)).toEqual(["embed"]);
  });
});

test("regex events require their own grant and scoped delivery follows live revocation", async () => {
  seedExtension("ext.events", "user", "alice", [
    { permission: "generation", scope: "user:alice" },
    { permission: "regex_scripts", scope: "user:alice" },
  ]);
  const host = new WorkerHost("inst-events", manifest("ext.events"), extensionInfo("ext.events", "user", "alice"));
  const posted = attachRuntime(host) as Array<{ type: string; event?: string; payload?: unknown }>;
  try {
    handle(host, { type: "subscribe_event", event: EventType.REGEX_SCRIPT_CHANGED });
    eventBus.emit(EventType.REGEX_SCRIPT_CHANGED, { id: "other-script" }, "op-1");
    eventBus.emit(EventType.REGEX_SCRIPT_CHANGED, { id: "own-script" }, "alice");
    await new Promise((resolve) => setTimeout(resolve, 0));

    revokePermission("ext.events", "regex_scripts");
    host.notifyPermissionChanged("regex_scripts", false, ["generation"]);
    eventBus.emit(EventType.REGEX_SCRIPT_CHANGED, { id: "after-revocation" }, "alice");
    handle(host, { type: "subscribe_event", event: EventType.REGEX_SCRIPT_DELETED });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted.filter((message) => message.type === "event").map((message) => message.payload)).toEqual([{ id: "own-script" }]);
    expect(findDenied(posted, "regex_scripts", "subscribe_event:REGEX_SCRIPT_DELETED")).toBeDefined();
  } finally {
    handle(host, { type: "unsubscribe_event", event: EventType.REGEX_SCRIPT_CHANGED });
    handle(host, { type: "unsubscribe_event", event: EventType.REGEX_SCRIPT_DELETED });
  }
});

test("Cortex cache requests use the same owner context as other memory operations", () => {
  seedExtension("ext.user-cache", "user", "alice", [{ permission: "memories", scope: "user:alice" }]);
  seedExtension("ext.operator-cache", "operator", "op-1", [{ permission: "memories", scope: "operator:op-1" }]);
  getDb().run("INSERT INTO chats (id, user_id) VALUES ('test-owned-chat', 'alice')");
  const chatId = "test-owned-chat";
  const local = {
    memories: [], entityContext: [], activeRelationships: [], arcContext: null,
    stats: { candidatePoolSize: 0, vectorSearchResults: 0, entitiesMatched: 0, scoreFusionApplied: false, topScore: 0, retrievalTimeMs: 0 },
  };
  const linked = { vaults: [], interlinks: [] };
  primeCortexCache(chatId, local);
  primeLinkedCortexCache(chatId, linked);

  const user = new WorkerHost("inst-user-cache", manifest("ext.user-cache"), extensionInfo("ext.user-cache", "user", "alice"));
  const operator = new WorkerHost("inst-operator-cache", manifest("ext.operator-cache"), extensionInfo("ext.operator-cache", "operator", "op-1"));
  const userMessages = attachRuntime(user);
  const operatorMessages = attachRuntime(operator);
  try {
    for (const [read, invalidate, result] of [
      ["memories_get_cached", "memories_invalidate_cache", local],
      ["memories_get_cached_linked", "memories_invalidate_linked_cache", linked],
    ] as const) {
      handle(user, { type: read, requestId: "user", chatId });
      expect(userMessages.at(-1)).toEqual({ type: "response", requestId: "user", result });

      handle(operator, { type: read, requestId: "missing-account", chatId });
      expect(operatorMessages.at(-1)).toMatchObject({ requestId: "missing-account", error: expect.stringContaining("userId is required") });
      handle(operator, { type: read, requestId: "wrong-account", chatId, userId: "op-1" });
      expect(operatorMessages.at(-1)).toEqual({ type: "response", requestId: "wrong-account", error: "Chat not found" });

      handle(operator, { type: invalidate, requestId: "invalidate", chatId, userId: "alice" });
      expect(operatorMessages.at(-1)).toEqual({ type: "response", requestId: "invalidate", result: undefined });
      handle(operator, { type: read, requestId: "empty", chatId, userId: "alice" });
      expect(operatorMessages.at(-1)).toEqual({ type: "response", requestId: "empty", result: null });
    }
  } finally {
    invalidateCortexCache(chatId);
    invalidateLinkedCortexCache(chatId);
    getDb().run("DELETE FROM chats WHERE id = ?", [chatId]);
  }
});

test("theme color extraction and live cleanup use the installation's authorized account", async () => {
  seedExtension("ext.theme", "user", "alice", [{ permission: "app_manipulation", scope: "user:alice" }]);
  const host = new WorkerHost("inst-theme", manifest("ext.theme"), extensionInfo("ext.theme", "user", "alice"));
  const posted = attachRuntime(host);
  const originalDataDir = env.dataDir;
  env.dataDir = DB_DIR;
  mkdirSync(join(DB_DIR, "images"), { recursive: true });
  const themeChanges: unknown[] = [];
  const unsubscribe = eventBus.on(EventType.SPINDLE_THEME_OVERRIDES, (msg) => themeChanges.push(msg.payload));
  try {
    const filename = "theme-palette.png";
    await sharp({ create: { width: 4, height: 4, channels: 3, background: "#8040ff" } }).png().toFile(join(DB_DIR, "images", filename));
    getDb().run("INSERT INTO images (id, filename, user_id) VALUES ('test-own-image', ?, 'alice'), ('test-other-image', ?, 'op-1')", [filename, filename]);
    const { presentationApi } = host as unknown as { presentationApi: import("./worker-host-presentation-api").WorkerHostPresentationApi };
    await presentationApi.handleColorExtract("owned", "test-own-image");
    expect(posted.at(-1)).toMatchObject({ requestId: "owned", result: { dominantHsl: expect.any(Object) } });
    await presentationApi.handleColorExtract("other", "test-other-image");
    expect(posted.at(-1)).toEqual({ type: "response", requestId: "other", error: "Image not found: test-other-image" });

    handle(host, { type: "theme_apply", requestId: "theme", overrides: { variables: { "--test-color": "purple" } } });
    revokePermission("ext.theme", "app_manipulation");
    host.notifyPermissionChanged("app_manipulation", false, []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(themeChanges).toEqual([
      expect.objectContaining({ overrides: expect.objectContaining({ variables: { "--test-color": "purple" } }) }),
      expect.objectContaining({ overrides: null }),
    ]);
  } finally {
    unsubscribe();
    env.dataDir = originalDataDir;
    getDb().run("DELETE FROM images WHERE id IN ('test-own-image', 'test-other-image')");
  }
});

describe("worker-host Decision permission enforcement", () => {
  test("a user worker resolves its owner even when another userId is supplied", async () => {
    seedExtension("ext.owner", "user", "alice", [{ permission: "decisions", scope: "user:alice" }]);
    getDb().run("INSERT INTO decision_connections (id, user_id, name, provider, created_at, updated_at) VALUES ('owner-profile', 'alice', 'Owner', 'typesafe', 0, 0), ('other-profile', 'op-1', 'Other', 'typesafe', 0, 0)");
    const host = new WorkerHost("decision-owner", manifest("ext.owner"), extensionInfo("ext.owner", "user", "alice"));
    const posted = attachRuntime(host) as Array<{ requestId?: string; result?: { id: string } | null }>;
    handle(host, { type: "decisions_connection_get", requestId: "owner", connectionId: "owner-profile", userId: "op-1" });
    handle(host, { type: "decisions_connection_get", requestId: "other", connectionId: "other-profile", userId: "op-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(posted.find((m) => m.requestId === "owner")?.result?.id).toBe("owner-profile");
    expect(posted.find((m) => m.requestId === "other")?.result).toBeNull();
  });
  test("honors live grants, revocations and delegated permission scopes", async () => {
    seedExtension("ext.decisions", "user", "alice", [{ permission: "decisions", scope: "user:alice" }]);
    const host = new WorkerHost("decision-host", manifest("ext.decisions"), extensionInfo("ext.decisions", "user", "alice"));
    const posted = attachRuntime(host) as Array<{ requestId?: string; result?: unknown; error?: string }>;
    const scopes = (host as unknown as { sharedRpcPermissionScopes: Map<string, { id: string; userId: string; permissions: Set<string> }> }).sharedRpcPermissionScopes;
    scopes.set("limited", { id: "limited", userId: "alice", permissions: new Set() });
    scopes.set("delegated", { id: "delegated", userId: "alice", permissions: new Set(["decisions"]) });
    handle(host, { type: "decisions_providers", requestId: "allowed" });
    handle(host, { type: "decisions_providers", requestId: "limited", rpcPermissionScopeId: "limited" });
    handle(host, { type: "decisions_providers", requestId: "expired", rpcPermissionScopeId: "missing" });
    handle(host, { type: "decisions_providers", requestId: "delegated", rpcPermissionScopeId: "delegated" });
    await Promise.resolve();
    expect(posted.find((m) => m.requestId === "allowed")?.result).toEqual(listProviders());
    expect(posted.find((m) => m.requestId === "limited")?.error).toContain("decisions");
    expect(posted.find((m) => m.requestId === "expired")?.error).toBe("Shared RPC handler has ended");
    expect(posted.find((m) => m.requestId === "delegated")?.result).toEqual(listProviders());
    getDb().run("DELETE FROM extension_grants");
    handle(host, { type: "decisions_providers", requestId: "revoked", rpcPermissionScopeId: "delegated" });
    await Promise.resolve();
    expect(posted.find((m) => m.requestId === "revoked")?.error).toContain("decisions");
  });

  test("operator workers require an explicit account", async () => {
    seedExtension("ext.op.decisions", "operator", "op-1", [{ permission: "decisions", scope: "operator:op-1" }]);
    const host = new WorkerHost("decision-op", manifest("ext.op.decisions"), extensionInfo("ext.op.decisions", "operator", "op-1"));
    const posted = attachRuntime(host) as Array<{ requestId?: string; result?: unknown; error?: string }>;
    handle(host, { type: "decisions_providers", requestId: "missing-user" });
    handle(host, { type: "decisions_providers", requestId: "with-user", userId: "alice" });
    await Promise.resolve();
    expect(posted.find((m) => m.requestId === "missing-user")?.error).toContain("userId is required");
    expect(posted.find((m) => m.requestId === "with-user")?.result).toEqual(listProviders());
  });
});

test("Spindle events enforce current grants and keep private interactions off the subscription surface", async () => {
  const identifier = "ext.events";
  seedExtension(identifier, "user", "alice", [{ permission: "chats", scope: "user:alice" }]);
  const host = new WorkerHost("event-host", manifest(identifier), extensionInfo(identifier, "user", "alice"));
  const posted = attachRuntime(host) as Array<{ type: string; event?: string; payload?: unknown }>;
  const waitForDispatch = () => new Promise(resolve => setTimeout(resolve, 0));
  const message = { chatId: "fixture", message: { content: "chat fixture" } };
  try {
    handle(host, { type: "subscribe_event", event: EventType.SPINDLE_INPUT_PROMPT_RESULT });
    handle(host, { type: "subscribe_event", event: EventType.MESSAGE_SENT });
    eventBus.emit(EventType.SPINDLE_INPUT_PROMPT_RESULT, { value: "private fixture" }, "alice");
    eventBus.emit(EventType.MESSAGE_SENT, message, "alice");
    await waitForDispatch();
    expect(posted.filter(item => item.type === "event")).toEqual([
      expect.objectContaining({ event: EventType.MESSAGE_SENT, payload: message }),
    ]);
    revokePermission(identifier, "chats");
    eventBus.emit(EventType.MESSAGE_SENT, message, "alice");
    host.queueEventReplay(EventType.MESSAGE_SENT, message, "alice");
    await waitForDispatch();
    expect(posted.filter(item => item.type === "event")).toHaveLength(1);
  } finally {
    handle(host, { type: "unsubscribe_event", event: EventType.MESSAGE_SENT });
  }
});
