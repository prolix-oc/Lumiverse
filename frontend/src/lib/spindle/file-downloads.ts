import { parseContentDispositionFilename } from '@/api/client'
import { hasNativeDownloadCompletion, triggerUrlDownload } from '../downloads'

/** Let the browser/WebView stream the response to its download destination. */
export function downloadExtensionFile(identifier: string, fileId: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fileId)) {
    throw new Error('Invalid fileId')
  }
  const url = `/api/v1/spindle-files/${encodeURIComponent(identifier)}/${fileId}`
  if (hasNativeDownloadCompletion()) {
    // Give Android the staged name explicitly so URLUtil does not guess it.
    void fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15_000) })
      .then(response => {
        if (!response.ok) return ''
        return parseContentDispositionFilename(response.headers.get('Content-Disposition')) ?? ''
      })
      .catch(() => '')
      .then(filename => triggerUrlDownload(url, filename))
      .catch(error => console.warn('[spindle] Native file download failed', error))
    return
  }
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = ''
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  try { anchor.click() } finally { anchor.remove() }
}
