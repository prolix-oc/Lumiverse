import { expect, test } from 'bun:test'
import { createInstance } from 'i18next'
import englishModals from './locales/en/modals.json'
import italianModals from './locales/it/modals.json'

const COUNT_KEYS = [
  'regexImport.importedCount',
  'regexImport.errorsDuringImport',
  'manageChats.chatCount',
  'manageChats.bulkImported',
  'manageChats.bulkImportedWithSuffix',
  'manageChats.speakerFallback',
  'globalAddons.addonCount',
  'regexEditor.matchCount',
  'chatPicker.chatCount',
  'chatPicker.messageCount',
  'manageChats.groupChatLabel',
  'bulkImport.filesSelected',
  'greetingPicker.count',
]

function resolvePath(node: unknown, path: string): string {
  return path.split('.').reduce<unknown>((current, part) => (current as Record<string, unknown>)?.[part], node) as string
}

function fill(template: string, count: number): string {
  return template.replaceAll('{{count}}', String(count)).replaceAll('{{suffix}}', '')
}

function instance(lng: 'en' | 'it', resources: Record<'en' | 'it', typeof englishModals>) {
  const i18n = createInstance()
  return i18n
    .init({
      lng,
      fallbackLng: 'en',
      load: 'currentOnly',
      ns: ['modals'],
      defaultNS: 'modals',
      resources: { en: { modals: resources.en }, it: { modals: resources.it } },
    })
    .then(() => i18n)
}

const resources = { en: englishModals, it: italianModals }

test('Italian modal counts render their singular and plural forms', async () => {
  const i18n = await instance('it', resources)
  for (const key of COUNT_KEYS) {
    expect(i18n.t(key, { count: 1, suffix: '' }), `${key} @1`).toBe(fill(resolvePath(italianModals, `${key}_one`), 1))
    expect(i18n.t(key, { count: 2, suffix: '' }), `${key} @2`).toBe(fill(resolvePath(italianModals, `${key}_other`), 2))
    expect(i18n.t(key, { count: 7, suffix: '' }), `${key} @7`).toBe(fill(resolvePath(italianModals, `${key}_other`), 7))
  }
})

test('English modal counts render their singular and plural forms', async () => {
  const i18n = await instance('en', resources)
  for (const key of COUNT_KEYS) {
    expect(i18n.t(key, { count: 1, suffix: '' }), `${key} @1`).toBe(fill(resolvePath(englishModals, `${key}_one`), 1))
    expect(i18n.t(key, { count: 2, suffix: '' }), `${key} @2`).toBe(fill(resolvePath(englishModals, `${key}_other`), 2))
  }
})
