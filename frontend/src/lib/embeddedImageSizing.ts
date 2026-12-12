type ImageDimensions = { width: number; height: number }
type Reservation = { size: ImageDimensions; authorHasStyle: boolean }

const MAX_REMEMBERED_IMAGES = 1024
const MAX_SOURCE_LENGTH = 2048
const RESERVATION = 'data-lumiverse-embedded-image-size'
const WIDTH = '--lumiverse-embedded-image-width'
const HEIGHT = '--lumiverse-embedded-image-height'
const RATIO = '--lumiverse-embedded-image-ratio'

// Keep only numbers and bounded URL keys, never image elements or decoded bytes.
const learnedSizes = new Map<string, ImageDimensions>()
const pendingReservations = new WeakMap<HTMLImageElement, Reservation>()
let cacheGeneration = 0

function isResponsive(image: Element): boolean {
  return image.hasAttribute('srcset') || image.closest('picture') !== null
}

function imageSourceKey(image: Element, baseURI: string): string | undefined {
  const value = image.getAttribute('src')?.trim()
  if (!value || value.length > MAX_SOURCE_LENGTH || isResponsive(image)) return

  try {
    const url = new URL(value, baseURI)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.href.length <= MAX_SOURCE_LENGTH) return url.href
  } catch { /* Ignore malformed URLs. */ }
}

function hasAuthoredDimensions(image: HTMLImageElement): boolean {
  return Number(image.getAttribute('width')) > 0 && Number(image.getAttribute('height')) > 0
}

function applyReservation(image: HTMLImageElement, { size }: Reservation): void {
  image.setAttribute(RESERVATION, '')
  image.style.setProperty(WIDTH, `${size.width}px`)
  image.style.setProperty(HEIGHT, `${size.height}px`)
  image.style.setProperty(RATIO, `${size.width} / ${size.height}`)
}

function releaseReservation(image: HTMLImageElement): void {
  const reservation = pendingReservations.get(image)
  if (!reservation) return
  pendingReservations.delete(image)
  image.removeAttribute(RESERVATION)
  image.style.removeProperty(WIDTH)
  image.style.removeProperty(HEIGHT)
  image.style.removeProperty(RATIO)
  if (!reservation.authorHasStyle && !image.getAttribute('style')) image.removeAttribute('style')
}

/** Set up a new, already-sanitized image before it enters the live document. */
export function prepareEmbeddedImage(image: HTMLImageElement, source: HTMLImageElement, baseURI: string): void {
  const key = imageSourceKey(source, baseURI)
  if (!key) return

  const size = learnedSizes.get(key)
  if (size && !hasAuthoredDimensions(source)) {
    const reservation = { size, authorHasStyle: source.hasAttribute('style') }
    pendingReservations.set(image, reservation)
    applyReservation(image, reservation)
  }

  const generation = cacheGeneration
  const settle = (event: Event) => {
    image.removeEventListener('load', settle)
    image.removeEventListener('error', settle)
    releaseReservation(image)

    const { naturalWidth: width, naturalHeight: height } = image
    if (event.type !== 'load' || generation !== cacheGeneration
      || image.currentSrc !== key || isResponsive(image) || !width || !height) return

    learnedSizes.delete(key)
    learnedSizes.set(key, { width, height })
    if (learnedSizes.size > MAX_REMEMBERED_IMAGES) {
      const oldest = learnedSizes.keys().next().value
      if (oldest !== undefined) learnedSizes.delete(oldest)
    }
  }
  image.addEventListener('load', settle)
  image.addEventListener('error', settle)
}

/** Keep an active reservation if a streaming patch rewrites the style attribute. */
export function syncEmbeddedImageReservation(image: HTMLImageElement, source: HTMLImageElement): void {
  const reservation = pendingReservations.get(image)
  if (!reservation) return
  reservation.authorHasStyle = source.hasAttribute('style')
  if (isResponsive(source) || hasAuthoredDimensions(source)) releaseReservation(image)
  else if (!image.style.getPropertyValue(RATIO)) applyReservation(image, reservation)
}

export function clearEmbeddedImageSizes(): void {
  cacheGeneration += 1
  learnedSizes.clear()
}
