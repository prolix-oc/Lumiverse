# Frontend API

Your frontend module must export a `setup(ctx)` function. It receives a `SpindleFrontendContext` for host DOM rendering, events, backend communication, and opt-in sandbox frames.

```ts
import type { SpindleFrontendContext } from 'lumiverse-spindle-types'

export function setup(ctx: SpindleFrontendContext) {
  // Your initialization code here

  // Return a cleanup function (optional)
  return () => {
    ctx.dom.cleanup()
  }
}
```

Alternatively, export a `teardown()` function:

```ts
export function setup(ctx: SpindleFrontendContext) {
  // init
}

export function teardown() {
  // cleanup
}
```

## Account lifecycle

Frontend instances belong to the current authenticated account session. On logout, session loss, or an account change, the host first delivers [`USER_LOGGED_OUT`](events.md#account-cleanup-user_logged_out), then runs teardown and removes the instance's subscriptions, UI, and other host-managed resources.

After the next successful login, the host loads the account's enabled extensions and calls `setup(ctx)` with a fresh context, even when the same account signs back in without refreshing. A normal WebSocket reconnect or extension-list refresh keeps an unchanged instance running; it does not repeat `setup()`.

Register account listeners and initialize account data inside `setup()`. Clean up timers and listeners created outside the host APIs in your returned cleanup function or exported `teardown()`. Retained contexts from an ended session are inactive. Async logout handlers are not awaited, so clear local data synchronously and save durable data during normal operation.

## API Surface

Frontend UI can follow two supported rendering paths:

- direct host rendering through `ctx.dom.*` and `ctx.ui.*`
- isolated iframe rendering through `ctx.dom.createSandboxFrame(...)` and `ctx.messages.renderWidget(...)`

| Category | Permission | Description |
|----------|-----------|-------------|
| [Client Detection](client-info.md) | Free | Identify browser tabs, PWAs, desktop apps, and iOS/Android apps, with native bridge discovery |
| [UUIDs](uuid.md) | Free | Generate UUID v4 or v7 strings synchronously, including over plain HTTP |
| [Frontend Assets](assets.md) | Free | Serve build chunks, models, audio, and other files through an authenticated versioned route with `ctx.assets` |
| [Chat Composer](composer.md) | Free (`send` needs `generation`) | Read, replace or insert the chat draft and send it through the host's send path |
| [DOM Helper](dom-helper.md) | Free | Inject sanitized HTML/CSS in the host DOM, target specific chat messages with virtualizer-safe replay, and create host-managed sandbox frames |
| [UI Event Helpers](ui-events-helper.md) | Free | Keyboard/Drawer/Settings state and DOM Action delegation |
| [HTML Islands](html-islands.md) | Free | Auto-isolation of styled HTML in messages, and how to opt out |
| [Events](events.md) | Free | Subscribe to WebSocket events, emit custom events |
| [UI Placement](ui-placement.md) | Varies | Drawer tabs, float widgets, dock panels, modals, context menus, input bar actions |
| [Shared Components](shared-components.md) | Free | Mount Lumiverse's first-party React components — model picker, form atoms, searchable selects, pagination, and the native Loom block editor — into extension-owned DOM |
| [Backend Communication](backend-communication.md) | Free | Send/receive messages to/from backend worker |
| [Frontend Process Lifecycle](processes.md) | Free | Register backend-spawned frontend process handlers |
| [Message Tags](message-tags.md) | Free | Intercept custom XML tags in chat messages |
| [Display Resolver](display-resolver.md) | Free | Resolve message display (macros, format, regex) in the browser for chats your extension owns |
| [Message Previews](message-preview.md) | Free | Render an active-chat swipe or source range through the native display pipeline in a preview-only host surface |
| [File Uploads](file-uploads.md) | Free | Open file picker and read selected files |
| [Theme Authoring](theme-authoring.md) | Varies | Work with native theme assets, safe `.lumitheme` drafts, the component/variable catalog, and native Theme Editor navigation |
| [Connection Profiles](connections.md) | Free (switching the LLM profile needs `generation`) | List the user's LLM, image, TTS, STT, embedding, and Decision profiles without credentials |
| [Speech-to-text](speech-to-text.md) | `media` (discovery is free) | Record or transcribe audio through the host speech stack, including bundled on-device Whistle |
| [Text-to-speech](text-to-speech.md) | `media` (playback state is free) | Speak text or chat messages through the user's TTS connections, and know when host TTS is playing |
| [System audio](system-audio.md) | `system_audio` (discovery is free) | Combined and optional stereo spectrum and loudness of the sound the device is playing; analysis only, with explicit host consent (optionally remembered) and a host indicator while it runs. Needs a native desktop adapter |
