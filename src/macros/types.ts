import type { WorldBookEntry } from "../types/world-book";
import type { BookSource } from "../services/world-info-sources.service";

// ============================================================================
// TOKEN TYPES
// ============================================================================

export enum TokenType {
  TEXT,
  MACRO_OPEN,
  MACRO_CLOSE,
  IDENTIFIER,
  SEPARATOR,
  FLAG_IMMEDIATE,
  FLAG_DELAYED,
  FLAG_REEVALUATE,
  FLAG_FILTER,
  FLAG_CLOSE,
  FLAG_PRESERVE,
  DOT,
  DOLLAR,
  AT,
  OPERATOR,
  ESCAPED_BRACE,
  EOF,
}

export interface Token {
  type: TokenType;
  value: string;
  offset: number;
}

// ============================================================================
// AST NODES
// ============================================================================

export type AstNode = TextNode | MacroNode | ScopedMacroNode;

export interface TextNode {
  type: "text";
  value: string;
}

export interface MacroNode {
  type: "macro";
  name: string;
  args: AstNode[][];
  flags: MacroFlags;
  raw: string;
  offset: number;
  /** The source ended before this macro's closing braces. */
  unterminated?: boolean;
}

export interface ScopedMacroNode {
  type: "scoped_macro";
  name: string;
  args: AstNode[][];
  flags: MacroFlags;
  body: AstNode[];
  /** Exact source text between the opening and closing tags when available. */
  bodySource?: string;
  raw: string;
  offset: number;
}

export interface MacroFlags {
  immediate: boolean;
  delayed: boolean;
  reevaluate: boolean;
  filter: boolean;
  close: boolean;
  preserveWhitespace: boolean;
}

// ============================================================================
// REGISTRY TYPES
// ============================================================================

export interface MacroDefinition {
  name: string;
  category: string;
  description: string;
  returns?: string;
  returnType?: "string" | "integer" | "number" | "boolean";
  args?: MacroArgDef[];
  isList?: boolean | { min?: number; max?: number };
  strictArgs?: boolean;
  delayArgResolution?: boolean;
  aliases?: string[];
  /** When true, extension macros cannot overwrite this definition */
  builtIn?: boolean;
  /** When true, the handler's return value is guaranteed to never contain
   *  unresolved macro markers ({{...}}). Skips the post-handler recursive
   *  expansion check for a small performance win on hot-path macros. */
  terminal?: boolean;
  /** Output depends on state outside MacroEnv (Date.now, Math.random,
   *  per-call dynamicMacros). Caching the result would serve stale output. */
  volatile?: boolean;
  handler: MacroHandler;
}

export interface MacroArgDef {
  name: string;
  type?: string;
  optional?: boolean;
  defaultValue?: string;
  description?: string;
}

export type MacroHandler = (ctx: MacroExecContext) => string | Promise<string>;

export interface MacroExecContext {
  name: string;
  args: string[];
  rawArgs: AstNode[][];
  flags: MacroFlags;
  /** False when the caller explicitly requested a dry / non-committing resolve. */
  commit: boolean;
  isScoped: boolean;
  body: string;
  /** Exact, unevaluated scoped body text when the parser retained its span. */
  bodySource: string;
  bodyRaw: AstNode[];
  offset: number;
  globalOffset: number;
  env: MacroEnv;
  resolve: (text: string) => string | Promise<string>;
  resolveNodes: (nodes: AstNode[]) => string | Promise<string>;
  resolvePromptSource?: (
    input: string,
    sourceHint: string,
  ) => Promise<string | undefined>;
  warn: (message: string) => void;
}

// ============================================================================
// ENVIRONMENT
// ============================================================================

export interface MacroEnv {
  /** False when macro evaluation should avoid durable side effects. */
  commit: boolean;
  names: {
    user: string;
    char: string;
    group: string;
    groupNotMuted: string;
    notChar: string;
    /** Name of the focused/target character in a group chat. Empty in non-group chats. */
    charGroupFocused: string;
    /** Comma-separated group members excluding the focused character. Empty in non-group chats. */
    groupOthers: string;
    /** Number of group members as a string (e.g. "4"). "0" in non-group chats. */
    groupMemberCount: string;
    /** "yes" or "no" */
    isGroupChat: string;
    /** "yes" or "no" — whether the active persona is a narrator (not a self-insert) */
    isNarrator: string;
    /** Name of the last non-user character who spoke. Empty if none or non-group chat. */
    groupLastSpeaker: string;
    /**
     * Card composition mode for the current chat:
     * - "solo" for non-group chats
     * - "swap" when only the focused character's card is loaded
     * - "merge" / "merge_ignore_muted" when group cards are combined into one
     */
    groupCardMode: string;
  };
  character: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    persona: string;
    personaSubjectivePronoun: string;
    personaObjectivePronoun: string;
    personaPossessivePronoun: string;
    personaReflexivePronoun: string;
    personaPossessivePronounStandalone: string;
    mesExamples: string;
    mesExamplesRaw: string;
    systemPrompt: string;
    postHistoryInstructions: string;
    depthPrompt: string;
    creatorNotes: string;
    version: string;
    creator: string;
    firstMessage: string;
    /** Card-defined alternatives, excluding the default first message. */
    alternateGreetings?: string[];
  };
  chat: {
    id: string;
    messageCount: number;
    lastMessage: string;
    lastMessageName: string;
    lastUserMessage: string;
    lastCharMessage: string;
    lastMessageId: number;
    firstIncludedMessageId: number;
    lastSwipeId: number;
    currentSwipeId: number;
    rejectedSwipe: string;
    /** Selected index in [default greeting, ...alternate greetings]. */
    greetingIndex?: number;
  };
  system: {
    model: string;
    maxPrompt: number;
    maxContext: number;
    maxResponse: number;
    lastGenerationType: string;
    isMobile: boolean;
  };
  variables: {
    /** Transient variables scoped to the current macro environment / render only. */
    local: Map<string, string>;
    global: Map<string, string>;
    /** Chat-scoped persisted variables — saved to chat.metadata.chat_variables after generation. */
    chat: Map<string, string>;
  };
  /** Set to true when any chat variable macro mutates state. Used to trigger persistence. */
  _chatVarsDirty?: boolean;
  /**
   * The preset prompt block currently being rendered. This is set only for
   * that block's existing macro evaluation and restored immediately after, so
   * placement macros remain read-only reflections of the block configuration.
   */
  promptBlock?: PromptBlockMacroContext;
  /** Internal: fingerprint accumulator stashed by evaluate(). Surfaced back
   *  via EvaluateResult.touchedVars / cacheable. */
  _fingerprint?: { touched: Set<string>; cacheable: boolean };
  dynamicMacros: Record<string, string | MacroHandler | MacroDefinition>;
  /** Pre-normalized lowercase key → value map for O(1) dynamic macro lookup.
   *  Built automatically by buildEnv(); kept in sync if dynamicMacros changes. */
  _dynamicMacrosLower?: Map<string, string | MacroHandler | MacroDefinition>;
  /** Optional abort signal. When present, the evaluator checks `aborted` between
   *  top-level iteration passes so a user's /generate/stop can tear down a long
   *  macro expansion (e.g. nested {{evalm}} / recursive custom macros) rather
   *  than holding the event loop until the 5-pass loop converges. */
  signal?: AbortSignal;
  /** Snapshot sent only to the extension evaluating the owned preset. */
  ownedPresetWorldInfoEntries?: readonly OwnedPresetWorldInfoEntry[];
  ownedPresetFrame?: {
    contents: ReadonlyMap<string, string>;
    variables: Readonly<Record<string, string>>;
  };
  extra: Record<string, any>;
}

type OwnedPresetWorldInfoEntry = Pick<WorldBookEntry,
  "id" | "uid" | "world_book_id" | "comment" | "content" | "position" | "depth" |
  "role" | "priority" | "order_value" | "outlet_name" | "constant" | "extensions"
> & { book_source: BookSource | null; sourceOrder?: number; activationOrder?: number; slotName?: string; ownerData?: Readonly<Record<string, string>> };

/** Read-only placement configuration for the preset block currently rendering. */
export interface PromptBlockMacroContext {
  /** Stable block identity used to resolve block-scoped prompt variables. */
  id?: string;
  name?: string;
  marker?: string | null;
  role: string;
  position: string;
  depth: number;
}

// ============================================================================
// DIAGNOSTICS
// ============================================================================

export interface MacroDiagnostic {
  level: "warn" | "error";
  message: string;
  macroName?: string;
  offset?: number;
}

// ============================================================================
// EVALUATE RESULT
// ============================================================================

export interface OwnedPresetHistory {
  variables?: Record<string, string>;
  examples: { role: "system" | "user" | "assistant"; content: string; name?: string }[];
  turns: { role: "system" | "user" | "assistant"; content: string; nameAdded?: boolean }[];
}

export interface EvaluateResult {
  history?: OwnedPresetHistory;
  text: string;
  diagnostics: MacroDiagnostic[];
  /** `<scope>:<key>` variable reads, plus reserved `context:presetHistory:<chatId>`
   *  read-only context dependencies. Consumers must validate both before reuse. */
  touchedVars: ReadonlySet<string>;
  /** False when any volatile macro fired or an interceptor handled the
   *  template. Consumers must not cache the result when false. */
  cacheable: boolean;
}
