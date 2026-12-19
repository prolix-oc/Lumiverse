import { readAccountEpoch } from '@/lib/shared-read'

let resetLoadedFrontends: (() => void) | undefined

/** The loader registers only after it has been evaluated; store construction stays lazy. */
export function registerFrontendExtensionReset(reset: () => void): void {
  resetLoadedFrontends = reset
}

/** Tear down the outgoing account synchronously, before the store is cleared. */
export function resetFrontendExtensions(): void {
  resetLoadedFrontends?.()
}

// Store construction must not evaluate the extension UI graph: the loader and
// its native renderers consume the completed store. Lifecycle actions already
// await these operations, so load that graph only when it is needed.
export async function loadFrontendExtension(...args: Parameters<typeof import('./loader').loadFrontendExtension>) {
  const epoch = readAccountEpoch()
  const loader = await import('./loader')
  if (epoch !== readAccountEpoch()) return
  return loader.loadFrontendExtension(...args)
}

export async function unloadFrontendExtension(...args: Parameters<typeof import('./loader').unloadFrontendExtension>) {
  const epoch = readAccountEpoch()
  const loader = await import('./loader')
  if (epoch !== readAccountEpoch()) return
  return loader.unloadFrontendExtension(...args)
}
