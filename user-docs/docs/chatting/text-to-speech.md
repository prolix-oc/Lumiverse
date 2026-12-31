---
title: Text-to-Speech
---

# Text-to-Speech

Lumiverse can speak assistant replies aloud using a configurable text-to-speech connection. You can play any message manually, or have new replies auto-play as they finish generating.

---

## Setting Up TTS

1. Open the **Connections** drawer.
2. Switch to **TTS Connections** and click **New TTS Connection**.
3. Pick a **Provider** (see below).
4. Enter the **API URL** (only needed for self-hosted endpoints; leave blank for the provider default) and any required **API Key**.
5. Choose a **Model** and **Voice**. Use the refresh button on each field to fetch live lists where the provider supports it.
6. Optionally adjust provider-specific parameters (stability, style, output format, …).
7. Save, then click **Test** to confirm the connection.

Once a connection exists, open **Settings → Voice & Speech** and turn on **Enable text-to-speech**. Playback uses the TTS connection marked as default unless you select another connection from the dropdown. Narration and speech use that connection's saved voice unless you set a narrator, character, or chat voice override.

That enable switch controls chat reading. Extensions such as Desk Companion use
their own speech setting and require the **Media** permission. Their spoken
replies can play while chat reading is disabled, using your configured TTS
connections and shared volume and speed.

---

## Providers

The built-in providers are listed below. Enabled [Spindle extensions](../extensions/index.md#extension-provided-ai-providers) can also register TTS providers; those appear in Lumiverse's voice provider and connection selectors after an operator approves the extension's privileged provider permission.

### OpenAI TTS

- **API key:** Required.
- **Default URL:** `https://api.openai.com/v1`. Override to use a proxy.
- **Voices:** Built-in (Alloy, Ash, Ballad, Cedar, Coral, Echo, Fable, Marin, Nova, Onyx, Sage, Shimmer, Verse).
- **Models:** Fetched live from your account.
- **Parameters:** `speed` (0.25 – 4.0) and `instructions` (style guidance, e.g. _"Speak warmly with a slight British accent"_ — only honored by `gpt-4o-mini-tts`).
- **Streaming:** Supported. Lumiverse buffers the stream and plays it as a single clip.
- **Output formats:** MP3, Opus, AAC, FLAC, WAV, PCM (default: MP3).

### OpenRouter TTS

- **API key:** Required — your OpenRouter API key.
- **Default URL:** `https://openrouter.ai/api/v1`.
- **Models:** Fetched live using OpenRouter's speech-output filter.
- **Voices:** Fetched live for the selected model. Some models, such as Fish Audio, publish no list on OpenRouter; enter a voice ID from the provider's own catalog for those.
- **Speech style:** Gemini 3.8 Flash and Flash Lite TTS default to casual, relaxed conversation with natural pacing and understated expression. Edit **Speech style** to adjust delivery, or clear it to use the voice's usual delivery. OpenRouter receives this separately from the transcript as `instructions`.
- **Output formats:** Gemini models automatically request PCM, even when MP3 is configured. Lumiverse wraps the PCM as WAV for browser playback. Other models default to MP3 and also support PCM.
- **Streaming:** Supported. PCM responses are buffered and receive one WAV header before playback.

### ElevenLabs

- **API key:** Required (sent as `xi-api-key`).
- **Default URL:** `https://api.elevenlabs.io`.
- **Voices:** Fetched live from your ElevenLabs account, including any custom voices you've created. Click **Voice Library** in the connection form or any ElevenLabs voice picker to browse community voices in a modal. Search, filter by language or gender, sort, preview a voice, then click **Use voice**. Library voices can be used directly without saving them to your ElevenLabs account. API use requires a paid ElevenLabs plan; voices with a credit multiplier show it beside their name. See [ElevenLabs' Voice Library guide](https://elevenlabs.io/docs/eleven-creative/voices/voice-library).
- **Models:** Eleven v3 (Most Expressive), Eleven Multilingual v2, Eleven Flash v2.5 (Low Latency).
- **Parameters:**

    | Field | Default | Range |
    |-------|---------|-------|
    | `stability` | 0.5 | 0 – 1. Higher = more consistent, lower = more expressive. |
    | `similarity_boost` | 0.75 | 0 – 1. How closely the synth matches the original voice clone. |
    | `style` | 0 | 0 – 1. Amplifies voice style; available in Advanced. |
    | `speed` | 1.0 | 0.7 – 1.2 (ElevenLabs caps narrower than OpenAI). |
    | `use_speaker_boost` | On | Enhances clarity. |
    | `language_code` | (auto) | Force a language code (`en`, `ja`, `de`, …) or leave blank for auto-detect. |
    | `output_format` | `mp3_44100_128` | Wide list including MP3 22–192 kbps, PCM 16–44 kHz, and µ-law 8 kHz. |

- **Streaming:** Supported.

### Google AI Studio TTS

- **API key:** Required — plain API key, same as the Gemini text connection.
- **Default URL:** `https://generativelanguage.googleapis.com`.
- **Voices:** For Gemini 3.8 TTS, the custom voices in your key's Google project, made with Voice design or Voice replication, are fetched live and listed first. The 30 mapped prebuilt voices (e.g. Kore, Charon, Puck, Zephyr, Fenrir, Leda) follow, each with gender labels.
- **Models:** Fetched live and filtered to TTS/speech models, with a static fallback including Gemini 3.8 Flash, Gemini 3.8 Flash Lite, Gemini 3.1 Flash Preview, and Gemini 2.5 Pro Preview TTS when the API is unreachable.
- **Speech style:** Gemini 3.8 models default to casual, relaxed conversation with natural pacing and understated expression. Edit **Speech style** to adjust delivery, or clear it to use the voice's usual delivery. The guidance is sent in `speech_metadata.style`, separately from the transcript and inline vocal cues. Earlier models do not receive this metadata.
- **Parameters:** `speech_style` (Gemini 3.8 delivery guidance), `language_code` (optional BCP-47 code), and `temperature` (voice variation).
- **Output format:** WAV. Native WAV output is preserved; raw PCM is wrapped for browser playback.
- **Streaming:** Supported.

### Google Vertex TTS

- **Credentials:** Required — upload your Google Cloud service account key JSON file (or paste it), same as the Vertex text connection.
- **Region:** New connections start on `global`, where Google serves Gemini 3.8 TTS. Pick a specific Google Cloud region (e.g. `us-central1`) only if the TTS model you use is available there. Use a supported regional endpoint when you need control over where Google processes requests. The global endpoint has no data residency guarantees.
- **Voices:** Same 30 mapped prebuilt voices as AI Studio TTS.
- **Models:** Same live-filtered TTS list with static fallback.
- **Custom voices:** Choose the `global` region to browse and use your project’s custom voices with Gemini 3.8 TTS. Regional connections offer the prebuilt voices.
- **Parameters:** Same as AI Studio TTS.
- **Output format:** WAV.
- **Streaming:** Supported.

### Kokoro TTS (self-hosted)

- **API key:** Not required — Kokoro is a local server.
- **Default URL:** `http://localhost:8880/v1`. Point at wherever you've run Kokoro-FastAPI (or any compatible server).
- **Voices:** Built-in catalog of 50+ voices across American/British English, Japanese, Mandarin, Spanish, French, Hindi, Italian, and Brazilian Portuguese. Voice IDs use a `language+gender` prefix (`af_` American Female, `bm_` British Male, `jf_` Japanese Female, etc.).
- **Models:** Static — Kokoro ships a single model id (`kokoro`).
- **Parameters:** `speed` (0.5 – 2.0).
- **Streaming:** Supported.
- **Output formats:** MP3, Opus, WAV, FLAC.

!!! tip "Kokoro is OpenAI-compatible"
    Kokoro inherits Lumiverse's OpenAI-compatible TTS plumbing, so any other OpenAI-compatible TTS server you have running can be reached by creating a Kokoro connection and pointing the API URL at it.

### OpenVox TTS (self-hosted)

- **API key:** Not required — OpenVox runs locally.
- **Default URL:** `http://127.0.0.1:8000/v1`.
- **Models:** Fetched from OpenVox with `GET /models`.
- **Voices:** Fetched after a model is selected from `GET /models/{model}/voices`.
- **Language:** Defaults to English (`en`) for synthesis.
- **Output format:** WAV.
- **Streaming:** Lumiverse currently uses OpenVox's buffered speech response.

### Fish Audio

- **API key:** Required — your Fish Audio API key (`Bearer` token).
- **Default URL:** `https://api.fish.audio`.
- **Models:** Static list including `s3-pro` (Recommended), `s3-pro-free` (Zero-cost tier), `s2.1-pro`, `s2.1-pro-free`, `s2-pro`, `s1`, and `drama-3-preview`. Fish Audio offers S3 Pro Free for testing, prototyping, and development under its fair-use limits.
- **Voices:** Fetched dynamically from your account's created voice models (`GET /model?self=true`), falling back to public library models. You can also paste any voice ID directly into the voice field as a reference voice.
- **Gender labels:** Read from the `female`, `male`, or `neutral` tag a voice has on Fish Audio. A voice without one, or with tags that disagree, shows no label.
- **Settings:** The connection form groups voice and delivery, sampling, audio output, advanced generation, and pronunciation settings. It uses sliders, inputs, selects, and toggles; untouched settings use Fish's defaults.
- **Delivery:** Optional plain-language voice direction for S3 Pro/S2/Drama, speed (0.5 – 2.0×), volume in dB, and S2 loudness normalization. Fish's free models only play at the default speed and volume, so both are left out for them. A saved Fish connection speed takes precedence over the global speed; a character/narrator speed override takes precedence over both.
- **Sampling and generation:** Temperature, top-p, repetition penalty, chunk lengths, maximum audio tokens, previous-chunk context, early stopping, text normalization, and optional quality guard. S3 Pro sets its own sampling, so temperature, top-p, and repetition penalty are unavailable in Lumiverse for S3 Pro and S3 Pro Free.
- **Output:** MP3, WAV, and Opus for app playback, with format-specific sample rates and bitrates. Raw PCM remains available through the API for external playback. Latency can be normal, balanced, or low; Fish audio is buffered before playback in the app.
- **Pronunciation:** Supply a published Fish dictionary ID and its explicit version ID to apply recurring name/term pronunciations.
- **Inline directions:** S3 Pro/S2/Drama square-bracket directions stay with the following spoken text. S3 Pro and Drama also preserve paired delivery tags such as `<whisper>…</whisper>` through speech/narration parsing, and Drama its experimental language tags. Other voices retain the enclosed words while removing unsupported wrappers.
- **Streaming:** Supported.

---

## Playing Audio

### Auto-play

In **Settings → Voice & Speech**, enable **Auto-play responses** to speak every new assistant reply as soon as generation finishes. Auto-play respects whatever **Speech detection** rules you've configured (see below) — segments marked as _Skip_ are filtered out before synthesis.

### Manual playback

When a message is on screen, use the speaker control on the bubble to play (or stop) that message at any time. The **Test** button in Voice settings synthesizes a short sample using your current connection, speed, and volume — useful when tuning a voice without sending a real message.

### Speed & Volume

| Setting | Default | Range |
|---------|---------|-------|
| **Speed** | 1.0× | 0.5 – 2.0× (in 0.1 steps) |
| **Volume** | 100% | 0 – 100% (in 5% steps) |

Speed and volume apply on top of any provider-side speed parameter — they control the audio element after playback starts.

---

## Speech Detection Rules

Roleplay messages mix dialogue, narration, and inner thoughts. Speech Detection lets you decide what to do with each segment when synthesizing. Lumiverse parses messages into segments by formatting:

- `"quoted text"` → **Quoted**
- `*asterisked text*` → **Asterisked**
- Everything else → **Undecorated**

Each segment type has its own playback rule under **Voice & Speech → Speech Detection**.

| Segment | Choices | Default | When to use it |
|---------|---------|---------|----------------|
| **Asterisked** | _Skip (Thought)_ · _Read as Narration_ | Skip | Skip if you write `*` as inner thoughts. Switch to Narration if your style uses asterisks for stage directions. |
| **Quoted** | _Read as Speech_ · _Read as Narration_ · _Skip_ | Speech | Default keeps dialogue voiced; switch to Skip if you only want narration spoken. |
| **Undecorated** | _Read as Narration_ · _Read as Speech_ · _Skip_ | Narration | Use Speech mode for chat-style messages without quotation marks. Use Skip if you only want explicitly quoted dialogue voiced. |

The segments tagged _Skip_ are dropped before the request hits the provider, which keeps you from paying for tokens you'd never hear.

!!! tip "Mismatched delimiters fall back gracefully"
    An unmatched `*` or `"` is treated as plain text rather than swallowing the rest of the message. You can mix styles freely without breaking detection.

### Custom spoken tags

Under **Settings → Voice & Speech → Text-to-Speech**, add the tag names your presets wrap dialogue or narration in. For example, add `copper` to include the dialogue inside `<copper:whisper>"Keep quiet."</copper>`. The base name covers every modifier and accepts either closing form, such as `</copper>` or `</copper:whisper>`. It also covers the double-bracket form, so `[[copper:whisper]]"Keep quiet."[[/copper:whisper]]` reads the same way. Paste several names separated by spaces, commas, semicolons, or line breaks.

Tag wrappers are removed before the usual Speech Detection rules are applied. Unlisted custom blocks, including blocks with modifiers, are skipped as metadata. Nested metadata is still skipped unless its own tag is listed. **Copy all** saves the list to the clipboard so you can paste it back later.

### Ignored tags

Add tag names under **Ignored tags** to keep whole blocks out of TTS, contents included. This is useful for trackers and status blocks that presets write in square brackets. Each name matches `[[name]]…[[/name]]`, `[name]…[/name]` and `<name>…</name>`, plus every modifier, so `state` also covers `[[state:world]]`. Nested blocks go with their parent, so adding `internal_states` drops an entire `[[internal_states]]` tracker. If a reply cuts off before the closing tag, everything after the opening tag is skipped. An ignored name takes priority over spoken tags and built-in formatting tags. HTML comments such as `<!-- GFX_START -->` are always skipped.

Long tag lists collapse after a few rows. Use **Show all** to see the whole list.

---

## Tips

!!! tip "Use Flash v2.5 for auto-play"
    On ElevenLabs, the Multilingual v2 model is the most accurate but slow enough that auto-play feels laggy on short replies. Flash v2.5 trades some expressiveness for near-instant synthesis — well worth it for chat-style use.

!!! tip "Kokoro doubles as your free local fallback"
    Running Kokoro locally costs nothing per request and ships dozens of voices. If you stream TTS for hours of chat, point auto-play at Kokoro and reserve cloud providers for manual playback of important scenes.

!!! warning "Browser audio focus rules apply"
    Some browsers block audio until the user has interacted with the page. If auto-play silently does nothing right after a hard reload, click anywhere in the chat once and try again.

---

## Troubleshooting

| Problem | What to try |
|---------|-------------|
| **Test button is disabled** | Mark a TTS connection as default or pick one in **Voice & Speech**. |
| **"TTS error 401" on test** | API key is missing or invalid for that provider's connection. |
| **Auto-play fires but no sound** | Volume slider is at 0%, the OS is muted, or the browser has tab audio blocked. |
| **Kokoro returns 5xx** | The local server is unreachable — confirm the API URL and that the container is running. |
| **ElevenLabs voices list is empty** | Your account has no voices visible — open the ElevenLabs dashboard, ensure at least one voice is enabled, then click the refresh button on the Voice field. |
| **OpenAI `instructions` field is ignored** | Only `gpt-4o-mini-tts` honors style instructions. Switch models or remove the field. |
