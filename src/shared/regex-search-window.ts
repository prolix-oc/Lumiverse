const ESCAPABLE_LITERAL_CHARS = new Set("\\^$.*+?()[]{}|/");

/**
 * Find a literal at the start of a required branch or a leading positive
 * lookbehind. A lookbehind literal gates the search but cannot bound its end.
 */
export function getRequiredLeadingLiteral(pattern: string, flags: string): string | null {
  if (flags.includes("v")) return null;
  let start = pattern.startsWith("^") ? 1 : 0;
  let leadingGroups = 0;
  while (pattern[start] === "(") {
    if (pattern.startsWith("(?<=", start)) start += 4;
    else if (pattern.startsWith("(?:", start)) start += 3;
    else if (pattern[start + 1] !== "?") start++;
    else break;
    leadingGroups++;
  }
  let end = start;
  let literal = "";
  let lastAtomLength = 0;
  while (end < pattern.length) {
    const char = pattern[end]!;
    if (char === "\\") {
      const escaped = pattern[end + 1];
      if (!escaped || !ESCAPABLE_LITERAL_CHARS.has(escaped)) break;
      literal += escaped;
      lastAtomLength = escaped.length;
      end += 2;
    } else {
      if ("^$.*+?()[]{}|".includes(char)) break;
      lastAtomLength = (pattern.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
      literal += pattern.slice(end, end + lastAtomLength);
      end += lastAtomLength;
    }
  }
  // The next token may make the preceding atom optional. Drop that atom even
  // for quantifiers that turn out to require it.
  if ("*+?{".includes(pattern[end] ?? " ") && lastAtomLength > 0) {
    literal = literal.slice(0, -lastAtomLength);
  }
  if (literal.length < 4) return null;

  let depth = leadingGroups;
  let inClass = false;
  for (let index = end; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "(") depth++;
    else if (char === ")") {
      if (depth === leadingGroups) {
        leadingGroups--;
        if ("*+?{".includes(pattern[index + 1] ?? " ")) return null;
      }
      depth--;
    } else if (char === "|" && depth <= leadingGroups) {
      return null;
    }
  }
  return depth === 0 && !inClass ? literal : null;
}

/** Conservative extraction of a literal run every successful match ends with. */
export function getRequiredTerminalLiteral(pattern: string, minLength = 4): string | null {
  let suffix = "";
  let depth = 0;
  let inCharacterClass = false;

  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") {
      const escaped = pattern[i + 1];
      if (escaped === undefined) return null;
      i++;
      if (inCharacterClass) continue;
      if (ESCAPABLE_LITERAL_CHARS.has(escaped)) suffix += escaped;
      else {
        suffix = "";
        if (escaped === "k" && pattern[i + 1] === "<") {
          const close = pattern.indexOf(">", i + 2);
          if (close < 0 || !/^[\w$]+$/.test(pattern.slice(i + 2, close))) return null;
          i = close;
        } else if ((escaped === "p" || escaped === "P") && pattern[i + 1] === "{") {
          const close = pattern.indexOf("}", i + 2);
          if (close < 0 || !/^[\w=]+$/.test(pattern.slice(i + 2, close))) return null;
          i = close;
        } else if (escaped === "u" && pattern[i + 1] === "{") {
          const close = pattern.indexOf("}", i + 2);
          if (close < 0 || !/^[\da-f]+$/i.test(pattern.slice(i + 2, close))) return null;
          i = close;
        } else if (escaped === "u" && /^[\da-f]{4}$/i.test(pattern.slice(i + 1, i + 5))) i += 4;
        else if (escaped === "x" && /^[\da-f]{2}$/i.test(pattern.slice(i + 1, i + 3))) i += 2;
        else if (escaped === "c" && /[a-z]/i.test(pattern[i + 1] ?? "")) i++;
        else if (/\d/.test(escaped)) while (/\d/.test(pattern[i + 1] ?? "")) i++;
      }
      continue;
    }

    if (inCharacterClass) {
      if (char === "]") inCharacterClass = false;
      continue;
    }
    if (char === "[") {
      inCharacterClass = true;
      suffix = "";
      continue;
    }
    if (char === "(") {
      depth++;
      suffix = "";
      continue;
    }
    if (char === ")") {
      depth = Math.max(0, depth - 1);
      suffix = "";
      continue;
    }
    if (char === "|") {
      if (depth === 0) return null;
      suffix = "";
      continue;
    }
    if (".*+?^${}".includes(char)) {
      suffix = "";
      continue;
    }
    suffix += char;
  }

  return suffix.length >= minLength ? suffix : null;
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type LiteralGuard = string | RegExp;
const literalGuards = new Map<string, LiteralGuard[]>();

export function lacksRequiredRegexLiteral(input: string, pattern: string, flags: string): boolean {
  if (flags.includes("v")) return false;
  const key = `${flags}\x00${pattern}`;
  let guards = literalGuards.get(key);
  if (!guards) {
    const leading = getRequiredLeadingLiteral(pattern, flags);
    const terminal = getRequiredTerminalLiteral(pattern, 1);
    const literals = leading && terminal && leading.includes(terminal)
      ? [leading]
      : [leading, terminal].filter((literal): literal is string => literal !== null);
    guards = flags.includes("i")
      ? literals.map(literal => new RegExp(escapeRegexLiteral(literal), flags.includes("u") ? "iu" : "i"))
      : literals;
    literalGuards.set(key, guards);
    if (literalGuards.size > 512) literalGuards.delete(literalGuards.keys().next().value!);
  }
  return guards.some(guard => typeof guard === "string" ? !input.includes(guard) : !guard.test(input));
}

function lastLiteralIndex(input: string, literal: string, flags: string): number {
  if (!flags.includes("i")) return input.lastIndexOf(literal);
  // Keep case folding identical to the original expression in all Unicode modes.
  const unicodeFlag = flags.includes("v") ? "v" : flags.includes("u") ? "u" : "";
  const guard = new RegExp(escapeRegexLiteral(literal), `gi${unicodeFlag}`);
  let lastIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = guard.exec(input)) !== null) lastIndex = match.index;
  if (lastIndex < 0 || lastIndex + literal.length === input.length) return lastIndex;

  // A later occurrence can only overlap the last non-overlapping match.
  // Resume after its first character, keeping the fast scan for the prefix.
  const nextStart = (index: number) =>
    index + (unicodeFlag && (input.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
  guard.lastIndex = nextStart(lastIndex);
  while ((match = guard.exec(input)) !== null) {
    lastIndex = match.index;
    guard.lastIndex = nextStart(lastIndex);
  }
  return lastIndex;
}

/**
 * Return the last position at which this pattern can possibly finish.
 * Lookahead assertions and `$'` replacements can observe the original suffix.
 */
export function getRegexSearchEnd(
  input: string,
  pattern: string,
  flags: string,
  replacementTemplate: string,
): number {
  if (
    replacementTemplate.includes("$'") || pattern.includes("(?=") || pattern.includes("(?!")
    || (flags.includes("v") && pattern.includes("["))
  ) return input.length;
  const terminal = getRequiredTerminalLiteral(pattern);
  if (!terminal) return input.length;
  const index = lastLiteralIndex(input, terminal, flags);
  return index < 0 ? 0 : index + terminal.length;
}
