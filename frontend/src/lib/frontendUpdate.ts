import { useStore } from '@/store'
import { FRONTEND_BUILD_QUERY } from '../../../src/shared/frontend-build'

const BUILD_ID_PATTERN = /^[\w-]+$/
const NETWORK_SUFFIX = '.html'
const UPDATE_NOTICE_MS = 750
const UPDATE_NOTICE_AFTER_NAVIGATION_MS = 5_000
let attemptedBuildId: string | undefined

export function readFrontendBuildId(): string | undefined {
  const id = document.querySelector<HTMLMetaElement>('meta[name="lumiverse-build-id"]')?.content
  return id && BUILD_ID_PATTERN.test(id) ? id : undefined
}

/** Strip the cache-busting parameter before the router reads the location. */
export function restoreFrontendUpdateUrl(): void {
  const url = new URL(window.location.href)
  const attempt = url.searchParams.get(FRONTEND_BUILD_QUERY)
  if (!attempt?.endsWith(NETWORK_SUFFIX)) return

  attemptedBuildId = attempt.slice(0, -NETWORK_SUFFIX.length)
  url.searchParams.delete(FRONTEND_BUILD_QUERY)
  window.history.replaceState(window.history.state, '', url)
}

export async function checkFrontendBuild(currentBuildId: string, signal: AbortSignal): Promise<void> {
  // The network URL cannot match the precached index.html. For navigations,
  // the .html suffix also bypasses the SPA fallback in existing workers,
  // whose extension denylist matches pathname plus search.
  const response = await fetch(`/index.html?${FRONTEND_BUILD_QUERY}=check${NETWORK_SUFFIX}`, {
    cache: 'no-store',
    signal,
  })
  if (response.status >= 500) throw new Error(`Frontend build check failed (${response.status})`)
  if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) return

  const html = await response.text()
  const buildId = html.match(/<meta\s+name=["']lumiverse-build-id["']\s+content=["']([\w-]+)["']/i)?.[1]
  if (signal.aborted || !buildId || buildId === currentBuildId || buildId === attemptedBuildId) return

  const { setWsUpdatePending } = useStore.getState()
  setWsUpdatePending(true)
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, UPDATE_NOTICE_MS)
    signal.addEventListener('abort', finish, { once: true })
  })
  if (signal.aborted) {
    setWsUpdatePending(false)
    return
  }

  // Preserve the route and reuse the build ID as a reload guard if a proxy
  // serves the old page at the versioned URL.
  const url = new URL(window.location.href)
  url.searchParams.set(FRONTEND_BUILD_QUERY, `${buildId}${NETWORK_SUFFIX}`)
  attemptedBuildId = buildId
  // A canceled beforeunload prompt can leave this document active.
  setTimeout(() => setWsUpdatePending(false), UPDATE_NOTICE_AFTER_NAVIGATION_MS)
  window.location.replace(url)
}
