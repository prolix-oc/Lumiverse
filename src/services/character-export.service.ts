import sharp from "../utils/sharp-config";
import { convertImageToPng, convertImageToWebp, readImageMetadata } from "../utils/image-pipeline";
import { readImageAnimationType, transformAnimatedImage } from "../utils/animated-image";
import { extname } from "path";
import { createReadStream } from "node:fs";
import type { ZipArchive } from "archiver";
import { appendZipEntry, streamZip } from "../utils/zip-download";
import { LANDING_PERSPECTIVE_LAYERS_KEY, getCharacter, normalizeLandingPerspectiveLayers, getCharacterAsync } from "./characters.service";
import { getExpressionConfig, getExpressionGroups } from "./expressions.service";
import { listGallery } from "./character-gallery.service";
import {
  galleryArchiveStem,
  parseGalleryImageReference,
  remapGreetingBackgrounds,
} from "../utils/gallery-image-reference";
import { getImageFilePath } from "./images.service";
import { exportWorldBook, getWorldBook } from "./world-books.service";
import { isNsfwExpressionLabel, stableCharxAlternateAvatarId } from "./character-card.service";
import { getCharacterBoundScripts } from "./regex-scripts.service";
import { getCharacterWorldBookIds } from "../utils/character-world-books";
import { mapWithConcurrency } from "../utils/concurrency";
import type { CharxExportProgress } from "../shared/charx-export";
import type { Character } from "../types/character";

/** Concurrent metadata lookups used to resolve the archive's source files. */
const CHARX_ASSET_LOOKUP_CONCURRENCY = 8;
const CHARX_STREAM_BUFFER = 64 * 1024;
const CHARX_WEBP_QUALITY = 80;
const COMPRESSED_ASSET_EXTENSIONS = new Set([
  ".apng", ".avif", ".gif", ".heic", ".heif", ".jpeg", ".jpg", ".m4v", ".mov", ".mp4", ".png", ".webm", ".webp",
]);

// ── CRC-32 (lookup table) ───────────────────────────────────────────────────

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c;
}

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ── PNG text chunk embedding ────────────────────────────────────────────────

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** PNG text-chunk keywords used to carry character card data. */
const CARD_TEXT_KEYWORDS = new Set(["ccv3", "chara"]);

/**
 * Removes all tEXt/zTXt/iTXt chunks whose keyword is in the given set. Needed
 * because avatar PNGs frequently arrive with embedded card data from their
 * original upload; leaving those stale chunks in place would cause readers
 * that pick the first matching chunk to return pre-edit data after export.
 */
function stripPngTextChunks(pngBuffer: Buffer, keywords: Set<string>): Buffer {
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return pngBuffer;
  }

  const parts: Buffer[] = [pngBuffer.subarray(0, 8)];
  let offset = 8;
  let stripped = false;

  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString("ascii", offset + 4, offset + 8);
    const chunkEnd = offset + 8 + length + 4;
    if (chunkEnd > pngBuffer.length) break;

    let skip = false;
    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
      const nullIdx = data.indexOf(0);
      if (nullIdx !== -1) {
        const key = data.toString("ascii", 0, nullIdx);
        if (keywords.has(key)) skip = true;
      }
    }

    if (!skip) parts.push(pngBuffer.subarray(offset, chunkEnd));
    else stripped = true;

    offset = chunkEnd;
    if (type === "IEND") break;
  }

  return stripped ? Buffer.concat(parts) : pngBuffer;
}

/**
 * Strips card-related tEXt/zTXt/iTXt chunks (ccv3, chara) from a PNG so that
 * stale embedded card data doesn't survive into a fresh export. Safe to call
 * on non-PNG buffers — returns the input unchanged.
 */
export function stripCardTextChunks(buffer: Buffer | Uint8Array): Buffer {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  return stripPngTextChunks(buf, CARD_TEXT_KEYWORDS);
}

/**
 * Embeds a tEXt chunk into a PNG buffer, inserted before the first IDAT chunk.
 * The text value is stored as-is (already base64-encoded by caller).
 */
export function embedPngTextChunk(pngBuffer: Buffer, keyword: string, textValue: string): Buffer {
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Not a valid PNG file");
  }

  // Build the tEXt chunk data: keyword + null byte + text
  const keywordBytes = Buffer.from(keyword, "ascii");
  const textBytes = Buffer.from(textValue, "latin1");
  const chunkData = Buffer.concat([keywordBytes, Buffer.from([0]), textBytes]);

  // Build chunk type + data for CRC calculation
  const chunkType = Buffer.from("tEXt", "ascii");
  const crcInput = Buffer.concat([chunkType, chunkData]);
  const crcValue = crc32(new Uint8Array(crcInput));

  // Full chunk: length(4 BE) + type(4) + data + CRC(4 BE)
  const chunk = Buffer.alloc(4 + 4 + chunkData.length + 4);
  chunk.writeUInt32BE(chunkData.length, 0);
  chunkType.copy(chunk, 4);
  chunkData.copy(chunk, 8);
  chunk.writeUInt32BE(crcValue, 8 + chunkData.length);

  // Find insertion point: just before the first IDAT chunk
  let offset = 8; // skip PNG signature
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString("ascii", offset + 4, offset + 8);

    if (type === "IDAT") {
      // Insert our tEXt chunk here
      const before = pngBuffer.subarray(0, offset);
      const after = pngBuffer.subarray(offset);
      return Buffer.concat([before, chunk, after]);
    }

    // Move to next chunk: length(4) + type(4) + data(length) + crc(4)
    offset += 4 + 4 + length + 4;
  }

  // No IDAT found (unusual) — insert before IEND as fallback
  // Find IEND
  offset = 8;
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString("ascii", offset + 4, offset + 8);

    if (type === "IEND") {
      const before = pngBuffer.subarray(0, offset);
      const after = pngBuffer.subarray(offset);
      return Buffer.concat([before, chunk, after]);
    }

    offset += 4 + 4 + length + 4;
  }

  throw new Error("Could not find a suitable insertion point in PNG");
}

// ── Image reading helpers ───────────────────────────────────────────────────

interface CharxImageSource {
  path: string;
  ext: string;
}

async function resolveCharxImage(userId: string, imageId: string): Promise<CharxImageSource | null> {
  const path = await getImageFilePath(userId, imageId);
  return path ? { path, ext: extname(path) || ".png" } : null;
}

function getExportAvatarImageIds(character: Character): string[] {
  const ids = [
    typeof character.extensions?.original_image_id === "string" ? character.extensions.original_image_id : null,
    character.image_id,
  ];
  return ids.filter((id, index): id is string => Boolean(id) && ids.indexOf(id) === index);
}

// ── CCSv3 JSON builder ──────────────────────────────────────────────────────

/** Extension keys that are Lumiverse-internal and should not leak into CCSv3 exports. */
const INTERNAL_EXTENSION_KEYS = new Set([
  "expressions",
  "expression_groups",
  "alternate_fields",
  "alternate_avatars",
  "avatar_bindings",
  "world_book_id",
  "world_book_ids",
  "avatar_crop_image_id",
  "original_image_id",
  "_lumiverse_source_filename",
  "risu_asset_map",
  "gallery_reference_sequence",
  "gallery_reference_names",
]);

export function buildCCSv3Json(userId: string, character: Character): Record<string, any> {
  // Build clean extensions (strip internal keys)
  const cleanExtensions: Record<string, any> = {};
  if (character.extensions) {
    for (const [key, value] of Object.entries(character.extensions)) {
      if (!INTERNAL_EXTENSION_KEYS.has(key)) {
        cleanExtensions[key] = value;
      }
    }
  }

  // Build the data payload
  const data: Record<string, any> = {
    name: character.name,
    description: character.description || "",
    personality: character.personality || "",
    scenario: character.scenario || "",
    first_mes: character.first_mes || "",
    mes_example: character.mes_example || "",
    creator: character.creator || "",
    creator_notes: character.creator_notes || "",
    system_prompt: character.system_prompt || "",
    post_history_instructions: character.post_history_instructions || "",
    tags: character.tags || [],
    alternate_greetings: character.alternate_greetings || [],
  };

  // Embed character_book from attached world books
  const attachedBookIds = getCharacterWorldBookIds(character.extensions);
  if (attachedBookIds.length > 0) {
    const characterBook = mergeWorldBooksForExport(userId, attachedBookIds);
    if (characterBook) {
      data.character_book = characterBook;
    }
  }

  // Also include any character_book already in extensions (from import)
  if (!data.character_book && character.extensions?.character_book) {
    data.character_book = character.extensions.character_book;
  }

  // Include character_version if present
  if (cleanExtensions.character_version !== undefined) {
    data.character_version = cleanExtensions.character_version;
    delete cleanExtensions.character_version;
  }

  if (Object.keys(cleanExtensions).length > 0) {
    data.extensions = cleanExtensions;
  }

  return {
    spec: "chara_card_v3",
    spec_version: "3.0",
    data,
  };
}

/**
 * Merge multiple world books into a single character_book object for CCSv3 export.
 * If only one book, returns it directly. If multiple, concatenates entries with
 * re-indexed IDs and [BookName] comment prefixes for traceability.
 */
function mergeWorldBooksForExport(userId: string, bookIds: string[]): Record<string, any> | null {
  if (bookIds.length === 1) {
    return exportWorldBook(userId, bookIds[0], "character_book");
  }

  const allEntries: Record<string, any>[] = [];
  const bookNames: string[] = [];

  for (const bookId of bookIds) {
    const exported = exportWorldBook(userId, bookId, "character_book");
    if (!exported?.entries) continue;
    const book = getWorldBook(userId, bookId);
    const bookName = book?.name || "Unknown Book";
    bookNames.push(bookName);

    for (const entry of exported.entries) {
      allEntries.push({
        ...entry,
        id: allEntries.length,
        comment: `[${bookName}] ${entry.comment || ""}`.trim(),
      });
    }
  }

  if (allEntries.length === 0) return null;

  return {
    name: bookNames.length > 1 ? `Merged Lorebook (${bookNames.length} books)` : bookNames[0] || "Lorebook",
    description: `Merged from: ${bookNames.join(", ")}`,
    entries: allEntries,
  };
}

// ── Export: JSON ─────────────────────────────────────────────────────────────

export function exportAsJson(userId: string, characterId: string): Record<string, any> | null {
  const character = getCharacter(userId, characterId);
  if (!character) return null;
  return buildCCSv3Json(userId, character);
}

// ── Export: PNG ──────────────────────────────────────────────────────────────

export async function exportAsPng(userId: string, characterId: string): Promise<Buffer | null> {
  const character = await getCharacterAsync(userId, characterId);
  if (!character) return null;

  // Get avatar image
  let avatarBuffer: Buffer | null = null;

  for (const imageId of getExportAvatarImageIds(character)) {
    const filepath = await getImageFilePath(userId, imageId);
    if (filepath) {
      avatarBuffer = Buffer.from(await Bun.file(filepath).arrayBuffer());
      break;
    }
  }

  if (!avatarBuffer) {
    // Create a minimal placeholder PNG (1x1 transparent) if no avatar
    avatarBuffer = await sharp({
      create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
  }

  // Ensure it's PNG format
  const metadata = await readImageMetadata(avatarBuffer);
  if (metadata.format !== "png") {
    avatarBuffer = await convertImageToPng(avatarBuffer);
  }

  // The on-disk avatar is often the original card upload, which still carries
  // its pre-edit `ccv3`/`chara` tEXt chunks. Those must be removed before we
  // append a fresh chunk — otherwise first-match readers return stale data.
  avatarBuffer = stripCardTextChunks(avatarBuffer);

  // Build CCSv3 JSON and base64-encode it
  const ccsv3 = buildCCSv3Json(userId, character);
  const jsonStr = JSON.stringify(ccsv3);
  const base64 = Buffer.from(jsonStr, "utf-8").toString("base64");

  // Embed as tEXt chunk with "ccv3" keyword
  return embedPngTextChunk(avatarBuffer, "ccv3", base64);
}

// ── Export: CHARX ───────────────────────────────────────────────────────────

export interface LumiverseModulesExport {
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
  regex_scripts?: import("./character-card.service").BundledRegexScript[];
}

export type CharxImageMode = "original" | "webp";

export interface CharxExportOptions {
  images?: CharxImageMode;
  /** Best-effort lifecycle updates for callers that can surface export progress. */
  onProgress?: (progress: CharxExportProgress) => void;
  signal?: AbortSignal;
}

function reportCharxProgress(options: CharxExportOptions, progress: CharxExportProgress): void {
  try {
    options.onProgress?.(progress);
  } catch {
    // Progress reporting must never make an otherwise valid export fail.
  }
}

interface CharxImageEntry {
  stem: string;
  image: CharxImageSource;
  cleanAvatar?: boolean;
  onWritten?: (path: string) => void;
}

type PreparedCharxImage = CharxImageSource & { bytes?: Buffer };

async function prepareCharxImage(
  image: CharxImageSource,
  mode: CharxImageMode,
  cleanAvatar: boolean,
  signal: AbortSignal,
): Promise<PreparedCharxImage> {
  const encodeWebp = mode === "webp" && /^\.a?png$/i.test(image.ext);
  if (!cleanAvatar && !encodeWebp) return image;

  const file = Bun.file(image.path);
  const signature = Buffer.from(await file.slice(0, PNG_SIGNATURE.length).arrayBuffer());
  signal.throwIfAborted();
  if (!signature.equals(PNG_SIGNATURE)) return image;

  const bytes = cleanAvatar ? stripCardTextChunks(Buffer.from(await file.arrayBuffer())) : undefined;
  signal.throwIfAborted();

  if (encodeWebp) {
    try {
      const animated = await readImageAnimationType(image.path) === "apng";
      signal.throwIfAborted();
      let webp: Buffer | undefined;
      if (animated) {
        const { width, height } = await readImageMetadata(image.path);
        signal.throwIfAborted();
        if (width && height) {
          webp = await transformAnimatedImage(image.path, { width, height, quality: CHARX_WEBP_QUALITY });
        }
      } else {
        webp = await convertImageToWebp(bytes ?? image.path, CHARX_WEBP_QUALITY);
      }
      signal.throwIfAborted();
      if (webp && webp.length < (bytes?.length ?? file.size)) {
        return { ...image, ext: ".webp", bytes: webp };
      }
    } catch {
      // Keep the source file if it cannot be transcoded, including oversized animations.
      signal.throwIfAborted();
    }
  }
  return { ...image, bytes };
}

async function appendCharxImage(archive: ZipArchive, image: PreparedCharxImage, name: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const source = image.bytes ?? createReadStream(image.path, { highWaterMark: CHARX_STREAM_BUFFER });
  await appendZipEntry(archive, source, { name, store: COMPRESSED_ASSET_EXTENSIONS.has(image.ext.toLowerCase()) }, signal);
}

async function writeCharxCard(
  archive: ZipArchive,
  card: Record<string, any>,
  avatar: CharxImageSource | undefined,
  mode: CharxImageMode,
  signal: AbortSignal,
): Promise<string | null> {
  const image = avatar && await prepareCharxImage(avatar, mode, true, signal);
  const name = image ? `assets/icon/image/main${image.ext}` : null;
  if (name && image) {
    card.data.assets = [{ type: "icon", name: "main", uri: `embeded://${name}`, ext: image.ext.slice(1).toLowerCase() }];
  }
  await appendZipEntry(archive, JSON.stringify(card, null, 2), { name: "card.json" }, signal);
  if (name && image) await appendCharxImage(archive, image, name, signal);
  return name;
}

function streamCharx(writeEntries: Parameters<typeof streamZip>[0], options: CharxExportOptions): ReadableStream<Uint8Array> {
  reportCharxProgress(options, { phase: "compressing" });
  return streamZip(writeEntries, {
    signal: options.signal,
    onComplete: bytes => reportCharxProgress(options, { phase: "complete", bytes }),
    onFailure: error => reportCharxProgress(options, { phase: "failed", error: error?.message || "CHARX download cancelled" }),
  });
}

/** Sanitize a string for use as a filename component inside the archive. */
function sanitizeArchiveName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_\-. ]/g, "_").trim() || "unnamed";
}

export async function exportAsCharx(
  userId: string,
  characterId: string,
  options: CharxExportOptions = {},
): Promise<{ name: string; stream: ReadableStream<Uint8Array> } | null> {
  options.signal?.throwIfAborted();
  const character = await getCharacterAsync(userId, characterId);
  if (!character) return null;

  // listGallery also ensures every image has a stable gallery:// reference.
  // Replace local database IDs in the CHARX card payload with those portable
  // references; JSON and PNG exports intentionally remain plain CCSv3 cards
  // because those formats cannot bundle the corresponding gallery assets.
  const galleryItems = listGallery(userId, characterId);
  const ccsv3 = buildCCSv3Json(userId, character);
  const exportedExtensions = ccsv3.data?.extensions;
  if (exportedExtensions && typeof exportedExtensions === "object" && !Array.isArray(exportedExtensions)) {
    const localToPortable = new Map(
      galleryItems.map((item) => [item.image_id, item.reference] as const),
    );
    exportedExtensions.greeting_backgrounds = remapGreetingBackgrounds(
      exportedExtensions.greeting_backgrounds,
      localToPortable,
    );
  }
  const images: CharxImageEntry[] = [];
  const assetTasks: Array<() => Promise<void>> = [];

  let primaryAvatar: CharxImageSource | undefined;
  assetTasks.push(async () => {
    for (const imageId of getExportAvatarImageIds(character)) {
      const img = await resolveCharxImage(userId, imageId);
      if (img) {
        primaryAvatar = img;
        break;
      }
    }
  });

  // Build lumiverse_modules.json
  const modules: LumiverseModulesExport = { version: 1 };

  // Expression images
  const exprConfig = getExpressionConfig(userId, characterId);
  const exprMappings: Record<string, string> = Object.create(null);
  if (exprConfig && Object.keys(exprConfig.mappings).length > 0) {
    for (const [label, imageId] of Object.entries(exprConfig.mappings)) {
      assetTasks.push(async () => {
        const img = await resolveCharxImage(userId, imageId);
        if (img) {
          const safeName = sanitizeArchiveName(label);
          images.push({
            stem: `assets/other/image/expr_${safeName}`,
            image: img,
            onWritten: path => { exprMappings[label] = path; },
          });
        }
      });
    }
  }

  // Multi-character expression groups
  const exprGroups = getExpressionGroups(userId, characterId);
  const groupMappings: Record<string, Record<string, string>> = Object.create(null);
  const expressionGroupMappings: Array<{ groupName: string; mappings: Record<string, string> }> = [];
  if (exprGroups && Object.keys(exprGroups).length > 0) {
    for (const [groupName, labels] of Object.entries(exprGroups)) {
      const safeName = sanitizeArchiveName(groupName);
      const labelMappings: Record<string, string> = Object.create(null);

      for (const [label, imageId] of Object.entries(labels)) {
        assetTasks.push(async () => {
          const img = await resolveCharxImage(userId, imageId);
          if (img) {
            const safeLabel = sanitizeArchiveName(label);
            images.push({
              stem: `assets/other/image/exprg_${safeName}--${safeLabel}`,
              image: img,
              onWritten: path => { labelMappings[label] = path; },
            });
            if (isNsfwExpressionLabel(label)) modules.has_nsfw_expressions = true;
          }
        });
      }

      expressionGroupMappings.push({ groupName, mappings: labelMappings });
    }
  }

  // Gallery images
  for (const item of galleryItems) {
    assetTasks.push(async () => {
      const img = await resolveCharxImage(userId, item.image_id);
      if (img) {
        const token = parseGalleryImageReference(item.reference);
        images.push({ stem: `assets/other/image/${galleryArchiveStem(token ?? item.id)}`, image: img });
      }
    });
  }

  // Alternate fields
  const altFields = character.extensions?.alternate_fields;
  if (altFields && typeof altFields === "object") {
    const hasAny = Object.values(altFields).some(
      (arr: any) => Array.isArray(arr) && arr.length > 0
    );
    if (hasAny) {
      modules.alternate_fields = altFields;
    }
  }

  const avatarBindings = character.extensions?.avatar_bindings;
  if (avatarBindings && typeof avatarBindings === "object" && !Array.isArray(avatarBindings)) {
    modules.avatar_bindings = avatarBindings;
  }

  // Alternate avatars
  const altAvatarsByPosition = new Map<number, { id: string; label: string; path: string }>();
  const altAvatarEntries = character.extensions?.alternate_avatars;
  if (Array.isArray(altAvatarEntries)) {
    for (const [position, entry] of altAvatarEntries.entries()) {
      if (!entry.image_id || !entry.label) continue;
      const stableId = stableCharxAlternateAvatarId(entry.id, position);
      assetTasks.push(async () => {
        const img = await resolveCharxImage(userId, entry.image_id);
        if (img) {
          images.push({
            stem: `assets/icon/image/${stableId}`,
            image: img,
            cleanAvatar: true,
            onWritten: path => { altAvatarsByPosition.set(position, { id: stableId, label: entry.label, path }); },
          });
        }
      });
    }
  }
  // Landing perspective layers (ordered back → front)
  const landingLayers = normalizeLandingPerspectiveLayers(character.extensions?.[LANDING_PERSPECTIVE_LAYERS_KEY]);
  const exportedLandingLayersByPosition = new Map<number, { id: string; label?: string; path: string; intensity: number }>();
  for (const [position, layer] of landingLayers.entries()) {
    assetTasks.push(async () => {
      const img = await resolveCharxImage(userId, layer.image_id);
      if (!img) return;
      const safeName = sanitizeArchiveName(layer.label || layer.id || "layer");
      images.push({
        stem: `assets/other/image/landing_layer_${safeName}_${layer.id}`,
        image: img,
        onWritten: path => {
          exportedLandingLayersByPosition.set(position, {
            id: layer.id,
            ...(layer.label ? { label: layer.label } : {}),
            path,
            intensity: layer.intensity,
          });
        },
      });
    });
  }
  // World books (individual Lumiverse-format exports for lossless round-trips)
  const charWorldBookIds = getCharacterWorldBookIds(character.extensions);
  if (charWorldBookIds.length > 0) {
    const worldBooksExport: Record<string, any>[] = [];
    for (const wbId of charWorldBookIds) {
      const exported = exportWorldBook(userId, wbId, "lumiverse");
      if (exported) worldBooksExport.push(exported);
    }
    if (worldBooksExport.length > 0) {
      modules.world_books = worldBooksExport;
    }
  }

  // Character-bound regex scripts
  const boundScripts = getCharacterBoundScripts(userId, characterId);
  if (boundScripts.length > 0) {
    modules.regex_scripts = boundScripts.map((s) => ({
      name: s.name,
      find_regex: s.find_regex,
      replace_string: s.replace_string,
      actions: s.actions,
      flags: s.flags,
      placement: s.placement,
      scope: s.scope,
      scope_id: null, // Will be rebound to new character on import
      target: s.target,
      min_depth: s.min_depth,
      max_depth: s.max_depth,
      trim_strings: s.trim_strings,
      run_on_edit: s.run_on_edit,
      substitute_macros: s.substitute_macros,
      disabled: s.disabled,
      sort_order: s.sort_order,
      description: s.description,
      metadata: { ...s.metadata, source: "charx_bundle" },
    }));
  }

  let completedAssets = 0;
  reportCharxProgress(options, {
    phase: "collecting_assets",
    completed: completedAssets,
    total: assetTasks.length,
  });
  await mapWithConcurrency(assetTasks, CHARX_ASSET_LOOKUP_CONCURRENCY, async (task) => {
    options.signal?.throwIfAborted();
    await task();
    completedAssets++;
    reportCharxProgress(options, {
      phase: "collecting_assets",
      completed: completedAssets,
      total: assetTasks.length,
    });
  });

  options.signal?.throwIfAborted();
  const mode = options.images ?? "original";
  const stream = streamCharx(async (archive, signal) => {
    const mainPath = await writeCharxCard(archive, ccsv3, primaryAvatar, mode, signal);
    const usedNames = new Set(mainPath ? [mainPath] : []);
    const nextSuffix = new Map<string, number>();

    // Queue one image at a time so a slow download cannot accumulate encoded
    // sprites in memory. Record the actual path after choosing its format.
    for (const entry of images) {
      signal.throwIfAborted();
      const image = await prepareCharxImage(entry.image, mode, entry.cleanAvatar ?? false, signal);
      const base = `${entry.stem}${image.ext}`;
      let name = base;
      let index = nextSuffix.get(base) ?? 2;
      while (usedNames.has(name)) name = `${entry.stem}_${index++}${image.ext}`;
      nextSuffix.set(base, index);
      usedNames.add(name);
      await appendCharxImage(archive, image, name, signal);
      entry.onWritten?.(name);
    }

    if (exprConfig && Object.keys(exprMappings).length > 0) {
      modules.expressions = {
        enabled: exprConfig.enabled,
        defaultExpression: exprConfig.defaultExpression,
        mappings: exprMappings,
      };
      if (Object.keys(exprMappings).some(isNsfwExpressionLabel)) {
        modules.has_nsfw_expressions = true;
      }
    }
    for (const { groupName, mappings } of expressionGroupMappings) {
      if (Object.keys(mappings).length > 0) groupMappings[groupName] = mappings;
    }
    if (Object.keys(groupMappings).length > 0) {
      modules.expression_groups = { groups: groupMappings };
    }
    const altAvatars = [...altAvatarsByPosition.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, avatar]) => avatar);
    if (altAvatars.length > 0) {
      modules.alternate_avatars = altAvatars;
    }
    const exportedLandingLayers = [...exportedLandingLayersByPosition.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, layer]) => layer);
    if (exportedLandingLayers.length > 0) {
      modules.landing_perspective_layers = exportedLandingLayers;
    }

    if (Object.keys(modules).some(key => key !== "version")) {
      await appendZipEntry(archive, JSON.stringify(modules, null, 2), { name: "lumiverse_modules.json" }, signal);
    }
  }, options);
  return { name: sanitizeFilename(character.name), stream };
}

// ── Filename sanitizer for Content-Disposition ──────────────────────────────

export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9_\-. ]/g, "_").trim() || "character";
}
