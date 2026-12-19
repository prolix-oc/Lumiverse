import { describe, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import {
  canUseChatChunkVectorizationSubprocess,
  processChatChunkVectorizationBatchInSubprocess,
  shutdownChatChunkVectorizationSubprocess,
} from "./chat-chunk-vectorization-client";

describe("canUseChatChunkVectorizationSubprocess", () => {
  it("defaults to enabled on non-Windows runtimes", () => {
    expect(canUseChatChunkVectorizationSubprocess("linux", {})).toBe(true);
  });

  it("turns off only when explicitly set to false", () => {
    expect(canUseChatChunkVectorizationSubprocess("linux", {
      LUMIVERSE_CHAT_VECTORIZATION_SUBPROCESS: "false",
    })).toBe(false);
    expect(canUseChatChunkVectorizationSubprocess("linux", {
      LUMIVERSE_CHAT_VECTORIZATION_SUBPROCESS: "true",
    })).toBe(true);
  });

  it("disables the subprocess on Windows by default", () => {
    expect(canUseChatChunkVectorizationSubprocess("win32", {})).toBe(false);
  });

  it("allows an explicit Windows subprocess override", () => {
    expect(canUseChatChunkVectorizationSubprocess("win32", {
      LUMIVERSE_CHAT_VECTORIZATION_SUBPROCESS: "true",
    })).toBe(true);
  });
});

describe("subprocess batch cancellation", () => {
  it("rejects before dispatch when the admission lease is already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("lease preempted"));
    await expect(
      processChatChunkVectorizationBatchInSubprocess([], { signal: controller.signal }),
    ).rejects.toThrow("lease preempted");
  });
});

it("shutdown waits for a stuck vectorizer to exit, rejects pending work and prevents respawn", async () => {
  const spawn = Bun.spawn.bind(Bun);
  let child: Bun.Subprocess | undefined;
  const running = Promise.withResolvers<void>();
  const intercepted = spyOn(Bun, "spawn").mockImplementation((options: any) => {
    child = spawn({ ...options, cmd: [process.execPath, join(import.meta.dir, "test-fixtures/stuck-vectorizer.ts")],
      ipc(message: any, proc: Bun.Subprocess) {
        if (message.type === "processing") running.resolve();
        else options.ipc(message, proc);
      },
    });
    return child as any;
  });
  try {
    const batch = processChatChunkVectorizationBatchInSubprocess([]);
    const result = batch.catch(error => error);
    await running.promise;
    const stopped = shutdownChatChunkVectorizationSubprocess();
    expect(child!.signalCode).toBeNull();
    await stopped;
    expect((await result).message).toContain("shutting down");
    expect(child!.signalCode).toBe("SIGKILL");
    await expect(processChatChunkVectorizationBatchInSubprocess([])).rejects.toThrow("shutting down");
    expect(intercepted).toHaveBeenCalledTimes(1);
  } finally {
    intercepted.mockRestore();
    child?.kill("SIGKILL");
    if (child) await child.exited;
  }
}, 10_000);
