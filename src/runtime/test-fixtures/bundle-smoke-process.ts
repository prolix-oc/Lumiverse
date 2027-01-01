import { join } from "node:path";

export const smokeStartupTimeoutMs = 120_000;
export const smokeReplyTimeoutMs = 15_000;
// Keep Bun's test deadline outside the startup, request and cleanup deadlines.
export const pipeSmokeTestTimeoutMs = 210_000;

export async function smokePhase<T>(label: string, work: () => T | Promise<T>, timeoutMs = smokeReplyTimeoutMs): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } catch (error) {
    throw new Error(`Waiting for ${label} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

export async function terminateSmokeProcess(child: Bun.Subprocess, windowsSystem: string): Promise<void> {
  const isRunning = () => child.exitCode === null && !child.signalCode;
  if (!isRunning()) return;
  try {
    if (process.platform === "win32") {
      const taskkill = Bun.spawn([join(windowsSystem, "taskkill.exe"), "/PID", String(child.pid), "/T", "/F"], {
        stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: 5_000, killSignal: "SIGKILL",
      });
      await smokePhase("Windows process tree termination", () => taskkill.exited, 6_000);
    }
  } finally {
    if (isRunning()) child.kill("SIGKILL");
    await smokePhase("the terminated smoke process to exit", () => child.exited, 5_000);
  }
}

type PipeSmokeChild = Bun.Subprocess<"pipe", "pipe", "pipe">;

export async function runPipeSmoke(
  command: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; windowsSystem: string },
  exchange: (child: PipeSmokeChild) => Promise<void>,
) {
  const child = Bun.spawn(command, {
    cwd: options.cwd, env: options.env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const stderr = new Response(child.stderr).bytes();
  // Drain concurrently and report any read failure when collecting the result.
  void stderr.catch(() => {});
  try {
    await exchange(child);
    const [exitCode, stderrBytes] = await smokePhase("the pipe host to exit after parent disconnect", () => Promise.all([
      child.exited, stderr,
    ]));
    return { exitCode, stderr: stderrBytes };
  } catch (error) {
    // EOF and a failed write can arrive before Bun delivers the child's exit.
    await smokePhase("the pipe host exit status", () => child.exited, 500).catch(() => {});
    const cleanupError = await terminateSmokeProcess(child, options.windowsSystem).catch((cause: unknown) => String(cause));
    const diagnostics = await smokePhase("pipe host stderr", () => stderr, 1_000).then(
      (bytes) => new TextDecoder().decode(bytes).trim(),
      (cause: unknown) => String(cause),
    );
    const exit = child.exitCode === null ? child.signalCode ?? "unavailable" : `code ${child.exitCode}`;
    const details = [`Pipe host PID ${child.pid}, exit ${exit}`, diagnostics, cleanupError]
      .filter(Boolean).join("\n");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${details}`, { cause: error });
  }
}
