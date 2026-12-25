import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import clsx from 'clsx'
import { playHaptic } from '@/lib/haptics'
import { hasSeenHolidayCard, isHolidayCardSeason } from '@/lib/holidayCard'
import styles from './LumiverseSpoolLogo.module.css'

const PULL_TRIGGER_PX = 54
const PULL_AUTO_TRIGGER_PX = 82
const MAX_PULL_VISUAL_PX = 96
const TAP_SLOP_PX = 10
const TAPS_REQUIRED = 3
const TAP_RESET_MS = 2400

interface SparkParticle {
  id: number
  x: number
  y: number
  lavender: boolean
}

interface LumiverseSpoolLogoProps {
  /** Pixel width/height of the spool SVG (28 on LandingPage, 36 on LoginPage). */
  size: number
  /** Invoked when the user pulls the loose holiday thread or taps the spool 3×. */
  onHolidayTrigger?: () => void
  /** Optional clock override for deterministic tests. */
  now?: Date
}

function SpoolGraphic({
  size,
  className,
  style,
  showDefaultTail,
}: {
  size: number
  className?: string
  style?: React.CSSProperties
  showDefaultTail: boolean
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      style={style}
      aria-hidden="true"
    >
      <g transform="rotate(-12, 32, 32)">
        <ellipse cx="32" cy="12" rx="18" ry="6" fill="#8B5A2B" />
        <ellipse cx="32" cy="12" rx="14" ry="4" fill="#A0522D" />
        <rect x="14" y="12" width="36" height="40" fill="#8B5FC7" />
        <line x1="14" y1="18" x2="50" y2="18" stroke="#7A4EB8" strokeWidth="1.5" />
        <line x1="14" y1="24" x2="50" y2="24" stroke="#7A4EB8" strokeWidth="1.5" />
        <line x1="14" y1="30" x2="50" y2="30" stroke="#7A4EB8" strokeWidth="1.5" />
        <line x1="14" y1="36" x2="50" y2="36" stroke="#7A4EB8" strokeWidth="1.5" />
        <line x1="14" y1="42" x2="50" y2="42" stroke="#7A4EB8" strokeWidth="1.5" />
        <line x1="14" y1="48" x2="50" y2="48" stroke="#7A4EB8" strokeWidth="1.5" />
        <rect x="14" y="12" width="8" height="40" fill="#A78BD4" opacity="0.5" />
        <ellipse cx="32" cy="52" rx="18" ry="6" fill="#8B5A2B" />
        <rect x="14" y="48" width="36" height="4" fill="#8B5FC7" />
        <ellipse cx="32" cy="52" rx="14" ry="4" fill="#A0522D" />
        <ellipse cx="32" cy="52" rx="5" ry="2" fill="#5D3A1A" />
        {showDefaultTail && (
          <path d="M 48 35 Q 55 38 52 45 Q 49 52 56 58" fill="none" stroke="#8B5FC7" strokeWidth="2" strokeLinecap="round" />
        )}
      </g>
    </svg>
  )
}

/**
 * Lumiverse spool brand mark.
 * Outside the holiday season (Dec 1 – Jan 7), renders the exact static spool SVG.
 * During the holiday season, adds a subtle glinting loose thread with a tiny
 * four-point gold star that unwinds when pulled down (touch or mouse) or tapped 3×.
 */
export default function LumiverseSpoolLogo({ size, onHolidayTrigger, now }: LumiverseSpoolLogoProps) {
  const gradientId = useId()
  const seasonal = Boolean(onHolidayTrigger) && isHolidayCardSeason(now)
  const [seen, setSeen] = useState(() => (seasonal ? hasSeenHolidayCard(now) : false))
  const [pull, setPull] = useState<{ x: number; y: number } | null>(null)
  const [tapCount, setTapCount] = useState(0)
  const [wiggleStage, setWiggleStage] = useState<0 | 1 | 2>(0)
  const [sparks, setSparks] = useState<SparkParticle[]>([])

  const pointerStartRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const hapticMarksRef = useRef<{ mid: boolean; ready: boolean }>({ mid: false, ready: false })
  const tapCountRef = useRef(0)
  const tapTimerRef = useRef<number | null>(null)
  const sparkIdRef = useRef(0)

  const clearTapTimer = useCallback(() => {
    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current)
      tapTimerRef.current = null
    }
  }, [])

  useEffect(() => clearTapTimer, [clearTapTimer])

  const emitSparks = useCallback((count: number) => {
    const next: SparkParticle[] = []
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45
      const radius = 22 + Math.random() * 24
      next.push({
        id: ++sparkIdRef.current,
        x: Math.round(Math.cos(angle) * radius),
        y: Math.round(Math.sin(angle) * radius),
        lavender: i % 3 === 0,
      })
    }
    setSparks(next)
    window.setTimeout(() => {
      setSparks((current) => current.filter((p) => !next.some((added) => added.id === p.id)))
    }, 620)
  }, [])

  const fireHolidayCard = useCallback(() => {
    clearTapTimer()
    tapCountRef.current = 0
    setTapCount(0)
    setWiggleStage(0)
    setPull(null)
    setSeen(true)
    emitSparks(10)
    playHaptic('success', 20)
    onHolidayTrigger?.()
  }, [clearTapTimer, emitSparks, onHolidayTrigger])

  const handlePointerDown = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    pointerStartRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    }
    hapticMarksRef.current = { mid: false, ready: false }
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // Synthetic events or WebViews without active pointer capture still track via element events.
    }
  }, [])

  const handlePointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const start = pointerStartRef.current
    if (!start || start.id !== event.pointerId) return

    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    const distance = Math.hypot(dx, dy)

    if (!start.moved && distance >= TAP_SLOP_PX) {
      start.moved = true
    }
    if (!start.moved) return

    // Softly damp horizontal drift and rubber-band extreme downward drags.
    const clampedY = Math.max(-8, Math.min(MAX_PULL_VISUAL_PX, dy))
    const dampedX = Math.max(-34, Math.min(34, dx * 0.55))
    setPull({ x: dampedX, y: clampedY })

    const progress = clampedY / PULL_TRIGGER_PX
    if (progress >= 0.42 && !hapticMarksRef.current.mid) {
      hapticMarksRef.current.mid = true
      playHaptic('selection', 8)
    }
    if (progress >= 1 && !hapticMarksRef.current.ready) {
      hapticMarksRef.current.ready = true
      playHaptic('impact', 14)
    }

    // Auto-snap open on an enthusiastic long pull so it feels responsive immediately.
    if (dy >= PULL_AUTO_TRIGGER_PX) {
      pointerStartRef.current = null
      fireHolidayCard()
    }
  }, [fireHolidayCard])

  const finishPointer = useCallback((event: PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const start = pointerStartRef.current
    if (!start || start.id !== event.pointerId) return
    pointerStartRef.current = null

    if (cancelled) {
      setPull(null)
      return
    }

    const dy = event.clientY - start.y
    if (start.moved) {
      if (dy >= PULL_TRIGGER_PX) {
        fireHolidayCard()
      } else {
        setPull(null)
      }
      return
    }

    // Short tap/click fallback: 3 playful tugs unwind the holiday card.
    const nextTap = tapCountRef.current + 1
    clearTapTimer()
    if (nextTap >= TAPS_REQUIRED) {
      fireHolidayCard()
      return
    }

    tapCountRef.current = nextTap
    setTapCount(nextTap)
    setWiggleStage(nextTap === 1 ? 1 : 2)
    emitSparks(nextTap === 1 ? 3 : 6)
    playHaptic('selection', 10)
    tapTimerRef.current = window.setTimeout(() => {
      tapCountRef.current = 0
      setTapCount(0)
      setWiggleStage(0)
    }, TAP_RESET_MS)
  }, [clearTapTimer, emitSparks, fireHolidayCard])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      fireHolidayCard()
    }
  }, [fireHolidayCard])

  if (!seasonal) {
    return <SpoolGraphic size={size} showDefaultTail />
  }

  // Geometry in a 48×48 normalized overlay coordinate space anchored to the icon box.
  const pullY = pull?.y ?? 0
  const pullX = pull?.x ?? 0
  const progress = Math.max(0, Math.min(1.25, pullY / PULL_TRIGGER_PX))
  const tapDroop = tapCount === 1 ? 7 : tapCount === 2 ? 16 : 0
  const isReady = progress >= 1

  // Spool thread exit point & dangling gold star tip (hangs subtly past the bottom-right corner).
  const anchorX = 33
  const anchorY = 28
  const restTipX = 40
  const restTipY = 52 + tapDroop

  const tipX = restTipX + pullX * 0.72
  const tipY = restTipY + Math.max(0, pullY * 0.85)
  const ctrlX = anchorX + 8 + pullX * 0.28 + Math.sin(progress * Math.PI) * 5
  const ctrlY = anchorY + (tipY - anchorY) * 0.48
  const spoolSpin = pull ? Math.max(-10, Math.min(68, progress * 52)) : 0

  return (
    <button
      type="button"
      className={clsx(
        styles.trigger,
        pull && styles.triggerPulling,
        wiggleStage === 1 && styles.wiggle1,
        wiggleStage === 2 && styles.wiggle2,
      )}
      data-holiday-spool-trigger=""
      data-pull-ready={isReady ? 'true' : undefined}
      aria-label="Lumiverse — pull the loose gold thread or press Enter for a holiday card"
      title="A loose golden thread…"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onKeyDown={handleKeyDown}
    >
      <SpoolGraphic
        size={size}
        className={styles.spoolSvg}
        style={spoolSpin ? { transform: `rotate(${spoolSpin.toFixed(1)}deg)` } : undefined}
        showDefaultTail={false}
      />

      <svg
        viewBox="0 0 48 48"
        className={styles.threadOverlay}
        data-spool-thread-overlay=""
        aria-hidden="true"
      >

        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#9C70DE" />
            <stop offset="52%" stopColor="#D7B26B" />
            <stop offset="100%" stopColor="#F5D587" />
          </linearGradient>
        </defs>
        <path
          d={`M ${anchorX} ${anchorY} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${tipX.toFixed(1)} ${tipY.toFixed(1)}`}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={isReady ? 2.2 : 1.75}
          strokeLinecap="round"
        />
        {/* Four-point Lumiverse star charm dangling from the loose thread */}
        <g transform={`translate(${tipX.toFixed(1)}, ${tipY.toFixed(1)})`}>
          <path
            d="M 0 -5.6 L 1.45 -1.45 L 5.6 0 L 1.45 1.45 L 0 5.6 L -1.45 1.45 L -5.6 0 L -1.45 -1.45 Z"
            fill={isReady ? '#FFF3C4' : '#F2CA72'}
            className={clsx(
              styles.threadStar,
              !seen && !pull && styles.threadStarPulse,
              isReady && styles.threadStarReady,
            )}
          />
        </g>
      </svg>

      {sparks.length > 0 && (
        <span className={styles.sparkLayer} aria-hidden="true">
          {sparks.map((spark) => (
            <span
              key={spark.id}
              className={clsx(styles.spark, spark.lavender && styles.sparkLavender)}
              style={{
                '--spark-x': `${spark.x}px`,
                '--spark-y': `${spark.y}px`,
              } as React.CSSProperties}
            />
          ))}
        </span>
      )}
    </button>
  )
}
