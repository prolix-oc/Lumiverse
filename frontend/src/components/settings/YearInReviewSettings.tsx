import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUpRight, Play, RefreshCw, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatReviewUsd, yearInReviewApi, type YearInReview } from '@/api/year-in-review'
import { StarburstMark } from './year-in-review/ReviewArtwork'
import { makeReviewDemo } from './year-in-review/demo'
import styles from './year-in-review/YearInReview.module.css'

const ReviewStory = lazy(() => import('./year-in-review/ReviewStory'))

export default function YearInReviewSettings() {
  const { t, i18n } = useTranslation('settings')
  const currentYear = new Date().getFullYear()
  const previousYear = currentYear - 1
  const [selectedYear, setSelectedYear] = useState<number | null>(null)
  const year = selectedYear ?? previousYear
  const [loadedReview, setLoadedReview] = useState<YearInReview | null>(null)
  const [availableYears, setAvailableYears] = useState<number[]>([])
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [story, setStory] = useState<{ data: YearInReview; demo: boolean } | null>(null)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    setLoadedReview(null)
    yearInReviewApi
      .get(year, timeZone, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return
        const latestCompletedYear = data.availableYears.find(value => value < currentYear)
        setLoadedReview(data)
        setAvailableYears(data.availableYears)
        setSelectedYear(selection => selection ?? latestCompletedYear ?? currentYear)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [year, currentYear, timeZone, retry])

  const years = [...new Set([currentYear, previousYear, year, ...availableYears])].sort((a, b) => b - a)
  const review = loadedReview?.year === year ? loadedReview : null
  const loading = !review && !error
  const hasActivity = !!review && (review.messages > 0 || review.modelReplies + review.unknownModelReplies > 0)
  const estimatedCost = review?.tokens?.estimatedCost
  const previewUsd = estimatedCost
    ? estimatedCost.pricedVersions > 0
      ? estimatedCost.usd
      : estimatedCost.unpricedFallbackUsd
    : 0

  return (
    <section className={styles.settings}>
      <div className={styles.settingsHeading}>
        <div>
          <p className={styles.eyebrow}>{t('yearInReview.eyebrow', 'A little nostalgia. A lot of lore.')}</p>
          <h2>{t('yearInReview.title', 'Your year in Lumiverse')}</h2>
        </div>
        <label className={styles.yearPicker}>
          {t('yearInReview.year', 'Year')}
          <select value={year} onChange={event => setSelectedYear(Number(event.target.value))}>
            {years.map(value => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={styles.launchCard}>
        <div className={styles.launchArt} aria-hidden="true">
          <span>{String(year).slice(0, 2)}</span>
          <span>
            {String(year).slice(2)}
            <span className={styles.launchStar}>
              <StarburstMark size={64} />
            </span>
          </span>
        </div>
        <div className={styles.launchCopy}>
          <span className={styles.pill}>
            <Sparkles size={13} /> {t('yearInReview.private', 'Made from your saved stories')}
          </span>
          <h3>
            {t('yearInReview.hero', 'You had to be there.')}
            <br />
            <em>{t('yearInReview.heroAccent', 'You were.')}</em>
          </h3>
          <p>
            {t(
              'yearInReview.description',
              'The characters you kept coming back to. The stories that went on forever. Your year, one chapter at a time.',
            )}
          </p>
          <button
            className={styles.primaryButton}
            disabled={loading || !hasActivity}
            onClick={() => review && setStory({ data: review, demo: false })}
          >
            {loading ? t('yearInReview.loading', 'Finding your story…') : t('yearInReview.open', 'Unwrap my year')}{' '}
            <ArrowUpRight size={19} />
          </button>
          <div>
            <button className={styles.demoButton} onClick={() => setStory({ data: makeReviewDemo(year), demo: true })}>
              <Play size={14} /> {t('yearInReview.demo', 'Try a demo with fictional stats')}
            </button>
          </div>
        </div>
      </div>

      <div aria-live="polite">
        {loading && <p className={styles.subtle}>{t('yearInReview.preparing', 'Putting your year together. Large histories can take a moment.')}</p>}
        {error && (
          <div className={styles.notice}>
            {t('yearInReview.error', 'Your review could not be loaded. You can still explore the demo.')}{' '}
            <button onClick={() => setRetry(value => value + 1)}>
              <RefreshCw size={14} /> {t('yearInReview.retry', 'Retry')}
            </button>
          </div>
        )}
        {!loading &&
          review &&
          (hasActivity ? (
            <p className={styles.subtle}>
              {previewUsd > 0
                ? t(
                    'yearInReview.readyWithCost',
                    '{{messages}} messages · {{characters}} characters · ~{{cost}} in estimated API lore.',
                    {
                      messages: review.messages.toLocaleString(),
                      characters: review.characterCount,
                      cost: formatReviewUsd(previewUsd, i18n.language),
                    },
                  )
                : t('yearInReview.ready', '{{messages}} messages. {{characters}} characters. One very you kind of year.', {
                    messages: review.messages.toLocaleString(),
                    characters: review.characterCount,
                  })}
            </p>
          ) : (
            <p className={styles.subtle}>
              {t('yearInReview.empty', 'No saved chat activity for this year yet. Pick another year, or take the demo for a spin.')}
            </p>
          ))}
      </div>

      <details className={styles.methodology}>
        <summary>{t('yearInReview.how', 'What goes into your review?')}</summary>
        <p>{t('yearInReview.methodMessages', 'Your review reads saved, dated messages directly from your account, including imports, separate branches and messages hidden from context by memory extensions. Deleted messages, temporary chats, greetings, injected messages and system messages are excluded. Favorites are ranked by character replies, including attributed group replies.')}</p>
        <p>{t('yearInReview.methodModels', 'Model rankings count saved reply versions, including alternates, where the model was recorded. Older replies may have no model metadata. Swipes count saved nonempty alternate replies, not taps on the swipe arrows; missing alternate dates use the original message date.')}</p>
        <p>{t('yearInReview.methodTokens', 'Tokens add recorded input and output usage for saved reply versions, including hidden messages. The review bypasses extension interceptors. Recorded input reflects context actually sent to the model, including repeated context and any extension compaction. Older output-only counts may come from a tokenizer; coverage is shown. Playful API cost estimates apply bundled public per-token rates (Anthropic, OpenRouter, DeepSeek, Moonshot, OpenAI, Google Gemini and peers, honoring recorded gateway costs and prompt-cache hits when present). Deleted versions, overwritten continuations and missing usage cannot be reconstructed, so this is never a billing ledger.')}</p>
        <p>{t('yearInReview.methodRhythm', 'Streaks and peak hours use your sent messages in your local calendar. Busiest day counts both sides of the conversation. Badges are personal milestones earned from this history. PNG cards omit message text and chat titles; character/model names and estimated API cost can be toggled individually.')}</p>
        <p>{t('yearInReview.methodDates', 'Longest chats use messages within the selected year. Recorded span is the time between the first and last of those messages, not time spent actively chatting. Dates follow your device time zone. A year in progress is a year-to-date review.')}</p>
        <p>{t('yearInReview.methodPrivacy', 'Stats and cost estimates are calculated locally on your Lumiverse server. This feature makes no external pricing, analytics or AI requests. Nothing is shared automatically.')}</p>
      </details>

      {story && (
        <Suspense fallback={<p role="status">{t('yearInReview.opening', 'Opening your year…')}</p>}>
          <ReviewStory data={story.data} demo={story.demo} onClose={() => setStory(null)} />
        </Suspense>
      )}
    </section>
  )
}
