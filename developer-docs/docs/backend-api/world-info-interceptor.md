# World Info Interceptor

!!! warning "Permission required: `generation`"

World info interceptors run *before* world info activation. They receive the candidate entries plus the current chat state, and return a list of entry IDs to disable for this turn and/or per-entry content and output-order overrides.

```ts
spindle.registerWorldInfoInterceptor(async (ctx) => {
  const disabled: string[] = []
  for (const entry of ctx.entries) {
    if (entry.constant && ctx.chatTurn < 5) disabled.push(entry.id)
  }
  return { disabled }
}, 100)
```

Use this when an entry's stored fields can't express the activation rule (turn-based gates, sticky flags, external state lookups, content rewrites driven by retrieval).

## Parameters

| Param | Type | Description |
| --- | --- | --- |
| `handler` | `(ctx: WorldInfoInterceptorCtx) => Promise<WorldInfoInterceptorResult \| void>` | Returns disable + content/output-order overrides, or `void` to pass through |
| `priority` | `number` | Optional. Lower values run first. Default:`100` |

One interceptor per extension; a second registration replaces the first.

## Context Object

```ts
interface WorldInfoInterceptorCtx {
  purpose?: 'prompt' | 'query'
  dryRun?: boolean
  ownsPreset?: true
  matchedTags?: string[]
  ownedPreset?: {
    id: string
    metadata: unknown
    promptVariables: Record<string, string | number>
    promptVariableDefaults: Record<string, string | number>
    userName: string
    charName: string
    personaText: string
    model: string
    frameVariables?: Record<string, string>
  }
  chatId: string
  characterId: string
  userId?: string
  entries: WorldInfoInterceptorEntry[]
  messages: WorldInfoInterceptorMessage[]
  chatTurn: number
  chatMetadata: Record<string, unknown>
  activationSettings: {
    globalScanDepth: number | null
    maxRecursionPasses: number
  }
}

interface WorldInfoInterceptorEntry {
  id: string
  world_book_id: string
  comment: string
  disabled: boolean
  constant: boolean
  extensions: Record<string, unknown>
  key: string[]
  keysecondary: string[]
  position: number
  outlet_name?: string | null
  role: string | null
  depth: number
  priority: number
  probability: number
  use_probability: boolean
  content: string
  automation_id: string | null
  selective: boolean
  // 0=AND all, 1=NOT none, 2=OR any, 3=NOT all for secondary keys.
  selective_logic: number
  match_whole_words: boolean
  case_sensitive: boolean
  use_regex: boolean
  prevent_recursion: boolean
  exclude_recursion: boolean
  delay_until_recursion: boolean
  exclude_greeting: boolean
  scan_depth: number | null
  order_value: number
  placement?: WorldInfoPlacement
  scan?: WorldInfoScanOptions
  outputOrder?: "selection" | "insertion"
  // Which attachment scope contributed the entry's book to this chat.
  // When a book is attached at multiple scopes the narrowest one wins.
  book_source?: "character" | "persona" | "chat" | "global"
}

interface WorldInfoInterceptorMessage {
  id: string
  role: "system" | "user" | "assistant"
  content: string
  is_user: boolean
  is_greeting: boolean
  greeting_index?: number
  swipe_id: number
  index_in_chat: number
}
```

`entries` reflects the current state of the chain: each interceptor sees the previous one's mutations. `disabled: true` on an incoming entry can mean either "stored as disabled" or "an earlier interceptor disabled it"; use `extensions` to mark your own provenance if you need to tell them apart.

`chatMetadata` is the chat-level metadata blob. Persist cross-turn state here via `spindle.chats.update`; the snapshot is read-only.

Level 2 of `owned-preset-evaluation-v1` supplies `ownedPreset` only to the active preset owner. Its metadata contains the owner's namespace. The names, persona text and model come from the same resolved request as the prompt blocks, including persona add-ons and the selected connection. The flattened variables include defaults, saved overrides and the current request's profile or editor values. When the owner prepares a [message frame](macros.md#extension-owned-preset-evaluation), the owner's `messages` excludes hidden drafts and reflects the processed turns. `frameVariables` carries request-local values. Use this snapshot when evaluating `selectionContent`.

Queries and `dryRun` calls use the same write guard as read-only macro resolution. Guarded Spindle writes reject, and nested `spindle.macros.resolve` calls inherit `commit: false`. Keep extension-local side effects behind these flags as well.

`activationSettings` contains the host scan depth and recursion limit for this prompt. A null scan depth uses all available messages. A recursion limit of `0` disables recursion.

## Return Value

```ts
type WorldInfoPlacement = (
  | { type: "outlet_only", slotName?: string }
  | { type: "chat_depth", role: "system" | "user" | "assistant", direction: "from_start" | "from_end", depth: number }
  | { type: "preset_block", marker: string, side: "before" | "after", prepend?: boolean, last?: true, shared?: true }
) & { ownerData?: Record<string, string> }

interface WorldInfoScanOptions {
  excludeGreeting?: boolean
  messageStart?: number
  primaryKeys?: string[]
  secondaryGroups?: string[][]
  excludedGroups?: { keys: string[], all?: boolean }[]
  matchWholeWords?: boolean
  regexLiterals?: boolean
  literalMode?: "risu"
  sourceOrder?: number
  preventRecursion?: true
  excludeRecursion?: true
  priority?: number
  probabilities?: number[]
}

interface WorldInfoInterceptorResult {
  disabled?: string[]
  enabled?: string[]
  forced?: string[]
  mutated?: {
    id: string
    content?: string
    selectionContent?: string
    placement?: WorldInfoPlacement
    scan?: WorldInfoScanOptions
    outputOrder?: "selection" | "insertion"
  }[]
  additionalEntries?: WorldInfoInterceptorEntry[]
  notifyOnMatch?: { id: string, tag: string }[]
  activationOverrides?: {
    disableRecursion?: true
    sourceTokenBudget?: number
  }
}
```

Return `void` or omit all fields for a no-op pass-through. The fields are independent:

| Field | Effect |
| --- | --- |
| `disabled` | Forces `disabled: true`. Wins against any `enabled`/`forced` vote anywhere in the chain. |
| `enabled` | Un-flips a stored `disabled: true`. No effect on entries already enabled or on entries any handler voted to disable. |
| `forced` | Sets `constant: true` for this turn (activates regardless of key match). No effect if any handler voted to disable. Independent of `enabled`. To force a stored-disabled entry, vote both `enabled` and `forced`. |
| `mutated.content` | Replaces the content inserted for this prompt. The stored entry is unchanged. |
| `mutated.selectionContent` | Replaces content only for selection, duplicate checks, and token limits. |
| `mutated.scan` | Overrides the search for this assembly when `spindle.contracts.worldInfoScanOptions === 1`. See [Scan options](#scan-options). |
| `mutated.outputOrder` | `"insertion"` requests insertion order after selection. `"selection"` clears an earlier request. Omission leaves the current request unchanged. |
| `mutated.placement` | On hosts with `spindle.host.capabilities['owned-preset-evaluation-v1'] >= 1`, `{ type: "outlet_only" }` suppresses direct insertion during prompt assembly. The entry still participates in activation and budgeting, can contribute to `outlet_name`, and remains visible to explicit World Info queries. |
| `additionalEntries` | Adds candidates for this prompt only. They go through normal activation and are never saved. The host scopes their IDs to this extension and chat. A malformed or duplicate entry fails the prompt build, because silently dropping it would change the prompt with no sign of why. Needs `spindle.host.capabilities['world-info-additional-entries-v1']`. |
| `activationOverrides.disableRecursion` | Disables recursive activation for this prompt. |
| `activationOverrides.sourceTokenBudget` | The preset owner can set a nonnegative token limit for entries with `scan.sourceOrder`. Zero excludes all these rows. The host's global cap still applies. |

A mutation has no effect if an interceptor disabled the entry.

## Owner placements

Use `scan.preventRecursion` with `sourceOrder` to keep an entry from triggering a new pass or sharing its text with later entries. This only affects the intercepted copy. A source entry cannot raise the host's recursion limit.

When a preset owner supplies `sourceOrder`, `scan.excludeRecursion: true` restricts this entry's search to chat messages. It may still share its own text after activation. The owner can also supply `scan.priority` as a signed safe integer for request-local priority checks and budget selection. Zero is a valid override. Neither setting changes the saved book.

An owner may set `scan.probabilities` alongside `sourceOrder` to replace the entry's single threshold with a nonempty list of percentages from 0 to 100. All checks must pass. For a list with a nontrivial threshold the host draws each roll in order even after a failure, then retries the full list if another entry requests a new pass. The saved entry stays unchanged.

A source-ordered entry with probability enabled rolls on each eligible pass until admitted, including constants. A positive threshold accepts an equal roll. A forced activation bypasses the roll. A row with `exclude_recursion` can retry a failed probability check on its original chat match without consuming recursive text. The host recomputes random decisions between preview and generation. An empty source match can request a new source pass without retrying native rows.

Setting `scan.sourceOrder` opts the row into priority-based token selection, including constant and forced rows. Discovery order breaks ties in the keyword pass. The host estimates at least one token per ordered entry, using `selectionContent` if provided. The entry count limit still reserves a slot for each constant. Source-ordered constants compete with the surviving matches in their original budget order. Native constants retain their usual exemption. Each source-ordered row keeps its identity during content deduplication. The owner can still edit an empty target after selection. Activation groups and token limits still apply.

At level 2, the active preset owner can add a `slotName` to `outlet_only`. For example, return `{ id, content: body, placement: { type: "outlet_only", slotName: "intro" } }`. The owner receives `slotName` on the selected entry during assembly and preview. Recursive search uses the body. The name stays separate from `outlet_name` and never contributes to the token budget.

For operations that depend on the final selection, the owner can attach `ownerData` to any placement. A depth or block placement still inserts the entry in the designated position. This string-to-string map travels with the selected entry in the owner snapshot. It stays out of recursive search and token estimates. Entries with `slotName` or `ownerData` retain distinct identities even if their text matches. The host still applies keyword checks, group selection and the activation budget. Both fields are scoped to the active preset owner.

A named outlet can set a temporary variable used elsewhere in the block. The host keeps its nonempty source even when `selectionContent` is empty. Two distinct named entries with identical text both survive content deduplication. Entry IDs, groups, activation rules and token budgets still apply. The host uses `selectionContent` for token estimates.

When the preset opts into `includeNewChatPromptInHistory`, an owned `chat_depth` placement keeps its history index even if the evaluated text is empty. This lets the owner's prompt interceptor slice the history before omitting blank entries. The host filters any remaining empty messages after interception.

An owner can also place an entry before or after a preset block marker with `preset_block`. The host supplies `ctx.env.extra.worldInfoEntryId` when it requests the rendered entry for the block. Use `prepend` to place the entry at the front of its side, `last` to place it after ordinary entries on that side and `shared` to reuse its rendered message across repeated markers. When a world info marker appears more than once, each occurrence receives its owner placements. The native entries and marker pins appear only once. Other extensions can use unnamed outlets or chat-depth placements.

## Owner notification after activation

For an owned preset, return `notifyOnMatch` with candidate IDs and opaque string tags. The host resolves prompt-local IDs and calls the same interceptor once more if any requested entries activated. This happens after keyword, recursion and probability checks, before group and budget filtering affects the list. Use this for effects such as remembering the first successful match, including an entry that later exceeds the token budget.

In the second call, `ctx.matchedTags` contains the tags for successful matches. The chat and user IDs identify the original request. The entries, messages and metadata are empty. Handle this call before scanning entries. Its return value is ignored. An exception fails the assembly. Queries, dry runs and other extensions receive no match notification.

## Scan options

Use `excludeGreeting` to remove the greeting before applying a scan window. With `messageStart`, the window starts at the specified JavaScript slice offset. Set `primaryKeys` to replace the primary alternatives for this pass only. An empty list rules out keyword matches. Each group in `secondaryGroups` needs at least one matching key. An empty array clears the saved secondary requirement for this request. Set `regexLiterals` to preserve flags in regular expression keys. When the preset owner also supplies `sourceOrder`, this enables regex matching for the current scan even if the stored entry lacks that flag. The `"risu"` literal mode handles inline comments and space-delimited word boundaries.

Use `matchWholeWords` to override the entry's literal word boundaries for this request. A match in any `excludedGroups` query prevents keyword activation. These queries share the positive keys' scan window, word boundaries, and regex rules. With `all: true`, every literal key must occur in every scanned message or recursive entry. Regex queries always use alternatives. One malformed literal regex invalidates its group. Constants skip keyword queries.

A preset owner can supply a nonnegative integer `sourceOrder` on each participating row. The owner snapshot returns the original `sourceOrder` for each selected row alongside `activationOrder`. Source indices remain stable when earlier entries are inactive or over budget. When recursion is enabled, a later source row sees each earlier match immediately, with or without exclusion queries. An earlier row triggered by a later one waits until the next pass. A zero recursion limit disables both kinds of propagation. Native rows continue to receive matches in batches. The host uses the same order for insertion and chat-depth ties on participating entries. Later exclusions cannot revoke earlier matches. The host keeps its recursion limit, grouping and budget rules.

## Output Order

`outputOrder: "insertion"` sorts selected entries by `order_value` ascending after token-budget selection. Equal values appear in reverse selection order by default. Among rows with `sourceOrder`, equal values instead use ascending priority, then reverse discovery order. This changes prompt order only.

Each extension reorders only the entries it requested; other entries keep their positions in the selected list. The last request for an entry wins. Chat-depth rows are sorted separately before placement.

Requires `spindle.contracts.worldInfoOutputOrdering === 1`. Types are included in `lumiverse-spindle-types` 0.6.33.

## Composition Order

Multiple interceptors run in priority order (lower first), with registration order as the tie-breaker. Each interceptor receives the previous one's mutations applied to the entry list. There is no cap on chain depth.

Vote-off precedence is the chain's invariant: once any handler votes `disabled` for an entry, no later handler's `enabled` or `forced` can revive it. This makes per-handler reasoning order-independent on the disable axis.

Content and selection overrides use the last value returned for each entry.

After one interceptor disables recursion, later interceptors receive `maxRecursionPasses: 0`.

## Permission Scope

`registerWorldInfoInterceptor` requires the `generation` permission — the same gate that covers `registerInterceptor` and `registerContextHandler`. No additional permission is needed for content overrides.

## Timeout

Each interceptor has 10 seconds to respond. A timeout or error in the active preset owner's interceptor fails the prompt or preview. For other interceptors, the host logs the failure and continues with the previous entries. Invalid additional candidates and invalid scan options fail the request.

!!! warning "Users notice the wait"
    The interceptor fires before activation, which fires before prompt assembly, which fires before the LLM call. Slow handlers add visible latency before the first streamed token.

## World Info Interceptor vs Context Handler vs Interceptor

| Hook | When it fires | What it changes |
| --- | --- | --- |
| **World Info Interceptor** | Before world info activation | Per-entry disable + content/output-order overrides |
| [Context Handler](context-handlers.md) | Before prompt assembly | The generation context |
| [Interceptor](interceptors.md) | After assembly, before LLM call | The outgoing message array |
