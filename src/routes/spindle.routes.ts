import { Hono, type Context } from "hono";
import { requireOwner } from "../auth/middleware";
import { verifyPassword } from "../crypto/password";
import { rateLimit } from "../middleware/rate-limit";
import { getDb } from "../db/connection";
import * as managerSvc from "../spindle/manager.service";
import { PRIVILEGED_PERMISSIONS } from "../spindle/manager.service";
import * as bulkUpdateSvc from "../spindle/bulk-update.service";
import * as updateCheckSvc from "../spindle/update-check.service";
import type { ExtensionInfo } from "lumiverse-spindle-types";
import * as lifecycle from "../spindle/lifecycle";
import { toolRegistry } from "../spindle/tool-registry";
import {
  getEphemeralPoolOverview,
  getEphemeralPoolConfig,
  updateEphemeralPoolConfig,
} from "../spindle/ephemeral-pool.service";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { ifNoneMatchSatisfies } from "../utils/http-cache";
import { getFrontendRuntimeCapabilities } from "../spindle/frontend-runtime-capabilities";
import { reportLibraryRemovalToAll } from "../illarin/extensions";
import { acknowledgesNativeRunners, NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";
import { stopNativeRunnersForInstallation } from "../spindle/worker-host-native-runners";

const app = new Hono();

const FRONTEND_BUNDLE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; upgrade-insecure-requests;";
const FRONTEND_ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

function readFrontendAssetRequest(c: Context, versioned: boolean): { version?: string; path: string } | null {
  const pathname = new URL(c.req.url).pathname;
  if (versioned) {
    const marker = "/frontend-assets-v/";
    const markerIndex = pathname.indexOf(marker);
    if (markerIndex < 0) return null;
    const rest = pathname.slice(markerIndex + marker.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return null;
    const versionRaw = rest.slice(0, slash);
    const pathRaw = rest.slice(slash + 1);
    if (!pathRaw) return null;
    try {
      const version = decodeURIComponent(versionRaw);
      const path = decodeURIComponent(pathRaw);
      if (!version) return null;
      return { version, path };
    } catch {
      return null;
    }
  }
  const marker = "/frontend-assets/";
  const markerIndex = pathname.indexOf(marker);
  if (markerIndex < 0) return null;
  const encoded = pathname.slice(markerIndex + marker.length);
  if (!encoded) return null;
  try {
    return { path: decodeURIComponent(encoded) };
  } catch {
    return null;
  }
}

function getViewer(c: any): { userId: string; role: string } {
  const session = c.get("session");
  return {
    userId: session?.user?.id || "",
    role: session?.user?.role || "user",
  };
}

async function getVisibleExtension(c: any, id: string | undefined): Promise<ExtensionInfo | null> {
  if (!id) return null;
  const viewer = getViewer(c);
  return managerSvc.getExtensionForUser(id, viewer.userId, viewer.role);
}

function canManageExtension(c: any, ext: ExtensionInfo): boolean {
  const viewer = getViewer(c);
  return managerSvc.canManageExtension(ext, viewer.userId, viewer.role);
}

// GET /api/v1/spindle — List all extensions with status + viewer privilege
app.get("/", async (c) => {
  const viewer = getViewer(c);
  const extensions = (await managerSvc.listForUser(viewer.userId, viewer.role)).map((ext) => ({
    ...ext,
    frontend_runtime_capabilities: getFrontendRuntimeCapabilities(ext.id),
    status: lifecycle.isRunning(ext.id)
      ? "running"
      : ext.enabled
        ? "stopped"
        : "stopped",
  }));
  const isPrivileged = viewer.role === "owner" || viewer.role === "admin";
  return c.json({ extensions, isPrivileged });
});

// GET /api/v1/spindle/updates — Return the cached update set filtered to
// extensions the current viewer is allowed to manage.
app.get("/updates", async (c) => {
  const viewer = getViewer(c);
  const manageableIds = new Set(
    managerSvc.getManageableExtensionIdsForUser(viewer.userId, viewer.role)
  );
  const snapshot = updateCheckSvc.getExtensionUpdateSnapshot();
  return c.json({
    ...snapshot,
    updates: snapshot.updates.filter((update) =>
      manageableIds.has(update.extensionId)
    ),
  });
});

// GET /api/v1/spindle/ephemeral/overview — Admin overview with reservations
app.get("/ephemeral/overview", requireOwner, async (c) => {
  return c.json(await getEphemeralPoolOverview({ includeReservations: true }));
});

// GET /api/v1/spindle/ephemeral/overview/me — User-facing pool overview
app.get("/ephemeral/overview/me", async (c) => {
  const viewer = getViewer(c);
  const overview = await getEphemeralPoolOverview({ includeReservations: false });
  const visibleIds = new Set(
    (await managerSvc.listForUser(viewer.userId, viewer.role)).map((ext) => ext.id)
  );
  const visibleExtensions = overview.extensions.filter((row) =>
    visibleIds.has(row.extensionId)
  );

  const visibleUsedBytes = visibleExtensions.reduce((sum, row) => sum + row.usedBytes, 0);
  const visibleReservedBytes = visibleExtensions.reduce(
    (sum, row) => sum + row.reservedBytes,
    0
  );

  return c.json({
    role: viewer.role,
    canEditPools: viewer.role === "owner" || viewer.role === "admin",
    global: {
      maxBytes: overview.global.maxBytes,
      usedBytes: visibleUsedBytes,
      reservedBytes: visibleReservedBytes,
      availableBytes: Math.max(
        0,
        overview.global.maxBytes - visibleUsedBytes - visibleReservedBytes
      ),
    },
    extensions: visibleExtensions,
  });
});

// GET /api/v1/spindle/ephemeral/config — Effective pool config
app.get("/ephemeral/config", requireOwner, async (c) => {
  return c.json(await getEphemeralPoolConfig());
});

// Re-auth gate before scrypt-verifying the owner password — bound how often
// a single client can drive scrypt work even when authenticated.
const ephemeralReauthLimiter = rateLimit({
  bucket: "spindle-ephemeral-reauth",
  max: 5,
  windowMs: 5 * 60 * 1000,
  message: "Too many configuration attempts. Try again later.",
});

// PUT /api/v1/spindle/ephemeral/config — Update pool config (credential-gated)
app.put("/ephemeral/config", requireOwner, ephemeralReauthLimiter, async (c) => {
  try {
    const body = await c.req.json();
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const password = typeof body.password === "string" ? body.password : "";
    if (!password) {
      return c.json({ error: "Invalid credentials" }, 403);
    }

    // Verify against the owner's hashed password in the account table
    const session = c.get("session");
    const account = getDb()
      .query('SELECT password FROM account WHERE userId = ? AND providerId = ?')
      .get(session.user.id, "credential") as { password: string } | null;

    if (!account) {
      return c.json({ error: "Invalid credentials" }, 403);
    }

    const valid = await verifyPassword({ hash: account.password, password });
    if (!valid) {
      return c.json({ error: "Invalid credentials" }, 403);
    }

    const next = await updateEphemeralPoolConfig({
      globalMaxBytes: body.globalMaxBytes,
      extensionDefaultMaxBytes: body.extensionDefaultMaxBytes,
      extensionMaxOverrides: body.extensionMaxOverrides,
      reservationTtlMs: body.reservationTtlMs,
    });

    return c.json(next);
  } catch (err: any) {
    return c.json({ error: err.message || "Failed to update config" }, 400);
  }
});

// POST /api/v1/spindle/branches — List branches from a remote GitHub URL (pre-install)
app.post("/branches", requireOwner, async (c) => {
  try {
    const body = await c.req.json();
    if (!body.github_url) {
      return c.json({ error: "github_url is required" }, 400);
    }
    const branches = managerSvc.listRemoteBranches(body.github_url);
    return c.json({ branches });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/install — Install from GitHub URL (admin/owner only)
app.post("/install", requireOwner, async (c) => {
  const viewer = getViewer(c);
  if (!viewer.userId) {
    return c.json({ error: "Unable to resolve user identity" }, 401);
  }

  try {
    const body = await c.req.json();
    if (!body.github_url) {
      return c.json({ error: "github_url is required" }, 400);
    }

    const requestedScope =
      typeof body.scope === "string" && body.scope.trim() ? body.scope.trim() : "";
    const installScope = requestedScope === "user" ? "user" : "operator";
    const installedByUserId =
      installScope === "user"
        ? (typeof body.user_id === "string" && body.user_id.trim() ? body.user_id.trim() : viewer.userId)
        : null;
    const branch =
      typeof body.branch === "string" && body.branch.trim() ? body.branch.trim() : null;

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      operation: "installing",
      name: body.github_url,
    });

    const ext = await managerSvc.install(body.github_url, {
      installScope,
      installedByUserId,
      branch,
    });
    updateCheckSvc.clearCachedExtensionUpdate(ext.id);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "installed",
      name: ext.name,
    });

    return c.json(ext, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/import-local — Import extensions from local extensions dir
app.post("/import-local", requireOwner, async (c) => {
  try {
    const result = await managerSvc.importLocalExtensions();
    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/update-all — Remote reset + rebuild every extension the
// caller can manage, sequentially, in a background task. Returns immediately
// (HTTP 202). Progress streams via SPINDLE_BULK_UPDATE_PROGRESS / _COMPLETE
// WS events; per-extension status streams via SPINDLE_EXTENSION_STATUS.
app.post("/update-all", requireOwner, async (c) => {
  try {
    const viewer = getViewer(c);
    if (!viewer.userId) {
      return c.json({ error: "Unable to resolve user identity" }, 401);
    }
    const isPrivileged = viewer.role === "owner" || viewer.role === "admin";
    const result = await bulkUpdateSvc.updateAllExtensions({
      userId: viewer.userId,
      isPrivileged,
    });
    return c.json({ started: true, total: result.total }, 202);
  } catch (err: any) {
    const msg = err?.message || "Failed to start bulk update";
    const status = msg.includes("already running") ? 409 : 400;
    return c.json({ error: msg }, status);
  }
});

// POST /api/v1/spindle/:id/update — Remote reset + rebuild.
// Owner-only because a rebuild runs `bun install` (dependency lifecycle
// scripts) and restarts the backend bundle from repository content — whoever
// controls the branch controls server-side code execution. Install is already
// owner-only; mutating the code supply chain must match.
app.post("/:id/update", requireOwner, async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);
    if (ext.metadata?.illarin) return c.json({ error: "Illarin extensions update through Illarin sends, not Git" }, 400);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "updating",
      name: ext.name,
    });

    // Stop if running
    if (lifecycle.isRunning(ext.id)) {
      await lifecycle.stopExtension(ext.id);
      await lifecycle.settleRuntimeBoundary();
    }

    await managerSvc.update(ext.identifier);
    updateCheckSvc.clearCachedExtensionUpdate(ext.id);
    await lifecycle.settleRuntimeBoundary();

    // Restart if was enabled
    if (ext.enabled) {
      await lifecycle.startExtension(ext.id);
    }

    // Re-fetch so the returned status reflects the post-restart state
    const finalExt = await managerSvc.getExtension(ext.id);
    const result = finalExt ?? ext;

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "updated",
      name: ext.name,
    });

    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// DELETE /api/v1/spindle/:id — Remove extension
app.delete("/:id", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "removing",
      name: ext.name,
    });

    // Stop if running
    if (lifecycle.isRunning(ext.id)) {
      await lifecycle.stopExtension(ext.id);
    }

    managerSvc.remove(ext.identifier);
    await stopNativeRunnersForInstallation(ext.id, "Extension removed");
    updateCheckSvc.clearCachedExtensionUpdate(ext.id);
    const source = ext.metadata?.illarin as { workId?: string; assetId?: string } | undefined;
    const workId = source?.workId ?? source?.assetId;
    if (workId) void reportLibraryRemovalToAll(workId);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "removed",
      name: ext.name,
    });

    return c.json({ success: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/:id/enable — Enable + start worker (admin/owner only)
app.post("/:id/enable", requireOwner, async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);

    const source = ext.metadata?.illarin as { permissionsApproved?: boolean } | undefined;
    const firstRun = source?.permissionsApproved === false;
    if (firstRun) {
      const body = await c.req.json().catch(() => null) as { approved_permissions?: unknown; acknowledged_permissions?: unknown } | null;
      const approved = body?.approved_permissions;
      const acknowledgesNative = acknowledgesNativeRunners(body?.acknowledged_permissions);
      const approvesNative = Array.isArray(approved) && approved.includes(NATIVE_RUNNER_PERMISSION);
      const expected: string[] = ext.permissions.filter((permission: string) => permission !== NATIVE_RUNNER_PERMISSION || approvesNative);
      if (!Array.isArray(approved) ||
          approved.length !== expected.length ||
          !expected.every(permission => approved.includes(permission))) {
        return c.json({ error: "Review the extension's requested permissions before its first run" }, 400);
      }
      if (approvesNative && !acknowledgesNative) return c.json({ error: "Review and explicitly approve the native runner permission" }, 400);
      getDb().transaction(() => {
        for (const permission of expected) managerSvc.grantPermission(ext.identifier, permission, undefined, acknowledgesNative);
        managerSvc.setMetadataEntry(ext.identifier, "illarin", { ...source, permissionsApproved: true });
      })();
    }

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "enabling",
      name: ext.name,
    });

    managerSvc.enable(ext.identifier);
    void updateCheckSvc.refreshExtensionUpdate(ext.id);
    await lifecycle.startExtension(ext.id);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "enabled",
      name: ext.name,
    });

    return c.json({ success: true, ...(firstRun ? { granted: managerSvc.getGrantedPermissions(ext.identifier) } : {}) });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/:id/disable — Disable + stop worker
app.post("/:id/disable", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "disabling",
      name: ext.name,
    });

    if (lifecycle.isRunning(ext.id)) {
      await lifecycle.stopExtension(ext.id);
    }
    managerSvc.disable(ext.identifier);
    await stopNativeRunnersForInstallation(ext.id, "Extension disabled");
    updateCheckSvc.clearCachedExtensionUpdate(ext.id);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "disabled",
      name: ext.name,
    });

    return c.json({ success: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/:id/restart — Restart worker (stop + start)
app.post("/:id/restart", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);

    if (!ext.enabled) return c.json({ error: "Extension is not enabled" }, 400);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "restarting",
      name: ext.name,
    });

    await lifecycle.restartExtension(ext.id);

    eventBus.emit(EventType.SPINDLE_EXTENSION_STATUS, {
      extensionId: ext.id,
      operation: "restarted",
      name: ext.name,
    });

    return c.json({ success: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /api/v1/spindle/:id/permissions — Get requested + granted permissions
app.get("/:id/permissions", async (c) => {
  const ext = await getVisibleExtension(c, c.req.param("id"));
  if (!ext) return c.json({ error: "Not found" }, 404);

  return c.json({
    requested: ext.permissions,
    granted: ext.granted_permissions,
  });
});

// POST /api/v1/spindle/:id/permissions — Grant/revoke permissions
app.post("/:id/permissions", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);

    const body = await c.req.json();
    const viewer = getViewer(c);
    const isPrivileged = viewer.role === "owner" || viewer.role === "admin";

    const grant: string[] = body.grant ?? [];
    const revoke: string[] = body.revoke ?? [];
    if (!Array.isArray(grant) || !Array.isArray(revoke)
      || !grant.every(permission => typeof permission === "string") || !revoke.every(permission => typeof permission === "string")) {
      return c.json({ error: "grant and revoke must be arrays of permission names" }, 400);
    }
    const acknowledgesNative = acknowledgesNativeRunners(body.acknowledged_permissions);
    if (grant.length > 0) {
      const privilegedRequested = grant.filter((p) => PRIVILEGED_PERMISSIONS.has(p));
      if (privilegedRequested.length > 0 && !isPrivileged) {
        return c.json({
          error: `These permissions require admin approval: ${privilegedRequested.join(", ")}`,
        }, 403);
      }
      if (grant.includes(NATIVE_RUNNER_PERMISSION) && !acknowledgesNative) {
        return c.json({ error: "Review and explicitly approve the native runner permission" }, 400);
      }
      if (grant.includes(NATIVE_RUNNER_PERMISSION) && !(ext.permissions as readonly string[]).includes(NATIVE_RUNNER_PERMISSION)) {
        return c.json({ error: "This extension does not request the native runner permission" }, 400);
      }
    }

    getDb().transaction(() => {
      for (const perm of grant) {
        managerSvc.grantPermission(ext.identifier, perm, undefined, acknowledgesNative);
      }
      for (const perm of revoke) {
        managerSvc.revokePermission(ext.identifier, perm);
      }
    })();
    const allGranted = managerSvc.getGrantedPermissions(ext.identifier);

    // Apply revocations in the same turn as the database update.
    const effectiveGrants = new Set<string>(allGranted);
    for (const perm of new Set([...revoke, ...grant])) {
      lifecycle.notifyPermissionChanged(ext.id, perm, effectiveGrants.has(perm), allGranted);
    }
    if (revoke.includes(NATIVE_RUNNER_PERMISSION)) await stopNativeRunnersForInstallation(ext.id, "Native runner permission revoked");

    return c.json({
      requested: ext.permissions,
      granted: allGranted,
    });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /api/v1/spindle/:id/manifest — Get parsed spindle.json
app.get("/:id/manifest", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);

    const manifest = await managerSvc.getManifest(ext.identifier);
    const frontendCacheKey = await managerSvc.getFrontendBundleCacheKey(ext.identifier);
    const widgetFrontendCacheKey = await managerSvc.getWidgetFrontendBundleCacheKey(ext.identifier);
    const frontendAssets = await managerSvc.getFrontendAssetsManifestInfo(ext.identifier, manifest);
    return c.json({
      ...manifest,
      ...(frontendCacheKey ? { frontend_cache_key: frontendCacheKey } : {}),
      ...(widgetFrontendCacheKey ? { frontend_widget_cache_key: widgetFrontendCacheKey } : {}),
      ...(frontendAssets ? {
        ...(frontendAssets.cacheKey ? { frontend_assets_cache_key: frontendAssets.cacheKey } : {}),
        ...(frontendAssets.entry ? { frontend_assets_entry: frontendAssets.entry } : {}),
        ...(frontendAssets.widgetEntry ? { frontend_assets_widget_entry: frontendAssets.widgetEntry } : {}),
      } : {}),
    });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /api/v1/spindle/:id/branches — List branches for an installed extension
app.get("/:id/branches", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);

    const result = managerSvc.getBranches(ext.identifier);
    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /api/v1/spindle/:id/switch-branch — Switch to a different branch
app.post("/:id/switch-branch", requireOwner, async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);
    if (!canManageExtension(c, ext)) return c.json({ error: "Forbidden" }, 403);
    if (ext.metadata?.illarin) return c.json({ error: "Illarin extensions cannot switch Git branches" }, 400);

    const body = await c.req.json();
    if (!body.branch || typeof body.branch !== "string") {
      return c.json({ error: "branch is required" }, 400);
    }

    // Stop if running
    if (lifecycle.isRunning(ext.id)) {
      await lifecycle.stopExtension(ext.id);
      await lifecycle.settleRuntimeBoundary();
    }

    await managerSvc.switchBranch(ext.identifier, body.branch);
    updateCheckSvc.clearCachedExtensionUpdate(ext.id);
    await lifecycle.settleRuntimeBoundary();

    // Restart if was enabled
    if (ext.enabled) {
      await lifecycle.startExtension(ext.id);
    }

    // Re-fetch so the returned status reflects the post-restart state
    const finalExt = await managerSvc.getExtension(ext.id);
    const result = finalExt ?? ext;

    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /api/v1/spindle/tools — List all registered tools
app.get("/tools", async (c) => {
  const viewer = getViewer(c);
  const visibleIds = new Set(
    (await managerSvc.listForUser(viewer.userId, viewer.role)).map((ext) => ext.id)
  );
  return c.json(toolRegistry.getTools().filter((tool) => visibleIds.has(tool.extension_id)));
});

async function serveFrontendAsset(c: Context, versionedRoute: boolean): Promise<Response> {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);

    const request = readFrontendAssetRequest(c, versionedRoute);
    if (request === null) {
      return c.json({ error: "Invalid frontend asset path" }, 400);
    }

    const asset = await managerSvc.resolveFrontendAsset(ext.identifier, request.path);
    if (!asset) return c.json({ error: "Not found" }, 404);

    const etag = `"spindle-asset-${ext.id}-${asset.fileCacheKey}"`;
    const versioned = asset.assetsCacheable
      && request.version !== undefined
      && asset.assetsCacheKey !== null
      && request.version === asset.assetsCacheKey;
    const cacheControl = versioned
      ? "private, max-age=31536000, immutable"
      : "private, no-cache";

    if (ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": cacheControl,
        },
      });
    }

    const response = new Response(Bun.file(asset.filePath), {
      headers: {
        "Content-Type": asset.contentType,
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": asset.isJavaScript ? FRONTEND_BUNDLE_CSP : FRONTEND_ASSET_CSP,
      },
    });
    response.headers.set("ETag", etag);
    return response;
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
}

// GET /api/v1/spindle/:id/frontend-assets-v/:version/* — Serve path-versioned assets.
// Path versioning (rather than a query string) ensures relative chunk imports
// inherit the version instead of hitting the browser's module cache from an
// older extension build.
app.get("/:id/frontend-assets-v/:version/*", (c) => serveFrontendAsset(c, true));

// GET /api/v1/spindle/:id/frontend-assets/* — Serve unversioned files under the extension's frontend asset directory
app.get("/:id/frontend-assets/*", (c) => serveFrontendAsset(c, false));

// GET /api/v1/spindle/:id/frontend/widget — Serve the lightweight native-widget bundle
app.get("/:id/frontend/widget", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);

    const bundlePath = await managerSvc.getWidgetFrontendBundlePath(ext.identifier);
    if (!bundlePath || !(await Bun.file(bundlePath).exists())) {
      return c.json({ error: "No widget frontend bundle" }, 404);
    }

    const cacheKey = await managerSvc.getWidgetFrontendBundleCacheKey(ext.identifier);
    const etag = cacheKey ? `"spindle-widget-frontend-${ext.id}-${cacheKey}"` : undefined;
    const versioned = !!cacheKey && c.req.query("v") === cacheKey;
    const cacheControl = versioned
      ? "private, max-age=31536000, immutable"
      : "private, no-cache";

    if (etag && ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": cacheControl,
        },
      });
    }

    const response = new Response(Bun.file(bundlePath), {
      headers: {
        "Content-Type": "application/javascript",
        "Cache-Control": cacheControl,
        "Content-Security-Policy": FRONTEND_BUNDLE_CSP,
      },
    });
    if (etag) response.headers.set("ETag", etag);
    return response;
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /api/v1/spindle/:id/frontend — Serve the extension's frontend bundle
app.get("/:id/frontend", async (c) => {
  try {
    const ext = await getVisibleExtension(c, c.req.param("id"));
    if (!ext) return c.json({ error: "Not found" }, 404);

    const bundlePath = await managerSvc.getFrontendBundlePath(ext.identifier);
    if (!bundlePath || !(await Bun.file(bundlePath).exists())) {
      return c.json({ error: "No frontend bundle" }, 404);
    }

    const cacheKey = await managerSvc.getFrontendBundleCacheKey(ext.identifier);
    const etag = cacheKey ? `"spindle-frontend-${ext.id}-${cacheKey}"` : undefined;
    const versioned = !!cacheKey && c.req.query("v") === cacheKey;
    const cacheControl = versioned
      ? "private, max-age=31536000, immutable"
      : "private, no-cache";

    if (etag && ifNoneMatchSatisfies(c.req.header("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": cacheControl,
        },
      });
    }

    const response = new Response(Bun.file(bundlePath), {
      headers: {
        "Content-Type": "application/javascript",
        "Cache-Control": cacheControl,
        "Content-Security-Policy": FRONTEND_BUNDLE_CSP,
      },
    });
    if (etag) response.headers.set("ETag", etag);
    return response;
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

export { app as spindleRoutes };
