import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BUN_EXECUTABLE_ENV, MINIMUM_BUN_VERSION, meetsBunVersion } from "../../src/runtime/bun-runtime";
import * as constants from "./lib/constants";

const directory = mkdtempSync(join(tmpdir(), "lumiverse-operator-upgrade-"));
const upstream = join(directory, "upstream");
const checkout = join(directory, "checkout");
mock.module("./lib/constants", () => ({ ...constants, PROJECT_ROOT: checkout }));
// The fixture has no frontend. Leave the real repository sync and Bun selection in place.
mock.module("../../frontend/scripts/frontend-build-inputs", () => ({ frontendBuildIsCurrent: () => true }));
const { applyUpdate } = await import("./git-ops");
const { handleIPCMessage } = await import("./ipc-handler");

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, timeout: 15_000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function commitRuntimeFloor(minimum: string): string {
  writeFileSync(join(upstream, "package.json"), JSON.stringify({ engines: { bun: `>=${minimum}` } }));
  git(upstream, "add", "package.json");
  git(upstream, "commit", "-m", `Require Bun ${minimum}`);
  return git(upstream, "rev-parse", "HEAD");
}

let originalHead: string;
beforeAll(() => {
  mkdirSync(upstream);
  git(upstream, "init", "-b", "main");
  git(upstream, "config", "user.name", "Operator upgrade fixture");
  git(upstream, "config", "user.email", "fixture@example.invalid");
  git(upstream, "config", "commit.gpgsign", "false");
  writeFileSync(join(upstream, ".gitignore"), "data/\n");
  mkdirSync(join(upstream, "scripts"));
  copyFileSync(join(import.meta.dir, "../install-bun-runtime.ps1"), join(upstream, "scripts", "install-bun-runtime.ps1"));
  git(upstream, "add", ".gitignore", "scripts");
  originalHead = commitRuntimeFloor("1.4.5");
  git(directory, "clone", "--", upstream, checkout);
}, 30_000);

afterAll(() => rmSync(directory, { recursive: true, force: true }));

test("Operator reports an unavailable runtime before touching the running checkout", async () => {
  const impossible = commitRuntimeFloor("999.0.0");
  git(upstream, "branch", "staging", impossible);
  const localFile = join(checkout, "local-changes.txt");
  writeFileSync(localFile, "Keep this file in place");

  const previousBundle = process.env.LUMIVERSE_BUNDLE_ID;
  process.env.LUMIVERSE_BUNDLE_ID = "test-bundle";
  try {
    for (const [type, payload] of [["apply-update", undefined], ["switch-branch", { target: "staging" }]] as const) {
      const responses: unknown[] = [];
      await handleIPCMessage({ type, id: type, payload }, (message) => {
        if (message.type === "response") responses.push(message.payload);
      });
      expect(responses).toEqual([{ success: false, error: expect.stringContaining("requires Bun >= 999.0.0") }]);
      expect(git(checkout, "rev-parse", "HEAD")).toBe(originalHead);
      expect(git(checkout, "branch", "--show-current")).toBe("main");
      expect(readFileSync(localFile, "utf8")).toBe("Keep this file in place");
    }
  } finally {
    if (previousBundle === undefined) delete process.env.LUMIVERSE_BUNDLE_ID;
    else process.env.LUMIVERSE_BUNDLE_ID = previousBundle;
    rmSync(localFile);
  }
}, 90_000);

test.skipIf(process.env.LUMIVERSE_TEST_OPERATOR_UPGRADE !== "true")(
  "an older Operator runner installs Bun before stopping and relaunches with the verified executable",
  async () => {
    expect(meetsBunVersion(Bun.version, MINIMUM_BUN_VERSION)).toBe(false);
    const preparedCommit = commitRuntimeFloor(MINIMUM_BUN_VERSION);
    const previousEnv = { ...process.env };
    // Keep CI and developer runtime directories untouched, including the Windows cache.
    process.env.LOCALAPPDATA = join(directory, "local-app-data");
    if (process.platform === "win32") process.env.PSModulePath = "incompatible-powershell-module-path";
    delete process.env[BUN_EXECUTABLE_ENV];
    const stages: string[] = [];
    try {
      await applyUpdate(
        async () => {
          stages.push("stop");
          expect(git(checkout, "rev-parse", "HEAD")).toBe(originalHead);
          expect(process.env[BUN_EXECUTABLE_ENV]).toBeUndefined();
          // Race a background fetch after preflight. Only the validated SHA may be applied.
          commitRuntimeFloor("999.0.0");
          git(checkout, "fetch");
        },
        async () => {
          stages.push("start");
          expect(git(checkout, "rev-parse", "HEAD")).toBe(preparedCommit);
          const executable = process.env[BUN_EXECUTABLE_ENV]!;
          expect(existsSync(executable)).toBe(true);
          expect(executable).not.toBe(process.execPath);
          const child = Bun.spawnSync([executable, "--version"], { timeout: 10_000 });
          expect(child.exitCode).toBe(0);
          expect(child.stdout.toString().trim()).toBe(MINIMUM_BUN_VERSION);
        },
      );
      expect(stages).toEqual(["stop", "start"]);

      // A fresh launcher still pointing at the old system Bun must re-exec
      // with the prepared runtime and exit cleanly through the startup proxy.
      const relaunch = join(directory, "relaunch.ts");
      const runtimeModule = pathToFileURL(join(import.meta.dir, "../../src/runtime/bun-runtime.ts"));
      writeFileSync(relaunch, `
        import { bootstrapBunRuntime } from ${JSON.stringify(runtimeModule.href)};
        await bootstrapBunRuntime(process.cwd());
        console.log(Bun.version);
      `);
      delete process.env[BUN_EXECUTABLE_ENV];
      const child = Bun.spawnSync([process.execPath, "--no-env-file", relaunch], {
        cwd: checkout,
        timeout: 30_000,
      });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      expect(child.stdout.toString().trim().split(/\r?\n/).at(-1)).toBe(MINIMUM_BUN_VERSION);
    } finally {
      for (const key of [BUN_EXECUTABLE_ENV, "LOCALAPPDATA", "PSModulePath"]) {
        if (previousEnv[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnv[key];
      }
    }
  },
  285_000,
);
