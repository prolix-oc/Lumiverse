import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  WALLPAPER_LIBRARY_OWNER,
  applyOrphanImageCleanupWithDb,
  scanOrphanImagesWithDb,
  toOperatorImageCleanupScanPayload,
  type ImageCleanupDbScanResult,
} from "./image-cleanup-operations";
import { executeOperation, isTransactionalOperation } from "./execute-operation";

const BASELINE_SQL = readFileSync(resolve(import.meta.dir, "./baseline.sql"), "utf8");
const tempDirs: string[] = [];

function setupFixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "lumiverse-img-cleanup-ops-"));
  tempDirs.push(dataDir);
  const imagesDir = join(dataDir, "images");
  mkdirSync(imagesDir, { recursive: true });
  const db = new Database(join(dataDir, "lumiverse.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(BASELINE_SQL);
  db.query(`INSERT INTO "user" (id, name, email, emailVerified, role) VALUES ('u1', 'Owner', 'u1@test.local', 1, 'owner')`).run();
  return { dataDir, imagesDir, db };
}

function addImage(
  db: Database,
  imagesDir: string,
  id: string,
  opts: { ownerExtension?: string | null; content?: string } = {},
) {
  const filename = `${id}.png`;
  const content = opts.content ?? `bytes-${id}`;
  const filepath = join(imagesDir, filename);
  writeFileSync(filepath, content);
  const old = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(filepath, old, old);
  db.query(
    `INSERT INTO images (id, user_id, filename, original_filename, mime_type, byte_size, has_thumbnail, owner_extension_identifier, created_at)
     VALUES (?, 'u1', ?, ?, 'image/png', ?, 0, ?, ?)`,
  ).run(id, filename, filename, Buffer.byteLength(content), opts.ownerExtension ?? null, Math.floor(old.getTime() / 1000));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("image-cleanup-operations", () => {
  test("selectively cleans only chosen extensionOwners while keeping other extensions, referenced extension images, and wallpapers", () => {
    const { dataDir, imagesDir, db } = setupFixture();
    try {
      const stageUnused = "11111111-0000-4000-8000-000000000001";
      const stageReferenced = "11111111-0000-4000-8000-000000000002";
      const swarmUnused = "11111111-0000-4000-8000-000000000003";
      const generalOrphan = "11111111-0000-4000-8000-000000000004";
      const wallpaper = "11111111-0000-4000-8000-000000000005";

      addImage(db, imagesDir, stageUnused, { ownerExtension: "lumi_stage", content: "a".repeat(200) });
      addImage(db, imagesDir, stageReferenced, { ownerExtension: "lumi_stage", content: "b".repeat(100) });
      addImage(db, imagesDir, swarmUnused, { ownerExtension: "swarm_studio", content: "c".repeat(150) });
      addImage(db, imagesDir, generalOrphan, { content: "d".repeat(50) });
      addImage(db, imagesDir, wallpaper, { ownerExtension: WALLPAPER_LIBRARY_OWNER, content: "e".repeat(80) });

      db.query(`INSERT INTO characters (id, user_id, name, image_id) VALUES ('char-1', 'u1', 'StageChar', ?)`).run(stageReferenced);

      // Default scan: reports extension breakdown for ONLY unreferenced extension images
      const defaultScan = scanOrphanImagesWithDb(db, { dataDir, minAgeMinutes: 0 });
      expect(defaultScan.referencedDbImages).toBe(1);
      expect(defaultScan.protectedWallpapers).toBe(1);
      expect(defaultScan.orphanDbImages.map((o) => o.row.id)).toEqual([generalOrphan]);
      expect(defaultScan.extensionOwnedBreakdown).toEqual([
        { owner: "lumi_stage", count: 1, files: 1, bytes: 200 },
        { owner: "swarm_studio", count: 1, files: 1, bytes: 150 },
      ]);

      // Target only lumi_stage while keeping general orphan rows (includeDbRows: false)
      const targetedScan = scanOrphanImagesWithDb(db, {
        dataDir,
        minAgeMinutes: 0,
        includeDbRows: false,
        extensionOwners: ["lumi_stage", WALLPAPER_LIBRARY_OWNER],
      });
      expect(targetedScan.orphanDbImages.map((o) => o.row.id)).toEqual([stageUnused]);
      expect(targetedScan.protectedExtensionOwned).toEqual([
        { owner: "swarm_studio", count: 1, files: 1, bytes: 150 },
      ]);

      const payload = toOperatorImageCleanupScanPayload(targetedScan);
      expect(payload.samples.orphanDbImages).toHaveLength(1);
      expect(payload.samples.orphanDbImages[0]?.ownerExtensionIdentifier).toBe("lumi_stage");

      const applied = applyOrphanImageCleanupWithDb(db, targetedScan);
      expect(applied.deletedDbRows).toBe(1);
      expect(applied.deletedFiles).toBe(1);
      expect(applied.reclaimedBytes).toBe(200);

      expect(existsSync(join(imagesDir, `${stageUnused}.png`))).toBe(false);
      expect(existsSync(join(imagesDir, `${stageReferenced}.png`))).toBe(true);
      expect(existsSync(join(imagesDir, `${swarmUnused}.png`))).toBe(true);
      expect(existsSync(join(imagesDir, `${generalOrphan}.png`))).toBe(true);
      expect(existsSync(join(imagesDir, `${wallpaper}.png`))).toBe(true);
    } finally {
      db.close();
    }
  });

  test("DatabaseExecutor operations handle image-cleanup-scan and image-cleanup-delete", () => {
    const { dataDir, imagesDir, db } = setupFixture();
    try {
      const orphanId = "22222222-0000-4000-8000-000000000001";
      const keptId = "22222222-0000-4000-8000-000000000002";
      addImage(db, imagesDir, orphanId);
      addImage(db, imagesDir, keptId);
      db.query(`INSERT INTO characters (id, user_id, name, image_id) VALUES ('c1', 'u1', 'Kept', ?)`).run(keptId);

      const scanOp = { kind: "image-cleanup-scan" as const, options: { minAgeMinutes: 0 } };
      expect(isTransactionalOperation(scanOp)).toBe(false);
      const scanResult = executeOperation(db, join(dataDir, "lumiverse.db"), scanOp) as ImageCleanupDbScanResult;
      expect(scanResult.orphanRowIds).toEqual([orphanId]);
      expect(scanResult.referencedDbImages).toBe(1);

      const deleteOp = { kind: "image-cleanup-delete" as const, ids: [orphanId] };
      expect(isTransactionalOperation(deleteOp)).toBe(true);
      const deleteResult = executeOperation(db, join(dataDir, "lumiverse.db"), deleteOp) as {
        deletedRows: number;
        deleted: Array<{ id: string; user_id: string | null }>;
      };
      expect(deleteResult.deletedRows).toBe(1);
      expect(deleteResult.deleted).toEqual([{ id: orphanId, user_id: "u1" }]);
      expect(db.query("SELECT id FROM images WHERE id = ?").get(orphanId)).toBeNull();
      expect(db.query("SELECT id FROM images WHERE id = ?").get(keptId)).not.toBeNull();
    } finally {
      db.close();
    }
  });
});
