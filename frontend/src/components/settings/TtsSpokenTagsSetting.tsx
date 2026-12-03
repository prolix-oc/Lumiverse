import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, X } from 'lucide-react'
import { isBuiltInTtsProseTag, normalizeTtsTagName } from '@/lib/speechDetection'
import styles from './VoiceSettings.module.css'

type TagError = 'invalid' | 'builtIn' | 'duplicate'

/** Normalize a draft tag, or explain why it can't be added. */
export function validateTtsSpokenTag(draft: string, tags: readonly string[]): { name: string } | { error: TagError } {
  const name = normalizeTtsTagName(draft)
  if (!name) return { error: 'invalid' }
  if (isBuiltInTtsProseTag(name)) return { error: 'builtIn' }
  if (tags.includes(name)) return { error: 'duplicate' }
  return { name }
}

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
  const [error, setError] = useState<{ kind: TagError; name: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const hintId = useId()
  const errorId = useId()

  const add = () => {
    if (!draft.trim()) return
    const result = validateTtsSpokenTag(draft, tags)
    if ('error' in result) {
      setError({ kind: result.error, name: normalizeTtsTagName(draft) ?? draft.trim() })
      return
    }
    onChange([...tags, result.name])
    setDraft('')
    setError(null)
  }

  const remove = (name: string) => {
    onChange(tags.filter((tag) => tag !== name))
    // The removed chip took focus with it; keep keyboard users in the control.
    inputRef.current?.focus()
  }

  const errorText = error && (
    error.kind === 'invalid' ? t('voice.spokenTagsInvalid')
      : error.kind === 'builtIn' ? t('voice.spokenTagsBuiltIn', { tag: error.name })
        : t('voice.spokenTagsDuplicate', { tag: error.name })
  )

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
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value)
            if (error) setError(null)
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

      <div id={errorId} className={styles.fieldError} role="alert">
        {errorText}
      </div>

      {tags.length === 0 ? (
        <div className={styles.hint}>{t('voice.spokenTagsEmpty')}</div>
      ) : (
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
      )}
    </div>
  )
}
