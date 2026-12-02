import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, ArrowRight, Heart, MessageCircle, RotateCcw, Sparkles, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { charactersApi } from '@/api/characters'
import type { ReviewChat, YearInReview } from '@/api/year-in-review'
import ShareCard from './ShareCard'
import { reviewBadges } from './achievements'
import { reviewQuip, type ReviewQuipMetric } from './quips'
import styles from './YearInReview.module.css'

interface Props { data: YearInReview; demo?: boolean; onClose: () => void }
const sceneNames = ['The opening', 'The plot thickens', 'Your main characters', 'Your creative engine', 'Your year in tokens', 'One more version', 'The long story', 'Your story rhythm', 'Your earned badges', 'The keepsake']
const count = (value: number) => value.toLocaleString()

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
      // Measure the final value so the type size stays fixed throughout the
      // count-up. Preserve natural comma spacing and shrink the whole number.
      element.style.fontSize = ''
      const fontSize = Number.parseFloat(getComputedStyle(element).fontSize)
      const width = sizer.scrollWidth
      if (width > container.clientWidth) element.style.fontSize = `${fontSize * (container.clientWidth - 1) / width}px`
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    return () => observer.disconnect()
  }, [value, fit])
  useEffect(() => {
    if (reduced) { setShown(value); return }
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
  return <span ref={numberRef} className={`${styles.animatedNumber}${fit ? ` ${styles.fittedNumber}` : ''}`} aria-label={count(value)}><span className={styles.numberSizer} aria-hidden="true">{count(value)}</span><span aria-hidden="true">{count(shown)}</span></span>
}

export default function ReviewStory({ data, demo = false, onClose }: Props) {
  const { t, i18n } = useTranslation('settings')
  const [step, setStep] = useState(0)
  const [direction, setDirection] = useState(1)
  const [month, setMonth] = useState(() => data.monthlyMessages.indexOf(Math.max(...data.monthlyMessages)))
  const [longestMode, setLongestMode] = useState<'messages' | 'span'>('messages')
  const [tokenMonth, setTokenMonth] = useState(() => data.tokens.monthly.indexOf(Math.max(...data.tokens.monthly)))
  const [selectedHour, setSelectedHour] = useState(data.rhythm.peakHour ?? 0)
  const [selectedBadge, setSelectedBadge] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const focusHeading = useCallback((element: HTMLHeadingElement | null) => {
    if (element && dialog.current?.open) element.focus({ preventScroll: true })
  }, [])
  const touch = useRef<{ x: number; y: number } | null>(null)
  const reduced = useReducedMotion()
  const sceneName = (index: number) => t(`yearInReview.scene${index}`, sceneNames[index])
  const lastStep = sceneNames.length - 1
  const go = (next: number) => { setDirection(next >= step ? 1 : -1); setStep(Math.max(0, Math.min(lastStep, next))) }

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

  const topCharacter = data.topCharacters[0]
  const topModel = data.models[0]
  const longest = longestMode === 'messages' ? data.longestByMessages : data.longestBySpan
  const totalVersions = data.modelReplies + data.unknownModelReplies
  const badges = reviewBadges(data)
  const date = (value: number) => new Intl.DateTimeFormat(i18n.language, { timeZone: data.timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(value * 1000)
  const months = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' }).format(Date.UTC(data.year, index, 1)))
  const calendarDate = (value: string) => new Intl.DateTimeFormat(i18n.language, { timeZone: 'UTC', dateStyle: 'medium' }).format(Date.parse(`${value}T12:00:00Z`))
  const hourLabel = (hour: number) => new Intl.DateTimeFormat(i18n.language, { timeZone: 'UTC', hour: 'numeric' }).format(Date.UTC(2026, 0, 1, hour))
  const span = (chat: ReviewChat) => {
    const minutes = Math.floor((chat.lastMessageAt - chat.firstMessageAt) / 60)
    if (minutes < 60) return t('yearInReview.minutes', '{{count}} min', { count: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return t('yearInReview.hours', '{{count}} hours', { count: hours })
    return t('yearInReview.days', '{{count}} days', { count: Math.floor(hours / 24) })
  }
  const kicker = (text: string) => <p className={styles.sceneKicker}>{text}</p>
  const title = (content: ReactNode) => <h2 ref={focusHeading} tabIndex={-1} className={styles.sceneTitle}>{content}</h2>
  const caption = (text: string) => <p className={styles.caption}>{text}</p>
  const quip = (metric: ReviewQuipMetric, value: number) => {
    const copy = reviewQuip(metric, value)
    return copy ? <p className={styles.quip}><Sparkles size={13} aria-hidden="true" /><span>{t(`yearInReview.quips.${copy.id}`, copy.text)}</span></p> : null
  }

  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-label={t('yearInReview.title', 'Your year in Lumiverse')}
    onCancel={event => { event.preventDefault(); onClose() }} onClick={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.target as HTMLElement).closest('button, select, input, summary')) return
      if (event.key === 'ArrowRight') { event.preventDefault(); go(step + 1) }
      if (event.key === 'ArrowLeft') { event.preventDefault(); go(step - 1) }
      if (event.key === 'Home') { event.preventDefault(); go(0) }
      if (event.key === 'End') { event.preventDefault(); go(lastStep) }
    }}>
    <div className={styles.story} data-scene={step}>
      <header className={styles.storyHeader}>
        <span className={styles.brand}><Sparkles size={17} /> LUMIVERSE <b>{data.year}</b></span>
        <div className={styles.headerEnd}>{demo ? <span className={styles.demoBadge}>{t('yearInReview.demoBadge', 'DEMO · FICTIONAL STATS')}</span> : <span className={styles.periodBadge}>{data.year === new Date().getFullYear() ? t('yearInReview.toDate', 'YEAR TO DATE') : t('yearInReview.yearReview', 'YEAR IN REVIEW')}</span>}
          <button className={styles.iconButton} aria-label={t('yearInReview.close', 'Close review')} onClick={onClose}><X size={21} /></button>
        </div>
      </header>
      <nav className={styles.progress} aria-label={t('yearInReview.chapters', 'Review chapters')}>
        {sceneNames.map((_, index) => <button key={index} onClick={() => go(index)} aria-label={sceneName(index)} title={sceneName(index)} aria-current={index === step ? 'step' : undefined} data-complete={index <= step} />)}
      </nav>
      <div className={styles.sceneViewport}
        onTouchStart={event => { touch.current = event.touches.length === 1 && !(event.target as HTMLElement).closest('button') ? { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY } : null }}
        onTouchCancel={() => { touch.current = null }}
        onTouchEnd={event => {
          const start = touch.current
          touch.current = null
          if (!start) return
          const dx = event.changedTouches[0].clientX - start.x
          const dy = event.changedTouches[0].clientY - start.y
          if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) go(step + (dx < 0 ? 1 : -1))
        }}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.section key={step} className={styles.scene} aria-label={sceneName(step)}
            initial={{ opacity: 0, x: reduced ? 0 : direction * 35 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: reduced ? 0 : direction * -25 }} transition={{ duration: reduced ? 0 : 0.22 }}>
            <div className={styles.sceneContent}>
            {step === 0 && <div className={styles.intro}>
              <div className={styles.orbit} aria-hidden="true"><span>✳</span><i /><i /></div>
              {kicker(t('yearInReview.introKicker', 'Every message was a beginning.'))}
              {title(<>{t('yearInReview.introTitle', 'What a year')}<br /><em>{t('yearInReview.introAccent', 'to get lost in.')}</em></>)}
              {caption(t('yearInReview.introCaption', 'A few familiar faces. A thousand different possibilities. Let’s revisit the universe you made.'))}
              <span className={styles.introYear} aria-hidden="true">{data.year}</span>
            </div>}
            {step === 1 && <>
              {kicker(t('yearInReview.messagesKicker', 'The plot really did thicken.'))}
              {title(t('yearInReview.messagesTitle', 'You kept the story going.'))}
              <div className={styles.bigNumber}><AnimatedNumber value={data.messages} /></div>
              <p className={styles.numberLabel}>{t('yearInReview.messagesLabel', 'messages exchanged')}</p>
              {quip('messages', data.messages)}
              <div className={styles.statRow}><span><b>{count(data.sent)}</b>{t('yearInReview.sent', 'from you')}</span><span><b>{count(data.chats)}</b>{t('yearInReview.chats', 'chats')}</span><span><b>{count(data.activeDays)}</b>{t('yearInReview.activeDays', 'active days')}</span></div>
              <div className={styles.monthChart} role="group" aria-label={t('yearInReview.monthly', 'Messages by month')}>
                {data.monthlyMessages.map((value, index) => <button key={index} className={styles.monthButton} aria-label={`${months[index]}: ${count(value)}`} aria-pressed={month === index} onClick={() => setMonth(index)}>
                  <span className={styles.barTrack}><i style={{ height: `${Math.max(3, value / Math.max(1, ...data.monthlyMessages) * 100)}%` }} /></span><span>{months[index]}</span>
                </button>)}
              </div>
              <p className={styles.chartCaption} aria-live="polite">{months[month]} <b>{count(data.monthlyMessages[month])}</b> {t('yearInReview.messages', 'messages')}</p>
            </>}
            {step === 2 && <>
              {kicker(t('yearInReview.charactersKicker', 'Some characters just stay with you.'))}
              {title(topCharacter ? t('yearInReview.charactersTitle', 'Your main characters.') : t('yearInReview.noCharactersTitle', 'An ensemble kind of year.'))}
              {topCharacter ? <>
                <div className={styles.favorite}>
                  <div className={styles.portrait}>
                    {demo ? <span aria-hidden="true">✦</span> : <><span aria-hidden="true">{topCharacter.name.slice(0, 1)}</span><img src={charactersApi.avatarUrl(topCharacter.id)} alt="" onError={event => { event.currentTarget.hidden = true }} /></>}
                    <b>#1</b>
                  </div>
                  <div><Heart size={23} /><h3>{topCharacter.name}</h3><p>{t('yearInReview.favoriteReplies', '{{count}} replies. Clearly, there was a connection.', { count: topCharacter.replies })}</p></div>
                </div>
                <ol className={styles.characterList}>{data.topCharacters.slice(1).map((character, index) => <li key={character.id}><span className={styles.rank}>0{index + 2}</span><span className={styles.miniPortrait} style={{ '--avatar-color': ['#c1c7ff', '#ffd7b7', '#c9e8c8', '#ffbad0'][index] } as CSSProperties}>{character.name.slice(0, 1)}</span><b>{character.name}</b><span>{t('yearInReview.replies', '{{count}} replies', { count: character.replies })}</span></li>)}</ol>
                {caption(t('yearInReview.characterCount', '{{count}} characters made an appearance in your story.', { count: data.characterCount }))}
              </> : caption(t('yearInReview.noCharacters', 'These saved replies have no available character attribution. Your stories still count.'))}
            </>}
            {step === 3 && <>
              {kicker(t('yearInReview.modelsKicker', 'Behind every plot twist…'))}
              {title(t('yearInReview.modelsTitle', 'Your creative engine.'))}
              <div className={styles.engineArt} aria-hidden="true"><span>✳</span><i /></div>
              <h3 className={styles.modelName}>{topModel?.name || t('yearInReview.modelUnknown', 'A little mystery')}</h3>
              {caption(topModel ? t('yearInReview.modelShare', '{{percent}}% of replies with a recorded model. Your most-used collaborator.', { percent: Math.round(topModel.replies / Math.max(1, data.modelReplies) * 100) }) : t('yearInReview.noModels', 'Model details weren’t recorded for these replies. They’ll appear here when that metadata is available.'))}
              <ol className={styles.modelList}>{data.models.map(model => <li key={model.name}><div><span>{model.name}</span><b>{count(model.replies)}</b></div><i style={{ width: `${model.replies / Math.max(1, topModel!.replies) * 100}%` }} /></li>)}</ol>
              <p className={styles.footnote}>{t('yearInReview.modelCoverage', '{{known}} of {{total}} saved reply versions have model metadata. Includes alternates.', { known: count(data.modelReplies), total: count(totalVersions) })}</p>
            </>}
            {step === 4 && <>
              {kicker(t('yearInReview.tokensKicker', 'The lore had to come from somewhere.'))}
              {title(t('yearInReview.tokensTitle', 'Big universe. Big token energy.'))}
              <div className={`${styles.bigNumber} ${styles.tokenNumber}`}><AnimatedNumber value={data.tokens.total} fit /></div>
              <p className={styles.numberLabel}>{t('yearInReview.tokensLabel', 'recorded input + output tokens')}</p>
              {quip('tokens', data.tokens.total)}
              <div className={styles.statRow}><span><b>{count(data.tokens.input)}</b>{t('yearInReview.inputTokens', 'recorded input')}</span><span><b>{count(data.tokens.output)}</b>{t('yearInReview.outputTokens', 'recorded output')}</span></div>
              <div className={styles.monthChart} role="group" aria-label={t('yearInReview.monthlyTokens', 'Recorded tokens by month')}>
                {data.tokens.monthly.map((value, index) => <button key={index} className={styles.monthButton} aria-label={`${months[index]}: ${count(value)} tokens`} aria-pressed={tokenMonth === index} onClick={() => setTokenMonth(index)}><span className={styles.barTrack}><i style={{ height: `${Math.max(3, value / Math.max(1, ...data.tokens.monthly) * 100)}%` }} /></span><span>{months[index]}</span></button>)}
              </div>
              <p className={styles.chartCaption} aria-live="polite">{months[tokenMonth]} <b>{count(data.tokens.monthly[tokenMonth])}</b> {t('yearInReview.tokensUnit', 'tokens')}</p>
              <p className={styles.footnote}>{t('yearInReview.tokenCoverage', '{{complete}} reply versions have input + output usage; {{partial}} have partial counts; {{unknown}} have none.', { complete: count(data.tokens.completeVersions), partial: count(data.tokens.partialVersions), unknown: count(data.tokens.unknownVersions) })} {t('yearInReview.tokenNote', 'Saved versions, including alternates. Input includes re-sent context. Older output counts may use a tokenizer. Missing usage, deleted versions and overwritten continuations aren’t reconstructed; this is not a billing total.')}</p>
            </>}
            {step === 5 && <>
              {kicker(t('yearInReview.swipesKicker', 'The director’s cut. And the next cut.'))}
              {title(t('yearInReview.swipesTitle', '“One more version.”'))}
              <div className={styles.swipeArt} aria-hidden="true"><i /><i /><span><RotateCcw size={38} /></span></div>
              <div className={styles.bigNumber}><AnimatedNumber value={data.swipes} /></div>
              <p className={styles.numberLabel}>{t('yearInReview.swipesLabel', 'saved alternate replies')}</p>
              {quip('swipes', data.swipes) || caption(data.swipes ? t('yearInReview.swipesCaption', 'Because sometimes the perfect plot twist is one swipe away.') : t('yearInReview.noSwipes', 'You let the first take speak for itself. A bold artistic choice.'))}
              <p className={styles.footnote}>{t('yearInReview.swipesNote', 'Saved nonempty alternates, not arrow taps. Deleted versions aren’t included.')}{data.undatedSwipes > 0 && <> {t('yearInReview.undatedSwipes', '{{count}} use the original message date because their own date wasn’t recorded.', { count: data.undatedSwipes })}</>}</p>
            </>}
            {step === 6 && <>
              {kicker(t('yearInReview.longestKicker', 'Some stories deserve a little more time.'))}
              {title(t('yearInReview.longestTitle', 'You were in it for the long story.'))}
              <div className={styles.segmented} role="group" aria-label={t('yearInReview.longestMeasure', 'Measure longest chat by')}>
                <button aria-pressed={longestMode === 'messages'} onClick={() => setLongestMode('messages')}>{t('yearInReview.byMessages', 'Most messages')}</button>
                <button aria-pressed={longestMode === 'span'} onClick={() => setLongestMode('span')}>{t('yearInReview.bySpan', 'Longest span')}</button>
              </div>
              {longest ? <div className={styles.longestCard}>
                <MessageCircle size={26} />
                <h3>{longest.name || longest.characterName}</h3>
                <div className={styles.longestNumber}>{longestMode === 'messages' ? count(longest.messages) : span(longest)}</div>
                <p>{longestMode === 'messages' ? t('yearInReview.messagesLabel', 'messages exchanged') : t('yearInReview.recordedSpan', 'between the first and last message')}</p>
                <div className={styles.timeline}><div><span>{t('yearInReview.firstMessage', 'FIRST MESSAGE')}</span><time dateTime={new Date(longest.firstMessageAt * 1000).toISOString()}>{date(longest.firstMessageAt)}</time></div><i /><div><span>{t('yearInReview.lastMessage', 'LAST MESSAGE')}</span><time dateTime={new Date(longest.lastMessageAt * 1000).toISOString()}>{date(longest.lastMessageAt)}</time></div></div>
                <span className={styles.footnote}>{data.timeZone} · {t('yearInReview.spanNote', 'Within this year. Recorded span is not active chat time.')}</span>
              </div> : caption(t('yearInReview.noLongest', 'Your next long story is waiting to happen.'))}
            </>}
            {step === 7 && <>
              {kicker(t('yearInReview.rhythmKicker', 'Every storyteller has a rhythm.'))}
              {title(t('yearInReview.rhythmTitle', 'You kept showing up.'))}
              <div className={styles.streakNumber}><span aria-hidden="true">↗</span><AnimatedNumber value={data.rhythm.longestStreak} /></div>
              <p className={styles.numberLabel}>{t('yearInReview.streakLabel', 'consecutive days sending messages')}</p>
              {quip('streak', data.rhythm.longestStreak)}
              {data.rhythm.streakStart && data.rhythm.streakEnd && <p className={styles.chartCaption}>{calendarDate(data.rhythm.streakStart)} — {calendarDate(data.rhythm.streakEnd)}</p>}
              <div className={styles.rhythmFacts}>
                <div><span>{t('yearInReview.busiestDay', 'Your biggest story day')}</span><b>{data.rhythm.busiestDay ? count(data.rhythm.busiestDay.messages) : '—'}</b><small>{data.rhythm.busiestDay ? `${t('yearInReview.messages', 'messages')} · ${calendarDate(data.rhythm.busiestDay.date)}` : t('yearInReview.noActivity', 'No dated activity yet')}</small></div>
                <div><span>{t('yearInReview.peakHour', 'Your creative hour')}</span><b>{data.rhythm.peakHour === null ? '—' : hourLabel(data.rhythm.peakHour)}</b><small>{data.timeZone}</small></div>
              </div>
              <div className={styles.hourChart} role="group" aria-label={t('yearInReview.hourly', 'Your sent messages by hour')}>
                {data.rhythm.sentByHour.map((value, hour) => <button key={hour} aria-label={`${hourLabel(hour)}: ${count(value)} messages sent`} aria-pressed={hour === selectedHour} onClick={() => setSelectedHour(hour)}><i style={{ height: `${Math.max(5, value / Math.max(1, ...data.rhythm.sentByHour) * 100)}%` }} /></button>)}
              </div>
              <div className={styles.hourAxis}><span>{hourLabel(0)}</span><span>{hourLabel(12)}</span><span>{hourLabel(23)}</span></div>
              <p className={styles.chartCaption} aria-live="polite">{hourLabel(selectedHour)} · {t('yearInReview.hourMessages', '{{messages}} messages from you', { messages: count(data.rhythm.sentByHour[selectedHour]) })}</p>
              <p className={styles.footnote}>{t('yearInReview.rhythmNote', 'Streaks and hours use your sent messages in your local calendar. Biggest day includes both sides of the conversation.')}</p>
            </>}
            {step === 8 && <>
              {kicker(t('yearInReview.badgesKicker', 'A little something for the trophy shelf.'))}
              {title(t('yearInReview.badgesTitle', 'Consider these your bragging rights.'))}
              <div className={styles.badgeGrid}>{badges.map(badge => <button key={badge.id} className={styles.earnedBadge} aria-expanded={selectedBadge === badge.id} onClick={() => setSelectedBadge(selectedBadge === badge.id ? null : badge.id)}><span aria-hidden="true">{badge.symbol}</span><b>{t(`yearInReview.badgeTitle.${badge.id}`, badge.title)}</b><small>{selectedBadge === badge.id ? t(`yearInReview.badgeDetail.${badge.id}`, badge.detail) : t('yearInReview.tapBadge', 'Tap to reveal your milestone')}</small></button>)}</div>
              {!badges.length && caption(t('yearInReview.noBadges', 'Your first milestone is one conversation away.'))}
              <p className={styles.footnote}>{t('yearInReview.badgesNote', 'Earned from your own saved history. No invented rankings or percentiles. Tap a badge to see what earned it.')}</p>
            </>}
            {step === 9 && <>
              {kicker(t('yearInReview.endingKicker', 'Every universe needs a storyteller.'))}
              {title(<>{t('yearInReview.endingTitle', 'This one has')}<br /><em>{t('yearInReview.endingAccent', 'you.')}</em></>)}
              <ShareCard data={data} demo={demo} />
              <button className={styles.textButton} onClick={() => go(0)}><RotateCcw size={15} /> {t('yearInReview.replay', 'Replay')}</button>
            </>}
            </div>
          </motion.section>
        </AnimatePresence>
      </div>
      <footer className={styles.storyFooter}>
        <button className={styles.backButton} aria-label={t('yearInReview.previous', 'Previous chapter')} onClick={() => go(step - 1)} disabled={step === 0}><ArrowLeft size={19} /></button>
        <span>{String(step + 1).padStart(2, '0')} <i>/</i> {String(sceneNames.length).padStart(2, '0')}</span>
        <button className={styles.nextButton} onClick={() => step === lastStep ? onClose() : go(step + 1)}>{step === 0 ? t('yearInReview.begin', 'Let’s go') : step === lastStep ? t('yearInReview.done', 'Until the next chapter') : t('yearInReview.next', 'Next chapter')} <ArrowRight size={19} /></button>
      </footer>
    </div>
  </dialog>, document.body)
}
