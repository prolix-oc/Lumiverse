import { Glob } from "bun";
import { existsSync } from "node:fs";
import { Hono } from "hono";
import { Buffer } from "node:buffer";
import { resolve, sep } from "node:path";

const docsRoutes = new Hono();

const DOCS_ROOT = resolve(import.meta.dir, "../../user-docs/docs");
const KOREAN_DOCS_ROOT = resolve(import.meta.dir, "../../user-docs/docs-ko");

function docsRoot(language?: string): string {
  return /^ko(?:-|$)/i.test(language ?? "")
    ? KOREAN_DOCS_ROOT
    : DOCS_ROOT;
}

interface GuideCatalogEntry {
  path: string;
  title: string;
  searchText: string;
}

function extractDocumentTitle(
  markdown: string,
  path: string,
): string {
  const frontMatter = markdown.match(
    /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
  );

  if (frontMatter) {
    const titleMatch = frontMatter[1].match(
      /^title:\s*(.+?)\s*$/m,
    );

    if (titleMatch) {
      return titleMatch[1]
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }

  const heading = markdown.match(/^#\s+(.+?)\s*$/m);

  if (heading) {
    return heading[1].trim();
  }

  const filename =
    path.split("/").at(-1)?.replace(/\.md$/i, "") ??
    path;

  return filename
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

// Fall back to the English guide for untranslated documents.
async function buildGuideCatalog(root: string): Promise<GuideCatalogEntry[]> {
  const entries = await scanGuideCatalog(root);
  if (root === DOCS_ROOT) return entries;

  const translatedPaths = new Set(entries.map((entry) => entry.path));
  entries.push(...await scanGuideCatalog(DOCS_ROOT, translatedPaths));
  return entries.sort((a, b) => a.title.localeCompare(b.title, "ko"));
}

async function scanGuideCatalog(
  root: string,
  skipPaths?: ReadonlySet<string>,
): Promise<GuideCatalogEntry[]> {
  const glob = new Glob("**/*.md");
  const entries: GuideCatalogEntry[] = [];

  if (!existsSync(root)) {
    return entries;
  }

  for await (const relativePath of glob.scan({
    cwd: root,
    absolute: false,
  })) {
    const normalizedPath = relativePath.replace(/\\/g, "/");
    if (skipPaths?.has(normalizedPath)) continue;

    const file = Bun.file(
      resolve(root, relativePath),
    );

    const markdown = await file.text();

    entries.push({
      path: normalizedPath,
      searchText: markdown
        .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
        .replace(/!?\[([^\]]*)\]\([^)\r\n]*\)/g, "$1")
        .replace(/\s+/g, " ")
        .trim(),
      title: extractDocumentTitle(
        markdown,
        normalizedPath,
      ),
    });
  }

  return entries.sort((a, b) =>
    a.title.localeCompare(b.title),
  );
}

function resolveDocumentPath(requestPath: string, root: string): string | null {
  const cleanPath = requestPath.replace(/^[/\\]+/, "");

  if (!cleanPath) {
    return null;
  }

  const filePath = resolve(root, cleanPath);

  if (
    filePath !== root &&
    !filePath.startsWith(`${root}${sep}`)
  ) {
    return null;
  }

  return filePath;
}

async function documentResponse(
  requestPath: string,
  root: string,
): Promise<Response> {
  const filePath = resolveDocumentPath(requestPath, root);

  if (!filePath) {
    return Response.json(
      { error: "Invalid document path" },
      { status: 400 },
    );
  }

  let file = Bun.file(filePath);
  let found = await file.exists();

  if (!found && root !== DOCS_ROOT) {
    const fallbackPath = resolveDocumentPath(requestPath, DOCS_ROOT);
    if (fallbackPath) {
      file = Bun.file(fallbackPath);
      found = await file.exists();
    }
  }

  if (!found) {
    return Response.json(
      { error: "Document not found" },
      { status: 404 },
    );
  }

  return new Response(file, {
    headers: {
      "Content-Type":
        file.type || "application/octet-stream",
      "Cache-Control": "no-cache",
    },
  });
}

docsRoutes.get("/catalog", async (c) => {
  const entries = await buildGuideCatalog(docsRoot(c.req.query("lang")));

  return c.json(entries, 200, {
    "Cache-Control": "no-cache",
  });
});

/**
 * Opaque document endpoint used by the in-app guide viewer.
 *
 * Encoding the path keeps document names out of the request URL,
 * avoiding false positives from browser content blockers.
 */
docsRoutes.get("/file/:encoded", async (c) => {
  const encoded = c.req.param("encoded");

  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return c.json(
      { error: "Invalid document key" },
      400,
    );
  }

  const requestPath = Buffer.from(
    encoded,
    "base64url",
  ).toString("utf8");

  if (!requestPath) {
    return c.json(
      { error: "Invalid document key" },
      400,
    );
  }

  return documentResponse(requestPath, docsRoot(c.req.query("lang")));
});

/**
 * Human-readable/raw endpoint.
 *
 * Kept for direct access and debugging.
 */
docsRoutes.get("/*", async (c) => {
  const prefix = "/api/v1/docs/";

  let requestPath: string;

  try {
    requestPath = decodeURIComponent(
      c.req.path.slice(prefix.length),
    );
  } catch {
    return c.json(
      { error: "Invalid document path" },
      400,
    );
  }

  return documentResponse(requestPath, docsRoot(c.req.query("lang")));
});

export { docsRoutes };
