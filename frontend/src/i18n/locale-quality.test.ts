import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeLocale, coveragePercent, hardFailures, loadLocale } from './audit'

const LOCALES = join(import.meta.dir, 'locales')

// Add a locale here when its translations reach full coverage.
const COMPLETE_LOCALES = new Set(['de', 'ko'])

const locales = new Set([
  ...COMPLETE_LOCALES,
  ...readdirSync(LOCALES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'en')
    .map((entry) => entry.name),
])

describe('i18n locale quality', () => {
  const english = loadLocale(LOCALES, 'en')

  test.each([...locales].sort())('%s locale coverage and string integrity', (locale) => {
    const report = analyzeLocale(locale, english, loadLocale(LOCALES, locale))
    const failures: string[] = []
    if (COMPLETE_LOCALES.has(locale)) {
      for (const key of report.missing.slice(0, 5)) failures.push(`${locale} missing ${key}`)
    }
    if (COMPLETE_LOCALES.has(locale) || report.missing.length === 0) {
      for (const key of report.empty.slice(0, 5)) failures.push(`${locale} empty ${key}`)
      for (const issue of report.placeholderMismatches.slice(0, 5)) failures.push(`${locale} placeholders ${issue.key}: ${issue.detail}`)
    }
    expect(failures).toEqual([])
  })

  test('an absent namespace is missing while malformed JSON fails the audit', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'lumiverse-locale-audit-'))
    try {
      const locale = join(fixture, 'it')
      mkdirSync(locale)
      writeFileSync(join(locale, 'common.json'), '{"hello":"Ciao"}')
      const source = { 'common:hello': 'Hello', 'modals:confirm': 'Confirm' }
      const report = analyzeLocale('it', source, loadLocale(fixture, 'it'))
      expect(report.missing).toEqual(['modals:confirm'])

      writeFileSync(join(locale, 'modals.json'), '{')
      expect(() => loadLocale(fixture, 'it')).toThrow('Invalid locale JSON in it/modals.json')
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  test('hard failures only count empty values and broken placeholders', () => {
    const english = { 'a.b': 'Hello {{name}}', 'a.c': 'Step {{count}} of {{total}}' }
    const target = { 'a.b': 'Hola {{name}}', 'a.c': 'Paso {{count}} de' }
    const report = analyzeLocale('es', english, target)
    expect(report.empty).toEqual([])
    expect(report.placeholderMismatches.map((issue) => issue.key)).toEqual(['a.c'])
    expect(hardFailures(report)).toBe(1)
  })

  test('detects english prose left in a translated locale, and ignores shared tokens', () => {
    const english = {
      'chat.greeting': 'Craft a character from your idea',
      'chat.brand': 'Loom',
      'chat.url': 'API URL',
      'chat.token': '{{count}} px',
    }
    const target = {
      'chat.greeting': 'Craft a character from your idea',
      'chat.brand': 'Loom',
      'chat.url': 'URL de API',
      'chat.token': '{{count}} px',
    }
    const report = analyzeLocale('es', english, target)
    expect(report.englishLeaks.map((issue) => issue.key)).toEqual(['chat.greeting'])
    expect(report.proseIdenticalToEnglish.map((issue) => issue.key)).toEqual(['chat.greeting'])
  })

  test('leaves brand names and example data alone', () => {
    const english = {
      'a.brand': 'Dream Weaver',
      'a.tags': '1girl, long brown hair, pink dress',
    }
    const report = analyzeLocale('de', english, { ...english })
    expect(report.englishLeaks).toEqual([])
    expect(report.proseIdenticalToEnglish).toEqual([])
  })

  test('detects a latin word glued onto translated text', () => {
    const english = { 'a.glue': 'Open a chat to view its memory graph' }
    const target = { 'a.glue': 'チャットを開いてメモリを表示graph' }
    const report = analyzeLocale('ja', english, target)
    expect(report.wrongScript.map((issue) => issue.key)).toEqual(['a.glue'])
  })

  test('reports coverage from missing keys and tolerates placeholders without letters', () => {
    const english = { 'a.one': 'One', 'a.two': 'Two' }
    const target = { 'a.one': '{{count}}' }
    const report = analyzeLocale('de', english, target)
    expect(coveragePercent(report)).toBe(50)
    expect(report.missing).toEqual(['a.two'])
    expect(report.englishLeaks).toEqual([])
  })
})
