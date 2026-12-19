import { fileURLToPath } from 'node:url'
import { build } from '../../frontend/node_modules/esbuild/lib/main.js'

/** The production components in a standalone, fictional-data preview. */
export async function buildReviewPreview() {
  const frontend = fileURLToPath(new URL('../../frontend/', import.meta.url))
  const bundle = await build({
    absWorkingDir: frontend, outfile: 'year-in-review.js', bundle: true, write: false,
    format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
    stdin: { resolveDir: frontend, loader: 'tsx', contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import i18next from 'i18next'
      import { I18nextProvider, initReactI18next } from 'react-i18next'
      import YearInReviewSettings from './src/components/settings/YearInReviewSettings'
      import ReviewStory from './src/components/settings/year-in-review/ReviewStory'
      import { makeReviewDemo } from './src/components/settings/year-in-review/demo'
      import './src/theme/variables.css'
      import './src/theme/reset.css'
      const scale = Number(new URLSearchParams(window.location.search).get('scale'))
      if ([0.75, 1, 1.5].includes(scale)) document.documentElement.style.setProperty('--lumiverse-ui-scale', String(scale))
      const i18n = i18next.createInstance()
      void i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', initImmediate: false, resources: {}, interpolation: { escapeValue: false } })
      function demoData() {
        const data = makeReviewDemo(new Date().getFullYear())
        const tokens = Number(new URLSearchParams(window.location.search).get('tokens'))
        if (Number.isSafeInteger(tokens) && tokens > 0) {
          const multiplier = tokens / data.tokens.total
          data.tokens.monthly = data.tokens.monthly.map(value => Math.floor(value * multiplier))
          data.tokens.monthly[11] += tokens - data.tokens.monthly.reduce((sum, value) => sum + value, 0)
          data.tokens.input = Math.floor(data.tokens.input * multiplier)
          data.tokens.output = tokens - data.tokens.input
          data.tokens.total = tokens
          data.tokens.estimatedCost.usd = Math.round(data.tokens.estimatedCost.usd * multiplier * 100) / 100
          data.tokens.estimatedCost.uncachedUsd = Math.round(data.tokens.estimatedCost.uncachedUsd * multiplier * 100) / 100
          data.tokens.estimatedCost.byModel = data.tokens.estimatedCost.byModel.map(item => ({
            ...item,
            usd: Math.round(item.usd * multiplier * 100) / 100,
            tokens: Math.floor(item.tokens * multiplier),
          }))
        }
        return data
      }
      function Fixture() {
        const [data, setData] = useState(demoData)
        const [open, setOpen] = useState(true)
        window.reviewFixture = { setData, open: () => setOpen(true) }
        return <I18nextProvider i18n={i18n}>
          <main style={{ maxWidth: 960, margin: '0 auto', padding: '32px 20px', fontFamily: 'system-ui, sans-serif' }}>
            <p style={{ fontSize: 12, marginBottom: 24, color: '#bcb4d4' }}>Lumiverse · design preview · fictional statistics</p>
            <YearInReviewSettings />
          </main>
          {open && <ReviewStory data={data} demo onClose={() => setOpen(false)} />}
        </I18nextProvider>
      }
      createRoot(document.getElementById('root')).render(<Fixture />)

    ` },
  })
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
  return {
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Your year in Lumiverse · Preview</title><link rel="stylesheet" href="/review.css"></head><body style="background:#18151f;font-family:system-ui,sans-serif"><div id="root"></div><script src="/review.js"></script></body></html>',
    css, js,
  }
}
