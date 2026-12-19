import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionInfo, SpindleManifest } from "lumiverse-spindle-types";
import { closeDatabase, initDatabase } from "../db/connection";
import { env } from "../env";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { WorkerHost } from "./worker-host";

const alice = "e843a056-39a8-4655-a036-5c2bad99c312";
const bob = "8a6748ad-765e-4fdb-9ad1-6465ff6099fb";

const publisherSource = `
  spindle.rpcPool.sync("status.current", "owner snapshot", { requires: [] });
  spindle.rpcPool.handle("status.live", ({ requesterExtensionId }) => ({ requesterExtensionId }), { requires: [] });
  spindle.rpcPool.handle("status.error", () => { throw new Error("fixture handler failure"); }, { requires: [] });
  spindle.rpcPool.handle("status.nested", () => spindle.rpcPool.read("rpc_reader.status.private"), { requires: [] });
`;

const readerSource = `
  spindle.onFrontendMessage(async (endpoint, userId) => {
    try {
      const result = await spindle.rpcPool.read(endpoint);
      spindle.sendToFrontend({ result }, userId);
    } catch (error) {
      spindle.sendToFrontend({ error: error.message }, userId);
    }
  });
`;

const operatorSource = `
  const initialStatus = await spindle.rpcPool.read("rpc_publisher.status.current");
  spindle.rpcPool.sync("status.current", initialStatus, { requires: [] });
  spindle.rpcPool.handle("status.live", () => spindle.rpcPool.read("rpc_operator.status.current"), { requires: [] });
  spindle.on("CHAT_SWITCHED", (payload) => {
    spindle.rpcPool.sync("status.chat", payload.chatId, { requires: [] });
  });
  spindle.onFrontendMessage(async (input, userId) => {
    try {
      if (input.publish) {
        await spindle.userStorage.write("state.txt", input.publish, userId);
        spindle.rpcPool.sync("status.current", input.publish, { requires: [] });
        spindle.rpcPool.handle("status.live", async () => {
          await new Promise(resolve => setTimeout(resolve, 5));
          return { registered: input.publish, current: await spindle.rpcPool.read("rpc_operator.status.current") };
        }, { requires: [] });
        spindle.rpcPool.handle("status.storage", () => spindle.userStorage.read("state.txt", input.userId), { requires: [] });
      }
      if (input.remove) spindle.rpcPool.unregister(input.remove);
      await Promise.resolve();
      const result = await spindle.rpcPool.read(input.endpoint);
      spindle.sendToFrontend({ result }, input.userId);
    } catch (error) {
      spindle.sendToFrontend({ error: error.message }, input.userId);
    }
  });
`;

async function prepareHost(
  identifier: string,
  userId: string | null,
  scope: "user" | "operator",
  source: string,
): Promise<WorkerHost> {
  const manifest = {
    identifier, name: identifier, version: "1.0.0", author: "Test",
    github: "", homepage: "", description: "", permissions: [], entry_backend: "backend.js",
  } satisfies SpindleManifest;
  const repo = join(env.dataDir, "extensions", identifier, "repo");
  await mkdir(repo, { recursive: true });
  await Bun.write(join(repo, "spindle.json"), JSON.stringify(manifest));
  await Bun.write(join(repo, "backend.js"), source);
  const info = {
    ...manifest, id: identifier, granted_permissions: [],
    enabled: true, installed_at: 0, updated_at: 0, has_frontend: false, has_backend: true,
    status: "stopped", metadata: { install_scope: scope, installed_by_user_id: userId },
  } satisfies ExtensionInfo;
  return new WorkerHost(info.id, manifest, info);
}

async function readThroughFrontend(host: WorkerHost, userId: string, input: unknown): Promise<unknown> {
  const received = Promise.withResolvers<unknown>();
  const stop = eventBus.on(EventType.SPINDLE_FRONTEND_MSG, event => {
    if (event.userId === userId && event.payload.extensionId === host.extensionId) {
      received.resolve(event.payload.data);
    }
  });
  const timeout = setTimeout(() => received.reject(new Error(`Timed out reading ${JSON.stringify(input)}`)), 2_000);
  try {
    host.sendFrontendMessage(input, userId);
    return await received.promise;
  } finally {
    clearTimeout(timeout);
    stop();
  }
}

for (const mode of ["worker", "process"] as const) {
  test(`Shared RPC isolates accounts over the ${mode} transport`, async () => {
    const previousMode = process.env.LUMIVERSE_SPINDLE_RUNTIME_MODE;
    const dataDir = env.dataDir;
    const directory = await mkdtemp(join(tmpdir(), "spindle-shared-rpc-"));
    const hosts: WorkerHost[] = [];
    env.dataDir = directory;
    process.env.LUMIVERSE_SPINDLE_RUNTIME_MODE = mode;
    try {
      const db = initDatabase(":memory:");
      db.exec(`CREATE TABLE "user" (id TEXT, email TEXT, createdAt INTEGER);
        CREATE TABLE settings (key TEXT, user_id TEXT, value TEXT, updated_at INTEGER);
        CREATE TABLE extensions (id TEXT, identifier TEXT, install_scope TEXT, installed_by_user_id TEXT);
        CREATE TABLE extension_grants (extension_id TEXT, permission TEXT, scope TEXT)`);
      db.run(`INSERT INTO "user" VALUES (?, 'system@lumiverse.local', 0), (?, 'alice@example.com', 1), (?, 'bob@example.com', 2)`, ["system", alice, bob]);
      for (const identifier of ["rpc_publisher", "rpc_reader"]) {
        db.run("INSERT INTO extensions VALUES (?, ?, 'user', ?)", [identifier, identifier, alice]);
        db.run("INSERT INTO extension_grants VALUES (?, 'images', ?)", [identifier, `user:${alice}`]);
      }
      const publisher = await prepareHost("rpc_publisher", alice, "user", publisherSource);
      const reader = await prepareHost("rpc_reader", alice, "user", `
        spindle.rpcPool.sync("status.private", "images required", { requires: ["images"] });
        ${readerSource}
      `);
      const other = await prepareHost("rpc_other", bob, "user", readerSource);
      const operator = await prepareHost("rpc_operator", null, "operator", operatorSource);
      hosts.push(publisher, reader, other);
      await Promise.all(hosts.map(host => host.start()));
      hosts.push(operator);
      await operator.start();

      expect(await readThroughFrontend(reader, alice, "rpc_publisher.status.current"))
        .toEqual({ result: "owner snapshot" });
      expect(await readThroughFrontend(reader, alice, "rpc_publisher.status.live"))
        .toEqual({ result: { requesterExtensionId: "rpc_reader" } });
      expect(await readThroughFrontend(reader, alice, "rpc_publisher.status.error"))
        .toEqual({ error: "fixture handler failure" });
      expect(await readThroughFrontend(reader, alice, "rpc_reader.status.private"))
        .toEqual({ result: "images required" });
      expect(await readThroughFrontend(reader, alice, "rpc_publisher.status.nested"))
        .toMatchObject({ error: expect.stringContaining('requires requester "rpc_publisher" permissions: images') });
      expect(await readThroughFrontend(other, bob, "rpc_publisher.status.current"))
        .toMatchObject({ error: expect.stringContaining("is not registered") });
      expect(await readThroughFrontend(other, bob, "rpc_publisher.status.live"))
        .toMatchObject({ error: expect.stringContaining("is not registered") });
      const current = "rpc_operator.status.current";
      const live = "rpc_operator.status.live";
      const chat = "rpc_operator.status.chat";
      expect(await readThroughFrontend(reader, alice, current)).toEqual({ result: "owner snapshot" });
      expect(await readThroughFrontend(reader, alice, live)).toEqual({ result: "owner snapshot" });
      expect(await readThroughFrontend(other, bob, live)).toMatchObject({ error: expect.stringContaining("is not registered") });
      expect(await readThroughFrontend(operator, alice, { endpoint: "rpc_publisher.status.current" }))
        .toEqual({ result: "owner snapshot" });
      expect(await readThroughFrontend(operator, bob, { endpoint: "rpc_publisher.status.current", userId: alice }))
        .toMatchObject({ error: expect.stringContaining("is not registered") });

      const published = await Promise.all([
        readThroughFrontend(operator, alice, { endpoint: current, publish: "Alice" }),
        readThroughFrontend(operator, bob, { endpoint: current, publish: "Bob", userId: alice }),
      ]);
      expect(published).toEqual([{ result: "Alice" }, { result: "Bob" }]);
      const liveValues = await Promise.all([readThroughFrontend(reader, alice, live), readThroughFrontend(other, bob, live)]);
      expect(liveValues).toEqual([
        { result: { registered: "Alice", current: "Alice" } },
        { result: { registered: "Bob", current: "Bob" } },
      ]);
      const storage = "rpc_operator.status.storage";
      expect(await readThroughFrontend(reader, alice, storage)).toEqual({ result: "Alice" });
      expect(await readThroughFrontend(other, bob, storage)).toEqual({ result: "Bob" });

      operator.queueEventReplay("CHAT_SWITCHED", { chatId: "Bob's chat" }, bob);
      expect(await readThroughFrontend(operator, bob, { endpoint: chat })).toEqual({ result: "Bob's chat" });
      expect(await readThroughFrontend(reader, alice, chat)).toMatchObject({ error: expect.stringContaining("is not registered") });
      expect(await readThroughFrontend(operator, bob, { endpoint: current, remove: live })).toEqual({ result: "Bob" });
      expect(await readThroughFrontend(other, bob, live)).toMatchObject({ error: expect.stringContaining("is not registered") });
      expect(await readThroughFrontend(reader, alice, live))
        .toEqual({ result: { registered: "Alice", current: "Alice" } });

      // The host will only publish with a scope it issued to this runtime.
      const operatorHost = operator as unknown as { handleMessage(message: unknown): void };
      operatorHost.handleMessage({ type: "rpc_pool_sync", endpoint: current, value: "unscoped" });
      expect(await readThroughFrontend(reader, alice, current)).toEqual({ result: "Alice" });
      expect(await readThroughFrontend(other, bob, current)).toEqual({ result: "Bob" });

      await operator.stop();
      expect(await readThroughFrontend(reader, alice, current)).toMatchObject({ error: expect.stringContaining("is not registered") });
      expect(await readThroughFrontend(other, bob, current)).toMatchObject({ error: expect.stringContaining("is not registered") });

      await publisher.stop();
      expect(await readThroughFrontend(reader, alice, "rpc_publisher.status.current"))
        .toMatchObject({ error: expect.stringContaining("is not registered") });
    } finally {
      await Promise.allSettled(hosts.map(host => host.stop()));
      closeDatabase();
      env.dataDir = dataDir;
      if (previousMode === undefined) delete process.env.LUMIVERSE_SPINDLE_RUNTIME_MODE;
      else process.env.LUMIVERSE_SPINDLE_RUNTIME_MODE = previousMode;
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
}
