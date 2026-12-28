/// <reference types="bun-types" />

import { afterEach, expect, mock, test } from 'bun:test'
import { presetsApi } from '@/api/presets'
import { settingsApi } from '@/api/settings'
import { transitionActiveLoomPreset } from '@/lib/loom/preset-selection-coordinator'
import { flushSettingsNow, hasUnsavedSettings, resetSettingsPersistence } from './slices/settings'

// The real client wants a page address as soon as it is loaded.
mock.module('@/api/auth', () => ({}))
const { useStore } = await import('./index')

const original = { getAll: settingsApi.getAll, putMany: settingsApi.putMany, getPreset: presetsApi.get }

afterEach(() => {
  resetSettingsPersistence()
  Object.assign(settingsApi, { getAll: original.getAll, putMany: original.putMany })
  presetsApi.get = original.getPreset
  useStore.setState({ activeLoomPresetId: null })
})

test('a preset read from the saved settings is shown without saving it again, a chosen one is saved', async () => {
  const saved: unknown[] = []
  settingsApi.getAll = async () => [
    { key: 'uiLanguage', value: 'en', updated_at: 1 },
    { key: 'activeLoomPresetId', value: 'from-elsewhere', updated_at: 1 },
  ]
  settingsApi.putMany = async values => {
    if ('activeLoomPresetId' in values) saved.push(values.activeLoomPresetId)
    return []
  }
  presetsApi.get = async id => ({
    id, name: id, provider: 'loom', engine: 'classic', parameters: {}, prompt_order: [], prompts: {}, metadata: {},
    created_at: 1, updated_at: 1,
  }) as unknown as Awaited<ReturnType<typeof presetsApi.get>>

  await useStore.getState().loadSettings()
  if (hasUnsavedSettings()) await flushSettingsNow()
  expect(useStore.getState().activeLoomPresetId).toBe('from-elsewhere')
  expect(saved).toEqual([])

  await transitionActiveLoomPreset('chosen-here')
  await flushSettingsNow()
  expect(useStore.getState().activeLoomPresetId).toBe('chosen-here')
  expect(saved).toEqual(['chosen-here'])
})
