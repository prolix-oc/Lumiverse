import { useState, useCallback, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronLeft, ChevronDown, ChevronRight, PenTool, Trash2, Eye, EyeOff, RefreshCw } from 'lucide-react'
import { packsApi } from '@/api/packs'
import { useStore } from '@/store'
import LazyImage from '@/components/shared/LazyImage'
import { Button } from '@/components/shared/FormComponents'
import ConfirmationModal from '@/components/shared/ConfirmationModal'
import type { PackWithItems } from '@/types/api'
import styles from './PackBrowser.module.css'
import clsx from 'clsx'

interface Props {
  pack: PackWithItems
  onBack: () => void
  onOpenWorkshop: () => void
  onMakeEditable: () => Promise<void>
  onDelete: () => void
  onRefresh: () => void
}

function genderShortLabel(gender: number, t: (key: string) => string): string {
  if (gender === 0) return t('creatorWorkshop.shared.gender.shortFem')
  if (gender === 1) return t('creatorWorkshop.shared.gender.shortMasc')
  if (gender === 2) return t('creatorWorkshop.shared.gender.shortNeutral')
  return t('creatorWorkshop.shared.gender.shortAny')
}

function categoryLabel(category: string, t: (key: string) => string): string {
  if (category === 'narrative_style') return t('creatorWorkshop.shared.category.style')
  if (category === 'loom_utility') return t('creatorWorkshop.shared.category.utility')
  if (category === 'retrofit') return t('creatorWorkshop.shared.category.retrofit')
  return category
}

function PreviewableItemRow({ className, children, previews }: {
  className: string
  children: ReactNode
  previews: { id: string; label: string; text: string }[]
}) {
  const { t } = useTranslation('panels')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewTab, setPreviewTab] = useState<string>()
  const available = previews.filter((preview) => preview.text.trim())
  const active = available.find((preview) => preview.id === previewTab) ?? available[0]
  const toggleLabel = previewOpen ? t('packBrowser.hidePreview') : t('packBrowser.previewContent')

  return (
    <div>
      <div className={className}>
        {children}
        {active && (
          <Button
            size="icon-sm"
            variant="ghost"
            className={previewOpen ? styles.itemActionBtnActive : undefined}
            onClick={() => setPreviewOpen((open) => !open)}
            title={toggleLabel}
            aria-label={toggleLabel}
            aria-expanded={previewOpen}
            icon={previewOpen ? <EyeOff size={11} /> : <Eye size={11} />}
          />
        )}
      </div>
      {previewOpen && active && (
        <div className={styles.itemPreviewPanel}>
          {available.length > 1 && (
            <div className={styles.itemPreviewTabs}>
              {available.map((preview) => (
                <button
                  key={preview.id}
                  type="button"
                  className={clsx(styles.itemPreviewTab, active.id === preview.id && styles.itemPreviewTabActive)}
                  aria-pressed={active.id === preview.id}
                  onClick={() => setPreviewTab(preview.id)}
                >
                  {preview.label}
                </button>
              ))}
            </div>
          )}
          <div className={styles.itemPreviewContent}>
            <pre className={styles.itemPreviewText}>{active.text}</pre>
          </div>
        </div>
      )}
    </div>
  )
}

export default function PackDetailView({ pack, onBack, onOpenWorkshop, onMakeEditable, onDelete, onRefresh }: Props) {
  const { t } = useTranslation('panels')
  const { t: tc } = useTranslation('common')
  const [lumiaOpen, setLumiaOpen] = useState(true)
  const [loomOpen, setLoomOpen] = useState(true)
  const [toolsOpen, setToolsOpen] = useState(true)
  const [deletePackConfirm, setDeletePackConfirm] = useState(false)
  const [repairConfirm, setRepairConfirm] = useState(false)
  const [makeEditableConfirm, setMakeEditableConfirm] = useState(false)
  const [makingEditable, setMakingEditable] = useState(false)

  const handleMakeEditable = async () => {
    setMakingEditable(true)
    try {
      await onMakeEditable()
      setMakeEditableConfirm(false)
    } catch {
      useStore.getState().addToast({ type: 'error', message: t('packBrowser.makeEditableFailed') })
    } finally {
      setMakingEditable(false)
    }
  }

  const handleRepairLegacyGenderMapping = useCallback(async () => {
    try {
      await packsApi.repairOldLumiverseGenderMapping(pack.id)
      setRepairConfirm(false)
      onRefresh()
    } catch {}
  }, [pack.id, onRefresh])

  return (
    <div className={styles.detail}>
      <div className={styles.detailHeader}>
        <Button size="sm" variant="ghost" onClick={onBack} icon={<ChevronLeft size={13} />}>
          {t('packBrowser.back')}
        </Button>
        <div className={styles.detailMeta}>
          <div className={styles.detailName}>{pack.name}</div>
          {pack.author && <div className={styles.detailAuthor}>{t('packBrowser.byAuthor', { author: pack.author })}</div>}
        </div>
        <div className={styles.detailActions}>
          {pack.lumia_items.length > 0 && (
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setRepairConfirm(true)}
              title={t('packBrowser.repairGenderTitle')}
              icon={<RefreshCw size={14} />}
            />
          )}
          <Button
            size="icon"
            variant="danger-ghost"
            onClick={() => setDeletePackConfirm(true)}
            title={t('packBrowser.deletePack')}
            icon={<Trash2 size={14} />}
          />
        </div>
      </div>

      <div className={styles.detailBody}>
        <div>
          <Button
            size="sm"
            icon={<PenTool size={13} />}
            onClick={pack.is_custom ? onOpenWorkshop : () => setMakeEditableConfirm(true)}
          >
            {t(pack.is_custom ? 'packBrowser.editInWorkshop' : 'packBrowser.makeEditable')}
          </Button>
        </div>

        {/* Lumia Items */}
        <div className={styles.section}>
          <button type="button" className={styles.sectionHeader} aria-expanded={lumiaOpen} onClick={() => setLumiaOpen((o) => !o)}>
            {lumiaOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className={styles.sectionTitle}>{t('packBrowser.lumiaCharacters')}</span>
            <span className={styles.sectionCount}>{pack.lumia_items.length}</span>
          </button>
          {lumiaOpen && (
            <div className={styles.sectionContent}>
              {pack.lumia_items.map((item) => (
                <PreviewableItemRow
                  key={item.id}
                  className={styles.lumiaCard}
                  previews={[
                    { id: 'def', label: t('packBrowser.previewTabDef'), text: item.definition },
                    { id: 'pers', label: t('packBrowser.previewTabPers'), text: item.personality },
                    { id: 'behav', label: t('packBrowser.previewTabBehav'), text: item.behavior },
                  ]}
                >
                  <LazyImage
                    src={item.avatar_url}
                    alt={item.name}
                    containerClassName={styles.lumiaAvatar}
                    spinnerSize={14}
                    fallback={<div className={styles.lumiaAvatarFallback}>{item.name.charAt(0)}</div>}
                  />
                  <div className={styles.lumiaInfo}>
                    <div className={styles.lumiaName}>{item.name}</div>
                    {item.author_name && <div className={styles.lumiaAuthor}>{item.author_name}</div>}
                  </div>
                  <span className={styles.genderBadge}>{genderShortLabel(item.gender_identity, t)}</span>
                </PreviewableItemRow>
              ))}
              {pack.lumia_items.length === 0 && (
                <div className={styles.emptyState}>{t('packBrowser.noCharacters')}</div>
              )}
            </div>
          )}
        </div>

        {/* Loom Items */}
        <div className={styles.section}>
          <button type="button" className={styles.sectionHeader} aria-expanded={loomOpen} onClick={() => setLoomOpen((o) => !o)}>
            {loomOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className={styles.sectionTitle}>{t('packBrowser.loomItems')}</span>
            <span className={styles.sectionCount}>{pack.loom_items.length}</span>
          </button>
          {loomOpen && (
            <div className={styles.sectionContent}>
              {pack.loom_items.map((item) => (
                <PreviewableItemRow
                  key={item.id}
                  className={styles.loomRow}
                  previews={[{ id: 'content', label: t('creatorWorkshop.loomEditor.content'), text: item.content }]}
                >
                  <div className={styles.loomName}>{item.name}</div>
                  <span className={styles.categoryBadge}>{categoryLabel(item.category, t)}</span>
                </PreviewableItemRow>
              ))}
              {pack.loom_items.length === 0 && (
                <div className={styles.emptyState}>{t('packBrowser.noLoomItems')}</div>
              )}
            </div>
          )}
        </div>

        {/* Loom Tools */}
        <div className={styles.section}>
          <button type="button" className={styles.sectionHeader} aria-expanded={toolsOpen} onClick={() => setToolsOpen((o) => !o)}>
            {toolsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className={styles.sectionTitle}>{t('packBrowser.loomTools')}</span>
            <span className={styles.sectionCount}>{pack.loom_tools.length}</span>
          </button>
          {toolsOpen && (
            <div className={styles.sectionContent}>
              {pack.loom_tools.map((tool) => (
                <PreviewableItemRow
                  key={tool.id}
                  className={styles.loomRow}
                  previews={[
                    { id: 'prompt', label: t('creatorWorkshop.toolEditor.prompt'), text: tool.prompt },
                    { id: 'desc', label: t('creatorWorkshop.toolEditor.description'), text: tool.description },
                  ]}
                >
                  <div className={styles.loomName}>{tool.display_name || tool.tool_name}</div>
                  <span className={styles.categoryBadge}>{t('packBrowser.toolBadge')}</span>
                </PreviewableItemRow>
              ))}
              {pack.loom_tools.length === 0 && (
                <div className={styles.emptyState}>{t('packBrowser.noTools')}</div>
              )}
            </div>
          )}
        </div>
      </div>

      {makeEditableConfirm && (
        <ConfirmationModal
          isOpen
          title={t('packBrowser.makeEditable')}
          message={t('packBrowser.makeEditableMessage')}
          confirmText={t('packBrowser.makeEditable')}
          loading={makingEditable}
          focusCancel
          onConfirm={handleMakeEditable}
          onCancel={() => setMakeEditableConfirm(false)}
        />
      )}

      {deletePackConfirm && (
        <ConfirmationModal
          isOpen
          title={t('packBrowser.deletePackTitle')}
          message={t('packBrowser.deletePackMessage')}
          variant="danger"
          confirmText={tc('actions.delete')}
          onConfirm={() => { setDeletePackConfirm(false); onDelete() }}
          onCancel={() => setDeletePackConfirm(false)}
        />
      )}

      {repairConfirm && (
        <ConfirmationModal
          isOpen
          title={t('packBrowser.repairGenderTitle')}
          message={t('packBrowser.repairGenderMessage')}
          variant="warning"
          confirmText={t('packBrowser.repair')}
          onConfirm={handleRepairLegacyGenderMapping}
          onCancel={() => setRepairConfirm(false)}
        />
      )}
    </div>
  )
}
