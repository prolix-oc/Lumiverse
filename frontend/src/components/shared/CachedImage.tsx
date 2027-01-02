import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react'
import { useIOSMediaImage } from '@/hooks/useIOSMediaImage'
import { useImageDecodeReveal } from '@/hooks/useImageDecodeReveal'
import { getTauriMobilePlatform } from '@/lib/desktopWebView'
import { getStorageHealthSnapshot, subscribeStorageHealth } from '@/hooks/useStorageHealth'

/**
 * Muted stand-in for images that failed while the durable store was unreachable.
 * Drawn as an SVG data URI so the <img> keeps its box and the caller's sizing.
 */
const STORAGE_PLACEHOLDER = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" preserveAspectRatio="xMidYMid meet">
    <rect width="96" height="96" fill="#8b93a1" fill-opacity="0.14"/>
    <g fill="none" stroke="#8b93a1" stroke-opacity="0.85" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M28 62h40a12 12 0 0 0 1.4-23.9A18 18 0 0 0 35 41.2"/>
      <path d="M20 20l56 56"/>
    </g>
  </svg>`,
)}`

/** A plain image using the optional iOS disk cache, with normal browser fallback. */
export default function CachedImage({ src, loading, onLoad, onError, style, alt, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const ref = useRef<HTMLImageElement>(null)
  const image = useIOSMediaImage(src, ref, loading)
  const presentation = useImageDecodeReveal(image.src, ref)
  const [storagePlaceholder, setStoragePlaceholder] = useState(false)
  const fade = getTauriMobilePlatform() !== 'android'

  // An error during an outage is not "this image is gone" — the store is. Say so
  // visually, and go back to the real image the moment the store answers again.
  useEffect(() => {
    if (!storagePlaceholder) return
    return subscribeStorageHealth(() => {
      if (!getStorageHealthSnapshot().degraded) setStoragePlaceholder(false)
    })
  }, [storagePlaceholder])

  return <img {...props} ref={ref} src={storagePlaceholder ? STORAGE_PLACEHOLDER : image.src} loading={loading}
    alt={storagePlaceholder ? alt || 'Image unavailable' : alt}
    data-image-decoded={fade ? presentation.ready : undefined}
    data-storage-placeholder={storagePlaceholder ? '' : undefined}
    style={fade ? { ...style, opacity: presentation.ready ? style?.opacity ?? 1 : 0,
      transition: `opacity 0.2s ease, ${style?.transition ?? 'transform var(--lazy-image-transform-transition, 0ms)'}` } : style}
    onLoad={event => { onLoad?.(event); if (fade) presentation.reveal(event.currentTarget) }} onError={event => {
    presentation.cancel()
    if (image.retryOriginal()) return
    if (getStorageHealthSnapshot().degraded) { setStoragePlaceholder(true); return }
    onError?.(event)
  }} />
}
