import { expect, test } from "bun:test";
import { SubprocessSupervisor, type OwnedSubprocess } from "./subprocess-supervisor";

function fakeChild(pid = 123) {
  const exit = Promise.withResolvers<number>();
  const signals: unknown[] = [];
  const child: OwnedSubprocess = { pid, exited: exit.promise, kill(signal) {
    signals.push(signal);
    if (signal === "SIGKILL") exit.resolve(137);
  } };
  return { child, signals, exit };
}

test("completed processes disappear, but returned diagnostics cannot mutate ownership", async () => {
  const supervisor = new SubprocessSupervisor();
  const { child, exit } = fakeChild();
  supervisor.track(child, "report", { owner: "session-a" });
  const snapshot = supervisor.status;
  expect(snapshot[0]).toMatchObject({ pid: 123, purpose: "report", owner: "session-a", state: "running" });
  snapshot[0]!.purpose = "changed";
  expect(supervisor.status[0]!.purpose).toBe("report");
  exit.resolve(0);
  await child.exited;
  expect(supervisor.status).toEqual([]);
});

test("shutdown requests graceful exit once and retains ownership until confirmed exit", async () => {
  const supervisor = new SubprocessSupervisor();
  const { child, exit, signals } = fakeChild();
  let requested = 0;
  supervisor.track(child, "vectorizer", { shutdown: () => { requested++; } });
  const stopped = supervisor.stop(child, 100);
  expect(supervisor.stop(child)).toBe(stopped);
  expect(supervisor.status[0]!.state).toBe("stopping");
  expect(requested).toBe(1);
  expect(signals).toEqual([]);
  exit.resolve(0);
  await stopped;
  expect(supervisor.status).toEqual([]);
});

test("a stuck child is forcibly killed and reaped", async () => {
  const supervisor = new SubprocessSupervisor();
  const { child, signals } = fakeChild();
  supervisor.track(child, "stuck-maintenance");
  await supervisor.shutdown(10);
  expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(supervisor.status).toEqual([]);
});

test("broken control channels fall back to signals and launches racing shutdown are also stopped", async () => {
  const supervisor = new SubprocessSupervisor();
  const first = fakeChild();
  supervisor.track(first.child, "broken-control", { shutdown() { throw new Error("closed"); } });
  const stopped = supervisor.shutdown(10);
  const second = fakeChild(124);
  supervisor.track(second.child, "late-launch", { shutdown() { second.exit.resolve(0); } });
  await stopped;
  expect(first.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(supervisor.status).toEqual([]);
});

test("real Bun processes which ignore termination cannot survive supervisor shutdown", async () => {
  const supervisor = new SubprocessSupervisor();
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000)'], { stdout: "pipe", stderr: "inherit" });
  supervisor.track(child, "real-stuck-child");
  try {
    const reader = child.stdout.getReader();
    await reader.read();
    reader.releaseLock();
    await supervisor.shutdown(20);
    expect(child.signalCode).toBe("SIGKILL");
    expect(supervisor.status).toEqual([]);
  } finally { child.kill("SIGKILL"); await child.exited; }
});
