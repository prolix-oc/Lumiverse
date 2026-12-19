import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { bunCmd } from "../utils/bun-cmd";
import { OWNED_BUN_ENV, subprocessSupervisor } from "../utils/subprocess-supervisor";
import type { RuntimeTransportMode } from "./runtime-transport";

const applicationRoot = resolve(import.meta.dir, "../..");
const sourceEntry = join(import.meta.dir, "worker-runtime.ts");
// Bump this filename when the host changes the worker IPC protocol. An older
// packaged bundle can still be on disk after updating the backend source.
const bundleFile = "worker-runtime-v2.js";
export const WORKER_RUNTIME_BUNDLE = `dist/spindle/${bundleFile}`;

export async function buildWorkerRuntimeBundle(
  root = applicationRoot,
  outputDirectory = dirname(join(root, WORKER_RUNTIME_BUNDLE)),
): Promise<string> {
  const entry = join(outputDirectory, bundleFile);
  await mkdir(outputDirectory, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(root, "src/spindle/worker-runtime.ts")],
    outdir: outputDirectory,
    naming: bundleFile,
    target: "bun",
    format: "esm",
    minify: true,
    sourcemap: "linked",
    env: "disable",
  });
  if (!result.success || !existsSync(entry)) throw new Error("Spindle worker runtime bundle was not written");
  return entry;
}

let preparedEntry: Promise<string> | undefined;

function removeBuildDirectory(directory: string): void {
  try { rmSync(directory, { recursive: true, force: true }); } catch { /* best effort on exit */ }
}

async function prepareWorkerRuntime(): Promise<string> {
  const packaged = join(applicationRoot, WORKER_RUNTIME_BUNDLE);
  if (existsSync(packaged)) {
    console.info("[Spindle] Using the packaged worker runtime bundle");
    return packaged;
  }

  let directory: string | undefined;
  try {
    // Use a fresh directory in the application tree, which sandbox mode protects
    // from extension writes. All children in this backend use the same build.
    const workDirectory = join(applicationRoot, ".tmp");
    await mkdir(workDirectory, { recursive: true });
    const buildDirectory = await mkdtemp(join(workDirectory, "spindle-runtime-"));
    directory = buildDirectory;
    // Let the compiler's memory go when the build finishes.
    const builder = subprocessSupervisor.track(Bun.spawn({
      cmd: bunCmd("--no-env-file", import.meta.path, buildDirectory),
      env: { ...process.env, ...OWNED_BUN_ENV },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "inherit",
      windowsHide: true,
    }), "spindle-runtime-build");
    const exitCode = await builder.exited;
    const entry = join(buildDirectory, bundleFile);
    if (exitCode !== 0 || !existsSync(entry)) throw new Error(`Spindle runtime builder exited with code ${exitCode}`);
    process.once("exit", () => removeBuildDirectory(buildDirectory));
    console.info("[Spindle] Built the worker runtime bundle for this backend session");
    return entry;
  } catch (error) {
    if (directory) removeBuildDirectory(directory);
    console.warn("[Spindle] Worker runtime build failed, using the TypeScript entry:", error);
    return sourceEntry;
  }
}

export async function getWorkerRuntimePath(mode: RuntimeTransportMode): Promise<string> {
  const enabled = process.env.LUMIVERSE_SPINDLE_PREBUNDLE?.trim().toLowerCase();
  if (mode === "worker" || (enabled !== "true" && enabled !== "1")) return sourceEntry;
  return preparedEntry ??= prepareWorkerRuntime();
}

if (import.meta.main) await buildWorkerRuntimeBundle(applicationRoot, process.argv[2]);
