import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { motion, LazyMotion, MotionConfig, domAnimation } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { Globe } from 'lucide-react'
import { useStore } from '@/store'
import { changeLoginLanguage } from '@/i18n'
import { UI_LANGUAGES, UI_LANGUAGE_NAMES, isUiLanguage } from '@/i18n/languages'
import { useUiLanguage } from '@/hooks/useUiLanguage'
import { ssoProvidersApi, type SsoLoginOption } from '@/api/sso-providers'
import { startSsoPopup } from '@/lib/ssoPopup'
import { isNativeIOS } from '@/lib/ios-native'
import LumiverseSpoolLogo from '@/components/shared/LumiverseSpoolLogo'
import styles from './LoginPage.module.css'
import clsx from 'clsx'

const LOGIN_FOCUS_RESIZED_VIEWPORT_SETTLE_DELAY = 160

const HolidayCardModal = lazy(() => import('@/components/modals/HolidayCardModal'))

function usesBrowserResizedKeyboardViewport(): boolean {
  const root = document.documentElement
  return root.hasAttribute('data-pwa') && root.hasAttribute('data-resizes-content')
}

export default function LoginPage() {
  const { t } = useTranslation('auth')
  const { t: tc, i18n } = useTranslation('common')
  useUiLanguage()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [ssoLoading, setSsoLoading] = useState<string | null>(null)
  const [ssoOptions, setSsoOptions] = useState<SsoLoginOption[]>([])
  const [focused, setFocused] = useState<string | null>(null)
  const [holidayCardOpen, setHolidayCardOpen] = useState(false)
  const [subtitleKey] = useState<'subtitleGoon' | 'subtitleLoom'>(() =>
    Math.random() < 0.076 ? 'subtitleGoon' : 'subtitleLoom',
  )
  const login = useStore((s) => s.login)
  const authError = useStore((s) => s.authError)
  const isAuthenticated = useStore((s) => s.isAuthenticated)
  const isAuthLoading = useStore((s) => s.isAuthLoading)
  const checkSession = useStore((s) => s.checkSession)
  const navigate = useNavigate()
  const formRef = useRef<HTMLFormElement>(null)
  const visibleError = error ?? authError
  const oauthAuthorization = (() => {
    const query = new URLSearchParams(window.location.search)
    return query.has('client_id') && query.has('sig')
  })()

  useEffect(() => {
    let cancelled = false
    ssoProvidersApi.loginOptions()
      .then((options) => { if (!cancelled) setSsoOptions(options) })
      .catch(() => { if (!cancelled) setSsoOptions([]) })
    return () => { cancelled = true }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setLoading(true)

    try {
      await login(username, password)
      // oauthProviderClient forwards the signed query and Better Auth resumes
      // the native authorization automatically when the session is created.
      // A local navigation here can race and overwrite its loopback redirect.
      if (!oauthAuthorization) navigate('/')
    } catch (err: any) {
      setError(err.message || t('loginFailed'))
    } finally {
      setLoading(false)
    }
  }

  const handleSsoSignIn = async (provider: SsoLoginOption) => {
    setError(null)
    setSsoLoading(provider.provider_id)
    try {
      if (oauthAuthorization) {
        // Keep the OAuth login in this system-browser window. Better Auth
        // retains the signed outer authorization context and returns directly
        // to the desktop loopback callback after the IdP signs the user in.
        const { url } = await ssoProvidersApi.getLoginUrl(provider.provider_id, '/')
        window.location.assign(url)
        return
      }
      const result = await startSsoPopup({ providerId: provider.provider_id, flow: 'login', returnTo: '/' })
      if (!result) return
      if (!result.ok) throw new Error(result.error || 'SSO authorization failed')
      await checkSession()
      navigate('/')
    } catch (err: any) {
      setError(err.message || `Failed to start ${provider.name} sign-in`)
      setSsoLoading(null)
    }
  }

  useEffect(() => {
    if (!isAuthenticated) {
      checkSession()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isAuthenticated && !oauthAuthorization) {
      navigate('/', { replace: true })
    }
  }, [isAuthenticated, navigate, oauthAuthorization])

  useEffect(() => {
    if (!focused) return
    const scrollFocusedInput = () => {
      formRef.current?.querySelector(`#${focused}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      })
    }

    // Chromium/Android PWAs already resize the layout viewport above the
    // software keyboard. Debounce that resize to one settled fallback instead
    // of scrolling during the animation and again at every legacy timer.
    if (usesBrowserResizedKeyboardViewport()) {
      let resizedViewportTimer = 0
      const scheduleSettledReveal = () => {
        clearTimeout(resizedViewportTimer)
        resizedViewportTimer = window.setTimeout(
          scrollFocusedInput,
          LOGIN_FOCUS_RESIZED_VIEWPORT_SETTLE_DELAY,
        )
      }

      scheduleSettledReveal()
      window.visualViewport?.addEventListener('resize', scheduleSettledReveal)
      return () => {
        clearTimeout(resizedViewportTimer)
        window.visualViewport?.removeEventListener('resize', scheduleSettledReveal)
      }
    }

    const timers = [100, 350, 650].map((delay) => setTimeout(scrollFocusedInput, delay))
    window.visualViewport?.addEventListener('resize', scrollFocusedInput)

    return () => {
      timers.forEach((timer) => clearTimeout(timer))
      window.visualViewport?.removeEventListener('resize', scrollFocusedInput)
    }
  }, [focused])

  if (isAuthLoading || isAuthenticated) {
    if (isNativeIOS()) return null
    return (
      <div className={styles.checking} role="status" aria-live="polite" aria-busy="true">
        <div className={styles.checkingSpinner} aria-label={t('checkingSession')} />
      </div>
    )
  }

  return (
    <LazyMotion features={domAnimation} strict={false}>
    <MotionConfig reducedMotion="user">
    <div className={styles.page}>
      <div className={styles.bg}>
        <div className={clsx(styles.bgGlow, styles.bgGlow1)} />
        <div className={clsx(styles.bgGlow, styles.bgGlow2)} />
        <div className={clsx(styles.bgGlow, styles.bgGlow3)} />
      </div>

      <div className={styles.grid} />

      <div className={styles.content}>
        <motion.div
          className={styles.logoBlock}
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className={styles.logoIcon}>
            <LumiverseSpoolLogo size={36} onHolidayTrigger={() => setHolidayCardOpen(true)} />
          </div>
          <h1 className={styles.logoTitle}>{tc('appName')}</h1>
          <p className={styles.logoSubtitle}>{t(subtitleKey)}</p>
        </motion.div>

        <motion.div
          className={styles.card}
          initial={{ opacity: 0, y: 20, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, delay: 0.15, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className={styles.cardHighlight} />

          <div className={styles.languagePicker}>
            <label htmlFor="lumiverse-login-language">
              <Globe size={16} aria-hidden="true" />
              {tc('language.label')}
            </label>
            <select
              id="lumiverse-login-language"
              value={isUiLanguage(i18n.language) ? i18n.language : 'en'}
              onChange={event => {
                void changeLoginLanguage(event.target.value, () => !useStore.getState().isAuthenticated)
                  .catch(error => console.error('[i18n] Failed to change login language:', error))
              }}
            >
              {UI_LANGUAGES.map(code => <option key={code} value={code}>{UI_LANGUAGE_NAMES[code]}</option>)}
            </select>
          </div>

          <form ref={formRef} className={styles.form} onSubmit={handleSubmit}>
            <motion.div
              className={styles.field}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.3 }}
            >
              <label className={styles.label} htmlFor="username">{t('username')}</label>
              <div className={clsx(styles.inputWrap, focused === 'username' && styles.inputWrapFocused)}>
                <input
                  id="username"
                  name="username"
                  className={clsx(styles.input, styles.inputLowercase)}
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase())}
                  onFocus={() => setFocused('username')}
                  onBlur={() => setFocused(null)}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoFocus
                  spellCheck={false}
                  enterKeyHint="next"
                  placeholder={t('usernamePlaceholder')}
                />
              </div>
            </motion.div>

            <motion.div
              className={styles.field}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.4 }}
            >
              <label className={styles.label} htmlFor="password">{t('password')}</label>
              <div className={clsx(styles.inputWrap, focused === 'password' && styles.inputWrapFocused)}>
                <input
                  id="password"
                  name="password"
                  className={styles.input}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onFocus={() => setFocused('password')}
                  onBlur={() => setFocused(null)}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  enterKeyHint="done"
                  placeholder={t('passwordPlaceholder')}
                />
              </div>
            </motion.div>

            <details className={styles.passwordRecovery}>
              <summary className={styles.passwordRecoveryToggle}>{t('forgotPassword')}</summary>
              <div className={styles.passwordRecoveryInstructions}>
                <p>{t('passwordRecovery.ownerOnly')}</p>
                <ol>
                  <li>{t('passwordRecovery.openTerminal')}</li>
                  <li>
                    {t('passwordRecovery.runCommand')}
                    <pre className={styles.passwordRecoveryCommand}><code>bun run reset-password</code></pre>
                  </li>
                  <li>{t('passwordRecovery.newPassword')}</li>
                  <li>{t('passwordRecovery.signIn')}</li>
                </ol>
                <p>{t('passwordRecovery.otherAccounts')}</p>
              </div>
            </details>

            {visibleError && (
              <motion.div
                className={styles.error}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                transition={{ duration: 0.2 }}
              >
                <div className={styles.errorInner}>{visibleError}</div>
              </motion.div>
            )}

            <motion.button
              type="submit"
              className={styles.submitBtn}
              disabled={loading || !username || !password}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.5 }}
              whileHover={{ scale: 1.015 }}
              whileTap={{ scale: 0.985 }}
            >
              {loading ? (
                <span className={styles.loadingState}>
                  <span className={styles.spinner} />
                  {t('signingIn')}
                </span>
              ) : (
                t('signIn')
              )}
            </motion.button>

            {ssoOptions.length > 0 && (
              <motion.div
                className={styles.ssoBlock}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: 0.58 }}
              >
                <div className={styles.ssoDivider}><span>or</span></div>
                <div className={styles.ssoList}>
                  {ssoOptions.map((provider) => (
                    <button
                      key={provider.provider_id}
                      type="button"
                      className={styles.ssoBtn}
                      disabled={!!ssoLoading}
                      onClick={() => handleSsoSignIn(provider)}
                    >
                      {ssoLoading === provider.provider_id ? (
                        <span className={styles.loadingState}><span className={styles.spinner} />Redirecting</span>
                      ) : (
                        `Continue with ${provider.name}`
                      )}
                    </button>
                  ))}
                </div>
              </motion.div>
            )}
          </form>
        </motion.div>

        <motion.p
          className={styles.footer}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.7 }}
        >
          {t('footer')}
        </motion.p>
      </div>
    </div>
    {holidayCardOpen && (
      <Suspense fallback={null}>
        <HolidayCardModal isOpen onClose={() => setHolidayCardOpen(false)} />
      </Suspense>
    )}
    </MotionConfig>

    </LazyMotion>
  )
}
