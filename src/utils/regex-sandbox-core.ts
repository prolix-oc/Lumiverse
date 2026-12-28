import { getRegexSearchEnd, lacksRequiredRegexLiteral } from "../shared/regex-search-window";

export interface RegexReplaceRequest {
  id: string;
  op: "replace";
  pattern: string;
  flags: string;
  input: string;
  replacement: string;
}

export interface RegexTestRequest {
  id: string;
  op: "test";
  pattern: string;
  flags: string;
  input: string;
  replacement: string;
}

export interface RegexCollectRequest {
  id: string;
  op: "collect";
  pattern: string;
  flags: string;
  input: string;
  maxMatches?: number;
}

export interface RegexCaptureReplacementsRequest {
  id: string;
  op: "capture-replacements";
  pattern: string;
  flags: string;
  input: string;
  replacement: string;
}

export type RegexRequest =
  | RegexReplaceRequest
  | RegexTestRequest
  | RegexCollectRequest
  | RegexCaptureReplacementsRequest;

export interface CollectedMatch {
  fullMatch: string;
  index: number;
  groups: (string | undefined)[];
  namedGroups?: Record<string, string | undefined>;
}

export interface CaptureReplacement {
  index: number;
  matchLength: number;
  replacement: string;
}

/**
 * Apply the capture-reference syntax used by raw-mode regex scripts.
 *
 * Keep this separate from native String#replace semantics: raw mode has long
 * exposed this exact contract (notably, capture references are limited to two
 * digits and an out-of-range reference is left untouched). Callers shielding
 * data can transform each capture and opt into native replacement fallbacks.
 */
export function substituteRegexCaptures(
  template: string,
  fullMatch: string,
  groups: (string | undefined)[],
  offset: number,
  input: string,
  namedGroups?: Record<string, string | undefined>,
  options?: { transformCapture(value: string): string; nativeReplacement?: boolean },
): string {
  return substituteRegexCapturesFromArrayLike(
    template,
    fullMatch,
    groups,
    0,
    offset,
    input,
    namedGroups,
    options,
  );
}

function substituteRegexCapturesFromArrayLike(
  template: string,
  fullMatch: string,
  groups: ArrayLike<string | undefined>,
  groupOffset: number,
  offset: number,
  input: string,
  namedGroups?: Record<string, string | undefined>,
  options?: { transformCapture(value: string): string; nativeReplacement?: boolean },
): string {
  const groupCount = groups.length - groupOffset;
  const capture = (value: string) => options ? options.transformCapture(value) : value;
  return template.replace(
    /\$(?:(\$)|(&)|(`)|(')|(\d{1,2})|<([^>]*)>)/g,
    (token, dollar, amp, backtick, quote, digits, name) => {
      if (dollar !== undefined) return "$";
      if (amp !== undefined) return capture(fullMatch);
      if (backtick !== undefined) return capture(input.slice(0, offset));
      if (quote !== undefined) return capture(input.slice(offset + fullMatch.length));
      if (digits !== undefined) {
        const idx = parseInt(digits, 10);
        if (idx >= 1 && idx <= groupCount) return capture(groups[idx - 1 + groupOffset] ?? "");
        if (options?.nativeReplacement && digits.length === 2) {
          const first = parseInt(digits[0], 10);
          if (first >= 1 && first <= groupCount) return capture(groups[first - 1 + groupOffset] ?? "") + digits[1];
        }
        return token;
      }
      if (name !== undefined && namedGroups) {
        // A name defined by the pattern but absent from this match substitutes
        // empty (native String#replace semantics). Only a name the pattern does
        // not define at all is left untouched, so typos still surface.
        if (Object.prototype.hasOwnProperty.call(namedGroups, name)) return capture(namedGroups[name] ?? "");
        if (options?.nativeReplacement) return "";
        return token;
      }
      return token;
    },
  );
}

function collectMatches(input: string, re: RegExp, maxMatches = Infinity): CollectedMatch[] {
  const matches: CollectedMatch[] = [];
  if (re.global || re.sticky) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(input)) !== null) {
      if (matches.length >= maxMatches) throw new Error("Regex match limit exceeded");
      matches.push({
        fullMatch: match[0],
        index: match.index,
        groups: Array.from(match).slice(1),
        namedGroups: match.groups,
      });
      if (match[0].length === 0) re.lastIndex++;
    }
  } else {
    const match = re.exec(input);
    if (match) {
      matches.push({
        fullMatch: match[0],
        index: match.index,
        groups: Array.from(match).slice(1),
        namedGroups: match.groups,
      });
    }
  }
  return matches;
}

/**
 * Resolve capture references before crossing the worker boundary. Returning
 * only the replacement and match span avoids structured-cloning every capture
 * (often hundreds of strings per match) into the main process.
 */
function collectCaptureReplacements(
  input: string,
  re: RegExp,
  template: string,
): CaptureReplacement[] {
  const replacements: CaptureReplacement[] = [];

  const append = (match: RegExpExecArray): void => {
    replacements.push({
      index: match.index,
      matchLength: match[0].length,
      replacement: substituteRegexCapturesFromArrayLike(
        template,
        match[0],
        match,
        1,
        match.index,
        input,
        match.groups,
      ),
    });
  };

  if (re.global || re.sticky) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(input)) !== null) {
      append(match);
      if (match[0].length === 0) re.lastIndex++;
    }
  } else {
    const match = re.exec(input);
    if (match) append(match);
  }

  return replacements;
}

export function runRegexRequest(data: RegexRequest): unknown {
  const re = new RegExp(data.pattern, data.flags);
  if (lacksRequiredRegexLiteral(data.input, data.pattern, data.flags)) {
    if (data.op === "replace") return data.input;
    if (data.op === "test") return { result: data.input, matches: 0 };
    return [];
  }
  const replacement = "replacement" in data ? data.replacement : "";
  const searchEnd = getRegexSearchEnd(data.input, data.pattern, data.flags, replacement);
  const input = searchEnd === data.input.length ? data.input : data.input.slice(0, searchEnd);
  const tail = searchEnd === data.input.length ? "" : data.input.slice(searchEnd);

  if (data.op === "replace") {
    return input.replace(re, data.replacement) + tail;
  }

  if (data.op === "test") {
    let matches = 0;
    const counter = new RegExp(re.source, re.flags);
    input.replace(counter, (...args) => {
      matches++;
      return String(args[0] ?? "");
    });
    const result = input.replace(re, data.replacement) + tail;
    return { result, matches };
  }

  if (data.op === "collect") {
    return collectMatches(input, re, data.maxMatches);
  }

  if (data.op === "capture-replacements") {
    return collectCaptureReplacements(input, re, data.replacement);
  }

  throw new Error(`Unknown regex op: ${(data as { op: string }).op}`);
}
