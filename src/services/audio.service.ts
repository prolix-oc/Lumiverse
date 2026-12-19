import { uuidv4 } from "../utils/uuid";
import { getDb } from "../db/connection";
import { executeDatabaseOperation } from "../db/execution";
import { readDatabaseRow, runDatabaseStatement } from "../db/queries";
import { mkdir, unlink } from "node:fs/promises";
import { env } from "../env";
import { existsSync, unlinkSync } from "fs";
import { join, extname } from "path";

const AUDIO_DIR = "audio";
const AUDIO_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

export interface AudioFile {
  id: string;
  user_id: string;
  filename: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  duration_ms: number | null;
  created_at: number;
}

/** Audio in the shared directory is named after its owning row's ID. */
export function getStoredAudioPath(row: Pick<AudioFile, "id" | "filename">): string | null {
  const { id, filename } = row;
  if (typeof filename !== "string" || !filename.startsWith(`${id}.`)
    || filename.match(AUDIO_FILENAME_RE)?.[0] !== filename) return null;
  return join(env.dataDir, AUDIO_DIR, row.filename);
}

function extForMime(mime: string): string {
  switch ((mime || "").toLowerCase()) {
    case "audio/mpeg":
    case "audio/mp3":
      return ".mp3";
    case "audio/ogg":
    case "audio/ogg; codecs=opus":
    case "audio/opus":
      return ".ogg";
    case "audio/wav":
    case "audio/x-wav":
      return ".wav";
    case "audio/webm":
      return ".webm";
    case "audio/aac":
      return ".aac";
    case "audio/flac":
      return ".flac";
    case "audio/aiff":
      return ".aiff";
    default:
      return ".bin";
  }
}

const AUDIO_MIME_ALIASES: Readonly<Record<string, string>> = {
  "audio/mpeg": "audio/mp3",
  "audio/x-mp3": "audio/mp3",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-aiff": "audio/aiff",
  "audio/x-flac": "audio/flac",
};

const AUDIO_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".mp3": "audio/mp3",
  ".wav": "audio/wav",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
};

const SUPPORTED_AUDIO_MIME_TYPES = new Set([
  "audio/wav",
  "audio/mp3",
  "audio/aiff",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
]);

/** Return a Gemini-compatible MIME type for a supported uploaded audio file. */
export function normalizeSupportedAudioMimeType(
  mimeType: string | null | undefined,
  filename: string,
): string | null {
  const declared = (mimeType || "").trim().toLowerCase();
  const normalized = AUDIO_MIME_ALIASES[declared] ?? declared;
  if (SUPPORTED_AUDIO_MIME_TYPES.has(normalized)) return normalized;

  const inferred = AUDIO_MIME_BY_EXTENSION[extname(filename).toLowerCase()];
  return inferred ?? null;
}

export interface SaveAudioInput {
  data: Uint8Array | Buffer;
  mime_type: string;
  original_filename?: string;
  duration_ms?: number | null;
}

/**
 * Persist an audio buffer to disk and create a DB row. Returns the new record.
 * Mirrors images.service.uploadImage but skips all image-specific processing
 * (sharp metadata, thumbnail tiers).
 */
export async function saveAudio(userId: string, input: SaveAudioInput): Promise<AudioFile> {
  const id = uuidv4();
  const ext = extForMime(input.mime_type) || extname(input.original_filename || "") || ".bin";
  const filename = `${id}${ext}`;
  const audioDir = join(env.dataDir, AUDIO_DIR);
  await mkdir(audioDir, { recursive: true });
  const filepath = join(audioDir, filename);

  const buffer = input.data instanceof Buffer ? input.data : Buffer.from(input.data);
  await Bun.write(filepath, buffer);

  const now = Math.floor(Date.now() / 1000);
  await runDatabaseStatement(
      `INSERT INTO audio_files (
         id, user_id, filename, original_filename, mime_type,
         size_bytes, duration_ms, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      userId,
      filename,
      input.original_filename || filename,
      input.mime_type || "",
      buffer.byteLength,
      input.duration_ms ?? null,
      now,
    ]);

  return (await getAudioAsync(userId, id))!;
}

export function getAudio(userId: string, id: string): AudioFile | null {
  const row = getDb()
    .query("SELECT * FROM audio_files WHERE id = ? AND user_id = ?")
    .get(id, userId) as AudioFile | null;
  return row || null;
}

export function getAudioFilePath(userId: string, id: string): string | null {
  const row = getAudio(userId, id);
  const filepath = row && getStoredAudioPath(row);
  return filepath && existsSync(filepath) ? filepath : null;
}

export function deleteAudio(userId: string, id: string): boolean {
  const row = getAudio(userId, id);
  if (!row) return false;
  const filepath = getStoredAudioPath(row);
  if (filepath) {
    try { unlinkSync(filepath); } catch { /* tolerate races / missing files */ }
  }
  const result = getDb().query("DELETE FROM audio_files WHERE id = ? AND user_id = ?").run(id, userId);
  return result.changes > 0;
}

export async function deleteAudioAsync(userId: string, id: string): Promise<boolean> {
  const row = await getAudioAsync(userId, id);
  if (!row) return false;
  const filepath = getStoredAudioPath(row);
  if (filepath) await unlink(filepath).catch(() => {});
  const [result] = await executeDatabaseOperation<[{ changes: number }]>({
    kind: "transaction", statements: [{ sql: "DELETE FROM audio_files WHERE id = ? AND user_id = ?", bindings: [id, userId] }],
  });
  return result.changes > 0;
}

export function getAudioAsync(userId: string, id: string): Promise<AudioFile | null> {
  return readDatabaseRow<AudioFile>("SELECT * FROM audio_files WHERE id = ? AND user_id = ?", [id, userId]);
}

export async function getAudioFilePathAsync(userId: string, id: string): Promise<string | null> {
  const row = await getAudioAsync(userId, id);
  const filepath = row && getStoredAudioPath(row);
  return filepath && await Bun.file(filepath).exists() ? filepath : null;
}
