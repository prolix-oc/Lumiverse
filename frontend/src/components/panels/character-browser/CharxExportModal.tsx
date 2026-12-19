import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CharxImageMode } from '@/api/characters'
import { Button } from '@/components/shared/FormComponents'
import { ModalShell } from '@/components/shared/ModalShell'
import styles from './CharxExportModal.module.css'

const IMAGE_CHOICES = [
  { value: 'original', label: 'exportOriginalImages', description: 'exportOriginalImagesDescription' },
  { value: 'webp', label: 'exportWebpImages', description: 'exportWebpImagesDescription' },
] as const

export default function CharxExportModal({ onClose, onExport }: {
  onClose: () => void
  onExport: (mode: CharxImageMode) => void
}) {
  const { t } = useTranslation('panels')
  const { t: tc } = useTranslation('common')
  const [images, setImages] = useState<CharxImageMode>('original')
  const id = useId()
  const title = t('characterEditor.exportCharxTitle')

  return (
    <ModalShell isOpen onClose={onClose} aria-label={title} maxWidth={440} zIndex={10003} scrollable>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault()
          onExport(images)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const selected = event.currentTarget.querySelector<HTMLInputElement>('input:checked')
          const submit = event.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')
          if (event.shiftKey && event.target === selected) {
            event.preventDefault()
            submit?.focus()
          } else if (!event.shiftKey && event.target === submit) {
            event.preventDefault()
            selected?.focus()
          }
        }}
      >
        <h2 className={styles.title}>{title}</h2>
        <div className={styles.choices} role="radiogroup" aria-label={t('characterEditor.exportImageFormat')}>
          {IMAGE_CHOICES.map(({ value, label, description }) => (
            <label key={value} className={styles.choice}>
              <input
                type="radio"
                name={id}
                value={value}
                checked={images === value}
                onChange={() => setImages(value)}
                autoFocus={value === 'original'}
                aria-labelledby={`${id}-${value}-label`}
                aria-describedby={`${id}-${value}-description`}
              />
              <span>
                <span id={`${id}-${value}-label`} className={styles.label}>{t(`characterEditor.${label}`)}</span>
                <span id={`${id}-${value}-description`} className={styles.description}>{t(`characterEditor.${description}`)}</span>
              </span>
            </label>
          ))}
        </div>
        <div className={styles.actions}>
          <Button onClick={onClose}>{tc('actions.cancel')}</Button>
          <Button type="submit" variant="primary">{tc('actions.export')}</Button>
        </div>
      </form>
    </ModalShell>
  )
}
