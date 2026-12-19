/** For a child launched with detached:true on POSIX. Never pass an arbitrary PID. */
export function killSubprocessTree(pid: number): void {
  if (process.platform === "win32") {
    // Must run while the root still exists: Windows cannot walk a dead PID's
    // descendants. Bun's no-orphans job also covers normal/abrupt parent exit.
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  } else {
    try { process.kill(-pid, "SIGKILL"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  }
}

/** Call only for children launched in their own POSIX process group. */
export function ownSubprocessTree(child: Pick<Bun.Subprocess, "pid" | "exited" | "kill">) {
  let owned = true;
  const cleanup = () => {
    if (!owned) return;
    owned = false;
    killSubprocessTree(child.pid);
  };
  return {
    pid: child.pid,
    exited: child.exited.then(code => {
      if (process.platform !== "win32") cleanup();
      // On Windows Bun's native job and Desktop's retained job own this tree.
      // taskkill cannot discover descendants after the root has exited.
      else owned = false;
      return code;
    }),
    kill(signal: NodeJS.Signals | number = "SIGTERM") {
      if (signal === "SIGKILL" || signal === 9) cleanup();
      return child.kill(signal);
    },
  };
}
