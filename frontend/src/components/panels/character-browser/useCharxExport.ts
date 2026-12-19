import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { charactersApi, type CharxImageMode } from '@/api/characters'
import { hasNativeDownloadCompletion } from '@/lib/downloads'
import { toast } from '@/lib/toast'
import { uuidv7 } from '@/lib/uuid'
import { wsClient } from '@/ws/client'
import { EventType } from '@/ws/events'
import type { CharxExportProgress } from '../../../../../src/shared/charx-export'

const STATUS_CHECK_INTERVAL_MS = 3000
const STATUS_UNAVAILABLE_MS = 60_000

interface ActiveExport {
  id: string
  characterId: string
  characterName: string
  toastId: string
  awaitsNativeSave: boolean
  serverComplete: boolean
  lastStatusAt: number
  checkTimer?: ReturnType<typeof setTimeout>
  statusRequest?: AbortController
}

type ExportResult = 'complete' | 'unconfirmed' | { error: string }

function releaseExport(active: ActiveExport) {
  clearTimeout(active.checkTimer)
  active.statusRequest?.abort()
  toast.dismiss(active.toastId)
}

export function useCharxExport() {
  const { t } = useTranslation('panels')
  const [exporting, setExporting] = useState(false)
  const activeRef = useRef<ActiveExport | null>(null)

  const finish = useCallback((active: ActiveExport, result: ExportResult) => {
    if (activeRef.current !== active) return
    activeRef.current = null
    releaseExport(active)
    setExporting(false)
    if (result === 'complete') {
      toast.success(t('characterEditor.exportSuccess', { name: active.characterName, format: 'CHARX' }))
    } else if (result === 'unconfirmed') {
      toast.warning(t('characterEditor.exportStatusUnavailable'))
    } else {
      toast.error(t('characterEditor.exportFailed', { error: result.error }))
    }
  }, [t])

  const updateProgress = useCallback((active: ActiveExport, progress: CharxExportProgress) => {
    if (activeRef.current !== active || active.serverComplete) return
    active.lastStatusAt = Date.now()
    if (progress.phase === 'collecting_assets') {
      toast.update(active.toastId, {
        message: t('characterEditor.exportAssetsProgress', { completed: progress.completed, total: progress.total }),
      })
    } else if (progress.phase === 'compressing') {
      toast.update(active.toastId, { message: t('characterEditor.exportCompressing') })
    } else if (progress.phase === 'complete') {
      if (active.awaitsNativeSave) {
        active.serverComplete = true
        clearTimeout(active.checkTimer)
        active.statusRequest?.abort()
        toast.update(active.toastId, { message: t('characterEditor.exportSavingCharx') })
      } else {
        finish(active, 'complete')
      }
    } else if (progress.phase === 'failed') {
      finish(active, { error: progress.error || t('characterEditor.unknownError') })
    }
  }, [finish, t])

  useEffect(() => wsClient.on(EventType.CHARACTER_EXPORT_PROGRESS, (
    progress: CharxExportProgress & { exportId?: string; characterId?: string },
  ) => {
    const active = activeRef.current
    if (active && progress.exportId === active.id && progress.characterId === active.characterId) {
      updateProgress(active, progress)
    }
  }), [updateProgress])

  useEffect(() => () => {
    const active = activeRef.current
    activeRef.current = null
    if (active) releaseExport(active)
  }, [])

  const exportCharx = useCallback(async (characterId: string, characterName: string, images: CharxImageMode) => {
    if (activeRef.current) return
    const active: ActiveExport = {
      id: uuidv7(),
      characterId,
      characterName,
      toastId: toast.info(t('characterEditor.preparingExport', { format: 'CHARX' }), {
        title: t('characterEditor.exporting'), duration: 0, dismissible: false,
      }),
      awaitsNativeSave: hasNativeDownloadCompletion(),
      serverComplete: false,
      lastStatusAt: Date.now(),
    }
    activeRef.current = active
    setExporting(true)

    async function checkStatus() {
      if (activeRef.current !== active || active.serverComplete) return
      const controller = new AbortController()
      active.statusRequest = controller
      let progress: CharxExportProgress | null = null
      try {
        progress = await charactersApi.getCharxExportStatus(characterId, active.id, controller.signal)
      } catch {
        // A transient status request failure is independent of the download.
      } finally {
        active.statusRequest = undefined
      }
      if (activeRef.current !== active || active.serverComplete) return
      if (progress) {
        active.lastStatusAt = Date.now()
        // Keep live progress from the socket. The snapshot supplies a terminal
        // state even if that event was missed while the browser saved the file.
        if (progress.phase === 'complete' || progress.phase === 'failed') updateProgress(active, progress)
      } else if (!active.awaitsNativeSave && Date.now() - active.lastStatusAt >= STATUS_UNAVAILABLE_MS) {
        finish(active, 'unconfirmed')
      }
      if (activeRef.current === active && !active.serverComplete) {
        active.checkTimer = setTimeout(checkStatus, STATUS_CHECK_INTERVAL_MS)
      }
    }

    active.checkTimer = setTimeout(checkStatus, STATUS_CHECK_INTERVAL_MS)
    try {
      await charactersApi.downloadCharxExport(characterId, active.id, characterName, images)
      if (active.awaitsNativeSave) finish(active, 'complete')
    } catch (err) {
      finish(active, { error: err instanceof Error ? err.message : t('characterEditor.unknownError') })
    }
  }, [finish, t, updateProgress])

  return { exporting, exportCharx }
}
