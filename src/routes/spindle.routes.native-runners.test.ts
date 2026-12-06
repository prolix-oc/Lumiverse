import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { env } from "../env";
import { NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";
import * as lifecycle from "../spindle/lifecycle";
import * as manager from "../spindle/manager.service";
import { resolveNativeRunnerEntry } from "../spindle/native-runner-entry";
import { nativeRunnerCommand } from "../spindle/native-runner-session";
import { WorkerHostNativeRunners, stopNativeRunnersForInstallation } from "../spindle/worker-host-native-runners";
import { subprocessSupervisor } from "../utils/subprocess-supervisor";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";

mock.module("../auth/middleware", () => ({ requireOwner: async (_c: unknown, next: () => Promise<void>) => next() }));
const { spindleRoutes } = await import("./spindle.routes");

const identifier = "native_runner_probe";
const installationId = "native-runner-probe";
const userId = "alice_user";
const originalDataDir = env.dataDir;
const originalSecret = process.env.NATIVE_RUNNER_TEST_INHERITED_SECRET;
const source = { illarin: { permissionsApproved: false } };
const permissions = ["tools", NATIVE_RUNNER_PERMISSION];
const manifest = {
  identifier, name: "Native runner probe", version: "1.0.0", author: "Test",
  github: "https://github.com/example/native-runner-probe", permissions,
  native_runners: { browser: "dist/browser.mjs", waiting: "dist/waiting.mjs" },
};
const acknowledgment = { acknowledged_permissions: [NATIVE_RUNNER_PERMISSION] };
let app: Hono;
let directory: string;
let repo: string;
let role: string;

beforeEach(async () => {
  process.env.NATIVE_RUNNER_TEST_INHERITED_SECRET = "fixture";
  role = "owner";
  directory = mkdtempSync(join(tmpdir(), "spindle-native-runner-"));
  env.dataDir = directory;
  repo = join(directory, "extensions", identifier, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "spindle.json"), JSON.stringify(manifest));
  initDatabase(":memory:");
  getDb().run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  getDb().run("PRAGMA foreign_keys = OFF");
  getDb().query(`INSERT INTO extensions
    (id, identifier, name, version, author, github, permissions, metadata, install_scope, installed_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', ?)`)
    .run(installationId, identifier, "Native runner probe", "1.0.0", "Test", "https://github.com/example/native-runner-probe",
      JSON.stringify(permissions), JSON.stringify(source), userId);
  app = new Hono();
  app.use("*", async (c, next) => {
    c.set("session", { user: { id: userId, role } } as never);
    await next();
  });
  app.route("/spindle", spindleRoutes);
});

afterEach(async () => {
  await stopNativeRunnersForInstallation(installationId, "Test finished");
  await lifecycle.stopAllExtensions();
  closeDatabase();
  env.dataDir = originalDataDir;
  if (originalSecret === undefined) delete process.env.NATIVE_RUNNER_TEST_INHERITED_SECRET;
  else process.env.NATIVE_RUNNER_TEST_INHERITED_SECRET = originalSecret;
  rmSync(directory, { recursive: true, force: true });
});

function post(route: string, body: object) {
  return app.request(`/spindle/${installationId}/${route}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

function host(owner = installationId) {
  return new WorkerHostNativeRunners({
    installationId: owner,
    resolveEntry: runnerId => resolveNativeRunnerEntry(repo, manifest, runnerId),
    resolveUser: requestedUserId => requestedUserId ?? userId,
    canUse: () => manager.getGrantedPermissions(identifier).some((permission: string) => permission === NATIVE_RUNNER_PERMISSION),
  });
}

function start(runners: WorkerHostNativeRunners, runnerId = "browser") {
  return runners.handle({ type: "native_runner_start", requestId: "start", options: { runnerId } }) as Promise<string>;
}

function installRunnerFixture() {
  mkdirSync(join(repo, "dist"), { recursive: true });
  const driver = join(repo, "node_modules", "fixture-browser-driver");
  mkdirSync(driver, { recursive: true });
  writeFileSync(join(driver, "package.json"), JSON.stringify({ type: "module", exports: "./index.js" }));
  writeFileSync(join(driver, "index.js"), `
    import { execFileSync } from 'node:child_process';
    export function checkDriver() {
      return execFileSync(process.execPath, ['--no-env-file', '--version'], { encoding: 'utf8' }).trim();
    }
  `);
  writeFileSync(join(repo, ".env"), "NATIVE_RUNNER_TEST_DOTENV_SECRET=fixture\n");
  writeFileSync(join(repo, "dist", "browser.mjs"), `
    import { writeFileSync } from 'node:fs';
    import { checkDriver } from 'fixture-browser-driver';
    export default function ({ sessionId, userId, signal }) {
      console.log('diagnostics do not interfere with IPC');
      return {
        async call(payload) {
          if (payload === 'wait') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          if (payload === 'oversized') return 'x'.repeat(1024 * 1024);
          return { sessionId, userId, payload, driver: checkDriver(),
            hasInheritedSecret: 'NATIVE_RUNNER_TEST_INHERITED_SECRET' in process.env,
            hasDotenvSecret: 'NATIVE_RUNNER_TEST_DOTENV_SECRET' in process.env,
            home: process.env.HOME, registeredCwd: process.cwd() };
        },
        stop() { writeFileSync('runner-stopped', String(signal.aborted)); },
      };
    }
  `);
  writeFileSync(join(repo, "dist", "waiting.mjs"), `
    export default async function ({ signal }) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { call() { return null; } };
    }
  `);
}

describe("Spindle native runner consent", () => {
  test("rejects an unacknowledged bulk grant before changing any permission", async () => {
    expect((await post("permissions", { grant: permissions })).status).toBe(400);
    expect(manager.getGrantedPermissions(identifier)).toEqual([]);
    expect(() => manager.grantPermission(identifier, NATIVE_RUNNER_PERMISSION)).toThrow("Explicit approval");

    role = "user";
    expect((await post("permissions", { grant: permissions, ...acknowledgment })).status).toBe(403);
    role = "admin";
    expect((await post("permissions", { grant: permissions, ...acknowledgment })).status).toBe(200);
    expect(new Set<string>(manager.getGrantedPermissions(identifier)).has(NATIVE_RUNNER_PERMISSION)).toBe(true);
  });

  test("Illarin first run can leave native launch off and requires acknowledgment to opt in", async () => {
    expect((await post("enable", { approved_permissions: permissions })).status).toBe(400);
    expect(manager.getGrantedPermissions(identifier)).toEqual([]);

    const response = await post("enable", { approved_permissions: ["tools"] });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ granted: ["tools"] });
  });

  test("accepts an explicitly acknowledged Illarin first-run grant", async () => {
    const response = await post("enable", { approved_permissions: permissions, ...acknowledgment });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ granted: expect.arrayContaining(permissions) });
  });

  test("denies launch without fresh host execution approval or a declared built entry", async () => {
    getDb().query("INSERT INTO extension_grants (id, extension_id, permission, scope) VALUES (?, ?, ?, ?)")
      .run("previous-approval", installationId, "native_runners", `user:${userId}`);
    await expect(start(host())).rejects.toThrow("Native runner permission is required");
    expect((await post("permissions", { grant: permissions, ...acknowledgment })).status).toBe(200);
    await expect(start(host())).rejects.toThrow("is missing");
    await expect(start(host(), "other")).rejects.toThrow("is not declared");
    await expect(start(host(), "../browser")).rejects.toThrow("Invalid native runner ID");
  });

  test.skipIf(process.platform === "win32")("rejects runner paths resolving outside dist", () => {
    mkdirSync(join(repo, "dist"));
    writeFileSync(join(directory, "outside.mjs"), "export default () => ({ call: () => null });");
    symlinkSync(join(directory, "outside.mjs"), join(repo, "dist", "browser.mjs"));
    expect(() => resolveNativeRunnerEntry(repo, manifest, "browser")).toThrow("inside this extension's dist/");
  });

  test("uses the packaged Bun and the existing Termux runtime invocation", () => {
    expect(nativeRunnerCommand("/lumi/runner.ts", { LUMIVERSE_BUN_EXECUTABLE: "/lumi/runtime/bun" }))
      .toEqual(["/lumi/runtime/bun", "--no-env-file", "/lumi/runner.ts"]);
    const windowsBun = "C:\\Program Files\\Lumiverse\\bun.exe";
    expect(nativeRunnerCommand("C:\\Lumiverse\\runner.ts", { LUMIVERSE_BUN_EXECUTABLE: windowsBun }))
      .toEqual([windowsBun, "--no-env-file", "C:\\Lumiverse\\runner.ts"]);
    expect(nativeRunnerCommand("/lumi/runner.ts", { LUMIVERSE_BUN_METHOD: "grun", LUMIVERSE_BUN_PATH: "/termux/bun" }))
      .toEqual(["grun", "/termux/bun", "--no-env-file", "/lumi/runner.ts"]);
    expect(nativeRunnerCommand("/lumi/runner.ts", {
      LUMIVERSE_BUN_METHOD: "proot", LUMIVERSE_BUN_PATH: "/termux/bun", PREFIX: "/termux",
    })).toEqual(["proot", "--link2symlink", "-0", "/termux/glibc/lib/ld-linux-aarch64.so.1",
      "--library-path", "/termux/glibc/lib", "/termux/bun", "--no-env-file", "/lumi/runner.ts"]);
  });

  test("loads npm dependencies, restricts inherited env, and closes the session on revoke", async () => {
    installRunnerFixture();
    expect((await post("permissions", { grant: permissions, ...acknowledgment })).status).toBe(200);
    const runners = host();
    const sessionId = await start(runners);
    const message = { type: "native_runner_call", requestId: "call", sessionId, payload: "hello" } as const;
    await expect(host().handle(message)).rejects.toThrow("unavailable");
    await expect(runners.handle({ ...message, userId: "bob" })).rejects.toThrow("unavailable");
    await expect(runners.handle({ ...message, payload: "x".repeat(1024 * 1024) })).rejects.toThrow("exceeds the size limit");
    await expect(runners.handle({ ...message, payload: "oversized" })).rejects.toThrow("exceeds the size limit");
    const result = await runners.handle(message);
    expect(result).toMatchObject({
      sessionId, userId,
      payload: "hello",
      driver: Bun.version,
      hasInheritedSecret: false,
      hasDotenvSecret: false,
      home: expect.stringContaining("lumiverse-native-runner-"),
      registeredCwd: expect.stringContaining("native_runner_probe"),
    });

    const waiting = runners.handle({ ...message, payload: "wait" }).catch((error: Error) => error.message);
    await expect(runners.handle(message)).rejects.toThrow("already has a request in progress");
    const revoked = await post("permissions", { revoke: [NATIVE_RUNNER_PERMISSION] });
    expect(await revoked.json()).toMatchObject({ granted: ["tools"] });
    expect(await waiting).toContain("permission revoked");
    expect(readFileSync(join(repo, "runner-stopped"), "utf8")).toBe("true");
    expect(subprocessSupervisor.status.some(child => child.owner === installationId)).toBe(false);
    await expect(runners.handle(message)).rejects.toThrow("permission is required");
  });

  test("revocation interrupts startup", async () => {
    installRunnerFixture();
    expect((await post("permissions", { grant: permissions, ...acknowledgment })).status).toBe(200);
    const runners = host();
    const pending = start(runners, "waiting").catch((error: Error) => error.message);
    const revoked = await post("permissions", { revoke: [NATIVE_RUNNER_PERMISSION] });
    expect(await revoked.json()).toMatchObject({ granted: ["tools"] });
    expect(await pending).toContain("permission revoked");
    expect(subprocessSupervisor.status.some(child => child.owner === installationId)).toBe(false);
  });

  test("a real extension worker can start its own runner without operator setup", async () => {
    installRunnerFixture();
    writeFileSync(join(repo, "dist", "backend.js"), `
      const runner = await spindle.nativeRunners.start({ runnerId: 'browser' });
      spindle.sendToFrontend(await runner.call({ from: 'extension' }));
    `);
    const received = Promise.withResolvers<unknown>();
    const unsubscribe = eventBus.on(EventType.SPINDLE_FRONTEND_MSG, event => received.resolve(event.payload));
    try {
      const enabled = await post("enable", { approved_permissions: permissions, ...acknowledgment });
      expect(await enabled.json()).toMatchObject({ success: true });
      const message = await Promise.race([received.promise, Bun.sleep(2_000).then(() => undefined)]);
      expect(message).toMatchObject({
        extensionId: installationId,
        data: expect.objectContaining({ payload: { from: "extension" } }),
      });
      expect(subprocessSupervisor.status.some(child => child.owner === installationId)).toBe(true);
      expect((await post("disable", {})).status).toBe(200);
      expect(subprocessSupervisor.status.some(child => child.owner === installationId)).toBe(false);
    } finally {
      unsubscribe();
    }
  }, 15_000);
});
