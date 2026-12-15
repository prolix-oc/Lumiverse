import { uuidv4 } from "../utils/uuid";
import { inflateSync } from "zlib";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../env";
import { MAX_PORTABLE_ARCHIVE_BYTES, removeArchiveWorkspace } from "./archive-upload.service";
import type { CreateCharacterInput } from "../types/character";
import type { CreateRegexScriptInput, RegexAction, RegexTarget } from "../types/regex-script";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const MAX_DECOMPRESSED_SIZE = 100 * 1024 * 1024; // 100 MB (PNG text chunks)
const MAX_CHARX_ASSET_BYTES = 50 * 1024 * 1024;
const MAX_CHARX_METADATA_BYTES = 32 * 1024 * 1024;
const MAX_CHARX_ENTRIES = 4096;
export const MAX_NON_ARCHIVE_CARD_BYTES = 100 * 1024 * 1024;

/**
 * Typed error for character card import failures, so route handlers can map
 * to the right HTTP status and expose a stable error code to the frontend.
 */
export type CharacterImportErrorCode =
  | "file_too_large"
  | "archive_decompresses_too_large"
  | "invalid_archive"
  | "invalid_card"
  | "unsupported_format";

export class CharacterImportError extends Error {
  readonly code: CharacterImportErrorCode;
  readonly status: number;

  constructor(code: CharacterImportErrorCode, message: string, status?: number) {
    super(message);
    this.name = "CharacterImportError";
    this.code = code;
    this.status = status ?? (code === "file_too_large" || code === "archive_decompresses_too_large" ? 413 : 400);
  }
}

export type CharacterImportFormat = "png" | "charx" | "jpeg_polyglot" | "jpeg" | "json" | "unknown";

function bufferStartsWith(buffer: Uint8Array, signature: Uint8Array): boolean {
  return buffer.length >= signature.length && signature.every((byte, i) => buffer[i] === byte);
}

function looksLikePng(header: Uint8Array): boolean {
  return bufferStartsWith(header, PNG_SIGNATURE);
}

function looksLikeZip(header: Uint8Array): boolean {
  return bufferStartsWith(header, ZIP_SIGNATURE);
}

function looksLikeJpeg(header: Uint8Array): boolean {
  return bufferStartsWith(header, JPEG_SIGNATURE);
}

function looksLikeJsonText(header: Uint8Array): boolean {
  const sample = new TextDecoder().decode(header.subarray(0, 1024));
  const trimmed = sample.replace(/^\uFEFF/, "").trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

export async function detectCharacterImportFormat(file: File): Promise<CharacterImportFormat> {
  const nameLower = file.name?.toLowerCase() ?? "";
  const header = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  let format: CharacterImportFormat;
  if (looksLikePng(header)) format = "png";
  else if (looksLikeZip(header)) format = "charx";
  else if (looksLikeJpeg(header)) {
    const preview = new Uint8Array(await file.slice(0, 10_000_000).arrayBuffer());
    format = looksLikeJpegZipPolyglot(preview) ? "jpeg_polyglot" : "jpeg";
  } else if (looksLikeJsonText(header)) format = "json";
  else if (file.type === "image/png" || nameLower.endsWith(".png")) format = "png";
  else if (nameLower.endsWith(".charx") || file.type === "application/zip" || file.type === "application/x-zip-compressed") {
    format = "charx";
  } else if (nameLower.endsWith(".jpg") || nameLower.endsWith(".jpeg") || file.type === "image/jpeg") format = "jpeg";
  else if (nameLower.endsWith(".json") || file.type === "application/json" || file.type === "text/json") format = "json";
  else format = "unknown";

  if (format !== "charx" && format !== "jpeg_polyglot" && file.size > MAX_NON_ARCHIVE_CARD_BYTES) {
    throw new CharacterImportError("file_too_large", "Character card exceeds 100 MiB");
  }
  return format;
}

/**
 * Reads PNG chunks and extracts the text value for a given keyword.
 * Handles tEXt, zTXt, and iTXt chunk types.
 */
export function extractPngTextChunk(buffer: Buffer, keyword: string): string | null {
  // Verify PNG signature
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Not a valid PNG file");
  }

  let offset = 8;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;

    if (dataEnd > buffer.length) break;

    if (type === "tEXt") {
      const data = buffer.subarray(dataStart, dataEnd);
      const nullIdx = data.indexOf(0);
      if (nullIdx !== -1) {
        const key = data.toString("ascii", 0, nullIdx);
        if (key === keyword) {
          return data.toString("latin1", nullIdx + 1);
        }
      }
    } else if (type === "zTXt") {
      const data = buffer.subarray(dataStart, dataEnd);
      const nullIdx = data.indexOf(0);
      if (nullIdx !== -1) {
        const key = data.toString("ascii", 0, nullIdx);
        if (key === keyword) {
          // byte after null is compression method (0 = deflate), then compressed data
          const compressed = data.subarray(nullIdx + 2);
          const decompressed = inflateSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_SIZE });
          return decompressed.toString("utf-8");
        }
      }
    } else if (type === "iTXt") {
      const data = buffer.subarray(dataStart, dataEnd);
      const nullIdx = data.indexOf(0);
      if (nullIdx !== -1) {
        const key = data.toString("ascii", 0, nullIdx);
        if (key === keyword) {
          // iTXt: keyword\0 compression_flag(1) compression_method(1) language\0 translated_keyword\0 text
          const compressionFlag = data[nullIdx + 1];
          let pos = nullIdx + 3; // skip compression_flag + compression_method
          // skip language tag (null-terminated)
          const langEnd = data.indexOf(0, pos);
          if (langEnd === -1) break;
          pos = langEnd + 1;
          // skip translated keyword (null-terminated)
          const transEnd = data.indexOf(0, pos);
          if (transEnd === -1) break;
          pos = transEnd + 1;

          const textData = data.subarray(pos);
          if (compressionFlag === 1) {
            const decompressed = inflateSync(textData, { maxOutputLength: MAX_DECOMPRESSED_SIZE });
            return decompressed.toString("utf-8");
          }
          return textData.toString("utf-8");
        }
      }
    } else if (type === "IEND") {
      break;
    }

    // Move to next chunk: length + type(4) + data(length) + crc(4)
    offset = dataEnd + 4;
  }

  return null;
}

// ── Image type detection ────────────────────────────────────────────────────

const IMAGE_EXTENSIONS = /\.(png|jpg|jpeg|gif|webp|avif|bmp|svg)$/i;

// ── JPEG+ZIP polyglot detection (RisuAI card format) ─────────────────────────

/**
 * Scans for a JPEG image followed by an appended ZIP archive (polyglot format).
 * Returns the byte offset where the ZIP data begins, or -1 if not a polyglot.
 *
 * RisuAI stores character cards as JPEG+ZIP polyglots: a small JPEG preview
 * image is prepended to the ZIP archive. Standard image viewers see the JPEG;
 * ZIP tools read the central directory from the end and see the archive.
 * ZIP offsets in RisuAI cards are relative to the start of the appended ZIP.
 */
export function findJpegZipBoundary(data: Uint8Array): number {
  // Must start with JPEG SOI + marker (FF D8 FF)
  if (data.length < 10 || data[0] !== 0xFF || data[1] !== 0xD8 || data[2] !== 0xFF) {
    return -1;
  }

  // Scan for JPEG EOI (FF D9) immediately followed by ZIP local file header (PK\x03\x04).
  // JPEG portion is typically small (< 5 MB), so cap the scan range.
  const limit = Math.min(data.length - 5, 10_000_000);
  for (let i = 2; i < limit; i++) {
    if (
      data[i] === 0xFF && data[i + 1] === 0xD9 &&
      data[i + 2] === 0x50 && data[i + 3] === 0x4B &&
      data[i + 4] === 0x03 && data[i + 5] === 0x04
    ) {
      return i + 2; // ZIP starts right after the EOI marker
    }
  }

  return -1;
}

/**
 * Lightweight pre-filter: returns true if the buffer starts with a JPEG+ZIP polyglot.
 * Accepts a partial buffer (first N bytes) for cheap detection before reading the full file.
 */
export function looksLikeJpegZipPolyglot(header: Uint8Array): boolean {
  return findJpegZipBoundary(header) >= 0;
}

// ── RPack decode (RisuAI byte-substitution obfuscation) ──────────────────────

// prettier-ignore
const RPACK_DECODE_MAP = new Uint8Array([
  0x2c,0xf7,0x84,0x8b,0xc9,0x65,0xfb,0xb6,0x9f,0xae,0xb3,0x03,0x2d,0x01,0x69,0x74,
  0x1f,0xe4,0xa3,0xec,0xee,0x5c,0x34,0x21,0x93,0x4a,0x0f,0x6a,0xe2,0x62,0x02,0x9e,
  0x22,0x9c,0xfd,0x3c,0xfc,0x71,0xc7,0xc6,0xad,0x59,0x67,0x05,0x70,0x6d,0x8a,0x44,
  0x12,0xfa,0x24,0x86,0x5f,0xaf,0xd1,0x7a,0x47,0xce,0xfe,0x50,0x63,0xdd,0x51,0x06,
  0x6f,0x18,0xe0,0x52,0xa8,0x09,0x9d,0x56,0x73,0x4c,0xb8,0x53,0x6c,0xc3,0xa0,0x0e,
  0x19,0xcf,0x3e,0x0d,0x7e,0x07,0x32,0x68,0x46,0xea,0x48,0xf9,0x99,0x2e,0xab,0xa4,
  0x49,0x20,0x5e,0x55,0x35,0x38,0x0c,0xbc,0xd3,0xb1,0x58,0x16,0x79,0x28,0x0a,0x1a,
  0xe1,0xf2,0xcd,0xc4,0x39,0xdb,0xa2,0xba,0x60,0x72,0x76,0x7d,0x95,0xef,0x7f,0xc8,
  0xc0,0xde,0x37,0x94,0xbf,0xb5,0x14,0x81,0x92,0x25,0x45,0xac,0xe7,0xf5,0x66,0xa7,
  0x2b,0x36,0x5a,0xc1,0x13,0xe3,0x4b,0x3a,0xe8,0x8d,0x83,0x1b,0x7c,0x27,0xb0,0x9a,
  0x42,0xeb,0x87,0xaa,0xdc,0x54,0x8e,0x78,0x26,0xd2,0x57,0x29,0xd4,0xb7,0xf8,0x2f,
  0x8f,0x89,0x75,0xf0,0x41,0x77,0xc2,0x1e,0xff,0xd8,0x15,0x11,0xe5,0x04,0x97,0x17,
  0xf3,0x31,0xd0,0x9b,0x00,0xd7,0xca,0xb4,0x4f,0x2a,0x3b,0xd9,0xb2,0x6b,0xda,0x5d,
  0xa1,0x3f,0x30,0x61,0xbd,0x91,0x3d,0x4e,0xe6,0xdf,0xbe,0x4d,0x82,0x8c,0x1d,0x23,
  0x10,0x98,0x64,0xf4,0x85,0x33,0x7b,0x90,0x43,0xbb,0xa9,0x88,0xf1,0xd6,0xa5,0x1c,
  0xf6,0xcc,0x6e,0xb9,0x5b,0x0b,0x96,0xed,0xd5,0xe9,0xc5,0xcb,0x08,0xa6,0x80,0x40,
]);

const RPACK_MAGIC = 111;
const RPACK_VERSION = 0;

export interface RisuModule {
  name: string;
  description: string;
  lorebook?: RisuLorebook[];
  regex?: RisuRegex[];
  trigger?: unknown[];
  assets?: [string, string, string][];
}

interface RisuLorebook {
  key: string;
  secondkey?: string;
  comment?: string;
  content: string;
  mode?: string;
  insertorder?: number;
  alwaysActive?: boolean;
  selective?: boolean;
  [key: string]: unknown;
}

interface RisuRegex {
  comment: string;
  in: string;
  out: string;
  type: string;
  ableFlag?: boolean;
}

/**
 * Decodes an RPack-encoded buffer using the static byte substitution table.
 */
function decodeRPack(data: Uint8Array): Uint8Array {
  const result = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    result[i] = RPACK_DECODE_MAP[data[i]];
  }
  return result;
}

/**
 * Parses a .risum (RisuAI module) binary blob.
 * Format: magic(1) + version(1) + payloadLen(u32 LE) + RPack-encoded JSON + [assets...] + 0x00
 */
export function decodeRisuModule(data: Uint8Array): RisuModule | null {
  if (data.length < 7) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] !== RPACK_MAGIC || data[1] !== RPACK_VERSION) return null;

  const payloadLen = view.getUint32(2, true);
  if (6 + payloadLen > data.length) return null;

  const encoded = data.subarray(6, 6 + payloadLen);
  const decoded = decodeRPack(encoded);
  const jsonStr = new TextDecoder().decode(decoded);

  try {
    const parsed = JSON.parse(jsonStr);
    if (parsed?.type === "risuModule" && parsed.module) {
      return parsed.module as RisuModule;
    }
  } catch { /* malformed JSON — skip */ }

  return null;
}

const RISU_TYPE_TO_TARGET: Record<string, RegexTarget[]> = {
  editdisplay: ["display"],
  editprocess: ["prompt"],
  editoutput: ["response"],
  editinput: ["prompt"],
};

/**
 * Converts RisuAI module regex scripts to Lumiverse CreateRegexScriptInput[].
 */
export function convertRisuRegexScripts(
  regexes: RisuRegex[],
  characterId: string
): CreateRegexScriptInput[] {
  const results: CreateRegexScriptInput[] = [];

  for (let i = 0; i < regexes.length; i++) {
    const r = regexes[i];
    if (!r.in) continue;

    const target = RISU_TYPE_TO_TARGET[r.type] ?? ["display"];

    results.push({
      name: r.comment || `Imported RisuAI Script ${i + 1}`,
      find_regex: r.in,
      replace_string: r.out ?? "",
      flags: "gs",
      placement: ["ai_output"],
      scope: "character",
      scope_id: characterId,
      target,
      character_id: characterId,
      disabled: r.ableFlag === false,
      sort_order: i,
      description: `Imported from RisuAI module`,
      metadata: { source: "risuai_module", original_type: r.type },
    });
  }

  return results;
}

/**
 * SillyTavern's CharacterLibrary extension stores alternate variants under
 * `extensions.alternate_fields`, keyed by its own `alt_*` names with
 * `{ title, content }` entries. Lumiverse's native shape is keyed by the field
 * name with `{ id, label, content }`. This maps one onto the other.
 *
 * The original `alt_*` keys are kept for portability; the converted entries are
 * written alongside them under the native field names.
 */
const ST_ALTERNATE_FIELD_MAP: Record<string, string> = {
  alt_descriptions: "description",
  alt_personalities: "personality",
  alt_scenarios: "scenario",
  alt_example_dialogue: "mes_example",
  alt_main_prompts: "system_prompt",
  alt_post_history: "post_history_instructions",
};

interface AlternateFieldEntry {
  id: string;
  label: string;
  content: string;
}

/**
 * Convert one SillyTavern alternate-field list into native entries.
 * Tolerates the current object shape, the legacy bare-string shape, and an
 * object that stores the text under `description` instead of `content`.
 */
export function convertAlternateEntries(raw: unknown): AlternateFieldEntry[] {
  if (!Array.isArray(raw)) return [];
  const converted: AlternateFieldEntry[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    if (entry == null) continue;
    const item = typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const content = typeof entry === "string"
      ? entry
      : typeof item.content === "string"
        ? item.content
        : typeof item.description === "string"
          ? item.description
          : null;
    // An empty string is a real (if useless) variant; only a missing text field
    // disqualifies the entry.
    if (content === null) continue;

    const id = typeof item.id === "string" && item.id.trim() ? item.id : uuidv4();
    const label = typeof item.title === "string" && item.title.trim()
      ? item.title
      : typeof item.label === "string" && item.label.trim()
        ? item.label
        : `Alternate ${index + 1}`;
    converted.push({ id, label: String(label), content });
  }
  return converted;
}

/**
 * Fold SillyTavern `alt_*` entries into Lumiverse's native alternate-field keys
 * in place. Existing native entries win on an identical label+content pair, and
 * unconvertible source keys are left untouched.
 */
export function mergeSillyTavernAlternateFields(extensions: Record<string, any>): void {
  const source = extensions.alternate_fields;
  if (!source || typeof source !== "object" || Array.isArray(source)) return;

  const normalized: Record<string, any> = { ...source };
  for (const [sourceKey, targetKey] of Object.entries(ST_ALTERNATE_FIELD_MAP)) {
    const converted = convertAlternateEntries(source[sourceKey]);
    if (converted.length === 0) continue;

    const existing: AlternateFieldEntry[] = Array.isArray(normalized[targetKey])
      ? normalized[targetKey]
      : [];
    const seen = new Set(existing.map((entry) => `${entry?.label}\u0000${entry?.content}`));
    const added = converted.filter((entry) => {
      const key = `${entry.label}\u0000${entry.content}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    normalized[targetKey] = [...existing, ...added];
  }
  extensions.alternate_fields = normalized;
}

/**
 * Maps raw character card data (V1/V2/V3 spec) to our CreateCharacterInput.
 */
function mapCardToInput(data: Record<string, any>): CreateCharacterInput {
  const name = data.name;
  if (!name || (typeof name === "string" && name.trim() === "")) {
    throw new Error("Character card is missing required 'name' field");
  }

  const input: CreateCharacterInput = { name };

  const directFields = [
    "description", "personality", "scenario", "first_mes", "mes_example",
    "creator", "creator_notes", "system_prompt", "post_history_instructions",
  ] as const;

  for (const field of directFields) {
    if (data[field] !== undefined) {
      input[field] = String(data[field]);
    }
  }

  if (Array.isArray(data.tags)) input.tags = data.tags;
  if (Array.isArray(data.alternate_greetings)) input.alternate_greetings = data.alternate_greetings;

  const extensions: Record<string, any> = data.extensions && typeof data.extensions === "object"
    ? { ...data.extensions }
    : {};

  if (data.character_book) extensions.character_book = data.character_book;
  if (data.character_version !== undefined) extensions.character_version = data.character_version;

  // Every import path (PNG, JSON, CHARX) funnels through here, so this is the
  // single place SillyTavern's alternate fields become native equivalents.
  mergeSillyTavernAlternateFields(extensions);

  if (Object.keys(extensions).length > 0) input.extensions = extensions;

  const createDate = data.create_date ?? data.created_at;
  if (createDate != null) {
    const parsed = typeof createDate === "number"
      ? createDate
      : parseCardDate(String(createDate));
    if (Number.isFinite(parsed) && parsed > 0) {
      input.created_at = parsed > 1e12 ? Math.floor(parsed / 1000) : parsed;
    }
  }

  return input;
}

// ST uses a custom date format: "2025-8-30 @05h 10m 11s 122ms"
const ST_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})\s+@(\d{2})h\s+(\d{2})m\s+(\d{2})s\s+(\d+)ms$/;

function parseCardDate(str: string): number {
  const native = Date.parse(str);
  if (Number.isFinite(native)) return native;
  const m = ST_DATE_RE.exec(str);
  if (m) {
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
  }
  return NaN;
}

function hasNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * JannyAI's download payload uses the standard card keys, but in practice the
 * "personality" field contains creator notes while the site's visible
 * "Personality" section behaves like a description field. Normalize that quirk
 * only for JannyAI URL imports so regular card imports keep their original
 * mapping.
 */
export function normalizeJannyCharacterInput(input: CreateCharacterInput): CreateCharacterInput {
  return {
    ...input,
    description: hasNonEmptyText(input.description) ? input.description : (hasNonEmptyText(input.personality) ? input.personality : input.description),
    personality: "",
    creator_notes: hasNonEmptyText(input.creator_notes) ? input.creator_notes : (hasNonEmptyText(input.personality) ? input.personality : input.creator_notes),
  };
}

/**
 * Extracts character card JSON from a PNG file's tEXt/zTXt/iTXt chunk.
 * Checks for "chara" (V1/V2 standard) and "ccv3" (V3 standard) keywords.
 */
export async function extractCardFromPng(file: File | Buffer | Uint8Array): Promise<CreateCharacterInput> {
  const buffer = Buffer.isBuffer(file)
    ? file
    : file instanceof Uint8Array
      ? Buffer.from(file.buffer, file.byteOffset, file.byteLength)
      : Buffer.from(await file.arrayBuffer());
  const charaText = extractPngTextChunk(buffer, "chara") ?? extractPngTextChunk(buffer, "ccv3");

  if (!charaText) {
    throw new Error("PNG does not contain a character card (no 'chara' or 'ccv3' text chunk found)");
  }

  // Character cards store base64-encoded JSON in the text chunk
  const jsonStr = Buffer.from(charaText, "base64").toString("utf-8");

  let json: any;
  try {
    json = JSON.parse(jsonStr);
  } catch {
    throw new Error("Failed to parse character card JSON from PNG text chunk");
  }

  return parseCardJson(json);
}

/**
 * Parses character card JSON — handles V1 (flat), V2, and V3 (wrapped) formats.
 */
export function parseCardJson(json: unknown): CreateCharacterInput {
  if (!json || typeof json !== "object") {
    throw new Error("Invalid character card: expected a JSON object");
  }

  const obj = json as Record<string, any>;

  // V2/V3 wrapped format — create_date lives on the wrapper, not inside data
  if ((obj.spec === "chara_card_v2" || obj.spec === "chara_card_v3") && obj.data) {
    const data = obj.data as Record<string, any>;
    if (obj.create_date != null && data.create_date == null) {
      data.create_date = obj.create_date;
    }
    return mapCardToInput(data);
  }

  // V1 flat format or plain CreateCharacterInput
  return mapCardToInput(obj);
}

const GALLERY_ASSET_RE = /^assets\/(icon|other)\//i;

const MIME_MAP: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif",
  bmp: "image/bmp", svg: "image/svg+xml",
};

function stagedImageFile(source: string, archivePath: string): File {
  const basename = archivePath.split(/[\\/]/).pop() || "image.png";
  const ext = basename.split(".").pop()?.toLowerCase() || "png";
  return new File([Bun.file(source)], basename, { type: MIME_MAP[ext] || "image/png" });
}

// ── RisuAI expression heuristic ───────────────────────────────────────────────

/** Keywords whose presence in an expression label indicates NSFW content. */
const NSFW_CONTENT_KEYWORDS = [
  "cumshot", "creampie", "position", "missionary", "cowgirl", "doggystyle",
  "fellatio", "blowjob", "footjob", "paizuri", "handjob", "titjob", "boobjob",
  "masturbation", "fingering", "congress", "straddle", "nelson", "spooning",
  "mating press", "riding", "penetrat", "thrust",
  "nude", "naked", "topless", "bottomless", "undress",
  "showing armpit", "showing nude", "breast caress",
  "nsfw", "lewd", "sex", "orgasm",
  "anal", "vaginal", "oral",
];

/** Pattern for generic non-expression asset names (backgrounds, UI, etc.). */
const NON_EXPRESSION_NAME_RE = /^(bg\d*|background\d*|overlay|ui|icon|banner|logo|header|footer|frame|border)$/i;

/** Returns true if the label looks like an expression asset (not a background/UI element). */
function isExpressionAsset(label: string): boolean {
  const suffix = label.includes("_") ? label.slice(label.lastIndexOf("_") + 1) : label;
  if (NON_EXPRESSION_NAME_RE.test(suffix.trim())) return false;
  if (NON_EXPRESSION_NAME_RE.test(label.trim())) return false;
  return true;
}

/** Returns true if an expression label contains NSFW content keywords. */
export function isNsfwExpressionLabel(label: string): boolean {
  const lower = label.toLowerCase();
  return NSFW_CONTENT_KEYWORDS.some((kw) => lower.includes(kw));
}

export interface CharxExpressionAsset {
  /** Expression label derived from the asset name. */
  label: string;
  /** The image File ready for upload. */
  file: File;
}

// ── Multi-character expression group analysis ────────────────────────────────

export interface ExpressionGroupAnalysis {
  /** True when multiple distinct character groups are detected in the expression assets. */
  isMultiCharacter: boolean;
  /**
   * Character name → { cleanLabel → originalAssetLabel }.
   * `cleanLabel` is the expression/outfit portion (e.g., "Clothed_angry").
   * `originalAssetLabel` is the full asset name for risuAssetMap lookup (e.g., "Zhu Yuan_Clothed_angry.webp").
   * The special key `_default` holds labels that had no character prefix (just outfit_expression).
   */
  groups: Record<string, Record<string, string>>;
}

/**
 * Analyzes expression asset labels for multi-character grouping patterns.
 *
 * Naming convention (RisuAI): `{CharacterName}_{Outfit}_{Expression}.ext`
 * where character names use spaces (not underscores) and fields are separated by `_`.
 *
 * Detection heuristic: split each label on the first `_` and group by prefix.
 * If ≥3 prefixes share the same suffix count, they are character groups.
 * Prefixes that also appear as sub-prefixes within other groups' suffixes
 * are outfit names (e.g., "Nude", "Clothed"), not character names.
 */
export function analyzeExpressionGroups(labels: string[]): ExpressionGroupAnalysis {
  const empty: ExpressionGroupAnalysis = { isMultiCharacter: false, groups: {} };
  if (labels.length < 10) return empty;

  // First pass: split on first underscore, group by prefix
  const prefixGroups = new Map<string, string[]>();
  for (const label of labels) {
    const idx = label.indexOf("_");
    if (idx > 0) {
      const prefix = label.slice(0, idx);
      const suffix = label.slice(idx + 1);
      if (!prefixGroups.has(prefix)) prefixGroups.set(prefix, []);
      prefixGroups.get(prefix)!.push(suffix);
    }
  }

  if (prefixGroups.size < 3) return empty;

  // Detect outfit-only prefixes: a prefix P is an outfit if it appears
  // as a sub-prefix within another group's suffixes (e.g., "Nude" appears
  // in "Zhu Yuan"'s suffixes as "Nude_angry.webp")
  const outfitPrefixes = new Set<string>();
  for (const [, suffixes] of prefixGroups) {
    for (const suffix of suffixes) {
      const subIdx = suffix.indexOf("_");
      if (subIdx > 0) {
        const subPrefix = suffix.slice(0, subIdx);
        if (prefixGroups.has(subPrefix)) {
          outfitPrefixes.add(subPrefix);
        }
      }
    }
  }

  // Count group sizes to find the dominant pattern (character groups share a size)
  const sizeToPrefix = new Map<number, string[]>();
  for (const [prefix, suffixes] of prefixGroups) {
    if (outfitPrefixes.has(prefix)) continue; // skip outfit-only prefixes
    const size = suffixes.length;
    if (!sizeToPrefix.has(size)) sizeToPrefix.set(size, []);
    sizeToPrefix.get(size)!.push(prefix);
  }

  // Find the largest cluster of prefixes that share the same suffix count
  let characterPrefixes: string[] = [];
  for (const [, prefixes] of sizeToPrefix) {
    if (prefixes.length > characterPrefixes.length) {
      characterPrefixes = prefixes;
    }
  }

  if (characterPrefixes.length < 3) return empty;

  // Build groups: characterName → { cleanLabel → originalAssetLabel }
  const characterSet = new Set(characterPrefixes);
  const groups: Record<string, Record<string, string>> = {};

  for (const [prefix, suffixes] of prefixGroups) {
    if (!characterSet.has(prefix)) continue;
    const mapping: Record<string, string> = {};
    for (const suffix of suffixes) {
      const cleanLabel = suffix.replace(/\.\w+$/, ""); // strip file extension
      mapping[cleanLabel] = `${prefix}_${suffix}`;
    }
    groups[prefix] = mapping;
  }

  // Outfit-only labels (no character prefix) → _default group
  if (outfitPrefixes.size > 0) {
    const defaultMapping: Record<string, string> = {};
    for (const outfit of outfitPrefixes) {
      for (const suffix of prefixGroups.get(outfit) || []) {
        const cleanLabel = `${outfit}_${suffix}`.replace(/\.\w+$/, "");
        defaultMapping[cleanLabel] = `${outfit}_${suffix}`;
      }
    }
    if (Object.keys(defaultMapping).length > 0) {
      groups["_default"] = defaultMapping;
    }
  }

  return { isMultiCharacter: true, groups };
}

export interface BundledRegexScript {
  name: string;
  find_regex: string;
  replace_string: string;
  /** Optional for older bundles that predate interactive regex actions. */
  actions?: RegexAction[];
  flags: string;
  placement: string[];
  scope: string;
  scope_id: string | null;
  target: string | string[];
  min_depth: number | null;
  max_depth: number | null;
  trim_strings: string[];
  run_on_edit: boolean;
  substitute_macros: string;
  disabled: boolean;
  sort_order: number;
  description: string;
  metadata: Record<string, any>;
}

export interface LumiverseModules {
  version: number;
  /** True when any expression label matches NSFW content keywords. */
  has_nsfw_expressions?: boolean;
  expressions?: {
    enabled: boolean;
    defaultExpression: string;
    mappings: Record<string, string>; // label → archive path
  };
  /** Multi-character expression groups: characterName → { label → archivePath }. */
  expression_groups?: {
    groups: Record<string, Record<string, string>>;
  };
  alternate_fields?: Record<string, Array<{ id: string; label: string; content: string }>>;
  alternate_avatars?: Array<{ id: string; label: string; path: string }>;
  avatar_bindings?: Record<string, { description?: string | null; personality?: string | null; scenario?: string | null; greeting_index?: number | null }>;
  landing_perspective_layers?: Array<{ id: string; label?: string; path: string; intensity: number }>;
  world_books?: Record<string, any>[];
  regex_scripts?: BundledRegexScript[];
}

/**
 * Keep alternate-avatar identity deterministic across CHARX imports, including
 * older or malformed manifests that omitted the id. The source position is
 * stable within the manifest and avoids generating a new UUID on every import.
 */
export function stableCharxAlternateAvatarId(id: unknown, position: number): string {
  return typeof id === "string" && id.trim() ? id : `alternate-avatar-${position + 1}`;
}

export interface CharxResult {
  card: CreateCharacterInput;
  /** The avatar image file extracted from the archive, if found. */
  avatarFile: File | null;
  /** Additional images from assets/icon/ and assets/other/ for the gallery. */
  galleryFiles: File[];
  /** Decoded RisuAI module from module.risum, if present in the archive. */
  risuModule: RisuModule | null;
  /** Expression-like images detected from x-risu-asset entries via heuristic. */
  expressionAssets: CharxExpressionAsset[];
  /** Decoded Lumiverse modules from lumiverse_modules.json, if present. */
  lumiverseModules: LumiverseModules | null;
  /** All image files keyed by their archive path (for Lumiverse module asset lookup). */
  assetFiles: Map<string, File>;
  /** Multi-character expression grouping analysis, if expression assets were detected. */
  expressionGroupAnalysis: ExpressionGroupAnalysis | null;
  /** For JPEG+ZIP polyglots: the JPEG portion as a fallback avatar image. */
  polyglotJpegAvatar: File | null;
}

export interface CharacterCardSource {
  sourcePath?: string;
  signal?: AbortSignal;
}

/** Keep the staged image files alive until the caller has persisted or previewed them. */
export async function extractCardFromCharx(
  file: File,
  options: CharacterCardSource = {},
): Promise<CharxResult & AsyncDisposable> {
  if (file.size > MAX_PORTABLE_ARCHIVE_BYTES) {
    throw new CharacterImportError("file_too_large", "CHARX file exceeds 2 GiB");
  }

  const parent = join(env.dataDir, "charx-extraction");
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, "card-"));
  try {
    const result = await extractCharx(file, directory, options);
    return { ...result, [Symbol.asyncDispose]: () => removeArchiveWorkspace(directory) };
  } catch (error) {
    await removeArchiveWorkspace(directory);
    throw error;
  }
}

async function extractCharx(file: File, directory: string, options: CharacterCardSource): Promise<CharxResult> {
  const { signal, sourcePath } = options;
  signal?.throwIfAborted();

  // Embedded ZIP offsets in a JPEG card are relative to the end of its preview.
  const header = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  const zipBoundary = looksLikeJpeg(header)
    ? findJpegZipBoundary(new Uint8Array(await file.slice(0, 10_000_000).arrayBuffer()))
    : -1;
  let polyglotJpegAvatar: File | null = null;
  const archivePath = sourcePath ?? join(directory, "archive.zip");
  if (!sourcePath) await Bun.write(archivePath, file);
  if (zipBoundary > 0) {
    polyglotJpegAvatar = new File([file.slice(0, zipBoundary)], "avatar.jpg", { type: "image/jpeg" });
  }

  const { ArchiveValidationError, extractSelectedZipEntries } = await import("./user-data/import.service");
  const stagedDir = join(directory, "entries");
  const metadataNames = new Set(["card.json", "module.risum", "lumiverse_modules.json"]);
  const entries = new Map<string, string>();
  try {
    await extractSelectedZipEntries({
      archivePath,
      archiveOffset: Math.max(0, zipBoundary),
      destinationDir: stagedDir,
      maxEntries: MAX_CHARX_ENTRIES,
      maxCentralDirectoryBytes: 8 * 1024 * 1024,
      maxCompressedBytes: file.size - Math.max(0, zipBoundary),
      maxDecompressedBytes: MAX_PORTABLE_ARCHIVE_BYTES,
      signal,
      selectEntry(name, size) {
        if (name.length > 1024 || /[\x00-\x1f]/.test(name)) {
          throw new CharacterImportError("invalid_archive", "CHARX archive contains an invalid entry name");
        }
        const isMetadata = metadataNames.has(name);
        if (!isMetadata && !IMAGE_EXTENSIONS.test(name)) return null;
        if (size > (isMetadata ? MAX_CHARX_METADATA_BYTES : MAX_CHARX_ASSET_BYTES)) {
          throw new CharacterImportError("archive_decompresses_too_large",
            isMetadata ? "CHARX metadata entry exceeds 32 MiB" : "CHARX image exceeds 50 MiB");
        }
        const output = String(entries.size);
        entries.set(name, join(stagedDir, output));
        return output;
      },
      validateSelection() {
        if (!entries.has("card.json")) {
          throw new CharacterImportError("invalid_archive", "CHARX archive does not contain card.json at the root");
        }
      },
    });
  } catch (error) {
    if (!(error instanceof ArchiveValidationError)) throw error;
    if (error.code === "size") {
      throw new CharacterImportError("archive_decompresses_too_large", error.message);
    }
    throw new CharacterImportError("invalid_archive", "Invalid CHARX archive");
  }
  if (!sourcePath) await Bun.file(archivePath).unlink();
  signal?.throwIfAborted();

  const cardFile = Bun.file(entries.get("card.json")!);
  let json: any;
  try {
    json = JSON.parse(await cardFile.text());
  } catch {
    throw new CharacterImportError(
      "invalid_card",
      "Failed to parse card.json from CHARX archive",
    );
  }

  const card = parseCardJson(json);

  // Decode Lumiverse modules before choosing the primary avatar so bundled
  // alternates can be excluded from the primary-image candidates. Concurrent
  // export writes do not guarantee ZIP entry order, so "first icon" is not a
  // stable way to distinguish main.png from an alternate avatar.
  let lumiverseModules: LumiverseModules | null = null;
  const lumiversePath = entries.get("lumiverse_modules.json");
  if (lumiversePath) {
    try {
      const parsed = JSON.parse(await Bun.file(lumiversePath).text());
      if (parsed && typeof parsed === "object" && typeof parsed.version === "number") {
        lumiverseModules = parsed as LumiverseModules;
      }
    } catch { /* malformed modules JSON — skip */ }
  }

  // Find the best avatar image:
  // 1. Lumiverse's stable primary key (assets/icon/image/main.*)
  // 2. An icon not declared as an alternate avatar
  // 3. Any image at the root
  // 4. Any image anywhere in assets/
  const assetFiles = new Map<string, File>();
  for (const [name, path] of entries) {
    if (!metadataNames.has(name)) assetFiles.set(name, stagedImageFile(path, name));
  }
  const imagePaths = [...assetFiles.keys()];

  const alternateAvatarPaths = new Set(
    Array.isArray(lumiverseModules?.alternate_avatars)
      ? lumiverseModules.alternate_avatars
        .map((avatar) => avatar?.path)
        .filter((path): path is string => typeof path === "string" && path.length > 0)
      : [],
  );

  const avatarPath =
    imagePaths.find((p) => /^assets\/icon\/image\/main\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(p)) ??
    imagePaths.find((p) => p.startsWith("assets/icon/image/") && !alternateAvatarPaths.has(p)) ??
    imagePaths.find((p) => !p.includes("/")) ??
    imagePaths.find((p) => p.startsWith("assets/") && !alternateAvatarPaths.has(p)) ??
    imagePaths.find((p) => p.startsWith("assets/"));

  let avatarFile = avatarPath ? (assetFiles.get(avatarPath) ?? null) : null;

  // Collect additional images from assets/icon/ and assets/other/ for the gallery
  const galleryFiles: File[] = [];
  for (const p of imagePaths) {
    if (p === avatarPath) continue;
    if (GALLERY_ASSET_RE.test(p)) {
      galleryFiles.push(assetFiles.get(p)!);
    }
  }

  // Decode RisuAI module if present
  let risuModule: RisuModule | null = null;
  const modulePath = entries.get("module.risum");
  if (modulePath) {
    try {
      risuModule = decodeRisuModule(await Bun.file(modulePath).bytes());
    } catch { /* malformed module — skip */ }
  }

  // Detect expression-like images from x-risu-asset entries
  const expressionAssets: CharxExpressionAsset[] = [];
  const rawData = (json as Record<string, any>).data ?? json;
  const cardAssets: any[] = Array.isArray(rawData.assets) ? rawData.assets : [];
  for (const asset of cardAssets) {
    if (asset?.type !== "x-risu-asset" || typeof asset.name !== "string" || typeof asset.uri !== "string") continue;
    if (!asset.name || asset.name.length > 1024 || asset.uri.length > 1034 || !isExpressionAsset(asset.name)) continue;
    const zipPath = asset.uri.replace(/^embeded:\/\//, "");
    const image = assetFiles.get(zipPath);
    if (image?.size) expressionAssets.push({ label: asset.name, file: image });
    if (expressionAssets.length >= MAX_CHARX_ENTRIES) break;
  }

  // Analyze expression grouping for multi-character detection
  const expressionGroupAnalysis = expressionAssets.length > 0
    ? analyzeExpressionGroups(expressionAssets.map((a) => a.label))
    : null;

  // For polyglot files: use JPEG avatar as fallback if no avatar found in the archive
  if (!avatarFile && polyglotJpegAvatar) {
    avatarFile = polyglotJpegAvatar;
    polyglotJpegAvatar = null; // consumed — don't return as separate field
  }

  return {
    card, avatarFile, galleryFiles, risuModule, expressionAssets,
    lumiverseModules, assetFiles, expressionGroupAnalysis, polyglotJpegAvatar,
  };
}

// ── Inline asset reference resolution ────────────────────────────────────────

const INLINE_IMG_SRC_RE = /<img[^<>]+?src=["']([^"'<>]+)["']/gi;
const INLINE_MD_IMG_RE = /!\[[^\[\]]*\]\(([^()]+)\)/g;
const INLINE_RISU_IMG_RE = /<img="([^"<>]+)">/gi;

/** Extracts the stem (filename without extension) from a path or filename. */
export function fileStem(pathOrName: string): string {
  const base = pathOrName.split("/").pop() || pathOrName;
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 ? base.slice(0, dotIdx) : base;
}

/**
 * Resolves inline asset references (`embeded://`, relative filenames) in
 * character text fields to `/api/v1/images/{id}` URLs.
 *
 * Called at CharX import time after all archive images have been uploaded.
 * Builds a multi-level lookup (exact path → basename → stem) to match
 * references that may differ in path prefix or file extension.
 *
 * @param fields Text fields to scan (string or string[] values)
 * @param assetImageMap Archive path → uploaded image ID
 * @returns Object with only the fields that were modified (empty if none changed)
 */
export function resolveInlineAssetReferences(
  fields: Record<string, string | string[] | undefined>,
  assetImageMap: Map<string, string>,
): Record<string, string | string[]> {
  if (assetImageMap.size === 0) return {};

  // Build tiered lookup tables — higher priority first
  const exactLookup = new Map<string, string>();   // full path / embeded:// URI
  const baseLookup = new Map<string, string>();     // basename (with extension)
  const stemLookup = new Map<string, string>();     // stem (without extension)

  for (const [archivePath, imageId] of assetImageMap) {
    const apiUrl = `/api/v1/images/${imageId}`;
    exactLookup.set(archivePath, apiUrl);
    exactLookup.set(`embeded://${archivePath}`, apiUrl);

    const basename = archivePath.split("/").pop()!;
    if (!baseLookup.has(basename)) baseLookup.set(basename, apiUrl);

    const stem = fileStem(basename);
    if (!stemLookup.has(stem)) stemLookup.set(stem, apiUrl);
  }

  function resolve(src: string): string | undefined {
    // Portable gallery references must stay in card text. Each CharX install
    // maps the stable URI to its own local image ID at display time.
    if (src.startsWith("gallery://")) return undefined;
    return exactLookup.get(src)
      ?? baseLookup.get(src)
      ?? stemLookup.get(fileStem(src));
  }

  function resolveText(text: string): string {
    let result = text;

    // Resolve <img ... src="..."> tags
    INLINE_IMG_SRC_RE.lastIndex = 0;
    result = result.replace(INLINE_IMG_SRC_RE, (match, src) => {
      const resolved = resolve(src);
      return resolved ? match.replace(src, resolved) : match;
    });

    // Resolve ![alt](src) markdown images
    INLINE_MD_IMG_RE.lastIndex = 0;
    result = result.replace(INLINE_MD_IMG_RE, (match, src) => {
      const resolved = resolve(src);
      return resolved ? match.replace(src, resolved) : match;
    });

    // Resolve Risu-style <img="AssetName"> tags → <img src="/api/v1/images/{id}">
    INLINE_RISU_IMG_RE.lastIndex = 0;
    result = result.replace(INLINE_RISU_IMG_RE, (match, assetName) => {
      const resolved = resolve(assetName);
      return resolved ? `<img src="${resolved}">` : match;
    });

    return result;
  }

  const changes: Record<string, string | string[]> = {};

  for (const [key, value] of Object.entries(fields)) {
    if (!value) continue;
    if (typeof value === "string") {
      const resolved = resolveText(value);
      if (resolved !== value) changes[key] = resolved;
    } else if (Array.isArray(value)) {
      let changed = false;
      const resolved = value.map((v) => {
        const r = resolveText(v);
        if (r !== v) changed = true;
        return r;
      });
      if (changed) changes[key] = resolved;
    }
  }

  return changes;
}
