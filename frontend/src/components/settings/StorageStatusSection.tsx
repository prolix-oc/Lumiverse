import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Database, HardDrive, RefreshCw } from 'lucide-react'
import { useStorageHealth } from '@/hooks/useStorageHealth'
import styles from './StorageStatusSection.module.css'

function formatWhen(value: number | null | undefined, locale: string): string {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
  } catch {
    return new Date(value).toISOString()
  }
}

/**
 * Operator view of the media-storage driver: which driver is installed, whether
 * the last probe reached it, what it said if not, and how much traffic has moved
 * through it since the process started.
 */
export default function StorageStatusSection() {
  const { t, i18n } = useTranslation('settings')
  const { health, error, refresh } = useStorageHealth()
  const [checking, setChecking] = useState(false)

  const handleCheck = useCallback(async () => {
    setChecking(true)
    try {
      await refresh()
    } finally {
      setChecking(false)
    }
  }, [refresh])

  const driverLabel = health ? t(`storageStatus.driver.${health.driver}`) : t('storageStatus.driver.unknown')
  const healthy = health?.ok ?? false
  const durable = health?.durable ?? false

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <span className={styles.sectionTitle}>{t('storageStatus.title')}</span>
        <button type="button" className={styles.refresh} onClick={handleCheck} disabled={checking}>
          <RefreshCw size={12} className={checking ? styles.spinning : undefined} aria-hidden="true" />
          {checking ? t('storageStatus.checking') : t('storageStatus.check')}
        </button>
      </div>
      <div className={styles.sectionBody}>
        <div className={styles.cards}>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.driverLabel')}</span>
            <span className={styles.value}>
              {durable ? <Database size={13} aria-hidden="true" /> : <HardDrive size={13} aria-hidden="true" />}
              {driverLabel}
            </span>
          </div>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.statusLabel')}</span>
            <span className={`${styles.badge} ${healthy ? styles.badgeOk : durable ? styles.badgeError : styles.badgeNeutral}`}>
              {healthy
                ? t('storageStatus.reachable')
                : durable
                  ? t('storageStatus.unreachable')
                  : t('storageStatus.localOnly')}
            </span>
          </div>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.lastCheck')}</span>
            <span className={styles.value}>{formatWhen(health?.checkedAt, i18n.language)}</span>
          </div>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.lastWrite')}</span>
            <span className={styles.value}>{formatWhen(health?.lastWriteAt ?? null, i18n.language)}</span>
          </div>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.materialised')}</span>
            <span className={styles.value}>{health?.counters.materialised ?? 0}</span>
          </div>
          <div className={styles.card}>
            <span className={styles.label}>{t('storageStatus.persisted')}</span>
            <span className={styles.value}>{health?.counters.persisted ?? 0}</span>
          </div>
        </div>

        {error && (
          <div className={styles.hint}>{t('storageStatus.requestFailed', { error })}</div>
        )}
        {!error && durable && !healthy && health?.lastError && (
          <div className={styles.errorText}>{health.lastError}</div>
        )}
        {!error && durable && !healthy && (
          <div className={styles.hint}>{t('storageStatus.degradedHint')}</div>
        )}
        {!error && health && !durable && (
          <div className={styles.hint}>{t('storageStatus.localHint')}</div>
        )}
        {!error && !health && (
          <div className={styles.hint}>{t('storageStatus.loading')}</div>
        )}
      </div>
    </div>
  )
}
