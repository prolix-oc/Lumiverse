import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { delimiter, dirname, join, resolve, win32 } from "node:path";

export const MINIMUM_BUN_VERSION = "1.5.0";
export const BUN_EXECUTABLE_ENV = "LUMIVERSE_BUN_EXECUTABLE";
const RUNTIME_INSTALL_TIMEOUT_MS = 120_000;

interface RuntimeEnvironment {
  [key: string]: string | undefined;
}

export function meetsBunVersion(value: string, minimum: string): boolean {
  const parse = (text: string): number[] => text
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => Number.isFinite(part) ? part : 0);
  const actual = parse(value);
  const required = parse(minimum);
  const length = Math.max(actual.length, required.length);
  for (let index = 0; index < length; index += 1) {
    const left = actual[index] ?? 0;
    const right = required[index] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
}

export function bunVersionFromManifest(contents: string): string {
  const manifest = JSON.parse(contents) as {
    engines?: { bun?: unknown };
    packageManager?: unknown;
  };
  const engine = typeof manifest.engines?.bun === "string" ? manifest.engines.bun : "";
  const engineMatch = engine.match(/(\d+\.\d+\.\d+)/);
  const manager = typeof manifest.packageManager === "string" ? manifest.packageManager : "";
  const managerMatch = manager.match(/^bun@(\d+\.\d+\.\d+)/);
  const declared = engineMatch?.[1] || managerMatch?.[1];
  // The destination manifest may raise the floor for an older runner.
  return declared && meetsBunVersion(declared, MINIMUM_BUN_VERSION) ? declared : MINIMUM_BUN_VERSION;
}

/** Read the floor at use time so a long-running runner notices pulled updates. */
export function requiredBunVersion(projectRoot: string): string {
  try {
    return bunVersionFromManifest(readFileSync(join(projectRoot, "package.json"), "utf8"));
  } catch {
    // The compiled-in floor still gives a useful failure when the manifest is
    // temporarily unreadable during a checkout operation.
  }
  return MINIMUM_BUN_VERSION;
}

export function windowsRuntimeRoot(
  minimum: string,
  env: RuntimeEnvironment = process.env,
  projectRoot: string = resolve(import.meta.dir, "../.."),
): string {
  const base = env.LOCALAPPDATA
    || (env.USERPROFILE ? win32.join(env.USERPROFILE, "AppData", "Local") : "");
  return base
    ? win32.join(base, "Lumiverse", "runtimes", `bun-${minimum}`)
    : join(projectRoot, "data", ".bun-runtime", `bun-${minimum}`);
}

export function configuredBunExecutable(env: RuntimeEnvironment = process.env): string {
  return env[BUN_EXECUTABLE_ENV] || process.execPath;
}

/**
 * Non-Windows launchers may have reached the current Bun through an external
 * compatibility wrapper (for example Termux `grun`). If this process already
 * satisfies the floor, it is authoritative: respawning `process.execPath` just
 * to probe it can discard that wrapper even though the current runtime works.
 */
export function canTrustCurrentBunRuntime(
  value: string,
  minimum: string,
  target: NodeJS.Platform = process.platform,
): boolean {
  return target !== "win32" && meetsBunVersion(value, minimum);
}

function runtimePath(root: string, target: NodeJS.Platform): string {
  return target === "win32" ? win32.join(root, "bin", "bun.exe") : join(root, "bin", "bun");
}

async function probeVersion(executable: string): Promise<string | null> {
  if (!existsSync(executable)) return null;
  try {
    const proc = Bun.spawn({
      cmd: [executable, "--version"],
      timeout: 10_000,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const [output, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    const version = output.trim();
    return exitCode === 0 && /^\d+\.\d+\.\d+(?:[-+]\S+)?$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

function withRuntimeOnPath(env: RuntimeEnvironment, executable: string): RuntimeEnvironment {
  const next: RuntimeEnvironment = { ...env, [BUN_EXECUTABLE_ENV]: executable };
  const isWindows = process.platform === "win32";
  const separator = isWindows ? ";" : delimiter;
  const pathKeys = Object.keys(next).filter((key) => isWindows ? key.toLowerCase() === "path" : key === "PATH");
  const current = pathKeys.map((key) => next[key]).filter(Boolean).join(separator);
  for (const key of pathKeys) delete next[key];
  const runtimeDir = isWindows ? win32.dirname(executable) : dirname(executable);
  next.PATH = [runtimeDir, current].filter(Boolean).join(separator);
  return next;
}

async function installWindowsRuntime(
  projectRoot: string,
  installRoot: string,
  minimum: string,
): Promise<void> {
  const installer = join(projectRoot, "scripts", "install-bun-runtime.ps1");
  // Rebuild the module path at Windows PowerShell startup so the installer
  // can use its own Archive module even when Bun was started from PowerShell 7.
  const installerEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
  );
  await runRuntimeInstaller([
    "powershell.exe",
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-File", installer,
    "-InstallRoot", installRoot,
    "-MinimumVersion", minimum,
  ], projectRoot, installerEnv);
}

async function installUnixRuntime(projectRoot: string, installRoot: string, minimum: string): Promise<void> {
  // Isolate the official installer's shell configuration in the staging directory.
  await runRuntimeInstaller([
    "bash", "-o", "pipefail", "-c",
    'curl -fsSL --max-time 30 https://bun.sh/install | bash -s -- "$1"',
    "install-bun", `bun-v${minimum}`,
  ], projectRoot, {
    ...process.env,
    BUN_INSTALL: installRoot,
    HOME: installRoot,
    XDG_CONFIG_HOME: installRoot,
    SHELL: "/bin/sh",
  });
}

async function runRuntimeInstaller(cmd: string[], projectRoot: string, env: RuntimeEnvironment): Promise<void> {
  const proc = Bun.spawn({
    cmd,
    cwd: projectRoot,
    env,
    timeout: RUNTIME_INSTALL_TIMEOUT_MS,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) throw new Error(`Bun runtime installer exited with code ${exitCode}`);
}

/** Validate the destination's runtime without changing the running server's environment. */
export async function prepareBunRuntime(projectRoot: string, minimum: string): Promise<string> {
  const target = process.platform;
  const env = process.env;

  // A packaged release owns its pinned runtime. Never replace it through the
  // Windows side-by-side installer or select a separate system runtime.
  if (env.LUMIVERSE_BUNDLE_ID) {
    if (!meetsBunVersion(Bun.version, minimum)) throw new Error(`This server bundle requires Bun >= ${minimum}. Download a newer server artifact.`);
    return process.execPath;
  }

  // On native Termux, start.sh may have launched this exact Bun binary through
  // grun/proot. The raw process.execPath is not executable by Android itself,
  // so probing it would incorrectly report a working Bun as too old.
  if (canTrustCurrentBunRuntime(Bun.version, minimum, target)) {
    return process.execPath;
  }

  if (env.LUMIVERSE_IS_TERMUX === "true") {
    throw new Error(`Bun ${Bun.version} is too old. Lumiverse requires Bun >= ${minimum}. Run ./start.sh --upgrade-bun in Termux.`);
  }

  const configured = env[BUN_EXECUTABLE_ENV];
  const localRoot = target === "win32"
    ? windowsRuntimeRoot(minimum, env, projectRoot)
    : join(projectRoot, "data", ".bun-runtime", `bun-${minimum}`);
  const localRuntime = runtimePath(localRoot, target);
  const candidates = [configured, process.execPath, localRuntime].filter(
    (candidate, index, all): candidate is string => Boolean(candidate) && all.indexOf(candidate) === index,
  );

  for (const candidate of candidates) {
    const version = await probeVersion(candidate);
    if (version && meetsBunVersion(version, minimum)) return candidate;
  }

  if (target !== "win32" && target !== "linux" && target !== "darwin") {
    throw new Error(`Bun ${Bun.version} is too old. Install Bun >= ${minimum} and restart Lumiverse.`);
  }

  // Populate a sibling staging directory first. The live Bun may be locked on
  // Windows, and two checkouts may share the same versioned Windows cache.
  console.warn(`[runtime] Installing Bun ${minimum} for Lumiverse...`);
  const parent = dirname(localRoot);
  let staging: string | undefined;
  try {
    mkdirSync(parent, { recursive: true });
    staging = mkdtempSync(join(parent, `.bun-${minimum}-`));
    const install = target === "win32" ? installWindowsRuntime : installUnixRuntime;
    await install(projectRoot, staging, minimum);
    const stagedRuntime = runtimePath(staging, target);
    const version = await probeVersion(stagedRuntime);
    if (!version || !meetsBunVersion(version, minimum)) throw new Error("the installed executable failed its version check");
    mkdirSync(dirname(localRuntime), { recursive: true });
    try {
      renameSync(stagedRuntime, localRuntime);
    } catch (error) {
      const concurrentVersion = await probeVersion(localRuntime);
      if (!concurrentVersion || !meetsBunVersion(concurrentVersion, minimum)) throw error;
    }
    return localRuntime;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to prepare Bun ${minimum} for Lumiverse: ${message}`, { cause: error });
  } finally {
    if (staging) {
      try { rmSync(staging, { recursive: true, force: true }); } catch {}
    }
  }
}

export async function ensureBunRuntime(projectRoot: string, minimum = requiredBunVersion(projectRoot)): Promise<string> {
  const executable = await prepareBunRuntime(projectRoot, minimum);
  process.env[BUN_EXECUTABLE_ENV] = executable;
  return executable;
}

/** Re-run a directly launched script under the validated runtime and proxy it. */
export async function bootstrapBunRuntime(projectRoot: string): Promise<void> {
  const minimum = requiredBunVersion(projectRoot);
  const executable = await ensureBunRuntime(projectRoot, minimum);
  const normalize = (path: string): string => process.platform === "win32"
    ? win32.normalize(path).toLowerCase()
    : resolve(path);
  if (normalize(executable) === normalize(process.execPath) && meetsBunVersion(Bun.version, minimum)) return;

  console.log(`[startup] Restarting Lumiverse with Bun >= ${minimum}...`);
  const child = Bun.spawn({
    cmd: [executable, ...process.argv.slice(1)],
    cwd: process.cwd(),
    env: withRuntimeOnPath(process.env, executable),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });

  // When this is the backend child of an older runner, the runner owns this
  // proxy PID. Forward its lifecycle signals to the replacement process so a
  // normal restart still shuts down databases/workers cleanly and cannot leave
  // the upgraded backend orphaned.
  let forceKill: ReturnType<typeof setTimeout> | null = null;
  const forwardSignal = (signal: NodeJS.Signals): void => {
    try { child.kill(signal); } catch {}
    if (signal === "SIGTERM" && forceKill === null) {
      forceKill = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 10_000);
    }
  };
  const onSigterm = (): void => forwardSignal("SIGTERM");
  const onSigint = (): void => forwardSignal("SIGINT");
  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);

  const exitCode = await child.exited;
  if (forceKill !== null) clearTimeout(forceKill);
  process.off("SIGTERM", onSigterm);
  process.off("SIGINT", onSigint);
  process.exit(exitCode);
}
