import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getUserExtensionPath } from "../auth/provision";
import { env } from "../env";
import * as ephemeralPool from "./ephemeral-pool.service";
import * as manager from "./manager.service";
import { WorkerHostStorageApi } from "./worker-host-storage-api";

const userId = "a676af0a-ab92-40d4-9f11-c6dfcf0dd736";

test("storage rejects linked directories for reads, writes and directory listings", () => {
  const previousDataDir = env.dataDir;
  const directory = mkdtempSync(join(tmpdir(), "spindle-storage-links-"));
  env.dataDir = directory;
  const responses: Array<{ result?: unknown; error?: string }> = [];
  const api = new WorkerHostStorageApi({
    identifier: "linked_test", installScope: "operator", installedByUserId: null,
    hasPermission: () => true, postResponse: response => responses.push(response),
  });
  try {
    const storage = manager.getStoragePath("linked_test");
    const sibling = join(directory, "sibling");
    mkdirSync(sibling);
    const file = join(sibling, "fixture.txt");
    writeFileSync(file, "fixture");
    symlinkSync(sibling, join(storage, "linked"), "junction");
    api.handleStorageRead("read", "linked/fixture.txt");
    api.handleStorageWrite("write", "linked/fixture.txt", "changed");
    api.handleStorageList("list", "linked");
    expect(responses.map(response => response.error)).toEqual(Array(3).fill(expect.stringContaining("without links")));
    expect(readFileSync(file, "utf8")).toBe("fixture");
  } finally {
    env.dataDir = previousDataDir;
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["user", "operator"] as const)("ephemeral expiry is enforced on every read surface (%s scope)", async (installScope) => {
  const originalDataDir = env.dataDir;
  const directory = mkdtempSync(join(tmpdir(), "spindle-ephemeral-"));
  env.dataDir = directory;
  const start = Date.now();
  const clock = spyOn(Date, "now").mockReturnValue(start);
  const extensions = spyOn(manager, "list").mockResolvedValue([]);
  const pool = spyOn(ephemeralPool, "getEphemeralPoolConfig").mockResolvedValue({
    globalMaxBytes: 1024, extensionDefaultMaxBytes: 1024, extensionMaxOverrides: {}, reservationTtlMs: 1000,
  });
  const responses = new Map<string, { result?: unknown; error?: string }>();
  const api = new WorkerHostStorageApi({
    identifier: "ephemeral_test",
    installedByUserId: installScope === "user" ? userId : null,
    installScope,
    hasPermission: () => true,
    postResponse: (message) => responses.set(message.requestId, message),
  });
  try {
    await api.handleEphemeralWrite("write-text", "cache/expired.txt", "temporary", 50);
    await api.handleEphemeralWriteBinary("write-bin", "cache/expired.bin", new Uint8Array([0, 128]), 50);
    await api.handleEphemeralWrite("write-proto", "__proto__", "temporary root file", 50);
    await api.handleEphemeralWrite("write-live", "cache/live.txt", "still available", 100);
    await api.handleEphemeralWrite("write-no-ttl", "cache/no-ttl.txt", "retained");
    expect([...responses.values()].map(response => response.result)).toEqual([true, true, true, true, true]);

    const storageRoot = installScope === "user"
      ? getUserExtensionPath(userId, "ephemeral_test")
      : manager.getStoragePath("ephemeral_test");
    const differentlyCasedFile = "CACHE/EXPIRED.TXT";
    const hasCaseAlias = existsSync(join(storageRoot, ".ephemeral", differentlyCasedFile));
    clock.mockReturnValue(start + 49);
    api.handleEphemeralRead("before-expiry", "cache/expired.txt");
    expect(responses.get("before-expiry")?.result).toBe("temporary");
    if (hasCaseAlias) {
      api.handleEphemeralRead("before-expiry-alias", differentlyCasedFile);
      expect(responses.get("before-expiry-alias")?.result).toBe("temporary");
    }

    clock.mockReturnValue(start + 50);
    api.handleEphemeralRead("expired-text", "cache/expired.txt");
    api.handleEphemeralReadBinary("expired-bin", "cache/expired.bin");
    api.handleEphemeralStat("expired-stat", "cache/expired.txt");
    api.handleEphemeralStat("expired-proto", "__proto__");
    for (const id of ["expired-text", "expired-bin", "expired-stat", "expired-proto"]) {
      expect(responses.get(id)?.error).toBe("File not found");
    }
    if (hasCaseAlias) {
      api.handleEphemeralRead("expired-alias", differentlyCasedFile);
      api.handleEphemeralList("alias-prefix-list", "CACHE");
      expect(responses.get("expired-alias")?.error).toBe("File not found");
      expect((responses.get("alias-prefix-list")?.result as string[]).sort()).toEqual(["live.txt", "no-ttl.txt"]);
    }

    api.handleEphemeralList("prefix-list", "cache");
    api.handleEphemeralList("root-list");
    expect((responses.get("prefix-list")?.result as string[]).sort()).toEqual(["live.txt", "no-ttl.txt"]);
    expect((responses.get("root-list")?.result as string[]).map(path => path.replaceAll("\\", "/")).sort())
      .toEqual(["cache/live.txt", "cache/no-ttl.txt"]);
    api.handleEphemeralStat("live-stat", "cache/live.txt");
    expect(responses.get("live-stat")?.result).toMatchObject({ expiresAt: new Date(start + 100).toISOString() });

    api.handleStorageWrite("persistent-write", "config.txt", "kept");
    api.handleStorageList("persistent-list", ".");
    api.handleStorageRead("persistent-path", ".ephemeral/cache/live.txt");
    api.handleEphemeralRead("index-path", ".index.json");
    expect(responses.get("persistent-list")?.result).toEqual(["config.txt"]);
    expect(responses.get("persistent-path")?.error).toContain("Use spindle.ephemeral");
    expect(responses.get("index-path")?.error).toContain("reserved");
    if (installScope === "user") {
      api.handleUserStorageList("user-list");
      api.handleUserStorageRead("user-path", ".ephemeral/cache/live.txt");
      expect(responses.get("user-list")?.result).toEqual(["config.txt"]);
      expect(responses.get("user-path")?.error).toContain("Use spindle.ephemeral");
    }

    api.handleEphemeralClearExpired("cleanup");
    expect(responses.get("cleanup")?.result).toBe(3);
    api.handleEphemeralClearExpired("repeated-cleanup");
    expect(responses.get("repeated-cleanup")?.result).toBe(0);
  } finally {
    clock.mockRestore();
    extensions.mockRestore();
    pool.mockRestore();
    env.dataDir = originalDataDir;
    rmSync(directory, { recursive: true, force: true });
  }
});
