import type {
  ActivatedWorldInfoEntryDTO,
  CharacterAvatarUploadDTO,
  CharacterDTO,
  ChatDTO,
  DatabankDocumentCreateDTO,
  DatabankDocumentDTO,
  DatabankDTO,
  GlobalAddonDTO,
  ImageDTO,
  ImageUploadDTO,
  PersonaDTO,
  RegexScopeDTO,
  RegexScriptDTO,
  RegexTargetDTO,
  WorldBookDTO,
  WorldBookEntryDTO,
} from "lumiverse-spindle-types";
import { PERMISSION_DENIED_PREFIX } from "lumiverse-spindle-types";
import * as spindleUploads from "./uploads";
import * as charactersSvc from "../services/characters.service";
import * as characterGallerySvc from "../services/character-gallery.service";
import * as chatsSvc from "../services/chats.service";
import { getCharacterWorldBookIds, setCharacterWorldBookIds } from "../utils/character-world-books";
import * as worldBooksSvc from "../services/world-books.service";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { pruneOrphanedWiState } from "../services/wi-state-prune.service";
import * as regexScriptsSvc from "../services/regex-scripts.service";
import * as databanksSvc from "../services/databank";
import * as filesSvc from "../services/files.service";
import * as personasSvc from "../services/personas.service";
import * as globalAddonsSvc from "../services/global-addons.service";
import * as settingsSvc from "../services/settings.service";
import * as imagesSvc from "../services/images.service";
import { IMAGE_READ_MAX_BYTES } from "./image-binary-contract";
import type { CharacterGalleryItemDTO, GalleryLinkInput } from "./gallery-models-contract";
import { prepareActivationPatterns } from "../services/regex-activation-inputs.service";
import type { ActivationPatternsOptions } from "./activation-patterns-contract";
import * as mediaSvc from "../services/media.service";
import * as audioSvc from "../services/audio.service";
import * as promptAssemblySvc from "../services/prompt-assembly.service";
import * as presetsSvc from "../services/presets.service";
import {
  mapPeerBookSourceToPersona,
  projectActivationProvenance,
  type ActivationProvenance,
} from "./activation-provenance";
import { getDb } from "../db/connection";
import { createHash } from "crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { extname, join, resolve } from "path";
import { tmpdir } from "os";

type ContentPermission = "characters" | "images" | "media" | "chats" | "world_books" | "databanks" | "personas" | "presets" | "regex_scripts";
type ContentApiPermission = ContentPermission | "regex_scripts_unrestricted" | "chat_mutation";
export type SpindleEntityExtensionEntity = worldBooksSvc.EntityExtensionEntity;

export function getEntityExtensionPermission(entity: string): ContentPermission {
  switch (entity) {
    case "world_book_entry": return "world_books";
    case "character": return "characters";
    case "preset": return "presets";
    default: throw new Error(`Unsupported extension entity ${entity}`);
  }
}
type ResolvedWorkerMediaSource = mediaSvc.ResolvedMediaSourceDTO & { cleanup?: () => void };

type InterimActivatedWorldInfoEntryDTO = Pick<ActivatedWorldInfoEntryDTO,
  "id" | "comment" | "keys" | "source" | "score" | "bookId" | "bookSource"
> & { activationProvenance?: ActivationProvenance; firstTriggeredForBook?: boolean };

type InterimWorldBookEntryDTO = WorldBookEntryDTO & { revision: number };

type ActivationProjectionInput = {
  id: string;
  comment: string;
  keys: string[];
  source: ActivatedWorldInfoEntryDTO["source"];
  score?: number;
  bookId?: string;
  bookSource?: unknown;
  activationProvenance?: unknown;
  firstTriggeredForBook?: unknown;
};

export function canExtensionMutateRegexScript(
  script: { owner_extension_identifier?: unknown; preset_id?: unknown },
  extensionIdentifier: string,
  hasUnrestrictedAccess = false,
): boolean {
  // Ownership alone decides mutability. `preset_id` is deliberately ignored: an
  // extension may bind a row it owns to a preset so the host's preset-delete
  // cascade reaps it, and it must keep managing that row while the link exists.
  // Host-owned rows (owner null) and rows owned by another extension stay locked.
  return hasUnrestrictedAccess || script.owner_extension_identifier === extensionIdentifier;
}

export function prepareSpindleRegexMutation(
  value: unknown,
  extensionIdentifier: string,
  allowUnownedMutation = false,
): {
  input: Record<string, unknown>;
  context: { extensionIdentifier: string; allowUnownedMutation?: boolean; extensionFolderVersion?: unknown };
} {
  const input = value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
  const hasFolderVersion = Object.prototype.hasOwnProperty.call(input, "folder_version");
  const extensionFolderVersion = input.folder_version;
  delete input.folder_version;
  return {
    input,
    context: {
      extensionIdentifier,
      ...(allowUnownedMutation ? { allowUnownedMutation: true } : {}),
      ...(hasFolderVersion ? { extensionFolderVersion } : {}),
    },
  };
}

export type SpindleBatchJsonValue =
  | null
  | boolean
  | number
  | string
  | SpindleBatchJsonValue[]
  | { [key: string]: SpindleBatchJsonValue };

export type SpindleBatchOperation = {
  domain: string;
  op: string;
  args: SpindleBatchJsonValue;
};

export type SpindleBatchResult =
  | { ok: true; result: SpindleBatchJsonValue }
  | { ok: false; error: string };

const MAX_SPINDLE_BATCH_OPS = 64;
const MAX_SPINDLE_BATCH_JSON_BYTES = 1 * 1024 * 1024;

export function projectActivatedWorldInfoEntryForRpc(
  entry: ActivationProjectionInput,
): InterimActivatedWorldInfoEntryDTO {
  const bookSource = mapPeerBookSourceToPersona(entry.bookSource);
  const activationProvenance = projectActivationProvenance(entry.activationProvenance);
  const firstTriggeredForBook = typeof entry.firstTriggeredForBook === "boolean"
    ? entry.firstTriggeredForBook
    : undefined;
  return {
    id: entry.id,
    comment: entry.comment,
    keys: entry.keys,
    source: entry.source,
    score: entry.score,
    bookId: entry.bookId,
    ...(bookSource === undefined ? {} : { bookSource }),
    ...(activationProvenance === undefined ? {} : { activationProvenance }),
    ...(firstTriggeredForBook === undefined ? {} : { firstTriggeredForBook }),
  };
}

export type WorkerHostContentApiContext = {
  manifest: { identifier: string };
  hasPermission: (permission: ContentApiPermission) => boolean;
  resolveEffectiveUserId: (requestUserId?: string) => string | null;
  enforceScopedUser: (userId: string | null | undefined) => void;
  setEntityExtensionNamespace?: typeof worldBooksSvc.setEntityExtensionNamespace;
  postResponse: (message: { type: "response"; requestId: string; result?: unknown; error?: string }) => void;
};

function touchedWorldBookIds(events: ReadonlyArray<{ event: string; payload: unknown }>): Set<string> {
  const ids = new Set<string>();
  for (const { event, payload } of events) {
    const record = payload as { id?: unknown; worldBookId?: unknown } | null;
    const id = event === EventType.WORLD_BOOK_CHANGED ? record?.id
      : event === EventType.WORLD_BOOK_ENTRY_CHANGED || event === EventType.WORLD_BOOK_ENTRY_DELETED ? record?.worldBookId
      : undefined;
    if (typeof id === "string" && id) ids.add(id);
  }
  return ids;
}

/** Content CRUD and media conversion surface exposed to one Spindle extension. */
export class WorkerHostContentApi {
  constructor(private readonly context: WorkerHostContentApiContext) {}

  private get manifest(): { identifier: string } { return this.context.manifest; }
  private hasPermission(permission: ContentApiPermission): boolean { return this.context.hasPermission(permission); }
  private resolveEffectiveUserId(userId?: string): string | null { return this.context.resolveEffectiveUserId(userId); }
  private enforceScopedUser(userId: string | null | undefined): void { this.context.enforceScopedUser(userId); }
  private postToWorker(message: { type: "response"; requestId: string; result?: unknown; error?: string }): void { this.context.postResponse(message); }

  private toCharacterDTO(c: any): CharacterDTO & { avatar_url: string | null } {
    return {
      id: c.id,
      name: c.name,
      description: c.description || "",
      personality: c.personality || "",
      scenario: c.scenario || "",
      first_mes: c.first_mes || "",
      mes_example: c.mes_example || "",
      creator_notes: c.creator_notes || "",
      system_prompt: c.system_prompt || "",
      post_history_instructions: c.post_history_instructions || "",
      tags: Array.isArray(c.tags) ? c.tags : [],
      alternate_greetings: Array.isArray(c.alternate_greetings) ? c.alternate_greetings : [],
      creator: c.creator || "",
      image_id: c.image_id || null,
      avatar_url: c.image_id && c.user_id ? imagesSvc.getImage(c.user_id, c.image_id, { specificity: "sm" })?.url ?? null : null,
      world_book_ids: getCharacterWorldBookIds(c.extensions),
      extensions: c.extensions || {},
      created_at: c.created_at,
      updated_at: c.updated_at,
    };
  }

  /**
   * Normalize and dedupe a `world_book_ids` input from an extension. Filters
   * out non-string and empty entries, deduplicates while preserving order.
   */
  private sanitizeWorldBookIds(input: unknown): string[] {
    if (!Array.isArray(input)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of input) {
      if (typeof id !== "string" || !id.trim()) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  handleCharactersList(
    requestId: string,
    limit?: number,
    offset?: number,
    userId?: string,
    search?: string,
    includeSystem?: boolean,
  ): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (search !== undefined && (typeof search !== "string" || search.length > 200)) throw new Error("search must be a string of at most 200 characters");
      if (includeSystem !== undefined && typeof includeSystem !== "boolean") throw new Error("includeSystem must be a boolean");
      const pagination = { limit: Math.min(Math.max(Math.trunc(limit || 50), 1), 200), offset: Math.max(Math.trunc(offset || 0), 0) };
      const query = search?.trim();
      const systemOpts = { includeSystem: includeSystem === true };
      const result = query
        ? charactersSvc.listCharacterSummaries(resolvedUserId, pagination, { search: query, ...systemOpts })
        : charactersSvc.listCharacters(resolvedUserId, pagination, systemOpts);
      const data = query
        ? result.data.map(c => charactersSvc.getCharacter(resolvedUserId, c.id)).filter(c => c !== null)
        : result.data;
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: data.map((c) => this.toCharacterDTO(c)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleCharactersGet(requestId: string, characterId: string, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const c = charactersSvc.getCharacter(resolvedUserId, characterId);
      this.postToWorker({
        type: "response",
        requestId,
        result: c ? this.toCharacterDTO(c) : null,
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private galleryItemDTO(item: CharacterGalleryItemDTO): CharacterGalleryItemDTO {
    const { id, image_id, reference, caption, sort_order, created_at, width, height, mime_type } = item;
    return { id, image_id, reference, caption, sort_order, created_at, width, height, mime_type };
  }

  handleCharactersGetGallery(requestId: string, characterId: string, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const items = characterGallerySvc.listGallery(resolvedUserId, characterId, { registerReferences: false }).map(this.galleryItemDTO);
      this.postToWorker({ type: "response", requestId, result: items });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleCharactersAddToGallery(requestId: string, characterId: string, input: GalleryLinkInput, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      if (!this.hasPermission("images")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const identifier = this.manifest.identifier;
      if (!identifier?.trim()) throw new Error("Extension identifier is required");
      const item = characterGallerySvc.linkExistingGalleryImage(resolvedUserId, characterId, input, identifier);
      this.postToWorker({ type: "response", requestId, result: this.galleryItemDTO(item) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleCharactersCreate(requestId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Character name is required");
      }

      const createInput: any = {
        name: input.name,
        description: input.description,
        personality: input.personality,
        scenario: input.scenario,
        first_mes: input.first_mes,
        mes_example: input.mes_example,
        creator_notes: input.creator_notes,
        system_prompt: input.system_prompt,
        post_history_instructions: input.post_history_instructions,
        tags: input.tags,
        alternate_greetings: input.alternate_greetings,
        creator: input.creator,
      };
      if (input.world_book_ids !== undefined || input.extensions !== undefined) {
        const ids = this.sanitizeWorldBookIds(input.world_book_ids);
        createInput.extensions = setCharacterWorldBookIds(
          input.extensions && typeof input.extensions === "object" && !Array.isArray(input.extensions)
            ? input.extensions
            : {},
          ids,
        );
      }
      const c = charactersSvc.createCharacter(resolvedUserId, createInput);
      this.postToWorker({ type: "response", requestId, result: this.toCharacterDTO(c) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleCharactersSetAvatar(
    requestId: string,
    characterId: string,
    avatar: CharacterAvatarUploadDTO,
    userId?: string,
  ): void {
    (async () => {
      try {
        if (!this.hasPermission("characters")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        if (!(avatar?.data instanceof Uint8Array) || avatar.data.byteLength === 0) {
          throw new Error("Avatar data must be a non-empty Uint8Array");
        }

        const mimeType = typeof avatar.mime_type === "string" && avatar.mime_type.trim()
          ? avatar.mime_type.trim()
          : "image/png";
        const filename = typeof avatar.filename === "string" && avatar.filename.trim()
          ? avatar.filename.trim()
          : "avatar.png";

        const avatarBytes = Uint8Array.from(avatar.data);
        const file = new File([avatarBytes.buffer], filename, { type: mimeType });
        const updated = await charactersSvc.replaceCharacterAvatar(resolvedUserId, characterId, file);
        if (!updated) throw new Error("Character not found");

        this.postToWorker({ type: "response", requestId, result: this.toCharacterDTO(updated) });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleCharactersUpdate(requestId: string, characterId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const update: any = {};
      const passthroughFields = [
        "name", "description", "personality", "scenario", "first_mes",
        "mes_example", "creator_notes", "system_prompt", "post_history_instructions",
        "tags", "alternate_greetings", "creator",
      ] as const;
      for (const field of passthroughFields) {
        if (input?.[field] !== undefined) update[field] = input[field];
      }

      const existing = charactersSvc.getCharacter(resolvedUserId, characterId);
      if (!existing) throw new Error("Character not found");

      let mergedExtensions: Record<string, any> | undefined;
      if (input?.extensions !== undefined) {
        if (typeof input.extensions !== "object" || Array.isArray(input.extensions)) {
          throw new Error("extensions must be a plain object");
        }
        mergedExtensions = { ...existing.extensions, ...input.extensions };
      }

      if (input?.world_book_ids !== undefined) {
        const ids = this.sanitizeWorldBookIds(input.world_book_ids);
        update.extensions = setCharacterWorldBookIds(mergedExtensions || existing.extensions || {}, ids);
      } else if (mergedExtensions !== undefined) {
        update.extensions = mergedExtensions;
      }

      const c = charactersSvc.updateCharacter(resolvedUserId, characterId, update, { preserveGalleryReferences: true });
      if (!c) throw new Error("Character not found");
      this.postToWorker({ type: "response", requestId, result: this.toCharacterDTO(c) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleCharactersDelete(requestId: string, characterId: string, userId?: string): void {
    try {
      if (!this.hasPermission("characters")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} characters — Characters permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = charactersSvc.deleteCharacter(resolvedUserId, characterId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Images CRUD (gated: "images") ─────────────────────────────────

  async handleImagesReadBinary(requestId: string, imageId: string, userId?: string): Promise<void> {
    try {
      if (!this.hasPermission("images")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} images - Images permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      if (typeof imageId !== "string" || !imageId) throw new Error("imageId is required");
      const path = await imagesSvc.getImageFilePath(resolvedUserId, imageId);
      if (!path) throw new Error("Image not found");
      const file = Bun.file(path);
      const sizeLimitError = `Image exceeds the ${IMAGE_READ_MAX_BYTES / (1024 * 1024)} MiB binary read limit`;
      if (file.size > IMAGE_READ_MAX_BYTES) throw new Error(sizeLimitError);
      const data = new Uint8Array(await file.slice(0, IMAGE_READ_MAX_BYTES + 1).arrayBuffer());
      if (data.byteLength > IMAGE_READ_MAX_BYTES) throw new Error(sizeLimitError);
      this.postToWorker({ type: "response", requestId, result: data });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private toImageDTO(img: any): ImageDTO {
    return {
      id: img.id,
      original_filename: img.original_filename || "",
      mime_type: img.mime_type || "",
      width: img.width ?? null,
      height: img.height ?? null,
      has_thumbnail: !!img.has_thumbnail,
      url: img.url,
      specificity: img.specificity || "full",
      owner_extension_identifier: img.owner_extension_identifier ?? null,
      owner_character_id: img.owner_character_id ?? null,
      owner_chat_id: img.owner_chat_id ?? null,
      created_at: img.created_at,
    };
  }

  handleImagesList(
    requestId: string,
    limit?: number,
    offset?: number,
    specificity?: imagesSvc.ImageSpecificity,
    onlyOwned?: boolean,
    characterId?: string,
    chatId?: string,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("images")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = imagesSvc.listImages(resolvedUserId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
        specificity: specificity || "full",
        owner_extension_identifier: onlyOwned ? this.manifest.identifier : undefined,
        owner_character_id: characterId,
        owner_chat_id: chatId,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((img) => this.toImageDTO(img)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleImagesGet(
    requestId: string,
    imageId: string,
    specificity?: imagesSvc.ImageSpecificity,
    onlyOwned?: boolean,
    characterId?: string,
    chatId?: string,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("images")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const img = imagesSvc.getImage(resolvedUserId, imageId, {
        specificity: specificity || "full",
        owner_extension_identifier: onlyOwned ? this.manifest.identifier : undefined,
        owner_character_id: characterId,
        owner_chat_id: chatId,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: img ? this.toImageDTO(img) : null,
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleImagesUpload(requestId: string, input: any, userId?: string): void {
    (async () => {
      try {
        if (!this.hasPermission("images")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        if (!(input?.data instanceof Uint8Array) || input.data.byteLength === 0) {
          throw new Error("Image data must be a non-empty Uint8Array");
        }

        const mimeType = typeof input?.mime_type === "string" && input.mime_type.trim()
          ? input.mime_type.trim()
          : "image/png";
        const filename = typeof input?.filename === "string" && input.filename.trim()
          ? input.filename.trim()
          : "image.png";

        const imageBytes = Uint8Array.from(input.data);
        const file = new File([imageBytes.buffer], filename, { type: mimeType });
        // Spindle image uploads are ordinary raster writes, so opt into the
        // bounded/recoverable processing queue directly instead of relying on
        // uploadImage's media-type dispatch defaults.
        const img = await imagesSvc.uploadImageDeferred(resolvedUserId, file, {
          owner_extension_identifier: this.manifest.identifier,
          owner_character_id: typeof input?.owner_character_id === "string" && input.owner_character_id.trim()
            ? input.owner_character_id.trim()
            : undefined,
          owner_chat_id: typeof input?.owner_chat_id === "string" && input.owner_chat_id.trim()
            ? input.owner_chat_id.trim()
            : undefined,
          skip_thumbnail_processing: input?.skip_thumbnail_processing === true,
        });

        this.postToWorker({ type: "response", requestId, result: this.toImageDTO(img) });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleImagesUploadMany(
    requestId: string,
    items: any[],
    userId?: string,
    concurrency?: number,
  ): void {
    (async () => {
      try {
        if (!this.hasPermission("images")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        if (!Array.isArray(items)) {
          throw new Error("items must be an array of ImageUploadDTO");
        }

        const normalised: imagesSvc.UploadImagesItem[] = new Array(items.length);
        const failures: Array<{ index: number; error: string }> = [];
        for (let i = 0; i < items.length; i++) {
          const input = items[i];
          if (!input || typeof input !== "object") {
            failures.push({ index: i, error: "item must be an object" });
            continue;
          }
          if (!(input.data instanceof Uint8Array) || input.data.byteLength === 0) {
            failures.push({ index: i, error: "Image data must be a non-empty Uint8Array" });
            continue;
          }
          normalised[i] = {
            data: input.data,
            filename: typeof input.filename === "string" && input.filename.trim()
              ? input.filename.trim()
              : "image.png",
            mime_type: typeof input.mime_type === "string" && input.mime_type.trim()
              ? input.mime_type.trim()
              : "image/png",
            ...(typeof input.owner_character_id === "string" && input.owner_character_id.trim()
              ? { owner_character_id: input.owner_character_id.trim() }
              : {}),
            ...(typeof input.owner_chat_id === "string" && input.owner_chat_id.trim()
              ? { owner_chat_id: input.owner_chat_id.trim() }
              : {}),
            skip_thumbnail_processing: input.skip_thumbnail_processing === true,
          };
        }

        const validIndices: number[] = [];
        const validItems: imagesSvc.UploadImagesItem[] = [];
        for (let i = 0; i < normalised.length; i++) {
          if (normalised[i] !== undefined) {
            validIndices.push(i);
            validItems.push(normalised[i]!);
          }
        }

        const batchResults = await imagesSvc.uploadImages(resolvedUserId, validItems, {
          owner_extension_identifier: this.manifest.identifier,
          concurrency,
          deferProcessing: true,
        });

        const results: Array<{ id?: string; error?: string }> = new Array(items.length);
        for (const f of failures) results[f.index] = { error: f.error };
        for (let k = 0; k < validIndices.length; k++) {
          const out = batchResults[k]!;
          results[validIndices[k]!] = out.id !== undefined
            ? { id: out.id }
            : { error: out.error ?? "unknown error" };
        }

        this.postToWorker({ type: "response", requestId, result: results });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleImagesUploadFromDataUrl(
    requestId: string,
    dataUrl: string,
    originalFilename?: string,
    ownerCharacterId?: string,
    ownerChatId?: string,
    skipThumbnailProcessing?: boolean,
    userId?: string,
  ): void {
    (async () => {
      try {
        if (!this.hasPermission("images")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        if (typeof dataUrl !== "string" || !dataUrl.trim()) {
          throw new Error("dataUrl is required");
        }

        const img = await imagesSvc.saveImageFromDataUrl(resolvedUserId, dataUrl, originalFilename, {
          owner_extension_identifier: this.manifest.identifier,
          owner_character_id: typeof ownerCharacterId === "string" && ownerCharacterId.trim()
            ? ownerCharacterId.trim()
            : undefined,
          owner_chat_id: typeof ownerChatId === "string" && ownerChatId.trim()
            ? ownerChatId.trim()
            : undefined,
          skip_thumbnail_processing: skipThumbnailProcessing === true,
        });
        this.postToWorker({ type: "response", requestId, result: this.toImageDTO(img) });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleImagesDelete(requestId: string, imageId: string, userId?: string): void {
    try {
      if (!this.hasPermission("images")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = imagesSvc.deleteImage(resolvedUserId, imageId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleImagesDeleteMany(requestId: string, imageIds: string[], userId?: string): void {
    void (async () => {
      try {
        if (!this.hasPermission("images")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} images — Images permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);
        if (!Array.isArray(imageIds)) throw new Error("imageIds must be an array");

        const deleted = await imagesSvc.deleteImagesBulk(resolvedUserId, imageIds);
        this.postToWorker({ type: "response", requestId, result: deleted });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  private tempExtensionForMediaSource(filename?: string, mimeType?: string): string {
    const explicit = extname(filename || "").trim().toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(explicit)) return explicit;

    switch ((mimeType || "").trim().toLowerCase()) {
      case "video/mp4":
        return ".mp4";
      case "video/webm":
        return ".webm";
      case "video/quicktime":
        return ".mov";
      case "video/x-m4v":
        return ".m4v";
      case "video/x-matroska":
        return ".mkv";
      case "audio/mpeg":
      case "audio/mp3":
        return ".mp3";
      case "audio/wav":
      case "audio/x-wav":
        return ".wav";
      case "audio/ogg":
      case "audio/ogg; codecs=opus":
      case "audio/opus":
        return ".ogg";
      case "audio/aac":
        return ".aac";
      case "audio/flac":
        return ".flac";
      case "audio/mp4":
        return ".m4a";
      case "audio/webm":
        return ".webm";
      case "image/png":
        return ".png";
      case "image/jpeg":
        return ".jpg";
      case "image/webp":
        return ".webp";
      case "image/gif":
        return ".gif";
      case "image/avif":
        return ".avif";
      case "image/svg+xml":
        return ".svg";
      default:
        return ".bin";
    }
  }

  private async resolveMediaSource(
    source: mediaSvc.MediaSourceDTO,
    resolvedUserId: string,
  ): Promise<ResolvedWorkerMediaSource> {
    if (!source || typeof source !== "object") {
      throw new Error("input.source is required");
    }

    switch (source.kind) {
      case "inline": {
        if (!(source.data instanceof Uint8Array) || source.data.byteLength === 0) {
          throw new Error("inline media source data must be a non-empty Uint8Array");
        }
        const workdir = mkdtempSync(join(tmpdir(), "lumiverse-spindle-media-src-"));
        const filename = typeof source.filename === "string" && source.filename.trim()
          ? source.filename.trim()
          : `inline${this.tempExtensionForMediaSource(undefined, source.mime_type)}`;
        const ext = this.tempExtensionForMediaSource(filename, source.mime_type);
        const path = join(workdir, `input${ext}`);
        await Bun.write(path, source.data);
        return {
          path,
          filename,
          mime_type: typeof source.mime_type === "string" && source.mime_type.trim()
            ? source.mime_type.trim()
            : undefined,
          cleanup: () => {
            try {
              rmSync(workdir, { recursive: true, force: true });
            } catch {
              /* ignore cleanup failure */
            }
          },
        };
      }
      case "upload": {
        const uploadId = typeof source.upload_id === "string" ? source.upload_id.trim() : "";
        if (!uploadId) throw new Error("upload media source requires upload_id");
        const rec = spindleUploads.getUpload(uploadId);
        if (!rec || rec.ownerUserId !== resolvedUserId || rec.extensionIdentifier !== this.manifest.identifier) {
          throw new Error("upload media source not found");
        }
        return {
          path: rec.path,
          filename: (typeof source.filename === "string" && source.filename.trim()) ? source.filename.trim() : rec.fileName,
          mime_type: typeof source.mime_type === "string" && source.mime_type.trim()
            ? source.mime_type.trim()
            : undefined,
        };
      }
      case "image": {
        const imageId = typeof source.image_id === "string" ? source.image_id.trim() : "";
        if (!imageId) throw new Error("image media source requires image_id");
        const image = await imagesSvc.getImageAsync(resolvedUserId, imageId);
        if (!image) throw new Error("image media source not found");
        const path = await imagesSvc.getImageFilePath(resolvedUserId, imageId);
        if (!path) throw new Error("image media source file not found");
        return {
          path,
          filename: image.original_filename || image.id,
          mime_type: image.mime_type || undefined,
        };
      }
      case "audio": {
        const audioId = typeof source.audio_id === "string" ? source.audio_id.trim() : "";
        if (!audioId) throw new Error("audio media source requires audio_id");
        const audio = await audioSvc.getAudioAsync(resolvedUserId, audioId);
        if (!audio) throw new Error("audio media source not found");
        const path = await audioSvc.getAudioFilePathAsync(resolvedUserId, audioId);
        if (!path) throw new Error("audio media source file not found");
        return {
          path,
          filename: audio.original_filename || audio.filename,
          mime_type: audio.mime_type || undefined,
        };
      }
      default:
        throw new Error("unsupported media source kind");
    }
  }

  private cleanupResolvedMediaSource(source: ResolvedWorkerMediaSource | null | undefined): void {
    try {
      source?.cleanup?.();
    } catch {
      /* ignore cleanup failure */
    }
  }

  handleMediaAudioConvert(requestId: string, input: mediaSvc.MediaConvertAudioRequestDTO): void {
    (async () => {
      let source: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        source = await this.resolveMediaSource(input?.source as mediaSvc.MediaSourceDTO, resolvedUserId);
        const result = await mediaSvc.convertAudio(source, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(source);
      }
    })();
  }

  handleMediaVideoConvert(requestId: string, input: mediaSvc.MediaConvertVideoRequestDTO): void {
    (async () => {
      let source: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        source = await this.resolveMediaSource(input?.source as mediaSvc.MediaSourceDTO, resolvedUserId);
        mediaSvc.assertLikelyVideoSource(source);
        const result = await mediaSvc.convertVideo(source, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(source);
      }
    })();
  }

  handleMediaVideoTranscode(requestId: string, input: mediaSvc.MediaTranscodeVideoRequestDTO): void {
    (async () => {
      let source: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        source = await this.resolveMediaSource(input?.source as mediaSvc.MediaSourceDTO, resolvedUserId);
        mediaSvc.assertLikelyVideoSource(source);
        const result = await mediaSvc.transcodeVideo(source, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(source);
      }
    })();
  }

  handleMediaVideoRemoveAudio(requestId: string, input: mediaSvc.MediaRemoveAudioFromVideoRequestDTO): void {
    (async () => {
      let source: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        source = await this.resolveMediaSource(input?.source as mediaSvc.MediaSourceDTO, resolvedUserId);
        mediaSvc.assertLikelyVideoSource(source);
        const result = await mediaSvc.removeAudioFromVideo(source, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(source);
      }
    })();
  }

  handleMediaVideoAddAudio(requestId: string, input: mediaSvc.MediaAddAudioToVideoRequestDTO): void {
    (async () => {
      let video: ResolvedWorkerMediaSource | null = null;
      let audio: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        video = await this.resolveMediaSource(input?.video as mediaSvc.MediaSourceDTO, resolvedUserId);
        audio = await this.resolveMediaSource(input?.audio as mediaSvc.MediaSourceDTO, resolvedUserId);
        mediaSvc.assertLikelyVideoSource(video, "video");
        const result = await mediaSvc.addAudioToVideo(video, audio, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(video);
        this.cleanupResolvedMediaSource(audio);
      }
    })();
  }

  handleMediaVideoFromImageAudio(requestId: string, input: mediaSvc.MediaCreateVideoFromImageAndAudioRequestDTO): void {
    (async () => {
      let image: ResolvedWorkerMediaSource | null = null;
      let audio: ResolvedWorkerMediaSource | null = null;
      try {
        if (!this.hasPermission("media")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} media — Media permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(input?.userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        image = await this.resolveMediaSource(input?.image as mediaSvc.MediaSourceDTO, resolvedUserId);
        audio = await this.resolveMediaSource(input?.audio as mediaSvc.MediaSourceDTO, resolvedUserId);
        mediaSvc.assertLikelyImageSource(image, "image");
        const result = await mediaSvc.createVideoFromImageAndAudio(image, audio, input);
        this.postToWorker({ type: "response", requestId, result });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
      } finally {
        this.cleanupResolvedMediaSource(image);
        this.cleanupResolvedMediaSource(audio);
      }
    })();
  }

  // ─── Chats CRUD (gated: "chats") ──────────────────────────────────

  private toChatDTO(c: any): ChatDTO & { variable_revision?: string } {
    return {
      id: c.id,
      character_id: c.character_id,
      name: c.name || "",
      metadata: (typeof c.metadata === "object" && c.metadata) ? c.metadata : {},
      ...(typeof c.metadata?._swipe_variable_state?.revision === "string" ? { variable_revision: c.metadata._swipe_variable_state.revision } : {}),
      created_at: c.created_at,
      updated_at: c.updated_at,
    };
  }

  handleChatsList(
    requestId: string,
    characterId?: string,
    limit?: number,
    offset?: number,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = chatsSvc.listChats(
        resolvedUserId,
        { limit: Math.min(limit || 50, 200), offset: offset || 0 },
        characterId,
      );
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((c) => this.toChatDTO(c)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleChatsGet(requestId: string, chatId: string, userId?: string): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const c = chatsSvc.getChat(resolvedUserId, chatId);
      this.postToWorker({ type: "response", requestId, result: c ? this.toChatDTO(c) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleChatsGetActive(requestId: string, userId?: string): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const setting = settingsSvc.getSetting(resolvedUserId, "activeChatId");
      if (!setting?.value || typeof setting.value !== "string") {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }

      const chat = chatsSvc.getChat(resolvedUserId, setting.value);
      this.postToWorker({ type: "response", requestId, result: chat ? this.toChatDTO(chat) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleChatsUpdate(requestId: string, chatId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const before = chatsSvc.getChat(resolvedUserId, chatId);
      let c = chatsSvc.updateChat(resolvedUserId, chatId, input || {});
      if (!c) throw new Error("Chat not found");
      // Spindle metadata updates are full replaces, so book attachments can
      // change (or vanish) on any metadata write — mirror the REST routes'
      // orphaned wi_state pruning.
      if (input?.metadata !== undefined) {
        const beforeIds = JSON.stringify(before?.metadata?.chat_world_book_ids ?? []);
        const afterIds = JSON.stringify(c.metadata?.chat_world_book_ids ?? []);
        if (beforeIds !== afterIds) {
          c = pruneOrphanedWiState(resolvedUserId, c);
        }
      }
      this.postToWorker({ type: "response", requestId, result: this.toChatDTO(c) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleChatsCompareAndSetMetadata(requestId: string, chatId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      // The comparison result can disclose message text, selection and metadata,
      // so require the same permission as chat.getMessages().
      if (!this.hasPermission("chat_mutation")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chat_mutation — Chat mutation permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const isPlainObject = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);
      if (!isPlainObject(input?.expected_metadata) || !isPlainObject(input?.metadata)) {
        throw new Error("expected_metadata and metadata must be objects");
      }
      if (input.expected_last_message_id !== undefined && input.expected_last_message_id !== null &&
          (typeof input.expected_last_message_id !== "string" || !input.expected_last_message_id)) {
        throw new Error("Invalid expected_last_message_id");
      }
      const message = input.expected_message;
      if (message !== undefined && (!isPlainObject(message) || typeof message.id !== "string" || !message.id ||
          !Number.isSafeInteger(message.swipe_id) || message.swipe_id < 0 || !Array.isArray(message.swipes) ||
          !message.swipes.every((value: unknown) => typeof value === "string") || !isPlainObject(message.metadata))) {
        throw new Error("Invalid expected_message");
      }
      let chat = chatsSvc.compareAndSetChatMetadata(resolvedUserId, chatId, input);
      if (chat && JSON.stringify(input.expected_metadata.chat_world_book_ids ?? []) !== JSON.stringify(chat.metadata.chat_world_book_ids ?? [])) {
        chat = pruneOrphanedWiState(resolvedUserId, chat);
      }
      this.postToWorker({ type: "response", requestId, result: chat ? this.toChatDTO(chat) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleChatsDelete(requestId: string, chatId: string, userId?: string): void {
    try {
      if (!this.hasPermission("chats")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} chats — Chats permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = chatsSvc.deleteChat(resolvedUserId, chatId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── World Books CRUD (gated: "world_books") ─────────────────────────

  private toWorldBookDTO(wb: any): WorldBookDTO {
    return {
      id: wb.id,
      name: wb.name || "",
      description: wb.description || "",
      metadata: (typeof wb.metadata === "object" && wb.metadata) ? wb.metadata : {},
      created_at: wb.created_at,
      updated_at: wb.updated_at,
    };
  }

  private toWorldBookEntryDTO(e: any): InterimWorldBookEntryDTO {
    return {
      id: e.id,
      world_book_id: e.world_book_id,
      uid: e.uid || "",
      key: Array.isArray(e.key) ? e.key : [],
      keysecondary: Array.isArray(e.keysecondary) ? e.keysecondary : [],
      content: e.content || "",
      comment: e.comment || "",
      position: e.position ?? 0,
      depth: e.depth ?? 4,
      role: e.role || null,
      order_value: e.order_value ?? 100,
      selective: !!e.selective,
      constant: !!e.constant,
      disabled: !!e.disabled,
      group_name: e.group_name || "",
      group_override: !!e.group_override,
      group_weight: e.group_weight ?? 100,
      probability: e.probability ?? 100,
      scan_depth: e.scan_depth ?? null,
      case_sensitive: !!e.case_sensitive,
      match_whole_words: !!e.match_whole_words,
      automation_id: e.automation_id || null,
      use_regex: !!e.use_regex,
      prevent_recursion: !!e.prevent_recursion,
      exclude_recursion: !!e.exclude_recursion,
      delay_until_recursion: !!e.delay_until_recursion,
      priority: e.priority ?? 10,
      sticky: e.sticky ?? 0,
      cooldown: e.cooldown ?? 0,
      delay: e.delay ?? 0,
      selective_logic: e.selective_logic ?? 0,
      use_probability: e.use_probability !== undefined ? !!e.use_probability : true,
      vectorized: !!e.vectorized,
      exclude_greeting: !!e.exclude_greeting,
      extensions: (typeof e.extensions === "object" && e.extensions) ? e.extensions : {},
      revision: e.revision,
      created_at: e.created_at,
      updated_at: e.updated_at,
    };
  }

  handleWorldBooksList(requestId: string, limit?: number, offset?: number, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = worldBooksSvc.listWorldBooks(resolvedUserId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((wb) => this.toWorldBookDTO(wb)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksGet(requestId: string, worldBookId: string, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const wb = worldBooksSvc.getWorldBook(resolvedUserId, worldBookId);
      this.postToWorker({ type: "response", requestId, result: wb ? this.toWorldBookDTO(wb) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksCreate(requestId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("World book name is required");
      }

      const wb = worldBooksSvc.createWorldBook(resolvedUserId, {
        name: input.name,
        description: input.description,
        metadata: input.metadata,
      });
      this.postToWorker({ type: "response", requestId, result: this.toWorldBookDTO(wb) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksUpdate(requestId: string, worldBookId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const wb = worldBooksSvc.updateWorldBook(resolvedUserId, worldBookId, input || {});
      if (!wb) throw new Error("World book not found");
      this.postToWorker({ type: "response", requestId, result: this.toWorldBookDTO(wb) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  async handleWorldBooksDelete(requestId: string, worldBookId: string, userId?: string): Promise<void> {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = await worldBooksSvc.deleteWorldBook(resolvedUserId, worldBookId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── World Book Entries CRUD (gated: "world_books") ───────────────────

  handleWorldBookEntriesList(
    requestId: string,
    worldBookId: string,
    limit?: number,
    offset?: number,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = worldBooksSvc.listEntriesPaginated(resolvedUserId, worldBookId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((e) => this.toWorldBookEntryDTO(e)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBookEntriesGet(requestId: string, entryId: string, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const entry = worldBooksSvc.getEntry(resolvedUserId, entryId);
      this.postToWorker({ type: "response", requestId, result: entry ? this.toWorldBookEntryDTO(entry) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBookEntriesCreate(requestId: string, worldBookId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const entry = worldBooksSvc.createEntry(resolvedUserId, worldBookId, input || {});
      if (!entry) throw new Error("World book not found");
      this.postToWorker({ type: "response", requestId, result: this.toWorldBookEntryDTO(entry) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBookEntriesUpdate(requestId: string, entryId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const entry = worldBooksSvc.updateEntry(resolvedUserId, entryId, input || {});
      if (!entry) throw new Error("World book entry not found");
      this.postToWorker({ type: "response", requestId, result: this.toWorldBookEntryDTO(entry) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  async handleWorldBookEntriesDelete(requestId: string, entryId: string, userId?: string): Promise<void> {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = await worldBooksSvc.deleteEntry(resolvedUserId, entryId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleEntityExtensionSet(
    requestId: string,
    entity: SpindleEntityExtensionEntity,
    entityId: string,
    namespace: string,
    value: unknown,
    userId?: string,
  ): void {
    try {
      const permission = getEntityExtensionPermission(entity);
      if (!this.hasPermission(permission)) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} ${permission}`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      if (typeof namespace !== "string") throw new Error("namespace is required");
      const jsonValue = value === null ? null : this.toBatchJson(value);

      const setEntityExtensionNamespace = this.context.setEntityExtensionNamespace ?? worldBooksSvc.setEntityExtensionNamespace;
      const result = setEntityExtensionNamespace(
        resolvedUserId,
        entity,
        entityId,
        namespace,
        jsonValue,
      );
      if (!result) throw new Error(`${entity} not found or not owned by the effective user`);
      this.postToWorker({ type: "response", requestId, result: this.toBatchJson(result) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
    }
  }

  handleWorldBooksEntrySetExtension(
    requestId: string,
    entryId: string,
    namespace: string,
    value: unknown,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      if (typeof namespace !== "string") throw new Error("namespace is required");
      const jsonValue = value === null ? null : this.toBatchJson(value);

      const result = worldBooksSvc.setEntityExtensionNamespace(
        resolvedUserId,
        "world_book_entry",
        entryId,
        namespace,
        jsonValue,
      );
      if (!result) throw new Error("World book entry not found");
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err?.message || String(err) });
    }
  }

  private asBatchRecord(value: SpindleBatchJsonValue, label: string): Record<string, SpindleBatchJsonValue> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`${label} must be an object`);
    }
    return value as Record<string, SpindleBatchJsonValue>;
  }

  private asBatchString(value: SpindleBatchJsonValue | undefined, label: string): string {
    if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string`);
    return value;
  }

  private toBatchJson(value: unknown): SpindleBatchJsonValue {
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("batch result contains a non-finite number");
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => this.toBatchJson(item));
    if (typeof value === "object") {
      const result: { [key: string]: SpindleBatchJsonValue } = {};
      for (const [key, item] of Object.entries(value)) {
        if (item !== undefined) result[key] = this.toBatchJson(item);
      }
      return result;
    }
    throw new Error("batch result is not JSON-serializable");
  }

  private executeSpindleBatchOperation(
    userId: string,
    operation: SpindleBatchOperation,
    expectedRevisions: Record<string, number> | undefined,
    deferredVectorEffects: worldBooksSvc.WorldBookEntryVectorEffects,
  ): SpindleBatchJsonValue {
    const args = this.asBatchRecord(operation.args, "operation args");
    const id = args.id ?? args.entryId ?? args.characterId ?? args.presetId ?? args.personaId ?? args.scriptId;

    if (operation.domain === "world_books" && operation.op === "entries.update") {
      if (!this.hasPermission("world_books")) throw new Error(`${PERMISSION_DENIED_PREFIX} world_books`);
      const entryId = this.asBatchString(id, "entryId");
      const input = { ...this.asBatchRecord(args.input ?? {}, "input") };
      const expected = expectedRevisions?.[entryId];
      if (expected !== undefined && input.expected_revision === undefined) input.expected_revision = expected;
      const entry = worldBooksSvc.updateEntry(
        userId,
        entryId,
        input as unknown as Parameters<typeof worldBooksSvc.updateEntry>[2],
        // Vector deletes and reindexes must follow the final committed source state.
        { deferredVectorEffects },
      );
      if (!entry) throw new Error("World book entry not found");
      return this.toBatchJson(this.toWorldBookEntryDTO(entry));
    }

    if (operation.domain === "world_books" && operation.op === "entry.setExtension") {
      if (!this.hasPermission("world_books")) throw new Error(`${PERMISSION_DENIED_PREFIX} world_books`);
      const entryId = this.asBatchString(id, "entryId");
      const namespace = this.asBatchString(args.namespace, "namespace");
      const result = worldBooksSvc.setEntityExtensionNamespace(
        userId,
        "world_book_entry",
        entryId,
        namespace,
        args.value === undefined ? null : args.value,
      );
      if (!result) throw new Error("World book entry not found");
      return this.toBatchJson(result);
    }

    if (operation.domain === "entity_extensions" && operation.op === "setNamespace") {
      const entity = this.asBatchString(args.entity, "entity");
      const permission = getEntityExtensionPermission(entity);
      if (!this.hasPermission(permission)) throw new Error(`${PERMISSION_DENIED_PREFIX} ${permission}`);
      const entityId = this.asBatchString(args.entityId ?? args.id, "entityId");
      const namespace = this.asBatchString(args.namespace, "namespace");
      const result = worldBooksSvc.setEntityExtensionNamespace(
        userId,
        entity as SpindleEntityExtensionEntity,
        entityId,
        namespace,
        args.value === undefined ? null : args.value,
      );
      if (!result) throw new Error(`${entity} not found or not owned by the effective user`);
      return this.toBatchJson(result);
    }

    if (operation.domain === "characters" && operation.op === "update") {
      if (!this.hasPermission("characters")) throw new Error(`${PERMISSION_DENIED_PREFIX} characters`);
      const characterId = this.asBatchString(id, "characterId");
      const character = charactersSvc.updateCharacter(
        userId,
        characterId,
        this.asBatchRecord(args.input ?? {}, "input") as unknown as Parameters<typeof charactersSvc.updateCharacter>[2],
        { preserveGalleryReferences: true },
      );
      if (!character) throw new Error("Character not found");
      return this.toBatchJson(this.toCharacterDTO(character));
    }

    if (operation.domain === "presets" && operation.op === "update") {
      if (!this.hasPermission("presets")) throw new Error(`${PERMISSION_DENIED_PREFIX} presets`);
      const presetId = this.asBatchString(id, "presetId");
      const preset = presetsSvc.updatePreset(
        userId,
        presetId,
        this.asBatchRecord(args.input ?? {}, "input") as unknown as Parameters<typeof presetsSvc.updatePreset>[2],
      );
      if (!preset) throw new Error("Preset not found");
      return this.toBatchJson(preset);
    }

    if (operation.domain === "personas" && operation.op === "update") {
      if (!this.hasPermission("personas")) throw new Error(`${PERMISSION_DENIED_PREFIX} personas`);
      const personaId = this.asBatchString(id, "personaId");
      const persona = personasSvc.updatePersona(
        userId,
        personaId,
        this.asBatchRecord(args.input ?? {}, "input") as unknown as Parameters<typeof personasSvc.updatePersona>[2],
      );
      if (!persona) throw new Error("Persona not found");
      return this.toBatchJson(this.toPersonaDTO(persona));
    }

    if (operation.domain === "regex_scripts" && operation.op === "update") {
      if (!this.hasPermission("regex_scripts")) throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts`);
      const scriptId = this.asBatchString(id, "scriptId");
      const mutation = prepareSpindleRegexMutation(
        this.asBatchRecord(args.input ?? {}, "input"),
        this.manifest.identifier,
        this.hasUnrestrictedRegexAccess(),
      );
      const script = regexScriptsSvc.updateRegexScript(
        userId,
        scriptId,
        mutation.input as unknown as Parameters<typeof regexScriptsSvc.updateRegexScript>[2],
        mutation.context,
      );
      if (script === null) throw new Error("Regex script not found");
      if (typeof script === "string") throw new Error(script);
      return this.toBatchJson(this.toRegexScriptDTO(script));
    }

    throw new Error(`Unsupported batch operation: ${operation.domain}.${operation.op}`);
  }

  handleSpindleBatch(
    requestId: string,
    operations: SpindleBatchOperation[],
    options?: { expected_revisions?: Record<string, number> },
    userId?: string,
  ): void {
    try {
      if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_SPINDLE_BATCH_OPS) {
        throw new Error(`ops must contain 1-${MAX_SPINDLE_BATCH_OPS} operations`);
      }
      const operationKind = `${operations[0].domain}.${operations[0].op}`;
      if (operations.some((operation) => `${operation.domain}.${operation.op}` !== operationKind)) {
        throw new Error("batch operations must be homogeneous");
      }
      const encoded = JSON.stringify({ operations, options });
      if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > MAX_SPINDLE_BATCH_JSON_BYTES) {
        throw new Error(`batch payload exceeds ${MAX_SPINDLE_BATCH_JSON_BYTES} bytes`);
      }
      const expectedRevisions = options?.expected_revisions;
      if (expectedRevisions !== undefined) {
        if (typeof expectedRevisions !== "object" || expectedRevisions === null || Array.isArray(expectedRevisions)) {
          throw new Error("expected_revisions must be an object");
        }
        for (const [key, value] of Object.entries(expectedRevisions)) {
          if (!key || !Number.isSafeInteger(value) || value < 1) {
            throw new Error("expected_revisions values must be safe integers >= 1");
          }
        }
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deferredVectorEffects: worldBooksSvc.WorldBookEntryVectorEffects = new Map();
      const batch = eventBus.withBufferedEvents(() => getDb().transaction((): SpindleBatchResult[] => {
        const completed: SpindleBatchResult[] = [];
        try {
          for (const operation of operations) {
            completed.push({
              ok: true,
              result: this.executeSpindleBatchOperation(resolvedUserId, operation, expectedRevisions, deferredVectorEffects),
            });
          }
          return completed;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`BATCH_ROLLED_BACK: ${message}`);
        }
      })());
      worldBooksSvc.flushWorldBookEntryVectorEffects(resolvedUserId, deferredVectorEffects);
      eventBus.emit(EventType.SPINDLE_BATCH_CHANGED, {
        operationCount: operations.length,
        sourceEvents: [...new Set(batch.events.map((entry) => entry.event))],
      }, resolvedUserId);
      // Buffered entry events are dropped, so each touched book gets one change event.
      for (const worldBookId of touchedWorldBookIds(batch.events)) worldBooksSvc.emitWorldBookChanged(resolvedUserId, worldBookId);
      this.postToWorker({ type: "response", requestId, result: batch.value });
    } catch (err: any) {
      const message = err?.message || String(err);
      const error = message.startsWith("BATCH_ROLLED_BACK:")
        ? message.slice("BATCH_ROLLED_BACK:".length).trim()
        : message;
      const results: SpindleBatchResult[] = Array.isArray(operations)
        ? operations.map(() => ({ ok: false, error: `BATCH_ROLLED_BACK: ${error}` }))
        : [{ ok: false, error }];
      this.postToWorker({ type: "response", requestId, result: results });
    }
  }

  // ─── Databanks CRUD (gated: "databanks") ─────────────────────────────

  private toDatabankDTO(bank: any): DatabankDTO {
    return {
      id: bank.id,
      name: bank.name || "",
      description: bank.description || "",
      scope: bank.scope,
      scope_id: bank.scopeId ?? null,
      enabled: !!bank.enabled,
      metadata: (typeof bank.metadata === "object" && bank.metadata) ? bank.metadata : {},
      document_count: typeof bank.documentCount === "number" ? bank.documentCount : undefined,
      created_at: bank.createdAt,
      updated_at: bank.updatedAt,
    };
  }

  private toDatabankDocumentDTO(doc: any): DatabankDocumentDTO {
    return {
      id: doc.id,
      databank_id: doc.databankId,
      name: doc.name || "",
      slug: doc.slug || "",
      mime_type: doc.mimeType || "",
      file_size: doc.fileSize ?? 0,
      content_hash: doc.contentHash || "",
      total_chunks: doc.totalChunks ?? 0,
      status: doc.status,
      error_message: doc.errorMessage ?? null,
      metadata: (typeof doc.metadata === "object" && doc.metadata) ? doc.metadata : {},
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
    };
  }

  handleDatabanksList(
    requestId: string,
    limit?: number,
    offset?: number,
    scope?: string,
    scopeId?: string | null,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const normalizedScope =
        scope === undefined
          ? undefined
          : scope === "global" || scope === "character" || scope === "chat"
            ? scope
            : null;
      if (normalizedScope === null) throw new Error("Databank scope must be 'global', 'character', or 'chat'");

      const result = databanksSvc.listDatabanks(
        resolvedUserId,
        {
          limit: Math.min(limit || 50, 200),
          offset: offset || 0,
        },
        {
          scope: normalizedScope,
          scopeId: typeof scopeId === "string" ? scopeId : undefined,
        },
      );
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((bank) => this.toDatabankDTO(bank)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabanksGet(requestId: string, databankId: string, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const bank = databanksSvc.getDatabank(resolvedUserId, databankId);
      this.postToWorker({ type: "response", requestId, result: bank ? this.toDatabankDTO(bank) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabanksCreate(requestId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Databank name is required");
      }
      if (input.scope !== "global" && input.scope !== "character" && input.scope !== "chat") {
        throw new Error("Databank scope must be 'global', 'character', or 'chat'");
      }
      if (input.scope !== "global" && (!input.scope_id || typeof input.scope_id !== "string")) {
        throw new Error("scope_id is required for character and chat databanks");
      }

      const bank = databanksSvc.createDatabank(resolvedUserId, {
        name: input.name.trim(),
        description: typeof input.description === "string" ? input.description : undefined,
        scope: input.scope,
        scopeId: input.scope_id ?? null,
      });
      this.postToWorker({ type: "response", requestId, result: this.toDatabankDTO(bank) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabanksUpdate(requestId: string, databankId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const bank = databanksSvc.updateDatabank(resolvedUserId, databankId, {
        name: typeof input?.name === "string" ? input.name : undefined,
        description: typeof input?.description === "string" ? input.description : undefined,
        enabled: typeof input?.enabled === "boolean" ? input.enabled : undefined,
      });
      if (!bank) throw new Error("Databank not found");

      this.postToWorker({ type: "response", requestId, result: this.toDatabankDTO(bank) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabanksDelete(requestId: string, databankId: string, userId?: string): void {
    (async () => {
      try {
        if (!this.hasPermission("databanks")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        databanksSvc.abortDatabankProcessing(databankId);
        await databanksSvc.deleteDatabankVectors(resolvedUserId, databankId);
        const deleted = await databanksSvc.deleteDatabank(resolvedUserId, databankId);
        this.postToWorker({ type: "response", requestId, result: deleted });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  // ─── Databank Documents CRUD (gated: "databanks") ────────────────────

  handleDatabankDocumentsList(
    requestId: string,
    databankId: string,
    limit?: number,
    offset?: number,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = databanksSvc.listDocuments(resolvedUserId, databankId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((doc) => this.toDatabankDocumentDTO(doc)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabankDocumentsGet(requestId: string, documentId: string, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const doc = databanksSvc.getDocument(resolvedUserId, documentId);
      this.postToWorker({ type: "response", requestId, result: doc ? this.toDatabankDocumentDTO(doc) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabankDocumentsCreate(
    requestId: string,
    databankId: string,
    input: DatabankDocumentCreateDTO,
    userId?: string,
  ): void {
    (async () => {
      try {
        if (!this.hasPermission("databanks")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        const bank = databanksSvc.getDatabank(resolvedUserId, databankId);
        if (!bank) throw new Error("Databank not found");
        if (!(input?.data instanceof Uint8Array) || input.data.byteLength === 0) {
          throw new Error("Document data must be a non-empty Uint8Array");
        }
        if (!input.filename || typeof input.filename !== "string" || !input.filename.trim()) {
          throw new Error("Document filename is required");
        }
        const filename = input.filename.trim();
        if (!databanksSvc.isSupportedFormat(filename)) {
          throw new Error(`Unsupported file format. Supported: ${databanksSvc.getSupportedExtensions().join(", ")}`);
        }
        if (input.data.byteLength > 10 * 1024 * 1024) {
          throw new Error("File too large. Maximum 10MB.");
        }

        const bytes = Uint8Array.from(input.data);
        const mimeType = typeof input.mime_type === "string" ? input.mime_type.trim() : "";
        const file = new File([bytes], filename, { type: mimeType || "application/octet-stream" });
        const storedFilename = await filesSvc.saveUpload(file, resolvedUserId, "databank");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const displayName = typeof input.name === "string" && input.name.trim()
          ? input.name.trim()
          : filename.replace(/\.[^.]+$/, "");

        const doc = databanksSvc.createDocument(
          resolvedUserId,
          databankId,
          displayName,
          storedFilename,
          mimeType,
          bytes.byteLength,
          hash,
        );

        databanksSvc.processDocument(resolvedUserId, doc.id).catch((err) => {
          console.error(`[databank] Background processing failed for ${doc.id}:`, err);
        });

        this.postToWorker({ type: "response", requestId, result: this.toDatabankDocumentDTO(doc) });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleDatabankDocumentsUpdate(requestId: string, documentId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Document name is required");
      }

      const doc = databanksSvc.renameDocument(resolvedUserId, documentId, input.name.trim());
      if (!doc) throw new Error("Document not found");

      this.postToWorker({ type: "response", requestId, result: this.toDatabankDocumentDTO(doc) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabankDocumentsDelete(requestId: string, documentId: string, userId?: string): void {
    (async () => {
      try {
        if (!this.hasPermission("databanks")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        databanksSvc.abortDocumentProcessing(documentId);
        await databanksSvc.deleteDocumentVectors(resolvedUserId, documentId);
        const deleted = await databanksSvc.deleteDocument(resolvedUserId, documentId);
        this.postToWorker({ type: "response", requestId, result: deleted });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  handleDatabankDocumentsGetContent(requestId: string, documentId: string, userId?: string): void {
    try {
      if (!this.hasPermission("databanks")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const content = databanksSvc.getDocumentContent(resolvedUserId, documentId);
      this.postToWorker({
        type: "response",
        requestId,
        result: content === null ? null : { content },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleDatabankDocumentsReprocess(requestId: string, documentId: string, userId?: string): void {
    (async () => {
      try {
        if (!this.hasPermission("databanks")) {
          throw new Error(`${PERMISSION_DENIED_PREFIX} databanks — Databanks permission not granted`);
        }
        const resolvedUserId = this.resolveEffectiveUserId(userId);
        if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
        this.enforceScopedUser(resolvedUserId);

        const doc = databanksSvc.getDocument(resolvedUserId, documentId);
        if (!doc) throw new Error("Document not found");

        await databanksSvc.deleteDocumentVectors(resolvedUserId, documentId);
        databanksSvc.updateDocumentStatus(documentId, "pending");
        databanksSvc.processDocument(resolvedUserId, documentId).catch((err) => {
          console.error(`[databank] Reprocessing failed for ${documentId}:`, err);
        });

        this.postToWorker({ type: "response", requestId, result: { success: true, status: "processing" } });
      } catch (err: any) {
        this.postToWorker({ type: "response", requestId, error: err.message });
      }
    })();
  }

  // ─── Personas CRUD (gated: "personas") ────────────────────────────────

  private toPersonaDTO(p: any): PersonaDTO {
    return {
      id: p.id,
      name: p.name || "",
      title: p.title || "",
      description: p.description || "",
      image_id: p.image_id || null,
      attached_world_book_id: p.attached_world_book_id || null,
      folder: p.folder || "",
      is_default: !!p.is_default,
      metadata: (typeof p.metadata === "object" && p.metadata) ? p.metadata : {},
      created_at: p.created_at,
      updated_at: p.updated_at,
    };
  }

  handlePersonasList(requestId: string, limit?: number, offset?: number, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = personasSvc.listPersonas(resolvedUserId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((p) => this.toPersonaDTO(p)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasGet(requestId: string, personaId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const p = personasSvc.getPersona(resolvedUserId, personaId);
      this.postToWorker({ type: "response", requestId, result: p ? this.toPersonaDTO(p) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasGetDefault(requestId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const p = personasSvc.getDefaultPersona(resolvedUserId);
      this.postToWorker({ type: "response", requestId, result: p ? this.toPersonaDTO(p) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasGetActive(requestId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const setting = settingsSvc.getSetting(resolvedUserId, "activePersonaId");
      if (!setting?.value || typeof setting.value !== "string") {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }

      const persona = personasSvc.getPersona(resolvedUserId, setting.value);
      this.postToWorker({ type: "response", requestId, result: persona ? this.toPersonaDTO(persona) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasCreate(requestId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Persona name is required");
      }

      const p = personasSvc.createPersona(resolvedUserId, {
        name: input.name,
        title: input.title,
        description: input.description,
        folder: input.folder,
        is_default: input.is_default,
        attached_world_book_id: input.attached_world_book_id,
        metadata: input.metadata,
      });
      this.postToWorker({ type: "response", requestId, result: this.toPersonaDTO(p) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasUpdate(requestId: string, personaId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const p = personasSvc.updatePersona(resolvedUserId, personaId, input || {});
      if (!p) throw new Error("Persona not found");
      this.postToWorker({ type: "response", requestId, result: this.toPersonaDTO(p) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasDelete(requestId: string, personaId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = personasSvc.deletePersona(resolvedUserId, personaId);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasSwitch(requestId: string, personaId: string | null, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      // Validate persona exists if a non-null ID is provided
      if (personaId !== null) {
        const persona = personasSvc.getPersona(resolvedUserId, personaId);
        if (!persona) throw new Error("Persona not found");
      }

      // Set the activePersonaId setting (putSetting emits SETTINGS_UPDATED)
      settingsSvc.putSetting(resolvedUserId, "activePersonaId", personaId);
      this.postToWorker({ type: "response", requestId, result: undefined });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handlePersonasGetWorldBook(requestId: string, personaId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const persona = personasSvc.getPersona(resolvedUserId, personaId);
      if (!persona) throw new Error("Persona not found");

      if (!persona.attached_world_book_id) {
        this.postToWorker({ type: "response", requestId, result: null });
        return;
      }

      const wb = worldBooksSvc.getWorldBook(resolvedUserId, persona.attached_world_book_id);
      this.postToWorker({ type: "response", requestId, result: wb ? this.toWorldBookDTO(wb) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Global Add-ons (gated: "personas") ──────────────────────────────

  private toGlobalAddonDTO(a: any): GlobalAddonDTO {
    return {
      id: a.id,
      label: a.label || "",
      content: a.content || "",
      sort_order: a.sort_order ?? 0,
      metadata: (typeof a.metadata === "object" && a.metadata) ? a.metadata : {},
      created_at: a.created_at,
      updated_at: a.updated_at,
    };
  }

  handleGlobalAddonsList(requestId: string, limit?: number, offset?: number, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const result = globalAddonsSvc.listGlobalAddons(resolvedUserId, {
        limit: Math.min(limit || 50, 200),
        offset: offset || 0,
      });
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((a) => this.toGlobalAddonDTO(a)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleGlobalAddonsGet(requestId: string, addonId: string, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const addon = globalAddonsSvc.getGlobalAddon(resolvedUserId, addonId);
      this.postToWorker({ type: "response", requestId, result: addon ? this.toGlobalAddonDTO(addon) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleGlobalAddonsUpdate(requestId: string, addonId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("personas")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} personas — Personas permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const addon = globalAddonsSvc.updateGlobalAddon(resolvedUserId, addonId, input || {});
      if (!addon) throw new Error("Global add-on not found");
      this.postToWorker({ type: "response", requestId, result: this.toGlobalAddonDTO(addon) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Activated World Info (gated: "world_books") ─────────────────────

  async handleWorldBooksResolveForChat(requestId: string, chatId: string, reserveTokens?: number, userId?: string): Promise<void> {
    try {
      for (const permission of ["world_books", "chats", "characters", "personas", "presets"] as const) {
        if (!this.hasPermission(permission)) throw new Error(`${PERMISSION_DENIED_PREFIX} ${permission}`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const result = await promptAssemblySvc.getResolvedWorldInfoForChat(resolvedUserId, chatId, reserveTokens);
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  async handleWorldBooksGetActivated(
    requestId: string,
    chatId: string,
    userId?: string,
  ): Promise<void> {
    try {
      if (!this.hasPermission("world_books")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const activated = await promptAssemblySvc.getActivatedWorldInfoForChat(resolvedUserId, chatId);

      const result: InterimActivatedWorldInfoEntryDTO[] = activated.map((e) => projectActivatedWorldInfoEntryForRpc({
        id: e.id,
        comment: e.comment,
        keys: e.keys,
        source: e.source,
        score: e.score,
        bookId: e.bookId,
        bookSource: e.bookSource,
        activationProvenance: e.activationProvenance,
        firstTriggeredForBook: (e as typeof e & { firstTriggeredForBook?: unknown }).firstTriggeredForBook,
      }));

      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Global World Books (gated: "world_books") ───────────────────────

  // Global activation lives in the per-user "globalWorldBooks" setting, the
  // same store the frontend World Book panel writes. putSetting emits
  // SETTINGS_UPDATED, which keeps open frontend tabs in sync.
  private readGlobalWorldBookIds(userId: string): string[] {
    const raw = settingsSvc.getSetting(userId, "globalWorldBooks")?.value;
    return this.sanitizeWorldBookIds(raw);
  }

  private requireWorldBooksUser(userId?: string): string {
    if (!this.hasPermission("world_books")) {
      throw new Error(`${PERMISSION_DENIED_PREFIX} world_books — World Books permission not granted`);
    }
    const resolvedUserId = this.resolveEffectiveUserId(userId);
    if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
    this.enforceScopedUser(resolvedUserId);
    return resolvedUserId;
  }

  handleWorldBooksGetGlobal(requestId: string, userId?: string): void {
    try {
      const resolvedUserId = this.requireWorldBooksUser(userId);
      this.postToWorker({ type: "response", requestId, result: this.readGlobalWorldBookIds(resolvedUserId) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksSetGlobal(requestId: string, worldBookIds: unknown, userId?: string): void {
    try {
      const resolvedUserId = this.requireWorldBooksUser(userId);
      // Drop IDs that don't resolve to an existing book rather than throwing:
      // the stored setting may carry stale IDs of since-deleted books, and a
      // round-tripped getGlobal() → setGlobal() must not fail because of them.
      const ids = this.sanitizeWorldBookIds(worldBookIds).filter((id) =>
        worldBooksSvc.getWorldBook(resolvedUserId, id),
      );
      settingsSvc.putSetting(resolvedUserId, "globalWorldBooks", ids);
      this.postToWorker({ type: "response", requestId, result: ids });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksActivateGlobal(requestId: string, worldBookId: unknown, userId?: string): void {
    try {
      const resolvedUserId = this.requireWorldBooksUser(userId);
      if (typeof worldBookId !== "string" || !worldBookId.trim()) {
        throw new Error("worldBookId is required");
      }
      if (!worldBooksSvc.getWorldBook(resolvedUserId, worldBookId)) {
        throw new Error("World book not found");
      }
      const ids = this.readGlobalWorldBookIds(resolvedUserId);
      if (!ids.includes(worldBookId)) {
        ids.push(worldBookId);
        settingsSvc.putSetting(resolvedUserId, "globalWorldBooks", ids);
      }
      this.postToWorker({ type: "response", requestId, result: ids });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleWorldBooksDeactivateGlobal(requestId: string, worldBookId: unknown, userId?: string): void {
    try {
      const resolvedUserId = this.requireWorldBooksUser(userId);
      if (typeof worldBookId !== "string" || !worldBookId.trim()) {
        throw new Error("worldBookId is required");
      }
      const current = this.readGlobalWorldBookIds(resolvedUserId);
      const ids = current.filter((id) => id !== worldBookId);
      if (ids.length !== current.length) {
        settingsSvc.putSetting(resolvedUserId, "globalWorldBooks", ids);
      }
      this.postToWorker({ type: "response", requestId, result: ids });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  // ─── Regex Scripts (gated: "regex_scripts") ──────────────────────────

  private toRegexScriptDTO(s: any): RegexScriptDTO {
    return {
      id: s.id,
      can_mutate: canExtensionMutateRegexScript(
        s,
        this.manifest.identifier,
        this.hasUnrestrictedRegexAccess(),
      ),
      name: s.name,
      script_id: s.script_id || "",
      find_regex: s.find_regex,
      replace_string: s.replace_string,
      actions: s.actions || [],
      flags: s.flags,
      placement: s.placement,
      scope: s.scope,
      scope_id: s.scope_id,
      target: s.target,
      min_depth: s.min_depth,
      max_depth: s.max_depth,
      trim_strings: s.trim_strings,
      run_on_edit: !!s.run_on_edit,
      substitute_macros: s.substitute_macros,
      disabled: !!s.disabled,
      sort_order: s.sort_order,
      description: s.description || "",
      folder: s.folder || "",
      // The preset link is stored on the row and projected back to callers. It is
      // declared in lumiverse-spindle-types alongside this change; until that
      // types release is pinned here, the assertion below keeps the extra field
      // out of the compile-time contract.
      preset_id: s.preset_id ?? null,
      folder_version: regexScriptsSvc.getSpindleExtensionRegexFolderVersion(s),
      metadata: s.metadata || {},
      created_at: s.created_at,
      updated_at: s.updated_at,
    } as RegexScriptDTO;
  }

  handleRegexScriptsList(
    requestId: string,
    scope?: RegexScopeDTO,
    scopeId?: string,
    target?: RegexTargetDTO,
    limit?: number,
    offset?: number,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (scope !== undefined && scope !== "global" && scope !== "character" && scope !== "chat") {
        throw new Error("scope must be 'global', 'character', or 'chat'");
      }
      if (target !== undefined && target !== "prompt" && target !== "response" && target !== "display") {
        throw new Error("target must be 'prompt', 'response', or 'display'");
      }

      const filters: { scope?: RegexScopeDTO; scope_id?: string; target?: RegexTargetDTO } = {};
      if (target) filters.target = target;
      if (scope) filters.scope = scope;
      if (scopeId) filters.scope_id = scopeId;

      const result = regexScriptsSvc.listRegexScripts(
        resolvedUserId,
        { limit: Math.min(limit || 50, 200), offset: offset || 0 },
        filters,
      );
      this.postToWorker({
        type: "response",
        requestId,
        result: {
          data: result.data.map((s) => this.toRegexScriptDTO(s)),
          total: result.total,
        },
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsGet(requestId: string, scriptId: string, userId?: string): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const s = regexScriptsSvc.getRegexScript(resolvedUserId, scriptId);
      this.postToWorker({ type: "response", requestId, result: s ? this.toRegexScriptDTO(s) : null });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsPrepareActivationPatterns(requestId: string, options: ActivationPatternsOptions): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts - Regex scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(options?.userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);
      const result = prepareActivationPatterns(resolvedUserId, {
        preset_id: options?.presetId, patterns: options?.patterns,
        chat_id: options?.chatId, character_id: options?.characterId,
        persona_id: options?.personaId, connection_id: options?.connectionId,
      });
      this.postToWorker({ type: "response", requestId, result });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsGetActive(
    requestId: string,
    target: RegexTargetDTO,
    characterId?: string,
    chatId?: string,
    userId?: string,
  ): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (target !== "prompt" && target !== "response" && target !== "display") {
        throw new Error("target must be 'prompt', 'response', or 'display'");
      }

      const scripts = regexScriptsSvc.getActiveScripts(resolvedUserId, { characterId, chatId, target });
      this.postToWorker({
        type: "response",
        requestId,
        result: scripts.map((s) => this.toRegexScriptDTO(s)),
      });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsCreate(requestId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      if (!input?.name || typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Regex script name is required");
      }
      if (typeof input.find_regex !== "string") {
        throw new Error("find_regex is required");
      }

      const mutation = prepareSpindleRegexMutation(input, this.manifest.identifier);
      const result = regexScriptsSvc.createRegexScript(resolvedUserId, mutation.input as any, mutation.context);
      if (typeof result === "string") throw new Error(result);
      this.postToWorker({ type: "response", requestId, result: this.toRegexScriptDTO(result) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsUpdate(requestId: string, scriptId: string, input: any, userId?: string): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const mutation = prepareSpindleRegexMutation(
        input,
        this.manifest.identifier,
        this.hasUnrestrictedRegexAccess(),
      );
      const result = regexScriptsSvc.updateRegexScript(resolvedUserId, scriptId, mutation.input as any, mutation.context);
      if (result === null) throw new Error("Regex script not found");
      if (typeof result === "string") throw new Error(result);
      this.postToWorker({ type: "response", requestId, result: this.toRegexScriptDTO(result) });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  handleRegexScriptsDelete(requestId: string, scriptId: string, userId?: string): void {
    try {
      if (!this.hasPermission("regex_scripts")) {
        throw new Error(`${PERMISSION_DENIED_PREFIX} regex_scripts — Regex Scripts permission not granted`);
      }
      const resolvedUserId = this.resolveEffectiveUserId(userId);
      if (!resolvedUserId) throw new Error("userId is required for operator-scoped extensions");
      this.enforceScopedUser(resolvedUserId);

      const deleted = regexScriptsSvc.deleteRegexScript(resolvedUserId, scriptId, {
        extensionIdentifier: this.manifest.identifier,
        allowUnownedMutation: this.hasUnrestrictedRegexAccess(),
      });
      if (typeof deleted === "string") throw new Error(deleted);
      this.postToWorker({ type: "response", requestId, result: deleted });
    } catch (err: any) {
      this.postToWorker({ type: "response", requestId, error: err.message });
    }
  }

  private hasUnrestrictedRegexAccess(): boolean {
    // Kept as an additive privilege rather than widening `regex_scripts`, so
    // existing extensions retain the ownership boundary introduced in H13.
    return this.context.hasPermission("regex_scripts_unrestricted");
  }

  // ─── Dry Run (gated: "generation") ──────────────────────────────────

}
