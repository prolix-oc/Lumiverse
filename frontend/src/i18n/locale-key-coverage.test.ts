import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, existsSync } from 'fs'
import { join } from 'path'

const LOCALES_ROOT = join(import.meta.dir, 'locales')
const EN_DIR = join(LOCALES_ROOT, 'en')

/** Drawer tab ids that must have i18n entries (built-in DRAWER_TABS). */
const REQUIRED_DRAWER_TAB_IDS = [
  'profile',
  'presets',
  'loom',
  'weaver',
  'connections',
  'browser',
  'characters',
  'personas',
  'multiplayer',
  'lorebook',
  'cortex',
  'databank',
  'create',
  'prompt',
  'council',
  'summary',
  'worldinfo',
  'imagegen',
  'wallpaper',
  'regex',
  'branches',
  'theme',
  'spindle',
] as const

function leafKeyPaths(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return prefix ? [prefix] : []
  }
  const out: string[] = []
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${key}` : key
    out.push(...leafKeyPaths(child, next))
  }
  return out
}

function loadJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function enNamespaceFiles(): string[] {
  return readdirSync(EN_DIR).filter((name) => name.endsWith('.json')).sort()
}

function localeDirs(): string[] {
  return readdirSync(LOCALES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

function assertLeafKeyParity(enPath: string, otherPath: string, label: string) {
  const enKeys = new Set(leafKeyPaths(loadJson(enPath)))
  const otherKeys = new Set(leafKeyPaths(loadJson(otherPath)))
  const missing = [...enKeys].filter((key) => !otherKeys.has(key))
  const extra = [...otherKeys].filter((key) => !enKeys.has(key))
  expect({ label, missing: missing.slice(0, 15), extra: extra.slice(0, 15) }).toEqual({
    label,
    missing: [],
    extra: [],
  })
  expect(missing).toEqual([])
  expect(extra).toEqual([])
}

function leafValues(value: unknown, prefix = ''): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { [prefix]: String(value) }
  }
  const out: Record<string, string> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    Object.assign(out, leafValues(child, prefix ? `${prefix}.${key}` : key))
  }
  return out
}

function interpolationTokens(value: string): string[] {
  return (value.match(/\{\{[^}]*\}\}|<\/?[A-Za-z0-9][^>]*>/g) ?? []).sort()
}

describe('i18n locale key coverage', () => {
  const enFiles = enNamespaceFiles()

  test('favorite pinning controls are translated in every supported locale', () => {
    for (const lng of localeDirs()) {
      const settings = loadJson(join(LOCALES_ROOT, lng, 'settings.json')) as {
        display: { landing: Record<string, string> }
      }
      for (const key of ['pinFavorites', 'pinFavoritesHint']) {
        expect(typeof settings.display.landing[key], `${lng} ${key}`).toBe('string')
        expect(settings.display.landing[key].trim()).not.toBe('')
      }
    }
  })

  test('composer formatting controls are translated in every supported locale', () => {
    for (const lng of localeDirs()) {
      const settings = loadJson(join(LOCALES_ROOT, lng, 'settings.json')) as { chat: Record<string, string> }
      const chat = loadJson(join(LOCALES_ROOT, lng, 'chat.json')) as { input: { formatting: Record<string, string> } }
      for (const key of ['formattingBar', 'formattingBarHint']) {
        expect(settings.chat[key]?.trim(), `${lng} ${key}`).toBeTruthy()
      }
      for (const key of ['label', 'bold', 'italic', 'underline', 'quotes', 'singleQuotes', 'parentheses']) {
        expect(chat.input.formatting[key]?.trim(), `${lng} formatting ${key}`).toBeTruthy()
      }
    }
  })

  test('english locale has the expected namespace files', () => {
    expect(enFiles).toContain('panels.json')
    expect(enFiles).toContain('weaver.json')
    expect(enFiles).toContain('common.json')
  })

  test('every count key uses the _one/_other forms i18next resolves', () => {
    for (const lng of localeDirs()) {
      for (const file of enFiles) {
        const keys = leafKeyPaths(loadJson(join(LOCALES_ROOT, lng, file)))
        expect(keys.filter((key) => key.endsWith('_plural')), `${lng}/${file} legacy _plural keys`).toEqual([])
        const otherRoots = new Set(keys.filter((key) => key.endsWith('_other')).map((key) => key.slice(0, -'_other'.length)))
        for (const key of keys.filter((key) => key.endsWith('_one'))) {
          expect(otherRoots.has(key.slice(0, -'_one'.length)), `${lng}/${file} ${key} has no _other sibling`).toBe(true)
        }
      }
    }
  })

  test('de has every en namespace file with identical leaf keys (full German coverage)', () => {
    const deDir = join(LOCALES_ROOT, 'de')
    for (const file of enFiles) {
      const dePath = join(deDir, file)
      expect(existsSync(dePath), `de missing ${file}`).toBe(true)
      assertLeafKeyParity(join(EN_DIR, file), dePath, `de/${file}`)
    }
  })

  test('ja has every en namespace file with identical leaf keys, interpolation tokens, and no empty values', () => {
    const jaDir = join(LOCALES_ROOT, 'ja')
    for (const file of enFiles) {
      const jaPath = join(jaDir, file)
      expect(existsSync(jaPath), `ja missing ${file}`).toBe(true)
      assertLeafKeyParity(join(EN_DIR, file), jaPath, `ja/${file}`)
      const en = leafValues(loadJson(join(EN_DIR, file)))
      const ja = leafValues(loadJson(jaPath))
      for (const [key, value] of Object.entries(ja)) {
        expect(value.trim(), `empty ja value ${file}:${key}`).not.toBe('')
        expect(interpolationTokens(value), `ja interpolation tokens ${file}:${key}`).toEqual(interpolationTokens(en[key]))
      }
    }
  })

  test('panels.drawer covers weaver + multiplayer (Party) in every locale', () => {
    for (const lng of localeDirs()) {
      const panelsPath = join(LOCALES_ROOT, lng, 'panels.json')
      expect(existsSync(panelsPath), `${lng}/panels.json`).toBe(true)
      const panels = loadJson(panelsPath) as {
        drawer?: Record<string, unknown>
        multiplayerPanel?: unknown
      }
      expect(panels.drawer, `${lng} panels.drawer`).toBeTruthy()
      for (const tabId of REQUIRED_DRAWER_TAB_IDS) {
        expect(panels.drawer?.[tabId], `${lng} drawer.${tabId}`).toBeTruthy()
      }
      expect(panels.multiplayerPanel, `${lng} multiplayerPanel`).toBeTruthy()
    }
  })

  test('long-message collapse settings have complete keys in every locale', () => {
    const settings = (lng: string) => loadJson(join(LOCALES_ROOT, lng, 'settings.json')) as {
      display: { longMessages: Record<string, string> }
    }
    const expected = leafKeyPaths(settings('en').display.longMessages).sort()
    for (const lng of localeDirs()) {
      const section = settings(lng).display.longMessages
      expect(leafKeyPaths(section).sort(), `${lng} long-message settings`).toEqual(expected)
      for (const value of Object.values(section)) {
        expect(typeof value).toBe('string')
        expect(value.trim()).not.toBe('')
      }
    }
  })

  test('wallpaper controls and library have complete keys and interpolation variables in every locale', () => {
    const english = loadJson(join(EN_DIR, 'panels.json')) as Record<string, unknown>
    for (const lng of localeDirs()) {
      const panels = loadJson(join(LOCALES_ROOT, lng, 'panels.json')) as Record<string, unknown>
      for (const scope of ['wallpaperPanel', 'wallpaperLibrary']) {
        const expected = english[scope]
        const actual = panels[scope]
        const keys = leafKeyPaths(expected).sort()
        expect(leafKeyPaths(actual).sort(), `${lng}.${scope} keys`).toEqual(keys)
        for (const key of keys) {
          const valueAt = (value: unknown) => key.split('.').reduce((node: any, part) => node?.[part], value)
          const translation = valueAt(actual)
          expect(typeof translation, `${lng}.${scope}.${key}`).toBe('string')
          expect(translation.trim(), `${lng}.${scope}.${key} is empty`).not.toBe('')
          const variables = (value: string) => [...value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(match => match[1]).sort()
          expect(variables(translation), `${lng}.${scope}.${key} variables`).toEqual(variables(valueAt(expected)))
        }
      }
    }
  })
})
