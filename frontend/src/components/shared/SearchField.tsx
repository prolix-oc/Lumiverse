import type { ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import clsx from 'clsx'
import { clearSearchOnEscape } from '@/lib/clearableSearch'
import styles from './SearchField.module.css'

interface SearchFieldProps {
  value: string
  onChange: (value: string) => void
  placeholder: string
  clearLabel: string
  className?: string
  maxLength?: number
  actions?: ReactNode
}

/** Shared clearable search control for content browsers and feed toolbars. */
export default function SearchField({
  value,
  onChange,
  placeholder,
  clearLabel,
  className,
  actions,
  maxLength,
}: SearchFieldProps) {
  return (
    <div className={clsx(styles.searchField, className)}>
      <Search size={14} className={styles.searchIcon} aria-hidden />
      <input
        type="search"
        enterKeyHint="search"
        className={styles.searchInput}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) event.stopPropagation()
          else clearSearchOnEscape(event, value, () => onChange(''))
        }}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {value && (
        <button type="button" className={styles.clearButton} onClick={() => onChange('')} aria-label={clearLabel}>
          <X size={14} />
        </button>
      )}
      {actions}
    </div>
  )
}
