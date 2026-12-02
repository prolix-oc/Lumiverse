import { formatReviewUsd, type YearInReview } from '@/api/year-in-review'
import { reviewBadges, type ReviewBadgeId } from './achievements'
import { reviewQuip } from './quips'

export const REVIEW_CARD_WIDTH = 1080
export const REVIEW_CARD_HEIGHT = 1440

export type ReviewCardTheme = 'obsidian' | 'lavender' | 'solar' | 'emerald'

export interface ReviewCardOptions {
  demo: boolean
  includeNames: boolean
  includeCost?: boolean
  theme?: ReviewCardTheme
}

interface Palette {
  bgStops: readonly [string, string, string]
  glowA: string
  glowB: string
  ink: string
  muted: string
  cardFill: string
  cardStroke: string
  heroFill: string
  heroInk: string
  heroMuted: string
  costFill: string
  costStroke: string
  costAccent: string
  barTrack: string
  barFill: string
  barPeak: string
  accent: string
  frameBorder: string
}

const PALETTES: Record<ReviewCardTheme, Palette> = {
  obsidian: {
    bgStops: ['#100c1d', '#1d1536', '#120e22'],
    glowA: 'rgba(124, 77, 255, 0.34)',
    glowB: 'rgba(255, 107, 87, 0.24)',
    ink: '#f7f3ff',
    muted: '#b5abd0',
    cardFill: 'rgba(255, 255, 255, 0.065)',
    cardStroke: 'rgba(255, 255, 255, 0.13)',
    heroFill: '#d2c2ff',
    heroInk: '#19122c',
    heroMuted: '#47396e',
    costFill: 'rgba(255, 117, 89, 0.13)',
    costStroke: 'rgba(255, 129, 102, 0.45)',
    costAccent: '#ff856b',
    barTrack: 'rgba(255, 255, 255, 0.07)',
    barFill: '#7b63c9',
    barPeak: '#ff7559',
    accent: '#c9f66f',
    frameBorder: 'rgba(255, 255, 255, 0.11)',
  },
  lavender: {
    bgStops: ['#efe8ff', '#dfd3ff', '#cbbbfa'],
    glowA: 'rgba(255, 245, 230, 0.72)',
    glowB: 'rgba(255, 132, 102, 0.26)',
    ink: '#241d37',
    muted: '#5d5179',
    cardFill: 'rgba(255, 251, 244, 0.82)',
    cardStroke: 'rgba(36, 29, 55, 0.10)',
    heroFill: '#241d37',
    heroInk: '#f5eeff',
    heroMuted: '#c5b7e6',
    costFill: 'rgba(36, 29, 55, 0.075)',
    costStroke: 'rgba(226, 91, 66, 0.42)',
    costAccent: '#d94e34',
    barTrack: 'rgba(36, 29, 55, 0.07)',
    barFill: '#8b72bf',
    barPeak: '#ef6b51',
    accent: '#ef6b51',
    frameBorder: 'rgba(36, 29, 55, 0.12)',
  },
  solar: {
    bgStops: ['#fff2e2', '#ffd6ba', '#ffb899'],
    glowA: 'rgba(255, 232, 148, 0.55)',
    glowB: 'rgba(242, 100, 73, 0.25)',
    ink: '#2c1511',
    muted: '#6e3d34',
    cardFill: 'rgba(255, 252, 247, 0.80)',
    cardStroke: 'rgba(44, 21, 17, 0.11)',
    heroFill: '#2c1511',
    heroInk: '#fff1e6',
    heroMuted: '#e3b8a8',
    costFill: 'rgba(44, 21, 17, 0.075)',
    costStroke: 'rgba(44, 21, 17, 0.26)',
    costAccent: '#b8371d',
    barTrack: 'rgba(44, 21, 17, 0.08)',
    barFill: '#d1755e',
    barPeak: '#2c1511',
    accent: '#e04f33',
    frameBorder: 'rgba(44, 21, 17, 0.13)',
  },
  emerald: {
    bgStops: ['#0c1e1a', '#15332b', '#0e241f'],
    glowA: 'rgba(69, 179, 147, 0.28)',
    glowB: 'rgba(244, 198, 104, 0.20)',
    ink: '#eefaf5',
    muted: '#9ec5b8',
    cardFill: 'rgba(238, 250, 245, 0.068)',
    cardStroke: 'rgba(238, 250, 245, 0.14)',
    heroFill: '#9be8cd',
    heroInk: '#0f2520',
    heroMuted: '#2d594e',
    costFill: 'rgba(244, 198, 104, 0.12)',
    costStroke: 'rgba(244, 198, 104, 0.42)',
    costAccent: '#f4c668',
    barTrack: 'rgba(238, 250, 245, 0.08)',
    barFill: '#468f7c',
    barPeak: '#f4c668',
    accent: '#f4c668',
    frameBorder: 'rgba(238, 250, 245, 0.12)',
  },
}

const MONTH_INITIALS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const
const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const

function compactCount(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return value.toLocaleString()
}

function drawStarburst(ctx: CanvasRenderingContext2D, cx: number, cy: number, outerR: number, innerR: number, points: number, fill: string, holeColor?: string) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.beginPath()
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR
    const angle = (i * Math.PI) / points - Math.PI / 2
    const x = Math.cos(angle) * r
    const y = Math.sin(angle) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  if (holeColor) {
    ctx.beginPath()
    ctx.arc(0, 0, innerR * 0.42, 0, Math.PI * 2)
    ctx.fillStyle = holeColor
    ctx.fill()
  }
  ctx.restore()
}

function drawVectorGlyph(
  ctx: CanvasRenderingContext2D,
  kind: 'chat' | 'prism' | 'receipt' | ReviewBadgeId | 'calendar',
  cx: number,
  cy: number,
  radius: number,
  color: string,
) {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(2, radius * 0.14)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (kind) {
    case 'chat': {
      ctx.beginPath()
      ctx.roundRect(-radius * 0.85, -radius * 0.72, radius * 1.7, radius * 1.24, radius * 0.36)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-radius * 0.25, radius * 0.52)
      ctx.lineTo(-radius * 0.52, radius * 0.86)
      ctx.lineTo(radius * 0.08, radius * 0.52)
      ctx.stroke()
      break
    }
    case 'prism':
    case 'tokens': {
      ctx.beginPath()
      ctx.moveTo(0, -radius * 0.9)
      ctx.lineTo(radius * 0.86, -radius * 0.2)
      ctx.lineTo(radius * 0.52, radius * 0.84)
      ctx.lineTo(-radius * 0.52, radius * 0.84)
      ctx.lineTo(-radius * 0.86, -radius * 0.2)
      ctx.closePath()
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-radius * 0.84, -radius * 0.2)
      ctx.lineTo(radius * 0.84, -radius * 0.2)
      ctx.moveTo(0, -radius * 0.9)
      ctx.lineTo(0, radius * 0.84)
      ctx.stroke()
      break
    }
    case 'receipt': {
      ctx.beginPath()
      ctx.roundRect(-radius * 0.72, -radius * 0.88, radius * 1.44, radius * 1.76, radius * 0.22)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, -radius * 0.54)
      ctx.lineTo(0, radius * 0.54)
      ctx.moveTo(radius * 0.3, -radius * 0.26)
      ctx.bezierCurveTo(radius * 0.3, -radius * 0.46, -radius * 0.3, -radius * 0.46, -radius * 0.3, -radius * 0.2)
      ctx.bezierCurveTo(-radius * 0.3, radius * 0.04, radius * 0.32, -radius * 0.02, radius * 0.32, radius * 0.22)
      ctx.bezierCurveTo(radius * 0.32, radius * 0.46, -radius * 0.3, radius * 0.46, -radius * 0.3, radius * 0.26)
      ctx.stroke()
      break
    }
    case 'streak': {
      ctx.beginPath()
      ctx.moveTo(-radius * 0.72, radius * 0.65)
      ctx.lineTo(radius * 0.62, -radius * 0.65)
      ctx.moveTo(radius * 0.06, -radius * 0.65)
      ctx.lineTo(radius * 0.62, -radius * 0.65)
      ctx.lineTo(radius * 0.62, -radius * 0.08)
      ctx.stroke()
      break
    }
    case 'director': {
      ctx.beginPath()
      ctx.arc(0, 0, radius * 0.72, -Math.PI * 0.8, Math.PI * 0.68)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-radius * 0.22, -radius * 0.86)
      ctx.lineTo(-radius * 0.64, -radius * 0.48)
      ctx.lineTo(-radius * 0.14, -radius * 0.28)
      ctx.stroke()
      break
    }
    case 'worlds': {
      ctx.beginPath()
      ctx.arc(0, 0, radius * 0.5, 0, Math.PI * 2)
      ctx.stroke()
      ctx.save()
      ctx.rotate(-0.4)
      ctx.beginPath()
      ctx.ellipse(0, 0, radius * 0.94, radius * 0.34, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
      break
    }
    case 'night': {
      ctx.beginPath()
      ctx.arc(-radius * 0.08, 0, radius * 0.72, 0.55, Math.PI * 1.65)
      ctx.arc(radius * 0.32, -radius * 0.22, radius * 0.58, Math.PI * 1.52, 0.72, true)
      ctx.closePath()
      ctx.stroke()
      break
    }
    case 'models': {
      const o = radius * 0.48
      for (const [dx, dy] of [[-o, -o], [o, -o], [-o, o], [o, o]] as const) {
        ctx.beginPath()
        ctx.arc(dx, dy, radius * 0.24, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.roundRect(-radius * 0.26, -radius * 0.26, radius * 0.52, radius * 0.52, radius * 0.1)
      ctx.stroke()
      break
    }
    case 'calendar': {
      ctx.beginPath()
      ctx.roundRect(-radius * 0.76, -radius * 0.64, radius * 1.52, radius * 1.4, radius * 0.24)
      ctx.moveTo(-radius * 0.76, -radius * 0.18)
      ctx.lineTo(radius * 0.76, -radius * 0.18)
      ctx.moveTo(-radius * 0.36, -radius * 0.84)
      ctx.lineTo(-radius * 0.36, -radius * 0.46)
      ctx.moveTo(radius * 0.36, -radius * 0.84)
      ctx.lineTo(radius * 0.36, -radius * 0.46)
      ctx.stroke()
      break
    }
    case 'beginning': {
      drawStarburst(ctx, 0, 0, radius * 0.88, radius * 0.28, 4, color)
      break
    }
  }
  ctx.restore()
}

/** Draw a self-contained 1080×1440 PNG. No remote images, message text or HTML capture. */
export async function renderReviewCard(data: YearInReview, options: ReviewCardOptions): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = REVIEW_CARD_WIDTH
  canvas.height = REVIEW_CARD_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const ctx = context

  const theme = options.theme ?? 'obsidian'
  const includeCost = options.includeCost ?? true
  const p = PALETTES[theme]
  const format = (value: number) => value.toLocaleString()

  function cardBox(x: number, y: number, width: number, height: number, fill: string, stroke = p.cardStroke, radius = 26) {
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, radius)
    ctx.fillStyle = fill
    ctx.fill()
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }

  function fittedText(
    value: string,
    x: number,
    y: number,
    size: number,
    color = p.ink,
    weight = 650,
    maxWidth = 920,
    minSize = 18,
  ) {
    let currentSize = size
    ctx.font = `${weight} ${currentSize}px system-ui, -apple-system, sans-serif`
    ctx.fillStyle = color
    while (ctx.measureText(value).width > maxWidth && currentSize > minSize) {
      currentSize--
      ctx.font = `${weight} ${currentSize}px system-ui, -apple-system, sans-serif`
    }
    let textValue = value
    if (ctx.measureText(textValue).width > maxWidth) {
      const graphemes = Array.from(textValue)
      while (graphemes.length && ctx.measureText(graphemes.join('') + '…').width > maxWidth) graphemes.pop()
      textValue = graphemes.join('') + '…'
    }
    ctx.fillText(textValue, x, y)
  }

  function wrappedLines(value: string, size: number, weight: number, maxWidth: number, maxLines: number): string[] {
    ctx.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`
    const words = value.split(/\s+/).filter(Boolean)
    const lines: string[] = []
    let current = ''
    for (const word of words) {
      const next = current ? `${current} ${word}` : word
      if (ctx.measureText(next).width <= maxWidth || !current) {
        current = next
      } else {
        lines.push(current)
        current = word
      }
    }
    if (current) lines.push(current)
    if (lines.length <= maxLines) return lines
    const kept = lines.slice(0, maxLines)
    const tail = Array.from(kept[maxLines - 1])
    while (tail.length && ctx.measureText(tail.join('') + '…').width > maxWidth) tail.pop()
    kept[maxLines - 1] = tail.join('') + '…'
    return kept
  }

  // 1. Multi-stop background + atmospheric Wrapped radial glows + geometric orbital arcs
  const bg = ctx.createLinearGradient(0, 0, canvas.width * 0.85, canvas.height)
  bg.addColorStop(0, p.bgStops[0])
  bg.addColorStop(0.52, p.bgStops[1])
  bg.addColorStop(1, p.bgStops[2])
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const glowTop = ctx.createRadialGradient(920, 190, 20, 920, 190, 520)
  glowTop.addColorStop(0, p.glowA)
  glowTop.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = glowTop
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const glowBottom = ctx.createRadialGradient(160, 1180, 30, 160, 1180, 560)
  glowBottom.addColorStop(0, p.glowB)
  glowBottom.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = glowBottom
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  // Subtle orbital poster geometry
  ctx.save()
  ctx.strokeStyle = p.frameBorder
  ctx.lineWidth = 1.6
  ctx.beginPath()
  ctx.arc(930, 220, 185, 0, Math.PI * 2)
  ctx.stroke()
  ctx.setLineDash([7, 9])
  ctx.beginPath()
  ctx.arc(930, 220, 128, 0, Math.PI * 2)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.roundRect(34, 34, canvas.width - 68, canvas.height - 68, 38)
  ctx.stroke()
  ctx.restore()

  // 2. Top Brand & Period Pill Header
  drawStarburst(ctx, 84, 88, 15, 5.5, 8, p.accent)
  fittedText('LUMIVERSE', 110, 96, 22, p.ink, 850, 300)

  const badgeLabel = options.demo
    ? 'DEMO · FICTIONAL STATS'
    : data.year === new Date().getFullYear()
      ? `${data.year} · YEAR SO FAR`
      : `${data.year} · YEAR IN REVIEW`
  ctx.font = '700 16px system-ui, -apple-system, sans-serif'
  const pillW = Math.min(420, ctx.measureText(badgeLabel).width + 36)
  cardBox(1008 - pillW, 64, pillW, 44, p.cardFill, p.cardStroke, 22)
  ctx.textAlign = 'center'
  fittedText(badgeLabel, 1008 - pillW / 2, 92, 16, p.ink, 750, pillW - 24, 13)
  ctx.textAlign = 'left'

  // 3. Dramatic Year Display + Vector Starburst + Editorial Headline
  ctx.save()
  ctx.font = '900 184px system-ui, -apple-system, sans-serif'
  ctx.strokeStyle = p.cardStroke
  ctx.lineWidth = 3
  ctx.strokeText(String(data.year), 76, 286)
  ctx.restore()
  fittedText(String(data.year), 68, 280, 184, p.ink, 900, 760)
  drawStarburst(ctx, 930, 220, 68, 22, 10, p.costAccent, p.bgStops[1])

  fittedText('A year of', 72, 336, 38, p.muted, 550, 420)
  ctx.font = 'italic 62px Georgia, serif'
  ctx.fillStyle = p.ink
  ctx.fillText('“what happens next?”', 70, 400)

  const headlineQuip = reviewQuip('tokens', data.tokens.total)
    ?? reviewQuip('messages', data.messages)
    ?? reviewQuip('swipes', data.swipes)
    ?? reviewQuip('streak', data.rhythm.longestStreak)
  if (headlineQuip) {
    drawStarburst(ctx, 82, 430, 8, 3, 4, p.accent)
    fittedText(headlineQuip.text, 100, 437, 20, p.muted, 550, 904, 15)
  }

  // 4. Bento Stat Grid (y = 458..850)
  const cost = data.tokens.estimatedCost
  const hasTokenActivity = data.tokens.total > 0 || cost.pricedVersions > 0
  const showCostBanner = includeCost && hasTokenActivity
  const displayUsd = cost.pricedVersions > 0 ? cost.usd : cost.unpricedFallbackUsd
  const costIsBenchmark = cost.pricedVersions === 0 && cost.unpricedFallbackUsd > 0

  // Row 1: Primary Pair (Messages + Recorded Tokens)
  cardBox(72, 460, 458, 128, p.cardFill, p.cardStroke, 26)
  drawVectorGlyph(ctx, 'chat', 490, 498, 18, p.muted)
  fittedText(format(data.messages), 98, 524, 50, p.ink, 850, 365)
  fittedText(`messages · ${compactCount(data.sent)} sent · ${format(data.chats)} chats`, 98, 562, 18, p.muted, 550, 406, 14)

  cardBox(550, 460, 458, 128, p.heroFill, 'transparent', 26)
  drawVectorGlyph(ctx, 'prism', 968, 498, 18, p.heroMuted)
  fittedText(format(data.tokens.total), 576, 524, 50, p.heroInk, 850, 365)
  fittedText(`recorded tokens¹ · ${compactCount(data.tokens.input)} in / ${compactCount(data.tokens.output)} out`, 576, 562, 18, p.heroMuted, 600, 406, 14)

  if (showCostBanner) {
    // Row 2: Full-Width "THE API TAB" Cost Shocker Ticket Banner
    cardBox(72, 602, 936, 122, p.costFill, p.costStroke, 26)
    drawVectorGlyph(ctx, 'receipt', 114, 663, 24, p.costAccent)

    const costHeader = costIsBenchmark ? 'BENCHMARK API VALUE²' : 'ESTIMATED API TAB²'
    fittedText(costHeader, 154, 636, 14, p.costAccent, 800, 310, 12)
    const usdLabel = `${displayUsd > 0 ? '~' : ''}${formatReviewUsd(displayUsd)}`
    fittedText(usdLabel, 154, 694, 48, p.ink, 900, 290, 28)

    // Vertical ticket perforation divider
    ctx.save()
    ctx.strokeStyle = p.costStroke
    ctx.lineWidth = 1.5
    ctx.setLineDash([6, 6])
    ctx.beginPath()
    ctx.moveTo(462, 620)
    ctx.lineTo(462, 706)
    ctx.stroke()
    ctx.restore()

    const costQuip = reviewQuip('cost', displayUsd)?.text ?? 'Estimated at public per-token rates.'
    const quipLines = wrappedLines(costQuip, 20, 600, 514, 2)
    quipLines.forEach((line, idx) => {
      fittedText(line, 486, (quipLines.length === 1 ? 664 : 648) + idx * 26, 20, p.ink, 600, 502, 16)
    })
    const savings = cost.pricedVersions > 0 ? cost.uncachedUsd - cost.usd : 0
    const costSub = costIsBenchmark
      ? 'Blended mid-tier benchmark (model metadata not recorded)'
      : savings >= 0.5
        ? `Uncached list value ~${formatReviewUsd(cost.uncachedUsd)} · caching saved ~${formatReviewUsd(savings)}`
        : cost.byModel[0]
          ? `Top tab: ${cost.byModel[0].name} (~${formatReviewUsd(cost.byModel[0].usd)})`
          : 'Estimated at current public API rates'
    fittedText(costSub, 486, 706, 15, p.muted, 550, 502, 12)

    // Row 3: 4-Column Bento Strip (Streak, Swipes, Characters, Active Days)
    const strip: ReadonlyArray<readonly [string, string, 'streak' | 'director' | 'worlds' | 'calendar']> = [
      [format(data.rhythm.longestStreak), 'day streak', 'streak'],
      [format(data.swipes), 'alt takes', 'director'],
      [format(data.characterCount), 'characters', 'worlds'],
      [format(data.activeDays), 'active days', 'calendar'],
    ]
    strip.forEach(([val, lbl, icon], idx) => {
      const sx = 72 + idx * 238
      cardBox(sx, 738, 222, 112, p.cardFill, p.cardStroke, 22)
      drawVectorGlyph(ctx, icon, sx + 192, 768, 13, p.muted)
      fittedText(val, sx + 22, 796, 36, p.ink, 850, 154, 20)
      fittedText(lbl, sx + 22, 828, 16, p.muted, 550, 178, 13)
    })
  } else {
    // Classic 2x2 Secondary Bento Grid when cost banner is hidden or zero tokens
    const secondary: ReadonlyArray<readonly [string, string, 'streak' | 'director' | 'worlds' | 'calendar']> = [
      [format(data.rhythm.longestStreak), 'day sending streak', 'streak'],
      [format(data.swipes), 'alternate takes', 'director'],
      [format(data.characterCount), 'characters in my orbit', 'worlds'],
      [format(data.activeDays), 'active story days', 'calendar'],
    ]
    secondary.forEach(([val, lbl, icon], idx) => {
      const sx = 72 + (idx % 2) * 478
      const sy = 602 + Math.floor(idx / 2) * 130
      cardBox(sx, sy, 458, 118, p.cardFill, p.cardStroke, 24)
      drawVectorGlyph(ctx, icon, sx + 418, sy + 36, 16, p.muted)
      fittedText(val, sx + 26, sy + 64, 44, p.ink, 850, 368, 22)
      fittedText(lbl, sx + 26, sy + 97, 18, p.muted, 550, 404, 14)
    })
  }

  // 5. Spotlight Row (Main Character + Creative Engine OR Earned Vector Badges) — y = 866..996
  if (options.includeNames) {
    cardBox(72, 866, 458, 126, p.cardFill, p.cardStroke, 24)
    drawVectorGlyph(ctx, 'worlds', 492, 902, 16, p.costAccent)
    fittedText('MAIN CHARACTER', 98, 902, 14, p.muted, 750, 350)
    fittedText(data.topCharacters[0]?.name || 'Not recorded', 98, 944, 30, p.ink, 800, 406, 18)
    fittedText(
      data.topCharacters[0] ? `${format(data.topCharacters[0].replies)} replies together` : 'Ensemble cast',
      98,
      974,
      16,
      p.muted,
      550,
      406,
    )

    cardBox(550, 866, 458, 126, p.cardFill, p.cardStroke, 24)
    drawVectorGlyph(ctx, 'models', 970, 902, 16, p.accent)
    fittedText('CREATIVE ENGINE', 576, 902, 14, p.muted, 750, 350)
    fittedText(data.models[0]?.name || 'Not recorded', 576, 944, 27, p.ink, 800, 406, 17)
    fittedText(
      data.modelCount > 0 ? `${format(data.modelCount)} recorded ${data.modelCount === 1 ? 'model' : 'models'} in rotation` : 'Metadata not recorded',
      576,
      974,
      16,
      p.muted,
      550,
      406,
    )
  } else {
    cardBox(72, 866, 936, 126, p.cardFill, p.cardStroke, 24)
    fittedText('EARNED STORYTELLING MILESTONES', 98, 902, 14, p.muted, 750, 600)
    const earned = reviewBadges(data).slice(0, 3)
    if (earned.length > 0) {
      const slotW = 290
      earned.forEach((item, idx) => {
        const bx = 98 + idx * 298
        cardBox(bx, 918, slotW, 56, p.barTrack, p.cardStroke, 16)
        drawVectorGlyph(ctx, item.id, bx + 28, 946, 14, p.costAccent)
        fittedText(item.title, bx + 52, 953, 21, p.ink, 750, slotW - 66, 15)
      })
    } else {
      fittedText('The next chapter is waiting to be written', 98, 954, 26, p.ink, 700, 880)
    }
  }

  // 6. Monthly Equalizer Card — y = 1008..1266
  cardBox(72, 1008, 936, 256, p.cardFill, p.cardStroke, 26)
  fittedText('THE PLOT, MONTH BY MONTH', 98, 1048, 15, p.muted, 750, 500)

  const maxMonthly = Math.max(1, ...data.monthlyMessages)
  const peakMonthIdx = data.monthlyMessages.indexOf(Math.max(...data.monthlyMessages))
  if (data.messages > 0 && peakMonthIdx >= 0) {
    ctx.textAlign = 'right'
    fittedText(
      `PEAK: ${MONTH_NAMES[peakMonthIdx]} · ${format(data.monthlyMessages[peakMonthIdx])}`,
      982,
      1048,
      14,
      p.barPeak,
      800,
      380,
    )
    ctx.textAlign = 'left'
  }

  const barMaxH = 132
  const barBottom = 1212
  data.monthlyMessages.forEach((value, index) => {
    const bx = 100 + index * 74
    const bw = 54
    cardBox(bx, barBottom - barMaxH, bw, barMaxH, p.barTrack, '', 11)
    const height = value > 0 ? Math.max(10, Math.round((value / maxMonthly) * barMaxH)) : 5
    const isPeak = value > 0 && value === maxMonthly
    cardBox(bx, barBottom - height, bw, height, isPeak ? p.barPeak : p.barFill, '', 11)
    ctx.textAlign = 'center'
    fittedText(MONTH_INITIALS[index], bx + bw / 2, 1242, 15, isPeak ? p.ink : p.muted, isPeak ? 800 : 600, 44)
  })
  ctx.textAlign = 'left'

  // 7. Honest Footnote & Brand Sign-off — y = 1296..1392
  const known = data.tokens.completeVersions + data.tokens.partialVersions
  const all = known + data.tokens.unknownVersions
  fittedText(
    `¹ Saved reply versions only · token coverage ${format(known)}/${format(all)}. Missing usage & deleted history excluded.`,
    72,
    1300,
    15,
    p.muted,
    500,
    936,
    12,
  )
  fittedText(
    showCostBanner
      ? '² Playful estimate from public per-token rates (OpenRouter, Anthropic, DeepSeek, Moonshot & peers), not a billing ledger.'
      : 'Snapshot of recorded input + output tokens; older output may use tokenizer counts. Not a billing total.',
    72,
    1326,
    15,
    p.muted,
    500,
    936,
    12,
  )

  ctx.strokeStyle = p.cardStroke
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(72, 1352)
  ctx.lineTo(1008, 1352)
  ctx.stroke()

  fittedText(
    options.demo ? 'FICTIONAL PREVIEW · MADE WITH LUMIVERSE' : 'MY UNIVERSE. MY STORIES.',
    72,
    1384,
    15,
    p.ink,
    800,
    620,
  )
  ctx.textAlign = 'right'
  fittedText(`LUMIVERSE · ${data.year}`, 1008, 1384, 15, p.muted, 750, 300)
  ctx.textAlign = 'left'

  const { promise, resolve, reject } = Promise.withResolvers<Blob>()
  canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('PNG generation failed'))), 'image/png')
  return promise
}
