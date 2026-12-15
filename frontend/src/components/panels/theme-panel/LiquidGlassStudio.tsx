import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw } from 'lucide-react'
import { Toggle } from '@/components/shared/Toggle'
import {
  LIQUID_GLASS_CONTROL_LIMITS,
  LIQUID_GLASS_PRESETS,
  type LiquidGlassControls,
  type LiquidGlassNumberControl,
} from '@/lib/liquidGlass'
import styles from './LiquidGlassStudio.module.css'

interface LiquidGlassStudioProps {
  controls: LiquidGlassControls
  onChange: (patch: Partial<LiquidGlassControls>) => void
  onReset: () => void
  disabled?: boolean
}

interface ControlGroup {
  id: 'lens' | 'edge' | 'body' | 'highlights'
  keys: LiquidGlassNumberControl[]
}

const GROUPS: readonly ControlGroup[] = [
  { id: 'lens', keys: ['refraction', 'cornerRadius', 'blurRadius', 'saturation'] },
  { id: 'edge', keys: ['edgeIntensity', 'edgeDistance', 'rimIntensity', 'rimDistance', 'cornerBoost'] },
  { id: 'body', keys: ['baseIntensity', 'baseDistance', 'rippleEffect', 'tintOpacity'] },
  { id: 'highlights', keys: ['specularStrength', 'rimStrength'] },
]

const CONTROL_LABEL_KEYS: Record<LiquidGlassNumberControl, string> = {
  refraction: 'refraction',
  cornerRadius: 'cornerRadius',
  blurRadius: 'blurRadius',
  saturation: 'saturation',
  edgeIntensity: 'edgeIntensity',
  edgeDistance: 'edgeDistance',
  rimIntensity: 'rimIntensity',
  rimDistance: 'rimDistance',
  cornerBoost: 'cornerBoost',
  baseIntensity: 'baseIntensity',
  baseDistance: 'baseDistance',
  rippleEffect: 'rippleEffect',
  tintOpacity: 'tintOpacity',
  specularStrength: 'specularStrength',
  rimStrength: 'rimStrength',
}

/** Write frames are coalesced; a drag should not rebuild the normal map per pixel. */
const COMMIT_DELAY_MS = 90

function decimals(step: number): number {
  const fraction = `${step}`.split('.')[1]
  return fraction?.length ?? 0
}

function formatValue(key: LiquidGlassNumberControl, value: number): string {
  if (key === 'blurRadius') return `${value.toFixed(1)}px`
  if (key === 'tintOpacity' || key === 'cornerRadius') return `${Math.round(value * 100)}%`
  if (key === 'saturation' || key === 'refraction') return `${value.toFixed(2)}×`
  if (key === 'specularStrength' || key === 'rimStrength') return `${value.toFixed(2)}×`
  return value.toFixed(decimals(LIQUID_GLASS_CONTROL_LIMITS[key].step))
}

function matchesPreset(controls: LiquidGlassControls, preset: Partial<LiquidGlassControls>): boolean {
  return Object.entries(preset).every(([key, value]) => {
    const current = controls[key as keyof LiquidGlassControls]
    return typeof value === 'number' && typeof current === 'number'
      ? Math.abs(current - value) < 1e-6
      : current === value
  })
}

export default function LiquidGlassStudio({
  controls,
  onChange,
  onReset,
  disabled = false,
}: LiquidGlassStudioProps) {
  const { t } = useTranslation('panels', { keyPrefix: 'themePanel.liquidGlassStudio' })
  // The slider must follow the finger between commits; the store stays the
  // source of truth once the coalesced write lands.
  const [draft, setDraft] = useState(controls)
  const pending = useRef<Partial<LiquidGlassControls>>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const changeRef = useRef(onChange)
  const lastEmitted = useRef<LiquidGlassControls>(controls)

  useEffect(() => { changeRef.current = onChange }, [onChange])

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const flush = useCallback(() => {
    clearTimer()
    const patch = pending.current
    pending.current = {}
    if (Object.keys(patch).length > 0) {
      lastEmitted.current = { ...lastEmitted.current, ...patch }
      changeRef.current(patch)
    }
  }, [clearTimer])

  const queue = useCallback((patch: Partial<LiquidGlassControls>) => {
    pending.current = { ...pending.current, ...patch }
    if (timer.current === null) {
      timer.current = setTimeout(flush, COMMIT_DELAY_MS)
    }
  }, [flush])

  useEffect(() => clearTimer, [clearTimer])

  // An external change (preset from another panel, theme switch, device
  // controls, saved-theme apply) replaces the draft; our own echoes do not.
  useEffect(() => {
    const external = (Object.keys(controls) as Array<keyof LiquidGlassControls>).some(
      (key) => controls[key] !== lastEmitted.current[key],
    )
    if (!external) return
    lastEmitted.current = controls
    pending.current = {}
    clearTimer()
    setDraft(controls)
  }, [controls, clearTimer])

  const commitPatch = useCallback((patch: Partial<LiquidGlassControls>) => {
    pending.current = { ...pending.current, ...patch }
    flush()
  }, [flush])

  const setNumber = useCallback((key: LiquidGlassNumberControl, value: number) => {
    setDraft((current) => ({ ...current, [key]: value }))
    queue({ [key]: value })
  }, [queue])

  const setWarp = useCallback((warp: boolean) => {
    setDraft((current) => ({ ...current, warp }))
    commitPatch({ warp })
  }, [commitPatch])

  const applyPreset = useCallback((preset: Partial<LiquidGlassControls>) => {
    setDraft((current) => ({ ...current, ...preset }))
    commitPatch(preset)
  }, [commitPatch])

  const handleReset = useCallback(() => {
    pending.current = {}
    clearTimer()
    onReset()
  }, [clearTimer, onReset])

  const activePreset = useMemo(
    () => LIQUID_GLASS_PRESETS.find((preset) => matchesPreset(draft, preset.controls))?.id,
    [draft],
  )

  return (
    <div className={styles.studio}>
      <div className={styles.header}>
        <span className={styles.title}>{t('title')}</span>
        <button
          type="button"
          className={styles.resetBtn}
          onClick={handleReset}
          disabled={disabled}
        >
          <RotateCcw size={11} aria-hidden="true" />
          {t('reset')}
        </button>
      </div>
      <p className={styles.hint}>{t('hint')}</p>

      <div className={styles.presets} role="group" aria-label={t('presets')}>
        {LIQUID_GLASS_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={preset.id === activePreset ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            aria-pressed={preset.id === activePreset}
            disabled={disabled}
            onClick={() => applyPreset(preset.controls)}
          >
            {t(`preset.${preset.id}`)}
          </button>
        ))}
      </div>

      {GROUPS.map((group) => (
        <fieldset key={group.id} className={styles.group} disabled={disabled}>
          <legend className={styles.groupLabel}>{t(`group.${group.id}`)}</legend>
          {group.id === 'body' && (
            <div className={styles.warpRow}>
              <Toggle.Checkbox
                checked={draft.warp}
                onChange={setWarp}
                label={t('warp')}
                hint={t('warpHint')}
                disabled={disabled}
              />
            </div>
          )}
          {group.keys.map((key) => {
            const { min, max, step } = LIQUID_GLASS_CONTROL_LIMITS[key]
            const value = draft[key] as number
            return (
              <label key={key} className={styles.row}>
                <span className={styles.label}>{t(CONTROL_LABEL_KEYS[key])}</span>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={value}
                  disabled={disabled}
                  aria-label={t(CONTROL_LABEL_KEYS[key])}
                  aria-valuetext={formatValue(key, value)}
                  // React treats a controlled input with no `onChange` as
                  // read-only and warns; the store write itself is coalesced,
                  // so both handlers share one path.
                  onChange={(event) => setNumber(key, Number(event.currentTarget.value))}
                  onInput={(event) => setNumber(key, Number(event.currentTarget.value))}
                  onPointerUp={(event) => {
                    setNumber(key, Number(event.currentTarget.value))
                    flush()
                  }}
                  onKeyUp={(event) => {
                    setNumber(key, Number(event.currentTarget.value))
                    flush()
                  }}
                  onBlur={flush}
                  className={styles.slider}
                />
                <span className={styles.value}>{formatValue(key, value)}</span>
              </label>
            )
          })}
        </fieldset>
      ))}
    </div>
  )
}
