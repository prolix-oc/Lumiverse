import { afterEach, describe, expect, test } from 'bun:test'
import type { AppStore } from '@/types/store'
import { createSettingsSlice, resetSettingsPersistence } from './settings'

function store(): AppStore {
  const state = {} as AppStore
  const set = (value: Partial<AppStore> | ((current: AppStore) => Partial<AppStore>)) =>
    Object.assign(state, typeof value === 'function' ? value(state) : value)
  Object.assign(state, createSettingsSlice(set as never, () => state, {} as never))
  return state
}
afterEach(resetSettingsPersistence)

describe('custom spoken TTS tags', () => {
  test('defaults to no custom tags', () => {
    expect(store().voiceSettings.ttsProseTags).toEqual([])
  })

  test('stores normalized, de-duplicated names and leaves other voice settings alone', () => {
    const app = store()
    app.setVoiceSettings({ ttsProseTags: ['Speech', '<speech>', 'span', 'not valid', 'inner-voice'] })
    expect(app.voiceSettings.ttsProseTags).toEqual(['speech', 'inner-voice'])
    expect(app.voiceSettings.speechDetectionRules.quoted).toBe('speech')
    app.setVoiceSettings({ ttsSpeed: 1.5 })
    expect(app.voiceSettings.ttsProseTags).toEqual(['speech', 'inner-voice'])
    app.setVoiceSettings({ ttsProseTags: [] })
    expect(app.voiceSettings.ttsProseTags).toEqual([])
  })
})

describe('ignored TTS tags', () => {
  test('defaults to no ignored tags', () => {
    expect(store().voiceSettings.ttsIgnoredTags).toEqual([])
  })

  test('stores normalized, de-duplicated names and leaves other voice settings alone', () => {
    const app = store()
    app.setVoiceSettings({ ttsIgnoredTags: ['[[Internal_States]]', 'internal_states', 'state:world', 'not valid'] })
    expect(app.voiceSettings.ttsIgnoredTags).toEqual(['internal_states', 'state'])
    expect(app.voiceSettings.speechDetectionRules.quoted).toBe('speech')
    app.setVoiceSettings({ ttsSpeed: 1.5 })
    expect(app.voiceSettings.ttsIgnoredTags).toEqual(['internal_states', 'state'])
    app.setVoiceSettings({ ttsIgnoredTags: [] })
    expect(app.voiceSettings.ttsIgnoredTags).toEqual([])
  })
})

describe('Whistle voice preferences', () => {
  test('selects automatic detection when the previous provider language is unsupported', () => {
    const app = store()
    app.voiceSettings.sttLanguage = 'ja-JP'
    app.voiceSettings.sttConnectionId = 'remote'
    app.setVoiceSettings({ sttProvider: 'whistle' })
    expect(app.voiceSettings.sttLanguage).toBe('auto')
    expect(app.voiceSettings.sttConnectionId).toBeNull()
    expect(app.voiceSettings.sttProvider).toBe('whistle')
  })

  test('preserves supported language choices across providers', () => {
    const app = store()
    app.voiceSettings.sttLanguage = 'fr-FR'
    app.setVoiceSettings({ sttProvider: 'whistle' })
    expect(app.voiceSettings.sttLanguage).toBe('fr')
    app.setVoiceSettings({ sttProvider: 'webspeech' })
    expect(app.voiceSettings.sttLanguage).toBe('fr-FR')
  })

  test('returns to a valid browser locale from automatic language detection', () => {
    const app = store()
    app.setVoiceSettings({ sttProvider: 'whistle', sttLanguage: 'auto' })
    app.setVoiceSettings({ sttProvider: 'connection' })
    expect(app.voiceSettings.sttLanguage).toBe('en-US')
  })
})
