import type { YearInReview } from '@/api/year-in-review'
import { reviewBadges } from './achievements'
import { reviewQuip } from './quips'

export const REVIEW_CARD_WIDTH = 1080
export const REVIEW_CARD_HEIGHT = 1440

/** Draw a self-contained PNG. No remote images, message text or HTML capture. */
export async function renderReviewCard(data: YearInReview, options: { demo: boolean; includeNames: boolean }): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = REVIEW_CARD_WIDTH
  canvas.height = REVIEW_CARD_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const ctx = context
  const ink = '#272139'
  const purple = '#e0d6fa'
  const format = (value: number) => value.toLocaleString()
  function text(value: string, x: number, y: number, size: number, color = ink, weight = 600, maxWidth = 920) {
    ctx.font = `${weight} ${size}px system-ui, sans-serif`
    ctx.fillStyle = color
    // Shrink names before ellipsizing; draw with a real measured width.
    while (ctx.measureText(value).width > maxWidth && size > 20) { size--; ctx.font = `${weight} ${size}px system-ui, sans-serif` }
    if (ctx.measureText(value).width > maxWidth) {
      const graphemes = Array.from(value)
      while (graphemes.length && ctx.measureText(graphemes.join('') + '…').width > maxWidth) graphemes.pop()
      value = graphemes.join('') + '…'
    }
    ctx.fillText(value, x, y)
  }
  function rounded(x: number, y: number, width: number, height: number, fill: string, radius = 24) {
    ctx.fillStyle = fill
    ctx.beginPath(); ctx.roundRect(x, y, width, height, radius); ctx.fill()
  }
  function star(x: number, y: number, radius: number, color: string) {
    ctx.save(); ctx.translate(x, y); ctx.strokeStyle = color; ctx.lineWidth = 7
    for (let i = 0; i < 8; i++) { ctx.rotate(Math.PI / 4); ctx.beginPath(); ctx.moveTo(0, radius * 0.22); ctx.lineTo(0, radius); ctx.stroke() }
    ctx.restore()
  }
  ctx.fillStyle = purple; ctx.fillRect(0, 0, canvas.width, canvas.height)
  text('LUMIVERSE', 70, 88, 24, ink, 800)
  const badge = options.demo ? 'DEMO · FICTIONAL STATS' : data.year === new Date().getFullYear() ? 'MY YEAR SO FAR' : 'MY YEAR IN REVIEW'
  ctx.textAlign = 'right'; text(badge, 1010, 88, 18, ink, 600, 550); ctx.textAlign = 'left'
  text(String(data.year), 62, 300, 220, ink, 900)
  star(927, 226, 76, '#ef795e')
  const quip = reviewQuip('tokens', data.tokens.total) ?? reviewQuip('messages', data.messages)
    ?? reviewQuip('swipes', data.swipes) ?? reviewQuip('streak', data.rhythm.longestStreak)
  text('A year of', 72, quip ? 365 : 377, 46, ink, 500)
  ctx.font = 'italic 70px Georgia, serif'; ctx.fillText('“what happens next?”', 68, quip ? 448 : 456)
  if (quip) text(quip.text, 72, 504, 22, ink, 500, 936)
  const quipSpacing = quip ? 32 : 0
  const metrics = [
    [format(data.messages), 'messages exchanged'],
    [format(data.tokens.total), 'recorded tokens¹'],
    [format(data.rhythm.longestStreak), 'day sending streak'],
    [format(data.swipes), 'alternate takes'],
    [format(data.characterCount), 'characters in my orbit'],
    [format(data.activeDays), 'active days'],
  ]
  metrics.forEach(([value, label], index) => {
    const x = 70 + (index % 2) * 478
    const y = 510 + quipSpacing + Math.floor(index / 2) * 143
    rounded(x, y, 462, 127, index === 1 ? ink : '#f6f0df')
    const color = index === 1 ? purple : ink
    text(value, x + 26, y + 66, 52, color, 850, 410)
    text(label, x + 26, y + 101, 20, color, 500, 410)
  })
  const namesY = 976 + quipSpacing
  if (options.includeNames) {
    text('MAIN CHARACTER', 72, namesY, 15, ink, 700, 400)
    text(data.topCharacters[0]?.name || 'Not recorded', 72, namesY + 42, 32, ink, 750, 435)
    text('CREATIVE ENGINE', 550, namesY, 15, ink, 700, 450)
    text(data.models[0]?.name || 'Not recorded', 550, namesY + 42, 28, ink, 750, 450)
  } else {
    text('MY STORYTELLING BADGES', 72, namesY, 17, ink, 700)
    const badges = reviewBadges(data).slice(0, 3)
    text(badges.map(item => item.title).join(' · ') || 'The next chapter is waiting', 72, namesY + 43, 28, ink, 700)
  }
  text('THE PLOT, MONTH BY MONTH', 72, 1090, 17, ink, 700)
  const max = Math.max(1, ...data.monthlyMessages)
  data.monthlyMessages.forEach((value, index) => {
    const height = Math.max(4, value / max * 100)
    rounded(72 + index * 79, 1220 - height, 62, height, value === max ? '#f2795f' : '#8f75bc', 8)
    text('JFMAMJJASOND'[index], 91 + index * 79, 1249, 15, ink, 600)
  })
  const known = data.tokens.completeVersions + data.tokens.partialVersions
  const all = known + data.tokens.unknownVersions
  text(`¹ Saved reply versions only · token coverage ${format(known)}/${format(all)}`, 72, 1317, 17, ink, 500)
  text('Includes recorded input + output. Missing usage and deleted history excluded.', 72, 1344, 17, ink, 500)
  text('Snapshot, not a billing total. Older output may use tokenizer counts.', 72, 1370, 17, ink, 500)
  text(options.demo ? 'FICTIONAL PREVIEW · MADE WITH LUMIVERSE' : 'MY UNIVERSE. MY STORIES. · LUMIVERSE', 72, 1413, 16, ink, 750)
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG generation failed')), 'image/png'))
}
