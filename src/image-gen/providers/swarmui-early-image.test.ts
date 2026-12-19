import { expect, test } from "bun:test";
import { SwarmUIImageProvider } from "./swarmui";
import { WorkerHostImageGenApi } from "../../spindle/worker-host-image-gen-api";
import type { ImageGenProviderTraceEvent } from "../types";

class FixtureSocket extends EventTarget {
  static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static instances: FixtureSocket[] = [];
  static autoOpen = true;
  readyState = 0;
  sent: string[] = [];
  deferClose = false;
  constructor(_url: string, readonly options?: { headers?: Record<string, string> }) {
    super(); FixtureSocket.instances.push(this);
    queueMicrotask(() => { if (FixtureSocket.autoOpen) this.open(); });
  }
  open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
  send(value: string) { this.sent.push(value); }
  frame(value: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) })); }
  pause() { return true; }
  resume() { return true; }
  close() { this.readyState = 2; if (!this.deferClose) this.finishClose(); }
  finishClose() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
}
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error("Fixture did not reach expected boundary");
}

async function withFixture(run: (f: {
  socket: FixtureSocket; controller: AbortController;
  updates: Array<{ step?: number; preview?: string }>; traces: ImageGenProviderTraceEvent[];
  downloads: string[]; interrupts: () => number; settled: () => boolean;
  result: Promise<{ value?: any; error?: any }>;
  slowFetch: (gate: Promise<void>) => void;
}) => Promise<void>) {
  const oldSocket = globalThis.WebSocket, oldFetch = globalThis.fetch;
  FixtureSocket.instances = [];
  const controller = new AbortController();
  const updates: Array<{ step?: number; preview?: string }> = [], traces: ImageGenProviderTraceEvent[] = [], downloads: string[] = [];
  let interruptCount = 0, settled = false, fetchGate: Promise<void> | undefined;
  globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/API/GetNewSession")) return Response.json({ session_id: "fixture" });
    if (url.endsWith("/API/InterruptAll")) { interruptCount++; return Response.json({}); }
    downloads.push(url);
    if (fetchGate) {
      const signal = init?.signal;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { signal?.removeEventListener("abort", abort); reject(new DOMException("stopped", "AbortError")); };
        if (signal?.aborted) { abort(); return; }
        signal?.addEventListener("abort", abort, { once: true });
        fetchGate!.then(() => { signal?.removeEventListener("abort", abort); resolve(); }, reject);
      });
    }
    if (url.endsWith("bad.png")) return new Response("", { status: 404 });
    return new Response(new Uint8Array([url.endsWith("b.png") ? 2 : 1]), { headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;
  const stream = new SwarmUIImageProvider().generateStream("", "http://early-image-fixture.invalid", {
    prompt: "fixture", model: "fixture", parameters: {}, signal: controller.signal, onProviderTrace: e => traces.push(e),
  });
  const result = (async () => {
    try {
      while (true) { const next = await stream.next(); if (next.done) return { value: next.value }; updates.push(next.value); }
    } catch (error) { return { error }; }
    finally { settled = true; }
  })();
  try {
    await until(() => FixtureSocket.instances[0]?.sent.length === 1);
    await run({ socket: FixtureSocket.instances[0], controller, updates, traces, downloads,
      interrupts: () => interruptCount, settled: () => settled, result, slowFetch: gate => { fetchGate = gate; } });
  } finally {
    controller.abort();
    for (const socket of FixtureSocket.instances) socket.finishClose();
    await result;
    globalThis.WebSocket = oldSocket; globalThis.fetch = oldFetch;
  }
}

const imageA = "data:image/png;base64,AQ==", imageB = "data:image/png;base64,Ag==";

test("stream refreshes a rejected session once and forwards the configured upgrade cookie", async () => {
  const originalSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  FixtureSocket.instances = [];
  globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
  let sessions = 0;
  let interrupts = 0;
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    if (String(url).endsWith("/API/GetNewSession")) return Response.json({ session_id: `session-${++sessions}` });
    if (String(url).endsWith("/API/InterruptAll")) interrupts++;
    return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;
  const signal = AbortSignal.timeout(1000);
  const stream = new SwarmUIImageProvider().generateStream("fixture-cookie", "http://swarm-retry.invalid", {
    prompt: "fixture", model: "fixture", parameters: {}, signal,
  });
  const pending = stream.next();
  try {
    await until(() => FixtureSocket.instances[0]?.sent.length === 1);
    FixtureSocket.instances[0].frame({ error_id: "invalid_session_id" });
    await until(() => FixtureSocket.instances[1]?.sent.length === 1);
    const retry = FixtureSocket.instances[1];
    expect(JSON.parse(retry.sent[0]).session_id).toBe("session-2");
    expect(FixtureSocket.instances.map(socket => socket.options?.headers?.Cookie)).toEqual([
      "swarm_token=fixture-cookie", "swarm_token=fixture-cookie",
    ]);
    retry.frame({ image: "View/a.png", batch_index: 0 });
    retry.frame({ discard_indices: [] });
    expect(await pending).toEqual({ done: false, value: { preview: imageA } });
    expect((await stream.next()).value).toMatchObject({ imageDataUrl: imageA });
    expect(sessions).toBe(2);
    expect(interrupts).toBe(0);
  } finally {
    for (const socket of FixtureSocket.instances) socket.finishClose();
    await pending.catch(() => {});
    await stream.return(undefined as never);
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});

test("full-quality preview arrives before batch settlement and socket cleanup", async () => {
  await withFixture(async f => {
    f.socket.deferClose = true;
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    expect(f.updates).toEqual([{ preview: imageA }]);
    expect(f.settled()).toBe(false);
    expect(f.socket.readyState).toBe(1);
    expect(f.downloads).toHaveLength(1);
    f.socket.frame({ discard_indices: [] });
    await until(() => f.socket.readyState === 2);
    expect(f.settled()).toBe(false);
    f.socket.finishClose();
    expect((await f.result).value?.imageDataUrl).toBe(imageA);
    expect(f.downloads).toHaveLength(1);
    expect(f.interrupts()).toBe(0);
    const actions = f.traces.map(e => e.action);
    expect(actions.indexOf("image-preview-ready")).toBeLessThan(actions.indexOf("batch-complete-frame"));
    expect(actions.indexOf("image-fetch-complete")).toBeLessThan(actions.indexOf("socket-cleanup-start"));
    expect(actions.indexOf("socket-cleanup-complete")).toBeLessThan(actions.indexOf("provider-result-ready"));
  });
});

test("late discard selects the remaining accepted image, not a grid or intermediate", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    f.socket.frame({ image: "View/b.png", batch_index: "1" });
    f.socket.frame({ image: "View/grid.png", batch_index: "-1" });
    f.socket.frame({ image: "View/intermediate.png", batch_index: "-10" });
    await until(() => f.updates.length === 2);
    expect(f.updates.map(u => u.preview)).toEqual([imageA, imageB]);
    f.socket.frame({ discard_indices: [1] });
    expect((await f.result).value?.imageDataUrl).toBe(imageA);
    expect(f.downloads).toHaveLength(2);
  });
});

test("all discarded candidates fail without returning a saved result", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    f.socket.frame({ discard_indices: [0] });
    const result = await f.result;
    expect(result.value).toBeUndefined(); expect(result.error?.message).toContain("accepted image");
  });
});

test("a later image with the same batch index replaces its previous candidate", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: 0 });
    f.socket.frame({ image: "View/b.png", batch_index: "0" });
    await until(() => f.updates.length === 2);
    f.socket.frame({ discard_indices: [] });
    expect((await f.result).value?.imageDataUrl).toBe(imageB);
  });
});

test("late provider error after preview never becomes success", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    f.socket.frame({ error: "fixture failure" });
    const result = await f.result;
    expect(result.value).toBeUndefined(); expect(result.error).toBeDefined(); expect(f.interrupts()).toBe(1);
  });
});

test("closing the socket after an image without batch completion is an error", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    f.socket.finishClose();
    expect((await f.result).error?.message).toContain("before batch completion");
  });
});

test("cancellation after preview keeps the upstream interrupt live", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    f.controller.abort();
    expect((await f.result).error?.name).toBe("AbortError"); expect(f.interrupts()).toBe(1);
  });
});

test("cancelling an in-flight early fetch emits no late preview", async () => {
  await withFixture(async f => {
    const gate = Promise.withResolvers<void>(); f.slowFetch(gate.promise);
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.downloads.length === 1);
    f.controller.abort();
    expect((await f.result).error?.name).toBe("AbortError");
    gate.resolve(); expect(f.updates).toHaveLength(0); expect(f.interrupts()).toBe(1);
  });
});

test("discarded download failures do not fail an accepted candidate", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    f.socket.frame({ image: "View/bad.png", batch_index: "1" });
    await until(() => f.traces.some(e => e.action === "image-fetch-failed"));
    expect(f.settled()).toBe(false);
    f.socket.frame({ discard_indices: [1] });
    expect((await f.result).value?.imageDataUrl).toBe(imageA);
  });
});

test("an accepted download failure remains a terminal error", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/bad.png", batch_index: "0" });
    await until(() => f.traces.some(e => e.action === "image-fetch-failed"));
    f.socket.frame({ discard_indices: [] });
    expect((await f.result).error?.message).toContain("Failed to fetch");
  });
});

test("legacy unindexed data images work and invalid indices/discards are ignored", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: imageA });
    f.socket.frame({ image: "View/b.png", batch_index: "not-an-index" });
    await until(() => f.updates.length === 1);
    f.socket.frame({ discard_indices: [null, false, "", {}, "not-an-index"] });
    expect((await f.result).value?.imageDataUrl).toBe(imageA);
    expect(f.downloads).toHaveLength(0);
  });
});

test.each(["accepted", "discarded", "cancelled"])("Spindle early preview with %s settlement never persists a provisional result", async mode => {
  const oldSocket = globalThis.WebSocket, oldFetch = globalThis.fetch;
  const oldInfo = console.info;
  FixtureSocket.instances = [];
  globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).endsWith("/API/GetNewSession") ? Response.json({ session_id: "fixture" }) : new Response(new Uint8Array([1]))) as typeof fetch;
  console.info = () => undefined;
  const messages: any[] = [];
  let persisted = 0;
  const provider = new SwarmUIImageProvider();
  const api = new WorkerHostImageGenApi({ extensionIdentifier: "early_image_fixture", hasPermission: () => true,
    resolveEffectiveUserId: () => "fixture", enforceScopedUser: () => undefined, post: m => messages.push(m) });
  Object.assign(api, {
    resolveGeneration: async (_input: unknown, signal: AbortSignal) => ({ provider, apiKey: "", connection: { api_url: "http://host-early-fixture.invalid" }, request: { prompt: "fixture", model: "fixture", parameters: {}, signal } }),
    persistResult: async (result: any) => { persisted++; return { ...result, imageId: "saved-fixture" }; },
  });
  const running = api.handleGenerateStream("early-host", {});
  try {
    await until(() => FixtureSocket.instances[0]?.sent.length === 1);
    const socket = FixtureSocket.instances[0];
    socket.frame({ image: imageA, batch_index: "0" });
    await until(() => messages.some(m => m.event?.type === "preview"));
    expect(persisted).toBe(0); expect(messages.some(m => m.event?.type === "done")).toBe(false);
    if (mode === "cancelled") api.cancelStream("early-host");
    else socket.frame({ discard_indices: mode === "discarded" ? [0] : [] });
    await running;
    if (mode === "accepted") {
      expect(persisted).toBe(1); expect(messages.at(-1).event).toMatchObject({ type: "done", result: { imageId: "saved-fixture" } });
    } else {
      expect(persisted).toBe(0); expect(messages.some(m => m.event?.type === "done")).toBe(false);
      expect(messages.at(-1).type).toBe("image_gen_stream_error");
    }
  } finally {
    api.cancelStream("early-host"); for (const socket of FixtureSocket.instances) socket.finishClose(); await running;
    globalThis.WebSocket = oldSocket; globalThis.fetch = oldFetch; console.info = oldInfo;
  }
});


test.each(["discard", "error", "close"])("%s during an early fetch prevents a late candidate preview", async mode => {
  await withFixture(async f => {
    const gate = Promise.withResolvers<void>(); f.slowFetch(gate.promise);
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.downloads.length === 1);
    if (mode === "discard") f.socket.frame({ discard_indices: [0] });
    else if (mode === "error") f.socket.frame({ error: "late fixture failure" });
    else f.socket.finishClose();
    gate.resolve();
    const result = await f.result;
    expect(result.error).toBeDefined(); expect(result.value).toBeUndefined(); expect(f.updates).toHaveLength(0);
  });
});

test("returning directly after an early preview interrupts unfinished Swarm work", async () => {
  const oldSocket = globalThis.WebSocket, oldFetch = globalThis.fetch;
  FixtureSocket.instances = [];
  let interrupts = 0;
  globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/API/InterruptAll")) interrupts++;
    return Response.json({ session_id: "fixture" });
  }) as typeof fetch;
  const stream = new SwarmUIImageProvider().generateStream("", "http://return-fixture.invalid", { prompt: "fixture", model: "fixture", parameters: {} });
  try {
    const first = stream.next();
    await until(() => FixtureSocket.instances[0]?.sent.length === 1);
    FixtureSocket.instances[0].frame({ image: imageA, batch_index: "0" });
    expect((await first).value).toEqual({ preview: imageA });
    await stream.return(undefined as never);
    expect(interrupts).toBe(1); expect(FixtureSocket.instances[0].readyState).toBe(3);
  } finally {
    for (const socket of FixtureSocket.instances) socket.finishClose();
    await stream.return(undefined as never);
    globalThis.WebSocket = oldSocket; globalThis.fetch = oldFetch;
  }
});


test("cancellation while opening the socket closes it without dispatching a generation", async () => {
  const oldSocket = globalThis.WebSocket, oldFetch = globalThis.fetch;
  FixtureSocket.instances = []; FixtureSocket.autoOpen = false;
  globalThis.WebSocket = FixtureSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ session_id: "fixture" })) as typeof fetch;
  const controller = new AbortController();
  const stream = new SwarmUIImageProvider().generateStream("", "http://opening-fixture.invalid", { prompt: "fixture", model: "fixture", parameters: {}, signal: controller.signal });
  const pending = stream.next().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
  try {
    await until(() => FixtureSocket.instances.length === 1);
    controller.abort(); FixtureSocket.instances[0].open();
    expect((await pending).error?.name).toBe("AbortError");
    expect(FixtureSocket.instances[0].sent).toHaveLength(0);
    expect(FixtureSocket.instances[0].readyState).toBe(3);
  } finally {
    FixtureSocket.autoOpen = true;
    for (const socket of FixtureSocket.instances) socket.finishClose();
    await pending; await stream.return(undefined as never);
    globalThis.WebSocket = oldSocket; globalThis.fetch = oldFetch;
  }
});


test("late sampling previews cannot replace the full-quality candidate", async () => {
  await withFixture(async f => {
    f.socket.frame({ image: "View/a.png", batch_index: "0" });
    await until(() => f.updates.length === 1);
    f.socket.frame({ gen_progress: { overall_percent: .99, current_percent: 1, preview: "pixelated-late-preview" } });
    f.socket.frame({ gen_progress: { overall_percent: 1, current_percent: 1 } });
    await until(() => f.updates.some(u => u.step === 100));
    expect(f.updates.filter(u => u.preview).map(u => u.preview)).toEqual([imageA]);
    expect(f.updates.at(-1)?.step).toBe(100);
    expect(f.traces.find(e => e.action === "image-preview-ready")?.details).toEqual({ previewCharacters: imageA.length });
    f.socket.frame({ discard_indices: [] });
    expect((await f.result).value?.imageDataUrl).toBe(imageA);
  });
});
