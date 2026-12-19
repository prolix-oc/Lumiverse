import { useState, useMemo, useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { Pencil, Trash2, ChevronDown, ChevronRight, Users2, X } from 'lucide-react'
import { IconSettingsCog } from '@tabler/icons-react'
import type { CouncilMember, CouncilToolDefinition } from 'lumiverse-spindle-types'
import type { PackWithItems } from '@/types/api'
import { useStore } from '@/store'
import { packsApi } from '@/api/packs'
import { FormField, TextInput } from '@/components/shared/FormComponents'
import NumberStepper from '@/components/shared/NumberStepper'
import LazyImage from '@/components/shared/LazyImage'
import ToolSelector from './ToolSelector'
import CreateToolButton from './CreateToolButton'
import styles from '../CouncilManager.module.css'

type CouncilMemberWithHistory = CouncilMember & {
  toolHistoryRetention?: Record<string, number>
}

interface CouncilMemberItemProps {
  member: CouncilMember
  availableTools: CouncilToolDefinition[]
  onUpdate: (id: string, updates: Partial<CouncilMember>) => void
  onDelete: () => void
}

export default function CouncilMemberItem({
 member, availableTools, onUpdate, onDelete }: CouncilMemberItemProps) {
  const { t } = useTranslation('panels')
  const { t: tc } = useTranslation('common')
  const [expanded, setExpanded] = useState(false)
  const [showToolPicker, setShowToolPicker] = useState(false)
  const memberWithHistory = member as CouncilMemberWithHistory
  const packsWithItems = useStore((s) => s.packsWithItems)
  const setPackWithItems = useStore((s) => s.setPackWithItems)

  // Ensure pack data is loaded so we can resolve the avatar
  const packData = packsWithItems[member.packId] as PackWithItems | undefined
  useEffect(() => {
    if (packData) return
    packsApi.get(member.packId).then((data) => {
      setPackWithItems(member.packId, data)
    }).catch(() => {})
  }, [member.packId, packData, setPackWithItems])

  const lumiaItem = packData?.lumia_items?.find((i) => i.id === member.itemId)
  const avatarUrl = lumiaItem?.avatar_url

  // Build tool display name map
  const toolMap = useMemo(() => {
    const map = new Map<string, CouncilToolDefinition>()
    for (const t of availableTools) map.set(t.name, t)
    return map
  }, [availableTools])

  const availableAssignedTools = member.tools
    .map((name) => toolMap.get(name))
    .filter((tool) => tool !== undefined)

  const updateToolHistoryRetention = (toolName: string, retain: number) => {
    const current = memberWithHistory.toolHistoryRetention ?? {}
    const next = { ...current }
    if (retain <= 0) delete next[toolName]
    else next[toolName] = retain
    onUpdate(member.id, { toolHistoryRetention: next } as Partial<CouncilMember>)
  }

  return (
    <div className={styles.memberCard}>
      {/* Collapsed header row */}
      <div className={styles.memberHeader} role="button" tabIndex={0} onClick={() => setExpanded(!expanded)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(!expanded) } }}>
        <div className={styles.memberAvatar}>
          <LazyImage
            src={avatarUrl}
            alt=""
            spinnerSize={16}
            fallback={<Users2 size={18} />}
          />
        </div>
        <div className={styles.memberInfo}>
          <div className={styles.memberName}>{member.itemName}</div>
          <div className={styles.memberStats}>
            <span className={styles.statBadge} title={t('councilManager.member.toolsAssigned')}>
              <IconSettingsCog size={10} /> {member.tools.length}
            </span>
            <span className={styles.statBadge} title={t('councilManager.member.chance')}>
              {member.chance}%
            </span>
          </div>
        </div>
        <div className={styles.memberActions}>
          <button
            type="button"
            className={styles.actionBtnDanger}
            onClick={(e) => { e.stopPropagation(); onDelete() }}
            title={tc('actions.delete')}
          >
            <Trash2 size={13} />
          </button>
          <div className={styles.chevron}>
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </div>
        </div>
      </div>

      {/* Expanded inline editor */}
      {expanded && (
        <div className={styles.memberBody}>
          {/* Role */}
          <div className={styles.inlineField}>
            <span className={styles.inlineLabel}>{t('councilManager.member.role')}</span>
            <span className={styles.inlineValue}>
              {member.role ? (
                <TextInput
                  value={member.role}
                  onChange={(val) => onUpdate(member.id, { role: val })}
                  placeholder={t('councilManager.member.rolePlaceholder')}
                />
              ) : (
                <TextInput
                  value=""
                  onChange={(val) => onUpdate(member.id, { role: val })}
                  placeholder={t('councilManager.member.noRoleSet')}
                />
              )}
            </span>
          </div>

          {/* Chance */}
          <div className={styles.inlineField}>
            <span className={styles.inlineLabel}>{t('councilManager.member.chanceLabel')}</span>
            <div className={styles.chanceRow}>
              <NumberStepper
                value={member.chance}
                onChange={(val) => onUpdate(member.id, { chance: val })}
                min={0}
                max={100}
                step={5}
              />
              <span className={styles.chanceHint}>{t('councilManager.member.chanceHint')}</span>
            </div>
          </div>

          {/* Divider */}
          <div className={styles.memberDivider} />

          {/* Tools section */}
          <div className={styles.toolsSection}>
            <div className={styles.toolsSectionHeader}>
              <CreateToolButton packId={member.packId} />
              <span className={styles.inlineLabel}>
                <IconSettingsCog size={12} /> {t('councilManager.member.tools')}
              </span>
              <button
                type="button"
                className={styles.assignToolsBtn}
                onClick={() => setShowToolPicker(!showToolPicker)}
              >
                {showToolPicker ? t('councilManager.member.done') : t('councilManager.member.assignTools')}
              </button>
            </div>

            {/* Tool pills */}
            {member.tools.length > 0 ? (
              <>
                <div className={styles.toolPills}>
                  {member.tools.map((name) => {
                    const tool = toolMap.get(name)
                    const label = tool?.displayName ?? name.slice(name.lastIndexOf(':') + 1)
                    return (
                      <span
                        key={name}
                        className={tool?.category === 'extension' ? styles.toolPillExtension : styles.toolPill}
                        title={tool ? undefined : name}
                      >
                        {tool ? label : t('councilManager.member.toolUnavailable', { name: label })}
                        <button
                          type="button"
                          className={styles.toolPillRemove}
                          aria-label={t('councilManager.member.removeTool', { name: label })}
                          onClick={() => onUpdate(member.id, { tools: member.tools.filter((assigned) => assigned !== name) })}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    )
                  })}
                </div>
                {availableAssignedTools.length > 0 && (
                  <div className={styles.toolHistoryControls}>
                    {availableAssignedTools.map((tool) => (
                      <div key={tool.name} className={styles.toolHistoryRow}>
                        <div className={styles.toolHistoryInfo}>
                          <span className={styles.toolHistoryName}>{tool.displayName}</span>
                          <span className={styles.toolHistoryHint}>{t('councilManager.member.toolHistoryHint')}</span>
                        </div>
                        <NumberStepper
                          value={memberWithHistory.toolHistoryRetention?.[tool.name] ?? 0}
                          onChange={(val) => updateToolHistoryRetention(tool.name, val)}
                          min={0}
                          max={10}
                          step={1}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className={styles.noTools}>{t('councilManager.member.noTools')}</div>
            )}

            {/* Tool picker */}
            {showToolPicker && (
              <div className={styles.toolPickerInline}>
                <ToolSelector
                  tools={availableTools}
                  selected={member.tools}
                  onChange={(tools) => onUpdate(member.id, { tools })}
                />
              </div>
            )}
          </div>

          {/* Helper text */}
          <div className={styles.memberHelperText}>{t('councilManager.member.helperText')}</div>
        </div>
      )}
    </div>
  )
}
