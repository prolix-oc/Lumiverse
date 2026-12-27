import { expect, mock, spyOn, test } from 'bun:test'
import { presetsApi } from '@/api/presets'
import type { PaginatedResult, PresetRegistryItem } from '@/types/api'

mock.module('@/api/auth', () => ({}))
const { useStore } = await import('@/store')
const { refreshLoomRegistry } = await import('./preset-registry')

test('an older registry response cannot erase a preset announced during the request', async () => {
  const original = useStore.getState()
  const announced: PresetRegistryItem = {
    id: 'created-elsewhere', name: 'New preset', provider: 'loom', block_count: 2, updated_at: 1,
  }
  let finishFirstRead!: (page: PaginatedResult<PresetRegistryItem>) => void
  const firstRead = new Promise<PaginatedResult<PresetRegistryItem>>(resolve => { finishFirstRead = resolve })
  const read = spyOn(presetsApi, 'listRegistryAll')
    .mockReturnValueOnce(firstRead)
    .mockResolvedValueOnce({ data: [announced], total: 1, offset: 0, limit: 1 })

  try {
    useStore.setState({ loomRegistry: {}, loomRegistryLoaded: false })
    const refreshing = refreshLoomRegistry()
    useStore.setState({ loomRegistry: {
      [announced.id]: {
        name: announced.name, blockCount: 2, coverUrl: null, updatedAt: 1, isDefault: false,
      },
    } })
    finishFirstRead({ data: [], total: 0, offset: 0, limit: 0 })
    await refreshing

    expect(read).toHaveBeenCalledTimes(2)
    expect(useStore.getState().loomRegistry[announced.id]?.blockCount).toBe(2)
    expect(useStore.getState().loomRegistryLoaded).toBe(true)
  } finally {
    read.mockRestore()
    useStore.setState({ loomRegistry: original.loomRegistry, loomRegistryLoaded: original.loomRegistryLoaded })
  }
})
