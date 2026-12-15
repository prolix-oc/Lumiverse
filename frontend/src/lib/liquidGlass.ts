import type { LiquidGlassControls, ThemeConfig } from '@/types/theme'

export type { LiquidGlassControls }

/**
 * Whether the liquid-glass material should paint.
 *
 * Liquid glass is a second, more expensive layer on top of the frosted
 * `enableGlass` material: it refracts the backdrop with an SVG displacement
 * filter instead of only blurring it. It therefore inherits every one of
 * glass's own gates — plain glass must be on, efficiency rendering must be
 * off (it strips all backdrop filters), and the user must not have asked for
 * reduced motion. Keeping the predicate in one place means the settings panel,
 * the theme applicator, and the SVG filter host can never disagree about
 * whether the effect is live.
 */
export function isLiquidGlassActive(
  config: Pick<ThemeConfig, 'enableGlass' | 'liquidGlass' | 'renderingMode'> | null | undefined,
  prefersReducedMotion: boolean,
): boolean {
  if (!config?.liquidGlass || !config.enableGlass) return false
  if (config.renderingMode === 'efficiency') return false
  return !prefersReducedMotion
}

/**
 * The Liquid Glass controls.
 *
 * The first ten are the values the Appearance panel ships, supplied as the
 * source of truth for the material. They are deliberately not the library's
 * own `controls.js` defaults — the panel's settings differ from the demo's on
 * every control — so the material is tuned by them and the library supplies
 * only the maths that consumes them. The vendored copy under
 * `vendor/liquid-glass-js` is left byte-for-byte as published.
 *
 * `refraction`, `cornerRadius`, `saturation`, `specularStrength`, and
 * `rimStrength` are this port's extensions: they tune the lens geometry and
 * the highlight paint the library hard-codes. `warp` is the library's own
 * centre-warp switch. Their defaults reproduce the material as it shipped.
 */
export const LIQUID_GLASS_CONTROLS: LiquidGlassControls = {
  edgeIntensity: 0.009,
  rimIntensity: 0.0,
  baseIntensity: 0.011,
  edgeDistance: 0.05,
  rimDistance: 0.5,
  baseDistance: 0.15,
  cornerBoost: 0.1,
  rippleEffect: 0.28,
  blurRadius: 1.0,
  tintOpacity: 0.29,
  refraction: 1,
  cornerRadius: 0.22,
  saturation: 1.35,
  specularStrength: 1,
  rimStrength: 1,
  warp: false,
}

export type LiquidGlassNumberControl = Exclude<keyof LiquidGlassControls, 'warp'>

export interface LiquidGlassControlLimit {
  min: number
  max: number
  step: number
}

/**
 * Editable ranges, in the panel's own units.
 *
 * These are deliberately wider than the shipped values: the studio is meant to
 * let someone build a material the defaults never reach, while the clamp in
 * `resolveLiquidGlassControls` keeps a hand-edited theme from asking for a
 * displacement the 8-bit map cannot encode or a blur the compositor will not
 * accept.
 */
export const LIQUID_GLASS_CONTROL_LIMITS: Record<LiquidGlassNumberControl, LiquidGlassControlLimit> = {
  edgeIntensity: { min: 0, max: 0.06, step: 0.001 },
  rimIntensity: { min: 0, max: 0.3, step: 0.005 },
  baseIntensity: { min: 0, max: 0.06, step: 0.001 },
  edgeDistance: { min: 0.01, max: 1, step: 0.01 },
  rimDistance: { min: 0.05, max: 2, step: 0.05 },
  baseDistance: { min: 0.01, max: 1, step: 0.01 },
  cornerBoost: { min: 0, max: 0.4, step: 0.005 },
  rippleEffect: { min: 0, max: 1, step: 0.01 },
  blurRadius: { min: 0, max: 24, step: 0.5 },
  tintOpacity: { min: 0, max: 1, step: 0.01 },
  refraction: { min: 0, max: 2.5, step: 0.05 },
  cornerRadius: { min: 0.02, max: 0.5, step: 0.01 },
  saturation: { min: 0.5, max: 2.5, step: 0.05 },
  specularStrength: { min: 0, max: 2.5, step: 0.05 },
  rimStrength: { min: 0, max: 2.5, step: 0.05 },
}

export const LIQUID_GLASS_NUMBER_CONTROLS = Object.keys(
  LIQUID_GLASS_CONTROL_LIMITS,
) as LiquidGlassNumberControl[]

function clampControl(key: LiquidGlassNumberControl, value: number): number {
  const { min, max } = LIQUID_GLASS_CONTROL_LIMITS[key]
  return Math.min(max, Math.max(min, value))
}

/**
 * Merge a theme's overrides over the shipped material.
 *
 * Wrong-typed or non-finite values fall back to the default rather than
 * producing `NaN` in a filter URL, and every numeric value is clamped to its
 * panel range so a theme pack cannot smuggle in an out-of-range material.
 * The result is a fresh object; neither the defaults nor the input are mutated.
 */
export function resolveLiquidGlassControls(
  config: Pick<ThemeConfig, 'liquidGlassControls'> | null | undefined,
): LiquidGlassControls {
  const resolved: LiquidGlassControls = { ...LIQUID_GLASS_CONTROLS }
  const overrides = config?.liquidGlassControls
  if (!overrides || typeof overrides !== 'object') return resolved

  for (const key of LIQUID_GLASS_NUMBER_CONTROLS) {
    const value = overrides[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      resolved[key] = clampControl(key, value)
    }
  }
  if (typeof overrides.warp === 'boolean') resolved.warp = overrides.warp
  return resolved
}

export interface LiquidGlassPreset {
  id: 'subtle' | 'balanced' | 'bold' | 'crystal'
  controls: Partial<LiquidGlassControls>
}

/**
 * A few coherent starting points for the studio. "Balanced" is the shipped
 * material, so choosing it from the panel is exactly a reset of the values.
 */
export const LIQUID_GLASS_PRESETS: readonly LiquidGlassPreset[] = [
  {
    id: 'subtle',
    controls: {
      edgeIntensity: 0.005,
      rimIntensity: 0,
      baseIntensity: 0.008,
      edgeDistance: 0.08,
      rimDistance: 0.9,
      baseDistance: 0.12,
      cornerBoost: 0.04,
      rippleEffect: 0.12,
      blurRadius: 1,
      tintOpacity: 0.2,
      refraction: 0.75,
      cornerRadius: 0.22,
      saturation: 1.2,
      specularStrength: 0.8,
      rimStrength: 0.8,
      warp: false,
    },
  },
  { id: 'balanced', controls: { ...LIQUID_GLASS_CONTROLS } },
  {
    id: 'bold',
    controls: {
      edgeIntensity: 0.018,
      rimIntensity: 0.08,
      baseIntensity: 0.012,
      edgeDistance: 0.035,
      rimDistance: 0.4,
      baseDistance: 0.2,
      cornerBoost: 0.16,
      rippleEffect: 0.4,
      blurRadius: 2,
      tintOpacity: 0.34,
      refraction: 1.35,
      cornerRadius: 0.28,
      saturation: 1.5,
      specularStrength: 1.25,
      rimStrength: 1.3,
      warp: false,
    },
  },
  {
    id: 'crystal',
    controls: {
      edgeIntensity: 0.012,
      rimIntensity: 0.05,
      baseIntensity: 0.02,
      edgeDistance: 0.02,
      rimDistance: 0.3,
      baseDistance: 0.08,
      cornerBoost: 0.2,
      rippleEffect: 0.3,
      blurRadius: 0.5,
      tintOpacity: 0.12,
      refraction: 1.6,
      cornerRadius: 0.1,
      saturation: 1.7,
      specularStrength: 1.6,
      rimStrength: 1.5,
      warp: true,
    },
  },
]

/**
 * Resolution of the generated normal map.
 *
 * The map is a rounded-rectangle lens stretched over each surface with
 * `preserveAspectRatio="none"`, so one image serves every size in the app: a
 * 24px toolbar button and a full-height panel read the same bevel. 192 keeps the
 * ramp smooth while the whole thing stays a few kilobytes; the cache below
 * shares one image across every surface using the same controls.
 */
const MAP_SIZE = 192

/**
 * Reference surface size, in pixels.
 *
 * The library states its displacement in texture coordinates, so a weight of
 * `w` shifts the backdrop by `w * pageSize` pixels — the refraction scales with
 * the page, not the surface, and a 1200px window gets roughly ten pixels of
 * bevel. Carrying that over verbatim would make the material depend on the
 * window size, so the falloffs are instead evaluated against a fixed reference
 * surface. 400px is the size the bevel is tuned for: large enough that a panel
 * reads as glass, small enough that the app's 24-40px toolbar buttons and menu
 * rows are bevelled rather than swallowed. This is the only place the port
 * departs from the library.
 */
export const REFERENCE = 400

/**
 * Bevel strength.
 *
 * `AMPLITUDE` lifts the shader's dimensionless intensity into the 0..1 channel
 * `feDisplacementMap` reads, and `LENS_SCALE` is the filter's scale. The rendered
 * displacement is their product times the intensity.
 *
 * `LENS_SCALE` is a *fraction of the element*, not a pixel count, because the
 * filter declares `primitiveUnits="objectBoundingBox"` — the only formulation
 * that makes `feImage` fill the element. (With the default user-space units,
 * `feImage` resolves its percentages against the viewport, so every surface
 * would show whichever slice of the map its position happened to fall on, and
 * only elements at the viewport edge would get a rim.) A displacement of `dx`
 * therefore shifts the backdrop by `dx * LENS_SCALE * elementWidth`, and
 * `1 / AMPLITUDE` reproduces the shader's own maths: at the reference width the
 * rim bevel lands on `EDGE_INTENSITY * REFERENCE`, the same few pixels the
 * library gives. `AMPLITUDE` is set so the strongest term (the corner) still
 * fits inside the channel without clipping.
 */
const AMPLITUDE = 4.5
export const LENS_SCALE = 1 / AMPLITUDE

/** The filter scale for a set of controls: the tuned scale times `refraction`. */
export function liquidGlassLensScale(controls: LiquidGlassControls = LIQUID_GLASS_CONTROLS): number {
  return LENS_SCALE * controls.refraction
}

/**
 * Scale for the softened lens used by wide, short text-entry panes.
 *
 * `feDisplacementMap` works in object-bounding-box units, so a fixed field
 * stretched over a 1000px-wide composer displaces its backdrop by tens of
 * pixels while a 90px-tall one leaves no room to hide the ramp: the chat lines
 * behind shrink toward the middle. The composer keeps the refraction, at a
 * strength that reads as glass without moving the words.
 */
export const SOFT_LENS_FACTOR = 0.4
export function liquidGlassSoftLensScale(
  controls: LiquidGlassControls = LIQUID_GLASS_CONTROLS,
): number {
  return liquidGlassLensScale(controls) * SOFT_LENS_FACTOR
}

/**
 * Signed distance to a rounded rectangle, negative inside, in pixels.
 *
 * The offsets are taken from the shape's centre, which is what the shader does:
 * `abs(pixelCoord - center) - (center - radius)`. Measuring `abs(x)` against the
 * half-extent instead — forgetting that the coordinate runs 0..size rather than
 * -half..+half — puts the shape's centre at the corner and inverts the field.
 */
function roundedRectDistance(
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  radius: number,
): number {
  const qx = Math.abs(x - halfWidth) - (halfWidth - radius)
  const qy = Math.abs(y - halfHeight) - (halfHeight - radius)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
  const inside = Math.min(Math.max(qx, qy), 0)
  return outside + inside - radius
}

/**
 * Evaluate the library's fragment shader into an RGBA normal map.
 *
 * This is `Container`'s fragment `main`, term for term. For each pixel it takes
 * the signed distance inside the rounded rectangle, turns that into the three
 * falloffs — `exp(-d * edgeDistance)` for the edge, `exp(-d * rimDistance)` for
 * the rim, and `1 - exp(-d * baseDistance)` for the base — weights them by their
 * intensities, adds the corner boost, and displaces along the shape normal:
 *
 *   base  = u_warp > 0.5 ? baseFalloff * baseIntensity : 0
 *   total = base + edgeFalloff * edgeIntensity + rimFalloff * rimIntensity
 *   total += exp(-cornerNormalized * 0.3) * cornerBoost
 *   ripple = sin(distFromEdge / REFERENCE * 25) * rippleEffect * rimFalloff
 *   textureCoord += shapeNormal * total + perpendicular * ripple
 *
 * Two details are easy to get wrong and are reproduced deliberately. The normal
 * is radial — `normalize(coord - center)`, not the gradient of the distance
 * field — so an edge is pushed straight out from the centre. And the corner term
 * keys off `max(min(x, 1-x), min(y, 1-y))`, which is near zero only where the
 * pixel is close to two edges at once, so it lights corners and leaves a straight
 * edge alone.
 *
 * The rim term and the ripple are both multiplied by `rimIntensity` in the
 * shader, so at the shipped value of 0 neither contributes — but both stay in the
 * maths, so raising the control brings them back. `warp` gates the base term and
 * is off by default, same as the library.
 */
export function buildNormalMap(controls: LiquidGlassControls): Uint8ClampedArray<ArrayBuffer> {
  const n = MAP_SIZE
  const data = new Uint8ClampedArray(new ArrayBuffer(n * n * 4))
  const radius = Math.min(0.5, Math.max(0.01, controls.cornerRadius)) * n
  const scale = REFERENCE / n

  for (let py = 0; py < n; py += 1) {
    for (let px = 0; px < n; px += 1) {
      const u = (px + 0.5) / n
      const v = (py + 0.5) / n

      // Distance inside the shape, in reference pixels.
      const d = -roundedRectDistance(u * n, v * n, n / 2, n / 2, radius)
      const distFromEdge = Math.max(d, 0) * scale

      const edgeFalloff = Math.exp(-distFromEdge * controls.edgeDistance)
      const rimFalloff = Math.exp(-distFromEdge * controls.rimDistance)
      const baseFalloff = 1 - Math.exp(-distFromEdge * controls.baseDistance)

      const base = controls.warp ? baseFalloff * controls.baseIntensity : 0
      let total = base + edgeFalloff * controls.edgeIntensity + rimFalloff * controls.rimIntensity

      const cornerProximityX = Math.min(u, 1 - u)
      const cornerProximityY = Math.min(v, 1 - v)
      const cornerNormalized = Math.max(cornerProximityX, cornerProximityY) * REFERENCE
      total += Math.exp(-cornerNormalized * 0.3) * controls.cornerBoost

      // The ripple runs perpendicular to the normal, so it shears the backdrop
      // along the edge rather than pushing it outward. Its sine is taken over the
      // distance measured in reference surfaces, which is the shader's own
      // normalisation (it divides by the smaller resolution axis). Inert at the
      // shipped rimIntensity of 0, kept so the control stays live.
      const ripple =
        Math.sin((distFromEdge / REFERENCE) * 25) * controls.rippleEffect * rimFalloff

      // Radial shape normal, as the shader computes it. Undefined at the exact
      // centre, where the intensity is zero anyway, so it is left at zero there.
      const nx = u - 0.5
      const ny = v - 0.5
      const len = Math.hypot(nx, ny)
      const sx = len > 0 ? nx / len : 0
      const sy = len > 0 ? ny / len : 0

      const dx = (sx * total - sy * ripple) * AMPLITUDE
      const dy = (sy * total + sx * ripple) * AMPLITUDE

      const i = (py * n + px) * 4
      data[i] = Math.round(Math.min(1, Math.max(0, 0.5 + dx)) * 255)
      data[i + 1] = Math.round(Math.min(1, Math.max(0, 0.5 + dy)) * 255)
      data[i + 2] = 128
      data[i + 3] = 255
    }
  }
  return data
}

/**
 * Cache key for the generated image.
 *
 * Only the terms `buildNormalMap` reads belong here — the tint, blur, and
 * refraction are applied elsewhere and must not invalidate a map. Values are
 * quantised so a drag that wobbles the last float digit still reuses the image.
 */
export function liquidGlassMapKey(controls: LiquidGlassControls): string {
  const round = (value: number) => Math.round(value * 1e6) / 1e6
  return [
    round(controls.edgeIntensity),
    round(controls.rimIntensity),
    round(controls.baseIntensity),
    round(controls.edgeDistance),
    round(controls.rimDistance),
    round(controls.baseDistance),
    round(controls.cornerBoost),
    round(controls.rippleEffect),
    round(controls.cornerRadius),
    controls.warp ? 1 : 0,
  ].join(':')
}

const MAP_CACHE_LIMIT = 6
const mapCache = new Map<string, string>()

/**
 * Encode the normal map as a PNG data URI, memoised per distinct field.
 *
 * PNG rather than an inline SVG because the field is computed per pixel and SVG
 * cannot express it declaratively; a data URI keeps the filter self-contained
 * with no request to make and nothing to cache-bust. The map is identical for
 * every surface using the same controls, so it is built once and reused from a
 * small LRU: dragging a slider creates a few revisions, not one per frame.
 */
export function liquidGlassNormalMapUri(
  controls: LiquidGlassControls = LIQUID_GLASS_CONTROLS,
): string {
  const key = liquidGlassMapKey(controls)
  const cached = mapCache.get(key)
  if (cached !== undefined) {
    // Refresh recency for the LRU.
    mapCache.delete(key)
    mapCache.set(key, cached)
    return cached
  }

  const canvas = document.createElement('canvas')
  canvas.width = MAP_SIZE
  canvas.height = MAP_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.putImageData(new ImageData(buildNormalMap(controls), MAP_SIZE, MAP_SIZE), 0, 0)
  const uri = canvas.toDataURL('image/png')

  mapCache.set(key, uri)
  if (mapCache.size > MAP_CACHE_LIMIT) {
    const oldest = mapCache.keys().next().value
    if (oldest !== undefined) mapCache.delete(oldest)
  }
  return uri
}
