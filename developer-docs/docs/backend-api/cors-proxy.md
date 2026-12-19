# CORS Proxy

!!! warning "Permission required: `cors_proxy`"

Make HTTP requests through the Lumiverse server, bypassing browser CORS restrictions.
The proxy permits HTTP(S) targets on loopback, APIPA, and RFC-private address ranges for extension-owned integrations.

For large downloads or arbitrary archived content, use [`spindle.files.fetch()` and `spindle.archives`](file-transfers.md). They stage bytes on disk and provide bounded reads and streaming exports.

## Usage

```ts
const response = await spindle.cors('https://api.example.com/data', {
  method: 'GET',
  headers: { 'Authorization': 'Bearer token123' },
})
// response: { status, statusText, headers, body }
```

## RequestInitDTO

| Field | Type | Description |
|---|---|---|
| `method` | `string` | HTTP method. Default: `"GET"` |
| `headers` | `Record<string, string>` | Request headers |
| `body` | `string` | Request body (for POST/PUT/PATCH) |
| `responseType` | `"text" \| "arraybuffer"` | Return text or transparent binary media data |
| `mediaType` | `"image" \| "audio" \| "font"` | Restrict transparent binary responses to image, audio, or web font data |

## Response Shape

```ts
{
  status: number        // 200, 404, etc.
  statusText: string    // "OK", "Not Found", etc.
  headers: Record<string, string>
  body: string          // Response body as text
}
```

## Sandboxed Widgets

Extensions that render sandboxed widgets (via `ctx.dom.createSandboxFrame()` or `ctx.messages.renderWidget()`) can also use the CORS proxy directly from inside the iframe. Sandboxed widgets run with `connect-src 'none'` in their CSP, so they cannot make direct `fetch()` calls. Instead, they can call:

```ts
const response = await window.spindleSandbox.corsProxy?.('https://api.example.com/image.png')
// When granted, response is { status, statusText, headers, body: Uint8Array }
```

The `corsProxy` method is only available when:

1. The extension has the `cors_proxy` permission granted.
2. The widget is rendered inside a host-managed sandbox frame.

Requests from sandboxed widgets flow through the same host-side CORS proxy pipeline (`spindle.cors()`), so the same URL validation, timeout, and body-size limits apply.
The proxy and media helpers become available in open frames when permission is granted. Revocation disables them and rejects pending calls.

### Binary media responses

When `corsProxy()` is used from inside a sandbox frame for binary media, the host sets `responseType: "arraybuffer"`. The backend then:

1. Validates that the remote server's `Content-Type` matches the requested `mediaType`.
2. For images, validates magic bytes for PNG, JPEG, GIF, WebP, BMP, or SVG.
3. For audio, validates common browser-playable formats such as MP3, WAV, Ogg/Opus/Vorbis, FLAC, M4A/MP4, WebM, and MIDI.
4. For fonts, validates magic bytes for WOFF, WOFF2, TTF, OTF, and TTC, and accepts `font/*`, `application/font-woff*`, `application/x-font-*`, and `application/vnd.ms-fontobject` Content-Types.
5. Returns the body as a **base64-encoded string** (`encoding: "base64"`) so it can safely cross the WebSocket boundary.

Fonts and audio also accept `application/octet-stream` and `binary/octet-stream`, including optional Content-Type parameters, when the file passes the corresponding magic-byte check. Images still require an image Content-Type.

The frontend decodes the response's `body` into a `Uint8Array` before delivering the response to the sandbox.

```ts
const response = await window.spindleSandbox.corsProxy?.('https://example.com/photo.png')
if (response?.status === 200) {
  const blob = new Blob([response.body], { type: 'image/png' })
  img.src = URL.createObjectURL(blob)
}
```

Sandboxed widgets can use the dedicated audio helpers instead of manually building blobs:

```ts
const audio = await window.spindleSandbox.createAudio?.('https://example.com/bgm.mp3', {
  controls: true,
  loop: true,
})
if (audio) document.body.appendChild(audio.element)
```

For web fonts the same pattern applies via `fetchFont`. The returned blob URL plugs straight into a dynamically built `@font-face`:

```ts
const font = await window.spindleSandbox.fetchFont?.('https://fonts.gstatic.com/s/inter/v13/UcC73FwrK3iLTeHuS_fvQtMwCp50KnMa1pL7SUc.woff2')
if (font) {
  const style = document.createElement('style')
  style.textContent = `@font-face { font-family: 'Inter'; src: url("${font.url}") format("woff2"); }`
  document.head.appendChild(style)
}
```

The promise rejects if the fetched resource has a different media type.

```
CORS proxy transparent proxy only serves image data (received Content-Type: application/json)
```
