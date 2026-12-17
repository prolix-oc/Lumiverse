import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CloudOff, RefreshCw, X } from 'lucide-react'
import { useStorageHealth } from '@/hooks/useStorageHealth'
import {
  readStorageBannerDismissedAt,
  shouldShowStorageBanner,
  writeStorageBannerDismissedAt,
} from '@/lib/storageHealthBanner'
import styles from './StorageHealthBanner.module.css'

/**
 * Shell-level notice shown only when a durable image store is configured and
 * the probe says it is unreachable. Without it an object-store outage looks
 * exactly like "all my images were deleted".
 */
export default function StorageHealthBanner() {
  const { t } = useTranslation('common')
  const { health, degraded, refresh } = useStorageHealth()
  const [dismissedAt, setDismissedAt] = useState<number | null>(() => readStorageBannerDismissedAt())
  const [visible, setVisible] = useState(false)
  const [checking, setChecking] = useState(false)

  // Decided in an effect rather than during render: the snooze has to expire on
  // the wall clock, and reading the clock while rendering is not pure.
  useEffect(() => {
    const update = () => setVisible(shouldShowStorageBanner({ degraded }, dismissedAt, Date.now()))
    update()
    if (!degraded) return
    const timer = setInterval(update, 60_000)
    return () => clearInterval(timer)
  }, [degraded, dismissedAt])

  // A fresh failure deserves a fresh notice: clear the snooze once the store is
  // healthy again, so the next outage is not silently swallowed.
  useEffect(() => {
    if (!degraded && dismissedAt !== null) {
      writeStorageBannerDismissedAt(null)
      setDismissedAt(null)
    }
  }, [degraded, dismissedAt])

  const handleCheck = useCallback(async () => {
    setChecking(true)
    try {
      await refresh()
    } finally {
      setChecking(false)
    }
  }, [refresh])

  const handleDismiss = useCallback(() => {
    const now = Date.now()
    writeStorageBannerDismissedAt(now)
    setDismissedAt(now)
  }, [])

  if (!visible) return null

  return (
    <div className={styles.banner} role="status" aria-live="polite">
      <CloudOff size={15} className={styles.icon} aria-hidden="true" />
      <div className={styles.text}>
        <span className={styles.title}>{t('storageBanner.title')}</span>
        <span className={styles.body}>{t('storageBanner.body')}</span>
        {health?.lastError && (
          <span className={styles.detail} title={health.lastError}>{health.lastError}</span>
        )}
      </div>
      <button type="button" className={styles.action} onClick={handleCheck} disabled={checking}>
        <RefreshCw size={12} className={checking ? styles.spinning : undefined} aria-hidden="true" />
        {checking ? t('storageBanner.checking') : t('storageBanner.retry')}
      </button>
      <button
        type="button"
        className={styles.dismiss}
        onClick={handleDismiss}
        aria-label={t('storageBanner.dismiss')}
        title={t('storageBanner.dismiss')}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
