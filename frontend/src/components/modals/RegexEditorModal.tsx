import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { CloseButton } from '@/components/shared/CloseButton'
import { Button } from '@/components/shared/FormComponents'
import { ExpandableTextarea } from '@/components/shared/ExpandedTextEditor'
import { Toggle } from '@/components/shared/Toggle'
import { ModalShell } from '@/components/shared/ModalShell'
import { useStore } from '@/store'
import { regexApi } from '@/api/regex'
import { toast } from '@/lib/toast'
import { useFolders } from '@/hooks/useFolders'
import FolderDropdown from '@/components/shared/FolderDropdown'
import type { RegexPlacement, RegexTarget, RegexScope, RegexMacroMode, RegexAction, RegexActionEffect, RegexPromptActivation } from '@/types/regex'
import RegexPromptActivationEditor from './RegexPromptActivationEditor'
import styles from './RegexEditorModal.module.css'
import clsx from 'clsx'

/** Insert text at cursor position in a textarea, returning the new value */
function insertAtCursor(el: HTMLTextAreaElement | null, token: string): string {
  if (!el) return token
  const start = el.selectionStart
  const end = el.selectionEnd
  const val = el.value
  const newVal = val.slice(0, start) + token + val.slice(end)
  requestAnimationFrame(() => {
    el.focus()
    el.selectionStart = el.selectionEnd = start + token.length
  })
  return newVal
}

const REPLACE_TOKEN_DEFS = [
  { id: 'fullMatch', label: '$&', value: '$&' },
  { id: 'group1', label: '$1', value: '$1' },
  { id: 'group2', label: '$2', value: '$2' },
  { id: 'group3', label: '$3', value: '$3' },
  { id: 'deleteMatch', label: '""', value: '' },
] as const

const REPLACE_HTML_DEFS = [
  { id: 'bold', label: '<b>$1</b>' },
  { id: 'italic', label: '<i>$1</i>' },
  { id: 'span', label: '<span class="">$1</span>' },
  { id: 'mark', label: '<mark>$1</mark>' },
  { id: 'del', label: '<del>$1</del>' },
  { id: 'details', label: '<details><summary>$1</summary>$2</details>' },
] as const

const FIND_PRESET_DEFS = [
  { id: 'oocBlock', find: '\\(OOC:.*?\\)', replace: '' },
  { id: 'betweenTags', find: '<(\\w+)>(.*?)</\\1>', replace: '$2' },
  { id: 'asteriskActions', find: '\\*([^*]+)\\*', replace: '<i>$1</i>' },
  { id: 'quotedSpeech', find: '"([^"]+)"', replace: '<span class="dialogue">"$1"</span>' },
  { id: 'stripHtml', find: '<[^>]+>', replace: '' },
] as const

const REGEX_FLAG_KEYS = ['g', 'i', 'm', 's', 'u', 'v', 'd', 'y'] as const
type RegexMoveSelection = 'replace' | 'move_top' | 'move_bottom'
type RegexRepeatPosition = 'end' | 'start' | 'end_nl' | 'start_nl'

function readRegexActions(metadata: Record<string, any> | undefined): string[] {
  return Array.isArray(metadata?.match_actions)
    ? metadata.match_actions.filter((action: unknown): action is string => typeof action === 'string')
    : []
}

function updateRegexMetadata(
  metadata: Record<string, any> | undefined,
  moveBehavior: RegexMoveSelection,
  repeatBack: boolean,
  repeatPosition: RegexRepeatPosition,
  repeatRawMatch: boolean,
): Record<string, any> {
  const next = { ...(metadata ?? {}) }
  const actions = readRegexActions(metadata).filter(
    (action) =>
      action !== 'move_top'
      && action !== 'move_bottom'
      && action !== 'repeat_back',
  )
  if (moveBehavior !== 'replace') actions.push(moveBehavior)
  if (repeatBack) actions.push('repeat_back')
  if (actions.length > 0) next.match_actions = actions
  else delete next.match_actions
  if (repeatBack) next.repeat_position = repeatPosition
  else delete next.repeat_position
  if (repeatBack && repeatRawMatch) next.repeat_raw_match = true
  else delete next.repeat_raw_match
  return next
}

function readRepeatPosition(
  metadata: Record<string, any> | undefined,
  replaceString: string,
): RegexRepeatPosition {
  const value = metadata?.repeat_position ?? replaceString.split(' ', 2)[1]
  return value === 'start' || value === 'end_nl' || value === 'start_nl'
    ? value
    : 'end'
}

export default function RegexEditorModal() {
  const { t: tr } = useTranslation('modals', { keyPrefix: 'regexEditor' })
  const { t: tc } = useTranslation('common')

  const modalProps = useStore((s) => s.modalProps)
  const closeModal = useStore((s) => s.closeModal)
  const regexScripts = useStore((s) => s.regexScripts)
  const updateRegexScript = useStore((s) => s.updateRegexScript)
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const activeChatId = useStore((s) => s.activeChatId)
  const activePersonaId = useStore((s) => s.activePersonaId)
  const activeProfileId = useStore((s) => s.activeProfileId)

  const findPresets = useMemo(
    () =>
      FIND_PRESET_DEFS.map((p) => ({
        ...p,
        label: tr(`findPresets.${p.id}.label`),
        desc: tr(`findPresets.${p.id}.desc`),
      })),
    [tr],
  )

  const replaceTokens = useMemo(
    () =>
      REPLACE_TOKEN_DEFS.map((t) => ({
        ...t,
        hint: tr(`replaceTokens.${t.id}.hint`),
      })),
    [tr],
  )

  const replaceHtmlPresets = useMemo(
    () =>
      REPLACE_HTML_DEFS.map((t) => ({
        ...t,
        hint: tr(`replaceHtml.${t.id}.hint`),
      })),
    [tr],
  )

  const scopeLabels = useMemo(
    (): Record<RegexScope, string> => ({
      global: tr('scopeGlobal'),
      character: tr('scopeCharacter'),
      chat: tr('scopeChat'),
    }),
    [tr],
  )

  const scriptId = modalProps?.scriptId as string
  const script = useMemo(() => regexScripts.find((s) => s.id === scriptId), [regexScripts, scriptId])

  const { folders, createFolder } = useFolders('regexScriptFolders', regexScripts)
  const replaceRef = useRef<HTMLTextAreaElement>(null)

  // Local state mirrors script for editing
  const [name, setName] = useState('')
  const [userScriptId, setUserScriptId] = useState('')
  const [findRegex, setFindRegex] = useState('')
  const [replaceString, setReplaceString] = useState('')
  const [actions, setActions] = useState<RegexAction[]>([])
  const [promptActivation, setPromptActivation] = useState<RegexPromptActivation | null>(null)
  const [flags, setFlags] = useState('gi')
  const [placement, setPlacement] = useState<RegexPlacement[]>(['ai_output'])
  const [target, setTarget] = useState<RegexTarget[]>(['response'])
  const [scope, setScope] = useState<RegexScope>('global')
  const [minDepth, setMinDepth] = useState<string>('')
  const [maxDepth, setMaxDepth] = useState<string>('')
  const [substituteMacros, setSubstituteMacros] = useState<RegexMacroMode>('none')
  const [moveBehavior, setMoveBehavior] = useState<RegexMoveSelection>('replace')
  const [repeatBack, setRepeatBack] = useState(false)
  const [repeatPosition, setRepeatPosition] = useState<RegexRepeatPosition>('end')
  const [repeatRawMatch, setRepeatRawMatch] = useState(false)
  const [trimStrings, setTrimStrings] = useState('')
  const [sortOrder, setSortOrder] = useState('')
  const [runOnEdit, setRunOnEdit] = useState(false)
  const [description, setDescription] = useState('')
  const [folder, setFolder] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)

  // Live test
  const [testInput, setTestInput] = useState('')
  const [testResult, setTestResult] = useState<{ result: string; matches: number; error?: string } | null>(null)
  const [resolvedActivationFind, setResolvedActivationFind] = useState<string | null>(null)

  useEffect(() => {
    if (script) {
      setName(script.name)
      setUserScriptId(script.script_id || '')
      setFindRegex(script.find_regex)
      setReplaceString(script.replace_string)
      setActions(script.actions || [])
      setPromptActivation(script.preset_id ? script.metadata?.prompt_activation ?? null : null)
      setFlags(script.flags)
      setPlacement([...script.placement])
      setTarget([...script.target])
      setScope(script.scope)
      setMinDepth(script.min_depth != null ? String(script.min_depth) : '')
      setMaxDepth(script.max_depth != null ? String(script.max_depth) : '')
      setSubstituteMacros(script.substitute_macros)
      const regexActions = readRegexActions(script.metadata)
      setMoveBehavior(
        regexActions.includes('move_top')
          ? 'move_top'
          : regexActions.includes('move_bottom')
            ? 'move_bottom'
            : 'replace',
      )
      setRepeatBack(regexActions.includes('repeat_back'))
      setRepeatPosition(readRepeatPosition(script.metadata, script.replace_string))
      setRepeatRawMatch(script.metadata?.repeat_raw_match === true)
      setTrimStrings(script.trim_strings.join(', '))
      setSortOrder(script.sort_order != null ? String(script.sort_order) : '')
      setRunOnEdit(script.run_on_edit)
      setDescription(script.description)
      setFolder(script.folder || '')
    }
  }, [script])

  // Live test effect
  useEffect(() => {
    let current = true
    setTestResult(null)
    const testPattern = promptActivation && script?.preset_id && findRegex.includes('{{') ? resolvedActivationFind : findRegex
    if (!testInput || !testPattern) {
      setTestResult(null)
      return
    }
    const timer = setTimeout(async () => {
      try {
        const matchActions = [
          ...(moveBehavior === 'replace' ? [] : [moveBehavior]),
          ...(repeatBack ? ['repeat_back'] : []),
        ]
        const res = await regexApi.testRegex({
          find_regex: testPattern,
          replace_string: replaceString,
          flags,
          content: testInput,
          match_actions: matchActions,
        })
        if (current) setTestResult(res)
      } catch {
        if (current) setTestResult(null)
      }
    }, 300)
    return () => { current = false; clearTimeout(timer) }
  }, [testInput, findRegex, replaceString, flags, moveBehavior, repeatBack, promptActivation, script?.preset_id, resolvedActivationFind])

  const handleSave = useCallback(async () => {
    if (!scriptId) return
    try {
      let scopeId: string | null = null
      if (scope === 'character') {
        scopeId = script?.scope === 'character' && script.scope_id ? script.scope_id : activeCharacterId
        if (!scopeId) {
          toast.error(tr('saveErrorCharacterScope'))
          return
        }
      } else if (scope === 'chat') {
        scopeId = script?.scope === 'chat' && script.scope_id ? script.scope_id : activeChatId
        if (!scopeId) {
          toast.error(tr('saveErrorChatScope'))
          return
        }
      }

      await updateRegexScript(scriptId, {
        name: name.trim(),
        script_id: userScriptId,
        find_regex: findRegex,
        replace_string: replaceString,
        actions,
        flags,
        placement,
        target,
        scope,
        scope_id: scopeId,
        min_depth: minDepth ? parseInt(minDepth) : null,
        max_depth: maxDepth ? parseInt(maxDepth) : null,
        substitute_macros: substituteMacros,
        metadata: { ...updateRegexMetadata(
          script.metadata,
          moveBehavior,
          repeatBack,
          repeatPosition,
          repeatRawMatch,
        ), prompt_activation: promptActivation },
        trim_strings: trimStrings ? trimStrings.split(',').map((s) => s.trim()).filter(Boolean) : [],
        sort_order: sortOrder === '' ? 0 : (parseInt(sortOrder, 10) || 0),
        run_on_edit: runOnEdit,
        description,
        folder,
      })
      closeModal()
    } catch (err: any) {
      toast.error(err.body?.error || err.message)
    }
  }, [scriptId, script, activeCharacterId, activeChatId, name, userScriptId, findRegex, replaceString, actions, promptActivation, flags, placement, target, scope, minDepth, maxDepth, substituteMacros, moveBehavior, repeatBack, repeatPosition, repeatRawMatch, trimStrings, sortOrder, runOnEdit, description, folder, updateRegexScript, closeModal, tr])

  if (!script) return null

  const toggleFlag = (f: string) => {
    setFlags((prev) => prev.includes(f) ? prev.replace(f, '') : prev + f)
  }

  const togglePlacement = (p: RegexPlacement) => {
    setPlacement((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p])
  }

  const applyPreset = (find: string, replace: string) => {
    setFindRegex(find)
    setReplaceString(replace)
  }

  const addAction = () => {
    let index = actions.length + 1
    let id = `choice_${index}`
    const existing = new Set(actions.map((action) => action.id))
    while (existing.has(id)) id = `choice_${++index}`
    setActions((current) => [...current, {
      id,
      type: 'send',
      multi_select: false,
      cost: '1',
      limit: '3',
      title: '',
      subtitle: '',
      content: '',
    }])
    setTarget((current) => current.includes('display') ? current : [...current, 'display'])
    setActionsOpen(true)
  }

  const updateAction = (index: number, updates: Partial<RegexAction>) => {
    setActions((current) => current.map((action, i) => i === index ? { ...action, ...updates } : action))
  }

  const addStateEffect = (actionIndex: number) => {
    setActions((current) => current.map((action, index) => index === actionIndex
      ? { ...action, effects: [...(action.effects ?? []), { type: 'set_state', key: '', value: '' }] }
      : action))
  }

  const addDraftEffect = (actionIndex: number) => {
    setActions((current) => current.map((action, index) => index === actionIndex
      ? { ...action, effects: [...(action.effects ?? []), { type: 'draft', content: '', mode: 'replace' }] }
      : action))
  }

  const addForkEffect = (actionIndex: number) => {
    setActions((current) => current.map((action, index) => index === actionIndex
      ? { ...action, effects: [...(action.effects ?? []), { type: 'fork' }] }
      : action))
  }

  const updateActionEffect = (
    actionIndex: number,
    effectIndex: number,
    updates: Partial<{ key: string; value: string; content: string; mode: 'replace' | 'append' }>,
  ) => {
    setActions((current) => current.map((action, index) => index === actionIndex
      ? {
          ...action,
          effects: (action.effects ?? []).map((effect, i) => i === effectIndex
            ? { ...effect, ...updates } as RegexActionEffect
            : effect),
        }
      : action))
  }

  const removeActionEffect = (actionIndex: number, effectIndex: number) => {
    setActions((current) => current.map((action, index) => index === actionIndex
      ? { ...action, effects: (action.effects ?? []).filter((_, i) => i !== effectIndex) }
      : action))
  }

  return (
    <ModalShell
      isOpen={true}
      onClose={closeModal}
      maxWidth="min(720px, calc(var(--app-scaled-viewport-width, calc(100vw / var(--lumiverse-ui-scale, 1))) - 40px))"
      maxHeight="calc(88vh / var(--lumiverse-ui-scale, 1))"
      zIndex={10001}
      className={styles.modal}
    >
        <div className={styles.header}>
          <h2 className={styles.title}>{tr('editTitle')}</h2>
          <CloseButton onClick={closeModal} size="sm" />
        </div>

        <div className={styles.body}>
          {/* Identity row: Name + Folder side by side */}
          <div className={styles.identityRow}>
            <div className={clsx(styles.field, styles.fieldGrow)}>
              <label className={styles.fieldLabel}>{tr('name')}</label>
              <input className={styles.fieldInput} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('namePlaceholder')} />
            </div>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>
                {tr('scriptId')}
                <span className={styles.fieldHint}>{tr('scriptIdHint')}</span>
              </label>
              <input
                className={clsx(styles.fieldInput, styles.monoText)}
                value={userScriptId}
                onChange={(e) => setUserScriptId(
                  e.target.value.toLowerCase().replace(/[\s\-]+/g, '_').replace(/[^a-z0-9_]/g, '')
                )}
                placeholder={tr('findPlaceholder')}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>{tr('folder')}</label>
              <FolderDropdown
                folders={folders}
                selectedFolder={folder}
                onSelect={setFolder}
                onCreateFolder={createFolder}
              />
            </div>
          </div>

          {/* Common Patterns (collapsible) */}
          <div className={styles.section}>
            <button type="button" className={styles.sectionToggle} onClick={() => setPresetsOpen(!presetsOpen)}>
              {presetsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>{tr('presets')}</span>
            </button>
            {presetsOpen && (
              <div className={styles.presetGrid}>
                {findPresets.map((p) => (
                  <button
                    key={p.id}
                    className={styles.presetCard}
                    onClick={() => applyPreset(p.find, p.replace)}
                  >
                    <span className={styles.presetName}>{p.label}</span>
                    <span className={styles.presetDesc}>{p.desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Find pattern + inline flags */}
          <div className={styles.section}>
            <div className={styles.sectionLabel}>{tr('findReplace')}</div>
            <div className={styles.field}>
              <div className={styles.findHeader}>
                <label className={styles.fieldLabel}>
                  {tr('pattern')}
                  <span className={styles.fieldHint}>{tr('findHint')}</span>
                </label>
                <div className={styles.flagPills}>
                  {REGEX_FLAG_KEYS.map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={clsx(styles.flagPill, flags.includes(f) && styles.flagPillActive)}
                      onClick={() => toggleFlag(f)}
                      title={tr(`flags.${f}`)}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <ExpandableTextarea
                className={styles.monoInput}
                value={findRegex}
                onChange={setFindRegex}
                title={tr('pattern')}
                placeholder={tr('regexPlaceholder')}
                rows={2}
                spellCheck={false}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>
                {tr('replaceWith')}
                <span className={styles.fieldHint}>{tr('replaceHint')}</span>
              </label>
              <div className={styles.tokenBar}>
                {replaceTokens.map((t) => (
                  <button
                    key={t.label}
                    className={styles.tokenChip}
                    title={t.hint}
                    onClick={() => setReplaceString(insertAtCursor(replaceRef.current, t.value))}
                  >
                    {t.label}
                  </button>
                ))}
                <span className={styles.tokenDivider} />
                {replaceHtmlPresets.slice(0, 4).map((t) => (
                  <button
                    key={t.id}
                    className={clsx(styles.tokenChip, styles.tokenChipHtml)}
                    title={t.hint}
                    onClick={() => setReplaceString(insertAtCursor(replaceRef.current, t.label))}
                  >
                    {t.label.replace(/\$\d/g, '...').replace(/<(\w+).*?>.*<\/\1>/, '<$1>')}
                  </button>
                ))}
              </div>
              <ExpandableTextarea
                ref={replaceRef}
                className={styles.monoInput}
                value={replaceString}
                onChange={setReplaceString}
                title={tr('replaceWith')}
                placeholder={tr('replacePlaceholder')}
                rows={2}
                spellCheck={false}
              />
            </div>
          </div>

          <RegexPromptActivationEditor
            presetId={script.preset_id ?? null}
            value={promptActivation}
            onChange={setPromptActivation}
            findRegex={findRegex}
            flags={flags}
            testInput={testInput}
            chatId={activeChatId ?? undefined}
            characterId={activeCharacterId ?? undefined}
            personaId={activePersonaId ?? undefined}
            connectionId={activeProfileId ?? undefined}
            onInsertFindInput={(token) => setFindRegex((pattern) => pattern + token)}
            onResolvedFindPattern={setResolvedActivationFind}
            onExample={(source) => {
              setFindRegex(source === 'user_input' ? '\\b(fight|combat)\\b' : '<prompt-state>(?<mode>[^<]+)</prompt-state>')
              setFlags('gi')
              setReplaceString('$&')
              setPromptActivation({ source, lifetime: 'latest', mappings: [{
                capture: source === 'user_input' ? '0' : 'mode', value: source === 'user_input' ? ['combat', 'fight'] : 'combat',
                block_ids: promptActivation?.mappings[0]?.block_ids ?? [], enabled: true,
              }] })
              setTestInput(source === 'user_input' ? 'Prepare for combat.' : 'The battle begins.\n<prompt-state>combat</prompt-state>')
            }}
          />

          {/* Associative actions */}
          <div className={styles.section}>
            <div className={styles.actionSectionHeader}>
              <button type="button" className={styles.sectionToggle} onClick={() => setActionsOpen(!actionsOpen)}>
                {actionsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>{tr('actions')}</span>
                {actions.length > 0 && <span className={styles.actionCount}>{actions.length}</span>}
              </button>
              <button type="button" className={styles.addActionButton} onClick={addAction}>
                <Plus size={13} /> {tr('addAction')}
              </button>
            </div>
            {actionsOpen && (
              <div className={styles.actionList}>
                <div className={styles.actionHint}>{tr('actionsHint')}</div>
                {actions.map((action, index) => (
                  <div className={styles.actionCard} key={index}>
                    <div className={styles.actionCardHeader}>
                      <div className={styles.field}>
                        <label className={styles.fieldLabel}>{tr('actionId')}</label>
                        <input
                          className={clsx(styles.fieldInput, styles.monoText)}
                          value={action.id}
                          onChange={(event) => updateAction(index, {
                            id: event.target.value.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 64),
                          })}
                          placeholder="choice_1"
                        />
                      </div>
                      <div className={styles.actionType}>
                        <button
                          type="button"
                          className={clsx(styles.segmentedBtn, action.type === 'send' && styles.segmentedBtnActive)}
                          onClick={() => updateAction(index, { type: 'send', claim_group: undefined })}
                        >
                          {tr('actionSend')}
                        </button>
                        <button
                          type="button"
                          className={clsx(styles.segmentedBtn, action.type === 'append' && styles.segmentedBtnActive)}
                          onClick={() => updateAction(index, { type: 'append', claim_group: undefined })}
                        >
                          {tr('actionAppend')}
                        </button>
                        <button
                          type="button"
                          className={clsx(styles.segmentedBtn, action.type === 'effects' && styles.segmentedBtnActive)}
                          onClick={() => updateAction(index, { type: 'effects', multi_select: false })}
                        >
                          {tr('actionEffects')}
                        </button>
                      </div>
                      <button
                        type="button"
                        className={styles.removeActionButton}
                        onClick={() => setActions((current) => current.filter((_, i) => i !== index))}
                        title={tr('removeAction')}
                        aria-label={tr('removeAction')}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {action.type === 'effects' ? (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>{tr('actionClaimGroup')}</span>
                        <input
                          className={clsx(styles.fieldInput, styles.monoText)}
                          value={action.claim_group ?? ''}
                          onChange={(event) => updateAction(index, {
                            claim_group: event.target.value.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 64) || undefined,
                          })}
                          placeholder="slot-1"
                        />
                        <span className={styles.fieldHint}>{tr('actionClaimGroupHint')}</span>
                      </label>
                    ) : (
                      <Toggle.Checkbox
                        checked={action.multi_select}
                        onChange={(checked) => updateAction(index, { multi_select: checked })}
                        label={tr('actionMultiSelect')}
                        hint={tr('actionMultiSelectHint')}
                      />
                    )}
                    {action.multi_select && (
                      <div className={styles.actionTitleRow}>
                        <div className={styles.field}>
                          <label className={styles.fieldLabel}>{tr('actionCost')}</label>
                          <input
                            className={styles.fieldInput}
                            value={action.cost}
                            onChange={(event) => updateAction(index, { cost: event.target.value })}
                            placeholder={tr('actionCostPlaceholder')}
                          />
                        </div>
                        <div className={styles.field}>
                          <label className={styles.fieldLabel}>{tr('actionLimit')}</label>
                          <input
                            className={styles.fieldInput}
                            value={action.limit}
                            onChange={(event) => updateAction(index, { limit: event.target.value })}
                            placeholder={tr('actionLimitPlaceholder')}
                          />
                        </div>
                      </div>
                    )}
                    <div className={styles.actionTitleRow}>
                      <div className={styles.field}>
                        <label className={styles.fieldLabel}>{tr('actionTitle')}</label>
                        <input className={styles.fieldInput} value={action.title} onChange={(event) => updateAction(index, { title: event.target.value })} placeholder={tr('actionTitlePlaceholder')} />
                      </div>
                      <div className={styles.field}>
                        <label className={styles.fieldLabel}>{tr('actionSubtitle')}</label>
                        <input className={styles.fieldInput} value={action.subtitle} onChange={(event) => updateAction(index, { subtitle: event.target.value })} placeholder={tr('actionSubtitlePlaceholder')} />
                      </div>
                    </div>
                    {action.type !== 'effects' && <div className={styles.field}>
                      <label className={styles.fieldLabel}>
                        {tr('actionContent')}
                        <span className={styles.fieldHint}>{tr(
                          action.multi_select
                            ? (action.type === 'send' ? 'actionContentMultiSendHint' : 'actionContentMultiAppendHint')
                            : (action.type === 'send' ? 'actionContentSendHint' : 'actionContentAppendHint'),
                        )}</span>
                      </label>
                      <ExpandableTextarea
                        className={styles.monoInput}
                        value={action.content}
                        onChange={(value) => updateAction(index, { content: value })}
                        title={tr('actionContent')}
                        placeholder={tr('actionContentPlaceholder')}
                        rows={2}
                      />
                    </div>}
                    {(action.effects ?? []).map((effect, effectIndex) => (
                      <div className={styles.actionTitleRow} key={`${effect.type}-${effectIndex}`}>
                        {effect.type === 'set_state' && <>
                          <div className={styles.field}>
                          <label className={styles.fieldLabel}>{tr('actionStateKey')}</label>
                          <input
                            className={clsx(styles.fieldInput, styles.monoText)}
                            value={effect.key}
                            onChange={(event) => updateActionEffect(index, effectIndex, {
                              key: event.target.value.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 128),
                            })}
                            placeholder={tr('actionStateKeyPlaceholder')}
                          />
                          </div>
                          <div className={styles.field}>
                          <label className={styles.fieldLabel}>{tr('actionStateValue')}</label>
                          <input
                            className={clsx(styles.fieldInput, styles.monoText)}
                            value={effect.value}
                            onChange={(event) => updateActionEffect(index, effectIndex, { value: event.target.value })}
                            placeholder={tr('actionStateValuePlaceholder')}
                          />
                          </div>
                        </>}
                        {effect.type === 'draft' && <>
                          <div className={styles.field}>
                            <label className={styles.fieldLabel}>{tr('actionDraftContent')}</label>
                            <input
                              className={clsx(styles.fieldInput, styles.monoText)}
                              value={effect.content}
                              onChange={(event) => updateActionEffect(index, effectIndex, { content: event.target.value })}
                              placeholder={tr('actionDraftContentPlaceholder')}
                            />
                          </div>
                          <div className={styles.actionType}>
                            <button
                              type="button"
                              className={clsx(styles.segmentedBtn, effect.mode === 'replace' && styles.segmentedBtnActive)}
                              onClick={() => updateActionEffect(index, effectIndex, { mode: 'replace' })}
                            >
                              {tr('actionDraftReplace')}
                            </button>
                            <button
                              type="button"
                              className={clsx(styles.segmentedBtn, effect.mode === 'append' && styles.segmentedBtnActive)}
                              onClick={() => updateActionEffect(index, effectIndex, { mode: 'append' })}
                            >
                              {tr('actionDraftAppend')}
                            </button>
                          </div>
                        </>}
                        {effect.type === 'fork' && (
                          <div className={styles.field}>
                            <label className={styles.fieldLabel}>{tr('actionFork')}</label>
                            <span className={styles.fieldHint}>{tr('actionForkHint')}</span>
                          </div>
                        )}
                        <button
                          type="button"
                          className={styles.removeActionButton}
                          onClick={() => removeActionEffect(index, effectIndex)}
                          title={tr('removeEffect')}
                          aria-label={tr('removeEffect')}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                    <div className={styles.actionEffectButtons}>
                      <button type="button" className={styles.addActionButton} onClick={() => addStateEffect(index)}>
                        <Plus size={13} /> {tr('addStateEffect')}
                      </button>
                      {action.type === 'effects' && <button
                        type="button"
                        className={styles.addActionButton}
                        disabled={(action.effects ?? []).some((effect) => effect.type === 'draft')}
                        onClick={() => addDraftEffect(index)}
                      >
                        <Plus size={13} /> {tr('addDraftEffect')}
                      </button>}
                      {action.type === 'effects' && <button
                        type="button"
                        className={styles.addActionButton}
                        disabled={(action.effects ?? []).some((effect) => effect.type === 'fork')}
                        onClick={() => addForkEffect(index)}
                      >
                        <Plus size={13} /> {tr('addForkEffect')}
                      </button>}
                    </div>
                  </div>
                ))}
                {actions.length === 0 && <div className={styles.actionEmpty}>{tr('actionsEmpty')}</div>}
              </div>
            )}
          </div>

          {/* Targeting — compact 2-col grid */}
          <div className={styles.section}>
            <div className={styles.sectionLabel}>{tr('targeting')}</div>
            <div className={styles.targetCols}>
              <div className={styles.targetCol}>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>{tr('pipeline')}</label>
                  <div className={styles.placementGrid}>
                    {([
                      { key: 'prompt' as const, label: tr('targetPrompt') },
                      { key: 'response' as const, label: tr('targetResponse') },
                      { key: 'display' as const, label: tr('targetDisplay') },
                    ]).map(({ key, label }) => (
                      <button
                        key={key}
                        type="button"
                        className={clsx(styles.placementChip, target.includes(key) && styles.placementChipActive)}
                        onClick={() => setTarget((prev) => prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key])}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>{tr('scope')}</label>
                  <div className={styles.segmented}>
                    {(['global', 'character', 'chat'] as RegexScope[]).map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={clsx(styles.segmentedBtn, scope === s && styles.segmentedBtnActive)}
                        onClick={() => setScope(s)}
                      >
                        {scopeLabels[s]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>{tr('matchBehavior')}</label>
                  <div className={styles.segmented}>
                    {([
                      { value: 'replace' as const, label: tr('behaviorReplace') },
                      { value: 'move_top' as const, label: tr('behaviorMoveTop') },
                      { value: 'move_bottom' as const, label: tr('behaviorMoveBottom') },
                    ]).map(({ value, label }) => (
                      <button
                        key={value}
                        type="button"
                        className={clsx(styles.segmentedBtn, moveBehavior === value && styles.segmentedBtnActive)}
                        onClick={() => setMoveBehavior(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className={styles.targetCol}>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>{tr('appliesTo')}</label>
                  <div className={styles.placementGrid}>
                    {([
                      { p: 'user_input' as const, label: tr('placementUser') },
                      { p: 'ai_output' as const, label: tr('placementAi') },
                      { p: 'world_info' as const, label: tr('placementWi') },
                      { p: 'reasoning' as const, label: tr('placementReasoning') },
                      { p: 'memory' as const, label: tr('placementMemory') },
                    ]).map(({ p, label }) => (
                      <button
                        key={p}
                        type="button"
                        className={clsx(styles.placementChip, placement.includes(p) && styles.placementChipActive)}
                        onClick={() => togglePlacement(p)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>
                    {tr('depthRange')}
                    <span className={styles.fieldHint}>{tr('depthHint')}</span>
                  </label>
                  <div className={styles.depthRow}>
                    <input className={styles.depthInput} type="number" min="0" value={minDepth} onChange={(e) => setMinDepth(e.target.value)} placeholder={tr('depthAny')} />
                    <span className={styles.depthSep}>&ndash;</span>
                    <input className={styles.depthInput} type="number" min="0" value={maxDepth} onChange={(e) => setMaxDepth(e.target.value)} placeholder={tr('depthAny')} />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Advanced (collapsible) */}
          <div className={styles.section}>
            <button type="button" className={styles.sectionToggle} onClick={() => setAdvancedOpen(!advancedOpen)}>
              {advancedOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>{tr('advanced')}</span>
            </button>
            {advancedOpen && (
              <div className={styles.advancedContent}>
                <div className={styles.advancedRow}>
                  <div className={styles.field}>
                    <label className={styles.fieldLabel}>{tr('macroSubstitution')}</label>
                    <div className={styles.segmented}>
                      {([
                        { m: 'none' as const, label: tr('macroNone') },
                        { m: 'find' as const, label: tr('macroFind') },
                        { m: 'raw' as const, label: tr('macroRaw') },
                        { m: 'escaped' as const, label: tr('macroEscaped') },
                        { m: 'after' as const, label: tr('macroAfter') },
                      ]).map(({ m, label }) => (
                        <button
                          key={m}
                          type="button"
                          className={clsx(styles.segmentedBtn, substituteMacros === m && styles.segmentedBtnActive)}
                          onClick={() => setSubstituteMacros(m)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Toggle.Checkbox
                    checked={runOnEdit}
                    onChange={setRunOnEdit}
                    label={tr('runOnEdit')}
                    className={styles.inlineToggle}
                  />
                </div>
                <div className={styles.advancedRow}>
                  <div className={styles.field}>
                    <label className={styles.fieldLabel}>{tr('behaviorRepeatPrevious')}</label>
                    <div className={styles.segmented}>
                      {([
                        { value: 'none' as const, label: tr('repeatNone') },
                        { value: 'start' as const, label: tr('repeatStart') },
                        { value: 'end' as const, label: tr('repeatEnd') },
                        { value: 'start_nl' as const, label: tr('repeatStartNewline') },
                        { value: 'end_nl' as const, label: tr('repeatEndNewline') },
                      ]).map(({ value, label }) => {
                        const active = value === 'none'
                          ? !repeatBack
                          : repeatBack && repeatPosition === value
                        return (
                          <button
                            key={value}
                            type="button"
                            className={clsx(styles.segmentedBtn, active && styles.segmentedBtnActive)}
                            onClick={() => {
                              if (value === 'none') {
                                setRepeatBack(false)
                              } else {
                                setRepeatBack(true)
                                setRepeatPosition(value)
                              }
                            }}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <Toggle.Checkbox
                    checked={repeatRawMatch}
                    onChange={setRepeatRawMatch}
                    label={tr('repeatRawMatch')}
                    disabled={!repeatBack}
                    className={styles.inlineToggle}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>
                    {tr('trimStrings')}
                    <span className={styles.fieldHint}>{tr('trimHint')}</span>
                  </label>
                  <input className={styles.fieldInput} value={trimStrings} onChange={(e) => setTrimStrings(e.target.value)} placeholder={tr('trimPlaceholder')} />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>
                    {tr('sortOrder')}
                    <span className={styles.fieldHint}>{tr('sortOrderHint')}</span>
                  </label>
                  <input className={styles.fieldInput} type="number" step="1" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="0" />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>{tr('notes')}</label>
                  <textarea className={styles.descTextarea} value={description} onChange={(e) => setDescription(e.target.value)} rows={2} placeholder={tr('descPlaceholder')} />
                </div>
              </div>
            )}
          </div>

          {/* Live Test */}
          <div className={styles.section}>
            <div className={styles.sectionLabel}>{tr('liveTest')}</div>
            <div className={styles.testSection}>
              <textarea
                className={styles.testInput}
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                placeholder={tr('testPlaceholder')}
                rows={2}
              />
              {testResult && (
                <div className={styles.testResultArea}>
                  <div className={styles.testMeta}>
                    <span className={styles.matchBadge}>
                      {tr('matchCount', { count: testResult.matches })}
                    </span>
                    {testResult.error && <span className={styles.testError}>{testResult.error}</span>}
                  </div>
                  <div className={styles.testOutput}>{testResult.result}</div>
                </div>
              )}
              {testInput && !findRegex && (
                <div className={styles.testHint}>{tr('enterPatternHint')}</div>
              )}
            </div>
          </div>
        </div>

        <div className={styles.footer}>
          <Button variant="ghost" onClick={closeModal}>{tc('actions.cancel')}</Button>
          <Button variant="primary" onClick={handleSave}>{tc('actions.save')}</Button>
        </div>
    </ModalShell>
  )
}
