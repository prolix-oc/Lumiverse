import { parseGoogleResponse, readGoogleStream } from "./google-response";
import { omitDisabledPenalties } from "../generation-parameters";
import type { LlmProvider } from "../provider";
import { COMMON_PARAMS, type ProviderCapabilities } from "../param-schema";
import { fetchWithPreflightAbort, readJsonWithAbort } from "../stream-utils";
import { getTextContent, type GenerationRequest, type GenerationResponse, type StreamChunk, type LlmMessage, type LlmMessagePart } from "../types";
import { fetchProviderJson, throwProviderResponseError } from "../../utils/provider-errors";
import { sanitizeGeminiSchema } from "./google";
import {
  appendGoogleSearchTool,
  buildGoogleSearchTool,
  GOOGLE_SEARCH_HANDLED_PARAMS,
  GOOGLE_SEARCH_PARAMETERS,
} from "./google-search";
import { splitLeadingSystemMessagePrefix } from "../system-message-prefix";
import { GOOGLE_MEDIA_HANDLED_PARAMS, GOOGLE_MEDIA_PARAMETERS, normalizeGoogleMediaMimeType, resolveGoogleMediaResolution } from "./google-media";
import { AnthropicProvider } from "./anthropic";
import { OpenAICompatibleProvider } from "./openai-compatible";

// ── Service account JWT → OAuth2 access token ──────────────────────────────

export interface ServiceAccountCredentials {
  type: string;
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  token_uri: string;
}

interface CachedToken {
  accessToken: string;
  /** Epoch seconds when the token expires */
  expiresAt: number;
}

const TOKEN_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const TOKEN_REFRESH_MARGIN = 300; // refresh 5 min before expiry

/** Per-connection token cache keyed by client_email. */
const tokenCache = new Map<string, CachedToken>();

/**
 * Cap on cached tokens. Long-running deployments that rotate through many
 * service accounts (e.g. a multi-tenant Vertex setup) used to grow this map
 * without bound. We evict the oldest entry by insertion order when the cap
 * is hit, and a periodic sweep drops entries that have already expired so
 * idle accounts don't squat on cache slots.
 */
const TOKEN_CACHE_MAX = 256;
const TOKEN_CACHE_SWEEP_MS = 5 * 60 * 1000;
let _vertexSweepTimer: ReturnType<typeof setInterval> | null = null;

function ensureVertexCacheSweep(): void {
  if (_vertexSweepTimer) return;
  _vertexSweepTimer = setInterval(() => {
    const now = Math.floor(Date.now() / 1000);
    for (const [key, entry] of tokenCache) {
      if (entry.expiresAt <= now) tokenCache.delete(key);
    }
  }, TOKEN_CACHE_SWEEP_MS);
  if (typeof (_vertexSweepTimer as { unref?: () => void }).unref === "function") {
    (_vertexSweepTimer as { unref: () => void }).unref();
  }
}

export function stopVertexTokenSweep(): void {
  if (_vertexSweepTimer) {
    clearInterval(_vertexSweepTimer);
    _vertexSweepTimer = null;
  }
}

function base64urlEncode(input: string | ArrayBuffer): string {
  const bytes = typeof input === "string"
    ? new TextEncoder().encode(input)
    : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function importPKCS8Key(pem: string): Promise<CryptoKey> {
  const pemBody = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binaryDer = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    binaryDer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function createSignedJwt(sa: ServiceAccountCredentials): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: sa.private_key_id };
  const payload = {
    iss: sa.client_email,
    scope: TOKEN_SCOPE,
    aud: sa.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };

  const encodedHeader = base64urlEncode(JSON.stringify(header));
  const encodedPayload = base64urlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const key = await importPKCS8Key(sa.private_key);
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );

  return `${signingInput}.${base64urlEncode(signature)}`;
}

export async function getAccessToken(sa: ServiceAccountCredentials): Promise<string> {
  ensureVertexCacheSweep();
  const now = Math.floor(Date.now() / 1000);
  const cached = tokenCache.get(sa.client_email);
  if (cached && now < cached.expiresAt - TOKEN_REFRESH_MARGIN) {
    return cached.accessToken;
  }

  const jwt = await createSignedJwt(sa);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${jwt}`,
  });

  if (!res.ok) {
    await throwProviderResponseError("Vertex AI", "authentication", res);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  const token: CachedToken = {
    accessToken: data.access_token,
    expiresAt: now + data.expires_in,
  };
  // FIFO eviction once we hit the cap. We refresh the entry below so a
  // currently-active service account never gets evicted in favor of a colder
  // one (we delete then re-set, which moves to the back of insertion order).
  if (tokenCache.size >= TOKEN_CACHE_MAX && !tokenCache.has(sa.client_email)) {
    const oldest = tokenCache.keys().next();
    if (!oldest.done) tokenCache.delete(oldest.value);
  }
  tokenCache.delete(sa.client_email);
  tokenCache.set(sa.client_email, token);
  return token.accessToken;
}

/** Parse the service account JSON stored as the "API key" secret. */
export function parseServiceAccount(apiKey: string): ServiceAccountCredentials {
  try {
    const sa = JSON.parse(apiKey);
    if (!sa.private_key || !sa.client_email || !sa.project_id) {
      throw new Error("Missing required fields (private_key, client_email, project_id)");
    }
    return sa as ServiceAccountCredentials;
  } catch (e: any) {
    throw new Error(`Invalid service account JSON: ${e.message}`);
  }
}

/**
 * Resolve the API hostname for a given Vertex AI location.
 *
 * Per Google's @google/genai SDK (`_api_client.ts`):
 *   - `global`  → `https://aiplatform.googleapis.com/` (un-prefixed)
 *   - regional  → `https://{location}-aiplatform.googleapis.com/`
 *
 * There is no `global-aiplatform.googleapis.com` host — that was an
 * incorrect guess. All Vertex operations (generate, stream, list publishers)
 * use the same host pattern.
 */
export function vertexHostForLocation(location: string): string {
  if (!location || location === "global") return "https://aiplatform.googleapis.com";
  return `https://${location}-aiplatform.googleapis.com`;
}

/**
 * List Vertex AI locations available to the service account's project.
 * Uses the global endpoint since the caller doesn't have a region yet.
 */
export async function listVertexLocations(apiKey: string): Promise<string[]> {
  const sa = parseServiceAccount(apiKey);
  const accessToken = await getAccessToken(sa);
  const allLocations: string[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams();
    if (pageToken) params.set("pageToken", pageToken);
    const url = `https://aiplatform.googleapis.com/v1/projects/${sa.project_id}/locations${params.toString() ? `?${params}` : ""}`;
    const data = await fetchProviderJson<any>("Vertex AI", "region listing", url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const locations: any[] = data.locations || [];
    for (const loc of locations) {
      const id: string = loc.locationId || loc.name?.split("/").pop() || "";
      if (id) allLocations.push(id);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return allLocations.sort();
}

// ── Model Garden protocol routing ──────────────────────────────────────────

export type VertexModelRoute =
  | { protocol: "gemini"; publisher: "google"; model: string }
  | { protocol: "anthropic"; publisher: "anthropic"; model: string }
  | { protocol: "openai"; publisher: string; model: string; publisherEndpoint: boolean };

/** Publishers whose managed partner API uses OpenAI-shaped rawPredict rather
 * than the shared OpenAI endpoint. Open MaaS publishers use `endpoints/openapi`.
 */
const OPENAI_RAW_PREDICT_PUBLISHERS = new Set(["ai21", "mistralai"]);

/** Publisher catalogs that contain managed text-generation APIs supported by
 * the routing above. Open-model catalogs are filtered to their `-maas` entries
 * so self-deploy-only Model Garden cards are not presented as callable APIs.
 */
const VERTEX_MANAGED_PUBLISHERS = [
  "google",
  "anthropic",
  "ai21",
  "mistralai",
  "xai",
  "meta",
  "deepseek-ai",
  "qwen",
  "moonshotai",
  "minimaxai",
  "zai-org",
  "openai",
] as const;

const VERTEX_OPEN_MAAS_PUBLISHERS = new Set([
  "meta",
  "deepseek-ai",
  "qwen",
  "moonshotai",
  "minimaxai",
  "zai-org",
  "openai",
]);

/** Model Garden documentation sometimes presents only a bare model name even
 * though the shared Chat Completions API requires `publisher/model`.
 */
const MODEL_PUBLISHER_PREFIXES: Array<[RegExp, string]> = [
  [/^claude(?:-|$)/i, "anthropic"],
  [/^(?:mistral|codestral)(?:-|$)/i, "mistralai"],
  [/^jamba(?:-|$)/i, "ai21"],
  [/^grok(?:-|$)/i, "xai"],
  [/^llama(?:-|$)/i, "meta"],
  [/^deepseek(?:-|$)/i, "deepseek-ai"],
  [/^qwen(?:-|$)/i, "qwen"],
  [/^kimi(?:-|$)/i, "moonshotai"],
  [/^minimax(?:-|$)/i, "minimaxai"],
  [/^glm(?:-|$)/i, "zai-org"],
  [/^gpt-oss(?:-|$)/i, "openai"],
  [/^gemma.*-maas(?:$|[-.:@])/i, "google"],
];

/**
 * Resolve the protocol required by a Vertex Model Garden identifier.
 *
 * Accepted forms include the bare IDs shown on model cards, `publisher/model`,
 * `publishers/{publisher}/models/{model}`, and fully-qualified Vertex resource
 * names. Unknown bare IDs retain the historical Gemini behavior.
 */
export function resolveVertexModelRoute(input: string): VertexModelRoute {
  let value = (input || "").trim().replace(/^\/+|\/+$/g, "");
  let publisher: string | undefined;
  let model = value;

  const resource = value.match(/(?:^|\/)publishers\/([^/]+)\/models\/(.+)$/i);
  if (resource) {
    publisher = resource[1].toLowerCase();
    model = resource[2];
  } else {
    model = model.replace(/^models\//i, "");
    const slash = model.indexOf("/");
    if (slash > 0) {
      publisher = model.slice(0, slash).toLowerCase();
      model = model.slice(slash + 1);
    }
  }

  if (!publisher) {
    publisher = MODEL_PUBLISHER_PREFIXES.find(([pattern]) => pattern.test(model))?.[1];
  }

  if (publisher === "anthropic") {
    return { protocol: "anthropic", publisher, model };
  }

  // Bare IDs have always meant a Google model on this connection. Keep that
  // compatibility, while an inferred `google/*-maas` ID uses Chat Completions.
  if (!publisher || (publisher === "google" && !/-maas(?:$|[-.:@])/i.test(model))) {
    return { protocol: "gemini", publisher: "google", model };
  }

  return {
    protocol: "openai",
    publisher,
    model: `${publisher}/${model}`,
    publisherEndpoint: OPENAI_RAW_PREDICT_PUBLISHERS.has(publisher),
  };
}

const VERTEX_OPENAI_CAPABILITIES: ProviderCapabilities = {
  parameters: {
    temperature: { ...COMMON_PARAMS.temperature, max: 2 },
    max_tokens: COMMON_PARAMS.max_tokens,
    top_p: COMMON_PARAMS.top_p,
    top_k: COMMON_PARAMS.top_k,
    frequency_penalty: COMMON_PARAMS.frequency_penalty,
    presence_penalty: COMMON_PARAMS.presence_penalty,
    stop: COMMON_PARAMS.stop,
  },
  requiresMaxTokens: false,
  supportsSystemRole: true,
  supportsStreaming: true,
  apiKeyRequired: true,
  modelListStyle: "none",
};

/** Reuse the existing OpenAI serializer/parser against a fully-resolved Vertex
 * Chat Completions or partner rawPredict URL.
 */
class VertexOpenAIAdapter extends OpenAICompatibleProvider {
  readonly name = "google_vertex";
  readonly displayName = "Google Vertex AI";
  readonly defaultUrl = "";
  readonly capabilities = VERTEX_OPENAI_CAPABILITIES;

  protected override chatCompletionsUrl(apiUrl: string): string {
    return apiUrl;
  }
}

/** Reuse Anthropic's native Messages wire format and response parser while
 * adapting authentication, URL, and the Vertex-only body version field.
 */
class VertexAnthropicAdapter extends AnthropicProvider {
  override readonly name = "google_vertex";
  override readonly displayName = "Google Vertex AI";
  override readonly defaultUrl = "";

  protected override requestHeaders(
    accessToken: string,
    _request: GenerationRequest,
  ): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    };
  }

  protected override messagesUrl(
    apiUrl: string,
    _request: GenerationRequest,
    stream: boolean,
  ): string {
    return `${apiUrl}:${stream ? "streamRawPredict" : "rawPredict"}`;
  }

  protected override buildBody(request: GenerationRequest, stream: boolean): any {
    const body = super.buildBody(request, stream);
    delete body.model;
    body.anthropic_version = "vertex-2023-10-16";
    return body;
  }
}

const vertexOpenAIAdapter = new VertexOpenAIAdapter();
const vertexAnthropicAdapter = new VertexAnthropicAdapter();

// ── Provider implementation ────────────────────────────────────────────────

export class GoogleVertexProvider implements LlmProvider {
  readonly name = "google_vertex";
  readonly displayName = "Google Vertex AI";
  readonly defaultUrl = "https://aiplatform.googleapis.com";

  readonly capabilities: ProviderCapabilities = {
    parameters: {
      temperature: { ...COMMON_PARAMS.temperature, max: 2 },
      max_tokens: COMMON_PARAMS.max_tokens,
      top_p: COMMON_PARAMS.top_p,
      top_k: COMMON_PARAMS.top_k,
      stop: COMMON_PARAMS.stop,
      ...GOOGLE_SEARCH_PARAMETERS,
      ...GOOGLE_MEDIA_PARAMETERS,
    },
    requiresMaxTokens: false,
    supportsSystemRole: true,
    supportsStreaming: true,
    apiKeyRequired: true, // We use the "API key" slot to store the service account JSON
    modelListStyle: "none", // Vertex model list requires project/location — handled in listModels()
    // Same as Gemini API: reasoning is preserved across tool calls via the
    // opaque `thoughtSignature` on each functionCall part, captured onto
    // ToolCallResult.thought_signature and re-emitted by formatParts.
    interleavedThinking: true,
  };

  /** Build the Vertex AI base URL for model operations (generate, stream, etc.). */
  private endpointBase(projectId: string, location: string): string {
    const host = vertexHostForLocation(location);
    return `${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models`;
  }

  /** Build a managed publisher-model endpoint without its prediction method. */
  private publisherModelEndpoint(
    projectId: string,
    location: string,
    publisher: string,
    model: string,
  ): string {
    const host = vertexHostForLocation(location);
    return `${host}/v1/projects/${projectId}/locations/${location}/publishers/${publisher}/models/${model}`;
  }

  /** Build Vertex's shared OpenAI-compatible endpoint for open MaaS models. */
  private openAIEndpoint(projectId: string, location: string): string {
    const host = vertexHostForLocation(location);
    return `${host}/v1/projects/${projectId}/locations/${location}/endpoints/openapi/chat/completions`;
  }

  /** Strip resource-name prefixes so only the bare model ID hits the URL path. */
  private sanitizeModelId(model: string): string {
    return model
      .replace(/^publishers\/google\/models\//, "")
      .replace(/^projects\/[^/]+\/locations\/[^/]+\/publishers\/google\/models\//, "")
      .replace(/^models\//, "");
  }

  /** Google-only controls must not leak into Anthropic/OpenAI partner bodies. */
  private buildPartnerRequest(
    request: GenerationRequest,
    model: string,
  ): GenerationRequest {
    const parameters = { ...(request.parameters || {}) };
    for (const key of [
      ...GOOGLE_SEARCH_HANDLED_PARAMS,
      ...GOOGLE_MEDIA_HANDLED_PARAMS,
      "generationConfig",
      "thinkingConfig",
      "responseMimeType",
      "responseSchema",
      "responseJsonSchema",
      "safetySettings",
      "_replay_thought_signatures",
      "_streaming",
    ]) {
      delete parameters[key];
    }
    return { ...request, model, parameters };
  }

  /** Extract project_id and location from the resolved API URL. */
  private resolveProjectConfig(apiKey: string, apiUrl: string): { sa: ServiceAccountCredentials; projectId: string; location: string } {
    const sa = parseServiceAccount(apiKey);
    // Location is encoded in the URL by resolveEffectiveApiUrl (from metadata.vertex_region).
    // Regional: https://{location}-aiplatform.googleapis.com  →  extract location
    // Global:   https://aiplatform.googleapis.com             →  "global" (default)
    let location = "global";
    const parsedUrl = apiUrl || this.defaultUrl;
    const regionalMatch = parsedUrl.match(/^https?:\/\/([a-z0-9-]+)-aiplatform\.googleapis\.com/);
    if (regionalMatch) {
      location = regionalMatch[1];
    }

    return { sa, projectId: sa.project_id, location };
  }

  async generate(apiKey: string, apiUrl: string, request: GenerationRequest): Promise<GenerationResponse> {
    const { sa, projectId, location } = this.resolveProjectConfig(apiKey, apiUrl);
    const accessToken = await getAccessToken(sa);
    const route = resolveVertexModelRoute(request.model);

    if (route.protocol === "anthropic") {
      const endpoint = this.publisherModelEndpoint(projectId, location, route.publisher, route.model);
      return vertexAnthropicAdapter.generate(
        accessToken,
        endpoint,
        this.buildPartnerRequest(request, route.model),
      );
    }

    if (route.protocol === "openai") {
      const bareModel = route.model.slice(route.publisher.length + 1);
      const endpoint = route.publisherEndpoint
        ? this.publisherModelEndpoint(projectId, location, route.publisher, bareModel) + ":rawPredict"
        : this.openAIEndpoint(projectId, location);
      return vertexOpenAIAdapter.generate(
        accessToken,
        endpoint,
        this.buildPartnerRequest(request, route.publisherEndpoint ? bareModel : route.model),
      );
    }

    const base = this.endpointBase(projectId, location);
    const model = this.sanitizeModelId(route.model);
    const url = `${base}/${model}:generateContent`;
    const body = this.buildBody(request);

    const res = await fetchWithPreflightAbort(url, {
      method: "POST",
      timeout: request.providerIdleTimeoutMs,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    }, request.signal, { observer: request.onProviderRequest, provider: this.name, model: request.model, credentials: [apiKey, accessToken] });

    if (!res.ok) await throwProviderResponseError("Vertex AI", "generate", res, request.signal);

    const data = (await readJsonWithAbort<any>(res, request.signal)) as any;
    return parseGoogleResponse(data, this.displayName, request.parameters?._replay_thought_signatures === true);
  }

  async *generateStream(
    apiKey: string,
    apiUrl: string,
    request: GenerationRequest,
  ): AsyncGenerator<StreamChunk, void, unknown> {
    const { sa, projectId, location } = this.resolveProjectConfig(apiKey, apiUrl);
    const accessToken = await getAccessToken(sa);
    const route = resolveVertexModelRoute(request.model);

    if (route.protocol === "anthropic") {
      const endpoint = this.publisherModelEndpoint(projectId, location, route.publisher, route.model);
      yield* vertexAnthropicAdapter.generateStream(
        accessToken,
        endpoint,
        this.buildPartnerRequest(request, route.model),
      );
      return;
    }

    if (route.protocol === "openai") {
      const bareModel = route.model.slice(route.publisher.length + 1);
      const endpoint = route.publisherEndpoint
        ? this.publisherModelEndpoint(projectId, location, route.publisher, bareModel) + ":streamRawPredict"
        : this.openAIEndpoint(projectId, location);
      yield* vertexOpenAIAdapter.generateStream(
        accessToken,
        endpoint,
        this.buildPartnerRequest(request, route.publisherEndpoint ? bareModel : route.model),
      );
      return;
    }

    const base = this.endpointBase(projectId, location);
    const model = this.sanitizeModelId(route.model);
    const url = `${base}/${model}:streamGenerateContent?alt=sse`;
    const body = this.buildBody(request);

    const res = await fetchWithPreflightAbort(url, {
      method: "POST",
      timeout: request.providerIdleTimeoutMs,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    }, request.signal, { observer: request.onProviderRequest, provider: this.name, model: request.model, credentials: [apiKey, accessToken] });

    if (!res.ok) await throwProviderResponseError("Vertex AI", "stream", res, request.signal);

    yield* readGoogleStream(res, this.displayName, request.parameters?._replay_thought_signatures === true, request.signal, request.onResponseActivity);
  }

  async validateKey(apiKey: string, apiUrl: string): Promise<boolean> {
    const { sa, location } = this.resolveProjectConfig(apiKey, apiUrl);
    const accessToken = await getAccessToken(sa);
    const host = vertexHostForLocation(location);
    // See listModels() for URL rationale. The publisher-list endpoint is
    // un-prefixed (no project/location in the path) and lives at v1beta1.
    const url = `${host}/v1beta1/publishers/google/models?pageSize=1`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return res.ok;
  }

  async listModels(apiKey: string, apiUrl: string): Promise<string[]> {
    const { sa, location } = this.resolveProjectConfig(apiKey, apiUrl);
    const accessToken = await getAccessToken(sa);
    const host = vertexHostForLocation(location);
    const listPublisher = async (publisher: string): Promise<string[]> => {
      const models: string[] = [];
      let pageToken: string | undefined;

      do {
        const params = new URLSearchParams();
        if (pageToken) params.set("pageToken", pageToken);
        // Publisher model catalogs are un-prefixed (no project/location in
        // the path) and exposed by ModelGardenService at v1beta1.
        const url = `${host}/v1beta1/publishers/${publisher}/models${params.toString() ? `?${params}` : ""}`;
        const data = await fetchProviderJson<any>(this.displayName, "model listing", url, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const entries: any[] = data.publisherModels || data.models || data.tunedModels || [];
        for (const entry of entries) {
          const name: string = entry.name || "";
          const match = name.match(/(?:^|\/)publishers\/([^/]+)\/models\/(.+)$/i);
          const id = match?.[2] || name;
          if (!id) continue;
          // Open publisher catalogs also contain models that must be deployed
          // to a user-owned endpoint. Only their MaaS entries work through the
          // shared `openapi` endpoint used by this connection.
          if (VERTEX_OPEN_MAAS_PUBLISHERS.has(publisher) && !/-maas(?:$|[-.:@])/i.test(id)) {
            continue;
          }
          if (publisher === "google" && !/-maas(?:$|[-.:@])/i.test(id)) {
            models.push(id); // Preserve existing bare Gemini model IDs.
          } else {
            models.push(`${publisher}/${id}`);
          }
        }
        pageToken = data.nextPageToken;
      } while (pageToken);

      return models;
    };

    const results = await Promise.allSettled(
      VERTEX_MANAGED_PUBLISHERS.map((publisher) => listPublisher(publisher)),
    );
    const models = new Set<string>();
    for (const result of results) {
      if (result.status === "fulfilled") {
        for (const model of result.value) models.add(model);
      }
    }
    if (models.size === 0) {
      const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed) throw failed.reason;
    }
    return [...models].sort();
  }

  // ── Body building (mirrors GoogleProvider.buildBody) ──────────────────

  private formatParts(
    m: LlmMessage,
    toolNameById: Map<string, string>,
    replayThoughtSignatures: boolean,
  ): any[] {
    if (typeof m.content === "string") {
      return [{
        text: m.content,
        ...(m.role === "assistant" && replayThoughtSignatures && m.thought_signature
          ? { thoughtSignature: m.thought_signature }
          : {}),
      }];
    }
    const formatted = m.content.map((part: LlmMessagePart) => {
      switch (part.type) {
        case "text":
          return {
            text: part.text,
            ...(m.role === "assistant" && replayThoughtSignatures && part.thought_signature
              ? { thoughtSignature: part.thought_signature }
              : {}),
          };
        case "image":
        case "audio":
        case "video":
          return {
            inlineData: {
              mimeType: normalizeGoogleMediaMimeType(part.mime_type),
              data: part.data,
            },
          };
        case "tool_use":
          return { functionCall: { name: part.name, args: part.input }, thoughtSignature: part.thought_signature || "context_engineering_is_the_way_to_go" };
        case "tool_result": {
          let payload: unknown = part.content;
          try { payload = JSON.parse(part.content); } catch { /* keep as string */ }
          const key = part.is_error ? "error" : "output";
          const response: Record<string, unknown> = { [key]: payload };
          const name = toolNameById.get(part.tool_use_id) ?? "tool";
          return { functionResponse: { name, response } };
        }
        default:
          return { text: "" };
      }
    });
    if (m.role === "assistant" && replayThoughtSignatures && m.thought_signature) {
      const target = [...formatted].reverse().find((part) =>
        Object.hasOwn(part, "text") || Object.hasOwn(part, "inlineData"),
      );
      if (target) target.thoughtSignature = m.thought_signature;
    }
    return formatted;
  }

  private buildToolNameMap(messages: readonly LlmMessage[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const m of messages) {
      if (typeof m.content === "string") continue;
      for (const p of m.content) {
        if (p.type === "tool_use") map.set(p.id, p.name);
      }
    }
    return map;
  }

  private static readonly INTERNAL_PARAMS = new Set(["max_context_length", "_include_usage", "_streaming", "_replay_thought_signatures"]);

  private static readonly HANDLED_PARAMS = new Set([
    "temperature", "max_tokens", "top_p", "top_k", "stop", "thinkingConfig",
    "responseMimeType", "responseSchema", "responseJsonSchema",
    ...GOOGLE_SEARCH_HANDLED_PARAMS,
    ...GOOGLE_MEDIA_HANDLED_PARAMS,
  ]);

  private buildBody(request: GenerationRequest): any {
    const params = omitDisabledPenalties(request.parameters);

    // Vertex exposes a single systemInstruction. Preserve any system message
    // after the leading prefix in-place as user-role content so configured
    // in-history/post-history depth remains meaningful.
    const { prefix: systemMessages, remainder: otherMessages } =
      splitLeadingSystemMessagePrefix(request.messages);
    const toolNameById = this.buildToolNameMap(request.messages);
    const replayThoughtSignatures = params._replay_thought_signatures === true;
    const functionTools = request.tools ?? [];
    const hasFunctionDeclarations = functionTools.length > 0;
    const googleSearchTool = buildGoogleSearchTool(
      this.name,
      request.model,
      params,
      hasFunctionDeclarations,
    );

    const body: any = {
      contents: otherMessages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: this.formatParts(m, toolNameById, replayThoughtSignatures),
      })),
    };

    if (systemMessages.length > 0) {
      body.systemInstruction = {
        parts: [{ text: systemMessages.map((m) => getTextContent(m)).join("\n\n") }],
      };
    }

    const generationConfig: any = {};
    if (params.temperature !== undefined) generationConfig.temperature = params.temperature;
    if (params.max_tokens !== undefined) generationConfig.maxOutputTokens = params.max_tokens;
    if (params.top_p !== undefined) generationConfig.topP = params.top_p;
    if (params.top_k !== undefined) generationConfig.topK = params.top_k;
    if (params.stop) generationConfig.stopSequences = params.stop;
    const mediaResolution = resolveGoogleMediaResolution(params);
    if (mediaResolution !== undefined) generationConfig.mediaResolution = mediaResolution;

    if (params.thinkingConfig) {
      generationConfig.thinkingConfig = params.thinkingConfig;
    }

    if (params.responseMimeType !== undefined) {
      generationConfig.responseMimeType = params.responseMimeType;
    }
    const responseSchema = params.responseSchema ?? params.responseJsonSchema;
    if (responseSchema !== undefined) {
      generationConfig.responseSchema = responseSchema;
    }

    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    // Passthrough extra params
    for (const key of Object.keys(params)) {
      if (body[key] !== undefined) continue;
      if (GoogleVertexProvider.HANDLED_PARAMS.has(key)) continue;
      if (GoogleVertexProvider.INTERNAL_PARAMS.has(key)) continue;
      body[key] = params[key];
    }

    // Default safety settings: disable all content filters unless the user
    // has already provided their own safetySettings via passthrough.
    // Vertex AI uses "OFF" (not "BLOCK_NONE" which is the AI Studio value).
    if (!body.safetySettings) {
      body.safetySettings = [
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" },
      ];
    }

    if (hasFunctionDeclarations) {
      body.tools = [{
        functionDeclarations: functionTools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      }];
    }

    appendGoogleSearchTool(this.name, body, googleSearchTool);

    return body;
  }
}
