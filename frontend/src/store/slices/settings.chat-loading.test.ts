import { afterEach, expect, mock, test } from 'bun:test'
import { reconcileSettingsUpdate, resetSettingsPersistence } from './settings'

afterEach(resetSettingsPersistence)

test('navigation bookmarks skip full settings hydration while account updates still reload', () => {
  const reload = mock(() => {})
  reconcileSettingsUpdate({ key: 'activeChatId', value: 'chat' }, reload)
  reconcileSettingsUpdate({ keys: ['activeChatId'] }, reload)
  expect(reload).toHaveBeenCalledTimes(0)
  reconcileSettingsUpdate({ key: 'activePersonaId', value: 'persona' }, reload)
  reconcileSettingsUpdate({ keys: ['activeChatId', 'activePersonaId'] }, reload)
  reconcileSettingsUpdate({}, reload)
  expect(reload).toHaveBeenCalledTimes(3)
})
