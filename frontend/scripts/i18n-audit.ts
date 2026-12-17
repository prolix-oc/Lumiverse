#!/usr/bin/env bun
/**
 * Reports how finished each locale really is, beyond key coverage.
 *
 *   bun run scripts/i18n-audit.ts                # every locale
 *   bun run scripts/i18n-audit.ts fr zh          # named locales
 *   bun run scripts/i18n-audit.ts fr --examples=5
 *   bun run scripts/i18n-audit.ts fr --strict    # exit 1 on hard failures
 *   bun run scripts/i18n-audit.ts fr --require-full
 *
 * Hard failures (empty values, placeholder mismatches, English paragraphs in a
 * non-English locale) are bugs. English prose and identical-to-English values
 * are reported separately because brands and tokens are legitimately shared.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyzeLocale, coveragePercent, flatten, hardFailures, type LocaleReport } from '../src/i18n/audit'

const LOCALES = join(import.meta.dir, '..', 'src', 'i18n', 'locales')
const args = process.argv.slice(2)
const locales = args.filter((arg) => !arg.startsWith('--'))
const flags = new Set(args.filter((arg) => arg.startsWith('--')))
const exampleCount = Number(args.find((arg) => arg.startsWith('--examples='))?.split('=')[1] ?? 3)

const englishFiles = readdirSync(join(LOCALES, 'en')).filter((file) => file.endsWith('.json')).sort()
const availableLocales = readdirSync(LOCALES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'en')
  .map((entry) => entry.name)
  .sort()
const targets = locales.length ? locales : availableLocales

for (const locale of targets.filter((name) => name !== 'en')) {
  if (!availableLocales.includes(locale)) {
    console.error(`unknown locale ${locale}; available: ${availableLocales.join(', ')}`)
    process.exit(2)
  }
}

function load(language: string, file: string): Record<string, string> {
  const path = join(LOCALES, language, file)
  return flatten(JSON.parse(readFileSync(path, 'utf8')))
}

const reports: LocaleReport[] = []
for (const locale of targets.filter((name) => name !== 'en')) {
  let english: Record<string, string> = {}
  let target: Record<string, string> = {}
  for (const file of englishFiles) {
    const en = load('en', file)
    english = { ...english, ...prefixKeys(file, en) }
    try {
      target = { ...target, ...prefixKeys(file, load(locale, file)) }
    } catch {
      // Missing namespace: every key in it counts as missing below.
    }
  }
  reports.push(analyzeLocale(locale, english, target))
}

for (const report of reports) {
  const pct = coveragePercent(report)
  console.log(
    `${report.language.padEnd(6)} ${String(report.total).padStart(5)}/${report.englishKeys} keys (${pct.toFixed(1)}%)` +
      `  missing=${report.missing.length} extra=${report.extra.length} empty=${report.empty.length}` +
      `  placeholders=${report.placeholderMismatches.length} english-prose=${report.englishLeaks.length}` +
      `  glue=${report.wrongScript.length} identical-prose=${report.proseIdenticalToEnglish.length}`,
  )
}

if (args.some((arg) => arg.startsWith('--examples'))) {
  for (const report of reports) {
    const groups: [string, { key: string; value: string; english?: string }[]][] = [
      ['placeholder mismatch', report.placeholderMismatches],
      ['english prose', report.englishLeaks],
      ['glued latin', report.wrongScript],
      ['identical to english', report.proseIdenticalToEnglish],
    ]
    for (const [label, rows] of groups) {
      for (const row of rows.slice(0, exampleCount)) {
        console.log(`  ${report.language} ${label}: ${row.key}`)
        console.log(`    ${row.value.slice(0, 140)}`)
        if (row.english) console.log(`    en: ${row.english.slice(0, 140)}`)
      }
    }
  }
}

if (flags.has('--json')) {
  console.log(JSON.stringify(reports, null, 2))
}

const failed = reports.filter((report) => hardFailures(report) > 0 || (flags.has('--require-full') && report.missing.length > 0))
if (flags.has('--strict') && failed.length > 0) {
  console.error(`strict audit failed for: ${failed.map((report) => report.language).join(', ')}`)
  process.exit(1)
}

function prefixKeys(file: string, values: Record<string, string>): Record<string, string> {
  const namespace = file.replace(/\.json$/, '')
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(values)) out[`${namespace}:${key}`] = value
  return out
}
