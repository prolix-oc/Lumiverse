import type { TFunction } from 'i18next'
import type { SavedTheme, SettingsSlice } from '@/types/store'
import type { themeAssetsApi } from '@/api/theme-assets'
import type { toast } from '@/lib/toast'
import { createThemePack, importThemePack, packSummary } from './themePack'
import { disableImportedThemePackTsx } from './componentOverrideSecurity'
import { generateUUID } from './uuid'

type ThemePackState = Pick<SettingsSlice, 'theme' | 'customCSS' | 'componentOverrides' | 'savedThemes' | 'applyThemePack' | 'addSavedTheme'>

interface ThemePackServices {
  t: TFunction<'modals', 'customCss'>
  themeAssetsApi: Pick<typeof themeAssetsApi, 'downloadThemePack' | 'upload'>
  toast: Pick<typeof toast, 'success' | 'error' | 'info'>
}

function base64ToFile(dataBase64: string, filename: string, mimeType: string): File {
  const binary = atob(dataBase64)
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new File([bytes], filename, { type: mimeType })
}

function activeSavedThemeName(savedThemes: SavedTheme[], bundleId: string | null): string | null {
  if (!bundleId) return null
  const active = savedThemes.find((entry) => entry.kind === 'pack' && entry.pack.bundleId === bundleId)
  return active?.name.trim() || null
}

/** Shared bundle actions for Settings and the Theme Editor. */
export function createThemePackActions(
  { theme, customCSS, componentOverrides, savedThemes, applyThemePack, addSavedTheme }: ThemePackState,
  { t, themeAssetsApi, toast }: ThemePackServices,
) {
  const handleExportPack = async () => {
    try {
      const pack = createThemePack(theme, customCSS, componentOverrides, [], {
        name: activeSavedThemeName(savedThemes, customCSS.bundleId) || theme?.name || t('customThemeName'),
      })
      await themeAssetsApi.downloadThemePack(pack)
      toast.success(t('exportSuccess'))
    } catch (err: any) {
      toast.error(err?.body?.error || err?.message || t('exportFailed'))
    }
  }

  const handleImportPack = async () => {
    const result = await importThemePack()
    if (!result) {
      toast.info(t('importCancelled'))
      return
    }
    if (result.error) {
      toast.error(result.error.message)
      return
    }
    const imported = disableImportedThemePackTsx(result.pack)
    const pack = imported.pack
    const localBundleId = generateUUID()
    const localizedPack = {
      ...pack,
      bundleId: localBundleId,
      theme: pack.theme ? { ...pack.theme, name: pack.name } : null,
    }
    try {
      for (const asset of localizedPack.assets) {
        const file = base64ToFile(asset.dataBase64, asset.originalFilename, asset.mimeType)
        await themeAssetsApi.upload(file, {
          bundleId: localBundleId,
          slug: asset.slug,
          tags: asset.tags,
          metadata: asset.metadata,
        })
      }
      const summary = packSummary(localizedPack)
      applyThemePack(localizedPack)
      addSavedTheme({ kind: 'pack', name: pack.name || t('importedThemeName'), pack: localizedPack })
      const disabledNote = imported.disabledCount > 0
        ? t('tsxDisabledNote', { count: imported.disabledCount })
        : ''
      toast.success(t('appliedFromBundle', { name: pack.name, summary: summary.join(', ') }) + disabledNote)
    } catch (err: any) {
      toast.error(err?.body?.error || err?.message || t('importFailed'))
    }
  }

  return { handleExportPack, handleImportPack }
}
