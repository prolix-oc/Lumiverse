import { join } from "node:path";
import { env } from "../env";
import { executeDatabaseOperation } from "../db/execution";
import {
  DEFAULT_MIN_AGE_MINUTES,
  MAX_MIN_AGE_MINUTES,
  WALLPAPER_LIBRARY_OWNER,
  applyOrphanImageCleanupWithDb,
  buildImageCleanupScanResult,
  listRegularImageFilesAsync,
  normalizeImageCleanupOptions,
  scanOrphanImagesWithDb,
  toOperatorImageCleanupScanPayload,
  unlinkWithRetryAsync,
  type DiskFileEntry,
  type ExtensionOrphanSummary,
  type ImageCleanupApplyResult,
  type ImageCleanupDbRow,
  type ImageCleanupDbScanResult,
  type ImageCleanupOptions,
  type ImageCleanupScanResult,
  type NormalizedImageCleanupOptions,
  type OperatorImageCleanupApplyPayload,
  type OperatorImageCleanupScanPayload,
  type OrphanDbImage,
} from "../db/image-cleanup-operations";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";

export {
  DEFAULT_MIN_AGE_MINUTES,
  MAX_MIN_AGE_MINUTES,
  WALLPAPER_LIBRARY_OWNER,
  applyOrphanImageCleanupWithDb,
  normalizeImageCleanupOptions,
  scanOrphanImagesWithDb,
  toOperatorImageCleanupScanPayload,
};
export type {
  DiskFileEntry,
  ExtensionOrphanSummary,
  ImageCleanupApplyResult,
  ImageCleanupDbRow,
  ImageCleanupOptions,
  ImageCleanupScanResult,
  NormalizedImageCleanupOptions,
  OperatorImageCleanupApplyPayload,
  OperatorImageCleanupScanPayload,
  OrphanDbImage,
};

/** Async server-runtime scan executed off the main HTTP thread via DatabaseExecutor. */
export async function scanOrphanImagesAsync(
  input: ImageCleanupOptions = {},
  nowMs: number = Date.now(),
): Promise<ImageCleanupScanResult> {
  const options = normalizeImageCleanupOptions(input, env.dataDir);
  const [dbScan, disk] = await Promise.all([
    executeDatabaseOperation<ImageCleanupDbScanResult>(
      {
        kind: "image-cleanup-scan",
        options: {
          nowMs,
          minAgeMinutes: options.minAgeMinutes,
          includeExtensionOwned: options.includeExtensionOwned,
          extensionOwners: options.extensionOwners,
          includeDbRows: options.includeDbRows,
          userId: options.userId,
        },
      },
      { timeoutMs: 60_000 },
    ),
    listRegularImageFilesAsync(join(options.dataDir, "images")),
  ]);

  return buildImageCleanupScanResult(dbScan, disk.files, disk.skippedSpecialEntries, options, nowMs);
}

/**
 * Async server-runtime cleanup: runs a fresh scan, unlinks files with Windows
 * retry handling, deletes DB rows via DatabaseExecutor, emits IMAGE_DELETED
 * events, and returns a refreshed post-cleanup scan.
 */
export async function applyOrphanImageCleanupAsync(
  input: ImageCleanupOptions = {},
  nowMs: number = Date.now(),
): Promise<{ applied: ImageCleanupApplyResult; scanAfter: ImageCleanupScanResult }> {
  const scanBefore = await scanOrphanImagesAsync(input, nowMs);

  let deletedFiles = 0;
  let reclaimedBytes = 0;
  const failedRows: Array<{ id: string; error: string }> = [];
  const failedFiles: Array<{ name: string; path: string; error: string }> = [];
  const rowIdsReadyToDelete: string[] = [];

  for (const orphan of scanBefore.orphanDbImages) {
    let rowFailed = false;
    for (const file of orphan.files) {
      try {
        if (await unlinkWithRetryAsync(file.path)) {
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

  let deletedDbRows = 0;
  if (rowIdsReadyToDelete.length > 0) {
    const dbResult = await executeDatabaseOperation<{
      deletedRows: number;
      deleted: Array<{ id: string; user_id: string | null }>;
    }>(
      { kind: "image-cleanup-delete", ids: rowIdsReadyToDelete },
      { timeoutMs: 30_000 },
    );
    deletedDbRows = dbResult.deletedRows;
    for (const row of dbResult.deleted) {
      if (row.user_id) {
        eventBus.emit(EventType.IMAGE_DELETED, { id: row.id }, row.user_id);
      }
    }
  }

  for (const file of [...scanBefore.untrackedFiles, ...scanBefore.staleThumbnails]) {
    try {
      if (await unlinkWithRetryAsync(file.path)) {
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

  // Re-scan with safe defaults so the UI reflects remaining storage state.
  const scanAfter = await scanOrphanImagesAsync({
    ...input,
    includeExtensionOwned: false,
    extensionOwners: [],
  });

  return {
    applied: {
      deletedDbRows,
      deletedFiles,
      reclaimedBytes,
      failedRows,
      failedFiles,
    },
    scanAfter,
  };
}
