import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("real assembly workers receive warm Cortex context and preserve recall during regeneration", async () => {
  // A separate process sets DATA_DIR before imports so both isolates share a
  // disposable on-disk database without disturbing other tests' module state.
  // Clean up from the parent after the worker process releases its SQLite locks on Windows.
  const dataDir = mkdtempSync(join(tmpdir(), "lumiverse-memory-worker-"));
  try {
    const child = Bun.spawn([process.execPath, "--no-env-file", resolve(import.meta.dir, "../../tests/fixtures/memory-prompt-worker.ts")], {
      env: { ...process.env, DATA_DIR: dataDir },
      stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect(exitCode, stderr + stdout).toBe(0);
    expect(stdout).toContain("memory worker integration passed");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
