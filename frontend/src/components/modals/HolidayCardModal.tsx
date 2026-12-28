import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Mail, Music, RotateCw, Sparkles, X } from 'lucide-react'
import clsx from 'clsx'
import holidayCardImage from '@/assets/holiday-card.webp'
import useIsMobile from '@/hooks/useIsMobile'
import {
  doesDeviceRotationNeedPermission,
  isDeviceRotationSupported,
  subscribeDeviceRotation,
} from '@/lib/deviceRotation'
import { createRelativeDeviceTilt, deviceScreenAngle } from '@/lib/relativeDeviceTilt'
import { playHaptic } from '@/lib/haptics'
import {
  holidayCardSeasonYear,
  markHolidayCardSeen,
  playHolidayChime,
} from '@/lib/holidayCard'
import styles from './HolidayCardModal.module.css'

export interface HolidayCardModalProps {
  isOpen?: boolean
  onClose: () => void
}

interface Flake {
  x: number
  y: number
  r: number
  vy: number
  vx: number
  swayAmp: number
  swaySpeed: number
  phase: number
  alpha: number
  gold: boolean
}

interface BurstSpark {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  alpha: number
  decay: number
  gold: boolean
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

function CornerFiligree({ corner }: { corner: 'tl' | 'tr' | 'br' | 'bl' }) {
  // Rotate geometry inside SVG space so WebKit never hits 3D backface glitches on CSS-transformed children.
  const rotation = corner === 'tr' ? 90 : corner === 'br' ? 180 : corner === 'bl' ? 270 : 0
  const posClass = corner === 'tl'
    ? styles.cornerTL
    : corner === 'tr'
      ? styles.cornerTR
      : corner === 'br'
        ? styles.cornerBR
        : styles.cornerBL
  return (
    <svg viewBox="0 0 28 28" className={clsx(styles.cornerFiligree, posClass)} aria-hidden="true">
      <g transform={rotation ? `rotate(${rotation} 14 14)` : undefined}>
        <path
          d="M 2 18 L 2 5 Q 2 2 5 2 L 18 2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="5.5" cy="5.5" r="1.35" fill="currentColor" opacity="0.85" />
      </g>
    </svg>
  )
}

function WaxSealGraphic() {
  return (
    <svg viewBox="0 0 80 80" width="74" height="74" aria-hidden="true">
      <defs>
        <radialGradient id="lumiverse-wax-body" cx="38%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#d94458" />
          <stop offset="52%" stopColor="#a51f35" />
          <stop offset="100%" stopColor="#681020" />
        </radialGradient>
        <linearGradient id="lumiverse-wax-gold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#fff2c8" />
          <stop offset="55%" stopColor="#ebc06b" />
          <stop offset="100%" stopColor="#b88435" />
        </linearGradient>
      </defs>
      {/* Organic scalloped wax seal perimeter */}
      <path
        d="M 40 5 C 46 4 51 8 56 9 C 62 11 67 16 69 22 C 72 27 75 33 74 39 C 75 46 72 52 68 57 C 65 63 60 68 54 70 C 48 73 43 75 37 74 C 31 75 25 72 20 68 C 14 64 10 59 8 53 C 5 47 4 41 6 35 C 5 28 8 22 12 17 C 16 11 22 8 28 7 C 32 5 36 5 40 5 Z"
        fill="url(#lumiverse-wax-body)"
        stroke="#570d1a"
        strokeWidth="1.5"
      />
      {/* Pressed rim indentation */}
      <circle cx="40" cy="40" r="24" fill="none" stroke="rgba(55, 8, 17, 0.55)" strokeWidth="2.4" />
      <circle cx="40" cy="40" r="22.5" fill="none" stroke="url(#lumiverse-wax-gold)" strokeWidth="1.2" opacity="0.88" />
      {/* Stamped Lumiverse 4-point star */}
      <path
        d="M 40 22 L 44.2 35.8 L 58 40 L 44.2 44.2 L 40 58 L 35.8 44.2 L 22 40 L 35.8 35.8 Z"
        fill="url(#lumiverse-wax-gold)"
      />
      <path
        d="M 52 24 L 53.3 28 L 57.3 29.3 L 53.3 30.6 L 52 34.6 L 50.7 30.6 L 46.7 29.3 L 50.7 28 Z"
        fill="#fff1c4"
        opacity="0.82"
      />
    </svg>
  )
}

function MiniSpoolStampIcon() {
  return (
    <svg viewBox="0 0 64 64" width="20" height="20" aria-hidden="true">
      <g transform="rotate(-12, 32, 32)">
        <ellipse cx="32" cy="12" rx="18" ry="6" fill="#d9ad60" />
        <rect x="14" y="12" width="36" height="40" fill="#a87ce8" />
        <line x1="14" y1="22" x2="50" y2="22" stroke="#8557c7" strokeWidth="2" />
        <line x1="14" y1="32" x2="50" y2="32" stroke="#8557c7" strokeWidth="2" />
        <line x1="14" y1="42" x2="50" y2="42" stroke="#8557c7" strokeWidth="2" />
        <ellipse cx="32" cy="52" rx="18" ry="6" fill="#d9ad60" />
        <path d="M 48 35 Q 55 38 52 45 Q 49 52 56 58" fill="none" stroke="#f4d081" strokeWidth="2.5" strokeLinecap="round" />
      </g>
    </svg>
  )
}

function ProlixSignature() {
  return (
    <svg viewBox="0 0 180 50" className={styles.signatureSvg} aria-label="Signed Prolix">
      <path
        d="M 10 31 L 24 31"
        fill="none"
        stroke="#4f2d6e"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M 35 41 C 38 24, 41 11, 44 8 C 53 6, 65 9, 64 18 C 63 25, 51 28, 41 26"
        fill="none"
        stroke="#361c50"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 65 29 C 68 22, 72 19, 76 21 C 74 26, 75 31, 80 30 C 86 29, 91 21, 95 22 C 99 23, 98 31, 92 32 C 86 33, 84 26, 89 22 C 95 19, 102 25, 106 20 C 111 14, 114 7, 116 8 C 114 17, 109 30, 113 33 C 117 35, 123 26, 126 22 C 125 27, 126 32, 130 32 C 134 32, 138 26, 142 22"
        fill="none"
        stroke="#361c50"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Crisp cross for 'x' + trailing thread flourish */}
      <path
        d="M 139 21 L 152 33 M 153 20 C 147 26, 142 32, 138 35 M 152 33 C 159 34, 166 30, 172 26"
        fill="none"
        stroke="#361c50"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Dot over 'i' */}
      <circle cx="128" cy="14.5" r="1.7" fill="#9b3447" />
    </svg>
  )
}

export default function HolidayCardModal({ isOpen = true, onClose }: HolidayCardModalProps) {
  const isMobile = useIsMobile()
  const reducedMotion = prefersReducedMotion()
  const seasonYear = holidayCardSeasonYear()

  const [stage, setStage] = useState<'envelope' | 'card'>(() => (reducedMotion ? 'card' : 'envelope'))
  const [unsealing, setUnsealing] = useState(false)
  const [flipped, setFlipped] = useState(false)
  const [pointerTilting, setPointerTilting] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const tiltLayerRef = useRef<HTMLDivElement | null>(null)
  const sparkQueueRef = useRef<BurstSpark[]>([])
  const unsealTimerRef = useRef<number | null>(null)
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressNextCardClickRef = useRef(false)
  const backdropDownTargetRef = useRef<EventTarget | null>(null)

  const spawnBurst = useCallback((clientX: number, clientY: number, count = 20) => {
    if (prefersReducedMotion()) return
    const canvas = canvasRef.current
    const rect = canvas?.getBoundingClientRect()
    const ox = rect ? clientX - rect.left : clientX
    const oy = rect ? clientY - rect.top : clientY

    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45
      const speed = 1.1 + Math.random() * 3.1
      sparkQueueRef.current.push({
        x: ox,
        y: oy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.8,
        size: 2.2 + Math.random() * 2.8,
        alpha: 0.95,
        decay: 0.018 + Math.random() * 0.016,
        gold: i % 3 !== 0,
      })
    }
  }, [])

  // Mark seen, eagerly decode the full-res WebP while viewing the envelope, and lock scroll.
  useEffect(() => {
    if (!isOpen) return
    markHolidayCardSeen()
    if (typeof Image !== 'undefined') {
      const preload = new Image()
      preload.decoding = 'sync'
      preload.src = holidayCardImage
      void preload.decode?.().catch(() => {})
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
      if (unsealTimerRef.current !== null) {
        window.clearTimeout(unsealTimerRef.current)
        unsealTimerRef.current = null
      }
    }
  }, [isOpen])

  // Escape key closes; Space/Enter flips once card is revealed.
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (stage === 'card' && event.key === 'ArrowRight' && !flipped) {
        event.preventDefault()
        playHaptic('selection', 10)
        setFlipped(true)
      } else if (stage === 'card' && event.key === 'ArrowLeft' && flipped) {
        event.preventDefault()
        playHaptic('selection', 10)
        setFlipped(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [flipped, isOpen, onClose, stage])

  // Lightweight snowfall & interactive sparkle canvas.
  useEffect(() => {
    if (!isOpen || reducedMotion) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    let dpr = 1
    let rafId = 0

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, rect.width)
      height = Math.max(1, rect.height)
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    resize()
    window.addEventListener('resize', resize)

    const count = isMobile ? 26 : 44
    const flakes: Flake[] = Array.from({ length: count }, (_, idx) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.2 + Math.random() * 2.8,
      vy: 0.28 + Math.random() * 0.65,
      vx: (Math.random() - 0.5) * 0.2,
      swayAmp: 0.25 + Math.random() * 0.55,
      swaySpeed: 0.008 + Math.random() * 0.015,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.22 + Math.random() * 0.52,
      gold: idx % 7 === 0,
    }))

    let tick = 0
    const drawFourPointStar = (x: number, y: number, r: number) => {
      ctx.beginPath()
      ctx.moveTo(x, y - r)
      ctx.quadraticCurveTo(x, y, x + r, y)
      ctx.quadraticCurveTo(x, y, x, y + r)
      ctx.quadraticCurveTo(x, y, x - r, y)
      ctx.quadraticCurveTo(x, y, x, y - r)
      ctx.closePath()
      ctx.fill()
    }

    const frame = () => {
      tick += 1
      ctx.clearRect(0, 0, width, height)

      for (const f of flakes) {
        f.y += f.vy
        f.x += f.vx + Math.sin(tick * f.swaySpeed + f.phase) * f.swayAmp
        if (f.y > height + 8) {
          f.y = -8
          f.x = Math.random() * width
        }
        if (f.x < -8) f.x = width + 8
        else if (f.x > width + 8) f.x = -8

        ctx.fillStyle = f.gold
          ? `rgba(246, 214, 138, ${f.alpha.toFixed(2)})`
          : `rgba(248, 244, 255, ${f.alpha.toFixed(2)})`

        if (f.gold) {
          drawFourPointStar(f.x, f.y, f.r * 1.65)
        } else {
          ctx.beginPath()
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      const sparks = sparkQueueRef.current
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]
        s.x += s.vx
        s.y += s.vy
        s.vy += 0.045
        s.vx *= 0.985
        s.alpha -= s.decay
        if (s.alpha <= 0.01) {
          sparks.splice(i, 1)
          continue
        }
        ctx.fillStyle = s.gold
          ? `rgba(255, 224, 140, ${s.alpha.toFixed(2)})`
          : `rgba(230, 212, 255, ${s.alpha.toFixed(2)})`
        drawFourPointStar(s.x, s.y, s.size * (0.65 + s.alpha * 0.55))
      }

      rafId = window.requestAnimationFrame(frame)
    }

    rafId = window.requestAnimationFrame(frame)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
    }
  }, [isMobile, isOpen, reducedMotion])

  // Subtle gyroscope tilt & foil sheen on mobile when sensors need no extra prompt.
  useEffect(() => {
    if (!isOpen || stage !== 'card' || reducedMotion || !isMobile) return
    if (!isDeviceRotationSupported() || doesDeviceRotationNeedPermission()) return

    const relativeTilt = createRelativeDeviceTilt()
    return subscribeDeviceRotation((snap) => {
      const node = tiltLayerRef.current
      if (!node) return
      const tilt = relativeTilt(snap, deviceScreenAngle())
      if (!tilt) return
      const rx = (-tilt.y * 5.2).toFixed(2)
      const ry = (tilt.x * 5.8).toFixed(2)
      node.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`
      node.style.setProperty('--foil-x', `${(50 + tilt.x * 36).toFixed(1)}%`)
      node.style.setProperty('--foil-y', `${(40 + tilt.y * 32).toFixed(1)}%`)
    })
  }, [isMobile, isOpen, reducedMotion, stage])

  const handleUnseal = useCallback((event?: ReactMouseEvent<HTMLButtonElement>) => {
    if (unsealing) return
    playHaptic('impact', 16)
    if (event) {
      const rect = event.currentTarget.getBoundingClientRect()
      spawnBurst(rect.left + rect.width / 2, rect.top + rect.height * 0.52, 26)
    }
    setUnsealing(true)
    unsealTimerRef.current = window.setTimeout(() => {
      playHaptic('success', 14)
      setStage('card')
      setUnsealing(false)
    }, 560)
  }, [spawnBurst, unsealing])

  const toggleFlip = useCallback(() => {
    playHaptic('selection', 12)
    setFlipped((prev) => !prev)
  }, [])

  const handleReseal = useCallback(() => {
    playHaptic('selection', 10)
    setFlipped(false)
    setUnsealing(false)
    setStage('envelope')
  }, [])

  const handleCardPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (reducedMotion || event.pointerType === 'touch') return
    const node = tiltLayerRef.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1
    const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1
    const maxDeg = 5.5
    const rx = (-ny * maxDeg).toFixed(2)
    const ry = (nx * maxDeg).toFixed(2)
    node.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`
    node.style.setProperty('--foil-x', `${((nx + 1) * 50).toFixed(1)}%`)
    node.style.setProperty('--foil-y', `${((ny + 1) * 50).toFixed(1)}%`)
    if (!pointerTilting) setPointerTilting(true)
  }, [pointerTilting, reducedMotion])

  const handleCardPointerLeave = useCallback(() => {
    const node = tiltLayerRef.current
    if (node) {
      node.style.transform = 'rotateX(0deg) rotateY(0deg)'
      node.style.setProperty('--foil-x', '50%')
      node.style.setProperty('--foil-y', '35%')
    }
    setPointerTilting(false)
  }, [])

  const handleCardPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    swipeStartRef.current = { x: event.clientX, y: event.clientY }
    suppressNextCardClickRef.current = false
  }, [])

  const handleCardPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.35) {
      suppressNextCardClickRef.current = true
      toggleFlip()
    }
  }, [toggleFlip])

  const handleCardClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressNextCardClickRef.current) {
      suppressNextCardClickRef.current = false
      return
    }
    const selection = window.getSelection?.()?.toString().trim()
    if (selection) return
    spawnBurst(event.clientX, event.clientY, 14)
    toggleFlip()
  }, [spawnBurst, toggleFlip])

  if (!isOpen) return null

  return createPortal(
    <motion.div
      className={styles.backdrop}
      data-component="HolidayCardModal"
      data-holiday-stage={stage}
      role="dialog"
      aria-modal="true"
      aria-label="Holiday greeting card from Prolix"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24 }}
      onPointerDown={(e) => {
        backdropDownTargetRef.current = e.target === e.currentTarget ? e.currentTarget : null
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropDownTargetRef.current === e.currentTarget) {
          onClose()
        }
      }}
    >
      <canvas ref={canvasRef} className={styles.snowCanvas} aria-hidden="true" />
      <div className={styles.hearthGlow} aria-hidden="true" />

      <button
        type="button"
        className={styles.closeTopBtn}
        onClick={onClose}
        aria-label="Close holiday card"
        title="Close (Esc)"
      >
        <X size={18} strokeWidth={2} />
      </button>

      <div className={styles.stage} onClick={(e) => e.stopPropagation()}>
        <AnimatePresence>
          {stage === 'envelope' ? (
            <motion.div
              key="envelope"
              className={styles.envelopeScene}
              initial={{ opacity: 0, y: 34, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 24, scale: 0.92, pointerEvents: 'none', transition: { duration: 0.24, ease: [0.4, 0, 1, 1] } }}
              transition={{ type: 'spring', stiffness: 210, damping: 24 }}
            >


              <button
                type="button"
                className={clsx(styles.envelopeBtn, unsealing && styles.envelopeOpening)}
                onClick={handleUnseal}
                disabled={unsealing}
                data-holiday-envelope=""
                aria-label="Open wax-sealed holiday envelope from Prolix"
              >
                <div className={styles.envelopeShell}>
                  <div className={styles.envelopeFrame} />

                  <div className={styles.envelopeLetterPeek} aria-hidden="true">
                    <span className={styles.envelopePeekKicker}>Lumiverse · {seasonYear}</span>
                    <span className={styles.envelopePeekTitle}>Happy Holidays</span>
                  </div>

                  <div className={styles.envelopePocket} aria-hidden="true" />
                  <div className={styles.envelopeRibbon} aria-hidden="true" />

                  <div className={styles.envelopeTag} aria-hidden="true">
                    <span className={styles.envelopeTagLine}>A little something from the Loom</span>
                    <span className={styles.envelopeTagMeta}>Special Delivery · Dec {seasonYear}</span>
                  </div>

                  <div className={styles.envelopeFlap} aria-hidden="true">
                    <svg viewBox="0 0 440 176" preserveAspectRatio="none" className={styles.envelopeFlapSvg}>
                      <defs>
                        <linearGradient id="lumiverse-env-flap" x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="#462b61" />
                          <stop offset="100%" stopColor="#28173c" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M 4 2 L 436 2 L 220 162 Z"
                        fill="url(#lumiverse-env-flap)"
                        stroke="rgba(235, 198, 122, 0.44)"
                        strokeWidth="1.5"
                      />
                    </svg>
                  </div>

                  <div className={styles.waxSeal}>
                    <WaxSealGraphic />
                  </div>
                </div>
              </button>

              <div className={styles.envelopePrompt}>
                <Sparkles size={14} className={styles.envelopePromptStar} aria-hidden="true" />
                <span>{unsealing ? 'Opening…' : 'Tap the wax seal to open'}</span>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="card"
              className={styles.cardScene}
              initial={{ opacity: 0, y: 28, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 190, damping: 24 }}
            >
              <div
                className={styles.tiltViewport}
                onPointerMove={handleCardPointerMove}
                onPointerLeave={handleCardPointerLeave}
              >
                <div
                  ref={tiltLayerRef}
                  className={clsx(styles.tiltLayer, pointerTilting && styles.tiltLayerActive)}
                >
                  <motion.div
                    className={styles.flipCard}
                    data-holiday-card=""
                    data-flipped={flipped ? 'true' : 'false'}
                    animate={{ rotateY: flipped ? 180 : 0 }}
                    transition={reducedMotion
                      ? { duration: 0.01 }
                      : { type: 'spring', stiffness: 155, damping: 21, mass: 0.95 }}
                    onPointerDown={handleCardPointerDown}
                    onPointerUp={handleCardPointerUp}
                    onClick={handleCardClick}
                  >
                    {/* ── FRONT FACE: Framed 3:2 Holiday Artwork ── */}
                    <section
                      className={clsx(styles.cardFace, styles.frontFace, flipped && styles.faceHidden)}
                      aria-hidden={flipped}
                      aria-label="Holiday card front artwork"
                    >
                      <div className={styles.frontFoilSheen} aria-hidden="true" />
                      <CornerFiligree corner="tl" />
                      <CornerFiligree corner="tr" />
                      <CornerFiligree corner="bl" />
                      <CornerFiligree corner="br" />

                      <div className={styles.artFrame}>
                        <img
                          src={holidayCardImage}
                          alt="The Lumiverse cast gathered in a cozy cabin by a Christmas tree and fireplace, sharing gingerbread cookies and hot cocoa"
                          className={styles.artImage}
                          decoding="sync"
                          fetchPriority="high"
                          draggable={false}
                        />
                      </div>


                      <div className={styles.mobileDivider} aria-hidden="true">
                        <span className={styles.mobileDividerLine} />
                        <Sparkles size={13} />
                        <span className={styles.mobileDividerLine} />
                      </div>

                      <div className={styles.frontPlaque}>
                        <div className={styles.frontTitleGroup}>
                          <h2 className={styles.frontHeading}>Happy Holidays</h2>
                          <span className={styles.frontSub}>Lumiverse · {seasonYear}</span>
                          <span className={styles.mobileGreetingSub}>
                            Warm wishes from Prolix &amp; the Lumiverse cast
                          </span>
                        </div>
                        <span className={styles.frontFlipCue}>
                          <RotateCw size={12} aria-hidden="true" />
                          <span>Flip for a note</span>
                        </span>
                      </div>

                    </section>

                    {/* ── BACK FACE: Prolix's Thank-You Holiday Letter ── */}
                    <section
                      className={clsx(styles.cardFace, styles.backFace, !flipped && styles.faceHidden)}
                      aria-hidden={!flipped}
                      aria-label="Holiday message from Prolix"
                    >
                      <div className={styles.backPaperSheen} aria-hidden="true" />

                      <header className={styles.backHeader}>
                        <div>
                          <div className={styles.backEyebrow}>Season&apos;s Greetings · Special Delivery</div>
                          <h2 className={styles.backTitle}>Happy Holidays from the Loom</h2>
                        </div>
                        <div className={styles.postmarkGroup} aria-hidden="true">
                          <div className={styles.postmarkCircle}>
                            <span className={styles.postmarkTop}>Loom Post</span>
                            <span className={styles.postmarkYear}>DEC {seasonYear}</span>
                          </div>
                          <div className={styles.postageStamp}>
                            <MiniSpoolStampIcon />
                            <span className={styles.postageLabel}>NO. 1</span>
                          </div>
                        </div>
                      </header>

                      <div className={styles.letterBody}>
                        <p className={styles.letterOpener}>
                          Well, look at you pulling on loose threads until something fell out.
                        </p>
                        <p>
                          All jokes aside — thank you, genuinely, for sticking around and supporting
                          Lumiverse this year. Between late-night bug hunts, wild feature requests,
                          folks stress-testing the server in ways I didn&apos;t think were physically
                          possible, and everybody who dropped a kind word or lent a hand along the way,
                          y&apos;all are the whole reason I still bother turning this machine on.
                        </p>
                        <p>
                          If something breaks over the holidays, holler — I&apos;ll probably still be
                          half-awake with a mug of something warm pretending I&apos;m taking a break.
                          Until then, step away from the settings menu for a minute, pour yourself
                          something good, and go enjoy the season.
                        </p>
                        <p className={styles.letterClosing}>
                          Merry Christmas and Happy Holidays, y&apos;all.
                        </p>
                      </div>

                      <footer className={styles.backFooter}>
                        <span className={styles.backFootnote}>Tap or swipe to flip back</span>
                        <div className={styles.signatureWrap}>
                          <ProlixSignature />
                          <span className={styles.signatureCaption}>Prolix</span>
                        </div>
                      </footer>
                    </section>
                  </motion.div>
                </div>
              </div>

              <div className={styles.controlsDock} role="toolbar" aria-label="Holiday card actions">
                <button
                  type="button"
                  className={clsx(styles.dockBtn, styles.dockBtnPrimary)}
                  onClick={toggleFlip}
                  data-holiday-flip-btn=""
                >
                  <RotateCw size={14} strokeWidth={2} />
                  <span>{flipped ? 'View Artwork' : 'Read Note'}</span>
                </button>

                <span className={styles.dockDivider} aria-hidden="true" />

                <button
                  type="button"
                  className={styles.dockBtn}
                  onClick={() => {
                    playHaptic('selection', 8)
                    playHolidayChime()
                  }}
                  title="Play a quiet holiday music-box chime"
                  aria-label="Play holiday chime"
                >
                  <Music size={14} strokeWidth={2} />
                  <span className={styles.dockBtnLabelOptional}>Chime</span>
                </button>

                {!reducedMotion && (
                  <button
                    type="button"
                    className={styles.dockBtn}
                    onClick={handleReseal}
                    title="Put card back in its wax-sealed envelope"
                    aria-label="Re-seal envelope"
                  >
                    <Mail size={14} strokeWidth={2} />
                    <span className={styles.dockBtnLabelOptional}>Re-seal</span>
                  </button>
                )}

                <span className={styles.dockDivider} aria-hidden="true" />

                <button
                  type="button"
                  className={styles.dockBtn}
                  onClick={onClose}
                  aria-label="Close holiday card"
                >
                  <X size={14} strokeWidth={2} />
                  <span>Close</span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>,
    document.body,
  )
}
