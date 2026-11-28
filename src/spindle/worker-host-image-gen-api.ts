import { getImageProvider, getImageProviderList } from "../image-gen/registry";
import "../image-gen/index";
import type { ImageProvider } from "../image-gen/provider";
import type { ImageGenRequest, ImageGenResponse } from "../image-gen/types";
import { uuidv4 } from "../utils/uuid";
import * as imageGenConnSvc from "../services/image-gen-connections.service";
import { applyActiveComfyUIWorkflowConfig } from "../services/image-gen.service";
import * as nativeImageGenSvc from "../services/image-gen.service";
import { PERMISSION_DENIED_PREFIX, type SpindlePermission, type ImageGenNativeResultDTO } from "lumiverse-spindle-types";

import type { ImageGenStreamTraceDTO } from "./image-gen-stream-trace";

type ImageGenStreamEvent =
  | ImageGenStreamTraceDTO
  | {
      type: "status";
      step?: number;
      totalSteps?: number;
      nodeId?: string;
    }
  | {
      type: "preview";
      imageDataUrl: string;
      step?: number;
      totalSteps?: number;
      nodeId?: string;
    }
  | { type: "done"; result: Record<string, unknown> };

type WorkerHostImageGenApiContext = {
  extensionIdentifier: string;
  hasPermission: (permission: SpindlePermission) => boolean;
  resolveEffectiveUserId: (userId?: string) => string;
  enforceScopedUser: (userId: string) => void;
  post: (message: unknown) => void;
};

type ResolvedImageGeneration = {
  userId: string;
  connection: ReturnType<typeof imageGenConnSvc.getConnection> extends infer T ? NonNullable<T> : never;
  provider: NonNullable<ReturnType<typeof getImageProvider>>;
  apiKey: string;
  request: ImageGenRequest;
};

type WebSocketPreviewImageProvider = ImageProvider & {
  generateStream: NonNullable<ImageProvider["generateStream"]>;
};

/**
 * `generateStream` alone is not enough: an extension-facing stream promises
 * WebSocket previews and status, so providers must explicitly advertise both.
 */

/**
 * Shapes the result returned to an extension.
 *
 * The base64 `imageDataUrl` is the largest per-image RPC field. It is required
 * host-side (to persist the image into the images table), but extensions that
 * only consume `imageId` / `imageUrl` can opt out of receiving it by passing
 * `includeDataUrl: false` in the generate request. The default keeps the data
 * URL for backward compatibility.
 */
export function applyDataUrlInclusion(
  result: Record<string, unknown>,
  includeDataUrl: boolean,
): Record<string, unknown> {
  if (includeDataUrl) return result;
  const { imageDataUrl: _omitted, ...rest } = result;
  return rest;
}

export function supportsWebSocketPreviewStreaming(
  provider: ImageProvider,
): provider is WebSocketPreviewImageProvider {
  return Boolean(
    provider.capabilities.websocketPreviewStreaming?.previews
    && provider.capabilities.websocketPreviewStreaming.status
    && typeof provider.generateStream === "function",
  );
}

/**
 * Image-generation bridge for a Spindle worker.
 *
 * The stream API deliberately accepts only providers that advertise the
 * WebSocket preview/status capability. Other providers retain the regular
 * request/response API and cannot accidentally expose a partial stream.
 */
export class WorkerHostImageGenApi {
  private streamAbortControllers = new Map<string, AbortController>();

  constructor(private readonly context: WorkerHostImageGenApiContext) {}

  private postResponse(requestId: string, result?: unknown, error?: string): void {
    this.context.post({
      type: "response",
      requestId,
      ...(error ? { error } : { result }),
    });
  }

  private postStreamEvent(requestId: string, event: ImageGenStreamEvent): void {
    this.context.post({ type: "image_gen_stream_chunk", requestId, event });
  }

  private postStreamError(requestId: string, error: string): void {
    this.context.post({ type: "image_gen_stream_error", requestId, error });
  }

  private requirePermission(): void {
    if (!this.context.hasPermission("image_gen")) {
      throw new Error(`${PERMISSION_DENIED_PREFIX} image_gen — Image generation permission not granted`);
    }
  }

  private async resolveGeneration(input: any, signal?: AbortSignal): Promise<ResolvedImageGeneration> {
    this.requirePermission();

    const userId = this.context.resolveEffectiveUserId(input?.userId);
    if (!userId) throw new Error("userId is required for operator-scoped extensions");
    this.context.enforceScopedUser(userId);

    const connectionId = typeof input?.connection_id === "string" ? input.connection_id : null;
    const connection = connectionId
      ? imageGenConnSvc.getConnection(userId, connectionId)
      : imageGenConnSvc.getDefaultConnection(userId);
    if (!connection) {
      throw new Error(connectionId ? "Image gen connection not found" : "No default image gen connection configured");
    }

    const provider = getImageProvider(connection.provider);
    if (!provider) throw new Error(`Unknown image gen provider: ${connection.provider}`);

    const { getSecret } = await import("../services/secrets.service");
    const apiKey = await getSecret(userId, imageGenConnSvc.imageGenConnectionSecretKey(connection.id));
    if (!apiKey && provider.capabilities.apiKeyRequired) {
      throw new Error(`No API key for image gen connection "${connection.name}"`);
    }

    const hasExplicitWorkflow = Boolean(
      input?.parameters?.workflow && typeof input.parameters.workflow === "object",
    );
    const parameters = { ...connection.default_parameters, ...(input?.parameters || {}) };
    if (
      !hasExplicitWorkflow
      && (connection.provider === "comfyui" || connection.provider === "swarmui")
    ) {
      await applyActiveComfyUIWorkflowConfig(
        connection,
        parameters,
        typeof input?.prompt === "string" ? input.prompt : "",
        typeof input?.negativePrompt === "string" ? input.negativePrompt : undefined,
        undefined,
        false,
        apiKey || undefined,
      );
    }

    return {
      userId,
      connection,
      provider,
      apiKey: apiKey || "",
      request: {
        prompt: typeof input?.prompt === "string" ? input.prompt : "",
        negativePrompt: typeof input?.negativePrompt === "string" ? input.negativePrompt : undefined,
        model: typeof input?.model === "string" && input.model ? input.model : connection.model,
        parameters,
        connectionOptions: connection.metadata,
        signal,
      },
    };
  }

  private async persistResult(
    result: ImageGenResponse,
    generation: ResolvedImageGeneration,
    input: any,
  ): Promise<Record<string, unknown>> {
    let imageId: string | undefined;
    let imageUrl: string | undefined;

    if (result.imageDataUrl) {
      try {
        const { saveImageFromDataUrl } = await import("../services/images.service");
        const image = await saveImageFromDataUrl(
          generation.userId,
          result.imageDataUrl,
          `image-gen-${generation.connection.provider}-${Date.now()}.png`,
          {
            owner_extension_identifier: this.context.extensionIdentifier,
            owner_character_id: typeof input?.owner_character_id === "string" && input.owner_character_id.trim()
              ? input.owner_character_id.trim()
              : undefined,
            owner_chat_id: typeof input?.owner_chat_id === "string" && input.owner_chat_id.trim()
              ? input.owner_chat_id.trim()
              : undefined,
          },
        );
        imageId = image.id;
        imageUrl = `/api/v1/image-gen/results/${image.id}`;
      } catch {
        // Persisting a generated image is best effort; the data URL is still usable.
      }
    }

    // Persisting already consumed the data URL; the extension-facing result
    // can drop it when the caller opts out of the base64 payload.
    return applyDataUrlInclusion({ ...result, imageId, imageUrl }, input?.includeDataUrl !== false);
  }

  async handleGenerate(requestId: string, input: any): Promise<void> {
    try {
      const generation = await this.resolveGeneration(input);
      const result = await generation.provider.generate(
        generation.apiKey,
        generation.connection.api_url || "",
        generation.request,
      );
      this.postResponse(requestId, await this.persistResult(result, generation, input));
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  async handleGenerateNative(requestId: string, input: any): Promise<void> {
    try {
      this.requirePermission();
      const userId = this.context.resolveEffectiveUserId(input?.userId);
      if (!userId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(userId);

      const chatId = typeof input?.chat_id === "string" ? input.chat_id.trim() : "";
      if (!chatId) throw new Error("chat_id is required for native image generation");

      let characterLora: nativeImageGenSvc.ImageGenCharacterLoraSelection | undefined;
      const requested = input?.characterLora;
      if (requested && typeof requested === "object") {
        if (requested.source === "chat" || requested.source === "none") {
          characterLora = { source: requested.source };
        } else if (requested.source === "character") {
          if (!this.context.hasPermission("characters")) {
            throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Character access permission not granted`);
          }
          const characterId = typeof requested.characterId === "string"
            ? requested.characterId.trim()
            : "";
          if (!characterId) throw new Error("characterLora.characterId is required");
          characterLora = { source: "character", characterId };
        } else if (requested.source === "explicit") {
          const lora = requested.lora;
          if (!lora || typeof lora !== "object") throw new Error("characterLora.lora is required");
          characterLora = {
            source: "explicit",
            lora: {
              lora_name: typeof lora.lora_name === "string" ? lora.lora_name : "",
              weight_model: Number(lora.weight_model),
              weight_clip: lora.weight_clip === undefined ? undefined : Number(lora.weight_clip),
            },
            baseTags: typeof requested.base_tags === "string" ? requested.base_tags : undefined,
          };
        } else {
          throw new Error(`Unknown characterLora source: ${String(requested.source)}`);
        }
      }

      const extraLoras = Array.isArray(input?.extraLoras)
        ? input.extraLoras.map((entry: any) => ({
            lora_name: typeof entry?.lora_name === "string" ? entry.lora_name : "",
            weight_model: Number(entry?.weight_model),
            weight_clip: entry?.weight_clip === undefined ? undefined : Number(entry.weight_clip),
          }))
        : undefined;

      const promptMode = input?.promptMode === "scene"
        || input?.promptMode === "custom"
        || input?.promptMode === "parsed_custom"
        ? input.promptMode
        : undefined;

      const result = await nativeImageGenSvc.generateSceneBackground(userId, chatId, {
        connectionId: typeof input?.connection_id === "string" ? input.connection_id : undefined,
        sourceImageId: typeof input?.source_image_id === "string" ? input.source_image_id : undefined,
        outputMediaType: input?.output_media_type === "image" || input?.output_media_type === "video" ? input.output_media_type : undefined,
        outputNodeId: typeof input?.output_node_id === "string" ? input.output_node_id : undefined,
        forceGeneration: input?.forceGeneration !== false,
        promptMode,
        prompt: typeof input?.prompt === "string" ? input.prompt : undefined,
        negativePrompt: typeof input?.negativePrompt === "string" ? input.negativePrompt : undefined,
        promptPresetId: input?.promptPresetId === null || typeof input?.promptPresetId === "string"
          ? input.promptPresetId
          : undefined,
        skipParse: input?.skipParse === true,
        characterLora,
        bypassCharacterLora: characterLora?.source === "none"
          ? true
          : characterLora
            ? false
            : undefined,
        bypassActiveLoraPreset: typeof input?.bypassActiveLoraPreset === "boolean"
          ? input.bypassActiveLoraPreset
          : undefined,
        extraLoras,
        extraBaseTags: typeof input?.extraBaseTags === "string" ? input.extraBaseTags : undefined,
        loraStrengthScale: typeof input?.loraStrengthScale === "number"
          ? input.loraStrengthScale
          : undefined,
        parameters: input?.parameters && typeof input.parameters === "object" && !Array.isArray(input.parameters)
          ? input.parameters
          : undefined,
        outputTarget: "preview",
        clientJobId: typeof input?.clientJobId === "string" ? input.clientJobId : undefined,
        promptGenerationTimeoutSeconds: input?.promptGenerationTimeoutSeconds,
        generationTimeoutSeconds: input?.generationTimeoutSeconds,
        ownerExtensionIdentifier: this.context.extensionIdentifier,
        ownerChatId: chatId,
        addToGallery: false,
      });

      const exposed = {
        generated: result.generated,
        reason: result.reason,
        prompt: result.prompt,
        negativePrompt: result.negativePrompt,
        provider: result.provider,
        imageDataUrl: result.imageDataUrl,
        imageId: result.imageId,
        imageUrl: result.imageUrl,
        mediaType: result.mediaType,
        mimeType: result.mimeType,
        mediaUrl: result.mediaUrl,
        jobId: result.jobId,
      } satisfies ImageGenNativeResultDTO;
      this.postResponse(
        requestId,
        applyDataUrlInclusion(exposed, input?.includeDataUrl !== false),
      );
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  handlePromptPresets(requestId: string, requestedUserId?: string): void {
    try {
      this.requirePermission();
      const userId = this.context.resolveEffectiveUserId(requestedUserId);
      if (!userId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(userId);
      this.postResponse(requestId, nativeImageGenSvc.getMainImagePromptPresets(userId));
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  handleCancelNative(requestId: string, jobId: string, requestedUserId?: string): void {
    try {
      this.requirePermission();
      const userId = this.context.resolveEffectiveUserId(requestedUserId);
      if (!userId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(userId);
      this.postResponse(requestId, nativeImageGenSvc.cancelExtensionImageGeneration(userId, this.context.extensionIdentifier, jobId));
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  handleProviders(requestId: string): void {
    try {
      this.requirePermission();
      const providers = getImageProviderList().map((provider) => ({
        id: provider.name,
        name: provider.displayName,
        capabilities: provider.capabilities,
      }));
      this.postResponse(requestId, providers);
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  handleConnectionsList(requestId: string, userId?: string): void {
    try {
      this.requirePermission();
      const resolvedUserId = this.context.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(resolvedUserId);
      const result = imageGenConnSvc.listConnections(resolvedUserId, { limit: 100, offset: 0 });
      this.postResponse(requestId, result.data);
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  handleConnectionsGet(requestId: string, connectionId: string, userId?: string): void {
    try {
      this.requirePermission();
      const resolvedUserId = this.context.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(resolvedUserId);
      this.postResponse(requestId, imageGenConnSvc.getConnection(resolvedUserId, connectionId));
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  async handleModels(requestId: string, connectionId: string, userId?: string): Promise<void> {
    try {
      this.requirePermission();
      const resolvedUserId = this.context.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.context.enforceScopedUser(resolvedUserId);
      const result = await imageGenConnSvc.listConnectionModels(resolvedUserId, connectionId);
      if (result.error) throw new Error(result.error);
      this.postResponse(requestId, result.models);
    } catch (err: any) {
      this.postResponse(requestId, undefined, err?.message ?? String(err));
    }
  }

  async handleGenerateStream(requestId: string, input: any): Promise<void> {
    const abortController = new AbortController();
    this.streamAbortControllers.set(requestId, abortController);
    // Only this host-local stream gets a trace. It never enters the wire request.
    const started = performance.now();
    let trace: ((action: string, details?: Record<string, unknown>) => void) | undefined;

    try {
      const generation = await this.resolveGeneration(input, abortController.signal);
      const { provider } = generation;
      // Console diagnostics are operator-controlled, independent of extension
      // capture. Do not instrument ordinary streams unless either was opted in.
      const consoleTrace = process.env.LUMIVERSE_SWARM_TRACE_LOG === "1";
      if (provider.name === "swarmui" && (input?.includeTrace === true || consoleTrace)) {
        const traceId = uuidv4();
        const write = (event: Record<string, unknown>) => {
          // Best effort, bounded numeric diagnostics. No prompts, credentials,
          // image paths, user IDs or image bytes enter this log.
          if (consoleTrace) {
            try { console.info("[image-gen:swarm-timing]", JSON.stringify({ traceId, ...event })); } catch { /* diagnostics only */ }
          }
          if (input?.includeTrace === true && event.action !== "host-done-posted") {
            const { action, atMs, hostElapsedMs, providerElapsedMs, ...rawDetails } = event;
            const details: Record<string, string | number | boolean> = {};
            for (const [key, value] of Object.entries(rawDetails)) {
              if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
                || (typeof value === "string" && (key === "transport" || key === "imageId"))) details[key] = value;
            }
            this.postStreamEvent(requestId, {
              type: "trace", traceId, action: String(action), atMs: Number(atMs),
              ...(typeof hostElapsedMs === "number" ? { hostElapsedMs } : {}),
              ...(typeof providerElapsedMs === "number" ? { providerElapsedMs } : {}),
              details,
            });
          }
        };
        trace = (action, details = {}) => write({ action, atMs: Date.now(), hostElapsedMs: Math.round(performance.now() - started), ...details });
        generation.request.onProviderTrace = (event) => write({ action: event.action, atMs: event.atMs, providerElapsedMs: event.elapsedMs, ...event.details });
        trace("host-resolved", { transport: generation.request.parameters?.workflow ? "comfy-proxy" : "swarm-ws" });
      }
      if (!supportsWebSocketPreviewStreaming(provider)) {
        throw new Error(`${provider.displayName} does not support WebSocket preview/status streaming`);
      }

      const stream = provider.generateStream(
        generation.apiKey,
        generation.connection.api_url || "",
        generation.request,
      );
      while (true) {
        const next = await stream.next();
        if (next.done) {
          trace?.("host-provider-returned");
          trace?.("host-persist-start");
          const result = await this.persistResult(next.value, generation, input);
          const imageId = typeof result.imageId === "string" ? result.imageId : undefined;
          trace?.("host-persist-complete", { imageId, persisted: Boolean(imageId) });
          this.postStreamEvent(requestId, { type: "done", result });
          trace?.("host-done-posted", { imageId });
          return;
        }

        const update = next.value;
        const hasStatus = typeof update.step === "number"
          || typeof update.totalSteps === "number"
          || typeof update.nodeId === "string";
        if (hasStatus) {
          this.postStreamEvent(requestId, {
            type: "status",
            ...(typeof update.step === "number" ? { step: update.step } : {}),
            ...(typeof update.totalSteps === "number" ? { totalSteps: update.totalSteps } : {}),
            ...(typeof update.nodeId === "string" ? { nodeId: update.nodeId } : {}),
          });
        }
        if (typeof update.preview === "string" && update.preview) {
          this.postStreamEvent(requestId, {
            type: "preview",
            imageDataUrl: update.preview,
            ...(typeof update.step === "number" ? { step: update.step } : {}),
            ...(typeof update.totalSteps === "number" ? { totalSteps: update.totalSteps } : {}),
            ...(typeof update.nodeId === "string" ? { nodeId: update.nodeId } : {}),
          });
        }
      }
    } catch (err: any) {
      const aborted = abortController.signal.aborted || err?.name === "AbortError";
      trace?.("host-stream-failed", { aborted });
      this.postStreamError(
        requestId,
        aborted ? "AbortError: Image generation aborted" : err?.message ?? String(err),
      );
    } finally {
      this.streamAbortControllers.delete(requestId);
    }
  }

  cancelStream(requestId: string): void {
    this.streamAbortControllers.get(requestId)?.abort();
  }
}
