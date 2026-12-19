/** A process stays owned until Bun confirms exit, including during shutdown. */
export type OwnedSubprocess = Pick<Bun.Subprocess, "pid" | "exited" | "kill">;
export interface SubprocessStatus {
  pid: number;
  parentPid: number;
  purpose: string;
  owner: string;
  startedAt: number;
  state: "running" | "stopping";
}
interface Entry {
  status: SubprocessStatus;
  shutdown?: () => void;
  stopping?: Promise<void>;
}

export class SubprocessSupervisor {
  private readonly entries = new Map<OwnedSubprocess, Entry>();
  private closing = false;

  track<T extends OwnedSubprocess>(child: T, purpose: string, options: { owner?: string; shutdown?: () => void } = {}): T {
    if (this.entries.has(child)) return child;
    const entry: Entry = {
      status: { pid: child.pid, parentPid: process.pid, purpose, owner: options.owner ?? "backend", startedAt: Date.now(), state: "running" },
      shutdown: options.shutdown,
    };
    this.entries.set(child, entry);
    void child.exited.then(() => this.entries.delete(child), () => {
      // A rejected exit observation is not evidence of termination. Retain
      // ownership so shutdown still attempts to kill this process.
      console.error(`[subprocess] Unable to observe exit of ${purpose} (PID ${child.pid})`);
    });
    // A launch racing shutdown must be stopped too, never escape the snapshot.
    if (this.closing) void this.stop(child).catch(error => console.error("[subprocess] Late launch cleanup failed:", error));
    return child;
  }

  get status(): SubprocessStatus[] { return [...this.entries.values()].map(entry => ({ ...entry.status })); }

  stop(child: OwnedSubprocess, graceMs = 1_000): Promise<void> {
    const entry = this.entries.get(child);
    if (!entry) return child.exited.then(() => {});
    if (entry.stopping) return entry.stopping;
    entry.status.state = "stopping";
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* an exit can race the timer */ }
    }, graceMs);
    entry.stopping = child.exited.then(() => {}).finally(() => clearTimeout(timer));
    try {
      if (entry.shutdown) entry.shutdown();
      else child.kill("SIGTERM");
    } catch {
      try { child.kill("SIGTERM"); } catch { /* force timer still owns cleanup */ }
    }
    return entry.stopping;
  }

  beginShutdown(): void { this.closing = true; }

  async shutdown(graceMs = 1_000): Promise<void> {
    this.beginShutdown();
    while (this.entries.size) {
      await Promise.all([...this.entries.keys()].map(child => this.stop(child, graceMs)));
    }
  }

  /** Synchronous fallback for process.exit and startup failures. */
  killAll(): void {
    this.beginShutdown();
    for (const child of this.entries.keys()) {
      try { child.kill("SIGKILL"); } catch { /* already exited */ }
    }
  }
}

export const subprocessSupervisor = new SubprocessSupervisor();
process.once("exit", () => subprocessSupervisor.killAll());

/** Read at process startup by Bun, including inherited child runtimes. */
export const OWNED_BUN_ENV = { BUN_FEATURE_FLAG_NO_ORPHANS: "1" } as const;
