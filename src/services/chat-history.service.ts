import { Worker } from "node:worker_threads";
import { getDatabasePath, onDbReset } from "../db/connection";
import type { ChatHistoryHit } from "../shared/chat-history-search";
import { HISTORY_PAGE_SIZE, type HistoryRequest, type HistoryResponse, type HistorySlice } from "../db/chat-history-search";

export class HistoryReadError extends Error {
  constructor(readonly status: 400 | 503, message: string) { super(message); }
}

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
const pending = new Map<number, {
  finish: (value: HistorySlice, error?: Error) => void;
}>();
function dispose() {
  clearTimeout(idle);
  const previous = worker;
  const busy = pending.size > 0;
  worker = undefined;
  for (const job of pending.values()) job.finish(null, new HistoryReadError(503, "History reader unavailable"));
  pending.clear();
  if (previous) {
    // Give idle readers a chance to release SQLite locks before the worker exits.
    if (busy) void previous.terminate();
    else previous.postMessage(null);
  }
}
onDbReset(dispose);

function getWorker() {
  if (worker) return worker;
  const current = new Worker(new URL("./chat-history-worker.ts", import.meta.url), { workerData: getDatabasePath() });
  worker = current;
  current.on("message", ({ id, result, error }) => {
    if (current !== worker) return;
    const job = pending.get(id);
    pending.delete(id);
    job?.finish(result, error === "cursor" ? new HistoryReadError(400, "Invalid search cursor")
      : error ? new HistoryReadError(503, "History search unavailable") : undefined);
    if (!pending.size) idle = setTimeout(dispose, 30_000).unref();
  });
  current.on("error", () => { if (current === worker) dispose(); });
  current.on("exit", () => { if (current === worker) dispose(); });
  return current;
}

async function readSlice(request: HistoryRequest, signal: AbortSignal, remaining: number): Promise<HistorySlice> {
  signal.throwIfAborted();
  if (pending.size >= 16) throw new HistoryReadError(503, "History search busy");
  clearTimeout(idle);
  const current = getWorker();
  const id = ++sequence;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  return new Promise((resolve, reject) => {
    const abort = () => { Atomics.store(flag, 0, 1); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    // A stuck native query can only retire this disposable reader.
    const timer = setTimeout(() => { if (current === worker) dispose(); }, 10_000);
    pending.set(id, { finish(result, error) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result);
    } });
    try { current.postMessage({ id, request, flag, remaining }); }
    catch { dispose(); }
  });
}

export async function readChatHistory(
  request: HistoryRequest, signal: AbortSignal, read = readSlice,
): Promise<HistoryResponse> {
  const hits: ChatHistoryHit[] = [];
  for (;;) {
    const slice = await read(request, signal, HISTORY_PAGE_SIZE - hits.length);
    if (!slice || !("hits" in slice)) return slice;
    hits.push(...slice.hits);
    if ("next" in slice) return { hits, next: slice.next };
    if (request.kind !== "search") throw new Error("Unexpected search continuation");
    request = { ...request, cursor: slice.resume };
  }
}
