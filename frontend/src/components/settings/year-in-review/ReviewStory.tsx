import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, ArrowRight, Heart, MessageCircle, Pause, Play, RotateCcw, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { charactersApi } from '@/api/characters'
import { formatReviewUsd, type ReviewChat, type YearInReview } from '@/api/year-in-review'
import ShareCard from './ShareCard'
import {
  BadgeGlyph,
  CircadianIcon,
  EngineCoreArt,
  IntroAstrolabe,
  RadiantStar,
  ReceiptSparkIcon,
  SceneBackdrop,
  StarburstMark,
  StreakCometGlyph,
  SwipeDeckArt,
} from './ReviewArtwork'
import { reviewBadges } from './achievements'
import { reviewQuip, type ReviewQuipMetric } from './quips'
import styles from './YearInReview.module.css'

interface Props { data: YearInReview; demo?: boolean; onClose: () => void }

const SCENE_NAMES = [
  'The opening',
  'The plot thickens',
  'Your main characters',
  'Your creative engine',
  'Your year in tokens',
  'One more version',
  'The long story',
  'Your story rhythm',
  'Your earned badges',
  'The keepsake',
] as const

const CHAPTER_DURATION_MS = 8500
const AVATAR_SWATCHES = ['#c5cbff', '#ffd5b5', '#bfe8cf', '#ffb8d1'] as const

function formatCount(value: number): string {
  return value.toLocaleString()
}

function AnimatedNumber({ value, fit = false }: { value: number; fit?: boolean }) {
  const reduced = useReducedMotion()
  const [shown, setShown] = useState(reduced ? value : 0)
  const numberRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    if (!fit) return
    const element = numberRef.current!
    const container = element.parentElement!
    const sizer = element.firstElementChild as HTMLElement
    const resize = () => {
      element.style.fontSize = ''
      const fontSize = Number.parseFloat(getComputedStyle(element).fontSize)
      const width = sizer.scrollWidth
      if (width > container.clientWidth) {
        element.style.fontSize = `${(fontSize * (container.clientWidth - 1)) / width}px`
      }
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    return () => observer.disconnect()
  }, [value, fit])

  useEffect(() => {
    if (reduced) {
      setShown(value)
      return
    }
    let frame = 0
    const start = performance.now()
    const tick = (time: number) => {
      const progress = Math.min(1, (time - start) / 850)
      setShown(Math.round(value * (1 - Math.pow(1 - progress, 3))))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, reduced])

  return (
    <span
      ref={numberRef}
      className={`${styles.animatedNumber}${fit ? ` ${styles.fittedNumber}` : ''}`}
      aria-label={formatCount(value)}
    >
      <span className={styles.numberSizer} aria-hidden="true">{formatCount(value)}</span>
      <span aria-hidden="true">{formatCount(shown)}</span>
    </span>
  )
}

export default function ReviewStory({ data, demo = false, onClose }: Props) {
  const { t, i18n } = useTranslation('settings')
  const reduced = useReducedMotion()
  const [step, setStep] = useState(0)
  const [direction, setDirection] = useState(1)
  const [paused, setPaused] = useState(false)
  const [holding, setHolding] = useState(false)
  const [month, setMonth] = useState(() => Math.max(0, data.monthlyMessages.indexOf(Math.max(...data.monthlyMessages))))
  const [longestMode, setLongestMode] = useState<'messages' | 'span'>('messages')
  const [tokenMonth, setTokenMonth] = useState(() => Math.max(0, data.tokens.monthly.indexOf(Math.max(...data.tokens.monthly))))
  const [selectedHour, setSelectedHour] = useState(data.rhythm.peakHour ?? 0)
  const [selectedBadge, setSelectedBadge] = useState<string | null>(null)

  const dialog = useRef<HTMLDialogElement>(null)
  const progressNavRef = useRef<HTMLElement>(null)
  const elapsedRef = useRef(0)
  const touch = useRef<{ x: number; y: number } | null>(null)

  const lastStep = SCENE_NAMES.length - 1

  const focusHeading = useCallback((element: HTMLHeadingElement | null) => {
    if (element && dialog.current?.open) element.focus({ preventScroll: true })
  }, [])

  const go = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(lastStep, next))
    setStep(prev => {
      setDirection(clamped >= prev ? 1 : -1)
      return clamped
    })
  }, [lastStep])

  useLayoutEffect(() => {
    const element = dialog.current!
    const previousFocus = document.activeElement as HTMLElement | null
    element.showModal()
    element.querySelector('h2')?.focus({ preventScroll: true })
    return () => {
      element.close()
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  // Reset per-chapter progress whenever step changes
  useEffect(() => {
    elapsedRef.current = 0
    const nav = progressNavRef.current
    if (!nav) return
    const buttons = nav.querySelectorAll<HTMLButtonElement>('button')
    buttons.forEach((btn, idx) => {
      btn.style.setProperty('--chapter-progress', idx < step ? '1' : idx === step && (reduced || step === lastStep) ? '1' : '0')
    })
  }, [step, reduced, lastStep])

  // Smooth RAF story auto-advance (Spotify Wrapped / Apple Music Replay style) without React re-renders
  useEffect(() => {
    if (reduced || paused || holding || step >= lastStep) return
    let frame = 0
    let lastTime = performance.now()

    const setBarProgress = (ratio: number) => {
      const btn = progressNavRef.current?.querySelectorAll<HTMLButtonElement>('button')[step]
      btn?.style.setProperty('--chapter-progress', ratio.toFixed(4))
    }

    const tick = (now: number) => {
      if (document.hidden) {
        lastTime = now
        frame = requestAnimationFrame(tick)
        return
      }
      elapsedRef.current += now - lastTime
      lastTime = now
      const ratio = Math.min(1, elapsedRef.current / CHAPTER_DURATION_MS)
      setBarProgress(ratio)
      if (ratio >= 1) {
        go(step + 1)
        return
      }
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [step, lastStep, paused, holding, reduced, go])

  const topCharacter = data.topCharacters[0]
  const topModel = data.models[0]
  const longest = longestMode === 'messages' ? data.longestByMessages : data.longestBySpan
  const totalVersions = data.modelReplies + data.unknownModelReplies
  const badges = reviewBadges(data)

  const cost = data.tokens.estimatedCost
  const hasCostEstimate = data.tokens.total > 0 || cost.pricedVersions > 0
  const costIsBenchmark = cost.pricedVersions === 0 && cost.unpricedFallbackUsd > 0
  const displayUsd = cost.pricedVersions > 0 ? cost.usd : cost.unpricedFallbackUsd
  const cacheSavingsUsd = cost.pricedVersions > 0 ? cost.uncachedUsd - cost.usd : 0
  const costQuip = reviewQuip('cost', displayUsd)

  const months = Array.from({ length: 12 }, (_, index) =>
    new Intl.DateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' }).format(Date.UTC(data.year, index, 1)),
  )
  const formatTimestamp = (value: number) =>
    new Intl.DateTimeFormat(i18n.language, { timeZone: data.timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(value * 1000)
  const calendarDate = (value: string) =>
    new Intl.DateTimeFormat(i18n.language, { timeZone: 'UTC', dateStyle: 'medium' }).format(Date.parse(`${value}T12:00:00Z`))
  const hourLabel = (hour: number) =>
    new Intl.DateTimeFormat(i18n.language, { timeZone: 'UTC', hour: 'numeric' }).format(Date.UTC(2026, 0, 1, hour))

  const formatSpan = (chat: ReviewChat) => {
    const minutes = Math.floor((chat.lastMessageAt - chat.firstMessageAt) / 60)
    if (minutes < 60) return t('yearInReview.minutes', '{{count}} min', { count: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return t('yearInReview.hours', '{{count}} hours', { count: hours })
    return t('yearInReview.days', '{{count}} days', { count: Math.floor(hours / 24) })
  }

  const renderQuip = (metric: ReviewQuipMetric, value: number) => {
    const copy = reviewQuip(metric, value)
    if (!copy) return null
    return (
      <p className={styles.quip}>
        <Sparkles size={13} aria-hidden="true" />
        <span>{t(`yearInReview.quips.${copy.id}`, copy.text)}</span>
      </p>
    )
  }

  const staggerContainer = reduced
    ? undefined
    : {
        hidden: { opacity: 0 },
        visible: { opacity: 1, transition: { staggerChildren: 0.035, delayChildren: 0.01 } },
      }
  const staggerItem = reduced
    ? undefined
    : {
        hidden: { opacity: 0, y: 12 },
        visible: { opacity: 1, y: 0, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] as const } },
      }

  return createPortal(
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-label={t('yearInReview.title', 'Your year in Lumiverse')}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.target as HTMLElement).closest('button, select, input, summary')) return
        if (event.key === 'ArrowRight') {
          event.preventDefault()
          go(step + 1)
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault()
          go(step - 1)
        } else if (event.key === ' ') {
          event.preventDefault()
          setPaused(prev => !prev)
        } else if (event.key === 'Home') {
          event.preventDefault()
          go(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          go(lastStep)
        }
      }}
    >
      <div className={styles.story} data-scene={step}>
        <SceneBackdrop step={step} />

        <header className={styles.storyHeader}>
          <span className={styles.brand}>
            <StarburstMark size={17} /> LUMIVERSE <b>{data.year}</b>
          </span>
          <div className={styles.headerEnd}>
            {demo ? (
              <span className={styles.demoBadge}>{t('yearInReview.demoBadge', 'DEMO · FICTIONAL STATS')}</span>
            ) : (
              <span className={styles.periodBadge}>
                {data.year === new Date().getFullYear()
                  ? t('yearInReview.toDate', 'YEAR TO DATE')
                  : t('yearInReview.yearReview', 'YEAR IN REVIEW')}
              </span>
            )}
            {!reduced && step < lastStep && (
              <button
                type="button"
                className={styles.iconButton}
                aria-label={paused ? t('yearInReview.resumeStory', 'Resume story') : t('yearInReview.pauseStory', 'Pause story')}
                aria-pressed={paused}
                onClick={() => setPaused(prev => !prev)}
              >
                {paused ? <Play size={16} /> : <Pause size={16} />}
              </button>
            )}
            <button className={styles.iconButton} aria-label={t('yearInReview.close', 'Close review')} onClick={onClose}>
              <X size={20} />
            </button>
          </div>
        </header>

        <nav ref={progressNavRef} className={styles.progress} aria-label={t('yearInReview.chapters', 'Review chapters')}>
          {SCENE_NAMES.map((fallbackName, index) => {
            const label = t(`yearInReview.scene${index}`, fallbackName)
            return (
              <button
                key={index}
                type="button"
                onClick={() => go(index)}
                aria-label={label}
                title={label}
                aria-current={index === step ? 'step' : undefined}
                data-state={index < step ? 'done' : index === step ? 'active' : 'upcoming'}
              >
                <span className={styles.progressTrack}>
                  <i className={styles.progressFill} />
                </span>
              </button>
            )
          })}
        </nav>

        <div
          className={styles.sceneViewport}
          onPointerDown={event => {
            if (!(event.target as HTMLElement).closest('button, input, label, select')) setHolding(true)
          }}
          onPointerUp={() => setHolding(false)}
          onPointerCancel={() => setHolding(false)}
          onPointerLeave={() => setHolding(false)}
          onTouchStart={event => {
            touch.current =
              event.touches.length === 1 && !(event.target as HTMLElement).closest('button, input, label')
                ? { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }
                : null
          }}
          onTouchCancel={() => {
            touch.current = null
            setHolding(false)
          }}
          onTouchEnd={event => {
            setHolding(false)
            const start = touch.current
            touch.current = null
            if (!start) return
            const dx = event.changedTouches[0].clientX - start.x
            const dy = event.changedTouches[0].clientY - start.y
            if (Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) * 1.4) {
              go(step + (dx < 0 ? 1 : -1))
            }
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.section
              key={step}
              className={styles.scene}
              aria-label={t(`yearInReview.scene${step}`, SCENE_NAMES[step])}
              initial={reduced ? { opacity: 0 } : { opacity: 0, x: direction * 38, scale: 0.99 }}
              animate={{ opacity: 1, x: 0, scale: 1, transition: reduced ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] } }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, x: direction * -26, scale: 0.99, transition: { duration: 0.14, ease: [0.4, 0, 1, 1] } }}
            >
              <motion.div
                className={styles.sceneContent}
                variants={staggerContainer}
                initial={reduced ? false : 'hidden'}
                animate="visible"
              >
                {step === 0 && (
                  <div className={styles.intro}>
                    <motion.div variants={staggerItem}>
                      <IntroAstrolabe />
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.introKicker', 'Every message was a beginning.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.introTitle', 'What a year')}
                      <br />
                      <em>{t('yearInReview.introAccent', 'to get lost in.')}</em>
                    </motion.h2>
                    <motion.p variants={staggerItem} className={styles.caption}>
                      {t('yearInReview.introCaption', 'A few familiar faces. A thousand different possibilities. Let’s revisit the universe you made.')}
                    </motion.p>
                    <motion.span variants={staggerItem} className={styles.introYear} aria-hidden="true">
                      {data.year}
                    </motion.span>
                  </div>
                )}

                {step === 1 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.messagesKicker', 'The plot really did thicken.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.messagesTitle', 'You kept the story going.')}
                    </motion.h2>
                    <motion.div variants={staggerItem} className={styles.bigNumber}>
                      <AnimatedNumber value={data.messages} />
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.numberLabel}>
                      {t('yearInReview.messagesLabel', 'messages exchanged')}
                    </motion.p>
                    <motion.div variants={staggerItem}>{renderQuip('messages', data.messages)}</motion.div>
                    <motion.div variants={staggerItem} className={styles.statRow}>
                      <span className={styles.statPill}>
                        <b>{formatCount(data.sent)}</b>
                        {t('yearInReview.sent', 'from you')}
                      </span>
                      <span className={styles.statPill}>
                        <b>{formatCount(data.chats)}</b>
                        {t('yearInReview.chats', 'chats')}
                      </span>
                      <span className={styles.statPill}>
                        <b>{formatCount(data.activeDays)}</b>
                        {t('yearInReview.activeDays', 'active days')}
                      </span>
                    </motion.div>
                    <motion.div
                      variants={staggerItem}
                      className={styles.monthChart}
                      role="group"
                      aria-label={t('yearInReview.monthly', 'Messages by month')}
                    >
                      {data.monthlyMessages.map((value, index) => (
                        <button
                          key={index}
                          type="button"
                          className={styles.monthButton}
                          aria-label={`${months[index]}: ${formatCount(value)}`}
                          aria-pressed={month === index}
                          onClick={() => {
                            setPaused(true)
                            setMonth(index)
                          }}
                        >
                          <span className={styles.barTrack}>
                            <motion.i
                              initial={reduced ? false : { scaleY: 0 }}
                              animate={{ scaleY: 1 }}
                              transition={reduced ? { duration: 0 } : { duration: 0.45, delay: 0.08 + index * 0.025, ease: [0.22, 1, 0.36, 1] }}
                              style={{ height: `${Math.max(4, (value / Math.max(1, ...data.monthlyMessages)) * 100)}%`, transformOrigin: 'bottom' }}
                            />
                          </span>
                          <span>{months[index]}</span>
                        </button>
                      ))}
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.chartCaption} aria-live="polite">
                      {months[month]} <b>{formatCount(data.monthlyMessages[month])}</b> {t('yearInReview.messages', 'messages')}
                    </motion.p>
                  </>
                )}

                {step === 2 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.charactersKicker', 'Some characters just stay with you.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {topCharacter
                        ? t('yearInReview.charactersTitle', 'Your main characters.')
                        : t('yearInReview.noCharactersTitle', 'An ensemble kind of year.')}
                    </motion.h2>
                    {topCharacter ? (
                      <>
                        <motion.div variants={staggerItem} className={styles.favorite}>
                          <div className={styles.portrait}>
                            {demo ? (
                              <RadiantStar size={58} />
                            ) : (
                              <>
                                <span aria-hidden="true">{topCharacter.name.slice(0, 1)}</span>
                                <img
                                  src={charactersApi.avatarUrl(topCharacter.id)}
                                  alt=""
                                  onError={event => {
                                    event.currentTarget.hidden = true
                                  }}
                                />
                              </>
                            )}
                            <b>#1</b>
                          </div>
                          <div className={styles.favoriteInfo}>
                            <span className={styles.favoriteTag}>
                              <Heart size={14} /> {t('yearInReview.topCompanion', 'TOP COMPANION')}
                            </span>
                            <h3>{topCharacter.name}</h3>
                            <p>{t('yearInReview.favoriteReplies', '{{count}} replies. Clearly, there was a connection.', { count: topCharacter.replies })}</p>
                          </div>
                        </motion.div>
                        {data.topCharacters.length > 1 && (
                          <motion.ol variants={staggerItem} className={styles.characterList}>
                            {data.topCharacters.slice(1).map((character, index) => (
                              <li key={character.id}>
                                <span className={styles.rank}>0{index + 2}</span>
                                <span
                                  className={styles.miniPortrait}
                                  style={{ '--avatar-color': AVATAR_SWATCHES[index % AVATAR_SWATCHES.length] } as CSSProperties}
                                >
                                  <span aria-hidden="true">{character.name.slice(0, 1)}</span>
                                  {!demo && (
                                    <img
                                      src={charactersApi.avatarUrl(character.id)}
                                      alt=""
                                      onError={event => {
                                        event.currentTarget.hidden = true
                                      }}
                                    />
                                  )}
                                </span>
                                <b>{character.name}</b>
                                <span>{t('yearInReview.replies', '{{count}} replies', { count: character.replies })}</span>
                              </li>
                            ))}
                          </motion.ol>
                        )}
                        <motion.p variants={staggerItem} className={styles.caption}>
                          {t('yearInReview.characterCount', '{{count}} characters made an appearance in your story.', { count: data.characterCount })}
                        </motion.p>
                      </>
                    ) : (
                      <motion.p variants={staggerItem} className={styles.caption}>
                        {t('yearInReview.noCharacters', 'These saved replies have no available character attribution. Your stories still count.')}
                      </motion.p>
                    )}
                  </>
                )}

                {step === 3 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.modelsKicker', 'Behind every plot twist…')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.modelsTitle', 'Your creative engine.')}
                    </motion.h2>
                    <motion.div variants={staggerItem}>
                      <EngineCoreArt />
                    </motion.div>
                    <motion.h3 variants={staggerItem} className={styles.modelName}>
                      {topModel?.name || t('yearInReview.modelUnknown', 'A little mystery')}
                    </motion.h3>
                    <motion.p variants={staggerItem} className={styles.caption}>
                      {topModel
                        ? t('yearInReview.modelShare', '{{percent}}% of replies with a recorded model. Your most-used collaborator.', {
                            percent: Math.round((topModel.replies / Math.max(1, data.modelReplies)) * 100),
                          })
                        : t('yearInReview.noModels', 'Model details weren’t recorded for these replies. They’ll appear here when that metadata is available.')}
                    </motion.p>
                    {data.models.length > 0 && (
                      <motion.ol variants={staggerItem} className={styles.modelList}>
                        {data.models.map((model, idx) => (
                          <li key={model.name}>
                            <div>
                              <span>{model.name}</span>
                              <b>{formatCount(model.replies)}</b>
                            </div>
                            <span className={styles.modelMeter}>
                              <motion.i
                                initial={reduced ? false : { scaleX: 0 }}
                                animate={{ scaleX: 1 }}
                                transition={reduced ? { duration: 0 } : { duration: 0.45, delay: 0.1 + idx * 0.05, ease: [0.22, 1, 0.36, 1] }}
                                style={{ width: `${(model.replies / Math.max(1, topModel!.replies)) * 100}%`, transformOrigin: 'left' }}
                              />
                            </span>
                          </li>
                        ))}
                      </motion.ol>
                    )}
                    <motion.p variants={staggerItem} className={styles.footnote}>
                      {t('yearInReview.modelCoverage', '{{known}} of {{total}} saved reply versions have model metadata. Includes alternates.', {
                        known: formatCount(data.modelReplies),
                        total: formatCount(totalVersions),
                      })}
                    </motion.p>
                  </>
                )}

                {step === 4 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.tokensKicker', 'The lore had to come from somewhere.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.tokensTitle', 'Big universe. Big token energy.')}
                    </motion.h2>
                    <motion.div variants={staggerItem} className={`${styles.bigNumber} ${styles.tokenNumber}`}>
                      <AnimatedNumber value={data.tokens.total} fit />
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.numberLabel}>
                      {t('yearInReview.tokensLabel', 'recorded input + output tokens')}
                    </motion.p>
                    <motion.div variants={staggerItem}>{renderQuip('tokens', data.tokens.total)}</motion.div>
                    <motion.div variants={staggerItem} className={styles.statRow}>
                      <span className={styles.statPill}>
                        <b>{formatCount(data.tokens.input)}</b>
                        {t('yearInReview.inputTokens', 'recorded input')}
                      </span>
                      <span className={styles.statPill}>
                        <b>{formatCount(data.tokens.output)}</b>
                        {t('yearInReview.outputTokens', 'recorded output')}
                      </span>
                    </motion.div>

                    {hasCostEstimate && (
                      <motion.div variants={staggerItem} className={styles.costCard}>
                        <div className={styles.costCardMain}>
                          <span className={styles.costIcon}>
                            <ReceiptSparkIcon />
                          </span>
                          <div className={styles.costHeaderBlock}>
                            <span className={styles.costEyebrow}>
                              {costIsBenchmark
                                ? t('yearInReview.costBenchmarkLabel', 'BENCHMARK API VALUE')
                                : t('yearInReview.costLabel', 'ESTIMATED API TAB')}
                            </span>
                            <strong className={styles.costAmount}>
                              {displayUsd > 0 ? '~' : ''}
                              {formatReviewUsd(displayUsd, i18n.language)}
                            </strong>
                          </div>
                        </div>
                        <div className={styles.costCardBody}>
                          {costQuip && <p className={styles.costQuip}>{t(`yearInReview.quips.${costQuip.id}`, costQuip.text)}</p>}
                          <div className={styles.costMetaRow}>
                            {cacheSavingsUsd >= 0.5 && (
                              <span className={styles.costMetaPill}>
                                {t('yearInReview.costCacheSaved', 'Uncached list value ~{{list}} · caching saved ~{{saved}}', {
                                  list: formatReviewUsd(cost.uncachedUsd, i18n.language),
                                  saved: formatReviewUsd(cacheSavingsUsd, i18n.language),
                                })}
                              </span>
                            )}
                            {!costIsBenchmark && cost.byModel[0] && cost.byModel[0].usd > 0 && (
                              <span className={styles.costMetaPill}>
                                {t('yearInReview.costTopModel', 'Top tab: {{model}} (~{{cost}})', {
                                  model: cost.byModel[0].name,
                                  cost: formatReviewUsd(cost.byModel[0].usd, i18n.language),
                                })}
                              </span>
                            )}
                            {costIsBenchmark && (
                              <span className={styles.costMetaPill}>
                                {t('yearInReview.costBenchmarkHint', 'Blended mid-tier rate (model names weren’t recorded)')}
                              </span>
                            )}
                          </div>
                        </div>
                      </motion.div>
                    )}

                    <motion.div
                      variants={staggerItem}
                      className={styles.monthChart}
                      role="group"
                      aria-label={t('yearInReview.monthlyTokens', 'Recorded tokens by month')}
                    >
                      {data.tokens.monthly.map((value, index) => (
                        <button
                          key={index}
                          type="button"
                          className={styles.monthButton}
                          aria-label={`${months[index]}: ${formatCount(value)} tokens`}
                          aria-pressed={tokenMonth === index}
                          onClick={() => {
                            setPaused(true)
                            setTokenMonth(index)
                          }}
                        >
                          <span className={styles.barTrack}>
                            <motion.i
                              initial={reduced ? false : { scaleY: 0 }}
                              animate={{ scaleY: 1 }}
                              transition={reduced ? { duration: 0 } : { duration: 0.45, delay: 0.08 + index * 0.025, ease: [0.22, 1, 0.36, 1] }}
                              style={{ height: `${Math.max(4, (value / Math.max(1, ...data.tokens.monthly)) * 100)}%`, transformOrigin: 'bottom' }}
                            />
                          </span>
                          <span>{months[index]}</span>
                        </button>
                      ))}
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.chartCaption} aria-live="polite">
                      {months[tokenMonth]} <b>{formatCount(data.tokens.monthly[tokenMonth])}</b> {t('yearInReview.tokensUnit', 'tokens')}
                    </motion.p>
                    <motion.p variants={staggerItem} className={styles.footnote}>
                      {t(
                        'yearInReview.tokenCoverage',
                        '{{complete}} reply versions have input + output usage; {{partial}} have partial counts; {{unknown}} have none.',
                        {
                          complete: formatCount(data.tokens.completeVersions),
                          partial: formatCount(data.tokens.partialVersions),
                          unknown: formatCount(data.tokens.unknownVersions),
                        },
                      )}{' '}
                      {t(
                        'yearInReview.tokenCostNote',
                        'Cost estimates use current public per-token rates across OpenRouter, Anthropic, DeepSeek, Moonshot, OpenAI, Gemini and peers (plus recorded cache hits when available). Missing usage and deleted history aren’t reconstructed; for laughs, not an invoice.',
                      )}
                    </motion.p>
                  </>
                )}

                {step === 5 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.swipesKicker', 'The director’s cut. And the next cut.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.swipesTitle', '“One more version.”')}
                    </motion.h2>
                    <motion.div variants={staggerItem}>
                      <SwipeDeckArt />
                    </motion.div>
                    <motion.div variants={staggerItem} className={styles.bigNumber}>
                      <AnimatedNumber value={data.swipes} />
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.numberLabel}>
                      {t('yearInReview.swipesLabel', 'saved alternate replies')}
                    </motion.p>
                    <motion.div variants={staggerItem}>
                      {renderQuip('swipes', data.swipes) || (
                        <p className={styles.caption}>
                          {data.swipes
                            ? t('yearInReview.swipesCaption', 'Because sometimes the perfect plot twist is one swipe away.')
                            : t('yearInReview.noSwipes', 'You let the first take speak for itself. A bold artistic choice.')}
                        </p>
                      )}
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.footnote}>
                      {t('yearInReview.swipesNote', 'Saved nonempty alternates, not arrow taps. Deleted versions aren’t included.')}
                      {data.undatedSwipes > 0 && (
                        <>
                          {' '}
                          {t('yearInReview.undatedSwipes', '{{count}} use the original message date because their own date wasn’t recorded.', {
                            count: data.undatedSwipes,
                          })}
                        </>
                      )}
                    </motion.p>
                  </>
                )}

                {step === 6 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.longestKicker', 'Some stories deserve a little more time.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.longestTitle', 'You were in it for the long story.')}
                    </motion.h2>
                    <motion.div
                      variants={staggerItem}
                      className={styles.segmented}
                      role="group"
                      aria-label={t('yearInReview.longestMeasure', 'Measure longest chat by')}
                    >
                      <button
                        type="button"
                        aria-pressed={longestMode === 'messages'}
                        onClick={() => {
                          setPaused(true)
                          setLongestMode('messages')
                        }}
                      >
                        {t('yearInReview.byMessages', 'Most messages')}
                      </button>
                      <button
                        type="button"
                        aria-pressed={longestMode === 'span'}
                        onClick={() => {
                          setPaused(true)
                          setLongestMode('span')
                        }}
                      >
                        {t('yearInReview.bySpan', 'Longest span')}
                      </button>
                    </motion.div>
                    {longest ? (
                      <motion.div variants={staggerItem} className={styles.longestCard}>
                        <span className={styles.longestBadge}>
                          <MessageCircle size={18} />
                        </span>
                        <h3>{longest.name || longest.characterName}</h3>
                        <div className={styles.longestNumber}>{longestMode === 'messages' ? formatCount(longest.messages) : formatSpan(longest)}</div>
                        <p>
                          {longestMode === 'messages'
                            ? t('yearInReview.messagesLabel', 'messages exchanged')
                            : t('yearInReview.recordedSpan', 'between the first and last message')}
                        </p>
                        <div className={styles.timeline}>
                          <div>
                            <span>{t('yearInReview.firstMessage', 'FIRST MESSAGE')}</span>
                            <time dateTime={new Date(longest.firstMessageAt * 1000).toISOString()}>{formatTimestamp(longest.firstMessageAt)}</time>
                          </div>
                          <i />
                          <div>
                            <span>{t('yearInReview.lastMessage', 'LAST MESSAGE')}</span>
                            <time dateTime={new Date(longest.lastMessageAt * 1000).toISOString()}>{formatTimestamp(longest.lastMessageAt)}</time>
                          </div>
                        </div>
                        <span className={styles.footnote}>
                          {data.timeZone} · {t('yearInReview.spanNote', 'Within this year. Recorded span is not active chat time.')}
                        </span>
                      </motion.div>
                    ) : (
                      <motion.p variants={staggerItem} className={styles.caption}>
                        {t('yearInReview.noLongest', 'Your next long story is waiting to happen.')}
                      </motion.p>
                    )}
                  </>
                )}

                {step === 7 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.rhythmKicker', 'Every storyteller has a rhythm.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.rhythmTitle', 'You kept showing up.')}
                    </motion.h2>
                    <motion.div variants={staggerItem} className={styles.streakNumber}>
                      <StreakCometGlyph />
                      <AnimatedNumber value={data.rhythm.longestStreak} />
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.numberLabel}>
                      {t('yearInReview.streakLabel', 'consecutive days sending messages')}
                    </motion.p>
                    <motion.div variants={staggerItem}>{renderQuip('streak', data.rhythm.longestStreak)}</motion.div>
                    {data.rhythm.streakStart && data.rhythm.streakEnd && (
                      <motion.p variants={staggerItem} className={styles.chartCaption}>
                        {calendarDate(data.rhythm.streakStart)} — {calendarDate(data.rhythm.streakEnd)}
                      </motion.p>
                    )}
                    <motion.div variants={staggerItem} className={styles.rhythmFacts}>
                      <div>
                        <span>{t('yearInReview.busiestDay', 'Your biggest story day')}</span>
                        <b>{data.rhythm.busiestDay ? formatCount(data.rhythm.busiestDay.messages) : '—'}</b>
                        <small>
                          {data.rhythm.busiestDay
                            ? `${t('yearInReview.messages', 'messages')} · ${calendarDate(data.rhythm.busiestDay.date)}`
                            : t('yearInReview.noActivity', 'No dated activity yet')}
                        </small>
                      </div>
                      <div>
                        <span>{t('yearInReview.peakHour', 'Your creative hour')}</span>
                        <b>{data.rhythm.peakHour === null ? '—' : hourLabel(data.rhythm.peakHour)}</b>
                        <small>{data.timeZone}</small>
                      </div>
                    </motion.div>
                    <motion.div
                      variants={staggerItem}
                      className={styles.hourChart}
                      role="group"
                      aria-label={t('yearInReview.hourly', 'Your sent messages by hour')}
                    >
                      {data.rhythm.sentByHour.map((value, hour) => (
                        <button
                          key={hour}
                          type="button"
                          aria-label={`${hourLabel(hour)}: ${formatCount(value)} messages sent`}
                          aria-pressed={hour === selectedHour}
                          onClick={() => {
                            setPaused(true)
                            setSelectedHour(hour)
                          }}
                        >
                          <motion.i
                            initial={reduced ? false : { scaleY: 0 }}
                            animate={{ scaleY: 1 }}
                            transition={reduced ? { duration: 0 } : { duration: 0.4, delay: 0.06 + hour * 0.012, ease: [0.22, 1, 0.36, 1] }}
                            style={{ height: `${Math.max(6, (value / Math.max(1, ...data.rhythm.sentByHour)) * 100)}%`, transformOrigin: 'bottom' }}
                          />
                        </button>
                      ))}
                    </motion.div>
                    <motion.div variants={staggerItem} className={styles.hourAxis}>
                      <span>
                        <CircadianIcon kind="moon" /> {hourLabel(0)}
                      </span>
                      <span>
                        <CircadianIcon kind="sun" /> {hourLabel(12)}
                      </span>
                      <span>
                        <CircadianIcon kind="moon" /> {hourLabel(23)}
                      </span>
                    </motion.div>
                    <motion.p variants={staggerItem} className={styles.chartCaption} aria-live="polite">
                      {hourLabel(selectedHour)} · {t('yearInReview.hourMessages', '{{messages}} messages from you', { messages: formatCount(data.rhythm.sentByHour[selectedHour]) })}
                    </motion.p>
                    <motion.p variants={staggerItem} className={styles.footnote}>
                      {t('yearInReview.rhythmNote', 'Streaks and hours use your sent messages in your local calendar. Biggest day includes both sides of the conversation.')}
                    </motion.p>
                  </>
                )}

                {step === 8 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.badgesKicker', 'A little something for the trophy shelf.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.badgesTitle', 'Consider these your bragging rights.')}
                    </motion.h2>
                    <motion.div variants={staggerItem} className={styles.badgeGrid}>
                      {badges.map(badge => (
                        <button
                          key={badge.id}
                          type="button"
                          className={styles.earnedBadge}
                          aria-expanded={selectedBadge === badge.id}
                          onClick={() => {
                            setPaused(true)
                            setSelectedBadge(selectedBadge === badge.id ? null : badge.id)
                          }}
                        >
                          <span className={styles.badgeEmblem}>
                            <BadgeGlyph id={badge.id} />
                          </span>
                          <b>{t(`yearInReview.badgeTitle.${badge.id}`, badge.title)}</b>
                          <small>
                            {selectedBadge === badge.id
                              ? t(`yearInReview.badgeDetail.${badge.id}`, badge.detail)
                              : t('yearInReview.tapBadge', 'Tap to reveal your milestone')}
                          </small>
                        </button>
                      ))}
                    </motion.div>
                    {!badges.length && (
                      <motion.p variants={staggerItem} className={styles.caption}>
                        {t('yearInReview.noBadges', 'Your first milestone is one conversation away.')}
                      </motion.p>
                    )}
                    <motion.p variants={staggerItem} className={styles.footnote}>
                      {t('yearInReview.badgesNote', 'Earned from your own saved history. No invented rankings or percentiles. Tap a badge to see what earned it.')}
                    </motion.p>
                  </>
                )}

                {step === 9 && (
                  <>
                    <motion.p variants={staggerItem} className={styles.sceneKicker}>
                      {t('yearInReview.endingKicker', 'Every universe needs a storyteller.')}
                    </motion.p>
                    <motion.h2 variants={staggerItem} ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>
                      {t('yearInReview.endingTitle', 'This one has')}
                      <br />
                      <em>{t('yearInReview.endingAccent', 'you.')}</em>
                    </motion.h2>
                    <motion.div variants={staggerItem}>
                      <ShareCard data={data} demo={demo} />
                    </motion.div>
                    <motion.div variants={staggerItem}>
                      <button
                        type="button"
                        className={styles.textButton}
                        onClick={() => {
                          setPaused(false)
                          go(0)
                        }}
                      >
                        <RotateCcw size={15} /> {t('yearInReview.replay', 'Replay')}
                      </button>
                    </motion.div>
                  </>
                )}
              </motion.div>
            </motion.section>
          </AnimatePresence>
        </div>

        <footer className={styles.storyFooter}>
          <button
            type="button"
            className={styles.backButton}
            aria-label={t('yearInReview.previous', 'Previous chapter')}
            onClick={() => go(step - 1)}
            disabled={step === 0}
          >
            <ArrowLeft size={19} />
          </button>
          <span>
            {String(step + 1).padStart(2, '0')} <i>/</i> {String(SCENE_NAMES.length).padStart(2, '0')}
          </span>
          <button type="button" className={styles.nextButton} onClick={() => (step === lastStep ? onClose() : go(step + 1))}>
            {step === 0
              ? t('yearInReview.begin', 'Let’s go')
              : step === lastStep
                ? t('yearInReview.done', 'Until the next chapter')
                : t('yearInReview.next', 'Next chapter')}{' '}
            <ArrowRight size={19} />
          </button>
        </footer>
      </div>
    </dialog>,
    document.body,
  )
}
