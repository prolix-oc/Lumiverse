import { Worker } from "node:worker_threads";
import { getDatabasePath, onDbReset } from "../db/connection";
import type { HistoryRequest, HistoryResponse } from "../db/chat-history-search";

export class HistoryReadError extends Error {
  constructor(readonly status: 400 | 503, message: string) { super(message); }
}

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
const pending = new Map<number, {
  finish: (value: HistoryResponse, error?: Error) => void;
}>();
function dispose() {
  clearTimeout(idle);
  const previous = worker;
  worker = undefined;
  for (const job of pending.values()) job.finish(null, new HistoryReadError(503, "History reader unavailable"));
  pending.clear();
  if (previous) void previous.terminate();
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

export async function readChatHistory(request: HistoryRequest, signal: AbortSignal): Promise<HistoryResponse> {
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
    try { current.postMessage({ id, request, flag }); }
    catch { dispose(); }
  });
}
