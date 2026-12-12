import { getTauriMobilePlatform, hasTauriDesktopBridge, isTauriMobile } from '@/lib/desktopWebView'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { GuideReaderHost } from '@/components/shared/GuideReaderHost'
import { initI18n } from '@/i18n'
import { registerSW } from 'virtual:pwa-register'
import { navigateFromNotification } from './lib/notificationNavigation'
import { installWindowOpenGuard } from './lib/windowOpenGuard'
import { computeVisibleViewport, computeViewportKeyboardInset } from './lib/viewportKeyboardInset'
import { KEYBOARD_VIEWPORT_EVENT } from './lib/keyboardViewport'
import { installIOSTouchScrollGuard, preventPageTouchZoom } from './lib/iosTouchScroll'
import { installKeyboardFocusReveal } from './lib/keyboardFocusReveal'
import { installIOSKeyboardScrollGuard } from './lib/iosKeyboardScroll'
import { subscribeIOSNativeViewport } from './lib/iosNativeViewport'
import { installIOSEditableFocusScrollPrevention } from './lib/iosEditableFocus'
import { rememberRegistration, checkForServiceWorkerUpdate } from './lib/swUpdater'
import { installServiceWorkerReload } from './lib/swReload'
import { checkFrontendBuild, readFrontendBuildId } from './lib/frontendUpdate'
import { createForegroundSync } from './lib/foreground-sync'
import { isIOSForeground } from './lib/ios-foreground-sync'
import { subscribeIOSAppState } from './lib/ios-app-state'
import { getDesktopPresence, subscribeDesktopPresence } from './lib/desktop-presence'
import { WS_OPEN, wsClient } from './ws/client'
import { installPwaLifecycleDiagnostics } from './lib/pwaLifecycleDiagnostics'
import { initializeSafeThemeMode } from './lib/safeThemeMode'
import { installDisplayPerformanceTelemetry, markDisplayInteractive, markDisplayMilestone } from './lib/displayPerformance'
import { router } from './router'
import { installAppNavigation } from './lib/app-navigation'
import { installStreamDeckHandoffReceiver } from './lib/streamDeckHandoff'
import ErrorBoundary from './components/shared/ErrorBoundary'
import './theme/variables.css'
import './theme/reset.css'
import './theme/global.css'
import { isNativeCacheDocument, reportNativeCacheReady } from './lib/nativeCache'

installDisplayPerformanceTelemetry('application')
installAppNavigation(router.navigate)
installWindowOpenGuard()
installPwaLifecycleDiagnostics()
installStreamDeckHandoffReceiver(path => { void router.navigate(path) })

// The APK already carries its offline frontend. A PWA worker on its persistent
// loopback origin can outlive an APK upgrade and serve a different bundle.
const androidLocal = (window as Window & { __LUMIVERSE_ANDROID_LOCAL__?: boolean }).__LUMIVERSE_ANDROID_LOCAL__ === true
const workers = androidLocal ? undefined : navigator.serviceWorker
const buildId = androidLocal || isNativeCacheDocument() ? undefined : readFrontendBuildId()

if (buildId || workers) {
  const { request } = createForegroundSync(async (signal) => {
    if (workers) void checkForServiceWorkerUpdate()
    if (buildId) await checkFrontendBuild(buildId, signal)
  }, 5 * 60 * 1000, {
    foreground() {
      const androidActive = (window as Window & { __LUMIVERSE_ANDROID_ACTIVE__?: boolean }).__LUMIVERSE_ANDROID_ACTIVE__
      if (androidActive !== undefined) return androidActive
      const desktop = getDesktopPresence()
      return desktop ? desktop.visible && !desktop.minimized : isIOSForeground()
    },
    subscribe: subscribeIOSAppState,
  })
  // Recheck on every new socket, including the first connection after waking
  // a suspended page. The served build ID determines whether to reload.
  wsClient.on(WS_OPEN, request)
  window.addEventListener('focus', request)
  window.addEventListener('lumiverse:android-app-state', request)
  void subscribeDesktopPresence(request).catch(() => {})

  if (workers) {
    const onWorkerUpdate = buildId ? request : installServiceWorkerReload(
      workers, () => window.sessionStorage, () => window.location.reload(),
    )
    if (buildId) workers.addEventListener('controllerchange', request)
    registerSW({
      immediate: true,
      onNeedReload: onWorkerUpdate,
      onRegisteredSW(_swUrl, registration) {
        // Versioned pages can load the new bundle before the worker finishes
        // precaching it. Only the worker-driven fallback waits for installation.
        rememberRegistration(registration, { showUpdateOverlay: !buildId })
      },
    })
  }
}

// Navigate when a push notification is clicked (SW posts NAVIGATE message)
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (event.data?.type === 'NAVIGATE') {
    navigateFromNotification(window.location.href, event.data.url, path => { void router.navigate(path) })
  }
})

// ── Virtual-keyboard-aware viewport tracking ──
// The on-screen keyboard is the only thing that introduces a bottom inset, and
// it can only appear while an editable element is focused. iOS 26/27 ships a
// regression (WebKit #297779 / FB19889436) where visualViewport.height and
// .offsetTop stay STUCK after the keyboard is dismissed — so we must not infer
// "keyboard gone" from those numbers. We gate on focus state instead, and track
// the no-keyboard baseline as a per-orientation max so a stuck reduced height
// can never poison it.
const hasVirtualKeyboard = navigator.maxTouchPoints > 0
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
// Real soft keyboards are >150px tall in portrait, >100px in landscape. Treat
// anything below this floor as an iOS viewport glitch (the stuck ~24px
// residual), not a keyboard — prevents the input bar floating by a sliver.
const KEYBOARD_MIN_INSET = 80
// Hardware-keyboard focus on iPadOS can still show the compact input assistant
// / autocomplete pill. It's much smaller than a soft keyboard, but still
// occludes the bottom controls enough to trigger scroll bounce if ignored.
const IOS_PWA_ACCESSORY_MIN_INSET = 44
const isIOSStandalonePwa = (window.navigator as any).standalone === true && navigator.maxTouchPoints > 0
const isIOSStandaloneClient = isIOSStandalonePwa || getTauriMobilePlatform() === 'ios'

function isEditableElement(el: EventTarget | Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  )
}

// Source of truth for keyboard visibility — driven by focusin/focusout below,
// NOT by visualViewport deltas (which iOS 26/27 reports unreliably).
let keyboardOpen = false

// Per-orientation no-keyboard baseline = the MAX visual viewport height we've
// observed with the keyboard closed, in that orientation. We never shrink it:
// iOS 26/27 leaves visualViewport.height stuck at the keyboard-reduced value
// after a dismissal, so the live height while "closed" can't be trusted — only
// the largest genuine height we've seen. Keyed by orientation because the full
// height differs between portrait and landscape.
const initialFullHeight = window.visualViewport
  ? window.visualViewport.height * window.visualViewport.scale
  : window.innerHeight
const startedPortrait = window.matchMedia('(orientation: portrait)').matches
let basePortrait = startedPortrait ? initialFullHeight : 0
let baseLandscape = startedPortrait ? 0 : initialFullHeight
let nativeIOSHeight: number | undefined

function syncViewportVars() {
  const root = document.documentElement
  const viewport = window.visualViewport
  // Pinch zoom changes the visible region, not the app's layout size.
  // Normalize dimensions so zoom isn't mistaken for a keyboard opening.
  const scale = viewport?.scale ?? 1
  const zoomed = Math.abs(scale - 1) > 0.01
  const width = Math.round(viewport ? viewport.width * scale : window.innerWidth)
  const height = Math.round(viewport ? viewport.height * scale : window.innerHeight)
  const offsetTop = zoomed ? 0 : Math.round(viewport?.offsetTop ?? 0)
  const offsetLeft = zoomed ? 0 : Math.round(viewport?.offsetLeft ?? 0)

  const keyboardActive = hasVirtualKeyboard && keyboardOpen
  // Grow the baseline only from keyboard-closed readings — a closed viewport
  // can't be shorter than full, so this converges to the true height and locks.
  // Never grow it while the keyboard is up (that would bake a transient over-read
  // into the baseline and float the bar) and never shrink it (a stuck reduced
  // height after dismissal must not poison it). Use matchMedia for orientation,
  // not the viewport aspect ratio — a tall keyboard can make height < width.
  const isPortrait = window.matchMedia('(orientation: portrait)').matches
  let base = isPortrait ? basePortrait : baseLandscape
  if (!keyboardActive && height > base) base = height
  if (isPortrait) basePortrait = base
  else baseLandscape = base
  // Native bounds include safe areas and can shrink on an iPad window resize.
  // Do not let an older WebKit's shortened visual viewport become the full
  // height, or retain the previous window's maximum after resizing.
  const fullHeight = nativeIOSHeight ?? base

  // Standalone iOS composers prevent native focus scrolling, and the guard
  // below recovers real document scrolling. WebKit can still report transient
  // or stale offsetTop values; do not subtract those from keyboard clearance.
  const keyboardInsetBottom = computeViewportKeyboardInset({
    fullHeight,
    viewportHeight: height,
    offsetTop,
    keyboardActive,
    ignoreOffsetTop: isIOSStandaloneClient,
    keyboardMinInset: KEYBOARD_MIN_INSET,
    accessoryMinInset: isIOSStandaloneClient ? IOS_PWA_ACCESSORY_MIN_INSET : KEYBOARD_MIN_INSET,
  })
  const visibleViewport = computeVisibleViewport({
    fullHeight,
    viewportHeight: viewport?.height ?? window.innerHeight,
    offsetTop: viewport?.offsetTop ?? 0,
    scale,
    keyboardInsetBottom,
    isIOSStandaloneClient,
  })

  root.style.setProperty('--app-viewport-width', `${width}px`)
  root.style.setProperty('--app-viewport-height', `${Math.round(visibleViewport.height * scale)}px`)
  root.style.setProperty('--app-viewport-offset-top', `${zoomed ? 0 : Math.round(visibleViewport.offsetTop)}px`)
  root.style.setProperty('--app-viewport-offset-left', `${offsetLeft}px`)
  root.style.setProperty('--app-visual-viewport-width', `${Math.round(viewport?.width ?? window.innerWidth)}px`)
  root.style.setProperty('--app-visual-viewport-height', `${Math.round(visibleViewport.height)}px`)
  root.style.setProperty('--app-visual-viewport-offset-top', `${Math.round(visibleViewport.offsetTop)}px`)
  root.style.setProperty('--app-visual-viewport-offset-left', `${Math.round(viewport?.offsetLeft ?? 0)}px`)
  root.style.setProperty('--app-keyboard-inset-bottom', `${keyboardInsetBottom}px`)
  root.style.setProperty('--app-screen-height', `${Math.round(window.innerHeight)}px`)
  // Android resizes the WebView for chat, but fullscreen editors keep their
  // original frame and scroll the caret within the keyboard-visible portion.
  if (getTauriMobilePlatform() === 'android') {
    root.style.setProperty('--app-fullscreen-height', `${Math.round(base || height)}px`)
  }
  window.dispatchEvent(new Event(KEYBOARD_VIEWPORT_EVENT))
}

let viewportSyncFrame = 0

function scheduleViewportSync() {
  // Coalesce multiple resize notifications into one update per paint rather
  // than debouncing them. macOS emits a rapid stream while its native zoom
  // animation runs; cancelling the pending frame on every notification left
  // our viewport-dependent layouts at their old dimensions until the zoom
  // completed.
  if (viewportSyncFrame) return
  viewportSyncFrame = window.requestAnimationFrame(() => {
    viewportSyncFrame = 0
    syncViewportVars()
  })
}

subscribeIOSNativeViewport(height => {
  nativeIOSHeight = height
  scheduleViewportSync()
})

scheduleViewportSync()
window.addEventListener('resize', scheduleViewportSync, { passive: true })
window.addEventListener('orientationchange', () => {
  // Re-sync once the rotation settles. We deliberately do NOT force-recapture
  // the baseline here: rotation does not reliably dismiss the keyboard on iOS
  // 26/27, and capturing a keyboard-reduced height as the baseline was exactly
  // what left the bar unable to clear the keyboard after a rotation. The
  // focus-gated, self-healing baseline in syncViewportVars handles it instead.
  setTimeout(scheduleViewportSync, 300)
}, { passive: true })
window.visualViewport?.addEventListener('resize', scheduleViewportSync)
window.visualViewport?.addEventListener('scroll', scheduleViewportSync)

// ── Keyboard visibility tracking (focus-driven) ──
// Tie keyboard open/close to focus rather than viewport deltas. iOS fires
// focusout→focusin when moving between fields, so debounce the close and
// re-check document.activeElement before declaring the keyboard gone.
let keyboardBlurTimer = 0
document.addEventListener('focusin', (e) => {
  if (!isEditableElement(e.target)) return
  clearTimeout(keyboardBlurTimer)
  if (!keyboardOpen) {
    keyboardOpen = true
    scheduleViewportSync()
  }
}, { passive: true })
document.addEventListener('focusout', () => {
  clearTimeout(keyboardBlurTimer)
  keyboardBlurTimer = window.setTimeout(() => {
    if (isEditableElement(document.activeElement)) return
    keyboardOpen = false
    scheduleViewportSync()
  }, 120)
}, { passive: true })

// Composers and editors prevent native focus from panning the whole shell.
// Fields retain native caret placement; their scroll containers own revealing.
// Recover only real document scrolling, without resetting stale viewport offsets.
if (isIOSStandaloneClient) {
  installIOSEditableFocusScrollPrevention()
  installIOSKeyboardScrollGuard()
  installKeyboardFocusReveal()
}

// Flag standalone PWA mode for CSS targeting.
// Check both matchMedia (Chromium/Android) and navigator.standalone (iOS Safari)
// since iOS PWA shells may not advertise display-mode: standalone via CSS.
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches ||
  window.matchMedia('(display-mode: window-controls-overlay)').matches ||
  (window.navigator as any).standalone === true

if (isTauriMobile()) {
  document.documentElement.setAttribute('data-platform', getTauriMobilePlatform() || 'android')
} else if (/^Mac/.test(navigator.platform) && navigator.maxTouchPoints === 0) {
  document.documentElement.setAttribute('data-platform', 'macos')
} else if (/^Linux/.test(navigator.platform)) {
  document.documentElement.setAttribute('data-platform', 'linux')
}

// iPadOS can identify itself as macOS, so use both the iOS user-agent and
// touch-capable MacIntel checks. Mobile editor surfaces use this to reserve
// only the status-bar area without shrinking their full-screen frame.
if (isIOS) {
  document.documentElement.setAttribute('data-ios', '')
}

// Mark the native dashboard WebView for desktop-specific behavior. The Tauri
// window is frameless on every desktop platform, so the HTML titlebar owns its
// drag surface and window controls outside browser PWA display-mode queries.
if (hasTauriDesktopBridge()) {
  document.documentElement.setAttribute('data-tauri-desktop', '')
  if (new URLSearchParams(window.location.search).has('desktopWidgetExtension')) {
    document.documentElement.setAttribute('data-tauri-floating-widget', '')
  }
}

if (isStandalone) {
  document.documentElement.setAttribute('data-pwa', '')
  // Tag iOS/iPadOS PWAs separately — position:fixed + inset:0 triggers WebKit
  // bug #237961 (bottom gap with viewport-fit=cover). The standalone
  // media query now matches on iOS 16.4+, so we need an attribute to
  // exclude iOS from the Chromium-only position:fixed workaround.
  // Guard with maxTouchPoints > 0 to exclude macOS Safari "Add to Dock" apps,
  // which also set navigator.standalone but need the position:fixed sizing path.
  // (iOS/iPadOS: maxTouchPoints=5, macOS: maxTouchPoints=0)
  if ((window.navigator as any).standalone === true && navigator.maxTouchPoints > 0) {
    document.documentElement.setAttribute('data-ios-pwa', '')

    // Set the true physical screen height via JS. CSS env(safe-area-inset-top)
    // and viewport units are unreliable across iOS versions for sizing the
    // app shell. screen.height is the actual device screen in CSS pixels —
    // it never changes with keyboard, safe areas, or viewport-fit mode.
    const syncScreenHeight = () => {
      const isPortrait = window.matchMedia('(orientation: portrait)').matches
      const h = isPortrait ? screen.height : screen.width
      document.documentElement.style.setProperty('--ios-screen-height', `${h}px`)
    }
    syncScreenHeight()
    window.addEventListener('orientationchange', syncScreenHeight, { passive: true })
  }
}

// Add interactive-widget=resizes-content on non-WebKit browsers only.
// Safari/WebKit ignores this attribute, and its presence may interfere
// with viewport calculations on iOS/iPadOS PWAs. Detect WebKit by engine
// rather than device — iOS/iPadOS Safari now reports as macOS in the UA.
const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)

if (!isWebKit) {
  document.documentElement.setAttribute('data-resizes-content', '')
  const viewport = document.querySelector('meta[name="viewport"]')
  if (viewport) {
    viewport.setAttribute('content', viewport.getAttribute('content') + ', interactive-widget=resizes-content')
  }
}

// Always suppress the browser's page zoom. The optional desktop controller
// handles these same events when enabled; native page zoom breaks app layout.
document.addEventListener('gesturestart', (event) => event.preventDefault(), { passive: false })
document.addEventListener('gesturechange', (event) => event.preventDefault(), { passive: false })
document.addEventListener('touchmove', preventPageTouchZoom, { passive: false })

// Keep native desktop page zoom suppressed, including when the optional
// viewport zoom setting is off. The controller handles ctrl-wheel when on.
document.addEventListener('wheel', (e) => {
  if (e.ctrlKey) e.preventDefault()
}, { passive: false })

// ── iOS PWA: prevent overscroll snap-back and body scroll ──
// Two WebKit bugs cause scrolling issues in standalone mode:
// 1. Overscroll chaining — touching the boundary of a scroll container causes
//    the entire PWA to rubber-band, snapping back and making bottom content
//    in panels/modals unreachable.
// 2. Bug #240860 — body with overflow:hidden becomes scrollable when the
//    visual viewport is smaller than the layout viewport (keyboard open),
//    causing scroll containers to fight with body scroll.
// Fix: intercept finger swipes at document level, allowing scrolling inside
// containers but preventing page overscroll at their boundaries. Pencil input
// and small tap movements must retain native click/focus behavior.
if (isIOSStandalonePwa) {
  installIOSTouchScrollGuard()
}

// ── Mobile layout recovery after native popups / backgrounding ──
// iOS/Android can leave position:fixed/sticky elements shifted after system
// file pickers, share sheets, or backgrounding. Blur any focused editable
// control, reset every scroll path the browser may have panned, and re-sync
// viewport measurements so the app shell snaps back to the viewport.
if (navigator.maxTouchPoints > 0) {
  function blurActiveEditable() {
    if (isEditableElement(document.activeElement)) {
      ;(document.activeElement as HTMLElement).blur()
    }
  }

  function recoverMobileLayout() {
    blurActiveEditable()
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0)
    if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0
    if (document.body.scrollTop !== 0) document.body.scrollTop = 0
    scheduleViewportSync()
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) blurActiveEditable()
    else recoverMobileLayout()
  })

  window.addEventListener('pagehide', blurActiveEditable)
  window.addEventListener('pageshow', recoverMobileLayout)
  window.addEventListener('focus', recoverMobileLayout)
  // Allow code paths that know a system popup just closed (e.g. file inputs)
  // to request an explicit recovery even if no page-visibility event fired.
  window.addEventListener('lumiverse:recover-mobile-layout', recoverMobileLayout)
}

void Promise.all([initI18n(), initializeSafeThemeMode()]).then(() => {
  markDisplayMilestone('render-scheduled')
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary label="Application">
        <RouterProvider router={router} />
        <GuideReaderHost />
      </ErrorBoundary>
    </StrictMode>,
  )
  markDisplayInteractive()
  reportNativeCacheReady()
})
