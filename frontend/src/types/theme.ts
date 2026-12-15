export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedMode = 'light' | 'dark'
export type RenderingMode = 'efficiency' | 'balanced' | 'quality'

export type BaseColorKey =
  | 'primary'
  | 'secondary'
  | 'background'
  | 'text'
  | 'danger'
  | 'success'
  | 'warning'
  | 'speech'
  | 'thoughts'

export type BaseColors = Partial<Record<BaseColorKey, string>> & {
  /** Internal deep/root surface override; not exposed as a user-facing base color. */
  backgroundDeep?: string
}

export interface CharacterThemeOverlay {
  accent: { h: number; s: number; l: number }
  baseColors: {
    primary?: string
    secondary?: string
    background?: string
    backgroundDeep?: string
    text?: string
  }
  baseColorsLight: {
    primary?: string
    secondary?: string
    background?: string
    backgroundDeep?: string
    text?: string
  }
}

/**
 * The Liquid Glass material's tunable values.
 *
 * The first ten are the reference library's own controls (`controls.js` in
 * `vendor/liquid-glass-js`). `refraction`, `cornerRadius`, `saturation`,
 * `specularStrength`, and `rimStrength` are this port's additions: the lens
 * geometry and the highlight paint the library hard-codes. `warp` is the
 * library's `u_warp`, which enables the base (centre) refraction term.
 */
export interface LiquidGlassControls {
  edgeIntensity: number
  rimIntensity: number
  baseIntensity: number
  edgeDistance: number
  rimDistance: number
  baseDistance: number
  cornerBoost: number
  rippleEffect: number
  blurRadius: number
  tintOpacity: number
  /** Overall multiplier on the lens displacement (1 = as tuned). */
  refraction: number
  /** Lens corner radius as a fraction of the surface (0.02–0.5). */
  cornerRadius: number
  /** Backdrop saturation multiplier applied with the blur. */
  saturation: number
  /** Multiplier on the 1px specular lip and inner glow. */
  specularStrength: number
  /** Multiplier on the inset edge rim. */
  rimStrength: number
  /** Enable the reference library's centre-warp (base) term. */
  warp: boolean
}

/** Native-wrapper-only surface for a translucent document background. */
export interface DesktopBackground {
  /** Any valid CSS color, typically with an alpha channel (for example `rgb(16 12 28 / 72%)`). */
  color: string
  /** Request native material blur where the platform supports it. */
  blur?: boolean
  /** Semantic native material level. Native APIs do not expose a pixel blur radius. */
  blurIntensity?: 'subtle' | 'balanced' | 'strong'
}

export interface ThemeConfig {
  id: string
  name: string
  mode: ThemeMode
  accent: { h: number; s: number; l: number }
  statusColors?: { danger?: string; success?: string; warning?: string }
  /** @deprecated Use baseColorsByMode for mode-aware overrides. Kept as fallback for existing configs. */
  baseColors?: BaseColors
  /** Per-mode base color overrides. Priority over legacy baseColors. */
  baseColorsByMode?: { dark?: BaseColors; light?: BaseColors }
  radiusScale: number
  enableGlass: boolean
  /**
   * Opt-in "liquid glass" material. Refracts and blurs what sits behind
   * surfaces with an SVG displacement filter instead of the flat frosted
   * `enableGlass` layer. Ignored when `enableGlass` is off or the renderer is
   * in efficiency mode, so it can never outlive the blur it depends on.
   */
  liquidGlass?: boolean
  /**
   * Per-theme overrides for the Liquid Glass material. Every field is
   * optional; `resolveLiquidGlassControls` fills the rest from
   * `LIQUID_GLASS_CONTROLS` and clamps them to the control limits.
   */
  liquidGlassControls?: Partial<LiquidGlassControls>
  /**
   * Float the chat's native top actions as a glass pill over the conversation,
   * letting messages start at the top of the page. Only has an effect while
   * liquid glass is live; off, or with liquid glass off, keeps the regular
   * full-width top dock. Defaults to true.
   */
  floatingChatToolbar?: boolean
  fontScale: number
  /** CSS zoom applied to the body element for full UI scaling (0.5–1.5). */
  uiScale?: number
  /** When true, accent and primary colors are dynamically derived from the active character's avatar. */
  characterAware?: boolean
  /** Optional tint for the Tauri frontend body; ignored in browsers and PWAs. */
  desktopBackground?: DesktopBackground
  /** Native WebView graphics policy. Quality enables high-refresh rendering on supported macOS displays. */
  renderingMode?: RenderingMode
}
