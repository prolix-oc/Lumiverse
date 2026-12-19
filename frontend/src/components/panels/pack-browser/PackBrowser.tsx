import { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { PenTool, Upload, Search } from 'lucide-react'
import { Button } from '@/components/shared/FormComponents'
import { useStore } from '@/store'
import { packsApi } from '@/api/packs'
import type { Pack, PackWithItems } from '@/types/api'
import type { PackFilterTab } from '@/types/store'
import PackCard from './PackCard'
import PackDetailView from './PackDetailView'
import ImportPackModal from './ImportPackModal'
import styles from './PackBrowser.module.css'
import clsx from 'clsx'

export default function PackBrowser() {
  const { t } = useTranslation('panels')
  const packs = useStore((s) => s.packs)
  const setPacks = useStore((s) => s.setPacks)
  const updatePackInStore = useStore((s) => s.updatePackInStore)
  const removePack = useStore((s) => s.removePack)
  const loadAvailableTools = useStore((s) => s.loadAvailableTools)
  const selectedPackId = useStore((s) => s.selectedPackId)
  const detailPack = useStore((s) => s.selectedPackId ? s.packsWithItems[s.selectedPackId] : undefined)
  const setPackWithItems = useStore((s) => s.setPackWithItems)
  const setSelectedPackId = useStore((s) => s.setSelectedPackId)
  const packSearchQuery = useStore((s) => s.packSearchQuery)
  const setPackSearchQuery = useStore((s) => s.setPackSearchQuery)
  const packFilterTab = useStore((s) => s.packFilterTab)
  const setPackFilterTab = useStore((s) => s.setPackFilterTab)

  const filterTabs = useMemo(() => [
    { id: 'all' as PackFilterTab, label: t('packBrowser.filterAll') },
    { id: 'custom' as PackFilterTab, label: t('packBrowser.filterCustom') },
    { id: 'downloaded' as PackFilterTab, label: t('packBrowser.filterDownloaded') },
  ], [t])

  const [showImport, setShowImport] = useState(false)

  const loadPacks = useCallback(async () => {
    try {
      const res = await packsApi.list({ limit: 200 })
      setPacks(res.data)
    } catch {}
  }, [setPacks])

  useEffect(() => {
    loadPacks()
  }, [loadPacks])

  const loadDetail = useCallback(async (id: string) => {
    try {
      const pack = await packsApi.get(id)
      setPackWithItems(id, pack)
      setSelectedPackId(id)
    } catch {}
  }, [setPackWithItems, setSelectedPackId])

  useEffect(() => {
    if (selectedPackId && !detailPack) {
      loadDetail(selectedPackId)
    }
  }, [selectedPackId, detailPack, loadDetail])

  const handleSelectPack = useCallback((pack: Pack) => {
    loadDetail(pack.id)
  }, [loadDetail])

  const handleBack = useCallback(() => {
    setSelectedPackId(null)
  }, [setSelectedPackId])

  const openWorkshop = useCallback((packId: string | null) => {
    const state = useStore.getState()
    if (state.drawerSettings.hiddenTabIds?.includes('create')) {
      state.addToast({ type: 'info', message: t('packBrowser.workshopHidden') })
      return
    }
    state.setWorkshopPackId(packId)
    state.openDrawer('create')
  }, [t])

  const handleMakeEditable = useCallback(async (id: string) => {
    const updated = await packsApi.update(id, { is_custom: true })
    updatePackInStore(id, updated)
    openWorkshop(id)
  }, [openWorkshop, updatePackInStore])

  const handleDeletePack = useCallback(async (id: string) => {
    try {
      await packsApi.delete(id)
      void loadAvailableTools()
      removePack(id)
    } catch {}
  }, [removePack, loadAvailableTools])

  const handleImportDone = useCallback((pack: PackWithItems) => {
    loadPacks()
    setShowImport(false)
    setPackWithItems(pack.id, pack)
    setSelectedPackId(pack.id)
  }, [loadPacks, setPackWithItems, setSelectedPackId])

  const handleDetailRefresh = useCallback(() => {
    if (selectedPackId) loadDetail(selectedPackId)
  }, [selectedPackId, loadDetail])

  const filteredPacks = packs.filter((p) => {
    if (packFilterTab === 'custom' && !p.is_custom) return false
    if (packFilterTab === 'downloaded' && p.is_custom) return false
    if (packSearchQuery) {
      const q = packSearchQuery.toLowerCase()
      return p.name.toLowerCase().includes(q) || p.author.toLowerCase().includes(q)
    }
    return true
  })

  if (detailPack) {
    return (
      <div className={styles.panel}>
        <PackDetailView
          key={detailPack.id}
          pack={detailPack}
          onBack={handleBack}
          onOpenWorkshop={() => openWorkshop(detailPack.id)}
          onMakeEditable={() => handleMakeEditable(detailPack.id)}
          onDelete={() => handleDeletePack(detailPack.id)}
          onRefresh={handleDetailRefresh}
        />
      </div>
    )
  }

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <div className={styles.searchBar}>
          <Search size={14} className={styles.searchIcon} />
          <input
            type="text"
            className={styles.searchInput}
            placeholder={t('packBrowser.searchPacks')}
            value={packSearchQuery}
            onChange={(e) => setPackSearchQuery(e.target.value)}
          />
          <Button
            size="icon"
            onClick={() => setShowImport(true)}
            title={t('packBrowser.importPack')}
            icon={<Upload size={14} />}
          />
          <Button
            size="icon"
            onClick={() => openWorkshop(null)}
            title={t('drawer.create.tabName')}
            icon={<PenTool size={14} />}
          />
        </div>
        <div className={styles.filterTabs}>
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={clsx(styles.filterTab, packFilterTab === tab.id && styles.filterTabActive)}
              onClick={() => setPackFilterTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.grid}>
        {filteredPacks.map((pack) => (
          <PackCard key={pack.id} pack={pack} onClick={handleSelectPack} />
        ))}
        {filteredPacks.length === 0 && (
          <div className={styles.emptyState}>{t('packBrowser.noPacksFound')}</div>
        )}
      </div>

      {showImport && (
        <ImportPackModal
          onImport={handleImportDone}
          onClose={() => setShowImport(false)}
        />
      )}
    </div>
  )
}
