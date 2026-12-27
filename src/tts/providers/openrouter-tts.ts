import type { TtsProviderCapabilities } from "../param-schema";
import type { TtsVoiceListOptions } from "../provider";
import type { TtsRequest, TtsResponse, TtsStreamChunk, TtsVoice } from "../types";
import { OpenAICompatibleTtsProvider } from "./openai-compatible-tts";
import { GEMINI_TTS_SPEECH_STYLE_PARAMETER, resolveGeminiTtsSpeechStyle, wrapPcmInWav } from "./google-tts-shared";
import { fetchProviderJson, ProviderRequestError } from "../../utils/provider-errors";

/**
 * OpenRouter Text-to-Speech.
 *
 * OpenRouter exposes an OpenAI-compatible `/audio/speech` endpoint, so this
 * reuses {@link OpenAICompatibleTtsProvider} for request transport. Gemini
 * requests use PCM, wrapped as WAV for playback. TTS-capable models are found
 * via the Models API's `output_modalities=speech` filter rather than a name
 * heuristic.
 *
 * Voices are model-specific on OpenRouter (OpenAI, Gemini and Azure/MAI all use
 * different names). The Speech Models API publishes the voice ids of each model
 * in its public catalog. A curated list covers models outside that catalog, and
 * the voice field is a free-text combobox so any voice id can be entered.
 *
 * @see https://openrouter.ai/docs/guides/overview/multimodal/tts
 */
interface OpenRouterSpeechCapabilities {
  output_modalities?: Array<{ type: string; supported_parameters?: { voice?: { values?: unknown } } }>;
}

interface OpenRouterSpeechModel extends OpenRouterSpeechCapabilities {
  endpoints?: OpenRouterSpeechCapabilities[];
}

export class OpenRouterTtsProvider extends OpenAICompatibleTtsProvider {
  readonly name = "openrouter_tts";
  readonly displayName = "OpenRouter TTS";

  readonly capabilities: TtsProviderCapabilities = {
    parameters: {
      speech_style: GEMINI_TTS_SPEECH_STYLE_PARAMETER,
      speed: {
        type: "number",
        default: 1.0,
        min: 0.5,
        max: 2.0,
        step: 0.05,
        description: "Playback speed multiplier (honored by Azure/MAI; ignored by some providers)",
      },
      instructions: {
        type: "string",
        description: "Style instructions (gpt-4o-mini-tts only). E.g. 'Speak warmly with a slight British accent'",
        group: "advanced",
      },
    },
    apiKeyRequired: true,
    // Voices vary per model and are read from the Speech Models API. The curated
    // list is used until a model is picked, or when the catalog lacks the model.
    voiceListStyle: "dynamic",
    staticVoices: [
      // OpenAI (openai/gpt-4o-mini-tts)
      { id: "alloy", name: "Alloy (OpenAI)" },
      { id: "ash", name: "Ash (OpenAI)" },
      { id: "ballad", name: "Ballad (OpenAI)" },
      { id: "coral", name: "Coral (OpenAI)" },
      { id: "echo", name: "Echo (OpenAI)" },
      { id: "fable", name: "Fable (OpenAI)" },
      { id: "nova", name: "Nova (OpenAI)" },
      { id: "onyx", name: "Onyx (OpenAI)" },
      { id: "sage", name: "Sage (OpenAI)" },
      { id: "shimmer", name: "Shimmer (OpenAI)" },
      // Google (google/gemini-2.5-flash-tts and friends)
      { id: "Zephyr", name: "Zephyr (Gemini)" },
      { id: "Puck", name: "Puck (Gemini)" },
      { id: "Charon", name: "Charon (Gemini)" },
      { id: "Kore", name: "Kore (Gemini)" },
      { id: "Fenrir", name: "Fenrir (Gemini)" },
      { id: "Aoede", name: "Aoede (Gemini)" },
    ],
    modelListStyle: "dynamic",
    supportsStreaming: true,
    // OpenRouter accepts MP3 or raw PCM; Gemini models use PCM.
    supportedFormats: ["mp3", "pcm"],
    defaultUrl: "https://openrouter.ai/api/v1",
    defaultFormat: "mp3",
  };

  protected override extraHeaders(): Record<string, string> {
    return {
      "HTTP-Referer": "https://lumiverse.chat",
      "X-Title": "Lumiverse",
    };
  }

  private responseFormat(request: TtsRequest): string {
    return /^google\/gemini-/i.test(request.model)
      ? "pcm"
      : request.outputFormat || this.capabilities.defaultFormat;
  }

  protected override buildBody(request: TtsRequest): Record<string, any> {
    const body = super.buildBody(request);
    body.response_format = this.responseFormat(request);
    // OpenRouter maps Gemini delivery instructions to its speech metadata.
    const style = resolveGeminiTtsSpeechStyle(request);
    if (style) {
      body.instructions = style;
    } else if (request.parameters.instructions && /gpt-4o-mini-tts/i.test(request.model)) {
      body.instructions = request.parameters.instructions;
    }
    return body;
  }

  override async synthesize(apiKey: string, apiUrl: string, request: TtsRequest): Promise<TtsResponse> {
    const result = await super.synthesize(apiKey, apiUrl, request);
    if (this.responseFormat(request) !== "pcm") return result;

    const sampleRate = Number(/\brate=(\d+)/i.exec(result.contentType)?.[1]) || 24000;
    const channels = Number(/\bchannels=(\d+)/i.exec(result.contentType)?.[1]) || 1;
    return {
      ...result,
      audioData: wrapPcmInWav(new Uint8Array(result.audioData), sampleRate, channels),
      contentType: "audio/wav",
    };
  }

  override async *synthesizeStream(
    apiKey: string,
    apiUrl: string,
    request: TtsRequest,
  ): AsyncGenerator<TtsStreamChunk, void, unknown> {
    if (this.responseFormat(request) !== "pcm") {
      yield* super.synthesizeStream(apiKey, apiUrl, request);
      return;
    }

    const result = await this.synthesize(apiKey, apiUrl, request);
    yield {
      data: new Uint8Array(result.audioData), done: false,
      kind: "audio_file", mimeType: result.contentType,
    };
    yield {
      data: new Uint8Array(0), done: true,
      kind: "audio_file", mimeType: result.contentType,
    };
  }

  /**
   * TTS-capable models on OpenRouter are surfaced via the Models API filtered by
   * `output_modalities=speech`. The generic name-based filter used by the base
   * class misses models like `microsoft/mai-voice-2`, so we override.
   */
  override async listModels(apiKey: string, apiUrl: string): Promise<Array<{ id: string; label: string }>> {
    const url = `${this.baseUrl(apiUrl)}/models?output_modalities=speech`;
    const data = await fetchProviderJson<any>(this.displayName, "model listing", url, {
      headers: this.headers(apiKey),
    });
    const models: Array<{ id: string; label: string }> = (data?.data || [])
      .map((m: any) => ({ id: m.id, label: m.name || m.id }))
      .filter((m: { id: string }) => typeof m.id === "string" && m.id.length > 0)
      .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
    return models;
  }

  /**
   * Voice ids OpenRouter publishes for the selected model. A model listed with
   * no voices, such as Fish Audio's, takes a voice id from its own catalog, so
   * the list is empty rather than filled with another model's voices.
   */
  override async listVoices(
    _apiKey: string,
    apiUrl: string,
    options?: TtsVoiceListOptions,
  ): Promise<TtsVoice[]> {
    const model = options?.model?.trim();
    const fallback = this.capabilities.staticVoices || [];
    if (!model) return fallback;
    const slug = /^([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._:-]*)$/i.exec(model);
    if (!slug) return fallback;

    let entry: OpenRouterSpeechModel;
    try {
      entry = await fetchProviderJson<OpenRouterSpeechModel>(
        this.displayName,
        "voice listing",
        `${this.baseUrl(apiUrl)}/audio/speech/models/${slug[1]}/${encodeURIComponent(slug[2]!)}`,
        { signal: AbortSignal.timeout(10_000) },
      );
    } catch (error) {
      if (error instanceof ProviderRequestError && error.status === 404) return fallback;
      throw error;
    }

    const endpoints = Array.isArray(entry?.endpoints) ? entry.endpoints : [];
    const voices = new Set<string>();
    for (const source of [entry, ...endpoints]) {
      if (!Array.isArray(source?.output_modalities)) continue;
      const values = source.output_modalities.find((output) => output?.type === "speech")?.supported_parameters?.voice?.values;
      if (!Array.isArray(values)) continue;
      for (const voice of values) {
        if (typeof voice === "string" && voice.trim()) voices.add(voice);
      }
    }
    return Array.from(voices, (id) => ({ id, name: id }));
  }
}
