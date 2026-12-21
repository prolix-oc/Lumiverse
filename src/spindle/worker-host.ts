import { ThemeAuthoringHost } from './theme-authoring-host';
import { handleThemeReferences } from './theme-references-host';
import { ConnectionOrganizationHost } from './connection-organization-host';
import type { OrganizationWorkerMessage, OrganizationHostMessage } from './connection-organization-contract';
import { CONNECTION_ORGANIZATION_CAPABILITIES } from '../shared/connection-organization';
import type {
  SpindleManifest,
  ChatAppendMessageDTO,
  ChatAppendMessageOptionsDTO,
  ChatGetMessagesOptionsDTO,
  WorkerToHost,
  ImageGenNativeControlWorkerMessage,
  HostToWorker,
  LlmMessageDTO,
  InterceptorBreakdownEntryDTO,
  ToolRegistration,
  ExtensionInfo,
  ConnectionProfileDTO,
  ConnectionReasoningBindingsDTO,
  InterceptorContextDTO,
  InterceptorMatchDTO,
  ReasoningSettingsDTO,
  ReasoningEffortDTO,
  ThinkingDisplayDTO,
  DatabankDocumentCreateDTO,
  SpindleCommandDTO,
  SpindleCommandContextDTO,
  CouncilMemberContext,
  ImageUploadDTO,
  BoundAssembleRequestDTO,
  QuietTrackedRequestDTO,
  ConnectionDispatchDescriptorDTO,
} from "lumiverse-spindle-types";
import { WorkerHostFilesApi } from "./worker-host-files-api";
import { PERMISSION_DENIED_PREFIX, SPINDLE_HOST_CAPABILITIES } from "lumiverse-spindle-types";
import { getMessageRole } from "../utils/message-role";
import { WorkerHostDesktopCaptureApi } from "./worker-host-desktop-capture-api";
import type { DryRunResultDTO, GetBreakdownWorkerMessage, StreamDoneChunkDTO } from "./generation-contract";
import type { DesktopCaptureWorkerMessage } from "./desktop-capture-contract";
import { safeFetch, SSRFError } from "../utils/safe-fetch";
import { isGenericBinaryContentType } from "./cors-media";
import { getGitMetadata } from "../utils/git-metadata";
import { uuidv4, uuidv7 } from "../utils/uuid";
import type { ImageReadBinaryMessage } from "./image-binary-contract";
import type { CharacterGalleryWorkerMessage, ConnectionModelDTO, ConnectionModelsWorkerMessage } from "./gallery-models-contract";
import type { ActivationPatternsMessage } from "./activation-patterns-contract";
import type { CortexCacheWorkerMessage } from "./cortex-cache-contract";
import { createOAuthState } from "./oauth-state";
import * as spindleUploads from "./uploads";
import { eventBus } from "../ws/bus";
import { sendToFrontendSession } from './frontend-session';
import { MessageGenerations, type BeginMessageGenerationInput } from "./message-generation";
import { EventType } from "../ws/events";
import { registry as macroRegistry } from "../macros";
import { interceptorPipeline, type InterceptorResult } from "./interceptor-pipeline";
import { contextHandlerChain } from "./context-handler";
import {
  messageContentProcessorChain,
  type MessageContentProcessorCtx,
  type MessageContentProcessorResult,
} from "./message-content-processor";
import {
  macroInterceptorChain,
  type MacroInterceptorCtx,
  type MacroInterceptorResult,
} from "./macro-interceptor";
import {
  worldInfoInterceptorChain,
  type WorldInfoInterceptorCtxDTO,
  type WorldInfoInterceptorResultDTO,
} from "./world-info-interceptor";
import { projectWorldInfoCaptureContext } from "./world-info-capture";
import { projectPresetMetadataContext } from "./preset-metadata-context";
import { toolRegistry } from "./tool-registry";
import {
  setPromptRegexOwnedChats,
  clearPromptRegexOwner,
} from "./prompt-regex-ownership";
import * as managerSvc from "./manager.service";
import * as generateSvc from "../services/generate.service";
import * as breakdownSvc from "../services/breakdown.service";
import * as connectionsSvc from "../services/connections.service";
import * as chatsSvc from "../services/chats.service";
import type { Chat } from "../types/chat";
import { makeAssistantCharacter } from "../types/character";
import { buildEnv } from "../macros/MacroEnv";
import type { MacroEnv } from "../macros/types";
import type * as presetsSvc from "../services/presets.service";
import { resolveInterceptorTimeout } from "../services/spindle-settings.service";
import { getSidecarSettings } from "../services/sidecar-settings.service";
import * as promptAssemblySvc from "../services/prompt-assembly.service";
import * as tokenizerSvc from "../services/tokenizer.service";
import type * as imagesSvc from "../services/images.service";
import type * as mediaSvc from "../services/media.service";
import { spawnAsync } from "./spawn-async";
import { assembleSpindleBlocks, type SpindleAssembleInput } from "./assembly";
import { WorkerHostStorageApi } from "./worker-host-storage-api";
import { WorkerHostStateApi } from "./worker-host-state-api";
import { WorkerHostContentApi } from "./worker-host-content-api";
import { WorkerHostMemoryApi } from "./worker-host-memory-api";
import { WorkerHostImageGenApi } from "./worker-host-image-gen-api";
import { WorkerHostDecisionsApi } from "./worker-host-decisions-api";
import { WorkerHostEmbeddingsApi } from "./worker-host-embeddings-api";
import { WorkerHostProcessApi } from "./worker-host-process-api";
import { WorkerHostNativeRunners } from "./worker-host-native-runners";
import { NATIVE_RUNNER_CAPABILITY, type NativeRunnerWorkerMessage } from "./native-runner-contract";
import { resolveNativeRunnerEntry } from "./native-runner-entry";
import { NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";
import { WorkerHostInteractionApi } from "./worker-host-interaction-api";
import { WorkerHostPresentationApi } from "./worker-host-presentation-api";
import { WorkerHostMcpApi } from "./worker-host-mcp-api";
import { createRuntimeTransport, resolveRuntimeMode, type RuntimeTransport } from "./runtime-transport";
import { getWorkerRuntimePath } from "./worker-runtime-bundle";
import {
  providerRegistry,
  PROVIDER_BROKER_KINDS,
  type ProviderHostToWorker,
  type ProviderWorkerToHost,
} from "./provider-registry";
import { getSecret } from "../services/secrets.service";
import { getApprovedBrokerOrigins } from "../services/broker-origins.service";
import {
  readSharedRpcEndpoint,
  registerSharedRpcRequestEndpoint,
  syncSharedRpcEndpoint,
  unregisterSharedRpcEndpoint,
  unregisterSharedRpcEndpointsByOwner,
  type SharedRpcEndpointPolicy,
  type SharedRpcParticipant,
} from "./shared-rpc-pool.service";
import { SHARED_RPC_ACCOUNT_REQUIRED, SHARED_RPC_POOL_CAPABILITY, type SharedRpcAccountEnvelope } from "./shared-rpc";
import { getTextContent, type LlmMessage } from "../llm/types";
import {
  clearFrontendRuntimeCapabilities,
  isFrontendRuntimeCapability,
  registerFrontendRuntimeCapability,
  unregisterFrontendRuntimeCapability,
} from "./frontend-runtime-capabilities";
import type { CreatePresetInput, PromptBlock, UpdatePresetInput } from "../types/preset";
import { getDb } from "../db/connection";
import { MAX_LIMIT } from "../types/pagination";
import {
  getMessages as getChatMessages,
  createMessage as createChatMessage,
  updateMessage as updateChatMessage,
  deleteMessage as deleteChatMessage,
  getMessage as getChatMessage,
} from "../services/chats.service";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "crypto";
import { join, resolve, sep } from "path";

type SharedRpcPermissionScope = { id: string; userId: string; permissions: ReadonlySet<string> };
const sharedRpcPermissionScope = new AsyncLocalStorage<SharedRpcPermissionScope | undefined>();

type ManagedSpindlePermission = Parameters<typeof managerSvc.hasPermission>[1];
type RuntimeSpindlePermission = ManagedSpindlePermission | "mcp_servers" | "mcp_servers.create" | "screen_capture" | "screen_recording" | typeof NATIVE_RUNNER_PERMISSION;
type TokenModelSource = "main" | "sidecar" | "explicit";

const EMPTY_MACRO_CHAT = { id: "", character_id: null, metadata: {}, created_at: 0 } as Chat;
const EMPTY_MACRO_ENV = buildEnv({
  character: makeAssistantCharacter(), persona: null, chat: EMPTY_MACRO_CHAT, messages: [], generationType: "normal",
});

/** Host-owned `extra.spindle_metadata` keys; an extension whose identifier matches one has no own entry. */
const HOST_OWNED_SPINDLE_METADATA_KEYS = new Set(["preset_contexts"]);

function parseChatGetMessagesOptions(raw: unknown): ChatGetMessagesOptionsDTO {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("options must be an object");
  const input = raw as Record<string, unknown>;
  const integer = (key: "limit" | "offset" | "tail", min: number, max: number): number | undefined => {
    const value = input[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`options.${key} must be an integer between ${min} and ${max}`);
    }
    return value;
  };
  const flag = (key: "light" | "includeExtra" | "ownMetadataOnly"): boolean | undefined => {
    const value = input[key];
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw new Error(`options.${key} must be a boolean`);
    return value;
  };
  const options: ChatGetMessagesOptionsDTO = {
    limit: integer("limit", 1, MAX_LIMIT),
    offset: integer("offset", 0, Number.MAX_SAFE_INTEGER),
    tail: integer("tail", 1, MAX_LIMIT),
    light: flag("light"),
    includeExtra: flag("includeExtra"),
    ownMetadataOnly: flag("ownMetadataOnly"),
  };
  if (options.tail !== undefined && (options.limit !== undefined || options.offset !== undefined)) {
    throw new Error("options.tail cannot be combined with options.limit or options.offset");
  }
  if (options.offset !== undefined && options.limit === undefined) {
    throw new Error("options.offset requires options.limit");
  }
  return options;
}

type TokenCountResult = {
  total_tokens: number;
  model: string;
  modelSource: TokenModelSource;
  tokenizer_id: string | null;
  tokenizer_name: string;
  approximate: boolean;
};

type TokenCountBatchResult = TokenCountResult & { index: number };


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

type FrontendProcessRecord = FrontendProcessInfo & {
  requestId: string;
  startupTimer: ReturnType<typeof setTimeout> | null;
  heartbeatTimer: ReturnType<typeof setTimeout> | null;
  startupTimeoutMs: number;
  heartbeatTimeoutMs: number;
  stopReason?: string;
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

type BackendProcessRecord = BackendProcessInfo & {
  requestId: string;
  runtime: RuntimeTransport;
  startupTimer: ReturnType<typeof setTimeout> | null;
  heartbeatTimer: ReturnType<typeof setTimeout> | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  startupTimeoutMs: number;
  heartbeatTimeoutMs: number;
  stopReason?: string;
};

type BackendProcessRuntimeInit = {
  processId: string;
  entry: string;
  entryPath: string;
  kind: string;
  key?: string;
  payload?: unknown;
  metadata?: Record<string, unknown>;
  userId?: string;
};

type HostToBackendProcessRuntime =
  | { type: "init"; process: BackendProcessRuntimeInit }
  | { type: "stop"; reason?: string }
  | { type: "message"; payload: unknown };

type BackendProcessRuntimeToHost =
  | { type: "ready" }
  | { type: "heartbeat" }
  | { type: "message"; payload: unknown }
  | { type: "complete" }
  | { type: "fail"; error: string }
  | { type: "stopped" };

type RuntimeWorkerToHost =
  | import("./uuid-contract").UUIDWorkerMessage
  | import("./live-activities-contract").LiveActivityWorkerMessage
  | { type: "message_generation_begin"; requestId: string; input: BeginMessageGenerationInput }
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
  | { type: 'register_interceptor'; registrationId: string; priority?: number; match?: InterceptorMatchDTO; required?: boolean }
  | { type: 'intercept_result'; requestId: string; registrationId: string; messages: LlmMessageDTO[]; error: string; parameters?: Record<string, unknown>; breakdown?: InterceptorBreakdownEntryDTO[] }
  | Exclude<WorkerToHost, { type: CortexCacheWorkerMessage["type"] }>
  | CortexCacheWorkerMessage
  | ImageGenNativeControlWorkerMessage
  | { type: "version_get_commit"; requestId: string }
  | { type: "version_get_branch"; requestId: string }
  | { type: "version_get_info"; requestId: string }
  | { type: "register_frontend_runtime_capability"; capability: string }
  | { type: "unregister_frontend_runtime_capability"; capability: string }
  | { type: "dlc_get_catalog"; requestId: string; userId?: string }
  | {
      type: "assemble_prompt";
      requestId: string;
      input: SpindleAssembleInput;
      userId?: string;
    }
  | { type: "register_context_handler"; priority?: number; timeoutMs?: number; required?: boolean }
  | { type: "rpc_pool_sync"; endpoint: string; value: unknown; policy?: SharedRpcEndpointPolicy }
  | { type: "rpc_pool_register_handler"; endpoint: string; policy?: SharedRpcEndpointPolicy }
  | { type: "rpc_pool_unregister"; endpoint: string }
  | { type: "rpc_pool_read"; requestId: string; endpoint: string }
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
  | { type: "user_get_role"; requestId: string; userId?: string }
  | {
      type: "user_storage_write_binary";
      requestId: string;
      path: string;
      data: Uint8Array;
      userId?: string;
    }
  | { type: "user_storage_move"; requestId: string; from: string; to: string; userId?: string }
  | { type: "user_storage_stat"; requestId: string; path: string; userId?: string }
  | { type: "presets_list"; requestId: string; limit?: number; offset?: number; userId?: string }
  | { type: "presets_get"; requestId: string; presetId: string; userId?: string }
  | { type: "presets_get_active"; requestId: string; chatId?: string; userId?: string }
  | { type: "presets_create"; requestId: string; input: CreatePresetInput; userId?: string }
  | { type: "presets_update"; requestId: string; presetId: string; input: UpdatePresetInput; userId?: string }
  | { type: "presets_delete"; requestId: string; presetId: string; userId?: string }
  | { type: "preset_blocks_list"; requestId: string; presetId: string; userId?: string }
  | { type: "preset_blocks_get"; requestId: string; presetId: string; blockId: string; userId?: string }
  | { type: "preset_blocks_create"; requestId: string; presetId: string; input: presetsSvc.CreatePromptBlockInput; index?: number; userId?: string }
  | { type: "preset_blocks_update"; requestId: string; presetId: string; blockId: string; input: presetsSvc.UpdatePromptBlockInput; userId?: string }
  | { type: "preset_blocks_delete"; requestId: string; presetId: string; blockId: string; userId?: string }
  | { type: "preset_categories_list"; requestId: string; presetId: string; userId?: string }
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
      ops: import("./worker-host-content-api").SpindleBatchOperation[];
      options?: { expected_revisions?: Record<string, number> };
      userId?: string;
    }
  | {
      type: "world_books_entry_set_extension";
      requestId: string;
      entity: import("./worker-host-content-api").SpindleEntityExtensionEntity;
      entityId: string;
      entryId?: string;
      namespace: string;
      value: import("./worker-host-content-api").SpindleBatchJsonValue | null;
      userId?: string;
    }
  | {
      type: "tokens_count_messages";
      requestId: string;
      messages: Array<Pick<LlmMessageDTO, "role" | "content">>;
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
  | { type: "databanks_create"; requestId: string; input: import("lumiverse-spindle-types").DatabankCreateDTO; userId?: string }
  | { type: "databanks_update"; requestId: string; databankId: string; input: import("lumiverse-spindle-types").DatabankUpdateDTO; userId?: string }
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
      input: import("lumiverse-spindle-types").DatabankDocumentUpdateDTO;
      userId?: string;
    }
  | { type: "databank_documents_delete"; requestId: string; documentId: string; userId?: string }
  | { type: "databank_documents_get_content"; requestId: string; documentId: string; userId?: string }
  | { type: "databank_documents_reprocess"; requestId: string; documentId: string; userId?: string }
  | {
      type: "images_list";
      requestId: string;
      limit?: number;
      offset?: number;
      specificity?: imagesSvc.ImageSpecificity;
      onlyOwned?: boolean;
      characterId?: string;
      chatId?: string;
      userId?: string;
    }
  | {
      type: "images_get";
      requestId: string;
      imageId: string;
      specificity?: imagesSvc.ImageSpecificity;
      onlyOwned?: boolean;
      characterId?: string;
      chatId?: string;
      userId?: string;
    }
  | { type: "uploads_get"; requestId: string; uploadId: string; userId?: string }
  | { type: "uploads_read_chunk"; requestId: string; uploadId: string; offset: number; userId?: string }
  | { type: "uploads_delete"; requestId: string; uploadId: string; userId?: string }
  | { type: "images_upload"; requestId: string; input: ImageUploadDTO; userId?: string }
  | {
      type: "images_upload_many";
      requestId: string;
      items: ImageUploadDTO[];
      userId?: string;
      concurrency?: number;
    }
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
  | { type: "media_audio_convert"; requestId: string; input: mediaSvc.MediaConvertAudioRequestDTO }
  | { type: "media_video_convert"; requestId: string; input: mediaSvc.MediaConvertVideoRequestDTO }
  | { type: "media_video_transcode"; requestId: string; input: mediaSvc.MediaTranscodeVideoRequestDTO }
  | { type: "media_video_remove_audio"; requestId: string; input: mediaSvc.MediaRemoveAudioFromVideoRequestDTO }
  | { type: "media_video_add_audio"; requestId: string; input: mediaSvc.MediaAddAudioToVideoRequestDTO }
  | { type: "media_video_from_image_audio"; requestId: string; input: mediaSvc.MediaCreateVideoFromImageAndAudioRequestDTO }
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
  | { type: "mcp_servers_create"; requestId: string; input: import("../types/mcp-server").SpindleMcpServerCreateDTO; userId?: string }
  | { type: "mcp_servers_connect"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_servers_status"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_tools_list"; requestId: string; serverId: string; userId?: string }
  | { type: "mcp_tools_call"; requestId: string; serverId: string; toolName: string; args: Record<string, unknown>; timeoutMs?: number; userId?: string }
  | ProviderWorkerToHost;

type RuntimeHostToWorker =
  | OrganizationHostMessage
  | { type: 'context_handler_abort'; requestId: string; reason: string }
  | { type: 'frontend_message'; payload: unknown; userId: string; frontendSessionId?: string }
  | Exclude<HostToWorker, { type: "macro_interceptor_request" | "world_info_interceptor_request" }>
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
      ctx: MessageContentProcessorCtx;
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
  | {
      type: "image_gen_stream_chunk";
      requestId: string;
      event:
        | import("lumiverse-spindle-types").ImageGenStreamTraceDTO
        | { type: "status"; step?: number; totalSteps?: number; nodeId?: string }
        | { type: "preview"; imageDataUrl: string; step?: number; totalSteps?: number; nodeId?: string }
        | { type: "done"; result: Record<string, unknown> };
    }
  | { type: "image_gen_stream_error"; requestId: string; error: string }
  | ProviderHostToWorker;

let cachedBackendVersion: string | null = null;
let cachedFrontendVersion: string | null = null;

async function readPackageVersion(relativePath: string): Promise<string> {
  const raw = await Bun.file(join(import.meta.dir, relativePath)).text();
  const pkg = JSON.parse(raw);
  const version = typeof pkg.version === "string" ? pkg.version : null;
  if (!version) throw new Error(`No version field in ${relativePath}`);
  return version;
}

async function getBackendVersion(): Promise<string> {
  if (cachedBackendVersion) return cachedBackendVersion;
  cachedBackendVersion = await readPackageVersion("../../package.json");
  return cachedBackendVersion;
}

async function getFrontendVersion(): Promise<string> {
  if (cachedFrontendVersion) return cachedFrontendVersion;
  cachedFrontendVersion = await readPackageVersion("../../frontend/package.json");
  return cachedFrontendVersion;
}

/** Version report handed to extensions through the free-tier `spindle.version` API. */
export interface LumiverseVersionInfo {
  /** Backend server semantic version (e.g. `"1.2.5"`). */
  backend: string;
  /** Frontend bundle semantic version (e.g. `"1.2.5"`). */
  frontend: string;
  /** Commit the running build was made from, or `null` when unavailable (e.g. Docker images, detached or non-git installs). */
  commit: string | null;
  /** Branch the running build was made from, or `null` when unavailable or detached. */
  branch: string | null;
}

const UNAVAILABLE_GIT_VALUES = new Set(["", "unknown", "HEAD", "bundled"]);

/** Map the host git metadata placeholders onto the extension-facing `null` ("not available"). */
export function normalizeGitReportValue(value: string): string | null {
  const trimmed = value.trim();
  return UNAVAILABLE_GIT_VALUES.has(trimmed) ? null : trimmed;
}

export function getLumiverseCommit(): string | null {
  return normalizeGitReportValue(getGitMetadata().commit);
}

export function getLumiverseBranch(): string | null {
  return normalizeGitReportValue(getGitMetadata().branch);
}

export async function getLumiverseVersionInfo(): Promise<LumiverseVersionInfo> {
  const [backend, frontend] = await Promise.all([getBackendVersion(), getFrontendVersion()]);
  return {
    backend,
    frontend,
    commit: getLumiverseCommit(),
    branch: getLumiverseBranch(),
  };
}

const CORS_PROXY_TIMEOUT_MS = 30_000;
const CORS_PROXY_MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB

async function readResponseBodyCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error(
        `CORS proxy response exceeded ${maxBytes} bytes`,
      );
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(concatChunks(chunks, total));
}

/**
 * Same as `readResponseBodyCapped` but returns raw bytes instead of decoding
 * as UTF-8. Used when the CORS proxy must serve binary assets (e.g. images).
 */
async function readResponseBodyBinaryCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error(
        `CORS proxy response exceeded ${maxBytes} bytes`,
      );
    }
    chunks.push(value);
  }
  return concatChunks(chunks, total);
}

/**
 * Validate that raw bytes begin with a known image format signature.
 * SVG is validated separately by inspecting the text preamble.
 */
function validateImageMagicBytes(data: Uint8Array, contentType: string): boolean {
  if (data.length < 2) return false;

  // SVG is text-based; validate by Content-Type and XML preamble
  if (contentType.includes("svg")) {
    const header = new TextDecoder("utf-8", { fatal: false }).decode(data.slice(0, 256));
    const trimmed = header.trimStart();
    return trimmed.startsWith("<svg") || trimmed.startsWith("<?xml");
  }

  if (data.length < 4) return false;

  // PNG: 89 50 4E 47
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return true;
  // JPEG: FF D8 FF
  if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return true;
  // GIF: 47 49 46 38
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return true;
  // BMP: 42 4D
  if (data[0] === 0x42 && data[1] === 0x4D) return true;
  // WebP: 52 49 46 46 ... 57 45 42 50
  if (data.length >= 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
    if (data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return true;
  }

  return false;
}

/** Validate common browser-playable audio containers before proxying to widgets. */
function validateAudioMagicBytes(data: Uint8Array, contentType: string): boolean {
  if (data.length < 4) return false;

  // MP3: ID3 tag or MPEG frame sync.
  if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) return true;
  if (data[0] === 0xFF && (data[1] & 0xE0) === 0xE0) return true;

  // WAV: RIFF....WAVE.
  if (data.length >= 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) {
    if (data[8] === 0x57 && data[9] === 0x41 && data[10] === 0x56 && data[11] === 0x45) return true;
  }

  // Ogg / Opus / Vorbis.
  if (data[0] === 0x4F && data[1] === 0x67 && data[2] === 0x67 && data[3] === 0x53) return true;

  // FLAC.
  if (data[0] === 0x66 && data[1] === 0x4C && data[2] === 0x61 && data[3] === 0x43) return true;

  // MP4/M4A: ISO BMFF ftyp box.
  if (data.length >= 12 && data[4] === 0x66 && data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70) return true;

  // WebM/Matroska: EBML header.
  if (data[0] === 0x1A && data[1] === 0x45 && data[2] === 0xDF && data[3] === 0xA3) return true;

  // MIDI.
  if (contentType.includes("midi") && data[0] === 0x4D && data[1] === 0x54 && data[2] === 0x68 && data[3] === 0x64) return true;

  return false;
}

/** Validate common web font container formats before proxying to widgets. */
function validateFontMagicBytes(data: Uint8Array, _contentType: string): boolean {
  if (data.length < 4) return false;

  // WOFF: "wOFF"
  if (data[0] === 0x77 && data[1] === 0x4F && data[2] === 0x46 && data[3] === 0x46) return true;

  // WOFF2: "wOF2"
  if (data[0] === 0x77 && data[1] === 0x4F && data[2] === 0x46 && data[3] === 0x32) return true;

  // TTF: 00 01 00 00 (TrueType outline version 1.0 fixed-point).
  if (data[0] === 0x00 && data[1] === 0x01 && data[2] === 0x00 && data[3] === 0x00) return true;

  // OTF: "OTTO"
  if (data[0] === 0x4F && data[1] === 0x54 && data[2] === 0x54 && data[3] === 0x4F) return true;

  // TTC (TrueType Collection): "ttcf"
  if (data[0] === 0x74 && data[1] === 0x74 && data[2] === 0x63 && data[3] === 0x66) return true;

  return false;
}

const REASONING_EFFORT_VALUES = new Set<ReasoningEffortDTO>([
  "auto",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "max",
  "xhigh",
]);

const THINKING_DISPLAY_VALUES = new Set<ThinkingDisplayDTO>([
  "auto",
  "summarized",
  "omitted",
]);

type ReasoningSettingsWithProviderOptions = ReasoningSettingsDTO & {
  /** Z.AI's `thinking.clear_thinking` option, retained in bound profiles. */
  clearThinking?: boolean;
  /** Google Gemini / Vertex optional non-tool signature replay setting. */
  replayThoughtSignatures?: boolean;
};

function coerceReasoningSettings(raw: unknown): ReasoningSettingsWithProviderOptions | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const effort = REASONING_EFFORT_VALUES.has(r.reasoningEffort as ReasoningEffortDTO)
    ? (r.reasoningEffort as ReasoningEffortDTO)
    : "auto";
  const display = THINKING_DISPLAY_VALUES.has(r.thinkingDisplay as ThinkingDisplayDTO)
    ? (r.thinkingDisplay as ThinkingDisplayDTO)
    : "auto";
  return {
    apiReasoning: r.apiReasoning === true,
    reasoningEffort: effort,
    thinkingDisplay: display,
    prefix: typeof r.prefix === "string" ? r.prefix : "",
    suffix: typeof r.suffix === "string" ? r.suffix : "",
    autoParse: r.autoParse !== false,
    keepInHistory: typeof r.keepInHistory === "number" ? r.keepInHistory : 0,
    ...(typeof r.clearThinking === "boolean" ? { clearThinking: r.clearThinking } : {}),
    ...(typeof r.replayThoughtSignatures === "boolean"
      ? { replayThoughtSignatures: r.replayThoughtSignatures }
      : {}),
  };
}

/**
 * Parse the `metadata.reasoningBindings` blob on a connection into a typed
 * `ConnectionReasoningBindingsDTO`. Returns `null` when the connection has
 * no binding attached — callers should treat that as "fall back to the
 * user's global reasoning setting" during generation.
 */
function extractReasoningBindingsDTO(
  metadata: Record<string, any> | null | undefined,
): ConnectionReasoningBindingsDTO | null {
  const blob = metadata?.reasoningBindings;
  if (!blob || typeof blob !== "object" || Array.isArray(blob)) return null;
  const settings = coerceReasoningSettings((blob as any).settings);
  if (!settings) return null;
  const promptBias = (blob as any).promptBias;
  return {
    settings,
    ...(typeof promptBias === "string" ? { promptBias } : {}),
  };
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class WorkerHost {
  private organizationApi = new ConnectionOrganizationHost({
    resolveUser: requested => { const id = this.resolveEffectiveUserId(requested); this.enforceScopedUser(id); return id; },
    post: message => this.postToWorker(message),
  });
  private runtime: RuntimeTransport | null = null;
  private eventUnsubscribers = new Map<string, () => void>();
  // Events queued before the worker subscribes (extension start replays);
  // flushed by handleSubscribeEvent once the subscription lands. Entries
  // expire so a late subscriber cannot receive boot-time state as fresh.
  private pendingEventReplays = new Map<string, Array<{ payload: unknown; userId: string; queuedAt: number }>>();
  private static readonly EVENT_REPLAY_TTL_MS = 30_000;
  private pendingRequests = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      onRevoke?: { permission: RuntimeSpindlePermission; settle: () => void };
      rpcScopeId?: string;
    }
  >();
  /**
   * AbortControllers for in-flight generation and assembly calls, keyed by the
   * worker-supplied `requestId`. The worker posts `cancel_generation` with the
   * same id when an extension's `AbortSignal` fires; the host calls
   * `controller.abort()` to tear down the upstream LLM request.
   */
  private generationAbortControllers = new Map<string, AbortController>();
  private messageGenerations: MessageGenerations;
  private captureGenerationRequests = new Set<string>();
  private interceptorUnregister: (() => void) | null = null;
  private interceptorRegistrationId: string | null = null;
  private activeInterceptorContexts = new Map<string, Omit<InterceptorContextDTO, "signal">>();
  private contextHandlerUnregister: (() => void) | null = null;
  private messageContentProcessorUnregister: (() => void) | null = null;
  private macroInterceptorUnregister: (() => void) | null = null;
  private worldInfoInterceptorUnregister: (() => void) | null = null;
  private registeredMacroNames = new Set<string>();
  private macroValueCache = new Map<string, string>();
  private static readonly MAX_BACKEND_PROCESSES = 16;
  private static readonly SHARED_RPC_REQUEST_TIMEOUT_MS = 10_000;
  private onWorkerReady: (() => void) | null = null;
  private onWorkerShutdownAck: (() => void) | null = null;
  private onRuntimeExit: (() => void) | null = null;
  private runtimeExitPromise: Promise<void> | null = null;
  private runtimeStopping = false;
  private runtimeStatsInterval: ReturnType<typeof setInterval> | null = null;
  private readonly installScope: "operator" | "user";
  private readonly installedByUserId: string | null;
  private readonly storageApi: WorkerHostStorageApi;
  private readonly filesApi: WorkerHostFilesApi;
  private readonly stateApi: WorkerHostStateApi;
  private readonly contentApi: WorkerHostContentApi;
  private readonly memoryApi: WorkerHostMemoryApi;
  private readonly imageGenApi: WorkerHostImageGenApi;
  private readonly decisionsApi: WorkerHostDecisionsApi;
  private readonly embeddingsApi: WorkerHostEmbeddingsApi;
  private readonly processApi: WorkerHostProcessApi;
  private readonly nativeRunners: WorkerHostNativeRunners;
  private readonly interactionApi: WorkerHostInteractionApi;
  private readonly themeAuthoringApi: ThemeAuthoringHost;
  private readonly presentationApi: WorkerHostPresentationApi;
  private readonly mcpApi: WorkerHostMcpApi;
  private readonly desktopCaptureApi: WorkerHostDesktopCaptureApi;
  private readonly sharedRpcEnabled: boolean;
  private readonly sharedRpcDefaultUserId: string | null;
  private readonly sharedRpcScopeIdsByUser = new Map<string, string>();
  private readonly sharedRpcParticipants = new Map<string, SharedRpcParticipant>();
  private readonly sharedRpcPermissionScopes = new Map<string, SharedRpcPermissionScope>();

  constructor(
    public readonly extensionId: string,
    public readonly manifest: SpindleManifest,
    extensionInfo: ExtensionInfo
  ) {
    this.messageGenerations = new MessageGenerations(extensionId);
    this.themeAuthoringApi = new ThemeAuthoringHost({
      resolveUser: (userId) => {
        const resolved = this.resolveEffectiveUserId(userId);
        this.enforceScopedUser(resolved);
        return resolved;
      },
      canMutate: () => this.hasPermission("app_manipulation"),
      post: (message) => this.postToWorker(message),
    });
    const metadata = (extensionInfo.metadata || {}) as Record<string, unknown>;
    this.installScope = metadata.install_scope === "user" ? "user" : "operator";
    this.installedByUserId =
      typeof metadata.installed_by_user_id === "string" && metadata.installed_by_user_id.trim()
        ? metadata.installed_by_user_id
        : null;
    this.sharedRpcEnabled = metadata.install_scope == null || metadata.install_scope === "operator"
      || (metadata.install_scope === "user" && this.installedByUserId !== null);
    this.sharedRpcDefaultUserId = managerSvc.getSharedRpcDefaultUserId(metadata.install_scope, this.installedByUserId);
    this.storageApi = new WorkerHostStorageApi({
      identifier: manifest.identifier,
      installScope: this.installScope,
      installedByUserId: this.installedByUserId,
      getSharedRpcUserId: () => this.getDelegatedSharedRpcScope()?.userId,
      hasPermission: (permission) => this.hasPermission(permission),
      postResponse: (message) => this.postToWorker(message),
    });
    this.filesApi = new WorkerHostFilesApi({
      extensionId, identifier: manifest.identifier,
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.stateApi = new WorkerHostStateApi({
      getOwnMetadataKey: () => this.getOwnSpindleMetadataKey(),
      getChatOwnerId: (chatId) => this.getChatOwnerId(chatId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      hasPermission: (permission) => this.hasPermission(permission),
      postResponse: (message) => this.postToWorker(message),
    });
    this.contentApi = new WorkerHostContentApi({
      manifest,
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.memoryApi = new WorkerHostMemoryApi({
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.imageGenApi = new WorkerHostImageGenApi({
      extensionIdentifier: manifest.identifier,
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      post: (message) => this.postToWorker(message as RuntimeHostToWorker),
    });
    this.decisionsApi = new WorkerHostDecisionsApi({
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.embeddingsApi = new WorkerHostEmbeddingsApi({
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.processApi = new WorkerHostProcessApi({
      extensionId,
      manifest,
      installScope: this.installScope,
      installedByUserId: this.installedByUserId,
      getDelegatedUserId: () => this.getDelegatedSharedRpcScope()?.userId,
      storageRootPath: () => this.getStorageRootPath(),
      post: (message) => this.postToWorker(message,
        message.type === "frontend_process_message" ? message.userId : undefined),
    });
    this.nativeRunners = new WorkerHostNativeRunners({
      installationId: extensionId,
      resolveEntry: runnerId => resolveNativeRunnerEntry(managerSvc.getRepoPath(manifest.identifier), manifest, runnerId),
      resolveUser: (requestedUserId) => {
        if (requestedUserId !== undefined && typeof requestedUserId !== "string") throw new Error("Invalid native runner userId");
        const userId = this.resolveEffectiveUserId(requestedUserId).trim();
        if (!userId || userId.length > 256) throw new Error("A valid userId is required for a native runner");
        this.enforceScopedUser(userId);
        return userId;
      },
      canUse: () => this.runtime !== null && !this.runtimeStopping
        && sharedRpcPermissionScope.getStore() === undefined
        && (this.manifest.permissions as readonly string[] | undefined)?.includes(NATIVE_RUNNER_PERMISSION) === true
        && this.hasPermission(NATIVE_RUNNER_PERMISSION)
        && Boolean(getDb().query("SELECT 1 FROM extensions WHERE id = ? AND enabled = 1").get(extensionId)),
    });
    this.interactionApi = new WorkerHostInteractionApi({
      extensionId,
      manifest,
      installScope: this.installScope,
      installedByUserId: this.installedByUserId,
      isRuntimeActive: () => this.runtime !== null,
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      post: (message) => {
        const msg = message as RuntimeHostToWorker;
        this.postToWorker(msg, msg.type === "command_invoked" ? msg.userId : undefined);
      },
    });
    this.presentationApi = new WorkerHostPresentationApi({
      extensionId,
      manifest,
      installScope: this.installScope,
      installedByUserId: this.installedByUserId,
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      post: (message) => this.postToWorker(message),
    });
    this.mcpApi = new WorkerHostMcpApi({
      hasPermission: (permission) => this.hasPermission(permission),
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    this.desktopCaptureApi = new WorkerHostDesktopCaptureApi({
      grantRevision: (permission) => managerSvc.getDesktopCaptureGrantRevision(this.manifest.identifier, permission),
      extensionId, identifier: manifest.identifier, name: manifest.name,
      declaredPermissions: manifest.permissions ?? [],
      hasPermission: (permission) => this.hasPermission(permission),
      authorize: (permissions) => {
        const scope = sharedRpcPermissionScope.getStore();
        return () => sharedRpcPermissionScope.run(scope, () => permissions.every((permission) => this.hasPermission(permission)));
      },
      resolveEffectiveUserId: (userId) => this.resolveEffectiveUserId(userId),
      enforceScopedUser: (userId) => this.enforceScopedUser(userId),
      postResponse: (message) => this.postToWorker(message),
    });
    providerRegistry.configure({ getSecret, approvedBrokerOrigins: getApprovedBrokerOrigins() });
    providerRegistry.attachWorker(this.extensionId, (message) => {
      this.postToWorker(message);
    });
  }

  private getScopedUserId(): string | null {
    if (this.installScope !== "user") return null;
    return this.installedByUserId;
  }

  private acceptsUserInvocation(userId: string): boolean {
    return this.installScope !== "user" || this.getScopedUserId() === userId;
  }

  private enforceScopedUser(userId: string | null | undefined): void {
    const delegatedUserId = this.getDelegatedSharedRpcScope()?.userId;
    if (delegatedUserId && userId !== delegatedUserId) {
      throw new Error("Shared RPC cannot access a different account");
    }
    if (this.installScope !== "user") return;
    if (!this.installedByUserId) {
      throw new Error("Extension owner is not set");
    }
    if (!userId || userId !== this.installedByUserId) {
      throw new Error("Extension is user-scoped and cannot access this user context");
    }
  }

  private getGrantedPermissions(): RuntimeSpindlePermission[] {
    const granted = managerSvc.getGrantedPermissions(this.manifest.identifier);
    const scope = sharedRpcPermissionScope.getStore();
    if (!scope) return granted;
    if (this.sharedRpcPermissionScopes.get(scope.id) !== scope) return [];
    return granted.filter((permission) => scope.permissions.has(permission));
  }

  private hasPermission(permission: RuntimeSpindlePermission): boolean {
    const scope = sharedRpcPermissionScope.getStore();
    if (scope && (this.sharedRpcPermissionScopes.get(scope.id) !== scope || !scope.permissions.has(permission))) return false;
    return managerSvc.hasPermission(this.manifest.identifier, permission as ManagedSpindlePermission);
  }

  private hasInstallationPermission(permission: RuntimeSpindlePermission): boolean {
    // Host dispatch uses the receiving installation's grants, independent of the caller's RPC context.
    return sharedRpcPermissionScope.run(undefined, () => this.hasPermission(permission));
  }

  private getStorageRootPath(identifier: string = this.manifest.identifier): string {
    if (identifier === this.manifest.identifier && this.installScope === "user") {
      if (!this.installedByUserId) {
        throw new Error("Extension owner is not set");
      }
      return managerSvc.getUserExtensionStoragePath(identifier, this.installedByUserId);
    }
    return managerSvc.getStoragePath(identifier);
  }

  private getRuntimeSampleIntervalMs(): number {
    if (!this.isRuntimeStatsEnabled()) return 0;
    const raw = process.env.LUMIVERSE_SPINDLE_RUNTIME_SAMPLE_INTERVAL_MS?.trim();
    if (!raw) return 30_000;
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  private isRuntimeStatsEnabled(): boolean {
    const raw = process.env.LUMIVERSE_SPINDLE_RUNTIME_STATS?.trim().toLowerCase();
    return raw === "1" || raw === "true" || raw === "yes";
  }

  private async sampleRuntimeRssKb(): Promise<number | null> {
    const pid = this.runtime?.pid;
    if (!pid || pid <= 0) return null;

    const sampled = await spawnAsync(["ps", "-o", "rss=", "-p", String(pid)], {
      timeoutMs: 1_500,
      ignoreStdout: false,
    });
    if (sampled.exitCode !== 0) return null;

    const rssKb = parseInt(sampled.stdout.trim(), 10);
    return Number.isFinite(rssKb) && rssKb > 0 ? rssKb : null;
  }

  private async emitRuntimeStats(phase: "startup" | "sample" | "shutdown", startupMs?: number): Promise<void> {
    if (!this.isRuntimeStatsEnabled()) return;

    const runtimeMode = this.runtime?.mode ?? "worker";
    const pid = this.runtime?.pid ?? null;
    const rssKb = runtimeMode === "worker" ? null : await this.sampleRuntimeRssKb();
    const payload = {
      extensionId: this.extensionId,
      identifier: this.manifest.identifier,
      name: this.manifest.name,
      runtimeMode,
      phase,
      pid,
      rssKb,
      ...(typeof startupMs === "number" ? { startupMs } : {}),
    };

    eventBus.emit(EventType.SPINDLE_RUNTIME_STATS, payload);

    const parts = [
      `mode=${runtimeMode}`,
      `phase=${phase}`,
      ...(pid ? [`pid=${pid}`] : []),
      ...(typeof startupMs === "number" ? [`startupMs=${startupMs.toFixed(2)}`] : []),
      ...(typeof rssKb === "number" ? [`rssKb=${rssKb}`] : []),
    ];
    console.info(`[Spindle:${this.manifest.identifier}] Runtime stats ${parts.join(" ")}`);
  }

  private startRuntimeStatsSampling(): void {
    if (!this.runtime || this.runtime.mode === "worker") return;
    const intervalMs = this.getRuntimeSampleIntervalMs();
    if (intervalMs <= 0) return;

    this.stopRuntimeStatsSampling();
    this.runtimeStatsInterval = setInterval(() => {
      void this.emitRuntimeStats("sample");
    }, intervalMs);
  }

  private stopRuntimeStatsSampling(): void {
    if (!this.runtimeStatsInterval) return;
    clearInterval(this.runtimeStatsInterval);
    this.runtimeStatsInterval = null;
  }

  async start(): Promise<void> {
    this.desktopCaptureApi.activate();
    const entryPath = await managerSvc.getBackendEntryPath(this.manifest.identifier);
    if (!entryPath) {
      console.log(
        `[Spindle:${this.manifest.identifier}] No backend entry, skipping worker`
      );
      return;
    }

    const mode = resolveRuntimeMode();
    const runtimePath = await getWorkerRuntimePath(mode);
    const storagePath = this.getStorageRootPath(this.manifest.identifier);
    const repoPath = managerSvc.getRepoPath(this.manifest.identifier);
    this.runtimeStopping = false;
    this.runtimeExitPromise = new Promise<void>((resolve) => {
      this.onRuntimeExit = resolve;
    });
    const startTime = performance.now();

    this.runtime = createRuntimeTransport({
      runtimePath,
      mode,
      extensionIdentifier: this.manifest.identifier,
      repoPath,
      storagePath,
      onMessage: (message) => {
        this.handleMessage(message as RuntimeWorkerToHost);
      },
      onError: (message) => {
        console.error(
          `[Spindle:${this.manifest.identifier}] Worker error:`,
          message
        );
        eventBus.emit(EventType.SPINDLE_EXTENSION_ERROR, {
          extensionId: this.extensionId,
          identifier: this.manifest.identifier,
          error: message,
        });

        try {
          this.runtime?.postMessage({ type: "ping" } as any);
        } catch {
          console.warn(
            `[Spindle:${this.manifest.identifier}] Worker appears dead after error, cleaning up registrations`
          );
          this.cleanup();
        }
      },
      onExit: (exitCode, signalCode, error) => {
        const wasStopping = this.runtimeStopping;
        this.onWorkerShutdownAck?.();
        this.onWorkerShutdownAck = null;
        this.onRuntimeExit?.();
        this.onRuntimeExit = null;
        if (wasStopping) {
          this.cleanup();
          return;
        }
        const details = error?.message || `Runtime exited (code=${exitCode ?? "null"}, signal=${signalCode ?? "null"})`;
        console.error(`[Spindle:${this.manifest.identifier}] Runtime exited unexpectedly:`, details);
        eventBus.emit(EventType.SPINDLE_EXTENSION_ERROR, {
          extensionId: this.extensionId,
          identifier: this.manifest.identifier,
          error: details,
        });
        this.cleanup();
      },
    });

    // Wait for the worker to finish loading the extension and registering
    // all macros/interceptors before resolving, so callers know the
    // extension is ready.
    const readyPromise = new Promise<void>((resolve) => {
      const readyTimeout = setTimeout(() => {
        console.warn(
          `[Spindle:${this.manifest.identifier}] Worker ready timeout (10s) — proceeding`
        );
        resolve();
      }, 10_000);

      this.onWorkerReady = () => {
        clearTimeout(readyTimeout);
        resolve();
      };
    });

    // Send init message with the extension's backend entry path
    this.postToWorker({
      type: "init",
      manifest: { ...this.manifest, entry_backend: entryPath },
      storagePath,
      host: {
        descriptorVersion: 1,
        lumiverseVersion: await getBackendVersion(),
        capabilities: Object.freeze({
          ...SPINDLE_HOST_CAPABILITIES,
          "uuid-v1": 1,
          ...CONNECTION_ORGANIZATION_CAPABILITIES,
          "character-search-v1": 1,
          "character-system-filter-v1": 1,
          "character-gallery-write-v1": 1,
          "message-preset-context-v1": 1,
          "chat-swipe-variables-v1": 1,
          "generation-message-sessions-v1": 1,
          "chat-conditional-metadata-v1": 1,
          "generation-request-messages-v1": 1,
          "chat-metadata-patch-v1": 1,
          "chat-swipe-reasoning-v1": 1,
          "frontend-runtime-capabilities-v1": 1,
          "frontend-session-origin-v1": 1,
          "frontend-session-routing-v1": 1,
          "command-session-routing-v1": 1,
          "runtime-state-v1": 1,
          "required-context-handlers-v1": 1,
          "required-interceptors-v1": 1,
          "mcp-servers-v1": 1,
          "decisions-v1": 1,
          "decision-images-v1": 1,
          "embeddings-v1": 1,
          "desktop-capture-worker-v1": 1,
          "desktop-capture-finish-v1": 1,
          "desktop-capture-optimize-v1": 1,
          "desktop-capture-displays-v1": 1,
          "desktop-capture-approval-status-v1": 1,
          [NATIVE_RUNNER_CAPABILITY]: 1,
          "owned-preset-evaluation-v1": 2,
          "presets-preserve-block-links-v1": 1,
          ...(this.sharedRpcEnabled ? { [SHARED_RPC_POOL_CAPABILITY]: 1 as const } : {}),
        }),
        extensionInstallationId: this.extensionId,
      },
    }, this.sharedRpcDefaultUserId);

    await readyPromise;
    await this.emitRuntimeStats("startup", performance.now() - startTime);
    this.startRuntimeStatsSampling();
  }

  async stop(): Promise<void> {
    this.runtimeStopping = true;
    const nativeRunnerStop = this.nativeRunners.stopAll("Extension backend unloaded").catch(error => console.error("[Spindle native runners] Cleanup failed", error));
    this.themeAuthoringApi.dispose();
    this.decisionsApi.dispose();
    this.embeddingsApi.dispose();
    await this.filesApi.dispose();
    await nativeRunnerStop;
    if (!this.runtime) return;
    const runtime = this.runtime;
    const runtimeExitPromise = this.runtimeExitPromise;
    this.stopRuntimeStatsSampling();
    this.processApi.stopAllFrontendProcesses("backend_unloaded");
    this.processApi.stopAllBackendProcesses("backend_unloaded");

    // Wait for the worker to acknowledge shutdown (posted right before
    // process.exit(0) in worker-runtime.ts) — or fall back to terminate()
    // after 5s if the worker is wedged. Resolving early is important for
    // the bulk-update path: without it, every extension stop burned the
    // full 5s fallback before the next step could run.
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onWorkerShutdownAck = null;
        resolve();
      };

      this.onWorkerShutdownAck = finish;

      const timer = setTimeout(() => {
        // Fallback: worker never acknowledged. Force-terminate.
        try {
          runtime.terminate();
        } catch {
          // ignore — terminate is best-effort
        }
        finish();
      }, 5000);

      // Actually send the shutdown after the listener is installed so we
      // can never miss the ack due to a fast worker exit.
      try {
        this.postToWorker({ type: "shutdown" });
      } catch {
        // Worker already gone — finish immediately.
        finish();
      }
    });

    if (runtime.mode === "worker") {
      await this.emitRuntimeStats("shutdown");
      this.cleanup();
      return;
    }

    if (runtimeExitPromise) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(forceKillTimer);
          clearTimeout(finalTimeout);
          resolve();
        };

        const forceKillTimer = setTimeout(() => {
          try {
            runtime.terminate(true);
          } catch {
            // ignore — SIGKILL is best-effort
          }
        }, 5_000);

        // Last-resort guard so update paths do not hang forever if Bun fails
        // to report subprocess exit after termination.
        const finalTimeout = setTimeout(finish, 7_500);

        void runtimeExitPromise.finally(finish);
      });
    }
  }

  private cleanup(): void {
    this.organizationApi.dispose();
    this.decisionsApi.dispose();
    this.embeddingsApi.dispose();
    void this.filesApi.dispose().catch(error => console.warn("[spindle-files] worker cleanup failed", error));
    this.desktopCaptureApi.dispose();
    this.presentationApi.disposeInteractions();
    this.stopRuntimeStatsSampling();
    this.processApi.stopAllFrontendProcesses("backend_unloaded");
    this.processApi.stopAllBackendProcesses("backend_unloaded");
    void this.nativeRunners.stopAll("Extension backend exited").catch(error => console.error("[Spindle native runners] Cleanup failed", error));
    this.onWorkerReady = null;
    this.onWorkerShutdownAck = null;
    this.onRuntimeExit?.();
    this.onRuntimeExit = null;
    this.runtimeExitPromise = null;
    // Unsubscribe from all events
    for (const unsub of this.eventUnsubscribers.values()) {
      unsub();
    }
    this.eventUnsubscribers.clear();

    // Unregister interceptor
    this.interceptorUnregister?.();
    this.interceptorUnregister = null;
    this.interceptorRegistrationId = null;
    this.activeInterceptorContexts.clear();

    // Unregister context handler
    this.contextHandlerUnregister?.();
    this.contextHandlerUnregister = null;

    // Unregister message content processor
    this.messageContentProcessorUnregister?.();
    this.messageContentProcessorUnregister = null;

    this.macroInterceptorUnregister?.();
    this.macroInterceptorUnregister = null;

    this.worldInfoInterceptorUnregister?.();
    this.worldInfoInterceptorUnregister = null;

    clearFrontendRuntimeCapabilities(this.extensionId);

    // Unregister all tools for this extension
    toolRegistry.unregisterByExtension(this.extensionId);

    // Drop any prompt-regex ownership claims so the host resumes its own pass
    clearPromptRegexOwner(this.extensionId);

    // Ownership-aware cleanup cannot remove a system macro or another
    // extension's registration even if names have collided over time.
    macroRegistry.unregisterByExtension(this.extensionId);
    this.registeredMacroNames.clear();
    this.macroValueCache.clear();
    this.interactionApi.clear();

    // Clear theme overrides and chat-style-mode claims.
    this.presentationApi.clearThemeOverrides();
    this.presentationApi.clearChatStyleModes();

    // Unregister interceptors and context handlers
    interceptorPipeline.unregisterByExtension(this.extensionId);
    contextHandlerChain.unregisterByExtension(this.extensionId);
    messageContentProcessorChain.unregisterByExtension(this.extensionId);
    macroInterceptorChain.unregisterByExtension(this.extensionId);
    worldInfoInterceptorChain.unregisterByExtension(this.extensionId);
    for (const participant of this.sharedRpcParticipants.values()) unregisterSharedRpcEndpointsByOwner(participant);
    this.sharedRpcParticipants.clear();
    this.sharedRpcScopeIdsByUser.clear();
    providerRegistry.detachWorker(this.extensionId);

    // Reject pending requests
    for (const [, pending] of this.pendingRequests) {
      pending.reject(new Error("Extension worker stopped"));
    }
    this.pendingRequests.clear();

    // Abort any in-flight generations so upstream HTTP requests don't leak
    // past the extension's lifetime.
    for (const controller of this.generationAbortControllers.values()) {
      controller.abort();
    }
    this.generationAbortControllers.clear();
    this.messageGenerations.dispose();
    this.captureGenerationRequests.clear();

    this.runtime = null;
    this.runtimeStopping = false;
  }

  private handleRuntimeTransportFailure(error: unknown): void {
    // Already torn down by an earlier failure on this stack, bail before recursing.
    if (!this.runtime) return;
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[Spindle:${this.manifest.identifier}] Runtime transport failed, cleaning up: ${message}`
    );
    this.runtime = null;
    this.cleanup();
  }

  private postToWorker(msg: RuntimeHostToWorker, rpcUserId?: string | null): void {
    if (!this.runtime) return;
    try {
      // Worker IPC carries an opaque host-issued scope, independently of payload fields.
      const rpcAccountScopeId = rpcUserId && (this.installScope !== "user" || msg.type === "init")
        ? this.sharedRpcScopeIdForUser(rpcUserId) : undefined;
      const message: RuntimeHostToWorker & SharedRpcAccountEnvelope = rpcAccountScopeId === undefined
        ? msg
        : { ...msg, rpcAccountScopeId };
      this.runtime.postMessage(message);
    } catch (error) {
      this.handleRuntimeTransportFailure(error);
    }
  }

  sendFrontendMessage(payload: unknown, userId: string, frontendSessionId?: string): void {
    if (!this.acceptsUserInvocation(userId)) return;
    this.postToWorker({ type: "frontend_message", payload, userId, frontendSessionId }, userId);
  }

  private sendFrontendProcessEvent(
    userId: string,
    payload: Record<string, unknown>,
  ): void {
    eventBus.emit(
      EventType.SPINDLE_FRONTEND_PROCESS,
      {
        extensionId: this.extensionId,
        identifier: this.manifest.identifier,
        ...payload,
      },
      userId,
    );
  }

  handleFrontendProcessEvent(
    processId: string,
    userId: string,
    event: "ready" | "heartbeat" | "complete" | "fail" | "frontend_unloaded",
    error?: string,
  ): void {
    this.processApi.handleFrontendProcessEvent(processId, userId, event, error);
  }

  handleFrontendProcessMessage(processId: string, userId: string, payload: unknown): void {
    this.processApi.handleFrontendProcessMessage(processId, userId, payload);
  }

  /**
   * Notify the worker that a permission was granted or revoked at runtime.
   * The worker updates its internal cache and fires onChanged handlers —
   * no restart needed.
   */
  notifyPermissionChanged(permission: string, granted: boolean, allGranted: string[]): void {
    if (!granted) this.revokePermission(permission);
    this.postToWorker({
      type: "permission_changed",
      extensionId: this.manifest.identifier,
      permission,
      granted,
      allGranted,
    });
  }

  private revokePermission(permission: string): void {
    switch (permission) {
      case "cors_proxy":
        this.corsPermissionRevision++;
        break;
      case "interceptor":
        if (this.interceptorRegistrationId !== null) this.handleUnregisterInterceptor(this.interceptorRegistrationId);
        break;
      case "context_handler":
        this.contextHandlerUnregister?.();
        this.contextHandlerUnregister = null;
        break;
      case "chat_mutation":
        this.messageContentProcessorUnregister?.();
        this.messageContentProcessorUnregister = null;
        break;
      case "macro_interceptor":
        this.macroInterceptorUnregister?.();
        this.macroInterceptorUnregister = null;
        break;
      case "generation":
        this.worldInfoInterceptorUnregister?.();
        this.worldInfoInterceptorUnregister = null;
        break;
      case "tools":
        toolRegistry.unregisterByExtension(this.extensionId);
        break;
      case "app_manipulation":
        this.presentationApi.clearThemeOverrides();
        this.presentationApi.clearChatStyleModes();
        break;
    }

    if (permission === "screen_capture" || permission === "screen_recording" || permission === "generation") {
      this.desktopCaptureApi.revoke();
      for (const requestId of this.captureGenerationRequests) this.generationAbortControllers.get(requestId)?.abort();
    }
    if (permission.startsWith("providers.")) {
      for (const { key } of providerRegistry.getProviders()) {
        if (key.installationId === this.extensionId && permission === `providers.${key.kind}.register`) {
          providerRegistry.unregisterKey(key);
        }
      }
    }
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.onRevoke?.permission !== permission) continue;
      this.pendingRequests.delete(requestId);
      pending.onRevoke.settle();
    }
  }

  /**
   * Invoke an extension-registered tool and wait for the result.
   * Used by council execution to route tool calls to the owning extension.
   *
   * `councilMember` — when provided by the council execution path — is a
   * trusted, host-built snapshot of the assigned member's identity and
   * personality fields. It is delivered alongside the invocation args so the
   * extension handler can personalise its tool output. The context is sourced
   * entirely server-side and kept on a separate top-level field so user-space
   * `args` cannot collide with or spoof it.
   *
   * `contextMessages` — when provided — are the structured chat messages that
   * were also flattened into `args.context` for backwards compatibility.
   * Forwarded on its own top-level field (same rationale as `councilMember`:
   * host-provided truth that must not collide with user-space `args`).
   * Multipart content is flattened to its text portion via `getTextContent`.
   *
   * `userId` is authenticated host context supplied by the generation path. It is
   * transported separately from model-controlled `args` and must never be sourced
   * from an invocation argument.
   */
  invokeExtensionTool(
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
    userId: string,
    councilMember?: CouncilMemberContext,
    contextMessages?: LlmMessage[]
  ): Promise<string> {
    if (!userId) return Promise.reject(new Error("Extension tool invocation requires authenticated user context"));
    if (!this.acceptsUserInvocation(userId)) return Promise.reject(new Error("Extension cannot access this user context"));
    const permissionError = () => new Error(`${PERMISSION_DENIED_PREFIX} tools — Tools permission not granted`);
    if (!this.hasInstallationPermission("tools")) return Promise.reject(permissionError());
    const requestId = uuidv4();

    // Defensive strip: never trust authentication-shaped metadata from tool
    // args. Even if model-controlled input leaks `__userId` or similar, keep
    // it out of the payload. The only user identity delivered to the worker is
    // authenticated host context on the top-level invocation envelope.
    const sanitizedArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
      if (key === "__userId" || key === "__user_id" || key === "userId") continue;
      sanitizedArgs[key] = value;
    }

    const contextMessagesDTO: LlmMessageDTO[] | undefined = contextMessages?.map(
      (m) => ({
        role: m.role,
        content: getTextContent(m),
        ...(m.name ? { name: m.name } : {}),
      })
    );

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`Tool invocation '${toolName}' timed out`));
      }, timeoutMs);

      const rejectInvocation = (reason: unknown) => {
        clearTimeout(timeout);
        reject(reason);
      };
      this.pendingRequests.set(requestId, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(String(value ?? ""));
        },
        reject: rejectInvocation,
        onRevoke: { permission: "tools", settle: () => rejectInvocation(permissionError()) },
      });
      this.postToWorker({
        type: "tool_invocation",
        requestId,
        toolName,
        args: sanitizedArgs,
        userId,
        ...(councilMember ? { councilMember } : {}),
        ...(contextMessagesDTO ? { contextMessages: contextMessagesDTO } : {}),
      }, userId);
    });
  }

  sendOAuthCallback(
    params: Record<string, string>
  ): Promise<{ html?: string; message?: string }> {
    const requestId = uuidv4();

    this.postToWorker({
      type: "oauth_callback",
      requestId,
      params,
    });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error("OAuth callback handler timed out"));
      }, 30_000);

      this.pendingRequests.set(requestId, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(value as { html?: string; message?: string });
        },
        reject: (reason) => {
          clearTimeout(timeout);
          reject(reason);
        },
      });
    });
  }

  private sharedRpcScopeIdForUser(userId: string): string | null {
    if (!this.sharedRpcEnabled || !this.acceptsUserInvocation(userId)) return null;
    const existing = this.sharedRpcScopeIdsByUser.get(userId);
    if (existing) return existing;
    const id = uuidv4();
    this.sharedRpcScopeIdsByUser.set(userId, id);
    this.sharedRpcParticipants.set(id, { userId, identifier: this.manifest.identifier });
    return id;
  }

  private getDelegatedSharedRpcScope() {
    return sharedRpcPermissionScope.getStore();
  }

  private resolveSharedRpcParticipant(scopeId: unknown): SharedRpcParticipant | undefined {
    if (typeof scopeId !== "string") return undefined;
    const participant = this.sharedRpcParticipants.get(scopeId);
    if (sharedRpcPermissionScope.getStore() && participant?.userId !== this.getDelegatedSharedRpcScope()?.userId) {
      return undefined;
    }
    return participant;
  }

  private requestSharedRpcValue(
    userId: string,
    endpoint: string,
    requesterExtensionId: string,
    effectivePermissions: readonly string[],
  ): Promise<unknown> {
    if (!this.runtime || this.runtimeStopping) return Promise.reject(new Error("Extension worker stopped"));
    const requestId = uuidv4();
    const rpcPermissionScopeId = uuidv4();
    this.sharedRpcPermissionScopes.set(rpcPermissionScopeId, { id: rpcPermissionScopeId, userId, permissions: new Set(effectivePermissions) });

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.sharedRpcPermissionScopes.delete(rpcPermissionScopeId);
      };
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        cleanup();
        reject(new Error(`Shared RPC endpoint "${endpoint}" timed out`));
      }, WorkerHost.SHARED_RPC_REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(requestId, {
        rpcScopeId: rpcPermissionScopeId,
        resolve: (value) => {
          clearTimeout(timeout);
          cleanup();
          resolve(value);
        },
        reject: (reason) => {
          clearTimeout(timeout);
          cleanup();
          reject(reason);
        },
      });
      this.postToWorker({
        type: "rpc_pool_request",
        requestId,
        endpoint,
        requesterExtensionId,
        rpcPermissionScopeId,
        effectivePermissions: [...effectivePermissions],
      }, userId);
    });
  }

  private handleRpcPoolRegisterHandler(participant: SharedRpcParticipant, endpoint: string, policy?: SharedRpcEndpointPolicy): void {
    const normalized = registerSharedRpcRequestEndpoint(
      participant,
      endpoint,
      async (requesterExtensionId, effectivePermissions) =>
        await this.requestSharedRpcValue(participant.userId, normalized, requesterExtensionId, effectivePermissions),
      policy,
    );
  }

  private async handleRpcPoolRead(requestId: string, endpoint: string, scopeId: unknown): Promise<void> {
    try {
      const participant = this.resolveSharedRpcParticipant(scopeId);
      if (!participant) throw new Error(SHARED_RPC_ACCOUNT_REQUIRED);
      const result = await readSharedRpcEndpoint(
        endpoint,
        participant,
        (identifier) => identifier === this.manifest.identifier
          ? this.getGrantedPermissions()
          : managerSvc.getGrantedPermissions(identifier),
      );
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
    }
  }

  private handleCreateOAuthState(requestId: string): void {
    if (!this.hasPermission("oauth")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: "OAuth permission not granted",
      });
      return;
    }

    const state = createOAuthState(this.manifest.identifier);
    this.postToWorker({
      type: "response",
      requestId,
      result: state,
    });
  }

  private handleMessage(msg: RuntimeWorkerToHost & SharedRpcAccountEnvelope): void {
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
    const scopeId = (msg as { rpcPermissionScopeId?: unknown }).rpcPermissionScopeId;
    const scope = typeof scopeId === "string" ? this.sharedRpcPermissionScopes.get(scopeId) : undefined;
    if (scopeId !== undefined && !scope) {
      if ("requestId" in msg && typeof msg.requestId === "string") {
        this.postToWorker({ type: "response", requestId: msg.requestId, error: "Shared RPC handler has ended" });
      }
      return;
    }
    sharedRpcPermissionScope.run(scope, () => this.handleMessageInScope(msg));
  }

  private handleMessageInScope(msg: RuntimeWorkerToHost & SharedRpcAccountEnvelope): void {
    if (this.filesApi.dispatch(msg as unknown as { type: string; [key: string]: unknown })) {
      return;
    }
    if (this.storageApi.dispatch(msg as unknown as { type: string; [key: string]: unknown })) {
      return;
    }
    if (this.stateApi.dispatch(msg as unknown as { type: string; [key: string]: unknown })) {
      return;
    }

    switch (msg.type) {
      case "subscribe_event":
        this.handleSubscribeEvent(msg.event);
        break;
      case "unsubscribe_event":
        this.handleUnsubscribeEvent(msg.event);
        break;
      case "register_frontend_runtime_capability":
        if (isFrontendRuntimeCapability(msg.capability)) {
          registerFrontendRuntimeCapability(this.extensionId, msg.capability);
        }
        break;
      case "unregister_frontend_runtime_capability":
        if (isFrontendRuntimeCapability(msg.capability)) {
          unregisterFrontendRuntimeCapability(this.extensionId, msg.capability);
        }
        break;
      case "register_macro":
        this.handleRegisterMacro(msg.definition);
        break;
      case "unregister_macro":
        this.handleUnregisterMacro(msg.name);
        break;
      case "update_macro_value":
        this.handleUpdateMacroValue(msg.name, msg.value);
        break;
      case "register_interceptor":
        this.handleRegisterInterceptor(msg.registrationId, msg.priority, msg.match, 'required' in msg && msg.required === true);
        break;
      case "unregister_interceptor":
        this.handleUnregisterInterceptor(msg.registrationId);
        break;
      case "intercept_result": {
        if (msg.registrationId !== this.interceptorRegistrationId) {
          console.warn(`[Spindle:${this.manifest.identifier}] Ignoring interceptor result for an inactive registration`);
          break;
        }
        if ('error' in msg && typeof msg.error === 'string') {
          this.rejectRequest(msg.requestId, new Error(msg.error));
          break;
        }
        // Strip parameters if the extension lacks the generation_parameters permission
        let interceptParams = msg.parameters;
        if (interceptParams && Object.keys(interceptParams).length > 0) {
          if (!this.hasPermission("generation_parameters")) {
            console.warn(
              `[Spindle:${this.manifest.identifier}] Stripping interceptor parameters — generation_parameters permission not granted`
            );
            interceptParams = undefined;
          }
        }
        const interceptBreakdown = Array.isArray(msg.breakdown)
          ? msg.breakdown
              .map((entry) => this.normalizeInterceptorBreakdownEntry(entry, msg.messages))
              .filter((entry): entry is NonNullable<typeof entry> => !!entry)
          : undefined;
        this.resolveRequest(msg.requestId, {
          messages: msg.messages,
          parameters: interceptParams,
          ...(interceptBreakdown && interceptBreakdown.length > 0 ? { breakdown: interceptBreakdown } : {}),
        });
        break;
      }
      case "register_tool":
        this.handleRegisterTool(msg.tool);
        break;
      case "unregister_tool":
        toolRegistry.unregister(msg.name, this.extensionId);
        break;
      case "request_generation":
        this.handleGeneration(msg.requestId, msg.input);
        break;
      case "request_generation_stream":
        this.handleGenerationStream(msg.requestId, msg.input);
        break;
      case "message_generation_begin":
      case "message_generation_finish":
      case "message_generation_abort":
        void this.handleMessageGeneration(msg);
        break;
      case "cancel_generation":
        this.handleCancelGeneration(msg.requestId);
        break;
      // ─── Dry Run (gated: "generation") ───────────────────────────────
      case "generate_dry_run":
        this.handleGenerateDryRun(msg.requestId, msg.input, msg.userId);
        break;
      case "generate_get_breakdown":
        this.handleGetBreakdown(msg.requestId, msg.messageId, msg.userId);
        break;
      case "assemble_prompt":
        this.handleAssemblePrompt(msg.requestId, msg.input, msg.userId);
        break;
      case "generate_assemble":
        void this.handleBoundAssembly(msg.requestId, msg.input);
        break;
      case "generate_quiet_tracked":
        void this.handleBoundQuietGeneration(msg.requestId, msg.input);
        break;
      case "permissions_get_granted":
        this.handlePermissionsGetGranted(msg.requestId);
        break;
      case "desktop_capture_devices":
      case "desktop_capture_approval_status":
      case "desktop_capture_request":
      case "desktop_capture_finish":
      case "desktop_capture_optimize":
      case "desktop_capture_release":
        this.desktopCaptureApi.handle(msg);
        break;
      case "rpc_pool_sync": {
        const participant = this.resolveSharedRpcParticipant(msg.rpcAccountScopeId);
        if (participant) syncSharedRpcEndpoint(participant, msg.endpoint, msg.value, msg.policy);
        break;
      }
      case "rpc_pool_register_handler": {
        const participant = this.resolveSharedRpcParticipant(msg.rpcAccountScopeId);
        if (participant) this.handleRpcPoolRegisterHandler(participant, msg.endpoint, msg.policy);
        break;
      }
      case "rpc_pool_unregister": {
        const participant = this.resolveSharedRpcParticipant(msg.rpcAccountScopeId);
        if (participant) unregisterSharedRpcEndpoint(participant, msg.endpoint);
        break;
      }
      case "rpc_pool_read":
        void this.handleRpcPoolRead(msg.requestId, msg.endpoint, msg.rpcAccountScopeId);
        break;
      case "rpc_pool_handler_result":
        if (!this.getDelegatedSharedRpcScope() || this.pendingRequests.get(msg.requestId)?.rpcScopeId !== this.getDelegatedSharedRpcScope()?.id) break;
        if (msg.error) {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else {
          this.resolveRequest(msg.requestId, msg.result);
        }
        break;
      case 'connection_organization_get':
      case 'connection_organization_watch':
      case 'connection_organization_unwatch':
        this.organizationApi.handle(msg);
        break;
      case "connections_list":
        this.handleConnectionsList(msg.requestId, msg.userId);
        break;
      case "connections_models":
        void this.handleConnectionsModels(msg.requestId, msg.connectionId, msg.userId);
        break;
      case "decisions_providers":
      case "decisions_connections_list":
      case "decisions_connection_get":
      case "decisions_models":
      case "decisions_evaluate":
      case "decisions_cancel":
        void this.decisionsApi.handle(msg);
        break;
      case "embeddings_connections_list":
      case "embeddings_embed":
      case "embeddings_cancel":
        void this.embeddingsApi.handle(msg);
        break;
      case "connections_get":
        this.handleConnectionsGet(msg.requestId, msg.connectionId, msg.userId);
        break;
      case "connections_resolve_dispatch":
        this.handleConnectionsResolveDispatch(msg.requestId, msg.connectionId);
        break;
      case "chat_get_messages":
        this.handleChatGetMessages(msg.requestId, msg.chatId, msg.options);
        break;
      case "chat_set_swipe_variables":
        this.handleChatSetSwipeVariables(msg.requestId, msg.chatId, msg.messageId, msg.input);
        break;
      case "chat_append_message":
        void this.handleChatAppendMessage(
          msg.requestId,
          msg.chatId,
          msg.message,
          (msg as any).options,
        );
        break;
      case "chat_update_message":
        this.handleChatUpdateMessage(
          msg.requestId,
          msg.chatId,
          msg.messageId,
          msg.patch
        );
        break;
      case "chat_delete_message":
        this.handleChatDeleteMessage(msg.requestId, msg.chatId, msg.messageId);
        break;
      case "chat_set_message_hidden":
        this.handleChatSetMessageHidden(msg.requestId, msg.chatId, msg.messageId, msg.hidden);
        break;
      case "chat_set_messages_hidden":
        this.handleChatSetMessagesHidden(msg.requestId, msg.chatId, msg.messageIds, msg.hidden);
        break;
      case "chat_is_message_hidden":
        this.handleChatIsMessageHidden(msg.requestId, msg.chatId, msg.messageId);
        break;
      case "events_track":
        this.handleEventsTrack(msg.requestId, msg.eventName, msg.payload, msg.options);
        break;
      case "events_query":
        this.handleEventsQuery(msg.requestId, msg.filter);
        break;
      case "events_replay":
        this.handleEventsQuery(msg.requestId, msg.filter);
        break;
      case "events_get_latest_state":
        this.handleEventsGetLatestState(msg.requestId, msg.keys);
        break;
      case "cors_request":
        this.handleCorsRequest(msg.requestId, msg.url, msg.options);
        break;
      case "register_context_handler":
        this.handleRegisterContextHandler(msg.priority, (msg as { timeoutMs?: number }).timeoutMs, 'required' in msg && msg.required === true);
        break;
      case "context_handler_result":
        if ('error' in msg && typeof msg.error === 'string') {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else this.resolveRequest(msg.requestId, msg.context);
        break;
      case "register_message_content_processor":
        this.handleRegisterMessageContentProcessor(msg.priority);
        break;
      case "message_content_processor_result":
        this.resolveRequest(msg.requestId, msg.result);
        break;
      case "register_macro_interceptor":
        this.handleRegisterMacroInterceptor(msg.priority, (msg as { handlesOwnedSources?: boolean }).handlesOwnedSources);
        break;
      case "macro_interceptor_result":
      case "world_info_interceptor_result":
        if ("error" in msg && typeof msg.error === "string") {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else {
          this.resolveRequest(msg.requestId, msg.result);
        }
        break;
      case "register_world_info_interceptor":
        this.handleRegisterWorldInfoInterceptor(msg.priority);
        break;
      case "tool_invocation_result":
        if (msg.error) {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else {
          this.resolveRequest(msg.requestId, msg.result ?? "");
        }
        break;
      case "macro_result":
        if (msg.error) {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else {
          this.resolveRequest(msg.requestId, msg.result ?? "");
        }
        break;
      case "frontend_message": {
        const rpcParticipant = this.resolveSharedRpcParticipant(msg.rpcAccountScopeId);
        if (msg.rpcAccountScopeId !== undefined && !rpcParticipant) break;
        const rpcUserId = this.getDelegatedSharedRpcScope()?.userId ?? rpcParticipant?.userId;
        // User-scoped extensions can only ever target their installer; the
        // worker-supplied userId is ignored to prevent cross-user delivery.
        // Operator-scoped extensions may pass an explicit userId to route the
        // message when replying outside a Shared RPC callback.
        const targetUserId =
          rpcUserId ?? (this.installScope === "user"
            ? this.installedByUserId ?? undefined
            : typeof msg.userId === "string" && msg.userId.length > 0
              ? msg.userId
              : undefined);
        const frontendSessionId = 'frontendSessionId' in msg ? msg.frontendSessionId : undefined;
        if (frontendSessionId) {
          const delivered = targetUserId && sendToFrontendSession(targetUserId, frontendSessionId, {
            event: EventType.SPINDLE_FRONTEND_MSG, timestamp: Date.now(),
            payload: { extensionId: this.extensionId, identifier: this.manifest.identifier, data: msg.payload },
          });
          if (!delivered && targetUserId) this.postToWorker({ type: 'event', event: EventType.FRONTEND_SESSION_CLOSED,
            userId: targetUserId, payload: { frontendSessionId } }, rpcUserId);
          break;
        }
        eventBus.emit(
          EventType.SPINDLE_FRONTEND_MSG,
          {
            extensionId: this.extensionId,
            identifier: this.manifest.identifier,
            data: msg.payload,
          },
          targetUserId
        );
        break;
      }
      case "oauth_callback_result":
        if (msg.error) {
          this.rejectRequest(msg.requestId, new Error(msg.error));
        } else {
          this.resolveRequest(msg.requestId, { html: msg.html });
        }
        break;
      case "create_oauth_state":
        this.handleCreateOAuthState(msg.requestId);
        break;
      // ─── Characters (gated: "characters") ─────────────────────────────
      case "characters_list":
        this.contentApi.handleCharactersList(
          msg.requestId,
          msg.limit,
          msg.offset,
          msg.userId,
          msg.search,
          msg.includeSystem,
        );
        break;
      case "characters_get":
        this.contentApi.handleCharactersGet(msg.requestId, msg.characterId, msg.userId);
        break;
      case "characters_get_gallery":
        this.contentApi.handleCharactersGetGallery(msg.requestId, msg.characterId, msg.userId);
        break;
      case "characters_add_to_gallery":
        this.contentApi.handleCharactersAddToGallery(msg.requestId, msg.characterId, msg.input, msg.userId);
        break;
      case "characters_create":
        this.contentApi.handleCharactersCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "characters_set_avatar":
        this.contentApi.handleCharactersSetAvatar(msg.requestId, msg.characterId, msg.avatar, msg.userId);
        break;
      case "characters_update":
        this.contentApi.handleCharactersUpdate(msg.requestId, msg.characterId, msg.input, msg.userId);
        break;
      case "characters_delete":
        this.contentApi.handleCharactersDelete(msg.requestId, msg.characterId, msg.userId);
        break;
      // ─── Chats (gated: "chats") ───────────────────────────────────────
      case "chats_list":
        this.contentApi.handleChatsList(msg.requestId, msg.characterId, msg.limit, msg.offset, msg.userId);
        break;
      case "chats_get":
        this.contentApi.handleChatsGet(msg.requestId, msg.chatId, msg.userId);
        break;
      case "chats_get_active":
        this.contentApi.handleChatsGetActive(msg.requestId, msg.userId);
        break;
      case "chats_update":
        this.contentApi.handleChatsUpdate(msg.requestId, msg.chatId, msg.input, msg.userId);
        break;
      case "chats_compare_metadata":
        this.contentApi.handleChatsCompareAndSetMetadata(msg.requestId, msg.chatId, msg.input, msg.userId);
        break;
      case "chats_delete":
        this.contentApi.handleChatsDelete(msg.requestId, msg.chatId, msg.userId);
        break;
      // ─── Chat Memories (gated: "chats") ──────────────────────────────
      case "chats_get_memories":
        this.memoryApi.handleChatsGetMemories(msg.requestId, msg.chatId, msg.topK, msg.userId);
        break;
      // ─── Memory Cortex & Long-Term Chat Memory (gated: "memories") ───
      case "memories_config_get":
        this.memoryApi.handleMemoriesConfigGet(msg.requestId, msg.userId);
        break;
      case "memories_config_put":
        this.memoryApi.handleMemoriesConfigPut(msg.requestId, msg.patch, msg.userId);
        break;
      case "memories_query_cortex":
        this.memoryApi.handleMemoriesQueryCortex(msg.requestId, msg.query);
        break;
      case "memories_query_linked":
        this.memoryApi.handleMemoriesQueryLinked(msg.requestId, msg.chatId, msg.queryText, msg.userId);
        break;
      case "memories_get_cached":
        this.memoryApi.handleMemoriesGetCached(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_get_cached_linked":
        this.memoryApi.handleMemoriesGetCachedLinked(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_invalidate_cache":
        this.memoryApi.handleMemoriesInvalidateCache(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_invalidate_linked_cache":
        this.memoryApi.handleMemoriesInvalidateLinkedCache(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_entities_list":
        this.memoryApi.handleMemoriesEntitiesList(msg.requestId, msg.chatId, msg.activeOnly, msg.limit, msg.userId);
        break;
      case "memories_entities_get":
        this.memoryApi.handleMemoriesEntitiesGet(msg.requestId, msg.entityId, msg.userId);
        break;
      case "memories_entities_find_by_name":
        this.memoryApi.handleMemoriesEntitiesFindByName(msg.requestId, msg.chatId, msg.name, msg.userId);
        break;
      case "memories_entities_upsert":
        this.memoryApi.handleMemoriesEntitiesUpsert(msg.requestId, msg.chatId, msg.entity, msg.chunkId ?? null, msg.createdAt, msg.userId);
        break;
      case "memories_entities_update_status":
        this.memoryApi.handleMemoriesEntitiesUpdateStatus(msg.requestId, msg.entityId, msg.patch, msg.userId);
        break;
      case "memories_entities_add_facts":
        this.memoryApi.handleMemoriesEntitiesAddFacts(msg.requestId, msg.entityId, msg.facts, msg.userId);
        break;
      case "memories_entities_get_facts":
        this.memoryApi.handleMemoriesEntitiesGetFacts(msg.requestId, msg.entityId, msg.userId);
        break;
      case "memories_entities_update_emotional_valence":
        this.memoryApi.handleMemoriesEntitiesUpdateEmotionalValence(msg.requestId, msg.entityId, msg.valence, msg.userId);
        break;
      case "memories_relations_list":
        this.memoryApi.handleMemoriesRelationsList(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_relations_list_all":
        this.memoryApi.handleMemoriesRelationsListAll(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_relations_for_entity":
        this.memoryApi.handleMemoriesRelationsForEntity(msg.requestId, msg.chatId, msg.entityId, msg.userId);
        break;
      case "memories_relations_for_entities":
        this.memoryApi.handleMemoriesRelationsForEntities(msg.requestId, msg.chatId, msg.entityIds, msg.limit, msg.userId);
        break;
      case "memories_relations_upsert":
        this.memoryApi.handleMemoriesRelationsUpsert(msg.requestId, msg.chatId, msg.relation, msg.chunkId ?? null, msg.userId);
        break;
      case "memories_consolidations_list":
        this.memoryApi.handleMemoriesConsolidationsList(msg.requestId, msg.chatId, msg.tier, msg.userId);
        break;
      case "memories_consolidations_latest_arc":
        this.memoryApi.handleMemoriesConsolidationsLatestArc(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_consolidations_run":
        this.memoryApi.handleMemoriesConsolidationsRun(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_salience_get":
        this.memoryApi.handleMemoriesSalienceGet(msg.requestId, msg.chatId, msg.limit, msg.offset, msg.userId);
        break;
      case "memories_vaults_list":
        this.memoryApi.handleMemoriesVaultsList(msg.requestId, msg.userId);
        break;
      case "memories_vaults_get":
        this.memoryApi.handleMemoriesVaultsGet(msg.requestId, msg.vaultId, msg.userId);
        break;
      case "memories_vaults_get_chunks":
        this.memoryApi.handleMemoriesVaultsGetChunks(msg.requestId, msg.vaultId, msg.userId);
        break;
      case "memories_vaults_create":
        this.memoryApi.handleMemoriesVaultsCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "memories_vaults_rename":
        this.memoryApi.handleMemoriesVaultsRename(msg.requestId, msg.vaultId, msg.name, msg.userId);
        break;
      case "memories_vaults_delete":
        this.memoryApi.handleMemoriesVaultsDelete(msg.requestId, msg.vaultId, msg.userId);
        break;
      case "memories_vaults_reindex":
        this.memoryApi.handleMemoriesVaultsReindex(msg.requestId, msg.vaultId, msg.userId);
        break;
      case "memories_links_list":
        this.memoryApi.handleMemoriesLinksList(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_links_attach":
        this.memoryApi.handleMemoriesLinksAttach(msg.requestId, msg.input, msg.userId);
        break;
      case "memories_links_remove":
        this.memoryApi.handleMemoriesLinksRemove(msg.requestId, msg.chatId, msg.linkId, msg.userId);
        break;
      case "memories_links_toggle":
        this.memoryApi.handleMemoriesLinksToggle(msg.requestId, msg.chatId, msg.linkId, msg.enabled, msg.userId);
        break;
      case "memories_chat_chunks_list":
        this.memoryApi.handleMemoriesChatChunksList(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_chat_memory_get":
        this.memoryApi.handleMemoriesChatMemoryGet(msg.requestId, msg.chatId, msg.topK, msg.userId);
        break;
      case "memories_chat_memory_warm":
        this.memoryApi.handleMemoriesChatMemoryWarm(msg.requestId, msg.chatId, msg.force, msg.userId);
        break;
      case "memories_chat_memory_invalidate":
        this.memoryApi.handleMemoriesChatMemoryInvalidate(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_stats_usage":
        this.memoryApi.handleMemoriesStatsUsage(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_stats_ingestion_status":
        this.memoryApi.handleMemoriesStatsIngestionStatus(msg.requestId, msg.chatId, msg.userId);
        break;
      case "memories_stats_ingestion_telemetry":
        this.memoryApi.handleMemoriesStatsIngestionTelemetry(msg.requestId, msg.chatId, msg.userId);
        break;
      // ─── World Books (gated: "world_books") ──────────────────────────
      case "world_books_list":
        this.contentApi.handleWorldBooksList(msg.requestId, msg.limit, msg.offset, msg.userId);
        break;
      case "world_books_get":
        this.contentApi.handleWorldBooksGet(msg.requestId, msg.worldBookId, msg.userId);
        break;
      case "world_books_create":
        this.contentApi.handleWorldBooksCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "world_books_update":
        this.contentApi.handleWorldBooksUpdate(msg.requestId, msg.worldBookId, msg.input, msg.userId);
        break;
      case "world_books_delete":
        this.contentApi.handleWorldBooksDelete(msg.requestId, msg.worldBookId, msg.userId);
        break;
      // ─── World Book Entries (gated: "world_books") ────────────────────
      case "world_book_entries_list":
        this.contentApi.handleWorldBookEntriesList(msg.requestId, msg.worldBookId, msg.limit, msg.offset, msg.userId);
        break;
      case "world_book_entries_get":
        this.contentApi.handleWorldBookEntriesGet(msg.requestId, msg.entryId, msg.userId);
        break;
      case "world_book_entries_create":
        this.contentApi.handleWorldBookEntriesCreate(msg.requestId, msg.worldBookId, msg.input, msg.userId);
        break;
      case "world_book_entries_update":
        this.contentApi.handleWorldBookEntriesUpdate(msg.requestId, msg.entryId, msg.input, msg.userId);
        break;
      case "world_books_entry_set_extension":
        this.contentApi.handleEntityExtensionSet(
          msg.requestId,
          msg.entity,
          msg.entityId,
          msg.namespace,
          msg.value,
          msg.userId,
        );
        break;
      case "world_book_entries_delete":
        this.contentApi.handleWorldBookEntriesDelete(msg.requestId, msg.entryId, msg.userId);
        break;
      // ─── Activated World Info (gated: "world_books") ─────────────────
      case "world_books_resolve_for_chat":
        this.contentApi.handleWorldBooksResolveForChat(msg.requestId, msg.chatId, msg.reserveTokens, msg.userId);
        break;
      case "world_books_get_activated":
        this.contentApi.handleWorldBooksGetActivated(msg.requestId, msg.chatId, msg.userId);
        break;
      // ─── Global World Books (gated: "world_books") ───────────────────
      case "world_books_get_global":
        this.contentApi.handleWorldBooksGetGlobal(msg.requestId, msg.userId);
        break;
      case "world_books_set_global":
        this.contentApi.handleWorldBooksSetGlobal(msg.requestId, msg.worldBookIds, msg.userId);
        break;
      case "world_books_activate_global":
        this.contentApi.handleWorldBooksActivateGlobal(msg.requestId, msg.worldBookId, msg.userId);
        break;
      case "world_books_deactivate_global":
        this.contentApi.handleWorldBooksDeactivateGlobal(msg.requestId, msg.worldBookId, msg.userId);
        break;
      // ─── Regex Scripts (gated: "regex_scripts") ──────────────────────
      case "regex_scripts_list":
        this.contentApi.handleRegexScriptsList(
          msg.requestId,
          msg.scope,
          msg.scopeId,
          msg.target,
          msg.limit,
          msg.offset,
          msg.userId,
        );
        break;
      case "regex_scripts_get":
        this.contentApi.handleRegexScriptsGet(msg.requestId, msg.scriptId, msg.userId);
        break;
      case "regex_scripts_prepare_activation_patterns":
        this.contentApi.handleRegexScriptsPrepareActivationPatterns(msg.requestId, msg.options);
        break;
      case "regex_scripts_get_active":
        this.contentApi.handleRegexScriptsGetActive(
          msg.requestId,
          msg.target,
          msg.characterId,
          msg.chatId,
          msg.userId,
        );
        break;
      case "regex_scripts_create":
        this.contentApi.handleRegexScriptsCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "regex_scripts_update":
        this.contentApi.handleRegexScriptsUpdate(msg.requestId, msg.scriptId, msg.input, msg.userId);
        break;
      case "regex_scripts_delete":
        this.contentApi.handleRegexScriptsDelete(msg.requestId, msg.scriptId, msg.userId);
        break;
      // ─── Databanks (gated: "databanks") ─────────────────────────────
      case "databanks_list":
        this.contentApi.handleDatabanksList(msg.requestId, msg.limit, msg.offset, msg.scope, msg.scopeId, msg.userId);
        break;
      case "databanks_get":
        this.contentApi.handleDatabanksGet(msg.requestId, msg.databankId, msg.userId);
        break;
      case "databanks_create":
        this.contentApi.handleDatabanksCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "databanks_update":
        this.contentApi.handleDatabanksUpdate(msg.requestId, msg.databankId, msg.input, msg.userId);
        break;
      case "databanks_delete":
        this.contentApi.handleDatabanksDelete(msg.requestId, msg.databankId, msg.userId);
        break;
      // ─── Databank Documents (gated: "databanks") ───────────────────
      case "databank_documents_list":
        this.contentApi.handleDatabankDocumentsList(msg.requestId, msg.databankId, msg.limit, msg.offset, msg.userId);
        break;
      case "databank_documents_get":
        this.contentApi.handleDatabankDocumentsGet(msg.requestId, msg.documentId, msg.userId);
        break;
      case "databank_documents_create":
        this.contentApi.handleDatabankDocumentsCreate(msg.requestId, msg.databankId, msg.input, msg.userId);
        break;
      case "databank_documents_update":
        this.contentApi.handleDatabankDocumentsUpdate(msg.requestId, msg.documentId, msg.input, msg.userId);
        break;
      case "databank_documents_delete":
        this.contentApi.handleDatabankDocumentsDelete(msg.requestId, msg.documentId, msg.userId);
        break;
      case "databank_documents_get_content":
        this.contentApi.handleDatabankDocumentsGetContent(msg.requestId, msg.documentId, msg.userId);
        break;
      case "databank_documents_reprocess":
        this.contentApi.handleDatabankDocumentsReprocess(msg.requestId, msg.documentId, msg.userId);
        break;
      // ─── Images (gated: "images") ──────────────────────────────────────
      case "images_list":
        this.contentApi.handleImagesList(
          msg.requestId,
          msg.limit,
          msg.offset,
          msg.specificity,
          msg.onlyOwned,
          msg.characterId,
          msg.chatId,
          msg.userId,
        );
        break;
      case "images_read_binary":
        void this.contentApi.handleImagesReadBinary(msg.requestId, msg.imageId, msg.userId);
        break;
      case "images_get":
        this.contentApi.handleImagesGet(
          msg.requestId,
          msg.imageId,
          msg.specificity,
          msg.onlyOwned,
          msg.characterId,
          msg.chatId,
          msg.userId,
        );
        break;
      case "images_upload":
        this.contentApi.handleImagesUpload(msg.requestId, msg.input, msg.userId);
        break;
      case "images_upload_many":
        this.contentApi.handleImagesUploadMany(msg.requestId, msg.items, msg.userId, msg.concurrency);
        break;
      case "images_upload_from_data_url":
        this.contentApi.handleImagesUploadFromDataUrl(
          msg.requestId,
          msg.dataUrl,
          msg.originalFilename,
          msg.owner_character_id,
          msg.owner_chat_id,
          "skip_thumbnail_processing" in msg ? msg.skip_thumbnail_processing : undefined,
          msg.userId,
        );
        break;
      case "images_delete":
        this.contentApi.handleImagesDelete(msg.requestId, msg.imageId, msg.userId);
        break;
      case "images_delete_many":
        this.contentApi.handleImagesDeleteMany(msg.requestId, msg.imageIds, msg.userId);
        break;
      case "media_audio_convert":
        this.contentApi.handleMediaAudioConvert(msg.requestId, msg.input);
        break;
      case "media_video_convert":
        this.contentApi.handleMediaVideoConvert(msg.requestId, msg.input);
        break;
      case "media_video_transcode":
        this.contentApi.handleMediaVideoTranscode(msg.requestId, msg.input);
        break;
      case "media_video_remove_audio":
        this.contentApi.handleMediaVideoRemoveAudio(msg.requestId, msg.input);
        break;
      case "media_video_add_audio":
        this.contentApi.handleMediaVideoAddAudio(msg.requestId, msg.input);
        break;
      case "media_video_from_image_audio":
        this.contentApi.handleMediaVideoFromImageAudio(msg.requestId, msg.input);
        break;
      // ─── Personas (gated: "personas") ──────────────────────────────────
      case "personas_list":
        this.contentApi.handlePersonasList(msg.requestId, msg.limit, msg.offset, msg.userId);
        break;
      case "personas_get":
        this.contentApi.handlePersonasGet(msg.requestId, msg.personaId, msg.userId);
        break;
      case "personas_get_default":
        this.contentApi.handlePersonasGetDefault(msg.requestId, msg.userId);
        break;
      case "personas_get_active":
        this.contentApi.handlePersonasGetActive(msg.requestId, msg.userId);
        break;
      case "personas_create":
        this.contentApi.handlePersonasCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "personas_update":
        this.contentApi.handlePersonasUpdate(msg.requestId, msg.personaId, msg.input, msg.userId);
        break;
      case "personas_delete":
        this.contentApi.handlePersonasDelete(msg.requestId, msg.personaId, msg.userId);
        break;
      case "personas_switch":
        this.contentApi.handlePersonasSwitch(msg.requestId, msg.personaId, msg.userId);
        break;
      case "personas_get_world_book":
        this.contentApi.handlePersonasGetWorldBook(msg.requestId, msg.personaId, msg.userId);
        break;
      // ─── Global Add-ons (gated: "personas") ─────────────────────────
      case "global_addons_list":
        this.contentApi.handleGlobalAddonsList(msg.requestId, msg.limit, msg.offset, msg.userId);
        break;
      case "global_addons_get":
        this.contentApi.handleGlobalAddonsGet(msg.requestId, msg.addonId, msg.userId);
        break;
      case "global_addons_update":
        this.contentApi.handleGlobalAddonsUpdate(msg.requestId, msg.addonId, msg.input, msg.userId);
        break;
      // ─── Council (free tier, read-only) ─────────────────────────────
      case "council_get_settings":
        this.presentationApi.handleCouncilGetSettings(msg.requestId, msg.userId);
        break;
      case "council_get_members":
        this.presentationApi.handleCouncilGetMembers(msg.requestId, msg.userId);
        break;
      case "council_get_available_lumia_items":
        this.presentationApi.handleCouncilGetAvailableLumiaItems(msg.requestId, msg.userId);
        break;
      // ─── Lumia DLC (free tier, read-only) ───────────────────────────
      case "dlc_get_catalog":
        this.presentationApi.handleDlcGetCatalog(msg.requestId, msg.userId);
        break;
      // ─── Toast (free tier) ────────────────────────────────────────────
      case "toast_show":
        this.interactionApi.handleToastShow(
          msg.toastType,
          msg.message,
          msg.title,
          msg.duration,
          "userId" in msg ? msg.userId : undefined,
        );
        break;
      case "log":
        this.handleLog(msg.level, msg.message);
        break;
      case "prompt_regex_set_owned":
        setPromptRegexOwnedChats(this.extensionId, msg.chatIds);
        break;
      // ─── Commands (free tier) ─────────────────────────────────────────
      case "commands_register":
        this.interactionApi.handleCommandsRegister(msg.commands);
        break;
      case "commands_unregister":
        this.interactionApi.handleCommandsUnregister(msg.commandIds);
        break;
      // ─── UI Automation (free tier) ────────────────────────────────────
      case "ui_get_drawer_tabs":
        this.presentationApi.handleUIGetDrawerTabs(msg.requestId, msg.userId);
        break;
      case "ui_get_settings_tabs":
        this.presentationApi.handleUIGetSettingsTabs(msg.requestId, msg.userId);
        break;
      case "ui_navigate":
        this.presentationApi.handleUINavigate(msg.requestId, msg.action, msg.tabId, msg.viewId, msg.userId);
        break;
      // ─── UUID Generation (free tier) ─────────────────────────────────
      case "uuid_generate":
        this.handleUUIDGenerate(msg.requestId, msg.version);
        break;
      // ─── Version (free tier) ─────────────────────────────────────────
      case "version_get_backend":
        this.handleVersionGetBackend(msg.requestId);
        break;
      case "version_get_frontend":
        this.handleVersionGetFrontend(msg.requestId);
        break;
      case "version_get_commit":
        this.handleVersionGetCommit(msg.requestId);
        break;
      case "version_get_branch":
        this.handleVersionGetBranch(msg.requestId);
        break;
      case "version_get_info":
        this.handleVersionGetInfo(msg.requestId);
        break;
      // ─── Token Counting (free tier) ───────────────────────────────────
      case "tokens_count_text":
        this.handleTokensCountText(msg.requestId, msg.text, msg.model, msg.modelSource, msg.userId);
        break;
      case "tokens_count_text_batch":
        this.handleTokensCountTextBatch(msg.requestId, msg.texts, msg.model, msg.modelSource, msg.userId);
        break;
      case "spindle_batch":
        this.contentApi.handleSpindleBatch(msg.requestId, msg.ops, msg.options, msg.userId);
        break;
      case "tokens_count_messages":
        this.handleTokensCountMessages(msg.requestId, msg.messages, msg.model, msg.modelSource, msg.userId);
        break;
      case "tokens_count_chat":
        this.handleTokensCountChat(msg.requestId, msg.chatId, msg.model, msg.modelSource, msg.userId);
        break;
      // ─── Resumable uploads (free tier) ────────────────────────────────
      case "uploads_get":
        this.handleUploadsGet(msg.requestId, msg.uploadId, msg.userId);
        break;
      case "uploads_read_chunk":
        this.handleUploadsReadChunk(msg.requestId, msg.uploadId, msg.offset, msg.userId);
        break;
      case "uploads_delete":
        this.handleUploadsDelete(msg.requestId, msg.uploadId, msg.userId);
        break;
      // ─── Push Notifications (gated: "push_notification") ──────────────
      case "live_activity":
        void this.presentationApi.handleLiveActivity(msg);
        break;
      case "push_send":
        this.presentationApi.handlePushSend(msg.requestId, msg.title, msg.body, msg.tag, msg.url, msg.userId, msg.icon, msg.rawTitle, msg.image);
        break;
      case "push_get_status":
        this.presentationApi.handlePushGetStatus(msg.requestId, msg.userId);
        break;
      // ─── Web Search (gated: "web_search") ──────────────────────────────
      case "web_search_query":
        void this.presentationApi.handleWebSearchQuery(msg.requestId, msg.query, msg.count, msg.scrape, msg.userId);
        break;
      case "web_search_get_settings":
        void this.presentationApi.handleWebSearchGetSettings(msg.requestId, msg.userId);
        break;
      // ─── User Context (free tier — no permission needed) ────────────────
      case "user_is_visible":
        this.presentationApi.handleUserIsVisible(msg.requestId, msg.userId);
        break;
      case "user_get_role":
        this.presentationApi.handleUserGetRole(msg.requestId, msg.userId);
        break;
      // ─── Text Editor (free tier — no permission needed) ─────────────────
      case "text_editor_open":
        this.presentationApi.handleTextEditorOpen(msg.requestId, msg.title, msg.value, msg.placeholder, msg.userId);
        break;
      // ─── Modal (free tier — no permission needed) ─────────────────────
      case "modal_open":
        this.presentationApi.handleModalOpen(msg.requestId, msg.title, msg.items, msg.width, msg.maxHeight, msg.persistent, msg.userId, (msg as any).modalRequestId);
        break;
      case "modal_close":
        this.presentationApi.handleModalClose(msg.requestId, msg.openRequestId, msg.userId);
        break;
      case "confirm_open":
        this.presentationApi.handleConfirmOpen(msg.requestId, msg.title, msg.message, msg.variant, msg.confirmLabel, msg.cancelLabel, msg.userId);
        break;
      case "input_prompt_open":
        this.presentationApi.handleInputPromptOpen(msg.requestId, msg.title, msg.message, msg.placeholder, msg.defaultValue, msg.submitLabel, msg.cancelLabel, msg.multiline, msg.userId);
        break;
      // ─── Frontend Process Lifecycle (free tier) ───────────────────────
      case "frontend_process_spawn":
        this.processApi.handleFrontendProcessSpawn(msg.requestId, msg.options);
        break;
      case "frontend_process_list":
        this.processApi.handleFrontendProcessList(msg.requestId, msg.filter);
        break;
      case "frontend_process_get":
        this.processApi.handleFrontendProcessGet(msg.requestId, msg.processId);
        break;
      case "frontend_process_stop":
        this.processApi.handleFrontendProcessStop(msg.requestId, msg.processId, msg.options);
        break;
      case "frontend_process_send":
        this.processApi.handleFrontendProcessSend(msg.processId, msg.payload, msg.userId);
        break;
      case "backend_process_spawn":
        void this.processApi.handleBackendProcessSpawn(msg.requestId, msg.options);
        break;
      case "backend_process_list":
        this.processApi.handleBackendProcessList(msg.requestId, msg.filter);
        break;
      case "backend_process_get":
        this.processApi.handleBackendProcessGet(msg.requestId, msg.processId);
        break;
      case "backend_process_stop":
        this.processApi.handleBackendProcessStop(msg.requestId, msg.processId, msg.options);
        break;
      case "backend_process_send":
        this.processApi.handleBackendProcessSend(msg.processId, msg.payload, msg.userId);
        break;
      case "native_runner_start":
      case "native_runner_call":
      case "native_runner_stop":
        void this.nativeRunners.handle(msg).then(
          result => this.postToWorker({ type: "response", requestId: msg.requestId, result }),
          (error: Error) => this.postToWorker({ type: "response", requestId: msg.requestId, error: error.message }),
        );
        break;
      // ─── Macro Resolution (free tier — no permission needed) ────────────
      case "macros_resolve":
        this.handleMacrosResolve(
          msg.requestId,
          msg.template,
          msg.chatId,
          msg.characterId,
          msg.userId,
          (msg as any).commit !== false,
        );
        break;
      // ─── Image Generation (gated: "image_gen") ─────────────────────────
      case "image_gen_generate":
        void this.imageGenApi.handleGenerate(msg.requestId, msg.input);
        break;
      case "image_gen_generate_native":
        void this.imageGenApi.handleGenerateNative(msg.requestId, msg.input);
        break;
      case "image_gen_prompt_presets":
        this.imageGenApi.handlePromptPresets(msg.requestId, msg.userId);
        break;
      case "image_gen_cancel_native":
        this.imageGenApi.handleCancelNative(msg.requestId, msg.jobId, msg.userId);
        break;
      case "image_gen_providers":
        this.imageGenApi.handleProviders(msg.requestId);
        break;
      case "image_gen_connections_list":
        this.imageGenApi.handleConnectionsList(msg.requestId, msg.userId);
        break;
      case "image_gen_connections_get":
        this.imageGenApi.handleConnectionsGet(msg.requestId, msg.connectionId, msg.userId);
        break;
      case "image_gen_models":
        void this.imageGenApi.handleModels(msg.requestId, msg.connectionId, msg.userId);
        break;
      case "image_gen_generate_stream":
        void this.imageGenApi.handleGenerateStream(msg.requestId, msg.input);
        break;
      case "image_gen_cancel_stream":
        this.imageGenApi.cancelStream(msg.requestId);
        break;
      // ─── MCP servers (gated and user-scoped) ───────────────────────────
      case "mcp_servers_list":
        this.mcpApi.handleList(msg.requestId, msg.limit, msg.offset, msg.userId);
        break;
      case "mcp_servers_get":
        this.mcpApi.handleGet(msg.requestId, msg.serverId, msg.userId);
        break;
      case "mcp_servers_create":
        this.mcpApi.handleCreate(msg.requestId, msg.input, msg.userId);
        break;
      case "mcp_servers_connect":
        this.mcpApi.handleConnect(msg.requestId, msg.serverId, msg.userId);
        break;
      case "mcp_servers_status":
        this.mcpApi.handleStatus(msg.requestId, msg.serverId, msg.userId);
        break;
      case "mcp_tools_list":
        this.mcpApi.handleListTools(msg.requestId, msg.serverId, msg.userId);
        break;
      case "mcp_tools_call":
        this.mcpApi.handleCallTool(msg.requestId, msg.serverId, msg.toolName, msg.args, msg.timeoutMs, msg.userId);
        break;
      // ─── Chat style mode (gated: "app_manipulation") ────────────────────
      case "chat_set_style_mode":
        this.presentationApi.handleChatSetStyleMode(msg.requestId, msg.chatId, msg.mode, msg.userId);
        break;
      // ─── Theme (gated: "app_manipulation") ──────────────────────────────
      case "theme_authoring":
        void this.themeAuthoringApi.handle(msg);
        break;
      case "theme_references":
        void handleThemeReferences(msg, message => this.postToWorker(message));
        break;
      case "theme_apply":
        this.presentationApi.handleThemeApply(msg.requestId, msg.overrides, msg.userId);
        break;
      case "theme_apply_palette":
        this.presentationApi.handleThemeApplyPalette((msg as any).requestId, (msg as any).palette, (msg as any).userId);
        break;
      case "theme_clear":
        this.presentationApi.handleThemeClear(msg.requestId, msg.userId);
        break;
      case "theme_get_current":
        this.presentationApi.handleThemeGetCurrent(msg.requestId, msg.userId);
        break;
      case "color_extract":
        this.presentationApi.handleColorExtract(msg.requestId, msg.imageId, msg.userId);
        break;
      case "theme_generate_variables":
        this.presentationApi.handleThemeGenerateVariables(msg.requestId, msg.config);
        break;
      case "provider_register":
        this.handleProviderRegister(msg);
        break;
      case "provider_unregister":
        this.handleProviderUnregister(msg);
        break;
      case "provider_result":
        providerRegistry.handleProviderResult(msg, {
          installationId: this.extensionId,
          installScope: this.installScope,
          installedByUserId: this.installedByUserId,
        });
        break;
      default:
        // Fail fast for unrecognized message types so the worker's
        // await request(...) doesn't hang indefinitely.
        if ((msg as any).requestId) {
          this.postToWorker({
            type: "response",
            requestId: (msg as any).requestId,
            error: `Unrecognized message type: "${(msg as any).type}"`,
          });
        }
        break;
    }
  }

  // ─── Event subscription ──────────────────────────────────────────────

  private static readonly publicEvents: Readonly<Partial<Record<EventType, RuntimeSpindlePermission | null>>> = {
    [EventType.USER_LOGGED_OUT]: null,
    [EventType.FRONTEND_SESSION_CLOSED]: null,
    [EventType.CHAT_CHANGED]: null,
    [EventType.CHAT_SWITCHED]: null,
    [EventType.CHAT_CREATED]: "chats",
    [EventType.CHAT_DELETED]: "chats",
    [EventType.CHAT_FORKED]: "chats",
    [EventType.MESSAGE_SENT]: "chats",
    [EventType.MESSAGE_EDITED]: "chats",
    [EventType.MESSAGE_DELETED]: "chats",
    [EventType.MESSAGE_SWIPED]: "chats",
    [EventType.SWIPE_EDITED]: "chats",
    [EventType.CHARACTER_MESSAGE_RENDERED]: "chats",
    [EventType.USER_MESSAGE_RENDERED]: "chats",
    [EventType.GENERATION_STARTED]: "generation",
    [EventType.GENERATION_IN_PROGRESS]: "generation",
    [EventType.GENERATION_ENDED]: "generation",
    [EventType.GENERATION_STOPPED]: "generation",
    [EventType.STREAM_TOKEN_RECEIVED]: "generation",
    [EventType.CHARACTER_CREATED]: "characters",
    [EventType.CHARACTER_EDITED]: "characters",
    [EventType.CHARACTER_DELETED]: "characters",
    [EventType.CHARACTER_DUPLICATED]: "characters",
    [EventType.CHARACTER_LIBRARY_CHANGED]: "characters",
    [EventType.CHARACTER_AVATAR_CHANGED]: "characters",
    [EventType.EXPRESSION_CHANGED]: "characters",
    [EventType.PERSONA_CHANGED]: "personas",
    [EventType.SETTINGS_UPDATED]: null,
    [EventType.PRESET_CHANGED]: "presets",
    [EventType.PRESET_DELETED]: "presets",
    [EventType.CONNECTION_PROFILE_LOADED]: "generation",
    [EventType.MAIN_API_CHANGED]: "generation",
    [EventType.WORLD_INFO_ACTIVATED]: "world_books",
    [EventType.WORLD_BOOK_CHANGED]: "world_books",
    [EventType.WORLD_BOOK_DELETED]: "world_books",
    [EventType.WORLD_BOOK_LIBRARY_CHANGED]: "world_books",
    [EventType.WORLD_BOOK_ENTRY_CHANGED]: "world_books",
    [EventType.WORLD_BOOK_ENTRY_DELETED]: "world_books",
    [EventType.IMAGE_UPLOADED]: "images",
    [EventType.IMAGE_DELETED]: "images",
    [EventType.REGEX_SCRIPT_CHANGED]: "regex_scripts",
    [EventType.REGEX_SCRIPT_DELETED]: "regex_scripts",
    [EventType.SPINDLE_THEME_OVERRIDES]: "app_manipulation",
    [EventType.SPINDLE_CHAT_STYLE_MODE]: "app_manipulation",
    [EventType.SPINDLE_EXTENSION_LOADED]: null,
    [EventType.SPINDLE_EXTENSION_UNLOADED]: null,
    [EventType.SPINDLE_EXTENSION_ERROR]: null,
    [EventType.SPINDLE_RUNTIME_STATS]: null,
    [EventType.TOOL_INVOCATION]: "tools",
  };

  private sendPublicEvent(event: EventType, payload: unknown, userId?: string): void {
    const permission = WorkerHost.publicEvents[event];
    if (permission === undefined || (permission && !this.hasInstallationPermission(permission))) return;
    if (this.installScope === "user" && (!userId || !this.acceptsUserInvocation(userId))) return;
    const data = payload as { extensionId?: string; chatId?: string | null; chat?: { id?: string }; key?: string; value?: unknown } | null;
    switch (event) {
      case EventType.SPINDLE_EXTENSION_LOADED:
      case EventType.SPINDLE_EXTENSION_UNLOADED:
      case EventType.SPINDLE_EXTENSION_ERROR:
      case EventType.SPINDLE_RUNTIME_STATS:
      case EventType.TOOL_INVOCATION:
        if (data?.extensionId !== this.extensionId) return;
        break;
      case EventType.CHAT_SWITCHED:
      case EventType.CHAT_CHANGED:
        payload = { chatId: data?.chatId ?? data?.chat?.id ?? null };
        break;
      case EventType.SETTINGS_UPDATED:
        if (data?.key !== "activeChatId") return;
        payload = { key: data.key, value: typeof data.value === "string" ? data.value : null };
        break;
    }
    this.postToWorker({ type: "event", event, payload, userId }, userId);
  }

  private handleSubscribeEvent(event: string): void {
    if (this.getDelegatedSharedRpcScope()) return;
    if (!Object.hasOwn(WorkerHost.publicEvents, event)) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] Event unavailable to extensions: ${event}`
      );
      return;
    }

    const eventType = event as EventType;
    const permission = WorkerHost.publicEvents[eventType];
    if (permission && !this.hasPermission(permission)) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] ${permission} permission required for event: ${event}`
      );
      this.postToWorker({
        type: "permission_denied",
        permission,
        operation: `subscribe_event:${event}`,
      });
      return;
    }

    // Clean up any existing subscription for this event before adding a new one
    const existing = this.eventUnsubscribers.get(event);
    if (existing) {
      existing();
    }

    const unsub = eventBus.on(eventType, (msg) => this.sendPublicEvent(eventType, msg.payload, msg.userId));
    this.eventUnsubscribers.set(event, unsub);

    const queued = this.pendingEventReplays.get(event);
    if (queued) {
      this.pendingEventReplays.delete(event);
      const freshAfter = Date.now() - WorkerHost.EVENT_REPLAY_TTL_MS;
      for (const replay of queued) {
        if (replay.queuedAt < freshAfter) continue;
        this.sendPublicEvent(eventType, replay.payload, replay.userId);
      }
    }
  }

  /**
   * Deliver an event to the worker even though it fired before the worker
   * subscribed. Used on extension start to replay one-shot state such as the
   * open chat, which otherwise leaves a restarted extension blind until the
   * next real event. Posts immediately when already subscribed, else queues
   * until handleSubscribeEvent lands.
   */
  queueEventReplay(event: string, payload: unknown, userId: string): void {
    if (!Object.hasOwn(WorkerHost.publicEvents, event) || !this.acceptsUserInvocation(userId)) return;
    const permission = WorkerHost.publicEvents[event as EventType];
    if (permission && !this.hasInstallationPermission(permission)) return;
    if (this.eventUnsubscribers.has(event)) {
      this.sendPublicEvent(event as EventType, payload, userId);
      return;
    }
    const list = this.pendingEventReplays.get(event) ?? [];
    list.push({ payload, userId, queuedAt: Date.now() });
    this.pendingEventReplays.set(event, list);
  }

  private handleUnsubscribeEvent(event: string): void {
    if (this.getDelegatedSharedRpcScope()) return;
    const unsub = this.eventUnsubscribers.get(event);
    if (unsub) {
      unsub();
      this.eventUnsubscribers.delete(event);
    }
  }

  // ─── Macro registration ──────────────────────────────────────────────

  private projectMacroEnvironment(env: MacroEnv) {
    const readChats = this.hasInstallationPermission("chats");
    const readCharacters = this.hasInstallationPermission("characters");
    const readPersonas = this.hasInstallationPermission("personas");
    const readGeneration = this.hasInstallationPermission("generation");
    const readPresets = this.hasInstallationPermission("presets");
    const character = readCharacters ? { ...env.character } : { ...EMPTY_MACRO_ENV.character };
    const persona = readPersonas ? env.character : EMPTY_MACRO_ENV.character;
    character.persona = persona.persona;
    character.personaSubjectivePronoun = persona.personaSubjectivePronoun;
    character.personaObjectivePronoun = persona.personaObjectivePronoun;
    character.personaPossessivePronoun = persona.personaPossessivePronoun;
    character.personaPossessivePronounStandalone = persona.personaPossessivePronounStandalone;
    character.personaReflexivePronoun = persona.personaReflexivePronoun;
    if (!readChats) character.firstMessage = "";
    return {
      names: {
        ...(readChats && readCharacters ? env.names : EMPTY_MACRO_ENV.names),
        char: character.name,
        user: readPersonas ? env.names.user : EMPTY_MACRO_ENV.names.user,
        notChar: readPersonas ? env.names.notChar : EMPTY_MACRO_ENV.names.notChar,
        isNarrator: readPersonas ? env.names.isNarrator : EMPTY_MACRO_ENV.names.isNarrator,
      },
      character,
      chat: readChats ? env.chat : EMPTY_MACRO_ENV.chat,
      system: readGeneration ? env.system : EMPTY_MACRO_ENV.system,
      variables: {
        local: readGeneration ? Object.fromEntries(env.variables.local) : {},
        global: readChats ? Object.fromEntries(env.variables.global) : {},
        chat: readChats ? Object.fromEntries(env.variables.chat) : {},
      },
      dynamicMacros: readGeneration ? Object.fromEntries(Object.entries(env.dynamicMacros).filter(([, value]) => typeof value === "string")) : {},
      ...(readPresets ? { promptBlock: env.promptBlock } : {}),
      extra: {
        userId: env.extra.userId,
        ...(readChats ? { messages: env.extra.messages, authorsNote: env.extra.authorsNote, chatCreatedAt: env.extra.chatCreatedAt } : {}),
        ...(readCharacters ? { characterId: env.extra.characterId, characterTags: env.extra.characterTags } : {}),
        ...(readPersonas ? { personaAddonOutlets: env.extra.personaAddonOutlets } : {}),
        ...(readPresets && readGeneration ? {
          presetId: env.extra.presetId,
          promptVariables: env.extra.promptVariables,
          promptVariableDefaults: env.extra.promptVariableDefaults,
        } : {}),
        ...(readPresets && Object.hasOwn(env.extra.presetMetadata ?? {}, this.manifest.identifier)
          ? { presetMetadata: { [this.manifest.identifier]: env.extra.presetMetadata[this.manifest.identifier] } } : {}),
        ...(this.hasInstallationPermission("world_books") ? { activatedWorldInfoEntries: env.extra.activatedWorldInfoEntries } : {}),
      },
    };
  }

  private handleRegisterMacro(definition: any): void {
    const macroName = String(definition.name || "").trim();
    if (!macroName) return;

    const macroOrigin = { kind: "extension" as const, extensionId: this.extensionId };
    const registered = macroRegistry.registerMacro({
      name: macroName,
      category: definition.category || `extension:${this.manifest.identifier}`,
      description: definition.description || "",
      returnType: definition.returnType || "string",
      volatile: definition.volatile === true,
      args: Array.isArray(definition.args)
        ? definition.args.map((arg: any) => ({
            name: String(arg.name || "arg"),
            description: arg.description ? String(arg.description) : undefined,
            optional: arg.required === false,
          }))
        : undefined,
      handler: async (ctx) => {
        // Bail immediately if the worker is not running — avoids a 5s timeout
        // that would stall prompt assembly for every extension macro.
        if (!this.runtime) {
          console.debug("[Spindle:%s] Macro '%s' skipped: worker not running", this.manifest.identifier, macroName);
          return "";
        }

        const chatId = ctx?.env?.chat?.id;
        const scopedUserId = this.getScopedUserId();
        if (scopedUserId && (typeof chatId !== "string" || !chatId)) {
          return "";
        }
        const ownerUserId = typeof chatId === "string" && chatId ? this.getChatOwnerId(chatId) : null;
        if (typeof chatId === "string" && chatId) this.enforceScopedUser(ownerUserId);
        const callerUserId = typeof ctx.env.extra?.userId === "string" ? ctx.env.extra.userId : ownerUserId;

        // Push model: if the extension has pushed a cached value via
        // updateMacroValue(), return it immediately — no RPC roundtrip.
        const cached = this.macroValueCache.get(macroName);
        if (cached !== undefined) return cached;

        // Pull model (legacy): RPC to the worker and await response
        // Variable reads happen against a snapshot in the worker, outside the host fingerprint.
        if (ctx.env._fingerprint) ctx.env._fingerprint.cacheable = false;
        const requestId = uuidv4();
        return await new Promise<string>((resolvePromise) => {
          // Set up a one-time listener for the response
          const timeout = setTimeout(() => {
            this.pendingRequests.delete(requestId);
            console.warn("[Spindle:%s] Macro '%s' timed out after 5s", this.manifest.identifier, macroName);
            resolvePromise(`[Spindle:${this.manifest.identifier}] Macro timeout`);
          }, 5000);

          this.pendingRequests.set(requestId, {
            resolve: (val) => {
              clearTimeout(timeout);
              resolvePromise(String(val ?? ""));
            },
            reject: (err) => {
              clearTimeout(timeout);
              console.warn("[Spindle:%s] Macro '%s' rejected: %s", this.manifest.identifier, macroName, err);
              resolvePromise("");
            },
          });

          try {
            const safeEnv = this.projectMacroEnvironment(ctx.env);
            this.postToWorker({
              type: "event",
              event: `__macro_invoke__`,
              payload: {
                requestId,
                name: macroName,
                context: {
                  name: ctx.name,
                  args: ctx.args,
                  flags: ctx.flags,
                  commit: ctx.commit !== false,
                  chatId: safeEnv.chat.id || undefined,
                  isScoped: ctx.isScoped,
                  body: ctx.body,
                  offset: ctx.offset,
                  globalOffset: ctx.globalOffset,
                  env: safeEnv,
                },
              },
            }, callerUserId);
          } catch (err) {
            clearTimeout(timeout);
            this.pendingRequests.delete(requestId);
            console.warn("[Spindle:%s] Macro '%s' postToWorker failed: %s", this.manifest.identifier, macroName, err);
            // postMessage failure means the worker is dead — clean up to
            // prevent all subsequent extension macros from timing out (5s each).
            if (this.runtime) {
              console.warn("[Spindle:%s] Worker appears dead, cleaning up registrations", this.manifest.identifier);
              this.cleanup();
            }
            resolvePromise("");
          }
        });
      },
    }, macroOrigin);

    if (!registered) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] Cannot override macro owned by the system or another extension: ${macroName}`
      );
      return;
    }

    this.registeredMacroNames.add(macroName);
  }

  private handleUnregisterMacro(name: string): void {
    const macroName = String(name || "").trim();
    if (!macroName) return;
    macroRegistry.unregisterMacro(macroName, { kind: "extension", extensionId: this.extensionId });
    this.registeredMacroNames.delete(macroName);
    this.macroValueCache.delete(macroName);
  }

  private handleUpdateMacroValue(name: string, value: string): void {
    const macroName = String(name || "").trim();
    if (!macroName) return;
    this.macroValueCache.set(macroName, String(value ?? ""));
  }

  // ─── Interceptor registration ────────────────────────────────────────

  private handleRegisterInterceptor(
    registrationId: string,
    priority?: number,
    match?: InterceptorMatchDTO,
    required = false,
  ): void {
    if (!this.hasPermission("interceptor")) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] Interceptor permission not granted`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "interceptor",
        operation: "registerInterceptor",
      });
      return;
    }

    const scopedUserId = this.getScopedUserId();
    // Resolve per-run so user-level spindleSettings changes (and any future
    // hot-reloaded manifest changes) propagate without requiring the
    // extension to tear down and re-register its interceptor.
    const resolveTimeoutMs = () =>
      resolveInterceptorTimeout(
        this.manifest.interceptorTimeoutMs,
        this.getScopedUserId(),
      );

    this.interceptorUnregister?.();
    this.interceptorRegistrationId = registrationId;
    const unregister = interceptorPipeline.register({
      extensionId: this.extensionId,
      extensionName: this.manifest.name || this.manifest.identifier,
      userId: scopedUserId,
      priority: priority ?? 100,
      match,
      presetMetadataNamespace: this.manifest.identifier,
      resolveTimeoutMs,
      required,
      handler: async (messages, context, signal) => {
        if (this.interceptorUnregister !== unregister || !this.hasInstallationPermission("interceptor")) return { messages };
        signal?.throwIfAborted();
        const requestId = uuidv4();

        // Expose assembly-source membership explicitly on the DTO so extensions
        // can distinguish real chat turns and standalone World Info blocks
        // from other prompt material. Shallow-copy so the synthetic flags never
        // leak onto the outbound LLM payload.
        const messagesWithSourceFlags = messages.map((m) => {
          const llm = m as unknown as LlmMessage;
          const isChatHistory = promptAssemblySvc.isChatHistoryMessage(llm);
          const isWorldInfoEntry = promptAssemblySvc.isWorldInfoEntryMessage(llm);
          if (!isChatHistory && !isWorldInfoEntry) return m;
          const sourceMessageId = promptAssemblySvc.getSourceMessageId(llm);
          const sourceIndexInChat = promptAssemblySvc.getSourceIndexInChat(llm);
          return {
            ...m,
            ...(isChatHistory ? { __isChatHistory: true } : {}),
            ...(isWorldInfoEntry ? { __isWorldInfoEntry: true } : {}),
            ...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
            ...(sourceIndexInChat !== undefined ? { sourceIndexInChat } : {}),
          };
        });

        const interceptorContext =
          projectWorldInfoCaptureContext(
            projectPresetMetadataContext(context, this.manifest.identifier),
            this.extensionId,
          ) as unknown as Omit<InterceptorContextDTO, "signal">;
        this.activeInterceptorContexts.set(registrationId, interceptorContext);
        const abort = () => {
          const error = signal?.reason ?? new Error('Interceptor cancelled');
          this.rejectRequest(requestId, error);
          this.postToWorker({ type: 'intercept_abort', requestId, registrationId, reason: error instanceof Error ? error.message : String(error) });
        };
        return new Promise<InterceptorResult>((resolve, reject) => {
          this.pendingRequests.set(requestId, {
            resolve: (val) => resolve(val as InterceptorResult),
            reject,
            onRevoke: {
              permission: "interceptor",
              settle: () => {
                resolve({ messages });
                this.postToWorker({ type: "intercept_abort", requestId, registrationId, reason: "Interceptor permission revoked" });
              },
            },
          });
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) { abort(); return; }
          this.postToWorker({
            type: "intercept_request",
            requestId,
            registrationId,
            messages: messagesWithSourceFlags,
            context: interceptorContext,
          }, interceptorContext.userId);
        }).finally(() => {
          signal?.removeEventListener('abort', abort);
          if (this.activeInterceptorContexts.get(registrationId) === interceptorContext) {
            this.activeInterceptorContexts.delete(registrationId);
          }
        });
      },
    });
    this.interceptorUnregister = unregister;
  }

  private handleUnregisterInterceptor(registrationId: string): void {
    if (registrationId !== this.interceptorRegistrationId) return;
    this.interceptorUnregister?.();
    this.interceptorUnregister = null;
    this.interceptorRegistrationId = null;
    this.activeInterceptorContexts.delete(registrationId);
  }

  private normalizeInterceptorBreakdownEntry(
    entry: InterceptorBreakdownEntryDTO,
    messages: LlmMessageDTO[],
  ): NonNullable<InterceptorResult["breakdown"]>[number] | null {
    const messageIndex = Number(entry?.messageIndex);
    if (!Number.isInteger(messageIndex) || messageIndex < 0 || messageIndex >= messages.length) {
      return null;
    }
    const message = messages[messageIndex];
    const extensionName = String(this.manifest.name || this.manifest.identifier || this.extensionId).trim();
    const label = typeof entry?.name === "string" && entry.name.trim()
      ? entry.name.trim()
      : extensionName;
    return {
      messageIndex,
      name: label,
      role: message.role,
      content: typeof message.content === "string"
        ? message.content
        : message.content.map((part: any) => part.text || "").join(""),
      extensionId: this.manifest.identifier,
      extensionName,
    };
  }

  // ─── Tool registration ───────────────────────────────────────────────

  private handleRegisterTool(toolDTO: any): void {
    if (!this.hasPermission("tools")) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] Tools permission not granted`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "tools",
        operation: "registerTool",
      });
      return;
    }

    const tool: ToolRegistration = {
      ...toolDTO,
      extension_id: this.extensionId,
    };
    toolRegistry.register(tool);
  }

  private providerHostContext() {
    return {
      installationId: this.extensionId,
      installScope: this.installScope,
      installedByUserId: this.installedByUserId,
      authenticatedSubject: this.installedByUserId,
    };
  }

  private isValidProviderKind(kind: string): boolean {
    return (PROVIDER_BROKER_KINDS as readonly string[]).includes(kind);
  }

  /** Invalid/missing kinds must not build a malformed `providers..register` permission string. */
  private denyInvalidProviderKind(kind: unknown, operation: "provider_register" | "provider_unregister"): void {
    console.warn(
      `[Spindle:${this.manifest.identifier}] invalid provider kind ${JSON.stringify(kind ?? null)} for ${operation}`,
    );
    this.postToWorker({
      type: "permission_denied",
      permission: "providers.register",
      operation,
    });
  }

  private handleProviderRegister(msg: Extract<RuntimeWorkerToHost, { type: "provider_register" }>): void {
    const providerKind = msg.kind;
    if (!this.isValidProviderKind(providerKind)) {
      this.denyInvalidProviderKind(providerKind, "provider_register");
      return;
    }
    const permission = `providers.${providerKind}.register` as ManagedSpindlePermission;
    if (!this.hasPermission(permission)) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] ${PERMISSION_DENIED_PREFIX} ${permission} - Provider registration permission not granted`,
      );
      this.postToWorker({
        type: "permission_denied",
        permission,
        operation: "provider_register",
      });
      return;
    }
    try {
      providerRegistry.handleWorkerMessage(msg, this.providerHostContext());
    } catch (err: any) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] provider_register failed: ${err?.message || err}`,
      );
    }
  }

  private handleProviderUnregister(msg: Extract<RuntimeWorkerToHost, { type: "provider_unregister" }>): void {
    const providerKind = msg.kind;
    if (!this.isValidProviderKind(providerKind)) {
      this.denyInvalidProviderKind(providerKind, "provider_unregister");
      return;
    }
    const permission = `providers.${providerKind}.register` as ManagedSpindlePermission;
    if (!this.hasPermission(permission)) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] ${PERMISSION_DENIED_PREFIX} ${permission} - Provider registration permission not granted`,
      );
      this.postToWorker({
        type: "permission_denied",
        permission,
        operation: "provider_unregister",
      });
      return;
    }
    try {
      providerRegistry.handleWorkerMessage(msg, this.providerHostContext());
    } catch (err: any) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] provider_unregister failed: ${err?.message || err}`,
      );
    }
  }

  // ─── Generation ──────────────────────────────────────────────────────

  private generationRequestOptions(requestId: string, operation: string, chatId?: string, sensitiveMedia = false) {
    return {
      origin: {
        kind: "extension" as const,
        name: this.manifest.name || this.manifest.identifier,
        extensionId: this.extensionId,
        operation,
        ...(sensitiveMedia ? { sensitiveMedia: true } : {}),
      },
      generationId: requestId,
      chatId,
    };
  }

  private async handleGeneration(
    requestId: string,
    input: any
  ): Promise<void> {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`,
      });
      return;
    }

    const resolvedUserId = this.resolveEffectiveUserId(input.userId);
    if (!resolvedUserId) {
      this.postToWorker({
        type: "response",
        requestId,
        error: "userId is required for operator-scoped extensions",
      });
      return;
    }
    this.enforceScopedUser(resolvedUserId);

    // Register an AbortController so the worker can cancel via
    // `cancel_generation` if the extension aborts its AbortSignal.
    const abortController = new AbortController();
    this.generationAbortControllers.set(requestId, abortController);

    try {
      let result: unknown;
      const prepared = this.desktopCaptureApi.prepareGeneration(input, resolvedUserId);
      if (prepared.sensitiveMedia) this.captureGenerationRequests.add(requestId);
      switch (input.type) {
        case "raw":
          result = await generateSvc.rawGenerate(resolvedUserId, {
            provider: input.provider || "",
            model: input.model || "",
            messages: prepared.messages,
            parameters: input.parameters,
            connection_id: input.connection_id,
            tools: input.tools,
            reasoning: input.reasoning,
            signal: abortController.signal,
          }, this.generationRequestOptions(requestId, input.type, undefined, prepared.sensitiveMedia));
          break;
        case "quiet":
          result = await generateSvc.quietGenerate(resolvedUserId, {
            messages: input.messages || [],
            connection_id: input.connection_id,
            parameters: input.parameters,
            tools: input.tools,
            reasoning: input.reasoning,
            signal: abortController.signal,
          }, this.generationRequestOptions(requestId, input.type));
          break;
        case "batch":
          result = await generateSvc.batchGenerate(resolvedUserId, {
            requests: input.requests || [],
            concurrent: input.concurrent,
            signal: abortController.signal,
          }, this.generationRequestOptions(requestId, input.type));
          break;
        default:
          throw new Error(`Unknown generation type: ${input.type}`);
      }
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      // Surface aborts with a stable error name so the worker can synthesise
      // a real DOMException AbortError on the extension side.
      const aborted = abortController.signal.aborted || err?.name === "AbortError";
      this.postToWorker({
        type: "response",
        requestId,
        error: aborted ? "AbortError: Generation aborted" : err?.message ?? String(err),
      });
    } finally {
      this.generationAbortControllers.delete(requestId);
      this.captureGenerationRequests.delete(requestId);
    }
  }

  private handleCancelGeneration(requestId: string): void {
    const controller = this.generationAbortControllers.get(requestId);
    if (!controller) return;
    controller.abort();
    // The map entry is cleared in handleGeneration / handleGenerationStream's
    // finally block once the awaited service call rejects.
  }

  private async handleMessageGeneration(msg: Extract<RuntimeWorkerToHost, { type: "message_generation_begin" | "message_generation_finish" | "message_generation_abort" }>): Promise<void> {
    try {
      if (!this.hasPermission("generation") || !this.hasPermission("chat_mutation") || !this.hasPermission("chats"))
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation, chat_mutation and chats permissions are required`);
      let result: unknown;
      if (msg.type === "message_generation_begin") {
        const userId = this.resolveEffectiveUserId(msg.input?.userId);
        if (!userId) throw new Error("userId is required");
        this.enforceScopedUser(userId);
        result = this.messageGenerations.begin(userId, msg.input);
      } else if (msg.type === "message_generation_finish") result = await this.messageGenerations.finish(msg.sessionId);
      else { this.messageGenerations.abort(msg.sessionId); result = true; }
      this.postToWorker({ type: "response", requestId: msg.requestId, result });
    } catch (error: any) { this.postToWorker({ type: "response", requestId: msg.requestId, error: error.message }); }
  }

  /**
   * Streaming counterpart to {@link handleGeneration}. Forwards each chunk
   * from the upstream provider to the worker as a `generation_stream_chunk`
   * message, then emits a terminal `done` chunk built from the accumulator.
   * On abort/error, sends `generation_stream_error` instead.
   *
   * Only `raw` and `quiet` types are supported here — `batch` is a
   * convenience wrapper and intentionally not exposed for streaming.
   */
  private async handleGenerationStream(
    requestId: string,
    input: any
  ): Promise<void> {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "generation_stream_error",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`,
      });
      return;
    }

    const resolvedUserId = this.resolveEffectiveUserId(input.userId);
    if (!resolvedUserId) {
      this.postToWorker({
        type: "generation_stream_error",
        requestId,
        error: "userId is required for operator-scoped extensions",
      });
      return;
    }
    try {
      this.enforceScopedUser(resolvedUserId);
    } catch (err: any) {
      this.postToWorker({
        type: "generation_stream_error",
        requestId,
        error: err?.message ?? String(err),
      });
      return;
    }

    const abortController = new AbortController();
    this.generationAbortControllers.set(requestId, abortController);

    let bound: ReturnType<MessageGenerations["bind"]> | undefined;
    let detach = () => {};
    let success = false;
    try {
      if (input.sessionId !== undefined) {
        if (input.type !== "raw" || !this.hasPermission("chat_mutation") || !this.hasPermission("chats")) throw new Error("Message generation streams require raw generation and chat mutation permissions");
        bound = this.messageGenerations.bind(resolvedUserId, input.sessionId, input.swipeIndex);
        const stop = () => abortController.abort();
        bound.signal.addEventListener("abort", stop, { once: true });
        detach = () => bound!.signal.removeEventListener("abort", stop);
        if (bound.signal.aborted) stop();
      }
      let stream: AsyncGenerator<import("../llm/types").StreamChunk, void, unknown>;
      const prepared = this.desktopCaptureApi.prepareGeneration(input, resolvedUserId);
      if (prepared.sensitiveMedia) this.captureGenerationRequests.add(requestId);
      switch (input.type) {
        case "raw":
          stream = await generateSvc.rawGenerateStream(resolvedUserId, {
            provider: input.provider || "",
            model: input.model || "",
            messages: prepared.messages,
            parameters: input.parameters,
            connection_id: input.connection_id,
            tools: input.tools,
            reasoning: input.reasoning,
            signal: abortController.signal,
            ...(bound ? { onProviderChunk: bound.native, onInferenceWait: bound.waiting } : {}),
          }, this.generationRequestOptions(requestId, `${input.type} stream`, undefined, prepared.sensitiveMedia));
          break;
        case "quiet":
          stream = await generateSvc.quietGenerateStream(resolvedUserId, {
            messages: input.messages || [],
            connection_id: input.connection_id,
            parameters: input.parameters,
            tools: input.tools,
            reasoning: input.reasoning,
            signal: abortController.signal,
          }, this.generationRequestOptions(requestId, `${input.type} stream`));
          break;
        default:
          throw new Error(`Streaming is not supported for generation type: ${input.type}`);
      }

      abortController.signal.throwIfAborted();
      let content = "";
      let reasoning = bound?.reasoningPrefill ?? "";
      if (reasoning) {
        bound?.observe({ token: "", reasoning });
        this.postToWorker({ type: "generation_stream_chunk", requestId, chunk: { type: "reasoning", token: reasoning } });
      }
      let finishReason = "stop";
      let toolCalls: import("../llm/types").ToolCallResult[] | undefined;
      // Kept so the extension can send them back with its tool results.
      let thinkingBlocks: StreamDoneChunkDTO["thinking_blocks"];
      let reasoningDetails: StreamDoneChunkDTO["reasoning_details"];
      let usage: import("../llm/types").GenerationResponse["usage"];

      for await (const chunk of stream) {
        if (abortController.signal.aborted) break;
        bound?.observe(chunk);
        if (chunk.token) {
          content += chunk.token;
          this.postToWorker({
            type: "generation_stream_chunk",
            requestId,
            chunk: { type: "token", token: chunk.token },
          });
        }
        if (chunk.reasoning) {
          reasoning += chunk.reasoning;
          this.postToWorker({
            type: "generation_stream_chunk",
            requestId,
            chunk: { type: "reasoning", token: chunk.reasoning },
          });
        }
        if (chunk.finish_reason) finishReason = chunk.finish_reason;
        if (chunk.tool_calls) toolCalls = chunk.tool_calls;
        if (chunk.thinking_blocks) thinkingBlocks = chunk.thinking_blocks;
        if (chunk.reasoning_details) reasoningDetails = chunk.reasoning_details;
        if (chunk.usage) usage = chunk.usage;
      }

      if (abortController.signal.aborted) {
        this.postToWorker({
          type: "generation_stream_error",
          requestId,
          error: "AbortError: Generation aborted",
        });
        return;
      }

      success = true;
      const done: StreamDoneChunkDTO = {
        type: "done",
        content,
        reasoning: reasoning || undefined,
        finish_reason: finishReason,
        tool_calls: toolCalls,
        thinking_blocks: thinkingBlocks,
        reasoning_details: reasoningDetails,
        usage,
      };
      this.postToWorker({
        type: "generation_stream_chunk",
        requestId,
        chunk: done,
      });
    } catch (err: any) {
      const aborted = abortController.signal.aborted || err?.name === "AbortError";
      this.postToWorker({
        type: "generation_stream_error",
        requestId,
        error: aborted ? "AbortError: Generation aborted" : err?.message ?? String(err),
      });
    } finally {
      bound?.end(success); detach();
      this.generationAbortControllers.delete(requestId);
      this.captureGenerationRequests.delete(requestId);
    }
  }

  // ─── Connection Profiles (gated by "generation" permission) ─────────

  /**
   * Resolve the effective userId for per-user operations (connections,
   * generation, etc.).  User-scoped extensions always get their owner;
   * operator-scoped extensions must supply an explicit userId.
   */
  private resolveEffectiveUserId(requestUserId?: string): string {
    const delegatedUserId = this.getDelegatedSharedRpcScope()?.userId;
    if (delegatedUserId) return delegatedUserId;
    const scopedUserId = this.getScopedUserId();
    if (scopedUserId) {
      // User-scoped extension: always use the owner's userId
      return scopedUserId;
    }
    // Operator-scoped: use the provided userId
    return requestUserId || "";
  }

  private handleConnectionsList(requestId: string, userId?: string): void {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Connection profile access requires the generation permission`,
      });
      return;
    }

    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) {
        this.postToWorker({
          type: "response",
          requestId,
          error: "userId is required for operator-scoped extensions",
        });
        return;
      }
      this.enforceScopedUser(resolvedUserId);

      const { data } = connectionsSvc.listConnections(resolvedUserId, { limit: 100, offset: 0 });
      const profiles: ConnectionProfileDTO[] = data.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        api_url: c.api_url,
        model: c.model,
        preset_id: c.preset_id,
        is_default: c.is_default,
        has_api_key: c.has_api_key,
        metadata: c.metadata,
        reasoning_bindings: extractReasoningBindingsDTO(c.metadata),
        created_at: c.created_at,
        updated_at: c.updated_at,
      }));
      this.postToWorker({ type: "response", requestId, result: profiles });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleConnectionsGet(
    requestId: string,
    connectionId: string,
    userId?: string
  ): void {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Connection profile access requires the generation permission`,
      });
      return;
    }

    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) {
        this.postToWorker({
          type: "response",
          requestId,
          error: "userId is required for operator-scoped extensions",
        });
        return;
      }
      this.enforceScopedUser(resolvedUserId);

      const c = connectionsSvc.getConnection(resolvedUserId, connectionId);
      if (!c) {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }
      const profile: ConnectionProfileDTO = {
        id: c.id,
        name: c.name,
        provider: c.provider,
        api_url: c.api_url,
        model: c.model,
        preset_id: c.preset_id,
        is_default: c.is_default,
        has_api_key: c.has_api_key,
        metadata: c.metadata,
        reasoning_bindings: extractReasoningBindingsDTO(c.metadata),
        created_at: c.created_at,
        updated_at: c.updated_at,
      };
      this.postToWorker({ type: "response", requestId, result: profile });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleConnectionsModels(
    requestId: string,
    connectionId: string,
    userId?: string
  ): Promise<void> {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Connection profile access requires the generation permission`,
      });
      return;
    }

    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = await connectionsSvc.listConnectionModels(resolvedUserId, connectionId);
      if (result.error) throw new Error(result.error);
      const labels = result.model_labels ?? {};
      const models: ConnectionModelDTO[] = result.models.map((id) => {
        const label = Object.hasOwn(labels, id) ? labels[id] : undefined;
        return { id, label: typeof label === "string" && label ? label : id };
      });
      this.postToWorker({ type: "response", requestId, result: models });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private getConnectionDispatchDescriptor(
    userId: string,
    connectionId: string,
  ): ConnectionDispatchDescriptorDTO | null {
    const connection = connectionsSvc.getConnection(userId, connectionId);
    if (!connection) return null;
    let endpointOrigin = connection.api_url;
    try {
      endpointOrigin = new URL(connection.api_url).origin;
    } catch {
      // Preserve a non-standard endpoint verbatim; the descriptor is
      // informational and must never expose credentials.
    }
    return {
      connectionId: connection.id,
      connectionName: connection.name,
      provider: connection.provider,
      model: connection.model,
      endpointOrigin,
      dispatchKind: "concrete",
      connectionDispatchRevision: `${connection.id}:${connection.updated_at}`,
    };
  }

  private getActiveInterceptorContext(): Omit<InterceptorContextDTO, "signal"> {
    const registrationId = this.interceptorRegistrationId;
    const context = registrationId ? this.activeInterceptorContexts.get(registrationId) : undefined;
    if (!context) throw new Error("This operation is only available during an active interceptor callback");
    return context;
  }

  private resolveBoundDispatch(
    context: Omit<InterceptorContextDTO, "signal">,
    dispatch: BoundAssembleRequestDTO["dispatch"],
  ): ConnectionDispatchDescriptorDTO {
    const descriptor = dispatch.source === "main"
      ? context.mainDispatch.descriptor
      : this.getConnectionDispatchDescriptor(context.userId, dispatch.connectionId);
    if (!descriptor || descriptor.dispatchKind !== "concrete") {
      throw new Error("The requested connection dispatch is not available");
    }
    if (descriptor.connectionDispatchRevision !== dispatch.expectedConnectionDispatchRevision) {
      throw new Error("The requested connection dispatch changed before it could be used");
    }
    return descriptor;
  }

  private handleConnectionsResolveDispatch(requestId: string, connectionId: string): void {
    try {
      if (!this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Connection dispatch access requires the generation permission`);
      }
      const context = this.getActiveInterceptorContext();
      const descriptor = this.getConnectionDispatchDescriptor(context.userId, connectionId);
      this.postToWorker({ type: "response", requestId, result: descriptor });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err?.message ?? String(err) });
    }
  }

  private async handleBoundAssembly(
    requestId: string,
    input: Omit<BoundAssembleRequestDTO, "signal">,
  ): Promise<void> {
    try {
      if (!this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`);
      }
      if (!Number.isFinite(input.deadlineAt) || input.deadlineAt <= Date.now()) {
        this.postToWorker({
          type: "response",
          requestId,
          result: { ok: false, error: { kind: "precondition", code: "INTERCEPTOR_DEADLINE_EXPIRED", message: "The interceptor deadline has expired" } },
        });
        return;
      }
      const context = this.getActiveInterceptorContext();
      const dispatch = this.resolveBoundDispatch(context, input.dispatch);
      const controller = new AbortController();
      this.generationAbortControllers.set(requestId, controller);
      try {
        const result = await assembleSpindleBlocks(
          context.userId,
          this.manifest.identifier,
          {
            blocks: input.blocks as PromptBlock[],
            chatId: context.chatId,
            connectionId: dispatch.connectionId,
            generationType: context.generationType,
            promptVariables: input.promptVariableValues,
          },
          controller.signal,
        );
        this.postToWorker({
          type: "response",
          requestId,
          result: {
            ok: true,
            result: {
              ...result,
              resolved: {
                source: input.dispatch.source === "main" ? "main" : "slot",
                connectionId: input.dispatch.source === "main" ? null : dispatch.connectionId,
                connectionDispatchRevision: dispatch.connectionDispatchRevision!,
                dispatchKind: "concrete",
              },
            },
          },
        });
      } finally {
        this.generationAbortControllers.delete(requestId);
      }
    } catch (err: any) {
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          ok: false,
          error: {
            kind: err?.name === "AbortError" ? "abort" : "precondition",
            code: err?.name === "AbortError" ? "ASSEMBLY_ABORTED" : "BOUND_ASSEMBLY_FAILED",
            ...(err?.name === "AbortError" ? { name: "AbortError" } : {}),
            message: err?.message ?? String(err),
          },
        },
      });
    }
  }

  private async handleBoundQuietGeneration(
    requestId: string,
    input: Omit<QuietTrackedRequestDTO, "signal">,
  ): Promise<void> {
    try {
      if (!this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`);
      }
      if (!Number.isFinite(input.deadlineAt) || input.deadlineAt <= Date.now()) {
        this.postToWorker({
          type: "response",
          requestId,
          result: {
            ok: false,
            phase: "preflight",
            providerInvoked: false,
            receipt: null,
            error: { kind: "precondition", code: "INTERCEPTOR_DEADLINE_EXPIRED", name: "Error", message: "The interceptor deadline has expired" },
          },
        });
        return;
      }
      if (input.continuation) {
        throw new Error("Tracked quiet generation with a parent prefill is not available for this host runtime");
      }
      const context = this.getActiveInterceptorContext();
      const dispatch = this.resolveBoundDispatch(context, input.dispatch);
      const controller = new AbortController();
      this.generationAbortControllers.set(requestId, controller);
      try {
        const response = await generateSvc.quietGenerate(context.userId, {
          messages: input.messages as any,
          connection_id: dispatch.connectionId,
          parameters: input.parameters as any,
          reasoning: input.reasoning as any,
          tools: input.tools as any,
          signal: controller.signal,
        }, this.generationRequestOptions(requestId, "tracked quiet", context.chatId));
        this.postToWorker({
          type: "response",
          requestId,
          result: {
            ok: true,
            response,
            receipt: {
              providerInvoked: true,
              terminalResponse: true,
              source: input.dispatch.source === "main" ? "main" : "slot",
              connectionId: input.dispatch.source === "main" ? null : dispatch.connectionId,
              connectionDispatchRevision: dispatch.connectionDispatchRevision!,
              ...(response.usage ? { usage: response.usage } : {}),
            },
          },
        });
      } finally {
        this.generationAbortControllers.delete(requestId);
      }
    } catch (err: any) {
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          ok: false,
          phase: "resolved",
          receipt: null,
          error: {
            kind: err?.name === "AbortError" ? "abort" : "precondition",
            code: err?.name === "AbortError" ? "QUIET_TRACKED_ABORTED" : "QUIET_TRACKED_FAILED",
            name: err?.name ?? "Error",
            message: err?.message ?? String(err),
          },
        },
      });
    }
  }

  // ─── Permissions ───────────────────────────────────────────────────────

  private handlePermissionsGetGranted(requestId: string): void {
    try {
      const granted = this.getGrantedPermissions();
      this.postToWorker({ type: "response", requestId, result: granted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Chat mutation ─────────────────────────────────────────────────────

  private getChatOwnerId(chatId: string): string | null {
    const row = getDb()
      .query("SELECT user_id FROM chats WHERE id = ?")
      .get(chatId) as { user_id: string } | null;
    return row?.user_id || null;
  }

  private mapChatRole(isUser: boolean, extra: Record<string, unknown>): "system" | "user" | "assistant" {
    return getMessageRole({ is_user: isUser, extra });
  }

  private handleChatSetSwipeVariables(requestId: string, chatId: string, messageId: string, input: any): void {
    try {
      if (!this.hasPermission("chat_mutation") || !this.hasPermission("chats")) throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation and chats permissions are required`);
      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);
      const map = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(entry => typeof entry === "string");
      const variables = (value: any) => !!value && map(value.global) && map(value.chat);
      if (!input || !variables(input.expected_variables) || !Array.isArray(input.variables) || !input.variables.length || !input.variables.every(variables) ||
          !Array.isArray(input.expected_swipes) || !input.expected_swipes.length || !input.expected_swipes.every((value: unknown) => typeof value === "string") ||
          (input.expected_revision !== null && (typeof input.expected_revision !== "string" || !input.expected_revision))) throw new Error("Invalid swipe variable states");
      const result = chatsSvc.setSwipeVariables(userId, chatId, messageId, input);
      this.postToWorker({ type: "response", requestId, result });
    } catch (error: any) { this.postToWorker({ type: "response", requestId, error: error.message }); }
  }

  /** This extension's own entry in `extra.spindle_metadata`, keyed like its preset metadata namespace. */
  private getOwnSpindleMetadataKey(): string | null {
    const identifier = this.manifest.identifier;
    return identifier && !HOST_OWNED_SPINDLE_METADATA_KEYS.has(identifier) ? identifier : null;
  }

  private handleChatGetMessages(requestId: string, chatId: string, rawOptions?: unknown): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const options = parseChatGetMessagesOptions(rawOptions);
      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      const light = options.light === true;
      const includeExtra = options.includeExtra !== false;
      const ownMetadataKey = options.ownMetadataOnly === true ? this.getOwnSpindleMetadataKey() : undefined;
      const source =
        options.tail !== undefined
          ? chatsSvc.listMessagesTail(userId, chatId, options.tail, { light }).data
          : options.limit !== undefined
            ? chatsSvc.listMessages(userId, chatId, { limit: options.limit, offset: options.offset ?? 0 }, { light }).data
            : getChatMessages(userId, chatId, { light });

      const messages = source.map((m) => {
        const rawExtra = (m.extra || {}) as Record<string, unknown>;
        const role = this.mapChatRole(m.is_user, rawExtra);

        // Split spindle_metadata out of extra so it's surfaced as `metadata`
        // and not echoed twice on the wire.
        const { spindle_metadata, ...extra } = rawExtra;
        let metadata =
          typeof spindle_metadata === "object" && spindle_metadata
            ? (spindle_metadata as Record<string, unknown>)
            : undefined;
        if (ownMetadataKey !== undefined) {
          metadata =
            metadata && ownMetadataKey && Object.prototype.hasOwnProperty.call(metadata, ownMetadataKey)
              ? { [ownMetadataKey]: metadata[ownMetadataKey] }
              : undefined;
        }

        const swipes = Array.isArray(m.swipes) ? m.swipes.slice() : [];
        const swipeId =
          typeof m.swipe_id === "number" && Number.isFinite(m.swipe_id) ? m.swipe_id : 0;
        const swipeDates = Array.isArray(m.swipe_dates) ? [...m.swipe_dates] : [];

        return {
          id: m.id,
          chat_id: m.chat_id,
          index_in_chat: m.index_in_chat,
          is_user: m.is_user,
          name: m.name,
          role,
          content: m.content,
          send_date: m.send_date,
          ...(includeExtra ? { extra } : {}),
          hidden: rawExtra.hidden === true,
          metadata,
          swipe_id: swipeId,
          swipes,
          swipe_dates: swipeDates,
          parent_message_id: m.parent_message_id,
          branch_id: m.branch_id,
          created_at: m.created_at,
        };
      });

      this.postToWorker({ type: "response", requestId, result: messages });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleChatAppendMessage(
    requestId: string,
    chatId: string,
    message: ChatAppendMessageDTO,
    options?: ChatAppendMessageOptionsDTO,
  ): Promise<void> {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const triggerGeneration =
        options === true ||
        (typeof options === "object" && options !== null && options.triggerGeneration === true);
      if (triggerGeneration && !this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`);
      }

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      if (message.name !== undefined && typeof message.name !== "string") throw new Error("Invalid message name");
      if (message.characterId !== undefined) {
        const { getCharacter } = await import("../services/characters.service");
        if (message.role !== "assistant" || typeof message.characterId !== "string" || !getCharacter(userId, message.characterId))
          throw new Error("Invalid message character");
      }
      const extra: Record<string, unknown> = {
        spindle_role: message.role,
        ...(message.characterId ? { character_id: message.characterId } : {}),
      };
      if (message.metadata) extra.spindle_metadata = message.metadata;

      const created = createChatMessage(
        chatId,
        {
          is_user: message.role === "user",
          name: message.name ?? (
            message.role === "system"
              ? "System"
              : message.role === "assistant"
                ? "Assistant"
                : "User"),
          content: message.content,
          extra,
        },
        userId
      );

      let generationId: string | undefined;
      if (triggerGeneration) {
        const generationOptions =
          typeof options === "object" &&
          options !== null &&
          typeof options.generation === "object" &&
          options.generation !== null
            ? options.generation
            : undefined;
        const generation = await generateSvc.startGeneration({
          userId,
          chat_id: chatId,
          generation_type: "normal",
          connection_id: generationOptions?.connection_id,
          persona_id: generationOptions?.persona_id,
          persona_addon_states: generationOptions?.persona_addon_states,
          preset_id: generationOptions?.preset_id,
          force_preset_id: generationOptions?.force_preset_id,
          parameters: generationOptions?.parameters,
          target_character_id: generationOptions?.target_character_id,
          retain_council: generationOptions?.retain_council,
        }, { requestOrigin: this.generationRequestOptions(requestId, "chat append").origin });
        generationId = generation.generationId;
      }

      this.postToWorker({
        type: "response",
        requestId,
        result: generationId ? { id: created.id, generationId } : { id: created.id },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleChatUpdateMessage(
    requestId: string,
    chatId: string,
    messageId: string,
    patch: {
      content?: string;
      metadata?: Record<string, unknown>;
      ownMetadata?: unknown;
      metadata_patch?: Record<string, unknown>;
      swipes?: string[];
      swipe_id?: number;
      swipe_dates?: number[];
      reasoning?: { text?: string | null; duration?: number | null };
      swipe_reasoning?: ({ text: string | null; duration?: number | null } | null)[];
      skipChunkRebuild?: boolean;
    }
  ): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      const current = getChatMessage(userId, messageId);
      if (!current || current.chat_id !== chatId) {
        throw new Error("Message not found");
      }

      const extra = { ...(current.extra || {}) } as Record<string, unknown>;
      let extraDirty = false;

      if (patch.swipe_id !== undefined && patch.swipe_id !== current.swipe_id) {
        // Projected fields belong to the old selection. Preserve their canonical
        // per-swipe arrays before applying explicit writes to the new selection.
        for (const key of chatsSvc.SWIPE_SCOPED_EXTRA_KEYS) delete extra[key];
        delete extra.reasoning_duration;
      }

      if (patch.metadata !== undefined) {
        extra.spindle_metadata = patch.metadata;
        extraDirty = true;
      }

      if (patch.metadata_patch !== undefined) {
        if (patch.metadata !== undefined) throw new Error("Supply metadata or metadata_patch, not both");
        if (!patch.metadata_patch || typeof patch.metadata_patch !== "object" || Array.isArray(patch.metadata_patch)) {
          throw new Error("metadata_patch must be an object");
        }
        const currentMetadata = current.extra?.spindle_metadata;
        extra.spindle_metadata = {
          ...(currentMetadata && typeof currentMetadata === "object" && !Array.isArray(currentMetadata) ? currentMetadata : {}),
          ...patch.metadata_patch,
        };
        extraDirty = true;
      }

      // Merge only this extension's entry into whatever bag is stored now (or
      // was just written above). Read and write share this synchronous handler,
      // so no other extension's write can land in between.
      if (patch.ownMetadata !== undefined) {
        const key = this.getOwnSpindleMetadataKey();
        if (!key) {
          throw new Error(`Extension identifier "${this.manifest.identifier}" is a host-owned spindle_metadata key`);
        }
        const stored = extra.spindle_metadata;
        const bag: Record<string, unknown> =
          typeof stored === "object" && stored && !Array.isArray(stored) ? { ...(stored as Record<string, unknown>) } : {};
        if (patch.ownMetadata === null) delete bag[key];
        else bag[key] = patch.ownMetadata;
        if (Object.keys(bag).length > 0) extra.spindle_metadata = bag;
        else delete extra.spindle_metadata;
        extraDirty = true;
      }

      if (patch.swipe_reasoning !== undefined) {
        const entries = patch.swipe_reasoning;
        if (patch.reasoning !== undefined) {
          throw new Error("Supply reasoning or swipe_reasoning, not both");
        }
        if (!Array.isArray(entries) || entries.length !== (patch.swipes ?? current.swipes).length) {
          throw new Error("swipe_reasoning must have one entry per swipe");
        }
        for (const entry of entries) {
          if (entry === null) continue;
          if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
              (entry.text !== null && typeof entry.text !== "string") ||
              (entry.duration != null && (typeof entry.duration !== "number" || !Number.isFinite(entry.duration) || entry.duration < 0))) {
            throw new Error("Each swipe_reasoning entry must be null or contain text and an optional non-negative duration in milliseconds");
          }
        }
        for (const key of chatsSvc.SWIPE_SCOPED_EXTRA_KEYS) delete extra[key];
        delete extra.reasoning_duration;
        extra.reasoningBySwipe = entries.map(entry => entry?.text ?? null);
        extra.reasoningDurationBySwipe = entries.map(entry => entry?.duration ?? null);
        extraDirty = true;
      }

      if (patch.reasoning && typeof patch.reasoning === "object") {
        const r = patch.reasoning;
        if (r.text !== undefined) {
          if (r.text === null) extra.reasoning = null;
          else extra.reasoning = r.text;
          extraDirty = true;
        }
        if (r.duration !== undefined) {
          delete extra.reasoning_duration;
          if (r.duration === null) extra.reasoningDuration = null;
          else extra.reasoningDuration = r.duration;
          extraDirty = true;
        }
      }

      updateChatMessage(userId, messageId, {
        content: patch.content,
        extra: extraDirty ? extra : undefined,
        swipes: patch.swipes,
        swipe_id: patch.swipe_id,
        swipe_dates: patch.swipe_dates,
        skipChunkRebuild: patch.skipChunkRebuild === true,
      });

      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleChatDeleteMessage(
    requestId: string,
    chatId: string,
    messageId: string
  ): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      const current = getChatMessage(userId, messageId);
      if (!current || current.chat_id !== chatId) {
        throw new Error("Message not found");
      }

      deleteChatMessage(userId, messageId);
      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleChatSetMessageHidden(
    requestId: string,
    chatId: string,
    messageId: string,
    hidden: boolean,
  ): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      const current = getChatMessage(userId, messageId);
      if (!current || current.chat_id !== chatId) {
        throw new Error("Message not found");
      }

      chatsSvc.bulkSetHidden(userId, chatId, [messageId], !!hidden);
      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleChatSetMessagesHidden(
    requestId: string,
    chatId: string,
    messageIds: string[],
    hidden: boolean,
  ): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      if (!Array.isArray(messageIds)) {
        throw new Error("messageIds must be an array of strings");
      }
      // Filter to defensively-typed strings; the underlying service caps the
      // batch at 500 and will throw past that.
      const filtered = messageIds.filter((id): id is string => typeof id === "string" && !!id);

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      chatsSvc.bulkSetHidden(userId, chatId, filtered, !!hidden);
      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleChatIsMessageHidden(
    requestId: string,
    chatId: string,
    messageId: string,
  ): void {
    try {
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }

      const userId = this.getChatOwnerId(chatId);
      if (!userId) throw new Error("Chat not found");
      this.enforceScopedUser(userId);

      const current = getChatMessage(userId, messageId);
      if (!current || current.chat_id !== chatId) {
        throw new Error("Message not found");
      }

      const extra = (current.extra || {}) as Record<string, unknown>;
      this.postToWorker({ type: "response", requestId, result: extra.hidden === true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Event tracking ────────────────────────────────────────────────────

  private getEventLogPath(): string {
    const dir = resolve(this.getStorageRootPath(this.manifest.identifier), ".spindle_events");
    mkdirSync(dir, { recursive: true });
    return join(dir, "events.jsonl");
  }

  private readTrackedEvents(): Array<{
    id: string;
    ts: string;
    eventName: string;
    level: "debug" | "info" | "warn" | "error";
    chatId?: string;
    payload?: Record<string, unknown>;
    expiresAt?: string;
  }> {
    const file = this.getEventLogPath();
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf-8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const events: Array<{
      id: string;
      ts: string;
      eventName: string;
      level: "debug" | "info" | "warn" | "error";
      chatId?: string;
      payload?: Record<string, unknown>;
      expiresAt?: string;
    }> = [];
    for (const line of lines) {
      try {
        events.push(JSON.parse(line));
      } catch {
        // ignore malformed lines
      }
    }
    return events;
  }

  private writeTrackedEvents(
    events: Array<{
      id: string;
      ts: string;
      eventName: string;
      level: "debug" | "info" | "warn" | "error";
      chatId?: string;
      payload?: Record<string, unknown>;
      expiresAt?: string;
    }>
  ): void {
    const file = this.getEventLogPath();
    const content = events.map((e) => JSON.stringify(e)).join("\n");
    writeFileSync(file, content ? `${content}\n` : "", "utf-8");
  }

  private enforceTrackedEventPermission(): void {
    if (!this.hasPermission("event_tracking")) {
      throw new Error(`${PERMISSION_DENIED_PREFIX} event_tracking — Event tracking permission not granted`);
    }
  }

  private handleEventsTrack(
    requestId: string,
    eventName: string,
    payload?: Record<string, unknown>,
    options?: {
      level?: "debug" | "info" | "warn" | "error";
      chatId?: string;
      retentionDays?: number;
    }
  ): void {
    try {
      this.enforceTrackedEventPermission();

      if (options?.chatId) {
        this.enforceScopedUser(this.getChatOwnerId(options.chatId));
      }

      const now = Date.now();
      const retentionDays = options?.retentionDays ?? 14;
      const expiresAt =
        retentionDays > 0
          ? new Date(now + retentionDays * 24 * 60 * 60 * 1000).toISOString()
          : undefined;

      const events = this.readTrackedEvents();
      events.push({
        id: uuidv4(),
        ts: new Date(now).toISOString(),
        eventName,
        level: options?.level || "info",
        chatId: options?.chatId,
        payload,
        expiresAt,
      });

      const filtered = events.filter((e) => {
        if (!e.expiresAt) return true;
        const t = Date.parse(e.expiresAt);
        return Number.isNaN(t) || t > now;
      });

      this.writeTrackedEvents(filtered);
      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleEventsQuery(
    requestId: string,
    filter?: {
      eventName?: string;
      chatId?: string;
      since?: string;
      until?: string;
      level?: "debug" | "info" | "warn" | "error";
      limit?: number;
    }
  ): void {
    try {
      this.enforceTrackedEventPermission();

      if (filter?.chatId) {
        this.enforceScopedUser(this.getChatOwnerId(filter.chatId));
      }

      const sinceMs = filter?.since ? Date.parse(filter.since) : Number.NEGATIVE_INFINITY;
      const untilMs = filter?.until ? Date.parse(filter.until) : Number.POSITIVE_INFINITY;
      const now = Date.now();

      const rows = this.readTrackedEvents()
        .filter((e) => {
          if (e.expiresAt) {
            const expiry = Date.parse(e.expiresAt);
            if (!Number.isNaN(expiry) && expiry <= now) return false;
          }
          const tsMs = Date.parse(e.ts);
          if (filter?.eventName && e.eventName !== filter.eventName) return false;
          if (filter?.chatId && e.chatId !== filter.chatId) return false;
          if (filter?.level && e.level !== filter.level) return false;
          if (!Number.isNaN(sinceMs) && tsMs < sinceMs) return false;
          if (!Number.isNaN(untilMs) && tsMs > untilMs) return false;
          return true;
        })
        .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));

      const limit = Math.max(1, Math.min(filter?.limit ?? 200, 2000));
      const result = rows.slice(0, limit).map((e) => ({
        id: e.id,
        ts: e.ts,
        eventName: e.eventName,
        level: e.level,
        chatId: e.chatId,
        payload: e.payload,
      }));

      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private handleEventsGetLatestState(requestId: string, keys: string[]): void {
    try {
      this.enforceTrackedEventPermission();

      const remaining = new Set(keys);
      const state: Record<string, unknown> = {};
      const events = this.readTrackedEvents().sort(
        (a, b) => Date.parse(b.ts) - Date.parse(a.ts)
      );

      for (const entry of events) {
        if (!entry.payload || typeof entry.payload !== "object") continue;
        for (const key of [...remaining]) {
          if (Object.prototype.hasOwnProperty.call(entry.payload, key)) {
            state[key] = (entry.payload as Record<string, unknown>)[key];
            remaining.delete(key);
          }
        }
        if (remaining.size === 0) break;
      }

      this.postToWorker({ type: "response", requestId, result: state });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── CORS proxy ──────────────────────────────────────────────────────

  private corsPermissionRevision = 0;

  private async handleCorsRequest(
    requestId: string,
    url: string,
    options: any
  ): Promise<void> {
    options = options || {};
    const permissionRevision = this.corsPermissionRevision;
    const checkPermission = () => {
      if (this.corsPermissionRevision !== permissionRevision || !this.hasPermission("cors_proxy")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} cors_proxy — CORS proxy permission not granted`);
      }
    };
    const isBinary = options?.responseType === "arraybuffer";
    const binaryMediaType: "audio" | "font" | "image" =
      options?.mediaType === "audio" ? "audio"
      : options?.mediaType === "font" ? "font"
      : "image";

    try {
      checkPermission();
      const response = await safeFetch(url, {
        method: options.method || "GET",
        headers: options.headers,
        body: options.body,
        timeoutMs: CORS_PROXY_TIMEOUT_MS,
        maxBytes: CORS_PROXY_MAX_BODY_BYTES,
        allowPrivate: true,
        blockJavaScript: true,
      });

      // Reject obvious oversize responses up-front; for unknown lengths we
      // still cap the buffered body below.
      const declared = response.headers.get("content-length");
      if (declared && parseInt(declared, 10) > CORS_PROXY_MAX_BODY_BYTES) {
        throw new Error(
          `CORS proxy response too large (declared ${declared} bytes, max ${CORS_PROXY_MAX_BODY_BYTES})`,
        );
      }

      if (isBinary) {
        // Transparent proxy for sandboxed widgets: only serve approved media data.
        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        const isAllowedContentType =
          binaryMediaType === "audio"
            ? contentType.startsWith("audio/") || contentType.startsWith("application/ogg") || isGenericBinaryContentType(contentType)
            : binaryMediaType === "font"
              ? contentType.startsWith("font/") ||
                contentType === "application/font-woff" ||
                contentType === "application/font-woff2" ||
                contentType === "application/x-font-ttf" ||
                contentType === "application/x-font-otf" ||
                contentType === "application/vnd.ms-fontobject" ||
                isGenericBinaryContentType(contentType)
              : contentType.startsWith("image/");
        if (!isAllowedContentType) {
          throw new Error(
            `CORS proxy transparent proxy only serves ${binaryMediaType} data (received Content-Type: ${contentType || "unknown"})`
          );
        }

        const binary = await readResponseBodyBinaryCapped(response, CORS_PROXY_MAX_BODY_BYTES);
        const hasValidMagic =
          binaryMediaType === "audio"
            ? validateAudioMagicBytes(binary, contentType)
            : binaryMediaType === "font"
              ? validateFontMagicBytes(binary, contentType)
              : contentType.includes("svg") || validateImageMagicBytes(binary, contentType);
        if (!hasValidMagic) {
          throw new Error(`CORS proxy transparent proxy rejected: downloaded content does not match a known ${binaryMediaType} format`);
        }

        checkPermission();
        this.postToWorker({
          type: "response",
          requestId,
          result: {
            status: response.status,
            statusText: response.statusText,
            headers: Object.fromEntries(response.headers.entries()),
            body: Buffer.from(binary).toString("base64"),
            encoding: "base64",
          },
        });
      } else {
        const text = await readResponseBodyCapped(response, CORS_PROXY_MAX_BODY_BYTES);
        checkPermission();
        this.postToWorker({
          type: "response",
          requestId,
          result: {
            status: response.status,
            statusText: response.statusText,
            headers: Object.fromEntries(response.headers.entries()),
            body: text,
          },
        });
      }
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Context handler ─────────────────────────────────────────────────

  private handleRegisterContextHandler(priority?: number, timeoutMs?: number, required = false): void {
    if (
      !this.hasPermission("context_handler")
    ) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] Context handler permission not granted`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "context_handler",
        operation: "registerContextHandler",
      });
      return;
    }

    const budgetMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs)
      ? Math.min(Math.max(timeoutMs, 1_000), 120_000)
      : 10_000;

    this.contextHandlerUnregister?.();
    const unregister = contextHandlerChain.register({
      extensionId: this.extensionId,
      extensionName: this.manifest.name || this.manifest.identifier,
      userId: this.getScopedUserId(),
      priority: priority ?? 100,
      timeoutMs: budgetMs,
      required,
      handler: async (context, signal, userId) => {
        if (this.contextHandlerUnregister !== unregister || !this.hasInstallationPermission("context_handler")) return context;
        const requestId = uuidv4();
        signal?.throwIfAborted();
        return new Promise((resolve, reject) => {
          const abort = () => {
            const error = signal?.reason ?? new Error('Context handler cancelled');
            const pending = this.pendingRequests.get(requestId);
            this.pendingRequests.delete(requestId);
            pending?.reject(error);
            this.postToWorker({ type: 'context_handler_abort', requestId, reason: error instanceof Error ? error.message : String(error) });
          };
          signal?.addEventListener('abort', abort, { once: true });
          const finish = (value: unknown) => {
            signal?.removeEventListener('abort', abort);
            resolve(value);
          };
          this.pendingRequests.set(requestId, {
            resolve: finish,
            reject: (err) => {
              signal?.removeEventListener('abort', abort);
              reject(err);
            },
            onRevoke: {
              permission: "context_handler",
              settle: () => {
                finish(context);
                this.postToWorker({ type: "context_handler_abort", requestId, reason: "Context handler permission revoked" });
              },
            },
          });
          if (signal?.aborted) { abort(); return; }
          this.postToWorker({ type: 'context_handler_request', requestId, context }, userId);
        });
      },
    });
    this.contextHandlerUnregister = unregister;
  }

  // ─── Message content processor ───────────────────────────────────────

  private handleRegisterMessageContentProcessor(priority?: number): void {
    if (!this.hasPermission("chat_mutation")) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] chat_mutation permission not granted for registerMessageContentProcessor`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "chat_mutation",
        operation: "registerMessageContentProcessor",
      });
      return;
    }

    this.messageContentProcessorUnregister?.();
    const unregister = messageContentProcessorChain.register({
      extensionId: this.extensionId,
      extensionName: this.manifest.name || this.manifest.identifier,
      userId: this.getScopedUserId(),
      priority: priority ?? 100,
      handler: async (ctx: MessageContentProcessorCtx) => {
        if (this.messageContentProcessorUnregister !== unregister || !this.hasInstallationPermission("chat_mutation")) return;
        const requestId = uuidv4();
        return new Promise<MessageContentProcessorResult | void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            this.pendingRequests.delete(requestId);
            reject(
              new Error(
                `Message content processor timeout from ${this.manifest.identifier}`
              )
            );
          }, 10_000);

          const finish = (value?: unknown) => {
            clearTimeout(timeout);
            resolve(value as MessageContentProcessorResult | undefined);
          };
          this.pendingRequests.set(requestId, {
            resolve: finish,
            reject: (err) => {
              clearTimeout(timeout);
              reject(err);
            },
            onRevoke: { permission: "chat_mutation", settle: finish },
          });
          this.postToWorker({ type: "message_content_processor_request", requestId, ctx }, ctx.userId);
        });
      },
    });
    this.messageContentProcessorUnregister = unregister;
  }

  private handleRegisterMacroInterceptor(priority?: number, handlesOwnedSources?: boolean): void {
    if (!this.hasPermission("macro_interceptor")) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] macro_interceptor permission not granted for registerMacroInterceptor`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "macro_interceptor",
        operation: "registerMacroInterceptor",
      });
      return;
    }

    this.macroInterceptorUnregister?.();
    const unregister = macroInterceptorChain.register({
      extensionId: this.extensionId,
      extensionIdentifier: this.manifest.identifier,
      handlesOwnedSources: handlesOwnedSources === true,
      userId: this.getScopedUserId(),
      priority: priority ?? 100,
      handler: async (ctx: MacroInterceptorCtx) => {
        if (this.macroInterceptorUnregister !== unregister || !this.hasInstallationPermission("macro_interceptor")) return;
        const requestId = uuidv4();

        return new Promise<MacroInterceptorResult | void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            this.pendingRequests.delete(requestId);
            console.warn(
              `[Spindle] Macro interceptor from ${this.manifest.identifier} timed out after 10s; skipping`
            );
            if (ctx.sourceOwner) {
              reject(new Error(`Macro interceptor from ${this.manifest.identifier} timed out after 10s`));
            } else {
              resolve(undefined);
            }
          }, 10_000);

          const finish = (value?: unknown) => {
            clearTimeout(timeout);
            resolve(value as MacroInterceptorResult | undefined);
          };
          this.pendingRequests.set(requestId, {
            resolve: finish,
            reject: (err) => {
              clearTimeout(timeout);
              reject(err);
            },
            onRevoke: { permission: "macro_interceptor", settle: finish },
          });

          this.postToWorker({
            type: "macro_interceptor_request",
            requestId,
            ctx,
          }, ctx.userId);
        });
      },
    });
    this.macroInterceptorUnregister = unregister;
  }

  private handleRegisterWorldInfoInterceptor(priority?: number): void {
    if (!this.hasPermission("generation")) {
      console.warn(
        `[Spindle:${this.manifest.identifier}] generation permission not granted for registerWorldInfoInterceptor`
      );
      this.postToWorker({
        type: "permission_denied",
        permission: "generation",
        operation: "registerWorldInfoInterceptor",
      });
      return;
    }

    this.worldInfoInterceptorUnregister?.();
    const unregister = worldInfoInterceptorChain.register({
      extensionId: this.extensionId,
      extensionIdentifier: this.manifest.identifier,
      userId: this.getScopedUserId(),
      priority: priority ?? 100,
      handler: async (ctx: WorldInfoInterceptorCtxDTO) => {
        if (this.worldInfoInterceptorUnregister !== unregister || !this.hasInstallationPermission("generation")) {
          if (ctx.ownsPreset) throw new Error("World-info interceptor unavailable");
          return;
        }
        const requestId = uuidv4();
        return new Promise<WorldInfoInterceptorResultDTO | void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            this.pendingRequests.delete(requestId);
            const message = `World-info interceptor from ${this.manifest.identifier} timed out after 10s`;
            if (ctx.ownsPreset) return reject(new Error(message));
            console.warn(`[Spindle] ${message}, skipping`);
            resolve(undefined);
          }, 10_000);

          const finish = (value?: unknown) => {
            clearTimeout(timeout);
            resolve(value as WorldInfoInterceptorResultDTO | undefined);
          };
          this.pendingRequests.set(requestId, {
            resolve: finish,
            reject: (err) => {
              clearTimeout(timeout);
              reject(err);
            },
            onRevoke: { permission: "generation", settle: () => {
              clearTimeout(timeout);
              if (ctx.ownsPreset) reject(new Error("World-info interceptor permission revoked"));
              else resolve(undefined);
            } },
          });
          this.postToWorker({ type: "world_info_interceptor_request", requestId, ctx }, ctx.userId);
        });
      },
    });
    this.worldInfoInterceptorUnregister = unregister;
  }

  // ─── Characters (gated: "characters") ──────────────────────────────

  private handleGetBreakdown(requestId: string, messageId: string, userId?: string): void {
    try {
      if (!this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      if (typeof messageId !== "string" || !messageId.trim()) {
        throw new Error("messageId is required");
      }
      this.postToWorker({
        type: "response", requestId,
        result: breakdownSvc.getBreakdown(resolvedUserId, messageId),
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleGenerateDryRun(
    requestId: string,
    input: any,
    userId?: string,
  ): Promise<void> {
    try {
      if (!this.hasPermission("generation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.chatId) throw new Error("chatId is required");

      let responseContextId: string | undefined;
      const dryRunResult = await generateSvc.dryRunGeneration({
        userId: resolvedUserId,
        chat_id: input.chatId,
        connection_id: input.connectionId,
        persona_id: input.personaId,
        preset_id: input.presetId,
        ...(input.forcePresetId === true ? { force_preset_id: true } : {}),
        ...(input.includeRequestMessages !== undefined
          ? { include_request_messages: input.includeRequestMessages }
          : {}),
        generation_type: input.generationType,
        parameters: input.parameters,
      }, input.retainResponseContext === true ? context => {
        responseContextId = this.messageGenerations.remember(resolvedUserId, input.chatId, context);
      } : undefined);

      const messagesDTO: LlmMessageDTO[] = dryRunResult.messages.map((m) => ({
        role: m.role,
        content: m.content,
        name: m.name,
      }));

      const result: DryRunResultDTO & { variable_state?: import("../types/preset-context").MacroVariableSnapshot; responseContextId?: string; assistantPrefill?: string } = {
        ...(responseContextId ? { responseContextId, assistantPrefill: dryRunResult.assistantPrefill } : {}),
        messages: messagesDTO,
        breakdown: (dryRunResult.breakdown || []).map((b) => ({
          type: b.type,
          name: b.name,
          role: b.role,
          content: b.content,
          blockId: b.blockId,
          marker: b.marker,
          messageCount: b.messageCount,
          firstMessageIndex: b.firstMessageIndex,
          preCountedTokens: b.preCountedTokens,
          excludeFromTotal: b.excludeFromTotal,
          extensionId: b.extensionId,
          extensionName: b.extensionName,
        })),
        parameters: dryRunResult.parameters,
        ...(dryRunResult.request_messages
          ? {
              request_messages: dryRunResult.request_messages,
              assistantPrefill: dryRunResult.assistantPrefill,
            }
          : {}),
        ...(dryRunResult.variable_state ? { variable_state: dryRunResult.variable_state } : {}),
        model: dryRunResult.model,
        provider: dryRunResult.provider,
        tokenCount: dryRunResult.tokenCount,
        chatHistoryTokens: dryRunResult.chatHistoryTokens,
        contextClipStats: dryRunResult.contextClipStats,
        worldInfoStats: dryRunResult.worldInfoStats,
        memoryStats: dryRunResult.memoryStats,
      };

      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleAssemblePrompt(
    requestId: string,
    input: SpindleAssembleInput,
    userId?: string,
  ): Promise<void> {
    if (!this.hasPermission("generation")) {
      this.postToWorker({
        type: "response",
        requestId,
        error: `${PERMISSION_DENIED_PREFIX} generation — Generation permission not granted`,
      });
      return;
    }

    const resolvedUserId = this.resolveEffectiveUserId(userId);
    if (!resolvedUserId) {
      this.postToWorker({ type: "response", requestId, error: "userId is required for operator-scoped extensions" });
      return;
    }
    this.enforceScopedUser(resolvedUserId);

    const abortController = new AbortController();
    this.generationAbortControllers.set(requestId, abortController);
    try {
      const result = await assembleSpindleBlocks(
        resolvedUserId,
        this.manifest.identifier,
        input,
        abortController.signal,
      );
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      const aborted = abortController.signal.aborted || err?.name === "AbortError";
      this.postToWorker({
        type: "response",
        requestId,
        error: aborted ? "AbortError: Assembly aborted" : err?.message ?? String(err),
      });
    } finally {
      this.generationAbortControllers.delete(requestId);
    }
  }

  // ─── Toast (free tier) ───────────────────────────────────────────────

  invokeCommand(commandId: string, context: SpindleCommandContextDTO, userId: string, frontendSessionId?: string): void {
    if (!this.acceptsUserInvocation(userId)) return;
    this.interactionApi.invokeCommand(commandId, context, userId, frontendSessionId);
  }

  getRegisteredCommands(): SpindleCommandDTO[] {
    return this.interactionApi.getRegisteredCommands();
  }

  private handleLog(level: "info" | "warn" | "error", message: string): void {
    // Detect the ready signal from the worker
    if (message === "__worker_ready__") {
      this.onWorkerReady?.();
      this.onWorkerReady = null;
      return;
    }

    // Detect the shutdown acknowledgement so stop() can resolve promptly
    // instead of always waiting for the 5s fallback timeout.
    if (message === "__worker_shutdown_ack__") {
      this.onWorkerShutdownAck?.();
      this.onWorkerShutdownAck = null;
      return;
    }

    const prefix = `[Spindle:${this.manifest.identifier}]`;
    switch (level) {
      case "info":
        console.log(prefix, message);
        break;
      case "warn":
        console.warn(prefix, message);
        break;
      case "error":
        console.error(prefix, message);
        break;
    }
  }

  // ─── Push Notifications (gated: "push_notification") ─────────────────

  // ─── Token Counting (free tier) ─────────────────────────────────────

  private normalizeTokenCountMessages(
    messages: Array<Pick<LlmMessageDTO, "role" | "content">>
  ): tokenizerSvc.TokenCountMessageLike[] {
    if (!Array.isArray(messages)) {
      throw new Error("messages must be an array");
    }

    return messages.map((message, index) => {
      const role = message?.role;
      const content = message?.content;
      if (role !== "system" && role !== "user" && role !== "assistant") {
        throw new Error(`messages[${index}].role must be system, user, or assistant`);
      }
      if (typeof content !== "string") {
        throw new Error(`messages[${index}].content must be a string`);
      }
      return { role, content };
    });
  }

  private async resolveTokenCountModel(
    userId: string,
    explicitModel?: string,
    modelSource: TokenModelSource = "main"
  ): Promise<{ model: string; modelSource: TokenModelSource }> {
    if (explicitModel !== undefined) {
      const model = String(explicitModel).trim();
      if (!model) {
        throw new Error("model must be a non-empty string");
      }
      return { model, modelSource: "explicit" };
    }

    if (modelSource === "sidecar") {
      const sidecar = getSidecarSettings(userId);
      if (!sidecar.connectionProfileId) {
        throw new Error("No sidecar connection configured");
      }

      const connection = connectionsSvc.resolveConnection(userId, sidecar.connectionProfileId);
      if (!connection) {
        throw new Error("Selected sidecar connection not found");
      }

      const model = String(sidecar.model || connection.model || "").trim();
      if (!model) {
        throw new Error("Selected sidecar connection does not have a model configured");
      }

      return { model, modelSource: "sidecar" };
    }

    const connection = connectionsSvc.resolveConnection(userId);
    if (!connection) {
      throw new Error("No default connection configured");
    }

    const model = String(connection.model || "").trim();
    if (!model) {
      throw new Error("Default connection does not have a model configured");
    }

    return { model, modelSource: "main" };
  }

  private async buildTokenCountResult(
    userId: string,
    input: string | tokenizerSvc.TokenCountMessageLike[],
    explicitModel?: string,
    modelSource: TokenModelSource = "main"
  ): Promise<TokenCountResult> {
    const { model, modelSource: resolvedSource } = await this.resolveTokenCountModel(userId, explicitModel, modelSource);
    const tokenizerId = tokenizerSvc.getTokenizerIdForModel(model);
    const { count, name } = await tokenizerSvc.resolveCounter(model);
    const text = Array.isArray(input)
      ? tokenizerSvc.flattenMessagesForTokenCount(input)
      : input;

    return {
      total_tokens: count(text),
      model,
      modelSource: resolvedSource,
      tokenizer_id: tokenizerId,
      tokenizer_name: name,
      approximate: name === tokenizerSvc.APPROXIMATE_TOKENIZER_NAME,
    };
  }

  private async handleUploadsGet(requestId: string, uploadId: string, userId?: string): Promise<void> {
    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const rec = spindleUploads.getUpload(uploadId);
      if (!rec || rec.ownerUserId !== resolvedUserId || rec.extensionIdentifier !== this.manifest.identifier) {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }
      const data = await spindleUploads.readUploadBytes(uploadId);
      this.postToWorker({ type: "response", requestId, result: { fileName: rec.fileName, size: data.byteLength, data } });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleUploadsReadChunk(requestId: string, uploadId: string, offset: number, userId?: string): Promise<void> {
    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const rec = spindleUploads.getUpload(uploadId);
      if (!rec || rec.ownerUserId !== resolvedUserId || rec.extensionIdentifier !== this.manifest.identifier) {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }
      const data = await spindleUploads.readUploadChunk(uploadId, offset);
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          fileName: rec.fileName,
          size: rec.declaredSize,
          offset,
          data,
          eof: offset + data.byteLength >= rec.declaredSize,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleUploadsDelete(requestId: string, uploadId: string, userId?: string): Promise<void> {
    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const rec = spindleUploads.getUpload(uploadId);
      if (!rec || rec.ownerUserId !== resolvedUserId || rec.extensionIdentifier !== this.manifest.identifier) {
        this.postToWorker({ type: "response", requestId, result: false });
        return;
      }
      spindleUploads.deleteUpload(uploadId);
      this.postToWorker({ type: "response", requestId, result: true });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleTokensCountText(
    requestId: string,
    text: string,
    model?: string,
    modelSource?: TokenModelSource,
    userId?: string
  ): Promise<void> {
    try {
      if (typeof text !== "string") {
        throw new Error("text must be a string");
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const result = await this.buildTokenCountResult(resolvedUserId, text, model, modelSource);
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleTokensCountTextBatch(
    requestId: string,
    texts: string[],
    model?: string,
    modelSource?: TokenModelSource,
    userId?: string
  ): Promise<void> {
    try {
      if (!Array.isArray(texts)) {
        throw new Error("texts must be an array of strings");
      }
      if (texts.length > tokenizerSvc.MAX_COUNT_BATCH_TEXTS) {
        throw new Error(`texts exceeds the ${tokenizerSvc.MAX_COUNT_BATCH_TEXTS}-item batch cap`);
      }
      for (let index = 0; index < texts.length; index++) {
        if (typeof texts[index] !== "string") {
          throw new Error(`texts[${index}] must be a string`);
        }
      }

      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const results: TokenCountBatchResult[] = [];
      for (let index = 0; index < texts.length; index++) {
        const result = await this.buildTokenCountResult(resolvedUserId, texts[index]!, model, modelSource);
        results.push({ ...result, index });
        if ((index + 1) % tokenizerSvc.COUNT_BATCH_YIELD_EVERY === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      this.postToWorker({ type: "response", requestId, result: results });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleTokensCountMessages(
    requestId: string,
    messages: Array<Pick<LlmMessageDTO, "role" | "content">>,
    model?: string,
    modelSource?: TokenModelSource,
    userId?: string
  ): Promise<void> {
    try {
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const normalized = this.normalizeTokenCountMessages(messages);
      const result = await this.buildTokenCountResult(resolvedUserId, normalized, model, modelSource);
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleTokensCountChat(
    requestId: string,
    chatId: string,
    model?: string,
    modelSource?: TokenModelSource,
    userId?: string
  ): Promise<void> {
    try {
      const chatOwnerId = this.getChatOwnerId(chatId);
      if (!chatOwnerId) throw new Error("Chat not found");
      this.enforceScopedUser(chatOwnerId);

      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (resolvedUserId && resolvedUserId !== chatOwnerId) {
        throw new Error("chatId does not belong to the requested userId");
      }

      const messages = getChatMessages(chatOwnerId, chatId).map((message) => ({
        role: this.mapChatRole(message.is_user, (message.extra || {}) as Record<string, unknown>),
        content: message.content,
      }));

      const result = await this.buildTokenCountResult(chatOwnerId, messages, model, modelSource);
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Frontend Process Lifecycle (free tier) ─────────────────────────

  // ─── UUID Generation (free tier) ────────────────────────────────────

  private handleUUIDGenerate(requestId: string, version: 4 | 7): void {
    try {
      if (version !== 4 && version !== 7) {
        throw new Error("UUID version must be 4 or 7");
      }
      const result = version === 4 ? uuidv4() : uuidv7();
      this.postToWorker({ type: "response", requestId, result });
    } catch (err) {
      this.postToWorker({ type: "response", requestId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // ─── Version (free tier) ────────────────────────────────────────────

  private async handleVersionGetBackend(requestId: string): Promise<void> {
    try {
      const version = await getBackendVersion();
      this.postToWorker({ type: "response", requestId, result: version });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleVersionGetFrontend(requestId: string): Promise<void> {
    try {
      const version = await getFrontendVersion();
      this.postToWorker({ type: "response", requestId, result: version });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleVersionGetCommit(requestId: string): Promise<void> {
    try {
      this.postToWorker({ type: "response", requestId, result: getLumiverseCommit() });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleVersionGetBranch(requestId: string): Promise<void> {
    try {
      this.postToWorker({ type: "response", requestId, result: getLumiverseBranch() });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleVersionGetInfo(requestId: string): Promise<void> {
    try {
      const info = await getLumiverseVersionInfo();
      this.postToWorker({ type: "response", requestId, result: info });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private async handleMacrosResolve(
    requestId: string,
    template: string,
    chatId?: string,
    characterId?: string,
    userId?: string,
    commit = true,
  ): Promise<void> {
    try {
      if (typeof template !== "string") throw new Error("A macro template string is required");
      if (chatId && !this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chat context requires the chats permission`);
      }
      if (characterId && !this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Character context requires the characters permission`);
      }

      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (resolvedUserId) this.enforceScopedUser(resolvedUserId);
      if (!resolvedUserId && (chatId || characterId)) throw new Error("userId is required for contextual macro resolution");

      const { evaluate, initMacros, registry } = await import("../macros");
      const { isTemporaryChatMetadata } = await import("../types/chat");
      const [charactersSvc, personasSvc, personaAddonStatesSvc] = await Promise.all([
        import("../services/characters.service"),
        import("../services/personas.service"),
        import("../services/persona-addon-states"),
      ]);
      const chat = chatId ? await chatsSvc.getChatAsync(resolvedUserId, chatId) : null;
      if (chatId && !chat) throw new Error("Chat not found");
      // Grants can change while the chat is being loaded.
      if (chat && !this.hasPermission("chats")) throw new Error(`${PERMISSION_DENIED_PREFIX} chats`);
      const allowedCharacterId = this.hasPermission("characters") ? characterId || chat?.character_id : null;
      if (characterId && !allowedCharacterId) throw new Error(`${PERMISSION_DENIED_PREFIX} characters`);
      const character = allowedCharacterId && charactersSvc.getCharacter(resolvedUserId, allowedCharacterId);
      if (characterId && !character) throw new Error("Character not found");
      const persona = resolvedUserId && this.hasPermission("personas") && !isTemporaryChatMetadata(chat?.metadata)
        ? personaAddonStatesSvc.resolvePersonaForChatMacros(resolvedUserId, personasSvc.resolvePersonaOrDefault(resolvedUserId), chat?.metadata ?? null)
        : null;
      const env = buildEnv({
        character: character || makeAssistantCharacter(),
        persona,
        chat: chat ?? EMPTY_MACRO_CHAT,
        messages: chat ? chatsSvc.getMessages(resolvedUserId, chat.id) : [],
        ...(!this.hasPermission("presets") ? { presetHistory: { names: [] } } : {}),
        generationType: "normal",
        commit: commit && this.hasPermission("chat_mutation"),
        connection: resolvedUserId && this.hasPermission("generation") ? connectionsSvc.resolveConnection(resolvedUserId) : null,
        userId: resolvedUserId || undefined,
      });
      env.extra.spindleRegexAccess = this.hasPermission("regex_scripts");
      initMacros();
      const result = await evaluate(template, env, registry);
      this.postToWorker({ type: "response", requestId, result: { text: result.text, diagnostics: result.diagnostics } });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Request/response plumbing ───────────────────────────────────────

  private resolveRequest(requestId: string, result: unknown): void {
    const pending = this.pendingRequests.get(requestId);
    if (pending && (!pending.rpcScopeId || pending.rpcScopeId === this.getDelegatedSharedRpcScope()?.id)) {
      this.pendingRequests.delete(requestId);
      pending.resolve(result);
    }
  }

  private rejectRequest(requestId: string, err: unknown): void {
    const pending = this.pendingRequests.get(requestId);
    if (pending && (!pending.rpcScopeId || pending.rpcScopeId === this.getDelegatedSharedRpcScope()?.id)) {
      this.pendingRequests.delete(requestId);
      pending.reject(err);
    }
  }
}
