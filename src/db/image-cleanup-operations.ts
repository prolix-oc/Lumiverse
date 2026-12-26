import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, readdirSync, unlinkSync } from "node:fs";
import { lstat, readdir, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { THUMBNAIL_VERSION } from "../shared/image-animation";
import { extractImageIds, isIndexableImageId } from "./image-reference-index";

export const WALLPAPER_LIBRARY_OWNER = "lumiverse.wallpaper";
export const DEFAULT_MIN_AGE_MINUTES = 10;
export const MAX_MIN_AGE_MINUTES = 7 * 24 * 60; // 7 days

const MESSAGES_PAGE_SIZE = 2000;
const DELETE_CHUNK_SIZE = 400;
const TRANSIENT_UNLINK_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const UNLINK_RETRY_DELAYS_MS = [50, 100, 200, 400] as const;
const LEGACY_OR_VERSIONED_THUMB_RE = /^(.+)_thumb_(?:sm|lg)(?:_v(\d+))?\.(?:webp|avif)$/i;
const DEFAULT_SAMPLE_LIMIT = 50;

export interface ImageCleanupDbRow {
  id: string;
  user_id: string | null;
  filename: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  owner_extension_identifier: string | null;
  owner_character_id: string | null;
  owner_chat_id: string | null;
  created_at: number;
}

export interface ImageCleanupDbScanOptions {
  nowMs?: number;
  minAgeMinutes?: number;
  includeExtensionOwned?: boolean;
  extensionOwners?: string[];
  includeDbRows?: boolean;
  userId?: string | null;
}

export interface ImageCleanupDbScanResult {
  allRows: ImageCleanupDbRow[];
  retainedRowIds: string[];
  orphanRowIds: string[];
  /** Unreferenced non-wallpaper extension-owned rows skipped because neither
   * `includeExtensionOwned` nor their owner in `extensionOwners` was selected. */
  protectedExtensionOrphanRowIds: string[];
  referencedDbImages: number;
  protectedWallpapers: number;
  skippedRecentDbImages: number;
}

export interface ImageCleanupOptions {
  dataDir?: string;
  minAgeMinutes?: number;
  includeExtensionOwned?: boolean;
  extensionOwners?: string[];
  includeUntrackedFiles?: boolean;
  includeStaleThumbnails?: boolean;
  includeDbRows?: boolean;
  userId?: string | null;
}

export interface NormalizedImageCleanupOptions {
  dataDir: string;
  minAgeMinutes: number;
  includeExtensionOwned: boolean;
  extensionOwners: string[];
  includeUntrackedFiles: boolean;
  includeStaleThumbnails: boolean;
  includeDbRows: boolean;
  userId: string | null;
}

export interface DiskFileEntry {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

export interface OrphanDbImage {
  row: ImageCleanupDbRow;
  files: DiskFileEntry[];
  totalBytes: number;
}

export interface ExtensionOrphanSummary {
  owner: string;
  count: number;
  files: number;
  bytes: number;
}

export interface ImageCleanupScanResult {
  dataDir: string;
  dbPath: string;
  imagesDir: string;
  scannedAtMs: number;
  minAgeMinutes: number;
  totalDbImages: number;
  referencedDbImages: number;
  protectedWallpapers: number;
  /** Unreferenced extension-owned images NOT selected for deletion in this scan. */
  protectedExtensionOwned: ExtensionOrphanSummary[];
  /** Every unreferenced non-wallpaper extension owner (whether selected or not). */
  extensionOwnedBreakdown: ExtensionOrphanSummary[];
  skippedRecentDbImages: number;
  skippedRecentDiskFiles: number;
  skippedSpecialEntries: number;
  orphanDbImages: OrphanDbImage[];
  untrackedFiles: DiskFileEntry[];
  staleThumbnails: DiskFileEntry[];
  totals: {
    orphanDbRows: number;
    orphanDbFiles: number;
    orphanDbBytes: number;
    untrackedFiles: number;
    untrackedBytes: number;
    staleThumbnails: number;
    staleThumbnailBytes: number;
    reclaimableFiles: number;
    reclaimableBytes: number;
  };
}

export interface ImageCleanupApplyResult {
  deletedDbRows: number;
  deletedFiles: number;
  reclaimedBytes: number;
  failedRows: Array<{ id: string; error: string }>;
  failedFiles: Array<{ name: string; path: string; error: string }>;
}

export interface OperatorImageCleanupScanPayload {
  scannedAtMs: number;
  minAgeMinutes: number;
  totalDbImages: number;
  referencedDbImages: number;
  protectedWallpapers: number;
  skippedRecentDbImages: number;
  skippedRecentDiskFiles: number;
  skippedSpecialEntries: number;
  protectedExtensionOwned: ExtensionOrphanSummary[];
  extensionOwnedBreakdown: ExtensionOrphanSummary[];
  totals: ImageCleanupScanResult["totals"];
  samples: {
    orphanDbImages: Array<{
      id: string;
      filename: string;
      originalFilename: string;
      mimeType: string;
      ownerExtensionIdentifier: string | null;
      fileCount: number;
      totalBytes: number;
      createdAt: number;
    }>;
    untrackedFiles: Array<{ name: string; size: number }>;
    staleThumbnails: Array<{ name: string; size: number }>;
  };
}

export interface OperatorImageCleanupApplyPayload {
  applied: {
    deletedDbRows: number;
    deletedFiles: number;
    reclaimedBytes: number;
    failedRows: Array<{ id: string; error: string }>;
    failedFiles: Array<{ name: string; error: string }>;
  };
  scan: OperatorImageCleanupScanPayload;
}

interface ReferenceScanSpec {
  table: string;
  columns: readonly string[];
  required: boolean;
  paged?: boolean;
  exactIdColumn?: string;
}

const REFERENCE_SCAN_SPECS: readonly ReferenceScanSpec[] = [
  {
    table: "characters",
    columns: [
      "image_id",
      "extensions",
      "description",
      "personality",
      "scenario",
      "first_mes",
      "mes_example",
      "creator_notes",
      "system_prompt",
      "post_history_instructions",
      "alternate_greetings",
    ],
    exactIdColumn: "image_id",
    required: true,
  },
  {
    table: "character_gallery",
    columns: ["image_id"],
    exactIdColumn: "image_id",
    required: true,
  },
  {
    table: "personas",
    columns: ["image_id", "metadata", "description"],
    exactIdColumn: "image_id",
    required: true,
  },
  {
    table: "chats",
    columns: ["metadata"],
    required: true,
  },
  {
    table: "messages",
    columns: ["extra", "swipes", "content"],
    required: true,
    paged: true,
  },
  {
    table: "settings",
    columns: ["value"],
    required: true,
  },
  {
    table: "presets",
    columns: ["metadata", "parameters", "prompt_order"],
    required: false,
  },
  {
    table: "theme_assets",
    columns: ["image_id"],
    exactIdColumn: "image_id",
    required: false,
  },
  {
    table: "packs",
    columns: ["cover_url", "extras"],
    required: false,
  },
  {
    table: "lumia_items",
    columns: ["avatar_url", "definition", "personality", "behavior"],
    required: false,
  },
  {
    table: "loom_items",
    columns: ["content"],
    required: false,
  },
  {
    table: "world_books",
    columns: ["description", "metadata"],
    required: false,
  },
  {
    table: "world_book_entries",
    columns: ["content", "comment"],
    required: false,
    paged: true,
  },
  {
    table: "regex_scripts",
    columns: ["replace_string"],
    required: false,
  },
  {
    table: "global_addons",
    columns: ["content", "metadata"],
    required: false,
  },
  {
    table: "multiplayer_participants",
    columns: ["persona_snapshot"],
    required: false,
  },
  {
    table: "weaver_sessions",
    columns: ["seed_text", "seed_provenance"],
    required: false,
  },
  {
    table: "weaver_fields",
    columns: ["content", "provenance"],
    required: false,
  },
  {
    table: "user",
    columns: ["image"],
    required: false,
  },
];

export function normalizeImageCleanupOptions(
  input: ImageCleanupOptions = {},
  defaultDataDir = "data",
): NormalizedImageCleanupOptions {
  const rawAge = input.minAgeMinutes;
  let minAgeMinutes = DEFAULT_MIN_AGE_MINUTES;
  if (typeof rawAge === "number" && Number.isFinite(rawAge)) {
    minAgeMinutes = Math.max(0, Math.min(MAX_MIN_AGE_MINUTES, Math.floor(rawAge)));
  }

  const extensionOwners = Array.isArray(input.extensionOwners)
    ? [
        ...new Set(
          input.extensionOwners
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter((item) => item.length > 0 && item !== WALLPAPER_LIBRARY_OWNER),
        ),
      ]
    : [];

  return {
    dataDir: resolve(input.dataDir ?? defaultDataDir),
    minAgeMinutes,
    includeExtensionOwned: input.includeExtensionOwned === true,
    extensionOwners,
    includeUntrackedFiles: input.includeUntrackedFiles !== false,
    includeStaleThumbnails: input.includeStaleThumbnails !== false,
    includeDbRows: input.includeDbRows !== false,
    userId: typeof input.userId === "string" && input.userId.trim() ? input.userId.trim() : null,
  };
}

function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function existingTableColumns(db: Database, table: string): Set<string> | null {
  const exists = db
    .query("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { found?: number } | null;
  if (!exists?.found) return null;
  const rows = db.query(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function loadAllImageRows(db: Database): ImageCleanupDbRow[] {
  const cols = existingTableColumns(db, "images");
  if (!cols) {
    throw new Error('Required table "images" is missing from the database.');
  }

  const select = [
    "id",
    cols.has("user_id") ? "user_id" : "NULL AS user_id",
    "filename",
    cols.has("original_filename") ? "original_filename" : "'' AS original_filename",
    cols.has("mime_type") ? "mime_type" : "'' AS mime_type",
    cols.has("byte_size") ? "COALESCE(byte_size, 0) AS byte_size" : "0 AS byte_size",
    cols.has("owner_extension_identifier") ? "owner_extension_identifier" : "NULL AS owner_extension_identifier",
    cols.has("owner_character_id") ? "owner_character_id" : "NULL AS owner_character_id",
    cols.has("owner_chat_id") ? "owner_chat_id" : "NULL AS owner_chat_id",
    cols.has("created_at") ? "COALESCE(created_at, 0) AS created_at" : "0 AS created_at",
  ].join(", ");

  return db.query(`SELECT ${select} FROM images ORDER BY created_at ASC`).all() as ImageCleanupDbRow[];
}

export function findReferencedImageIdsAcrossDatabase(
  db: Database,
  candidates: ReadonlySet<string>,
): Set<string> {
  if (candidates.size === 0) return new Set();

  const uuidByLower = new Map<string, string[]>();
  const legacyIds: string[] = [];

  for (const id of candidates) {
    if (isIndexableImageId(id)) {
      const lower = id.toLowerCase();
      const list = uuidByLower.get(lower);
      if (list) list.push(id);
      else uuidByLower.set(lower, [id]);
    } else {
      legacyIds.push(id);
    }
  }

  const referenced = new Set<string>();
  const done = () => referenced.size >= candidates.size;

  const markExact = (value: unknown): void => {
    if (typeof value !== "string" || value.length === 0) return;
    if (candidates.has(value)) referenced.add(value);
    const matches = uuidByLower.get(value.toLowerCase());
    if (matches) {
      for (const original of matches) referenced.add(original);
    }
  };

  const scanText = (value: unknown): void => {
    if (typeof value !== "string" || value.length === 0) return;
    if (uuidByLower.size > 0 && value.length >= 36) {
      for (const extracted of extractImageIds([value])) {
        const matches = uuidByLower.get(extracted);
        if (matches) {
          for (const original of matches) referenced.add(original);
        }
      }
    }
    if (legacyIds.length > 0) {
      for (const legacyId of legacyIds) {
        if (!referenced.has(legacyId) && value.includes(legacyId)) {
          referenced.add(legacyId);
        }
      }
    }
  };

  for (const spec of REFERENCE_SCAN_SPECS) {
    if (done()) break;
    const cols = existingTableColumns(db, spec.table);
    if (!cols) {
      if (spec.required) {
        throw new Error(`Required table "${spec.table}" is missing; refusing to classify orphans.`);
      }
      continue;
    }

    const availableCols = spec.columns.filter((col) => cols.has(col));
    if (availableCols.length === 0) {
      if (spec.required) {
        throw new Error(`Required table "${spec.table}" is missing expected reference columns.`);
      }
      continue;
    }

    const colSql = availableCols.map(quoteIdent).join(", ");
    const tableSql = quoteIdent(spec.table);

    if (spec.paged) {
      let lastRowId = -1;
      while (!done()) {
        const rows = db
          .query(`SELECT rowid AS __rid, ${colSql} FROM ${tableSql} WHERE rowid > ? ORDER BY rowid LIMIT ${MESSAGES_PAGE_SIZE}`)
          .all(lastRowId) as Array<Record<string, unknown>>;
        if (rows.length === 0) break;
        for (const row of rows) {
          for (const col of availableCols) {
            if (col === spec.exactIdColumn) markExact(row[col]);
            else scanText(row[col]);
          }
          if (done()) break;
        }
        lastRowId = Number(rows[rows.length - 1]!.__rid);
        if (rows.length < MESSAGES_PAGE_SIZE) break;
      }
    } else {
      const rows = db
        .query(`SELECT ${colSql} FROM ${tableSql}`)
        .all() as Array<Record<string, unknown>>;
      for (const row of rows) {
        for (const col of availableCols) {
          if (col === spec.exactIdColumn) markExact(row[col]);
          else scanText(row[col]);
        }
        if (done()) break;
      }
    }
  }

  return referenced;
}

export function scanImageCleanupDb(
  db: Database,
  options: ImageCleanupDbScanOptions = {},
): ImageCleanupDbScanResult {
  const nowMs = options.nowMs ?? Date.now();
  const minAgeMinutes = Math.max(0, options.minAgeMinutes ?? DEFAULT_MIN_AGE_MINUTES);
  const cutoffSec = Math.floor((nowMs - minAgeMinutes * 60 * 1000) / 1000);
  const includeExtensionOwned = options.includeExtensionOwned === true;
  const includeDbRows = options.includeDbRows !== false;
  const userId = options.userId || null;
  const selectedExtensions = new Set(
    (options.extensionOwners ?? [])
      .map((owner) => (typeof owner === "string" ? owner.trim() : ""))
      .filter((owner) => owner.length > 0 && owner !== WALLPAPER_LIBRARY_OWNER),
  );

  const allRows = loadAllImageRows(db);
  let protectedWallpapers = 0;
  let skippedRecentDbImages = 0;
  const retainedRowIds = new Set<string>();
  const rowsToCheck: ImageCleanupDbRow[] = [];

  for (const row of allRows) {
    if (userId && row.user_id !== userId) {
      retainedRowIds.add(row.id);
      continue;
    }

    const ownerExt = typeof row.owner_extension_identifier === "string"
      ? row.owner_extension_identifier.trim()
      : "";

    if (ownerExt === WALLPAPER_LIBRARY_OWNER) {
      protectedWallpapers++;
      retainedRowIds.add(row.id);
      continue;
    }

    if (minAgeMinutes > 0 && row.created_at > cutoffSec) {
      skippedRecentDbImages++;
      retainedRowIds.add(row.id);
      continue;
    }

    rowsToCheck.push(row);
  }

  const candidateIds = new Set(rowsToCheck.map((row) => row.id));
  const referencedIds = findReferencedImageIdsAcrossDatabase(db, candidateIds);

  const orphanRowIds: string[] = [];
  const protectedExtensionOrphanRowIds: string[] = [];

  for (const row of rowsToCheck) {
    if (referencedIds.has(row.id)) {
      retainedRowIds.add(row.id);
      continue;
    }

    const ownerExt = typeof row.owner_extension_identifier === "string"
      ? row.owner_extension_identifier.trim()
      : "";

    if (ownerExt) {
      const explicitlySelected = selectedExtensions.has(ownerExt);
      if (explicitlySelected || (includeExtensionOwned && includeDbRows)) {
        orphanRowIds.push(row.id);
      } else {
        protectedExtensionOrphanRowIds.push(row.id);
        retainedRowIds.add(row.id);
      }
      continue;
    }

    if (includeDbRows) {
      orphanRowIds.push(row.id);
    } else {
      retainedRowIds.add(row.id);
    }
  }

  return {
    allRows,
    retainedRowIds: [...retainedRowIds],
    orphanRowIds,
    protectedExtensionOrphanRowIds,
    referencedDbImages: referencedIds.size,
    protectedWallpapers,
    skippedRecentDbImages,
  };
}

export function deleteOrphanImageRowsWithDb(
  db: Database,
  ids: readonly string[],
): { deletedRows: number; deleted: Array<{ id: string; user_id: string | null }> } {
  const uniqueIds = [...new Set(ids)].filter((id) => typeof id === "string" && id.length > 0);
  const deleted: Array<{ id: string; user_id: string | null }> = [];

  for (let i = 0; i < uniqueIds.length; i += DELETE_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + DELETE_CHUNK_SIZE);
    const marks = chunk.map(() => "?").join(",");
    const rows = db.transaction(() => {
      return db
        .query(`DELETE FROM images WHERE id IN (${marks}) RETURNING id, user_id`)
        .all(...chunk) as Array<{ id: string; user_id: string | null }>;
    }).immediate();
    deleted.push(...rows);
  }

  return { deletedRows: deleted.length, deleted };
}

function activeFileNamesForRow(row: ImageCleanupDbRow): string[] {
  const names: string[] = [];
  const primary = basename(row.filename || "");
  if (primary) names.push(primary);
  names.push(`${row.id}_h264.mp4`, `${row.id}_hevc.mp4`);
  for (const tier of ["sm", "lg"] as const) {
    for (const codec of ["webp", "avif"] as const) {
      names.push(`${row.id}_thumb_${tier}_v${THUMBNAIL_VERSION}.${codec}`);
    }
  }
  return names;
}

function classifyThumbFile(filename: string): { imageId: string; isStale: boolean } | null {
  const match = LEGACY_OR_VERSIONED_THUMB_RE.exec(filename);
  if (!match) return null;
  const imageId = match[1]!;
  const version = match[2] ? Number(match[2]) : 1;
  return {
    imageId,
    isStale: !Number.isFinite(version) || version < THUMBNAIL_VERSION,
  };
}

export function listRegularImageFilesSync(imagesDir: string): {
  files: Map<string, DiskFileEntry>;
  skippedSpecialEntries: number;
} {
  const files = new Map<string, DiskFileEntry>();
  let skippedSpecialEntries = 0;

  if (!existsSync(imagesDir)) {
    return { files, skippedSpecialEntries };
  }

  for (const name of readdirSync(imagesDir)) {
    if (name.startsWith(".")) {
      skippedSpecialEntries++;
      continue;
    }
    const fullPath = join(imagesDir, name);
    try {
      const stat = lstatSync(fullPath);
      if (!stat.isFile()) {
        skippedSpecialEntries++;
        continue;
      }
      files.set(name, {
        name,
        path: fullPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      skippedSpecialEntries++;
    }
  }

  return { files, skippedSpecialEntries };
}

export async function listRegularImageFilesAsync(imagesDir: string): Promise<{
  files: Map<string, DiskFileEntry>;
  skippedSpecialEntries: number;
}> {
  const files = new Map<string, DiskFileEntry>();
  let skippedSpecialEntries = 0;

  let entries: string[];
  try {
    entries = await readdir(imagesDir);
  } catch (err: any) {
    if (err?.code === "ENOENT") return { files, skippedSpecialEntries };
    throw err;
  }

  for (const name of entries) {
    if (name.startsWith(".")) {
      skippedSpecialEntries++;
      continue;
    }
    const fullPath = join(imagesDir, name);
    try {
      const stat = await lstat(fullPath);
      if (!stat.isFile()) {
        skippedSpecialEntries++;
        continue;
      }
      files.set(name, {
        name,
        path: fullPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      skippedSpecialEntries++;
    }
  }

  return { files, skippedSpecialEntries };
}

export function buildImageCleanupScanResult(
  dbScan: ImageCleanupDbScanResult,
  diskFiles: Map<string, DiskFileEntry>,
  skippedSpecialEntries: number,
  options: NormalizedImageCleanupOptions,
  nowMs: number,
): ImageCleanupScanResult {
  const dbPath = join(options.dataDir, "lumiverse.db");
  const imagesDir = join(options.dataDir, "images");
  const cutoffMs = nowMs - options.minAgeMinutes * 60 * 1000;

  const rowsById = new Map<string, ImageCleanupDbRow>();
  const allDiskFilesByImageId = new Map<string, DiskFileEntry[]>();

  for (const row of dbScan.allRows) {
    rowsById.set(row.id, row);
    const owned: DiskFileEntry[] = [];
    const primary = basename(row.filename || "");
    if (primary && diskFiles.has(primary)) owned.push(diskFiles.get(primary)!);
    for (const variant of [`${row.id}_h264.mp4`, `${row.id}_hevc.mp4`]) {
      if (diskFiles.has(variant)) owned.push(diskFiles.get(variant)!);
    }
    allDiskFilesByImageId.set(row.id, owned);
  }

  for (const entry of diskFiles.values()) {
    const thumb = classifyThumbFile(entry.name);
    if (thumb && rowsById.has(thumb.imageId)) {
      allDiskFilesByImageId.get(thumb.imageId)!.push(entry);
    }
  }

  const dedupeRowFiles = (id: string, excludeNames?: ReadonlySet<string>): DiskFileEntry[] => {
    const unique: DiskFileEntry[] = [];
    const seen = new Set<string>();
    for (const entry of allDiskFilesByImageId.get(id) ?? []) {
      if (seen.has(entry.name)) continue;
      if (excludeNames?.has(entry.name)) continue;
      seen.add(entry.name);
      unique.push(entry);
    }
    return unique;
  };

  const retainedRowIds = new Set(dbScan.retainedRowIds);
  const protectedFileNames = new Set<string>();
  for (const id of retainedRowIds) {
    const row = rowsById.get(id);
    if (!row) continue;
    for (const name of activeFileNamesForRow(row)) {
      protectedFileNames.add(name);
    }
  }

  const orphanDbImages: OrphanDbImage[] = [];
  const claimedByOrphanRows = new Set<string>();
  const extensionBreakdownMap = new Map<string, { count: number; files: number; bytes: number }>();
  const protectedExtMap = new Map<string, { count: number; files: number; bytes: number }>();

  const recordExtensionBucket = (
    map: Map<string, { count: number; files: number; bytes: number }>,
    owner: string,
    files: readonly DiskFileEntry[],
  ) => {
    const bytes = files.reduce((sum, f) => sum + f.size, 0);
    const existing = map.get(owner) ?? { count: 0, files: 0, bytes: 0 };
    existing.count++;
    existing.files += files.length;
    existing.bytes += bytes;
    map.set(owner, existing);
  };

  for (const id of dbScan.orphanRowIds) {
    const row = rowsById.get(id);
    if (!row) continue;
    const files = dedupeRowFiles(id, protectedFileNames);
    for (const f of files) claimedByOrphanRows.add(f.name);
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    orphanDbImages.push({ row, files, totalBytes });

    const ownerExt = typeof row.owner_extension_identifier === "string"
      ? row.owner_extension_identifier.trim()
      : "";
    if (ownerExt) {
      recordExtensionBucket(extensionBreakdownMap, ownerExt, files);
    }
  }

  for (const id of dbScan.protectedExtensionOrphanRowIds) {
    const row = rowsById.get(id);
    if (!row) continue;
    const ownerExt = typeof row.owner_extension_identifier === "string"
      ? row.owner_extension_identifier.trim()
      : "";
    if (!ownerExt) continue;
    const files = dedupeRowFiles(id);
    recordExtensionBucket(protectedExtMap, ownerExt, files);
    recordExtensionBucket(extensionBreakdownMap, ownerExt, files);
  }

  const staleThumbnails: DiskFileEntry[] = [];
  const untrackedFiles: DiskFileEntry[] = [];
  let skippedRecentDiskFiles = 0;

  for (const entry of diskFiles.values()) {
    if (protectedFileNames.has(entry.name) || claimedByOrphanRows.has(entry.name)) {
      continue;
    }

    const thumb = classifyThumbFile(entry.name);
    if (thumb && retainedRowIds.has(thumb.imageId)) {
      if (thumb.isStale && options.includeStaleThumbnails) {
        if (options.minAgeMinutes > 0 && entry.mtimeMs > cutoffMs) {
          skippedRecentDiskFiles++;
          continue;
        }
        staleThumbnails.push(entry);
      }
      continue;
    }

    if (!options.includeUntrackedFiles || options.userId) {
      continue;
    }

    if (options.minAgeMinutes > 0 && entry.mtimeMs > cutoffMs) {
      skippedRecentDiskFiles++;
      continue;
    }

    untrackedFiles.push(entry);
  }

  const sortSummary = (map: Map<string, { count: number; files: number; bytes: number }>): ExtensionOrphanSummary[] =>
    [...map.entries()]
      .map(([owner, stats]) => ({ owner, count: stats.count, files: stats.files, bytes: stats.bytes }))
      .sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.owner.localeCompare(b.owner));

  const protectedExtensionOwned = sortSummary(protectedExtMap);
  const extensionOwnedBreakdown = sortSummary(extensionBreakdownMap);

  const orphanDbFiles = orphanDbImages.reduce((sum, item) => sum + item.files.length, 0);
  const orphanDbBytes = orphanDbImages.reduce((sum, item) => sum + item.totalBytes, 0);
  const untrackedBytes = untrackedFiles.reduce((sum, entry) => sum + entry.size, 0);
  const staleThumbnailBytes = staleThumbnails.reduce((sum, entry) => sum + entry.size, 0);

  return {
    dataDir: options.dataDir,
    dbPath,
    imagesDir,
    scannedAtMs: nowMs,
    minAgeMinutes: options.minAgeMinutes,
    totalDbImages: dbScan.allRows.length,
    referencedDbImages: dbScan.referencedDbImages,
    protectedWallpapers: dbScan.protectedWallpapers,
    protectedExtensionOwned,
    extensionOwnedBreakdown,
    skippedRecentDbImages: dbScan.skippedRecentDbImages,
    skippedRecentDiskFiles,
    skippedSpecialEntries,
    orphanDbImages,
    untrackedFiles,
    staleThumbnails,
    totals: {
      orphanDbRows: orphanDbImages.length,
      orphanDbFiles,
      orphanDbBytes,
      untrackedFiles: untrackedFiles.length,
      untrackedBytes,
      staleThumbnails: staleThumbnails.length,
      staleThumbnailBytes,
      reclaimableFiles: orphanDbFiles + untrackedFiles.length + staleThumbnails.length,
      reclaimableBytes: orphanDbBytes + untrackedBytes + staleThumbnailBytes,
    },
  };
}

function pathIsGoneSync(filepath: string): boolean {
  try {
    lstatSync(filepath);
    return false;
  } catch (err: any) {
    return err?.code === "ENOENT" || err?.code === "ENOTDIR";
  }
}

async function pathIsGoneAsync(filepath: string): Promise<boolean> {
  try {
    await lstat(filepath);
    return false;
  } catch (err: any) {
    return err?.code === "ENOENT" || err?.code === "ENOTDIR";
  }
}

export function unlinkWithRetrySync(filepath: string): boolean {
  if (pathIsGoneSync(filepath)) return false;

  for (let attempt = 0; ; attempt++) {
    try {
      unlinkSync(filepath);
      return true;
    } catch (err: any) {
      if (err?.code === "ENOENT" || pathIsGoneSync(filepath)) return false;
      if (TRANSIENT_UNLINK_CODES.has(err?.code) && attempt < UNLINK_RETRY_DELAYS_MS.length) {
        Bun.sleepSync(UNLINK_RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      throw err;
    }
  }
}

export async function unlinkWithRetryAsync(filepath: string): Promise<boolean> {
  if (await pathIsGoneAsync(filepath)) return false;

  for (let attempt = 0; ; attempt++) {
    try {
      await unlink(filepath);
      return true;
    } catch (err: any) {
      if (err?.code === "ENOENT" || (await pathIsGoneAsync(filepath))) return false;
      if (TRANSIENT_UNLINK_CODES.has(err?.code) && attempt < UNLINK_RETRY_DELAYS_MS.length) {
        await Bun.sleep(UNLINK_RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      throw err;
    }
  }
}

export function scanOrphanImagesWithDb(
  db: Database,
  input: ImageCleanupOptions = {},
  nowMs: number = Date.now(),
): ImageCleanupScanResult {
  const options = normalizeImageCleanupOptions(input);
  const dbScan = scanImageCleanupDb(db, {
    nowMs,
    minAgeMinutes: options.minAgeMinutes,
    includeExtensionOwned: options.includeExtensionOwned,
    extensionOwners: options.extensionOwners,
    includeDbRows: options.includeDbRows,
    userId: options.userId,
  });
  const { files: diskFiles, skippedSpecialEntries } = listRegularImageFilesSync(
    join(options.dataDir, "images"),
  );
  return buildImageCleanupScanResult(dbScan, diskFiles, skippedSpecialEntries, options, nowMs);
}

export function applyOrphanImageCleanupWithDb(
  db: Database,
  scan: ImageCleanupScanResult,
): ImageCleanupApplyResult {
  let deletedFiles = 0;
  let reclaimedBytes = 0;
  const failedRows: Array<{ id: string; error: string }> = [];
  const failedFiles: Array<{ name: string; path: string; error: string }> = [];
  const rowIdsReadyToDelete: string[] = [];

  for (const orphan of scan.orphanDbImages) {
    let rowFailed = false;
    for (const file of orphan.files) {
      try {
        if (unlinkWithRetrySync(file.path)) {
          deletedFiles++;
          reclaimedBytes += file.size;
        }
      } catch (err) {
        rowFailed = true;
        const message = err instanceof Error ? err.message : String(err);
        failedFiles.push({ name: file.name, path: file.path, error: message });
        failedRows.push({ id: orphan.row.id, error: `Failed to delete file ${file.name}: ${message}` });
      }
    }
    if (!rowFailed) {
      rowIdsReadyToDelete.push(orphan.row.id);
    }
  }

  const { deletedRows: deletedDbRows } = deleteOrphanImageRowsWithDb(db, rowIdsReadyToDelete);

  for (const file of [...scan.untrackedFiles, ...scan.staleThumbnails]) {
    try {
      if (unlinkWithRetrySync(file.path)) {
        deletedFiles++;
        reclaimedBytes += file.size;
      }
    } catch (err) {
      failedFiles.push({
        name: file.name,
        path: file.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    deletedDbRows,
    deletedFiles,
    reclaimedBytes,
    failedRows,
    failedFiles,
  };
}

export function toOperatorImageCleanupScanPayload(
  scan: ImageCleanupScanResult,
  sampleLimit: number = DEFAULT_SAMPLE_LIMIT,
): OperatorImageCleanupScanPayload {
  const sortedOrphans = [...scan.orphanDbImages].sort(
    (a, b) => b.totalBytes - a.totalBytes || b.files.length - a.files.length,
  );
  const sortedUntracked = [...scan.untrackedFiles].sort((a, b) => b.size - a.size);
  const sortedStale = [...scan.staleThumbnails].sort((a, b) => b.size - a.size);

  return {
    scannedAtMs: scan.scannedAtMs,
    minAgeMinutes: scan.minAgeMinutes,
    totalDbImages: scan.totalDbImages,
    referencedDbImages: scan.referencedDbImages,
    protectedWallpapers: scan.protectedWallpapers,
    skippedRecentDbImages: scan.skippedRecentDbImages,
    skippedRecentDiskFiles: scan.skippedRecentDiskFiles,
    skippedSpecialEntries: scan.skippedSpecialEntries,
    protectedExtensionOwned: scan.protectedExtensionOwned,
    extensionOwnedBreakdown: scan.extensionOwnedBreakdown,
    totals: scan.totals,
    samples: {
      orphanDbImages: sortedOrphans.slice(0, sampleLimit).map((item) => ({
        id: item.row.id,
        filename: item.row.filename,
        originalFilename: item.row.original_filename,
        mimeType: item.row.mime_type,
        ownerExtensionIdentifier: item.row.owner_extension_identifier,
        fileCount: item.files.length,
        totalBytes: item.totalBytes,
        createdAt: item.row.created_at,
      })),
      untrackedFiles: sortedUntracked.slice(0, sampleLimit).map((f) => ({ name: f.name, size: f.size })),
      staleThumbnails: sortedStale.slice(0, sampleLimit).map((f) => ({ name: f.name, size: f.size })),
    },
  };
}
