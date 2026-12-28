import { useState, useEffect, type ReactNode, useRef, useCallback } from 'react'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, Image as ImageIcon } from 'lucide-react'
import { useAdaptiveImagePosition } from '@/hooks/useAdaptiveImagePosition'
import styles from './FormComponents.module.css'

export function EditorLayout({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx(styles.editorLayout, className)}>{children}</div>
}

export function EditorContent({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx(styles.editorContent, className)}>{children}</div>
}

export function EditorFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx(styles.editorFooter, className)}>{children}</div>
}

interface FormFieldProps {
  label: string
  required?: boolean
  hint?: string
  error?: string
  children: ReactNode
  className?: string
}

export function FormField({ label, required, hint, error, children, className }: FormFieldProps) {
  return (
    <div className={clsx(styles.formField, error && styles.formFieldError, className)}>
      <label className={styles.formLabel}>
        {label}
        {required && <span className={styles.required}>*</span>}
      </label>
      {children}
      {hint && <div className={styles.formHint}>{hint}</div>}
      {error && <div className={styles.formError}>{error}</div>}
    </div>
  )
}

interface EditorSectionProps {
  Icon?: any
  title: string
  children: ReactNode
  defaultExpanded?: boolean
  className?: string
}

export function EditorSection({ Icon, title, children, defaultExpanded = true, className }: EditorSectionProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)

  return (
    <div className={clsx(styles.editorSection, className)}>
      <div className={styles.sectionHeader} onClick={() => setIsExpanded(!isExpanded)}>
        {Icon && (
          <div className={styles.sectionIcon}>
            <Icon size={14} strokeWidth={2} />
          </div>
        )}
        <span className={styles.sectionTitle}>{title}</span>
        <div className={styles.sectionChevron}>
          {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </div>
      </div>
      {isExpanded && <div>{children}</div>}
    </div>
  )
}

interface TextInputProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  autoFocus?: boolean
  [key: string]: any
}

export function TextInput({ value, onChange, placeholder, className, autoFocus, ...props }: TextInputProps) {
  return (
    <input
      type="text"
      className={clsx(styles.input, className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      autoFocus={autoFocus}
      {...props}
    />
  )
}

interface DecimalInputProps {
  value: number | undefined
  min?: number
  max?: number
  step?: number
  minPrecision?: number
  placeholder?: string
  className?: string
  onChange: (value: number | undefined) => void
  [key: string]: any
}
export function DecimalInput({
  value,
  onChange,
  placeholder,
  className,
  min,
  max,
  step,
  minPrecision,
  ...props
}: DecimalInputProps) {
  const formatValue = useCallback(
    (val: number | undefined) => {
      if (val === undefined || !Number.isFinite(val)) return ''

      const precision = Math.max(minPrecision ?? 0, String(val).split('.')[1]?.length ?? 0)
      return val.toFixed(precision)
    },
    [minPrecision],
  )

  const [localInput, setLocalInput] = useState(formatValue(value))
  const inputDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!inputDebounceRef.current) setLocalInput(formatValue(value))
  }, [value, formatValue])

  const commitInput = useCallback(
    (val: string) => {
      inputDebounceRef.current = undefined
      const num = Number(val)
      if (val === '' || !Number.isFinite(num)) onChange(undefined)
      else onChange(num)
    },
    [onChange],
  )

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value
      setLocalInput(raw)
      if (inputDebounceRef.current) clearTimeout(inputDebounceRef.current)
      inputDebounceRef.current = setTimeout(() => commitInput(raw), 1000)
    },
    [commitInput],
  )

  const handleInputBlur = useCallback(
    (e: React.FocusEvent<HTMLInputElement>) => {
      if (inputDebounceRef.current) clearTimeout(inputDebounceRef.current)

      const raw = e.target.value
      commitInput(raw)
    },
    [commitInput],
  )

  useEffect(() => {
    return () => {
      if (inputDebounceRef.current) {
        clearTimeout(inputDebounceRef.current)
      }
    }
  }, [])

  return (
    <input
      type="number"
      inputMode="decimal"
      value={localInput}
      onChange={handleInputChange}
      onBlur={handleInputBlur}
      className={clsx(styles.input, className)}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      {...props}
    />
  )
}

interface TextAreaProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  rows?: number
  className?: string
  [key: string]: any
}

export function TextArea({ value, onChange, placeholder, rows = 4, className, ...props }: TextAreaProps) {
  return (
    <textarea
      className={clsx(styles.textarea, className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      {...props}
    />
  )
}

interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface SelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  className?: string
  [key: string]: any
}

export function Select({ value, onChange, options, className, ...props }: SelectProps) {
  return (
    <div className={styles.selectWrapper}>
      <select
        className={clsx(styles.select, className)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...props}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
      <div className={styles.selectChevron}>
        <ChevronDown size={14} />
      </div>
    </div>
  )
}

/* ── Buttons ── */

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'danger-ghost'

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: 'sm' | 'md' | 'icon' | 'icon-sm'
  icon?: ReactNode
  loading?: boolean
}

export function Button({ variant = 'secondary', size = 'md', icon, loading, children, className, disabled, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={clsx(
        styles.btn,
        variant === 'primary' && styles.btnPrimary,
        variant === 'danger' && styles.btnDanger,
        variant === 'ghost' && styles.btnGhost,
        variant === 'danger-ghost' && styles.btnDangerGhost,
        size === 'sm' && styles.btnSm,
        size === 'icon' && styles.btnIcon,
        size === 'icon-sm' && styles.btnIconSm,
        className,
      )}
      {...props}
    >
      {loading ? <span className={styles.btnSpinner} /> : icon}
      {children}
    </button>
  )
}

interface ImageInputProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}

export function ImageInput({ value, onChange, placeholder, className }: ImageInputProps) {
  const [previewError, setPreviewError] = useState(false)
  const { objectPosition } = useAdaptiveImagePosition(value || '')

  useEffect(() => {
    setPreviewError(false)
  }, [value])

  return (
    <div className={clsx(styles.imageInput, className)}>
      <div className={styles.imageInputRow}>
        <div className={styles.imageInputField}>
          <TextInput value={value} onChange={onChange} placeholder={placeholder || 'https://...'} />
        </div>
        {value && !previewError ? (
          <div className={styles.imagePreview}>
            <img
              src={value}
              alt="Preview"
              style={{ objectPosition }}
              className={styles.imagePreviewImg}
              onError={() => setPreviewError(true)}
            />
          </div>
        ) : (
          <div className={styles.imagePlaceholder}>
            <ImageIcon size={16} />
          </div>
        )}
      </div>
    </div>
  )
}
