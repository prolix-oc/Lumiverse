import { useMemo, useRef, useLayoutEffect, useState, useEffect, useCallback, useSyncExternalStore, useDeferredValue } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { marked } from 'marked'
import { highlightCode } from '@/lib/codeHighlight'
import { ISLAND_BLANK_LINE_RE, processMarkdownInHtmlIsland } from './htmlIslandMarkdown'
import { resolveGalleryImageId, resolveGalleryImageSourcesInHtml } from '@/lib/galleryImageReference'
import { replaceHtmlImageSources } from '@/lib/htmlImageSources'
import { parseOOC } from '@/lib/oocParser'
import { createEmphasisAwareRenderer } from '@/lib/markedEmphasisRenderer'
import { createStrictTildeTokenizer } from '@/lib/markedTokenizer'
import { healFormattingArtifacts } from '@/lib/formatHealing'
import { shouldSkipFormattingHealing, shouldSkipInlineCardWrapping, subscribeDisplayFormatting } from '@/lib/spindle/display-resolver-registry'
import { normalizeLegacyFontTags } from '@/lib/legacyFontTags'
import { resolveDisplayMacros } from '@/lib/resolveDisplayMacros'
import { copyTextToClipboard } from '@/lib/clipboard'
import { sanitizeHtmlIsland, sanitizeRichHtml } from '@/lib/richHtmlSanitizer'
import { createMessageHtmlTree, reconcileMessageHtml } from '@/lib/reconcileMessageHtml'
import {
  dispatchCollapsibleToggleLayoutEvent,
  findDetailsToggleLayoutTarget,
} from './collapsibleLayout'
import {
  dispatchMessageTagIntercepts,
  stripMessageTags,
  subscribeTagInterceptorRegistry,
  getTagInterceptorRegistryVersion,
} from '@/lib/spindle/message-interceptors'
import { SpindleMessageWidgets } from '@/lib/spindle/message-widgets'
import {
  dispatchMessageContentLayout,
  MESSAGE_CONTENT_LAYOUT_EVENT,
} from '@/lib/message-content-layout'
import { chatImagePresentationStyle, DEFAULT_CHAT_IMAGE_TARGETS } from '@/lib/chatImagePresentation'
import { useStore } from '@/store'
import i18n from '@/i18n'
import { useDisplayRegexState } from '@/hooks/useDisplayRegex'
import {
  getLongMessageCollapseHeight,
  isLongMessageCollapseEligible,
  isLongMessageOverflowing,
  longMessageExpansionKey,
} from '@/lib/longMessageCollapse'
import {
  REGEX_SELECTIONS_CHANGED_EVENT,
  dispatchRegexAction,
  getRegexBlockSelectionCost,
  isRegexSelectionPending,
  type RegexActionActivation,
  type ResolvedRegexActionPayload,
} from '@/lib/regex/actionBus'
import { attachRegexActionLongPress } from '@/lib/regex/actionLongPress'
import { regexActionSignature } from '../../../../src/utils/regex-action-signature'
import { findRegexActionUsage, isRegexActionSourceInstanceId } from '../../../../src/shared/regex-action-usage'
import { toast } from '@/lib/toast'
import { OOCBlock as OOCBlockComponent, OOCIrcChatRoom } from './ooc'
import type { IrcEntry } from './ooc'
import { hasImmediateUserReply } from './regexActionAvailability'
import ImageLightbox from '@/components/shared/ImageLightbox'
import styles from './MessageContent.module.css'
import clsx from 'clsx'

interface MessageContentProps {
  presetContext?: import('@/types/regex').MessagePresetContext
  content: string
  isUser: boolean
  userName: string
  isStreaming?: boolean
  messageId?: string
  swipeIndex?: number
  tagDisplaySwipeIndex?: number
  chatId?: string
  depth?: number
  characterNameOverride?: string
  risuAssetMapOverride?: Record<string, string> | null
  disableInterceptors?: boolean
  /** Display-only preview: no tag delivery, regex actions, widgets or shared collapse state. */
  readOnly?: boolean
  findQuery?: string
}

// Custom renderer for chat prose classes
const renderer = createEmphasisAwareRenderer({
  emClass: styles.proseItalic,
  strongClass: styles.proseBold,
  inlineEmphasisClass: styles.proseInlineEmphasis,
})

renderer.code = ({ text, lang }) => {
  const copyTitle = i18n.t('messageContent.copyCode', { ns: 'chat' })
  const copyLabel = i18n.t('messageContent.copy', { ns: 'chat' })
  const copyBtn = `<button type="button" class="${styles.codeCopy}" data-code-copy title="${escapeHtml(copyTitle)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span>${escapeHtml(copyLabel)}</span></button>`
  if (lang) {
    const highlighted = highlightCode(text, lang)
    return `<div class="${styles.codeBlock}"><div class="${styles.codeHeader}"><span class="${styles.codeLang}">${escapeHtml(lang)}</span>${copyBtn}</div><pre><code class="hljs">${highlighted}</code></pre></div>`
  }
  if (text.includes('\n')) {
    const highlighted = highlightCode(text)
    return `<div class="${styles.codeBlock}"><div class="${styles.codeHeader}"><span class="${styles.codeLang}">text</span>${copyBtn}</div><pre><code class="hljs">${highlighted}</code></pre></div>`
  }
  return `<code>${escapeHtml(text)}</code>`
}

renderer.link = function ({ href, title, tokens }) {
  const inner = this.parser.parseInline(tokens)
  return `<a href="${escapeHtml(href || '')}" target="_blank" rel="noopener noreferrer" class="${styles.proseLink}">${inner}</a>`
}

renderer.image = ({ href, title, text }) =>
  `<span class="${styles.proseImageWrap}"><img src="${escapeHtml(href || '')}" alt="${escapeHtml(text || '')}"${title ? ` title="${escapeHtml(title)}"` : ''} class="${styles.proseImage}" data-lightbox /></span>`

renderer.table = function (token) {
  const headerCells = token.header.map((cell) => this.tablecell(cell)).join('')
  const headerRow = this.tablerow({ text: headerCells })
  const bodyRows = token.rows.map((row) => {
    const cells = row.map((cell) => this.tablecell(cell)).join('')
    return this.tablerow({ text: cells })
  }).join('')
  return `<table class="${styles.proseTable}"><thead>${headerRow}</thead><tbody>${bodyRows}</tbody></table>`
}

renderer.tablerow = ({ text }) =>
  `<tr class="${styles.proseTableRow}">${text}</tr>`

renderer.tablecell = function (token) {
  const tag = token.header ? 'th' : 'td'
  const cls = token.header ? styles.proseTableHead : styles.proseTableCell
  const alignAttr = token.align ? ` style="text-align:${token.align}"` : ''
  const inner = this.parser.parseInline(token.tokens)
  return `<${tag} class="${cls}"${alignAttr}>${inner}</${tag}>`
}

renderer.html = ({ text }) => text

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function normalizeQuotes(text: string): string {
  return text
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
}

function normalizeQuotesInHTML(html: string): string {
  return html
    .replace(/&ldquo;|&rdquo;|&bdquo;/g, '"')
    .replace(/&lsquo;|&rsquo;|&sbquo;/g, "'")
    .replace(/&laquo;|&raquo;/g, '"')
}

const BLOCK_CLOSE_RE = /^<\/(p|div|li|blockquote|h[1-6]|pre|table|tr|td|th)\b/i
const SKIP_OPEN_RE = /^<(pre|code|style)\b/i
const SKIP_CLOSE_RE = /^<\/(pre|code|style)\b/i
const FEET_INCHES_QUOTE_RE = /(?<=\d(?:'|&#(?:0*39|x0*27);|&apos;)\d+)/iy

function isFeetInchesQuote(text: string, quoteIndex: number): boolean {
  FEET_INCHES_QUOTE_RE.lastIndex = quoteIndex
  return FEET_INCHES_QUOTE_RE.test(text)
}

export function colorizeDialogue(html: string): string {
  const parts: string[] = []
  let position = 0
  while (position < html.length) {
    const start = html.indexOf('<', position)
    if (start === -1) break
    const end = html.indexOf('>', start + 1)
    if (end === -1) break
    parts.push(html.slice(position, start), html.slice(start, end + 1))
    position = end + 1
  }
  parts.push(html.slice(position))
  let result = ''
  let inQuote = false
  let skipDepth = 0

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]

    if (i % 2 === 1) {
      if (SKIP_OPEN_RE.test(part)) skipDepth++
      else if (SKIP_CLOSE_RE.test(part)) skipDepth = Math.max(0, skipDepth - 1)

      if (inQuote && BLOCK_CLOSE_RE.test(part)) {
        result += '</span>'
        inQuote = false
      }
      result += part
      continue
    }

    if (skipDepth > 0 || !part) {
      result += part
      continue
    }

    let output = ''
    for (let j = 0; j < part.length; j++) {
      const isLiteral = part[j] === '"'
      const isEntity = !isLiteral
        && part[j] === '&'
        && part[j + 1] === 'q'
        && part[j + 2] === 'u'
        && part[j + 3] === 'o'
        && part[j + 4] === 't'
        && part[j + 5] === ';'

      if (isLiteral || isEntity) {
        if (isFeetInchesQuote(part, j)) {
          output += '&quot;'
          if (isEntity) j += 5
          continue
        }

        if (!inQuote) {
          output += `<span class="${styles.proseDialogue}">&quot;`
          inQuote = true
        } else {
          output += '&quot;</span>'
          inQuote = false
        }
        if (isEntity) j += 5
      } else {
        output += part[j]
      }
    }
    result += output
  }

  if (inQuote) result += '</span>'

  return result
}

export function addLazyLoadingToImages(html: string): string {
  return html.replace(/<img\b(?:(?![^>]*\bloading=)[^>]*|(?=[^>]*<img\b)[^>]*)/gi, (tag) => {
    if (!tag.includes('<', 1)) {
      return '<img loading="lazy"' + tag.slice(4)
    }
    let lastLoading = -1
    for (const attribute of tag.matchAll(/\bloading=/gi)) lastLoading = attribute.index
    return tag.replace(/<img\b/gi, (match, offset: number) => (
      offset < lastLoading ? match : '<img loading="lazy"'
    ))
  })
}

interface MarkdownFence {
  marker: '`' | '~'
  length: number
}

function getMarkdownFence(line: string): MarkdownFence | null {
  const match = line.match(/^\s*(`{3,}|~{3,})/)
  if (!match) return null
  return {
    marker: match[1][0] as MarkdownFence['marker'],
    length: match[1].length,
  }
}

function isMarkdownFenceClose(line: string, fence: MarkdownFence): boolean {
  const trimmed = line.trimStart()
  const run = trimmed.match(/^(`+|~+)/)?.[0]
  if (!run) return false
  if (run[0] !== fence.marker || run.length < fence.length) return false
  return trimmed.slice(run.length).trim().length === 0
}

/**
 * Escape ordered-list patterns that don't form intentional multi-item lists.
 * Prevents lines like "25. She felt old" from rendering as <ol start="25">.
 * Only preserves list formatting when 2+ consecutive numbered lines exist
 * (bridging blank lines between them).
 */
function escapeIsolatedOrderedListItems(text: string): string {
  const lines = text.split('\n')
  const n = lines.length
  const LIST_RE = /^\s*\d+\.\s/

  // Track fenced code blocks to skip them
  let fenced = false
  const inFence: boolean[] = []
  for (let i = 0; i < n; i++) {
    if (/^\s*(`{3,}|~{3,})/.test(lines[i])) fenced = !fenced
    inFence[i] = fenced
  }

  const isCand = lines.map((l, i) => !inFence[i] && LIST_RE.test(l))

  // Group consecutive candidates, bridging only blank lines
  const isReal = new Array(n).fill(false)
  let i = 0
  while (i < n) {
    if (!isCand[i]) { i++; continue }

    const members = [i]
    let j = i + 1
    while (j < n) {
      if (isCand[j]) {
        members.push(j)
        j++
      } else if (lines[j].trim() === '') {
        let k = j
        while (k < n && lines[k].trim() === '') k++
        if (k < n && isCand[k]) {
          j = k
        } else {
          break
        }
      } else {
        break
      }
    }

    if (members.length >= 2) {
      for (const m of members) isReal[m] = true
    }

    i = j
  }

  return lines.map((line, idx) => {
    if (isCand[idx] && !isReal[idx]) {
      return line.replace(/^(\s*\d+)\.\s/, '$1\\. ')
    }
    return line
  }).join('\n')
}

function formatContent(raw: string, skipFormattingHealing = false): string {
  if (!raw) return ''
  const healed = skipFormattingHealing ? raw : healFormattingArtifacts(raw)
  const normalized = normalizeQuotes(healed)
  const listSafe = escapeIsolatedOrderedListItems(normalized)
  let html = marked.parse(listSafe, { async: false }) as string
  html = normalizeQuotesInHTML(html)
  html = normalizeLegacyFontTags(html)
  html = colorizeDialogue(html)
  html = addLazyLoadingToImages(html)
  return html
}

// Configure marked
marked.setOptions({
  breaks: true,
  gfm: true,
  silent: true,
  renderer,
  tokenizer: createStrictTildeTokenizer(),
})

// ── HTML Island Isolation ──
// Detects self-contained HTML blocks containing <style> tags
// and extracts them for Shadow DOM rendering, preventing markdown
// parsing from breaking interactive/styled HTML (CSS checkbox/radio hacks, tabs,
// phone screens, etc.) and isolating their styles.

const HTML_ISLAND_TOKEN = 'LUMIVERSE_HTML_ISLAND'
const YOUTUBE_EMBED_TOKEN = 'LUMIVERSE_YOUTUBE_EMBED'
const DETAILS_TOGGLE_KEYS = new Set(['Enter', ' ', 'Spacebar'])
const SPECIAL_PIECE_RE = new RegExp(`<!--(${HTML_ISLAND_TOKEN}|${YOUTUBE_EMBED_TOKEN})_(\\d+)-->`, 'g')
const YOUTUBE_NOCOOKIE_ORIGIN = 'https://www.youtube-nocookie.com'
const YOUTUBE_EMBED_PATH_RE = /^\/embed\/[A-Za-z0-9_-]{6,}$/
const YOUTUBE_EMBED_BOOL_QUERY_PARAMS = new Set(['autoplay', 'controls', 'loop', 'mute', 'playsinline', 'rel'])
const YOUTUBE_EMBED_NUMBER_QUERY_PARAMS = new Set(['end', 'start'])
const YOUTUBE_EMBED_TOKEN_QUERY_PARAMS = new Set(['si'])
const YOUTUBE_EMBED_ALLOWED_QUERY_PARAMS = new Set([
  ...YOUTUBE_EMBED_BOOL_QUERY_PARAMS,
  ...YOUTUBE_EMBED_NUMBER_QUERY_PARAMS,
  ...YOUTUBE_EMBED_TOKEN_QUERY_PARAMS,
])
const SAFE_YOUTUBE_EMBED_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/
const NO_ISLAND_ATTR_RE = /\bdata-no-island(?=[\s=>"'/]|$)/i
const ROOT_HTML_TAG_PREFIX_RE = /^<([a-z][\w:-]*)\b/i
const INLINE_HTML_CARD_ATTR = 'data-lumiverse-inline-html-card'
const INLINE_HTML_CARD_STYLE_THRESHOLD = 3
const INLINE_HTML_CARD_TAGS = new Set([
  'article',
  'aside',
  'details',
  'div',
  'fieldset',
  'figure',
  'footer',
  'form',
  'header',
  'main',
  'nav',
  'section',
])
const PROSE_WRAPPER_HTML_TAGS: Record<string, true> = {
  b: true,
  blockquote: true,
  em: true,
  font: true,
  h1: true,
  h2: true,
  h3: true,
  h4: true,
  h5: true,
  h6: true,
  i: true,
  li: true,
  p: true,
  q: true,
  s: true,
  strong: true,
  u: true,
}
const ALWAYS_INLINE_STYLED_HTML_TAGS: Record<string, true> = {
  abbr: true,
  button: true,
  cite: true,
  code: true,
  dfn: true,
  kbd: true,
  label: true,
  mark: true,
  samp: true,
  small: true,
  sub: true,
  sup: true,
  time: true,
  var: true,
}
const INLINE_PHRASING_HTML_TAGS: Record<string, true> = {
  ...ALWAYS_INLINE_STYLED_HTML_TAGS,
  a: true,
  b: true,
  bdi: true,
  bdo: true,
  data: true,
  del: true,
  em: true,
  font: true,
  i: true,
  ins: true,
  output: true,
  ruby: true,
  s: true,
  span: true,
  strong: true,
  u: true,
}
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

// Kept separate from island prose styles so .not-prose still reserves image space.
// Match the zero-specificity rule in MessageContent.module.css.
const ISLAND_IMAGE_RESERVATION_CSS = `
  :where(img[data-lumiverse-embedded-image-size]) {
    contain: size;
    contain-intrinsic-size: var(--lumiverse-embedded-image-width) var(--lumiverse-embedded-image-height);
    aspect-ratio: auto var(--lumiverse-embedded-image-ratio);
  }
`

const ISLAND_BASE_CSS = `
  :host {
    display: flow-root;
    position: relative;
    max-width: 100%;
    font-size: calc(14px * var(--lumiverse-font-scale, 1));
    line-height: 1.65;
    color: var(--lumiverse-text);
    word-wrap: break-word;
    overflow-wrap: break-word;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  q {
    quotes: none;
  }

  q::before,
  q::after {
    content: none;
  }

  p {
    margin: 0 0 0.5em;
  }

  p:last-child {
    margin-bottom: 0;
  }

  em,
  .${styles.proseItalic} {
    color: var(--lumiverse-prose-italic);
    font-style: italic;
  }

  strong,
  .${styles.proseBold} {
    font-weight: 600;
    color: var(--lumiverse-prose-bold);
  }

  .${styles.proseInlineEmphasis} {
    font-weight: 600;
    color: var(--lumiverse-prose-bold);
  }

  .${styles.proseDialogue} {
    color: var(--lumiverse-prose-dialogue);
  }

  span[style*="color"] .${styles.proseDialogue},
  span[style*="color"] em,
  span[style*="color"] .${styles.proseItalic},
  span[style*="color"] strong,
  span[style*="color"] .${styles.proseBold},
  span[style*="color"] .${styles.proseInlineEmphasis},
  font .${styles.proseDialogue},
  font em,
  font .${styles.proseItalic},
  font strong,
  font .${styles.proseBold},
  font .${styles.proseInlineEmphasis} {
    color: inherit;
  }

  .${styles.proseDialogue} em,
  .${styles.proseDialogue} .${styles.proseItalic},
  .${styles.proseDialogue} strong,
  .${styles.proseDialogue} .${styles.proseBold},
  .${styles.proseDialogue} .${styles.proseInlineEmphasis} {
    color: inherit;
  }

  code {
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--lumiverse-fill-subtle);
    border: 1px solid var(--lcs-glass-border);
    font-family: "SF Mono", "Fira Code", "JetBrains Mono", "Menlo", "Consolas", monospace;
    font-size: 0.88em;
    color: var(--lumiverse-primary-text);
  }

  .${styles.codeBlock} {
    position: relative;
    margin: 10px 0;
    border-radius: 10px;
    overflow: hidden;
    background: var(--lumiverse-fill-strong);
    border: 1px solid var(--lumiverse-border);
  }

  .${styles.codeHeader} {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 14px;
    background: var(--lumiverse-fill-subtle);
    border-bottom: 1px solid var(--lumiverse-border);
  }

  .${styles.codeLang} {
    font-family: "SF Mono", "Fira Code", "JetBrains Mono", "Menlo", "Consolas", monospace;
    font-size: 0.72em;
    font-weight: 500;
    color: var(--lumiverse-text-dim);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    user-select: none;
  }

  .${styles.codeCopy} {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 6px;
    border: none;
    background: transparent;
    color: var(--lumiverse-text-dim);
    font-family: inherit;
    font-size: 0.72em;
    cursor: pointer;
    opacity: 0;
    transition: opacity 150ms ease, color 150ms ease, background 150ms ease;
  }

  .${styles.codeBlock}:hover .${styles.codeCopy} {
    opacity: 1;
  }

  .${styles.codeCopy}:hover {
    color: var(--lumiverse-text);
    background: var(--lumiverse-fill-subtle);
  }

  .${styles.codeCopied} {
    opacity: 1 !important;
    color: var(--lumiverse-success, #4ade80) !important;
  }

  .${styles.codeBlock} pre {
    margin: 0;
    padding: 14px;
    overflow-x: auto;
    white-space: pre;
  }

  .${styles.codeBlock} pre code {
    font-family: "SF Mono", "Fira Code", "JetBrains Mono", "Menlo", "Consolas", monospace;
    font-size: 0.85em;
    line-height: 1.6;
    color: var(--lumiverse-text);
    background: none;
    padding: 0;
    border: none;
    border-radius: 0;
    tab-size: 2;
  }

  pre {
    padding: 14px;
    border-radius: 10px;
    background: var(--lumiverse-fill-strong);
    border: 1px solid var(--lumiverse-border);
    overflow-x: auto;
    margin: 10px 0;
    white-space: pre-wrap;
    word-wrap: break-word;
  }

  pre code {
    padding: 0;
    background: none;
    border: none;
    font-size: 0.85em;
    line-height: 1.6;
    color: var(--lumiverse-text);
    white-space: pre-wrap;
  }

  blockquote {
    border-left: 2px solid var(--lumiverse-primary-020);
    padding-left: 12px;
    margin: 8px 0;
    background: var(--lumiverse-primary-010);
    border-radius: 0 var(--lcs-radius-xs) var(--lcs-radius-xs) 0;
    padding: 6px 12px;
    color: var(--lumiverse-prose-blockquote);
    font-style: italic;
  }

  h1 { font-size: 1.35em; font-weight: 600; margin: 0.7em 0 0.35em; }
  h2 { font-size: 1.2em; font-weight: 600; margin: 0.7em 0 0.35em; }
  h3 { font-size: 1.1em; font-weight: 600; margin: 0.7em 0 0.35em; }
  h4 { font-size: 1em; font-weight: 600; margin: 0.7em 0 0.35em; }
  h5 { font-size: 0.95em; font-weight: 600; margin: 0.7em 0 0.35em; }
  h6 { font-size: 0.9em; font-weight: 600; margin: 0.7em 0 0.35em; }

  hr {
    border: none;
    border-top: 1px solid var(--lumiverse-border);
    margin: 12px 0;
  }

  ul,
  ol {
    padding-left: 1.4em;
    margin: 4px 0;
    list-style-position: outside;
  }

  li {
    margin: 2px 0;
  }

  ul li {
    list-style: disc;
  }

  ol li {
    list-style: decimal;
  }

  a,
  .${styles.proseLink} {
    color: var(--lumiverse-prose-link, var(--lumiverse-primary-text));
    text-decoration: none;
    transition: color var(--lumiverse-transition-fast), text-decoration var(--lumiverse-transition-fast);
  }

  a:hover,
  .${styles.proseLink}:hover {
    text-decoration: underline;
    filter: brightness(1.15);
  }

  .${styles.proseImageWrap} {
    display: inline-block;
    margin: 8px 0;
    max-width: var(--prose-image-max-width, 240px);
    max-height: var(--prose-image-max-height, 240px);
    overflow: hidden;
    border-radius: var(--lcs-radius-sm);
    border: 1px solid var(--lumiverse-border, rgba(255, 255, 255, 0.1));
    background: var(--lumiverse-fill-subtle, rgba(255, 255, 255, 0.04));
    cursor: pointer;
    transition: border-color var(--lumiverse-transition-fast), box-shadow var(--lumiverse-transition-fast), transform var(--lumiverse-transition-fast);
  }

  .${styles.proseImageWrap}:hover {
    border-color: var(--lumiverse-primary-040, rgba(140, 130, 255, 0.4));
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
    transform: scale(1.02);
  }

  .${styles.proseImage},
  img {
    display: block;
    max-width: 100%;
    max-height: var(--prose-image-max-height, 240px);
    object-fit: contain;
    border-radius: var(--lcs-radius-sm);
    cursor: pointer;
  }

  .${styles.proseTable},
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 8px 0;
    border: 1px solid var(--lumiverse-border);
    border-radius: var(--lcs-radius-xs);
    overflow: hidden;
  }

  .${styles.proseTableHead},
  th {
    font-weight: 600;
    background: var(--lumiverse-primary-010);
    border: 1px solid var(--lumiverse-border);
    padding: 8px 12px;
    text-align: left;
    font-size: calc(13px * var(--lumiverse-font-scale, 1));
  }

  .${styles.proseTableCell},
  td {
    padding: 8px 12px;
    border: 1px solid var(--lumiverse-border);
    font-size: calc(13px * var(--lumiverse-font-scale, 1));
  }

  .${styles.proseTableRow}:nth-child(even) td,
  tr:nth-child(even) td {
    background: var(--lumiverse-bg-dark);
  }

  video,
  audio {
    max-width: 100%;
    border-radius: var(--lcs-radius-sm);
    margin: 8px 0;
  }

  iframe {
    max-width: 100%;
    max-height: 400px;
    border-radius: var(--lcs-radius-sm);
    border: 1px solid var(--lumiverse-border);
    margin: 8px 0;
  }

  .spindle-message-tag-pending {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 8px 0;
    padding: 7px 10px;
    border: 1px solid color-mix(in srgb, var(--lumiverse-primary, #8c82ff) 22%, var(--lumiverse-border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--lumiverse-primary, #8c82ff) 8%, transparent);
    color: var(--lumiverse-text-muted);
    font-size: calc(12px * var(--lumiverse-font-scale, 1));
    line-height: 1.2;
    letter-spacing: 0.01em;
  }

  .spindle-message-tag-pending-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--lumiverse-primary, #8c82ff);
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--lumiverse-primary, #8c82ff) 45%, transparent);
    animation: spindle-message-tag-pending-pulse 1.25s ease-in-out infinite;
  }

  @keyframes spindle-message-tag-pending-pulse {
    0%,
    100% {
      opacity: 0.45;
      transform: scale(0.9);
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--lumiverse-primary, #8c82ff) 30%, transparent);
    }

    50% {
      opacity: 1;
      transform: scale(1);
      box-shadow: 0 0 0 5px transparent;
    }
  }
`

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface HtmlElementMatch {
  tag: string
  noIsland: boolean
  end: number
}

interface HtmlIslandCandidate {
  kind: 'island' | 'inline'
  end: number
}

function hasInlineProseContext(raw: string, start: number, end: number): boolean {
  const lineStart = Math.max(raw.lastIndexOf('\n', start - 1), raw.lastIndexOf('\r', start - 1)) + 1
  let lineEnd = raw.indexOf('\n', end)
  const cr = raw.indexOf('\r', end)
  if (lineEnd < 0 || (cr >= 0 && cr < lineEnd)) lineEnd = cr
  if (lineEnd < 0) lineEnd = raw.length

  const beforeText = raw.slice(lineStart, start).replace(/<[^>]*>/g, '').trim()
  if (beforeText.length > 0) return true
  const afterText = raw.slice(end, lineEnd).replace(/<[^>]*>/g, '').trim()
  return afterText.length > 0
}

function lowerBound(positions: readonly number[], start: number): number {
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (positions[middle] < start) low = middle + 1
    else high = middle
  }
  return low
}

function createHtmlIslandIndex(raw: string) {
  const greaterEnds: number[] = []
  const selfClosingEnds = new Set<number>()
  for (let at = raw.indexOf('>'); at >= 0; at = raw.indexOf('>', at + 1)) {
    greaterEnds.push(at + 1)
    let last = at - 1
    while (last >= 0 && /\s/.test(raw[last])) last--
    if (raw[last] === '/') selfClosingEnds.add(at + 1)
  }
  const openingEnd = (start: number) => greaterEnds[lowerBound(greaterEnds, start + 1)] ?? 0
  const styles = Array.from(raw.matchAll(/<style[\s>]/gi), match => match.index!)
  const noIslands = Array.from(raw.matchAll(new RegExp(NO_ISLAND_ATTR_RE.source, 'gi')), match => match.index!)
  const styleCloses = Array.from(raw.matchAll(/<\/style\s*>/gi), match => [match.index!, match.index! + match[0].length])
  const styleCloseStarts = styleCloses.map(close => close[0])
  const tags = new Map<string, {
    starts: number[]
    tokens: Array<{ group: number; kind: number }>
    groups: Array<{ end: number; kind: number }>
    nextClose: number[]
  }>()
  let end = 0
  for (const match of raw.matchAll(/<\/?([a-z][\w:-]*)(?=[\s>/])/gi)) {
    const start = match.index!
    if (start >= end) end = openingEnd(start)
    if (!end) break
    const name = match[1].toLowerCase()
    let tag = tags.get(name)
    if (!tag) {
      tag = { starts: [], tokens: [], groups: [], nextClose: [] }
      tags.set(name, tag)
    }
    const kind = raw[start + 1] === '/' ? -1 : selfClosingEnds.has(end) ? 0 : 1
    // Tokens inside an attribute share its '>'; the old per-tag regex consumes only the first.
    if (tag.groups.at(-1)?.end !== end) tag.groups.push({ end, kind })
    tag.starts.push(start)
    tag.tokens.push({ group: tag.groups.length - 1, kind })
  }
  for (const tag of tags.values()) {
    for (let i = tag.groups.length - 1; i >= 0; i--) {
      const next = tag.nextClose[i + 1] ?? -1
      tag.nextClose[i] = tag.groups[i].kind === -1 ? i
        : tag.groups[i].kind === 0 ? next
          : next < 0 ? -1 : tag.nextClose[next + 1] ?? -1
    }
  }
  return {
    openingEnd,
    selfClosingEnds,
    closingTrails: new Map<number, number>(),
    styleEnd: (start: number) => styleCloses[lowerBound(styleCloseStarts, start)]?.[1] ?? null,
    hasStyle: (start: number, end: number) => (styles[lowerBound(styles, start)] ?? Infinity) + 7 <= end,
    noIsland: (start: number, end: number) => (noIslands[lowerBound(noIslands, start)] ?? Infinity) + 14 <= end,
    elementEnd: (name: string, start: number): number | null => {
      const tag = tags.get(name)
      const first = tag?.tokens[lowerBound(tag.starts, start)]
      if (!tag || !first) return null
      if (first.kind <= 0) return tag.groups[first.group].end
      const close = tag.nextClose[first.group + 1] ?? -1
      return close < 0 ? null : tag.groups[close].end
    },
  }
}

type HtmlIslandIndex = ReturnType<typeof createHtmlIslandIndex>

function findStyleBlockEnd(raw: string, start: number, index?: HtmlIslandIndex, work?: { characters: number }): number | null {
  const open = raw.slice(start).match(/^<style(?=[\s>])/i)
  if (!open) return null

  const openingEnd = index ? index.openingEnd(start) : raw.indexOf('>', start) + 1
  if (!openingEnd) {
    if (work && !index) work.characters += raw.length - start
    return null
  }
  if (index) return index.styleEnd(openingEnd)
  const closeRe = /<\/style\s*>/gi
  closeRe.lastIndex = openingEnd
  const close = closeRe.exec(raw)
  if (work) work.characters += (close ? close.index + close[0].length : raw.length) - start
  return close ? close.index + close[0].length : null
}

function parseHtmlElementAt(raw: string, start: number, index?: HtmlIslandIndex, work?: { characters: number }): HtmlElementMatch | null {
  const open = raw.slice(start).match(ROOT_HTML_TAG_PREFIX_RE)
  if (!open) return null

  const tag = open[1].toLowerCase()
  const openingEnd = index ? index.openingEnd(start) : raw.indexOf('>', start) + 1
  if (!openingEnd) {
    if (work && !index) work.characters += raw.length - start
    return null
  }
  const openingTag = index ? '' : raw.slice(start, openingEnd)
  const noIsland = index ? index.noIsland(start, openingEnd) : NO_ISLAND_ATTR_RE.test(openingTag)

  if (tag === 'style') {
    const end = findStyleBlockEnd(raw, start, index, work)
    return end == null ? null : { tag, noIsland, end }
  }

  if (VOID_HTML_TAGS.has(tag) || (index ? index.selfClosingEnds.has(openingEnd) : /\/\s*>$/.test(openingTag))) {
    if (work && !index) work.characters += openingEnd - start
    return { tag, noIsland, end: openingEnd }
  }
  if (index) {
    const end = index.elementEnd(tag, start)
    return end == null ? null : { tag, noIsland, end }
  }

  const tagRe = new RegExp(`</?${escapeRegexLiteral(tag)}(?=[\\s>/])`, 'gi')
  tagRe.lastIndex = start

  let depth = 0
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(raw)) !== null) {
    const tokenEnd = raw.indexOf('>', tagRe.lastIndex) + 1
    if (!tokenEnd) break
    const token = raw.slice(match.index, tokenEnd)
    tagRe.lastIndex = tokenEnd
    if (/^<\//.test(token)) {
      depth -= 1
    } else if (!/\/\s*>$/.test(token)) {
      depth += 1
    }

    if (depth <= 0) {
      if (work) work.characters += tokenEnd - start
      return { tag, noIsland, end: tokenEnd }
    }
  }

  if (work) work.characters += raw.length - start
  return null
}

function skipWhitespace(raw: string, start: number): number {
  let i = start
  while (i < raw.length && /\s/.test(raw[i])) i++
  return i
}

function extendThroughAdjacentHtmlSiblings(raw: string, start: number, index?: HtmlIslandIndex): number {
  let end = start
  let pos = start

  while (pos < raw.length) {
    const next = skipWhitespace(raw, pos)
    const element = parseHtmlElementAt(raw, next, index)
    if (!element || element.noIsland) break

    end = element.end
    pos = element.end
  }

  return end
}

function getMarkdownFenceRanges(raw: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const lines = raw.match(/[^\r\n]*(?:\r\n?|\n|$)/g) || []
  let offset = 0
  let openFence: MarkdownFence | null = null
  let openStart = 0

  for (const line of lines) {
    if (!line && offset >= raw.length) break

    if (!openFence) {
      const fence = getMarkdownFence(line)
      if (fence) {
        openFence = fence
        openStart = offset
      }
    } else if (isMarkdownFenceClose(line, openFence)) {
      ranges.push([openStart, offset + line.length])
      openFence = null
    }

    offset += line.length
  }

  if (openFence) ranges.push([openStart, raw.length])
  return ranges
}

function getFenceRangeContaining(ranges: Array<[number, number]>, pos: number, startIndex: number): number {
  for (let i = startIndex; i < ranges.length; i++) {
    const [start, end] = ranges[i]
    if (pos < start) return -1
    if (pos >= start && pos < end) return i
  }
  return -1
}

function getIslandCandidateAt(raw: string, start: number, isStreaming: boolean, index?: HtmlIslandIndex, work?: { characters: number }): HtmlIslandCandidate | null {
  const styleEnd = findStyleBlockEnd(raw, start, index, work)
  if (styleEnd != null) {
    return { kind: 'island', end: extendThroughAdjacentHtmlSiblings(raw, styleEnd, index) }
  }

  if (isStreaming && /^<style(?=[\s>])/i.test(raw.slice(start))) return null

  const element = parseHtmlElementAt(raw, start, index, work)
  if (!element) return null

  const hasInnerStyle = index ? index.hasStyle(start, element.end) : /<style[\s>]/i.test(raw.slice(start, element.end))
  if (element.noIsland) {
    return hasInnerStyle ? { kind: 'inline', end: element.end } : null
  }

  if (hasInnerStyle) {
    if (PROSE_WRAPPER_HTML_TAGS[element.tag]) return null
    if (
      ALWAYS_INLINE_STYLED_HTML_TAGS[element.tag]
      || (INLINE_PHRASING_HTML_TAGS[element.tag] && hasInlineProseContext(raw, start, element.end))
    ) {
      return { kind: 'inline', end: element.end }
    }
    return { kind: 'island', end: element.end }
  }
  const trail: number[] = []
  let peekStart = element.end
  while (true) {
    const cached = index?.closingTrails.get(peekStart)
    if (cached != null) {
      peekStart = cached
      break
    }
    if (index) trail.push(peekStart)
    peekStart = skipWhitespace(raw, peekStart)
    if (!raw.startsWith('</', peekStart)) break
    const closeEnd = index ? index.openingEnd(peekStart) : raw.indexOf('>', peekStart + 2) + 1
    if (!closeEnd) break
    peekStart = closeEnd
  }
  for (const start of trail) index!.closingTrails.set(start, peekStart)
  const trailingStyleEnd = findStyleBlockEnd(raw, peekStart, index)
  if (trailingStyleEnd != null) return { kind: 'island', end: extendThroughAdjacentHtmlSiblings(raw, trailingStyleEnd, index) }
  return null
}

function renderIslandMarkdownText(markdown: string, messageProse = false): string {
  const leadingWhitespace = markdown.match(/^\s*/)?.[0] ?? ''
  const trailingWhitespace = markdown.match(/(?<!\s)\s*$/)?.[0] ?? ''
  const core = markdown.trim()

  if (!core) return markdown

  let html = marked.parse(core, { async: false }) as string
  html = normalizeQuotesInHTML(html)

  // In message-prose islands, text set apart by a blank line is a paragraph:
  // keep its <p> so it gets paragraph spacing next to images and panels.
  // Otherwise a lone <p> is marked wrapping a piece of a tag-split sentence,
  // so unwrap it to keep the sentence inline.
  const blockSeparated =
    messageProse
    && (ISLAND_BLANK_LINE_RE.test(leadingWhitespace) || ISLAND_BLANK_LINE_RE.test(trailingWhitespace))
  const singleParagraphMatch = html.match(/^<p>([\s\S]*)<\/p>\s*$/)
  if (!blockSeparated && singleParagraphMatch && !/<\/p>\s*<p\b/i.test(html)) {
    html = singleParagraphMatch[1]
  }

  return `${leadingWhitespace}${html}${trailingWhitespace}`
}

function renderIslandInlineMarkdownText(markdown: string): string {
  const leadingWhitespace = markdown.match(/^\s*/)?.[0] ?? ''
  const trailingWhitespace = markdown.match(/(?<!\s)\s*$/)?.[0] ?? ''
  const core = markdown.trim()

  if (!core) return markdown

  let html = marked.parseInline(core, { async: false }) as string
  html = normalizeQuotesInHTML(html)

  return `${leadingWhitespace}${html}${trailingWhitespace}`
}

export function extractHtmlIslands(
  raw: string,
  isStreaming: boolean,
): { content: string; islands: string[] } {
  const hasStyleTag = /<style[\s>]/i.test(raw)
  if (!hasStyleTag && !/\bstyle\s*=/i.test(raw)) return { content: raw, islands: [] }

  const trimmedRaw = raw.trim()
  if (
    /^(?:<!doctype\b|<html\b|<head\b)/i.test(trimmedRaw)
    && /<\/(?:html|body|head)>$/i.test(trimmedRaw)
  ) {
    return { content: `<!--${HTML_ISLAND_TOKEN}_0-->`, islands: [raw] }
  }
  if (!hasStyleTag) return { content: raw, islands: [] }

  const islands: string[] = []
  let index: HtmlIslandIndex | undefined
  let lastStyle: number | undefined
  const work = { characters: 0 }
  const fences = getMarkdownFenceRanges(raw)
  let fenceIdx = 0
  let content = ''
  let pos = 0

  while (pos < raw.length) {
    // An island can consume several fences; never revisit those ranges.
    while (fenceIdx < fences.length && fences[fenceIdx][1] <= pos) fenceIdx++
    if (lastStyle !== undefined && lastStyle < pos && fenceIdx >= fences.length) {
      content += raw.slice(pos)
      break
    }
    const containingFence = getFenceRangeContaining(fences, pos, fenceIdx)
    if (containingFence >= 0) {
      const [, end] = fences[containingFence]
      content += raw.slice(pos, end)
      pos = end
      fenceIdx = containingFence + 1
      continue
    }

    const nextTag = raw.indexOf('<', pos)
    if (nextTag < 0) {
      content += raw.slice(pos)
      break
    }

    const nextFence = fences[fenceIdx]
    if (nextFence && nextTag >= nextFence[0]) {
      content += raw.slice(pos, nextFence[1])
      pos = nextFence[1]
      fenceIdx++
      continue
    }

    content += raw.slice(pos, nextTag)

    const candidate = getIslandCandidateAt(raw, nextTag, isStreaming, index, work)
    if (candidate != null && candidate.end > nextTag) {
      if (candidate.kind === 'inline') {
        content += raw.slice(nextTag, candidate.end)
        pos = candidate.end
      } else {
        const idx = islands.length
        islands.push(raw.slice(nextTag, candidate.end))
        content += `<!--${HTML_ISLAND_TOKEN}_${idx}-->`
        pos = candidate.end
      }
    } else {
      if (lastStyle === undefined) {
        for (const match of raw.matchAll(/<style[\s>]/gi)) lastStyle = match.index
      }
      // Bound repeated subtree scans before paying for an index on simple HTML.
      if (!index && work.characters > raw.length * 2) index = createHtmlIslandIndex(raw)
      content += raw[nextTag]
      pos = nextTag + 1
    }
  }

  return { content, islands }
}

const MESSAGE_PROSE_WRAP_RE = /^\s*<div[^>]*\bdata-message-prose\b/i

function processMarkdownInIsland(html: string): string {
  const messageProse = MESSAGE_PROSE_WRAP_RE.test(html)
  return processMarkdownInHtmlIsland(html, {
    renderBlockText: (markdown) => renderIslandMarkdownText(markdown, messageProse),
    renderInlineText: renderIslandInlineMarkdownText,
    normalizeHtml: normalizeLegacyFontTags,
  })
}

interface TrustedYouTubeEmbed {
  src: string
  title: string
}

type ContentPiece =
  | { type: 'markup'; content: string }
  | { type: 'island'; content: string }
  | { type: 'youtubeEmbed'; embed: TrustedYouTubeEmbed }

function sanitizeTrustedYouTubeEmbedSrc(rawSrc: string): string | null {
  if (!rawSrc) return null

  try {
    const url = new URL(rawSrc, window.location.origin)
    if (url.origin !== YOUTUBE_NOCOOKIE_ORIGIN) return null
    if (!YOUTUBE_EMBED_PATH_RE.test(url.pathname)) return null
    if (url.hash) return null

    const params = new URLSearchParams()
    for (const [key, value] of url.searchParams) {
      if (!YOUTUBE_EMBED_ALLOWED_QUERY_PARAMS.has(key)) return null

      if (YOUTUBE_EMBED_BOOL_QUERY_PARAMS.has(key)) {
        if (value !== '0' && value !== '1') return null
      } else if (YOUTUBE_EMBED_NUMBER_QUERY_PARAMS.has(key)) {
        if (!/^\d{1,6}$/.test(value)) return null
      } else if (YOUTUBE_EMBED_TOKEN_QUERY_PARAMS.has(key)) {
        if (!SAFE_YOUTUBE_EMBED_TOKEN_RE.test(value)) return null
      }

      params.append(key, value)
    }

    const query = params.toString()
    return `${YOUTUBE_NOCOOKIE_ORIGIN}${url.pathname}${query ? `?${query}` : ''}`
  } catch {
    return null
  }
}

function extractTrustedYouTubeEmbed(iframeHtml: string): TrustedYouTubeEmbed | null {
  const doc = new DOMParser().parseFromString(iframeHtml, 'text/html')
  const iframe = doc.body.firstElementChild
  if (!iframe || iframe.tagName.toLowerCase() !== 'iframe') return null
  if (doc.body.childElementCount !== 1) return null
  if (doc.body.textContent?.trim()) return null

  const src = sanitizeTrustedYouTubeEmbedSrc(iframe.getAttribute('src') || '')
  if (!src) return null

  const rawTitle = (iframe.getAttribute('title') || '').trim()
  const title = rawTitle.slice(0, 120) || i18n.t('messageContent.youtubeVideo', { ns: 'chat' })
  return { src, title }
}

export function extractTrustedYouTubeEmbeds(raw: string): { content: string; embeds: TrustedYouTubeEmbed[] } {
  if (!/<iframe\b/i.test(raw)) return { content: raw, embeds: [] }

  const embeds: TrustedYouTubeEmbed[] = []
  const content = raw.replace(/<iframe\b[\s\S]*?(<\/iframe\s*>|$)/gi, (match, close: string) => {
    if (!close) return match
    const embed = extractTrustedYouTubeEmbed(match)
    if (!embed) return match
    const idx = embeds.length
    embeds.push(embed)
    return `<!--${YOUTUBE_EMBED_TOKEN}_${idx}-->`
  })

  return { content, embeds }
}

// While streaming, an unclosed <details>/<summary> tag makes the markdown +
// sanitize pipeline emit a structure where the in-progress block briefly takes
// up real vertical space. Pre-closing any unbalanced tags keeps the rendered
// tree stable and avoids a visible height spike followed by a snap back.
const STREAMING_DETAILS_TAG_RE = /<\/?(details|summary)\b[^>]*(>|$)/gi

export function balanceStreamingDetails(raw: string): string {
  if (!raw.includes('<')) return raw
  const fences = getMarkdownFenceRanges(raw)
  let openDetails = 0
  let openSummary = 0
  let fenceIdx = 0
  STREAMING_DETAILS_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = STREAMING_DETAILS_TAG_RE.exec(raw)) !== null) {
    if (!match[2]) break
    const pos = match.index
    while (fenceIdx < fences.length && fences[fenceIdx][1] <= pos) fenceIdx++
    if (fenceIdx < fences.length && pos >= fences[fenceIdx][0] && pos < fences[fenceIdx][1]) continue

    const isClose = match[0].startsWith('</')
    const tag = match[1].toLowerCase()
    if (tag === 'details') openDetails += isClose ? -1 : 1
    else openSummary += isClose ? -1 : 1
  }

  if (openDetails <= 0 && openSummary <= 0) return raw

  let suffix = ''
  if (openSummary > 0) suffix += '</summary>'.repeat(openSummary)
  if (openDetails > 0) suffix += '</details>'.repeat(openDetails)
  return raw + suffix
}

function formatContentPieces(raw: string, isStreaming: boolean, skipFormattingHealing = false): ContentPiece[] {
  if (!raw) return []

  const { content: rawWithoutEmbeds, embeds } = extractTrustedYouTubeEmbeds(raw)
  const { content, islands } = extractHtmlIslands(rawWithoutEmbeds, isStreaming)

  if (islands.length === 0 && embeds.length === 0) {
    return [{ type: 'markup', content: sanitizeRichHtml(formatContent(rawWithoutEmbeds, skipFormattingHealing)) }]
  }

  const html = formatContent(content, skipFormattingHealing)
  const pieces: ContentPiece[] = []
  let lastIdx = 0

  for (const m of html.matchAll(SPECIAL_PIECE_RE)) {
    const before = html.slice(lastIdx, m.index!)
    if (before.trim()) pieces.push({ type: 'markup', content: sanitizeRichHtml(before) })

    const idx = parseInt(m[2], 10)
    if (m[1] === HTML_ISLAND_TOKEN && islands[idx] != null) {
      pieces.push({ type: 'island', content: sanitizeHtmlIsland(processMarkdownInIsland(islands[idx])) })
    }
    if (m[1] === YOUTUBE_EMBED_TOKEN && embeds[idx] != null) {
      pieces.push({ type: 'youtubeEmbed', embed: embeds[idx] })
    }

    lastIdx = m.index! + m[0].length
  }

  const after = html.slice(lastIdx)
  if (after.trim()) pieces.push({ type: 'markup', content: sanitizeRichHtml(after) })

  return pieces
}

function attachCodeCopyHandler(root: HTMLElement | ShadowRoot): () => void {
  const handleClick = (e: MouseEvent) => {
    const target = e.target
    if (!(target instanceof Element)) return

    const btn = target.closest('[data-code-copy]') as HTMLButtonElement | null
    if (!btn) return

    const codeBlock = btn.closest(`.${styles.codeBlock}`)
    const codeEl = codeBlock?.querySelector('code')
    if (!codeEl) return

    const text = codeEl.textContent || ''
    copyTextToClipboard(text).then(() => {
      const label = btn.querySelector('span')
      if (label) {
        label.textContent = i18n.t('messageContent.copied', { ns: 'chat' })
        btn.classList.add(styles.codeCopied)
        setTimeout(() => {
          label.textContent = i18n.t('messageContent.copy', { ns: 'chat' })
          btn.classList.remove(styles.codeCopied)
        }, 2000)
      }
    }).catch((err) => {
      console.error('[MessageContent] Copy failed:', err)
    })
  }

  root.addEventListener('click', handleClick)
  return () => root.removeEventListener('click', handleClick)
}

function notifyMessageContentLayout(el: HTMLElement): void {
  // One dispatch is enough. TanStack's ResizeObserver (on the row) plus the
  // load/error listeners below already catch later size changes. The previous
  // immediate + 2x rAF triple dispatch fired ~3 events for every shadow-DOM
  // mutation/row mount and caused a measurement storm during scroll/streaming.
  dispatchMessageContentLayout(el)
}

export function IsolatedHtml({ html, isStreaming }: { html: string; isStreaming: boolean }) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const shadow = el.shadowRoot ?? el.attachShadow({ mode: 'open' })
    clearChatFindHighlights(shadow)
    const next = createMessageHtmlTree(`<style data-lumi-island-image-sizing>${ISLAND_IMAGE_RESERVATION_CSS}</style><style data-lumi-island-base>${ISLAND_BASE_CSS}</style>${html}`)
    for (const actionEl of next.querySelectorAll<HTMLElement>('[data-lumiverse-regex-action]')) {
      actionEl.style.cursor = 'pointer'
    }
    if (
      el.classList.contains('not-prose')
      || el.classList.contains('not-island-prose')
      || next.querySelector('.not-prose, .not-island-prose')
    ) {
      next.querySelector('style[data-lumi-island-base]')?.remove()
    }
    reconcileMessageHtml(shadow, next)
    notifyMessageContentLayout(el)
  }, [html])

  useLayoutEffect(() => {
    const el = ref.current
    const shadow = el?.shadowRoot
    if (!el || !shadow) return

    let pendingRaf = 0
    const scheduleLayoutNotify = () => {
      if (pendingRaf) return
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = 0
        notifyMessageContentLayout(el)
      })
    }

    let resizeObserver: ResizeObserver | null = null
    let mutationObserver: MutationObserver | null = null
    if (isStreaming) {
      resizeObserver = new ResizeObserver(scheduleLayoutNotify)
      resizeObserver.observe(el)

      mutationObserver = new MutationObserver(scheduleLayoutNotify)
      mutationObserver.observe(shadow, { childList: true, subtree: true, attributes: true, characterData: true })
    }

    shadow.addEventListener('load', scheduleLayoutNotify, true)
    shadow.addEventListener('error', scheduleLayoutNotify, true)

    const cleanupCodeCopy = attachCodeCopyHandler(shadow)
    return () => {
      cleanupCodeCopy()
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      shadow.removeEventListener('load', scheduleLayoutNotify, true)
      shadow.removeEventListener('error', scheduleLayoutNotify, true)
      if (pendingRaf) cancelAnimationFrame(pendingRaf)
    }
  }, [isStreaming])

  return <div ref={ref} className={styles.htmlIsland} data-lumiverse-html-island />
}

const CHAT_FIND_HIGHLIGHT_ATTR = 'data-chat-find-highlight'
const CHAT_FIND_SKIP_SELECTOR = 'script,style,textarea,input,button,select,option,svg,math'

type ChatFindHighlightRoot = HTMLElement | ShadowRoot

function clearChatFindHighlights(root: ChatFindHighlightRoot): boolean {
  const matches = root.querySelectorAll<HTMLElement>(`mark[${CHAT_FIND_HIGHLIGHT_ATTR}]`)
  if (matches.length === 0) return false

  for (const match of matches) {
    const parent = match.parentNode
    if (!parent) continue
    parent.replaceChild(document.createTextNode(match.textContent ?? ''), match)
    if (parent instanceof Element) parent.normalize()
  }

  return true
}

function highlightChatFindMatches(root: ChatFindHighlightRoot, query: string): boolean {
  const normalizedQuery = query.trim()
  if (!normalizedQuery) return false

  const escapedQuery = normalizedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matcher = new RegExp(escapedQuery, 'giu')
  const textNodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!node.nodeValue || !parent) return NodeFilter.FILTER_REJECT
      if (parent.closest(`mark[${CHAT_FIND_HIGHLIGHT_ATTR}]`)) return NodeFilter.FILTER_REJECT
      if (parent.closest(CHAT_FIND_SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })

  while (walker.nextNode()) textNodes.push(walker.currentNode as Text)

  let changed = false
  for (const textNode of textNodes) {
    const text = textNode.nodeValue ?? ''
    matcher.lastIndex = 0
    if (!matcher.test(text)) continue

    matcher.lastIndex = 0
    const fragment = document.createDocumentFragment()
    let cursor = 0
    let match: RegExpExecArray | null

    while ((match = matcher.exec(text)) !== null) {
      if (match.index > cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.index)))
      }

      const mark = document.createElement('mark')
      mark.className = styles.findMatch
      mark.setAttribute(CHAT_FIND_HIGHLIGHT_ATTR, '')
      // CSS modules do not cross into an HTML island's shadow root. Keep the
      // same visual treatment there with inherited theme variables.
      if (root instanceof ShadowRoot) {
        mark.style.background = 'color-mix(in srgb, var(--lumiverse-warning, #f5b942) 58%, transparent)'
        mark.style.color = 'inherit'
        mark.style.borderRadius = '2px'
        mark.style.padding = '0 1px'
      }
      mark.textContent = match[0]
      fragment.appendChild(mark)

      cursor = match.index + match[0].length
      if (match[0].length === 0) break
    }

    if (cursor < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(cursor)))
    }

    textNode.parentNode?.replaceChild(fragment, textNode)
    changed = true
  }

  return changed
}

function getChatFindHighlightRoots(container: HTMLElement): ChatFindHighlightRoot[] {
  const roots: ChatFindHighlightRoot[] = [container]
  for (const island of container.querySelectorAll<HTMLElement>('[data-lumiverse-html-island]')) {
    if (island.shadowRoot) roots.push(island.shadowRoot)
  }
  return roots
}

function hasInlineHtmlCardStyleCount(html: string): boolean {
  const inlineStyleRe = /\bstyle\s*=/gi
  for (let count = 0; inlineStyleRe.exec(html); count++) {
    if (count + 1 >= INLINE_HTML_CARD_STYLE_THRESHOLD) return true
  }
  return false
}

/**
 * Keep the legacy visual breathing room for heavily inline-styled cards without
 * moving the card into a shadow root. Counts are accumulated bottom-up and
 * capped at the threshold, so both discovery and wrapping stay linear even for
 * deeply nested or very long messages.
 */
function restoreInlineHtmlCardSpacing(root: HTMLElement, html: string): void {
  root.classList.remove(styles.inlineHtmlCard)
  root.removeAttribute(INLINE_HTML_CARD_ATTR)
  if (!hasInlineHtmlCardStyleCount(html)) return

  const elements = Array.from(root.querySelectorAll('*'))
  const styleCounts = new Map<Element, number>()

  for (let i = elements.length - 1; i >= 0; i--) {
    const element = elements[i]
    let count = element.hasAttribute('style') ? 1 : 0
    for (const child of element.children) {
      count += styleCounts.get(child) ?? 0
      if (count >= INLINE_HTML_CARD_STYLE_THRESHOLD) break
    }
    styleCounts.set(element, Math.min(count, INLINE_HTML_CARD_STYLE_THRESHOLD))
  }

  const insideCard = new Map<Element, boolean>()
  const cards: Element[] = []
  for (const element of elements) {
    const parent = element.parentElement
    const parentInsideCard = parent !== null
      && parent !== root
      && (insideCard.get(parent) ?? false)
    const isCard = !parentInsideCard
      && !element.hasAttribute('data-no-island')
      && INLINE_HTML_CARD_TAGS.has(element.localName)
      && (styleCounts.get(element) ?? 0) >= INLINE_HTML_CARD_STYLE_THRESHOLD
    insideCard.set(element, parentInsideCard || isCard)
    if (isCard) cards.push(element)
  }

  if (
    cards.length === 1
    && cards[0].parentElement === root
    && Array.from(root.childNodes).every((node) => (
      node === cards[0]
      || node.nodeType === Node.COMMENT_NODE
      || (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim())
    ))
  ) {
    root.classList.add(styles.inlineHtmlCard)
    root.setAttribute(INLINE_HTML_CARD_ATTR, '')
    return
  }

  for (const card of cards) {
    const parent = card.parentNode
    if (!parent) continue
    const shell = root.ownerDocument.createElement('div')
    shell.className = styles.inlineHtmlCard
    shell.setAttribute(INLINE_HTML_CARD_ATTR, '')
    parent.insertBefore(shell, card)
    shell.appendChild(card)
  }
}

/**
 * Update only changed DOM nodes so streamed text leaves media and animation
 * containers connected, including their browser-managed interaction state.
 */
export function ProseHtml({ html, className, skipInlineCardWrapping = false }: { html: string; className?: string; skipInlineCardWrapping?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const lastHtmlRef = useRef<string | null>(null)
  const lastWrappingRef = useRef<boolean | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (lastHtmlRef.current === html && lastWrappingRef.current === skipInlineCardWrapping) return

    clearChatFindHighlights(el)
    const next = createMessageHtmlTree(html)
    if (!skipInlineCardWrapping) restoreInlineHtmlCardSpacing(next, html)
    reconcileMessageHtml(el, next)
    el.classList.toggle(styles.inlineHtmlCard, next.classList.contains(styles.inlineHtmlCard))
    el.toggleAttribute(INLINE_HTML_CARD_ATTR, next.hasAttribute(INLINE_HTML_CARD_ATTR))
    lastHtmlRef.current = html
    lastWrappingRef.current = skipInlineCardWrapping
    notifyMessageContentLayout(el)
  }, [html, skipInlineCardWrapping])

  return <div ref={ref} className={className} />
}
function TrustedYouTubeEmbed({ embed }: { embed: TrustedYouTubeEmbed }) {
  return (
    <div className={styles.youtubeEmbedWrap}>
      <iframe
        className={styles.youtubeEmbed}
        src={embed.src}
        title={embed.title}
        loading="lazy"
        referrerPolicy="strict-origin-when-cross-origin"
        allow="fullscreen; accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
      />
    </div>
  )
}

// Risu <img="AssetName"> tag pattern — resolved at display time using character's asset map
const RISU_IMG_TAG_RE = /<img="([^"]+)">/gi

/** Strip path prefix and file extension to get the asset stem. */
function assetStem(name: string): string {
  const base = name.split('/').pop() || name
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Look up an asset reference in the map — tries exact, then stem. Handles embeded:// URIs. */
function resolveAssetId(src: string, assetMap: Record<string, string>): string | undefined {
  const galleryImageId = resolveGalleryImageId(src, assetMap)
  if (galleryImageId) return galleryImageId
  // Strip Risu embeded:// prefix
  const cleaned = src.startsWith('embeded://') ? src.slice('embeded://'.length) : src
  return assetMap[cleaned] ?? assetMap[assetStem(cleaned)]
}

/** Resolve Risu <img="AssetName"> tags to rendered image markdown using the character's stored asset map. */
function resolveRisuAssetTags(text: string, assetMap: Record<string, string>): string {
  if (!text.includes('<img="')) return text
  RISU_IMG_TAG_RE.lastIndex = 0
  return text.replace(RISU_IMG_TAG_RE, (match, assetName: string) => {
    const imageId = resolveAssetId(assetName, assetMap)
    if (imageId) return `\n\n![${assetName.replace(/[[\]]/g, '')}](/api/v1/images/${imageId})\n\n`
    return match
  })
}

/** Resolve standard <img src="AssetName"> tags where src is an unresolved asset reference.
 *  Unresolved asset refs are converted to markdown images so they go through the same
 *  custom renderer (proseImageWrap, lightbox) as Risu <img="..."> tags.
 *  Already-resolved URLs (absolute paths, http, data:) are left as raw HTML. */
export function resolveImgSrcAssetTags(text: string, assetMap: Record<string, string>): string {
  // Gallery sources retain their original HTML tag so display-regex styling
  // and wrapper behavior survive. Other legacy asset references continue to
  // use the standard Markdown image renderer below.
  text = resolveGalleryImageSourcesInHtml(text, assetMap)
  return replaceHtmlImageSources(text, 'asset', (match, _before, _quote, src) => {
    // Skip already-resolved URLs — these are valid img tags that should render as-is
    if (/^(?:https?:\/\/|\/|data:)/i.test(src)) return match
    const imageId = resolveAssetId(src, assetMap)
    if (imageId) {
      const alt = src.replace(/[[\]]/g, '')
      return `\n\n![${alt}](/api/v1/images/${imageId})\n\n`
    }
    return match
  })
}

/** Resolve markdown ![alt](src) images where src is an unresolved asset reference.
 *  Handles the common AI-generated pattern of referencing Risu assets by relative
 *  filename (including extensions like .webp/.png/.jpg). Already-resolved URLs are
 *  left as-is. Strips a trailing markdown title ("...") before lookup. */
export function resolveMarkdownImgTags(text: string, assetMap: Record<string, string>): string {
  let copied = 0
  let cursor = 0
  const output: string[] = []
  while ((cursor = text.indexOf('![', cursor)) !== -1) {
    const labelEnd = text.indexOf(']', cursor + 2)
    if (labelEnd === -1) break
    if (text[labelEnd + 1] !== '(') { cursor = labelEnd + 1; continue }
    const sourceEnd = text.indexOf(')', labelEnd + 2)
    if (sourceEnd === -1) break
    if (sourceEnd === labelEnd + 2) { cursor = labelEnd + 1; continue }
    const rawSrc = text.slice(labelEnd + 2, sourceEnd)
    const src = rawSrc.trim().replace(/(?<!\s)\s+["'][^"']*["']\s*$/, '').trim().replace(/^<([^>]+)>$/, '$1')
    if (src && !/^(?:https?:\/\/|\/|data:)/i.test(src)) {
      const imageId = resolveAssetId(src, assetMap)
      if (imageId) {
        const alt = text.slice(cursor + 2, labelEnd)
        output.push(text.slice(copied, cursor), `![${alt}](/api/v1/images/${imageId})`)
        copied = sourceEnd + 1
      }
    }
    cursor = sourceEnd + 1
  }
  return output.length ? output.join('') + text.slice(copied) : text
}

export default function MessageContent({
  content,
  isUser,
  userName,
  isStreaming = false,
  messageId,
  swipeIndex,
  tagDisplaySwipeIndex,
  presetContext,
  chatId,
  depth = 0,
  characterNameOverride,
  risuAssetMapOverride,
  disableInterceptors = false,
  readOnly = false,
  findQuery = '',
}: MessageContentProps) {
  const { t } = useTranslation('chat')
  const getFormattingSnapshot = useCallback(() => shouldSkipFormattingHealing(chatId), [chatId])
  const skipFormattingHealing = useSyncExternalStore(subscribeDisplayFormatting, getFormattingSnapshot, getFormattingSnapshot)
  const getWrappingSnapshot = useCallback(() => shouldSkipInlineCardWrapping(chatId), [chatId])
  const skipInlineCardWrapping = useSyncExternalStore(subscribeDisplayFormatting, getWrappingSnapshot, getWrappingSnapshot)
  const chatImageSize = useStore((s) => s.chatImageSize ?? 'default')
  const chatImageAlignment = useStore((s) => s.chatImageAlignment ?? 'left')
  const targets = useStore(s => s.chatImageTargets ?? DEFAULT_CHAT_IMAGE_TARGETS)
  const imageTargets = [targets.markdown && 'markdown', targets.html && 'html'].filter(Boolean).join(' ')
  const imagePresentation = !!imageTargets && !!chatId && !!messageId && (chatImageSize !== 'default' || chatImageAlignment !== 'left')
  const imageSize = imagePresentation && chatImageSize !== 'default' ? chatImageSize : undefined
  const activeCharacterId = useStore((s) => s.activeCharacterId)
  const configuredRegexScripts = useStore((s) => s.regexScripts)
  const actionUsage = useStore((s) => {
    if (!messageId) return undefined
    return s.messages.find((message) => message.id === messageId)?.extra?.associative_regex_action_usage
  })
  const regexActionsSuperseded = useStore((s) => (
    !isUser && hasImmediateUserReply(s.messages, messageId)
  ))
  const characters = useStore((s) => s.characters)
  const isGroupChat = useStore((s) => s.isGroupChat)
  const groupCharacterIds = useStore((s) => s.groupCharacterIds)

  const fallbackCharName = useMemo(
    () => characters.find((c) => c.id === activeCharacterId)?.name ?? t('assistantFallback'),
    [characters, activeCharacterId, t],
  )
  const charName = characterNameOverride?.trim() || fallbackCharName

  // Merge Risu asset maps from active character (and all group members in group chats)
  const risuAssetMap = useMemo(() => {
    if (risuAssetMapOverride !== undefined) return risuAssetMapOverride

    const charIds = isGroupChat && groupCharacterIds.length > 0
      ? groupCharacterIds
      : activeCharacterId ? [activeCharacterId] : []
    let merged: Record<string, string> | null = null
    for (const id of charIds) {
      const map = characters.find((c) => c.id === id)?.extensions?.risu_asset_map
      if (map && typeof map === 'object') {
        if (!merged) merged = { ...map }
        else Object.assign(merged, map)
      }
    }
    return merged
  }, [risuAssetMapOverride, characters, activeCharacterId, isGroupChat, groupCharacterIds])

  const interceptorRegistryVersion = useSyncExternalStore(
    subscribeTagInterceptorRegistry,
    getTagInterceptorRegistryVersion,
    getTagInterceptorRegistryVersion,
  )
  const deliveredTagInterceptsRef = useRef(new Set<string>())
  const interceptedMessageTags = useMemo(
    () => {
      // interceptorRegistryVersion is the external-store invalidation trigger.
      void interceptorRegistryVersion
      return disableInterceptors || readOnly
        ? { content, intercepts: [] }
        : stripMessageTags(content, { messageId, chatId, isUser, isStreaming, swipeIndex: tagDisplaySwipeIndex ?? swipeIndex })
    },
    [content, messageId, chatId, isUser, isStreaming, swipeIndex, tagDisplaySwipeIndex, interceptorRegistryVersion, disableInterceptors, readOnly],
  )

  useLayoutEffect(() => {
    if (disableInterceptors || readOnly || interceptedMessageTags.intercepts.length === 0) return
    dispatchMessageTagIntercepts(interceptedMessageTags.intercepts, deliveredTagInterceptsRef.current)
  }, [interceptedMessageTags.intercepts, disableInterceptors, readOnly])

  const interceptorCleanedContent = interceptedMessageTags.content

  const macroCtx = useMemo(() => ({ charName, userName }), [charName, userName])
  const preprocessOpts = useMemo(
    () => (messageId
      ? { messageId, chatId, swipeIndex, presetContext, role: (isUser ? 'user' : 'assistant') as 'user' | 'assistant' }
      : undefined),
    [messageId, chatId, swipeIndex, presetContext, isUser],
  )
  const { content: regexAppliedContent, pending: displayPending, scripts: routedRegexScripts } = useDisplayRegexState(
    interceptorCleanedContent, isUser, depth, macroCtx, preprocessOpts, isStreaming,
  )
  const regexScripts = routedRegexScripts ?? configuredRegexScripts

  const risuResolvedContent = useMemo(
    () => {
      if (!risuAssetMap) return regexAppliedContent
      let resolved = resolveRisuAssetTags(regexAppliedContent, risuAssetMap)
      resolved = resolveImgSrcAssetTags(resolved, risuAssetMap)
      resolved = resolveMarkdownImgTags(resolved, risuAssetMap)
      return resolved
    },
    [regexAppliedContent, risuAssetMap],
  )

  const resolvedContent = useMemo(
    () => resolveDisplayMacros(risuResolvedContent, { charName, userName }),
    [risuResolvedContent, charName, userName],
  )
  const deferredResolvedContent = useDeferredValue(resolvedContent)
  // Cold rows already reserve their estimated height in MessageList. Do not
  // parse/mount provisional Markdown or HTML that will immediately be replaced:
  // apart from the extra work, WebKit can briefly rasterize that source while
  // the row's visibility and measured position are being committed.
  const renderContent = isStreaming
    ? balanceStreamingDetails(deferredResolvedContent)
    : displayPending ? '' : resolvedContent
  const previousRenderContentRef = useRef<string | null>(null)
  const previousDisplayPendingRef = useRef(displayPending)
  const blocks = useMemo(() => parseOOC(renderContent), [renderContent])
  const oocEnabled = useStore((s) => s.oocEnabled)
  const lumiaOOCStyle = useStore((s) => s.lumiaOOCStyle)
  const longMessageCollapseEnabled = useStore((s) => s.longMessageCollapseEnabled)
  const longMessageCollapseUserMessages = useStore((s) => s.longMessageCollapseUserMessages)
  const longMessageCollapsePreset = useStore((s) => s.longMessageCollapsePreset)
  const longMessageCollapseCustomHeight = useStore((s) => s.longMessageCollapseCustomHeight)
  const longMessageCollapseDepth = useStore((s) => s.longMessageCollapseDepth)
  const expansionKey = chatId && messageId ? longMessageExpansionKey(chatId, messageId) : null
  const longMessageExpanded = useStore((s) => (
    expansionKey ? s.expandedLongMessageKeys.includes(expansionKey) : false
  ))
  const setLongMessageExpanded = useStore((s) => s.setLongMessageExpanded)
  const longMessageEligible = isLongMessageCollapseEligible({
    enabled: longMessageCollapseEnabled && !readOnly,
    includeUserMessages: longMessageCollapseUserMessages,
    isUser,
    depth,
    collapseDepth: longMessageCollapseDepth,
    chatId,
    messageId,
  })
  const longMessageMaxHeight = getLongMessageCollapseHeight(
    longMessageCollapsePreset,
    longMessageCollapseCustomHeight,
  )
  const containerRef = useRef<HTMLDivElement>(null)
  const contentBodyRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!interceptedMessageTags.intercepts.some(({ interceptor }) => interceptor.options.displaySlot)) return
    const container = containerRef.current
    if (!container) return
    // Streaming status is live presentation state, not display-preprocess input.
    // Putting it in the source would invalidate the finalization cache and
    // briefly unmount the slot (including its shadow root) when streaming ends.
    const roots: Array<HTMLElement | ShadowRoot> = [container]
    for (const island of container.querySelectorAll<HTMLElement>('[data-lumiverse-html-island]')) {
      if (island.shadowRoot) roots.push(island.shadowRoot)
    }
    for (const root of roots) {
      for (const slot of root.querySelectorAll<HTMLElement>('[data-spindle-tag-display]')) {
        const streaming = String(isStreaming)
        if (slot.dataset.spindleTagStreaming !== streaming) slot.dataset.spindleTagStreaming = streaming
      }
    }
  }, [interceptedMessageTags.intercepts, renderContent, isStreaming])

  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [regexSelectionVersion, setRegexSelectionVersion] = useState(0)
  const [longMessageOverflowing, setLongMessageOverflowing] = useState(false)

  const measureLongMessageOverflow = useCallback(() => {
    const body = contentBodyRef.current
    const next = longMessageEligible
      && !!body
      && isLongMessageOverflowing(Math.max(body.scrollHeight, body.offsetHeight), longMessageMaxHeight)
    setLongMessageOverflowing((current) => current === next ? current : next)
  }, [longMessageEligible, longMessageMaxHeight])

  useEffect(() => {
    const refresh = () => setRegexSelectionVersion((version) => version + 1)
    window.addEventListener(REGEX_SELECTIONS_CHANGED_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(REGEX_SELECTIONS_CHANGED_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])

  // Regex macro resolution and tag-interceptor registration can replace an
  // already-mounted message after the user has scrolled away from the tail.
  // Mark that reflow before ResizeObserver delivers the row's new height so
  // the virtual list can preserve the viewport independently of its stale
  // scrollDirection value. Initial mounts deliberately remain unmarked.
  useLayoutEffect(() => {
    const previous = previousRenderContentRef.current
    const pendingChanged = previousDisplayPendingRef.current !== displayPending
    const displayReady = pendingChanged && !displayPending && !isStreaming
    previousRenderContentRef.current = renderContent
    previousDisplayPendingRef.current = displayPending
    if (previous === null || (previous === renderContent && !pendingChanged)) return

    const container = containerRef.current
    if (!container) return
    dispatchMessageContentLayout(container, { preserveScrollAnchor: true, displayReady })
  }, [renderContent, displayPending, isStreaming])

  const handleLightboxClose = useCallback(() => setLightboxSrc(null), [])

  // Attach click handler for images with data-lightbox
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handleClick = (e: MouseEvent) => {
      if (e.composedPath().some((node) => node instanceof Element && node.hasAttribute('data-lumiverse-regex-action'))) return
      const img = (e.target as HTMLElement).closest('img[data-lightbox], .prose img') as HTMLImageElement | null
      if (img?.src) setLightboxSrc(img.src)
    }
    container.addEventListener('click', handleClick)
    return () => container.removeEventListener('click', handleClick)
  }, [])

  // Display-regex actions can live in ordinary prose or inside an HTML
  // island's shadow root. composedPath() finds the authored target in both.
  useEffect(() => {
    const container = containerRef.current
    if (!container || isStreaming || !chatId || readOnly) return

    const findActionTarget = (event: Event): Element | null => (
      event.composedPath().find((node): node is Element => (
        node instanceof Element && node.hasAttribute('data-lumiverse-regex-action')
      )) ?? null
    )

    type ConfiguredAction = (typeof regexScripts)[number]['actions'][number]
    type ResolvedAction = { payload: ResolvedRegexActionPayload; configured: ConfiguredAction }

    const findConfiguredAction = (payload: Partial<ResolvedRegexActionPayload>) => regexScripts
      .find((script) => script.id === payload.scriptId && !script.disabled && script.target.includes('display'))
      ?.actions.find((action) => action.id === payload.id)

    // Shared shape/config validation — silently ignores anything that is not
    // a well-formed, currently-configured regex action.
    const resolveConfigured = (target: Element): ResolvedAction | null => {
      const encoded = target.getAttribute('data-lumiverse-regex-action')
      if (!encoded) return null
      try {
        const payload = JSON.parse(decodeURIComponent(encoded)) as Partial<ResolvedRegexActionPayload>
        if (
          (payload.type !== 'send' && payload.type !== 'append' && payload.type !== 'effects') ||
          typeof payload.id !== 'string' || typeof payload.scriptId !== 'string' ||
          typeof payload.instanceId !== 'string' ||
          (payload.sourceInstanceId !== undefined && !isRegexActionSourceInstanceId(payload.sourceInstanceId, payload.scriptId)) ||
          typeof payload.multi_select !== 'boolean' ||
          typeof payload.cost !== 'number' || !Number.isFinite(payload.cost) || payload.cost <= 0 ||
          typeof payload.limit !== 'number' || !Number.isFinite(payload.limit) || payload.limit < 0 ||
          typeof payload.content !== 'string' || (payload.type !== 'effects' && !payload.content.trim())
        ) return null
        const configured = findConfiguredAction(payload)
        if (!configured) return null
        if (configured.type !== payload.type || configured.multi_select !== payload.multi_select ||
          configured.claim_group !== payload.claim_group) return null
        return { payload: payload as ResolvedRegexActionPayload, configured }
      } catch {
        return null
      }
    }

    const isUsedOrDisabled = (target: Element, configured: ConfiguredAction, payload: ResolvedRegexActionPayload): boolean => {
      const alreadyUsed = !!findRegexActionUsage(actionUsage, {
        instanceId: payload.instanceId,
        instanceAliases: [payload.instanceId],
        sourceInstanceId: payload.sourceInstanceId,
        actionId: payload.id,
        multiSelect: configured.multi_select,
        claimGroup: configured.claim_group,
      })
      return target.getAttribute('aria-disabled') === 'true' || alreadyUsed
    }

    const dispatchActivation = (resolved: ResolvedAction, queue: boolean): void => {
      const { payload, configured } = resolved
      dispatchRegexAction({
        id: payload.id,
        type: payload.type,
        multi_select: configured.multi_select,
        cost: payload.cost,
        limit: payload.limit,
        title: typeof payload.title === 'string' ? payload.title : '',
        subtitle: typeof payload.subtitle === 'string' ? payload.subtitle : '',
        content: payload.content,
        scriptId: payload.scriptId,
        instanceId: payload.instanceId,
        sourceInstanceId: payload.sourceInstanceId,
        chatId,
        messageId,
        ...(configured.effects?.length ? { effects: configured.effects } : {}),
        actionSignature: regexActionSignature(payload),
        ...(queue ? { queue: true } : {}),
      })
    }

    // Ctrl/cmd-click or right-click queues the action content into the
    // composer instead of claiming and sending it, so the user can build on
    // top of it. Plain clicks and keyboard activation keep sending.
    const queueIntent = (event: MouseEvent | KeyboardEvent): boolean => (
      event instanceof MouseEvent && (event.type === 'contextmenu' || event.ctrlKey || event.metaKey)
    )

    // Touch/pen long-press produces the same queue activation. The
    // controller suppresses the synthetic click (and any synthesized
    // contextmenu) that follow the hold, so the gesture queues exactly once.
    const longPress = attachRegexActionLongPress({
      container,
      findTarget: findActionTarget,
      isQueueable: (target) => {
        const resolved = resolveConfigured(target)
        if (!resolved) return false
        const { payload, configured } = resolved
        if (configured.multi_select || payload.type !== 'send') return false
        if (regexActionsSuperseded) return false
        if (isUser && configured.effects?.length) return false
        return !isUsedOrDisabled(target, configured, payload)
      },
      onQueue: (target) => {
        const resolved = resolveConfigured(target)
        if (!resolved) return
        dispatchActivation(resolved, true)
      },
    })

    const activate = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return
      const target = findActionTarget(event)
      if (!target) return
      if (longPress.shouldSuppressEvent(event, target)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const resolved = resolveConfigured(target)
      if (!resolved) return
      const { payload, configured } = resolved
      if (regexActionsSuperseded) {
        event.preventDefault()
        event.stopPropagation()
        toast.info(t('toast.regexActionExpired'))
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (isUser && configured.effects?.length) {
        toast.info(t('toast.regexActionAssistantOnly'))
        return
      }
      if (isUsedOrDisabled(target, configured, payload)) {
        toast.info(t('toast.regexActionAlreadyUsed'))
        return
      }
      dispatchActivation(resolved, queueIntent(event))
    }

    container.addEventListener('click', activate)
    container.addEventListener('keydown', activate)
    container.addEventListener('contextmenu', activate)
    return () => {
      container.removeEventListener('click', activate)
      container.removeEventListener('keydown', activate)
      container.removeEventListener('contextmenu', activate)
      longPress.destroy()
    }
  }, [chatId, messageId, isUser, isStreaming, regexScripts, actionUsage, regexActionsSuperseded, t, regexSelectionVersion, readOnly])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const elements: Element[] = Array.from(container.querySelectorAll('[data-lumiverse-regex-action]'))
    for (const island of container.querySelectorAll<HTMLElement>('[data-lumiverse-html-island]')) {
      if (island.shadowRoot) {
        elements.push(...Array.from(island.shadowRoot.querySelectorAll('[data-lumiverse-regex-action]')))
      }
    }
    for (const element of elements) {
      const encoded = element.getAttribute('data-lumiverse-regex-action')
      if (!encoded) continue
      try {
        const payload = JSON.parse(decodeURIComponent(encoded)) as Partial<ResolvedRegexActionPayload>
        if (
          !payload.instanceId || !payload.id || !payload.scriptId ||
          (payload.sourceInstanceId !== undefined && !isRegexActionSourceInstanceId(payload.sourceInstanceId, payload.scriptId)) ||
          (payload.type !== 'send' && payload.type !== 'append' && payload.type !== 'effects') ||
          typeof payload.cost !== 'number' || typeof payload.limit !== 'number'
        ) continue
        const configured = regexScripts
          .find((script) => script.id === payload.scriptId)
          ?.actions.find((action) => action.id === payload.id)
        if (!configured) continue
        const used = !!findRegexActionUsage(actionUsage, {
          instanceId: payload.instanceId,
          instanceAliases: [payload.instanceId],
          sourceInstanceId: payload.sourceInstanceId,
          actionId: payload.id,
          multiSelect: configured.multi_select,
          claimGroup: configured.claim_group,
        })
        const activation: RegexActionActivation = {
          id: payload.id,
          type: payload.type,
          multi_select: configured.multi_select,
          cost: payload.cost,
          limit: payload.limit,
          title: typeof payload.title === 'string' ? payload.title : '',
          subtitle: typeof payload.subtitle === 'string' ? payload.subtitle : '',
          content: typeof payload.content === 'string' ? payload.content : '',
          scriptId: payload.scriptId,
          instanceId: payload.instanceId,
          sourceInstanceId: payload.sourceInstanceId,
          chatId: chatId || '',
          messageId,
        }
        const selected = configured.multi_select && !!chatId && isRegexSelectionPending(activation)
        const budgetBlocked = configured.multi_select && !selected && payload.limit > 0 && (
          getRegexBlockSelectionCost(activation) + payload.cost > payload.limit
        )
        element.toggleAttribute('data-lumiverse-regex-action-selected', selected)
        element.toggleAttribute('data-lumiverse-regex-action-budget-blocked', budgetBlocked)
        if (configured.multi_select) element.setAttribute('aria-pressed', selected ? 'true' : 'false')
        else element.removeAttribute('aria-pressed')
        const stateEffectBlocked = isUser && !!configured.effects?.length
        const disabled = readOnly || used || regexActionsSuperseded || stateEffectBlocked
        element.toggleAttribute('data-lumiverse-regex-action-superseded', regexActionsSuperseded)
        element.toggleAttribute('data-lumiverse-regex-action-state-blocked', stateEffectBlocked)
        if (disabled) {
          element.setAttribute('aria-disabled', 'true')
          element.toggleAttribute('data-lumiverse-regex-action-used', used)
          element.setAttribute('tabindex', '-1')
          if (element instanceof HTMLElement || element instanceof SVGElement) {
            element.style.cursor = 'not-allowed'
            element.style.opacity = '0.55'
            element.style.filter = 'saturate(0.45)'
          }
        } else {
          element.removeAttribute('aria-disabled')
          element.removeAttribute('data-lumiverse-regex-action-used')
          element.setAttribute('tabindex', '0')
          if (element instanceof HTMLElement || element instanceof SVGElement) {
            if (budgetBlocked) {
              element.style.cursor = 'not-allowed'
              element.style.opacity = '0.55'
            } else {
              element.style.removeProperty('cursor')
              element.style.removeProperty('opacity')
            }
            element.style.removeProperty('filter')
          }
        }
        if (element instanceof HTMLElement || element instanceof SVGElement) {
          if (selected) {
            element.style.outline = '2px solid var(--lumiverse-primary)'
            element.style.outlineOffset = '2px'
          } else {
            element.style.removeProperty('outline')
            element.style.removeProperty('outline-offset')
          }
        }
      } catch {}
    }
  }, [actionUsage, regexActionsSuperseded, regexScripts, renderContent, regexSelectionVersion, chatId, isUser, messageId, readOnly])

  // Attach click handler for code copy buttons
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    return attachCodeCopyHandler(container)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const signalCollapsibleToggle = (event: Event) => {
      const details = findDetailsToggleLayoutTarget(event)
      if (details) dispatchCollapsibleToggleLayoutEvent(details)
    }

    const handleSummaryClickCapture = (event: MouseEvent) => {
      signalCollapsibleToggle(event)
    }

    const handleSummaryKeyDownCapture = (event: KeyboardEvent) => {
      if (!DETAILS_TOGGLE_KEYS.has(event.key)) return
      signalCollapsibleToggle(event)
    }

    // Native <details> elements toggle immediately after activation. Mark the
    // row before that happens so the virtualizer treats the resulting resize as
    // a user-controlled collapse/expand, just like the dedicated reasoning box.
    container.addEventListener('click', handleSummaryClickCapture, true)
    container.addEventListener('keydown', handleSummaryKeyDownCapture, true)

    return () => {
      container.removeEventListener('click', handleSummaryClickCapture, true)
      container.removeEventListener('keydown', handleSummaryKeyDownCapture, true)
    }
  }, [])

  const rebaseStreamingHeightRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return

    let cancelled = false
    let pendingRaf = 0
    const settleTimers: number[] = []

    const scheduleLayoutNotify = () => {
      if (cancelled || pendingRaf) return
      pendingRaf = window.requestAnimationFrame(() => {
        pendingRaf = 0
        if (cancelled) return
        measureLongMessageOverflow()
        notifyMessageContentLayout(container)
      })
    }

    const handleChildLayoutNotify = (event: Event) => {
      if (event.target === container) return
      scheduleLayoutNotify()
    }

    // MutationObserver and ResizeObserver are only needed while the message
    // content is actively changing (streaming). For finalized messages they
    // fire on incidental DOM mutations (hover states, lazy image decode
    // attribute flips, etc.) and cascade into measureElement calls that are
    // pure overhead during scroll.
    let mutationObserver: MutationObserver | null = null
    let observer: ResizeObserver | null = null
    if (isStreaming) {
      const body = contentBodyRef.current ?? container
      observer = new ResizeObserver(scheduleLayoutNotify)
      observer.observe(body)

      const extensionRoot = '[data-spindle-ext], [data-spindle-extension-root], [data-spindle-extension-id], [data-spindle-message-widget-host]'
      mutationObserver = new MutationObserver(records => {
        const removedExtension = records.some(record => record.removedNodes.length > 0 && body.contains(record.target)
          && Array.from(record.removedNodes).some(node => (
            node instanceof Element && (node.matches(extensionRoot) || node.querySelector(extensionRoot))
          )))
        // Removing an injected panel is a real size change. Rebase the lock
        // during the stream so its old height cannot linger until completion.
        if (removedExtension) rebaseStreamingHeightRef.current?.()
        scheduleLayoutNotify()
      })
      mutationObserver.observe(container, { childList: true, subtree: true, attributes: true, characterData: true })
    }

    container.addEventListener(MESSAGE_CONTENT_LAYOUT_EVENT, handleChildLayoutNotify)
    container.addEventListener('load', scheduleLayoutNotify, true)
    container.addEventListener('error', scheduleLayoutNotify, true)

    scheduleLayoutNotify()
    for (const delay of [80, 180, 420, 900]) {
      settleTimers.push(window.setTimeout(scheduleLayoutNotify, delay))
    }
    document.fonts?.ready.then(scheduleLayoutNotify).catch(() => {})

    return () => {
      cancelled = true
      observer?.disconnect()
      mutationObserver?.disconnect()
      container.removeEventListener(MESSAGE_CONTENT_LAYOUT_EVENT, handleChildLayoutNotify)
      container.removeEventListener('load', scheduleLayoutNotify, true)
      container.removeEventListener('error', scheduleLayoutNotify, true)
      if (pendingRaf) window.cancelAnimationFrame(pendingRaf)
      for (const timer of settleTimers) window.clearTimeout(timer)
    }
    // Observers are set up once per mount. DOM mutations, resizes, and child
    // layout events already notify MessageList via scheduleLayoutNotify(), so
    // re-creating observers on every renderContent change is unnecessary and
    // causes observer churn during fast streaming.
  }, [isStreaming, measureLongMessageOverflow])

  // While streaming, ratchet the content container's min-height upward so that
  // transient DOM shrinkage (unclosed tags snapping shut, image placeholders
  // collapsing, etc.) cannot make the virtualized row height oscillate. The
  // lock is applied directly to the DOM to avoid React re-render thrash.
  useLayoutEffect(() => {
    const contentBody = contentBodyRef.current
    if (!contentBody) return

    if (!isStreaming) {
      contentBody.style.minHeight = ''
      return
    }

    // offsetHeight is zoom-invariant under Lumiverse's body-level CSS zoom,
    // whereas getBoundingClientRect() would return scaled pixels and the lock
    // would be applied twice.
    let maxHeight = contentBody.offsetHeight
    let pendingRaf = 0
    contentBody.style.minHeight = `${maxHeight}px`

    rebaseStreamingHeightRef.current = () => {
      if (pendingRaf) {
        window.cancelAnimationFrame(pendingRaf)
        pendingRaf = 0
      }
      contentBody.style.minHeight = ''
      maxHeight = contentBody.offsetHeight
      contentBody.style.minHeight = `${maxHeight}px`
    }

    const updateMinHeight = () => {
      const h = contentBody.offsetHeight
      if (h > maxHeight) {
        maxHeight = h
        // The rounded layout height can exceed the observed fractional size.
        // Writing it back during resize delivery resizes this same target and
        // triggers a ResizeObserver loop error. Coalesce writes next frame,
        // retaining the largest observed height if several updates arrive.
        if (!pendingRaf) {
          pendingRaf = window.requestAnimationFrame(() => {
            pendingRaf = 0
            contentBody.style.minHeight = `${maxHeight}px`
          })
        }
      }
    }

    const observer = new ResizeObserver(updateMinHeight)
    observer.observe(contentBody)

    return () => {
      rebaseStreamingHeightRef.current = null
      observer.disconnect()
      if (pendingRaf) window.cancelAnimationFrame(pendingRaf)
    }
  }, [isStreaming])

  const { elements: renderedBlocks, islands: renderedIslands } = useMemo(() => {
    const elements: React.ReactNode[] = []
    const islands: string[] = []
    let oocIndex = 0

    const appendContentPieces = (content: string, blockIndex: number) => {
      const pieces = formatContentPieces(content, isStreaming, skipFormattingHealing)
      for (let p = 0; p < pieces.length; p++) {
        const piece = pieces[p]
        if (piece.type === 'island') {
          islands.push(piece.content)
          elements.push(<IsolatedHtml key={`${blockIndex}-island-${p}`} html={piece.content} isStreaming={isStreaming} />)
        } else if (piece.type === 'youtubeEmbed') {
          elements.push(<TrustedYouTubeEmbed key={`${blockIndex}-youtube-${p}`} embed={piece.embed} />)
        } else {
          elements.push(<ProseHtml key={`${blockIndex}-${p}`} className={styles.prose} html={piece.content} skipInlineCardWrapping={skipInlineCardWrapping} />)
        }
      }
    }

    // For IRC mode, gather ALL OOC blocks into one grouped chat room
    // rendered at the position of the last OOC block
    if (lumiaOOCStyle === 'irc' && oocEnabled) {
      const allIrcEntries: IrcEntry[] = []
      let lastOocIndex = -1

      // First pass: collect all OOC entries and find last OOC position
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].type === 'ooc') {
          allIrcEntries.push({ name: blocks[i].name || '', content: blocks[i].content })
          lastOocIndex = i
        }
      }

      // Second pass: render text blocks normally, insert grouped chat room at last OOC position
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (block.type === 'ooc') {
          // Render the grouped chat room after the last OOC block
          if (i === lastOocIndex && allIrcEntries.length > 0) {
            elements.push(
              <OOCIrcChatRoom key={`irc-${i}`} entries={allIrcEntries} />
            )
          }
          // Otherwise skip — OOC content is hidden until rendered in the grouped box
        } else {
          appendContentPieces(block.content, i)
        }
      }
    } else {
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (block.type === 'ooc') {
          if (!oocEnabled) continue
          elements.push(
            <OOCBlockComponent key={i} content={block.content} name={block.name} index={oocIndex} />
          )
          oocIndex++
        } else {
          appendContentPieces(block.content, i)
        }
      }
    }

    return { elements, islands }
  }, [blocks, oocEnabled, lumiaOOCStyle, isStreaming, skipFormattingHealing, skipInlineCardWrapping])

  const previousIslandsRef = useRef<string[]>([])
  useLayoutEffect(() => {
    const previous = previousIslandsRef.current
    previousIslandsRef.current = renderedIslands
    // A closed HTML block can now replace provisional prose and apply its own
    // layout. Rebase to that actual height, but keep ordinary token updates
    // and incomplete HTML from undoing the streaming lock.
    if (isStreaming && renderedIslands.some((island, index) => island !== previous[index])) {
      rebaseStreamingHeightRef.current?.()
    }
  }, [isStreaming, renderedIslands])

  useLayoutEffect(() => {
    measureLongMessageOverflow()
  }, [measureLongMessageOverflow, renderContent, renderedBlocks])

  const handleLongMessageToggle = useCallback(() => {
    if (!chatId || !messageId) return
    const container = containerRef.current
    dispatchCollapsibleToggleLayoutEvent(container)
    setLongMessageExpanded(chatId, messageId, !longMessageExpanded)
    window.requestAnimationFrame(() => {
      const current = containerRef.current
      if (!current) return
      measureLongMessageOverflow()
      dispatchMessageContentLayout(current)
    })
  }, [chatId, longMessageExpanded, measureLongMessageOverflow, messageId, setLongMessageExpanded])

  // Highlight rendered text nodes instead of rewriting the source Markdown or
  // sanitized HTML. This preserves formatting, display regexes, OOC layouts,
  // and isolated HTML islands while making query matches visible everywhere.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const roots = getChatFindHighlightRoots(container)
    for (const root of roots) clearChatFindHighlights(root)
    if (!findQuery.trim()) return

    let changed = false
    for (const root of roots) changed = highlightChatFindMatches(root, findQuery) || changed
    if (changed) notifyMessageContentLayout(container)

    return () => {
      let didClear = false
      for (const root of roots) didClear = clearChatFindHighlights(root) || didClear
      if (didClear) notifyMessageContentLayout(container)
    }
  }, [findQuery, renderedBlocks])

  return (
    <>
      <div
        data-component="MessageContent"
        data-chat-image-presentation={imagePresentation || undefined}
        data-chat-image-size={imageSize}
        data-chat-image-targets={imageTargets}
        style={imagePresentation ? chatImagePresentationStyle(chatImageSize, chatImageAlignment) : undefined}
        data-display-pending={!isStreaming && displayPending || undefined}
        data-message-streaming={isStreaming || undefined}
        ref={containerRef}
        className={clsx(styles.content, isUser ? styles.contentUser : styles.contentChar)}
      >
        <div
          id={longMessageEligible ? `long-message-body-${messageId}` : undefined}
          className={clsx(
            styles.longMessageViewport,
            longMessageEligible && !longMessageExpanded && styles.longMessageViewportConstrained,
            longMessageEligible && !longMessageExpanded && longMessageOverflowing && styles.longMessageViewportOverflowing,
          )}
          style={longMessageEligible && !longMessageExpanded ? { maxHeight: longMessageMaxHeight } : undefined}
        >
          <div ref={contentBodyRef} className={styles.longMessageBody}>
            {renderedBlocks}
      {!readOnly && <SpindleMessageWidgets messageId={messageId} chatId={chatId} />}
          </div>
        </div>
        {longMessageEligible && longMessageOverflowing && (
          <button
            type="button"
            className={clsx(styles.longMessageToggle, longMessageExpanded && styles.longMessageToggleExpanded)}
            onClick={handleLongMessageToggle}
            aria-expanded={longMessageExpanded}
            aria-controls={`long-message-body-${messageId}`}
            data-long-message-toggle="true"
          >
            <span className={styles.longMessageTogglePill}>
              <span>{longMessageExpanded ? t('messageContent.showLess') : t('messageContent.readMore')}</span>
              <span className={styles.longMessageToggleIconFrame} aria-hidden="true">
                <ChevronDown className={styles.longMessageToggleIcon} size={13} strokeWidth={2.4} />
              </span>
            </span>
          </button>
        )}
      </div>
      <ImageLightbox src={lightboxSrc} onClose={handleLightboxClose} />
    </>
  )
}
