# Frontend Assets

Serve build chunks, models, audio, fonts, and other files from your extension repository without bundling them into the entry module or streaming them through the backend worker.

Feature-detect the API on older hosts:

```ts
if (ctx.assets && (ctx.host.capabilities['frontend-assets-v1'] ?? 0) >= 1) {
  const url = ctx.assets.url('models/body.glb')
  const response = await fetch(url)
}
```

## Manifest

Assets are served from a directory relative to the extension repository root. If `frontend_assets_dir` is omitted, it defaults to the directory containing `entry_frontend` (usually `dist/`):

```json
{
  "entry_frontend": "dist/frontend.js",
  "entry_frontend_widget": "dist/widget.js",
  "frontend_assets_dir": "dist"
}
```

All requested paths are resolved inside this directory. Hidden or symlinked asset roots, symlinks inside the tree, dot-prefixed files/directories, `..` paths, absolute paths, and backslashes are rejected. The default `dist/` directory exposes every non-hidden file in it (including backend bundles and source maps) to any user who can see the extension; use a dedicated `frontend_assets_dir` if you need to narrow that. Do not place credentials or other secrets in the asset directory.

## API

### `ctx.assets.url(relativePath)`

Returns a versioned, same-origin URL for a file under the frontend asset directory:

```ts
const modelUrl = ctx.assets.url('models/body.glb')
const response = await fetch(modelUrl)
const bytes = await response.arrayBuffer()
```

Paths are slash-separated and relative to the asset directory. A leading `./` is accepted; empty segments, `.`/`..` segments, hidden segments, absolute paths, and backslashes throw. When the host has an asset fingerprint, the URL puts the version in the path (`/frontend-assets-v/<version>/...`) and is served with immutable caching. Path versioning means relative chunk imports inherit the version, so updating an extension cannot reuse stale modules from the browser's module map. Unversioned URLs revalidate through the ETag.

Use the returned URL with `fetch()`, `<img>`, `<audio>`, `<link>`, or `@font-face`.

### `ctx.assets.loadModule(relativePath)`

Imports an ES module from the asset directory and resolves with its module namespace:

```ts
const body3d = await ctx.assets.loadModule<typeof import('./body3d')>('body3d.js')
```

Because the module is imported from the authenticated asset URL, relative `import()` and static chunk imports inside it resolve under the same asset directory. This is the supported path for code-split builds. The promise rejects if the extension frontend unloads while the module is loading.

## Entry modules and code splitting

When `entry_frontend` (or `entry_frontend_widget`) is inside the frontend asset directory, the host loads the entry itself from the asset route instead of creating a `blob:` URL. Relative imports emitted by Bun or Vite splitting therefore resolve to sibling chunks:

```ts
// dist/frontend.js (emitted by a split build)
import { setupBody3D } from './chunks/body3d.js'

export function setup(ctx) {
  // chunks/body3d.js is fetched from
  // /api/v1/spindle/<extensionId>/frontend-assets-v/<version>/chunks/body3d.js
  void setupBody3D
}
```

Extensions that place the entry outside a declared `frontend_assets_dir` keep the legacy blob-entry loader; they can still use `ctx.assets.url()` and `ctx.assets.loadModule()`.

## Caching and safety

- The route is session-authenticated and only serves extensions visible to the current viewer.
- JavaScript assets (`.js`, `.mjs`, `.cjs`) are scanned with the same frontend capability checks as `entry_frontend`; blocked files return `400` before any `304` conditional response.
- Non-JavaScript responses carry a restrictive `Content-Security-Policy` and `X-Content-Type-Options: nosniff`.
- `entry_frontend`, `entry_frontend_widget`, and `entry_backend` must be regular non-hidden files inside the repository; symlinked or hidden entries are rejected.
- Directory fingerprints are bounded and cached briefly, then invalidated on install/update/build/remove.
- Serving an asset never exposes its absolute filesystem path in the manifest or response.
