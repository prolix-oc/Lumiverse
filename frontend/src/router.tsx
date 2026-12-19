import { lazy, Suspense } from 'react'
import { Spinner } from './components/shared/Spinner'
import { createBrowserRouter, Navigate, Outlet, useLocation, useParams } from 'react-router'
import { MotionConfig } from 'motion/react'
import App from './App'
import { chatHistoryPath } from './lib/chatHistoryPath'
import { restoreFrontendUpdateUrl } from './lib/frontendUpdate'
import DesktopPwaTitlebar from './components/shared/DesktopPwaTitlebar'
import ConnectionLostOverlay from './components/shared/ConnectionLostOverlay'
import { isDesktopFloatingWidgetWindow } from './lib/desktop-floating-widget'
import { useStore } from './store'
import { useCharacterWidgets } from './hooks/useCharacterWidgets'

const LandingPage = lazy(() => import('./components/landing/LandingPage'))
const ChatView = lazy(() => import('./components/chat/ChatView'))
const CharacterBrowser = lazy(() => import('./components/panels/CharacterBrowser'))
const CharacterProfile = lazy(() => import('./components/panels/CharacterProfile'))
const SearchPage = lazy(() => import('./components/search/SearchPage'))
const LoginPage = lazy(() => import('./components/auth/LoginPage'))
const SsoCompletePage = lazy(() => import('./components/auth/SsoCompletePage'))
const OAuthConsentPage = lazy(() => import('./components/auth/OAuthConsentPage'))
const StreamDeckHandoffPage = lazy(() => import('./components/StreamDeckHandoffPage'))
const WidgetCharacterPage = lazy(() => import('./components/WidgetCharacterPage'))

function LegacyMessageLink() {
  const { chatId, messageId } = useParams()
  const { state } = useLocation()
  return <Navigate replace to={chatHistoryPath(chatId!, messageId)} state={state} />
}

function WindowShell() {
  useCharacterWidgets(useStore(s => s.isAuthenticated ? s.user?.id ?? null : s.isAuthLoading ? undefined : null))
  const floatingWidget = isDesktopFloatingWidgetWindow()
  return (
    <>
      {!floatingWidget && <DesktopPwaTitlebar />}
      <Suspense fallback={<Spinner />}><Outlet /></Suspense>
      {!floatingWidget && (
        <MotionConfig reducedMotion="user">
          <ConnectionLostOverlay />
        </MotionConfig>
      )}
    </>
  )
}

const routes = [
  {
    element: <WindowShell />,
    children: [
      {
        path: '/login',
        element: <LoginPage />,
      },
      {
        path: '/sso-complete',
        element: <SsoCompletePage />,
      },
      {
        path: '/oauth/consent',
        element: <OAuthConsentPage />,
      },
      {
        path: '/stream-deck/open/chat/:chatId',
        element: <StreamDeckHandoffPage />,
      },
      {
        path: '/',
        element: <App />,
        children: [
          { index: true, element: <LandingPage /> },
          { path: 'chat/:chatId', element: <ChatView /> },
          { path: 'chat/:chatId/history/:messageId', element: <LegacyMessageLink /> },
          { path: 'characters', element: <CharacterBrowser /> },
          { path: 'search', element: <SearchPage /> },
          { path: 'characters/:id', element: <CharacterProfile /> },
          { path: 'widget/character/:id', element: <WidgetCharacterPage /> },
        ],
      },
    ],
  },
]

restoreFrontendUpdateUrl()
export const router = createBrowserRouter(routes)
