// Wire types for cross-chat search, shared by the API route and the client.
export type GlobalSearchMode = "word" | "substring";
export type MessageSearchRole = "user" | "character";

export interface MessageSearchHit {
  id: string;
  chat_id: string;
  chat_name: string;
  character_id: string | null;
  character_name: string | null;
  index_in_chat: number;
  is_user: number;
  name: string;
  send_date: number;
  excerpt: string;
}

export interface MessageSearchResponse {
  query: string;
  mode: GlobalSearchMode;
  total: number;
  hits: MessageSearchHit[];
  has_more: boolean;
}

export type SearchKind = "messages" | "chats" | "characters" | "world_books";
export const SEARCH_KINDS: readonly SearchKind[] = ["messages", "chats", "characters", "world_books"];

export interface SearchGroup<T> {
  total: number;
  hits: T[];
}

export interface ChatSearchHit {
  id: string;
  name: string;
  character_id: string | null;
  character_name: string | null;
  image_id: string | null;
  updated_at: number;
}

export interface CharacterSearchHit {
  id: string;
  name: string;
  creator: string;
  tags: string[];
  description: string;
  image_id: string | null;
  updated_at: number;
}

export interface WorldBookSearchHit {
  book_id: string;
  book_name: string;
  /** Null when the book name itself matched instead of one of its entries. */
  entry_id: string | null;
  label: string;
  excerpt: string;
}

export interface GlobalSearchResponse {
  query: string;
  limit: number;
  messages?: MessageSearchResponse;
  chats?: SearchGroup<ChatSearchHit>;
  characters?: SearchGroup<CharacterSearchHit>;
  world_books?: SearchGroup<WorldBookSearchHit>;
}

export interface SemanticSearchHit extends MessageSearchHit {
  chunk_id: string;
  /** Normalized cosine similarity, higher is closer in meaning. */
  score: number;
}

export interface SemanticSearchResponse {
  available: boolean;
  reason?: "disabled" | "failed";
  query: string;
  hits: SemanticSearchHit[];
}
