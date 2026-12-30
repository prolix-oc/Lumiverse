import { uuidv4 } from "../utils/uuid";
import { createThemeAuthoringRuntime } from './theme-authoring-runtime';
import { createThemeReferencesRuntime } from './theme-references-runtime';
import { createOrganizationRuntime } from './connection-organization-runtime';
import type { OrganizationWorkerMessage, OrganizationHostMessage, BackendOrganizationAPI } from './connection-organization-contract';
import type { NativeRunnersApi, NativeRunnerValue, NativeRunnerWorkerMessage } from "./native-runner-contract";
/**
 * Worker runtime — runs inside each extension's Bun worker thread.
 * Receives "init" from the host, dynamically imports the extension,
 * and exposes the `spindle` global API.
 */

import type {
  SpindleDecisionsAPI,
  DecisionResult,
  SpindleEmbeddingsAPI,
  SpindleManifest,
  ChatAppendMessageDTO,
  ChatAppendMessageOptionsDTO,
  SpindleCommandContextDTO,
  WorkerToHost,
  HostToWorker,
  LlmMessageDTO,
  InterceptorResultDTO,
  SpindleAPI,
  ConnectionProfileDTO,
  PermissionDeniedDetail,
  PermissionChangedDetail,
  CharacterDTO,
  CharacterAvatarUploadDTO,
  CharacterCreateDTO,
  CharacterUpdateDTO,
  ChatDTO,
  ChatUpdateDTO,
  WorldBookDTO,
  WorldBookCreateDTO,
  WorldBookUpdateDTO,
  WorldBookEntryDTO,
  WorldBookEntryCreateDTO,
  WorldBookEntryUpdateDTO,
  RegexScriptDTO,
  RegexScriptCreateDTO,
  RegexScriptUpdateDTO,
  RegexScriptListOptionsDTO,
  RegexScriptActiveOptionsDTO,
  DatabankDTO,
  DatabankCreateDTO,
  DatabankUpdateDTO,
  DatabankDocumentDTO,
  DatabankDocumentCreateDTO,
  DatabankDocumentUpdateDTO,
  PersonaDTO,
  GlobalAddonDTO,
  GlobalAddonUpdateDTO,
  PersonaCreateDTO,
  PersonaUpdateDTO,
  CouncilSettings,
  CouncilMemberContext,
  LumiaItemDTO,
  StreamChunkDTO,
  ImageDTO,
  ImageGetOptionsDTO,
  ImageListOptionsDTO,
  ImageUploadDTO,
  ImageUploadFromDataUrlOptionsDTO,
  ChatGetMessagesOptionsDTO,
  ChatGetMessagesResultDTO,
  ChatChunkDTO,
  ChatLinkAttachDTO,
  ChatLinkDTO,
  ChatMemoryResultDTO,
  ChatMemoryWarmupResultDTO,
  CortexIngestionStatusDTO,
  CortexIngestionTelemetryDTO,
  CortexQueryDTO,
  CortexResultDTO,
  CortexUsageStatsDTO,
  LinkedCortexResultDTO,
  AssemblyBreakdownEntryDTO,
  MemoryConsolidationDTO,
  MemoryCortexConfigDTO,
  MemoryEntityDTO,
  MemoryEntityStatusUpdateDTO,
  MemoryEntityUpsertDTO,
  MemoryRelationDTO,
  MemoryRelationUpsertDTO,
  MemorySalienceDTO,
  VaultChunkDTO,
  VaultCreateDTO,
  VaultDTO,
  VaultReindexResultDTO,
  VaultWithContentsDTO,
  BoundAssembleRequestDTO,
  BoundAssemblyOutcomeDTO,
  ConnectionDispatchDescriptorDTO,
  ImageGenStreamEventDTO,
  ImageGenStreamRequestDTO,
  ImageGenNativeRequestDTO,
  ImageGenNativeResultDTO,
  ImageGenPromptPresetsResultDTO,
  ImageGenNativeControlWorkerMessage,
  InterceptorContextDTO,
  InterceptorDisposer,
  InterceptorHandler,
  InterceptorRegistrationMatchOptions,
  InterceptorRegistrationOptions,
  QuietTrackedRequestDTO,
  QuietTrackedResultDTO,
  ResolvedWorldInfoEntryDTO,
  SpindleHostDescriptorV1,
  ActivePresetDTO,
} from "lumiverse-spindle-types";
import type {
  MediaConvertAudioRequestDTO,
  MediaConvertVideoRequestDTO,
  MediaTranscodeVideoRequestDTO,
  MediaRemoveAudioFromVideoRequestDTO,
  MediaAddAudioToVideoRequestDTO,
  MediaCreateVideoFromImageAndAudioRequestDTO,
  MediaTransformResultDTO,
} from "../services/media.service";
import { initializeSandbox } from "./worker-runtime-sandbox";
import {
  SPINDLE_FILE_CHUNK_BYTES as FILE_CHUNK_BYTES,
  SPINDLE_FILE_MAX_COUNT as FILE_MAX_COUNT,
  type FileOperationOptions,
  type FileTransferWorkerMessage,
} from "lumiverse-spindle-types";
import type { DryRunResultDTO, GetBreakdownWorkerMessage, SavedBreakdownDTO } from "./generation-contract";
import type { MacroInterceptorCtx, MacroInterceptorResult } from "./macro-interceptor";
import type { WorldInfoInterceptorCtxDTO, WorldInfoInterceptorResultDTO } from "./world-info-interceptor";
import type { ImageReadBinaryMessage } from "./image-binary-contract";
import type { CharacterGalleryItemDTO, CharacterGalleryWorkerMessage, ConnectionModelDTO, ConnectionModelsWorkerMessage, GalleryLinkInput } from "./gallery-models-contract";
import type { ActivationPatternsMessage, ActivationPatternsOptions, ActivationPatternsResult } from "./activation-patterns-contract";
import type { DesktopCaptureWorkerMessage, SpindleDesktopAPI, DesktopCaptureDevice, CapturedMediaRef, DesktopCaptureApprovalStatus } from "./desktop-capture-contract";
import { deserializeWorkerResponseError } from "./worker-response-error";
import { deriveCharacterOverlay } from "../utils/color-engine";
import {
  assertValidSharedRpcEndpoint,
  normalizeOwnedSharedRpcEndpoint,
  SHARED_RPC_ACCOUNT_REQUIRED,
  SHARED_RPC_POOL_CAPABILITY,
  type SharedRpcAccountEnvelope,
} from "./shared-rpc";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRuntimeChannel } from "./runtime-channel";
import type { Preset, CreatePresetInput, UpdatePresetInput, PromptBlock } from "../types/preset";
import type { LumiaDlcCatalog } from "../types/pack";
import type {
  McpDiscoveredTool,
  McpServerStatus,
  SpindleMcpServerCreateDTO,
  SpindleMcpServerDTO,
  SpindleMcpToolCallOptionsDTO,
} from "../types/mcp-server";

type TokenModelSource = "main" | "sidecar" | "explicit";

type TokenCountResult = {
  total_tokens: number;
  model: string;
  modelSource: TokenModelSource;
  tokenizer_id: string | null;
  tokenizer_name: string;
  approximate: boolean;
};

type TokenCountBatchResult = TokenCountResult & { index: number };

type SpindleBatchJsonValue =
  | null
  | boolean
  | number
  | string
  | SpindleBatchJsonValue[]
  | { [key: string]: SpindleBatchJsonValue };

type SpindleBatchOperation = {
  domain: string;
  op: string;
  args: SpindleBatchJsonValue;
};

type SpindleBatchResult =
  | { ok: true; result: SpindleBatchJsonValue }
  | { ok: false; error: string };

type PromptBlockCategoryGroup = {
  categoryBlock: PromptBlock | null;
  children: PromptBlock[];
};

type AssembleRequest = {
  blocks: PromptBlock[];
  chatId: string;
  connectionId?: string;
  personaId?: string;
  generationType?: string;
  promptVariables?: Record<string, Record<string, string | number | string[] | [number, number]>>;
  signal?: AbortSignal;
};

type AssembleResult = {
  messages: LlmMessageDTO[];
  breakdown: AssemblyBreakdownEntryDTO[];
};

type FrontendProcessState =
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "completed"
  | "failed"
  | "timed_out";

type FrontendProcessExitReason =
  | "completed"
  | "failed"
  | "stopped"
  | "timed_out"
  | "frontend_unloaded"
  | "backend_unloaded"
  | "replaced";

type FrontendProcessInfo = {
  processId: string;
  kind: string;
  key?: string;
  state: FrontendProcessState;
  userId?: string;
  metadata?: Record<string, unknown>;
  startedAt: string;
  readyAt?: string;
  lastHeartbeatAt?: string;
  endedAt?: string;
  exitReason?: FrontendProcessExitReason;
  error?: string;
};

type FrontendProcessLifecycleEvent = {
  processId: string;
  kind: string;
  key?: string;
  userId?: string;
  state: FrontendProcessState;
  previousState?: FrontendProcessState;
  at: string;
  exitReason?: FrontendProcessExitReason;
  error?: string;
  metadata?: Record<string, unknown>;
};

type BackendProcessState =
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "completed"
  | "failed"
  | "timed_out";

type BackendProcessExitReason =
  | "completed"
  | "failed"
  | "stopped"
  | "timed_out"
  | "backend_unloaded"
  | "replaced";

type BackendProcessInfo = {
  processId: string;
  entry: string;
  kind: string;
  key?: string;
  state: BackendProcessState;
  userId?: string;
  metadata?: Record<string, unknown>;
  startedAt: string;
  readyAt?: string;
  lastHeartbeatAt?: string;
  endedAt?: string;
  exitReason?: BackendProcessExitReason;
  error?: string;
};

type BackendProcessLifecycleEvent = {
  processId: string;
  entry: string;
  kind: string;
  key?: string;
  userId?: string;
  state: BackendProcessState;
  previousState?: BackendProcessState;
  at: string;
  exitReason?: BackendProcessExitReason;
  error?: string;
  metadata?: Record<string, unknown>;
};

type SharedRpcEndpointPolicy = {
  requires?: readonly string[];
};

type SharedRpcPermissionScope = {
  id: string;
  effectivePermissions: readonly string[];
};

type MacroInvocationState = {
  commit: boolean;
  readOnlyContext?: "owned-macro" | "world-info";
};


type SpindleUserRole = "operator" | "admin" | "user";

type RuntimeWorkerToHost =
  | import("./uuid-contract").UUIDWorkerMessage
  | import("./live-activities-contract").LiveActivityWorkerMessage
  | { type: "message_generation_begin"; requestId: string; input: import("./message-generation").BeginMessageGenerationInput }
  | { type: "message_generation_finish" | "message_generation_abort"; requestId: string; sessionId: string }
  | OrganizationWorkerMessage
  | ActivationPatternsMessage
  | ImageReadBinaryMessage
  | CharacterGalleryWorkerMessage
  | ConnectionModelsWorkerMessage
  | GetBreakdownWorkerMessage
  | { type: "chat_set_swipe_variables"; requestId: string; chatId: string; messageId: string; input: import("../db/swipe-variable-state").SetSwipeVariablesInput }
  | { type: "chats_compare_metadata"; requestId: string; chatId: string; input: import("../types/chat").ConditionalChatMetadataInput; userId?: string }
  | DesktopCaptureWorkerMessage
  | { type: 'context_handler_result'; requestId: string; context: unknown; error?: string }
  | { type: 'frontend_message'; payload: unknown; userId?: string; frontendSessionId?: string }
  | { type: 'runtime_state_read'; requestId: string; chatId: string; characterId: string; userId?: string }
  | { type: 'runtime_state_write'; requestId: string; chatId: string; command: import('./runtime-state').RuntimeStateCommand; userId?: string; mutationId?: string }
  | { type: 'register_interceptor'; registrationId: string; priority?: number; match?: InterceptorRegistrationMatchOptions['match']; required?: boolean }
  | { type: 'intercept_result'; requestId: string; registrationId: string; messages: LlmMessageDTO[]; error: string }
  | Exclude<WorkerToHost, { type: import("./cortex-cache-contract").CortexCacheWorkerMessage["type"] }>
  | import("./cortex-cache-contract").CortexCacheWorkerMessage
  | ImageGenNativeControlWorkerMessage
  | { type: "version_get_commit"; requestId: string }
  | { type: "version_get_branch"; requestId: string }
  | { type: "version_get_info"; requestId: string }
  | { type: "register_frontend_runtime_capability"; capability: "message_tag_interceptor" }
  | { type: "unregister_frontend_runtime_capability"; capability: "message_tag_interceptor" }
  | { type: "dlc_get_catalog"; requestId: string; userId?: string }
  | {
      type: "assemble_prompt";
      requestId: string;
      input: Omit<AssembleRequest, "signal">;
      userId?: string;
    }
  | { type: "register_context_handler"; priority?: number; timeoutMs?: number; required?: boolean }

  | { type: "rpc_pool_sync"; endpoint: string; value: unknown; policy?: SharedRpcEndpointPolicy; rpcPermissionScopeId?: string }
  | { type: "rpc_pool_register_handler"; endpoint: string; policy?: SharedRpcEndpointPolicy; rpcPermissionScopeId?: string }
  | { type: "rpc_pool_unregister"; endpoint: string }
  | { type: "rpc_pool_read"; requestId: string; endpoint: string; rpcPermissionScopeId?: string }
  | {
      type: "rpc_pool_handler_result";
      requestId: string;
      result?: unknown;
      error?: string;
      rpcPermissionScopeId?: string;
    }
  | { type: "toast_show"; toastType: "success" | "warning" | "error" | "info"; message: string; title?: string; duration?: number; userId?: string }
  | { type: "prompt_regex_set_owned"; chatIds: string[] }
  | { type: "user_storage_read_binary"; requestId: string; path: string; userId?: string }
  | {
      type: "user_storage_write_binary";
      requestId: string;
      path: string;
      data: Uint8Array;
      userId?: string;
    }
  | { type: "user_storage_move"; requestId: string; from: string; to: string; userId?: string }
  | { type: "user_storage_stat"; requestId: string; path: string; userId?: string }
  | { type: "user_get_role"; requestId: string; userId?: string }
  | { type: "presets_list"; requestId: string; limit?: number; offset?: number; userId?: string }
  | { type: "presets_get"; requestId: string; presetId: string; userId?: string }
  | { type: "presets_get_active"; requestId: string; chatId?: string; userId?: string }
  | { type: "presets_create"; requestId: string; input: CreatePresetInput; userId?: string }
  | { type: "presets_update"; requestId: string; presetId: string; input: UpdatePresetInput; userId?: string }
  | { type: "presets_delete"; requestId: string; presetId: string; userId?: string }
  | { type: "preset_blocks_list"; requestId: string; presetId: string; userId?: string }
  | { type: "preset_blocks_get"; requestId: string; presetId: string; blockId: string; userId?: string }
  | { type: "preset_blocks_create"; requestId: string; presetId: string; input: Partial<PromptBlock>; index?: number; userId?: string }
  | { type: "preset_blocks_update"; requestId: string; presetId: string; blockId: string; input: Partial<Omit<PromptBlock, "id">>; userId?: string }
  | { type: "preset_blocks_delete"; requestId: string; presetId: string; blockId: string; userId?: string }
  | { type: "preset_categories_list"; requestId: string; presetId: string; userId?: string }
  | { type: "uploads_get"; requestId: string; uploadId: string; userId?: string }
  | { type: "uploads_read_chunk"; requestId: string; uploadId: string; offset: number; userId?: string }
  | { type: "uploads_delete"; requestId: string; uploadId: string; userId?: string }
  | {
      type: "tokens_count_text";
      requestId: string;
      text: string;
      model?: string;
      modelSource?: TokenModelSource;
      userId?: string;
    }
  | {
      type: "tokens_count_text_batch";
      requestId: string;
      texts: string[];
      model?: string;
      modelSource?: TokenModelSource;
      userId?: string;
    }
  | {
      type: "spindle_batch";
      requestId: string;
      ops: SpindleBatchOperation[];
      options?: { expected_revisions?: Record<string, number> };
      userId?: string;
    }
  | {
      type: "world_books_entry_set_extension";
      requestId: string;
      entity: "world_book_entry" | "character" | "preset";
      entityId: string;
      entryId?: string;
      namespace: string;
      value: SpindleBatchJsonValue | null;
      userId?: string;
    }
  | {
      type: "tokens_count_messages";
      requestId: string;
      messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
      model?: string;
      modelSource?: TokenModelSource;
      userId?: string;
    }
  | {
      type: "tokens_count_chat";
      requestId: string;
      chatId: string;
      model?: string;
      modelSource?: TokenModelSource;
      userId?: string;
    }
  | {
      type: "databanks_list";
      requestId: string;
      limit?: number;
      offset?: number;
      scope?: "global" | "character" | "chat";
      scopeId?: string | null;
      userId?: string;
    }
  | { type: "databanks_get"; requestId: string; databankId: string; userId?: string }
  | { type: "databanks_create"; requestId: string; input: DatabankCreateDTO; userId?: string }
  | { type: "databanks_update"; requestId: string; databankId: string; input: DatabankUpdateDTO; userId?: string }
  | { type: "databanks_delete"; requestId: string; databankId: string; userId?: string }
  | {
      type: "databank_documents_list";
      requestId: string;
      databankId: string;
      limit?: number;
      offset?: number;
      userId?: string;
    }
  | { type: "databank_documents_get"; requestId: string; documentId: string; userId?: string }
  | {
      type: "databank_documents_create";
      requestId: string;
      databankId: string;
      input: DatabankDocumentCreateDTO;
      userId?: string;
    }
  | {
      type: "databank_documents_update";
      requestId: string;
      documentId: string;
      input: DatabankDocumentUpdateDTO;
      userId?: string;
    }
  | { type: "databank_documents_delete"; requestId: string; documentId: string; userId?: string }
  | { type: "databank_documents_get_content"; requestId: string; documentId: string; userId?: string }
  | { type: "databank_documents_reprocess"; requestId: string; documentId: string; userId?: string }
  | { type: "images_list"; requestId: string; limit?: number; offset?: number; userId?: string }
  | { type: "images_get"; requestId: string; imageId: string; userId?: string }
  | { type: "images_upload"; requestId: string; input: ImageUploadDTO; userId?: string }
  | {
      type: "images_upload_from_data_url";
      requestId: string;
      dataUrl: string;
      originalFilename?: string;
      owner_character_id?: string;
      owner_chat_id?: string;
      skip_thumbnail_processing?: boolean;
      userId?: string;
    }
  | { type: "images_delete"; requestId: string; imageId: string; userId?: string }
  | { type: "images_delete_many"; requestId: string; imageIds: string[]; userId?: string }
  | { type: "media_audio_convert"; requestId: string; input: MediaConvertAudioRequestDTO }
  | { type: "media_video_convert"; requestId: string; input: MediaConvertVideoRequestDTO }
  | { type: "media_video_transcode"; requestId: string; input: MediaTranscodeVideoRequestDTO }
  | { type: "media_video_remove_audio"; requestId: string; input: MediaRemoveAudioFromVideoRequestDTO }
  | { type: "media_video_add_audio"; requestId: string; input: MediaAddAudioToVideoRequestDTO }
  | { type: "media_video_from_image_audio"; requestId: string; input: MediaCreateVideoFromImageAndAudioRequestDTO }
  | { type: "register_message_content_processor"; priority?: number }
  | {
      type: "message_content_processor_result";
      requestId: string;
      result: unknown;
    }
  | { type: "register_macro_interceptor"; priority?: number; handlesOwnedSources?: boolean }
  | {
      type: "macro_interceptor_result";
      requestId: string;
      result: unknown;
      error?: string;
    }
  | { type: "register_world_info_interceptor"; priority?: number }
  | {
      type: "world_info_interceptor_result";
      requestId: string;
      result: unknown;
      error?: string;
    }
  | {
      type: "frontend_process_spawn";
      requestId: string;
      options: {
        kind: string;
        key?: string;
        payload?: unknown;
        metadata?: Record<string, unknown>;
        userId?: string;
        startupTimeoutMs?: number;
        heartbeatTimeoutMs?: number;
        replaceExisting?: boolean;
      };
    }
  | {
      type: "frontend_process_list";
      requestId: string;
      filter?: {
        userId?: string;
        kind?: string;
        key?: string;
        state?: FrontendProcessState;
      };
    }
  | { type: "frontend_process_get"; requestId: string; processId: string }
  | {
      type: "frontend_process_stop";
      requestId: string;
      processId: string;
      options?: { userId?: string; reason?: string };
    }
  | { type: "frontend_process_send"; processId: string; payload: unknown; userId?: string }
  | {
      type: "backend_process_spawn";
      requestId: string;
      options: {
        entry: string;
        kind?: string;
        key?: string;
        payload?: unknown;
        metadata?: Record<string, unknown>;
        userId?: string;
        startupTimeoutMs?: number;
        heartbeatTimeoutMs?: number;
        replaceExisting?: boolean;
      };
    }
  | {
      type: "backend_process_list";
      requestId: string;
      filter?: {
        userId?: string;
        kind?: string;
        key?: string;
        state?: BackendProcessState;
      };
    }
  | { type: "backend_process_get"; requestId: string; processId: string }
  | {
      type: "backend_process_stop";
      requestId: string;
      processId: string;
      options?: { userId?: string; reason?: string };
    }
  | { type: "backend_process_send"; processId: string; payload: unknown; userId?: string }
  | NativeRunnerWorkerMessage
  | { type: "ui_get_drawer_tabs"; requestId: string; userId?: string }
  | { type: "ui_get_settings_tabs"; requestId: string; userId?: string }
  | {
      type: "ui_navigate";
      requestId: string;
      action:
        | "open_drawer_tab"
        | "close_drawer"
        | "open_settings"
        | "close_settings"
        | "open_command_palette"
        | "close_command_palette";
      tabId?: string;
      viewId?: string;
      userId?: string;
    }
  | { type: "image_gen_generate_stream"; requestId: string; input: Record<string, unknown> }
  | { type: "image_gen_cancel_stream"; requestId: string }
  | { type: "mcp_servers_list"; requestId: string; limit?: number; offset?: number; userId?: string }
  | { type: "mcp_servers_get"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_servers_create"; requestId: string; input: SpindleMcpServerCreateDTO; userId?: string }
  | { type: "mcp_servers_connect"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_servers_status"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_tools_list"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_tools_call"; requestId: string; serverId: string; toolName: string; args: Record<string, unknown>; timeoutMs?: number; userId?: string }
  | {
      type: "provider_register";
      phase: "register";
      kind: string;
      id: string;
      description?: unknown;
      broker?: {
        url: string;
        method?: string;
        secretKey?: string;
        headers?: Record<string, string>;
        kind?: "embedding" | "tts" | "stt" | "sidecar";
      };
      generation?: number;
      revision?: number;
    }
  | { type: "provider_unregister"; phase: "unregister"; kind: string; id: string }
  | {
      type: "provider_result";
      phase: "result";
      correlationId: string;
      round?: number;
      result?: unknown;
      error?: string;
    };

type RuntimeHostToWorker =
  | OrganizationHostMessage
  | { type: 'context_handler_abort'; requestId: string; reason: string }
  | { type: 'frontend_message'; payload: unknown; userId: string; frontendSessionId?: string }
  | Exclude<HostToWorker, { type: 'command_invoked' | 'macro_interceptor_request' | 'world_info_interceptor_request' }>
  | { type: 'command_invoked'; commandId: string; context: SpindleCommandContextDTO; userId: string; frontendSessionId?: string }
  | {
      type: "rpc_pool_request";
      requestId: string;
      endpoint: string;
      requesterExtensionId: string;
      rpcPermissionScopeId: string;
      effectivePermissions: string[];
    }
  | {
      type: "message_content_processor_request";
      requestId: string;
      ctx: unknown;
    }
  | {
      type: "macro_interceptor_request";
      requestId: string;
      ctx: MacroInterceptorCtx;
    }
  | {
      type: "world_info_interceptor_request";
      requestId: string;
      ctx: WorldInfoInterceptorCtxDTO;
    }
  | {
      type: "permission_changed";
      extensionId?: string;
      permission: string;
      granted: boolean;
      allGranted: string[];
    }
  | { type: "frontend_process_lifecycle"; event: FrontendProcessLifecycleEvent }
  | { type: "frontend_process_message"; processId: string; payload: unknown; userId: string }
  | { type: "backend_process_lifecycle"; event: BackendProcessLifecycleEvent }
  | { type: "backend_process_message"; processId: string; payload: unknown; userId: string }
  | { type: "image_gen_stream_chunk"; requestId: string; event: ImageGenStreamEvent }
  | { type: "image_gen_stream_error"; requestId: string; error: string }
  | {
      type: "provider_invoke";
      phase: "invoke";
      correlationId: string;
      round: number;
      key: {
        effectiveScope: string;
        installationId: string;
        kind: string;
        id: string;
      };
      request: unknown;
    }
  | {
      type: "provider_abort";
      phase: "abort";
      correlationId: string;
      round: number;
      reason?: string;
    }
  | {
      type: "provider_changed";
      phase: "changed";
      action: "registered" | "unregistered" | "updated";
      key: {
        effectiveScope: string;
        installationId: string;
        kind: string;
        id: string;
      };
    };

type ImageGenStreamEvent = ImageGenStreamEventDTO;
type ImageGenStreamInput = ImageGenStreamRequestDTO;

type RuntimeWorldBookEntryDTO = WorldBookEntryDTO & { revision: number };
type RuntimeWorldBookEntryUpdateDTO = WorldBookEntryUpdateDTO & { expected_revision?: number };
type RuntimeEntityExtensionEntity = "world_book_entry" | "character" | "preset";
type RuntimeEntityExtensionsAPI = {
  setNamespace(
    entity: RuntimeEntityExtensionEntity,
    entityId: string,
    namespace: string,
    value: SpindleBatchJsonValue | null,
    userId?: string,
  ): Promise<SpindleBatchJsonValue>;
};
type RuntimeWorldBooksAPI = Omit<SpindleAPI["world_books"], "entries"> & {
  entries: {
    list(worldBookId: string, options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: RuntimeWorldBookEntryDTO[]; total: number }>;
    get(entryId: string, userId?: string): Promise<RuntimeWorldBookEntryDTO | null>;
    create(worldBookId: string, input: WorldBookEntryCreateDTO, userId?: string): Promise<RuntimeWorldBookEntryDTO>;
    update(entryId: string, input: RuntimeWorldBookEntryUpdateDTO, userId?: string): Promise<RuntimeWorldBookEntryDTO>;
    delete(entryId: string, userId?: string): Promise<boolean>;
    setExtension(entryId: string, namespace: string, value: SpindleBatchJsonValue | null, userId?: string): Promise<SpindleBatchJsonValue>;
  };
};

// `presets` is replaced wholesale (not intersected) because the local
// PromptBlock type also carries host-only sealed-block provenance. Keeping the
// runtime CRUD surface on the native type avoids narrowing data returned by
// newer hosts when the installed public type package lags a release.
/** Version report returned by `spindle.version.getInfo()`; mirrors `LumiverseVersionInfo` in lumiverse-spindle-types. */
interface RuntimeLumiverseVersionInfo {
  backend: string;
  frontend: string;
  commit: string | null;
  branch: string | null;
}

type RuntimeSpindleAPI = Omit<SpindleAPI, "presets" | "world_books" | "runtimeState" | "desktop" | "generate" | "images" | "regex_scripts" | "version" | "liveActivities" | "uuid" | "registerMacroInterceptor" | "registerWorldInfoInterceptor"> & {
  readonly uuid: import("./uuid-contract").SpindleUUIDAPI;
  liveActivities: import("./live-activities-contract").SpindleLiveActivitiesAPI;
  chat: SpindleAPI["chat"] & {
    setSwipeVariables(chatId: string, messageId: string, input: import("../db/swipe-variable-state").SetSwipeVariablesInput): Promise<boolean>;
  };
  chats: SpindleAPI["chats"] & {
    compareAndSetMetadata(chatId: string, input: import("../types/chat").ConditionalChatMetadataInput, userId?: string): Promise<ChatDTO | null>;
  };
  version: SpindleAPI["version"] & {
    getCommit(): Promise<string | null>;
    getBranch(): Promise<string | null>;
    getInfo(): Promise<RuntimeLumiverseVersionInfo>;
  };
  regex_scripts: SpindleAPI["regex_scripts"] & {
    prepareActivationPatterns(options: ActivationPatternsOptions): Promise<ActivationPatternsResult>;
  };
  images: SpindleAPI["images"] & {
    readBinary(imageId: string, userId?: string): Promise<Uint8Array>;
  };
  characters: SpindleAPI["characters"] & {
    getGallery(characterId: string, userId?: string): Promise<CharacterGalleryItemDTO[]>;
    addToGallery(characterId: string, input: GalleryLinkInput, userId?: string): Promise<CharacterGalleryItemDTO>;
  };
  connections: SpindleAPI["connections"] & {
    organization: BackendOrganizationAPI;
    getModels(connectionId: string, userId?: string): Promise<ConnectionModelDTO[]>;
  };
  generate: Omit<SpindleAPI["generate"], "dryRun"> & {
    beginMessage(input: import("./message-generation").BeginMessageGenerationInput): Promise<{ id: string }>;
    finishMessage(sessionId: string): Promise<import("./message-generation").MessageGenerationResult>;
    abortMessage(sessionId: string): Promise<void>;
    dryRun(input: import("lumiverse-spindle-types").DryRunRequestDTO, userId?: string): Promise<DryRunResultDTO>;
    getBreakdown(messageId: string, userId?: string): Promise<SavedBreakdownDTO | null>;
  };
  desktop: SpindleDesktopAPI;
  runtimeState: {
    read(chatId: string, characterId: string, userId?: string): Promise<unknown>;
    write(chatId: string, command: import("lumiverse-spindle-types").RuntimeStateCommandDTO, userId?: string, mutationId?: string): Promise<unknown>;
  };
  frontendCapabilities: {
    declare(capability: "message_tag_interceptor"): () => void;
  };
  /** Read-only Lumia DLC catalog. Public extension types expose this as `spindle.dlc`. */
  dlc: {
    getCatalog(options?: { userId?: string }): Promise<LumiaDlcCatalog>;
  };
  theme: SpindleAPI["theme"] & {
    deriveOverlay(palette: {
      palette: Array<{ r: number; g: number; b: number }>;
      ui: {
        dark: { surface: { r: number; g: number; b: number }; text: { r: number; g: number; b: number }; mutedText: { r: number; g: number; b: number }; accent: { r: number; g: number; b: number }; accentText: { r: number; g: number; b: number } };
        light: { surface: { r: number; g: number; b: number }; text: { r: number; g: number; b: number }; mutedText: { r: number; g: number; b: number }; accent: { r: number; g: number; b: number }; accentText: { r: number; g: number; b: number } };
      };
    }): Promise<any>;
  };
  assemble(input: AssembleRequest, userId?: string): Promise<AssembleResult>;
  batch(
    ops: SpindleBatchOperation[],
    options?: { expected_revisions?: Record<string, number>; userId?: string },
  ): Promise<SpindleBatchResult[]>;
  world_books: RuntimeWorldBooksAPI;
  entityExtensions: RuntimeEntityExtensionsAPI;
  mcp: {
    servers: {
      list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: SpindleMcpServerDTO[]; total: number }>;
      get(serverId: string, userId?: string): Promise<SpindleMcpServerDTO | null>;
      create(input: SpindleMcpServerCreateDTO, userId?: string): Promise<SpindleMcpServerDTO>;
      connect(serverId: string, userId?: string): Promise<McpServerStatus>;
      status(serverId: string, userId?: string): Promise<McpServerStatus>;
    };
    tools: {
      list(serverId: string, userId?: string): Promise<McpDiscoveredTool[]>;
      call(serverId: string, toolName: string, args?: Record<string, unknown>, options?: SpindleMcpToolCallOptionsDTO): Promise<string>;
    };
  };
  contracts: Readonly<Record<string, number>>;
  registerContextHandler(
    handler: (context: unknown) => Promise<unknown>,
    priority?: number,
    opts?: { timeoutMs?: number }
  ): void;
  registerMessageContentProcessor(
    handler: (ctx: {
      chatId: string;
      messageId?: string;
      content: string;
      extra?: Record<string, unknown>;
      origin: "create" | "update" | "swipe_add" | "swipe_update" | "render";
      swipeIndex?: number;
    }) => Promise<{ content?: string; extra?: Record<string, unknown> } | void>,
    priority?: number
  ): void;
  registerMacroInterceptor(
    handler: (ctx: MacroInterceptorCtx) => Promise<MacroInterceptorResult>,
    priority?: number,
    opts?: { handlesOwnedSources?: boolean }
  ): void;
  registerWorldInfoInterceptor(
    handler: (ctx: WorldInfoInterceptorCtxDTO) => Promise<WorldInfoInterceptorResultDTO | void>,
    priority?: number
  ): void;
  presets: {
    list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: Preset[]; total: number }>;
    get(presetId: string, userId?: string): Promise<Preset | null>;
    getActive(chatId?: string, userId?: string): Promise<ActivePresetDTO>;
    create(input: CreatePresetInput, userId?: string): Promise<Preset>;
    update(presetId: string, input: UpdatePresetInput, userId?: string): Promise<Preset>;
    delete(presetId: string, userId?: string): Promise<boolean>;
    blocks: {
      list(presetId: string, userId?: string): Promise<PromptBlock[]>;
      get(presetId: string, blockId: string, userId?: string): Promise<PromptBlock | null>;
      create(presetId: string, input: Partial<PromptBlock>, options?: { index?: number; userId?: string }): Promise<PromptBlock>;
      update(presetId: string, blockId: string, input: Partial<Omit<PromptBlock, "id">>, userId?: string): Promise<PromptBlock>;
      delete(presetId: string, blockId: string, userId?: string): Promise<boolean>;
    };
    categories: {
      list(presetId: string, userId?: string): Promise<PromptBlockCategoryGroup[]>;
    };
  };
  uploads: {
    get(uploadId: string, userId?: string): Promise<{ fileName: string; size: number; data: Uint8Array } | null>;
    readChunk(uploadId: string, offset: number, userId?: string): Promise<{
      fileName: string;
      size: number;
      offset: number;
      data: Uint8Array;
      eof: boolean;
    } | null>;
    delete(uploadId: string, userId?: string): Promise<boolean>;
  };
  media: {
    convertAudio(input: MediaConvertAudioRequestDTO): Promise<MediaTransformResultDTO>;
    convertVideo(input: MediaConvertVideoRequestDTO): Promise<MediaTransformResultDTO>;
    transcodeVideo(input: MediaTranscodeVideoRequestDTO): Promise<MediaTransformResultDTO>;
    removeAudioFromVideo(input: MediaRemoveAudioFromVideoRequestDTO): Promise<MediaTransformResultDTO>;
    addAudioToVideo(input: MediaAddAudioToVideoRequestDTO): Promise<MediaTransformResultDTO>;
    createVideoFromImageAndAudio(input: MediaCreateVideoFromImageAndAudioRequestDTO): Promise<MediaTransformResultDTO>;
  };
  tokens: {
    countText(text: string, options?: { model?: string; modelSource?: TokenModelSource; userId?: string }): Promise<TokenCountResult>;
    countTextBatch(texts: string[], options?: { model?: string; modelSource?: TokenModelSource; userId?: string }): Promise<TokenCountBatchResult[]>;
    countMessages(
      messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
      options?: { model?: string; modelSource?: TokenModelSource; userId?: string }
    ): Promise<TokenCountResult>;
    countChat(chatId: string, options?: { model?: string; modelSource?: TokenModelSource; userId?: string }): Promise<TokenCountResult>;
  };
  userStorage: SpindleAPI["userStorage"] & {
    readBinary(path: string, userId?: string): Promise<Uint8Array>;
    writeBinary(path: string, data: Uint8Array, userId?: string): Promise<void>;
    move(from: string, to: string, userId?: string): Promise<void>;
    stat(path: string, userId?: string): Promise<{
      exists: boolean;
      isFile: boolean;
      isDirectory: boolean;
      sizeBytes: number;
      modifiedAt: string;
    }>;
  };
  frontendProcesses: {
    spawn(options: {
      kind: string;
      key?: string;
      payload?: unknown;
      metadata?: Record<string, unknown>;
      userId?: string;
      startupTimeoutMs?: number;
      heartbeatTimeoutMs?: number;
      replaceExisting?: boolean;
    }): Promise<{
      processId: string;
      kind: string;
      key?: string;
      info: FrontendProcessInfo;
      send(payload: unknown): void;
      stop(options?: { userId?: string; reason?: string }): Promise<void>;
      refresh(): Promise<FrontendProcessInfo | null>;
    }>;
    list(filter?: { userId?: string; kind?: string; key?: string; state?: FrontendProcessState }): Promise<FrontendProcessInfo[]>;
    get(processId: string): Promise<FrontendProcessInfo | null>;
    send(processId: string, payload: unknown, userId?: string): void;
    stop(processId: string, options?: { userId?: string; reason?: string }): Promise<void>;
    onLifecycle(handler: (event: FrontendProcessLifecycleEvent) => void): () => void;
    onMessage(handler: (event: { processId: string; payload: unknown; userId: string }) => void): () => void;
  };
  nativeRunners: NativeRunnersApi;
  backendProcesses: {
    spawn(options: {
      entry: string;
      kind?: string;
      key?: string;
      payload?: unknown;
      metadata?: Record<string, unknown>;
      userId?: string;
      startupTimeoutMs?: number;
      heartbeatTimeoutMs?: number;
      replaceExisting?: boolean;
    }): Promise<{
      processId: string;
      entry: string;
      kind: string;
      key?: string;
      info: BackendProcessInfo;
      send(payload: unknown): void;
      stop(options?: { userId?: string; reason?: string }): Promise<void>;
      refresh(): Promise<BackendProcessInfo | null>;
    }>;
    list(filter?: { userId?: string; kind?: string; key?: string; state?: BackendProcessState }): Promise<BackendProcessInfo[]>;
    get(processId: string): Promise<BackendProcessInfo | null>;
    send(processId: string, payload: unknown, userId?: string): void;
    stop(processId: string, options?: { userId?: string; reason?: string }): Promise<void>;
    onLifecycle(handler: (event: BackendProcessLifecycleEvent) => void): () => void;
    onMessage(handler: (event: { processId: string; payload: unknown; userId: string }) => void): () => void;
  };
  rpcPool: {
    sync(endpoint: string, value: unknown, policy?: SharedRpcEndpointPolicy): string;
    handle(
      endpoint: string,
      handler: (ctx: { endpoint: string; requesterExtensionId: string; effectivePermissions: readonly string[] }) => unknown | Promise<unknown>,
      policy?: SharedRpcEndpointPolicy,
    ): string;
    read<T = unknown>(endpoint: string): Promise<T>;
    unregister(endpoint: string): void;
  };
  users: SpindleAPI["users"] & {
    getRole(userId?: string): Promise<SpindleUserRole>;
  };
  ui: {
    getDrawerTabs(options?: { userId?: string }): Promise<Array<{
      id: string;
      shortName: string;
      tabName: string;
      tabDescription: string;
      keywords: string[];
      source: "builtin" | "extension";
      extensionId?: string;
    }>>;
    getSettingsTabs(options?: { userId?: string }): Promise<Array<{
      id: string;
      shortName: string;
      tabName: string;
      tabDescription: string;
      keywords: string[];
      role?: "admin" | "owner";
    }>>;
    openDrawerTab(tabId: string, options?: { userId?: string }): Promise<void>;
    closeDrawer(options?: { userId?: string }): Promise<void>;
    openSettings(viewId?: string, options?: { userId?: string }): Promise<void>;
    closeSettings(options?: { userId?: string }): Promise<void>;
    openCommandPalette(options?: { userId?: string }): Promise<void>;
    closeCommandPalette(options?: { userId?: string }): Promise<void>;
  };
  providers: {
    register(input: {
      kind: string;
      id: string;
      description?: unknown;
      broker?: {
        url: string;
        method?: string;
        secretKey?: string;
        headers?: Record<string, string>;
        kind?: "embedding" | "tts" | "stt" | "sidecar";
      };
      generation?: number;
      revision?: number;
    }): void;
    unregister(kind: string, id: string): void;
    handle(
      kind: string,
      id: string,
      handler: (req: {
        correlationId: string;
        round: number;
        key: { effectiveScope: string; installationId: string; kind: string; id: string };
        request: unknown;
        signal: AbortSignal;
      }) => unknown | Promise<unknown>,
    ): () => void;
    onChanged(
      handler: (event: {
        action: "registered" | "unregistered" | "updated";
        key: { effectiveScope: string; installationId: string; kind: string; id: string };
      }) => void,
    ): () => void;
  };
};

// ─── State ───────────────────────────────────────────────────────────────

let manifest: SpindleManifest;
let storagePath: string;
let hostDescriptor: SpindleHostDescriptorV1 | null = null;

const eventHandlers = new Map<string, Set<(payload: unknown, userId?: string) => void>>();
const pendingResponses = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
>();
const streamingGenerations = new Map<
  string,
  { push: (chunk: StreamChunkDTO) => void; fail: (reason: unknown) => void }
>();
const streamingImageGenerations = new Map<
  string,
  { push: (event: ImageGenStreamEvent) => void; fail: (reason: unknown) => void }
>();
const interceptorAbortControllers = new Map<string, AbortController>();
const providerHandlers = new Map<
  string,
  (req: {
    correlationId: string;
    round: number;
    key: { effectiveScope: string; installationId: string; kind: string; id: string };
    request: unknown;
    signal: AbortSignal;
  }) => unknown | Promise<unknown>
>();
const providerAbortControllers = new Map<string, AbortController>();
const providerChangedHandlers = new Set<(event: {
  action: "registered" | "unregistered" | "updated";
  key: { effectiveScope: string; installationId: string; kind: string; id: string };
}) => void>();
let interceptHandler:
  | InterceptorHandler
  | null = null;
let interceptRegistrationId: string | null = null;
let contextHandlerFn: ((context: unknown, signal?: AbortSignal) => Promise<unknown>) | null = null;
const contextAbortControllers = new Map<string, AbortController>();
let messageContentProcessorFn:
  | ((ctx: unknown) => Promise<unknown>)
  | null = null;
let macroInterceptorFn:
  | Parameters<RuntimeSpindleAPI["registerMacroInterceptor"]>[0]
  | null = null;
let worldInfoInterceptorFn:
  | Parameters<RuntimeSpindleAPI["registerWorldInfoInterceptor"]>[0]
  | null = null;
let oauthCallbackHandler:
  | ((params: Record<string, string>) => Promise<{ html?: string } | void>)
  | null = null;
const frontendMessageHandlers = new Set<(payload: unknown, userId: string, frontendSessionId?: string) => void>();
const frontendRuntimeCapabilityRefCounts = new Map<"message_tag_interceptor", number>();
const commandInvokedHandlers = new Set<(commandId: string, context: any, origin?: { userId: string; frontendSessionId?: string }) => void | Promise<void>>();
const permissionDeniedHandlers = new Set<(detail: PermissionDeniedDetail) => void>();
const permissionChangedHandlers = new Set<(detail: PermissionChangedDetail) => void>();
const frontendProcessLifecycleHandlers = new Set<(event: FrontendProcessLifecycleEvent) => void>();
const frontendProcessMessageHandlers = new Set<(event: { processId: string; payload: unknown; userId: string }) => void>();
const backendProcessLifecycleHandlers = new Set<(event: BackendProcessLifecycleEvent) => void>();
const backendProcessMessageHandlers = new Set<(event: { processId: string; payload: unknown; userId: string }) => void>();
type SharedRpcHandler = (ctx: { endpoint: string; requesterExtensionId: string; effectivePermissions: readonly string[] }) => unknown | Promise<unknown>;
const sharedRpcHandlers = new Map<string, Map<string, SharedRpcHandler>>();
const sharedRpcAccountScope = new AsyncLocalStorage<{ id: string | null; read: boolean }>();
let defaultSharedRpcAccountScopeId: string | null | undefined;
const grantedPermissions = new Set<string>();
const extensionMacroHandlers = new Map<string, (ctx: unknown) => unknown | Promise<unknown>>();
const macroInvocationScope = new AsyncLocalStorage<MacroInvocationState>();
const sharedRpcPermissionScope = new AsyncLocalStorage<SharedRpcPermissionScope | undefined>();

function isLocalRuntimeEvent(event: string): boolean {
  return event === "PERMISSION_CHANGED";
}

// ─── Messaging ───────────────────────────────────────────────────────────

function post(msg: RuntimeWorkerToHost): void {
  const scope = sharedRpcPermissionScope.getStore();
  if (scope) {
    (msg as any).rpcPermissionScopeId = scope.id;
  }
  const account = sharedRpcAccountScope.getStore();
  if (msg.type === "rpc_pool_read" || msg.type === "rpc_pool_sync" || msg.type === "rpc_pool_register_handler"
    || msg.type === "rpc_pool_unregister" || (msg.type === "frontend_message" && (account?.read || scope))) {
    (msg as RuntimeWorkerToHost & SharedRpcAccountEnvelope).rpcAccountScopeId = sharedRpcAccountScopeId();
  }
  channel.send(msg);
}

function request(msg: RuntimeWorkerToHost & { requestId: string }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    pendingResponses.set(msg.requestId, { resolve, reject });
    post(msg);
  });
}

async function fileOperation<T>(msg: FileTransferWorkerMessage & { requestId: string }, options?: FileOperationOptions): Promise<T> {
  if (msg.type !== "files_read_chunk" && msg.type !== "files_download_url") assertMutationAllowed(`spindle.${msg.type}()`);
  if (msg.type === "files_write_chunk" && (!(msg.data instanceof Uint8Array) || msg.data.byteLength === 0 || msg.data.byteLength > FILE_CHUNK_BYTES)) {
    throw new Error(`Chunk must contain 1 to ${FILE_CHUNK_BYTES} bytes`);
  }
  if (msg.type === "archives_create" && (!Array.isArray(msg.entries) || msg.entries.length > FILE_MAX_COUNT || msg.entries.reduce((bytes, entry) => bytes + Buffer.byteLength(entry.name), 0) > 1024 * 1024)) {
    throw new Error("Archive entry metadata exceeds size limit");
  }
  options?.signal?.throwIfAborted();
  const cancel = () => post({ type: "files_cancel", operationId: msg.requestId });
  // request() posts synchronously; cancellation must be ordered after it.
  const result = request(msg);
  options?.signal?.addEventListener("abort", cancel, { once: true });
  if (options?.signal?.aborted) cancel();
  try { return await result as T; }
  finally {
    options?.signal?.removeEventListener("abort", cancel);
    pendingResponses.delete(msg.requestId);
  }
}

function normalizeOwnedRpcPoolEndpoint(endpoint: string): string {
  return normalizeOwnedSharedRpcEndpoint(manifest.identifier, endpoint);
}

function createFrontendProcessHandle(info: FrontendProcessInfo): {
  processId: string;
  kind: string;
  key?: string;
  info: FrontendProcessInfo;
  send(payload: unknown): void;
  stop(options?: { userId?: string; reason?: string }): Promise<void>;
  refresh(): Promise<FrontendProcessInfo | null>;
} {
  return {
    processId: info.processId,
    kind: info.kind,
    ...(info.key ? { key: info.key } : {}),
    info,
    send(payload: unknown) {
      post({ type: "frontend_process_send", processId: info.processId, payload });
    },
    async stop(options?: { userId?: string; reason?: string }) {
      const requestId = uuidv4();
      await request({
        type: "frontend_process_stop",
        requestId,
        processId: info.processId,
        options,
      });
    },
    async refresh() {
      const requestId = uuidv4();
      const result = await request({ type: "frontend_process_get", requestId, processId: info.processId });
      return result as FrontendProcessInfo | null;
    },
  };
}

function createBackendProcessHandle(info: BackendProcessInfo): {
  processId: string;
  entry: string;
  kind: string;
  key?: string;
  info: BackendProcessInfo;
  send(payload: unknown): void;
  stop(options?: { userId?: string; reason?: string }): Promise<void>;
  refresh(): Promise<BackendProcessInfo | null>;
} {
  return {
    processId: info.processId,
    entry: info.entry,
    kind: info.kind,
    ...(info.key ? { key: info.key } : {}),
    info,
    send(payload: unknown) {
      post({ type: "backend_process_send", processId: info.processId, payload });
    },
    async stop(options?: { userId?: string; reason?: string }) {
      const requestId = uuidv4();
      await request({
        type: "backend_process_stop",
        requestId,
        processId: info.processId,
        options,
      });
    },
    async refresh() {
      const requestId = uuidv4();
      const result = await request({ type: "backend_process_get", requestId, processId: info.processId });
      return result as BackendProcessInfo | null;
    },
  };
}

function assertMutationAllowed(operation: string): void {
  const scope = macroInvocationScope.getStore();
  if (scope?.commit === false) {
    const context = scope.readOnlyContext === "world-info"
      ? "read-only World Info evaluation"
      : "non-committing macro resolution";
    throw new Error(`${operation} is not allowed during ${context}`);
  }
}

function sharedRpcAccountScopeId(): string | null | undefined {
  const account = sharedRpcAccountScope.getStore();
  return account ? account.id : defaultSharedRpcAccountScopeId;
}

function requireSharedRpcAccountScope(): string {
  const scopeId = sharedRpcAccountScopeId();
  if (!scopeId || !hostDescriptor?.capabilities[SHARED_RPC_POOL_CAPABILITY]) {
    throw new Error(SHARED_RPC_ACCOUNT_REQUIRED);
  }
  return scopeId;
}

/** Build a real AbortError-shaped DOMException so `err.name === "AbortError"` works. */
function makeAbortError(reason?: unknown): Error {
  // DOMException is available in Bun workers; fall back to a plain Error-shape.
  const message = typeof reason === "string" ? reason : "Generation aborted";
  if (typeof DOMException === "function") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Issue a `request_generation` RPC with optional AbortSignal support.
 *
 * `AbortSignal` can't cross the worker→host boundary (it's not
 * structured-cloneable), so the signal is stripped from `input` before
 * posting and instead we post a `cancel_generation` message when it fires.
 * If the signal is already aborted, we reject synchronously without
 * bothering the host.
 */
function requestGeneration(input: any): Promise<unknown> {
  const signal: AbortSignal | undefined = input?.signal;
  const { signal: _omit, ...payload } = input ?? {};
  void _omit;

  if (signal?.aborted) {
    return Promise.reject(makeAbortError((signal.reason as any)?.message));
  }

  const requestId = uuidv4();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      // Tell the host to tear down the upstream LLM request. The host will
      // still respond with an `AbortError`-prefixed error which the
      // `response` handler converts into a DOMException when rejecting.
      post({ type: "cancel_generation", requestId });
    };

    pendingResponses.set(requestId, {
      resolve: (value) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", onAbort);
        reject(reason);
      },
    });

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    post({ type: "request_generation", requestId, input: payload });
  });
}

/** Assembly uses the generation cancellation channel but never invokes a provider. */
function requestAssembly(input: AssembleRequest, userId?: string): Promise<AssembleResult> {
  const signal = input?.signal;
  const { signal: _omit, ...payload } = input ?? {};
  void _omit;

  if (signal?.aborted) {
    return Promise.reject(makeAbortError((signal.reason as any)?.message ?? "Assembly aborted"));
  }

  const requestId = uuidv4();
  return new Promise((resolve, reject) => {
    const onAbort = () => post({ type: "cancel_generation", requestId });
    pendingResponses.set(requestId, {
      resolve: (value) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value as AssembleResult);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", onAbort);
        reject(reason);
      },
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    post({ type: "assemble_prompt", requestId, input: payload, userId });
  });
}

/** Issue an RPC whose authority is bound to the currently active interceptor. */
function requestBoundGeneration<T>(
  type: "generate_assemble" | "generate_quiet_tracked",
  input: BoundAssembleRequestDTO | QuietTrackedRequestDTO,
): Promise<T> {
  const signal = input.signal;
  const { signal: _omit, ...payload } = input;
  void _omit;

  if (signal?.aborted) {
    return Promise.reject(makeAbortError((signal.reason as Error | undefined)?.message));
  }

  const requestId = uuidv4();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => post({ type: "cancel_generation", requestId });
    pendingResponses.set(requestId, {
      resolve: (value) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value as T);
      },
      reject: (reason) => {
        signal?.removeEventListener("abort", onAbort);
        reject(reason);
      },
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    post({ type, requestId, input: payload } as RuntimeWorkerToHost);
  });
}

/**
 * Issue a `request_generation_stream` RPC and return an `AsyncGenerator`
 * that yields `StreamChunkDTO` values as the host forwards them. The
 * generator throws on `generation_stream_error` (with `AbortError` shape
 * preserved) and returns after the terminal `done` chunk.
 *
 * If the consumer breaks out of the `for await` loop early, the generator's
 * `finally` posts a `cancel_generation` message so the host can tear down
 * the upstream LLM request — this mirrors the explicit `AbortSignal` path.
 */
function requestGenerationStream(input: any): AsyncGenerator<StreamChunkDTO, void, void> {
  const signal: AbortSignal | undefined = input?.signal;
  const { signal: _omit, ...payload } = input ?? {};
  void _omit;

  if (signal?.aborted) {
    const err = makeAbortError((signal.reason as any)?.message);
    return (async function* (): AsyncGenerator<StreamChunkDTO, void, void> {
      throw err;
    })();
  }

  const requestId = uuidv4();

  type QueueItem =
    | { kind: "chunk"; chunk: StreamChunkDTO }
    | { kind: "error"; error: unknown };

  const queue: QueueItem[] = [];
  let waiter: ((item: QueueItem) => void) | null = null;
  let terminated = false;

  const push = (chunk: StreamChunkDTO) => {
    if (terminated) return;
    if (chunk.type === "done") terminated = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w({ kind: "chunk", chunk });
    } else {
      queue.push({ kind: "chunk", chunk });
    }
  };

  const fail = (err: unknown) => {
    if (terminated) return;
    terminated = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w({ kind: "error", error: err });
    } else {
      queue.push({ kind: "error", error: err });
    }
  };

  streamingGenerations.set(requestId, { push, fail });

  const onAbort = () => {
    post({ type: "cancel_generation", requestId });
  };
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  post({ type: "request_generation_stream", requestId, input: payload });

  return (async function* (): AsyncGenerator<StreamChunkDTO, void, void> {
    try {
      while (true) {
        const item = queue.length > 0
          ? queue.shift()!
          : await new Promise<QueueItem>((resolve) => { waiter = resolve; });

        if (item.kind === "error") throw item.error;

        yield item.chunk;
        if (item.chunk.type === "done") return;
      }
    } finally {
      streamingGenerations.delete(requestId);
      signal?.removeEventListener("abort", onAbort);
      // If the consumer broke out before the terminal `done`/error chunk,
      // tell the host to abort the upstream LLM request.
      if (!terminated) {
        post({ type: "cancel_generation", requestId });
      }
    }
  })();
}

/**
 * Start an image generation that exposes its provider WebSocket status and
 * preview frames. The host rejects providers that did not opt into this
 * capability, so extensions never receive a misleading partial stream.
 */
function requestImageGenStream(input: ImageGenStreamInput): AsyncGenerator<ImageGenStreamEvent, void, void> {
  const signal = input?.signal;
  const { signal: _omit, ...payload } = input ?? {};
  void _omit;

  if (signal?.aborted) {
    const err = makeAbortError((signal.reason as any)?.message);
    return (async function* (): AsyncGenerator<ImageGenStreamEvent, void, void> {
      throw err;
    })();
  }

  const requestId = uuidv4();
  type QueueItem =
    | { kind: "event"; event: ImageGenStreamEvent }
    | { kind: "error"; error: unknown };

  const queue: QueueItem[] = [];
  let waiter: ((item: QueueItem) => void) | null = null;
  let terminated = false;

  const push = (event: ImageGenStreamEvent) => {
    if (terminated) return;
    if (event.type === "done") terminated = true;
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ kind: "event", event });
    } else {
      queue.push({ kind: "event", event });
    }
  };
  const fail = (error: unknown) => {
    if (terminated) return;
    terminated = true;
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ kind: "error", error });
    } else {
      queue.push({ kind: "error", error });
    }
  };

  streamingImageGenerations.set(requestId, { push, fail });
  const onAbort = () => post({ type: "image_gen_cancel_stream", requestId });
  signal?.addEventListener("abort", onAbort, { once: true });
  post({ type: "image_gen_generate_stream", requestId, input: payload });

  return (async function* (): AsyncGenerator<ImageGenStreamEvent, void, void> {
    try {
      while (true) {
        const item = queue.length > 0
          ? queue.shift()!
          : await new Promise<QueueItem>((resolve) => { waiter = resolve; });
        if (item.kind === "error") throw item.error;
        yield item.event;
        if (item.event.type === "done") return;
      }
    } finally {
      streamingImageGenerations.delete(requestId);
      signal?.removeEventListener("abort", onAbort);
      if (!terminated) post({ type: "image_gen_cancel_stream", requestId });
    }
  })();
}

// ─── Spindle API (exposed to extensions as globalThis.spindle) ───────────

function getChatMessages<O extends ChatGetMessagesOptionsDTO | undefined>(
  chatId: string,
  options: O,
): Promise<Array<ChatGetMessagesResultDTO<O>>>;
function getChatMessages(chatId: string, options?: undefined): Promise<Array<ChatGetMessagesResultDTO<undefined>>>;
async function getChatMessages(
  chatId: string,
  options?: ChatGetMessagesOptionsDTO,
): Promise<Array<ChatGetMessagesResultDTO<ChatGetMessagesOptionsDTO | undefined>>> {
  const requestId = uuidv4();
  const result = await request({ type: "chat_get_messages", requestId, chatId, options });
  return result as Array<ChatGetMessagesResultDTO<ChatGetMessagesOptionsDTO | undefined>>;
}

const organizationRuntime = createOrganizationRuntime({ request, send: post });

const spindleApi: RuntimeSpindleAPI = {
  uuid: {
    async v4(): Promise<string> {
      return await request({ type: "uuid_generate", requestId: uuidv4(), version: 4 }) as string;
    },
    async v7(): Promise<string> {
      return await request({ type: "uuid_generate", requestId: uuidv4(), version: 7 }) as string;
    },
  },
  decisions: {
    async listProviders(options) {
      return await request({ type: "decisions_providers", requestId: uuidv4(), userId: options?.userId }) as Awaited<ReturnType<SpindleDecisionsAPI["listProviders"]>>;
    },
    async listConnections(options) {
      return await request({ type: "decisions_connections_list", requestId: uuidv4(), userId: options?.userId }) as Awaited<ReturnType<SpindleDecisionsAPI["listConnections"]>>;
    },
    async getConnection(connectionId, options) {
      return await request({ type: "decisions_connection_get", requestId: uuidv4(), connectionId, userId: options?.userId }) as Awaited<ReturnType<SpindleDecisionsAPI["getConnection"]>>;
    },
    async getModels(connectionId, options) {
      return await request({ type: "decisions_models", requestId: uuidv4(), connectionId, userId: options?.userId }) as Awaited<ReturnType<SpindleDecisionsAPI["getModels"]>>;
    },
    async evaluate(input, options) {
      assertMutationAllowed("spindle.decisions.evaluate()");
      options?.signal?.throwIfAborted();
      const requestId = uuidv4();
      const cancel = () => post({ type: "decisions_cancel", requestId });
      const result = request({ type: "decisions_evaluate", requestId, input });
      options?.signal?.addEventListener("abort", cancel, { once: true });
      if (options?.signal?.aborted) cancel();
      try { return await result as DecisionResult<typeof input.questions>; }
      finally { options?.signal?.removeEventListener("abort", cancel); pendingResponses.delete(requestId); }
    },
  },
  embeddings: {
    async listConnections(options) {
      return await request({ type: "embeddings_connections_list", requestId: uuidv4(), userId: options?.userId }) as Awaited<ReturnType<SpindleEmbeddingsAPI["listConnections"]>>;
    },
    async embed(input, options) {
      assertMutationAllowed("spindle.embeddings.embed()");
      options?.signal?.throwIfAborted();
      const requestId = uuidv4();
      const cancel = () => post({ type: "embeddings_cancel", requestId });
      const result = request({ type: "embeddings_embed", requestId, input });
      options?.signal?.addEventListener("abort", cancel, { once: true });
      if (options?.signal?.aborted) cancel();
      try { return await result as Awaited<ReturnType<SpindleEmbeddingsAPI["embed"]>>; }
      finally { options?.signal?.removeEventListener("abort", cancel); pendingResponses.delete(requestId); }
    },
  },
  files: {
    fetch(url, options = {}) {
      const { signal: _signal, ...wireOptions } = options;
      return fileOperation({ type: "files_fetch", requestId: uuidv4(), url, options: wireOptions }, options);
    },
    create(input) {
      return fileOperation({ type: "files_create", requestId: uuidv4(), input });
    },
    writeChunk(fileId, offset, data, userId) {
      return fileOperation({ type: "files_write_chunk", requestId: uuidv4(), fileId, offset, data, userId });
    },
    finish(fileId, userId) {
      return fileOperation({ type: "files_finish", requestId: uuidv4(), fileId, userId });
    },
    readChunk(source, offset, userId) {
      return fileOperation({ type: "files_read_chunk", requestId: uuidv4(), source, offset, userId });
    },
    delete(fileId, userId) {
      return fileOperation({ type: "files_delete", requestId: uuidv4(), fileId, userId });
    },
    getDownloadUrl(fileId, userId) {
      return fileOperation({ type: "files_download_url", requestId: uuidv4(), fileId, userId });
    },
  },
  archives: {
    create(entries, options = {}) {
      const { signal: _signal, ...wireOptions } = options;
      return fileOperation({ type: "archives_create", requestId: uuidv4(), entries, options: wireOptions }, options);
    },
    extract(source, options = {}) {
      const { signal: _signal, ...wireOptions } = options;
      return fileOperation({ type: "archives_extract", requestId: uuidv4(), source, options: wireOptions }, options);
    },
  },
  desktop: {
    capture: {
      async listDevices(options) {
        return await request({ type: "desktop_capture_devices", requestId: uuidv4(), userId: options?.userId }) as DesktopCaptureDevice[];
      },
      async getApprovalStatus(input) {
        return await request({ type: "desktop_capture_approval_status", requestId: uuidv4(), input }) as DesktopCaptureApprovalStatus;
      },
      async request(input) {
        assertMutationAllowed("spindle.desktop.capture.request()");
        return await request({ type: "desktop_capture_request", requestId: uuidv4(), input }) as CapturedMediaRef;
      },
      async optimize(input) {
        assertMutationAllowed("spindle.desktop.capture.optimize()");
        return await request({ type: "desktop_capture_optimize", requestId: uuidv4(), input }) as CapturedMediaRef;
      },
      async release(assetId, options) {
        assertMutationAllowed("spindle.desktop.capture.release()");
        await request({ type: "desktop_capture_release", requestId: uuidv4(), assetId, userId: options?.userId });
      },
      async finish(requestKey, options) {
        assertMutationAllowed("spindle.desktop.capture.finish()");
        return await request({ type: "desktop_capture_finish", requestId: uuidv4(), requestKey, userId: options?.userId }) as boolean;
      },
    },
  },
  runtimeState: {
    read(chatId, characterId, userId) { return request({ type: 'runtime_state_read', requestId: uuidv4(), chatId, characterId, userId }); },
    write(chatId, command, userId, mutationId) {
      assertMutationAllowed('spindle.runtimeState.write()');
      return request({ type: 'runtime_state_write', requestId: uuidv4(), chatId, command, userId, mutationId });
    },
  },
  get host(): SpindleHostDescriptorV1 {
    if (!hostDescriptor) throw new Error("Spindle host descriptor is not initialized");
    return hostDescriptor;
  },

  frontendCapabilities: {
    declare(capability) {
      assertMutationAllowed("spindle.frontendCapabilities.declare()");
      if (capability !== "message_tag_interceptor") {
        throw new Error(`Unsupported frontend runtime capability: ${String(capability)}`);
      }
      const count = frontendRuntimeCapabilityRefCounts.get(capability) ?? 0;
      frontendRuntimeCapabilityRefCounts.set(capability, count + 1);
      if (count === 0) {
        post({ type: "register_frontend_runtime_capability", capability });
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const current = frontendRuntimeCapabilityRefCounts.get(capability) ?? 0;
        if (current <= 1) {
          frontendRuntimeCapabilityRefCounts.delete(capability);
          post({ type: "unregister_frontend_runtime_capability", capability });
        } else {
          frontendRuntimeCapabilityRefCounts.set(capability, current - 1);
        }
      };
    },
  },

  on(event: string, handler: (payload: any) => void): () => void {
    if (!eventHandlers.has(event)) {
      eventHandlers.set(event, new Set());
      if (!isLocalRuntimeEvent(event)) {
        post({ type: "subscribe_event", event });
      }
    }
    eventHandlers.get(event)!.add(handler);

    return () => {
      eventHandlers.get(event)?.delete(handler);
      if (eventHandlers.get(event)?.size === 0) {
        eventHandlers.delete(event);
        if (!isLocalRuntimeEvent(event)) {
          post({ type: "unsubscribe_event", event });
        }
      }
    };
  },

  registerMacro(def): void {
    assertMutationAllowed("spindle.registerMacro()");
    if (typeof def.handler === "function") {
      // Function handler — store directly, strip before posting (not serializable)
      extensionMacroHandlers.set(def.name.toLowerCase(), def.handler as (ctx: unknown) => unknown | Promise<unknown>);
    } else if (typeof def.handler === "string" && def.handler.trim()) {
      // String handlers used to be compiled via `new Function(...)`, which is
      // equivalent to eval() inside the worker context — every macro string
      // would run with full access to the extension's RPC bridge. That made
      // the handler value itself an arbitrary-code-execution sink. Refuse to
      // load string handlers; extensions must export real functions.
      post({
        type: "log",
        level: "error",
        message: `Macro "${def.name}" was registered with a string handler. ` +
          `String handlers are no longer supported — return a function from your ` +
          `module instead. The macro was NOT registered.`,
      });
      return;
    }
    // Strip handler before posting — host creates its own RPC handler;
    // functions can't survive structured cloning anyway
    const { handler: _, ...serializableDef } = def;
    post({
      type: "register_macro",
      definition: {
        ...serializableDef,
        // Always send an empty handler over the wire; the host invokes the
        // worker's resolveMacro() RPC for execution and never trusts the
        // serialized field.
        handler: "",
      },
    });
  },

  unregisterMacro(name: string): void {
    assertMutationAllowed("spindle.unregisterMacro()");
    extensionMacroHandlers.delete(name.toLowerCase());
    post({ type: "unregister_macro", name });
  },

  updateMacroValue(name: string, value: string): void {
    assertMutationAllowed("spindle.updateMacroValue()");
    post({ type: "update_macro_value", name, value: String(value ?? "") });
  },

  registerInterceptor(
    handler: InterceptorHandler,
    priorityOrOptions?: number | (InterceptorRegistrationOptions & { required?: boolean }),
    options?: InterceptorRegistrationMatchOptions & { required?: boolean },
  ): InterceptorDisposer {
    assertMutationAllowed("spindle.registerInterceptor()");
    const registrationId = uuidv4();
    const priority = typeof priorityOrOptions === "number"
      ? priorityOrOptions
      : priorityOrOptions?.priority;
    const match = typeof priorityOrOptions === "number"
      ? options?.match
      : priorityOrOptions?.match;
    const required = (typeof priorityOrOptions === 'number' ? options : priorityOrOptions)?.required === true;
    interceptHandler = handler;
    interceptRegistrationId = registrationId;
    post({ type: "register_interceptor", registrationId, priority, required, ...(match ? { match } : {}) });
    return () => {
      if (interceptRegistrationId !== registrationId) return;
      interceptHandler = null;
      interceptRegistrationId = null;
      post({ type: "unregister_interceptor", registrationId });
    };
  },

  assemble(input, userId?: string) {
    return requestAssembly(input, userId);
  },

  async batch(
    ops: SpindleBatchOperation[],
    options?: { expected_revisions?: Record<string, number>; userId?: string },
  ): Promise<SpindleBatchResult[]> {
    assertMutationAllowed("spindle.batch()");
    const requestId = uuidv4();
    const { userId, ...batchOptions } = options || {};
    const result = await request({ type: "spindle_batch", requestId, ops, options: batchOptions, userId });
    return result as SpindleBatchResult[];
  },

  registerTool(tool): void {
    assertMutationAllowed("spindle.registerTool()");
    post({ type: "register_tool", tool });
  },

  unregisterTool(name: string): void {
    assertMutationAllowed("spindle.unregisterTool()");
    post({ type: "unregister_tool", name });
  },

  providers: {
    register(input) {
      assertMutationAllowed("spindle.providers.register()");
      post({
        type: "provider_register",
        phase: "register",
        kind: input.kind,
        id: input.id,
        description: input.description,
        broker: input.broker,
        generation: input.generation,
        revision: input.revision,
      });
    },
    unregister(kind, id) {
      assertMutationAllowed("spindle.providers.unregister()");
      post({ type: "provider_unregister", phase: "unregister", kind, id });
    },
    handle(kind, id, handler) {
      const key = `${kind}\0${id}`;
      providerHandlers.set(key, handler);
      return () => {
        if (providerHandlers.get(key) === handler) providerHandlers.delete(key);
      };
    },
    onChanged(handler) {
      providerChangedHandlers.add(handler);
      return () => {
        providerChangedHandlers.delete(handler);
      };
    },
  },

  generate: {
    assemble(input: BoundAssembleRequestDTO): Promise<BoundAssemblyOutcomeDTO> {
      return requestBoundGeneration<BoundAssemblyOutcomeDTO>("generate_assemble", input);
    },
    quietTracked(input: QuietTrackedRequestDTO): Promise<QuietTrackedResultDTO> {
      return requestBoundGeneration<QuietTrackedResultDTO>("generate_quiet_tracked", input);
    },
    async beginMessage(input) {
      assertMutationAllowed("generate.beginMessage");
      return await request({ type: "message_generation_begin", requestId: uuidv4(), input }) as { id: string };
    },
    async finishMessage(sessionId) {
      assertMutationAllowed("generate.finishMessage");
      return await request({ type: "message_generation_finish", requestId: uuidv4(), sessionId }) as import("./message-generation").MessageGenerationResult;
    },
    async abortMessage(sessionId) {
      assertMutationAllowed("generate.abortMessage");
      await request({ type: "message_generation_abort", requestId: uuidv4(), sessionId });
    },
    async raw(input) {
      return requestGeneration({ ...input, type: "raw" });
    },
    async quiet(input) {
      return requestGeneration({ ...input, type: "quiet" });
    },
    async batch(input) {
      return requestGeneration({ ...input, type: "batch" });
    },
    rawStream(input) {
      return requestGenerationStream({ ...input, type: "raw" });
    },
    quietStream(input) {
      return requestGenerationStream({ ...input, type: "quiet" });
    },
    async getBreakdown(messageId: string, userId?: string) {
      return await request({
        type: "generate_get_breakdown",
        requestId: uuidv4(),
        messageId,
        userId,
      }) as SavedBreakdownDTO | null;
    },
    async dryRun(input, userId?: string) {
      const requestId = uuidv4();
      const result = await request({
        type: "generate_dry_run",
        requestId,
        input,
        userId,
      });
      return result as DryRunResultDTO;
    },

    observe(chatId: string): import("lumiverse-spindle-types").GenerationObserver {
      type StartPayload = import("lumiverse-spindle-types").GenerationStartedPayloadDTO;
      type TokenPayload = import("lumiverse-spindle-types").StreamTokenPayloadDTO;
      type EndPayload = import("lumiverse-spindle-types").GenerationEndedPayloadDTO;
      type StopPayload = import("lumiverse-spindle-types").GenerationStoppedPayloadDTO;

      let startHandlers: Array<(info: StartPayload) => void> = [];
      let tokenHandlers: Array<(token: TokenPayload) => void> = [];
      let endHandlers: Array<(result: EndPayload) => void> = [];
      let stopHandlers: Array<(result: StopPayload) => void> = [];

      let content = "";
      let reasoning = "";
      let activeGenerationId: string | null = null;

      const unsubStart = spindleApi.on("GENERATION_STARTED", (payload: unknown) => {
        const p = payload as StartPayload;
        if (p.chatId !== chatId) return;
        activeGenerationId = p.generationId;
        content = "";
        reasoning = "";
        for (const h of startHandlers) h(p);
      });

      const unsubToken = spindleApi.on("STREAM_TOKEN_RECEIVED", (payload: unknown) => {
        const p = payload as TokenPayload;
        if (p.chatId !== chatId) return;
        if (p.type === "reasoning") {
          reasoning += p.token;
        } else {
          content += p.token;
        }
        for (const h of tokenHandlers) h(p);
      });

      const unsubEnd = spindleApi.on("GENERATION_ENDED", (payload: unknown) => {
        const p = payload as EndPayload;
        if (p.chatId !== chatId) return;
        activeGenerationId = null;
        for (const h of endHandlers) h(p);
      });

      const unsubStop = spindleApi.on("GENERATION_STOPPED", (payload: unknown) => {
        const p = payload as StopPayload;
        if (p.chatId !== chatId) return;
        activeGenerationId = null;
        for (const h of stopHandlers) h(p);
      });

      return {
        onStart(handler) { startHandlers.push(handler); },
        onToken(handler) { tokenHandlers.push(handler); },
        onEnd(handler) { endHandlers.push(handler); },
        onStop(handler) { stopHandlers.push(handler); },
        get content() { return content; },
        get reasoning() { return reasoning; },
        get generationId() { return activeGenerationId; },
        dispose() {
          unsubStart();
          unsubToken();
          unsubEnd();
          unsubStop();
          startHandlers = [];
          tokenHandlers = [];
          endHandlers = [];
          stopHandlers = [];
        },
      };
    },
  },

  storage: {
    async read(path: string): Promise<string> {
      const requestId = uuidv4();
      const result = await request({
        type: "storage_read",
        requestId,
        path,
      });
      return result as string;
    },
    async write(path: string, data: string): Promise<void> {
      assertMutationAllowed("spindle.storage.write()");
      const requestId = uuidv4();
      await request({ type: "storage_write", requestId, path, data });
    },
    async readBinary(path: string): Promise<Uint8Array> {
      const requestId = uuidv4();
      const result = await request({
        type: "storage_read_binary",
        requestId,
        path,
      });
      return result as Uint8Array;
    },
    async writeBinary(path: string, data: Uint8Array): Promise<void> {
      assertMutationAllowed("spindle.storage.writeBinary()");
      const requestId = uuidv4();
      await request({ type: "storage_write_binary", requestId, path, data });
    },
    async delete(path: string): Promise<void> {
      assertMutationAllowed("spindle.storage.delete()");
      const requestId = uuidv4();
      await request({ type: "storage_delete", requestId, path });
    },
    async list(prefix?: string): Promise<string[]> {
      const requestId = uuidv4();
      const result = await request({
        type: "storage_list",
        requestId,
        prefix,
      });
      return result as string[];
    },
    async exists(path: string): Promise<boolean> {
      const requestId = uuidv4();
      const result = await request({ type: "storage_exists", requestId, path });
      return result as boolean;
    },
    async mkdir(path: string): Promise<void> {
      assertMutationAllowed("spindle.storage.mkdir()");
      const requestId = uuidv4();
      await request({ type: "storage_mkdir", requestId, path });
    },
    async move(from: string, to: string): Promise<void> {
      assertMutationAllowed("spindle.storage.move()");
      const requestId = uuidv4();
      await request({ type: "storage_move", requestId, from, to });
    },
    async stat(path: string): Promise<{
      exists: boolean;
      isFile: boolean;
      isDirectory: boolean;
      sizeBytes: number;
      modifiedAt: string;
    }> {
      const requestId = uuidv4();
      const result = await request({ type: "storage_stat", requestId, path });
      return result as {
        exists: boolean;
        isFile: boolean;
        isDirectory: boolean;
        sizeBytes: number;
        modifiedAt: string;
      };
    },
    async getJson<T>(
      path: string,
      options?: { fallback?: T }
    ): Promise<T> {
      try {
        const raw = await spindleApi.storage.read(path);
        return JSON.parse(raw) as T;
      } catch {
        if (options && "fallback" in options) {
          return options.fallback as T;
        }
        throw new Error(`Failed to parse JSON from ${path}`);
      }
    },
    async setJson(
      path: string,
      value: unknown,
      options?: { indent?: number }
    ): Promise<void> {
      assertMutationAllowed("spindle.storage.setJson()");
      const indent = options?.indent ?? 2;
      await spindleApi.storage.write(path, JSON.stringify(value, null, indent));
    },
  },

  userStorage: {
    async read(path: string, userId?: string): Promise<string> {
      const requestId = uuidv4();
      const result = await request({
        type: "user_storage_read",
        requestId,
        path,
        userId,
      });
      return result as string;
    },
    async write(path: string, data: string, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.userStorage.write()");
      const requestId = uuidv4();
      await request({ type: "user_storage_write", requestId, path, data, userId });
    },
    async readBinary(path: string, userId?: string): Promise<Uint8Array> {
      const requestId = uuidv4();
      const result = await request({
        type: "user_storage_read_binary",
        requestId,
        path,
        userId,
      });
      return result as Uint8Array;
    },
    async writeBinary(path: string, data: Uint8Array, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.userStorage.writeBinary()");
      const requestId = uuidv4();
      await request({ type: "user_storage_write_binary", requestId, path, data, userId });
    },
    async delete(path: string, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.userStorage.delete()");
      const requestId = uuidv4();
      await request({ type: "user_storage_delete", requestId, path, userId });
    },
    async list(prefix?: string, userId?: string): Promise<string[]> {
      const requestId = uuidv4();
      const result = await request({
        type: "user_storage_list",
        requestId,
        prefix,
        userId,
      });
      return result as string[];
    },
    async exists(path: string, userId?: string): Promise<boolean> {
      const requestId = uuidv4();
      const result = await request({ type: "user_storage_exists", requestId, path, userId });
      return result as boolean;
    },
    async mkdir(path: string, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.userStorage.mkdir()");
      const requestId = uuidv4();
      await request({ type: "user_storage_mkdir", requestId, path, userId });
    },
    async move(from: string, to: string, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.userStorage.move()");
      const requestId = uuidv4();
      await request({ type: "user_storage_move", requestId, from, to, userId });
    },
    async stat(path: string, userId?: string): Promise<{
      exists: boolean;
      isFile: boolean;
      isDirectory: boolean;
      sizeBytes: number;
      modifiedAt: string;
    }> {
      const requestId = uuidv4();
      const result = await request({ type: "user_storage_stat", requestId, path, userId });
      return result as {
        exists: boolean;
        isFile: boolean;
        isDirectory: boolean;
        sizeBytes: number;
        modifiedAt: string;
      };
    },
    async getJson<T>(
      path: string,
      options?: { fallback?: T; userId?: string }
    ): Promise<T> {
      try {
        const raw = await spindleApi.userStorage.read(path, options?.userId);
        return JSON.parse(raw) as T;
      } catch {
        if (options && "fallback" in options) {
          return options.fallback as T;
        }
        throw new Error(`Failed to parse JSON from ${path}`);
      }
    },
    async setJson(
      path: string,
      value: unknown,
      options?: { indent?: number; userId?: string }
    ): Promise<void> {
      assertMutationAllowed("spindle.userStorage.setJson()");
      const indent = options?.indent ?? 2;
      await spindleApi.userStorage.write(
        path,
        JSON.stringify(value, null, indent),
        options?.userId
      );
    },
  },

  enclave: {
    async put(key: string, value: string, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.enclave.put()");
      const requestId = uuidv4();
      await request({ type: "enclave_put", requestId, key, value, userId });
    },
    async get(key: string, userId?: string): Promise<string | null> {
      const requestId = uuidv4();
      const result = await request({ type: "enclave_get", requestId, key, userId });
      return result as string | null;
    },
    async delete(key: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.enclave.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "enclave_delete", requestId, key, userId });
      return result as boolean;
    },
    async has(key: string, userId?: string): Promise<boolean> {
      const requestId = uuidv4();
      const result = await request({ type: "enclave_has", requestId, key, userId });
      return result as boolean;
    },
    async list(userId?: string): Promise<string[]> {
      const requestId = uuidv4();
      const result = await request({ type: "enclave_list", requestId, userId });
      return result as string[];
    },
  },

  ephemeral: {
    async read(path: string): Promise<string> {
      const requestId = uuidv4();
      const result = await request({ type: "ephemeral_read", requestId, path });
      return result as string;
    },
    async write(
      path: string,
      data: string,
      options?: { ttlMs?: number; reservationId?: string }
    ): Promise<void> {
      assertMutationAllowed("spindle.ephemeral.write()");
      const requestId = uuidv4();
      await request({
        type: "ephemeral_write",
        requestId,
        path,
        data,
        ttlMs: options?.ttlMs,
        reservationId: options?.reservationId,
      });
    },
    async readBinary(path: string): Promise<Uint8Array> {
      const requestId = uuidv4();
      const result = await request({
        type: "ephemeral_read_binary",
        requestId,
        path,
      });
      return result as Uint8Array;
    },
    async writeBinary(
      path: string,
      data: Uint8Array,
      options?: { ttlMs?: number; reservationId?: string }
    ): Promise<void> {
      assertMutationAllowed("spindle.ephemeral.writeBinary()");
      const requestId = uuidv4();
      await request({
        type: "ephemeral_write_binary",
        requestId,
        path,
        data,
        ttlMs: options?.ttlMs,
        reservationId: options?.reservationId,
      });
    },
    async delete(path: string): Promise<void> {
      assertMutationAllowed("spindle.ephemeral.delete()");
      const requestId = uuidv4();
      await request({ type: "ephemeral_delete", requestId, path });
    },
    async list(prefix?: string): Promise<string[]> {
      const requestId = uuidv4();
      const result = await request({
        type: "ephemeral_list",
        requestId,
        prefix,
      });
      return result as string[];
    },
    async stat(path: string): Promise<{
      sizeBytes: number;
      createdAt: string;
      expiresAt?: string;
    }> {
      const requestId = uuidv4();
      const result = await request({ type: "ephemeral_stat", requestId, path });
      return result as { sizeBytes: number; createdAt: string; expiresAt?: string };
    },
    async clearExpired(): Promise<number> {
      assertMutationAllowed("spindle.ephemeral.clearExpired()");
      const requestId = uuidv4();
      const result = await request({ type: "ephemeral_clear_expired", requestId });
      return result as number;
    },
    async getPoolStatus(): Promise<{
      globalMaxBytes: number;
      globalUsedBytes: number;
      globalReservedBytes: number;
      globalAvailableBytes: number;
      extensionMaxBytes: number;
      extensionUsedBytes: number;
      extensionReservedBytes: number;
      extensionAvailableBytes: number;
      fileCount: number;
      fileCountMax: number;
    }> {
      const requestId = uuidv4();
      const result = await request({ type: "ephemeral_pool_status", requestId });
      return result as {
        globalMaxBytes: number;
        globalUsedBytes: number;
        globalReservedBytes: number;
        globalAvailableBytes: number;
        extensionMaxBytes: number;
        extensionUsedBytes: number;
        extensionReservedBytes: number;
        extensionAvailableBytes: number;
        fileCount: number;
        fileCountMax: number;
      };
    },
    async requestBlock(
      sizeBytes: number,
      options?: { ttlMs?: number; reason?: string }
    ): Promise<{
      reservationId: string;
      sizeBytes: number;
      expiresAt: string;
    }> {
      assertMutationAllowed("spindle.ephemeral.requestBlock()");
      const requestId = uuidv4();
      const result = await request({
        type: "ephemeral_request_block",
        requestId,
        sizeBytes,
        ttlMs: options?.ttlMs,
        reason: options?.reason,
      });
      return result as {
        reservationId: string;
        sizeBytes: number;
        expiresAt: string;
      };
    },
    async releaseBlock(reservationId: string): Promise<void> {
      assertMutationAllowed("spindle.ephemeral.releaseBlock()");
      const requestId = uuidv4();
      await request({
        type: "ephemeral_release_block",
        requestId,
        reservationId,
      });
    },
  },

  chat: {
    async setSwipeVariables(chatId: string, messageId: string, input: import("../db/swipe-variable-state").SetSwipeVariablesInput): Promise<boolean> {
      assertMutationAllowed("spindle.chat.setSwipeVariables()");
      return await request({ type: "chat_set_swipe_variables", requestId: uuidv4(), chatId, messageId, input }) as boolean;
    },
    getMessages: getChatMessages,
    async appendMessage(chatId: string, message: ChatAppendMessageDTO, options?: ChatAppendMessageOptionsDTO) {
      assertMutationAllowed("spindle.chat.appendMessage()");
      const requestId = uuidv4();
      const result = await request({
        type: "chat_append_message",
        requestId,
        chatId,
        message,
        options,
      });
      return result as { id: string; generationId?: string };
    },
    async updateMessage(chatId: string, messageId: string, patch): Promise<void> {
      assertMutationAllowed("spindle.chat.updateMessage()");
      const requestId = uuidv4();
      await request({
        type: "chat_update_message",
        requestId,
        chatId,
        messageId,
        patch,
      });
    },
    async deleteMessage(chatId: string, messageId: string): Promise<void> {
      assertMutationAllowed("spindle.chat.deleteMessage()");
      const requestId = uuidv4();
      await request({
        type: "chat_delete_message",
        requestId,
        chatId,
        messageId,
      });
    },
    async setMessageHidden(chatId: string, messageId: string, hidden: boolean): Promise<void> {
      assertMutationAllowed("spindle.chat.setMessageHidden()");
      const requestId = uuidv4();
      await request({
        type: "chat_set_message_hidden",
        requestId,
        chatId,
        messageId,
        hidden,
      });
    },
    async setMessagesHidden(chatId: string, messageIds: string[], hidden: boolean): Promise<void> {
      assertMutationAllowed("spindle.chat.setMessagesHidden()");
      const requestId = uuidv4();
      await request({
        type: "chat_set_messages_hidden",
        requestId,
        chatId,
        messageIds,
        hidden,
      });
    },
    async isMessageHidden(chatId: string, messageId: string): Promise<boolean> {
      const requestId = uuidv4();
      const result = await request({
        type: "chat_is_message_hidden",
        requestId,
        chatId,
        messageId,
      });
      return result as boolean;
    },
    async setStyleMode(chatId: string, mode: "bounded" | "extension-relaxed", userId?: string): Promise<void> {
      assertMutationAllowed("spindle.chat.setStyleMode()");
      const requestId = uuidv4();
      await request({
        type: "chat_set_style_mode",
        requestId,
        chatId,
        mode,
        userId,
      });
    },
  },

  events: {
    async track(eventName, payload, options): Promise<void> {
      assertMutationAllowed("spindle.events.track()");
      const requestId = uuidv4();
      await request({
        type: "events_track",
        requestId,
        eventName,
        payload,
        options,
      });
    },
    async query(filter) {
      const requestId = uuidv4();
      const result = await request({ type: "events_query", requestId, filter });
      return result as Array<{
        id: string;
        ts: string;
        eventName: string;
        level: "debug" | "info" | "warn" | "error";
        chatId?: string;
        payload?: Record<string, unknown>;
      }>;
    },
    async replay(filter) {
      const requestId = uuidv4();
      const result = await request({ type: "events_replay", requestId, filter });
      return result as Array<{
        id: string;
        ts: string;
        eventName: string;
        level: "debug" | "info" | "warn" | "error";
        chatId?: string;
        payload?: Record<string, unknown>;
      }>;
    },
    async getLatestState(keys: string[]): Promise<Record<string, unknown>> {
      const requestId = uuidv4();
      const result = await request({
        type: "events_get_latest_state",
        requestId,
        keys,
      });
      return result as Record<string, unknown>;
    },
  },

  connections: {
    organization: organizationRuntime.api,
    async list(userId?: string): Promise<ConnectionProfileDTO[]> {
      const requestId = uuidv4();
      const result = await request({ type: "connections_list", requestId, userId });
      return result as ConnectionProfileDTO[];
    },
    async get(connectionId: string, userId?: string): Promise<ConnectionProfileDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "connections_get", requestId, connectionId, userId });
      return result as ConnectionProfileDTO | null;
    },
    async getModels(connectionId: string, userId?: string): Promise<ConnectionModelDTO[]> {
      const requestId = uuidv4();
      const result = await request({ type: "connections_models", requestId, connectionId, userId });
      return result as ConnectionModelDTO[];
    },
    async resolveDispatch(connectionId: string): Promise<ConnectionDispatchDescriptorDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "connections_resolve_dispatch", requestId, connectionId });
      return result as ConnectionDispatchDescriptorDTO | null;
    },
  },

  uploads: {
    async get(uploadId: string, userId?: string): Promise<{ fileName: string; size: number; data: Uint8Array } | null> {
      const requestId = uuidv4();
      return (await request({ type: "uploads_get", requestId, uploadId, userId })) as
        | { fileName: string; size: number; data: Uint8Array }
        | null;
    },
    async readChunk(uploadId: string, offset: number, userId?: string): Promise<{
      fileName: string;
      size: number;
      offset: number;
      data: Uint8Array;
      eof: boolean;
    } | null> {
      const requestId = uuidv4();
      return (await request({ type: "uploads_read_chunk", requestId, uploadId, offset, userId })) as {
        fileName: string;
        size: number;
        offset: number;
        data: Uint8Array;
        eof: boolean;
      } | null;
    },
    async delete(uploadId: string, userId?: string): Promise<boolean> {
      const requestId = uuidv4();
      return (await request({ type: "uploads_delete", requestId, uploadId, userId })) as boolean;
    },
  },

  tokens: {
    async countText(text: string, options?: { model?: string; modelSource?: TokenModelSource; userId?: string }): Promise<TokenCountResult> {
      const requestId = uuidv4();
      const result = await request({
        type: "tokens_count_text",
        requestId,
        text,
        model: options?.model,
        modelSource: options?.modelSource,
        userId: options?.userId,
      });
      return result as TokenCountResult;
    },
    async countTextBatch(
      texts: string[],
      options?: { model?: string; modelSource?: TokenModelSource; userId?: string }
    ): Promise<TokenCountBatchResult[]> {
      const requestId = uuidv4();
      const result = await request({
        type: "tokens_count_text_batch",
        requestId,
        texts,
        model: options?.model,
        modelSource: options?.modelSource,
        userId: options?.userId,
      });
      return result as TokenCountBatchResult[];
    },
    async countMessages(
      messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
      options?: { model?: string; modelSource?: TokenModelSource; userId?: string }
    ): Promise<TokenCountResult> {
      const requestId = uuidv4();
      const result = await request({
        type: "tokens_count_messages",
        requestId,
        messages,
        model: options?.model,
        modelSource: options?.modelSource,
        userId: options?.userId,
      });
      return result as TokenCountResult;
    },
    async countChat(chatId: string, options?: { model?: string; modelSource?: TokenModelSource; userId?: string }): Promise<TokenCountResult> {
      const requestId = uuidv4();
      const result = await request({
        type: "tokens_count_chat",
        requestId,
        chatId,
        model: options?.model,
        modelSource: options?.modelSource,
        userId: options?.userId,
      });
      return result as TokenCountResult;
    },
  },

  imageGen: {
    async getPromptPresets(userId?: string): Promise<ImageGenPromptPresetsResultDTO> {
      return await request({ type: "image_gen_prompt_presets", requestId: uuidv4(), userId }) as ImageGenPromptPresetsResultDTO;
    },
    async cancelNative(jobId: string, userId?: string) {
      return await request({ type: "image_gen_cancel_native", requestId: uuidv4(), jobId, userId }) as boolean;
    },
    async generate(input: any): Promise<any> {
      const requestId = uuidv4();
      return request({ type: "image_gen_generate", requestId, input });
    },
    async generateNative(input: ImageGenNativeRequestDTO): Promise<ImageGenNativeResultDTO> {
      const requestId = uuidv4();
      return await request({ type: "image_gen_generate_native", requestId, input }) as ImageGenNativeResultDTO;
    },
    generateStream(input: ImageGenStreamInput): AsyncGenerator<ImageGenStreamEvent, void, void> {
      return requestImageGenStream(input);
    },
    async getProviders(userId?: string): Promise<any[]> {
      const requestId = uuidv4();
      const result = await request({ type: "image_gen_providers", requestId, userId });
      return result as any[];
    },
    async listConnections(userId?: string): Promise<any[]> {
      const requestId = uuidv4();
      const result = await request({ type: "image_gen_connections_list", requestId, userId });
      return result as any[];
    },
    async getConnection(connectionId: string, userId?: string): Promise<any> {
      const requestId = uuidv4();
      return request({ type: "image_gen_connections_get", requestId, connectionId, userId });
    },
    async getModels(connectionId: string, userId?: string): Promise<Array<{ id: string; label: string }>> {
      const requestId = uuidv4();
      const result = await request({ type: "image_gen_models", requestId, connectionId, userId });
      return result as Array<{ id: string; label: string }>;
    },
  },

  theme: {
    authoring: createThemeAuthoringRuntime(request, assertMutationAllowed),
    references: createThemeReferencesRuntime(request),
    async apply(overrides: { variables?: Record<string, string>; variablesByMode?: { dark?: Record<string, string>; light?: Record<string, string> } }, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.theme.apply()");
      const requestId = uuidv4();
      await request({ type: "theme_apply", requestId, overrides, userId });
    },
    async applyPalette(palette, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.theme.applyPalette()");
      const requestId = uuidv4();
      await request({ type: "theme_apply_palette", requestId, palette, userId });
    },
    async clear(userId?: string): Promise<void> {
      assertMutationAllowed("spindle.theme.clear()");
      const requestId = uuidv4();
      await request({ type: "theme_clear", requestId, userId });
    },
    async getCurrent(userId?: string): Promise<{
      id: string; name: string; mode: "light" | "dark";
      accent: { h: number; s: number; l: number };
      enableGlass: boolean; radiusScale: number; fontScale: number; uiScale: number; characterAware: boolean;
    }> {
      const requestId = uuidv4();
      const result = await request({ type: "theme_get_current", requestId, userId });
      return result as any;
    },
    async extractColors(imageId: string, userId?: string): Promise<any> {
      const requestId = uuidv4();
      const result = await request({ type: "color_extract", requestId, imageId, userId });
      return result;
    },
    async deriveOverlay(palette: {
      palette: Array<{ r: number; g: number; b: number }>;
      ui: {
        dark: { surface: { r: number; g: number; b: number }; text: { r: number; g: number; b: number }; mutedText: { r: number; g: number; b: number }; accent: { r: number; g: number; b: number }; accentText: { r: number; g: number; b: number } };
        light: { surface: { r: number; g: number; b: number }; text: { r: number; g: number; b: number }; mutedText: { r: number; g: number; b: number }; accent: { r: number; g: number; b: number }; accentText: { r: number; g: number; b: number } };
      };
    }): Promise<any> {
      // Pure computation: derive the character-aware overlay locally without a
      // host round-trip. This keeps palette → overlay fast for extensions.
      return deriveCharacterOverlay(palette.palette, palette.ui);
    },
    async generateVariables(config: {
      accent: { h: number; s: number; l: number };
      mode: "dark" | "light";
      enableGlass?: boolean;
      radiusScale?: number;
      fontScale?: number;
      uiScale?: number;
      baseColors?: {
        primary?: string;
        secondary?: string;
        background?: string;
        text?: string;
        danger?: string;
        success?: string;
        warning?: string;
        speech?: string;
        thoughts?: string;
      };
      statusColors?: {
        danger?: string;
        success?: string;
        warning?: string;
      };
    }): Promise<Record<string, string>> {
      const requestId = uuidv4();
      const result = await request({ type: "theme_generate_variables", requestId, config });
      return result as Record<string, string>;
    },
  },

  images: {
    async readBinary(imageId: string, userId?: string): Promise<Uint8Array> {
      const requestId = uuidv4();
      return await request({ type: "images_read_binary", requestId, imageId, userId }) as Uint8Array;
    },
    async list(options?: ImageListOptionsDTO): Promise<{ data: ImageDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "images_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        specificity: options?.specificity,
        onlyOwned: options?.onlyOwned,
        characterId: options?.characterId,
        chatId: options?.chatId,
        userId: options?.userId,
      });
      return result as { data: ImageDTO[]; total: number };
    },
    async get(imageId: string, optionsOrUserId?: string | ImageGetOptionsDTO): Promise<ImageDTO | null> {
      const options = typeof optionsOrUserId === "string"
        ? { userId: optionsOrUserId }
        : optionsOrUserId;
      const requestId = uuidv4();
      const result = await request({
        type: "images_get",
        requestId,
        imageId,
        specificity: options?.specificity,
        onlyOwned: options?.onlyOwned,
        characterId: options?.characterId,
        chatId: options?.chatId,
        userId: options?.userId,
      });
      return result as ImageDTO | null;
    },
    async upload(input: ImageUploadDTO, userId?: string): Promise<ImageDTO> {
      assertMutationAllowed("spindle.images.upload()");
      const requestId = uuidv4();
      const result = await request({ type: "images_upload", requestId, input, userId });
      return result as ImageDTO;
    },
    async uploadMany(
      items: ImageUploadDTO[],
      options?: { userId?: string; concurrency?: number },
    ): Promise<Array<{ id?: string; error?: string }>> {
      assertMutationAllowed("spindle.images.uploadMany()");
      const requestId = uuidv4();
      const result = await request({
        type: "images_upload_many",
        requestId,
        items,
        userId: options?.userId,
        concurrency: options?.concurrency,
      });
      return result as Array<{ id?: string; error?: string }>;
    },
    async uploadFromDataUrl(
      dataUrl: string,
      originalFilenameOrOptions?: string | ImageUploadFromDataUrlOptionsDTO,
      userId?: string,
    ): Promise<ImageDTO> {
      assertMutationAllowed("spindle.images.uploadFromDataUrl()");
      const options = (typeof originalFilenameOrOptions === "string" || typeof originalFilenameOrOptions === "undefined"
        ? {
            originalFilename: originalFilenameOrOptions,
            userId,
          }
        : originalFilenameOrOptions) as ImageUploadFromDataUrlOptionsDTO & {
          skip_thumbnail_processing?: boolean;
        };
      const requestId = uuidv4();
      const result = await request({
        type: "images_upload_from_data_url",
        requestId,
        dataUrl,
        originalFilename: options?.originalFilename,
        owner_character_id: options?.owner_character_id,
        owner_chat_id: options?.owner_chat_id,
        skip_thumbnail_processing: options?.skip_thumbnail_processing,
        userId: options?.userId,
      });
      return result as ImageDTO;
    },
    async delete(imageId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.images.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "images_delete", requestId, imageId, userId });
      return result as boolean;
    },
    async deleteMany(imageIds: string[], options?: { userId?: string }): Promise<number> {
      assertMutationAllowed("spindle.images.deleteMany()");
      const requestId = uuidv4();
      const result = await request({
        type: "images_delete_many",
        requestId,
        imageIds,
        userId: options?.userId,
      });
      return result as number;
    },
  },

  media: {
    async convertAudio(input: MediaConvertAudioRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.convertAudio()");
      const requestId = uuidv4();
      const result = await request({ type: "media_audio_convert", requestId, input });
      return result as MediaTransformResultDTO;
    },
    async convertVideo(input: MediaConvertVideoRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.convertVideo()");
      const requestId = uuidv4();
      const result = await request({ type: "media_video_convert", requestId, input });
      return result as MediaTransformResultDTO;
    },
    async transcodeVideo(input: MediaTranscodeVideoRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.transcodeVideo()");
      const requestId = uuidv4();
      const result = await request({ type: "media_video_transcode", requestId, input });
      return result as MediaTransformResultDTO;
    },
    async removeAudioFromVideo(input: MediaRemoveAudioFromVideoRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.removeAudioFromVideo()");
      const requestId = uuidv4();
      const result = await request({ type: "media_video_remove_audio", requestId, input });
      return result as MediaTransformResultDTO;
    },
    async addAudioToVideo(input: MediaAddAudioToVideoRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.addAudioToVideo()");
      const requestId = uuidv4();
      const result = await request({ type: "media_video_add_audio", requestId, input });
      return result as MediaTransformResultDTO;
    },
    async createVideoFromImageAndAudio(input: MediaCreateVideoFromImageAndAudioRequestDTO): Promise<MediaTransformResultDTO> {
      assertMutationAllowed("spindle.media.createVideoFromImageAndAudio()");
      const requestId = uuidv4();
      const result = await request({ type: "media_video_from_image_audio", requestId, input });
      return result as MediaTransformResultDTO;
    },
  },

  variables: {
    local: {
      async get(chatId: string, key: string): Promise<string> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_get_local", requestId, chatId, key });
        return result as string;
      },
      async set(chatId: string, key: string, value: string): Promise<void> {
        assertMutationAllowed("spindle.variables.local.set()");
        const requestId = uuidv4();
        await request({ type: "vars_set_local", requestId, chatId, key, value });
      },
      async delete(chatId: string, key: string): Promise<void> {
        assertMutationAllowed("spindle.variables.local.delete()");
        const requestId = uuidv4();
        await request({ type: "vars_delete_local", requestId, chatId, key });
      },
      async list(chatId: string): Promise<Record<string, string>> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_list_local", requestId, chatId });
        return result as Record<string, string>;
      },
      async has(chatId: string, key: string): Promise<boolean> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_has_local", requestId, chatId, key });
        return result as boolean;
      },
    },
    global: {
      async get(key: string, userId?: string): Promise<string> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_get_global", requestId, key, userId });
        return result as string;
      },
      async set(key: string, value: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.variables.global.set()");
        const requestId = uuidv4();
        await request({ type: "vars_set_global", requestId, key, value, userId });
      },
      async delete(key: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.variables.global.delete()");
        const requestId = uuidv4();
        await request({ type: "vars_delete_global", requestId, key, userId });
      },
      async list(userId?: string): Promise<Record<string, string>> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_list_global", requestId, userId });
        return result as Record<string, string>;
      },
      async has(key: string, userId?: string): Promise<boolean> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_has_global", requestId, key, userId });
        return result as boolean;
      },
    },
    chat: {
      async get(chatId: string, key: string): Promise<string> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_get_chat", requestId, chatId, key });
        return result as string;
      },
      async set(chatId: string, key: string, value: string): Promise<void> {
        assertMutationAllowed("spindle.variables.chat.set()");
        const requestId = uuidv4();
        await request({ type: "vars_set_chat", requestId, chatId, key, value });
      },
      async delete(chatId: string, key: string): Promise<void> {
        assertMutationAllowed("spindle.variables.chat.delete()");
        const requestId = uuidv4();
        await request({ type: "vars_delete_chat", requestId, chatId, key });
      },
      async list(chatId: string): Promise<Record<string, string>> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_list_chat", requestId, chatId });
        return result as Record<string, string>;
      },
      async has(chatId: string, key: string): Promise<boolean> {
        const requestId = uuidv4();
        const result = await request({ type: "vars_has_chat", requestId, chatId, key });
        return result as boolean;
      },
    },
  },

  presets: {
    async list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: Preset[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "presets_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
      });
      return result as { data: Preset[]; total: number };
    },
    async get(presetId: string, userId?: string): Promise<Preset | null> {
      const requestId = uuidv4();
      const result = await request({ type: "presets_get", requestId, presetId, userId });
      return result as Preset | null;
    },
    async getActive(chatId?: string, userId?: string): Promise<ActivePresetDTO> {
      const requestId = uuidv4();
      const result = await request({ type: "presets_get_active", requestId, chatId, userId });
      return result as ActivePresetDTO;
    },
    async create(input: CreatePresetInput, userId?: string): Promise<Preset> {
      assertMutationAllowed("spindle.presets.create()");
      const requestId = uuidv4();
      const result = await request({ type: "presets_create", requestId, input, userId });
      return result as Preset;
    },
    async update(presetId: string, input: UpdatePresetInput, userId?: string): Promise<Preset> {
      assertMutationAllowed("spindle.presets.update()");
      const requestId = uuidv4();
      const result = await request({ type: "presets_update", requestId, presetId, input, userId });
      return result as Preset;
    },
    async delete(presetId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.presets.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "presets_delete", requestId, presetId, userId });
      return result as boolean;
    },
    blocks: {
      async list(presetId: string, userId?: string): Promise<PromptBlock[]> {
        const requestId = uuidv4();
        const result = await request({ type: "preset_blocks_list", requestId, presetId, userId });
        return result as PromptBlock[];
      },
      async get(presetId: string, blockId: string, userId?: string): Promise<PromptBlock | null> {
        const requestId = uuidv4();
        const result = await request({ type: "preset_blocks_get", requestId, presetId, blockId, userId });
        return result as PromptBlock | null;
      },
      async create(presetId: string, input: Partial<PromptBlock>, options?: { index?: number; userId?: string }): Promise<PromptBlock> {
        assertMutationAllowed("spindle.presets.blocks.create()");
        const requestId = uuidv4();
        const result = await request({
          type: "preset_blocks_create",
          requestId,
          presetId,
          input,
          index: options?.index,
          userId: options?.userId,
        });
        return result as PromptBlock;
      },
      async update(presetId: string, blockId: string, input: Partial<Omit<PromptBlock, "id">>, userId?: string): Promise<PromptBlock> {
        assertMutationAllowed("spindle.presets.blocks.update()");
        const requestId = uuidv4();
        const result = await request({ type: "preset_blocks_update", requestId, presetId, blockId, input, userId });
        return result as PromptBlock;
      },
      async delete(presetId: string, blockId: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.presets.blocks.delete()");
        const requestId = uuidv4();
        const result = await request({ type: "preset_blocks_delete", requestId, presetId, blockId, userId });
        return result as boolean;
      },
    },
    categories: {
      async list(presetId: string, userId?: string): Promise<PromptBlockCategoryGroup[]> {
        const requestId = uuidv4();
        const result = await request({ type: "preset_categories_list", requestId, presetId, userId });
        return result as PromptBlockCategoryGroup[];
      },
    },
  },

  characters: {
    async list(options?: Parameters<SpindleAPI["characters"]["list"]>[0]): Promise<{ data: CharacterDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "characters_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
        search: options?.search,
        includeSystem: options?.includeSystem,
      });
      return result as { data: CharacterDTO[]; total: number };
    },
    async get(characterId: string, userId?: string): Promise<CharacterDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "characters_get", requestId, characterId, userId });
      return result as CharacterDTO | null;
    },
    async getGallery(characterId: string, userId?: string): Promise<CharacterGalleryItemDTO[]> {
      const requestId = uuidv4();
      const result = await request({ type: "characters_get_gallery", requestId, characterId, userId });
      return result as CharacterGalleryItemDTO[];
    },
    async addToGallery(characterId: string, input: GalleryLinkInput, userId?: string): Promise<CharacterGalleryItemDTO> {
      assertMutationAllowed("spindle.characters.addToGallery()");
      const requestId = uuidv4();
      return await request({ type: "characters_add_to_gallery", requestId, characterId, input, userId }) as CharacterGalleryItemDTO;
    },
    async create(input: CharacterCreateDTO, userId?: string): Promise<CharacterDTO> {
      assertMutationAllowed("spindle.characters.create()");
      const requestId = uuidv4();
      const result = await request({ type: "characters_create", requestId, input, userId });
      return result as CharacterDTO;
    },
    async setAvatar(characterId: string, avatar: CharacterAvatarUploadDTO, userId?: string): Promise<CharacterDTO> {
      assertMutationAllowed("spindle.characters.setAvatar()");
      const requestId = uuidv4();
      const result = await request({ type: "characters_set_avatar", requestId, characterId, avatar, userId });
      return result as CharacterDTO;
    },
    async update(characterId: string, input: CharacterUpdateDTO, userId?: string): Promise<CharacterDTO> {
      assertMutationAllowed("spindle.characters.update()");
      const requestId = uuidv4();
      const result = await request({ type: "characters_update", requestId, characterId, input, userId });
      return result as CharacterDTO;
    },
    async delete(characterId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.characters.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "characters_delete", requestId, characterId, userId });
      return result as boolean;
    },
  },

  chats: {
    async list(options?: { characterId?: string; limit?: number; offset?: number; userId?: string }): Promise<{ data: ChatDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "chats_list",
        requestId,
        characterId: options?.characterId,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
      });
      return result as { data: ChatDTO[]; total: number };
    },
    async get(chatId: string, userId?: string): Promise<ChatDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "chats_get", requestId, chatId, userId });
      return result as ChatDTO | null;
    },
    async getActive(userId?: string): Promise<ChatDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "chats_get_active", requestId, userId });
      return result as ChatDTO | null;
    },
    async update(chatId: string, input: ChatUpdateDTO, userId?: string): Promise<ChatDTO> {
      assertMutationAllowed("spindle.chats.update()");
      const requestId = uuidv4();
      const result = await request({ type: "chats_update", requestId, chatId, input, userId });
      return result as ChatDTO;
    },
    async compareAndSetMetadata(chatId: string, input: import("../types/chat").ConditionalChatMetadataInput, userId?: string): Promise<ChatDTO | null> {
      assertMutationAllowed("spindle.chats.compareAndSetMetadata()");
      const requestId = uuidv4();
      return await request({ type: "chats_compare_metadata", requestId, chatId, input, userId }) as ChatDTO | null;
    },
    async delete(chatId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.chats.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "chats_delete", requestId, chatId, userId });
      return result as boolean;
    },
    async getMemories(chatId: string, options?: { topK?: number; userId?: string }) {
      const requestId = uuidv4();
      const result = await request({
        type: "chats_get_memories",
        requestId,
        chatId,
        topK: options?.topK,
        userId: options?.userId,
      });
      return result as import("lumiverse-spindle-types").ChatMemoryResultDTO;
    },
  },

  world_books: {
    async list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: WorldBookDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "world_books_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
      });
      return result as { data: WorldBookDTO[]; total: number };
    },
    async get(worldBookId: string, userId?: string): Promise<WorldBookDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "world_books_get", requestId, worldBookId, userId });
      return result as WorldBookDTO | null;
    },
    async create(input: WorldBookCreateDTO, userId?: string): Promise<WorldBookDTO> {
      assertMutationAllowed("spindle.world_books.create()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_create", requestId, input, userId });
      return result as WorldBookDTO;
    },
    async update(worldBookId: string, input: WorldBookUpdateDTO, userId?: string): Promise<WorldBookDTO> {
      assertMutationAllowed("spindle.world_books.update()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_update", requestId, worldBookId, input, userId });
      return result as WorldBookDTO;
    },
    async delete(worldBookId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.world_books.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_delete", requestId, worldBookId, userId });
      return result as boolean;
    },
    entries: {
      async list(worldBookId: string, options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: RuntimeWorldBookEntryDTO[]; total: number }> {
        const requestId = uuidv4();
        const result = await request({
          type: "world_book_entries_list",
          requestId,
          worldBookId,
          limit: options?.limit,
          offset: options?.offset,
          userId: options?.userId,
        });
        return result as { data: RuntimeWorldBookEntryDTO[]; total: number };
      },
      async get(entryId: string, userId?: string): Promise<RuntimeWorldBookEntryDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "world_book_entries_get", requestId, entryId, userId });
        return result as RuntimeWorldBookEntryDTO | null;
      },
      async create(worldBookId: string, input: WorldBookEntryCreateDTO, userId?: string): Promise<RuntimeWorldBookEntryDTO> {
        assertMutationAllowed("spindle.world_books.entries.create()");
        const requestId = uuidv4();
        const result = await request({ type: "world_book_entries_create", requestId, worldBookId, input, userId });
        return result as RuntimeWorldBookEntryDTO;
      },
      async update(entryId: string, input: RuntimeWorldBookEntryUpdateDTO, userId?: string): Promise<RuntimeWorldBookEntryDTO> {
        assertMutationAllowed("spindle.world_books.entries.update()");
        const requestId = uuidv4();
        const result = await request({ type: "world_book_entries_update", requestId, entryId, input, userId });
        return result as RuntimeWorldBookEntryDTO;
      },
      async setExtension(
        entryId: string,
        namespace: string,
        value: SpindleBatchJsonValue | null,
        userId?: string,
      ): Promise<SpindleBatchJsonValue> {
        assertMutationAllowed("spindle.world_books.entries.setExtension()");
        const requestId = uuidv4();
        const result = await request({
          type: "world_books_entry_set_extension",
          requestId,
          entity: "world_book_entry",
          entityId: entryId,
          namespace,
          value,
          userId,
        });
        return result as SpindleBatchJsonValue;
      },
      async delete(entryId: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.world_books.entries.delete()");
        const requestId = uuidv4();
        const result = await request({ type: "world_book_entries_delete", requestId, entryId, userId });
        return result as boolean;
      },
    },
    async resolveForChat(chatId, options) {
      const requestId = uuidv4();
      return await request({ type: "world_books_resolve_for_chat", requestId, chatId, ...options }) as ResolvedWorldInfoEntryDTO[];
    },
    async getActivated(chatId: string, userId?: string) {
      const requestId = uuidv4();
      const result = await request({
        type: "world_books_get_activated",
        requestId,
        chatId,
        userId,
      });
      return result as import("lumiverse-spindle-types").ActivatedWorldInfoEntryDTO[];
    },
    async getGlobal(userId?: string): Promise<string[]> {
      const requestId = uuidv4();
      const result = await request({ type: "world_books_get_global", requestId, userId });
      return result as string[];
    },
    async setGlobal(worldBookIds: string[], userId?: string): Promise<string[]> {
      assertMutationAllowed("spindle.world_books.setGlobal()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_set_global", requestId, worldBookIds, userId });
      return result as string[];
    },
    async activateGlobal(worldBookId: string, userId?: string): Promise<string[]> {
      assertMutationAllowed("spindle.world_books.activateGlobal()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_activate_global", requestId, worldBookId, userId });
      return result as string[];
    },
    async deactivateGlobal(worldBookId: string, userId?: string): Promise<string[]> {
      assertMutationAllowed("spindle.world_books.deactivateGlobal()");
      const requestId = uuidv4();
      const result = await request({ type: "world_books_deactivate_global", requestId, worldBookId, userId });
      return result as string[];
    },
  },

  entityExtensions: {
    async setNamespace(
      entity: RuntimeEntityExtensionEntity,
      entityId: string,
      namespace: string,
      value: SpindleBatchJsonValue | null,
      userId?: string,
    ): Promise<SpindleBatchJsonValue> {
      assertMutationAllowed("spindle.entityExtensions.setNamespace()");
      const requestId = uuidv4();
      const result = await request({
        type: "world_books_entry_set_extension",
        requestId,
        entity,
        entityId,
        namespace,
        value,
        userId,
      });
      return result as SpindleBatchJsonValue;
    },
  },

  regex_scripts: {
    async prepareActivationPatterns(options: ActivationPatternsOptions): Promise<ActivationPatternsResult> {
      const requestId = uuidv4();
      return await request({ type: "regex_scripts_prepare_activation_patterns", requestId, options }) as ActivationPatternsResult;
    },
    async list(options?: RegexScriptListOptionsDTO): Promise<{ data: RegexScriptDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "regex_scripts_list",
        requestId,
        scope: options?.scope,
        scopeId: options?.scopeId,
        target: options?.target,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
      });
      return result as { data: RegexScriptDTO[]; total: number };
    },
    async get(scriptId: string, userId?: string): Promise<RegexScriptDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "regex_scripts_get", requestId, scriptId, userId });
      return result as RegexScriptDTO | null;
    },
    async create(input: RegexScriptCreateDTO, userId?: string): Promise<RegexScriptDTO> {
      assertMutationAllowed("spindle.regex_scripts.create()");
      const requestId = uuidv4();
      const result = await request({ type: "regex_scripts_create", requestId, input, userId });
      return result as RegexScriptDTO;
    },
    async update(scriptId: string, input: RegexScriptUpdateDTO, userId?: string): Promise<RegexScriptDTO> {
      assertMutationAllowed("spindle.regex_scripts.update()");
      const requestId = uuidv4();
      const result = await request({ type: "regex_scripts_update", requestId, scriptId, input, userId });
      return result as RegexScriptDTO;
    },
    async delete(scriptId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.regex_scripts.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "regex_scripts_delete", requestId, scriptId, userId });
      return result as boolean;
    },
    async getActive(options: RegexScriptActiveOptionsDTO): Promise<RegexScriptDTO[]> {
      const requestId = uuidv4();
      const result = await request({
        type: "regex_scripts_get_active",
        requestId,
        target: options.target,
        characterId: options.characterId,
        chatId: options.chatId,
        userId: options.userId,
      });
      return result as RegexScriptDTO[];
    },
  },

  databanks: {
    async list(options?: {
      limit?: number;
      offset?: number;
      scope?: "global" | "character" | "chat";
      scopeId?: string | null;
      userId?: string;
    }): Promise<{ data: DatabankDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "databanks_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        scope: options?.scope,
        scopeId: options?.scopeId,
        userId: options?.userId,
      });
      return result as { data: DatabankDTO[]; total: number };
    },
    async get(databankId: string, userId?: string): Promise<DatabankDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "databanks_get", requestId, databankId, userId });
      return result as DatabankDTO | null;
    },
    async create(input: DatabankCreateDTO, userId?: string): Promise<DatabankDTO> {
      assertMutationAllowed("spindle.databanks.create()");
      const requestId = uuidv4();
      const result = await request({ type: "databanks_create", requestId, input, userId });
      return result as DatabankDTO;
    },
    async update(databankId: string, input: DatabankUpdateDTO, userId?: string): Promise<DatabankDTO> {
      assertMutationAllowed("spindle.databanks.update()");
      const requestId = uuidv4();
      const result = await request({ type: "databanks_update", requestId, databankId, input, userId });
      return result as DatabankDTO;
    },
    async delete(databankId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.databanks.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "databanks_delete", requestId, databankId, userId });
      return result as boolean;
    },
    documents: {
      async list(databankId: string, options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: DatabankDocumentDTO[]; total: number }> {
        const requestId = uuidv4();
        const result = await request({
          type: "databank_documents_list",
          requestId,
          databankId,
          limit: options?.limit,
          offset: options?.offset,
          userId: options?.userId,
        });
        return result as { data: DatabankDocumentDTO[]; total: number };
      },
      async get(documentId: string, userId?: string): Promise<DatabankDocumentDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_get", requestId, documentId, userId });
        return result as DatabankDocumentDTO | null;
      },
      async create(databankId: string, input: DatabankDocumentCreateDTO, userId?: string): Promise<DatabankDocumentDTO> {
        assertMutationAllowed("spindle.databanks.documents.create()");
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_create", requestId, databankId, input, userId });
        return result as DatabankDocumentDTO;
      },
      async update(documentId: string, input: DatabankDocumentUpdateDTO, userId?: string): Promise<DatabankDocumentDTO> {
        assertMutationAllowed("spindle.databanks.documents.update()");
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_update", requestId, documentId, input, userId });
        return result as DatabankDocumentDTO;
      },
      async delete(documentId: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.databanks.documents.delete()");
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_delete", requestId, documentId, userId });
        return result as boolean;
      },
      async getContent(documentId: string, userId?: string): Promise<{ content: string } | null> {
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_get_content", requestId, documentId, userId });
        return result as { content: string } | null;
      },
      async reprocess(documentId: string, userId?: string): Promise<{ success: true; status: "processing" }> {
        assertMutationAllowed("spindle.databanks.documents.reprocess()");
        const requestId = uuidv4();
        const result = await request({ type: "databank_documents_reprocess", requestId, documentId, userId });
        return result as { success: true; status: "processing" };
      },
    },
  },

  memories: {
    cortex: {
      async getConfig(userId?: string): Promise<MemoryCortexConfigDTO> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_config_get", requestId, userId });
        return result as MemoryCortexConfigDTO;
      },
      async putConfig(patch: Partial<MemoryCortexConfigDTO>, userId?: string): Promise<MemoryCortexConfigDTO> {
        assertMutationAllowed("spindle.memories.cortex.putConfig()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_config_put", requestId, patch, userId });
        return result as MemoryCortexConfigDTO;
      },
      async query(query: CortexQueryDTO): Promise<CortexResultDTO> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_query_cortex", requestId, query });
        return result as CortexResultDTO;
      },
      async getCached(chatId: string, userId?: string): Promise<CortexResultDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_get_cached", requestId, chatId, userId });
        return result as CortexResultDTO | null;
      },
      async queryLinked(
        chatId: string,
        options?: { queryText?: string; userId?: string },
      ): Promise<LinkedCortexResultDTO> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_query_linked",
          requestId,
          chatId,
          queryText: options?.queryText,
          userId: options?.userId,
        });
        return result as LinkedCortexResultDTO;
      },
      async getCachedLinked(chatId: string, userId?: string): Promise<LinkedCortexResultDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_get_cached_linked", requestId, chatId, userId });
        return result as LinkedCortexResultDTO | null;
      },
      async invalidateCache(chatId: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.memories.cortex.invalidateCache()");
        const requestId = uuidv4();
        await request({ type: "memories_invalidate_cache", requestId, chatId, userId });
      },
      async invalidateLinkedCache(chatId: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.memories.cortex.invalidateLinkedCache()");
        const requestId = uuidv4();
        await request({ type: "memories_invalidate_linked_cache", requestId, chatId, userId });
      },
    },

    entities: {
      async list(
        chatId: string,
        options?: { activeOnly?: boolean; limit?: number; userId?: string },
      ): Promise<MemoryEntityDTO[]> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_list",
          requestId,
          chatId,
          activeOnly: options?.activeOnly,
          limit: options?.limit,
          userId: options?.userId,
        });
        return result as MemoryEntityDTO[];
      },
      async get(entityId: string, userId?: string): Promise<MemoryEntityDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_entities_get", requestId, entityId, userId });
        return result as MemoryEntityDTO | null;
      },
      async findByName(chatId: string, name: string, userId?: string): Promise<MemoryEntityDTO | null> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_find_by_name",
          requestId,
          chatId,
          name,
          userId,
        });
        return result as MemoryEntityDTO | null;
      },
      async upsert(
        chatId: string,
        entity: MemoryEntityUpsertDTO,
        options?: { chunkId?: string | null; createdAt?: number; userId?: string },
      ): Promise<MemoryEntityDTO> {
        assertMutationAllowed("spindle.memories.entities.upsert()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_upsert",
          requestId,
          chatId,
          entity,
          chunkId: options?.chunkId ?? null,
          createdAt: options?.createdAt,
          userId: options?.userId,
        });
        return result as MemoryEntityDTO;
      },
      async updateStatus(
        entityId: string,
        patch: MemoryEntityStatusUpdateDTO,
        userId?: string,
      ): Promise<MemoryEntityDTO> {
        assertMutationAllowed("spindle.memories.entities.updateStatus()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_update_status",
          requestId,
          entityId,
          patch,
          userId,
        });
        return result as MemoryEntityDTO;
      },
      async addFacts(entityId: string, facts: string[], userId?: string): Promise<MemoryEntityDTO> {
        assertMutationAllowed("spindle.memories.entities.addFacts()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_add_facts",
          requestId,
          entityId,
          facts,
          userId,
        });
        return result as MemoryEntityDTO;
      },
      async getFacts(entityId: string, userId?: string): Promise<string[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_entities_get_facts", requestId, entityId, userId });
        return result as string[];
      },
      async updateEmotionalValence(
        entityId: string,
        valence: Record<string, number>,
        userId?: string,
      ): Promise<MemoryEntityDTO> {
        assertMutationAllowed("spindle.memories.entities.updateEmotionalValence()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_entities_update_emotional_valence",
          requestId,
          entityId,
          valence,
          userId,
        });
        return result as MemoryEntityDTO;
      },
    },

    relations: {
      async list(chatId: string, userId?: string): Promise<MemoryRelationDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_relations_list", requestId, chatId, userId });
        return result as MemoryRelationDTO[];
      },
      async listAll(chatId: string, userId?: string): Promise<MemoryRelationDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_relations_list_all", requestId, chatId, userId });
        return result as MemoryRelationDTO[];
      },
      async forEntity(chatId: string, entityId: string, userId?: string): Promise<MemoryRelationDTO[]> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_relations_for_entity",
          requestId,
          chatId,
          entityId,
          userId,
        });
        return result as MemoryRelationDTO[];
      },
      async forEntities(
        chatId: string,
        entityIds: string[],
        options?: { limit?: number; userId?: string },
      ): Promise<MemoryRelationDTO[]> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_relations_for_entities",
          requestId,
          chatId,
          entityIds,
          limit: options?.limit,
          userId: options?.userId,
        });
        return result as MemoryRelationDTO[];
      },
      async upsert(
        chatId: string,
        relation: MemoryRelationUpsertDTO,
        options?: { chunkId?: string | null; userId?: string },
      ): Promise<MemoryRelationDTO | null> {
        assertMutationAllowed("spindle.memories.relations.upsert()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_relations_upsert",
          requestId,
          chatId,
          relation,
          chunkId: options?.chunkId ?? null,
          userId: options?.userId,
        });
        return result as MemoryRelationDTO | null;
      },
    },

    consolidations: {
      async list(
        chatId: string,
        options?: { tier?: number; userId?: string },
      ): Promise<MemoryConsolidationDTO[]> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_consolidations_list",
          requestId,
          chatId,
          tier: options?.tier,
          userId: options?.userId,
        });
        return result as MemoryConsolidationDTO[];
      },
      async latestArc(chatId: string, userId?: string): Promise<MemoryConsolidationDTO | null> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_consolidations_latest_arc",
          requestId,
          chatId,
          userId,
        });
        return result as MemoryConsolidationDTO | null;
      },
      async run(chatId: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.memories.consolidations.run()");
        const requestId = uuidv4();
        await request({ type: "memories_consolidations_run", requestId, chatId, userId });
      },
    },

    salience: {
      async list(
        chatId: string,
        options?: { limit?: number; offset?: number; userId?: string },
      ): Promise<MemorySalienceDTO[]> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_salience_get",
          requestId,
          chatId,
          limit: options?.limit,
          offset: options?.offset,
          userId: options?.userId,
        });
        return result as MemorySalienceDTO[];
      },
    },

    vaults: {
      async list(userId?: string): Promise<VaultDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_list", requestId, userId });
        return result as VaultDTO[];
      },
      async get(vaultId: string, userId?: string): Promise<VaultWithContentsDTO | null> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_get", requestId, vaultId, userId });
        return result as VaultWithContentsDTO | null;
      },
      async getChunks(vaultId: string, userId?: string): Promise<VaultChunkDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_get_chunks", requestId, vaultId, userId });
        return result as VaultChunkDTO[];
      },
      async create(input: VaultCreateDTO, userId?: string): Promise<VaultDTO> {
        assertMutationAllowed("spindle.memories.vaults.create()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_create", requestId, input, userId });
        return result as VaultDTO;
      },
      async rename(vaultId: string, name: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.memories.vaults.rename()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_rename", requestId, vaultId, name, userId });
        return result as boolean;
      },
      async delete(vaultId: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.memories.vaults.delete()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_delete", requestId, vaultId, userId });
        return result as boolean;
      },
      async reindex(vaultId: string, userId?: string): Promise<VaultReindexResultDTO> {
        assertMutationAllowed("spindle.memories.vaults.reindex()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_vaults_reindex", requestId, vaultId, userId });
        return result as VaultReindexResultDTO;
      },
    },

    links: {
      async list(chatId: string, userId?: string): Promise<ChatLinkDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_links_list", requestId, chatId, userId });
        return result as ChatLinkDTO[];
      },
      async attach(input: ChatLinkAttachDTO, userId?: string): Promise<ChatLinkDTO[]> {
        assertMutationAllowed("spindle.memories.links.attach()");
        const requestId = uuidv4();
        const result = await request({ type: "memories_links_attach", requestId, input, userId });
        return result as ChatLinkDTO[];
      },
      async remove(chatId: string, linkId: string, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.memories.links.remove()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_links_remove",
          requestId,
          chatId,
          linkId,
          userId,
        });
        return result as boolean;
      },
      async toggle(chatId: string, linkId: string, enabled: boolean, userId?: string): Promise<boolean> {
        assertMutationAllowed("spindle.memories.links.toggle()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_links_toggle",
          requestId,
          chatId,
          linkId,
          enabled,
          userId,
        });
        return result as boolean;
      },
    },

    chatMemory: {
      async listChunks(chatId: string, userId?: string): Promise<ChatChunkDTO[]> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_chat_chunks_list", requestId, chatId, userId });
        return result as ChatChunkDTO[];
      },
      async get(
        chatId: string,
        options?: { topK?: number; userId?: string },
      ): Promise<ChatMemoryResultDTO> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_chat_memory_get",
          requestId,
          chatId,
          topK: options?.topK,
          userId: options?.userId,
        });
        return result as ChatMemoryResultDTO;
      },
      async warm(
        chatId: string,
        options?: { force?: boolean; userId?: string },
      ): Promise<ChatMemoryWarmupResultDTO> {
        assertMutationAllowed("spindle.memories.chatMemory.warm()");
        const requestId = uuidv4();
        const result = await request({
          type: "memories_chat_memory_warm",
          requestId,
          chatId,
          force: options?.force,
          userId: options?.userId,
        });
        return result as ChatMemoryWarmupResultDTO;
      },
      async invalidate(chatId: string, userId?: string): Promise<void> {
        assertMutationAllowed("spindle.memories.chatMemory.invalidate()");
        const requestId = uuidv4();
        await request({ type: "memories_chat_memory_invalidate", requestId, chatId, userId });
      },
    },

    stats: {
      async usage(chatId: string, userId?: string): Promise<CortexUsageStatsDTO> {
        const requestId = uuidv4();
        const result = await request({ type: "memories_stats_usage", requestId, chatId, userId });
        return result as CortexUsageStatsDTO;
      },
      async ingestionStatus(chatId: string, userId?: string): Promise<CortexIngestionStatusDTO | null> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_stats_ingestion_status",
          requestId,
          chatId,
          userId,
        });
        return result as CortexIngestionStatusDTO | null;
      },
      async ingestionTelemetry(chatId: string, userId?: string): Promise<CortexIngestionTelemetryDTO> {
        const requestId = uuidv4();
        const result = await request({
          type: "memories_stats_ingestion_telemetry",
          requestId,
          chatId,
          userId,
        });
        return result as CortexIngestionTelemetryDTO;
      },
    },
  },

  personas: {
    async list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: PersonaDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({
        type: "personas_list",
        requestId,
        limit: options?.limit,
        offset: options?.offset,
        userId: options?.userId,
      });
      return result as { data: PersonaDTO[]; total: number };
    },
    async get(personaId: string, userId?: string): Promise<PersonaDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "personas_get", requestId, personaId, userId });
      return result as PersonaDTO | null;
    },
    async getDefault(userId?: string): Promise<PersonaDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "personas_get_default", requestId, userId });
      return result as PersonaDTO | null;
    },
    async getActive(userId?: string): Promise<PersonaDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "personas_get_active", requestId, userId });
      return result as PersonaDTO | null;
    },
    async create(input: PersonaCreateDTO, userId?: string): Promise<PersonaDTO> {
      assertMutationAllowed("spindle.personas.create()");
      const requestId = uuidv4();
      const result = await request({ type: "personas_create", requestId, input, userId });
      return result as PersonaDTO;
    },
    async update(personaId: string, input: PersonaUpdateDTO, userId?: string): Promise<PersonaDTO> {
      assertMutationAllowed("spindle.personas.update()");
      const requestId = uuidv4();
      const result = await request({ type: "personas_update", requestId, personaId, input, userId });
      return result as PersonaDTO;
    },
    async delete(personaId: string, userId?: string): Promise<boolean> {
      assertMutationAllowed("spindle.personas.delete()");
      const requestId = uuidv4();
      const result = await request({ type: "personas_delete", requestId, personaId, userId });
      return result as boolean;
    },
    async switchActive(personaId: string | null, userId?: string): Promise<void> {
      assertMutationAllowed("spindle.personas.switchActive()");
      const requestId = uuidv4();
      await request({ type: "personas_switch", requestId, personaId, userId });
    },
    async getWorldBook(personaId: string, userId?: string): Promise<WorldBookDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "personas_get_world_book", requestId, personaId, userId });
      return result as WorldBookDTO | null;
    },
  },

  global_addons: {
    async list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: GlobalAddonDTO[]; total: number }> {
      const requestId = uuidv4();
      const result = await request({ type: "global_addons_list", requestId, limit: options?.limit, offset: options?.offset, userId: options?.userId });
      return result as { data: GlobalAddonDTO[]; total: number };
    },
    async get(addonId: string, userId?: string): Promise<GlobalAddonDTO | null> {
      const requestId = uuidv4();
      const result = await request({ type: "global_addons_get", requestId, addonId, userId });
      return result as GlobalAddonDTO | null;
    },
    async update(addonId: string, input: GlobalAddonUpdateDTO, userId?: string): Promise<GlobalAddonDTO> {
      assertMutationAllowed("spindle.global_addons.update()");
      const requestId = uuidv4();
      const result = await request({ type: "global_addons_update", requestId, addonId, input, userId });
      return result as GlobalAddonDTO;
    },
  },

  council: {
    async getSettings(options?: { userId?: string }): Promise<CouncilSettings> {
      const requestId = uuidv4();
      const result = await request({ type: "council_get_settings", requestId, userId: options?.userId });
      return result as CouncilSettings;
    },
    async getMembers(options?: { userId?: string }): Promise<CouncilMemberContext[]> {
      const requestId = uuidv4();
      const result = await request({ type: "council_get_members", requestId, userId: options?.userId });
      return result as CouncilMemberContext[];
    },
    async getAvailableLumiaItems(options?: { userId?: string }): Promise<LumiaItemDTO[]> {
      const requestId = uuidv4();
      const result = await request({ type: "council_get_available_lumia_items", requestId, userId: options?.userId });
      return result as LumiaItemDTO[];
    },
  },

  dlc: {
    async getCatalog(options?: { userId?: string }): Promise<LumiaDlcCatalog> {
      const requestId = uuidv4();
      const result = await request({ type: "dlc_get_catalog", requestId, userId: options?.userId });
      return result as LumiaDlcCatalog;
    },
  },

  mcp: {
    servers: {
      async list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{ data: SpindleMcpServerDTO[]; total: number }> {
        const requestId = uuidv4();
        const result = await request({
          type: "mcp_servers_list",
          requestId,
          limit: options?.limit,
          offset: options?.offset,
          userId: options?.userId,
        });
        return result as { data: SpindleMcpServerDTO[]; total: number };
      },
      async get(serverId: string, userId?: string): Promise<SpindleMcpServerDTO | null> {
        const requestId = uuidv4();
        return await request({ type: "mcp_servers_get", requestId, serverId, userId }) as SpindleMcpServerDTO | null;
      },
      async create(input: SpindleMcpServerCreateDTO, userId?: string): Promise<SpindleMcpServerDTO> {
        assertMutationAllowed("spindle.mcp.servers.create()");
        const requestId = uuidv4();
        return await request({ type: "mcp_servers_create", requestId, input, userId }) as SpindleMcpServerDTO;
      },
      async connect(serverId: string, userId?: string): Promise<McpServerStatus> {
        assertMutationAllowed("spindle.mcp.servers.connect()");
        const requestId = uuidv4();
        return await request({ type: "mcp_servers_connect", requestId, serverId, userId }) as McpServerStatus;
      },
      async status(serverId: string, userId?: string): Promise<McpServerStatus> {
        const requestId = uuidv4();
        return await request({ type: "mcp_servers_status", requestId, serverId, userId }) as McpServerStatus;
      },
    },
    tools: {
      async list(serverId: string, userId?: string): Promise<McpDiscoveredTool[]> {
        const requestId = uuidv4();
        return await request({ type: "mcp_tools_list", requestId, serverId, userId }) as McpDiscoveredTool[];
      },
      async call(
        serverId: string,
        toolName: string,
        args: Record<string, unknown> = {},
        options?: SpindleMcpToolCallOptionsDTO,
      ): Promise<string> {
        assertMutationAllowed("spindle.mcp.tools.call()");
        const requestId = uuidv4();
        return await request({
          type: "mcp_tools_call",
          requestId,
          serverId,
          toolName,
          args,
          timeoutMs: options?.timeoutMs,
          userId: options?.userId,
        }) as string;
      },
    },
  },

  permissions: {
    async getGranted(): Promise<string[]> {
      const scope = sharedRpcPermissionScope.getStore();
      if (scope) return [...scope.effectivePermissions];

      const requestId = uuidv4();
      const result = await request({ type: "permissions_get_granted", requestId });
      // Sync local cache with authoritative host response
      const perms = result as string[];
      grantedPermissions.clear();
      for (const p of perms) grantedPermissions.add(p);
      return perms;
    },
    has(permission: string): boolean {
      const scope = sharedRpcPermissionScope.getStore();
      if (scope) return scope.effectivePermissions.includes(permission);
      return grantedPermissions.has(permission);
    },
    onDenied(handler: (detail: PermissionDeniedDetail) => void): () => void {
      permissionDeniedHandlers.add(handler);
      return () => {
        permissionDeniedHandlers.delete(handler);
      };
    },
    onChanged(handler: (detail: PermissionChangedDetail) => void): () => void {
      permissionChangedHandlers.add(handler);
      return () => {
        permissionChangedHandlers.delete(handler);
      };
    },
  },

  rpcPool: {
    sync(endpoint: string, value: unknown, policy?: SharedRpcEndpointPolicy): string {
      requireSharedRpcAccountScope();
      assertMutationAllowed("spindle.rpcPool.sync()");
      const normalized = normalizeOwnedRpcPoolEndpoint(endpoint);
      post({ type: "rpc_pool_sync", endpoint: normalized, value, policy });
      return normalized;
    },
    handle(
      endpoint: string,
      handler: SharedRpcHandler,
      policy?: SharedRpcEndpointPolicy,
    ): string {
      const scopeId = requireSharedRpcAccountScope();
      assertMutationAllowed("spindle.rpcPool.handle()");
      const normalized = normalizeOwnedRpcPoolEndpoint(endpoint);
      let handlers = sharedRpcHandlers.get(scopeId);
      if (!handlers) {
        handlers = new Map();
        sharedRpcHandlers.set(scopeId, handlers);
      }
      handlers.set(normalized, handler);
      post({ type: "rpc_pool_register_handler", endpoint: normalized, policy });
      return normalized;
    },
    async read<T = unknown>(endpoint: string): Promise<T> {
      requireSharedRpcAccountScope();
      const normalized = assertValidSharedRpcEndpoint(endpoint);
      const account = sharedRpcAccountScope.getStore();
      if (account) account.read = true;
      const requestId = uuidv4();
      const result = await request({ type: "rpc_pool_read", requestId, endpoint: normalized });
      return result as T;
    },
    unregister(endpoint: string): void {
      const scopeId = requireSharedRpcAccountScope();
      assertMutationAllowed("spindle.rpcPool.unregister()");
      const normalized = normalizeOwnedRpcPoolEndpoint(endpoint);
      sharedRpcHandlers.get(scopeId)?.delete(normalized);
      post({ type: "rpc_pool_unregister", endpoint: normalized });
    },
  },

  liveActivities: {
    async getStatus(userId) {
      return await request({ type: "live_activity", requestId: uuidv4(), operation: "status", userId }) as import("./live-activities-contract").LiveActivityStatus;
    },
    async start(input, userId) {
      assertMutationAllowed("spindle.liveActivities.start()");
      return await request({ type: "live_activity", requestId: uuidv4(), operation: "start", input, userId }) as import("./live-activities-contract").LiveActivityResult;
    },
    async update(id, input, userId) {
      assertMutationAllowed("spindle.liveActivities.update()");
      return await request({ type: "live_activity", requestId: uuidv4(), operation: "update", id, input, userId }) as import("./live-activities-contract").LiveActivityResult;
    },
    async end(id, userId) {
      assertMutationAllowed("spindle.liveActivities.end()");
      return await request({ type: "live_activity", requestId: uuidv4(), operation: "end", id, userId }) as import("./live-activities-contract").LiveActivityResult;
    },
  },

  push: {
    async send(
      input: { title: string; body: string; tag?: string; url?: string; icon?: string; rawTitle?: boolean; image?: string },
      userId?: string,
    ): Promise<{ sent: number }> {
      assertMutationAllowed("spindle.push.send()");
      const requestId = uuidv4();
      const result = await request({
        type: "push_send",
        requestId,
        title: input.title,
        body: input.body,
        tag: input.tag,
        url: input.url,
        icon: input.icon,
        rawTitle: input.rawTitle,
        image: input.image,
        userId,
      } as any);
      return result as { sent: number };
    },
    async getStatus(userId?: string): Promise<{
      available: boolean;
      subscriptionCount: number;
    }> {
      const requestId = uuidv4();
      const result = await request({
        type: "push_get_status",
        requestId,
        userId,
      } as any);
      return result as { available: boolean; subscriptionCount: number };
    },
  },

  webSearch: {
    async query(input: {
      query: string;
      count?: number;
      scrape?: boolean;
      userId?: string;
    }): Promise<import("lumiverse-spindle-types").WebSearchResponseDTO> {
      const requestId = uuidv4();
      const result = await request({
        type: "web_search_query",
        requestId,
        query: input.query,
        count: input.count,
        scrape: input.scrape,
        userId: input.userId,
      } as any);
      return result as import("lumiverse-spindle-types").WebSearchResponseDTO;
    },
    async getSettings(userId?: string): Promise<import("lumiverse-spindle-types").WebSearchSettingsDTO> {
      const requestId = uuidv4();
      const result = await request({
        type: "web_search_get_settings",
        requestId,
        userId,
      } as any);
      return result as import("lumiverse-spindle-types").WebSearchSettingsDTO;
    },
  },

  textEditor: {
    async open(options?: {
      title?: string;
      value?: string;
      placeholder?: string;
      userId?: string;
    }): Promise<{ text: string; cancelled: boolean }> {
      const requestId = uuidv4();
      const result = await request({
        type: "text_editor_open",
        requestId,
        title: options?.title,
        value: options?.value,
        placeholder: options?.placeholder,
        userId: options?.userId,
      } as any);
      return result as { text: string; cancelled: boolean };
    },
    async close(_editorRequestId: string, _userId?: string): Promise<void> {
      // The current host transport only exposes user-settled editor results;
      // unknown close identities are intentionally accepted as no-ops.
    },
  },

  macros: {
    async resolve(
      template: string,
      options?: { chatId?: string; characterId?: string; userId?: string; commit?: boolean },
    ): Promise<{ text: string; diagnostics: Array<{ message: string; offset: number; length: number }> }> {
      const requestId = uuidv4();
      const scope = macroInvocationScope.getStore();
      const commit = scope?.readOnlyContext
        ? false
        : options?.commit ?? scope?.commit ?? true;
      const result = await request({
        type: "macros_resolve",
        requestId,
        template,
        chatId: options?.chatId,
        characterId: options?.characterId,
        userId: options?.userId,
        commit,
      } as any);
      return result as { text: string; diagnostics: Array<{ message: string; offset: number; length: number }> };
    },
  },

  users: {
    async isVisible(userId?: string): Promise<boolean> {
      const requestId = uuidv4();
      const result = await request({
        type: "user_is_visible",
        requestId,
        userId,
      } as any);
      return result as boolean;
    },
    async getRole(userId?: string): Promise<SpindleUserRole> {
      const requestId = uuidv4();
      const result = await request({
        type: "user_get_role",
        requestId,
        userId,
      } as any);
      return result as SpindleUserRole;
    },
  },

  oauth: {
    onCallback(
      handler: (params: Record<string, string>) => Promise<{ html?: string } | void>
    ): () => void {
      oauthCallbackHandler = handler;
      return () => {
        oauthCallbackHandler = null;
      };
    },
    getCallbackUrl(): string {
      return `/api/spindle-oauth/${manifest.identifier}/callback`;
    },
    async createState(): Promise<string> {
      const requestId = uuidv4();
      return request({
        type: "create_oauth_state",
        requestId,
      }) as Promise<string>;
    },
  },

  async cors(url, options) {
    const requestId = uuidv4();
    return request({
      type: "cors_request",
      requestId,
      url,
      options: options || {},
    });
  },

  contracts: Object.freeze({
    preAssemblyGenerationContext: 1,
    worldInfoActivationCapture: 1,
    worldInfoRuntimePlacement: 1,
    worldInfoOutputOrdering: 1,
    worldInfoAdditionalEntries: 1,
    worldInfoScanOptions: 1,
    runtimeMessageMutations: 1,
  }),

  registerContextHandler(
    handler: (context: unknown, signal?: AbortSignal) => Promise<unknown>,
    priority?: number,
    opts?: { timeoutMs?: number; required?: boolean },
  ): void {
    assertMutationAllowed("spindle.registerContextHandler()");
    contextHandlerFn = handler;
    post({ type: "register_context_handler", priority, timeoutMs: opts?.timeoutMs, required: opts?.required });
  },

  registerMessageContentProcessor(handler, priority?): void {
    assertMutationAllowed("spindle.registerMessageContentProcessor()");
    messageContentProcessorFn = handler as (ctx: unknown) => Promise<unknown>;
    post({ type: "register_message_content_processor", priority });
  },

  registerMacroInterceptor(handler, priority?, opts?: { handlesOwnedSources?: boolean }): void {
    assertMutationAllowed("spindle.registerMacroInterceptor()");
    macroInterceptorFn = handler;
    post({ type: "register_macro_interceptor", priority, handlesOwnedSources: opts?.handlesOwnedSources });
  },

  registerWorldInfoInterceptor(handler, priority?): void {
    assertMutationAllowed("spindle.registerWorldInfoInterceptor()");
    worldInfoInterceptorFn = handler;
    post({ type: "register_world_info_interceptor", priority });
  },

  sendToFrontend(payload: unknown, userId?: string, options?: { frontendSessionId?: string }): void {
    post({ type: "frontend_message", payload, userId, frontendSessionId: options?.frontendSessionId });
  },

  onFrontendMessage(handler: (payload: unknown, userId: string, frontendSessionId?: string) => void): () => void {
    frontendMessageHandlers.add(handler);
    return () => {
      frontendMessageHandlers.delete(handler);
    };
  },

  frontendProcesses: {
    async spawn(options: {
      kind: string;
      key?: string;
      payload?: unknown;
      metadata?: Record<string, unknown>;
      userId?: string;
      startupTimeoutMs?: number;
      heartbeatTimeoutMs?: number;
      replaceExisting?: boolean;
    }) {
      const requestId = uuidv4();
      const result = await request({
        type: "frontend_process_spawn",
        requestId,
        options,
      });
      return createFrontendProcessHandle(result as FrontendProcessInfo);
    },
    async list(filter?: { userId?: string; kind?: string; key?: string; state?: FrontendProcessState }) {
      const requestId = uuidv4();
      const result = await request({
        type: "frontend_process_list",
        requestId,
        filter,
      });
      return result as FrontendProcessInfo[];
    },
    async get(processId: string) {
      const requestId = uuidv4();
      const result = await request({ type: "frontend_process_get", requestId, processId });
      return result as FrontendProcessInfo | null;
    },
    send(processId: string, payload: unknown, userId?: string) {
      post({ type: "frontend_process_send", processId, payload, userId });
    },
    async stop(processId: string, options?: { userId?: string; reason?: string }) {
      const requestId = uuidv4();
      await request({
        type: "frontend_process_stop",
        requestId,
        processId,
        options,
      });
    },
    onLifecycle(handler: (event: FrontendProcessLifecycleEvent) => void) {
      frontendProcessLifecycleHandlers.add(handler);
      return () => {
        frontendProcessLifecycleHandlers.delete(handler);
      };
    },
    onMessage(handler: (event: { processId: string; payload: unknown; userId: string }) => void) {
      frontendProcessMessageHandlers.add(handler);
      return () => {
        frontendProcessMessageHandlers.delete(handler);
      };
    },
  },

  nativeRunners: {
    async start(options) {
      assertMutationAllowed("spindle.nativeRunners.start()");
      const { runnerId, userId } = options;
      const sessionId = await request({ type: "native_runner_start", requestId: uuidv4(), options: { runnerId, userId } }) as string;
      return Object.freeze({
        sessionId,
        async call(payload: NativeRunnerValue) {
          assertMutationAllowed("spindle.nativeRunners.call()");
          return await request({ type: "native_runner_call", requestId: uuidv4(), sessionId, userId, payload }) as NativeRunnerValue;
        },
        async stop() {
          assertMutationAllowed("spindle.nativeRunners.stop()");
          await request({ type: "native_runner_stop", requestId: uuidv4(), sessionId, userId });
        },
      });
    },
  },
  backendProcesses: {
    async spawn(options: {
      entry: string;
      kind?: string;
      key?: string;
      payload?: unknown;
      metadata?: Record<string, unknown>;
      userId?: string;
      startupTimeoutMs?: number;
      heartbeatTimeoutMs?: number;
      replaceExisting?: boolean;
    }) {
      const requestId = uuidv4();
      const result = await request({
        type: "backend_process_spawn",
        requestId,
        options,
      });
      return createBackendProcessHandle(result as BackendProcessInfo);
    },
    async list(filter?: { userId?: string; kind?: string; key?: string; state?: BackendProcessState }) {
      const requestId = uuidv4();
      const result = await request({
        type: "backend_process_list",
        requestId,
        filter,
      });
      return result as BackendProcessInfo[];
    },
    async get(processId: string) {
      const requestId = uuidv4();
      const result = await request({ type: "backend_process_get", requestId, processId });
      return result as BackendProcessInfo | null;
    },
    send(processId: string, payload: unknown, userId?: string) {
      post({ type: "backend_process_send", processId, payload, userId });
    },
    async stop(processId: string, options?: { userId?: string; reason?: string }) {
      const requestId = uuidv4();
      await request({
        type: "backend_process_stop",
        requestId,
        processId,
        options,
      });
    },
    onLifecycle(handler: (event: BackendProcessLifecycleEvent) => void) {
      backendProcessLifecycleHandlers.add(handler);
      return () => {
        backendProcessLifecycleHandlers.delete(handler);
      };
    },
    onMessage(handler: (event: { processId: string; payload: unknown; userId: string }) => void) {
      backendProcessMessageHandlers.add(handler);
      return () => {
        backendProcessMessageHandlers.delete(handler);
      };
    },
  },

  log: {
    info(msg: string) {
      post({ type: "log", level: "info", message: msg });
    },
    warn(msg: string) {
      post({ type: "log", level: "warn", message: msg });
    },
    error(msg: string) {
      post({ type: "log", level: "error", message: msg });
    },
  },

  promptRegex: {
    setOwnedChats(chatIds: string[]) {
      post({ type: "prompt_regex_set_owned", chatIds: chatIds.map(String) });
    },
  },

  ui: {
    async getDrawerTabs(options?: { userId?: string }): Promise<Array<{
      id: string;
      shortName: string;
      tabName: string;
      tabDescription: string;
      keywords: string[];
      source: "builtin" | "extension";
      extensionId?: string;
    }>> {
      const requestId = uuidv4();
      const result = await request({ type: "ui_get_drawer_tabs", requestId, userId: options?.userId });
      return result as Array<{
        id: string;
        shortName: string;
        tabName: string;
        tabDescription: string;
        keywords: string[];
        source: "builtin" | "extension";
        extensionId?: string;
      }>;
    },
    async getSettingsTabs(options?: { userId?: string }): Promise<Array<{
      id: string;
      shortName: string;
      tabName: string;
      tabDescription: string;
      keywords: string[];
      role?: "admin" | "owner";
    }>> {
      const requestId = uuidv4();
      const result = await request({ type: "ui_get_settings_tabs", requestId, userId: options?.userId });
      return result as Array<{
        id: string;
        shortName: string;
        tabName: string;
        tabDescription: string;
        keywords: string[];
        role?: "admin" | "owner";
      }>;
    },
    async openDrawerTab(tabId: string, options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "open_drawer_tab", tabId, userId: options?.userId });
    },
    async closeDrawer(options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "close_drawer", userId: options?.userId });
    },
    async openSettings(viewId?: string, options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "open_settings", viewId, userId: options?.userId });
    },
    async closeSettings(options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "close_settings", userId: options?.userId });
    },
    async openCommandPalette(options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "open_command_palette", userId: options?.userId });
    },
    async closeCommandPalette(options?: { userId?: string }): Promise<void> {
      const requestId = uuidv4();
      await request({ type: "ui_navigate", requestId, action: "close_command_palette", userId: options?.userId });
    },
  },

  toast: {
    success(message: string, options?: { title?: string; duration?: number; userId?: string }) {
      post({ type: "toast_show", toastType: "success", message, title: options?.title, duration: options?.duration, userId: options?.userId });
    },
    warning(message: string, options?: { title?: string; duration?: number; userId?: string }) {
      post({ type: "toast_show", toastType: "warning", message, title: options?.title, duration: options?.duration, userId: options?.userId });
    },
    error(message: string, options?: { title?: string; duration?: number; userId?: string }) {
      post({ type: "toast_show", toastType: "error", message, title: options?.title, duration: options?.duration, userId: options?.userId });
    },
    info(message: string, options?: { title?: string; duration?: number; userId?: string }) {
      post({ type: "toast_show", toastType: "info", message, title: options?.title, duration: options?.duration, userId: options?.userId });
    },
  },

  modal: {
    async open(options: {
      title: string;
      items: any[];
      width?: number;
      maxHeight?: number;
      persistent?: boolean;
      modalRequestId?: string;
      userId?: string;
    }): Promise<{ openRequestId: string; dismissedBy: "user" | "extension" | "cleanup" }> {
      const requestId = uuidv4();
      const modalRequestId = options.modalRequestId ?? requestId;
      const result = await request({
        type: "modal_open",
        requestId,
        modalRequestId,
        title: options.title,
        items: options.items,
        width: options.width,
        maxHeight: options.maxHeight,
        persistent: options.persistent,
        userId: options.userId,
      } as any);
      return { openRequestId: modalRequestId, ...(result as { dismissedBy: "user" | "extension" | "cleanup" }) };
    },
    async close(openRequestId: string, userId?: string): Promise<void> {
      const requestId = uuidv4();
      await request({
        type: "modal_close",
        requestId,
        openRequestId,
        userId,
      } as any);
    },
    async confirm(options: {
      title: string;
      message: string;
      variant?: "info" | "warning" | "danger" | "success";
      confirmLabel?: string;
      cancelLabel?: string;
      userId?: string;
    }): Promise<{ confirmed: boolean }> {
      const requestId = uuidv4();
      const result = await request({
        type: "confirm_open",
        requestId,
        title: options.title,
        message: options.message,
        variant: options.variant,
        confirmLabel: options.confirmLabel,
        cancelLabel: options.cancelLabel,
        userId: options.userId,
      } as any);
      return result as { confirmed: boolean };
    },
  },

  prompt: {
    async input(options: {
      title: string;
      message?: string;
      placeholder?: string;
      defaultValue?: string;
      submitLabel?: string;
      cancelLabel?: string;
      multiline?: boolean;
      userId?: string;
    }): Promise<{ value: string | null; cancelled: boolean }> {
      const requestId = uuidv4();
      const result = await request({
        type: "input_prompt_open",
        requestId,
        title: options.title,
        message: options.message,
        placeholder: options.placeholder,
        defaultValue: options.defaultValue,
        submitLabel: options.submitLabel,
        cancelLabel: options.cancelLabel,
        multiline: options.multiline,
        userId: options.userId,
      } as any);
      return result as { value: string | null; cancelled: boolean };
    },
  },

  commands: {
    register(commands: any[]) {
      assertMutationAllowed("spindle.commands.register()");
      post({ type: "commands_register", commands } as any);
    },
    unregister(commandIds?: string[]) {
      assertMutationAllowed("spindle.commands.unregister()");
      post({ type: "commands_unregister", commandIds: commandIds ?? [] } as any);
    },
    onInvoked(handler: (commandId: string, context: any, origin?: { userId: string; frontendSessionId?: string }) => void | Promise<void>) {
      commandInvokedHandlers.add(handler);
      return () => {
        commandInvokedHandlers.delete(handler);
      };
    },
  },

  version: {
    async getBackend(): Promise<string> {
      const requestId = uuidv4();
      const result = await request({ type: "version_get_backend", requestId });
      return result as string;
    },
    async getFrontend(): Promise<string> {
      const requestId = uuidv4();
      const result = await request({ type: "version_get_frontend", requestId });
      return result as string;
    },
    async getCommit(): Promise<string | null> {
      const requestId = uuidv4();
      const result = await request({ type: "version_get_commit", requestId });
      return result as string | null;
    },
    async getBranch(): Promise<string | null> {
      const requestId = uuidv4();
      const result = await request({ type: "version_get_branch", requestId });
      return result as string | null;
    },
    async getInfo(): Promise<RuntimeLumiverseVersionInfo> {
      const requestId = uuidv4();
      const result = await request({ type: "version_get_info", requestId });
      return result as RuntimeLumiverseVersionInfo;
    },
  },

  get manifest() {
    return manifest;
  },
};

// ─── Message handler (host → worker) ─────────────────────────────────────

async function handleHostMessage(msg: RuntimeHostToWorker & SharedRpcAccountEnvelope): Promise<void> {

  switch (msg.type) {
    case 'connection_organization_snapshot': organizationRuntime.receive(msg); break;
    case "init": {
      defaultSharedRpcAccountScopeId = msg.rpcAccountScopeId;
      manifest = msg.manifest;
      storagePath = msg.storagePath;
      hostDescriptor = msg.host;

      // Expose the API globally
      (globalThis as any).spindle = spindleApi;

      // Seed the permission cache so has() works immediately
      try {
        const perms = await spindleApi.permissions.getGranted();
        grantedPermissions.clear();
        for (const p of perms) grantedPermissions.add(p);
      } catch {
        // Non-fatal — cache starts empty, host still enforces
      }

      // Initialize runtime sandbox before loading untrusted extension code.
      // This patches native fetch, eval, the Function constructor, and sensitive Bun/process
      // APIs (real property overrides that take effect). It CANNOT block the
      // native `import()` operator or `node:` builtins — those resolve through
      // Bun internals that neither a global override nor a loader plugin can
      // intercept. Dangerous module access is therefore enforced upstream by
      // the static scan (detectDangerousBackendCapabilities, run before this
      // entry is loaded) and, when enabled, by the OS-level sandbox (sandbox
      // mode). The sandbox here is a cooperative speed bump, not the boundary.
      initializeSandbox();

      // Dynamically import the extension's backend entry
      try {
        const entryPath = manifest.entry_backend || "dist/backend.js";
        await import(entryPath);
      } catch (err: any) {
        post({
          type: "log",
          level: "error",
          message: `Failed to load extension: ${err.message}`,
        });
      }
      // Signal that the extension has finished loading and all
      // synchronous registrations (macros, interceptors, etc.) are queued
      post({ type: "log", level: "info", message: "__worker_ready__" });
      break;
    }

    case "event": {
      if (msg.event === "__macro_invoke__") {
        const payload = (msg.payload ?? {}) as {
          requestId?: string;
          name?: string;
          context?: { commit?: boolean; env?: Record<string, unknown> & {
            variables?: Partial<Record<"local" | "global" | "chat", Record<string, string>>>;
          } } & Record<string, unknown>;
        };
        const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
        const name = typeof payload.name === "string" ? payload.name.toLowerCase() : "";
        const handler = extensionMacroHandlers.get(name);

        if (!requestId) break;
        if (!handler) {
          post({
            type: "macro_result",
            requestId,
            result: "",
          });
          break;
        }

        try {
          const context = payload.context ?? {};
          const env = context.env;
          const variables = env?.variables;
          const value = await macroInvocationScope.run(
            { commit: context.commit !== false },
            () => handler(env ? {
              ...context,
              env: {
                ...env,
                variables: {
                  local: new Map(Object.entries(variables?.local ?? {})),
                  global: new Map(Object.entries(variables?.global ?? {})),
                  chat: new Map(Object.entries(variables?.chat ?? {})),
                },
              },
            } : context),
          );
          post({
            type: "macro_result",
            requestId,
            result: value == null ? "" : String(value),
          });
        } catch (err: any) {
          post({
            type: "macro_result",
            requestId,
            error: err?.message || "Macro execution failed",
          });
        }
        break;
      }

      const handlers = eventHandlers.get(msg.event);
      if (handlers) {
        for (const handler of handlers) {
          try {
            handler(msg.payload, msg.userId);
          } catch (err: any) {
            post({
              type: "log",
              level: "error",
              message: `Event handler error for ${msg.event}: ${err.message}`,
            });
          }
        }
      }
      break;
    }

    case "intercept_request": {
      if (interceptHandler && interceptRegistrationId === msg.registrationId) {
        const abortController = new AbortController();
        interceptorAbortControllers.set(msg.requestId, abortController);
        try {
          const result = await interceptHandler(msg.messages, {
            ...msg.context,
            signal: abortController.signal,
          });
          // Normalize: handler may return LlmMessageDTO[] or { messages, parameters? }
          const normalized: InterceptorResultDTO = Array.isArray(result)
            ? { messages: result }
            : result;
          post({
            type: "intercept_result",
            requestId: msg.requestId,
            registrationId: msg.registrationId,
            messages: normalized.messages,
            ...(normalized.parameters ? { parameters: normalized.parameters } : {}),
            ...(normalized.breakdown ? { breakdown: normalized.breakdown } : {}),
            ...(normalized.deferredGuidance ? { deferredGuidance: normalized.deferredGuidance } : {}),
            ...(normalized.finalResponse ? { finalResponse: normalized.finalResponse } : {}),
          });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Interceptor error: ${err instanceof Error ? err.message : String(err)}`,
          });
          // Return original messages on error
          post({
            type: "intercept_result",
            requestId: msg.requestId,
            registrationId: msg.registrationId,
            messages: msg.messages,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          interceptorAbortControllers.delete(msg.requestId);
        }
      }
      break;
    }

    case "intercept_abort": {
      if (interceptRegistrationId === msg.registrationId) {
        interceptorAbortControllers.get(msg.requestId)?.abort(msg.reason);
      }
      break;
    }

    case "tool_invocation": {
      const handlers = eventHandlers.get("TOOL_INVOCATION");
      if (!handlers || handlers.size === 0) {
        post({
          type: "tool_invocation_result",
          requestId: msg.requestId,
          error: "No TOOL_INVOCATION handler registered",
        });
        break;
      }

      try {
        const payload = {
          toolName: msg.toolName,
          args: msg.args,
          requestId: msg.requestId,
          ...(msg.councilMember ? { councilMember: msg.councilMember } : {}),
          ...(msg.contextMessages ? { contextMessages: msg.contextMessages } : {}),
        };
        let result: string | undefined;
        for (const handler of handlers) {
          const val = await Promise.resolve(handler(payload, msg.userId));
          if (val !== undefined && val !== null && result === undefined) {
            result = String(val);
          }
        }
        post({
          type: "tool_invocation_result",
          requestId: msg.requestId,
          result: result ?? "",
        });
      } catch (err: any) {
        post({
          type: "tool_invocation_result",
          requestId: msg.requestId,
          error: err?.message || "Tool invocation failed",
        });
      }
      break;
    }

    case 'context_handler_abort': {
      contextAbortControllers.get(msg.requestId)?.abort(new Error(msg.reason));
      break;
    }
    case "context_handler_request": {
      if (contextHandlerFn) {
        const controller = new AbortController();
        contextAbortControllers.set(msg.requestId, controller);
        try {
          const result = await contextHandlerFn(msg.context, controller.signal);
          post({
            type: "context_handler_result",
            requestId: msg.requestId,
            context: result,
          });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Context handler error: ${err instanceof Error ? err.message : String(err)}`,
          });
          post({
            type: "context_handler_result",
            requestId: msg.requestId,
            context: msg.context,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally { contextAbortControllers.delete(msg.requestId); }
      } else {
        post({
          type: "context_handler_result",
          requestId: msg.requestId,
          context: msg.context,
        });
      }
      break;
    }

    case "message_content_processor_request": {
      if (messageContentProcessorFn) {
        try {
          const result = await messageContentProcessorFn(msg.ctx);
          post({
            type: "message_content_processor_result",
            requestId: msg.requestId,
            result,
          });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Message content processor error: ${err.message}`,
          });
          post({
            type: "message_content_processor_result",
            requestId: msg.requestId,
            result: undefined,
          });
        }
      }
      break;
    }

    case "macro_interceptor_request": {
      const handler = macroInterceptorFn;
      if (handler) {
        try {
          const ctx = msg.ctx;
          const result = ctx.sourceOwner && ctx.assemblyId
            ? await macroInvocationScope.run({
                commit: ctx.commit, readOnlyContext: ctx.commit ? undefined : "owned-macro",
              }, () => handler(ctx))
            : await handler(ctx);
          post({
            type: "macro_interceptor_result",
            requestId: msg.requestId,
            result,
          });
        } catch (err) {
          const errMessage = err instanceof Error ? err.message : String(err);
          post({
            type: "log",
            level: "error",
            message: `Macro interceptor error: ${errMessage}`,
          });
          post({
            type: "macro_interceptor_result",
            requestId: msg.requestId,
            result: undefined,
            error: errMessage,
          });
        }
      } else {
        post({
          type: "macro_interceptor_result",
          requestId: msg.requestId,
          result: undefined,
        });
      }
      break;
    }

    case "world_info_interceptor_request": {
      const handler = worldInfoInterceptorFn;
      const ctx = msg.ctx;
      if (handler) {
        try {
          const readOnly = ctx.purpose === "query" || ctx.dryRun === true;
          const result = readOnly
            ? await macroInvocationScope.run({ commit: false, readOnlyContext: "world-info" }, () => handler(ctx))
            : await handler(ctx);
          post({
            type: "world_info_interceptor_result",
            requestId: msg.requestId,
            result,
          });
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          post({ type: "log", level: "error", message: `World-info interceptor error: ${error}` });
          post({
            type: "world_info_interceptor_result",
            requestId: msg.requestId,
            result: undefined,
            ...(ctx.ownsPreset ? { error } : {}),
          });
        }
      } else {
        post({
          type: "world_info_interceptor_result", requestId: msg.requestId, result: undefined,
          ...(ctx.ownsPreset ? { error: "World-info interceptor unavailable" } : {}),
        });
      }
      break;
    }

    case "generation_stream_chunk": {
      const stream = streamingGenerations.get(msg.requestId);
      if (stream) stream.push(msg.chunk);
      break;
    }

    case "generation_stream_error": {
      const stream = streamingGenerations.get(msg.requestId);
      if (stream) {
        if (msg.error.startsWith("AbortError:")) {
          stream.fail(makeAbortError(msg.error.slice("AbortError:".length).trim()));
        } else {
          stream.fail(new Error(msg.error));
        }
      }
      break;
    }

    case "image_gen_stream_chunk": {
      streamingImageGenerations.get(msg.requestId)?.push(msg.event);
      break;
    }

    case "image_gen_stream_error": {
      const stream = streamingImageGenerations.get(msg.requestId);
      if (stream) {
        stream.fail(
          msg.error.startsWith("AbortError:")
            ? makeAbortError(msg.error.slice("AbortError:".length).trim())
            : new Error(msg.error),
        );
      }
      break;
    }

    case "response": {
      const pending = pendingResponses.get(msg.requestId);
      if (pending) {
        pendingResponses.delete(msg.requestId);
        if (msg.error) {
          // Convert host-side abort errors back into a real DOMException so
          // extensions can do `err.name === "AbortError"` the usual way.
          const responseError = msg.error
          if (typeof responseError === "string" && responseError.startsWith("AbortError:")) {
            pending.reject(makeAbortError(responseError.slice("AbortError:".length).trim()))
          } else {
            pending.reject(deserializeWorkerResponseError(responseError))
          }
        } else {
          pending.resolve(msg.result);
        }
      }
      break;
    }

    case "permission_denied": {
      for (const handler of permissionDeniedHandlers) {
        try {
          handler({ permission: msg.permission, operation: msg.operation });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Permission denied handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "permission_changed": {
      // Update local cache
      if (msg.granted) {
        grantedPermissions.add(msg.permission);
      } else {
        grantedPermissions.delete(msg.permission);
      }
      // Sync full set from host (authoritative)
      grantedPermissions.clear();
      for (const p of msg.allGranted) grantedPermissions.add(p);

      const detail: PermissionChangedDetail = {
        extensionId: ("extensionId" in msg ? msg.extensionId : undefined) ?? manifest.identifier,
        permission: msg.permission,
        granted: msg.granted,
        allGranted: msg.allGranted,
      };
      for (const handler of permissionChangedHandlers) {
        try {
          handler(detail);
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Permission changed handler error: ${err.message}`,
          });
        }
      }
      // Also fire as an event for extensions using spindle.on()
      const eventSet = eventHandlers.get("PERMISSION_CHANGED");
      if (eventSet) {
        for (const handler of eventSet) {
          try {
            handler(detail);
          } catch (err: any) {
            post({
              type: "log",
              level: "error",
              message: `PERMISSION_CHANGED event handler error: ${err.message}`,
            });
          }
        }
      }
      break;
    }

    case "rpc_pool_request": {
      const scopeId = sharedRpcAccountScopeId();
      const handler = scopeId ? sharedRpcHandlers.get(scopeId)?.get(msg.endpoint) : undefined;
      if (!handler) {
        post({
          type: "rpc_pool_handler_result",
          requestId: msg.requestId,
          rpcPermissionScopeId: msg.rpcPermissionScopeId,
          error: `Shared RPC endpoint \"${msg.endpoint}\" is not registered for on-request reads`,
        });
        break;
      }

      const scope = { id: msg.rpcPermissionScopeId, effectivePermissions: msg.effectivePermissions };
      sharedRpcPermissionScope.run(scope, () => {
        Promise.resolve().then(() => handler({
          endpoint: msg.endpoint,
          requesterExtensionId: msg.requesterExtensionId,
          effectivePermissions: scope.effectivePermissions,
        })).then(
          (result) => {
            post({ type: "rpc_pool_handler_result", requestId: msg.requestId, result });
          },
          (err: any) => {
            post({
              type: "rpc_pool_handler_result",
              requestId: msg.requestId,
              error: err?.message || String(err),
            });
          }
        );
      });
      break;
    }

    case "frontend_message": {
      // Built-in CORS proxy bridge for sandboxed widgets
      if (
        typeof msg.payload === "object" &&
        msg.payload !== null &&
        (msg.payload as any).type === "__cors_proxy_request"
      ) {
        const frontendSessionId = msg.frontendSessionId;
        if (!frontendSessionId) break;
        const p = msg.payload as { requestId: string; url: string; options?: any }
        spindleApi.cors(p.url, { ...(p.options || {}), responseType: "arraybuffer" }).then(
          (result) => {
            spindleApi.sendToFrontend({
              type: "__cors_proxy_response",
              requestId: p.requestId,
              result,
            }, msg.userId, { frontendSessionId })
          },
          (err: any) => {
            spindleApi.sendToFrontend({
              type: "__cors_proxy_response",
              requestId: p.requestId,
              error: err?.message || "CORS proxy request failed",
            }, msg.userId, { frontendSessionId })
          }
        )
        break
      }

      for (const handler of frontendMessageHandlers) {
        try {
          handler(msg.payload, msg.userId, 'frontendSessionId' in msg ? msg.frontendSessionId : undefined)
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Frontend message handler error: ${err.message}`,
          })
        }
      }
      break
    }

    case "frontend_process_lifecycle": {
      for (const handler of frontendProcessLifecycleHandlers) {
        try {
          handler(msg.event);
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Frontend process lifecycle handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "frontend_process_message": {
      for (const handler of frontendProcessMessageHandlers) {
        try {
          handler({ processId: msg.processId, payload: msg.payload, userId: msg.userId });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Frontend process message handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "backend_process_lifecycle": {
      for (const handler of backendProcessLifecycleHandlers) {
        try {
          handler(msg.event);
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Backend process lifecycle handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "backend_process_message": {
      for (const handler of backendProcessMessageHandlers) {
        try {
          handler({ processId: msg.processId, payload: msg.payload, userId: msg.userId });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Backend process message handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "oauth_callback": {
      if (oauthCallbackHandler) {
        try {
          const result = await oauthCallbackHandler(msg.params);
          post({
            type: "oauth_callback_result",
            requestId: msg.requestId,
            html: result?.html,
          });
        } catch (err: any) {
          post({
            type: "oauth_callback_result",
            requestId: msg.requestId,
            error: err?.message || "OAuth callback handler failed",
          });
        }
      } else {
        post({
          type: "oauth_callback_result",
          requestId: msg.requestId,
          error: "No OAuth callback handler registered",
        });
      }
      break;
    }

    case "command_invoked": {
      for (const handler of commandInvokedHandlers) {
        try {
          Promise.resolve(handler(msg.commandId, msg.context, { userId: msg.userId, frontendSessionId: msg.frontendSessionId })).catch((err: any) => {
            post({ type: "log", level: "error", message: `Command handler error (${msg.commandId}): ${err?.message ?? err}` } as any);
          });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Command handler error (${msg.commandId}): ${err?.message ?? err}`,
          } as any);
        }
      }
      break;
    }

    case "provider_invoke": {
      const handlerKey = `${msg.key.kind}\0${msg.key.id}`;
      const handler = providerHandlers.get(handlerKey);
      const abortController = new AbortController();
      providerAbortControllers.set(msg.correlationId, abortController);
      if (!handler) {
        post({
          type: "provider_result",
          phase: "result",
          correlationId: msg.correlationId,
          round: msg.round,
          error: `No provider handler registered for ${msg.key.kind}/${msg.key.id}`,
        });
        providerAbortControllers.delete(msg.correlationId);
        break;
      }
      try {
        const result = await Promise.resolve(handler({
          correlationId: msg.correlationId,
          round: msg.round,
          key: msg.key,
          request: msg.request,
          signal: abortController.signal,
        }));
        if (abortController.signal.aborted) break;
        post({
          type: "provider_result",
          phase: "result",
          correlationId: msg.correlationId,
          round: msg.round,
          result,
        });
      } catch (err: any) {
        if (abortController.signal.aborted) break;
        post({
          type: "provider_result",
          phase: "result",
          correlationId: msg.correlationId,
          round: msg.round,
          error: err?.message || "Provider invocation failed",
        });
      } finally {
        providerAbortControllers.delete(msg.correlationId);
      }
      break;
    }

    case "provider_abort": {
      providerAbortControllers.get(msg.correlationId)?.abort(msg.reason);
      providerAbortControllers.delete(msg.correlationId);
      break;
    }

    case "provider_changed": {
      for (const handler of providerChangedHandlers) {
        try {
          handler({ action: msg.action, key: msg.key });
        } catch (err: any) {
          post({
            type: "log",
            level: "error",
            message: `Provider changed handler error: ${err.message}`,
          });
        }
      }
      break;
    }

    case "shutdown": {
      organizationRuntime.dispose();
      // Signal the host so it doesn't have to wait for the 5s fallback
      // timeout in WorkerHost.stop(). Posting via the existing log channel
      // matches the __worker_ready__ pattern and avoids touching the
      // shared WorkerToHost union type.
      try {
        post({ type: "log", level: "info", message: "__worker_shutdown_ack__" });
      } catch {
        // If posting fails, the host's 5s fallback terminates us anyway.
      }
      // Allow extension to clean up
      channel.exit(0);
      break;
    }
  }
}

const channel = createRuntimeChannel((message) => {
  const msg = message as RuntimeHostToWorker & SharedRpcAccountEnvelope;
  if (msg.rpcAccountScopeId === undefined) {
    void handleHostMessage(msg);
  } else {
    void sharedRpcAccountScope.run({ id: msg.rpcAccountScopeId, read: false }, () => handleHostMessage(msg));
  }
});
