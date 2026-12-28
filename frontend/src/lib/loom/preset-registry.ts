import { presetsApi } from '@/api/presets'
import { readAccountEpoch } from '@/lib/shared-read'
import { useStore } from '@/store'

export async function refreshLoomRegistry(): Promise<void> {
  const epoch = readAccountEpoch()
  while (epoch === readAccountEpoch()) {
    const previous = useStore.getState().loomRegistry
    const { data } = await presetsApi.listRegistryAll({ provider: 'loom' })
    if (epoch !== readAccountEpoch()) return
    // WebSocket notifications can update the registry during pagination. Read
    // again before replacing that live state with an older snapshot.
    if (useStore.getState().loomRegistry !== previous) continue
    useStore.getState().setLoomRegistry(Object.fromEntries(
      data.map(preset => [preset.id, {
        name: preset.name,
        blockCount: preset.block_count,
        coverUrl: preset.cover_url ?? null,
        updatedAt: preset.updated_at,
        cacheRevision: preset.cache_revision,
        isDefault: false,
      }]),
    ))
    return
  }
}
