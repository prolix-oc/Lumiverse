import type { Chat } from "../types/chat";
import { makeAssistantCharacter, type Character } from "../types/character";
import type { Persona } from "../types/persona";
import type { WorldBookEntry } from "../types/world-book";
import type { LorebookAttachmentSource } from "../shared/lorebook-controls";
import { getCharacterWorldBookIds } from "../utils/character-world-books";
import * as charactersSvc from "./characters.service";
import * as chatsSvc from "./chats.service";
import * as worldBooksSvc from "./world-books.service";

export type BookSource = "character" | "persona" | "chat" | "global" | "peer";
export type GroupCardMode = "swap" | "merge_ignore_muted" | "merge";
export type GroupLorebookMode = "follow_card_mode" | "active_character" | "all_unmuted" | "all";

export interface CollectWorldInfoSourcesOptions {
  chat?: Chat;
  groupCharacters?: Map<string, Character>;
}

export interface WorldInfoSources {
  entries: WorldBookEntry[];
  worldBookIds: string[];
  bookSourceMap: Map<string, BookSource>;
  bookNameMap: Map<string, string>;
}

export function getGroupCardMode(chat: Chat): GroupCardMode {
  const raw = chat.metadata?.group_card_mode;
  return raw === "merge_ignore_muted" || raw === "merge" ? raw : "swap";
}

export function getGroupLorebookMode(chat: Chat): GroupLorebookMode {
  const raw = chat.metadata?.group_lorebook_mode;
  return raw === "active_character" || raw === "all_unmuted" || raw === "all"
    ? raw
    : "follow_card_mode";
}

function resolveEffectiveGroupLorebookMode(chat: Chat): Exclude<GroupLorebookMode, "follow_card_mode"> {
  const mode = getGroupLorebookMode(chat);
  if (mode !== "follow_card_mode") return mode;

  switch (getGroupCardMode(chat)) {
    case "merge":
      return "all";
    case "merge_ignore_muted":
      return "all_unmuted";
    case "swap":
    default:
      return "active_character";
  }
}

function getOrderedGroupCharacterIds(chat: Chat): string[] {
  const rawIds = Array.isArray(chat.metadata?.character_ids)
    ? chat.metadata.character_ids
    : [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of rawIds) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function resolveWorldInfoCharacters(
  userId: string,
  character: Character,
  chat?: Chat,
  groupCharacters?: Map<string, Character>,
): Character[] {
  if (chat?.metadata?.group !== true && chat?.metadata?.group !== 1) return [character];

  const mode = resolveEffectiveGroupLorebookMode(chat);
  if (mode === "active_character") return [character];

  const mutedIds = mode === "all_unmuted"
    ? new Set(chatsSvc.getGroupMutedIds(chat))
    : undefined;
  const memberIds = getOrderedGroupCharacterIds(chat).filter((id) => !mutedIds?.has(id));
  if (memberIds.length === 0) return [character];

  const fetchedCharacters = groupCharacters ?? charactersSvc.getCharactersByIds(userId, memberIds);
  const members = memberIds
    .map((id) => fetchedCharacters.get(id))
    .filter((member): member is Character => !!member);

  return members.length > 0 ? members : [character];
}

export async function resolveWorldInfoCharactersForChat(userId: string, chat: Chat, targetId?: string): Promise<Character[]> {
  const memberIds = chat.metadata?.group === true || chat.metadata?.group === 1
    ? getOrderedGroupCharacterIds(chat)
    : [];
  const primaryId = targetId && memberIds.includes(targetId) ? targetId : chat.character_id;
  const ids = resolveEffectiveGroupLorebookMode(chat) === "active_character" ? [] : memberIds;
  const characters = await charactersSvc.getCharactersByIdsAsync(userId, [...new Set(primaryId ? [primaryId, ...ids] : ids)]);
  const primary = (primaryId && characters.get(primaryId)) || makeAssistantCharacter();
  return resolveWorldInfoCharacters(userId, primary, chat, characters);
}

export function collectWorldInfoBookAttachments(
  characters: Character[],
  persona: Persona | null,
  globalIds: readonly string[] = [],
  chatIds: readonly string[] = [],
): Map<string, LorebookAttachmentSource[]> {
  const attachments = new Map<string, LorebookAttachmentSource[]>();
  const add = (id: string | null | undefined, source: LorebookAttachmentSource) => {
    if (typeof id !== "string" || !id) return;
    const sources = attachments.get(id);
    if (!sources) attachments.set(id, [source]);
    else if (!sources.some(existing => existing.kind === source.kind && existing.id === source.id)) sources.push(source);
  };

  // Prompt attribution uses the first source. The composer shows every source.
  for (const character of characters) {
    for (const id of getCharacterWorldBookIds(character.extensions)) {
      add(id, { kind: "character", id: character.id, name: character.name });
    }
  }
  if (persona) add(persona.attached_world_book_id, { kind: "persona", id: persona.id, name: persona.name });
  for (const id of chatIds) add(id, { kind: "chat" });
  for (const id of globalIds) add(id, { kind: "global" });
  return attachments;
}

export function collectWorldInfoSources(
  userId: string,
  character: Character,
  persona: Persona | null,
  globalWorldBookIds?: string[],
  chatWorldBookIds?: string[],
  options?: CollectWorldInfoSourcesOptions,
): WorldInfoSources {
  const bookSourceMap = new Map<string, BookSource>();
  const bookNameMap = new Map<string, string>();

  const sourceCharacters = resolveWorldInfoCharacters(
    userId,
    character,
    options?.chat,
    options?.groupCharacters,
  );
  const sourceCharactersById = new Map(sourceCharacters.map((sourceCharacter) => [sourceCharacter.id, sourceCharacter]));

  const attachments = collectWorldInfoBookAttachments(sourceCharacters, persona, globalWorldBookIds ?? [], chatWorldBookIds ?? []);
  const worldBookIds = [...attachments.keys()];
  for (const [id, sources] of attachments) bookSourceMap.set(id, sources[0].kind);

  const entries: WorldBookEntry[] = [];
  if (worldBookIds.length > 0) {
    const entryMap = worldBooksSvc.listEntriesForBooks(userId, worldBookIds, bookNameMap);
    for (const id of worldBookIds) {
      const bookEntries = entryMap.get(id);
      if (bookEntries && bookEntries.length > 0) {
        entries.push(...bookEntries);
        continue;
      }

      const book = worldBooksSvc.getWorldBook(userId, id);
      const sourceCharacterId = typeof book?.metadata?.source_character_id === "string"
        ? book.metadata.source_character_id
        : "";
      const sourceCharacter = sourceCharactersById.get(sourceCharacterId);
      const embeddedCharacterBook = sourceCharacter?.extensions?.character_book;
      if (book?.metadata?.source === "character" && embeddedCharacterBook) {
        entries.push(
          ...worldBooksSvc.materializeCharacterBookEntriesForRuntime(
            id,
            embeddedCharacterBook,
          ),
        );
      }
    }
  }

  return {
    entries,
    worldBookIds,
    bookSourceMap,
    bookNameMap,
  };
}
