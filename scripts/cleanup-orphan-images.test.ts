import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { THUMBNAIL_VERSION } from "../src/shared/image-animation";
import {
  WALLPAPER_LIBRARY_OWNER,
  applyOrphanImageCleanup,
  formatCleanupReport,
  parseCleanupArgs,
  runCleanupCli,
  scanOrphanImages,
} from "./cleanup-orphan-images";

const BASELINE_SQL = readFileSync(
  resolve(import.meta.dir, "../src/db/baseline.sql"),
  "utf8",
);

const tempDirs: string[] = [];

function createDisposableFixture(): {
  dataDir: string;
  dbPath: string;
  imagesDir: string;
  db: Database;
} {
  const dataDir = mkdtempSync(join(tmpdir(), "lumiverse-cleanup-images-"));
  tempDirs.push(dataDir);
  const imagesDir = join(dataDir, "images");
  mkdirSync(imagesDir, { recursive: true });
  const dbPath = join(dataDir, "lumiverse.db");
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(BASELINE_SQL);
  return { dataDir, dbPath, imagesDir, db };
}

function seedUser(db: Database, id: string, email = `${id}@example.test`): void {
  db.query(
    `INSERT INTO "user" (id, name, email, emailVerified, role) VALUES (?, ?, ?, 1, 'owner')`,
  ).run(id, id, email);
}

function writeAgedFile(filepath: string, content: string, ageMinutes = 60): void {
  writeFileSync(filepath, content);
  const timestamp = new Date(Date.now() - ageMinutes * 60 * 1000);
  utimesSync(filepath, timestamp, timestamp);
}

function seedImage(
  db: Database,
  imagesDir: string,
  opts: {
    id: string;
    userId: string;
    ext?: string;
    filename?: string;
    originalFilename?: string;
    mimeType?: string;
    ownerExtension?: string | null;
    ageMinutes?: number;
    content?: string;
    extraFiles?: Array<{ name: string; content: string; ageMinutes?: number }>;
  },
): void {
  const ext = opts.ext ?? ".png";
  const filename = opts.filename ?? `${opts.id}${ext}`;
  const ageMinutes = opts.ageMinutes ?? 60;
  const createdAt = Math.floor((Date.now() - ageMinutes * 60 * 1000) / 1000);
  const content = opts.content ?? `image-bytes-${opts.id}`;

  writeAgedFile(join(imagesDir, filename), content, ageMinutes);
  for (const extra of opts.extraFiles ?? []) {
    writeAgedFile(join(imagesDir, extra.name), extra.content, extra.ageMinutes ?? ageMinutes);
  }

  db.query(
    `INSERT INTO images (
       id, user_id, filename, original_filename, mime_type, byte_size,
       has_thumbnail, owner_extension_identifier, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    opts.id,
    opts.userId,
    filename,
    opts.originalFilename ?? filename,
    opts.mimeType ?? "image/png",
    Buffer.byteLength(content),
    opts.ownerExtension ?? null,
    createdAt,
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseCleanupArgs", () => {
  test("uses safe defaults", () => {
    const opts = parseCleanupArgs([], { DATA_DIR: "/custom/data" });
    expect(opts.dataDir).toBe("/custom/data");
    expect(opts.apply).toBe(false);
    expect(opts.minAgeMinutes).toBe(10);
    expect(opts.includeExtensionOwned).toBe(false);
    expect(opts.includeUntrackedFiles).toBe(true);
    expect(opts.includeStaleThumbnails).toBe(true);
    expect(opts.includeDbRows).toBe(true);
    expect(opts.userId).toBeNull();
    expect(opts.json).toBe(false);
    expect(opts.verbose).toBe(false);
  });

  test("parses all flags including equals syntax", () => {
    const opts = parseCleanupArgs([
      "--apply",
      "--data-dir=/tmp/lumi",
      "--min-age-minutes=0",
      "--include-extension-owned",
      "--extension",
      "lumi_stage",
      "--extension=swarm_studio",
      "--keep-untracked-files",
      "--keep-stale-thumbnails",
      "--keep-db-rows",
      "--user=user-1",
      "--json",
      "-v",
    ]);
    expect(opts).toEqual({
      dataDir: "/tmp/lumi",
      apply: true,
      minAgeMinutes: 0,
      includeExtensionOwned: true,
      extensionOwners: ["lumi_stage", "swarm_studio"],
      includeUntrackedFiles: false,
      includeStaleThumbnails: false,
      includeDbRows: false,
      userId: "user-1",
      json: true,
      verbose: true,
      help: false,
    });
  });

  test("rejects negative min-age-minutes and unknown flags", () => {
    expect(() => parseCleanupArgs(["--min-age-minutes", "-5"])).toThrow();
    expect(() => parseCleanupArgs(["--min-age-minutes=abc"])).toThrow();
    expect(() => parseCleanupArgs(["--unknown-flag"])).toThrow();
  });
});

describe("scanOrphanImages and applyOrphanImageCleanup", () => {
  test("retains all referenced images across tables and removes only true orphans, untracked files, and stale thumbnails", () => {
    const { dataDir, imagesDir, db } = createDisposableFixture();
    try {
      seedUser(db, "u1");

      // Referenced across various tables
      const charAvatarId = "11111111-1111-4111-8111-111111111111";
      const charGalleryId = "22222222-2222-4222-8222-222222222222";
      const charExtId = "33333333-3333-4333-8333-333333333333";
      const personaAvatarId = "44444444-4444-4444-8444-444444444444";
      const messageAttachmentId = "55555555-5555-4555-8555-555555555555";
      const settingImgId = "66666666-6666-4666-8666-666666666666";
      const worldBookImgId = "77777777-7777-4777-8777-777777777777";
      const packCoverImgId = "88888888-8888-4888-8888-888888888888";
      const legacyId = "legacy-img-42";
      const wallpaperId = "99999999-9999-4999-8999-999999999999";
      const weaverCandidateId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const recentUnreferencedId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

      // True orphans
      const orphanImgId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      const orphanVideoId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

      // Seed active images, including current + stale thumbnails on charAvatarId
      seedImage(db, imagesDir, {
        id: charAvatarId,
        userId: "u1",
        extraFiles: [
          { name: `${charAvatarId}_thumb_sm_v${THUMBNAIL_VERSION}.webp`, content: "current-sm-thumb" },
          { name: `${charAvatarId}_thumb_lg_v${THUMBNAIL_VERSION}.avif`, content: "current-lg-thumb" },
          { name: `${charAvatarId}_thumb_sm.webp`, content: "legacy-v1-thumb" },
          { name: `${charAvatarId}_thumb_lg_v2.webp`, content: "legacy-v2-thumb" },
        ],
      });
      seedImage(db, imagesDir, { id: charGalleryId, userId: "u1" });
      seedImage(db, imagesDir, { id: charExtId, userId: "u1" });
      seedImage(db, imagesDir, { id: personaAvatarId, userId: "u1" });
      seedImage(db, imagesDir, { id: messageAttachmentId, userId: "u1" });
      seedImage(db, imagesDir, { id: settingImgId, userId: "u1" });
      seedImage(db, imagesDir, { id: worldBookImgId, userId: "u1" });
      seedImage(db, imagesDir, { id: packCoverImgId, userId: "u1" });
      seedImage(db, imagesDir, { id: legacyId, userId: "u1" });
      seedImage(db, imagesDir, {
        id: wallpaperId,
        userId: "u1",
        ownerExtension: WALLPAPER_LIBRARY_OWNER,
      });
      seedImage(db, imagesDir, {
        id: weaverCandidateId,
        userId: "u1",
        ownerExtension: "weaver:visual:portrait",
      });
      seedImage(db, imagesDir, {
        id: recentUnreferencedId,
        userId: "u1",
        ageMinutes: 1, // Within default 10-minute grace window
      });

      // Seed true orphans with thumbnails and video sidecars + queued job
      seedImage(db, imagesDir, {
        id: orphanImgId,
        userId: "u1",
        extraFiles: [
          { name: `${orphanImgId}_thumb_sm_v${THUMBNAIL_VERSION}.webp`, content: "orphan-sm" },
          { name: `${orphanImgId}_thumb_lg.webp`, content: "orphan-legacy-lg" },
        ],
      });
      seedImage(db, imagesDir, {
        id: orphanVideoId,
        userId: "u1",
        ext: ".mp4",
        mimeType: "video/mp4",
        extraFiles: [
          { name: `${orphanVideoId}_h264.mp4`, content: "orphan-h264" },
          { name: `${orphanVideoId}_hevc.mp4`, content: "orphan-hevc" },
        ],
      });
      db.query(
        `INSERT INTO image_processing_queue (id, user_id, image_id, kind, created_at) VALUES (?, ?, ?, 'process', ?)`,
      ).run("job-1", "u1", orphanImgId, Math.floor(Date.now() / 1000) - 3600);

      // Seed references in DB tables
      db.query(
        `INSERT INTO characters (id, user_id, name, image_id, extensions, description) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        "char-1",
        "u1",
        "Aria",
        charAvatarId,
        JSON.stringify({ expressions: { happy: charExtId } }),
        `Legacy portrait: /api/v1/images/${legacyId}`,
      );
      db.query(
        `INSERT INTO character_gallery (id, user_id, character_id, image_id, created_at) VALUES (?, ?, ?, ?, ?)`,
      ).run("gal-1", "u1", "char-1", charGalleryId, Math.floor(Date.now() / 1000));
      db.query(
        `INSERT INTO personas (id, user_id, name, image_id) VALUES (?, ?, ?, ?)`,
      ).run("persona-1", "u1", "Traveler", personaAvatarId);
      db.query(
        `INSERT INTO chats (id, user_id, character_id, name) VALUES (?, ?, ?, ?)`,
      ).run("chat-1", "u1", "char-1", "Session 1");
      db.query(
        `INSERT INTO messages (id, chat_id, index_in_chat, is_user, name, content, extra) VALUES (?, ?, 0, 0, 'Aria', ?, ?)`,
      ).run(
        "msg-1",
        "chat-1",
        "Hello!",
        JSON.stringify({ attachments: [{ type: "image", image_id: messageAttachmentId }] }),
      );
      db.query(
        `INSERT INTO settings (key, value, user_id) VALUES ('customBg', ?, 'u1')`,
      ).run(JSON.stringify({ imageId: settingImgId }));
      db.query(
        `INSERT INTO world_books (id, user_id, name) VALUES ('wb-1', 'u1', 'Lore')`,
      ).run();
      db.query(
        `INSERT INTO world_book_entries (id, world_book_id, uid, content) VALUES ('wbe-1', 'wb-1', '0', ?)`,
      ).run(`![map](/api/v1/images/${worldBookImgId})`);
      db.query(
        `INSERT INTO packs (id, user_id, name, cover_url) VALUES ('pack-1', 'u1', 'Starter', ?)`,
      ).run(`/api/v1/images/${packCoverImgId}`);

      // Untracked disk files (old vs recent) + special entries that must be ignored
      const untrackedOld = join(imagesDir, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.png");
      const untrackedRecent = join(imagesDir, "ffffffff-ffff-4fff-8fff-ffffffffffff.png");
      writeAgedFile(untrackedOld, "stray-disk-file-bytes", 120);
      writeAgedFile(untrackedRecent, "fresh-upload-in-flight", 1);
      writeAgedFile(join(imagesDir, ".gitkeep"), "", 120);
      mkdirSync(join(imagesDir, "nested-subdir"));

      // Dry-run scan with defaults
      const scan = scanOrphanImages(db, {
        dataDir,
        minAgeMinutes: 10,
        includeExtensionOwned: false,
        includeUntrackedFiles: true,
        includeStaleThumbnails: true,
        includeDbRows: true,
        userId: null,
      });

      expect(scan.totalDbImages).toBe(14);
      expect(scan.referencedDbImages).toBe(9);
      expect(scan.protectedWallpapers).toBe(1);
      expect(scan.protectedExtensionOwned).toEqual([
        {
          owner: "weaver:visual:portrait",
          count: 1,
          files: 1,
          bytes: Buffer.byteLength(`image-bytes-${weaverCandidateId}`),
        },
      ]);
      expect(scan.skippedRecentDbImages).toBe(1);
      expect(scan.skippedRecentDiskFiles).toBe(1);
      expect(scan.skippedSpecialEntries).toBe(2); // .gitkeep + nested-subdir

      expect(scan.orphanDbImages.map((o) => o.row.id).sort()).toEqual(
        [orphanImgId, orphanVideoId].sort(),
      );
      expect(scan.totals.orphanDbFiles).toBe(6); // 3 files for orphanImgId + 3 files for orphanVideoId
      expect(scan.untrackedFiles.map((f) => f.name)).toEqual([
        "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.png",
      ]);
      expect(scan.staleThumbnails.map((f) => f.name).sort()).toEqual([
        `${charAvatarId}_thumb_lg_v2.webp`,
        `${charAvatarId}_thumb_sm.webp`,
      ]);

      // Report renders cleanly in dry-run mode
      const dryReport = formatCleanupReport(scan, {
        apply: false,
        verbose: false,
        includeExtensionOwned: false,
        userId: null,
      });
      expect(dryReport).toContain("Dry run:");
      expect(dryReport).toContain("weaver:visual:portrait");
      expect(dryReport).toContain("Re-run with --apply");

      // Apply cleanup
      const applied = applyOrphanImageCleanup(db, scan);
      expect(applied.deletedDbRows).toBe(2);
      expect(applied.deletedFiles).toBe(9); // 6 orphan DB files + 1 untracked + 2 stale thumbs
      expect(applied.failedFiles).toEqual([]);
      expect(applied.failedRows).toEqual([]);

      // Verify orphaned files & DB rows are gone
      expect(existsSync(join(imagesDir, `${orphanImgId}.png`))).toBe(false);
      expect(existsSync(join(imagesDir, `${orphanImgId}_thumb_sm_v${THUMBNAIL_VERSION}.webp`))).toBe(false);
      expect(existsSync(join(imagesDir, `${orphanImgId}_thumb_lg.webp`))).toBe(false);
      expect(existsSync(join(imagesDir, `${orphanVideoId}.mp4`))).toBe(false);
      expect(existsSync(join(imagesDir, `${orphanVideoId}_h264.mp4`))).toBe(false);
      expect(existsSync(join(imagesDir, `${orphanVideoId}_hevc.mp4`))).toBe(false);
      expect(existsSync(untrackedOld)).toBe(false);
      expect(existsSync(join(imagesDir, `${charAvatarId}_thumb_sm.webp`))).toBe(false);
      expect(existsSync(join(imagesDir, `${charAvatarId}_thumb_lg_v2.webp`))).toBe(false);

      // Verify everything active / protected / recent / special is still intact
      for (const keptId of [
        charAvatarId,
        charGalleryId,
        charExtId,
        personaAvatarId,
        messageAttachmentId,
        settingImgId,
        worldBookImgId,
        packCoverImgId,
        legacyId,
        wallpaperId,
        weaverCandidateId,
        recentUnreferencedId,
      ]) {
        const row = db.query("SELECT id FROM images WHERE id = ?").get(keptId);
        expect(row).not.toBeNull();
        expect(existsSync(join(imagesDir, `${keptId}.png`))).toBe(true);
      }
      expect(existsSync(join(imagesDir, `${charAvatarId}_thumb_sm_v${THUMBNAIL_VERSION}.webp`))).toBe(true);
      expect(existsSync(join(imagesDir, `${charAvatarId}_thumb_lg_v${THUMBNAIL_VERSION}.avif`))).toBe(true);
      expect(existsSync(untrackedRecent)).toBe(true);
      expect(existsSync(join(imagesDir, ".gitkeep"))).toBe(true);
      expect(existsSync(join(imagesDir, "nested-subdir"))).toBe(true);

      // Verify image_processing_queue cascaded cleanly for the deleted orphan row
      expect(db.query("SELECT id FROM image_processing_queue WHERE id = 'job-1'").get()).toBeNull();
    } finally {
      db.close();
    }
  });

  test("handles --include-extension-owned while still protecting wallpapers and referenced extension images", () => {
    const { dataDir, imagesDir, db } = createDisposableFixture();
    try {
      seedUser(db, "u1");
      const wallpaperId = "10000000-0000-4000-8000-000000000001";
      const usedWeaverId = "10000000-0000-4000-8000-000000000002";
      const unusedWeaverId = "10000000-0000-4000-8000-000000000003";

      seedImage(db, imagesDir, {
        id: wallpaperId,
        userId: "u1",
        ownerExtension: WALLPAPER_LIBRARY_OWNER,
      });
      seedImage(db, imagesDir, {
        id: usedWeaverId,
        userId: "u1",
        ownerExtension: "weaver:visual:portrait",
      });
      seedImage(db, imagesDir, {
        id: unusedWeaverId,
        userId: "u1",
        ownerExtension: "weaver:visual:portrait",
      });
      db.query(`INSERT INTO characters (id, user_id, name, image_id) VALUES ('c1', 'u1', 'Hero', ?)`).run(usedWeaverId);

      const scan = scanOrphanImages(db, {
        dataDir,
        minAgeMinutes: 0,
        includeExtensionOwned: true,
        includeUntrackedFiles: true,
        includeStaleThumbnails: true,
        includeDbRows: true,
        userId: null,
      });

      expect(scan.protectedWallpapers).toBe(1);
      expect(scan.protectedExtensionOwned).toEqual([]);
      expect(scan.orphanDbImages.map((o) => o.row.id)).toEqual([unusedWeaverId]);
    } finally {
      db.close();
    }
  });

  test("scopes DB orphan cleanup to --user and skips global untracked disk files", () => {
    const { dataDir, imagesDir, db } = createDisposableFixture();
    try {
      seedUser(db, "u1");
      seedUser(db, "u2");

      const u1Orphan = "20000000-0000-4000-8000-000000000001";
      const u2Orphan = "20000000-0000-4000-8000-000000000002";
      seedImage(db, imagesDir, { id: u1Orphan, userId: "u1" });
      seedImage(db, imagesDir, { id: u2Orphan, userId: "u2" });
      writeAgedFile(join(imagesDir, "20000000-0000-4000-8000-000000000003.png"), "untracked", 120);

      const scan = scanOrphanImages(db, {
        dataDir,
        minAgeMinutes: 0,
        includeExtensionOwned: false,
        includeUntrackedFiles: true,
        includeStaleThumbnails: true,
        includeDbRows: true,
        userId: "u1",
      });

      expect(scan.orphanDbImages.map((o) => o.row.id)).toEqual([u1Orphan]);
      expect(scan.untrackedFiles).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("fails closed when a required core table is missing", () => {
    const { dataDir, imagesDir, db } = createDisposableFixture();
    try {
      seedUser(db, "u1");
      const orphanId = "30000000-0000-4000-8000-000000000001";
      seedImage(db, imagesDir, { id: orphanId, userId: "u1" });
      db.exec("DROP TABLE messages");

      expect(() =>
        scanOrphanImages(db, {
          dataDir,
          minAgeMinutes: 0,
          includeExtensionOwned: false,
          includeUntrackedFiles: true,
          includeStaleThumbnails: true,
          includeDbRows: true,
          userId: null,
        }),
      ).toThrow(/Required table "messages" is missing/);
    } finally {
      db.close();
    }
  });

  test("runCleanupCli executes dry-run without mutating WAL DB and deletes on --apply", () => {
    const { dataDir, imagesDir, db } = createDisposableFixture();
    const orphanId = "40000000-0000-4000-8000-000000000001";
    seedUser(db, "u1");
    seedImage(db, imagesDir, { id: orphanId, userId: "u1" });
    db.close();

    // Capture console output for dry-run JSON verification
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.join(" "));
    try {
      const dryExit = runCleanupCli(["--data-dir", dataDir, "--min-age-minutes", "0", "--json"]);
      expect(dryExit).toBe(0);
      const parsed = JSON.parse(logs.join("\n"));
      expect(parsed.mode).toBe("dry-run");
      expect(parsed.scan.totals.orphanDbRows).toBe(1);
      expect(existsSync(join(imagesDir, `${orphanId}.png`))).toBe(true);

      logs.length = 0;
      const applyExit = runCleanupCli(["--data-dir", dataDir, "--min-age-minutes", "0", "--apply", "--json"]);
      expect(applyExit).toBe(0);
      const appliedParsed = JSON.parse(logs.join("\n"));
      expect(appliedParsed.mode).toBe("apply");
      expect(appliedParsed.applied.deletedDbRows).toBe(1);
      expect(appliedParsed.applied.deletedFiles).toBe(1);
      expect(existsSync(join(imagesDir, `${orphanId}.png`))).toBe(false);
    } finally {
      console.log = origLog;
    }
  });
});
