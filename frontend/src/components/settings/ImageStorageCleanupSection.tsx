import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  ChevronRight,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import NumericInput from '@/components/shared/NumericInput'
import { spinClass } from '@/components/shared/Spinner'
import { sectionAnchorId } from '@/lib/settings-tab-registry'
import { useStore } from '@/store'
import {
  operatorApi,
  type OperatorImageCleanupApplyResponse,
  type OperatorImageCleanupScanResponse,
} from '@/api/operator'
import styles from './OperatorPanel.module.css'

export interface ImageCleanupConfirmConfig {
  title: string
  message: React.ReactNode
  variant: 'danger' | 'warning' | 'safe'
  confirmText: string
  onConfirm: () => void
}

interface ImageStorageCleanupSectionProps {
  disabled: boolean
  onBusyChange?: (busyLabel: string | null) => void
  onRequestConfirm: (config: ImageCleanupConfirmConfig) => void
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export default function ImageStorageCleanupSection({
  disabled,
  onBusyChange,
  onRequestConfirm,
}: ImageStorageCleanupSectionProps) {
  const { t } = useTranslation('settings')
  const addToast = useStore((s) => s.addToast)

  const [scan, setScan] = useState<OperatorImageCleanupScanResponse | null>(null)
  const [scanning, setScanning] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastApplied, setLastApplied] = useState<OperatorImageCleanupApplyResponse['applied'] | null>(null)

  const [minAgeMinutes, setMinAgeMinutes] = useState(10)
  const [includeDbRows, setIncludeDbRows] = useState(true)
  const [includeUntrackedFiles, setIncludeUntrackedFiles] = useState(true)
  const [includeStaleThumbnails, setIncludeStaleThumbnails] = useState(true)
  const [selectedExtensions, setSelectedExtensions] = useState<string[]>([])
  const [showSamples, setShowSamples] = useState(false)

  const isBusy = disabled || scanning || applying

  const handleScan = useCallback(async () => {
    setScanning(true)
    setError(null)
    try {
      const result = await operatorApi.scanImageCleanup({
        minAgeMinutes,
        includeDbRows: true,
        includeUntrackedFiles: true,
        includeStaleThumbnails: true,
        includeExtensionOwned: false,
      })
      setScan(result)
      setSelectedExtensions((prev) => {
        const available = new Set(result.extensionOwnedBreakdown.map((item) => item.owner))
        return prev.filter((owner) => available.has(owner))
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : t('operator.imageCleanupScanFailed')
      setError(message)
      addToast({ type: 'error', message })
    } finally {
      setScanning(false)
    }
  }, [addToast, minAgeMinutes, t])

  const toggleExtension = useCallback((owner: string) => {
    setSelectedExtensions((prev) =>
      prev.includes(owner) ? prev.filter((item) => item !== owner) : [...prev, owner],
    )
  }, [])

  const selectedSummary = useMemo(() => {
    if (!scan) {
      return { dbRows: 0, files: 0, bytes: 0 }
    }
    let dbRows = 0
    let files = 0
    let bytes = 0

    if (includeDbRows) {
      dbRows += scan.totals.orphanDbRows
      files += scan.totals.orphanDbFiles
      bytes += scan.totals.orphanDbBytes
    }
    if (includeUntrackedFiles) {
      files += scan.totals.untrackedFiles
      bytes += scan.totals.untrackedBytes
    }
    if (includeStaleThumbnails) {
      files += scan.totals.staleThumbnails
      bytes += scan.totals.staleThumbnailBytes
    }

    const selectedSet = new Set(selectedExtensions)
    for (const ext of scan.extensionOwnedBreakdown) {
      if (!selectedSet.has(ext.owner)) continue
      dbRows += ext.count
      files += ext.files
      bytes += ext.bytes
    }

    return { dbRows, files, bytes }
  }, [includeDbRows, includeStaleThumbnails, includeUntrackedFiles, scan, selectedExtensions])

  const hasSelection = selectedSummary.dbRows > 0 || selectedSummary.files > 0

  const handleRequestCleanup = useCallback(() => {
    if (!scan || !hasSelection) return

    const extLabel = selectedExtensions.length > 0
      ? selectedExtensions.join(', ')
      : null

    onRequestConfirm({
      title: t('operator.imageCleanupConfirmTitle'),
      variant: 'danger',
      confirmText: t('operator.imageCleanupConfirmAction'),
      message: (
        <>
          <p>
            {t('operator.imageCleanupConfirmBody', {
              rows: selectedSummary.dbRows,
              files: selectedSummary.files,
              size: formatBytes(selectedSummary.bytes),
            })}
          </p>
          {extLabel && (
            <p style={{ marginTop: 8, fontWeight: 500 }}>
              {t('operator.imageCleanupConfirmExtensions', { extensions: extLabel })}
            </p>
          )}
        </>
      ),
      onConfirm: async () => {
        setApplying(true)
        setError(null)
        onBusyChange?.('image-cleanup')
        try {
          const result = await operatorApi.applyImageCleanup({
            minAgeMinutes,
            includeDbRows,
            includeUntrackedFiles,
            includeStaleThumbnails,
            includeExtensionOwned: false,
            extensionOwners: selectedExtensions,
          })
          setLastApplied(result.applied)
          setScan(result.scan)
          setSelectedExtensions([])
          const reclaimed = formatBytes(result.applied.reclaimedBytes)
          if (result.applied.failedFiles.length > 0 || result.applied.failedRows.length > 0) {
            addToast({
              type: 'warning',
              message: t('operator.imageCleanupPartialWarning', {
                files: result.applied.deletedFiles,
                size: reclaimed,
                failed: result.applied.failedFiles.length + result.applied.failedRows.length,
              }),
            })
          } else {
            addToast({
              type: 'success',
              message: t('operator.imageCleanupDone', {
                rows: result.applied.deletedDbRows,
                files: result.applied.deletedFiles,
                size: reclaimed,
              }),
            })
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : t('operator.imageCleanupApplyFailed')
          setError(message)
          addToast({ type: 'error', message })
        } finally {
          setApplying(false)
          onBusyChange?.(null)
        }
      },
    })
  }, [
    addToast,
    hasSelection,
    includeDbRows,
    includeStaleThumbnails,
    includeUntrackedFiles,
    minAgeMinutes,
    onBusyChange,
    onRequestConfirm,
    scan,
    selectedExtensions,
    selectedSummary,
    t,
  ])

  const sampleCount = scan
    ? scan.samples.orphanDbImages.length
      + scan.samples.untrackedFiles.length
      + scan.samples.staleThumbnails.length
    : 0

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader} id={sectionAnchorId('operator', 'imageCleanup')}>
        <span className={styles.sectionTitle}>{t('operator.imageCleanup')}</span>
      </div>
      <div className={styles.sectionBody}>
        <p className={styles.thumbnailQueueHint}>{t('operator.imageCleanupHint')}</p>

        <div className={styles.tuningGrid}>
          <label className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>{t('operator.imageCleanupMinAge')}</span>
            <NumericInput
              min={0}
              max={10080}
              step={1}
              integer
              className={styles.fieldInput}
              value={minAgeMinutes}
              disabled={isBusy}
              onChange={(value) => {
                if (value != null) setMinAgeMinutes(value)
              }}
            />
            <span className={styles.fieldHint}>{t('operator.imageCleanupMinAgeHint')}</span>
          </label>
        </div>

        <div className={styles.controls}>
          <button
            type="button"
            className={scan ? styles.controlBtn : styles.controlBtnPrimary}
            disabled={isBusy}
            onClick={handleScan}
          >
            {scanning
              ? <Loader2 size={14} className={spinClass} />
              : scan
                ? <RefreshCw size={14} />
                : <Search size={14} />}
            {scanning
              ? t('operator.imageCleanupScanning')
              : scan
                ? t('operator.imageCleanupRescan')
                : t('operator.imageCleanupScan')}
          </button>

          {scan && (
            <button
              type="button"
              className={styles.controlBtnDanger}
              disabled={isBusy || !hasSelection}
              onClick={handleRequestCleanup}
            >
              {applying ? <Loader2 size={14} className={spinClass} /> : <Trash2 size={14} />}
              {applying
                ? t('operator.imageCleanupApplying')
                : t('operator.imageCleanupApply', {
                    files: selectedSummary.files,
                    size: formatBytes(selectedSummary.bytes),
                  })}
            </button>
          )}
        </div>

        {error && (
          <div className={styles.cleanupErrorBanner} role="alert">
            {error}
          </div>
        )}

        {lastApplied && (
          <div className={styles.cleanupResultBanner} role="status">
            <HardDrive size={14} />
            <span>
              {t('operator.imageCleanupDone', {
                rows: lastApplied.deletedDbRows,
                files: lastApplied.deletedFiles,
                size: formatBytes(lastApplied.reclaimedBytes),
              })}
            </span>
          </div>
        )}

        {scan && (
          <>
            <div className={styles.statusGrid}>
              <div className={styles.statusCard}>
                <span className={styles.statusLabel}>{t('operator.imageCleanupTotalDb')}</span>
                <span className={styles.statusValue}>{scan.totalDbImages}</span>
              </div>
              <div className={styles.statusCard}>
                <span className={styles.statusLabel}>{t('operator.imageCleanupReferencedKept')}</span>
                <span className={styles.statusValue}>{scan.referencedDbImages}</span>
              </div>
              <div className={styles.statusCard}>
                <span className={styles.statusLabel}>{t('operator.imageCleanupWallpapersKept')}</span>
                <span className={styles.statusValue}>{scan.protectedWallpapers}</span>
              </div>
              <div className={styles.statusCard}>
                <span className={styles.statusLabel}>{t('operator.imageCleanupSelectedTotal')}</span>
                <span className={styles.statusValue}>{formatBytes(selectedSummary.bytes)}</span>
              </div>
            </div>

            <div className={styles.cleanupChecklist}>
              <label className={styles.cleanupCheckRow}>
                <input
                  type="checkbox"
                  checked={includeDbRows}
                  disabled={isBusy}
                  onChange={(e) => setIncludeDbRows(e.target.checked)}
                />
                <span className={styles.cleanupCheckLabel}>
                  <span>{t('operator.imageCleanupCategoryDb')}</span>
                  <span className={styles.cleanupCheckMeta}>
                    {t('operator.imageCleanupDbMeta', {
                      rows: scan.totals.orphanDbRows,
                      files: scan.totals.orphanDbFiles,
                      size: formatBytes(scan.totals.orphanDbBytes),
                    })}
                  </span>
                </span>
              </label>

              <label className={styles.cleanupCheckRow}>
                <input
                  type="checkbox"
                  checked={includeUntrackedFiles}
                  disabled={isBusy}
                  onChange={(e) => setIncludeUntrackedFiles(e.target.checked)}
                />
                <span className={styles.cleanupCheckLabel}>
                  <span>{t('operator.imageCleanupCategoryUntracked')}</span>
                  <span className={styles.cleanupCheckMeta}>
                    {t('operator.imageCleanupFilesMeta', {
                      files: scan.totals.untrackedFiles,
                      size: formatBytes(scan.totals.untrackedBytes),
                    })}
                  </span>
                </span>
              </label>

              <label className={styles.cleanupCheckRow}>
                <input
                  type="checkbox"
                  checked={includeStaleThumbnails}
                  disabled={isBusy}
                  onChange={(e) => setIncludeStaleThumbnails(e.target.checked)}
                />
                <span className={styles.cleanupCheckLabel}>
                  <span>{t('operator.imageCleanupCategoryThumbnails')}</span>
                  <span className={styles.cleanupCheckMeta}>
                    {t('operator.imageCleanupFilesMeta', {
                      files: scan.totals.staleThumbnails,
                      size: formatBytes(scan.totals.staleThumbnailBytes),
                    })}
                  </span>
                </span>
              </label>
            </div>

            {scan.extensionOwnedBreakdown.length > 0 && (
              <div className={styles.cleanupExtensionBox}>
                <div className={styles.cleanupExtensionHeader}>
                  <span className={styles.thumbnailQueueTitle}>
                    {t('operator.imageCleanupExtensionsTitle')}
                  </span>
                  <div className={styles.cleanupExtensionActions}>
                    <button
                      type="button"
                      className={styles.cleanupLinkBtn}
                      disabled={isBusy}
                      onClick={() =>
                        setSelectedExtensions(scan.extensionOwnedBreakdown.map((item) => item.owner))
                      }
                    >
                      {t('operator.imageCleanupSelectAll')}
                    </button>
                    <button
                      type="button"
                      className={styles.cleanupLinkBtn}
                      disabled={isBusy || selectedExtensions.length === 0}
                      onClick={() => setSelectedExtensions([])}
                    >
                      {t('operator.imageCleanupClearSelection')}
                    </button>
                  </div>
                </div>
                <p className={styles.thumbnailQueueHint}>
                  {t('operator.imageCleanupExtensionsHint')}
                </p>
                <div className={styles.cleanupChecklist}>
                  {scan.extensionOwnedBreakdown.map((ext) => (
                    <label key={ext.owner} className={styles.cleanupCheckRow}>
                      <input
                        type="checkbox"
                        checked={selectedExtensions.includes(ext.owner)}
                        disabled={isBusy}
                        onChange={() => toggleExtension(ext.owner)}
                      />
                      <span className={styles.cleanupCheckLabel}>
                        <code className={styles.cleanupCodeName}>{ext.owner}</code>
                        <span className={styles.cleanupCheckMeta}>
                          {t('operator.imageCleanupDbMeta', {
                            rows: ext.count,
                            files: ext.files,
                            size: formatBytes(ext.bytes),
                          })}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {(scan.skippedRecentDbImages > 0 || scan.skippedRecentDiskFiles > 0) && (
              <p className={styles.thumbnailQueueHint}>
                {t('operator.imageCleanupRecentSkipped', {
                  rows: scan.skippedRecentDbImages,
                  files: scan.skippedRecentDiskFiles,
                  minutes: scan.minAgeMinutes,
                })}
              </p>
            )}

            {sampleCount > 0 && (
              <div>
                <button
                  type="button"
                  className={styles.cleanupLinkBtn}
                  onClick={() => setShowSamples((prev) => !prev)}
                >
                  {showSamples ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {showSamples
                    ? t('operator.imageCleanupHideSamples')
                    : t('operator.imageCleanupShowSamples', { count: sampleCount })}
                </button>

                {showSamples && (
                  <div className={styles.cleanupSampleList}>
                    {scan.samples.orphanDbImages.slice(0, 25).map((item) => (
                      <div key={item.id} className={styles.cleanupSampleRow}>
                        <span className={styles.dbMono}>
                          {item.originalFilename || item.filename}
                        </span>
                        <span className={styles.cleanupCheckMeta}>
                          {formatBytes(item.totalBytes)}
                        </span>
                      </div>
                    ))}
                    {scan.samples.untrackedFiles.slice(0, 15).map((file) => (
                      <div key={`untracked:${file.name}`} className={styles.cleanupSampleRow}>
                        <span className={styles.dbMono}>{file.name}</span>
                        <span className={styles.cleanupCheckMeta}>{formatBytes(file.size)}</span>
                      </div>
                    ))}
                    {scan.samples.staleThumbnails.slice(0, 15).map((file) => (
                      <div key={`stale:${file.name}`} className={styles.cleanupSampleRow}>
                        <span className={styles.dbMono}>{file.name}</span>
                        <span className={styles.cleanupCheckMeta}>{formatBytes(file.size)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {scan.totals.orphanDbRows === 0
              && scan.totals.reclaimableFiles === 0
              && scan.extensionOwnedBreakdown.length === 0 && (
                <p className={styles.thumbnailQueueHint}>{t('operator.imageCleanupClean')}</p>
              )}
          </>
        )}
      </div>
    </div>
  )
}
