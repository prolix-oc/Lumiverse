function containsSelectionNode(element: HTMLElement, node: Node): boolean {
  while (!element.contains(node)) {
    const root = node.getRootNode()
    if (!(root instanceof ShadowRoot)) return false
    node = root.host
  }
  return true
}

export function getSelectionTextWithin(withinEl: HTMLElement | null): string {
  const selection = withinEl?.ownerDocument.getSelection()
  if (!withinEl || !selection || selection.rangeCount === 0) return ''
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i)
    if (!containsSelectionNode(withinEl, range.commonAncestorContainer)) return ''
  }
  return selection.toString()
}

const GENERIC_CLIPBOARD_FAILURE = 'The operation failed for an operation-specific reason'
const TEXT_CLIPBOARD_FAILURE = 'Could not copy text to the clipboard. Check your browser clipboard permission and try again.'
const IMAGE_CLIPBOARD_FAILURE = 'Could not copy the image to the clipboard. Check your browser clipboard permission and try again.'

function describeClipboardFailure(error: unknown, message: string): Error {
  if (error instanceof Error && error.message.includes(GENERIC_CLIPBOARD_FAILURE)) {
    return new Error(message, { cause: error })
  }
  return error instanceof Error ? error : new Error(String(error))
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
    } catch (error) {
      throw describeClipboardFailure(error, TEXT_CLIPBOARD_FAILURE)
    }
    return
  }

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()
  textarea.setSelectionRange(0, textarea.value.length)

  try {
    const successful = document.execCommand('copy')
    if (!successful) {
      throw new Error('The browser refused the copy command.')
    }
  } finally {
    document.body.removeChild(textarea)
  }
}

/**
 * Copies an image (referenced by a URL or data URL) to the system clipboard.
 * The image is normalised to PNG because the async Clipboard API only reliably
 * accepts `image/png` across engines. Throws if the clipboard API is missing
 * or the image can't be fetched / converted.
 */
export async function copyImageToClipboard(src: string): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('The clipboard image API is not available in this browser.')
  }

  const toPngBlob = async (): Promise<Blob> => {
    const res = await fetch(src)
    if (!res.ok) throw new Error(`Failed to fetch image (${res.status})`)
    const blob = await res.blob()
    return blob.type === 'image/png' ? blob : blobToPng(blob)
  }

  try {
    // Passing a promise to ClipboardItem keeps Safari's user-activation alive
    // (it rejects an async write that awaits before calling write()).
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPngBlob() })])
  } catch {
    // Some engines reject a promise-valued ClipboardItem — retry with a
    // fully-resolved blob.
    const png = await toPngBlob()
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    } catch (error) {
      throw describeClipboardFailure(error, IMAGE_CLIPBOARD_FAILURE)
    }
  }
}

async function blobToPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    ctx.drawImage(bitmap, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error('Canvas toBlob returned null'))),
        'image/png',
      )
    })
  } finally {
    bitmap.close()
  }
}
