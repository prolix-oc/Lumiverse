import { once } from "node:events";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { ZipArchive, type ZipEntryData } from "archiver";
import { uuidv4 } from "./uuid";

const BUFFER_BYTES = 64 * 1024;

interface ZipStreamOptions {
  signal?: AbortSignal;
  archive?: ConstructorParameters<typeof ZipArchive>[0];
  onComplete?: (bytes: number) => void;
  onFailure?: (error?: Error) => void;
}

export function streamZip(
  writeEntries: (archive: ZipArchive, signal: AbortSignal) => Promise<void>,
  options: ZipStreamOptions = {},
): ReadableStream<Uint8Array> {
  const archive = new ZipArchive({ highWaterMark: BUFFER_BYTES, zlib: { level: 3 }, ...options.archive });
  const cancelled = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, cancelled.signal]) : cancelled.signal;
  const abort = () => archive.destroy(signal.reason);
  let failure: Error | undefined;
  archive.on("warning", error => archive.destroy(error));
  archive.on("error", (error: Error) => {
    failure = error;
    archive.destroy(error);
  });
  archive.once("end", () => options.onComplete?.(archive.pointer()));
  archive.once("close", () => {
    signal.removeEventListener("abort", abort);
    if (!archive.readableEnded) {
      cancelled.abort(failure);
      archive.abort();
      options.onFailure?.(failure);
    }
  });

  const stream = Readable.toWeb(archive, {
    strategy: { highWaterMark: BUFFER_BYTES, size: (chunk: Uint8Array) => chunk.byteLength },
  }) as unknown as ReadableStream<Uint8Array>;
  void (async () => {
    signal.throwIfAborted();
    await writeEntries(archive, signal);
    signal.throwIfAborted();
    // During entry production, let cancellation unwind the database cursor or
    // file reader before exposing the failure to the download consumer.
    signal.addEventListener("abort", abort, { once: true });
    await archive.finalize();
  })().catch(error => archive.destroy(signal.aborted ? signal.reason : error));
  return stream;
}

/** Wait for the current entry before preparing or opening the next one. */
export async function appendZipEntry(
  archive: ZipArchive, source: string | Buffer | Readable, entry: ZipEntryData, signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const stopSource = () => { if (source instanceof Readable) source.destroy(); };
  if (source instanceof Readable) source.on("error", error => {
    if (!signal.aborted) archive.destroy(error);
  });
  signal.addEventListener("abort", stopSource, { once: true });
  try {
    const written = once(archive, "entry", { signal });
    archive.append(source, entry);
    await written;
  } finally {
    signal.removeEventListener("abort", stopSource);
  }
}

/** Open the file before queuing its ZIP entry so a missing file can be skipped safely. */
export async function appendZipFile(
  archive: ZipArchive, path: string, entry: ZipEntryData, signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted();
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!file) return false;
  try {
    signal.throwIfAborted();
    await appendZipEntry(archive, file.createReadStream(), entry, signal);
    return true;
  } finally {
    await file.close();
  }
}

export function zipDownloadResponse(stream: ReadableStream<Uint8Array> | null, filename: string): Response {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Accel-Buffering": "no",
    },
  });
}

/** Authorize a native GET download after a POST provides its selection or draft. */
export function preparedZipDownloads<T>(baseUrl: string) {
  const pending = new Map<string, { userId: string; filename: string; input: T; expiry: ReturnType<typeof setTimeout> }>();
  return {
    prepare(userId: string, filename: string, input: T) {
      const id = uuidv4();
      const expiry = setTimeout(() => pending.delete(id), 10 * 60_000);
      expiry.unref();
      pending.set(id, { userId, filename, input, expiry });
      return { archiveUrl: `${baseUrl}/${id}`, filename };
    },
    get(userId: string, id: string, consume: boolean) {
      const exportRequest = pending.get(id);
      if (!exportRequest || exportRequest.userId !== userId) return null;
      if (consume) {
        clearTimeout(exportRequest.expiry);
        pending.delete(id);
      }
      return exportRequest;
    },
  };
}
