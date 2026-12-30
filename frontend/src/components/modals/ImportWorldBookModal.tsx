import { useState, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Upload } from 'lucide-react'
import { ModalShell } from '@/components/shared/ModalShell'
import { CloseButton } from '@/components/shared/CloseButton'
import { Button } from '@/components/shared/FormComponents'
import { ApiError } from '@/api/client'
import { worldBooksApi } from '@/api/world-books'
import { wsClient } from '@/ws/client'
import type { WorldBook } from '@/types/api'
import styles from './ImportWorldBookModal.module.css'
import clsx from 'clsx'

type ImportTab = 'file' | 'url'

export interface WorldBookImportResult {
  books: WorldBook[]
  offerAttachment: boolean
}

interface FileImportSummary {
  total: number
  imported: number
  errors: { filename: string; message: string }[]
}

interface Props {
  onImport: (result: WorldBookImportResult) => void
  onClose: () => void
}

export default function ImportWorldBookModal({ onImport, onClose }: Props) {
  const { t } = useTranslation('modals', { keyPrefix: 'importWorldBook' })
  const { t: tc } = useTranslation('common')

  const [activeTab, setActiveTab] = useState<ImportTab>('file')

  // File state
  const [isDragging, setIsDragging] = useState(false)
  const [fileProgress, setFileProgress] = useState<{ current: number; total: number } | null>(null)
  const [fileSummary, setFileSummary] = useState<FileImportSummary | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // URL state
  const [url, setUrl] = useState('')
  const [urlLoading, setUrlLoading] = useState(false)
  const [urlError, setUrlError] = useState<string | null>(null)
  const importingRef = useRef(false)
  const importing = fileProgress !== null || urlLoading

  const handleFiles = useCallback(async (files: File[]) => {
    if (files.length === 0 || importingRef.current) return
    importingRef.current = true
    setFileSummary(null)
    const books: WorldBook[] = []
    const errors: FileImportSummary['errors'] = []

    try {
      for (const [index, file] of files.entries()) {
        setFileProgress({ current: index + 1, total: files.length })
        try {
          const { world_book } = await worldBooksApi.importFile(file)
          books.push(world_book)
        } catch (error) {
          const detail = error instanceof ApiError ? error.body?.error : undefined
          const message = (typeof detail === 'string' && detail)
            || (error instanceof Error && error.message)
            || t('importFailed')
          errors.push({ filename: file.name, message })
        }
      }
      setFileSummary({ total: files.length, imported: books.length, errors })
      if (books.length > 0) onImport({ books, offerAttachment: files.length === 1 })
    } finally {
      importingRef.current = false
      setFileProgress(null)
    }
  }, [onImport, t])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    void handleFiles(Array.from(e.dataTransfer.files))
  }, [handleFiles])

  // URL import
  const handleUrlImport = useCallback(async () => {
    const trimmedUrl = url.trim()
    if (!trimmedUrl || importingRef.current) return
    importingRef.current = true
    setUrlError(null)
    setUrlLoading(true)
    try {
      const { world_book } = await worldBooksApi.importUrl(trimmedUrl)
      onImport({ books: [world_book], offerAttachment: true })
    } catch (error) {
      setUrlError((error instanceof Error && error.message) || t('urlImportFailed'))
    } finally {
      importingRef.current = false
      setUrlLoading(false)
    }
  }, [url, onImport, t])

  return (
    <ModalShell
      isOpen
      onClose={onClose}
      maxWidth={620}
      aria-label={t('title')}
      closeOnBackdrop={!importing}
      closeOnEscape={!importing}
    >
      <div className={styles.header}>
        <h2 className={styles.title}>{t('title')}</h2>
        {!importing && <CloseButton onClick={onClose} />}
      </div>

      {/* Tabs */}
      <div className={styles.tabs}>
        {(['file', 'url'] as ImportTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            className={clsx(styles.tab, activeTab === tab && styles.tabActive)}
            disabled={importing}
            onClick={() => setActiveTab(tab)}
          >
            {tab === 'file' ? t('fileUpload') : t('fromUrl')}
          </button>
        ))}
      </div>

      {/* File Upload */}
      {activeTab === 'file' && (
        <div className={styles.body}>
          <button
            type="button"
            className={clsx(styles.dropZone, isDragging && styles.dropZoneActive)}
            aria-disabled={importing}
            onDragOver={(e) => {
              e.preventDefault()
              if (!importing) setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => {
              if (!importingRef.current) {
                wsClient.suppressNextResumePingFor()
                fileInputRef.current?.click()
              }
            }}
          >
            <Upload size={24} style={{ margin: '0 auto 8px', opacity: 0.5, display: 'block' }} />
            <span className={styles.dropZoneText}>{t('dropZone')}</span>
            <span className={styles.dropZoneSub}>{t('dropZoneSub')}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            multiple
            hidden
            disabled={importing}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? [])
              e.currentTarget.value = ''
              void handleFiles(files)
            }}
          />
          {fileProgress && (
            <div className={styles.status} role="status">
              {fileProgress.total > 1 ? t('batchProgress', fileProgress) : t('importing')}
            </div>
          )}
          {fileSummary && fileSummary.total > 1 && (
            <div className={styles.status} role="status">
              {t('batchResult', { imported: fileSummary.imported, total: fileSummary.total })}
            </div>
          )}
          {fileSummary && fileSummary.errors.length > 0 && (
            <div className={styles.error} role="alert">
              <ul className={styles.fileErrors}>
                {fileSummary.errors.map(({ filename, message }, index) => (
                  <li key={index}>
                    <strong>{filename}</strong>
                    <div>{message}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* From URL */}
      {activeTab === 'url' && (
        <div className={styles.body}>
          {urlError && <div className={styles.error}>{urlError}</div>}
          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel}>{t('urlLabel')}</label>
            <input
              type="text"
              className={styles.fieldInput}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/worldbook.json"
              disabled={urlLoading}
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleUrlImport()}
            />
          </div>
          <Button
            variant="primary"
            disabled={!url.trim() || urlLoading}
            onClick={handleUrlImport}
          >
            {urlLoading ? t('importing') : tc('actions.import')}
          </Button>
        </div>
      )}

      <div className={styles.footer}>
        <Button variant="ghost" onClick={onClose} disabled={importing}>
          {tc('actions.close')}
        </Button>
      </div>
    </ModalShell>
  )
}
