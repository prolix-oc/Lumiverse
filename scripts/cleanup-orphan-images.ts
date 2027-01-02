#!/usr/bin/env bun

/**
 * Audit and clean up orphaned images in Lumiverse's `data/images` directory
 * and `images` database table.
 *
 * Dry-run by default (makes no changes). Pass `--apply` to delete.
 *
 * Usage:
 *   bun run cleanup-images [options]
 *   bun run scripts/cleanup-orphan-images.ts [options]
 */

import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_MIN_AGE_MINUTES,
  WALLPAPER_LIBRARY_OWNER,
  applyOrphanImageCleanupWithDb,
  scanOrphanImagesWithDb,
  type ImageCleanupApplyResult,
  type ImageCleanupOptions,
  type ImageCleanupScanResult,
} from "../src/db/image-cleanup-operations";

export { WALLPAPER_LIBRARY_OWNER };
export type {
  ImageCleanupApplyResult as CleanupApplyResult,
  ImageCleanupScanResult as CleanupScanResult,
};

export interface CleanupOptions {
  dataDir: string;
  apply: boolean;
  minAgeMinutes: number;
  includeExtensionOwned: boolean;
  extensionOwners: string[];
  includeUntrackedFiles: boolean;
  includeStaleThumbnails: boolean;
  includeDbRows: boolean;
  userId: string | null;
  json: boolean;
  verbose: boolean;
  help: boolean;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function parseNonNegativeNumber(raw: string | undefined, flag: string): number {
  if (raw == null || raw.trim() === "") {
    throw new Error(`${flag} requires a non-negative number`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} must be a non-negative number (received "${raw}")`);
  }
  return value;
}

export function parseCleanupArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): CleanupOptions {
  const options: CleanupOptions = {
    dataDir: env.DATA_DIR || "data",
    apply: false,
    minAgeMinutes: DEFAULT_MIN_AGE_MINUTES,
    includeExtensionOwned: false,
    extensionOwners: [],
    includeUntrackedFiles: true,
    includeStaleThumbnails: true,
    includeDbRows: true,
    userId: null,
    json: false,
    verbose: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--apply") {
      options.apply = true;
    } else if (arg === "--dry-run") {
      options.apply = false;
    } else if (arg === "--include-extension-owned") {
      options.includeExtensionOwned = true;
    } else if (arg === "--extension") {
      const value = argv[++i];
      if (!value) throw new Error("--extension requires an extension identifier");
      options.extensionOwners.push(value);
    } else if (arg.startsWith("--extension=")) {
      const value = arg.slice("--extension=".length);
      if (!value) throw new Error("--extension requires an extension identifier");
      options.extensionOwners.push(value);
    } else if (arg === "--keep-untracked-files") {
      options.includeUntrackedFiles = false;
    } else if (arg === "--keep-stale-thumbnails") {
      options.includeStaleThumbnails = false;
    } else if (arg === "--keep-db-rows") {
      options.includeDbRows = false;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--verbose" || arg === "-v") {
      options.verbose = true;
    } else if (arg === "--data-dir") {
      const value = argv[++i];
      if (!value) throw new Error("--data-dir requires a path argument");
      options.dataDir = value;
    } else if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length);
      if (!value) throw new Error("--data-dir requires a path argument");
      options.dataDir = value;
    } else if (arg === "--min-age-minutes") {
      const raw = argv[++i];
      options.minAgeMinutes = parseNonNegativeNumber(raw, "--min-age-minutes");
    } else if (arg.startsWith("--min-age-minutes=")) {
      options.minAgeMinutes = parseNonNegativeNumber(arg.slice("--min-age-minutes=".length), "--min-age-minutes");
    } else if (arg === "--user") {
      const value = argv[++i];
      if (!value) throw new Error("--user requires a user ID");
      options.userId = value;
    } else if (arg.startsWith("--user=")) {
      const value = arg.slice("--user=".length);
      if (!value) throw new Error("--user requires a user ID");
      options.userId = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

export function usageText(): string {
  return [
    "Lumiverse Orphan Image Cleanup",
    "",
    "Audits data/images and the SQLite images table for unreferenced images,",
    "untracked disk files, and stale legacy thumbnails. Dry-run by default.",
    "",
    "Usage:",
    "  bun run cleanup-images [options]",
    "  bun run scripts/cleanup-orphan-images.ts [options]",
    "",
    "Options:",
    "  --apply                    Delete matched orphan files and database rows",
    "  --dry-run                  Report only without modifying anything (default)",
    "  --data-dir <path>          Data directory (defaults to DATA_DIR or ./data)",
    "  --min-age-minutes <n>      Skip images/files newer than <n> minutes (default: 10)",
    "  --include-extension-owned  Include all unreferenced non-wallpaper extension images",
    "  --extension <id>           Include unreferenced images from a specific extension",
    "                             (repeatable, e.g. --extension lumi_stage)",
    "  --keep-untracked-files     Do not delete files on disk missing from the DB",
    "  --keep-stale-thumbnails    Do not delete legacy pre-v3 thumbnail files",
    "  --keep-db-rows             Do not delete unreferenced DB image rows",
    "  --user <userId>            Limit DB orphan cleanup to one user (skips global",
    "                             untracked disk files)",
    "  --verbose, -v              List every matched item instead of the first 25",
    "  --json                     Output report as JSON",
    "  --help, -h                 Show this help message",
  ].join("\n");
}

export function scanOrphanImages(
  db: Database,
  options: ImageCleanupOptions,
  nowMs?: number,
): ImageCleanupScanResult {
  return scanOrphanImagesWithDb(db, options, nowMs);
}

export function applyOrphanImageCleanup(
  db: Database,
  scan: ImageCleanupScanResult,
): ImageCleanupApplyResult {
  return applyOrphanImageCleanupWithDb(db, scan);
}

export function formatCleanupReport(
  scan: ImageCleanupScanResult,
  options: Pick<CleanupOptions, "apply" | "verbose" | "includeExtensionOwned" | "userId">,
  applied?: ImageCleanupApplyResult,
): string {
  const lines: string[] = [];
  const modeLabel = options.apply ? "Applied" : "Dry run";
  const maxSample = options.verbose ? Number.POSITIVE_INFINITY : 25;

  lines.push(`${modeLabel}: Lumiverse orphan image cleanup`);
  lines.push(`Data directory: ${scan.dataDir}`);
  lines.push(`Database:       ${scan.dbPath}`);
  lines.push(`Images folder:  ${scan.imagesDir}`);
  if (options.userId) {
    lines.push(`User filter:    ${options.userId} (global untracked disk files skipped)`);
  }
  lines.push(`Min age guard:  ${scan.minAgeMinutes} minute(s)`);
  lines.push("");

  lines.push("Summary:");
  lines.push(`  Total DB image rows:           ${scan.totalDbImages}`);
  lines.push(`  Referenced DB images kept:     ${scan.referencedDbImages}`);
  lines.push(`  Wallpaper library rows kept:   ${scan.protectedWallpapers}`);
  if (scan.protectedExtensionOwned.length > 0) {
    const extCount = scan.protectedExtensionOwned.reduce((sum, item) => sum + item.count, 0);
    const extBytes = scan.protectedExtensionOwned.reduce((sum, item) => sum + item.bytes, 0);
    lines.push(
      `  Extension-owned rows kept:     ${extCount} (${formatBytes(extBytes)}) — pass --include-extension-owned or --extension <id>`,
    );
  }
  if (scan.skippedRecentDbImages > 0 || scan.skippedRecentDiskFiles > 0) {
    lines.push(
      `  Skipped (newer than guard):    ${scan.skippedRecentDbImages} DB row(s), ${scan.skippedRecentDiskFiles} disk file(s)`,
    );
  }
  if (scan.skippedSpecialEntries > 0) {
    lines.push(`  Ignored special entries:       ${scan.skippedSpecialEntries} (dotfiles/dirs/symlinks)`);
  }
  lines.push("");

  lines.push("Reclaimable bloat:");
  lines.push(
    `  Orphaned DB images:            ${scan.totals.orphanDbRows} row(s), ${scan.totals.orphanDbFiles} file(s) (${formatBytes(scan.totals.orphanDbBytes)})`,
  );
  lines.push(
    `  Untracked disk files:          ${scan.totals.untrackedFiles} file(s) (${formatBytes(scan.totals.untrackedBytes)})`,
  );
  lines.push(
    `  Stale legacy thumbnails:       ${scan.totals.staleThumbnails} file(s) (${formatBytes(scan.totals.staleThumbnailBytes)})`,
  );
  lines.push(
    `  Total reclaimable:             ${scan.totals.reclaimableFiles} file(s), ${formatBytes(scan.totals.reclaimableBytes)}`,
  );

  if (scan.protectedExtensionOwned.length > 0) {
    lines.push("");
    lines.push("Protected extension-owned images (skipped by default):");
    for (const item of scan.protectedExtensionOwned.slice(0, maxSample)) {
      lines.push(`  - ${item.owner}: ${item.count} row(s), ${formatBytes(item.bytes)}`);
    }
    if (scan.protectedExtensionOwned.length > maxSample) {
      lines.push(`  - ...and ${scan.protectedExtensionOwned.length - maxSample} more owner(s)`);
    }
  }

  if (scan.orphanDbImages.length > 0) {
    lines.push("");
    lines.push("Orphaned DB images:");
    for (const item of scan.orphanDbImages.slice(0, maxSample)) {
      const label = item.row.original_filename || item.row.filename;
      lines.push(
        `  - ${item.row.id} (${label}) — ${item.files.length} file(s), ${formatBytes(item.totalBytes)}`,
      );
    }
    if (scan.orphanDbImages.length > maxSample) {
      lines.push(`  - ...and ${scan.orphanDbImages.length - maxSample} more (use --verbose to list all)`);
    }
  }

  if (scan.untrackedFiles.length > 0) {
    lines.push("");
    lines.push("Untracked disk files:");
    for (const file of scan.untrackedFiles.slice(0, maxSample)) {
      lines.push(`  - ${file.name} (${formatBytes(file.size)})`);
    }
    if (scan.untrackedFiles.length > maxSample) {
      lines.push(`  - ...and ${scan.untrackedFiles.length - maxSample} more (use --verbose to list all)`);
    }
  }

  if (scan.staleThumbnails.length > 0) {
    lines.push("");
    lines.push("Stale legacy thumbnails:");
    for (const file of scan.staleThumbnails.slice(0, maxSample)) {
      lines.push(`  - ${file.name} (${formatBytes(file.size)})`);
    }
    if (scan.staleThumbnails.length > maxSample) {
      lines.push(`  - ...and ${scan.staleThumbnails.length - maxSample} more (use --verbose to list all)`);
    }
  }

  lines.push("");
  if (applied) {
    lines.push(
      `Cleaned up ${applied.deletedDbRows} DB row(s) and ${applied.deletedFiles} file(s), reclaiming ${formatBytes(applied.reclaimedBytes)}.`,
    );
    if (applied.failedFiles.length > 0 || applied.failedRows.length > 0) {
      lines.push(
        `Warnings: ${applied.failedFiles.length} file(s) and ${applied.failedRows.length} DB row(s) could not be deleted:`,
      );
      for (const failure of applied.failedFiles.slice(0, 10)) {
        lines.push(`  - ${failure.path}: ${failure.error}`);
      }
    }
  } else if (scan.totals.orphanDbRows > 0 || scan.totals.reclaimableFiles > 0) {
    lines.push("No changes written. Re-run with --apply to delete the items listed above.");
  } else {
    lines.push("No orphaned images, untracked files, or stale thumbnails found.");
  }

  return lines.join("\n");
}

function openDatabase(dbPath: string, apply: boolean): Database {
  if (!apply) {
    try {
      const db = new Database(dbPath, { readonly: true });
      db.exec("PRAGMA busy_timeout = 5000");
      db.query("SELECT 1").get();
      return db;
    } catch {
      const db = new Database(dbPath);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("PRAGMA query_only = ON");
      return db;
    }
  }

  const db = new Database(dbPath);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  return db;
}

export function runCleanupCli(argv: readonly string[], env: Record<string, string | undefined> = process.env): number {
  let options: CleanupOptions;
  try {
    options = parseCleanupArgs(argv, env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error("Run with --help for usage.");
    return 2;
  }

  if (options.help) {
    console.log(usageText());
    return 0;
  }

  const dbPath = join(resolve(options.dataDir), "lumiverse.db");
  if (!existsSync(dbPath)) {
    console.error(`Database not found at ${dbPath}`);
    return 1;
  }

  const db = openDatabase(dbPath, options.apply);
  try {
    const scan = scanOrphanImages(db, options);
    const applied = options.apply ? applyOrphanImageCleanup(db, scan) : undefined;

    if (options.json) {
      console.log(JSON.stringify({ mode: options.apply ? "apply" : "dry-run", scan, applied }, null, 2));
    } else {
      console.log(formatCleanupReport(scan, options, applied));
    }

    if (applied && (applied.failedFiles.length > 0 || applied.failedRows.length > 0)) {
      return 1;
    }
    return 0;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  process.exit(runCleanupCli(process.argv.slice(2)));
}
