import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ArrowRight, CheckSquare, FolderInput, Pencil, Trash2, X } from 'lucide-react'
import clsx from 'clsx'
import type { ExpressionGroups } from '@/types/expressions'
import {
  countGroupMoveCollisions,
  planBatchRename,
  type BatchRenamePlan,
} from './expressionBatch'
import styles from './ExpressionBatchBar.module.css'

const NEW_GROUP_VALUE = ''
const groupOptionValue = (name: string) => `group:${name}`
const MAX_PREVIEW_ITEMS = 6

type SubPanel = 'rename' | 'move' | null

interface ExpressionBatchBarProps {
  selectedLabels: ReadonlySet<string>
  visibleLabels: readonly string[]
  totalCount: number
  isFiltered: boolean
  busy: boolean
  allMappings: Record<string, string>
  groupNames?: string[]
  activeGroup?: string | null
  groups?: ExpressionGroups | null
  onSelectAllVisible: () => void
  onClearSelection: () => void
  onBatchDelete: () => void
  onBatchRename: (plan: BatchRenamePlan) => Promise<boolean>
  onBatchMoveToGroup?: (targetGroup: string) => Promise<boolean>
  onExitBatchMode: () => void
}

export default function ExpressionBatchBar({
  selectedLabels,
  visibleLabels,
  totalCount,
  isFiltered,
  busy,
  allMappings,
  groupNames,
  activeGroup,
  groups,
  onSelectAllVisible,
  onClearSelection,
  onBatchDelete,
  onBatchRename,
  onBatchMoveToGroup,
  onExitBatchMode,
}: ExpressionBatchBarProps) {
  const { t } = useTranslation('panels', { keyPrefix: 'characterEditor.expressionEditor' })
  const { t: tc } = useTranslation('common')

  const [subPanel, setSubPanel] = useState<SubPanel>(null)
  const [findText, setFindText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [prefixText, setPrefixText] = useState('')
  const [suffixText, setSuffixText] = useState('')
  const [moveTargetChoice, setMoveTargetChoice] = useState<string | null>(null)
  const [newGroupName, setNewGroupName] = useState('')

  const selectedCount = selectedLabels.size
  const selectedVisibleCount = useMemo(
    () => visibleLabels.reduce((count, label) => count + (selectedLabels.has(label) ? 1 : 0), 0),
    [visibleLabels, selectedLabels],
  )
  const allVisibleSelected =
    visibleLabels.length > 0 && selectedVisibleCount === visibleLabels.length

  const activePanel: SubPanel = selectedCount > 0 ? subPanel : null

  const otherGroups = useMemo(
    () => (groupNames ?? []).filter((name) => name !== activeGroup),
    [groupNames, activeGroup],
  )

  const chosenGroup = otherGroups.find((name) => groupOptionValue(name) === moveTargetChoice)
  const existingMoveTarget = moveTargetChoice === NEW_GROUP_VALUE ? undefined : (chosenGroup ?? otherGroups[0])
  const resolvedMoveChoice = existingMoveTarget === undefined ? NEW_GROUP_VALUE : groupOptionValue(existingMoveTarget)
  const effectiveMoveTarget = existingMoveTarget ?? newGroupName.trim()

  const moveTargetInvalid =
    !effectiveMoveTarget || effectiveMoveTarget === activeGroup

  const moveCollisionCount = useMemo(() => {
    if (!groups || moveTargetInvalid) return 0
    return countGroupMoveCollisions(groups, effectiveMoveTarget, selectedLabels)
  }, [groups, effectiveMoveTarget, moveTargetInvalid, selectedLabels])

  const renamePlan = useMemo(
    () =>
      planBatchRename(allMappings, selectedLabels, {
        find: findText,
        replace: replaceText,
        prefix: prefixText,
        suffix: suffixText,
      }),
    [allMappings, selectedLabels, findText, replaceText, prefixText, suffixText],
  )

  const hasRenameInput = Boolean(findText || replaceText || prefixText || suffixText)

  const previewEntries = useMemo(() => {
    const relevant = renamePlan.entries.filter((entry) => entry.status !== 'unchanged')
    const problems = relevant.filter((entry) => entry.status !== 'rename')
    const renames = relevant.filter((entry) => entry.status === 'rename')
    return [...problems, ...renames]
  }, [renamePlan.entries])

  const resetRenameForm = () => {
    setFindText('')
    setReplaceText('')
    setPrefixText('')
    setSuffixText('')
  }

  const handleTogglePanel = (panel: Exclude<SubPanel, null>) => {
    setSubPanel((prev) => (prev === panel ? null : panel))
  }

  const handleApplyRename = async () => {
    if (!renamePlan.canApply || busy) return
    const ok = await onBatchRename(renamePlan)
    if (ok) {
      resetRenameForm()
      setSubPanel(null)
    }
  }

  const handleApplyMove = async () => {
    if (!onBatchMoveToGroup || moveTargetInvalid || selectedCount === 0 || busy) return
    const ok = await onBatchMoveToGroup(effectiveMoveTarget)
    if (ok) {
      setNewGroupName('')
      setMoveTargetChoice(null)
      setSubPanel(null)
    }
  }

  const countText = !isFiltered
    ? t('batchSelected', { selected: selectedCount, total: totalCount })
    : selectedCount > selectedVisibleCount
      ? t('batchSelectedWithHidden', { selected: selectedCount, visible: selectedVisibleCount })
      : t('batchSelectedFiltered', { selected: selectedCount, visible: visibleLabels.length })

  const selectAllLabel = isFiltered
    ? (allVisibleSelected ? t('batchDeselectMatching') : t('batchSelectMatching'))
    : (allVisibleSelected ? t('batchDeselectAll') : t('batchSelectAll'))

  const showClearBtn =
    selectedCount > 0 && !(allVisibleSelected && selectedCount === visibleLabels.length)

  return (
    <div className={styles.wrapper} data-component="ExpressionBatchBar">
      <div className={styles.bar}>
        <div className={styles.info}>
          <CheckSquare size={14} aria-hidden />
          <span>{countText}</span>
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={styles.btn}
            onClick={onSelectAllVisible}
            disabled={visibleLabels.length === 0 || busy}
          >
            {selectAllLabel}
          </button>

          {showClearBtn && (
            <button
              type="button"
              className={styles.btn}
              onClick={onClearSelection}
              disabled={busy}
            >
              {t('batchClearSelection')}
            </button>
          )}

          <button
            type="button"
            className={clsx(styles.btn, activePanel === 'rename' && styles.btnActive)}
            onClick={() => handleTogglePanel('rename')}
            disabled={selectedCount === 0 || busy}
            aria-expanded={activePanel === 'rename'}
          >
            <Pencil size={13} aria-hidden />
            {t('batchRename')}
          </button>

          {onBatchMoveToGroup && (
            <button
              type="button"
              className={clsx(styles.btn, activePanel === 'move' && styles.btnActive)}
              onClick={() => handleTogglePanel('move')}
              disabled={selectedCount === 0 || busy}
              aria-expanded={activePanel === 'move'}
            >
              <FolderInput size={13} aria-hidden />
              {t('batchMoveToGroup')}
            </button>
          )}

          <button
            type="button"
            className={styles.deleteBtn}
            onClick={onBatchDelete}
            disabled={selectedCount === 0 || busy}
          >
            <Trash2 size={13} aria-hidden />
            {tc('actions.delete')}
          </button>

          <button
            type="button"
            className={styles.cancelBtn}
            onClick={onExitBatchMode}
            disabled={busy}
            title={t('exitBatchMode')}
            aria-label={t('exitBatchMode')}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {activePanel === 'rename' && (
        <div className={styles.subPanel}>
          <div className={styles.subPanelTitle}>{t('batchRenameTitle', { count: selectedCount })}</div>
          <div className={styles.renameGrid}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('batchRenameFind')}</span>
              <input
                type="text"
                className={styles.input}
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                placeholder={t('batchRenameFindPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleApplyRename() }}
                spellCheck={false}
                disabled={busy}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('batchRenameReplace')}</span>
              <input
                type="text"
                className={styles.input}
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder={t('batchRenameReplacePlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleApplyRename() }}
                spellCheck={false}
                disabled={busy}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('batchRenamePrefix')}</span>
              <input
                type="text"
                className={styles.input}
                value={prefixText}
                onChange={(e) => setPrefixText(e.target.value)}
                placeholder={t('batchRenamePrefixPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleApplyRename() }}
                spellCheck={false}
                disabled={busy}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('batchRenameSuffix')}</span>
              <input
                type="text"
                className={styles.input}
                value={suffixText}
                onChange={(e) => setSuffixText(e.target.value)}
                placeholder={t('batchRenameSuffixPlaceholder')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleApplyRename() }}
                spellCheck={false}
                disabled={busy}
              />
            </label>
          </div>

          {hasRenameInput && (
            <div className={styles.previewSection}>
              {previewEntries.length === 0 ? (
                <div className={styles.previewHint}>{t('batchRenameNoChanges')}</div>
              ) : (
                <>
                  <ul className={styles.previewList}>
                    {previewEntries.slice(0, MAX_PREVIEW_ITEMS).map((entry) => (
                      <li
                        key={entry.oldLabel}
                        className={clsx(
                          styles.previewItem,
                          entry.status !== 'rename' && styles.previewItemError,
                        )}
                      >
                        <span className={styles.previewOld}>{entry.oldLabel}</span>
                        <ArrowRight size={11} className={styles.previewArrow} aria-hidden />
                        <span className={styles.previewNew}>
                          {entry.status === 'empty'
                            ? t('batchRenameEmptyLabel')
                            : entry.newLabel}
                        </span>
                        {entry.status === 'conflict' && (
                          <span className={styles.previewTag}>{t('batchRenameConflictTag')}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {previewEntries.length > MAX_PREVIEW_ITEMS && (
                    <div className={styles.previewMore}>
                      {t('batchRenamePreviewMore', { count: previewEntries.length - MAX_PREVIEW_ITEMS })}
                    </div>
                  )}
                </>
              )}

              {(renamePlan.conflictCount > 0 || renamePlan.emptyCount > 0) && (
                <div className={styles.warningRow} role="alert">
                  <AlertTriangle size={13} aria-hidden />
                  <span>
                    {renamePlan.conflictCount > 0
                      ? t('batchRenameConflictError', { count: renamePlan.conflictCount })
                      : t('batchRenameEmptyError', { count: renamePlan.emptyCount })}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className={styles.subPanelActions}>
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                resetRenameForm()
                setSubPanel(null)
              }}
              disabled={busy}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => void handleApplyRename()}
              disabled={!renamePlan.canApply || busy}
            >
              {t('batchRenameApply', { count: renamePlan.renameCount })}
            </button>
          </div>
        </div>
      )}

      {activePanel === 'move' && onBatchMoveToGroup && (
        <div className={styles.subPanel}>
          <div className={styles.subPanelTitle}>{t('batchMoveTitle', { count: selectedCount })}</div>
          <div className={styles.moveRow}>
            <select
              className={styles.select}
              value={resolvedMoveChoice}
              onChange={(e) => setMoveTargetChoice(e.target.value)}
              aria-label={t('batchMoveDestination')}
              disabled={busy}
            >
              {otherGroups.map((name) => (
                <option key={name} value={groupOptionValue(name)}>
                  {name === '_default' ? t('defaultGroup') : name}
                </option>
              ))}
              <option value={NEW_GROUP_VALUE}>{t('batchMoveNewGroupOption')}</option>
            </select>

            {resolvedMoveChoice === NEW_GROUP_VALUE && (
              <input
                type="text"
                className={styles.input}
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={t('newGroupPlaceholder')}
                aria-label={t('batchMoveNewGroupLabel')}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleApplyMove() }}
                autoFocus
                disabled={busy}
              />
            )}
          </div>

          {resolvedMoveChoice === NEW_GROUP_VALUE && effectiveMoveTarget === activeGroup && (
            <div className={styles.warningRow} role="alert">
              <AlertTriangle size={13} aria-hidden />
              <span>{t('batchMoveSameGroupError')}</span>
            </div>
          )}

          {moveCollisionCount > 0 && (
            <div className={styles.warningRow} role="alert">
              <AlertTriangle size={13} aria-hidden />
              <span>
                {t('batchMoveOverwriteWarning', {
                  count: moveCollisionCount,
                  group: effectiveMoveTarget === '_default' ? t('defaultGroup') : effectiveMoveTarget,
                })}
              </span>
            </div>
          )}

          <div className={styles.subPanelActions}>
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                setNewGroupName('')
                setSubPanel(null)
              }}
              disabled={busy}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => void handleApplyMove()}
              disabled={moveTargetInvalid || selectedCount === 0 || busy}
            >
              {t('batchMoveApply', { count: selectedCount })}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
