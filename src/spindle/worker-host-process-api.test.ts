import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpindleManifest } from "lumiverse-spindle-types";
import { env } from "../env";
import * as transport from "./runtime-transport";
import { WorkerHostProcessApi } from "./worker-host-process-api";

function fixture(options: { getDelegatedUserId?: () => string | undefined } = {}) {
  const posted: Array<{
    type: string;
    requestId?: string;
    event?: { processId: string };
    result?: unknown;
    error?: string;
  }> = [];
  const api = new WorkerHostProcessApi({
    extensionId: "test-processes",
    manifest: { identifier: "test-processes" } as SpindleManifest,
    installScope: options.getDelegatedUserId ? "operator" : "user",
    installedByUserId: options.getDelegatedUserId ? null : "owner",
    getDelegatedUserId: options.getDelegatedUserId,
    storageRootPath: tmpdir,
    post: (message) => posted.push(message),
  });
  return {
    api,
    latestProcessId: (type: string) => posted.findLast((m) => m.type === type)!.event!.processId,
    replies: (requestId: string) => posted.filter((m) => m.type === "response" && m.requestId === requestId),
  };
}

test("frontend spawn replies once with readiness or the startup error", () => {
  const { api, latestProcessId, replies } = fixture();
  const options = { kind: "test", heartbeatTimeoutMs: 0 };
  try {
    api.handleFrontendProcessSpawn("ready", options);
    const ready = latestProcessId("frontend_process_lifecycle");
    api.handleFrontendProcessEvent(ready, "owner", "ready");
    api.handleFrontendProcessEvent(ready, "owner", "complete");
    expect(replies("ready")).toEqual([
      { type: "response", requestId: "ready", result: expect.objectContaining({ processId: ready, state: "running" }) },
    ]);

    api.handleFrontendProcessSpawn("unloaded", options);
    const unloaded = latestProcessId("frontend_process_lifecycle");
    api.handleFrontendProcessEvent(unloaded, "owner", "frontend_unloaded");
    expect(replies("unloaded")).toEqual([
      { type: "response", requestId: "unloaded", error: "Frontend extension unloaded before the process became ready" },
    ]);
  } finally {
    api.stopAllFrontendProcesses("backend_unloaded");
  }
});

test("delegated process access stays in its account", () => {
  let delegated: string | undefined;
  const { api, latestProcessId, replies } = fixture({ getDelegatedUserId: () => delegated });
  try {
    api.handleFrontendProcessSpawn("first", { kind: "test", userId: "owner", heartbeatTimeoutMs: 0 });
    const first = latestProcessId("frontend_process_lifecycle");
    api.handleFrontendProcessEvent(first, "owner", "ready");
    delegated = "other";
    api.handleFrontendProcessGet("get", first);
    api.handleFrontendProcessList("list", { userId: "owner" });
    api.handleFrontendProcessStop("stop", first, { userId: "owner" });
    expect(replies("get")[0]?.result).toBeNull();
    expect(replies("list")[0]?.result).toEqual([]);
    expect(replies("stop")[0]?.error).toContain("does not belong");
    api.handleFrontendProcessSpawn("second", { kind: "test", userId: "owner", heartbeatTimeoutMs: 0 });
    api.handleFrontendProcessEvent(latestProcessId("frontend_process_lifecycle"), "other", "ready");
    expect(replies("second")[0]?.result).toMatchObject({ userId: "other" });
  } finally {
    api.stopAllFrontendProcesses("backend_unloaded");
  }
});

test("backend startup failures and timeouts reply once on the spawn request", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lumiverse-managed-process-test-"));
  const previousDataDir = env.dataDir;
  env.dataDir = directory;
  const repo = join(directory, "extensions", "test-processes", "repo");
  const spawn = spyOn(transport, "createRuntimeTransport").mockImplementation(() => ({
    mode: "process", pid: null, postMessage() {}, terminate() {},
  }));
  const { api, latestProcessId, replies } = fixture();
  const options = { entry: "dist/task.js", startupTimeoutMs: 1_000, heartbeatTimeoutMs: 0 };
  try {
    await Bun.write(join(repo, options.entry), "export default () => {};");

    const outside = join(directory, "fixture-modules");
    await mkdir(outside);
    await Bun.write(join(outside, "task.js"), "export default () => {};");
    await symlink(outside, join(repo, "dist", "linked"), "junction");
    await api.handleBackendProcessSpawn("outside", { ...options, entry: "dist/linked/task.js" });
    expect(replies("outside")[0]?.error).toContain("unsafe backend process entry");
    expect(spawn).not.toHaveBeenCalled();

    await api.handleBackendProcessSpawn("failure", options);
    const failed = latestProcessId("backend_process_lifecycle");
    api.handleBackendProcessRuntimeMessage(failed, { type: "fail", error: "Startup failed" });
    api.handleBackendProcessRuntimeExit(failed, 1, null);
    expect(replies("failure")).toEqual([{ type: "response", requestId: "failure", error: "Startup failed" }]);

    await api.handleBackendProcessSpawn("timeout", options);
    await Bun.sleep(1_050);
    expect(replies("timeout")).toEqual([
      { type: "response", requestId: "timeout", error: "Backend process startup timed out" },
    ]);
  } finally {
    api.stopAllBackendProcesses("backend_unloaded");
    spawn.mockRestore();
    env.dataDir = previousDataDir;
    await rm(directory, { recursive: true, force: true });
  }
});
