import { uuidv4 } from "../utils/uuid";
import { createHash } from "node:crypto";
import { getDb } from "../db/connection";
import { env } from "../env";
import type {
  SpindleManifest,
  SpindlePermission,
  SpindleCapability,
  ExtensionInfo,
} from "lumiverse-spindle-types";
import {
  validateIdentifier,
  isValidPermission,
  isValidCapability,
} from "lumiverse-spindle-types";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  renameSync,
  statSync,
  copyFileSync,
  cpSync,
  realpathSync,
  writeFileSync,
  opendirSync,
  lstatSync,
} from "fs";
import { join, resolve, dirname, sep, relative, extname, isAbsolute } from "path";
import { getUserExtensionPath } from "../auth/provision";
import { getFirstUserId } from "../auth/seed";
import { spawnAsync, type SpawnAsyncResult } from "./spawn-async";
import { normalizeSpindleHttpsUrl } from "./url-safety";
import { bunCmd } from "../utils/bun-cmd";
import { configuredBunExecutable } from "../runtime/bun-runtime";
import {
  assertOwnGitRepositoryPath,
  resetGitRepositoryToRemoteHead,
} from "./git-repository";
import { deriveEffectiveScope } from "./provider-registry";
import { NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";
import { validateNativeRunnerDeclarations } from "./native-runner-entry";
import { resolveSpindleStoragePath } from "./storage-path";

export type InstallScope = "operator" | "user";

/** Background RPC from a legacy operator install belongs to the instance owner. */
export function getSharedRpcDefaultUserId(installScope: unknown, installedByUserId: string | null): string | null {
  if (installScope === "user") return installedByUserId;
  if (installScope === "operator" || installScope == null) return getFirstUserId();
  return null;
}

type WidgetFrontendManifest = SpindleManifest & {
  entry_frontend_widget?: string;
};
export interface ExtensionUpdateCandidate {
  id: string;
  identifier: string;
  name: string;
  version: string;
  branch: string | null;
}

function isManagedPermission(permission: string): boolean {
  return isValidPermission(permission) || permission === "mcp_servers" || permission === "mcp_servers.create"
    || permission === "screen_capture" || permission === "screen_recording" || permission === NATIVE_RUNNER_PERMISSION;
}

type BackendSafetyCheck = {
  label: string;
  regex: RegExp;
};

type SourceSpan = { start: number; end: number };
type ScannableSource = { text: string; ignoredSpans: SourceSpan[] };

const DANGEROUS_MODULE_LABELS = new Map<string, string>([
  ["fs", "filesystem module access"],
  ["fs/promises", "filesystem module access"],
  ["node:fs", "filesystem module access"],
  ["node:fs/promises", "filesystem module access"],
  ["child_process", "subprocess module access"],
  ["node:child_process", "subprocess module access"],
  ["net", "direct socket module access"],
  ["tls", "direct socket module access"],
  ["dgram", "direct socket module access"],
  ["http", "direct socket module access"],
  ["https", "direct socket module access"],
  ["node:net", "direct socket module access"],
  ["node:tls", "direct socket module access"],
  ["node:dgram", "direct socket module access"],
  ["node:http", "direct socket module access"],
  ["node:https", "direct socket module access"],
  ["worker_threads", "worker or cluster module access"],
  ["cluster", "worker or cluster module access"],
  ["node:worker_threads", "worker or cluster module access"],
  ["node:cluster", "worker or cluster module access"],
  ["bun:sqlite", "direct SQLite module access"],
  ["node:sqlite", "direct SQLite module access"],
  ["bun", "dangerous Bun system API usage"],
  ["node-fetch", "direct fetch API usage"],
  ["undici", "direct fetch API usage"],
  ["cross-fetch", "direct fetch API usage"],
]);

const DANGEROUS_BUN_PROPERTIES = new Set(["file", "write", "spawn", "spawnSync", "serve", "connect", "listen", "fetch"]);
const DANGEROUS_PROCESS_PROPERTIES = new Set(["env", "exit", "kill", "chdir", "dlopen"]);
const FETCH_PROPERTIES = new Set(["fetch"]);
const FETCH_GLOBALS = ["globalThis", "global", "self"] as const;
const WINDOWS_SPINDLE_ASYNC_BUN_OVERRIDE = "LUMIVERSE_FORCE_SPINDLE_ASYNC_BUN";
const warnedWindowsSpindleBunFallback = new Set<string>();
const backendSafetyScanCache = new Map<string, {
  signature: string;
  blocked: string[];
}>();
const frontendSafetyScanCache = new Map<string, {
  signature: string;
  blocked: string[];
}>();

const DANGEROUS_BACKEND_CHECKS: BackendSafetyCheck[] = [
  {
    label: "filesystem module access",
    regex: /(?:from\s*["'`](?:node:)?fs(?:\/promises)?["'`]|require\s*\(\s*["'`](?:node:)?fs(?:\/promises)?["'`]\s*\)|import\s*\(\s*["'`](?:node:)?fs(?:\/promises)?["'`]\s*\))/,
  },
  {
    label: "subprocess module access",
    regex: /(?:from\s*["'`](?:node:)?child_process["'`]|require\s*\(\s*["'`](?:node:)?child_process["'`]\s*\)|import\s*\(\s*["'`](?:node:)?child_process["'`]\s*\))/,
  },
  {
    label: "direct socket module access",
    regex: /(?:from\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]|require\s*\(\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]\s*\)|import\s*\(\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]\s*\))/,
  },
  {
    label: "worker or cluster module access",
    regex: /(?:from\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]|require\s*\(\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]\s*\)|import\s*\(\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]\s*\))/,
  },
  {
    label: "direct SQLite module access",
    regex: /(?:from\s*["'`](?:bun:sqlite|node:sqlite)["'`]|require\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\)|import\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\))/,
  },
  {
    label: "dangerous Bun system API usage",
    regex: /\bBun\.(?:file|write|spawn|spawnSync|serve|connect|listen)\b/,
  },
  {
    label: "dangerous process API usage",
    regex: /\bprocess\.(?:env|exit|kill|chdir|dlopen)\b/,
  },
  {
    label: "direct fetch API usage",
    regex: /(?<![.\w$])fetch\s*(?:\?\.\s*)?\(|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*fetch\b|(?<![.\w$])fetch\s*\.\s*(?:call|apply|bind)\s*\(/,
  },
  {
    label: "direct fetch API usage",
    regex: /(?:from\s*["'`](?:node-fetch|undici|cross-fetch)["'`]|import\s*["'`](?:node-fetch|undici|cross-fetch)["'`])/,
  },
  {
    // Importing Bun exposes its immutable native fetch export, bypassing the
    // global fetch override installed by the runtime sandbox.
    label: "dangerous Bun system API usage",
    regex: /(?:from\s*["'`]bun["'`]|import\s*["'`]bun["'`])/,
  },
];

function normalizeJavaScriptForSafetyScan(content: string): string {
  try {
    return new Bun.Transpiler({ loader: "js" }).transformSync(content);
  } catch {
    return content;
  }
}

function collectIgnoredSpans(source: string): SourceSpan[] {
  const spans: SourceSpan[] = [];
  const len = source.length;
  const addSpan = (start: number, end: number) => {
    if (end > start) spans.push({ start, end });
  };

  const skipQuoted = (start: number, quote: "'" | '"', end: number): number => {
    let i = start + 1;
    while (i < end) {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === quote) {
        addSpan(start, i + 1);
        return i + 1;
      }
      i += 1;
    }
    addSpan(start, end);
    return end;
  };

  const scanTemplate = (start: number, end: number): number => {
    let i = start + 1;
    let textStart = start;
    while (i < end) {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === "`") {
        addSpan(textStart, i + 1);
        return i + 1;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        addSpan(textStart, i + 2);
        i = scanCode(i + 2, end, true);
        if (source[i] !== "}") return i;
        textStart = i;
        i += 1;
        continue;
      }
      i += 1;
    }
    addSpan(textStart, end);
    return end;
  };

  // Tokens after which a `/` starts a regex literal rather than division.
  // Conservative: only single-char operators / openers and a closed set of
  // keywords. The fallthrough is "treat as division" — false negatives in
  // regex detection just leave the existing behaviour intact (substrings
  // inside regex bodies remain scannable), so the heuristic only needs to
  // be RIGHT about value-producing tokens to avoid swallowing real code.
  const REGEX_CONTEXT_CHARS = new Set([
    "(", ",", "=", "!", "&", "|", "?", ":", ";", "{", "[", "}",
    "+", "-", "*", "%", "~", "^", "<", ">",
  ]);
  const REGEX_CONTEXT_KEYWORDS = new Set([
    "return", "typeof", "delete", "void", "throw", "new",
    "in", "of", "instanceof", "case", "do", "else", "yield", "await",
  ]);

  /**
   * Find the last non-whitespace, non-comment character before `pos` and
   * decide whether a `/` at `pos` starts a regex literal. Walks backwards
   * skipping whitespace, single-line comments (which we've already
   * registered as spans, but they don't exist yet at this scan position —
   * scanCode runs forward), and identifier characters (to detect keyword
   * tokens like `return`).
   *
   * Returns true if `pos` is regex-context, false if it's division-context.
   * Defaults to true at start-of-input (a leading `/` is a regex).
   */
  const isRegexContext = (pos: number): boolean => {
    let j = pos - 1;
    // Skip whitespace.
    while (j >= 0 && /\s/.test(source[j])) j -= 1;
    if (j < 0) return true;
    const ch = source[j];
    if (REGEX_CONTEXT_CHARS.has(ch)) return true;
    // Identifier scan — keyword or value?
    if (/[A-Za-z_$]/.test(ch)) {
      let k = j;
      while (k >= 0 && /[A-Za-z0-9_$]/.test(source[k])) k -= 1;
      const word = source.slice(k + 1, j + 1);
      if (REGEX_CONTEXT_KEYWORDS.has(word)) return true;
      return false;
    }
    // Closing `)`, `]`, `++`, `--`, etc. — value context, treat as division.
    return false;
  };

  /**
   * Scan a regex literal starting at `start` (the leading `/`). Returns the
   * index past the closing `/` and any flag characters. Respects character
   * classes (`[...]` can contain `/` literally) and `\` escapes.
   */
  const scanRegex = (start: number, end: number): number => {
    let i = start + 1;
    let inClass = false;
    while (i < end) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") {
        inClass = true;
        i += 1;
        continue;
      }
      if (ch === "]" && inClass) {
        inClass = false;
        i += 1;
        continue;
      }
      if (ch === "/" && !inClass) {
        i += 1;
        // Consume regex flags.
        while (i < end && /[dgimsuy]/.test(source[i])) i += 1;
        addSpan(start, i);
        return i;
      }
      if (ch === "\n") {
        // Unterminated regex on a single line — bail out, leave the rest
        // scannable. (Real JS would have rejected this at parse time.)
        return start + 1;
      }
      i += 1;
    }
    addSpan(start, end);
    return end;
  };

  const scanCode = (start: number, end: number, stopOnTemplateBrace = false): number => {
    let i = start;
    while (i < end) {
      if (stopOnTemplateBrace && source[i] === "}") return i;
      if (source[i] === "/" && source[i + 1] === "/") {
        const lineEnd = source.indexOf("\n", i + 2);
        const commentEnd = lineEnd === -1 ? end : lineEnd;
        addSpan(i, commentEnd);
        i = commentEnd;
        continue;
      }
      if (source[i] === "/" && source[i + 1] === "*") {
        const blockEnd = source.indexOf("*/", i + 2);
        const commentEnd = blockEnd === -1 ? end : blockEnd + 2;
        addSpan(i, commentEnd);
        i = commentEnd;
        continue;
      }
      // Regex literal — disambiguated from division by preceding-token check.
      // Bundle minifiers preserve regex literals (`/pat/flags`), and several
      // legitimate extensions inline a regex whose source string mentions
      // forbidden tokens (e.g. lumiscript's host-dispatcher security check
      // `/(?<!\.)\b(?:new\s+)?Function\s*\(/.test(t)`). Without this branch
      // the scanner reads the regex source as raw code and false-positives.
      if (source[i] === "/" && isRegexContext(i)) {
        i = scanRegex(i, end);
        continue;
      }
      if (source[i] === '"' || source[i] === "'") {
        i = skipQuoted(i, source[i] as "'" | '"', end);
        continue;
      }
      if (source[i] === "`") {
        i = scanTemplate(i, end);
        continue;
      }
      i += 1;
    }
    return i;
  };

  scanCode(0, len);
  return spans.sort((a, b) => a.start - b.start);
}

function isIgnoredIndex(index: number | undefined, spans: SourceSpan[]): boolean {
  if (index === undefined || index < 0) return false;
  for (const span of spans) {
    if (index < span.start) return false;
    if (index >= span.start && index < span.end) return true;
  }
  return false;
}

function createScannableSources(content: string): ScannableSource[] {
  const normalized = normalizeJavaScriptForSafetyScan(content);
  const texts = normalized === content ? [content] : [content, normalized];
  return texts.map((text) => ({ text, ignoredSpans: collectIgnoredSpans(text) }));
}

function matchOutsideIgnored(source: ScannableSource, regex: RegExp): RegExpMatchArray[] {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const globalRegex = new RegExp(regex.source, flags);
  const matches: RegExpMatchArray[] = [];
  for (const match of source.text.matchAll(globalRegex)) {
    if (!isIgnoredIndex(match.index, source.ignoredSpans)) matches.push(match);
  }
  return matches;
}

function decodeQuotedLiteral(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)$/.test(trimmed)) return null;
  const quote = trimmed[0];
  const body = trimmed.slice(1, -1);
  if (quote === "`") return body.replace(/\$\{[^}]*\}/g, "");
  if (quote === '"') {
    try {
      return JSON.parse(trimmed);
    } catch {
      return body;
    }
  }
  return body.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

function decodeSimpleStringExpression(raw: string): string | null {
  const trimmed = raw.trim();
  const direct = decodeQuotedLiteral(trimmed);
  if (direct !== null) return direct;

  const charCode = trimmed.match(/^String\.fromCharCode\s*\(([^)]*)\)$/);
  if (charCode) {
    const chars = charCode[1]
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((value) => Number.isInteger(value) && value >= 0 && value <= 0x10ffff);
    if (chars.length > 0) return String.fromCodePoint(...chars);
  }

  const literalParts = [...trimmed.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/g)].map((match) => {
    if (match[3] !== undefined) return match[3].replace(/\$\{[^}]*\}/g, "");
    if (match[1] !== undefined) return decodeQuotedLiteral(`"${match[1]}"`) ?? "";
    return decodeQuotedLiteral(`'${match[2]}'`) ?? "";
  });
  return literalParts.length > 0 ? literalParts.join("") : null;
}

/**
 * Resolve a dynamic `import()` / `require()` specifier ONLY when the entire
 * expression is a provably-constant string: a single string literal, a `+`
 * concatenation of string literals, or `String.fromCharCode(<int literals>)`.
 * Returns the resolved module string, or `null` if any part is non-constant
 * (template interpolation `${…}`, a variable, member/computed access, a
 * function call, etc.).
 *
 * This is deliberately STRICTER than {@link decodeSimpleStringExpression},
 * which strips `${…}` and concatenates whatever literals it can find — that
 * leniency let a specifier like `` `node:${seg}` `` decode to the harmless
 * "node:" and slip past the dangerous-module check. The import/require gate
 * must fail CLOSED: anything we cannot fully prove constant is reported as
 * "dynamic module access" and hard-blocked (there is no capability opt-in,
 * because the unresolved string could be `node:fs`, `child_process`, etc.).
 */
function resolveStaticModuleSpecifier(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // `String.fromCharCode(<int literals>)` — constant only when every argument
  // is an integer literal (a variable arg makes the whole call non-constant).
  const charCode = trimmed.match(/^String\.fromCharCode\s*\(([^)]*)\)$/);
  if (charCode) {
    const parts = charCode[1].split(",").map((p) => p.trim());
    if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) return null;
    const codes = parts.map(Number);
    if (codes.some((n) => !Number.isInteger(n) || n < 0 || n > 0x10ffff)) return null;
    return String.fromCodePoint(...codes);
  }

  // One or more string literals joined by `+`. A template literal is accepted
  // only when it contains NO `${…}` interpolation (`\$(?!\{)` allows a bare
  // `$`, but `${` ends the literal match and forces a `null` "dynamic" result).
  const LITERAL = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:[^`\\$]|\\.|\$(?!\{))*`)/;
  let rest = trimmed;
  let value = "";
  let matchedAny = false;
  while (rest) {
    const m = rest.match(LITERAL);
    if (!m) return null;
    const decoded = decodeQuotedLiteral(m[0]);
    if (decoded === null) return null;
    value += decoded;
    matchedAny = true;
    rest = rest.slice(m[0].length).replace(/^\s+/, "");
    if (!rest) break;
    // `import(spec, { with: … })` — the specifier is complete; the trailing
    // comma introduces the (static) import-attributes object, not part of it.
    if (rest[0] === ",") break;
    if (rest[0] !== "+") return null; // any non-`+` operator/token ⇒ dynamic
    rest = rest.slice(1).replace(/^\s+/, "");
    if (!rest) return null; // dangling `+`
  }
  return matchedAny ? value : null;
}

function addDynamicModuleHits(source: ScannableSource, hits: Set<string>): void {
  // Only the BARE dynamic-import operator `import(…)` and the global
  // `require(…)` are real module-load surfaces. Member calls (`x.require(…)`,
  // `ns.import(…)`) and shorthand method definitions (`require(name) { … }`)
  // are unrelated: extensions routinely ship a scripting API whose methods are
  // literally named `require`/`import` (e.g. RisuAI-compat layers). The
  // negative lookbehind `(?<![.\w$])` drops member access and identifier-
  // prefixed names; the trailing-`{` check below drops method definitions.
  // No coverage is lost — a constant dangerous specifier on ANY receiver is
  // still caught by DANGEROUS_BACKEND_CHECKS, and a dynamic `globalThis.require`
  // is caught at runtime by guardRequire (a real override, unlike `import()`).
  for (const match of matchOutsideIgnored(source, /(?<![.\w$])(?:require|import)\s*\(([^;\n]{1,300})\)/)) {
    if (match.index !== undefined) {
      const tail = source.text.slice(match.index + match[0].length);
      if (/^\s*\{/.test(tail)) continue; // `require(name) { … }` — a definition
    }
    const resolved = resolveStaticModuleSpecifier(match[1]);
    if (resolved === null) {
      // Specifier is not a provable constant — fail closed. We cannot tell
      // whether it resolves to `node:fs`, `child_process`, etc., so block it.
      hits.add("dynamic module access");
      continue;
    }
    const label = DANGEROUS_MODULE_LABELS.get(resolved);
    if (label) hits.add(label);
  }
}

function addPropertyAccessHits(
  source: ScannableSource,
  objectName: string,
  properties: Set<string>,
  label: string,
  hits: Set<string>
): void {
  const escapedObject = objectName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dotAccess = new RegExp(`\\b${escapedObject}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, "g");
  for (const match of matchOutsideIgnored(source, dotAccess)) {
    if (properties.has(match[1])) hits.add(label);
  }

  const computedAccess = new RegExp(`\\b${escapedObject}\\s*\\[([^\\]]{1,300})\\]`, "g");
  for (const match of matchOutsideIgnored(source, computedAccess)) {
    const property = decodeSimpleStringExpression(match[1]);
    if (property && properties.has(property)) hits.add(label);
  }
}

function addAliasPropertyHits(source: ScannableSource, hits: Set<string>): void {
  const aliases = new Map<string, "Bun" | "process">();
  for (const match of matchOutsideIgnored(source, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(Bun|process)\b/)) {
    aliases.set(match[1], match[2] as "Bun" | "process");
  }

  for (const [alias, aliasSource] of aliases) {
    addPropertyAccessHits(
      source,
      alias,
      aliasSource === "Bun" ? DANGEROUS_BUN_PROPERTIES : DANGEROUS_PROCESS_PROPERTIES,
      aliasSource === "Bun" ? "dangerous Bun system API usage" : "dangerous process API usage",
      hits
    );
  }
}

function addDestructuringHits(source: ScannableSource, hits: Set<string>): void {
  for (const match of matchOutsideIgnored(source, /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*Bun\b/)) {
    for (const prop of match[1].split(",")) {
      const name = prop.trim().split(/\s*:/, 1)[0]?.trim();
      if (DANGEROUS_BUN_PROPERTIES.has(name)) hits.add("dangerous Bun system API usage");
    }
  }

  for (const match of matchOutsideIgnored(source, /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*process\b/)) {
    for (const prop of match[1].split(",")) {
      const name = prop.trim().split(/\s*:/, 1)[0]?.trim();
      if (DANGEROUS_PROCESS_PROPERTIES.has(name)) hits.add("dangerous process API usage");
    }
  }
}

function addNativeFetchHits(source: ScannableSource, hits: Set<string>): void {
  for (const objectName of FETCH_GLOBALS) {
    addPropertyAccessHits(source, objectName, FETCH_PROPERTIES, "direct fetch API usage", hits);
  }

  for (const match of matchOutsideIgnored(source, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(globalThis|global|self)\b/)) {
    addPropertyAccessHits(source, match[1], FETCH_PROPERTIES, "direct fetch API usage", hits);
  }

  for (const match of matchOutsideIgnored(source, /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:globalThis|global|self)\b/)) {
    for (const prop of match[1].split(",")) {
      const name = prop.trim().split(/\s*:/, 1)[0]?.trim();
      if (name === "fetch") hits.add("direct fetch API usage");
    }
  }
}

/**
 * Maps a scanner label to the manifest-declared capability that, when
 * present, suppresses that label. Capabilities are install-time opt-ins
 * declared in `spindle.json`'s `requested_capabilities` field; the user
 * grants them on install just like `permissions`. Only labels with a
 * meaningful false-positive rate get a capability mapping — filesystem,
 * subprocess, sockets, fetch, sqlite, workers, Bun system APIs, and process APIs
 * remain hard-blocked with no opt-in available.
 */
const LABEL_TO_CAPABILITY: ReadonlyMap<string, SpindleCapability> = new Map([
  ["dynamic code execution", "dynamic_code_execution"],
  ["base64 decoding",        "base64_decode"],
]);

/**
 * Match `Function(...)` calls where the FIRST argument is an empty string
 * literal (or where the call has no arguments). Used to carve out the
 * Zod / generic feature-detect probe `try { new Function(""); … }` that
 * checks for Cloudflare-Workers-style environments without actually
 * executing any code. The body of an empty-string Function is empty —
 * the call constructs a no-op, indistinguishable from `() => {}`.
 *
 * Matches `Function()`, `Function("")`, `Function('')`, `Function(\`\`)`,
 * with whitespace tolerated.
 */
const EMPTY_FUNCTION_PROBE_RE = /\bFunction\s*\(\s*(?:""|''|``|)\s*\)/g;

function isEmptyFunctionProbe(source: ScannableSource, matchIndex: number): boolean {
  EMPTY_FUNCTION_PROBE_RE.lastIndex = 0;
  let probe: RegExpExecArray | null;
  while ((probe = EMPTY_FUNCTION_PROBE_RE.exec(source.text)) !== null) {
    // matchIndex points at the `F` of `Function(`; the probe match also
    // starts at the `F` after `\b`. So index equality is the test.
    if (probe.index === matchIndex) return true;
    if (probe.index > matchIndex) return false;
  }
  return false;
}

export function detectDangerousBackendCapabilities(
  content: string,
  declared: ReadonlySet<SpindleCapability> = new Set(),
): string[] {
  const hits = new Set<string>();
  for (const source of createScannableSources(content)) {
    for (const check of DANGEROUS_BACKEND_CHECKS) {
      if (matchOutsideIgnored(source, check.regex).length > 0) {
        hits.add(check.label);
      }
    }
    addDynamicModuleHits(source, hits);
    addPropertyAccessHits(source, "Bun", DANGEROUS_BUN_PROPERTIES, "dangerous Bun system API usage", hits);
    addPropertyAccessHits(source, "process", DANGEROUS_PROCESS_PROPERTIES, "dangerous process API usage", hits);
    addAliasPropertyHits(source, hits);
    addDestructuringHits(source, hits);
    addNativeFetchHits(source, hits);
    if (matchOutsideIgnored(source, /\bObject\.getOwnPropertyDescriptor\s*\(\s*process\s*,\s*["'`]env["'`]/).length > 0) {
      hits.add("dangerous process API usage");
    }

    // Dynamic code execution — `eval(` / `Function(`. The empty-body
    // Function probe (`new Function("")`) is excluded as a known
    // feature-detect pattern with no real execution capability.
    const dynExecMatches = matchOutsideIgnored(source, /\beval\s*\(|\bFunction\s*\(/);
    for (const match of dynExecMatches) {
      if (match.index === undefined) continue;
      const matchedText = match[0];
      if (matchedText.startsWith("Function") && isEmptyFunctionProbe(source, match.index)) continue;
      hits.add("dynamic code execution");
      break;
    }

    // Base64 decoding — `Buffer.from(..., "base64")`. Split from
    // dynamic-execution so it carries its own capability and can be
    // declared independently.
    if (matchOutsideIgnored(source, /\bBuffer\.from\s*\([^)]*["'`]base64["'`]/).length > 0) {
      hits.add("base64 decoding");
    }
  }

  if (declared.size === 0) return [...hits];
  return [...hits].filter((label) => {
    const cap = LABEL_TO_CAPABILITY.get(label);
    return cap === undefined || !declared.has(cap);
  });
}

/** Keep frontend UUID generation usable on HTTP/LAN origins. */
export function detectDangerousFrontendCapabilities(content: string): string[] {
  const escapeName = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const propertyAccess = (name: string) =>
    `\\s*(?:(?:\\?\\.|\\.)\\s*${name}\\b|(?:\\?\\.)?\\s*\\[\\s*["'\x60]${name}["'\x60]\\s*\\])`;

  for (const source of createScannableSources(content)) {
    const globals = new Set(["globalThis", "global", "self", "window"]);
    const cryptoAliases = new Set(["crypto"]);
    const namesPattern = (names: Set<string>) => `(?:${[...names].map(escapeName).join("|")})(?![\\w$])`;
    const cryptoPattern = () =>
      `(?<![.\\w$])(?:${namesPattern(cryptoAliases)}|${namesPattern(globals)}${propertyAccess("crypto")})`;

    // Follow ordinary aliases, including minified comma-separated declarations.
    // Scan both original and transpiled code so comments and escaped identifiers
    // cannot hide access, while documentation strings and regexes stay ignored.
    let changed: boolean;
    do {
      changed = false;
      for (const [names, pattern] of [
        [globals, `(?<![.\\w$])${namesPattern(globals)}`],
        [cryptoAliases, cryptoPattern()],
      ] as const) {
        const aliases = new RegExp(`(?:\\b(?:const|let|var)\\s+|,\\s*)([A-Za-z_$][\\w$]*)\\s*=\\s*${pattern}(?=\\s*[,;)]|\\s*$)`);
        for (const match of matchOutsideIgnored(source, aliases)) {
          if (!names.has(match[1])) {
            names.add(match[1]);
            changed = true;
          }
        }
      }
      const destructuredCrypto = new RegExp(`\\b(?:const|let|var)\\s*\\{\\s*crypto\\s*(?::\\s*([A-Za-z_$][\\w$]*))?\\s*\\}\\s*=\\s*${namesPattern(globals)}`);
      for (const match of matchOutsideIgnored(source, destructuredCrypto)) {
        const alias = match[1] || "crypto";
        if (!cryptoAliases.has(alias)) {
          cryptoAliases.add(alias);
          changed = true;
        }
      }
    } while (changed);

    const access = new RegExp(`${cryptoPattern()}\\s*(?:(?:\\?\\.|\\.)\\s*randomUUID\\b(?![\\w$])|(?:\\?\\.)?\\s*\\[([^\\]]{1,300})\\])`);
    for (const match of matchOutsideIgnored(source, access)) {
      if (match[1] === undefined || decodeSimpleStringExpression(match[1]) === "randomUUID") {
        return ["direct crypto.randomUUID API usage"];
      }
    }
    const destructuring = new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]+)\\}\\s*=\\s*${cryptoPattern()}`);
    for (const match of matchOutsideIgnored(source, destructuring)) {
      if (match[1].split(",").some((prop) => /^(?:randomUUID|["'\x60]randomUUID["'\x60])(?:\s*[:=]|\s*$)/.test(prop.trim()))) {
        return ["direct crypto.randomUUID API usage"];
      }
    }
  }
  return [];
}

/**
 * Normalize a manifest's `requested_capabilities` field into a Set the
 * scanner can consume. Invalid entries are dropped silently — the scanner
 * still enforces the underlying check; an invalid declaration just means
 * no opt-in.
 */
export function declaredCapabilitiesFromManifest(
  manifest: SpindleManifest,
): Set<SpindleCapability> {
  const declared = new Set<SpindleCapability>();
  const raw = manifest.requested_capabilities;
  if (!Array.isArray(raw)) return declared;
  for (const entry of raw) {
    if (typeof entry === "string" && isValidCapability(entry)) declared.add(entry);
  }
  return declared;
}

async function assertSafeBackendBundle(
  identifier: string,
  backendPath: string,
  declared: ReadonlySet<SpindleCapability> = new Set(),
): Promise<void> {
  if (!(await Bun.file(backendPath).exists())) return;

  const stat = statSync(backendPath);
  const declaredKey = [...declared].sort().join(",");
  const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${declaredKey}`;
  const cached = backendSafetyScanCache.get(backendPath);
  let blocked: string[];
  if (cached?.signature === signature) {
    blocked = cached.blocked;
  } else {
    blocked = detectDangerousBackendCapabilities(
      await Bun.file(backendPath).text(),
      declared,
    );
    backendSafetyScanCache.set(backendPath, { signature, blocked });
  }
  if (blocked.length === 0) return;

  throw new Error(
    `Extension "${identifier}" uses blocked backend capabilities: ${blocked.join(", ")}`
  );
}

async function assertSafeFrontendBundle(identifier: string, bundlePath: string): Promise<void> {
  if (!(await Bun.file(bundlePath).exists())) return;

  const stat = statSync(bundlePath);
  const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  let cached = frontendSafetyScanCache.get(bundlePath);
  if (cached?.signature !== signature) {
    cached = {
      signature,
      blocked: detectDangerousFrontendCapabilities(await Bun.file(bundlePath).text()),
    };
    frontendSafetyScanCache.set(bundlePath, cached);
  }
  if (cached.blocked.length === 0) return;

  throw new Error(
    `Extension "${identifier}" uses blocked frontend capabilities: ${cached.blocked.join(", ")}; use ctx.uuid.v4() or ctx.uuid.v7() instead for HTTP/LAN compatibility`
  );
}

export async function assertSafeFrontendBundles(identifier: string, manifest: SpindleManifest): Promise<void> {
  frontendAssetsRootPath(identifier, manifest);
  resolveFrontendAssetsRoot(identifier, manifest);
  const repoAbs = resolve(repoDir(identifier));
  let repoReal: string | null = null;
  try {
    repoReal = canonicalRealpath(repoAbs);
  } catch {
    repoReal = null;
  }
  if (!repoReal) return;
  const checkEntry = async (entry: string, label: string) => {
    const candidate = resolveWithin(repoAbs, entry, label);
    if (!pathExistsNoFollow(candidate)) return;
    const resolved = resolveRepoRegularFile(repoAbs, repoReal, candidate, label);
    if (!resolved) {
      throw new Error(
        `Extension "${identifier}" has an unsafe ${label}: entries must be regular files inside the extension repository (symlinks and hidden paths are not allowed)`
      );
    }
    await assertSafeFrontendBundle(identifier, resolved);
  };
  await checkEntry(manifest.entry_frontend || "dist/frontend.js", "entry_frontend");
  const widgetEntry = (manifest as WidgetFrontendManifest).entry_frontend_widget;
  if (widgetEntry) {
    await checkEntry(widgetEntry, "entry_frontend_widget");
  }
}

/**
 * Parse a stored JSON array column safely. A corrupted `permissions` row used
 * to crash extension load/sync; treat the row as having no permissions instead
 * so the rest of the extensions can still be served.
 */
function parsePermissionsSafe<T = string>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    console.error("[Spindle] Corrupted permissions JSON; treating as empty");
    return [];
  }
}

// ─── Paths ───────────────────────────────────────────────────────────────

function extensionsDir(): string {
  return join(env.dataDir, "extensions");
}

function extensionDir(identifier: string): string {
  return join(extensionsDir(), identifier);
}

function repoDir(identifier: string): string {
  return join(extensionDir(identifier), "repo");
}

function storageDir(identifier: string): string {
  return join(extensionDir(identifier), "storage");
}

/**
 * Cross-platform move. On Windows, freshly-cloned directories frequently hit
 * transient EPERM/EBUSY from antivirus, the search indexer, or git child handles
 * that haven't fully released. Retry a few times with backoff, then fall back to
 * copy+delete (which also covers cross-device EXDEV).
 */
function moveSync(from: string, to: string): void {
  const transientCodes = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
  const delays = [50, 100, 200, 400, 800];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err: any) {
      if (err.code === "EXDEV") break;
      if (!transientCodes.has(err.code)) throw err;
      if (attempt < delays.length) Bun.sleepSync(delays[attempt]);
    }
  }
  cpSync(from, to, { recursive: true, force: true, errorOnExist: false });
  rmSync(from, { recursive: true, force: true });
}

const HOST_RESERVED_MANIFEST_FIELDS = [
  "frontend_cache_key",
  "frontend_widget_cache_key",
  "frontend_assets_cache_key",
  "frontend_assets_entry",
  "frontend_assets_widget_entry",
] as const;

function stripHostReservedManifestFields(manifest: SpindleManifest): SpindleManifest {
  const record = manifest as unknown as Record<string, unknown>;
  for (const field of HOST_RESERVED_MANIFEST_FIELDS) {
    delete record[field];
  }
  return manifest;
}

// ─── Manifest parsing ────────────────────────────────────────────────────

async function readManifest(identifier: string): Promise<SpindleManifest> {
  const repo = repoDir(identifier);
  const candidates = [
    join(repo, "spindle.json"),
    join(repo, "spindlefile"),
    join(repo, "spindlefile.json"),
  ];
  let manifestPath: string | undefined;
  for (const p of candidates) {
    if (await Bun.file(p).exists()) {
      manifestPath = p;
      break;
    }
  }
  if (!manifestPath) {
    throw new Error(`spindle manifest not found for ${identifier}`);
  }
  const raw = await Bun.file(manifestPath).text();
  const manifest = stripHostReservedManifestFields(JSON.parse(raw) as SpindleManifest);

  // Validate
  if (!manifest.identifier || !validateIdentifier(manifest.identifier)) {
    throw new Error(
      `Invalid identifier "${manifest.identifier}". Must match /^[a-z][a-z0-9_]*$/`
    );
  }
  if (!manifest.version) throw new Error("Missing version in spindle.json");
  if (!manifest.name) throw new Error("Missing name in spindle.json");
  if (!manifest.author) throw new Error("Missing author in spindle.json");
  validateNativeRunnerDeclarations(manifest);
  manifest.github = normalizeSpindleHttpsUrl(manifest.github, "github");
  manifest.homepage = normalizeSpindleHttpsUrl(manifest.homepage, "homepage");

  return manifest;
}

async function readManifestFromPath(
  manifestPath: string,
  options?: { allowMissingGithub?: boolean }
): Promise<SpindleManifest> {
  if (!(await Bun.file(manifestPath).exists())) {
    throw new Error("spindle.json not found in extension package");
  }

  const raw = await Bun.file(manifestPath).text();
  const manifest = stripHostReservedManifestFields(JSON.parse(raw) as SpindleManifest);

  if (!manifest.identifier || !validateIdentifier(manifest.identifier)) {
    throw new Error(
      `Invalid identifier "${manifest.identifier}". Must match /^[a-z][a-z0-9_]*$/`
    );
  }
  if (!manifest.version) throw new Error("Missing version in spindle.json");
  if (!manifest.name) throw new Error("Missing name in spindle.json");
  if (!manifest.author) throw new Error("Missing author in spindle.json");
  validateNativeRunnerDeclarations(manifest);
  manifest.github = normalizeSpindleHttpsUrl(manifest.github, "github", {
    required: !options?.allowMissingGithub,
  });
  manifest.homepage = normalizeSpindleHttpsUrl(manifest.homepage, "homepage");

  return manifest;
}

function moveRootRepoToNestedRepo(extRootDir: string): void {
  const nestedRepoDir = join(extRootDir, "repo");
  mkdirSync(nestedRepoDir, { recursive: true });

  const entries = readdirSync(extRootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "repo" || entry.name === "storage") continue;

    const from = join(extRootDir, entry.name);
    const to = join(nestedRepoDir, entry.name);

    moveSync(from, to);
  }
}

async function ensureRepoLayoutForIdentifier(identifier: string): Promise<void> {
  const root = extensionDir(identifier);
  const rootManifestPath = join(root, "spindle.json");
  const rootSpindleFilePath = join(root, "spindlefile");
  const rootSpindleFileJsonPath = join(root, "spindlefile.json");
  const nestedManifestPath = join(root, "repo", "spindle.json");
  const nestedSpindleFilePath = join(root, "repo", "spindlefile");
  const nestedSpindleFileJsonPath = join(root, "repo", "spindlefile.json");

  if (
    (await Bun.file(nestedManifestPath).exists()) ||
    (await Bun.file(nestedSpindleFilePath).exists()) ||
    (await Bun.file(nestedSpindleFileJsonPath).exists())
  ) {
    return;
  }
  if (
    !(await Bun.file(rootManifestPath).exists()) &&
    !(await Bun.file(rootSpindleFilePath).exists()) &&
    !(await Bun.file(rootSpindleFileJsonPath).exists())
  ) {
    throw new Error(`No spindle.json found for local extension ${identifier}`);
  }

  moveRootRepoToNestedRepo(root);
}

function insertExtensionFromManifest(manifest: SpindleManifest): void {
  const db = getDb();
  const existing = db
    .query("SELECT id FROM extensions WHERE identifier = ?")
    .get(manifest.identifier) as { id: string } | null;
  if (existing) return;

  const id = uuidv4();
  db.run(
    `INSERT INTO extensions (id, identifier, name, version, author, description, github, homepage, permissions, enabled, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}')`,
    [
      id,
      manifest.identifier,
      manifest.name,
      manifest.version,
      manifest.author,
      manifest.description || "",
      manifest.github,
      manifest.homepage || "",
      JSON.stringify(manifest.permissions || []),
    ]
  );
}

// Permissions that require explicit admin approval before granting
export const PRIVILEGED_PERMISSIONS = new Set([
  NATIVE_RUNNER_PERMISSION,
  "screen_capture",
  "screen_recording",
  "system_audio",
  "app_manipulation",
  "cors_proxy",
  "generation",
  "interceptor",
  "context_handler",
  "macro_interceptor",
  "characters",
  "chats",
  "world_books",
  "presets",
  "regex_scripts",
  "regex_scripts_unrestricted",
  "databanks",
  "personas",
  "push_notification",
  "image_gen",
  "images",
  "web_search",
  "unsafe_eval",
  "providers.embedding.register",
  "providers.tts.register",
  "providers.stt.register",
  "providers.sidecar.register",
  "mcp_servers",
  "mcp_servers.create",
]);

function grantRequestedPermissionsByDefault(
  identifier: string,
  permissions: readonly string[] | undefined
): void {
  const requested = Array.isArray(permissions) ? permissions : [];
  const denied = getDeniedPermissions(identifier);
  for (const perm of requested) {
    if (PRIVILEGED_PERMISSIONS.has(perm) || denied.has(perm)) continue;
    grantPermission(identifier, perm);
  }
}

function hasIllarinSource(metadata: string | null): boolean {
  try {
    return Boolean(JSON.parse(metadata || "{}")?.illarin);
  } catch {
    return false;
  }
}

/**
 * Reconcile extension_grants with the current manifest permissions:
 * Grant non-privileged requests that the operator has not explicitly denied.
 * Remove stale grants even when automatic grants are disabled for Illarin.
 */
function syncPermissionGrants(
  identifier: string,
  manifestPermissions: readonly string[],
  autoGrantNonPrivileged = true,
): void {
  const manifestSet = new Set(manifestPermissions);
  const granted: Set<string> = new Set(getGrantedPermissions(identifier));
  getDb().transaction(() => {
    if (autoGrantNonPrivileged) {
      grantRequestedPermissionsByDefault(identifier, manifestPermissions.filter(perm => !granted.has(perm)));
    }
    for (const perm of granted) {
      if (!manifestSet.has(perm)) revokePermission(identifier, perm, undefined, false);
    }
  })();
}

/**
 * Re-read spindle.json from disk and sync the DB row + permission grants
 * if anything has changed. Safe to call on every start — no-ops when the
 * manifest matches what the DB already has.
 */
export async function syncManifestToDb(identifier: string): Promise<void> {
  let manifest: SpindleManifest;
  try {
    manifest = await readManifest(identifier);
  } catch {
    // If manifest can't be read (e.g. repo missing), skip sync silently
    return;
  }

  const db = getDb();
  const row = db
    .query("SELECT name, version, author, description, github, homepage, permissions, metadata FROM extensions WHERE identifier = ?")
    .get(identifier) as {
      name: string; version: string; author: string; description: string;
      github: string; homepage: string; permissions: string; metadata: string | null;
    } | null;
  if (!row) return;

  const dbPermissions: string[] = parsePermissionsSafe<string>(row.permissions);
  const manifestPermissions = manifest.permissions || [];

  // Check if the extensions row needs updating
  const metadataChanged =
    row.name !== manifest.name ||
    row.version !== manifest.version ||
    row.author !== manifest.author ||
    (row.description || "") !== (manifest.description || "") ||
    row.github !== manifest.github ||
    (row.homepage || "") !== (manifest.homepage || "");
  const permissionsChanged =
    JSON.stringify(dbPermissions) !== JSON.stringify(manifestPermissions);

  if (metadataChanged || permissionsChanged) {
    db.run(
      `UPDATE extensions SET name = ?, version = ?, author = ?, description = ?,
       github = ?, homepage = ?, permissions = ?, updated_at = unixepoch()
       WHERE identifier = ?`,
      [
        manifest.name,
        manifest.version,
        manifest.author,
        manifest.description || "",
        manifest.github,
        manifest.homepage || "",
        JSON.stringify(manifestPermissions),
        identifier,
      ]
    );
  }

  // Always reconcile grants against the manifest — even when the permissions
  // column hasn't changed, the extension_grants table may be out of sync
  // (e.g. manual DB edits, interrupted previous sync, etc.)
  syncPermissionGrants(identifier, manifestPermissions, !hasIllarinSource(row.metadata));
}

function resolveWithin(base: string, requestedPath: string, label: string): string {
  const baseAbs = resolve(base);
  const resolved = resolve(baseAbs, requestedPath);
  const inside = resolved === baseAbs || resolved.startsWith(`${baseAbs}${sep}`);
  if (!inside) {
    throw new Error(`Path traversal detected in ${label}: ${requestedPath}`);
  }
  return resolved;
}

const FRONTEND_ASSET_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

const FRONTEND_ASSETS_KEY_TTL_MS = 2_000;
const FRONTEND_ASSETS_MAX_ENTRIES = 10_000;
const FRONTEND_ASSETS_MAX_DEPTH = 32;
const frontendAssetsKeyCache = new Map<string, {
  key: string;
  cacheable: boolean;
  expiresAt: number;
}>();

function invalidateFrontendAssetsCache(): void {
  frontendAssetsKeyCache.clear();
}

function isPathWithin(base: string, target: string): boolean {
  const baseId = pathIdentity(base);
  const targetId = pathIdentity(target);
  return targetId === baseId || targetId.startsWith(`${baseId}${sep}`);
}

function normalizeFrontendAssetPath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new Error("Invalid frontend asset path");
  }
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new Error("Invalid frontend asset path");
  }
  const parts = rawPath.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) {
      throw new Error("Invalid frontend asset path");
    }
  }
  return parts.join("/");
}

interface FrontendAssetsRootInfo {
  repoAbs: string;
  rootAbs: string;
  rootReal: string;
}

function frontendAssetsRootPath(identifier: string, manifest: SpindleManifest): { repoAbs: string; rootAbs: string } {
  if (manifest.frontend_assets_dir !== undefined && typeof manifest.frontend_assets_dir !== "string") {
    throw new Error("frontend_assets_dir must be a string");
  }
  const repoAbs = resolve(repoDir(identifier));
  const declared = typeof manifest.frontend_assets_dir === "string" ? manifest.frontend_assets_dir.trim() : "";
  const entry = manifest.entry_frontend || "dist/frontend.js";
  const dir = declared || dirname(entry) || ".";
  const rootAbs = resolveWithin(repoAbs, dir, "frontend_assets_dir");
  const relRoot = relative(repoAbs, rootAbs);
  if (relRoot) {
    for (const part of relRoot.split(sep)) {
      if (!part || part === "." || part === ".." || part.startsWith(".")) {
        throw new Error("Invalid frontend_assets_dir");
      }
    }
  }
  return { repoAbs, rootAbs };
}

function resolveFrontendAssetsRoot(identifier: string, manifest: SpindleManifest): FrontendAssetsRootInfo | null {
  const { repoAbs, rootAbs } = frontendAssetsRootPath(identifier, manifest);
  if (!existsSync(rootAbs)) return null;
  let repoReal: string;
  let rootReal: string;
  try {
    repoReal = canonicalRealpath(repoAbs);
    rootReal = canonicalRealpath(rootAbs);
  } catch {
    return null;
  }
  const relRoot = relative(repoAbs, rootAbs);
  const expectedRootReal = relRoot ? resolve(repoReal, relRoot) : repoReal;
  if (pathIdentity(rootReal) !== pathIdentity(expectedRootReal)) {
    throw new Error("Invalid frontend_assets_dir: symlinked asset directories are not allowed");
  }
  if (!isPathWithin(repoReal, rootReal)) {
    throw new Error("Invalid frontend_assets_dir: path must stay inside the extension repository");
  }
  try {
    if (!statSync(rootReal).isDirectory()) return null;
  } catch {
    return null;
  }
  return { repoAbs, rootAbs, rootReal };
}

function pathExistsNoFollow(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function resolveRepoSafeExistingPath(
  baseAbs: string,
  baseReal: string,
  requestedPath: string,
  label: string,
  kind: "file" | "directory" | "any",
): string | null {
  const candidate = resolveWithin(baseAbs, requestedPath, label);
  if (!pathExistsNoFollow(candidate)) return null;
  const relativePath = relative(baseAbs, candidate);
  if (!relativePath || relativePath.startsWith("..")) return null;
  const parts = relativePath.split(sep);
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) {
    return null;
  }
  const expectedReal = resolve(baseReal, relativePath);
  let actualReal: string;
  try {
    actualReal = canonicalRealpath(candidate);
  } catch {
    return null;
  }
  if (pathIdentity(actualReal) !== pathIdentity(expectedReal)) return null;
  if (!isPathWithin(baseReal, actualReal)) return null;
  try {
    const stat = statSync(actualReal);
    if (kind === "file" && !stat.isFile()) return null;
    if (kind === "directory" && !stat.isDirectory()) return null;
    if (kind === "any" && !stat.isFile() && !stat.isDirectory()) return null;
  } catch {
    return null;
  }
  return candidate;
}

function resolveRepoRegularFile(
  repoAbs: string,
  repoReal: string,
  requestedPath: string,
  label: string,
): string | null {
  return resolveRepoSafeExistingPath(repoAbs, repoReal, requestedPath, label, "file");
}

function resolveRepoSafeExistingPathOrThrow(
  identifier: string,
  baseAbs: string,
  baseReal: string,
  requestedPath: string,
  label: string,
  kind: "file" | "directory" | "any",
): string | null {
  const candidate = resolveWithin(baseAbs, requestedPath, label);
  if (!pathExistsNoFollow(candidate)) return null;
  const resolved = resolveRepoSafeExistingPath(baseAbs, baseReal, candidate, label, kind);
  if (!resolved) {
    throw new Error(
      `Extension "${identifier}" has an unsafe ${label}: only regular non-hidden paths inside the extension repository are allowed`
    );
  }
  return resolved;
}

function assertSafeWritePathWithin(
  baseAbs: string,
  baseReal: string,
  requestedPath: string,
  label: string,
  targetKind: "file" | "directory" | "any",
): string {
  const candidate = resolveWithin(baseAbs, requestedPath, label);
  const relativePath = relative(baseAbs, candidate);
  if (!relativePath || relativePath.startsWith("..")) {
    throw new Error(`Unsafe ${label}: path escapes the allowed directory`);
  }
  const parts = relativePath.split(sep);
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) {
    throw new Error(`Unsafe ${label}: hidden path components are not allowed`);
  }
  let currentAbs = baseAbs;
  let currentReal = baseReal;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const nextAbs = join(currentAbs, part);
    if (!pathExistsNoFollow(nextAbs)) break;
    let nextReal: string;
    try {
      nextReal = canonicalRealpath(nextAbs);
    } catch {
      throw new Error(`Unsafe ${label}: unable to resolve target path`);
    }
    const expectedReal = resolve(currentReal, part);
    if (pathIdentity(nextReal) !== pathIdentity(expectedReal) || !isPathWithin(baseReal, nextReal)) {
      throw new Error(`Unsafe ${label}: symlinks and escaped paths are not allowed`);
    }
    let stat;
    try {
      stat = statSync(nextReal);
    } catch {
      throw new Error(`Unsafe ${label}: unable to inspect target path`);
    }
    const isLast = index === parts.length - 1;
    if (isLast) {
      if (targetKind === "file" && !stat.isFile()) {
        throw new Error(`Unsafe ${label}: target must be a regular file`);
      }
      if (targetKind === "directory" && !stat.isDirectory()) {
        throw new Error(`Unsafe ${label}: target must be a directory`);
      }
      if (targetKind === "any" && !stat.isFile() && !stat.isDirectory()) {
        throw new Error(`Unsafe ${label}: target must be a regular file or directory`);
      }
    } else if (!stat.isDirectory()) {
      throw new Error(`Unsafe ${label}: parent path must be a directory`);
    }
    currentAbs = nextAbs;
    currentReal = nextReal;
  }
  return candidate;
}

function assertNoSymlinksUnderDirectory(directory: string, label: string): void {
  let handle;
  try {
    handle = opendirSync(directory);
  } catch {
    throw new Error(`Unsafe ${label}: unable to inspect directory`);
  }
  try {
    let entry;
    while ((entry = handle.readSync()) !== null) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Unsafe ${label}: symlinks are not allowed`);
      }
      if (entry.isDirectory()) {
        assertNoSymlinksUnderDirectory(join(directory, entry.name), label);
      } else if (!entry.isFile()) {
        throw new Error(`Unsafe ${label}: only regular files and directories are allowed`);
      }
    }
  } finally {
    handle.closeSync();
  }
}

function resolveRepoEntryFile(identifier: string, requestedPath: string, label: string): string | null {
  const repoAbs = resolve(repoDir(identifier));
  let repoReal: string;
  try {
    repoReal = canonicalRealpath(repoAbs);
  } catch {
    return null;
  }
  return resolveRepoRegularFile(repoAbs, repoReal, requestedPath, label);
}

function resolveRepoEntryFileStrict(identifier: string, requestedPath: string, label: string): string | null {
  const repoAbs = resolve(repoDir(identifier));
  let repoReal: string;
  try {
    repoReal = canonicalRealpath(repoAbs);
  } catch {
    return null;
  }
  const candidate = resolveWithin(repoAbs, requestedPath, label);
  if (!pathExistsNoFollow(candidate)) return null;
  const resolved = resolveRepoRegularFile(repoAbs, repoReal, candidate, label);
  if (!resolved) {
    throw new Error(
      `Extension "${identifier}" has an unsafe ${label}: entries must be regular files inside the extension repository (symlinks and hidden paths are not allowed)`
    );
  }
  return resolved;
}

export function resolveManagedBackendEntry(identifier: string, path: string): string | null {
  resolveSpindleStoragePath(repoDir(identifier));
  return resolveRepoEntryFileStrict(identifier, path, "backend process entry");
}

function resolveFrontendAssetFile(rootReal: string, relativePath: string): string | null {
  const candidate = resolveWithin(rootReal, relativePath, "frontend_assets");
  if (!existsSync(candidate)) return null;
  let realPath: string;
  try {
    realPath = canonicalRealpath(candidate);
  } catch {
    return null;
  }
  // Reject symlinks anywhere in the path so the served namespace is exactly
  // the directory tree that was fingerprinted.
  if (pathIdentity(realPath) !== pathIdentity(candidate)) return null;
  if (!isPathWithin(rootReal, realPath)) return null;
  try {
    if (!statSync(realPath).isFile()) return null;
  } catch {
    return null;
  }
  return realPath;
}

function computeFrontendAssetsCacheKey(rootReal: string): string | null {
  const hash = createHash("sha256");
  let seen = 0;
  let truncated = false;
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (truncated) return;
    if (depth > FRONTEND_ASSETS_MAX_DEPTH) {
      truncated = true;
      return;
    }
    let handle;
    try {
      handle = opendirSync(dir);
    } catch {
      return;
    }
    const visible: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }> = [];
    try {
      let entry;
      while ((entry = handle.readSync()) !== null) {
        seen += 1;
        if (seen > FRONTEND_ASSETS_MAX_ENTRIES) {
          truncated = true;
          return;
        }
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        visible.push(entry);
      }
    } finally {
      handle.closeSync();
    }
    visible.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of visible) {
      if (truncated) return;
      const fullPath = join(dir, entry.name);
      const relativePath = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        walk(fullPath, `${relativePath}/`, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = statSync(fullPath);
          hash.update(`${relativePath}\u0000${stat.size}\u0000${stat.mtimeMs}\n`);
        } catch {
          // A file removed during the walk will change the next fingerprint.
        }
      }
    }
  };
  walk(rootReal, "", 0);
  if (truncated) return null;
  return hash.digest("hex").slice(0, 16);
}

function getFrontendAssetsCacheState(rootReal: string): { key: string; cacheable: boolean } {
  const now = Date.now();
  const cached = frontendAssetsKeyCache.get(rootReal);
  if (cached && (!cached.cacheable || cached.expiresAt > now)) {
    return { key: cached.key, cacheable: cached.cacheable };
  }
  const computed = computeFrontendAssetsCacheKey(rootReal);
  const state = computed
    ? { key: computed, cacheable: true, expiresAt: now + FRONTEND_ASSETS_KEY_TTL_MS }
    : { key: `bounded-${uuidv4()}`, cacheable: false, expiresAt: 0 };
  frontendAssetsKeyCache.set(rootReal, state);
  return { key: state.key, cacheable: state.cacheable };
}

function getFrontendAssetsCacheKey(rootReal: string): string {
  return getFrontendAssetsCacheState(rootReal).key;
}

function frontendEntryAssetRelativePath(
  rootInfo: FrontendAssetsRootInfo,
  entry: string,
  label: string,
): string | null {
  let entryAbs: string;
  try {
    entryAbs = resolveWithin(rootInfo.repoAbs, entry, label);
  } catch {
    return null;
  }
  if (!isPathWithin(rootInfo.rootAbs, entryAbs)) return null;
  const rel = relative(rootInfo.rootAbs, entryAbs);
  if (!rel || rel.startsWith("..")) return null;
  let normalized: string;
  try {
    normalized = normalizeFrontendAssetPath(rel.split(sep).join("/"));
  } catch {
    return null;
  }
  if (!resolveFrontendAssetFile(rootInfo.rootReal, normalized)) return null;
  return normalized;
}

export interface FrontendAssetsManifestInfo {
  cacheKey: string | null;
  entry: string | null;
  widgetEntry: string | null;
}

export async function getFrontendAssetsManifestInfo(
  identifier: string,
  manifest: SpindleManifest,
): Promise<FrontendAssetsManifestInfo | null> {
  const rootInfo = resolveFrontendAssetsRoot(identifier, manifest);
  if (!rootInfo) return null;
  const widgetEntryPath = (manifest as WidgetFrontendManifest).entry_frontend_widget;
  return {
    cacheKey: getFrontendAssetsCacheKey(rootInfo.rootReal),
    entry: frontendEntryAssetRelativePath(
      rootInfo,
      manifest.entry_frontend || "dist/frontend.js",
      "entry_frontend",
    ),
    widgetEntry: widgetEntryPath
      ? frontendEntryAssetRelativePath(rootInfo, widgetEntryPath, "entry_frontend_widget")
      : null,
  };
}

export interface FrontendAssetResolution {
  filePath: string;
  relativePath: string;
  contentType: string;
  fileCacheKey: string;
  assetsCacheKey: string | null;
  assetsCacheable: boolean;
  isJavaScript: boolean;
}

export async function resolveFrontendAsset(
  identifier: string,
  requestedPath: string,
): Promise<FrontendAssetResolution | null> {
  const manifest = await readManifest(identifier);
  const rootInfo = resolveFrontendAssetsRoot(identifier, manifest);
  if (!rootInfo) return null;
  const relativePath = normalizeFrontendAssetPath(requestedPath);
  const filePath = resolveFrontendAssetFile(rootInfo.rootReal, relativePath);
  if (!filePath) return null;
  const ext = extname(filePath).toLowerCase();
  const isJavaScript = ext === ".js" || ext === ".mjs" || ext === ".cjs";
  if (isJavaScript) {
    await assertSafeFrontendBundle(identifier, filePath);
  }
  const stat = statSync(filePath);
  const cacheState = getFrontendAssetsCacheState(rootInfo.rootReal);
  return {
    filePath,
    relativePath,
    contentType: FRONTEND_ASSET_CONTENT_TYPES[ext] || "application/octet-stream",
    fileCacheKey: `${stat.size}-${Math.floor(stat.mtimeMs)}`,
    assetsCacheKey: cacheState.key,
    assetsCacheable: cacheState.cacheable,
    isJavaScript,
  };
}

function applyStorageSeeds(identifier: string, manifest: SpindleManifest, allowOverwrite = true): void {
  invalidateFrontendAssetsCache();
  const seeds = Array.isArray(manifest.storage_seed_files)
    ? manifest.storage_seed_files
    : [];
  if (seeds.length === 0) return;

  const repoAbs = resolve(repoDir(identifier));
  let repoReal: string;
  try {
    repoReal = canonicalRealpath(repoAbs);
  } catch {
    throw new Error(`Extension repository unavailable: ${identifier}`);
  }
  const storageAbs = resolveSpindleStoragePath(storageDir(identifier));
  mkdirSync(storageAbs, { recursive: true });
  const storageReal = canonicalRealpath(storageAbs);

  for (const seed of seeds) {
    if (!seed || typeof seed !== "object") continue;
    const from = typeof seed.from === "string" ? seed.from.trim() : "";
    if (!from) continue;
    const to = typeof seed.to === "string" && seed.to.trim() ? seed.to.trim() : from;
    const overwrite = allowOverwrite && seed.overwrite === true;
    const required = seed.required === true;

    const sourceCandidate = resolveWithin(repoAbs, from, "storage_seed_files.from");
    if (!pathExistsNoFollow(sourceCandidate)) {
      if (required) {
        throw new Error(`Required seed source missing: ${from}`);
      }
      continue;
    }
    const sourcePath = resolveRepoSafeExistingPathOrThrow(
      identifier,
      repoAbs,
      repoReal,
      from,
      "storage_seed_files.from",
      "any",
    );
    if (!sourcePath) {
      if (required) {
        throw new Error(`Required seed source missing: ${from}`);
      }
      continue;
    }

    const srcStat = statSync(sourcePath);
    if (srcStat.isDirectory()) {
      assertNoSymlinksUnderDirectory(sourcePath, "storage_seed_files.from");
      const targetPath = assertSafeWritePathWithin(
        storageAbs,
        storageReal,
        to,
        "storage_seed_files.to",
        "directory",
      );
      if (existsSync(targetPath) && !overwrite) {
        continue;
      }
      mkdirSync(dirname(targetPath), { recursive: true });
      cpSync(sourcePath, targetPath, {
        recursive: true,
        force: overwrite,
        errorOnExist: false,
      });
      continue;
    }

    if (!srcStat.isFile()) continue;
    const targetPath = assertSafeWritePathWithin(
      storageAbs,
      storageReal,
      to,
      "storage_seed_files.to",
      "file",
    );
    if (existsSync(targetPath) && !overwrite) continue;
    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(sourcePath, targetPath);
  }
}

// ─── Termux-aware Bun command builders ───────────────────────────────────
/**
 * Build a command array for `bun install`.
 * On Termux, `bun install` always needs proot wrapping (Android's seccomp
 * filter blocks certain syscalls) and `--backend=copyfile` (no hardlinks).
 * Mirrors start.sh's `_proot_bun()` + install_deps().
 */
export function bunInstallCmd(platform: NodeJS.Platform = process.platform): string[] {
  const isTermux = process.env.LUMIVERSE_IS_TERMUX === "true";
  const isProot = process.env.LUMIVERSE_IS_PROOT === "true";

  if (platform === "android" && !isTermux && !isProot) {
    // APK installations execute Bun from nativeLibraryDir and cannot create
    // hard links in app-private storage. No Termux/proot wrapper is involved.
    return [configuredBunExecutable(), "install", "--ignore-scripts", "--backend=copyfile"];
  }

  if (!isTermux && !isProot) return ["bun", "install", "--ignore-scripts"];

  if (isProot) {
    // Inside proot-distro: proot already intercepts syscalls
    return ["bun", "install", "--ignore-scripts", "--backend=copyfile"];
  }

  // Native Termux: always wrap bun install in proot
  const bunPath = process.env.LUMIVERSE_BUN_PATH || "bun";
  const method = process.env.LUMIVERSE_BUN_METHOD;
  const prefix = process.env.PREFIX || "/data/data/com.termux/files/usr";
  const glibcLd = `${prefix}/glibc/lib/ld-linux-aarch64.so.1`;

  if (method === "direct") {
    // bun-termux wrapper handles linker; proot adds syscall interception
    return ["proot", "--link2symlink", "-0", bunPath, "install", "--ignore-scripts", "--backend=copyfile"];
  }

  if (method === "grun") {
    // Keep using the user's working grun wrapper inside proot instead of
    // reconstructing ld.so arguments ourselves. Native Termux installs can
    // otherwise pass `grun bun --version` and still fail the real install path.
    return ["proot", "--link2symlink", "-0", "grun", bunPath, "install", "--ignore-scripts", "--backend=copyfile"];
  }

  // proot/unknown: explicit glibc linker + proot
  return [
    "proot", "--link2symlink", "-0",
    glibcLd, "--library-path", `${prefix}/glibc/lib`,
    bunPath, "install", "--ignore-scripts", "--backend=copyfile",
  ];
}

/** Only the APK's dependency installer needs Bun's temporary seccomp fallback. */
export function bunInstallEnv(
  platform: NodeJS.Platform = process.platform,
  environment: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const compat = environment.LUMIVERSE_ANDROID_INSTALL_COMPAT;
  if (platform !== "android" || environment.LUMIVERSE_IS_TERMUX === "true" ||
      environment.LUMIVERSE_IS_PROOT === "true" || !compat) return environment;
  return { ...environment, LD_PRELOAD: [compat, environment.LD_PRELOAD].filter(Boolean).join(":") };
}

/**
 * Bun-on-Bun subprocesses that pipe stdout/stderr have been prone to host-process
 * assertion failures on Windows during long-running extension installs/builds.
 * Fall back to spawnSync there so the admin action may block briefly, but the
 * server stays alive. Allow an escape hatch for users who want to try newer Bun
 * builds without the fallback.
 */
export function shouldUseWindowsSpindleBunSyncFallback(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (platform !== "win32") return false;
  return env[WINDOWS_SPINDLE_ASYNC_BUN_OVERRIDE] !== "1";
}

function warnWindowsSpindleBunSyncFallback(context: string): void {
  if (!shouldUseWindowsSpindleBunSyncFallback() || warnedWindowsSpindleBunFallback.has(context)) {
    return;
  }
  warnedWindowsSpindleBunFallback.add(context);
  console.warn(
    `[Spindle] ${context} is using a synchronous Bun subprocess fallback on Windows to avoid known Bun.spawn pipe crashes. Set ${WINDOWS_SPINDLE_ASYNC_BUN_OVERRIDE}=1 to re-enable the async path.`,
  );
}

async function runSpindleBunSubprocess(
  cmd: string[],
  opts: { cwd: string; context: string; env?: Record<string, string | undefined> },
): Promise<SpawnAsyncResult> {
  if (!shouldUseWindowsSpindleBunSyncFallback()) {
    return spawnAsync(cmd, { cwd: opts.cwd, env: opts.env });
  }

  warnWindowsSpindleBunSyncFallback(opts.context);
  const proc = Bun.spawnSync({
    cmd,
    cwd: opts.cwd,
    env: opts.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
    timedOut: false,
    ...(proc.signalCode ? { signalCode: proc.signalCode } : {}),
  };
}

function formatCommandFailure(
  result: Pick<SpawnAsyncResult, "exitCode" | "stdout" | "stderr" | "signalCode">,
  label: string,
): string {
  const output = result.stderr.trim() || result.stdout.trim();
  const termination = result.signalCode
    ? `signal ${result.signalCode} (exit code ${result.exitCode})`
    : `code ${result.exitCode}`;
  return `${output ? output + "\n" : ""}${label} exited with ${termination}`;
}

// ─── Build ───────────────────────────────────────────────────────────────

function createExtensionBuildContainmentPlugin(repoReal: string): Bun.BunPlugin {
  return {
    name: "spindle-extension-build-containment",
    setup(builder) {
      builder.onLoad({ filter: /.*/ }, (args) => {
        if (args.namespace !== "file") return undefined;
        if (!isAbsolute(args.path)) {
          throw new Error(`Imported module path must be absolute: ${args.path}`);
        }
        let realPath: string;
        try {
          realPath = canonicalRealpath(args.path);
        } catch {
          throw new Error(`Unable to resolve imported module: ${args.path}`);
        }
        if (!isPathWithin(repoReal, realPath)) {
          throw new Error(`Imported module resolves outside the extension repository: ${args.path}`);
        }
        const relativePath = relative(repoReal, realPath);
        if (relativePath.split(sep).some((part) => !part || part === "." || part === ".." || part.startsWith("."))) {
          throw new Error(`Imported module uses a hidden or invalid path: ${args.path}`);
        }
        return undefined;
      });
    },
  };
}

async function buildExtensionSourceEntry(options: {
  label: string;
  entryPath: string;
  outputPath: string;
  target: "bun" | "browser";
  minify?: boolean;
  repoReal: string;
}): Promise<void> {
  const outputDir = dirname(options.outputPath);
  mkdirSync(outputDir, { recursive: true });
  // Use a random, fixed filename so an extension-controlled entry filename can
  // never be interpreted as a Bun output naming template.
  const tempName = `spindle-build-${uuidv4()}.js`;
  const tempPath = join(outputDir, tempName);
  let builtPath: string | null = null;
  try {
    let result: Bun.BuildOutput;
    try {
      result = await Bun.build({
        entrypoints: [options.entryPath],
        outdir: outputDir,
        naming: tempName,
        target: options.target,
        format: "esm",
        minify: options.minify === true,
        env: "disable",
        plugins: [createExtensionBuildContainmentPlugin(options.repoReal)],
      });
    } catch (error) {
      const details = error instanceof AggregateError
        ? error.errors.map((item) => item instanceof Error ? item.message : String(item)).join("\n")
        : error instanceof Error ? error.message : String(error);
      throw new Error(`${options.label} failed${details ? `: ${details}` : ""}`);
    }
    if (!result.success) {
      const details = result.logs
        .map((log) => log.message)
        .filter((message): message is string => typeof message === "string" && message.length > 0)
        .join("\n");
      throw new Error(`${options.label} failed${details ? `: ${details}` : ""}`);
    }
    builtPath = result.outputs.find((output) => output.kind === "entry-point")?.path
      ?? result.outputs[0]?.path
      ?? tempPath;
    if (!statSync(builtPath).isFile()) {
      throw new Error(`${options.label} failed: build output is not a regular file`);
    }
    if (existsSync(options.outputPath)) {
      rmSync(options.outputPath, { force: true });
    }
    renameSync(builtPath, options.outputPath);
    builtPath = null;
  } finally {
    for (const leftover of [tempPath, builtPath]) {
      if (!leftover || !existsSync(leftover)) continue;
      try {
        rmSync(leftover, { force: true });
      } catch {
        // Best-effort cleanup of an interrupted build artifact.
      }
    }
  }
}

export async function buildExtension(identifier: string): Promise<void> {
  invalidateFrontendAssetsCache();
  const repo = repoDir(identifier);
  const repoAbs = resolve(repo);
  let repoReal: string;
  try {
    repoReal = canonicalRealpath(repoAbs);
  } catch {
    throw new Error(`Extension repository unavailable: ${identifier}`);
  }
  const manifest = await readManifest(identifier) as WidgetFrontendManifest;

  const backendEntry = manifest.entry_backend || "dist/backend.js";
  const frontendEntry = manifest.entry_frontend || "dist/frontend.js";
  const widgetFrontendEntry = manifest.entry_frontend_widget;
  // Validate output paths before any build command runs so a tracked symlink
  // directory cannot redirect bun build writes outside the extension repo.
  const backendOut = assertSafeWritePathWithin(repoAbs, repoReal, backendEntry, "entry_backend", "file");
  const frontendOut = assertSafeWritePathWithin(repoAbs, repoReal, frontendEntry, "entry_frontend", "file");
  const widgetFrontendOut = widgetFrontendEntry
    ? assertSafeWritePathWithin(repoAbs, repoReal, widgetFrontendEntry, "entry_frontend_widget", "file")
    : null;

  // Published dist files can run without the author's development toolchain.
  // Keep runtime dependencies when declared; source builds still need all deps.
  const distDir = join(repo, "dist");
  let prebuilt = false;
  if (existsSync(distDir)) {
    const lsFiles = await spawnAsync(["git", "ls-files", "dist"], { cwd: repo });
    prebuilt = lsFiles.exitCode === 0 && lsFiles.stdout.trim().length > 0;
  }

  const safePkgJson = resolveRepoSafeExistingPathOrThrow(
    identifier,
    repoAbs,
    repoReal,
    "package.json",
    "package.json",
    "file",
  );
  if (safePkgJson) {
    const pkg = await Bun.file(safePkgJson).json();
    const hasRuntimeDependencies = [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies]
      .some(deps => deps && Object.keys(deps).length > 0);
    if (!prebuilt || hasRuntimeDependencies) {
      const cmd = bunInstallCmd();
      if (prebuilt) cmd.push("--production");
      const install = await runSpindleBunSubprocess(cmd, {
        cwd: repo,
        context: `dependency install for ${identifier}`,
        env: bunInstallEnv(),
      });
      if (install.exitCode !== 0) {
        throw new Error(`Dependency install failed: ${formatCommandFailure(install, "bun install")}`);
      }
    }
  }

  // Dependency installation can create symlinks; recheck outputs before build.
  assertSafeWritePathWithin(repoAbs, repoReal, backendEntry, "entry_backend", "file");
  assertSafeWritePathWithin(repoAbs, repoReal, frontendEntry, "entry_frontend", "file");
  if (widgetFrontendEntry) {
    assertSafeWritePathWithin(repoAbs, repoReal, widgetFrontendEntry, "entry_frontend_widget", "file");
  }

  const declaredCaps = declaredCapabilitiesFromManifest(manifest);

  if (prebuilt) {
    const safeBackend = resolveRepoEntryFileStrict(identifier, backendEntry, "entry_backend");
    if (safeBackend) await assertSafeBackendBundle(identifier, safeBackend, declaredCaps);
    await assertSafeFrontendBundles(identifier, manifest);
    invalidateFrontendAssetsCache();
    return;
  }

  // Look for src/ to build from
  const srcDir = resolveRepoSafeExistingPathOrThrow(
    identifier,
    repoAbs,
    repoReal,
    "src",
    "source directory",
    "directory",
  );
  if (!srcDir) {
    await assertSafeFrontendBundles(identifier, manifest);
    invalidateFrontendAssetsCache();
    return;
  }
  assertNoSymlinksUnderDirectory(srcDir, "source directory");

  const buildDistDir = join(repo, "dist");

  mkdirSync(buildDistDir, { recursive: true });

  // Determine what needs building
  const backendSrc = resolveRepoSafeExistingPathOrThrow(
    identifier, repoAbs, repoReal, "src/backend.ts", "src/backend.ts", "file"
  );
  const frontendSrc = resolveRepoSafeExistingPathOrThrow(
    identifier, repoAbs, repoReal, "src/frontend.ts", "src/frontend.ts", "file"
  );
  const widgetFrontendSrc = resolveRepoSafeExistingPathOrThrow(
    identifier, repoAbs, repoReal, "src/widget.ts", "src/widget.ts", "file"
  );
  const needsBackendBuild = !!backendSrc && !existsSync(backendOut);
  const needsFrontendBuild = !!frontendSrc && !existsSync(frontendOut);
  const needsWidgetFrontendBuild = !!widgetFrontendEntry
    && !!widgetFrontendOut
    && !!widgetFrontendSrc
    && !existsSync(widgetFrontendOut);

  // Build backend entry if source exists
  if (needsBackendBuild && backendSrc) {
    await buildExtensionSourceEntry({
      label: "Backend build",
      entryPath: backendSrc,
      outputPath: backendOut,
      target: "bun",
      repoReal,
    });
  }

  // Build frontend entry if source exists
  if (needsFrontendBuild && frontendSrc) {
    await buildExtensionSourceEntry({
      label: "Frontend build",
      entryPath: frontendSrc,
      outputPath: frontendOut,
      target: "browser",
      repoReal,
    });
  }

  // Widget entries are deliberately separate so desktop pop-outs can avoid
  // evaluating an extension's settings panels, drawer tabs, and other page UI.
  if (needsWidgetFrontendBuild && widgetFrontendSrc) {
    await buildExtensionSourceEntry({
      label: "Widget frontend build",
      entryPath: widgetFrontendSrc,
      outputPath: widgetFrontendOut!,
      target: "browser",
      minify: true,
      repoReal,
    });
  }

  const safeBackend = resolveRepoEntryFileStrict(identifier, backendEntry, "entry_backend");
  if (safeBackend) await assertSafeBackendBundle(identifier, safeBackend, declaredCaps);
  await assertSafeFrontendBundles(identifier, manifest);
  invalidateFrontendAssetsCache();
}

// ─── Install ─────────────────────────────────────────────────────────────

/**
 * Validate that a user-supplied repository URL is safe to hand to `git clone`.
 * Without this check, an owner could (accidentally or coerced) install from
 * `file:///etc/shadow`, `ssh://internal-host/repo`, or `git://` and exfiltrate
 * local files or probe internal services.
 */
function assertSafeGitUrl(rawUrl: string): void {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Repository URL is required");
  }
  const url = rawUrl.trim();
  // Reject scp-style URLs ("user@host:path") and absolute paths outright; they
  // bypass URL parsing and let git treat the value as a local clone source.
  if (/^[\w.+-]+@[^:]+:/.test(url) || url.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(url)) {
    throw new Error("Repository URL must use https://");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Repository URL is not a valid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Repository URL protocol "${parsed.protocol}" is not allowed; use https://`);
  }
  if (!parsed.hostname) {
    throw new Error("Repository URL must include a hostname");
  }
}

export async function install(
  githubUrl: string,
  options?: { installScope?: InstallScope; installedByUserId?: string | null; branch?: string | null }
): Promise<ExtensionInfo> {
  assertSafeGitUrl(githubUrl);

  const baseDir = extensionsDir();
  mkdirSync(baseDir, { recursive: true });
  const branch = options?.branch && options.branch.trim() ? options.branch.trim() : null;

  // Clone to a temp dir first so we can read the manifest
  const tempDir = join(baseDir, `_temp_${Date.now()}`);
  const cloneCmd = ["git", "clone", "--depth", "1"];
  if (branch) {
    cloneCmd.push("--branch", branch);
  }
  cloneCmd.push(githubUrl, tempDir);
  const cloneProc = Bun.spawnSync({
    cmd: cloneCmd,
  });
  if (cloneProc.exitCode !== 0) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`git clone failed: ${cloneProc.stderr.toString()}`);
  }
  return installCheckout(tempDir, { ...options, branch, github: githubUrl });
}

export async function installFromFiles(
  files: ReadonlyMap<string, Uint8Array>,
  metadata: Record<string, unknown>,
): Promise<ExtensionInfo> {
  return installCheckout(writeCheckout(files), { metadata });
}

function writeCheckout(files: ReadonlyMap<string, Uint8Array>): string {
  mkdirSync(extensionsDir(), { recursive: true });
  const checkout = mkdtempSync(join(extensionsDir(), "_temp_"));
  try {
    for (const [path, data] of files) {
      const target = resolveWithin(checkout, path, "archive path");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
  } catch (err) {
    rmSync(checkout, { recursive: true, force: true });
    throw err;
  }
  return checkout;
}

async function installCheckout(
  tempDir: string,
  options: {
    installScope?: InstallScope;
    installedByUserId?: string | null;
    branch?: string | null;
    github?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<ExtensionInfo> {
  const installScope: InstallScope = options.installScope === "user" ? "user" : "operator";
  const installedByUserId =
    options.installedByUserId && options.installedByUserId.trim()
      ? options.installedByUserId.trim()
      : null;
  const branch = options.branch ?? null;

  // Read manifest from cloned repo
  const manifestPath = join(tempDir, "spindle.json");
  if (!(await Bun.file(manifestPath).exists())) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error("No spindle.json found in repository");
  }

  const raw = await Bun.file(manifestPath).text();
  const manifest = stripHostReservedManifestFields(JSON.parse(raw) as SpindleManifest);

  if (!manifest.identifier || !validateIdentifier(manifest.identifier)) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(
      `Invalid identifier "${manifest.identifier}". Must match /^[a-z][a-z0-9_]*$/`
    );
  }
  manifest.github = normalizeSpindleHttpsUrl(manifest.github || options.github, "github", {
    required: true,
  });
  manifest.homepage = normalizeSpindleHttpsUrl(manifest.homepage, "homepage");

  // Check if already installed
  const db = getDb();
  const existing = db
    .query("SELECT id FROM extensions WHERE identifier = ?")
    .get(manifest.identifier);
  if (existing) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`Extension "${manifest.identifier}" is already installed`);
  }

  // Move temp dir to final location
  const extDir = extensionDir(manifest.identifier);
  const finalRepo = repoDir(manifest.identifier);
  mkdirSync(extDir, { recursive: true });

  // Move temp to repo dir
  try {
    moveSync(tempDir, finalRepo);
  } catch (err: any) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`Failed to move cloned repo to extension directory: ${err.message}`);
  }

  // Create storage dir
  mkdirSync(storageDir(manifest.identifier), { recursive: true });

  // Build if needed
  await buildExtension(manifest.identifier);
  applyStorageSeeds(manifest.identifier, manifest);

  // Insert into DB
  const id = uuidv4();
  db.run(
    `INSERT INTO extensions (
      id, identifier, name, version, author, description, github, homepage,
      permissions, enabled, metadata, install_scope, installed_by_user_id, branch
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    [
      id,
      manifest.identifier,
      manifest.name,
      manifest.version,
      manifest.author,
      manifest.description || "",
      manifest.github,
      manifest.homepage || "",
      JSON.stringify(manifest.permissions || []),
      JSON.stringify(options.metadata ?? {}),
      installScope,
      installedByUserId,
      branch,
    ]
  );

  return (await getExtension(id))!;
}

// ─── Update ──────────────────────────────────────────────────────────────

const LOCAL_GIT_COMMAND_TIMEOUT_MS = 15_000;
const GIT_FETCH_TIMEOUT_MS = 30_000;

function spawnFailureReason(
  proc: SpawnAsyncResult,
  timeoutMs: number
): string {
  if (proc.timedOut) {
    return `timed out after ${timeoutMs / 1000}s`;
  }
  return proc.stderr.trim() || proc.stdout.trim() || `exit code ${proc.exitCode}`;
}

async function runGitStep(
  repo: string,
  cmd: string[],
  label: string,
  options: { timeoutMs: number; ignoreStdout?: boolean }
): Promise<void> {
  const proc = await spawnAsync(cmd, {
    cwd: repo,
    timeoutMs: options.timeoutMs,
    ignoreStdout: options.ignoreStdout,
  });
  if (proc.exitCode === 0) return;

  throw new Error(
    `${label} failed: ${spawnFailureReason(proc, options.timeoutMs)}`
  );
}

function canonicalRealpath(path: string): string {
  return realpathSync.native(path);
}

function pathIdentity(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Verify the extension directory is its own Git root before mutations. */
export async function assertOwnedExtensionGitRoot(repo: string): Promise<string> {
  let canonicalRepo: string;
  try {
    canonicalRepo = canonicalRealpath(repo);
  } catch (error) {
    throw new Error(`Git root confinement failed for ${repo}: unable to resolve the repository path (${String(error)})`);
  }
  const proc = Bun.spawnSync({ cmd: ["git", "rev-parse", "--show-toplevel"], cwd: canonicalRepo, stdout: "pipe", stderr: "pipe" });
  const stdout = proc.stdout?.toString() ?? "";
  const stderr = proc.stderr?.toString() ?? "";
  if (proc.exitCode !== 0) {
    throw new Error(`Git root confinement failed for ${repo}: git rev-parse --show-toplevel failed: ${stderr.trim() || stdout.trim() || `exit code ${proc.exitCode}`}`);
  }
  const roots = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (roots.length !== 1) {
    throw new Error(`Git root confinement failed for ${repo}: git rev-parse --show-toplevel returned empty or multiple roots`);
  }
  let canonicalGitRoot: string;
  try {
    canonicalGitRoot = canonicalRealpath(roots[0]);
  } catch (error) {
    throw new Error(`Git root confinement failed for ${repo}: unable to resolve Git root ${roots[0]} (${String(error)})`);
  }
  if (pathIdentity(canonicalRepo) !== pathIdentity(canonicalGitRoot)) {
    throw new Error(`Git root confinement failed for ${repo}: deployed repo ${canonicalRepo} does not equal Git root ${canonicalGitRoot}`);
  }
  return canonicalRepo;
}

export async function update(identifier: string): Promise<ExtensionInfo> {
  const repo = repoDir(identifier);
  if (!existsSync(repo)) {
    throw new Error(`Extension repo not found: ${identifier}`);
  }

  // Read manifest up-front so we can honor `dev_mode` before touching the
  // working tree. Extensions with `dev_mode: true` keep their local repo
  // contents intact — we skip the remote reset and just rebuild
  // + relaunch from whatever the developer has on disk.
  const initialManifest = await readManifest(identifier);
  const devMode = (initialManifest as { dev_mode?: boolean }).dev_mode === true;

  if (!devMode) {
    await assertOwnedExtensionGitRoot(repo);
    // Fetch the checked-out branch first so a remote failure leaves the local
    // checkout untouched.
    await resetGitRepositoryToRemoteHead(
      repo,
      `Extension "${identifier}"`
    );
  }

  // Re-read manifest — in non-dev mode the remote reset may have modified it; in
  // dev mode we already have the current version.
  const manifest = devMode ? initialManifest : await readManifest(identifier);

  // Rebuild — only delete dist/ if it was locally built (not tracked in git).
  // Repos that ship pre-built dist/ should have those files preserved.
  const srcDir = join(repo, "src");
  const hasBuildableSrc =
    existsSync(srcDir) &&
    (existsSync(join(srcDir, "backend.ts")) || existsSync(join(srcDir, "frontend.ts")));

  if (hasBuildableSrc) {
    const distDir = join(repo, "dist");
    if (existsSync(distDir)) {
      const lsFiles = await spawnAsync(["git", "ls-files", "dist"], { cwd: repo });
      const distIsTracked = lsFiles.exitCode === 0 && lsFiles.stdout.trim().length > 0;
      if (!distIsTracked) {
        rmSync(distDir, { recursive: true });
      }
    }
  }
  return finishUpdate(identifier, manifest);
}

export async function replaceFromFiles(
  identifier: string,
  files: ReadonlyMap<string, Uint8Array>,
  illarinMetadata?: unknown,
): Promise<ExtensionInfo> {
  const checkout = writeCheckout(files);
  const repo = repoDir(identifier);
  const backup = `${checkout}_previous`;
  let saved = false;
  let swapped = false;
  let updated: ExtensionInfo;
  try {
    const manifest = await readManifestFromPath(join(checkout, "spindle.json"));
    if (manifest.identifier !== identifier) {
      throw new Error(`The delivered extension is "${manifest.identifier}", not "${identifier}"`);
    }
    renameSync(repo, backup);
    saved = true;
    renameSync(checkout, repo);
    swapped = true;
    updated = await finishUpdate(identifier, manifest, true, illarinMetadata);
  } catch (error) {
    if (swapped) rmSync(repo, { recursive: true, force: true });
    if (saved) renameSync(backup, repo);
    invalidateFrontendAssetsCache();
    throw error;
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
  try {
    rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[Spindle:${identifier}] Failed to remove previous checkout`, error);
  }
  return updated;
}

async function finishUpdate(identifier: string, manifest: SpindleManifest, fromIllarin = false, illarinMetadata?: unknown): Promise<ExtensionInfo> {
  const db = getDb();

  await buildExtension(identifier);
  applyStorageSeeds(identifier, manifest, !fromIllarin);

  db.transaction(() => {
    db.run(
      `UPDATE extensions SET name = ?, version = ?, author = ?, description = ?,
       github = ?, homepage = ?, permissions = ?, updated_at = unixepoch()
       WHERE identifier = ?`,
      [
        manifest.name,
        manifest.version,
        manifest.author,
        manifest.description || "",
        manifest.github,
        manifest.homepage || "",
        JSON.stringify(manifest.permissions || []),
        identifier,
      ],
    );
    syncPermissionGrants(identifier, manifest.permissions || [], !fromIllarin);
    if (illarinMetadata !== undefined) setMetadataEntry(identifier, "illarin", illarinMetadata);
  })();

  return (await getExtensionByIdentifier(identifier))!;
}

// ─── Remove ──────────────────────────────────────────────────────────────

export function remove(identifier: string): void {
  const db = getDb();
  const ext = db
    .query("SELECT id FROM extensions WHERE identifier = ?")
    .get(identifier) as { id: string } | null;

  if (!ext) throw new Error(`Extension not found: ${identifier}`);

  db.run("DELETE FROM extensions WHERE id = ?", [ext.id]);

  const dir = extensionDir(identifier);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
  invalidateFrontendAssetsCache();
}

// ─── Enable / Disable ────────────────────────────────────────────────────

export function enable(identifier: string): void {
  const db = getDb();
  const result = db.run(
    "UPDATE extensions SET enabled = 1, updated_at = unixepoch() WHERE identifier = ?",
    [identifier]
  );
  if (result.changes === 0) throw new Error(`Extension not found: ${identifier}`);

  // Grant non-privileged requested permissions on first enable
  const row = db
    .query("SELECT permissions, metadata FROM extensions WHERE identifier = ?")
    .get(identifier) as { permissions: string; metadata: string | null } | null;
  if (row) {
    if (!hasIllarinSource(row.metadata)) {
      const requested = parsePermissionsSafe<string>(row.permissions);
      grantRequestedPermissionsByDefault(identifier, requested);
    }
  }
}

export function disable(identifier: string): void {
  const db = getDb();
  const result = db.run(
    "UPDATE extensions SET enabled = 0, updated_at = unixepoch() WHERE identifier = ?",
    [identifier]
  );
  if (result.changes === 0) throw new Error(`Extension not found: ${identifier}`);
}

export function setMetadataEntry(identifier: string, key: string, value: unknown): void {
  getDb().run(
    "UPDATE extensions SET metadata = json_set(COALESCE(metadata, '{}'), ?, json(?)) WHERE identifier = ?",
    [`$.${key}`, JSON.stringify(value), identifier],
  );
}

// ─── Permissions ─────────────────────────────────────────────────────────

type ExtensionGrantTarget = {
  id: string;
  scope: string;
};

function extensionGrantsHaveScopeColumn(): boolean {
  try {
    return (getDb().query("PRAGMA table_info('extension_grants')").all() as Array<{ name: string }>)
      .some((column) => column.name === "scope");
  } catch {
    return false;
  }
}

function hostDerivedGrantScope(ext: {
  install_scope?: string | null;
  installed_by_user_id?: string | null;
}): string {
  const installScope =
    ext.install_scope === "user" || ext.install_scope === "operator" || ext.install_scope === "system"
      ? ext.install_scope
      : "system";
  try {
    return deriveEffectiveScope({
      installScope,
      installedByUserId: ext.installed_by_user_id,
      authenticatedSubject: ext.installed_by_user_id,
    });
  } catch {
    return "system";
  }
}

function loadExtensionGrantTarget(identifier: string): ExtensionGrantTarget | null {
  const db = getDb();
  try {
    const ext = db
      .query("SELECT id, install_scope, installed_by_user_id FROM extensions WHERE identifier = ?")
      .get(identifier) as {
        id: string;
        install_scope?: string | null;
        installed_by_user_id?: string | null;
      } | null;
    if (!ext) return null;
    return { id: ext.id, scope: hostDerivedGrantScope(ext) };
  } catch {
    const ext = db
      .query("SELECT id FROM extensions WHERE identifier = ?")
      .get(identifier) as { id: string } | null;
    if (!ext) return null;
    return { id: ext.id, scope: "system" };
  }
}

function resolveGrantScope(target: ExtensionGrantTarget, scope?: string): string {
  const requested = typeof scope === "string" ? scope.trim() : "";
  return requested || target.scope;
}

function getDeniedPermissions(identifier: string): Set<string> {
  const ext = loadExtensionGrantTarget(identifier);
  if (!ext) return new Set();
  const rows = getDb().query<{ permission: string }, [string, string]>(
    "SELECT permission FROM extension_permission_denials WHERE extension_id = ? AND scope = ?",
  ).all(ext.id, ext.scope);
  return new Set(rows.map(row => row.permission));
}

export function grantPermission(
  identifier: string,
  permission: string,
  scope?: string,
  acknowledgedNativeRunners = false,
): void {
  if (permission === NATIVE_RUNNER_PERMISSION && !acknowledgedNativeRunners) {
    throw new Error("Explicit approval is required to grant the native runner permission");
  }
  if (!isManagedPermission(permission)) {
    throw new Error(`Invalid permission: ${permission}`);
  }

  const ext = loadExtensionGrantTarget(identifier);
  if (!ext) throw new Error(`Extension not found: ${identifier}`);

  const db = getDb();
  if (permission === NATIVE_RUNNER_PERMISSION) {
    const row = db.query("SELECT permissions FROM extensions WHERE id = ?").get(ext.id) as { permissions: string } | null;
    const requested: unknown = row ? JSON.parse(row.permissions) : null;
    if (!Array.isArray(requested) || !requested.includes(NATIVE_RUNNER_PERMISSION)) {
      throw new Error("This extension does not request the native runner permission");
    }
  }
  const grantScope = resolveGrantScope(ext, scope);
  db.transaction(() => {
    if (extensionGrantsHaveScopeColumn()) {
      db.run("INSERT OR IGNORE INTO extension_grants (id, extension_id, permission, scope) VALUES (?, ?, ?, ?)",
        [uuidv4(), ext.id, permission, grantScope]);
    } else {
      db.run("INSERT OR IGNORE INTO extension_grants (id, extension_id, permission) VALUES (?, ?, ?)",
        [uuidv4(), ext.id, permission]);
    }
    db.run("DELETE FROM extension_permission_denials WHERE extension_id = ? AND permission = ? AND scope = ?",
      [ext.id, permission, grantScope]);
  })();
}

export function revokePermission(
  identifier: string,
  permission: string,
  scope?: string,
  explicit = true,
): void {
  if (explicit && !isManagedPermission(permission)) throw new Error(`Invalid permission: ${permission}`);
  const ext = loadExtensionGrantTarget(identifier);
  if (!ext) throw new Error(`Extension not found: ${identifier}`);

  const db = getDb();
  const grantScope = resolveGrantScope(ext, scope);
  db.transaction(() => {
    if (extensionGrantsHaveScopeColumn()) {
      db.run("DELETE FROM extension_grants WHERE extension_id = ? AND permission = ? AND scope = ?",
        [ext.id, permission, grantScope]);
    } else {
      db.run("DELETE FROM extension_grants WHERE extension_id = ? AND permission = ?", [ext.id, permission]);
    }
    if (explicit) {
      db.run("INSERT OR IGNORE INTO extension_permission_denials (extension_id, permission, scope) VALUES (?, ?, ?)",
        [ext.id, permission, grantScope]);
    }
  })();
}

export function getGrantedPermissions(
  identifier: string,
  scope?: string,
): SpindlePermission[] {
  const ext = loadExtensionGrantTarget(identifier);
  if (!ext) return [];

  const db = getDb();
  const grantScope = resolveGrantScope(ext, scope);
  const rows = extensionGrantsHaveScopeColumn()
    ? db
        .query("SELECT permission FROM extension_grants WHERE extension_id = ? AND scope = ?")
        .all(ext.id, grantScope) as { permission: string }[]
    : db
        .query("SELECT permission FROM extension_grants WHERE extension_id = ?")
        .all(ext.id) as { permission: string }[];

  return rows.map((r) => r.permission as SpindlePermission);
}

/** Grant row IDs change on revoke/regrant, including while a desktop client is offline. */
export function getDesktopCaptureGrantRevision(identifier: string, permission: string): string {
  const ext = loadExtensionGrantTarget(identifier);
  if (!ext) return "";
  const rows = extensionGrantsHaveScopeColumn()
    ? getDb().query("SELECT id FROM extension_grants WHERE extension_id = ? AND scope = ? AND permission IN (?, 'generation') ORDER BY id").all(ext.id, ext.scope, permission)
    : getDb().query("SELECT id FROM extension_grants WHERE extension_id = ? AND permission IN (?, 'generation') ORDER BY id").all(ext.id, permission);
  return JSON.stringify(rows);
}

export function hasPermission(
  identifier: string,
  permission: SpindlePermission,
  scope?: string,
): boolean {
  return getGrantedPermissions(identifier, scope).includes(permission);
}

// ─── Queries ─────────────────────────────────────────────────────────────

export async function list(): Promise<ExtensionInfo[]> {
  const db = getDb();
  const rows = db.query("SELECT * FROM extensions ORDER BY installed_at DESC").all() as any[];
  return Promise.all(rows.map(rowToExtensionInfo));
}

/** Lightweight rows for the periodic remote-HEAD monitor. */
export function listExtensionUpdateCandidates(): ExtensionUpdateCandidate[] {
  const db = getDb();
  const rows = db
    .query(
      `SELECT id, identifier, name, version, branch
       FROM extensions
       WHERE enabled = 1 AND json_extract(COALESCE(metadata, '{}'), '$.illarin') IS NULL
       ORDER BY installed_at DESC`
    )
    .all() as Array<{
      id: string;
      identifier: string;
      name: string;
      version: string;
      branch: string | null;
    }>;
  return rows.map((row) => ({ ...row, branch: row.branch || null }));
}

export async function listForUser(userId: string, role: string | null | undefined): Promise<ExtensionInfo[]> {
  if (role === "owner" || role === "admin") {
    return list();
  }

  const db = getDb();
  const rows = db
    .query(
      `SELECT * FROM extensions
       WHERE install_scope = 'operator' OR installed_by_user_id = ?
       ORDER BY installed_at DESC`
    )
    .all(userId) as any[];

  return Promise.all(rows.map(rowToExtensionInfo));
}

export async function getExtension(id: string): Promise<ExtensionInfo | null> {
  const db = getDb();
  const row = db.query("SELECT * FROM extensions WHERE id = ?").get(id) as any;
  return row ? rowToExtensionInfo(row) : null;
}

export async function getExtensionForUser(
  id: string,
  userId: string,
  role: string | null | undefined
): Promise<ExtensionInfo | null> {
  if (role === "owner" || role === "admin") {
    return getExtension(id);
  }

  const db = getDb();
  const row = db
    .query(
      `SELECT * FROM extensions
       WHERE id = ? AND (install_scope = 'operator' OR installed_by_user_id = ?)`
    )
    .get(id, userId) as any;

  return row ? rowToExtensionInfo(row) : null;
}

export function canManageExtension(
  extension: ExtensionInfo,
  userId: string,
  role: string | null | undefined
): boolean {
  if (role === "owner" || role === "admin") return true;
  const metadata = (extension.metadata || {}) as Record<string, unknown>;
  return (
    metadata.install_scope === "user" &&
    typeof metadata.installed_by_user_id === "string" &&
    metadata.installed_by_user_id === userId
  );
}

/** Lightweight ID-only variant used by frequent cached-status polling. */
export function getManageableExtensionIdsForUser(
  userId: string,
  role: string | null | undefined
): string[] {
  const db = getDb();
  if (role === "owner" || role === "admin") {
    return (db.query("SELECT id FROM extensions").all() as Array<{ id: string }>)
      .map((row) => row.id);
  }

  return (
    db
      .query(
        `SELECT id FROM extensions
         WHERE install_scope = 'user' AND installed_by_user_id = ?`
      )
      .all(userId) as Array<{ id: string }>
  ).map((row) => row.id);
}

export async function getExtensionByIdentifier(
  identifier: string
): Promise<ExtensionInfo | null> {
  const db = getDb();
  const row = db
    .query("SELECT * FROM extensions WHERE identifier = ?")
    .get(identifier) as any;
  return row ? rowToExtensionInfo(row) : null;
}

export async function getManifest(identifier: string): Promise<SpindleManifest> {
  return readManifest(identifier);
}

export async function getEnabledExtensions(): Promise<ExtensionInfo[]> {
  const db = getDb();
  const rows = db
    .query("SELECT * FROM extensions WHERE enabled = 1")
    .all() as any[];
  return Promise.all(rows.map(rowToExtensionInfo));
}

export function getEnabledExtensionIdentifiersForUser(userId: string): string[] {
  const db = getDb();
  const rows = db
    .query(`SELECT identifier FROM extensions
            WHERE enabled = 1 AND (install_scope = 'operator' OR installed_by_user_id = ?)
            ORDER BY identifier`)
    .all(userId) as { identifier: string }[];
  return rows.map((r) => r.identifier);
}

async function getFrontendBundlePathFromManifest(
  identifier: string,
  manifest: SpindleManifest,
): Promise<string | null> {
  return resolveRepoEntryFile(identifier, manifest.entry_frontend || "dist/frontend.js", "entry_frontend");
}

async function getWidgetFrontendBundlePathFromManifest(
  identifier: string,
  manifest: SpindleManifest,
): Promise<string | null> {
  const entry = (manifest as WidgetFrontendManifest).entry_frontend_widget;
  if (!entry) return null;
  return resolveRepoEntryFile(identifier, entry, "entry_frontend_widget");
}

export async function getFrontendBundlePath(identifier: string): Promise<string | null> {
  const bundlePath = await getFrontendBundlePathFromManifest(identifier, await readManifest(identifier));
  if (bundlePath) await assertSafeFrontendBundle(identifier, bundlePath);
  return bundlePath;
}

export async function getFrontendBundleCacheKey(identifier: string): Promise<string | null> {
  const bundlePath = await getFrontendBundlePath(identifier);
  if (!bundlePath) return null;

  try {
    const stat = statSync(bundlePath);
    return `${stat.size}-${Math.floor(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

export async function getWidgetFrontendBundlePath(identifier: string): Promise<string | null> {
  const bundlePath = await getWidgetFrontendBundlePathFromManifest(identifier, await readManifest(identifier));
  if (bundlePath) await assertSafeFrontendBundle(identifier, bundlePath);
  return bundlePath;
}

export async function getWidgetFrontendBundleCacheKey(identifier: string): Promise<string | null> {
  const bundlePath = await getWidgetFrontendBundlePath(identifier);
  if (!bundlePath) return null;

  try {
    const stat = statSync(bundlePath);
    return `${stat.size}-${Math.floor(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

async function getBackendEntryPathFromManifest(
  identifier: string,
  manifest: SpindleManifest,
  options: { verifySafety: boolean },
): Promise<string | null> {
  const entry = manifest.entry_backend || "dist/backend.js";
  const entryPath = resolveRepoEntryFile(identifier, entry, "entry_backend");
  if (!entryPath) return null;
  if (options.verifySafety) {
    await assertSafeBackendBundle(identifier, entryPath, declaredCapabilitiesFromManifest(manifest));
  }
  return entryPath;
}

export async function getBackendEntryPath(identifier: string): Promise<string | null> {
  return getBackendEntryPathFromManifest(identifier, await readManifest(identifier), {
    verifySafety: true,
  });
}

export function getStoragePath(identifier: string): string {
  const dir = resolveSpindleStoragePath(storageDir(identifier));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function getRepoPath(identifier: string): string {
  return repoDir(identifier);
}

export function getStoragePathForExtension(extension: ExtensionInfo): string {
  const metadata = (extension.metadata || {}) as Record<string, unknown>;
  const scope = metadata.install_scope;
  const owner = metadata.installed_by_user_id;

  if (scope === "user" && typeof owner === "string" && owner.trim()) {
    return getUserExtensionStoragePath(extension.identifier, owner);
  }

  return getStoragePath(extension.identifier);
}

export function getUserExtensionStoragePath(identifier: string, userId: string): string {
  const dir = resolveSpindleStoragePath(getUserExtensionPath(userId, identifier));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export async function importLocalExtensions(): Promise<{
  imported: ExtensionInfo[];
  skipped: Array<{ identifier?: string; path: string; reason: string }>;
}> {
  const base = extensionsDir();
  mkdirSync(base, { recursive: true });

  const imported: ExtensionInfo[] = [];
  const skipped: Array<{ identifier?: string; path: string; reason: string }> = [];

  const dirs = readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => !name.startsWith("_temp_"));

  for (const dirName of dirs) {
    const candidateRoot = join(base, dirName);

    try {
      const nestedManifestPath = join(candidateRoot, "repo", "spindle.json");
      const nestedSpindleFilePath = join(candidateRoot, "repo", "spindlefile");
      const nestedSpindleFileJsonPath = join(candidateRoot, "repo", "spindlefile.json");
      const rootManifestPath = join(candidateRoot, "spindle.json");
      const rootSpindleFilePath = join(candidateRoot, "spindlefile");
      const rootSpindleFileJsonPath = join(candidateRoot, "spindlefile.json");

      let manifestPath: string | null = null;
      if (await Bun.file(nestedManifestPath).exists()) manifestPath = nestedManifestPath;
      else if (await Bun.file(nestedSpindleFilePath).exists()) manifestPath = nestedSpindleFilePath;
      else if (await Bun.file(nestedSpindleFileJsonPath).exists()) manifestPath = nestedSpindleFileJsonPath;
      else if (await Bun.file(rootManifestPath).exists()) manifestPath = rootManifestPath;
      else if (await Bun.file(rootSpindleFilePath).exists()) manifestPath = rootSpindleFilePath;
      else if (await Bun.file(rootSpindleFileJsonPath).exists()) manifestPath = rootSpindleFileJsonPath;
      else {
        skipped.push({
          path: candidateRoot,
          reason: "No spindle manifest found (spindle.json/spindlefile)",
        });
        continue;
      }

      const manifest = await readManifestFromPath(manifestPath, {
        allowMissingGithub: true,
      });

      // If user dropped the repo directly under extensions/<folder>, normalize layout
      if (
        manifestPath === rootManifestPath ||
        manifestPath === rootSpindleFilePath ||
        manifestPath === rootSpindleFileJsonPath
      ) {
        const desiredRoot = extensionDir(manifest.identifier);

        // If folder name differs from manifest identifier, move folder first
        if (candidateRoot !== desiredRoot) {
          if (existsSync(desiredRoot)) {
            throw new Error(
              `Target directory already exists for identifier ${manifest.identifier}`
            );
          }
          moveSync(candidateRoot, desiredRoot);
        }

        await ensureRepoLayoutForIdentifier(manifest.identifier);
      } else {
        // Already nested layout, but ensure root directory matches identifier if needed
        const desiredRoot = extensionDir(manifest.identifier);
        if (candidateRoot !== desiredRoot) {
          if (existsSync(desiredRoot)) {
            throw new Error(
              `Target directory already exists for identifier ${manifest.identifier}`
            );
          }
          moveSync(candidateRoot, desiredRoot);
        }
      }

      mkdirSync(storageDir(manifest.identifier), { recursive: true });
      await buildExtension(manifest.identifier);
      applyStorageSeeds(manifest.identifier, manifest);
      insertExtensionFromManifest(manifest);

      const ext = await getExtensionByIdentifier(manifest.identifier);
      if (ext) imported.push(ext);
    } catch (err: any) {
      skipped.push({
        path: candidateRoot,
        reason: err?.message || "Unknown error",
      });
    }
  }

  return { imported, skipped };
}

// ─── Branch Management ────────────────────────────────────────────────────

/** List remote branches from a GitHub URL (pre-install discovery). */
export function listRemoteBranches(githubUrl: string): string[] {
  const proc = Bun.spawnSync({
    cmd: ["git", "ls-remote", "--heads", githubUrl],
    timeout: 15_000,
  });
  if (proc.exitCode !== 0) {
    throw new Error(`Failed to list remote branches: ${proc.stderr.toString()}`);
  }
  const output = proc.stdout.toString().trim();
  if (!output) return [];
  return output
    .split("\n")
    .map((line) => line.replace(/^.*refs\/heads\//, ""))
    .filter(Boolean);
}

/** List branches for an already-installed extension by querying its remote. */
export function getBranches(identifier: string): { current: string | null; branches: string[] } {
  const repo = repoDir(identifier);
  if (!existsSync(repo)) {
    throw new Error(`Extension repo not found: ${identifier}`);
  }
  assertOwnGitRepositoryPath(repo, `Extension "${identifier}"`);

  // Get current branch
  const headProc = Bun.spawnSync({
    cmd: ["git", "rev-parse", "--abbrev-ref", "HEAD"],
    cwd: repo,
  });
  const current = headProc.exitCode === 0 ? headProc.stdout.toString().trim() : null;

  // List remote branches
  const proc = Bun.spawnSync({
    cmd: ["git", "ls-remote", "--heads", "origin"],
    cwd: repo,
    timeout: 15_000,
  });
  if (proc.exitCode !== 0) {
    return { current, branches: current ? [current] : [] };
  }
  const output = proc.stdout.toString().trim();
  const branches = output
    ? output
        .split("\n")
        .map((line) => line.replace(/^.*refs\/heads\//, ""))
        .filter(Boolean)
    : [];

  return { current, branches };
}

/** Switch an installed extension to a different branch, rebuild, and update DB. */
export async function switchBranch(
  identifier: string,
  branch: string
): Promise<ExtensionInfo> {
  const repo = repoDir(identifier);
  if (!existsSync(repo)) {
    throw new Error(`Extension repo not found: ${identifier}`);
  }
  const initialManifest = await readManifest(identifier);
  if ((initialManifest as { dev_mode?: boolean }).dev_mode === true) {
    throw new Error(`Cannot switch branches for dev_mode extension: ${identifier}`);
  }
  await assertOwnedExtensionGitRoot(repo);

  // Clean working tree
  await runGitStep(repo, ["git", "checkout", "."], "git checkout .", {
    ignoreStdout: true,
    timeoutMs: LOCAL_GIT_COMMAND_TIMEOUT_MS,
  });
  await runGitStep(repo, ["git", "clean", "-fd"], "git clean -fd", {
    ignoreStdout: true,
    timeoutMs: LOCAL_GIT_COMMAND_TIMEOUT_MS,
  });

  // Widen the fetch refspec — shallow/single-branch clones only track one branch
  await runGitStep(
    repo,
    ["git", "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
    "git config remote.origin.fetch",
    { timeoutMs: LOCAL_GIT_COMMAND_TIMEOUT_MS }
  );

  // Fetch the target branch (--depth=1 to keep it shallow)
  await runGitStep(
    repo,
    ["git", "fetch", "--depth", "1", "origin", branch],
    `git fetch ${branch}`,
    { timeoutMs: GIT_FETCH_TIMEOUT_MS }
  );

  // Checkout the branch
  await runGitStep(
    repo,
    ["git", "checkout", "-B", branch, `origin/${branch}`],
    `git checkout ${branch}`,
    { timeoutMs: LOCAL_GIT_COMMAND_TIMEOUT_MS }
  );

  // Re-read manifest
  const manifest = await readManifest(identifier);

  const db = getDb();

  // Rebuild — only delete dist/ if it was locally built (not tracked in git).
  // Repos that ship pre-built dist/ should have those files preserved.
  const srcDir = join(repo, "src");
  const hasBuildableSrc =
    existsSync(srcDir) &&
    (existsSync(join(srcDir, "backend.ts")) || existsSync(join(srcDir, "frontend.ts")));

  if (hasBuildableSrc) {
    const distDir = join(repo, "dist");
    if (existsSync(distDir)) {
      const lsFiles = await spawnAsync(["git", "ls-files", "dist"], { cwd: repo });
      const distIsTracked = lsFiles.exitCode === 0 && lsFiles.stdout.trim().length > 0;
      if (!distIsTracked) {
        rmSync(distDir, { recursive: true });
      }
    }
  }
  await buildExtension(identifier);
  applyStorageSeeds(identifier, manifest);

  // Update DB
  db.run(
    `UPDATE extensions SET name = ?, version = ?, author = ?, description = ?,
     github = ?, homepage = ?, permissions = ?, branch = ?, updated_at = unixepoch()
     WHERE identifier = ?`,
    [
      manifest.name,
      manifest.version,
      manifest.author,
      manifest.description || "",
      manifest.github,
      manifest.homepage || "",
      JSON.stringify(manifest.permissions || []),
      branch,
      identifier,
    ]
  );

  syncPermissionGrants(identifier, manifest.permissions || []);

  return (await getExtensionByIdentifier(identifier))!;
}

// ─── Helpers ─────────────────────────────────────────────────────────────

async function rowToExtensionInfo(row: any): Promise<ExtensionInfo> {
  const identifier = row.identifier;
  const permissions: SpindlePermission[] = parsePermissionsSafe<SpindlePermission>(row.permissions);
  const granted = getGrantedPermissions(identifier);

  let hasFrontend = false;
  let hasBackend = false;
  try {
    const manifest = await readManifest(identifier);
    hasFrontend = (await getFrontendBundlePathFromManifest(identifier, manifest)) !== null;
    // Listing reports bundle presence only. The worker execution path still
    // calls getBackendEntryPath(), which performs the fail-closed safety scan.
    hasBackend = (await getBackendEntryPathFromManifest(identifier, manifest, {
      verifySafety: false,
    })) !== null;
  } catch {
    // Extension files may not exist
  }

  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(row.metadata || "{}") || {};
  } catch {
    metadata = {};
  }

  metadata.install_scope = row.install_scope || "operator";
  metadata.installed_by_user_id = row.installed_by_user_id || null;
  metadata.branch = row.branch || null;

  return {
    id: row.id,
    identifier,
    name: row.name,
    version: row.version,
    author: row.author,
    description: row.description || "",
    github: row.github,
    homepage: row.homepage || "",
    permissions,
    granted_permissions: granted,
    enabled: row.enabled === 1,
    installed_at: row.installed_at,
    updated_at: row.updated_at,
    has_frontend: hasFrontend,
    has_backend: hasBackend,
    // Reflect actual worker state. The previous literal "stopped : stopped"
    // ternary always reported stopped, masking running workers in the UI.
    // Lazy require avoids a circular import (lifecycle.ts already imports
    // managerSvc), which would otherwise resolve isRunning to undefined on
    // first load.
    status: (require("./lifecycle") as typeof import("./lifecycle")).isRunning(row.id) ? "running" : "stopped",
    metadata,
  };
}
