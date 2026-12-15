import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Plus, Trash2, X } from 'lucide-react'
import ConfirmationModal from '@/components/shared/ConfirmationModal'
import { copyTextToClipboard } from '@/lib/clipboard'
import { isBuiltInTtsProseTag, normalizeTtsTagName } from '@/lib/speechDetection'
import CollapsibleTagList from './CollapsibleTagList'
import styles from './VoiceSettings.module.css'

export interface TtsSpokenTagDraft {
  /** Normalized names to add, in typed order. */
  added: string[]
  /** Entries as typed that can't be tag names. */
  invalid: string[]
  /** Names the built-in list already reads aloud. */
  builtIn: string[]
  /** Names already in the user's list (or repeated in the draft). */
  duplicate: string[]
}

/**
 * Split a pasted palette and sort each entry by whether it can be added.
 * Treat periods as separators between valid names so a URL or malformed tag
 * won't contribute a partial name.
 */
export function parseTtsSpokenTagDraft(draft: string, tags: readonly string[]): TtsSpokenTagDraft {
  const result: TtsSpokenTagDraft = { added: [], invalid: [], builtIn: [], duplicate: [] }
  const seen = new Set(tags)
  const entries = draft.split(/[\s,;]+/).flatMap((part) => {
    const names = part.split('.').filter(Boolean)
    return names.length < 2 || names.every(normalizeTtsTagName) ? names : [part]
  })
  for (const entry of entries) {
    const name = normalizeTtsTagName(entry)
    if (!name) result.invalid.push(entry)
    else if (isBuiltInTtsProseTag(name)) result.builtIn.push(name)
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

const listTags = (names: string[]) => [...new Set(names)].map((name) => `<${name}>`).join(', ')

/**
 * Custom tag names whose contents TTS reads aloud. Tags not listed here or in
 * the built-in list are treated as metadata and skipped with their contents.
 */
export default function TtsSpokenTagsSetting({ tags, onChange }: {
  tags: readonly string[]
  onChange: (tags: string[]) => void
}) {
  const { t } = useTranslation('settings')
  const [draft, setDraft] = useState('')
  const [rejected, setRejected] = useState<Omit<TtsSpokenTagDraft, 'added'> | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [confirmingClear, setConfirmingClear] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const clearButtonRef = useRef<HTMLButtonElement>(null)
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
    const { added, ...skipped } = parseTtsSpokenTagDraft(draft, tags)
    if (added.length) onChange([...tags, ...added])
    const hasRejections = skipped.invalid.length + skipped.builtIn.length + skipped.duplicate.length > 0
    setRejected(hasRejections ? skipped : null)
    // Keep only what needs fixing, so a partly valid paste isn't re-added.
    setDraft(skipped.invalid.join(' '))
  }

  const remove = (name: string) => {
    onChange(tags.filter((tag) => tag !== name))
    // The removed chip took focus with it; keep keyboard users in the control.
    inputRef.current?.focus()
  }

  const errorLines = rejected ? [
    rejected.invalid.length > 0 && t('voice.spokenTagsInvalid', { tags: rejected.invalid.join(', ') }),
    rejected.builtIn.length > 0 && t('voice.spokenTagsBuiltIn', { tags: listTags(rejected.builtIn) }),
    rejected.duplicate.length > 0 && t('voice.spokenTagsDuplicate', { tags: listTags(rejected.duplicate) }),
  ].filter((line): line is string => !!line) : []

  return (
    <div className={styles.rowVertical}>
      <div>
        <span className={styles.label}>{t('voice.spokenTags')}</span>
        <div className={styles.hint} id={hintId}>{t('voice.spokenTagsHint')}</div>
      </div>

      <div className={styles.tagInputRow}>
        <input
          ref={inputRef}
          type="text"
          className={styles.textInput}
          value={draft}
          placeholder={t('voice.spokenTagsPlaceholder')}
          aria-label={t('voice.spokenTagsInputAria')}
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
          {t('voice.spokenTagsAdd')}
        </button>
      </div>

      <div id={errorId} className={rejected ? styles.fieldError : styles.srOnly} role="alert">
        {errorLines.map((line) => <div key={line}>{line}</div>)}
      </div>

      {tags.length === 0 ? (
        <div className={styles.hint}>{t('voice.spokenTagsEmpty')}</div>
      ) : (<>
        <div className={styles.tagListActions}>
          <button type="button" className={styles.actionBtn} onClick={() => { void copyAll() }}>
            {copyState === 'copied' ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            {copyState === 'copied' ? t('voice.spokenTagsCopied') : t('voice.spokenTagsCopyAll')}
          </button>
          <button
            ref={clearButtonRef}
            type="button"
            className={`${styles.actionBtn} ${styles.actionBtnDanger}`}
            onClick={() => setConfirmingClear(true)}
          >
            <Trash2 size={12} aria-hidden="true" />
            {t('voice.spokenTagsClearAll')}
          </button>
          <span className={styles.srOnly} role="status">
            {copyState === 'copied' ? t('voice.spokenTagsCopied') : ''}
          </span>
        </div>
        {copyState === 'failed' && (
          <div className={styles.fieldError} role="alert">{t('voice.spokenTagsCopyFailed')}</div>
        )}
        <CollapsibleTagList count={tags.length}>
          <ul className={styles.tagChips} aria-label={t('voice.spokenTags')}>
            {tags.map((tag) => (
              <li key={tag} className={styles.tagChip}>
                <code>&lt;{tag}&gt;</code>
                <button
                  type="button"
                  className={styles.tagChipRemove}
                  aria-label={t('voice.spokenTagsRemove', { tag })}
                  title={t('voice.spokenTagsRemove', { tag })}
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
          title={t('voice.spokenTagsClearTitle')}
          message={t('voice.spokenTagsClearMessage', { count: tags.length })}
          confirmText={t('voice.spokenTagsClearAll')}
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
