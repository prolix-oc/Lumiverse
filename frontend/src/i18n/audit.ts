/**
 * Locale auditing shared by the `i18n-audit` script and its tests.
 *
 * Key coverage alone does not tell you whether a locale is finished: a value
 * can be present, non-empty, and still be the English string, a half-translated
 * sentence with an English tail, or the wrong script for the language. These
 * helpers turn those cases into data.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isBrandValue } from './brands'

const CJK = /[\u3040-\u30ff\u4e00-\u9fff]/
const HANGUL = /[\uac00-\ud7af\u1100-\u11ff]/
const LATIN = /[A-Za-z]/
const ASCII_WORD = /[A-Za-z]{2,}/
const PLACEHOLDER = /\{\{[^}]*\}\}|<\/?[A-Za-z0-9][^>]*>/g

export const CJK_LANGUAGES = new Set(['ja', 'zh', 'zh-TW'])
export const HANGUL_LANGUAGES = new Set(['ko'])

export type Issue = {
  key: string
  value: string
  english?: string
  detail?: string
}

export type LocaleReport = {
  language: string
  englishKeys: number
  total: number
  missing: string[]
  extra: string[]
  empty: string[]
  placeholderMismatches: Issue[]
  englishLeaks: Issue[]
  wrongScript: Issue[]
  proseIdenticalToEnglish: Issue[]
}

export function flatten(value: unknown, prefix = ''): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { [prefix]: String(value) }
  }
  const out: Record<string, string> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
      Object.assign(out, flatten(child, path))
    } else {
      out[path] = String(child)
    }
  }
  return out
}

/** Read the namespaces that exist. Surface invalid JSON and I/O errors. */
export function loadLocale(root: string, language: string): Record<string, string> {
  const directory = join(root, language)
  const values: Record<string, string> = {}
  const files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort()
  for (const file of files) {
    const source = readFileSync(join(directory, file), 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    } catch (cause) {
      throw new Error(`Invalid locale JSON in ${language}/${file}`, { cause })
    }
    const namespace = file.slice(0, -'.json'.length)
    for (const [key, value] of Object.entries(flatten(parsed))) {
      values[`${namespace}:${key}`] = value
    }
  }
  return values
}

export function placeholders(value: string): string[] {
  return (value.match(PLACEHOLDER) ?? []).map((token) => token.trim()).sort()
}

function asciiWords(value: string): number {
  return (value.replace(PLACEHOLDER, ' ').match(/[A-Za-z]{2,}/g) ?? []).length
}

export function hasLanguageScript(language: string, value: string): boolean {
  if (CJK_LANGUAGES.has(language)) return CJK.test(value) || HANGUL.test(value)
  if (HANGUL_LANGUAGES.has(language)) return HANGUL.test(value)
  return LATIN.test(value)
}

/** Comma-separated example data such as a booru tag list or a JSON snippet. */
export function isExampleValue(value: string): boolean {
  if ((value.match(/,/g) ?? []).length >= 2) return true
  return /^[[{]/.test(value.trim())
}

/** Text that reads as a sentence rather than a label, token, or brand name. */
export function looksProse(value: string): boolean {
  const stripped = value.replace(PLACEHOLDER, ' ').trim()
  if (asciiWords(stripped) < 2) return false
  return /\s/.test(stripped)
}

export function analyzeLocale(language: string, english: Record<string, string>, target: Record<string, string>): LocaleReport {
  const enKeys = Object.keys(english)
  const targetKeys = Object.keys(target)
  const missing = enKeys.filter((key) => !(key in target)).sort()
  const extra = targetKeys.filter((key) => !(key in english)).sort()
  const empty: string[] = []
  const placeholderMismatches: Issue[] = []
  const englishLeaks: Issue[] = []
  const wrongScript: Issue[] = []
  const proseIdenticalToEnglish: Issue[] = []

  for (const key of targetKeys) {
    const value = target[key]
    const source = english[key]
    if (!value.trim()) {
      empty.push(key)
      continue
    }

    if (source !== undefined) {
      const expected = placeholders(source)
      const actual = placeholders(value)
      if (expected.join('\u0000') !== actual.join('\u0000')) {
        placeholderMismatches.push({ key, value, english: source, detail: `${expected.join(' ')} -> ${actual.join(' ')}` })
      }
    }

    const identicalProse =
      source !== undefined &&
      value.trim() === source.trim() &&
      looksProse(source) &&
      !isBrandValue(value) &&
      !isExampleValue(value)
    if (identicalProse) {
      proseIdenticalToEnglish.push({ key, value, english: source })
      englishLeaks.push({ key, value, english: source })
      continue
    }

    if (!hasLanguageScript(language, value)) {
      // No characters of the locale's own script: either a pure token like
      // "API URL" (fine) or an untranslated English sentence (not fine).
      if (
        !isBrandValue(value) &&
        !isExampleValue(value) &&
        (looksProse(value) || (source !== undefined && looksProse(source) && ASCII_WORD.test(value)))
      ) {
        englishLeaks.push({ key, value, english: source })
        continue
      }
    }

    if (
      source !== undefined &&
      hasLanguageScript(language, value) &&
      /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]\s*[A-Za-z]{3,}/.test(value)
    ) {
      wrongScript.push({ key, value, english: source, detail: 'Latin word glued to local text' })
    }
  }

  return {
    language,
    englishKeys: enKeys.length,
    total: targetKeys.length,
    missing,
    extra,
    empty,
    placeholderMismatches,
    englishLeaks,
    wrongScript,
    proseIdenticalToEnglish,
  }
}

export function coveragePercent(report: LocaleReport): number {
  if (report.englishKeys === 0) return 100
  return ((report.englishKeys - report.missing.length) / report.englishKeys) * 100
}

/** Issues that are always bugs, regardless of language heuristics. */
export function hardFailures(report: LocaleReport): number {
  return report.empty.length + report.placeholderMismatches.length
}
