import { OpenAICompatibleProvider } from "./openai-compatible";
import { COMMON_PARAMS, type ProviderCapabilities } from "../param-schema";
import { incompleteStream } from "../provider-sse";
import type { GenerationRequest, GenerationResponse, LlmMessage, StreamChunk } from "../types";
import { OpenRouterContinuation, addOpenRouterUsage } from "./openrouter-continuation";
import { fetchProviderJson, ProviderRequestError, throwProviderResponseError } from "../../utils/provider-errors";

/** Cached model metadata from OpenRouter's /models endpoint. */
export interface OpenRouterModelInfo {
  id: string;
  name: string;
  context_length: number;
  pricing: {
    prompt: string;
    completion: string;
    request?: string;
    image?: string;
  };
  top_provider?: {
    context_length?: number;
    max_completion_tokens?: number;
    is_moderated?: boolean;
  };
  architecture?: {
    tokenizer?: string;
    instruct_type?: string;
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
  supported_parameters?: string[];
}

/** OpenRouter provider routing configuration (stored in connection metadata.openrouter). */
export interface OpenRouterProviderRouting {
  order?: string[];
  allow_fallbacks?: boolean;
  require_parameters?: boolean;
  data_collection?: "allow" | "deny";
  ignore?: string[];
  only?: string[];
  quantizations?: string[];
  sort?: string;
  max_prompt_price?: number;
  max_completion_price?: number;
}

/** OpenRouter plugin configuration. */
export interface OpenRouterPlugin {
  id: string;
  enabled?: boolean;
  [key: string]: any;
}

/** Shape of metadata.openrouter on connection profiles. */
export interface OpenRouterConnectionSettings {
  provider_routing?: OpenRouterProviderRouting;
  plugins?: OpenRouterPlugin[];
  middle_out_compression?: boolean;
  replay_encrypted_reasoning?: boolean;
  auto_continue?: boolean;
  /** Total output budget allowed when automatically extending a response. */
  continuation_max_tokens?: number;
}

// In-memory caches with TTL
const _modelCache = new Map<string, { data: OpenRouterModelInfo[]; fetchedAt: number }>();
const _endpointCache = new Map<string, { data: OpenRouterProviderEntry[]; fetchedAt: number }>();
let _providerListCache: { data: OpenRouterProviderEntry[]; fetchedAt: number } | null = null;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ENDPOINT_CACHE_ENTRIES = 100;

// Upload/browser MIME labels for the formats documented by OpenRouter.
const IMAGE_MIME_ALIASES: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
};

const VIDEO_MIME_ALIASES: Readonly<Record<string, string>> = {
  "video/quicktime": "video/mov",
  "video/x-m4v": "video/mp4",
  "video/mpg": "video/mpeg",
};

const AUDIO_FORMAT_ALIASES: Readonly<Record<string, string>> = {
  mpeg: "mp3",
  "x-mp3": "mp3",
  "x-wav": "wav",
  wave: "wav",
  "x-aiff": "aiff",
  "x-flac": "flac",
};

/** Routing variants use the base model's endpoints; catalog variants such as :free retain their identity. */
export function normalizeOpenRouterEndpointModel(model: string): string | null {
  const normalized = model.trim().replace(/(?::(?:floor|nitro|exacto))+$/, "");
  const parts = normalized.split("/");
  if (parts.length !== 2 || parts.some((part) => !part || part === "." || part === ".." || /[\s?#\\]/.test(part))) return null;
  return normalized;
}

/** Drop provider metadata that can be fetched again on demand. */
export function clearOpenRouterMetadataCache(): void {
  _modelCache.clear();
  _endpointCache.clear();
  _providerListCache = null;
}

export class OpenRouterProvider extends OpenAICompatibleProvider {
  readonly name = "openrouter";
  readonly displayName = "OpenRouter";
  readonly defaultUrl = "https://openrouter.ai/api/v1";

  readonly capabilities: ProviderCapabilities = {
    parameters: {
      temperature: { ...COMMON_PARAMS.temperature, max: 2 },
      max_tokens: COMMON_PARAMS.max_tokens,
      top_p: COMMON_PARAMS.top_p,
      top_k: COMMON_PARAMS.top_k,
      frequency_penalty: COMMON_PARAMS.frequency_penalty,
      presence_penalty: COMMON_PARAMS.presence_penalty,
      stop: COMMON_PARAMS.stop,
      min_p: COMMON_PARAMS.min_p,
      repetition_penalty: COMMON_PARAMS.repetition_penalty,
    },
    requiresMaxTokens: false,
    supportsSystemRole: true,
    supportsStreaming: true,
    apiKeyRequired: true,
    modelListStyle: "openai",
    // OpenRouter preserves reasoning across tool calls via its normalized,
    // opaque `reasoning_details` blocks. OpenAICompatibleProvider captures them
    // (streaming + non-streaming) and flattenForChat replays the sequence
    // verbatim on the assistant message, so the structured continuation keeps
    // chain-of-thought intact across tool calls for any upstream model that
    // supports it (Claude, Gemini, Kimi, GLM, MiniMax, …). Enable upstream
    // reasoning by passing the `reasoning` param (sent via passthrough).
    interleavedThinking: true,
  };

  async generate(apiKey: string, apiUrl: string, request: GenerationRequest): Promise<GenerationResponse> {
    let content = "";
    let reasoning = "";
    let terminal: StreamChunk | undefined;
    for await (const chunk of this.generateHops(apiKey, apiUrl, request, false)) {
      content += chunk.token;
      reasoning += chunk.reasoning ?? "";
      if (chunk.finish_reason) terminal = chunk;
    }
    request.signal?.throwIfAborted();
    if (!terminal?.finish_reason) throw incompleteStream(this.displayName);
    const { token: _, ...result } = terminal!;
    return { ...result, content, reasoning: reasoning || undefined, finish_reason: terminal.finish_reason };
  }

  async *generateStream(apiKey: string, apiUrl: string, request: GenerationRequest): AsyncGenerator<StreamChunk> {
    yield* this.generateHops(apiKey, apiUrl, request, true);
  }

  /** Keep the original conversation fixed; only the last checkpoint and budget change. */
  private async *generateHops(
    apiKey: string, apiUrl: string, request: GenerationRequest, stream: boolean,
  ): AsyncGenerator<StreamChunk> {
    const continuation = new OpenRouterContinuation(request);
    let hop = request;
    let usage: StreamChunk["usage"];
    const details: Record<string, unknown>[] = [];
    while (!request.signal?.aborted) {
      let terminal: StreamChunk | undefined;
      let hopUsage: StreamChunk["usage"];
      const chunks = stream
        ? super.generateStream(apiKey, apiUrl, hop)
        : (async function* (result: GenerationResponse) {
            const { content, ...rest } = result;
            yield { ...rest, token: content };
          })(await super.generate(apiKey, apiUrl, hop));
      for await (const chunk of chunks) {
        if (chunk.usage) hopUsage = chunk.usage; // snapshots, including a repeated terminal usage
        if (chunk.finish_reason) terminal = chunk;
        // Consumers stop at the first finish reason. Hide intermediate stops and
        // emit reasoning carriers only once, on the combined terminal chunk.
        if (chunk.token || chunk.reasoning) yield { token: chunk.token, reasoning: chunk.reasoning };
      }
      if (request.signal?.aborted || !terminal) return;
      usage = addOpenRouterUsage(usage, hopUsage);
      // Checkpoints can be megabytes and are only valid for this exact request.
      details.push(...(terminal.reasoning_details ?? []).filter((d) => d.id !== "gemini-continuation"));
      const next = continuation.next(terminal, hopUsage);
      if (!next) {
        yield { ...terminal, token: "", reasoning: undefined, reasoning_details: details.length ? details : undefined, usage };
        return;
      }
      if (usage) yield { token: "", usage };
      hop = next;
    }
  }

  protected extraHeaders(): Record<string, string> {
    return {
      "HTTP-Referer": "https://lumiverse.chat",
      "X-Title": "Lumiverse",
      "X-OpenRouter-Categories": "ai-chat,roleplay",
    };
  }

  protected formatContent(message: LlmMessage): string | any[] {
    if (typeof message.content === "string") return message.content;
    return message.content.flatMap((part) => {
      if (part.type === "image") {
        const mimeType = part.mime_type.split(";", 1)[0].trim().toLowerCase();
        // Chat Completions uses image_url with a data URL for private uploads.
        // Omit optional detail to retain OpenRouter's auto default.
        // https://openrouter.ai/docs/api_reference/overview
        return [{ type: "image_url", image_url: {
          url: `data:${IMAGE_MIME_ALIASES[mimeType] ?? mimeType};base64,${part.data}`,
        } }];
      }
      if (part.type === "audio") {
        // OpenRouter expects raw base64 plus a format, not a MIME type or data URL.
        // Normalize older attachments too; only new uploads pass through audio.service.
        // https://openrouter.ai/docs/guides/overview/multimodal/audio
        const subtype = part.mime_type.split(";", 1)[0].trim().toLowerCase().split("/")[1];
        return [{ type: "input_audio", input_audio: {
          data: part.data,
          format: AUDIO_FORMAT_ALIASES[subtype] ?? subtype,
        } }];
      }
      if (part.type !== "video") return super.formatContent({ ...message, content: [part] });
      const mimeType = part.mime_type.trim().toLowerCase();
      // Chat Completions uses video_url (Responses uses input_video).
      // Local attachments require inline data URLs, not private server URLs:
      // https://openrouter.ai/docs/guides/overview/multimodal/videos
      return [{ type: "video_url", video_url: {
        url: `data:${VIDEO_MIME_ALIASES[mimeType] ?? mimeType};base64,${part.data}`,
      } }];
    });
  }

  /**
   * Override buildBody to inject OpenRouter-specific fields from parameters:
   * - provider routing (order, allow_fallbacks, etc.)
   * - plugins (web search, response healing, context compression)
   * These are passed via GenerationRequest.parameters._openrouter which is
   * injected by the generate service from connection metadata.
   */
  protected buildBody(request: GenerationRequest, stream: boolean): any {
    const body = super.buildBody(request, stream);
    const orSettings = request.parameters?._openrouter as OpenRouterConnectionSettings | undefined;

    // Remove internal key so it doesn't reach the API
    delete body._openrouter;

    if (stream && orSettings?.auto_continue === true) {
      body.stream_options = { ...body.stream_options, include_usage: true };
    }

    // Provider routing
    if (orSettings?.provider_routing) {
      const routing = orSettings.provider_routing;
      const providerObj: Record<string, any> = {};
      if (routing.order?.length) providerObj.order = routing.order;
      if (routing.allow_fallbacks !== undefined) providerObj.allow_fallbacks = routing.allow_fallbacks;
      if (routing.require_parameters !== undefined) providerObj.require_parameters = routing.require_parameters;
      if (routing.data_collection) providerObj.data_collection = routing.data_collection;
      if (routing.ignore?.length) providerObj.ignore = routing.ignore;
      if (routing.only?.length) providerObj.only = routing.only;
      if (routing.quantizations?.length) providerObj.quantizations = routing.quantizations;
      if (routing.sort) providerObj.sort = routing.sort;
      if (Object.keys(providerObj).length > 0) body.provider = providerObj;
      if (routing.max_prompt_price !== undefined || routing.max_completion_price !== undefined) {
        // Adding a cap must preserve routing constraints from the custom body.
        const customRouting = request.parameters?.provider;
        const customProvider = customRouting && typeof customRouting === "object" && !Array.isArray(customRouting) ? customRouting : {};
        const maxPrice = { ...customProvider.max_price };
        for (const [key, value] of [
          ["prompt", routing.max_prompt_price],
          ["completion", routing.max_completion_price],
        ] as const) {
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
            throw new Error(`Invalid OpenRouter provider.max_price.${key}`);
          }
          const customCap = maxPrice[key];
          const customRate = typeof customCap === "string" && customCap.trim() ? Number(customCap) : customCap;
          if (typeof customRate !== "number" || !Number.isFinite(customRate) || customRate < 0 || customRate > value) {
            maxPrice[key] = value;
          }
        }
        body.provider = { ...customProvider, ...providerObj, max_price: maxPrice };
      }
    }

    // Plugins
    if (orSettings?.plugins?.length) {
      body.plugins = orSettings.plugins;
    }

    return body;
  }

  /**
   * Validate key using OpenRouter's dedicated /key endpoint which returns
   * credit info. Falls back to /models if /key fails.
   */
  async validateKey(apiKey: string, apiUrl: string): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl(apiUrl)}/key`, {
        headers: this.headers(apiKey),
      });
      if (res.ok) return true;
      if (res.status === 401 || res.status === 403) {
        await throwProviderResponseError(this.displayName, "authentication", res);
      }
      // Fall back to models endpoint
      return super.validateKey(apiKey, apiUrl);
    } catch (err) {
      if (err instanceof ProviderRequestError) throw err;
      throw new ProviderRequestError({
        provider: this.displayName,
        operation: "authentication",
        detail: err instanceof Error ? err.message : "network request failed",
        retryable: true,
      });
    }
  }

  /**
   * Fetch models from OpenRouter with rich metadata. Caches results for 5 minutes.
   * Returns sorted model IDs for the standard listModels interface.
   */
  async listModels(apiKey: string, apiUrl: string): Promise<string[]> {
    const models = await this.fetchModelsWithMetadata(apiKey, apiUrl);
    return models.map((m) => m.id).sort();
  }

  /**
   * Fetch full model metadata from OpenRouter. Cached in-memory with TTL.
   * Used by the credits/models info endpoint.
   */
  async fetchModelsWithMetadata(
    apiKey: string,
    apiUrl: string,
    opts?: { outputModalities?: string },
  ): Promise<OpenRouterModelInfo[]> {
    const cacheKey = opts?.outputModalities?.trim() || "default";
    const cached = _modelCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
      return cached.data;
    }

    const url = new URL(`${this.baseUrl(apiUrl)}/models`);
    if (opts?.outputModalities?.trim()) {
      url.searchParams.set("output_modalities", opts.outputModalities.trim());
    }

    try {
      const data = await fetchProviderJson<any>(this.displayName, "model listing", url.toString(), {
        headers: this.headers(apiKey),
      });
      const models: OpenRouterModelInfo[] = (data.data || []).map((m: any) => ({
        id: m.id,
        name: m.name,
        context_length: m.context_length,
        pricing: m.pricing || {},
        top_provider: m.top_provider,
        architecture: m.architecture,
        supported_parameters: m.supported_parameters,
      }));
      _modelCache.set(cacheKey, { data: models, fetchedAt: Date.now() });
      return models;
    } catch (err) {
      if (cached?.data) return cached.data;
      throw err;
    }
  }

  /**
   * Fetch user credit/usage info from OpenRouter's /key endpoint.
   */
  async fetchCredits(apiKey: string, apiUrl: string): Promise<OpenRouterCreditsInfo | null> {
    try {
      const res = await fetch(`${this.baseUrl(apiUrl)}/key`, {
        headers: this.headers(apiKey),
      });
      if (!res.ok) return null;
      const raw = (await res.json()) as any;
      // Response is wrapped in { data: { ... } }
      const d = raw.data ?? raw;
      return {
        label: d.label ?? null,
        limit: d.limit ?? null,
        limit_remaining: d.limit_remaining ?? null,
        limit_reset: d.limit_reset ?? null,
        usage: d.usage ?? 0,
        usage_daily: d.usage_daily ?? 0,
        usage_weekly: d.usage_weekly ?? 0,
        usage_monthly: d.usage_monthly ?? 0,
        is_free_tier: d.is_free_tier ?? false,
      };
    } catch {
      return null;
    }
  }

  /**
   * Fetch generation stats for a specific generation ID.
   */
  async fetchGenerationStats(apiKey: string, apiUrl: string, generationId: string): Promise<any | null> {
    try {
      const res = await fetch(`${this.baseUrl(apiUrl)}/generation?id=${encodeURIComponent(generationId)}`, {
        headers: this.headers(apiKey),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  /**
   * Fetch the list of upstream providers from OpenRouter. Cached in-memory.
   */
  async fetchProviderList(apiKey: string, apiUrl: string): Promise<OpenRouterProviderEntry[]> {
    if (_providerListCache && Date.now() - _providerListCache.fetchedAt < MODEL_CACHE_TTL_MS) {
      return _providerListCache.data;
    }

    try {
      const res = await fetch(`${this.baseUrl(apiUrl)}/providers`, {
        headers: this.headers(apiKey),
      });
      if (!res.ok) return _providerListCache?.data || [];
      const raw = (await res.json()) as any;
      const list: OpenRouterProviderEntry[] = (raw.data || []).map((p: any) => ({
        name: p.name,
        slug: p.slug,
      }));
      _providerListCache = { data: list, fetchedAt: Date.now() };
      return list;
    } catch {
      return _providerListCache?.data || [];
    }
  }

  /** Discover exact endpoint tags, including Flex tiers and regional variants, for one model. */
  async fetchModelEndpoints(apiKey: string, apiUrl: string, model: string): Promise<OpenRouterProviderEntry[]> {
    const modelId = normalizeOpenRouterEndpointModel(model);
    if (!modelId) throw new Error("A model ID in author/model format is required");
    const baseUrl = this.baseUrl(apiUrl);
    const cacheKey = `${baseUrl}/models/${modelId}`;
    const cached = _endpointCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) return cached.data;

    const modelPath = modelId.split("/").map(encodeURIComponent).join("/");
    const raw = await fetchProviderJson<{ data?: { endpoints?: { provider_name: string; tag: string }[] } }>(
      this.displayName, "endpoint listing", `${baseUrl}/models/${modelPath}/endpoints`,
      { headers: this.headers(apiKey) },
    );
    const endpoints = new Map<string, OpenRouterProviderEntry>();
    for (const endpoint of raw.data?.endpoints || []) {
      if (typeof endpoint.tag !== "string" || !endpoint.tag.trim() || typeof endpoint.provider_name !== "string") continue;
      endpoints.set(endpoint.tag, { name: endpoint.provider_name, slug: endpoint.tag });
    }
    const data = [...endpoints.values()];
    if (_endpointCache.size >= MAX_ENDPOINT_CACHE_ENTRIES) {
      const oldest = _endpointCache.keys().next();
      if (!oldest.done) _endpointCache.delete(oldest.value);
    }
    _endpointCache.set(cacheKey, { data, fetchedAt: Date.now() });
    return data;
  }
}

export interface OpenRouterProviderEntry {
  name: string;
  slug: string;
}

export interface OpenRouterCreditsInfo {
  label: string | null;
  limit: number | null;
  limit_remaining: number | null;
  limit_reset: string | null;
  usage: number;
  usage_daily: number;
  usage_weekly: number;
  usage_monthly: number;
  is_free_tier: boolean;
}
