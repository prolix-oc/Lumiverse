// Self-contained so it can run in a native WebView's inspector. Does not
// drive scrolling, collect content, or install persistent instrumentation.
export async function sampleScrollCadence({
  selector = '[data-component="MessageList"]',
  durationMs = 1500,
} = {}) {
  if (!Number.isFinite(durationMs) || durationMs < 250 || durationMs > 10000) {
    throw new Error('Invalid scroll probe duration')
  }
  const list = selector ? document.querySelector(selector) : null
  if (selector && !list) throw new Error('Scroll container not found')
  if (document.hidden) throw new Error('Keep the test window visible')

  const previousOffsets = []
  const wheel = { count: 0, firstAt: null, lastAt: null, deltaModes: {} }
  const startedAt = performance.now()
  const initialOffset = list?.scrollTop ?? 0
  const onWheel = event => {
    if (!event.isTrusted || !event.composedPath().includes(list) || !event.deltaY || event.ctrlKey) return
    wheel.count++
    wheel.firstAt ??= performance.now()
    wheel.lastAt = performance.now()
    wheel.deltaModes[event.deltaMode] = (wheel.deltaModes[event.deltaMode] ?? 0) + 1
  }
  if (list) document.addEventListener('wheel', onWheel, { capture: true, passive: true })
  try {
    await new Promise((resolve, reject) => {
      let rafId
      const timeout = setTimeout(() => {
        cancelAnimationFrame(rafId)
        reject(new Error('Animation frame sampling timed out'))
      }, durationMs + 3000)
      const tick = time => {
        if (document.hidden || (list && !list.isConnected)) {
          clearTimeout(timeout)
          reject(new Error('Probe interrupted by visibility change or navigation'))
          return
        }
        previousOffsets.push({ time, offset: list?.scrollTop ?? 0 })
        if (time - startedAt < durationMs) {
          rafId = requestAnimationFrame(tick)
        } else {
          clearTimeout(timeout)
          resolve()
        }
      }
      rafId = requestAnimationFrame(tick)
    })
  } finally {
    if (list) document.removeEventListener('wheel', onWheel, { capture: true })
  }

  const round = value => Number(value.toFixed(2))
  const describe = gaps => {
    gaps.sort((a, b) => a - b)
    const percentile = p => gaps.length ? round(gaps[Math.ceil(gaps.length * p) - 1]) : null
    return { count: gaps.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
  }
  const rafGaps = []
  const motionGaps = []
  let firstMove = null
  let lastMove = null
  let maxStep = 0
  let movedSamples = 0
  for (let i = 0; i < previousOffsets.length; i++) {
    const { time, offset } = previousOffsets[i]
    const previous = previousOffsets[i - 1]
    if (previous) rafGaps.push(time - previous.time)
    const step = Math.abs(offset - (previous?.offset ?? initialOffset))
    if (!step) continue
    firstMove ??= time
    if (lastMove !== null) motionGaps.push(time - lastMove)
    lastMove = time
    movedSamples++
    maxStep = Math.max(maxStep, step)
  }
  return {
    wheelEvents: wheel.count,
    deltaModes: wheel.deltaModes,
    rafGapMs: describe(rafGaps),
    motionGapMs: describe(motionGaps),
    movedSamples,
    motionSpanMs: firstMove === null ? null : round(lastMove - firstMove),
    // In async scrolling, the DOM input event can arrive after motion starts.
    firstMoveFromWheelMs: firstMove === null || wheel.firstAt === null ? null : round(firstMove - wheel.firstAt),
    lastMoveFromWheelMs: lastMove === null || wheel.lastAt === null ? null : round(lastMove - wheel.lastAt),
    netScrollPx: round(previousOffsets[previousOffsets.length - 1].offset - initialOffset),
    maxStepPx: round(maxStep),
  }
}
