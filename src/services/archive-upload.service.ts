import { createWriteStream, statfsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import busboy from "busboy";
import { env } from "../env";

export const MAX_PORTABLE_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
const IMPORT_TIMEOUT_MS = 60 * 60_000;
const MAX_ACTIVE_UPLOADS = 2;
const MAX_FIELD_BYTES = 256 * 1024;
const DISK_CHECK_INTERVAL = 16 * 1024 * 1024;
const DISK_HEADROOM_BYTES = 64 * 1024 * 1024;
const activeUploads = new Set<string>();

export class ArchiveUploadError extends Error {
  constructor(public readonly status: 400 | 408 | 413 | 429 | 507, message: string) {
    super(message);
  }
}

export async function withArchiveUpload<T>(
  userId: string,
  clientSignal: AbortSignal | undefined,
  stagingFolder: string,
  run: (directory: string, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (activeUploads.has(userId) || activeUploads.size >= MAX_ACTIVE_UPLOADS) {
    throw new ArchiveUploadError(429, "Too many archive uploads in progress. Try again shortly.");
  }
  const timeout = AbortSignal.timeout(IMPORT_TIMEOUT_MS);
  const signal = clientSignal ? AbortSignal.any([clientSignal, timeout]) : timeout;
  activeUploads.add(userId);
  let directory: string | undefined;
  try {
    const parent = join(env.dataDir, stagingFolder);
    await mkdir(parent, { recursive: true });
    directory = await mkdtemp(join(parent, "upload-"));
    return await run(directory, signal);
  } catch (error) {
    if (timeout.aborted) throw new ArchiveUploadError(408, "Archive import timed out");
    throw error;
  } finally {
    try {
      if (directory) await removeArchiveWorkspace(directory);
    } finally {
      activeUploads.delete(userId);
    }
  }
}

export async function removeArchiveWorkspace(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    console.warn("[archive import] could not remove temporary files:", error);
  }
}

export async function streamUploadToDisk(
  body: ReadableStream<Uint8Array>,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  const check = stagingBudget(dirname(path), MAX_PORTABLE_ARCHIVE_BYTES);
  await pipeline(webBody(body), checkedStream(check), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
}

function webBody(body: ReadableStream<Uint8Array>) {
  return Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]);
}

function checkByteCount(maxBytes: number) {
  let received = 0;
  return (bytes: number) => {
    received += bytes;
    if (received > maxBytes) throw new ArchiveUploadError(413, "Archive upload too large");
  };
}

function stagingBudget(directory: string, maxBytes: number) {
  const checkLimit = checkByteCount(maxBytes);
  let untilDiskCheck = 0;
  return (bytes: number) => {
    checkLimit(bytes);
    untilDiskCheck -= bytes;
    if (untilDiskCheck > 0) return;
    untilDiskCheck = DISK_CHECK_INTERVAL;
    let freeBytes: number;
    try {
      const fs = statfsSync(directory);
      freeBytes = fs.bavail * fs.bsize;
    } catch {
      // A filesystem without statfs still has the byte caps and normal write errors.
      return;
    }
    if (freeBytes < DISK_HEADROOM_BYTES + DISK_CHECK_INTERVAL + bytes) {
      throw new ArchiveUploadError(507, "Insufficient free disk space to stage the archive");
    }
  };
}

function checkedStream(check: (bytes: number) => void) {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        check(chunk.byteLength);
      } catch (error) {
        done(error as Error);
        return;
      }
      done(null, chunk);
    },
  });
}

interface MultipartUploadOptions {
  fileField: string;
  maxFiles: number;
  maxFileBytes: number;
  maxTotalFileBytes?: number;
  fields?: readonly string[];
}

export async function stageMultipartFiles(
  request: Request,
  directory: string,
  signal: AbortSignal,
  options: MultipartUploadOptions,
) {
  const { fileField, maxFiles, maxFileBytes, fields: fieldNames = [] } = options;
  const maxTotalBytes = options.maxTotalFileBytes ?? maxFileBytes;
  const maxRequestBytes = maxTotalBytes + 64 * 1024 + (maxFiles - 1) * 16 * 1024 + fieldNames.length * MAX_FIELD_BYTES;
  if (Number(request.headers.get("content-length")) > maxRequestBytes) {
    throw new ArchiveUploadError(413, "Archive upload too large");
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!request.body || contentType.length > 512 || contentType.split(";", 1)[0]?.trim().toLowerCase() !== "multipart/form-data") {
    throw new ArchiveUploadError(400, "Expected a multipart file upload");
  }
  let parser: ReturnType<typeof busboy>;
  try {
    parser = busboy({
      headers: { "content-type": contentType },
      defParamCharset: "utf8",
      limits: {
        files: maxFiles, fields: fieldNames.length, parts: maxFiles + fieldNames.length + 1,
        fileSize: maxFileBytes + 1, fieldSize: MAX_FIELD_BYTES,
      },
    });
  } catch {
    throw new ArchiveUploadError(400, "Invalid multipart upload form");
  }

  const unexpectedPart = () => parser.destroy(new ArchiveUploadError(400, "Unexpected field in upload form"));
  parser.on("filesLimit", unexpectedPart);
  parser.on("fieldsLimit", unexpectedPart);
  parser.on("partsLimit", unexpectedPart);
  const fields = new Map<string, string>();
  parser.on("field", (name, value, info) => {
    if (info.valueTruncated || !fieldNames.includes(name) || fields.has(name)) unexpectedPart();
    else fields.set(name, value);
  });

  const writeAbort = new AbortController();
  const writeSignal = AbortSignal.any([signal, writeAbort.signal]);
  const files: { path: string; name: string; type: string }[] = [];
  let lastWrite = Promise.resolve();
  const checkStaging = stagingBudget(directory, maxTotalBytes);
  parser.on("file", (name, stream, info) => {
    stream.on("error", (error) => parser.destroy(error));
    if (name !== fileField || !info.filename || info.filename.length > 1024) {
      stream.resume();
      unexpectedPart();
      return;
    }
    stream.on("limit", () => parser.destroy(new ArchiveUploadError(413, "Archive upload too large")));
    const path = join(directory, String(files.length));
    files.push({ path, name: info.filename, type: info.mimeType });
    // A multipart request may deliver many small files in one chunk. Open and
    // close their output files in order instead of keeping a writer per part.
    lastWrite = lastWrite.then(async () => {
      writeSignal.throwIfAborted();
      await pipeline(stream, checkedStream(checkStaging), createWriteStream(path, { flags: "wx", mode: 0o600 }), {
        signal: writeSignal,
      });
    });
    void lastWrite.catch((error) => parser.destroy(error));
  });

  try {
    await pipeline(webBody(request.body), checkedStream(checkByteCount(maxRequestBytes)), parser, { signal });
    await lastWrite;
  } catch (error) {
    writeAbort.abort();
    await lastWrite.catch(() => {});
    signal.throwIfAborted();
    if (error instanceof ArchiveUploadError || (error instanceof Error && "code" in error)) throw error;
    throw new ArchiveUploadError(400, "Invalid multipart upload form");
  }
  return {
    files: files.map(({ path, name, type }) => ({ path, file: new File([Bun.file(path)], name, { type }) })),
    fields,
  };
}
