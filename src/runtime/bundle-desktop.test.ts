import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pipeSmokeTestTimeoutMs, runPipeSmoke, smokePhase, smokeStartupTimeoutMs } from "./test-fixtures/bundle-smoke-process";

const windowsSystem = process.platform === "win32"
  ? join(process.env.SystemRoot || process.env.SYSTEMROOT || process.env.WINDIR || "C:\\Windows", "System32")
  : "";

for (const compiled of [false, true]) {
  test(`desktop callbacks and parent disconnect through ${compiled ? "compiled" : "interpreted"} native pipes`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "lumiverse-desktop-channel-"));
    const token = "desktop-channel-regression-token";
    const defaults = { format: 1, dataDir: join(directory, "data 🌌"), port: 7860, host: "127.0.0.1" };
    const fixture = join(directory, "desktop.ts");
    const binary = join(directory, process.platform === "win32" ? "desktop.exe" : "desktop");
    try {
      writeFileSync(fixture, `
        import { BundleDesktopChannel } from ${JSON.stringify(resolve(import.meta.dir, "bundle-desktop.ts"))};
        const channel = new BundleDesktopChannel(${JSON.stringify(defaults)}, {branch:"staging",version:"test"} as any,
          async () => {}, () => process.exit(0));
        channel.needsSetup();
        await channel.configuration;
      `);
      if (compiled) {
        const result = await Bun.build({ entrypoints: [fixture], minify: true,
          compile: { outfile: binary, autoloadDotenv: false, autoloadBunfig: false } });
        if (!result.success) throw new AggregateError(result.logs, "Desktop fixture compilation failed");
      }
      const command = compiled ? [binary, "--desktop"] : [process.execPath, "--no-env-file", fixture];
      const nativeCommand = windowsSystem ? [join(windowsSystem, "WindowsPowerShell", "v1.0", "powershell.exe"),
        "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
        resolve(import.meta.dir, "../../scripts/windows-native-pipe-host.ps1")] : command;
      const result = await runPipeSmoke(nativeCommand, {
        cwd: windowsSystem || directory,
        env: { ...process.env, PATH: "", LUMIVERSE_DESKTOP_CHANNEL_TOKEN: token, LUMIVERSE_NATIVE_SMOKE_COMMAND: JSON.stringify(command) },
        windowsSystem,
      }, async (child) => {
        const reader = child.stdout.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const frame = async () => {
          while (!buffer.includes("\n")) {
            const { value, done } = await reader.read();
            if (done) throw new Error("Desktop channel closed before replying");
            buffer += decoder.decode(value, { stream: true });
          }
          const end = buffer.indexOf("\n");
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          expect(line.startsWith("\x1e")).toBe(true);
          const result = JSON.parse(line.slice(1));
          expect(result.token).toBe(token);
          return result;
        };
        await smokePhase("desktop status and setup frames", async () => {
          expect((await frame()).type).toBe("status");
          expect((await frame()).type).toBe("setup");
        }, smokeStartupTimeoutMs);
        // Neither command may wait for EOF. Split a UTF-8 code point across
        // writes too, as native pipe reads can split anywhere.
        await smokePhase("the desktop defaults reply", async () => {
          const request = new TextEncoder().encode(JSON.stringify({ id: "defaults 🌌", type: "defaults" }) + "\n");
          const split = request.indexOf(0xf0) + 2;
          await child.stdin.write(request.slice(0, split));
          await child.stdin.flush();
          await Bun.sleep(30);
          await child.stdin.write(request.slice(split));
          await child.stdin.flush();
          expect(await frame()).toEqual({ token, type: "response", id: "defaults 🌌", success: true, data: defaults });
        });
        await smokePhase("the desktop status reply", async () => {
          await child.stdin.write(JSON.stringify({ id: "status", type: "status" }) + "\r\n");
          await child.stdin.flush();
          expect(await frame()).toMatchObject({ type: "response", id: "status", success: true, data: { setupState: "setup" } });
        });
        expect(child.exitCode).toBeNull();
        await smokePhase("desktop stdin to close", () => child.stdin.end());
      });
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(result.stderr)).toBe("");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, pipeSmokeTestTimeoutMs);
}

test("pipe smoke identifies the failed exchange and reports the child's exit and stderr", async () => {
  const command = [process.execPath, "--no-env-file", "-e", `await Bun.write(Bun.stderr, "fixture launch failed"); process.exit(23)`];
  const failed = runPipeSmoke(command, { cwd: tmpdir(), env: process.env, windowsSystem }, async (child) => {
    await smokePhase("the first reply", async () => {
      if ((await child.stdout.getReader().read()).done) throw new Error("pipe closed before replying");
    });
  });
  await expect(failed).rejects.toThrow(/Waiting for the first reply failed: pipe closed before replying\nPipe host PID \d+, exit code 23\nfixture launch failed/);
});
