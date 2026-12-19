import { networkInterfaces } from "os";
import { resolve } from "path";
import { parseStrictInteger } from "./utils/strict-integer";

/** Returns all non-internal IPv4 addresses on the machine's LAN interfaces. */
function getLanIPs(): string[] {
  const ips: string[] = [];
  try {
    for (const iface of Object.values(networkInterfaces())) {
      if (!iface) continue;
      for (const addr of iface) {
        if (addr.family === "IPv4" && !addr.internal) ips.push(addr.address);
      }
    }
  } catch { /* ignore — non-critical */ }
  return ips;
}

export const DEFAULT_DISK_WARNING_USAGE_THRESHOLD = 0.9;
export const DEFAULT_DISK_WARNING_MIN_FREE_BYTES = 100 * 1024 * 1024 * 1024;

export type MediaStorageDriver = "local" | "s3";

export interface MediaS3Config {
  bucket: string;
  endpoint: string;
  region: string;
  prefix: string;
  pathStyle: boolean;
  protocol: "http:" | "https:";
  /** Shape S3MediaStorageOptions expects; keeps main.ts a straight hand-off. */
  credentials: { accessKeyId: string; secretAccessKey: string };
}

export interface EnvConfig {
  port: number;
  /** @deprecated Use resolveEncryptionKey() instead. Kept for migration only. */
  encryptionKey: string;
  dataDir: string;
  /**
   * Default disk warning usage threshold as a 0..1 ratio. The warning fires
   * only when this AND diskWarningMinFreeBytes are both crossed.
   */
  diskWarningUsageThreshold: number;
  /** Default absolute free-space floor for low-disk warnings. */
  diskWarningMinFreeBytes: number;
  frontendDir: string;
  /** Where image bytes are durably stored: the local data directory or an S3 bucket. */
  mediaStorageDriver: MediaStorageDriver;
  /** Object-store settings, present only when the driver is `s3`. */
  mediaS3: MediaS3Config | null;
  ownerUsername: string;
  /** @deprecated Only used for legacy migration to owner.credentials. */
  ownerPassword: string;
  authSecret: string;
  trustedOrigins: string[];
  trustedOriginsSet: Set<string>;
  trustAnyOrigin: boolean;
  /**
   * Reverse proxies (IPs or CIDRs) trusted to supply forwarded client IPs and
   * the external auth host/protocol. An empty list disables forwarded trust.
   */
  trustedProxies: string[];
  /** Suppress user custom CSS and component overrides without deleting them. */
  safeThemeMode: boolean;
  spindleEphemeralGlobalMaxBytes: number;
  spindleEphemeralExtensionDefaultMaxBytes: number;
  spindleEphemeralExtensionMaxOverrides: Record<string, number>;
  spindleEphemeralReservationTtlMs: number;
  /** Enable one-time SillyTavern migration at startup (Docker). */
  stMigrate: boolean;
  /** Path to SillyTavern data root inside the container. */
  stPath: string;
  /** SillyTavern user directory name. */
  stTargetUser: string;
  /** What to import: 1=chars, 2=world books, 3=personas, 4=chars+chats, 5=everything. */
  stMigrationTarget: number;
  /** Re-trigger migration even if one already completed. */
  stForceNewMigration: boolean;
  /** Optional Pollinations BYOP app key (publishable pk_...) */
  pollinationsAppKey: string;
  /**
   * Enable SQLite memory-mapped I/O (PRAGMA mmap_size > 0). OFF by default:
   * mmap faults are uncatchable and surface as SIGBUS/SIGSEGV on disk-full,
   * copy-on-write overcommit (APFS/overlayfs), and file truncation. Opt in only
   * on a known-good filesystem with disk headroom. See CLAUDE.md.
   */
  sqliteMmapEnabled: boolean;
  /**
   * Optional environment override for the vector database backend. When
   * `provider` is set, it takes precedence over the owner's stored
   * `vectorStoreConfig` (for headless/Docker self-hosting) and the operator UI
   * renders the connection as read-only. Empty `provider` = use stored config.
   */
  vectorStore: {
    provider: string; // "" | "lancedb" | "qdrant" | "milvus"
    qdrantUrl: string;
    qdrantApiKey: string;
    milvusAddress: string;
    milvusDatabase: string;
    milvusUsername: string;
    milvusPassword: string;
    milvusSsl: boolean;
    milvusConnectTimeoutMs: number | undefined;
    milvusRequestTimeoutMs: number | undefined;
    milvusFlushPolicy: "per_write" | "manual" | undefined;
  };
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseOptionalPositiveIntEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function parseOptionalNonNegativeIntEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}

function parseRatioOrPercentEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  if (parsed <= 1) return parsed;
  if (parsed <= 100) return parsed / 100;
  return fallback;
}

function parseEphemeralOverrides(raw?: string): Record<string, number> {
  if (!raw) return {};
  const out: Record<string, number> = {};
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [identifier, maxRaw] = trimmed.split(":").map((s) => s.trim());
    if (!identifier || !maxRaw) continue;
    const max = parseInt(maxRaw, 10);
    if (!Number.isFinite(max) || max <= 0) continue;
    out[identifier] = max;
  }
  return out;
}

export function loadEnv(): EnvConfig {
  // Validate PORT — out-of-range values used to be silently passed to Bun.serve,
  // which then failed at bind time with a confusing native error.
  const portRaw = process.env.PORT || "7860";
  const port = parseStrictInteger(portRaw);
  if (port === undefined || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${portRaw}": must be an integer in 1..65535`);
  }

  const encryptionKey = process.env.ENCRYPTION_KEY || "";

  // Resolve to absolute path at startup so file operations are immune to
  // CWD changes — critical on Termux where proot/grun wrappers can shift CWD.
  const dataDir = resolve(process.env.DATA_DIR || "./data");
  const diskWarningUsageThreshold = parseRatioOrPercentEnv(
    "LUMIVERSE_DISK_WARNING_USAGE_PERCENT",
    DEFAULT_DISK_WARNING_USAGE_THRESHOLD,
  );
  const diskWarningMinFreeBytes = parsePositiveIntEnv(
    "LUMIVERSE_DISK_WARNING_MIN_FREE_BYTES",
    DEFAULT_DISK_WARNING_MIN_FREE_BYTES,
  );

  const frontendDir = process.env.FRONTEND_DIR || "";

  const mediaStorageRaw = (process.env.MEDIA_STORAGE || "local").trim().toLowerCase();
  if (mediaStorageRaw !== "local" && mediaStorageRaw !== "s3") {
    throw new Error(`Invalid MEDIA_STORAGE "${process.env.MEDIA_STORAGE}": must be "local" or "s3"`);
  }
  const mediaStorageDriver: MediaStorageDriver = mediaStorageRaw;

  const mediaS3: MediaS3Config | null = mediaStorageDriver === "s3"
    ? {
        bucket: process.env.MEDIA_S3_BUCKET || "",
        endpoint: process.env.MEDIA_S3_ENDPOINT || "",
        region: process.env.MEDIA_S3_REGION || "us-east-1",
        prefix: (process.env.MEDIA_S3_PREFIX || "").replace(/^\/+|\/+$/g, ""),
        pathStyle: (process.env.MEDIA_S3_PATH_STYLE || "true").trim().toLowerCase() !== "false",
        protocol: (process.env.MEDIA_S3_PROTOCOL || "https:").trim().toLowerCase() === "http:" ? "http:" : "https:",
        credentials: {
          accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID || "",
          secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY || "",
        },
      }
    : null;

  if (mediaS3) {
    const missing = [
      !mediaS3.bucket && "MEDIA_S3_BUCKET",
      !mediaS3.endpoint && "MEDIA_S3_ENDPOINT",
      !mediaS3.credentials.accessKeyId && "MEDIA_S3_ACCESS_KEY_ID",
      !mediaS3.credentials.secretAccessKey && "MEDIA_S3_SECRET_ACCESS_KEY",
    ].filter((name): name is string => Boolean(name));
    if (missing.length > 0) {
      throw new Error(`MEDIA_STORAGE=s3 needs ${missing.join(", ")}`);
    }
  }

  const ownerUsername = process.env.OWNER_USERNAME || "admin";

  // OWNER_PASSWORD is optional — only used for legacy migration to owner.credentials.
  // New installs use the setup wizard which writes credentials directly.
  const ownerPassword = process.env.OWNER_PASSWORD || "";

  // AUTH_SECRET is optional — if not set, it will be derived from the identity
  // key during initIdentity(). An explicit value takes precedence.
  const authSecret = process.env.AUTH_SECRET || "";

  const trustAnyOrigin = process.env.TRUST_ANY_ORIGIN === "true";
  const safeThemeMode = ["1", "true", "yes", "on"].includes(
    (process.env.LUMIVERSE_SAFE_THEME || "").trim().toLowerCase(),
  );
  const trustedOrigins = process.env.TRUSTED_ORIGINS
    ? process.env.TRUSTED_ORIGINS.split(",").map((o) => o.trim())
    : [
        `http://localhost:${port}`,
        `http://127.0.0.1:${port}`,
        // Auto-include all LAN IPs so host-IP access works out of the box
        // without requiring TRUST_ANY_ORIGIN. The T key in the runner still
        // enables fully-open mode for external / mobile access.
        ...getLanIPs().map((ip) => `http://${ip}:${port}`),
      ];
  const trustedOriginsSet = new Set(trustedOrigins);

  const trustedProxies = (process.env.TRUSTED_PROXIES ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  const spindleEphemeralGlobalMaxBytes = parsePositiveIntEnv(
    "SPINDLE_EPHEMERAL_GLOBAL_MAX_BYTES",
    500 * 1024 * 1024
  );
  const spindleEphemeralExtensionDefaultMaxBytes = parsePositiveIntEnv(
    "SPINDLE_EPHEMERAL_EXTENSION_DEFAULT_MAX_BYTES",
    50 * 1024 * 1024
  );
  const spindleEphemeralReservationTtlMs = parsePositiveIntEnv(
    "SPINDLE_EPHEMERAL_RESERVATION_TTL_MS",
    10 * 60 * 1000
  );
  const spindleEphemeralExtensionMaxOverrides = parseEphemeralOverrides(
    process.env.SPINDLE_EPHEMERAL_EXTENSION_MAX_OVERRIDES
  );

  // SillyTavern migration (Docker one-time import)
  const stMigrate = process.env.LUMIVERSE_ST_MIGRATE === "true";
  const stPath = process.env.SILLYTAVERN_PATH || "./data/SillyTavern";
  const stTargetUser = process.env.SILLYTAVERN_TARGET_USER || "default-user";
  const stMigrationTarget = Math.min(5, Math.max(1, parseInt(process.env.SILLYTAVERN_MIGRATION_TARGET || "5", 10) || 5));
  const stForceNewMigration = process.env.LUMIVERSE_FORCE_NEW_MIGRATION === "true";
  // Publishable BYOP app key default used when no per-instance override is set.
  const pollinationsAppKey = process.env.POLLINATIONS_APP_KEY || "pk_Y3z2ooD6zSWfLdL3";
  // mmap is OFF by default (uncatchable SIGBUS/SIGSEGV risk). Opt in explicitly;
  // the legacy *_DISABLED kill-switch still wins, for back-compat.
  const sqliteMmapEnabled =
    process.env.LUMIVERSE_SQLITE_MMAP_ENABLED === "true" &&
    process.env.LUMIVERSE_SQLITE_MMAP_DISABLED !== "true";

  // Optional vector-store backend override (headless/Docker). When provider is
  // set it wins over the owner's stored vectorStoreConfig. Parsed once here.
  const vectorStore = {
    provider: (process.env.LUMIVERSE_VECTOR_STORE_PROVIDER || "").trim().toLowerCase(),
    qdrantUrl: (process.env.LUMIVERSE_QDRANT_URL || "").trim(),
    qdrantApiKey: process.env.LUMIVERSE_QDRANT_API_KEY || "",
    milvusAddress: (process.env.LUMIVERSE_MILVUS_ADDRESS || "").trim(),
    milvusDatabase: (process.env.LUMIVERSE_MILVUS_DATABASE || "").trim(),
    milvusUsername: process.env.LUMIVERSE_MILVUS_USERNAME || "",
    milvusPassword: process.env.LUMIVERSE_MILVUS_PASSWORD || "",
    milvusSsl: process.env.LUMIVERSE_MILVUS_SSL === "true",
    milvusConnectTimeoutMs: parseOptionalPositiveIntEnv("LUMIVERSE_MILVUS_CONNECT_TIMEOUT_MS"),
    milvusRequestTimeoutMs: parseOptionalNonNegativeIntEnv("LUMIVERSE_MILVUS_REQUEST_TIMEOUT_MS"),
    milvusFlushPolicy: process.env.LUMIVERSE_MILVUS_FLUSH_POLICY === "manual" ? "manual" as const : undefined,
  };

  return {
    port,
    encryptionKey,
    dataDir,
    diskWarningUsageThreshold,
    diskWarningMinFreeBytes,
    frontendDir,
    mediaStorageDriver,
    mediaS3,
    ownerUsername,
    ownerPassword,
    authSecret,
    trustedOrigins,
    trustedOriginsSet,
    trustAnyOrigin,
    trustedProxies,
    safeThemeMode,
    spindleEphemeralGlobalMaxBytes,
    spindleEphemeralExtensionDefaultMaxBytes,
    spindleEphemeralExtensionMaxOverrides,
    spindleEphemeralReservationTtlMs,
    stMigrate,
    stPath,
    stTargetUser,
    stMigrationTarget,
    stForceNewMigration,
    pollinationsAppKey,
    sqliteMmapEnabled,
    vectorStore,
  };
}

export const env = loadEnv();
