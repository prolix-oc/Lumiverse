import { FISH_EXPRESSIVE_MODELS, FISH_S3_MODELS } from '../../../src/shared/fish-audio-models'

import type { SpeechDetectionRules } from '@/types/store'

export type SegmentType = 'asterisked' | 'quoted' | 'undecorated'
/**
 * What to do with a parsed segment:
 *   - 'speech'    → read by the speaker's character voice
 *   - 'narration' → read by the narrator voice (falls back to speech)
 *   - 'thought'   → read by the speaker's character voice. Distinct from
 *                   'speech' because thoughts belong to a character but are
 *                   typically asterisked rather than quoted, and a future
 *                   thought-specific voice setting can branch on this tag
 *                   without re-classifying everything else.
 *   - 'skip'      → don't read
 */
export type SegmentAction = 'speech' | 'narration' | 'thought' | 'skip'

/**
 * HTML wrappers whose inner text is prose that SHOULD be spoken. Their
 * markers and attributes are stripped. Other paired tags are treated as
 * metadata and dropped with their contents; standalone non-HTML markers
 * can be inline audio cues.
 */
const PROSE_TAGS = new Set<string>([
  // Block containers that typically hold prose
  'p', 'div', 'span', 'section', 'article', 'header', 'footer', 'main',
  'aside', 'nav', 'address', 'blockquote', 'q', 'cite',
  'figure', 'figcaption', 'hgroup',
  // Lists
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'menu',
  // Line-level separators (no inner content anyway)
  'br', 'hr', 'wbr',
  // Headings
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  // Inline formatting — content kept, markers stripped
  'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins',
  'mark', 'small', 'big', 'sub', 'sup', 'abbr', 'acronym',
  'dfn', 'kbd', 'samp', 'var', 'time', 'font', 'tt',
  'bdi', 'bdo', 'data', 'ruby', 'rb', 'rp', 'rt', 'rtc',
  // Links — label is spoken, href is dropped with the opening tag
  'a',
  // Tables — cells often hold prose
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'col', 'colgroup',
  // Misc prose carriers
  'label', 'legend', 'fieldset',
])

/** HTML elements with no inner content. Removing them must not truncate prose. */
const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
])

/** HTML that isn't spoken prose and must never be mistaken for an audio cue. */
const NON_PROSE_HTML_TAGS = new Set([
  'html', 'head', 'body', 'title', 'script', 'style', 'noscript', 'template',
  'slot', 'canvas', 'svg', 'math', 'details', 'summary', 'dialog',
  'form', 'button', 'select', 'option', 'optgroup', 'textarea', 'datalist',
  'output', 'progress', 'meter', 'audio', 'video', 'picture', 'map',
  'object', 'iframe', 'frameset', 'frame', 'noframes', 'applet', 'basefont',
  'center',
])

/** Known metadata also needs filtering when a response leaves a block unclosed. */
const METADATA_TAG_RE = /^(?:think|thinking|reasoning|analysis|redacted_thinking|tracker|stats|status|state|(?:loom|tool|function)(?:[_-][\w-]+)?)$/i
/** Cue names are open-ended; HTML attributes and dialogue delimiters aren't cues. */
const AUDIO_CUE_RE = /^<[a-z][\w-]*(?:\s+[^<>=\/"*]+)?\s*\/?>$/i

/** Quoted attribute values can themselves contain `>` characters. */
const TAG_ATTRIBUTES = String.raw`(?:\s+(?:"[^"]*"|'[^']*'|[^'"<>])*)?`
/**
 * A tag name with optional `:modifier` suffixes, as in `<copper:whisper>`.
 * The base name before the first colon decides how the tag is treated.
 */
const TAG_MODIFIERS = String.raw`(?::[\w-]+)*`
const TAG_BASE_NAME = String.raw`[a-z][\w-]*`
const TAG_NAME = String.raw`${TAG_BASE_NAME}${TAG_MODIFIERS}`
const SELF_CLOSING_TAG_END = String.raw`${TAG_ATTRIBUTES}\s*\/\s*>`
const OPENING_TAG_END = String.raw`(?!${SELF_CLOSING_TAG_END})${TAG_ATTRIBUTES}>`
/**
 * Match inner pairs first when metadata nests another block with the same base name.
 * A modified opener may close with its full name or its base name
 * (`<copper:whisper>…</copper>`).
 */
const PAIRED_TAG_RE = new RegExp(String.raw`<((${TAG_BASE_NAME})${TAG_MODIFIERS})${OPENING_TAG_END}(?:(?!<\2${TAG_MODIFIERS}${OPENING_TAG_END})[\s\S])*?<\/(?:\1|\2)\s*>`, 'gi')
/** Self-closing: requires a `/` before the closing `>`. */
const SELF_CLOSING_RE = new RegExp(String.raw`<(${TAG_NAME})${SELF_CLOSING_TAG_END}`, 'gi')
/** Any opening tag (used to find the first unclosed non-prose tag). */
const OPENING_TAG_RE = new RegExp(String.raw`<(${TAG_NAME})${OPENING_TAG_END}`, 'gi')
/** Closing marker `</TAG>`. */
const CLOSING_TAG_RE = new RegExp(String.raw`<\/(${TAG_NAME})\s*>`, 'gi')
/** HTML or cue marker; whether it survives depends on its syntax and context. */
const ANY_TAG_MARKER_RE = new RegExp(String.raw`<\/?(${TAG_NAME})${TAG_ATTRIBUTES}\s*\/?>`, 'gi')
/** `[[TAG]]` or `[[/TAG]]`, the bracket form some presets use for dialogue tags. */
const BRACKET_TAG_MARKER_RE = new RegExp(String.raw`\[\[\s*(?:\/\s*)?(${TAG_NAME})\s*\]\]`, 'gi')

const FENCED_CODE_RE = /```[\s\S]*?```/g
const INLINE_CODE_RE = /`[^`\n]*`/g
const HTML_COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g
const DOCTYPE_RE = /<!doctype\b[^>]*>/gi
const MD_IMAGE_RE = /!\[[^\]]*]\([^)]*\)/g
const MD_LINK_RE = /\[([^\]]+)]\([^)]+\)/g

const HTML_ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&#39;': "'",
  '&ldquo;': '"',
  '&rdquo;': '"',
  '&lsquo;': "'",
  '&rsquo;': "'",
}
const HTML_ENTITY_RE = /&(?:nbsp|amp|lt|gt|quot|apos|#39|ldquo|rdquo|lsquo|rsquo);/g

const MAX_SWEEP_ITERATIONS = 10

const FISH_LANGUAGE_TAGS = 'french|spanish|german|japanese|chinese|korean|italian'
const FISH_DELIVERY_TAGS = `whisper|emphasis|soft|fast|slow|stress|forceful|${FISH_LANGUAGE_TAGS}`
const FISH_LANGUAGE_MARKER_RE = new RegExp(`<\\/?(?:${FISH_LANGUAGE_TAGS})\\s*>`, 'gi')
const FISH_TAG_MARKER_RE = new RegExp(`<\\/?(${FISH_DELIVERY_TAGS})\\s*>`, 'gi')
const FISH_CONTROL_RE = new RegExp(`<\\/?(?:${FISH_DELIVERY_TAGS})\\s*>|<\\|(?:speaker:\\d+|phoneme_start|phoneme_end)\\|>|\\[[^\\]\\r\\n]+\\]`, 'gi')
const FISH_SPECIAL_MARKER_RE = /<\|(?:speaker:\d+|phoneme_start|phoneme_end)\|>/g

export interface TtsTextOptions {
  preserveAudioCues?: boolean
  /**
   * User-configured tag names whose blocks are never read aloud, contents
   * included. Each name matches `[[name]]…[[/name]]`, `[name]…[/name]` and
   * `<name>…</name>`, plus `name:modifier` variants. Compared case-insensitively.
   */
  ignoredTags?: readonly string[]
  /**
   * Extra user-configured tag names whose contents are read aloud, on top of
   * the built-in prose tags. Each name matches `<name>` and `[[name]]` markers,
   * plus `name:modifier` variants. Compared case-insensitively.
   */
  proseTags?: readonly string[]
  /** The selected Fish model determines which text controls survive. */
  fishModel?: string
  /** Strip Fish directions when a mixed-provider segment uses another voice. */
  stripFishDirections?: boolean
}

function usesFishDirections(model?: string): boolean {
  return !!model && FISH_EXPRESSIVE_MODELS.includes(model)
}

/** S3 Pro and Drama act on paired delivery tags such as `<whisper>`. */
export function usesFishDeliveryTags(model?: string): boolean {
  return model === 'drama-3-preview' || FISH_S3_MODELS.includes(model || '')
}

/** Hide only marker syntax; their contents still pass through metadata cleanup. */
function protectMarkers(text: string, pattern: RegExp) {
  let prefix = '\uE000TTS'
  while (text.includes(prefix)) prefix += '_'
  const markers = new Map<string, string>()
  const protectedText = text.replace(pattern, (marker) => {
    const placeholder = `${prefix}${markers.size}\uE001`
    markers.set(placeholder, marker)
    return placeholder
  })
  return {
    text: protectedText,
    markers,
    split: new RegExp(`(${prefix}\\d+\uE001)`, 'g'),
    restore: (value: string) => {
      for (const [placeholder, marker] of markers) value = value.replaceAll(placeholder, marker)
      return value
    },
  }
}

/** Tag names users can add: the same shape the tag sweeps recognize. */
const TTS_TAG_INPUT_RE = new RegExp(String.raw`^(${TAG_NAME})$|^<\s*(?:\/\s*(${TAG_NAME})\s*|(${TAG_NAME})\s*\/?\s*)>$|^\[\[\s*(?:\/\s*)?(${TAG_NAME})\s*\]\]$`, 'i')

/**
 * Accepted ignored-tag input: a bare name, a `[[name]]` / `[name]` wrapper
 * (open or close), or an `<name>` / `</name>` / `<name/>` tag. The whole
 * entry must be valid; malformed modifiers or trailing text are rejected.
 */
const TTS_IGNORED_TAG_INPUT_RE = new RegExp(
  String.raw`^(?:(${TAG_NAME})|\[\[\s*\/?\s*(${TAG_NAME})\s*\]\]|\[\s*\/?\s*(${TAG_NAME})\s*\]|<\/\s*(${TAG_NAME})\s*>|<(${TAG_NAME})\s*\/?\s*>)$`,
  'i',
)

/**
 * Normalize input such as `State`, `[[state]]`, `[/ooc]`, `</ooc>` or
 * `state:world` to a bare lowercase base tag name. Modifiers are dropped
 * because the base name already covers every `name:modifier` variant.
 * Returns null when the input can't be a tag name.
 */
export function normalizeTtsIgnoredTagName(input: string): string | null {
  const match = TTS_IGNORED_TAG_INPUT_RE.exec(input.trim())
  return match ? baseTagName(match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]) : null
}

/** Normalized, de-duplicated ignored tags; invalid names are dropped. */
export function normalizeTtsIgnoredTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const out = new Set<string>()
  for (const tag of tags) {
    const name = typeof tag === 'string' ? normalizeTtsIgnoredTagName(tag) : null
    if (name) out.add(name)
  }
  return [...out]
}

/**
 * Delimiter styles for ignored tags. Double brackets go first so a
 * `[name]` match can't eat the inside of `[[name]]` and leave `[` `]` behind.
 * Bracket tags take no attributes, so prose like `[state of mind]` is not
 * mistaken for an unclosed `[state]` block.
 */
const IGNORED_TAG_STYLES = [
  { open: String.raw`\[\[`, close: String.raw`\]\]`, attrs: '' },
  { open: String.raw`\[`, close: String.raw`\]`, attrs: '' },
  { open: '<', close: '>', attrs: TAG_ATTRIBUTES },
] as const

interface IgnoredTagPatterns {
  paired: RegExp
  opening: RegExp
  closing: RegExp
}

let ignoredPatternCache: { key: string, patterns: IgnoredTagPatterns[] } | null = null

/** Build (and memoize for the last list seen) the sweeps for one tag list. */
function ignoredTagPatterns(names: readonly string[]): IgnoredTagPatterns[] {
  const key = names.join('|')
  if (ignoredPatternCache?.key === key) return ignoredPatternCache.patterns
  // Names are validated as `[a-z][\w-]*`, so they need no escaping. The
  // lookahead keeps `state` from matching `statement`.
  const name = String.raw`(${key})${TAG_MODIFIERS}(?![\w-])`
  const patterns = IGNORED_TAG_STYLES.map(({ open, close, attrs }) => {
    const opener = String.raw`${open}\s*${name}${attrs}\s*${close}`
    const sameNameOpener = String.raw`${open}\s*\1${TAG_MODIFIERS}(?![\w-])${attrs}\s*${close}`
    const closer = (base: string) => String.raw`${open}\s*\/\s*${base}${TAG_MODIFIERS}(?![\w-])\s*${close}`
    return {
      // Innermost same-name pair first, like PAIRED_TAG_RE.
      paired: new RegExp(String.raw`${opener}(?:(?!${sameNameOpener})[\s\S])*?${closer(String.raw`\1`)}`, 'gi'),
      opening: new RegExp(opener, 'i'),
      closing: new RegExp(closer(`(?:${key})`), 'gi'),
    }
  })
  ignoredPatternCache = { key, patterns }
  return patterns
}

/**
 * Drop every block of an ignored tag, contents included, in all delimiter
 * styles. An opener left without a closer (a response cut off mid-block)
 * drops the rest of the message, matching unfinished metadata handling.
 * Stray closers are dropped on their own.
 */
function stripIgnoredTagBlocks(text: string, names: readonly string[]): string {
  let out = text
  for (const { paired, opening, closing } of ignoredTagPatterns(names)) {
    let prev: string
    let i = 0
    do {
      prev = out
      out = out.replace(paired, ' ')
      i++
    } while (out !== prev && i < MAX_SWEEP_ITERATIONS)
    const unclosed = opening.exec(out)
    if (unclosed) out = out.slice(0, unclosed.index)
    out = out.replace(closing, ' ')
  }
  return out
}

/** True when the built-in list already reads this tag's contents aloud. */
export function isBuiltInTtsProseTag(name: string): boolean {
  return PROSE_TAGS.has(baseTagName(name))
}

/** `copper:whisper` → `copper`. */
function baseTagName(tag: string): string {
  return tag.split(':', 1)[0].toLowerCase()
}

/**
 * Normalize user input such as `Speech`, `<speech>`, `[[/speech]]` or
 * `<copper:whisper>` to a bare lowercase base tag name. Modifiers are dropped
 * because the base name already covers every `name:modifier` variant.
 * Returns null when the input can't be a tag name.
 */
export function normalizeTtsTagName(input: string): string | null {
  const match = TTS_TAG_INPUT_RE.exec(input.trim())
  return match ? baseTagName(match[1] ?? match[2] ?? match[3] ?? match[4]) : null
}

/** Normalized, de-duplicated custom tags; invalid and built-in names are dropped. */
export function normalizeTtsProseTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const out = new Set<string>()
  for (const tag of tags) {
    const name = typeof tag === 'string' ? normalizeTtsTagName(tag) : null
    if (name && !isBuiltInTtsProseTag(name)) out.add(name)
  }
  return [...out]
}

const NO_EXTRA_TAGS: ReadonlySet<string> = new Set()

function isProse(tag: string, extra: ReadonlySet<string> = NO_EXTRA_TAGS): boolean {
  const name = baseTagName(tag)
  return PROSE_TAGS.has(name) || extra.has(name)
}

function isAudioCue(marker: string, tag: string, extra: ReadonlySet<string> = NO_EXTRA_TAGS): boolean {
  const name = tag.toLowerCase()
  return !isProse(name, extra)
    && !VOID_HTML_TAGS.has(name)
    && !NON_PROSE_HTML_TAGS.has(name)
    && !METADATA_TAG_RE.test(name)
    && AUDIO_CUE_RE.test(marker)
}

/** Strip retained inline cues when a segment uses a plain-text TTS provider. */
export function stripTtsAudioCues(text: string): string {
  return text.replace(FISH_TAG_MARKER_RE, ' ')
    .replace(FISH_SPECIAL_MARKER_RE, ' ')
    .replace(ANY_TAG_MARKER_RE, (match, tag) => isAudioCue(match, tag) ? ' ' : match)
    .replace(/\s+/g, ' ').trim()
}

/**
 * Iteratively drop paired non-prose tags along with their contents. Iteration
 * handles the rare case where sibling tag removal exposes a newly-completable
 * outer pair. Bounded by MAX_SWEEP_ITERATIONS as a safety valve.
 */
function stripNonProsePairedTags(text: string, extra: ReadonlySet<string>): string {
  let out = text
  let prev: string
  let i = 0
  do {
    prev = out
    out = out.replace(PAIRED_TAG_RE, (match, tag) => (isProse(tag as string, extra) ? match : ' '))
    i++
  } while (out !== prev && i < MAX_SWEEP_ITERATIONS)
  return out
}

/** Drop self-closing non-prose tags (`<tracker/>`, `<loom_state />`, etc.). */
function stripNonProseSelfClosingTags(text: string, extra: ReadonlySet<string>): string {
  return text.replace(SELF_CLOSING_RE, (match, tag) => (isProse(tag, extra) || isAudioCue(match, tag, extra) ? match : ' '))
}

/**
 * Drop unfinished metadata from its opening tag to end-of-input. Standalone
 * cue markers are exempt; walk past them to find any actual metadata block.
 */
function stripTrailingUnclosedNonProseTag(text: string, extra: ReadonlySet<string>): string {
  // A paired block remaining after the bounded sweep is still metadata, even
  // if its unknown name could otherwise look like a standalone cue.
  const closingTags = new Set(Array.from(text.matchAll(CLOSING_TAG_RE), (match) => match[1].toLowerCase()))
  OPENING_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = OPENING_TAG_RE.exec(text)) !== null) {
    if (!isProse(match[1], extra) && (!isAudioCue(match[0], match[1], extra) || closingTags.has(match[1].toLowerCase()))) {
      return text.slice(0, match.index)
    }
  }
  return text
}

/** Drop stray non-prose closing markers (e.g. `</tracker>` with no opener). */
function stripStrayNonProseClosings(text: string, extra: ReadonlySet<string>): string {
  return text.replace(CLOSING_TAG_RE, (match, tag) => (isProse(tag as string, extra) ? match : ' '))
}

/**
 * Remove anything that reads poorly (or nonsensically) when spoken.
 *
 * Unwrap prose HTML, then drop metadata blocks and non-prose HTML. Standalone
 * non-HTML markers without attributes are audio cues, regardless of their
 * names. They never truncate the message and are retained only when requested
 * by a provider that understands them. Unfinished metadata still drops the
 * remainder of the message.
 */
export function sanitizeForTts(text: string, options: TtsTextOptions = {}): string {
  let out = text
  const extra: ReadonlySet<string> = options.proseTags?.length
    ? new Set(options.proseTags.map((tag) => tag.toLowerCase()))
    : NO_EXTRA_TAGS

  // 1. Strip code first so `<` inside code can't be misread as tag syntax.
  out = out.replace(FENCED_CODE_RE, ' ')
  out = out.replace(INLINE_CODE_RE, ' ')
  out = out.replace(HTML_COMMENT_RE, ' ')
  out = out.replace(DOCTYPE_RE, ' ')

  // User-ignored blocks go before any other tag handling, so an ignored name
  // wins even over a prose tag and bracket blocks never reach the segmenter.
  const ignoredTags = normalizeTtsIgnoredTags(options.ignoredTags)
  if (ignoredTags.length) out = stripIgnoredTagBlocks(out, ignoredTags)

  // Unwrap HTML before block sweeps so nested font/span wrappers don't hide
  // metadata inside prose containers. Void elements have no contents to drop.
  out = out.replace(ANY_TAG_MARKER_RE, (match, tag) => (
    isProse(tag, extra) || VOID_HTML_TAGS.has(baseTagName(tag)) ? ' ' : match
  ))
  // Only listed names unwrap in bracket form. Fish models would otherwise read
  // a leftover `[[name]]` as a delivery direction.
  if (extra.size) {
    out = out.replace(BRACKET_TAG_MARKER_RE, (match, tag) => (extra.has(baseTagName(tag)) ? ' ' : match))
  }

  // An explicitly configured prose tag takes precedence over provider markup.
  // The remaining Fish delivery tags survive for S3 Pro and Drama, and the
  // experimental language tags for Drama alone.
  if (options.fishModel !== 'drama-3-preview') out = out.replace(FISH_LANGUAGE_MARKER_RE, ' ')
  const fishMarkers = protectMarkers(out, FISH_TAG_MARKER_RE)
  out = usesFishDeliveryTags(options.fishModel)
    ? fishMarkers.text
    : out.replace(FISH_TAG_MARKER_RE, ' ')

  // 2. Tag sweeps. Paired → self-closing → unclosed trailing → stray closings.
  out = stripNonProsePairedTags(out, extra)
  out = stripNonProseSelfClosingTags(out, extra)
  out = stripTrailingUnclosedNonProseTag(out, extra)
  out = stripStrayNonProseClosings(out, extra)

  // 3. Markdown: images dropped entirely, links reduced to their label text.
  out = out.replace(MD_IMAGE_RE, ' ')
  out = out.replace(MD_LINK_RE, '$1')
  if (options.stripFishDirections && !usesFishDirections(options.fishModel)) {
    out = out.replace(/\[[^\]\r\n]+\]/g, ' ')
  }
  if (!options.fishModel) out = out.replace(FISH_SPECIAL_MARKER_RE, ' ')

  // 4. Only standalone cue markers can survive the HTML/metadata sweeps.
  out = out.replace(ANY_TAG_MARKER_RE, (match, tag) => (
    options.preserveAudioCues && isAudioCue(match, tag, extra) ? match : ' '
  ))

  // 5. Decode a handful of common HTML entities so they're pronounced, not spelled.
  out = out.replace(HTML_ENTITY_RE, (m) => HTML_ENTITY_MAP[m] ?? m)

  // 6. Collapse whitespace (including newlines) into single spaces.
  out = out.replace(/\s+/g, ' ').trim()

  return fishMarkers.restore(out)
}

export interface TextSegment {
  text: string
  type: SegmentType
  action: SegmentAction
}

function resolveAction(type: SegmentType, rules: SpeechDetectionRules): SegmentAction {
  switch (type) {
    case 'asterisked':
      return rules.asterisked
    case 'quoted':
      return rules.quoted
    case 'undecorated':
      return rules.undecorated
  }
}

/**
 * Parse raw message text into classified segments.
 *
 * - *text between asterisks* → asterisked
 * - "text between quotes" → quoted
 * - everything else → undecorated
 *
 * Each segment is assigned an action based on the user's speech detection rules.
 */
export function parseSegments(text: string, rules: SpeechDetectionRules, options: TtsTextOptions = {}): TextSegment[] {
  const fishControls = usesFishDirections(options.fishModel) ? protectMarkers(text, FISH_CONTROL_RE) : null
  const parseText = fishControls?.text ?? text
  const pattern = /\*([^*]+)\*|["“]([^"”]+)["”]|([^*"“”]+)/g
  const raw: TextSegment[] = []

  let match: RegExpExecArray | null
  while ((match = pattern.exec(parseText)) !== null) {
    if (match[1] !== undefined) {
      const trimmed = match[1].trim()
      if (trimmed) {
        const type: SegmentType = 'asterisked'
        raw.push({ text: trimmed, type, action: resolveAction(type, rules) })
      }
    } else if (match[2] !== undefined) {
      const trimmed = match[2].trim()
      if (trimmed) {
        const type: SegmentType = 'quoted'
        raw.push({ text: trimmed, type, action: resolveAction(type, rules) })
      }
    } else if (match[3] !== undefined) {
      const trimmed = match[3].trim()
      if (trimmed) {
        const type: SegmentType = 'undecorated'
        raw.push({ text: trimmed, type, action: resolveAction(type, rules) })
      }
    }
  }

  // Direction-only prefixes belong to the next spoken span. Paired scopes can
  // cross dialogue/narration boundaries; balance them in each resulting span
  // so every voice receives a complete instruction, even after skipped text.
  if (fishControls) {
    const activeTags: string[] = []
    const pending: string[] = []
    const directed: TextSegment[] = []
    for (let index = 0; index < raw.length; index++) {
      const segment = raw[index]
      const parts = segment.text.split(fishControls.split).filter(Boolean)
      const lastWordIndex = parts.findLastIndex((piece) => !fishControls.markers.has(piece) && !!piece.trim())
      const previousDirections = [...pending]
      const localTags: string[] = []
      let output = ''
      let hasWords = false
      const beginWords = () => {
        if (hasWords) return
        localTags.push(...activeTags)
        output += activeTags.map((tag) => `<${tag}>`).join('')
        if (pending.length) output += pending.splice(0).join(' ') + ' '
        hasWords = true
      }
      for (let partIndex = 0; partIndex < parts.length; partIndex++) {
        const part = parts[partIndex]
        const marker = fishControls.markers.get(part)
        if (!marker) {
          if (part.trim()) beginWords()
          if (hasWords) output += part
          continue
        }
        const tag = /^<(\/)?([a-z]+)\s*>$/i.exec(marker)
        const wordsFollow = partIndex < lastWordIndex
        if (tag) {
          const name = tag[2].toLowerCase()
          if (!tag[1]) {
            activeTags.push(name)
            if (hasWords && wordsFollow) {
              localTags.push(name)
              output += `<${name}>`
            }
          } else {
            const activeIndex = activeTags.lastIndexOf(name)
            if (activeIndex !== -1) activeTags.splice(activeIndex)
            const localIndex = localTags.lastIndexOf(name)
            if (localIndex !== -1) output += localTags.splice(localIndex).reverse().map((name) => `</${name}>`).join('')
          }
        } else if (marker.startsWith('[') || marker.startsWith('<|speaker:')) {
          const defer = segment.type === 'undecorated' && index + 1 < raw.length && !wordsFollow
          if (!hasWords || defer) pending.push(marker)
          else output += marker
        } else {
          beginWords()
          output += marker
        }
      }
      if (hasWords) {
        output += localTags.reverse().map((name) => `</${name}>`).join('')
        directed.push({ ...segment, text: output.trim() })
      }
      if (segment.action === 'skip') pending.splice(0, pending.length, ...previousDirections)
    }
    raw.splice(0, raw.length, ...directed)
  }

  // Merge adjacent segments with the same action
  const merged: TextSegment[] = []
  for (const seg of raw) {
    const last = merged[merged.length - 1]
    if (last && last.action === seg.action && last.type === seg.type) {
      last.text += ' ' + seg.text
    } else {
      merged.push({ ...seg })
    }
  }

  return merged
}

/**
 * Filter and concatenate segments that should be spoken aloud.
 * Returns the text string to send to TTS, or null if nothing to speak.
 *
 * The input is first sanitized (HTML tags, reasoning/loom meta, code fences,
 * etc. removed) so the segment parser only sees prose.
 */
export function getSpokenText(text: string, rules: SpeechDetectionRules): string | null {
  const cleaned = sanitizeForTts(text)
  if (!cleaned) return null
  const segments = parseSegments(cleaned, rules)
  const spoken = segments
    .filter((s) => s.action !== 'skip')
    .map((s) => s.text)
    .join(' ')
    .trim()
  return spoken || null
}
