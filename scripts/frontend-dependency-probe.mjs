// Shared by the runner and both start scripts. Resolve from the selected
// frontend directory, including custom paths and nested package layouts.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const phase = process.argv[2] ?? 'all'
if (!['auth', 'build', 'all'].includes(phase)) throw new Error(`Unknown frontend dependency probe: ${phase}`)
// Node callers enable --experimental-import-meta-resolve for the parent URL;
// Bun supports it directly. Keep import conditions identical to Vite's config.
const frontendPath = resolve(process.cwd(), 'package.json')
// Bun's parent argument accepts a filesystem path. A percent-encoded file URL
// there misresolves directories containing spaces; Node expects the URL.
const frontendParent = globalThis.Bun ? frontendPath : pathToFileURL(frontendPath).href
const resolveFrontend = name => import.meta.resolve(name, frontendParent)
const load = name => import(resolveFrontend(name))

if (phase === 'auth' || phase === 'all') await load('@better-auth/oauth-provider/client')
if (phase === 'build' || phase === 'all') {
  await load('vite')
  await load('vite-plugin-pwa')
  // PWA loads Workbox lazily. Loading the plugin alone misses missing files
  // such as Workbox's nested @apideck/better-ajv-errors dependency.
  createRequire(resolveFrontend('vite-plugin-pwa'))('workbox-build')
}
