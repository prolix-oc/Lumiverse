import { useEffect, useState } from 'react'
import { Check, Download, Share2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { YearInReview } from '@/api/year-in-review'
import { triggerBlobDownload } from '@/lib/downloads'
import { renderReviewCard, type ReviewCardTheme } from './share-card'
import styles from './YearInReview.module.css'

const THEMES: ReadonlyArray<{ id: ReviewCardTheme; label: string; swatch: string }> = [
  { id: 'obsidian', label: 'Obsidian', swatch: 'linear-gradient(135deg, #161029 45%, #ff7559 100%)' },
  { id: 'lavender', label: 'Lavender', swatch: 'linear-gradient(135deg, #e3d7ff 45%, #241d37 100%)' },
  { id: 'solar', label: 'Solar', swatch: 'linear-gradient(135deg, #ffe3c8 45%, #ff7d5e 100%)' },
  { id: 'emerald', label: 'Emerald', swatch: 'linear-gradient(135deg, #122c25 45%, #9be8cd 100%)' },
]

export default function ShareCard({ data, demo }: { data: YearInReview; demo: boolean }) {
  const { t } = useTranslation('settings')
  const [theme, setTheme] = useState<ReviewCardTheme>('obsidian')
  const [includeNames, setIncludeNames] = useState(false)
  const [includeCost, setIncludeCost] = useState(true)
  const [card, setCard] = useState<{
    blob: Blob
    url: string
    key: string
  } | null>(null)
  const [status, setStatus] = useState<'idle' | 'busy' | 'saved' | 'error'>('idle')
  const [renderError, setRenderError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const hasTokenCost = data.tokens.total > 0 || data.tokens.estimatedCost.pricedVersions > 0
  const stateKey = `${theme}:${includeNames}:${includeCost}`

  useEffect(() => {
    let cancelled = false
    let url: string | undefined
    setCard(null)
    setStatus('idle')
    setRenderError(false)
    renderReviewCard(data, { demo, includeNames, includeCost, theme })
      .then(blob => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setCard({ blob, url, key: stateKey })
      })
      .catch(() => {
        if (!cancelled) setRenderError(true)
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [data, demo, includeNames, includeCost, theme, stateKey, attempt])

  const current = card?.key === stateKey ? card : null
  const file = current
    ? new File([current.blob], `lumiverse-${data.year}-${theme}${demo ? '-demo' : ''}.png`, { type: 'image/png' })
    : null
  const canShare = !!file && !!navigator.canShare?.({ files: [file] }) && !!navigator.share

  const save = async (share: boolean) => {
    if (!current || !file || status === 'busy') return
    setStatus('busy')
    try {
      if (share && canShare) await navigator.share({ files: [file], title: `My ${data.year} in Lumiverse` })
      else await triggerBlobDownload(current.blob, file.name)
      setStatus('saved')
    } catch (error) {
      setStatus(error instanceof Error && error.name === 'AbortError' ? 'idle' : 'error')
    }
  }

  return (
    <div className={styles.shareCard}>
      <div className={styles.sharePreviewFrame}>
        {current ? (
          <img
            className={styles.sharePreview}
            src={current.url}
            alt={t(
              'yearInReview.pngAlt',
              'Your assembled Year in Review card: messages, tokens, estimated API tab, streak, alternate replies, characters, active days and monthly activity.',
            )}
          />
        ) : (
          <p role="status">
            {renderError ? t('yearInReview.pngError', 'Could not assemble the image.') : t('yearInReview.pngLoading', 'Assembling your keepsake…')}
          </p>
        )}
      </div>

      <div className={styles.themeSwatches} role="group" aria-label={t('yearInReview.cardTheme', 'Card style')}>
        {THEMES.map(item => (
          <button
            key={item.id}
            type="button"
            className={styles.themePill}
            aria-pressed={theme === item.id}
            disabled={status === 'busy'}
            onClick={() => setTheme(item.id)}
          >
            <i style={{ background: item.swatch }} aria-hidden="true" />
            <span>{t(`yearInReview.theme.${item.id}`, item.label)}</span>
          </button>
        ))}
      </div>

      <div className={styles.shareToggles}>
        <label className={styles.shareOption}>
          <input
            type="checkbox"
            checked={includeNames}
            disabled={status === 'busy'}
            onChange={event => setIncludeNames(event.target.checked)}
          />
          <span>{t('yearInReview.includeNames', 'Include character & model names')}</span>
        </label>
        {hasTokenCost && (
          <label className={styles.shareOption}>
            <input
              type="checkbox"
              checked={includeCost}
              disabled={status === 'busy'}
              onChange={event => setIncludeCost(event.target.checked)}
            />
            <span>{t('yearInReview.includeCost', 'Include estimated API cost')}</span>
          </label>
        )}
      </div>

      <div className={styles.endingActions}>
        <button className={styles.primaryButton} disabled={!current || status === 'busy'} onClick={() => save(true)}>
          {status === 'saved' ? <Check size={17} /> : canShare ? <Share2 size={17} /> : <Download size={17} />}
          {status === 'busy'
            ? t('yearInReview.pngSaving', 'One moment…')
            : status === 'saved'
              ? t('yearInReview.pngReady', 'Ready to show off')
              : canShare
                ? t('yearInReview.sharePng', 'Share PNG')
                : t('yearInReview.savePng', 'Save PNG')}
        </button>
        {canShare && (
          <button className={styles.textButton} disabled={status === 'busy'} onClick={() => save(false)}>
            <Download size={15} />
            {t('yearInReview.downloadPng', 'Download PNG')}
          </button>
        )}
      </div>

      {(status === 'error' || renderError) && (
        <p role="alert">
          {t('yearInReview.pngRetry', 'Could not save or share the PNG.')}{' '}
          <button className={styles.textButton} onClick={() => setAttempt(value => value + 1)}>
            {t('yearInReview.retry', 'Retry')}
          </button>
        </p>
      )}
      <p className={styles.footnote}>
        {t('yearInReview.pngNote', 'A 1080 × 1440 PNG, assembled on your device. No message text or chat titles included.')}
      </p>
    </div>
  )
}
