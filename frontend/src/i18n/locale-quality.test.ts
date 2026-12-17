import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyzeLocale, coveragePercent, flatten, hardFailures } from './audit'

const LOCALES = join(import.meta.dir, 'locales')

function load(language: string, file: string): Record<string, string> {
  return flatten(JSON.parse(readFileSync(join(LOCALES, language, file), 'utf8')))
}

const englishFiles = readdirSync(join(LOCALES, 'en'))
  .filter((file) => file.endsWith('.json'))
  .sort()

const locales = readdirSync(LOCALES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'en')
  .map((entry) => entry.name)
  .sort()

// Report every locale that claims full coverage but still has emptiness or
// broken interpolation. A locale joins the enforced set the moment it reaches
// 100% key coverage, so partially translated locales stay green while the
// finished ones cannot regress.
describe('i18n locale quality', () => {
  test('every locale with full coverage has no empty values and no placeholder mismatches', () => {
    const failures: string[] = []
    for (const locale of locales) {
      let english: Record<string, string> = {}
      let target: Record<string, string> = {}
      for (const file of englishFiles) {
        for (const [key, value] of Object.entries(load('en', file))) english[`${file}:${key}`] = value
        try {
          for (const [key, value] of Object.entries(load(locale, file))) target[`${file}:${key}`] = value
        } catch {
          // missing namespace: coverage falls below 100% and the locale is skipped
        }
      }
      const report = analyzeLocale(locale, english, target)
      if (coveragePercent(report) < 100) continue
      for (const key of report.empty.slice(0, 5)) failures.push(`${locale} empty ${key}`)
      for (const issue of report.placeholderMismatches.slice(0, 5)) failures.push(`${locale} placeholders ${issue.key}: ${issue.detail}`)
    }
    expect(failures).toEqual([])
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
