import type { ReviewBadgeId } from './achievements'
import styles from './YearInReview.module.css'

/** 12-ray Lumiverse geometric starburst emblem (replaces Unicode dingbats/asterisks). */
export function StarburstMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <path
        d="M32 2L35.4 22.2L50 7.8L40.4 25.6L60.2 21.8L42.8 32L60.2 42.2L40.4 38.4L50 56.2L35.4 41.8L32 62L28.6 41.8L14 56.2L23.6 38.4L3.8 42.2L21.2 32L3.8 21.8L23.6 25.6L14 7.8L28.6 22.2L32 2Z"
        fill="currentColor"
      />
      <circle cx="32" cy="32" r="5.5" fill="var(--scene-bg, #e3daff)" />
    </svg>
  )
}

/** Layered celestial astrolabe for Chapter 0 ("The opening"). */
export function IntroAstrolabe() {
  return (
    <div className={styles.astrolabe} aria-hidden="true">
      <svg viewBox="0 0 220 150" fill="none" className={styles.astrolabeSvg}>
        <ellipse cx="110" cy="75" rx="98" ry="40" transform="rotate(-20 110 75)" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.4" />
        <ellipse cx="110" cy="75" rx="94" ry="36" transform="rotate(24 110 75)" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.2" strokeDasharray="5 5" />
        <circle cx="110" cy="75" r="46" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.2" />
        <g className={styles.spinSlow}>
          <path
            d="M110 35L114.5 62.5L138 47L122.5 70.5L150 75L122.5 79.5L138 103L114.5 87.5L110 115L105.5 87.5L82 103L97.5 79.5L70 75L97.5 70.5L82 47L105.5 62.5L110 35Z"
            fill="var(--scene-accent)"
          />
          <circle cx="110" cy="75" r="7" fill="var(--scene-bg)" />
        </g>
        <path d="M36 42L38.5 48.5L45 51L38.5 53.5L36 60L33.5 53.5L27 51L33.5 48.5L36 42Z" fill="var(--scene-accent)" />
        <path d="M185 92L187 97L192 99L187 101L185 106L183 101L178 99L183 97L185 92Z" fill="currentColor" fillOpacity="0.7" />
        <circle cx="171" cy="44" r="3" fill="var(--scene-accent)" />
        <circle cx="48" cy="106" r="2.5" fill="currentColor" fillOpacity="0.55" />
      </svg>
    </div>
  )
}

/** Four-point radiant star for demo portraits & accent callouts (replaces ✦). */
export function RadiantStar({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <path d="M32 4C34.2 20.5 43.5 29.8 60 32C43.5 34.2 34.2 43.5 32 60C29.8 43.5 20.5 34.2 4 32C20.5 29.8 29.8 20.5 32 4Z" fill="currentColor" />
      <path d="M49 11L50.8 15.2L55 17L50.8 18.8L49 23L47.2 18.8L43 17L47.2 15.2L49 11Z" fill="currentColor" fillOpacity="0.65" />
    </svg>
  )
}

/** Geometric prism turbine for Chapter 3 ("Your creative engine"). */
export function EngineCoreArt() {
  return (
    <div className={styles.engineArt} aria-hidden="true">
      <svg viewBox="0 0 132 132" fill="none" className={styles.engineSvg}>
        <circle cx="66" cy="66" r="60" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.2" strokeDasharray="4 4" />
        <g className={styles.spinReverse}>
          <polygon points="66,10 81,48 122,66 81,84 66,122 51,84 10,66 51,48" stroke="var(--scene-accent)" strokeWidth="1.8" fill="var(--scene-accent)" fillOpacity="0.14" />
          <polygon points="66,18 98,34 114,66 98,98 66,114 34,98 18,66 34,34" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.2" />
        </g>
        <circle cx="66" cy="66" r="24" fill="var(--scene-bg)" stroke="var(--scene-accent)" strokeWidth="2" />
        <path d="M66 50L70.5 61.5L82 66L70.5 70.5L66 82L61.5 70.5L50 66L61.5 61.5L66 50Z" fill="var(--scene-accent)" />
      </svg>
    </div>
  )
}

/** Fanned alternate-script cards for Chapter 5 ("One more version"). */
export function SwipeDeckArt() {
  return (
    <div className={styles.swipeArt} aria-hidden="true">
      <svg viewBox="0 0 168 124" fill="none" className={styles.swipeSvg}>
        <g transform="rotate(-15 58 68)">
          <rect x="22" y="20" width="76" height="90" rx="13" fill="#b7b0f5" stroke="currentColor" strokeWidth="2" />
          <line x1="36" y1="42" x2="78" y2="42" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="36" y1="54" x2="68" y2="54" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2.5" strokeLinecap="round" />
        </g>
        <g transform="rotate(13 110 68)">
          <rect x="70" y="20" width="76" height="90" rx="13" fill="#ff8f73" stroke="currentColor" strokeWidth="2" />
          <line x1="86" y1="42" x2="128" y2="42" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="86" y1="54" x2="118" y2="54" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2.5" strokeLinecap="round" />
        </g>
        <rect x="46" y="14" width="76" height="92" rx="14" fill="#fff3c4" stroke="currentColor" strokeWidth="2.2" />
        <path d="M84 40C74.6 40 67 47.6 67 57C67 66.4 74.6 74 84 74C91.4 74 97.7 69.2 99.9 62.6" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
        <path d="M75 35L66.5 41.5L74 49" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="84" cy="57" r="3.5" fill="var(--scene-accent)" />
      </svg>
    </div>
  )
}

/** Ascending comet/spark glyph for Chapter 7 streak hero (replaces ↗). */
export function StreakCometGlyph() {
  return (
    <svg width="52" height="52" viewBox="0 0 56 56" fill="none" className={styles.streakGlyph} aria-hidden="true">
      <path d="M10 46L41 15" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M23 14H42V33" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 25L16.2 30.2L21.5 32.5L16.2 34.8L14 40L11.8 34.8L6.5 32.5L11.8 30.2L14 25Z" fill="currentColor" />
    </svg>
  )
}

/** Receipt / API price-tag spark icon for Chapter 4 cost shocker card. */
export function ReceiptSparkIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M7 4.5C7 3.67 7.67 3 8.5 3H23.5C24.33 3 25 3.67 25 4.5V27.5L22 25.3L19 27.5L16 25.3L13 27.5L10 25.3L7 27.5V4.5Z"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinejoin="round"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <path d="M16 8.5V20.5M19.2 11.2C19.2 9.9 17.8 9.2 16 9.2C14.2 9.2 12.9 10 12.9 11.4C12.9 14.3 19.3 13.4 19.3 16.6C19.3 18.1 17.9 19 16 19C14.1 19 12.6 18.1 12.6 16.7" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  )
}

/** Tiny celestial time-of-day axis icons for Chapter 7 hour chart. */
export function CircadianIcon({ kind }: { kind: 'moon' | 'sun' }) {
  if (kind === 'moon') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M13.2 10.1A5.6 5.6 0 0 1 5.9 2.8a5.6 5.6 0 1 0 7.3 7.3Z" fill="currentColor" />
      </svg>
    )
  }
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="3.3" fill="currentColor" />
      <path d="M8 1.4V3.1M8 12.9V14.6M1.4 8H3.1M12.9 8H14.6M3.3 3.3L4.5 4.5M11.5 11.5L12.7 12.7M12.7 3.3L11.5 4.5M4.5 11.5L3.3 12.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** Bespoke vector badge emblems for Chapter 8 (replaces all Unicode dingbat symbols). */
export function BadgeGlyph({ id }: { id: ReviewBadgeId }) {
  switch (id) {
    case 'streak':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="20" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
          <path d="M13 33L23 23L28 28L36 16" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M29 16H36V23" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M17 14L18.5 17.5L22 19L18.5 20.5L17 24L15.5 20.5L12 19L15.5 17.5L17 14Z" fill="currentColor" />
        </svg>
      )
    case 'worlds':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="10.5" stroke="currentColor" strokeWidth="2.4" />
          <ellipse cx="24" cy="24" rx="20" ry="7.5" transform="rotate(-24 24 24)" stroke="currentColor" strokeWidth="2" />
          <circle cx="37" cy="14" r="2.6" fill="currentColor" />
          <path d="M24 17.5L25.6 22.4L30.5 24L25.6 25.6L24 30.5L22.4 25.6L17.5 24L22.4 22.4L24 17.5Z" fill="currentColor" />
        </svg>
      )
    case 'director':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <rect x="9" y="16" width="30" height="22" rx="4" stroke="currentColor" strokeWidth="2.4" />
          <path d="M9 16L37 9L39 15L10 21Z" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M21 23.5L29.5 28L21 32.5V23.5Z" fill="currentColor" />
        </svg>
      )
    case 'tokens':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <polygon points="24,6 40,18 34,39 14,39 8,18" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" fill="currentColor" fillOpacity="0.1" />
          <path d="M8 18H40M24 6L17 18L24 39L31 18L24 6Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      )
    case 'night':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <path d="M35.5 29.8A13.5 13.5 0 0 1 18.2 12.5a13.5 13.5 0 1 0 17.3 17.3Z" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" fill="currentColor" fillOpacity="0.14" />
          <path d="M32 11L33.5 14.5L37 16L33.5 17.5L32 21L30.5 17.5L27 16L30.5 14.5L32 11Z" fill="currentColor" />
          <circle cx="38" cy="23" r="1.8" fill="currentColor" />
        </svg>
      )
    case 'models':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <rect x="18" y="18" width="12" height="12" rx="2.5" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="14" cy="14" r="4.5" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="34" cy="14" r="4.5" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="14" cy="34" r="4.5" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="34" cy="34" r="4.5" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="24" cy="24" r="2.2" fill="currentColor" />
        </svg>
      )
    case 'beginning':
      return (
        <svg width="42" height="42" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="18" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.8" strokeDasharray="3 3" />
          <path d="M24 8C25.8 18.4 29.6 22.2 40 24C29.6 25.8 25.8 29.6 24 40C22.2 29.6 18.4 25.8 8 24C18.4 22.2 22.2 18.4 24 8Z" stroke="currentColor" strokeWidth="2.4" fill="currentColor" fillOpacity="0.16" />
        </svg>
      )
  }
}

/** Full-bleed Spotify/Apple Wrapped-style kinetic geometric SVG stage behind each chapter. */
export function SceneBackdrop({ step }: { step: number }) {
  return (
    <div className={styles.backdrop} aria-hidden="true">
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice" fill="none" className={styles.backdropSvg}>
        {step === 0 && (
          <g opacity="0.22">
            <circle cx="880" cy="140" r="260" stroke="var(--scene-accent)" strokeWidth="2" />
            <circle cx="880" cy="140" r="190" stroke="currentColor" strokeDasharray="8 8" strokeWidth="1.5" />
            <circle cx="110" cy="880" r="280" stroke="var(--scene-accent)" strokeWidth="2" />
            <path d="M-80 620C220 460 440 820 1080 520" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
          </g>
        )}
        {step === 1 && (
          <g opacity="0.18">
            <path d="M-60 780C180 620 340 860 560 700C780 540 900 690 1080 560" stroke="var(--scene-accent)" strokeWidth="44" strokeLinecap="round" />
            <path d="M-60 220C200 340 420 120 680 260C860 350 960 200 1080 260" stroke="var(--scene-accent)" strokeWidth="20" strokeLinecap="round" />
          </g>
        )}
        {step === 2 && (
          <g opacity="0.2">
            <circle cx="150" cy="210" r="190" fill="var(--scene-accent)" fillOpacity="0.22" />
            <circle cx="870" cy="810" r="240" fill="var(--scene-accent)" fillOpacity="0.18" />
            <circle cx="500" cy="430" r="320" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" strokeDasharray="6 8" />
          </g>
        )}
        {step === 3 && (
          <g opacity="0.18">
            <circle cx="500" cy="500" r="420" stroke="var(--scene-accent)" strokeWidth="1.5" />
            <circle cx="500" cy="500" r="300" stroke="var(--scene-accent)" strokeWidth="1.2" strokeDasharray="6 6" />
            <line x1="80" y1="500" x2="920" y2="500" stroke="currentColor" strokeOpacity="0.22" />
            <line x1="500" y1="80" x2="500" y2="920" stroke="currentColor" strokeOpacity="0.22" />
          </g>
        )}
        {step === 4 && (
          <g opacity="0.2">
            <polygon points="900,80 980,220 820,220" stroke="var(--scene-accent)" strokeWidth="3" />
            <circle cx="110" cy="180" r="160" stroke="var(--scene-accent)" strokeWidth="28" strokeOpacity="0.35" />
            <path d="M-40 840Q260 720 520 850T1060 790" stroke="var(--scene-accent)" strokeWidth="26" fill="none" strokeOpacity="0.3" />
          </g>
        )}
        {step === 5 && (
          <g opacity="0.16">
            <rect x="760" y="90" width="180" height="230" rx="26" transform="rotate(16 850 205)" stroke="var(--scene-accent)" strokeWidth="4" />
            <rect x="60" y="690" width="190" height="240" rx="26" transform="rotate(-14 155 810)" stroke="var(--scene-accent)" strokeWidth="4" />
          </g>
        )}
        {step === 6 && (
          <g opacity="0.2">
            <path d="M90 140C340 140 240 860 520 860C760 860 690 220 930 220" stroke="var(--scene-accent)" strokeWidth="3" strokeDasharray="10 10" />
            <circle cx="90" cy="140" r="10" fill="var(--scene-accent)" />
            <circle cx="930" cy="220" r="10" fill="var(--scene-accent)" />
          </g>
        )}
        {step === 7 && (
          <g opacity="0.18">
            <circle cx="500" cy="960" r="460" stroke="var(--scene-accent)" strokeWidth="2" />
            <circle cx="500" cy="960" r="350" stroke="var(--scene-accent)" strokeWidth="1.5" strokeDasharray="5 7" />
            <circle cx="850" cy="170" r="68" fill="var(--scene-accent)" fillOpacity="0.28" />
          </g>
        )}
        {step === 8 && (
          <g opacity="0.2">
            <circle cx="500" cy="120" r="340" stroke="var(--scene-accent)" strokeWidth="1.5" strokeDasharray="4 8" />
            <polygon points="140,180 156,214 192,220 165,245 172,280 140,262 108,280 115,245 88,220 124,214" stroke="var(--scene-accent)" strokeWidth="2" />
            <polygon points="870,740 884,770 916,775 892,797 898,828 870,812 842,828 848,797 824,775 856,770" stroke="var(--scene-accent)" strokeWidth="2" />
          </g>
        )}
        {step === 9 && (
          <g opacity="0.22">
            <circle cx="140" cy="180" r="220" fill="var(--scene-accent)" fillOpacity="0.18" />
            <circle cx="880" cy="840" r="260" fill="#ff7d63" fillOpacity="0.18" />
          </g>
        )}
      </svg>
    </div>
  )
}
