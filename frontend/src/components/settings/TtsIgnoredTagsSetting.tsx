import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Plus, Trash2, X } from 'lucide-react'
import ConfirmationModal from '@/components/shared/ConfirmationModal'
import { copyTextToClipboard } from '@/lib/clipboard'
import { normalizeTtsIgnoredTagName } from '@/lib/speechDetection'
import CollapsibleTagList from './CollapsibleTagList'
import styles from './VoiceSettings.module.css'

export interface TtsIgnoredTagDraft {
  /** Normalized names to add, in typed order. */
  added: string[]
  /** Entries as typed that can't be tag names. */
  invalid: string[]
  /** Names already in the user's list (or repeated in the draft). */
  duplicate: string[]
}

/**
 * Split a draft on commas, semicolons, periods and whitespace so a whole list
 * can be pasted at once (none of those can appear in tag names, so a list
 * copied from prose with trailing periods still works), then sort each entry
 * into what will be added and why the rest won't.
 */
export function parseTtsIgnoredTagDraft(draft: string, tags: readonly string[]): TtsIgnoredTagDraft {
  const result: TtsIgnoredTagDraft = { added: [], invalid: [], duplicate: [] }
  const seen = new Set(tags)
  for (const entry of draft.split(/[\s,;.]+/).filter(Boolean)) {
    const name = normalizeTtsIgnoredTagName(entry)
    if (!name) result.invalid.push(entry)
    else if (seen.has(name)) result.duplicate.push(name)
    else {
      seen.add(name)
      result.added.push(name)
    }
  }
  return result
}

/** How long the Copy all button shows its "Copied" confirmation. */
export const COPY_FEEDBACK_MS = 2000

/**
 * Tag names whose blocks TTS never reads, contents included, whether written
 * as `[[tag]]`, `[tag]` or `<tag>`.
 */
export default function TtsIgnoredTagsSetting({ tags, onChange }: {
  tags: readonly string[]
  onChange: (tags: string[]) => void
}) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState('')
  const [rejected, setRejected] = useState<Omit<TtsIgnoredTagDraft, 'added'> | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [confirmingClear, setConfirmingClear] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const hintId = useId()
  const errorId = useId()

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
    const { added, ...skipped } = parseTtsIgnoredTagDraft(draft, tags)
    if (added.length) onChange([...tags, ...added])
    setRejected(skipped.invalid.length + skipped.duplicate.length > 0 ? skipped : null)
    // Keep only what needs fixing, so a partly valid paste isn't re-added.
    setDraft(skipped.invalid.join(' '))
  }

  const remove = (name: string) => {
    onChange(tags.filter((tag) => tag !== name))
    // The removed chip took focus with it; keep keyboard users in the control.
    inputRef.current?.focus()
  }

  const errorLines = rejected ? [
    rejected.invalid.length > 0 && t('voice.ignoredTagsInvalid', { tags: rejected.invalid.join(', ') }),
    rejected.duplicate.length > 0 && t('voice.ignoredTagsDuplicate', { tags: [...new Set(rejected.duplicate)].join(', ') }),
  ].filter((line): line is string => !!line) : []

  return (
    <div className={styles.rowVertical}>
      <div>
        <span className={styles.label}>{t('voice.ignoredTags')}</span>
        <div className={styles.hint} id={hintId}>{t('voice.ignoredTagsHint')}</div>
      </div>

      <div className={styles.tagInputRow}>
        <input
          ref={inputRef}
          type="text"
          className={styles.textInput}
          value={draft}
          placeholder={t('voice.ignoredTagsPlaceholder')}
          aria-label={t('voice.ignoredTagsInputAria')}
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
          {t('voice.ignoredTagsAdd')}
        </button>
      </div>

      <div id={errorId} className={styles.fieldError} role="alert">
        {errorLines.map((line) => <div key={line}>{line}</div>)}
      </div>

      {tags.length === 0 ? (
        <div className={styles.hint}>{t('voice.ignoredTagsEmpty')}</div>
      ) : (<>
        <div className={styles.tagListActions}>
          <button type="button" className={styles.actionBtn} onClick={() => { void copyAll() }}>
            {copyState === 'copied' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            {copyState === 'copied' ? t('voice.ignoredTagsCopied') : t('voice.ignoredTagsCopyAll')}
          </button>
          <button
            type="button"
            className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
            onClick={() => setConfirmingClear(true)}
          >
            <Trash2 size={12} aria-hidden="true" />
            {t('voice.ignoredTagsClearAll')}
          </button>
          <span className={styles.srOnly} role="status">
            {copyState === 'copied' ? t('voice.ignoredTagsCopied') : ''}
          </span>
        </div>
        {copyState === 'failed' && (
          <div className={styles.fieldError} role="alert">{t('voice.ignoredTagsCopyFailed')}</div>
        )}
        <CollapsibleTagList count={tags.length}>
          <ul className={styles.tagChips} aria-label={t('voice.ignoredTags')}>
            {tags.map((tag) => (
              <li key={tag} className={styles.tagChip}>
                <code>{tag}</code>
                <button
                  type="button"
                  className={styles.tagChipRemove}
                  aria-label={t('voice.ignoredTagsRemove', { tag })}
                  title={t('voice.ignoredTagsRemove', { tag })}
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
          title={t('voice.ignoredTagsClearTitle')}
          message={t('voice.ignoredTagsClearMessage', { count: tags.length })}
          confirmText={t('voice.ignoredTagsClearAll')}
          onConfirm={clearAll}
          onCancel={() => setConfirmingClear(false)}
        />
      )}
    </div>
  )
}
