import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configuredBunExecutable } from "../runtime/bun-runtime";
import { bunCmdForEnv } from "../utils/bun-cmd";
import { OWNED_BUN_ENV, subprocessSupervisor } from "../utils/subprocess-supervisor";
import { ownSubprocessTree } from "../utils/subprocess-tree";
import type { NativeRunnerValue } from "./native-runner-contract";
import { encodeNativeRunnerMessage, readNativeRunnerMessages, type NativeRunnerReply, type NativeRunnerRequestBody } from "./native-runner-protocol";

const START_TIMEOUT_MS = 45_000;
const CALL_TIMEOUT_MS = 60_000;
const LEASE_MS = 30 * 60_000;
const STOP_GRACE_MS = 5_000;

export function nativeRunnerCommand(runtime: string, hostEnv = process.env): string[] {
  const args = ["--no-env-file", runtime];
  return hostEnv.LUMIVERSE_BUN_METHOD && hostEnv.LUMIVERSE_BUN_PATH
    ? bunCmdForEnv(hostEnv, ...args)
    : [configuredBunExecutable(hostEnv), ...args];
}

function spawnRunner(home: string) {
  // Keep only paths and platform settings needed to start a headless process.
  // A private home avoids accidental reuse of existing browser profiles.
  const { PATH, Path, SystemRoot, WINDIR, ComSpec, PATHEXT, PREFIX, LANG, LC_ALL } = process.env;
  return Bun.spawn(nativeRunnerCommand(join(import.meta.dir, "native-runner-runtime.ts")), {
    cwd: import.meta.dir,
    env: {
      ...OWNED_BUN_ENV,
      PATH: PATH ?? Path,
      LANG, LC_ALL,
      HOME: home,
      TMPDIR: home,
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      ...(process.platform === "win32" ? {
        SystemRoot, WINDIR, ComSpec, PATHEXT,
        USERPROFILE: home, LOCALAPPDATA: join(home, "Local"), APPDATA: join(home, "Roaming"),
        TEMP: home, TMP: home,
      } : {}),
      ...(process.env.LUMIVERSE_IS_TERMUX === "true" ? { PREFIX } : {}),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    detached: process.platform !== "win32",
    windowsHide: true,
  });
}

function spawnWithPrivateHome() {
  const home = mkdtempSync(join(tmpdir(), "lumiverse-native-runner-"));
  try {
    return { child: spawnRunner(home), home };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

interface NativeRunnerLaunch {
  installationId: string;
  userId: string;
  sessionId: string;
  entryPath: string;
  workdir: string;
}

type PendingRequest = {
  id: number;
  kind: "start" | "call";
  resolve: (value: NativeRunnerValue) => void;
  reject: (reason: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

export class NativeRunnerSession {
  private readonly child: ReturnType<typeof spawnRunner>;
  private readonly tree: ReturnType<typeof ownSubprocessTree>;
  private readonly lease: ReturnType<typeof setTimeout>;
  private readonly output: ReadableStreamDefaultReader<Uint8Array>;
  private pending?: PendingRequest;
  private nextId = 0;
  private closing?: Promise<void>;
  private exited = false;
  readonly closed: Promise<void>;

  constructor(private readonly launch: NativeRunnerLaunch) {
    const { child, home } = spawnWithPrivateHome();
    this.child = child;
    this.tree = ownSubprocessTree(child);
    this.output = this.child.stdout.getReader();
    this.lease = setTimeout(() => { void this.stop("Native runner lease expired").catch(() => {}); }, LEASE_MS);
    subprocessSupervisor.track(this.tree, "spindle-native-runner", {
      owner: launch.installationId,
      shutdown: () => this.child.stdin.end(),
    });
    this.closed = this.tree.exited.then(async () => {
      this.exited = true;
      clearTimeout(this.lease);
      this.rejectPending(new Error("Native runner exited"));
      void this.output.cancel().catch(() => {});
      await rm(home, { recursive: true, force: true, maxRetries: 2 }).catch(error => {
        console.warn("[Spindle native runners] Could not remove the session home", error);
      });
    });
    void readNativeRunnerMessages(this.output, message => {
      if (!this.closing && !this.exited) this.receive(message as NativeRunnerReply);
    }).then(() => {
      if (!this.closing && !this.exited) return this.stop("Native runner closed its output pipe");
    }, () => this.stop("Native runner protocol failed")).catch(() => {});
  }

  async start(): Promise<void> {
    const { entryPath, workdir, sessionId, userId } = this.launch;
    await this.exchange({ type: "start", entryPath, workdir, sessionId, userId }, START_TIMEOUT_MS);
    if (this.closing || this.exited) throw new Error("Native runner session closed during startup");
  }

  call(payload: NativeRunnerValue): Promise<NativeRunnerValue> {
    if (payload === undefined) return Promise.reject(new Error("Native runner requests require a JSON value"));
    return this.exchange({ type: "call", payload }, CALL_TIMEOUT_MS);
  }

  stop(reason = "Native runner session closed"): Promise<void> {
    if (this.closing) return this.closing;
    clearTimeout(this.lease);
    this.rejectPending(new Error(reason));
    this.closing = subprocessSupervisor.stop(this.tree, STOP_GRACE_MS).then(() => this.closed);
    return this.closing;
  }

  private async exchange(body: NativeRunnerRequestBody, timeoutMs: number): Promise<NativeRunnerValue> {
    if (this.closing || this.exited) throw new Error("Native runner session is closed");
    if (this.pending) throw new Error("Native runner session already has a request in progress");
    const id = ++this.nextId;
    const frame = encodeNativeRunnerMessage({ id, ...body });
    const kind = body.type;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        void this.stop(`Native runner ${kind} timed out`).catch(() => {});
      }, timeoutMs);
      this.pending = { id, kind, resolve, reject, timeout };
      try {
        this.child.stdin.write(frame);
        void Promise.resolve(this.child.stdin.flush()).catch(() => this.stop("Native runner write failed")).catch(() => {});
      } catch {
        void this.stop("Native runner write failed").catch(() => {});
      }
    });
  }

  private takePending(): PendingRequest | undefined {
    const pending = this.pending;
    if (pending) clearTimeout(pending.timeout);
    this.pending = undefined;
    return pending;
  }

  private rejectPending(error: Error): void {
    this.takePending()?.reject(error);
  }

  private receive(message: NativeRunnerReply): void {
    const pending = this.pending;
    if (!pending || message?.id !== pending.id) {
      throw new Error("Unexpected native runner reply");
    }
    if (message.type === "error" && typeof message.message === "string" && message.message.length <= 500) {
      this.rejectPending(new Error(`Native runner: ${message.message}`));
    } else if (pending.kind === "start" && message.type === "ready") {
      this.takePending()?.resolve(null);
    } else if (pending.kind === "call" && message.type === "result" && Object.hasOwn(message, "value")) {
      this.takePending()?.resolve(message.value);
    } else {
      throw new Error("Invalid native runner reply");
    }
  }
}
