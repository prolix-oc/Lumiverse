import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { WorkerHostImageGenApi } from "./worker-host-image-gen-api";
import type { ImageGenRequest } from "../image-gen/types";

for (const mode of ["worker", "process"] as const) {
  test(`Swarm traces traverse ${mode} runtime with terminal errors and cancellation`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "spindle-trace-runtime-"));
    const entry = join(directory, "backend.mjs");
    await Bun.write(entry, `
      const consume = async () => {
        const events = [];
        for await (const event of spindle.imageGen.generateStream({ prompt: 'success', includeTrace: true, userId: 'alice' })) events.push(event);
        return events;
      };
      const streams = await Promise.all([consume(), consume()]);
      let failure;
      try {
        for await (const event of spindle.imageGen.generateStream({ prompt: 'failure', includeTrace: true })) {}
      } catch (error) { failure = error.message; }
      const controller = new AbortController();
      let aborted;
      try {
        for await (const event of spindle.imageGen.generateStream({ prompt: 'wait', includeTrace: true, signal: controller.signal })) controller.abort();
      } catch (error) { aborted = error.name; }
      for await (const event of spindle.imageGen.generateStream({ prompt: 'wait', includeTrace: true })) break;
      const afterCleanup = await consume();
      spindle.sendToFrontend({ streams, failure, aborted, afterCleanup });
    `);
    const completed = Promise.withResolvers<any>();
    const requests: any[] = [];
    const cancels: string[] = [];
    let send: (message: unknown) => void;
    const host = new WorkerHostImageGenApi({
      extensionIdentifier: "trace_runtime",
      hasPermission: () => true,
      resolveEffectiveUserId: () => "alice",
      enforceScopedUser: () => undefined,
      post: message => send(message),
    });
    Object.assign(host, {
      resolveGeneration: async (input: any, signal: AbortSignal) => ({
        apiKey: "fixture", connection: { api_url: "" }, request: { prompt: input.prompt, signal },
        provider: {
          name: "swarmui", displayName: "Fixture Swarm",
          capabilities: { websocketPreviewStreaming: { status: true, previews: true } },
          async *generateStream(_key: string, _url: string, request: ImageGenRequest) {
            if (request.prompt === "failure") throw new Error("fixture failure");
            if (request.prompt === "wait") {
              await new Promise<void>((_resolve, reject) => {
                const abort = () => reject(Object.assign(new Error("cancelled"), { name: "AbortError" }));
                if (request.signal?.aborted) abort();
                else request.signal?.addEventListener("abort", abort, { once: true });
              });
            }
            request.onProviderTrace?.({ action: "image-frame", atMs: 123, elapsedMs: 5 });
            yield { step: 1, totalSteps: 1, preview: "data:image/png;base64,fixture" };
            return { imageDataUrl: "data:image/png;base64,fixture", model: "fixture", provider: "swarmui" };
          },
        },
      }),
      persistResult: async () => ({ imageId: "fixture-image", imageDataUrl: "data:image/png;base64,fixture", provider: "swarmui", model: "fixture" }),
    });
    const onMessage = (message: any) => {
      if (message.type === "permissions_get_granted") send({ type: "response", requestId: message.requestId, result: ["image_gen"] });
      else if (message.type === "image_gen_generate_stream") {
        requests.push(message);
        void host.handleGenerateStream(message.requestId, message.input).catch(completed.reject);
      } else if (message.type === "image_gen_cancel_stream") {
        cancels.push(message.requestId);
        host.cancelStream(message.requestId);
      } else if (message.type === "frontend_message") completed.resolve(message.payload);
      else if (message.type === "log" && message.level === "error") completed.reject(new Error(message.message));
    };
    let worker: Worker | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    const runtime = join(import.meta.dir, "worker-runtime.ts");
    if (mode === "worker") {
      worker = new Worker(runtime);
      worker.onmessage = event => onMessage(event.data);
      worker.onerror = error => completed.reject(error);
      send = message => worker!.postMessage(message);
    } else {
      child = Bun.spawn([process.execPath, runtime], { stdout: "ignore", stderr: "pipe", ipc: onMessage });
      send = message => child!.send(message);
    }
    const timer = setTimeout(() => completed.reject(new Error("Trace runtime timed out")), 10_000);
    try {
      send({ type: "init", manifest: { identifier: "trace_runtime", entry_backend: pathToFileURL(entry).href, permissions: ["image_gen"] }, storagePath: directory,
        host: { descriptorVersion: 1, lumiverseVersion: "test", capabilities: { "image-gen-stream-trace-v1": 1 }, extensionInstallationId: "trace_runtime" } });
      const result = await completed.promise;
      for (const events of [...result.streams, result.afterCleanup]) {
        expect(events.at(-1)).toMatchObject({ type: "done", result: { imageId: "fixture-image" } });
        expect(events.filter((e: any) => e.type === "trace").map((e: any) => e.action)).toEqual([
          "host-resolved", "image-frame", "host-provider-returned", "host-persist-start", "host-persist-complete",
        ]);
        expect(new Set(events.filter((e: any) => e.type === "trace").map((e: any) => e.traceId)).size).toBe(1);
        expect(events.filter((e: any) => e.type !== "trace").map((e: any) => e.type)).toEqual(["status", "preview", "done"]);
      }
      expect(result.streams[0][0].traceId).not.toBe(result.streams[1][0].traceId);
      expect(result.failure).toBe("fixture failure");
      expect(result.aborted).toBe("AbortError");
      expect(requests).toHaveLength(6);
      expect(requests[0].input).toMatchObject({ includeTrace: true, userId: "alice" });
      expect(requests.every(request => !("signal" in request.input))).toBe(true);
      expect(new Set(cancels).size).toBe(2);
    } finally {
      clearTimeout(timer);
      for (const request of requests) host.cancelStream(request.requestId);
      worker?.terminate();
      if (child) { child.kill(); await child.exited; }
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);
}
