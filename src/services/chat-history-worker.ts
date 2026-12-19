import { parentPort, workerData } from "node:worker_threads";
import { Database } from "bun:sqlite";
import { ChatHistoryReader, InvalidHistoryCursor, type HistoryRequest } from "../db/chat-history-search";

const db = new Database(workerData, { readonly: true });
db.exec("PRAGMA query_only=ON; PRAGMA mmap_size=0; PRAGMA busy_timeout=150; PRAGMA cache_size=-8192");
const reader = new ChatHistoryReader(db);
parentPort!.on("message", ({ id, request, flag, remaining }: { id: number; request: HistoryRequest; flag: Int32Array; remaining: number }) => {
  const cancelled = () => Atomics.load(flag, 0) !== 0;
  try {
    const result = cancelled() ? null : reader.run(request, cancelled, remaining);
    parentPort!.postMessage({ id, result });
  } catch (error) {
    parentPort!.postMessage({ id, error: error instanceof InvalidHistoryCursor ? "cursor" : "unavailable" });
  }
});
parentPort!.on("close", () => db.close(true));
