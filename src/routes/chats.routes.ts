import { Hono, type Context } from "hono";
import { Readable } from "node:stream";
import { appendZipEntry, preparedZipDownloads, streamZip, zipDownloadResponse } from "../utils/zip-download";
import { HistoryReadError, readChatHistory } from "../services/chat-history.service";
import type { HistoryRequest } from "../db/chat-history-search";
import type { ChatHistoryScope } from "../shared/chat-history-search";
import { getDb } from "../db/connection";
import { searchableMessageText } from "../db/searchable-message";
import { remapSwipeVariableOwnerWithDb } from "../db/swipe-variable-state";
import * as svc from "../services/chats.service";
import * as personasSvc from "../services/personas.service";
import * as charactersSvc from "../services/characters.service";
import * as regexScriptsSvc from "../services/regex-scripts.service";
import * as settingsSvc from "../services/settings.service";
import { listLorebookSummariesById } from "../services/world-books.service";
import { collectWorldInfoBookAttachments, resolveWorldInfoCharactersForChat } from "../services/world-info-sources.service";
import { isTemporaryChatMetadata } from "../types/chat";
import * as managerSvc from "../spindle/manager.service";
import { pruneOrphanedWiState } from "../services/wi-state-prune.service";
import { parsePagination } from "../services/pagination";
import { RECENT_CHATS_DEFAULT_LIMIT } from "../types/pagination";
import { parseStChatJsonl, parseStGroupChatJsonl } from "../migration/st-reader";
import {
  messageContentProcessorChain,
  type MessageContentProcessorCtx,
} from "../spindle/message-content-processor";
import { preprocessDisplayMessage } from "../services/display-message-preprocess.service";
import { createDisplayRenderContext, type DisplayRenderContext } from "../services/chat-macro-render.service";
import type { DisplayMessageSource, Message } from "../types/message";
import { computeMessageTokenCount } from "../services/message-token-count";
import { resolveRegexActionEffects, getMessageDisplayScripts } from "../services/associative-regex-effects.service";
import {
  personaHasAddon,
  withChatPersonaAddonState,
} from "../services/persona-addon-states";
import type { RegexActionEffect } from "../types/regex-script";
import { dispatchEditAndSendRequest } from "../services/edit-and-send-dispatcher.service";
import { getMessagePresetContext } from "../services/message-preset-context.service";
import { isValidRegexActionSignature } from "../utils/regex-action-signature";
import { getDatabaseChangeVersion } from "../db/connection";
import { isRegexActionSourceInstanceId } from "../shared/regex-action-usage";

async function runMessageContentProcessors(
  ctx: MessageContentProcessorCtx,
  userId: string,
  signal?: AbortSignal,
): Promise<MessageContentProcessorCtx> {
  if (messageContentProcessorChain.count === 0) return ctx;
  return messageContentProcessorChain.run(ctx, userId, signal);
}

function editRegexOptions(
  scripts: readonly { metadata?: Record<string, any> }[],
  userId: string,
  chatId: string,
  message: { id: string; index_in_chat: number; is_user: boolean } | null,
) {
  const hasRepeatBack = regexScriptsSvc.hasRegexMatchAction(
    scripts,
    "repeat_back",
  );
  if (!hasRepeatBack || (message?.index_in_chat ?? -1) <= 0) return undefined;
  const previousContent = message
    ? svc.getPreviousSameRoleContent(
        userId,
        chatId,
        message.is_user,
        message.id,
      )
    : undefined;
  return {
    ...(previousContent !== undefined ? { previousContent } : {}),
  };
}

// Auto-greetings are inserted by service-layer createMessage calls that
// bypass the per-route processor hook; run the chain explicitly so the
// DB holds resolved content before MESSAGE_SENT broadcasts.
async function processChatGreeting(userId: string, chat: { id: string }) {
  if (messageContentProcessorChain.count === 0) return;
  const msgs = svc.listMessagesTail(userId, chat.id, 1);
  const greeting = msgs.data[0];
  if (!greeting || greeting.is_user || greeting.extra?.greeting !== true) return;
  const ctx: MessageContentProcessorCtx = {
    chatId: chat.id,
    messageId: greeting.id,
    content: greeting.content,
    isUser: false,
    extra: greeting.extra,
    origin: "create",
    userId,
  };
  const processed = await messageContentProcessorChain.run(ctx, userId);
  const update: { content?: string; extra?: Record<string, unknown> } = {};
  if (processed.content !== greeting.content) update.content = processed.content;
  if (processed.extra && processed.extra !== greeting.extra) update.extra = processed.extra;
  if (update.content !== undefined || update.extra !== undefined) {
    svc.updateMessage(userId, greeting.id, update);
  }
}

const app = new Hono();

const DISPLAY_PREPROCESS_BATCH_MAX = 100;

interface DisplayPreprocessItem {
  messageId?: string;
  messageIndex?: number;
  role?: string;
  rawContent: string;
  swipeIndex?: number;
}

function parseDisplayPreprocessItem(input: unknown): DisplayPreprocessItem | null {
  if (!input || typeof input !== "object") return null;
  const body = input as {
    messageId?: unknown;
    messageIndex?: unknown;
    role?: unknown;
    rawContent?: unknown;
    swipeIndex?: unknown;
  };
  if (typeof body.rawContent !== "string") return null;

  return {
    rawContent: body.rawContent,
    ...(Number.isInteger(body.swipeIndex) ? { swipeIndex: body.swipeIndex as number } : {}),
    ...(typeof body.messageId === "string" ? { messageId: body.messageId } : {}),
    ...(typeof body.messageIndex === "number" ? { messageIndex: body.messageIndex } : {}),
    ...(typeof body.role === "string" ? { role: body.role } : {}),
  };
}

async function runDisplayPreprocessItem(
  userId: string,
  chatId: string,
  item: DisplayPreprocessItem,
  signal?: AbortSignal,
  sources?: Map<string, DisplayMessageSource>,
  context?: DisplayRenderContext,
) {
  const savedMessage = item.messageId
    ? (sources && !messageContentProcessorChain.hasForUser(userId)
        ? sources.get(item.messageId) : svc.getMessage(userId, item.messageId))
    : null;
  const processed = await preprocessDisplayMessage({
    userId, chatId, content: item.rawContent, message: savedMessage ?? undefined,
    messageId: item.messageId, messageIndex: item.messageIndex, role: item.role,
    swipeIndex: item.swipeIndex, signal, context,
  });

  return {
    messageId: item.messageId,
    content: processed.content,
    touchedVars: [...processed.touchedVars],
    cacheable: processed.cacheable,
    // Lets the client paint an append-only plain-text suffix while its next
    // coalesced preprocess request is pending. Macro-looking suffixes remain
    // gated client-side, and any applicable processor disables the fast path.
    incrementalRawAppendSafe: processed.incrementalRawAppendSafe,
    depthIndependent: processed.depthIndependent,
  };
}

// --- Chat endpoints ---

app.get("/", (c) => {
  const userId = c.get("userId");
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const characterId = c.req.query("characterId");
  return c.json(svc.listChats(userId, pagination, characterId));
});

app.get("/recent", (c) => {
  const userId = c.get("userId");
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"), RECENT_CHATS_DEFAULT_LIMIT);
  const search = c.req.query("search");
  const sortParam = c.req.query("sort");
  const directionParam = c.req.query("direction");
  const sort: svc.RecentChatSort | undefined =
    sortParam === "name" || sortParam === "recent" || sortParam === "created" ? sortParam : undefined;
  const direction: "asc" | "desc" | undefined =
    directionParam === "asc" || directionParam === "desc" ? directionParam : undefined;
  return c.json(svc.listRecentChats(userId, pagination, {
    ...(search ? { search } : {}),
    ...(sort ? { sort } : {}),
    ...(direction ? { direction } : {}),
  }));
});

app.get("/recent-grouped", (c) => {
  const userId = c.get("userId");
  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"), RECENT_CHATS_DEFAULT_LIMIT);
  const search = c.req.query("search");
  const sortParam = c.req.query("sort");
  const directionParam = c.req.query("direction");
  const favoriteCharacterIds = c.req.query("favorite_ids")
    ?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const hiddenCharacterIds = c.req.query("hidden_character_ids")
    ?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const sort: svc.GroupedRecentChatSort | undefined =
    sortParam === "name" || sortParam === "recent" || sortParam === "created" ? sortParam : undefined;
  const direction: "asc" | "desc" | undefined =
    directionParam === "asc" || directionParam === "desc" ? directionParam : undefined;
  return c.json(svc.listRecentChatsGrouped(userId, pagination, {
    ...(search ? { search } : {}),
    ...(sort ? { sort } : {}),
    ...(direction ? { direction } : {}),
    ...(favoriteCharacterIds?.length ? { favoriteCharacterIds } : {}),
    ...(hiddenCharacterIds?.length ? { hiddenCharacterIds } : {}),
  }));
});

app.get("/hidden-from-recent", (c) => {
  const userId = c.get("userId");
  return c.json(svc.listHiddenRecentChats(userId));
});

async function historyResponse(c: Context, request: HistoryRequest) {
  try {
    const page = await readChatHistory(request, c.req.raw.signal);
    c.header("Cache-Control", "private, no-store");
    return page ? c.json(page) : c.json({ error: "Message no longer available" }, 404);
  } catch (error) {
    if (error instanceof HistoryReadError) return c.json({ error: error.message }, error.status);
    if (c.req.raw.signal.aborted) return c.body(null, 408);
    throw error;
  }
}

app.get("/history-search", async (c) => {
  const { q, mode, character, members, all, cursor } = c.req.query();
  const query = q?.trim();
  if (!query || query.length > 500 || (mode !== "messages" && mode !== "chats") ||
      [!!character, !!members, all === "true"].filter(Boolean).length !== 1 || (cursor && cursor.length > 4096)) {
    return c.json({ error: "Invalid search query or scope" }, 400);
  }
  let scope: ChatHistoryScope;
  if (members) {
    const ids = [...new Set(members.split(",").map(id => id.trim()).filter(Boolean))].sort();
    if (!ids.length || ids.length > 256) return c.json({ error: "Invalid group members" }, 400);
    scope = { memberIds: ids };
  } else scope = character ? { characterId: character } : { all: true };
  return historyResponse(c, { kind: "search", userId: c.get("userId"), mode, query, scope, cursor });
});

app.get("/:chatId/history/:messageId", (c) => historyResponse(c, {
  kind: "window", userId: c.get("userId"), chatId: c.req.param("chatId"), messageId: c.req.param("messageId"),
}));

app.get("/character-chats/:characterId", (c) => {
  const userId = c.get("userId");
  const characterId = c.req.param("characterId");
  return c.json(svc.listChatSummaries(userId, characterId));
});

app.delete("/character-chats/:characterId", (c) => {
  const userId = c.get("userId");
  const deleted = svc.deleteAllChatsForCharacter(userId, c.req.param("characterId"));
  return c.json({ success: true, deleted });
});

app.post("/bulk-delete", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  if (!Array.isArray(body?.ids)) return c.json({ error: "ids must be an array" }, 400);
  const ids = body.ids.filter((value: unknown): value is string => typeof value === "string" && value.length > 0);
  const deleted = await svc.deleteChatsAsync(userId, ids);
  return c.json({ deleted, count: deleted.length });
});

app.get("/group-chats", (c) => {
  const userId = c.get("userId");
  const rawCharacterIds = c.req.query("character_ids");
  const characterIds = rawCharacterIds
    ? rawCharacterIds.split(",").map((id) => id.trim()).filter(Boolean)
    : undefined;
  return c.json(svc.listGroupChatSummaries(userId, characterIds));
});

app.post("/", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  if (!body.character_id) return c.json({ error: "character_id is required" }, 400);
  const chat = svc.createChat(userId, body);
  await processChatGreeting(userId, chat);
  return c.json(chat, 201);
});

// Temporary character-less, persona-less chat for trying out a connection
// profile. No greeting, hidden from recent lists, swept when the user
// returns to the landing page (DELETE below). Registered before the /:id
// routes so "temporary" never matches as a chat id.
app.post("/temporary", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  const chat = svc.createChat(userId, {
    character_id: null,
    name: typeof body?.name === "string" && body.name.trim() ? body.name : "Temporary Chat",
    // no_preset opts the chat out of presets entirely (raw model test):
    // generation skips preset blocks/parameters and the active/connection
    // preset fallbacks.
    metadata: { temporary: true, ...(body?.no_preset === true ? { no_preset: true } : {}) },
  });
  return c.json(chat, 201);
});

app.delete("/temporary", async (c) => {
  const userId = c.get("userId");
  const deleted = await svc.deleteTemporaryChatsAsync(userId);
  return c.json({ success: true, deleted });
});

app.post("/group", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  if (!Array.isArray(body.character_ids) || body.character_ids.length < 2) {
    return c.json({ error: "character_ids must be an array with at least 2 entries" }, 400);
  }
  const chat = svc.createGroupChat(userId, body);
  await processChatGreeting(userId, chat);
  return c.json(chat, 201);
});

app.post("/:id/convert-to-group", (c) => {
  const userId = c.get("userId");
  try {
    const chat = svc.convertSoloChatToGroup(userId, c.req.param("id"));
    if (!chat) return c.json({ error: "Not found" }, 404);
    return c.json(chat, 201);
  } catch (err: any) {
    return c.json({ error: err?.message || "Failed to convert chat" }, 400);
  }
});

// Group chat muting
app.post("/:id/mute/:characterId", (c) => {
  const userId = c.get("userId");
  const updated = svc.setGroupMute(userId, c.req.param("id"), c.req.param("characterId"), true);
  if (!updated) return c.json({ error: "Not found or not a group chat member" }, 404);
  return c.json(updated);
});

app.post("/:id/unmute/:characterId", (c) => {
  const userId = c.get("userId");
  const updated = svc.setGroupMute(userId, c.req.param("id"), c.req.param("characterId"), false);
  if (!updated) return c.json({ error: "Not found or not a group chat member" }, 404);
  return c.json(updated);
});

// Group chat member management
app.post("/:id/members/:characterId", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  const updated = svc.addGroupMember(userId, c.req.param("id"), c.req.param("characterId"), {
    skip_greeting: body.skip_greeting,
    greeting_index: body.greeting_index,
  });
  if (!updated) return c.json({ error: "Not found, not a group chat, character not found, or already a member" }, 400);
  if (!body.skip_greeting) await processChatGreeting(userId, updated);
  return c.json(updated);
});

app.delete("/:id/members/:characterId", async (c) => {
  const userId = c.get("userId");
  const updated = await svc.removeGroupMemberAsync(userId, c.req.param("id"), c.req.param("characterId"));
  if (!updated) return c.json({ error: "Not found, not a group chat, not a member, or cannot remove (minimum 2 members)" }, 400);
  return c.json(updated);
});

app.patch("/:id/members/:characterId/alternate-fields", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  const selections = body?.selections;
  if (!selections || typeof selections !== "object" || Array.isArray(selections)) {
    return c.json({ error: "selections must be an object" }, 400);
  }
  const updated = svc.setGroupMemberAlternateFields(
    userId,
    c.req.param("id"),
    c.req.param("characterId"),
    selections,
  );
  if (!updated) {
    return c.json({ error: "Not found, not a group chat/member, or invalid alternate field selection" }, 400);
  }
  return c.json(updated);
});

app.patch("/:id/appearance", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "Appearance action must be an object" }, 400);
  }

  const characterId = typeof body.character_id === "string" && body.character_id
    ? body.character_id
    : undefined;
  let action: import("../types/chat").ChatAppearanceAction | null = null;
  if (body.type === "avatar" && typeof body.avatar_entry_id === "string" && body.avatar_entry_id) {
    action = { type: "avatar", avatar_entry_id: body.avatar_entry_id, ...(characterId ? { character_id: characterId } : {}) };
  } else if (
    body.type === "field"
    && (body.field === "description" || body.field === "personality" || body.field === "scenario")
    && (body.variant_id === null || typeof body.variant_id === "string")
  ) {
    action = { type: "field", field: body.field, variant_id: body.variant_id, ...(characterId ? { character_id: characterId } : {}) };
  } else if (body.type === "greeting" && Number.isInteger(body.greeting_index)) {
    action = { type: "greeting", greeting_index: body.greeting_index, ...(characterId ? { character_id: characterId } : {}) };
  }
  if (!action) return c.json({ error: "Invalid appearance action" }, 400);

  const result = svc.applyChatAppearance(userId, c.req.param("id"), action);
  if (!result) return c.json({ error: "Invalid character, avatar, or binding" }, 400);
  return c.json(result);
});

/**
 * Atomically toggle one persona add-on in this chat. Besides the existing
 * boolean override, this records toggle recency so that the newest enabled
 * add-on with alternative art owns the active persona avatar.
 */
app.put("/:id/persona-addons/:personaId/:addonId", async (c) => {
  const userId = c.get("userId");
  const chat = await svc.getChatAsync(userId, c.req.param("id"));
  if (!chat) return c.json({ error: "Not found" }, 404);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.enabled !== "boolean") {
    return c.json({ error: "enabled must be a boolean" }, 400);
  }

  const persona = await personasSvc.getPersonaAsync(userId, c.req.param("personaId"));
  if (!persona) return c.json({ error: "Persona not found" }, 404);
  if (!personaHasAddon(persona, c.req.param("addonId"))) {
    return c.json({ error: "Add-on is not attached to this persona" }, 404);
  }

  const metadata = withChatPersonaAddonState(
    chat.metadata,
    persona.id,
    c.req.param("addonId"),
    body.enabled,
  );
  const updated = await svc.updateChatAsync(userId, chat.id, { metadata });
  if (!updated) return c.json({ error: "Not found" }, 404);
  return c.json(updated);
});

app.get("/:id/world-books", async (c) => {
  const userId = c.get("userId");
  const chat = await svc.getChatAsync(userId, c.req.param("id"));
  if (!chat) return c.json({ error: "Not found" }, 404);

  const [characters, persona, globalSetting] = await Promise.all([
    resolveWorldInfoCharactersForChat(userId, chat, c.req.query("target_character_id")),
    isTemporaryChatMetadata(chat.metadata) ? null : personasSvc.resolvePersonaOrDefaultAsync(userId, c.req.query("persona_id")),
    settingsSvc.getSettingAsync(userId, "globalWorldBooks"),
  ]);
  const globalIds = Array.isArray(globalSetting?.value) ? globalSetting.value : [];
  const chatIds = Array.isArray(chat.metadata?.chat_world_book_ids) ? chat.metadata.chat_world_book_ids : [];
  const attachments = collectWorldInfoBookAttachments(characters, persona, globalIds, chatIds);
  const books = await listLorebookSummariesById(userId, [...attachments.keys()]);
  return c.json(books.map(book => ({ ...book, sources: attachments.get(book.id)! })));
});

app.put("/:id/world-books/:bookId", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.attached !== "boolean") return c.json({ error: "attached must be a boolean" }, 400);
  const userId = c.get("userId");
  const result = await svc.setWorldBookAttachmentAsync(userId, c.req.param("id"), c.req.param("bookId"), body.attached);
  if (!result) return c.json({ error: "Chat or world book not found" }, 404);
  return c.json(!body.attached && result.changed ? pruneOrphanedWiState(userId, result.chat) : result.chat);
});

app.get("/:id", async (c) => {
  const userId = c.get("userId");
  const chat = await svc.getChatAsync(userId, c.req.param("id"));
  if (!chat) return c.json({ error: "Not found" }, 404);
  const ownerCandidates = managerSvc.getEnabledExtensionIdentifiersForUser(userId);
  const character_display_owner = chat.character_id
    ? charactersSvc.getCharacterDisplayOwner(userId, chat.character_id, ownerCandidates)
    : null;
  if (c.req.query("messages") === "false") return c.json({ ...chat, character_display_owner });
  const messages = svc.getMessages(userId, chat.id);
  return c.json({ ...chat, character_display_owner, messages });
});

/** Bounded first-page data; legacy metadata and message routes remain available. */
app.get("/:id/open", async (c) => {
  const userId = c.get("userId");
  const chat = await svc.getChatAsync(userId, c.req.param("id"), { priority: "interactive" });
  if (!chat) return c.json({ error: "Not found" }, 404);
  const limit = Math.min(parsePagination(c.req.query("limit"), undefined).limit, 1000);
  const memberIds = chat.metadata?.group === true && Array.isArray(chat.metadata.character_ids)
    ? chat.metadata.character_ids.filter((id): id is string => typeof id === "string")
    : [];
  const ids = [...new Set([...(chat.character_id ? [chat.character_id] : []), ...memberIds])];
  // Member lists originate in metadata. Bound both the response and SQL bindings.
  const characterMap = await charactersSvc.getCharactersByIdsAsync(userId, ids.slice(0, 100), {
    priority: "interactive",
  }).catch((error) => {
    console.warn("[chats] Open character snapshot unavailable:", error);
    return new Map();
  });
  const characters = [...characterMap.values()];
  const ownerCandidates = managerSvc.getEnabledExtensionIdentifiersForUser(userId);
  const character_display_owner = chat.character_id
    ? charactersSvc.getCharacterDisplayOwner(userId, chat.character_id, ownerCandidates)
    : null;
  return c.json({
    chat: { ...chat, character_display_owner },
    messages: await svc.withChatImageDimensions(userId, svc.listMessagesTail(userId, chat.id, limit, { light: true })),
    characters,
  });
});

app.put("/:id", async (c) => {
  const userId = c.get("userId");
  const chat = await svc.getChatAsync(userId, c.req.param("id"));
  if (!chat) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json();
  let updated = await svc.updateChatAsync(userId, chat.id, body);
  // PUT replaces metadata wholesale, so book attachments can change (or
  // vanish) on any metadata write.
  if (updated && body?.metadata !== undefined) {
    const beforeIds = JSON.stringify(chat.metadata?.chat_world_book_ids ?? []);
    const afterIds = JSON.stringify(updated.metadata?.chat_world_book_ids ?? []);
    if (beforeIds !== afterIds) {
      updated = pruneOrphanedWiState(userId, updated);
    }
  }
  return c.json(updated);
});

/**
 * Atomic partial metadata merge. Re-reads the latest chat row inside the
 * service so concurrent writers (post-generation expression detection,
 * council caching, deferred WI/chat var persistence, etc.) cannot clobber
 * the keys the caller is updating. Pass `null` for a key to delete it.
 *
 * Used by chat-scoped UI controls (alternate field selector, world book
 * attachments, author's note) that previously did GET-then-PUT and lost
 * concurrent edits.
 */
app.patch("/:id/metadata", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("id");
  const chat = await svc.getChatAsync(userId, chatId);
  if (!chat) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "Body must be an object of metadata keys" }, 400);
  }
  // Translate `null` sentinels to `undefined` so mergeChatMetadata deletes them.
  // Also sanitize the `voiceOverrides` payload here — TTS voice routing is
  // client-side, but defensive parsing keeps malformed clients from writing
  // garbage that confuses the resolver later.
  const partial: Record<string, any> = {};
  for (const [key, value] of Object.entries(body)) {
    if (value === null) {
      partial[key] = undefined;
      continue;
    }
    if (key === "voiceOverrides") {
      const sanitized = svc.sanitizeVoiceOverrides(value);
      // If the caller sent a voiceOverrides blob and nothing survived
      // sanitization, treat it as a delete rather than silently keeping
      // a stale value.
      partial[key] = sanitized ?? undefined;
      continue;
    }
    partial[key] = value;
  }
  let updated = await svc.mergeChatMetadataAsync(userId, chatId, partial);
  if (!updated) return c.json({ error: "Not found" }, 404);

  if ("chat_world_book_ids" in body) {
    updated = pruneOrphanedWiState(userId, updated);
  }

  return c.json(updated);
});

app.delete("/:id", async (c) => {
  const userId = c.get("userId");
  const deleted = await svc.deleteChatAsync(userId, c.req.param("id"));
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

const chatExports = preparedZipDownloads<Array<{ id: string; name: string }>>("/api/v1/chats/bulk-export");

function chatArchiveName(value: string, fallback: string): string {
  return value.trim().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_").slice(0, 96).replace(/[. ]+$/g, "").toWellFormed() || fallback;
}

app.post("/bulk-export/prepare", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{ name?: unknown; chats?: unknown }>().catch(() => null);
  if (!Array.isArray(body?.chats) || body.chats.length === 0 || !body.chats.every(chat =>
    chat && typeof chat.id === "string" && typeof chat.name === "string"
  )) return c.json({ error: "Select at least one chat to export" }, 400);

  const selection = new Map<string, { id: string; name: string }>();
  const usedNames = new Set<string>();
  const nextSuffix = new Map<string, number>();
  for (const chat of body.chats as Array<{ id: string; name: string }>) {
    if (selection.has(chat.id) || !svc.getChat(userId, chat.id)) continue;
    const base = chatArchiveName(chat.name, "chat");
    let name = `${base}.json`;
    let suffix = nextSuffix.get(base) ?? 2;
    while (usedNames.has(name)) name = `${base}-${suffix++}.json`;
    nextSuffix.set(base, suffix);
    usedNames.add(name);
    selection.set(chat.id, { id: chat.id, name });
  }
  const filename = `${chatArchiveName(typeof body.name === "string" ? body.name : "", "chats")}-chats.zip`;
  if (!selection.size) return c.json({ error: "No selected chats could be exported" }, 404);
  return c.json({
    ...chatExports.prepare(userId, filename, [...selection.values()]),
    count: selection.size,
  });
});

app.get("/bulk-export/:downloadId", (c) => {
  const userId = c.get("userId");
  const head = c.req.raw.method === "HEAD";
  const prepared = chatExports.get(userId, c.req.param("downloadId"), !head);
  if (!prepared) return c.json({ error: "Export session not found. Prepare the export again." }, 404);
  const stream = head ? null : streamZip(async (archive, signal) => {
    for (const { id, name } of prepared.input) {
      signal.throwIfAborted();
      const chat = svc.getChat(userId, id);
      if (!chat) continue;
      const source = Readable.from(svc.streamChatJson(userId, chat, signal), { objectMode: false });
      await appendZipEntry(archive, source, { name }, signal);
    }
  }, { signal: c.req.raw.signal });
  return zipDownloadResponse(stream, prepared.filename);
});

app.get("/:id/export", (c) => {
  const userId = c.get("userId");
  const data = svc.exportChat(userId, c.req.param("id"));
  if (!data) return c.json({ error: "Not found" }, 404);
  return c.json(data);
});

app.post("/import", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();

  if (!body.character_id) return c.json({ error: "character_id is required" }, 400);
  if (!body.chat || !body.messages) return c.json({ error: "chat and messages are required" }, 400);

  try {
    const chat = svc.createChatRaw(userId, {
      character_id: body.character_id,
      name: body.chat.name || "Imported Chat",
      metadata: body.chat.metadata || {},
    });

    const bulkMessages = (body.messages as any[]).map((m) => ({
      is_user: Boolean(m.is_user),
      name: m.name || "",
      content: m.content || "",
      send_date: m.send_date,
      swipes: m.swipes,
      swipe_dates: m.swipe_dates,
      swipe_id: m.swipe_id,
      extra: m.extra,
    }));

    const msgCount = svc.bulkInsertMessages(chat.id, bulkMessages, userId);
    remapSwipeVariableOwnerWithDb(getDb(), userId, chat.id);

    return c.json({ chat_id: chat.id, name: chat.name, message_count: msgCount }, 201);
  } catch (err: any) {
    return c.json({ error: err.message || "Import failed" }, 500);
  }
});

app.post("/import-st", async (c) => {
  const userId = c.get("userId");

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: "Expected multipart/form-data" }, 400);
  }

  const characterId = formData.get("character_id") as string | null;
  const file = formData.get("file") as File | null;

  if (!characterId) {
    return c.json({ error: "character_id is required" }, 400);
  }
  if (!file) {
    return c.json({ error: "file is required" }, 400);
  }

  const parsed = parseStChatJsonl(await file.text(), (file.name || "import").replace(/\.jsonl$/i, ""));
  if (!parsed) {
    return c.json({ error: "No valid messages found in file" }, 400);
  }

  try {
    const chat = svc.createChatRaw(userId, {
      character_id: characterId,
      name: parsed.name,
      metadata: {},
      ...(parsed.createdAt ? { created_at: parsed.createdAt } : {}),
    });

    const msgCount = svc.bulkInsertMessages(chat.id, parsed.messages, userId);
    return c.json({
      chat_id: chat.id,
      name: chat.name,
      message_count: msgCount,
      speaker_name_fallback_count: parsed.speakerNameFallbackCount ?? 0,
    }, 201);
  } catch (err: any) {
    return c.json({ error: err.message || "Import failed" }, 500);
  }
});

app.post("/import-st-group", async (c) => {
  const userId = c.get("userId");

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: "Expected multipart/form-data" }, 400);
  }

  const characterIds = formData
    .getAll("character_ids")
    .map((value) => typeof value === "string" ? value.trim() : "")
    .filter(Boolean);
  const greetingCharacterIdValue = formData.get("greeting_character_id");
  const greetingCharacterId = typeof greetingCharacterIdValue === "string" ? greetingCharacterIdValue.trim() : "";
  const file = formData.get("file") as File | null;

  if (characterIds.length < 2) {
    return c.json({ error: "character_ids must contain at least 2 entries" }, 400);
  }
  if (!file) {
    return c.json({ error: "file is required" }, 400);
  }

  const uniqueCharacterIds = Array.from(new Set(characterIds));
  const characters = charactersSvc.getCharactersByIds(userId, uniqueCharacterIds);
  if (characters.size !== uniqueCharacterIds.length) {
    return c.json({ error: "One or more group characters were not found" }, 404);
  }

  const filenameToId = new Map<string, string>();
  for (const [id, character] of characters.entries()) {
    const sourceFilename = typeof character.extensions?._lumiverse_source_filename === "string"
      ? character.extensions._lumiverse_source_filename.trim()
      : "";
    const addKey = (key: string) => {
      const normalized = key.trim();
      if (!normalized) return;
      filenameToId.set(normalized, id);
      filenameToId.set(normalized.toLowerCase(), id);
    };
    addKey(character.name);
    addKey(sourceFilename);
    if (sourceFilename.toLowerCase().endsWith(".png")) addKey(sourceFilename.slice(0, -4));
  }

  const personas = await personasSvc.listPersonasAsync(userId, { limit: 10000, offset: 0 });
  const personaNameToId = new Map<string, string>();
  for (const persona of personas.data) {
    if (persona.name) personaNameToId.set(persona.name, persona.id);
  }

  const parsed = parseStGroupChatJsonl(
    await file.text(),
    (file.name || "group").replace(/\.jsonl$/i, ""),
    personaNameToId,
    filenameToId,
  );
  if (!parsed) {
    return c.json({ error: "No valid messages found in file" }, 400);
  }

  try {
    const chat = svc.createChatRaw(userId, {
      character_id: greetingCharacterId && characters.has(greetingCharacterId)
        ? greetingCharacterId
        : uniqueCharacterIds[0],
      name: parsed.name,
      metadata: { group: true, character_ids: uniqueCharacterIds },
      ...(parsed.createdAt ? { created_at: parsed.createdAt } : {}),
    });

    const msgCount = svc.bulkInsertMessages(chat.id, parsed.messages, userId);
    return c.json({ chat_id: chat.id, name: chat.name, message_count: msgCount }, 201);
  } catch (err: any) {
    return c.json({ error: err.message || "Import failed" }, 500);
  }
});

app.get("/:id/tree", (c) => {
  const userId = c.get("userId");
  const tree = svc.getChatTree(userId, c.req.param("id"));
  if (!tree) return c.json({ error: "Not found" }, 404);
  return c.json(tree);
});

app.post("/:id/branch", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json();
  if (!body.message_id) return c.json({ error: "message_id is required" }, 400);
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined;
  const branch = svc.branchChat(userId, c.req.param("id"), body.message_id, name);
  if (!branch) return c.json({ error: "Not found or invalid message" }, 404);
  return c.json(branch, 201);
});

app.post("/:chatId/edit-and-send", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "JSON body is required" }, 400);

  const messageId = (body as { messageId?: unknown }).messageId;
  const content = (body as { content?: unknown }).content;
  const expectedVersion = (body as { expectedVersion?: unknown }).expectedVersion;
  const requestId = (body as { requestId?: unknown }).requestId;
  const branchChatOnEditAndSend = (body as { branchChatOnEditAndSend?: unknown }).branchChatOnEditAndSend;

  if (typeof messageId !== "string" || !messageId.trim()) {
    return c.json({ error: "messageId is required" }, 400);
  }
  if (typeof content !== "string") {
    return c.json({ error: "content is required" }, 400);
  }
  if (typeof requestId !== "string" || !requestId.trim()) {
    return c.json({ error: "requestId is required" }, 400);
  }
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return c.json({ error: "expectedVersion must be a positive integer" }, 400);
  }
  if (branchChatOnEditAndSend !== undefined && typeof branchChatOnEditAndSend !== "boolean") {
    return c.json({ error: "branchChatOnEditAndSend must be a boolean" }, 400);
  }

  const result = svc.editAndSend(userId, chatId, {
    messageId,
    content,
    expectedVersion,
    requestId,
    branchChatOnEditAndSend: branchChatOnEditAndSend ?? true,
  });
  if (result.status === "not_found") return c.json({ error: result.error }, 404);
  if (result.status === "conflict") return c.json({ error: result.error }, 409);
  if (result.status === "bad_request") return c.json({ error: result.error }, 400);

  try {
    await dispatchEditAndSendRequest(userId, chatId, requestId);
  } catch (err) {
    console.warn("[chats] edit-and-send dispatch failed; outbox will retry", err);
  }

  return c.json(result.payload);
});

app.post("/reattribute-all", async (c) => {
  const userId = c.get("userId");
  const personas = await personasSvc.listPersonasAsync(userId, { limit: 10000, offset: 0 });

  const nameMap = new Map<string, { id: string; name: string }>();
  for (const p of personas.data) {
    nameMap.set(p.name, { id: p.id, name: p.name });
  }

  if (nameMap.size === 0) {
    return c.json({ success: true, chats_updated: 0, messages_updated: 0, message: "No personas found" });
  }

  const result = svc.bulkReattributeByPersonaName(userId, nameMap);
  return c.json({ success: true, ...result });
});

app.post("/:id/reattribute-user-messages", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("id");
  const body = await c.req.json<{ persona_id?: string }>();

  if (!body.persona_id) return c.json({ error: "persona_id is required" }, 400);

  const persona = await personasSvc.getPersonaAsync(userId, body.persona_id);
  if (!persona) return c.json({ error: "Persona not found" }, 404);

  const updated = svc.reattributeUserMessages(userId, chatId, persona.id, persona.name);
  if (updated === null) return c.json({ error: "Chat not found" }, 404);

  return c.json({ success: true, updated, persona_id: persona.id, persona_name: persona.name });
});

// --- Message endpoints (nested under chats) ---

app.get("/:chatId/messages", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const chat = await svc.getChatAsync(userId, chatId);
  if (!chat) return c.json({ error: "Chat not found" }, 404);

  // Lists ship the light projection (active swipe only, no per-swipe extra
  // arrays) — non-active swipe data dominated the payload but is only needed
  // by swipe actions, which re-fetch the full message. ?full=true opts out.
  const light = c.req.query("full") !== "true";

  if (c.req.query("beforeIndex") !== undefined) {
    const index = Number(c.req.query("beforeIndex"));
    const id = c.req.query("beforeId");
    if (!Number.isSafeInteger(index) || index < 0 || !id) {
      return c.json({ error: "beforeIndex and beforeId must identify a message boundary" }, 400);
    }
    const limit = Math.min(parsePagination(c.req.query("limit"), undefined).limit, 1000);
    const page = await svc.listMessagesBefore(userId, chatId, { index, id }, limit, { light });
    return c.json(await svc.withChatImageDimensions(userId, page));
  }

  // tail=true fetches the last N messages efficiently (single index scan from end)
  if (c.req.query("tail") === "true") {
    const requestedLimit = parsePagination(c.req.query("limit"), undefined).limit;
    const limit = Math.min(requestedLimit, 1000);
    return c.json(await svc.withChatImageDimensions(userId, svc.listMessagesTail(userId, chatId, limit, { light })));
  }

  const pagination = parsePagination(c.req.query("limit"), c.req.query("offset"));
  return c.json(await svc.withChatImageDimensions(userId, svc.listMessages(userId, chatId, pagination, { light })));
});

app.get("/:chatId/messages/:id/position", (c) => {
  const row = getDb().query(`SELECT m.index_in_chat FROM messages m JOIN chats c ON c.id=m.chat_id
    WHERE m.id=? AND c.id=? AND c.user_id=? AND (${searchableMessageText}) IS NOT NULL`)
    .get(c.req.param("id"), c.req.param("chatId"), c.get("userId"));
  c.header("Cache-Control", "private, no-store");
  return row ? c.json(row) : c.json({ error: "Message no longer available" }, 404);
});

app.get("/:chatId/messages/search", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const chat = await svc.getChatAsync(userId, chatId);
  if (!chat) return c.json({ error: "Chat not found" }, 404);

  const query = c.req.query("q")?.trim() ?? "";
  if (query.length === 0) return c.json({ data: [], total: 0, message_total: 0, truncated: false });
  if (query.length > 500) return c.json({ error: "Search query is too long" }, 400);

  return c.json(svc.searchMessages(userId, chatId, query));
});

app.get("/:chatId/messages/:id", async (c) => {
  const userId = c.get("userId");
  const message = svc.getMessage(userId, c.req.param("id"));
  if (!message || message.chat_id !== c.req.param("chatId")) {
    return c.json({ error: "Message not found" }, 404);
  }
  await svc.withChatImageDimensions(userId, { data: [message] });
  return c.json(message);
});

app.post("/:chatId/messages/bulk-hide", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const body = await c.req.json();

  if (!Array.isArray(body.message_ids) || body.message_ids.length === 0) {
    return c.json({ error: "message_ids must be a non-empty array" }, 400);
  }
  if (typeof body.hidden !== "boolean") {
    return c.json({ error: "hidden must be a boolean" }, 400);
  }

  try {
    const messages = svc.bulkSetHidden(userId, chatId, body.message_ids, body.hidden);
    return c.json({ success: true, updated: messages.length, messages });
  } catch (e: any) {
    if (e.message === "Chat not found") return c.json({ error: e.message }, 404);
    if (e.message.includes("Maximum")) return c.json({ error: e.message }, 400);
    throw e;
  }
});

app.post("/:chatId/messages/bulk-delete", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const body = await c.req.json();

  if (!Array.isArray(body.message_ids) || body.message_ids.length === 0) {
    return c.json({ error: "message_ids must be a non-empty array" }, 400);
  }

  try {
    const deleted = svc.bulkDeleteMessages(userId, chatId, body.message_ids);
    return c.json({ success: true, deleted });
  } catch (e: any) {
    if (e.message === "Chat not found") return c.json({ error: e.message }, 404);
    if (e.message.includes("Maximum")) return c.json({ error: e.message }, 400);
    throw e;
  }
});

app.post("/:chatId/messages", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const chat = await svc.getChatAsync(userId, chatId);
  if (!chat) return c.json({ error: "Chat not found" }, 404);

  const body = await c.req.json();
  if (body.name === undefined || body.content === undefined) {
    return c.json({ error: "name and content are required" }, 400);
  }

  const processed = await runMessageContentProcessors(
    {
      chatId,
      content: body.content,
      isUser: body.is_user === true,
      extra: body.extra,
      origin: "create",
      userId,
    },
    userId,
    c.req.raw.signal,
  );
  body.content = processed.content;
  if (processed.extra !== undefined) body.extra = processed.extra;

  // Tokenize user-sent (and any manually-created) messages so they carry a
  // tokenCount just like assistant messages do. Inline so the count rides the
  // creation response/MESSAGE_SENT broadcast, avoiding a follow-up edit event.
  const tokenCount = await computeMessageTokenCount(userId, body.content, body.connection_id);
  if (tokenCount != null) {
    body.extra = { ...(body.extra || {}), tokenCount };
  }

  const msg = svc.createMessage(chatId, body, userId);
  return c.json(msg, 201);
});

async function retryRegexActionClaim(c: Context, claim: (version: string) => Promise<Response | undefined>) {
  // Display macros and extensions can yield. Retry the replay if any of its
  // stored inputs could have changed before the claim transaction acquired its lock.
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await claim(getDatabaseChangeVersion());
    if (response) return response;
  }
  return c.json({ error: "The chat changed while verifying this choice. Try again." }, 409);
}

app.post("/:chatId/messages/regex-actions/claim", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const body = await c.req.json().catch(() => null);
  const rawSelections = Array.isArray(body?.selections) ? body.selections : [];
  if (rawSelections.length === 0 || rawSelections.length > 64) {
    return c.json({ error: "selections must contain between 1 and 64 actions" }, 400);
  }

  return retryRegexActionClaim(c, async (version) => {
    const selections: svc.AssociativeRegexActionBatchInput[] = [];
    let verified = false;
    for (const raw of rawSelections) {
      const messageId = typeof raw?.message_id === "string" ? raw.message_id : "";
      const scriptId = typeof raw?.script_id === "string" ? raw.script_id : "";
      const actionId = typeof raw?.action_id === "string" ? raw.action_id : "";
      const instanceId = typeof raw?.instance_id === "string" ? raw.instance_id : "";
      const requestedSourceInstanceId = raw?.source_instance_id;
      if (requestedSourceInstanceId !== undefined && !isRegexActionSourceInstanceId(requestedSourceInstanceId, scriptId)) {
        return c.json({ error: "invalid regex action source instance" }, 400);
      }
      if (!isValidRegexActionSignature(raw?.action_signature)) return c.json({ error: "invalid regex action signature" }, 400);
      if (!messageId || !scriptId || !actionId || !instanceId ||
        !instanceId.startsWith(`${scriptId}:`) ||
        !/^\d+:\d+$/.test(instanceId.slice(scriptId.length + 1))) {
        return c.json({ error: "invalid regex action selection" }, 400);
      }
      const script = await regexScriptsSvc.getRegexScriptAsync(userId, scriptId);
      const action = script?.actions.find((candidate) => candidate.id === actionId);
      const presetContext = getMessagePresetContext(userId, chatId, messageId);
      if (!script || !action || (presetContext
        ? !getMessageDisplayScripts(userId, chatId, messageId).some(s => s.id === scriptId)
        : script.disabled || !script.target.includes("display"))) {
        return c.json({ error: "regex action is no longer available" }, 404);
      }
      if (!action.multi_select && action.type !== "send") {
        return c.json({ error: "only Send actions can trigger a mixed batch claim" }, 400);
      }
      let stateEffects: Array<{ key: string; value: string }> | undefined;
      let instanceAliases: string[] | undefined;
      let sourceInstanceId: string | undefined;
      if (action.effects?.length || raw.action_signature !== undefined || requestedSourceInstanceId !== undefined ||
        script.actions.some(item => item.claim_group)) {
        verified = true;
        const resolved = await resolveRegexActionEffects(
          userId, chatId, messageId, scriptId, actionId, instanceId, raw.action_signature, requestedSourceInstanceId,
        );
        if (resolved.status === "user_source") {
          return c.json({ error: "composable effects require an assistant source message" }, 403);
        }
        if (resolved.status !== "resolved") {
          return c.json({ error: "regex action could not be verified from its source message" }, 404);
        }
        stateEffects = resolved.effects
          .filter((effect) => effect.type === "set_state")
          .map(({ key, value }) => ({ key, value }));
        instanceAliases = resolved.instanceAliases;
        sourceInstanceId = resolved.sourceInstanceId;
      }
      selections.push({
        messageId,
        scriptId,
        actionId,
        instanceId,
        ...(instanceAliases ? { instanceAliases } : {}),
        ...(sourceInstanceId ? { sourceInstanceId } : {}),
        multiSelect: action.multi_select,
        ...(stateEffects ? { stateEffects } : {}),
      });
    }

    const result = svc.claimAssociativeRegexActions(userId, chatId, selections, verified ? version : undefined);
    if (result.status === "stale") return;
    if (result.status === "not_found") return c.json({ error: "Source message not found", messages: result.messages }, 404);
    if (result.status === "forbidden") return c.json({ error: "composable effects require an assistant source message", messages: result.messages }, 403);
    if (result.status === "used") {
      return c.json({ error: "One or more choices have already been used", messages: result.messages, usage: result.usage }, 409);
    }
    return c.json({ messages: result.messages, usages: result.usages });
  });
});

app.post("/:chatId/messages/:id/regex-action", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const messageId = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const scriptId = typeof body?.script_id === "string" ? body.script_id : "";
  const actionId = typeof body?.action_id === "string" ? body.action_id : "";
  const instanceId = typeof body?.instance_id === "string" ? body.instance_id : "";
  if (!isValidRegexActionSignature(body?.action_signature)) return c.json({ error: "invalid regex action signature" }, 400);
  if (!scriptId || !actionId || !instanceId) {
    return c.json({ error: "script_id, action_id, and instance_id are required" }, 400);
  }
  if (!instanceId.startsWith(`${scriptId}:`) || !/^\d+:\d+$/.test(instanceId.slice(scriptId.length + 1))) {
    return c.json({ error: "invalid regex action instance" }, 400);
  }

  const requestedSourceInstanceId = body.source_instance_id;
  if (requestedSourceInstanceId !== undefined && !isRegexActionSourceInstanceId(requestedSourceInstanceId, scriptId)) {
    return c.json({ error: "invalid regex action source instance" }, 400);
  }

  return retryRegexActionClaim(c, async (version) => {
    const script = await regexScriptsSvc.getRegexScriptAsync(userId, scriptId);
    const action = script?.actions.find((candidate) => candidate.id === actionId);
    const presetContext = getMessagePresetContext(userId, chatId, messageId);
    if (!script || !action || (presetContext
      ? !getMessageDisplayScripts(userId, chatId, messageId).some(s => s.id === scriptId)
      : script.disabled || !script.target.includes("display"))) {
      return c.json({ error: "regex action is no longer available" }, 404);
    }
    if (action.multi_select) {
      return c.json({ error: "multi-select actions must be finalized with the batch claim endpoint" }, 400);
    }

    let resolvedEffects: RegexActionEffect[] = [];
    let stateEffects: Array<{ key: string; value: string }> | undefined;
    let instanceAliases: string[] | undefined;
    let sourceInstanceId: string | undefined;
    const verify = !!action.effects?.length || body.action_signature !== undefined || requestedSourceInstanceId !== undefined ||
      script.actions.some(item => item.claim_group);
    if (verify) {
      const resolved = await resolveRegexActionEffects(
        userId, chatId, messageId, scriptId, actionId, instanceId, body.action_signature, requestedSourceInstanceId,
      );
      if (resolved.status === "user_source") {
        return c.json({ error: "composable effects require an assistant source message" }, 403);
      }
      if (resolved.status !== "resolved") {
        return c.json({ error: "regex action could not be verified from its source message" }, 404);
      }
      resolvedEffects = resolved.effects;
      instanceAliases = resolved.instanceAliases;
      sourceInstanceId = resolved.sourceInstanceId;
      stateEffects = resolvedEffects
        .filter((effect) => effect.type === "set_state")
        .map(({ key, value }) => ({ key, value }));
    }

    const result = svc.claimAssociativeRegexAction(userId, chatId, messageId, {
      instanceId,
      ...(instanceAliases ? { instanceAliases } : {}),
      ...(sourceInstanceId ? { sourceInstanceId } : {}),
      scriptId,
      actionId,
      ...(action.claim_group ? { claimGroup: action.claim_group } : {}),
      ...(stateEffects ? { stateEffects } : {}),
      ...(resolvedEffects.length > 0 ? {
        requiresAssistantSource: true,
        fork: resolvedEffects.some((effect) => effect.type === "fork"),
      } : {}),
    }, verify ? version : undefined);
    if (result.status === "stale") return;
    if (result.status === "not_found") return c.json({ error: "Message not found" }, 404);
    if (result.status === "forbidden") return c.json({ error: "composable effects require an assistant source message" }, 403);
    if (result.status === "used") {
      return c.json({ error: "This choice has already been used", message: result.message, usage: result.usage }, 409);
    }
    return c.json({
      message: result.message,
      usage: result.usage,
      ...(resolvedEffects.length > 0 ? { effects: resolvedEffects } : {}),
      ...(result.forkedChat ? { forked_chat: result.forkedChat } : {}),
    });
  });
});

app.put("/:chatId/messages/:id", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const messageId = c.req.param("id");
  const body = await c.req.json();

  if (body.content !== undefined) {
    const existing = svc.getMessage(userId, messageId);
    const processed = await runMessageContentProcessors(
      {
        chatId,
        messageId,
        content: body.content,
        isUser: existing?.is_user === true,
        extra: body.extra,
        origin: "update",
        userId,
      },
      userId,
      c.req.raw.signal,
    );
    body.content = processed.content;
    if (processed.extra !== undefined) body.extra = processed.extra;

    const chat = await svc.getChatAsync(userId, chatId);
    if (chat) {
      const editScripts = regexScriptsSvc.getRunOnEditScripts(userId, {
        characterId: chat.character_id ?? undefined,
        chatId,
      });
      if (editScripts.length > 0) {
        const placement = existing?.is_user ? "user_input" as const : "ai_output" as const;
        body.content = await regexScriptsSvc.applyRegexScripts(
          body.content,
          editScripts,
          placement,
          0,
          undefined,
          undefined,
          editRegexOptions(
            editScripts,
            userId,
            chatId,
            existing,
          ),
        );
      }
    }

    // Content changed → refresh the stored tokenCount so it doesn't reflect the
    // pre-edit text. Merge onto the extra being saved (the edit may omit extra,
    // in which case base off the message's current extra to avoid clobbering it).
    const tokenCount = await computeMessageTokenCount(userId, body.content, body.connection_id);
    if (tokenCount != null) {
      const baseExtra = body.extra ?? svc.getMessage(userId, messageId)?.extra ?? {};
      body.extra = { ...baseExtra, tokenCount };
    }
  }

  const { is_user: _isUser, ...update } = body;
  const msg = svc.updateMessage(userId, messageId, update);
  if (!msg) return c.json({ error: "Not found" }, 404);
  return c.json(msg);
});

app.delete("/:chatId/messages/:id", (c) => {
  const userId = c.get("userId");
  const deleted = svc.deleteMessage(userId, c.req.param("id"));
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

app.delete("/:chatId/messages/:id/attachments/:imageId", (c) => {
  const userId = c.get("userId");
  const updated = svc.removeMessageAttachment(userId, c.req.param("id"), c.req.param("imageId"));
  if (!updated) return c.json({ error: "Message not found" }, 404);
  return c.json(updated);
});

app.post("/:chatId/messages/:id/swipe", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const messageId = c.req.param("id");
  const body = await c.req.json();
  let msg = null;

  if (body.direction === "left" || body.direction === "right") {
    msg = svc.cycleSwipe(userId, messageId, body.direction);
  } else if (body.content !== undefined) {
    const existing = svc.getMessage(userId, messageId);
    const processed = await runMessageContentProcessors(
      {
        chatId,
        messageId,
        content: body.content,
        isUser: existing?.is_user === true,
        origin: "swipe_add",
        userId,
      },
      userId,
      c.req.raw.signal,
    );
    msg = svc.addSwipe(userId, messageId, processed.content);
  } else {
    return c.json({ error: "direction or content is required" }, 400);
  }

  if (!msg) return c.json({ error: "Not found" }, 404);
  return c.json(msg);
});

app.put("/:chatId/messages/:id/swipe/:idx", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const messageId = c.req.param("id");
  const body = await c.req.json();
  if (body.content === undefined) return c.json({ error: "content is required" }, 400);
  const idx = parseInt(c.req.param("idx"), 10);
  const existing = svc.getMessage(userId, messageId);

  const processed = await runMessageContentProcessors(
    {
      chatId,
      messageId,
      content: body.content,
      isUser: existing?.is_user === true,
      origin: "swipe_update",
      swipeIndex: idx,
      userId,
    },
    userId,
    c.req.raw.signal,
  );

  let finalContent = processed.content;
  const chat = await svc.getChatAsync(userId, chatId);
  if (chat) {
    const editScripts = regexScriptsSvc.getRunOnEditScripts(userId, {
      characterId: chat.character_id ?? undefined,
      chatId,
    });
    if (editScripts.length > 0) {
      const placement = existing?.is_user ? "user_input" as const : "ai_output" as const;
      finalContent = await regexScriptsSvc.applyRegexScripts(
        finalContent,
        editScripts,
        placement,
        0,
        undefined,
        undefined,
        editRegexOptions(
          editScripts,
          userId,
          chatId,
          existing,
        ),
      );
    }
  }

  const msg = svc.updateSwipe(userId, messageId, idx, finalContent);
  if (!msg) return c.json({ error: "Not found or invalid swipe index" }, 404);
  return c.json(msg);
});

app.delete("/:chatId/messages/:id/swipe/:idx", (c) => {
  const userId = c.get("userId");
  const idx = parseInt(c.req.param("idx"), 10);
  const msg = svc.deleteSwipe(userId, c.req.param("id"), idx);
  if (!msg) return c.json({ error: "Not found, invalid index, or last swipe" }, 404);
  return c.json(msg);
});

app.post("/:chatId/display-preprocess", async (c) => {
  const userId = c.get("userId");
  const chatId = c.req.param("chatId");
  const body = await c.req.json().catch(() => null);

  if (body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)) {
    const rawItems = (body as { items: unknown[] }).items;
    if (rawItems.length > DISPLAY_PREPROCESS_BATCH_MAX) {
      return c.json({ error: `items must contain at most ${DISPLAY_PREPROCESS_BATCH_MAX} entries` }, 400);
    }

    const items = rawItems.map(parseDisplayPreprocessItem);
    if (items.some((item) => item === null)) {
      return c.json({ error: "each item requires rawContent (string)" }, 400);
    }

    // A processor can synchronously edit a later source before its turn starts.
    // Preserve those per-item reads for extension-controlled batches.
    const sources = messageContentProcessorChain.hasForUser(userId) ? undefined
      : await svc.getDisplayMessageSourcesByIds(userId, chatId,
        (items as DisplayPreprocessItem[]).flatMap((item) => item.messageId ? [item.messageId] : []));
    const context = createDisplayRenderContext(userId, chatId);
    const processed = await Promise.all(
      (items as DisplayPreprocessItem[]).map((item) =>
        runDisplayPreprocessItem(userId, chatId, item, c.req.raw.signal, sources, context)
      )
    );

    return c.json({ items: processed });
  }

  const item = parseDisplayPreprocessItem(body);
  if (!item) {
    return c.json({ error: "rawContent (string) required" }, 400);
  }

  const processed = await runDisplayPreprocessItem(userId, chatId, item, c.req.raw.signal);
  return c.json({ content: processed.content, touchedVars: processed.touchedVars, cacheable: processed.cacheable });
});

export { app as chatsRoutes };
