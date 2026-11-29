# Image Generation

## Per-run ComfyUI controls (QuickGen host additions)

Hosts with the QuickGen patch expose `spindle.imageGen.getPromptPresets(userId?)` and
`spindle.imageGen.cancelNative(jobId, userId?)`, both gated by `image_gen` and account
scope. Preset discovery returns `{ activeId, activeConnectionId, presets }`, where
`presets` contains ImgGen Main Presets. Cancellation only affects the calling
extension's jobs. These APIs and their request/result DTOs are declared in
`lumiverse-spindle-types` 0.6.38. Feature-detect the methods when supporting older
hosts; installing the types package does not add runtime support.

The new methods are optional in `SpindleAPI` to represent older hosts. Native
`parameters` remains `Record<string, unknown>`; use
`satisfies ImageGenNativeParametersDTO` when you want ComfyUI-specific checks.
Hosts handling the new control messages should accept
`WorkerToHost | ImageGenNativeControlWorkerMessage`; the existing `WorkerToHost`
union remains unchanged for exhaustive handlers.

`generateNative()` additionally accepts `connection_id`, `source_image_id`,
`output_media_type: 'image' | 'video'`, and `output_node_id`. These are request-local:
they do not activate a connection, workflow, or preset. Select a saved workflow with
`parameters.workflow_id`; set mapped custom fields through
`parameters.comfyui_field_values.custom['<nodeId>:<fieldName>']`. An explicitly selected
workflow control can also use `comfyui_field_values.node_fields['<nodeId>:<fieldName>']`
to preserve different values on nodes sharing a semantic such as `steps`. Only mapped
primitive fields are overridden; prompt and source-image injection remain authoritative.
Mapped seed values of `-1` are randomized per run. An explicitly selected
`promptPresetId` uses that preset's mode/parser configuration. A source asset must
belong to the user and be an image. Map `init_image` in the receiving workflow.

The result includes `mediaType`, `mimeType`, and an authenticated `mediaUrl`, while
retaining `imageId`/`imageUrl` for compatibility. Request `includeDataUrl: false` to
avoid returning video bytes through worker RPC. Video output selection currently
supports ComfyUI native SaveVideo and VideoHelperSuite file descriptors. Existing
callers keep their previous image-output selection unless they opt into a kind or node.

!!! warning "Permission required: `image_gen`"

Generate images programmatically via the user's configured image gen connection profiles. Supports listing providers, connections, available models, ordinary request/response generations, and WebSocket-backed preview streams where the provider supports them.

## `spindle.imageGen.generate(input)`

Generate an image using a connection profile. If `connection_id` is omitted, uses the user's default image gen connection.

```ts
const result = await spindle.imageGen.generate({
  prompt: 'A serene mountain landscape at sunset, anime style',
  connection_id: 'optional-connection-id',
})
// result: { imageDataUrl: "data:image/png;base64,...", model: "...", provider: "..." }
```

When the extension only needs the persisted image (`imageId` / `imageUrl`), pass
`includeDataUrl: false` to omit the base64 `imageDataUrl` from the result. The
host still persists the image (so `imageId` / `imageUrl` remain available) but
skips shipping the largest per-image RPC payload back to the worker:

```ts
const result = await spindle.imageGen.generate({
  prompt: 'A serene mountain landscape at sunset, anime style',
  connection_id: 'optional-connection-id',
  includeDataUrl: false,
})
// result: { imageId: "img-...", imageUrl: "/api/v1/image-gen/results/img-...", model: "...", provider: "..." }
```

The default (`includeDataUrl` omitted or `true`) keeps the data URL for
backward compatibility.


You can override the model and pass provider-specific parameters:

```ts
const result = await spindle.imageGen.generate({
  prompt: '1girl, fantasy armor, detailed background',
  connection_id: 'my-novelai-connection',
  model: 'nai-diffusion-4-5-full',
  parameters: {
    resolution: '1024x1024',
    steps: 35,
    guidance: 7,
    sampler: 'k_euler_ancestral',
  },
})
```

For full control, use `rawRequestOverride` to deep-merge arbitrary JSON into the provider's request body:

```ts
const result = await spindle.imageGen.generate({
  prompt: 'A futuristic cityscape',
  parameters: {
    rawRequestOverride: JSON.stringify({
      generationConfig: {
        imageGenerationConfig: { aspectRatio: '21:9' },
      },
    }),
  },
})
```

## `spindle.imageGen.generateStream(input)`

Generate an image while receiving live WebSocket status updates and preview frames. This API is available only for connection providers that advertise `websocketPreviewStreaming`; currently, that includes **SwarmUI** and **ComfyUI**.

Unlike [`generate()`](#spindleimagegengenerateinput), this returns an async iterator. It yields a terminal `done` event rather than returning the final image directly.

```ts
let latestPreview: string | undefined

const stream = spindle.imageGen.generateStream({
  connection_id: 'my-swarmui-connection',
  prompt: 'An art-deco observatory under a meteor shower',
  parameters: { steps: 30 },
})

for await (const event of stream) {
  switch (event.type) {
    case 'status':
      // SwarmUI reports percentage-derived progress; ComfyUI may report
      // execution nodes instead of numerical steps.
      spindle.log.info(
        `Progress: ${event.step ?? '?'} / ${event.totalSteps ?? '?'} ` +
        `(node: ${event.nodeId ?? 'n/a'})`,
      )
      break

    case 'preview':
      // A data URL such as data:image/png;base64,...
      // Forward it to your frontend or replace the previous preview in memory.
      latestPreview = event.imageDataUrl
      spindle.sendToFrontend({ type: 'image-preview', imageDataUrl: latestPreview })
      break

    case 'done':
      // Same shape as the result from spindle.imageGen.generate().
      spindle.log.info(`Saved generated image: ${event.result.imageId ?? 'not persisted'}`)
      break
  }
}
```

For an operator-scoped extension, pass the relevant `userId` as the second argument to `sendToFrontend()` so preview frames are not broadcast to every connected user. See [Backend-to-Frontend Communication](frontend-communication.md) for the scoping rules.

`preview` events also include `step`, `totalSteps`, and `nodeId` when those values were supplied with the frame. When a provider sends a preview and status in the same update, the iterator yields a `status` event followed by its `preview` event.

### Choosing the streamed or regular API

Inspect the connection's provider before starting a job. If it does not support preview streaming, use `generate()` as the fallback rather than attempting to create a stream.

```ts
const connection = await spindle.imageGen.getConnection('image-connection-id')
if (!connection) throw new Error('Image connection not found')

const providers = await spindle.imageGen.getProviders()
const provider = providers.find((item) => item.id === connection.provider)

if (provider?.capabilities.websocketPreviewStreaming) {
  for await (const event of spindle.imageGen.generateStream({
    connection_id: connection.id,
    prompt: 'A soft watercolor map of a floating city',
  })) {
    if (event.type === 'preview') {
      spindle.sendToFrontend({ type: 'image-preview', imageDataUrl: event.imageDataUrl })
    }
  }
} else {
  const result = await spindle.imageGen.generate({
    connection_id: connection.id,
    prompt: 'A soft watercolor map of a floating city',
  })
  spindle.sendToFrontend({ type: 'image-complete', imageDataUrl: result.imageDataUrl })
}
```

### Cancelling a stream

Pass an `AbortSignal` to cancel the upstream generation, including the provider WebSocket. Breaking out of a `for await` loop also requests cancellation automatically.

```ts
const controller = new AbortController()
const stream = spindle.imageGen.generateStream({
  prompt: 'A neon-lit forest path',
  signal: controller.signal,
})

setTimeout(() => controller.abort(), 10_000)

try {
  for await (const event of stream) {
    if (event.type === 'preview') {
      spindle.sendToFrontend({ type: 'image-preview', imageDataUrl: event.imageDataUrl })
    }
  }
} catch (err) {
  if (err instanceof DOMException && err.name === 'AbortError') {
    spindle.log.info('Image generation cancelled')
  } else {
    throw err
  }
}
```

!!! tip "Keep preview handling lightweight"

    Preview frames are base64 data URLs and can be large. Keep only the latest frame, forward it promptly to the frontend, and do not persist every intermediate frame to extension storage.

### Stream event types

| Event | Fields | Meaning |
|---|---|---|
| `status` | `step?`, `totalSteps?`, `nodeId?` | A provider progress or workflow-node update. Some providers omit numerical progress. |
| `preview` | `imageDataUrl`, `step?`, `totalSteps?`, `nodeId?` | A preview image data URL, with status metadata when available. |
| `done` | `result: ImageGenResultDTO` | The completed, persisted final image result. |

`generateStream()` requires the same `image_gen` permission and accepts all fields from `ImageGenRequestDTO`, plus an optional `signal: AbortSignal`.

### ImageGenRequestDTO

| Field | Type | Description |
|---|---|---|
| `prompt` | `string` | **Required.** Text prompt for image generation. |
| `connection_id` | `string` | Optional. Use a specific image gen connection profile. If omitted, uses the user's default. |
| `model` | `string` | Optional. Override the connection profile's model. |
| `negativePrompt` | `string` | Optional. Negative prompt (provider-dependent). |
| `parameters` | `Record<string, unknown>` | Optional. Provider-specific parameters, merged with the connection's `default_parameters`. |
| `owner_character_id` | `string` | Optional. Tag the persisted generated image to a specific character. |
| `owner_chat_id` | `string` | Optional. Tag the persisted generated image to a specific chat. |
| `userId` | `string` | **Required for operator-scoped extensions.** |

### ImageGenResultDTO

| Field | Type | Description |
|---|---|---|
| `imageDataUrl` | `string` | Base64-encoded data URL of the generated image (e.g. `data:image/png;base64,...`). |
| `model` | `string` | The model that was used. |
| `provider` | `string` | The provider that was used (`google_gemini`, `nanogpt`, `novelai`). |
| `imageId` | `string` | Optional. The persisted image ID in the images table. Present when persistence succeeds. |
| `imageUrl` | `string` | Optional. Public URL path for the image (e.g. `/api/v1/image-gen/results/{id}`). Works without authentication — suitable for push notification `image` field, embeds, and external references. |

### Image Persistence

Generated images are automatically saved to the images table with full thumbnail support. The persisted row is automatically tagged to the current extension, and you can additionally pass `owner_character_id` and/or `owner_chat_id` to make later retrieval via `spindle.images.list()` and `spindle.images.get()` much cheaper and more targeted.

The `imageId` can be used to reference the image in other APIs (gallery, backgrounds, etc.), and `imageUrl` provides unauthenticated public access.

```ts
const result = await spindle.imageGen.generate({
  prompt: 'Character portrait for the current scene',
  owner_character_id: 'char-id',
  owner_chat_id: 'chat-id',
})

const relatedImages = await spindle.images.list({
  onlyOwned: true,
  characterId: 'char-id',
  specificity: 'sm',
})
```

### Push Notification Integration

The `imageUrl` is designed to work with push notifications. Since push payloads can't carry inline images, use the URL in the `image` field:

```ts
const result = await spindle.imageGen.generate({
  prompt: 'A cozy campfire scene at night',
})

if (result.imageUrl) {
  await spindle.push.send({
    title: 'Scene Generated',
    body: 'A new background image is ready',
    image: result.imageUrl,
  })
}
```

The `?size=sm` or `?size=lg` query parameter can be appended to get thumbnails:

```ts
const thumbUrl = `${result.imageUrl}?size=sm`  // ~300px thumbnail
```

---

## `spindle.imageGen.getProviders(userId?)`

List available image generation providers with their capability schemas. The schemas describe each provider's supported parameters, models, and features — useful for building dynamic settings UIs.

```ts
const providers = await spindle.imageGen.getProviders()

for (const provider of providers) {
  spindle.log.info(`${provider.name} (${provider.id})`)
  spindle.log.info(`  Models: ${provider.capabilities.staticModels?.map(m => m.label).join(', ')}`)
  spindle.log.info(`  Parameters: ${Object.keys(provider.capabilities.parameters).join(', ')}`)
}
```

### ImageGenProviderDTO

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Provider identifier (`google_gemini`, `nanogpt`, `novelai`). |
| `name` | `string` | Display name. |
| `capabilities` | `object` | Provider capabilities (see below). |

### Capabilities

| Field | Type | Description |
|---|---|---|
| `parameters` | `Record<string, ImageGenParameterSchemaDTO>` | Supported parameters with types, defaults, min/max, options. |
| `apiKeyRequired` | `boolean` | Whether an API key is required. |
| `modelListStyle` | `"static" \| "dynamic" \| "google"` | How models are listed: baked-in, live API fetch, or Google model filtering. |
| `staticModels` | `Array<{ id, label }>` | Baked-in model list (always present for `static` providers). |
| `defaultUrl` | `string` | Default API endpoint. |
| `websocketPreviewStreaming` | `{ previews: true, status: true }` | Present when `generateStream()` can receive WebSocket previews and status from this provider. |

### ImageGenParameterSchemaDTO

| Field | Type | Description |
|---|---|---|
| `type` | `string` | `"number"`, `"integer"`, `"boolean"`, `"string"`, `"select"`, `"image_array"`. |
| `default` | `unknown` | Default value. |
| `min`, `max`, `step` | `number` | Range constraints (for numeric types). |
| `description` | `string` | Human-readable description. |
| `options` | `Array<{ id, label }>` | Fixed options (for `select` type). |
| `group` | `string` | UI grouping hint (`"advanced"`, `"references"`). |

---

## `spindle.imageGen.listConnections(userId?)`

List the user's image gen connection profiles. API keys are never exposed — only the `has_api_key` boolean.

```ts
const connections = await spindle.imageGen.listConnections()

for (const conn of connections) {
  spindle.log.info(`${conn.name} (${conn.provider}) — model: ${conn.model}`)
}
```

### ImageGenConnectionDTO

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Connection profile ID. |
| `name` | `string` | Display name. |
| `provider` | `string` | Provider identifier. |
| `api_url` | `string` | Custom API endpoint (empty = provider default). |
| `model` | `string` | Selected model. |
| `is_default` | `boolean` | Whether this is the user's default image gen connection. |
| `has_api_key` | `boolean` | Whether an API key is configured (value never exposed). |
| `default_parameters` | `Record<string, unknown>` | Provider-specific default parameters. |
| `metadata` | `Record<string, unknown>` | Arbitrary metadata. |
| `created_at` | `number` | Unix epoch seconds. |
| `updated_at` | `number` | Unix epoch seconds. |

---

## `spindle.imageGen.getConnection(connectionId, userId?)`

Get a single image gen connection profile by ID. Returns `null` if not found.

```ts
const conn = await spindle.imageGen.getConnection('connection-id')
if (conn) {
  spindle.log.info(`Using ${conn.name} with model ${conn.model}`)
}
```

---

## `spindle.imageGen.getModels(connectionId, userId?)`

List available models for a specific connection profile. For providers with dynamic model lists (e.g. NanoGPT), this fetches live from the upstream API.

```ts
const models = await spindle.imageGen.getModels('connection-id')

for (const model of models) {
  spindle.log.info(`${model.id}: ${model.label}`)
}
```

Returns `Array<{ id: string; label: string }>`.


## Swarm image availability before completion

Native Swarm WebSocket streams can yield a full-quality image through the
existing preview event before batch processing and transport cleanup finish.
It is a provisional preview, not a persisted or accepted result. Keep the
iterator and cancellation signal alive until terminal done or error. A late
refusal, provider error, cancellation or premature socket closure can still
prevent success; consumers must use their normal failed-generation preview
cleanup rather than treating the early bitmap as saved artwork.

The provider selects the last non-discarded image index after batch settlement.
Negative grid/intermediate indices cannot replace a requested result. No image
is persisted through Spindle until the provider returns the accepted result.
If an image fetch fails and its index is later discarded, that failed candidate
does not invalidate another accepted result. This does not change the direct
Comfy workflow proxy or the non-streaming API.

When native timing capture is enabled, image-fetch-complete now measures early
bitmap availability. The new provider-result-ready milestone follows batch
settlement and socket cleanup; use that milestone for provider completion
latency. Preview delivery does not shorten the terminal lifecycle or start a
new generation slot early.

## Opt-in Swarm stream timing

Hosts advertising `image-gen-stream-trace-v1` can include timing diagnostics in
`spindle.imageGen.generateStream`. Existing streams are unchanged unless
`includeTrace: true` is supplied. The existing image generation permission and
account scoping still apply.

```ts
if ((spindle.host.capabilities['image-gen-stream-trace-v1'] ?? 0) >= 1) {
  for await (const event of spindle.imageGen.generateStream({
    prompt: 'A quiet observatory',
    includeTrace: true,
  })) {
    if (event.type === 'trace') {
      spindle.log.info(`${event.traceId}: ${event.action}`)
    } else if (event.type === 'done') {
      // Final result is available after the host's persistence attempt.
      spindle.log.info(event.result.imageId ?? 'complete')
    }
  }
}
```

Trace events carry `traceId`, `action`, epoch `atMs`, and either
`hostElapsedMs` or `providerElapsedMs`. Optional `details` contain numeric and
boolean diagnostics, transport labels, or the persisted image ID. Prompts,
credentials, provider image paths, and image bytes are excluded. Action names
are diagnostic milestones and may grow; consumers should tolerate unknown
names. Traces are currently Swarm-only; other providers yield their normal
status, preview, and done events. `done` remains terminal, so the server-only
`host-done-posted` log is not emitted into the stream. Failures still end with
the existing stream error. Abort and iterator cleanup retain their semantics.

### TypeScript upgrade compatibility

`lumiverse-spindle-types` 0.6.83 adds `ImageGenStreamTraceDTO` to
`ImageGenStreamEventDTO`, including the return type of `generateStream`.
Exhaustive switches must handle `case 'trace'` when upgrading the types package,
even for calls that omit `includeTrace`. Consumers that previously treated the
final `else` branch as a completed result must instead check
`event.type === 'done'` before accessing `event.result`.

This is a compile-time compatibility change. Hosts still emit trace events only
when `includeTrace: true` is requested. `host-persist-complete` means the
persistence attempt finished; inspect `details.persisted` or the final
`result.imageId` to determine whether the image was saved successfully.


### Host console tracing

Console timing logs are off by default, including when an extension requests
`includeTrace: true`. Extensions can retain those events in their own bounded
diagnostic capture without adding host console output.

For temporary operator troubleshooting, set `LUMIVERSE_SWARM_TRACE_LOG=1` in
the backend environment and restart the server. This enables host console
milestones independently of extension capture; remove the setting and restart
to disable them. Only the exact value `1` enables this option. With neither
capture nor console tracing requested, no Swarm timing observer is installed.
Existing log files are retained; this option controls future output only.
