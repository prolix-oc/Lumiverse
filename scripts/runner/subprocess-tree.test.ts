import { test } from "bun:test";
import { join } from "node:path";
import { spawnBundleBackend, type BundleBackend } from "../../src/runtime/bundle-backend";
import { launchServerProcess } from "./server-process-launcher";

async function expectGone(pid: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await Bun.sleep(10);
  }
  throw new Error(`Descendant PID ${pid} survived backend shutdown`);
}

for (const force of [false, true]) test.skipIf(process.platform === "win32")(`Bun parent-death protection cleans detached backends when the launcher ${force ? "is killed" : "exits"}`, async () => {
  const ready = Promise.withResolvers<{ backendPid: number; descendantPid: number }>();
  const launcher = Bun.spawn([process.execPath, join(import.meta.dir, "../../src/runtime/test-fixtures/orphan-launcher.ts")], {
    // Disable protection on this owner to isolate the backend's parent watch.
    env: { ...process.env, BUN_FEATURE_FLAG_NO_ORPHANS: "0" }, stdout: "ignore", stderr: "inherit", ipc: ready.resolve,
  });
  let pids: { backendPid: number; descendantPid: number } | undefined;
  try {
    pids = await within(ready.promise);
    if (force) launcher.kill("SIGKILL"); else launcher.send({ type: "exit" });
    await within(launcher.exited);
    await expectGone(pids.backendPid);
    await expectGone(pids.descendantPid);
  } finally {
    launcher.kill("SIGKILL");
    await launcher.exited;
    if (pids) for (const pid of [pids.backendPid, pids.descendantPid]) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
  }
});

async function within<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Backend control timed out")), 5000);
    })]);
  } finally { clearTimeout(timer!); }
}

for (const launch of ["bundle", "checkout-ipc", "checkout-socket"] as const) {
  for (const force of [false, true]) test.skipIf(process.platform === "win32")(`${launch} reaps descendants when the backend ${force ? "is force killed" : "exits first"}`, async () => {
    const ready = Promise.withResolvers<{ payload: { descendantPid: number } }>();
    const cmd = [process.execPath, join(import.meta.dir, "../../src/runtime/test-fixtures/orphan-backend-child.ts")];
    let descendantPid: number | undefined;
    let backend: BundleBackend | undefined;
    let checkout: ReturnType<typeof launchServerProcess> | undefined;
    try {
      if (launch === "bundle") backend = spawnBundleBackend({ cmd, env: { ...process.env }, desktop: true, serve: true,
        onMessage: message => ready.resolve(message as { payload: { descendantPid: number } }), onError: ready.reject, onDisconnect() {} });
      else checkout = launchServerProcess({ cmd, env: { ...process.env }, cwd: process.cwd(), transport: launch === "checkout-ipc" ? "ipc" : "socket",
        onMessage: message => ready.resolve(message as { payload: { descendantPid: number } }), onControlError: ready.reject, onControlDisconnect() {}, writeOutput() {} });
      descendantPid = (await within(ready.promise)).payload.descendantPid;
      const proc = backend ?? checkout!.proc;
      if (force) proc.kill("SIGKILL");
      else if (backend) backend.send({ type: "exit" });
      else checkout!.control.send({ type: "exit" });
      await within(proc.exited);
      await expectGone(descendantPid);
    } finally {
      backend?.close();
      checkout?.control.close();
      (backend ?? checkout?.proc)?.kill("SIGKILL");
      if (backend ?? checkout) await (backend ?? checkout!.proc)!.exited;
      if (descendantPid) { try { process.kill(descendantPid, "SIGKILL"); } catch {} }
    }
  });
}
