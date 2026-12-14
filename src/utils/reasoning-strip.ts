import * as settingsSvc from "../services/settings.service";
import type { StreamChunk } from "../llm/types";
import type { SanitizeOptions } from "./content-sanitizer";

export interface ReasoningDelimiters {
  prefix: string;
  suffix: string;
}

export interface ExtractDelimitedReasoningResult {
  cleaned: string;
  reasoning: string;
}

export interface ParsedDelimitedReasoning {
  content: string;
  reasoning?: string;
}

const TRAILING_NEWLINE_RUN_RE = /(?:\n[ \t\f\v]*)+$/;
const LEADING_NEWLINE_RUN_RE = /^(?:[ \t\f\v]*\n)+/;

function countNewlines(value: string): number {
  return value.match(/\n/g)?.length ?? 0;
}

function hasVisibleText(value: string): boolean {
  return /\S/.test(value);
}

function getTrailingNewlineRunCount(value: string): number {
  const match = value.match(TRAILING_NEWLINE_RUN_RE);
  return match ? countNewlines(match[0]) : 0;
}

function joinContentAroundExtractedReasoning(before: string, after: string): string {
  const beforeMatch = before.match(TRAILING_NEWLINE_RUN_RE);
  const afterMatch = after.match(LEADING_NEWLINE_RUN_RE);

  if (!beforeMatch && !afterMatch) return before + after;

  const beforeBody = beforeMatch ? before.slice(0, before.length - beforeMatch[0].length) : before;
  const afterBody = afterMatch ? after.slice(afterMatch[0].length) : after;
  const hasVisibleBefore = hasVisibleText(beforeBody);
  const hasVisibleAfter = hasVisibleText(afterBody);

  if (beforeMatch && afterMatch) {
    const preservedNewlines =
      hasVisibleBefore && hasVisibleAfter
        ? Math.max(countNewlines(beforeMatch[0]), countNewlines(afterMatch[0]))
        : 0;
    return beforeBody + "\n".repeat(preservedNewlines) + afterBody;
  }

  if (beforeMatch && !hasVisibleAfter) {
    return beforeBody;
  }

  if (afterMatch && !hasVisibleBefore) {
    return afterBody;
  }

  return before + after;
}

function normalizeLeadingContentAfterReasoningBoundary(
  content: string,
  opts: { hasVisibleContentBefore: boolean; trailingNewlineRun: number },
): string {
  const match = content.match(LEADING_NEWLINE_RUN_RE);
  if (!match) return content;

  const remainder = content.slice(match[0].length);
  if (!opts.hasVisibleContentBefore) {
    return remainder;
  }

  if (opts.trailingNewlineRun === 0) {
    return content;
  }

  const keptNewlines = Math.max(countNewlines(match[0]) - opts.trailingNewlineRun, 0);
  return "\n".repeat(keptNewlines) + remainder;
}

export function normalizeReasoningDelimiter(value: unknown, fallback: string): string {
  return (typeof value === "string" ? value : fallback).replace(/^\n+|\n+$/g, "");
}

export function resolveReasoningDelimiters(value?: { prefix?: unknown; suffix?: unknown } | null): ReasoningDelimiters {
  return {
    prefix: normalizeReasoningDelimiter(value?.prefix, "<think>\n"),
    suffix: normalizeReasoningDelimiter(value?.suffix, "\n</think>"),
  };
}

export function hasReasoningDelimiters(delimiters: ReasoningDelimiters): boolean {
  return !!(delimiters.prefix && delimiters.suffix);
}

export function closeUnterminatedDelimitedReasoning(content: string, delimiters: ReasoningDelimiters): string {
  if (!content || !hasReasoningDelimiters(delimiters)) return content;
  const lastOpenIdx = content.lastIndexOf(delimiters.prefix);
  if (lastOpenIdx === -1) return content;
  const afterOpen = content.indexOf(delimiters.suffix, lastOpenIdx + delimiters.prefix.length);
  return afterOpen === -1 ? content + delimiters.suffix : content;
}

export function extractDelimitedReasoning(content: string, delimiters: ReasoningDelimiters): ExtractDelimitedReasoningResult {
  if (!content || !hasReasoningDelimiters(delimiters) || !content.includes(delimiters.prefix)) {
    return { cleaned: content, reasoning: "" };
  }

  let cleaned = content;
  let reasoning = "";
  let idx = cleaned.indexOf(delimiters.prefix);
  while (idx !== -1) {
    const endIdx = cleaned.indexOf(delimiters.suffix, idx + delimiters.prefix.length);
    if (endIdx !== -1) {
      reasoning += cleaned.slice(idx + delimiters.prefix.length, endIdx);
      cleaned = joinContentAroundExtractedReasoning(
        cleaned.slice(0, idx),
        cleaned.slice(endIdx + delimiters.suffix.length),
      );
    } else {
      reasoning += cleaned.slice(idx + delimiters.prefix.length);
      cleaned = joinContentAroundExtractedReasoning(cleaned.slice(0, idx), "");
      break;
    }
    idx = cleaned.indexOf(delimiters.prefix);
  }

  return { cleaned, reasoning };
}

export function separateDelimitedReasoning(
  content: string,
  existingReasoning: string | undefined,
  delimiters: ReasoningDelimiters,
  enabled: boolean,
): ParsedDelimitedReasoning {
  if (!enabled) return { content, reasoning: existingReasoning || undefined };

  const extracted = extractDelimitedReasoning(content, delimiters);
  const mergedReasoning = [existingReasoning, extracted.reasoning]
    .filter((value): value is string => !!value)
    .join("\n");

  return {
    content: extracted.cleaned,
    reasoning: mergedReasoning || undefined,
  };
}

export class GuidedReasoningStreamParser {
  private readonly enabled: boolean;
  private phase: "detecting" | "reasoning" | "content";
  private buffer = "";
  private hasVisibleContent = false;
  private trailingNewlineRun = 0;
  private pendingContentAfterReasoningBoundary = false;

  constructor(private readonly delimiters: ReasoningDelimiters, enabled: boolean) {
    this.enabled = enabled && hasReasoningDelimiters(delimiters);
    this.phase = this.enabled ? "detecting" : "content";
  }

  private trackEmittedContent(text: string): void {
    if (!text) return;

    if (hasVisibleText(text)) {
      this.hasVisibleContent = true;
    }

    const trailingRun = getTrailingNewlineRunCount(text);
    if (trailingRun > 0) {
      this.trailingNewlineRun = trailingRun;
      return;
    }

    if (hasVisibleText(text) || text.includes("\n")) {
      this.trailingNewlineRun = 0;
    }
  }

  private consumeVisibleContent(text: string): string {
    if (!text) return "";
    const normalized = this.pendingContentAfterReasoningBoundary
      ? normalizeLeadingContentAfterReasoningBoundary(text, {
          hasVisibleContentBefore: this.hasVisibleContent,
          trailingNewlineRun: this.trailingNewlineRun,
        })
      : text;
    this.pendingContentAfterReasoningBoundary = false;
    this.trackEmittedContent(normalized);
    return normalized;
  }

  push(token: string): { content: string; reasoning: string } {
    if (!token) return { content: "", reasoning: "" };
    if (!this.enabled) return { content: token, reasoning: "" };

    let chunk = this.buffer + token;
    this.buffer = "";
    let content = "";
    let reasoning = "";
    const { prefix, suffix } = this.delimiters;
    if (this.phase === "detecting") {
      const trimmed = chunk.trimStart();
      if (trimmed.length < prefix.length && prefix.startsWith(trimmed)) {
        this.buffer = chunk;
        return { content, reasoning };
      }
      if (trimmed.startsWith(prefix)) chunk = trimmed;
      this.phase = "content";
    }

    let offset = 0;
    while (offset < chunk.length) {
      const inReasoning = this.phase === "reasoning";
      const delimiter = inReasoning ? suffix : prefix;
      const boundary = chunk.indexOf(delimiter, offset);
      if (boundary !== -1) {
        const text = chunk.slice(offset, boundary);
        if (inReasoning) {
          reasoning += text;
          this.phase = "content";
          this.pendingContentAfterReasoningBoundary = true;
        } else {
          content += this.consumeVisibleContent(text);
          this.phase = "reasoning";
        }
        offset = boundary + delimiter.length;
        continue;
      }

      if (inReasoning) {
        const safeEnd = Math.max(offset, chunk.length - suffix.length + 1);
        reasoning += chunk.slice(offset, safeEnd);
        this.buffer = chunk.slice(safeEnd);
      } else {
        let partialLen = Math.min(chunk.length - offset, prefix.length - 1);
        while (partialLen > 0 && !prefix.startsWith(chunk.slice(-partialLen))) partialLen--;
        const safeEnd = chunk.length - partialLen;
        content += this.consumeVisibleContent(chunk.slice(offset, safeEnd));
        this.buffer = chunk.slice(safeEnd);
      }
      break;
    }
    return { content, reasoning };
  }

  flush(): { content: string; reasoning: string } {
    if (!this.enabled) return { content: "", reasoning: "" };

    const inReasoning = this.phase === "reasoning";
    const content = inReasoning ? "" : this.consumeVisibleContent(this.buffer);
    const reasoning = inReasoning ? this.buffer : "";
    this.buffer = "";
    this.pendingContentAfterReasoningBoundary = false;
    this.phase = "content";
    return { content, reasoning };
  }
}

export async function* wrapDelimitedReasoningStream(
  stream: AsyncGenerator<StreamChunk, void, unknown>,
  delimiters: ReasoningDelimiters,
  enabled: boolean,
): AsyncGenerator<StreamChunk, void, unknown> {
  if (!enabled || !hasReasoningDelimiters(delimiters)) {
    yield* stream;
    return;
  }

  const parser = new GuidedReasoningStreamParser(delimiters, true);
  let trailingChunk: Omit<StreamChunk, "token" | "reasoning"> | null = null;

  for await (const chunk of stream) {
    const parsed = parser.push(chunk.token || "");
    const reasoning = [parsed.reasoning, chunk.reasoning]
      .filter((value): value is string => !!value)
      .join("");

    // Native reasoning blocks are separate from tagged text; keep them next to
    // the tool calls they precede so continuations can replay them.
    if (parsed.content || reasoning || chunk.usage || chunk.tool_calls || chunk.thinking_blocks || chunk.reasoning_details) {
      yield {
        token: parsed.content,
        ...(reasoning ? { reasoning } : {}),
        ...(chunk.usage ? { usage: chunk.usage } : {}),
        ...(chunk.tool_calls ? { tool_calls: chunk.tool_calls } : {}),
        ...(chunk.thinking_blocks ? { thinking_blocks: chunk.thinking_blocks } : {}),
        ...(chunk.reasoning_details ? { reasoning_details: chunk.reasoning_details } : {}),
      };
    }

    if (chunk.finish_reason) {
      trailingChunk = {
        finish_reason: chunk.finish_reason,
        stop_details: chunk.stop_details,
        stop_sequence: chunk.stop_sequence,
      };
    }
  }

  const flushed = parser.flush();
  if (flushed.content || flushed.reasoning) {
    yield {
      token: flushed.content,
      ...(flushed.reasoning ? { reasoning: flushed.reasoning } : {}),
    };
  }

  if (trailingChunk) {
    yield {
      token: "",
      ...trailingChunk,
    };
  }
}

/**
 * Resolve the user's configured reasoning prefix/suffix so callers can strip
 * custom CoT delimiters from content before it enters chat chunks, retrieval
 * queries, or Memory Cortex. Returns undefined when the user hasn't configured
 * any reasoning settings — the default `<think>` tags are already covered by
 * `sanitizeForVectorization`.
 */
export function getReasoningStripOptions(userId: string): SanitizeOptions | undefined {
  const setting = settingsSvc.getSetting(userId, "reasoningSettings");
  const value = setting?.value as { prefix?: string; suffix?: string } | null | undefined;
  if (!value) return undefined;
  const delimiters = resolveReasoningDelimiters(value);
  if (!hasReasoningDelimiters(delimiters)) return undefined;
  return { reasoningPrefix: delimiters.prefix, reasoningSuffix: delimiters.suffix };
}
