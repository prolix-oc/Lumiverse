// Shared by the runner and both start scripts. Resolve from the selected
// frontend directory, including custom paths and nested package layouts.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const phase = process.argv[2] ?? 'all'
if (!['auth', 'build', 'all'].includes(phase)) throw new Error(`Unknown frontend dependency probe: ${phase}`)
const requireFrontend = createRequire(resolve(process.cwd(), 'package.json'))
const load = name => import(pathToFileURL(requireFrontend.resolve(name)).href)

if (phase === 'auth' || phase === 'all') await load('@better-auth/oauth-provider/client')
if (phase === 'build' || phase === 'all') {
  await load('vite')
  await load('vite-plugin-pwa')
  // PWA loads Workbox lazily. Loading the plugin alone misses missing files
  // such as Workbox's nested @apideck/better-ajv-errors dependency.
  createRequire(requireFrontend.resolve('vite-plugin-pwa'))('workbox-build')
}
