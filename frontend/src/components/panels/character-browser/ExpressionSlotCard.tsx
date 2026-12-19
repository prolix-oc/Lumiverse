import { useState, useRef, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, X } from 'lucide-react'
import clsx from 'clsx'
import LazyImage from '@/components/shared/LazyImage'
import { expressionsApi } from '@/api/expressions'
import styles from './ExpressionSlotCard.module.css'

interface Props {
  label: string
  imageId: string
  batchMode?: boolean
  isSelected?: boolean
  selectionDisabled?: boolean
  onToggleSelect?: (label: string, shiftKey: boolean) => void
  onDelete: (label: string) => void
  onRename: (oldLabel: string, newLabel: string) => void
  onPreview: (imageUrl: string) => void
}

export default function ExpressionSlotCard({
  label,
  imageId,
  batchMode = false,
  isSelected = false,
  selectionDisabled = false,
  onToggleSelect,
  onDelete,
  onRename,
  onPreview,
}: Props) {
  const { t } = useTranslation('panels', { keyPrefix: 'characterEditor.expressionEditor' })
  const [editLabel, setEditLabel] = useState(label)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => {
    clearTimeout(timer.current)
  }, [])

  const handleLabelChange = useCallback(
    (value: string) => {
      setEditLabel(value)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        const trimmed = value.trim()
        if (trimmed && trimmed !== label) {
          onRename(label, trimmed)
        }
      }, 2000)
    },
    [label, onRename]
  )

  if (batchMode) {
    return (
      <div
        className={clsx(styles.card, styles.selectable, isSelected && styles.selected)}
        role="checkbox"
        aria-checked={isSelected}
        aria-disabled={selectionDisabled || undefined}
        aria-label={t('selectSlotAria', { label })}
        tabIndex={0}
        onClick={(e) => { if (!selectionDisabled) onToggleSelect?.(label, e.shiftKey) }}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault()
            if (!selectionDisabled) onToggleSelect?.(label, e.shiftKey)
          }
        }}
      >
        <div className={styles.imageWrap}>
          <LazyImage
            src={expressionsApi.smallUrl(imageId)}
            alt={label}
            className={styles.image}
          />
          <span
            className={clsx(styles.selectCheckbox, isSelected && styles.selectCheckboxChecked)}
            aria-hidden="true"
          >
            {isSelected && <Check size={12} strokeWidth={3} />}
          </span>
        </div>
        <div className={styles.labelText} title={label}>
          {label}
        </div>
      </div>
    )
  }

  return (
    <div className={styles.card}>
      <div className={styles.imageWrap} onClick={() => onPreview(expressionsApi.imageUrl(imageId))}>
        <LazyImage
          src={expressionsApi.smallUrl(imageId)}
          alt={label}
          className={styles.image}
        />
        <button
          type="button"
          className={styles.deleteBtn}
          onClick={(e) => {
            e.stopPropagation()
            onDelete(label)
          }}
          aria-label={t('deleteSlotAria', { label })}
        >
          <X size={12} />
        </button>
      </div>
      <input
        type="text"
        className={styles.labelInput}
        value={editLabel}
        onChange={(e) => handleLabelChange(e.target.value)}
        onBlur={() => {
          clearTimeout(timer.current)
          const trimmed = editLabel.trim()
          if (trimmed && trimmed !== label) onRename(label, trimmed)
        }}
        spellCheck={false}
      />
    </div>
  )
}
