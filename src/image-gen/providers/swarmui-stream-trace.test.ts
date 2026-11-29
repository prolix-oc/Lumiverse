import { expect, test } from "bun:test";
import { SwarmUIImageProvider } from "./swarmui";
import { createSwarmStreamTrace } from "./swarmui-stream-trace";
import type { ImageGenProviderTraceEvent } from "../types";

// A real provider generator with independently controlled socket frames and
// image fetch. No server, GPU, timers, database or external services required.
class MockSocket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: MockSocket[] = [];
  readyState = 0;
  sends: string[] = [];
  constructor(_url: string) {
    super();
    MockSocket.instances.push(this);
    queueMicrotask(() => { this.readyState = MockSocket.OPEN; this.dispatchEvent(new Event("open")); });
  }
  send(body: string) { this.sends.push(body); }
  frame(data: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })); }
  pause() { return true; }
  resume() { return true; }
  close() { this.readyState = MockSocket.CLOSED; this.dispatchEvent(new Event("close")); }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  throw new Error("Mock stream did not reach expected boundary");
}

function event(events: ImageGenProviderTraceEvent[], action: string) {
  const found = events.find(e => e.action === action);
  if (!found) throw new Error(`Missing trace event: ${action}`);
  return found;
}

test("raw Swarm progress preserves both fractions and measures misleading high-water plateaus", () => {
  let now = 0;
  const events: ImageGenProviderTraceEvent[] = [];
  const trace = createSwarmStreamTrace(e => events.push(e), () => now)!;
  trace.progress(.92, .10, true);
  now = 10_000; trace.progress(.85, .25, false);
  now = 20_000; trace.progress(.89, .75, false);
  now = 40_000; trace.progress(.92, .99, true);
  now = 45_000; trace.progress(1, 1, false);
  trace.summary();
  const details = event(events, "raw-progress-summary").details!;
  expect(details.overallRegressions).toBe(1);
  expect(details.longestHighWaterPlateauMs).toBe(45_000);
  expect(details.lastOverall).toBe(1);
  expect(details.samples).toEqual([[0,.92,.10,true],[10000,.85,.25,false],[20000,.89,.75,false],[40000,.92,.99,true],[45000,1,1,false]]);
});

test("trace samples are bounded, retain first and latest, and a throwing observer is harmless", () => {
  let now = 0;
  const events: ImageGenProviderTraceEvent[] = [];
  const trace = createSwarmStreamTrace(e => { events.push(e); throw new Error("sink failed"); }, () => now)!;
  for (let i = 0; i < 100; i++) { now = i * 2_000; trace.progress(i / 100, .5, false); }
  trace.summary();
  const details = event(events, "raw-progress-summary").details!;
  const samples = details.samples as unknown[][];
  expect(samples.length).toBe(64);
  expect(samples[0][0]).toBe(0);
  expect(samples.at(-1)?.[0]).toBe(198000);
  expect(details.droppedSamples).toBe(36);
});

test("plateaus include the interval ending at an advancing progress frame", () => {
  let now = 0;
  const events: ImageGenProviderTraceEvent[] = [];
  const trace = createSwarmStreamTrace(e => events.push(e), () => now)!;
  trace.progress(.90, .1, false);
  now = 500; trace.progress(.90, .2, false);
  now = 10_000; trace.progress(1, 1, false);
  trace.summary();
  const details = event(events, "raw-progress-summary").details!;
  expect(details.longestRoundedPlateauMs).toBe(10_000);
  expect(details.longestHighWaterPlateauMs).toBe(10_000);
});

test("summary retains the latest progress inside the sampling interval without duplicating it", () => {
  let now = 0;
  const events: ImageGenProviderTraceEvent[] = [];
  const trace = createSwarmStreamTrace(e => events.push(e), () => now)!;
  for (let i = 0; i < 64; i++) {
    now = i * 2_000;
    trace.progress(.90 + i / 1000, .5, false);
  }
  now += 100; trace.progress(1, 1, true);
  trace.summary();
  trace.summary();
  const summaries = events.filter(e => e.action === "raw-progress-summary");
  for (const summary of summaries) {
    const details = summary.details!;
    const samples = details.samples as unknown[][];
    expect(samples).toHaveLength(64);
    expect(samples[0]).toEqual([0, .90, .5, false]);
    expect(samples.at(-1)).toEqual([126100, 1, 1, true]);
    expect(details.droppedSamples).toBe(1);
  }
});

test("summary closes the final plateau when progress stops before stream completion", () => {
  let now = 0;
  const events: ImageGenProviderTraceEvent[] = [];
  const trace = createSwarmStreamTrace(e => events.push(e), () => now)!;
  trace.progress(.92, .1, false);
  now = 500; trace.progress(.92, .2, false);
  now = 10_000; trace.summary();
  const details = event(events, "raw-progress-summary").details!;
  expect(details.longestRoundedPlateauMs).toBe(10_000);
  expect(details.longestHighWaterPlateauMs).toBe(10_000);
  expect(details.lastProgressMs).toBe(500);
});

test("two Swarm streams prefetch independently and settle after their own batch barriers", async () => {
  const originalSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  const downloads: string[] = [];
  const traces: ImageGenProviderTraceEvent[][] = [[], []];
  const progress: number[][] = [[], []];
  MockSocket.instances = [];
  globalThis.WebSocket = MockSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/API/GetNewSession")) return Response.json({ session_id: "private-session" });
    downloads.push(url);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;
  const provider = new SwarmUIImageProvider();
  const streams = traces.map((events) => provider.generateStream("", "http://swarm-fixture.invalid", {
    prompt: "private prompt", model: "fixture", parameters: {}, onProviderTrace(e) { events.push(e); },
  }));
  const consume = async (index: number) => {
    while (true) {
      const next = await streams[index].next();
      if (next.done) return next.value;
      if (typeof next.value.step === "number") progress[index].push(next.value.step);
    }
  };
  try {
    const results = streams.map((_, i) => consume(i));
    await until(() => MockSocket.instances.length === 2 && MockSocket.instances.every(ws => ws.sends.length === 1));
    const [a,b] = MockSocket.instances;
    a.frame({ gen_progress: { overall_percent: .92, current_percent: .1, preview: "data:image/png;base64,PRIVATE" } });
    a.frame({ gen_progress: { overall_percent: .85, current_percent: .5 } });
    a.frame({ image: "View/private-a.png" });
    await until(() => traces[0].some(e => e.action === "image-consumed"));
    expect(downloads.length).toBe(1);
    expect(traces[1].some(e => e.action === "image-frame")).toBe(false);
    b.frame({ gen_progress: { overall_percent: .53, current_percent: 0 } });
    b.frame({ image: "View/private-b.png" });
    b.frame({ discard_indices: [] });
    expect((await results[1]).imageDataUrl).toBe("data:image/png;base64,AQID");
    expect(downloads.length).toBe(2);
    expect(downloads[1].endsWith("private-b.png")).toBe(true);
    a.frame({ discard_indices: [] });
    expect((await results[0]).imageDataUrl).toBe("data:image/png;base64,AQID");
    expect(downloads.length).toBe(2);
    expect(progress).toEqual([[85],[53]]);
    expect(traces[0].map(e => e.action).filter(a => ["image-frame","image-consumed","batch-complete-frame","batch-complete-consumed","image-fetch-start","image-fetch-complete"].includes(a))).toEqual([
      "image-frame","image-consumed","image-fetch-start","image-fetch-complete","batch-complete-frame","batch-complete-consumed",
    ]);
    expect(JSON.stringify(traces).includes("PRIVATE")).toBe(false);
    expect(JSON.stringify(traces).includes("private-")).toBe(false);
    expect(a.sends.length + b.sends.length).toBe(2);
    expect(a.sends[0].includes("onProviderTrace")).toBe(false);
  } finally {
    for (const ws of MockSocket.instances) ws.close();
    await Promise.allSettled(streams.map(s => s.return(undefined as never)));
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});


test("Swarm preview estimates cannot advance progress, including preview-only streams", async () => {
  const originalSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  const traces: ImageGenProviderTraceEvent[][] = [[], []];
  const updates: Array<Array<{ step?: number; totalSteps?: number; preview?: string }>> = [[], []];
  const downloads: string[] = [];
  MockSocket.instances = [];
  globalThis.WebSocket = MockSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/API/GetNewSession")) return Response.json({ session_id: "fixture" });
    downloads.push(url);
    return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;
  const provider = new SwarmUIImageProvider();
  const streams = traces.map((events) => provider.generateStream("", "http://progress-fixture.invalid", {
    prompt: "fixture", model: "fixture", parameters: {}, onProviderTrace(e) { events.push(e); },
  }));
  const consume = async (index: number) => {
    while (true) {
      const next = await streams[index].next();
      if (next.done) return next.value;
      updates[index].push(next.value);
    }
  };
  const results = streams.map((_, i) => consume(i));
  try {
    await until(() => MockSocket.instances.length === 2 && MockSocket.instances.every(ws => ws.sends.length === 1));
    const [ordinary, previewOnly] = MockSocket.instances;
    ordinary.frame({ gen_progress: { overall_percent: 0, current_percent: 0 } });
    ordinary.frame({ gen_progress: { overall_percent: .8355556, current_percent: .53333336 } });
    ordinary.frame({ gen_progress: { overall_percent: .8952381, current_percent: .53333336, preview: "preview-a" } });
    ordinary.frame({ gen_progress: { overall_percent: .8366667, current_percent: .55 } });
    ordinary.frame({ gen_progress: { overall_percent: .95, current_percent: .6, preview: "preview-b" } });
    ordinary.frame({ gen_progress: { overall_percent: .85, current_percent: .75, preview: "" } });
    ordinary.frame({ gen_progress: { overall_percent: 1, current_percent: 1 } });
    previewOnly.frame({ gen_progress: { overall_percent: .92, current_percent: .5, preview: "preview-only" } });
    previewOnly.frame({ gen_progress: { preview: "without-percentage" } });
    await until(() => updates[0].length === 7 && updates[1].length === 2);
    expect(updates[0].filter(u => u.step !== undefined).map(u => [u.step, u.totalSteps])).toEqual([[0,100],[84,100],[84,100],[85,100],[100,100]]);
    expect(updates[0].filter(u => u.preview)).toEqual([{ preview: "preview-a" }, { preview: "preview-b" }]);
    expect(updates[1]).toEqual([{ preview: "preview-only" }, { preview: "without-percentage" }]);
    // Full-quality bitmaps download early without bypassing batch completion.
    ordinary.frame({ image: "View/ordinary.png" });
    previewOnly.frame({ image: "View/preview-only.png" });
    await until(() => updates.every(es => es.some(e => e.preview === "data:image/png;base64,AQ==")));
    expect(downloads).toHaveLength(2);
    expect(traces.every(es => !es.some(e => e.action === "provider-result-ready"))).toBe(true);
    for (const socket of MockSocket.instances) socket.frame({ discard_indices: [] });
    expect((await results[0]).imageDataUrl).toBe("data:image/png;base64,AQ==");
    expect((await results[1]).imageDataUrl).toBe("data:image/png;base64,AQ==");
    const summary = event(traces[0], "raw-progress-summary").details!;
    expect(summary.overallRegressions).toBe(2);
    expect(summary.previewCount).toBe(2);
    expect((summary.samples as unknown[][]).some(sample => sample[1] === .8952381 && sample[3] === true)).toBe(true);
  } finally {
    for (const socket of MockSocket.instances) socket.close();
    await Promise.allSettled(results);
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});
