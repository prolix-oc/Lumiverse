// An adjacent bare name is also valid with repeated close flags ({{//trim}}).
const INLINE_COMMENT_OPEN = /[ \t]*\/\/(?!\/*[\w-]+[ \t]*}})/y;

/** Return the body offset of an inline comment, or -1 for any other tag. */
export function inlineCommentBodyStart(text: string, start: number): number {
  INLINE_COMMENT_OPEN.lastIndex = start;
  return INLINE_COMMENT_OPEN.test(text) ? INLINE_COMMENT_OPEN.lastIndex : -1;
}

/** Read comment boundaries without interpreting any of the body as macros. */
export function findInlineCommentClose(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "\\" && (next === "{" || next === "}")) {
      i++;
    } else if (char === "{" && next === "{") {
      depth++;
      i++;
    } else if (char === "}" && next === "}") {
      if (depth === 0) return i;
      depth--;
      i++;
    }
  }
  return text.length;
}

/**
 * Scan macro tag nesting before a candidate JSON block. If the candidate is
 * inside a comment, advance past the entire comment so its body stays opaque.
 */
export function scanMacroTags(text: string, from: number, to: number, depth: number): { depth: number; end: number } {
  let i = from;
  for (; i < to; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === "\\" && (next === "{" || next === "}")) {
      i++;
    } else if (char === "{" && next === "{") {
      const bodyStart = inlineCommentBodyStart(text, i + 2);
      if (bodyStart >= 0) {
        i = findInlineCommentClose(text, bodyStart) + 1;
        continue;
      }
      if (malformedShorthandAt(text, i, to)) return { depth: -1, end: i };
      depth++;
      i++;
    } else if (char === "}" && next === "}" && depth > 0) {
      depth--;
      i++;
    }
  }
  return { depth, end: Math.min(i, text.length) };
}

/** Match the lexer's shorthand header; an uncertain early close fails closed. */
function malformedShorthandAt(text: string, start: number, to: number): boolean {
  const header = /^[ \t]*[!?~>/#]*[ \t]*[.@$]/.exec(text.slice(start + 2, to));
  if (!header) return false;
  let pos = start + 2 + header[0].length;
  while (pos < to && /[\w-]/.test(text[pos])) {
    if (text[pos] === "-" && (text[pos + 1] === "-" || text[pos + 1] === "=")) break;
    pos++;
  }
  while (pos < to && (text[pos] === " " || text[pos] === "\t")) pos++;
  const operator = text.slice(pos, pos + 2);
  if (["+=", "-=", "||", "??", "==", "!=", ">=", "<="].includes(operator) || ["=", ">", "<"].includes(text[pos])) return false;
  if (operator === "++" || operator === "--") {
    pos += 2;
    while (pos < to && (text[pos] === " " || text[pos] === "\t")) pos++;
  }
  return pos <= to && text.slice(pos, pos + 2) !== "}}";
}
