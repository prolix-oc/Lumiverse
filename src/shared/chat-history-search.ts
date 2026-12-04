// Wire types for the chat pickers and the bounded history reader.
export type ChatHistoryScope = { characterId: string } | { memberIds: string[] } | { all: true };
export interface ChatHistoryHit {
  chatId: string;
  chatName: string;
  createdAt: number;
  characterName: string;
  messageId?: string;
  speaker?: string;
  excerpt?: string;
}
export interface ChatHistoryPage {
  hits: ChatHistoryHit[];
  next: string | null;
}
export interface HistoryTurn {
  id: string;
  speaker: string;
  isUser: boolean;
  text: string;
}
export interface ChatHistoryWindow {
  name: string;
  characterName: string | null;
  turns: HistoryTurn[];
  older: string | null;
  newer: string | null;
}
