import type { SpindleFrontendAssetsAPI } from 'lumiverse-spindle-types'

const FRONTEND_ASSETS_ENDPOINT = '/api/v1/spindle'

/** Normalize a caller-supplied asset path to a safe, slash-separated relative path. */
export function normalizeFrontendAssetPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new Error('Invalid frontend asset path')
  }
  if (rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/')) {
    throw new Error('Invalid frontend asset path')
  }
  let normalized = rawPath
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  if (!normalized) throw new Error('Invalid frontend asset path')
  const parts = normalized.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) {
      throw new Error('Invalid frontend asset path')
    }
  }
  return parts.join('/')
}

/** Derive the path-version token for an extension's frontend assets. */
export function getFrontendAssetVersion(manifest: { version?: unknown; frontend_assets_cache_key?: unknown }): string {
  const hostKey = typeof manifest.frontend_assets_cache_key === 'string'
    ? manifest.frontend_assets_cache_key.trim()
    : ''
  if (hostKey) return hostKey
  const rawVersion = typeof manifest.version === 'string' ? manifest.version : '0'
  const safeVersion = rawVersion.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || '0'
  return `version-${safeVersion}`
}

/** Build the authenticated URL for an extension frontend asset. */
export function getFrontendAssetUrl(extensionId: string, relativePath: string, cacheKey?: string): string {
  const normalized = normalizeFrontendAssetPath(relativePath)
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/')
  const encodedId = encodeURIComponent(extensionId)
  const version = typeof cacheKey === 'string' && cacheKey.length > 0 ? cacheKey : undefined
  if (version) {
    // Version in the path segment (not the query) so relative imports inside
    // an imported module inherit the version and cannot hit an older module-map entry.
    return `${FRONTEND_ASSETS_ENDPOINT}/${encodedId}/frontend-assets-v/${encodeURIComponent(version)}/${encodedPath}`
  }
  return `${FRONTEND_ASSETS_ENDPOINT}/${encodedId}/frontend-assets/${encodedPath}`
}

/** Return the versioned asset-route URL for an extension entry, or null when the host did not provide asset metadata. */
export function getFrontendAssetModuleUrl(
  extensionId: string,
  assetEntry: string | undefined,
  assetVersion: string | undefined,
): string | null {
  if (!assetEntry || !assetVersion) return null
  try {
    return getFrontendAssetUrl(extensionId, assetEntry, assetVersion)
  } catch {
    return null
  }
}

export interface FrontendAssetsAPIOptions {
  extensionId: string
  cacheKey?: string
  assertActive?: () => void
  importModule: (url: string) => Promise<unknown>
}

/** Create the `ctx.assets` helper exposed to frontend extensions. */
export function createFrontendAssetsAPI(options: FrontendAssetsAPIOptions): SpindleFrontendAssetsAPI {
  const resolveUrl = (relativePath: string): string => {
    options.assertActive?.()
    return getFrontendAssetUrl(options.extensionId, relativePath, options.cacheKey)
  }
  return Object.freeze({
    url(relativePath: string): string {
      return resolveUrl(relativePath)
    },
    async loadModule<T = unknown>(relativePath: string): Promise<T> {
      const url = resolveUrl(relativePath)
      const module = await options.importModule(url)
      options.assertActive?.()
      return module as T
    },
  })
}
