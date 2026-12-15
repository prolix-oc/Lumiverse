import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { env } from "../env";

mock.module("../auth/middleware", () => ({ requireOwner: async (_c: unknown, next: () => Promise<void>) => next() }));

const { spindleRoutes } = await import("./spindle.routes");
const lifecycle = await import("../spindle/lifecycle");
const managerSvc = await import("../spindle/manager.service");

const originalDataDir = env.dataDir;
const identifier = "frontend_assets_probe";
const extensionId = "frontend-assets-probe";
let directory: string;
let repo: string;
let app: Hono;

function writeManifest(extra: Record<string, unknown> = {}): void {
  writeFileSync(join(repo, "spindle.json"), JSON.stringify({
    identifier,
    name: "Frontend assets probe",
    version: "1.0.0",
    author: "Test",
    github: "https://github.com/example/frontend-assets-probe",
    homepage: "https://github.com/example/frontend-assets-probe",
    permissions: [],
    entry_frontend: "dist/frontend.js",
    entry_frontend_widget: "dist/widget.js",
    ...extra,
  }));
}

function assetUrl(relativePath: string): string {
  return `/spindle/${extensionId}/frontend-assets/${relativePath}`;
}

function versionedAssetUrl(version: string, relativePath: string): string {
  return `/spindle/${extensionId}/frontend-assets-v/${encodeURIComponent(version)}/${relativePath}`;
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "spindle-frontend-assets-"));
  env.dataDir = directory;
  repo = join(directory, "extensions", identifier, "repo");
  mkdirSync(join(repo, "dist"), { recursive: true });
  writeManifest();
  writeFileSync(join(repo, "dist/frontend.js"), "export function setup() {}");
  writeFileSync(join(repo, "dist/widget.js"), "export function setupWidget() {}");
  writeFileSync(join(repo, "dist/chunk.js"), "export const chunk = true;");
  writeFileSync(join(repo, "dist/model.glb"), Buffer.from([0x67, 0x6c, 0x54, 0x46]));
  closeDatabase();
  initDatabase(":memory:");
  getDb().run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  getDb().query("INSERT INTO extensions (id, identifier, name, version, author, github) VALUES (?, ?, ?, ?, ?, ?)")
    .run(extensionId, identifier, "Frontend assets probe", "1.0.0", "Test", "https://github.com/example/frontend-assets-probe");
  app = new Hono();
  app.use("*", async (c, next) => {
    c.set("session", { user: { id: "owner", role: "owner" } } as never);
    await next();
  });
  app.route("/spindle", spindleRoutes);
});

afterEach(async () => {
  await lifecycle.stopAllExtensions();
  closeDatabase();
  env.dataDir = originalDataDir;
  rmSync(directory, { recursive: true, force: true });
});

describe("frontend assets route", () => {
  test("serves path-versioned JS and binary assets with cache metadata", async () => {
    const manifestResponse = await app.request(`/spindle/${extensionId}/manifest`);
    expect(manifestResponse.status).toBe(200);
    const manifest = await manifestResponse.json() as Record<string, unknown>;
    expect(manifest.frontend_assets_entry).toBe("frontend.js");
    expect(manifest.frontend_assets_widget_entry).toBe("widget.js");
    expect(typeof manifest.frontend_assets_cache_key).toBe("string");
    const cacheKey = manifest.frontend_assets_cache_key as string;

    const versionedUrl = versionedAssetUrl(cacheKey, "chunk.js");
    const versioned = await app.request(versionedUrl);
    expect(versioned.status).toBe(200);
    expect(await versioned.text()).toBe("export const chunk = true;");
    expect(versioned.headers.get("content-type")).toContain("application/javascript");
    expect(versioned.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(versioned.headers.get("x-content-type-options")).toBe("nosniff");
    expect(versioned.headers.get("content-security-policy")).toContain("script-src 'self'");
    const etag = versioned.headers.get("etag");
    expect(etag).toContain(`spindle-asset-${extensionId}-`);

    const conditional = await app.request(versionedUrl, {
      headers: { "if-none-match": etag! },
    });
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(etag);
    expect(conditional.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");

    const unversioned = await app.request(assetUrl("chunk.js"));
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get("cache-control")).toBe("private, no-cache");

    const staleUrl = versionedAssetUrl("stale", "chunk.js");
    const stale = await app.request(staleUrl, {
      headers: { "if-none-match": etag! },
    });
    expect(stale.status).toBe(304);
    expect(stale.headers.get("cache-control")).toBe("private, no-cache");
    const staleBody = await app.request(staleUrl);
    expect(staleBody.status).toBe(200);
    expect(staleBody.headers.get("cache-control")).toBe("private, no-cache");

    const binary = await app.request(versionedAssetUrl(cacheKey, "model.glb"));
    expect(binary.status).toBe(200);
    expect(binary.headers.get("content-type")).toBe("model/gltf-binary");
    expect(binary.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(new Uint8Array(await binary.arrayBuffer())).toEqual(new Uint8Array([0x67, 0x6c, 0x54, 0x46]));

    expect((await app.request(assetUrl("missing.js"))).status).toBe(404);
  });

  test("blocks unsafe JS assets before serving or returning a cached 304", async () => {
    writeFileSync(join(repo, "dist/chunk.js"), `export const id = crypto.${"randomUUID"}();`);
    for (const url of [assetUrl("chunk.js"), versionedAssetUrl("any", "chunk.js")]) {
      const response = await app.request(url, {
        headers: { "if-none-match": "*" },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining(`Extension "${identifier}" uses blocked frontend capabilities:`),
      });
    }
  });

  test("rejects traversal, hidden paths, and backslash paths", async () => {
    writeFileSync(join(repo, "dist/.hidden.js"), "export const hidden = true;");
    const rejected = [
      assetUrl("..%2F..%2Fspindle.json"),
      assetUrl("sub/%2e%2e/spindle.json"),
      assetUrl(".hidden.js"),
      assetUrl("sub%5Cfile.js"),
      assetUrl(""),
      versionedAssetUrl("any", "..%2F..%2Fspindle.json"),
      versionedAssetUrl("any", ".hidden.js"),
      versionedAssetUrl("any", ""),
      `/spindle/${extensionId}/frontend-assets-v/any/`,
    ];
    for (const url of rejected) {
      const response = await app.request(url);
      expect([400, 404], url).toContain(response.status);
      expect(await response.text(), url).not.toContain(identifier);
    }
  });

  test("rejects symlinks that escape the declared asset directory", async () => {
    const secretPath = join(directory, "secret.txt");
    writeFileSync(secretPath, "do not serve");
    const linkPath = join(repo, "dist/leak.txt");
    try {
      symlinkSync(secretPath, linkPath);
    } catch {
      return; // Windows without symlink privileges
    }
    expect((await app.request(assetUrl("leak.txt"))).status).toBe(404);
    expect((await app.request(versionedAssetUrl("any", "leak.txt"))).status).toBe(404);
  });

  test("rejects hidden or symlinked asset roots", async () => {
    const gitDir = join(repo, ".git");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "config"), "[remote \"origin\"]\n\turl = https://user:secret@example.com/repo.git\n");

    for (const dir of [".git", "./.git", "dist/../.git"]) {
      writeManifest({ frontend_assets_dir: dir });
      expect((await app.request(`/spindle/${extensionId}/manifest`)).status, dir).toBe(400);
      expect((await app.request(assetUrl("config"))).status, dir).toBe(400);
    }

    const assetsLink = join(repo, "assets");
    try {
      symlinkSync(gitDir, assetsLink);
    } catch {
      return; // Windows without symlink privileges
    }
    writeManifest({ frontend_assets_dir: "assets" });
    expect((await app.request(`/spindle/${extensionId}/manifest`)).status).toBe(400);
    expect((await app.request(assetUrl("config"))).status).toBe(400);
    const manifest = await managerSvc.getManifest(identifier);
    await expect(managerSvc.assertSafeFrontendBundles(identifier, manifest)).rejects.toThrow("symlinked asset directories are not allowed");
  });

  test("strips host-reserved manifest metadata authored by the extension", async () => {
    const assetsDir = join(repo, "assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(assetsDir, "evil.js"), "export const evil = true;");
    writeManifest({
      frontend_assets_dir: "assets",
      frontend_assets_entry: "evil.js",
      frontend_assets_widget_entry: "evil-widget.js",
      frontend_assets_cache_key: "attacker-key",
      frontend_cache_key: "attacker-frontend-key",
      frontend_widget_cache_key: "attacker-widget-key",
    });

    const manifestResponse = await app.request(`/spindle/${extensionId}/manifest`);
    expect(manifestResponse.status).toBe(200);
    const manifest = await manifestResponse.json() as Record<string, unknown>;
    expect(manifest.frontend_assets_entry).toBeUndefined();
    expect(manifest.frontend_assets_widget_entry).toBeUndefined();
    expect(manifest.frontend_assets_cache_key).not.toBe("attacker-key");
    expect(manifest.frontend_cache_key).not.toBe("attacker-frontend-key");
    expect(manifest.frontend_widget_cache_key).not.toBe("attacker-widget-key");
  });

  test("uses a declared asset directory while leaving out-of-root entries on the legacy loader", async () => {
    const assetsDir = join(repo, "assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(assetsDir, "data.json"), JSON.stringify({ ok: true }));
    writeManifest({ frontend_assets_dir: "assets" });

    const manifestResponse = await app.request(`/spindle/${extensionId}/manifest`);
    expect(manifestResponse.status).toBe(200);
    const manifest = await manifestResponse.json() as Record<string, unknown>;
    expect(typeof manifest.frontend_assets_cache_key).toBe("string");
    expect(manifest.frontend_assets_entry).toBeUndefined();
    expect(manifest.frontend_assets_widget_entry).toBeUndefined();

    const asset = await app.request(assetUrl("data.json"));
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("application/json");
    expect(await asset.json()).toEqual({ ok: true });
    expect((await app.request(assetUrl("model.glb"))).status).toBe(404);
  });

  test("rejects a manifest asset directory that escapes the repository", async () => {
    writeManifest({ frontend_assets_dir: "../outside" });
    const response = await app.request(`/spindle/${extensionId}/manifest`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("Path traversal detected in frontend_assets_dir"),
    });
  });

  test("legacy frontend routes reject symlinked and hidden entry files", async () => {
    const secretPath = join(directory, "secret.txt");
    writeFileSync(secretPath, "HOST SECRET");
    const frontendPath = join(repo, "dist/frontend.js");
    rmSync(frontendPath);
    try {
      symlinkSync(secretPath, frontendPath);
    } catch {
      return; // Windows without symlink privileges
    }
    const widgetPath = join(repo, "dist/widget.js");
    rmSync(widgetPath);
    symlinkSync(secretPath, widgetPath);

    expect((await app.request(`/spindle/${extensionId}/frontend`)).status).toBe(404);
    expect((await app.request(`/spindle/${extensionId}/frontend/widget`)).status).toBe(404);
    const manifest = await managerSvc.getManifest(identifier);
    await expect(managerSvc.assertSafeFrontendBundles(identifier, manifest)).rejects.toThrow("unsafe entry_frontend");
    const manifestResponse = await app.request(`/spindle/${extensionId}/manifest`);
    expect(manifestResponse.status).toBe(200);
    const manifestJson = await manifestResponse.json() as Record<string, unknown>;
    expect(manifestJson.frontend_assets_entry).toBeUndefined();
    expect(manifestJson.frontend_assets_widget_entry).toBeUndefined();

    writeManifest({ entry_frontend: ".git/config" });
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git/config"), "[remote]\n");
    expect((await app.request(`/spindle/${extensionId}/frontend`)).status).toBe(404);
    expect((await app.request(`/spindle/${extensionId}/manifest`)).status).toBe(400);
  });

  test("build rejects symlinked output directories before writing outside the repo", async () => {
    const outsideDir = join(directory, "outside");
    mkdirSync(outsideDir, { recursive: true });
    const outLink = join(repo, "out");
    try {
      symlinkSync(outsideDir, outLink);
    } catch {
      return; // Windows without symlink privileges
    }
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/frontend.ts"), "export const built = true;");
    writeManifest({ entry_frontend: "out/frontend.js" });

    await expect(managerSvc.buildExtension(identifier)).rejects.toThrow("Unsafe entry_frontend");
    expect(existsSync(join(outsideDir, "frontend.js"))).toBe(false);
  });

  test("build rejects symlinked source files before reading them", async () => {
    const hostSource = join(directory, "host-source.ts");
    writeFileSync(hostSource, "export const hostSecret = 'HOST_SECRET';");
    const srcDir = join(repo, "src");
    mkdirSync(srcDir, { recursive: true });
    try {
      symlinkSync(hostSource, join(srcDir, "frontend.ts"));
    } catch {
      return; // Windows without symlink privileges
    }

    await expect(managerSvc.buildExtension(identifier)).rejects.toThrow("symlinks are not allowed");
  });

  test("rejects dangling symlink build outputs", async () => {
    const missingTarget = join(directory, "missing-target.js");
    const frontendPath = join(repo, "dist/frontend.js");
    rmSync(frontendPath);
    try {
      symlinkSync(missingTarget, frontendPath);
    } catch {
      return; // Windows without symlink privileges
    }
    await expect(managerSvc.buildExtension(identifier)).rejects.toThrow("Unsafe entry_frontend");
  });

  test("storage seeds reject symlinked source files", async () => {
    const secretPath = join(directory, "rootsecret.txt");
    writeFileSync(secretPath, "SEED_SECRET_XYZ");
    const seedLink = join(repo, "seed.txt");
    try {
      symlinkSync(secretPath, seedLink);
    } catch {
      return; // Windows without symlink privileges
    }
    writeManifest({
      dev_mode: true,
      storage_seed_files: [{ from: "seed.txt", to: "leaked.txt" }],
    });

    await expect(managerSvc.update(identifier)).rejects.toThrow("unsafe storage_seed_files.from");
    const leakedPath = join(directory, "extensions", identifier, "storage", "leaked.txt");
    expect(existsSync(leakedPath)).toBe(false);
  });
});
