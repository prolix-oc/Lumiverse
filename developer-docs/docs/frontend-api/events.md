# Frontend Events

## `ctx.events.on(event, handler)`

Subscribe to Lumiverse WebSocket events in the browser.

```ts
const unsub = ctx.events.on('GENERATION_ENDED', (payload) => {
  const widget = ctx.dom.query('.my-widget')
  if (widget) {
    widget.textContent = `Last generation: ${payload.content?.slice(0, 50)}...`
  }
})

// Unsubscribe later
unsub()
```

WebSocket event names match the backend EventType enum values (e.g., `'GENERATION_STARTED'`, `'MESSAGE_SENT'`). See [Backend Events](../backend-api/events.md) for the full list. `USER_LOGGED_OUT` is delivered locally as described below.

## Account cleanup: `USER_LOGGED_OUT`

```ts
const unsub = ctx.events.on('USER_LOGGED_OUT', ({ userId, reason }) => {
  localStorage.removeItem(`my-extension:cache:${userId}`)
  cachedItems.clear()
})
```

The host calls listeners **before** clearing account and extension state in this browser document. The payload is `{ userId: string, reason: 'logout' | 'session_lost' | 'account_changed' }`:

- `logout`: the user explicitly signs out locally, even if the subsequent server request fails.
- `session_lost`: a successful session check reports that the session no longer exists.
- `account_changed`: login or session revalidation replaces the current account with a different one. `userId` identifies the outgoing account.

No special permission is required. The event does not fire on the initial unauthenticated session check, a temporary connection failure, ordinary page close/reload, or another device's logout. Listener errors are isolated; logout does **not** await returned promises. Clear local caches and cancel pending work synchronously, and save important data during normal operation rather than depending on a final authenticated request. Older hosts do not emit this event.

Subscriptions return the usual unsubscribe function and are removed when the extension unloads. Account exit also tears down the frontend instance after notifying it. On the next login, the account's enabled extensions receive a fresh `setup(ctx)` call, where listeners should be registered again. See [Account lifecycle](index.md#account-lifecycle). Backend workers can separately subscribe to [the server logout event](../backend-api/events.md#authentication).

## `ctx.events.emit(event, payload)`

Emit a custom event for inter-extension communication or to trigger built-in host actions.

```ts
ctx.events.emit('my_extension_data_ready', { items: [...] })
```

Custom events are dispatched as browser `CustomEvent`s with the name `spindle:{event}`.

## Built-in Events

The host app responds to the following events emitted by extensions:

| Event | Payload | Description |
|---|---|---|
| `open-settings` | `{ view?: string }` | Opens the Settings modal. Pass `view` to navigate to a specific tab (e.g. `"extensions"`, `"general"`). Defaults to `"extensions"` if omitted. |

```ts
// Open the Settings modal to the Extensions tab
ctx.events.emit('open-settings', { view: 'extensions' })
```

This is useful when your extension has configurable options in the `settings_extensions` mount and you want to direct the user there from a context menu or button.
