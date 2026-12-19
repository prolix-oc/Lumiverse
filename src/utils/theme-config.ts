import type { SpindleThemeConfiguration as ThemeConfig } from 'lumiverse-spindle-types';

/**
 * Bounds for the Liquid Glass material's overrides.
 *
 * Kept in sync with the frontend's LIQUID_GLASS_CONTROL_LIMITS; the frontend
 * clamps as well, but a stored theme can arrive from a theme pack or an older
 * client, so the shared normalizer has to defend the same range.
 */
const LIQUID_GLASS_CONTROL_RANGES = {
  edgeIntensity: [0, 0.06],
  rimIntensity: [0, 0.3],
  baseIntensity: [0, 0.06],
  edgeDistance: [0.01, 1],
  rimDistance: [0.05, 2],
  baseDistance: [0.01, 1],
  cornerBoost: [0, 0.4],
  rippleEffect: [0, 1],
  blurRadius: [0, 24],
  tintOpacity: [0, 1],
  refraction: [0, 2.5],
  cornerRadius: [0.02, 0.5],
  saturation: [0.5, 2.5],
  specularStrength: [0, 2.5],
  rimStrength: [0, 2.5],
} as const;

export type LiquidGlassControlKey = keyof typeof LIQUID_GLASS_CONTROL_RANGES;

export interface NormalizedLiquidGlassControls {
  [key: string]: number | boolean;
  warp: boolean;
}

export function normalizeLiquidGlassControls(input: unknown): NormalizedLiquidGlassControls | undefined {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const source = input as Record<string, unknown>;
  const result: NormalizedLiquidGlassControls = { warp: source.warp === true };
  let any = source.warp === true || source.warp === false;
  for (const [key, [min, max]] of Object.entries(LIQUID_GLASS_CONTROL_RANGES)) {
    const value = source[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    result[key] = Math.min(max, Math.max(min, value));
    any = true;
  }
  return any ? result : undefined;
}

export const DEFAULT_THEME: ThemeConfig = {
  id: 'lumiverse-purple',
  name: 'Lumiverse Purple',
  mode: 'dark',
  accent: { h: 263, s: 55, l: 65 },
  radiusScale: 1,
  enableGlass: true,
  fontScale: 1,
};

// Older saved themes may omit fields that the renderer requires.
export function normalizeTheme(input: unknown): ThemeConfig | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return null;
  const t = input as Partial<ThemeConfig>;
  // Keep the raw material field out of the spread: it may be a malformed value
  // from an older client or a hand-edited theme pack, and the normalized copy
  // below is the only one that should survive.
  const themeFields = { ...t } as Partial<ThemeConfig> & {
    liquidGlassControls?: unknown;
    floatingChatToolbar?: unknown;
  };
  const rawLiquidGlassControls = themeFields.liquidGlassControls;
  delete themeFields.liquidGlassControls;
  const rawFloatingChatToolbar = themeFields.floatingChatToolbar;
  delete themeFields.floatingChatToolbar;
  const a = t.accent as { h?: unknown; s?: unknown; l?: unknown } | undefined;
  const accentValid =
    !!a && typeof a.h === 'number' && typeof a.s === 'number' && typeof a.l === 'number';
  const desktopBackground = t.desktopBackground;
  const blurIntensity = desktopBackground?.blurIntensity;
  const renderingMode = t.renderingMode;
  const liquidGlassControls = normalizeLiquidGlassControls(rawLiquidGlassControls);

  return {
    ...DEFAULT_THEME,
    ...themeFields,
    accent: accentValid ? (t.accent as ThemeConfig['accent']) : DEFAULT_THEME.accent,
    radiusScale: typeof t.radiusScale === 'number' ? t.radiusScale : DEFAULT_THEME.radiusScale,
    enableGlass: typeof t.enableGlass === 'boolean' ? t.enableGlass : DEFAULT_THEME.enableGlass,
    liquidGlass: typeof t.liquidGlass === 'boolean' ? t.liquidGlass : DEFAULT_THEME.liquidGlass,
    ...(liquidGlassControls ? { liquidGlassControls } : {}),
    ...(typeof rawFloatingChatToolbar === 'boolean'
      ? { floatingChatToolbar: rawFloatingChatToolbar }
      : {}),
    fontScale: typeof t.fontScale === 'number' ? t.fontScale : DEFAULT_THEME.fontScale,
    renderingMode:
      renderingMode === 'efficiency' || renderingMode === 'quality' || renderingMode === 'balanced'
        ? renderingMode
        : 'balanced',
    desktopBackground:
      desktopBackground && typeof desktopBackground.color === 'string'
        ? {
            color: desktopBackground.color,
            ...(typeof desktopBackground.blur === 'boolean' ? { blur: desktopBackground.blur } : {}),
            ...(blurIntensity === 'subtle' || blurIntensity === 'balanced' || blurIntensity === 'strong'
              ? { blurIntensity }
              : {}),
          }
        : undefined,
  };
}
