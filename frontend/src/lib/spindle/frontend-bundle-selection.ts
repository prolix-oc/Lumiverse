import type { SpindleManifest } from 'lumiverse-spindle-types'
import { getFrontendAssetVersion } from './frontend-assets'

export type WidgetFrontendManifest = SpindleManifest & {
  entry_frontend_widget?: string
  frontend_cache_key?: string
  frontend_widget_cache_key?: string
  frontend_assets_cache_key?: string
  frontend_assets_entry?: string
  frontend_assets_widget_entry?: string
}

export interface FrontendBundleSelection {
  kind: 'application' | 'widget'
  entry: string
  endpoint: 'frontend' | 'frontend/widget'
  cacheKey?: string
  /** Entry path relative to the extension's frontend assets directory, when host-served. */
  assetEntry?: string
  /** Path-version token inherited by relative chunk imports. */
  assetVersion?: string
}

/** Select the widget bundle only when the manifest explicitly provides one.
 * Legacy extensions keep their existing full-frontend setup path. */
export function selectFrontendBundle(
  manifest: SpindleManifest,
  preferWidgetBundle: boolean,
): FrontendBundleSelection {
  const extended = manifest as WidgetFrontendManifest
  const assetVersion = getFrontendAssetVersion(extended)
  const withAssetEntry = (selection: FrontendBundleSelection, rawAssetEntry: unknown): FrontendBundleSelection => {
    if (typeof rawAssetEntry !== 'string' || rawAssetEntry.trim().length === 0) return selection
    return { ...selection, assetEntry: rawAssetEntry, assetVersion }
  }

  if (
    preferWidgetBundle
    && typeof extended.entry_frontend_widget === 'string'
    && extended.entry_frontend_widget.trim().length > 0
  ) {
    return withAssetEntry({
      kind: 'widget',
      entry: extended.entry_frontend_widget,
      endpoint: 'frontend/widget',
      cacheKey: typeof extended.frontend_widget_cache_key === 'string'
        ? extended.frontend_widget_cache_key
        : undefined,
    }, extended.frontend_assets_widget_entry)
  }

  return withAssetEntry({
    kind: 'application',
    entry: manifest.entry_frontend || 'dist/frontend.js',
    endpoint: 'frontend',
    cacheKey: typeof extended.frontend_cache_key === 'string'
      ? extended.frontend_cache_key
      : undefined,
  }, extended.frontend_assets_entry)
}
