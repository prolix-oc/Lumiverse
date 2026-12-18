import { expect, test } from 'bun:test'
import { createInstance } from 'i18next'
import englishModals from './locales/en/modals.json'
import italianModals from './locales/it/modals.json'

test('Italian modal counts resolve their singular and plural forms', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'it',
    fallbackLng: 'en',
    load: 'currentOnly',
    ns: ['modals'],
    defaultNS: 'modals',
    resources: {
      en: { modals: englishModals },
      it: { modals: italianModals },
    },
  })

  const keys = [
    'regexImport.importedCount',
    'regexImport.errorsDuringImport',
    'manageChats.chatCount',
    'manageChats.bulkImported',
    'manageChats.bulkImportedWithSuffix',
    'manageChats.speakerFallback',
    'globalAddons.addonCount',
    'regexEditor.matchCount',
  ]
  for (const key of keys) {
    const options = { suffix: ' Details', returnDetails: true } as const
    expect(i18n.t(key, { ...options, count: 1 })).toMatchObject({
      usedLng: 'it',
      exactUsedKey: `${key}_one`,
    })
    expect(i18n.t(key, { ...options, count: 2 })).toMatchObject({
      usedLng: 'it',
      exactUsedKey: `${key}_other`,
    })
  }
})
