# Native Runners

Use `spindle.nativeRunners` when your extension needs to launch a local program, such as a headless browser. The extension provides the launcher, driver, and browser files. Lumiverse starts the declared entry in a separate Bun process and gives your backend a private channel to it. The server owner or admin approves the `native_execution` permission in Extensions.

Runner code has the Lumiverse server account's OS access. It can read or modify files, use the network, and start other programs. The runner receives a limited environment and a temporary home directory. Those defaults reduce accidental inheritance of secrets and profiles, while the runner retains the ability to access anything the server account can reach.

## Declare the entry

Add these fields to your `spindle.json`.

```json
{
  "permissions": ["native_execution"],
  "native_runners": {
    "browser": "dist/browser-runner.mjs"
  }
}
```

The runner entry is a built `.js`, `.mjs`, or `.cjs` file under `dist/`. Use npm dependencies from the extension's `package.json` inside this entry. Publish it with the extension and keep native-launcher imports in the runner module. Git installs resolve declared npm dependencies through the usual Spindle installer, which skips dependency install scripts. Provision compatible browser binaries as part of the extension's package or from its already approved runner. The working directory is the extension repository. Set any driver-specific options or environment variables in the runner when using an extension-owned browser cache or binary path.

## Export the runner

The default export starts the runner and returns `call(payload)` plus an optional `stop()` cleanup function. The function receives a `sessionId`, the target Lumiverse `userId`, and an `AbortSignal` for shutdown. Hook `stop()` up to browser shutdown and use the signal to cancel pending work.

```ts
import type { NativeRunnerEntry } from 'lumiverse-spindle-types'

const start: NativeRunnerEntry = ({ signal }) => ({
  call(payload) {
    signal.throwIfAborted()
    return { received: payload }
  },
})

export default start
```

Use `console` or stderr for diagnostics. If you spawn a child process, pipe or discard its stdout so it can't interfere with the session protocol.

## Start it from your backend

```ts
if (spindle.nativeRunners && spindle.permissions.has('native_execution')) {
  const runner = await spindle.nativeRunners.start({ runnerId: 'browser' })
  try {
    const result = await runner.call({ operation: 'render-fixture' })
    spindle.log.info(JSON.stringify(result))
  } finally {
    await runner.stop()
  }
}
```

`start()` waits for the default export to return the handler. `call()` exchanges JSON values, with one call in flight and a 1 MiB limit per protocol frame. User-scoped installs use their installer's Lumiverse user ID. Operator-scoped extensions pass `userId` to `start()`. The host advertises `native-runners-v1` for feature detection.

Lumiverse stops managed sessions on permission revocation, extension unload, and lease expiry. `stop()` is idempotent. An extension that launches independent processes should close them itself. The runner works with the server's Bun installation, including wrapped Termux installations. Browser and driver support depends on the server OS and architecture.
