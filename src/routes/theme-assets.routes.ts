import { Hono } from "hono";
import * as svc from "../services/theme-assets.service";
import { buildThemeArchiveManifest, normalizeThemePack, type ThemePack } from "../utils/theme-pack";
import { appendZipEntry, appendZipFile, preparedZipDownloads, streamZip, zipDownloadResponse } from "../utils/zip-download";

const app = new Hono();

const MAX_THEME_ASSET_UPLOAD_BYTES = 50 * 1024 * 1024;
const themeExports = preparedZipDownloads<ThemePack>("/api/v1/theme-assets/export");
const COMPRESSED_THEME_MIMES = new Set(["image/apng", "image/avif", "image/gif", "image/jpeg", "image/png", "image/webp", "font/woff", "font/woff2"]);

function parseTags(raw: FormDataEntryValue | null): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {}
  return raw.split(",").map((tag) => tag.trim()).filter(Boolean);
}

function applyAssetHeaders(response: Response, mimeType: string, filename: string): void {
  response.headers.set("Cache-Control", "private, max-age=3600");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Content-Type", mimeType || "application/octet-stream");
  response.headers.set("Content-Disposition", `inline; filename="${filename.replace(/\"/g, "")}"`);
  if (mimeType === "image/svg+xml") {
    response.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  }
}

app.get("/", (c) => {
  const userId = c.get("userId");
  const bundleId = c.req.query("bundle_id");
  if (!bundleId) return c.json({ error: "bundle_id query param is required" }, 400);
  try {
    return c.json(svc.listThemeAssets(userId, bundleId));
  } catch (err: any) {
    return c.json({ error: err.message || "Invalid bundle_id" }, 400);
  }
});

app.post("/", async (c) => {
  const userId = c.get("userId");
  const formData = await c.req.formData();
  const file = formData.get("asset") as File | null;
  const bundleId = formData.get("bundle_id");
  const slug = formData.get("slug");
  const metadataRaw = formData.get("metadata");
  if (!file) return c.json({ error: "asset file is required" }, 400);
  if (typeof file.size === "number" && file.size > MAX_THEME_ASSET_UPLOAD_BYTES) {
    return c.json({ error: "Asset too large", maxBytes: MAX_THEME_ASSET_UPLOAD_BYTES }, 413);
  }
  if (typeof bundleId !== "string" || !bundleId.trim()) {
    return c.json({ error: "bundle_id is required" }, 400);
  }

  let metadata: Record<string, unknown> | undefined;
  if (typeof metadataRaw === "string" && metadataRaw.trim()) {
    try {
      const parsed = JSON.parse(metadataRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      return c.json({ error: "metadata must be valid JSON" }, 400);
    }
  }

  try {
    const asset = await svc.createThemeAsset(userId, {
      bundleId,
      file,
      slug: typeof slug === "string" ? slug : undefined,
      tags: parseTags(formData.get("tags")),
      metadata,
    });
    return c.json(asset, 201);
  } catch (err: any) {
    return c.json({ error: err.message || "Failed to upload theme asset" }, 400);
  }
});

app.get("/bundles/:bundleId/*", async (c) => {
  const userId = c.get("userId");
  const bundleId = c.req.param("bundleId");
  const routePrefix = `/api/v1/theme-assets/bundles/${bundleId}/`;
  const slug = c.req.path.startsWith(routePrefix)
    ? decodeURIComponent(c.req.path.slice(routePrefix.length))
    : "";
  if (!slug) return c.json({ error: "Asset slug is required" }, 400);
  try {
    const content = await svc.getThemeAssetContentBySlug(userId, bundleId, slug);
    if (!content) return c.json({ error: "Not found" }, 404);
    const response = new Response(Bun.file(content.filepath));
    applyAssetHeaders(response, content.asset.mime_type, content.asset.original_filename);
    return response;
  } catch (err: any) {
    return c.json({ error: err.message || "Invalid asset slug" }, 400);
  }
});

app.post("/export/prepare", async (c) => {
  const body = await c.req.json<ThemePack>().catch(() => null);
  const normalized = body?.format === 2 ? normalizeThemePack({ ...body, assets: [] }) : null;
  if (!body || !normalized?.components || Array.isArray(normalized.components)) return c.json({ error: "Invalid theme pack" }, 400);
  // Use the authored text in the export. Import normalization has its own field limits.
  const draft = {
    ...normalized,
    name: body.name,
    author: typeof body.author === "string" ? body.author : "",
    description: typeof body.description === "string" ? body.description : "",
    globalCSS: body.globalCSS,
  };
  const filename = (draft.name.toLowerCase().replace(/\s+/g, "-").replace(/[\\/:*?"<>|\x00-\x1F\x7F]/g, "_") || "theme") + ".lumitheme";
  return c.json(themeExports.prepare(c.get("userId"), filename, draft));
});

app.get("/export/:downloadId", async (c) => {
  const userId = c.get("userId");
  const head = c.req.raw.method === "HEAD";
  const prepared = themeExports.get(userId, c.req.param("downloadId"), !head);
  if (!prepared) return c.json({ error: "Export session not found. Prepare the export again." }, 404);
  if (head) return zipDownloadResponse(null, prepared.filename);
  const draft = prepared.input;
  const assets = svc.listThemeAssets(userId, draft.bundleId);
  const sources: svc.StoredAssetContent[] = [];
  for (const asset of assets) {
    c.req.raw.signal.throwIfAborted();
    const content = await svc.getThemeAssetContentById(userId, asset.id);
    if (!content) return c.json({ error: "A theme asset was removed during export. Try exporting again." }, 409);
    sources.push(content);
  }
  const manifest = buildThemeArchiveManifest(draft, sources.map(({ asset }) => ({
    slug: asset.slug,
    originalFilename: asset.original_filename,
    mimeType: asset.mime_type,
    tags: asset.tags,
    metadata: asset.metadata,
  })));
  const stream = streamZip(async (archive, signal) => {
    for (const [index, entry] of manifest.assets.entries()) {
      signal.throwIfAborted();
      if (!await appendZipFile(archive, sources[index].filepath, {
        name: entry.archivePath, store: COMPRESSED_THEME_MIMES.has(entry.mimeType),
      }, signal)) throw new Error("A theme asset was removed during export. Try exporting again.");
    }
    await appendZipEntry(archive, JSON.stringify(manifest, null, 2), { name: "theme.json" }, signal);
  }, { signal: c.req.raw.signal });
  return zipDownloadResponse(stream, prepared.filename);
});

app.get("/:id", (c) => {
  const userId = c.get("userId");
  const asset = svc.getThemeAsset(userId, c.req.param("id"));
  if (!asset) return c.json({ error: "Not found" }, 404);
  return c.json(asset);
});

app.get("/:id/content", async (c) => {
  const userId = c.get("userId");
  const content = await svc.getThemeAssetContentById(userId, c.req.param("id"));
  if (!content) return c.json({ error: "Not found" }, 404);
  const response = new Response(Bun.file(content.filepath));
  applyAssetHeaders(response, content.asset.mime_type, content.asset.original_filename);
  return response;
});

app.patch("/:id", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "Invalid request body" }, 400);
  try {
    const asset = svc.updateThemeAsset(userId, c.req.param("id"), body);
    if (!asset) return c.json({ error: "Not found" }, 404);
    return c.json(asset);
  } catch (err: any) {
    return c.json({ error: err.message || "Failed to update theme asset" }, 400);
  }
});

app.post("/:id/optimize-webp", async (c) => {
  const userId = c.get("userId");
  try {
    const asset = await svc.optimizeThemeAssetToWebp(userId, c.req.param("id"));
    if (!asset) return c.json({ error: "Not found" }, 404);
    return c.json(asset);
  } catch (err: any) {
    return c.json({ error: err.message || "Failed to optimize theme asset" }, 400);
  }
});

app.delete("/:id", (c) => {
  const userId = c.get("userId");
  const deleted = svc.deleteThemeAsset(userId, c.req.param("id"));
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

export { app as themeAssetsRoutes };
