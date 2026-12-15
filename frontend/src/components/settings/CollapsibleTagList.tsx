import { useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import styles from './VoiceSettings.module.css'

/** Collapsed height: about three rows of tag chips. */
export const COLLAPSED_TAG_LIST_HEIGHT = 92

/**
 * Caps a long chip list at a few rows with a fade and a Show all / Show less
 * pill, like Display › Collapse long messages. Short lists render as is.
 */
export default function CollapsibleTagList({ count, children }: {
  /** Number of chips; re-measures when it changes. */
  count: number
  children: ReactNode
}) {
  const { t } = useTranslation('settings')
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const viewportId = useId()

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const measure = () => {
      const next = body.scrollHeight > COLLAPSED_TAG_LIST_HEIGHT + 1
      setOverflowing((current) => current === next ? current : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [count])

  const collapsed = overflowing && !expanded

  return (
    <>
      <div
        id={viewportId}
        className={collapsed ? `${styles.tagListViewport} ${styles.tagListViewportCollapsed}` : styles.tagListViewport}
        style={collapsed ? { maxHeight: COLLAPSED_TAG_LIST_HEIGHT } : undefined}
        // Tabbing onto a chip hidden under the fade reveals the whole list.
        onFocus={() => { if (collapsed) setExpanded(true) }}
      >
        <div ref={bodyRef}>{children}</div>
      </div>
      {overflowing && (
        <button
          type="button"
          className={expanded ? `${styles.tagListToggle} ${styles.tagListToggleExpanded}` : styles.tagListToggle}
          aria-expanded={expanded}
          aria-controls={viewportId}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className={styles.tagListTogglePill}>
            <span>{expanded ? t('voice.tagListShowLess') : t('voice.tagListShowAll', { count })}</span>
            <span className={styles.tagListToggleIconFrame} aria-hidden="true">
              <ChevronDown className={styles.tagListToggleIcon} size={13} strokeWidth={2.4} />
            </span>
          </span>
        </button>
      )}
    </>
  )
}
