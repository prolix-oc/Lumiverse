import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Plus, Trash2, X } from 'lucide-react'
import ConfirmationModal from '@/components/shared/ConfirmationModal'
import { copyTextToClipboard } from '@/lib/clipboard'
import CollapsibleTagList from './CollapsibleTagList'
import styles from './VoiceSettings.module.css'

export type TtsTagSettingKind = 'spokenTags' | 'ignoredTags'

export interface TtsTagDraftResult {
  added: string[]
  invalid: string[]
  duplicate: string[]
}

/** How long the Copy all button shows its "Copied" confirmation. */
export const COPY_FEEDBACK_MS = 2000

/**
 * Split a pasted tag list. Periods separate names only when every part is a
 * valid tag name, so a trailing period or dotted list works while a URL or
 * malformed marker stays one invalid entry.
 */
export function splitTtsTagDraft(draft: string, normalize: (entry: string) => string | null): string[] {
  return draft.split(/[\s,;]+/).flatMap((part) => {
    const names = part.split('.').filter(Boolean)
    return names.length < 2 || names.every(normalize) ? names : [part]
  })
}

/**
 * Shared editor for the spoken- and ignored-tag lists in Voice settings:
 * entry parsing, copy/clear actions, chips, and the collapsible chip list.
 */
export default function TtsTagListSetting<T extends TtsTagDraftResult>({
  kind,
  tags,
  onChange,
  parseDraft,
  describeRejections,
  formatTag,
}: {
  kind: TtsTagSettingKind
  tags: readonly string[]
  onChange: (tags: string[]) => void
  parseDraft: (draft: string, tags: readonly string[]) => T
  describeRejections: (rejected: Omit<T, 'added'>) => string[]
  formatTag: (tag: string) => string
}) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState('')
  const [rejected, setRejected] = useState<Omit<T, 'added'> | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [confirmingClear, setConfirmingClear] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const clearButtonRef = useRef<HTMLButtonElement>(null)
  const hintId = useId()
  const errorId = useId()

  const labelKey = (suffix: string) => `voice.${kind}${suffix}`

  useEffect(() => {
    if (copyState !== 'copied') return
    const timer = setTimeout(() => setCopyState('idle'), COPY_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copyState])

  // Plain names, comma-separated, so the copy pastes straight back into the box.
  const copyAll = async () => {
    try {
      await copyTextToClipboard(tags.join(', '))
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  const clearAll = () => {
    setConfirmingClear(false)
    setCopyState('idle')
    onChange([])
    inputRef.current?.focus()
  }

  const add = () => {
    if (!draft.trim()) return
    const result = parseDraft(draft, tags)
    const { added, ...skipped } = result
    if (added.length) onChange([...tags, ...added])
    const nextRejected = skipped as Omit<T, 'added'>
    setRejected(describeRejections(nextRejected).length > 0 ? nextRejected : null)
    // Keep only what needs fixing, so a partly valid paste isn't re-added.
    setDraft(result.invalid.join(' '))
  }

  const remove = (name: string) => {
    onChange(tags.filter((tag) => tag !== name))
    // The removed chip took focus with it; keep keyboard users in the control.
    inputRef.current?.focus()
  }

  const errorLines = rejected ? describeRejections(rejected) : []

  return (
    <div className={styles.rowVertical}>
      <div>
        <span className={styles.label}>{t(labelKey(''))}</span>
        <div className={styles.hint} id={hintId}>{t(labelKey('Hint'))}</div>
      </div>

      <div className={styles.tagInputRow}>
        <input
          ref={inputRef}
          type="text"
          className={styles.textInput}
          value={draft}
          placeholder={t(labelKey('Placeholder'))}
          aria-label={t(labelKey('InputAria'))}
          aria-describedby={rejected ? `${hintId} ${errorId}` : hintId}
          aria-invalid={rejected?.invalid.length ? true : undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value)
            if (rejected) setRejected(null)
          }}
          onPaste={(event) => {
            // Single-line inputs flatten pasted line breaks inconsistently
            // across browsers. Turn each break into a visible comma instead.
            const text = event.clipboardData.getData('text')
            if (!/[\r\n]/.test(text)) return
            event.preventDefault()
            const input = event.currentTarget
            const start = input.selectionStart ?? draft.length
            const end = input.selectionEnd ?? start
            const pasted = text.trim().replace(/\s*[\r\n]+\s*/g, ', ')
            setDraft(draft.slice(0, start) + pasted + draft.slice(end))
            if (rejected) setRejected(null)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            add()
          }}
        />
        <button
          type="button"
          className={styles.actionBtn}
          onClick={add}
          disabled={!draft.trim()}
        >
          <Plus size={12} aria-hidden="true" />
          {t(labelKey('Add'))}
        </button>
      </div>

      <div id={errorId} className={rejected ? styles.fieldError : styles.srOnly} role="alert">
        {errorLines.map((line) => <div key={line}>{line}</div>)}
      </div>

      {tags.length === 0 ? (
        <div className={styles.hint}>{t(labelKey('Empty'))}</div>
      ) : (<>
        <div className={styles.tagListActions}>
          <button type="button" className={styles.actionBtn} onClick={() => { void copyAll() }}>
            {copyState === 'copied' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            {copyState === 'copied' ? t(labelKey('Copied')) : t(labelKey('CopyAll'))}
          </button>
          <button
            ref={clearButtonRef}
            type="button"
            className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
            onClick={() => setConfirmingClear(true)}
          >
            <Trash2 size={12} aria-hidden="true" />
            {t(labelKey('ClearAll'))}
          </button>
          <span className={styles.srOnly} role="status">
            {copyState === 'copied' ? t(labelKey('Copied')) : ''}
          </span>
        </div>
        {copyState === 'failed' && (
          <div className={styles.fieldError} role="alert">{t(labelKey('CopyFailed'))}</div>
        )}
        <CollapsibleTagList count={tags.length}>
          <ul className={styles.tagChips} aria-label={t(labelKey(''))}>
            {tags.map((tag) => (
              <li key={tag} className={styles.tagChip}>
                <code>{formatTag(tag)}</code>
                <button
                  type="button"
                  className={styles.tagChipRemove}
                  aria-label={t(labelKey('Remove'), { tag })}
                  title={t(labelKey('Remove'), { tag })}
                  onClick={() => remove(tag)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </CollapsibleTagList>
      </>)}

      {confirmingClear && (
        <ConfirmationModal
          isOpen
          variant="danger"
          focusCancel
          title={t(labelKey('ClearTitle'))}
          message={t(labelKey('ClearMessage'), { count: tags.length })}
          confirmText={t(labelKey('ClearAll'))}
          onConfirm={clearAll}
          onCancel={() => {
            setConfirmingClear(false)
            clearButtonRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
