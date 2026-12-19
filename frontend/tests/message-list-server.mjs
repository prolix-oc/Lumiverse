import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

// Optionally compare an isolated install without touching the project's lockfile.
export async function startMessageListServer() {
  const candidate = process.env.RESIZE_VIRTUAL_PATH
  const frontend = fileURLToPath(new URL('../', import.meta.url))
  const server = await createServer({
    configFile: false, root: frontend, appType: 'custom', logLevel: 'warn', plugins: [react()],
    cacheDir: candidate ? 'node_modules/.vite-reflow-candidate' : 'node_modules/.vite-reflow',
    optimizeDeps: { entries: ['tests/message-list-scroll.fixture.tsx'] },
    resolve: {
      alias: {
        '@': `${frontend}/src`,
        ...(candidate ? { '@tanstack/react-virtual': candidate } : {}),
      },
      dedupe: candidate ? ['react', 'react-dom'] : [],
    },
    define: { __APP_VERSION__: JSON.stringify('test') },
    server: { host: '127.0.0.1', port: 0, hmr: false },
  })
  server.middlewares.use(async (req, res, next) => {
    if (req.url.startsWith('/api/v1/images/reflow-')) {
      await new Promise(resolve => setTimeout(resolve, 300))
      res.setHeader('Content-Type', 'image/svg+xml')
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"/>')
      return
    }
    if (req.url.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [] }))
      return
    }
    if (req.url.split('?')[0] !== '/') return next()
    res.setHeader('Content-Type', 'text/html')
    res.end(await server.transformIndexHtml(req.url, `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="icon" href="data:,"><style>html,body,#root{margin:0;height:100%;overflow:hidden}#root{display:flex;flex-direction:column}</style>
      <div id="root"></div><script type="module" src="/tests/message-list-scroll.fixture.tsx"></script>`))
  })
  await server.listen()
  return server
}
