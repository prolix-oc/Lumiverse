import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";

export const NATIVE_RUNNER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface RunnerManifest {
  permissions?: readonly string[];
  native_runners?: unknown;
}

export function validateNativeRunnerDeclarations(manifest: RunnerManifest): void {
  const entries = manifest.native_runners;
  if (entries === undefined) return;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("spindle.json native_runners must map runner IDs to built JavaScript entries");
  }
  if (!Array.isArray(manifest.permissions) || !manifest.permissions.includes(NATIVE_RUNNER_PERMISSION)) {
    throw new Error(`Declaring native runners requires the ${NATIVE_RUNNER_PERMISSION} permission`);
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (!NATIVE_RUNNER_ID.test(id)) throw new Error("Invalid native runner ID in spindle.json");
    if (typeof entry !== "string" || !entry.startsWith("dist/") || !/\.(?:js|mjs|cjs)$/.test(entry)
      || /[\\:\x00-\x1f]/.test(entry) || entry.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error(`Native runner '${id}' must point to a built JavaScript file under dist/`);
    }
  }
}

function isInside(root: string, path: string): boolean {
  const name = relative(root, path);
  return Boolean(name) && name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

export function resolveNativeRunnerEntry(repoPath: string, manifest: RunnerManifest, runnerId: string) {
  validateNativeRunnerDeclarations(manifest);
  const entries = (manifest.native_runners ?? {}) as Record<string, string>;
  if (!Object.hasOwn(entries, runnerId)) throw new Error(`Native runner '${runnerId}' is not declared by this extension`);
  const workdir = realpathSync(repoPath);
  let dist: string;
  let entryPath: string;
  try {
    dist = realpathSync(join(workdir, "dist"));
    entryPath = realpathSync(join(workdir, entries[runnerId]!));
  } catch {
    throw new Error(`Built entry for native runner '${runnerId}' is missing`);
  }
  if (!isInside(workdir, dist) || !isInside(dist, entryPath) || !statSync(entryPath).isFile()) {
    throw new Error(`Native runner '${runnerId}' must resolve to a file inside this extension's dist/ directory`);
  }
  return { workdir, entryPath };
}
