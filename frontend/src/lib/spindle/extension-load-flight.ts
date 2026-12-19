import { readAccountEpoch } from '@/lib/shared-read'

let currentExtensionLoad: Promise<void> | null = null
let currentAccountEpoch = -1

export function shareExtensionLoad(run: () => Promise<void>): Promise<void> {
  const epoch = readAccountEpoch()
  if (currentAccountEpoch === epoch && currentExtensionLoad) return currentExtensionLoad

  const load = run().finally(() => {
    if (currentExtensionLoad === load) currentExtensionLoad = null
  })
  currentExtensionLoad = load
  currentAccountEpoch = epoch
  return load
}
