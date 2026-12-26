import type {
  AstNode,
  TextNode,
  MacroNode,
  ScopedMacroNode,
  MacroEnv,
  MacroExecContext,
  MacroDiagnostic,
  EvaluateResult,
  MacroFlags,
} from "./types";
import { parse, ESCAPED_OPEN, ESCAPED_CLOSE } from "./MacroParser";
import { MacroRegistry } from "./MacroRegistry";
import { restoreLiteralBraces } from "./literal-braces";
import {
  macroInterceptorChain,
  OwnedMacroResultError,
  type MacroInterceptorEnv,
  type MacroInterceptorPhase,
} from "../spindle/macro-interceptor";
import { INTERNAL_PRESET_METADATA_KEY, readOwnPresetMetadata } from "../spindle/preset-metadata-context";

const DEFAULT_MAX_MACRO_RESOLUTIONS = 10_000;
const ASYNC_UNWIND_INTERVAL = 64;

export interface EvaluateOptions {
  phase?: MacroInterceptorPhase;
  sourceHint?: string;
  sourceOwner?: "host" | { extensionIdentifier: string };
  /** Dispatch owned sources even when the template is empty or lacks native macro markers. */
  alwaysDispatchOwned?: boolean;
  /** Per-assembly correlation identifier exposed to macro interceptors. */
  assemblyId?: string;
  /** Safety budget for one evaluate() call. This is a work cap, not a nesting cap. */
  maxMacroResolutions?: number;
  /** Keep literal-brace shielding for a later macro pass in prompt assembly. */
  deferLiteralBraceRestore?: boolean;
}

interface EvaluationState {
  diagnostics: MacroDiagnostic[];
  macroResolutions: number;
  maxMacroResolutions: number;
  activeExpansions: Set<string>;
  halted: boolean;
  sourceOwner?: EvaluateOptions["sourceOwner"];
}

const HAS_MACRO_RE = /\{\{|<(?:user|char|bot)>/i;

/**
 * Evaluate a macro template string, resolving all macros using the provided
 * environment and registry.
 */
export async function evaluate(
  input: string,
  env: MacroEnv,
  registry: MacroRegistry,
  options?: EvaluateOptions,
): Promise<EvaluateResult> {
  const hasMacro = HAS_MACRO_RE.test(input);
  if (typeof options?.sourceOwner === "object" && (options.alwaysDispatchOwned || hasMacro)) {
    env.signal?.throwIfAborted();
    const { extensionIdentifier } = options.sourceOwner;
    const owned = await macroInterceptorChain.runOwned({
      template: input,
      env: snapshotEnvForInterceptor(env, options.alwaysDispatchOwned ? extensionIdentifier : undefined),
      commit: env.commit !== false,
      phase: options.phase ?? "other", sourceHint: options.sourceHint,
      sourceOwner: options.sourceOwner,
      ...(options.assemblyId ? { assemblyId: options.assemblyId } : {}),
      userId: typeof env.extra?.userId === "string" ? env.extra.userId : undefined,
    });
    if (owned) {
      return {
        text: owned.text, diagnostics: [], touchedVars: new Set(owned.touchedVars),
        cacheable: !owned.volatile && !owned.opaque,
        ...(owned.history ? { history: owned.history } : {}),
      };
    }
    if (options.alwaysDispatchOwned) {
      throw new OwnedMacroResultError(
        extensionIdentifier,
        "owner handler is not registered or opted in",
      );
    }
  }

  if (!input) return { text: "", diagnostics: [], touchedVars: EMPTY_TOUCHED_VARS, cacheable: true };

  // Fast-path: skip the entire lex/parse/evaluate pipeline when there are
  // no macro markers in the input (the vast majority of stored chat messages).
  if (!hasMacro) {
    return {
      text: options?.deferLiteralBraceRestore
        ? input
        : restoreLiteralBraces(input),
      diagnostics: [],
      touchedVars: EMPTY_TOUCHED_VARS,
      cacheable: true,
    };
  }

  // Pre-process: legacy syntax conversion
  let processed = preprocessLegacy(input);

  const diagnostics: MacroDiagnostic[] = [];
  const state: EvaluationState = {
    diagnostics,
    macroResolutions: 0,
    maxMacroResolutions: options?.maxMacroResolutions ?? DEFAULT_MAX_MACRO_RESOLUTIONS,
    activeExpansions: new Set(),
    halted: false,
    sourceOwner: options?.sourceOwner,
  };
  let text = processed;

  const userId = typeof env.extra?.userId === "string" ? env.extra.userId : undefined;
  const runInterceptors = options?.sourceOwner !== "host" && macroInterceptorChain.count > 0;
  const phase = options?.phase ?? "other";
  const sourceHint = options?.sourceHint;

  // Fingerprint accumulator. Wrapped env records var reads via
  // env.variables.*.get/has; volatile macros flip cacheable=false.
  const fingerprint = { touched: new Set<string>(), cacheable: true };
  const recordingEnv = wrapEnvForFingerprint(env, fingerprint);

  // Iterative evaluation: most macros are now recursively expanded inline
  // (see evaluateMacroNode). The outer loop acts as a safety net for the
  // rare case where a macro result depends on state mutated by a later macro
  // in the same template that hasn't been evaluated yet.
  const MAX_ITERATIONS = 2;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    if (env.signal?.aborted) throw env.signal.reason ?? new DOMException("Aborted", "AbortError");

    if (runInterceptors) {
      const interceptorResult = await macroInterceptorChain.run({
        template: text,
        env: snapshotEnvForInterceptor(env),
        commit: env.commit !== false,
        phase,
        ...(sourceHint ? { sourceHint } : {}),
        ...(userId !== undefined ? { userId } : {}),
      });
      text = interceptorResult.text;
      for (const v of interceptorResult.touchedVars) fingerprint.touched.add(v);
      if (interceptorResult.volatile || interceptorResult.opaque) {
        fingerprint.cacheable = false;
      }
      if (!text.includes("{{")) break;
    }

    const ast = parseForEvaluation(text, state);
    if (!ast) break;
    const result = await evaluateNodes(ast, recordingEnv, registry, 0, 0, state);
    if (result === text) break; // No change — converged
    text = result;
    if (!text.includes("{{")) break; // No more macros to resolve
  }

  // Post-process: unescape remaining escaped braces
  const postprocessed = postprocess(text);
  const final = options?.deferLiteralBraceRestore
    ? postprocessed
    : restoreLiteralBraces(postprocessed);

  return { text: final, diagnostics, touchedVars: fingerprint.touched, cacheable: fingerprint.cacheable };
}

const EMPTY_TOUCHED_VARS: ReadonlySet<string> = new Set<string>();

/**
 * Offer one complete character prompt source to extension evaluators, then
 * continue the host's normal evaluation with the returned text.
 */
async function resolvePromptSource(
  input: string,
  sourceHint: string,
  env: MacroEnv,
): Promise<string | undefined> {
  if (macroInterceptorChain.count === 0) return undefined;

  const userId = typeof env.extra?.userId === "string" ? env.extra.userId : undefined;
  const result = await macroInterceptorChain.run({
    template: input,
    env: snapshotEnvForInterceptor(env),
    commit: env.commit !== false,
    phase: "prompt",
    sourceHint,
    ...(userId !== undefined ? { userId } : {}),
  });
  if (env._fingerprint) {
    for (const variable of result.touchedVars) env._fingerprint.touched.add(variable);
    if (result.volatile || result.opaque) env._fingerprint.cacheable = false;
  }

  return result.text;
}

function wrapEnvForFingerprint(
  env: MacroEnv,
  fingerprint: { touched: Set<string>; cacheable: boolean },
): MacroEnv {
  const wrappedVars = {
    local: makeRecordingMap(env.variables.local, "local", fingerprint.touched),
    global: makeRecordingMap(env.variables.global, "global", fingerprint.touched),
    chat: makeRecordingMap(env.variables.chat, "chat", fingerprint.touched),
  };
  return new Proxy(env, {
    get(target, prop, receiver) {
      if (prop === "variables") return wrappedVars;
      if (prop === "_fingerprint") return fingerprint;
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      if (prop === "variables" || prop === "_fingerprint") return true;
      return Reflect.set(target, prop, value, receiver);
    },
  }) as MacroEnv;
}

function makeRecordingMap(
  source: Map<string, string>,
  scope: "local" | "global" | "chat",
  sink: Set<string>,
): Map<string, string> {
  return new Proxy(source, {
    get(target, prop, receiver) {
      if (prop === "get") {
        return (key: string) => {
          sink.add(`${scope}:${key}`);
          return target.get(key);
        };
      }
      if (prop === "has") {
        return (key: string) => {
          sink.add(`${scope}:${key}`);
          return target.has(key);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function preprocessLegacy(input: string): string {
  // Convert {{time_UTC+2}} → {{time::UTC+2}} pattern
  return input.replace(/\{\{time_([^}]+)\}\}/g, "{{time::$1}}");
}

function postprocess(text: string): string {
  // Convert sentinel characters back to actual braces
  return text.replaceAll(ESCAPED_OPEN, "{").replaceAll(ESCAPED_CLOSE, "}");
}

async function evaluateNodes(
  nodes: AstNode[],
  env: MacroEnv,
  registry: MacroRegistry,
  globalOffset: number,
  depth: number,
  state: EvaluationState,
): Promise<string> {
  if (state.halted) return "";

  // Deep finite macro trees should not be rejected, but periodically yielding
  // prevents recursive async evaluation from monopolizing the JS stack.
  if (depth > 0 && depth % ASYNC_UNWIND_INTERVAL === 0) {
    await Promise.resolve();
  }

  if (env.signal?.aborted) {
    throw env.signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  if (!consumeMacroBudget(nodes, state)) {
    return "";
  }

  let result = "";

  for (const node of nodes) {
    if (state.halted) break;

    switch (node.type) {
      case "text":
        result += node.value;
        break;

      case "macro":
        result += await evaluateMacroNode(node, env, registry, globalOffset, depth, state);
        break;

      case "scoped_macro":
        result += await evaluateScopedMacroNode(node, env, registry, globalOffset, depth, state);
        break;
    }
  }

  return result;
}

/**
 * Strip "structural" leading/trailing whitespace from a macro argument — the
 * newline + indentation a template author types when laying a nested macro out
 * across multiple lines for readability, e.g.
 *
 *   {{setvar::cotexpand::
 *     {{join::{{newline}}::...}}
 *   }}
 *
 * Without this, the `\n  ` after `::` and the `\n` before the closing `}}` are
 * captured as part of the argument and leak into the stored value (and then
 * accumulate across rounds). We only strip whitespace runs that CONTAIN A
 * NEWLINE, and only from the first/last nodes when they are literal text. That
 * deliberately preserves:
 *   - whitespace produced by a macro — {{join::{{newline}}::...}} keeps its
 *     "\n" separator, because {{newline}} is a macro node, never a boundary
 *     text node;
 *   - inline padding the author typed on one line — {{join:: | ::a::b}} keeps
 *     " | " and {{setvar::x:: - }} keeps " - ", since those runs have no newline.
 *
 * Returns the original array unchanged (no allocation) when nothing is trimmed,
 * which is the common case. Never mutates the input (the AST is cached).
 */
export function stripArgFraming(nodes: AstNode[]): AstNode[] {
  if (nodes.length === 0) return nodes;

  // Single text node: strip both ends.
  if (nodes.length === 1) {
    const only = nodes[0];
    if (only.type !== "text") return nodes;
    const stripped = stripTrailingLineWs(stripLeadingLineWs(only.value));
    if (stripped === only.value) return nodes;
    return stripped === "" ? [] : [{ type: "text", value: stripped }];
  }

  let out: AstNode[] | null = null;

  const first = nodes[0];
  if (first.type === "text") {
    const stripped = stripLeadingLineWs(first.value);
    if (stripped !== first.value) {
      out = nodes.slice();
      if (stripped === "") out.shift();
      else out[0] = { type: "text", value: stripped } satisfies TextNode;
    }
  }

  const arr = out ?? nodes;
  const lastIdx = arr.length - 1;
  const last = arr[lastIdx];
  if (lastIdx >= 0 && last.type === "text") {
    const stripped = stripTrailingLineWs(last.value);
    if (stripped !== last.value) {
      if (!out) out = nodes.slice();
      const i = out.length - 1;
      if (stripped === "") out.pop();
      else out[i] = { type: "text", value: stripped } satisfies TextNode;
    }
  }

  return out ?? nodes;
}

/** Remove a leading whitespace run only when it spans a line break. */
function stripLeadingLineWs(value: string): string {
  const m = /^\s+/.exec(value);
  return m && m[0].includes("\n") ? value.slice(m[0].length) : value;
}

/** Remove a trailing whitespace run only when it spans a line break. */
function stripTrailingLineWs(value: string): string {
  const m = /\s+$/.exec(value);
  return m && m[0].includes("\n") ? value.slice(0, value.length - m[0].length) : value;
}

async function evaluateMacroNode(
  node: MacroNode,
  env: MacroEnv,
  registry: MacroRegistry,
  globalOffset: number,
  depth: number,
  state: EvaluationState,
): Promise<string> {
  const def = registry.getMacro(node.name);
  const origin = registry.getMacroOrigin(node.name);

  // Preset/request macros override extension registrations, but never system
  // macros. This keeps host behavior stable while allowing presets to define
  // their own values without an extension globally shadowing them.
  const dynamicKey = node.name.toLowerCase();
  const dynamicLookup = env._dynamicMacrosLower;
  if (origin?.kind !== "system" && dynamicLookup && dynamicLookup.has(dynamicKey)) {
    if (env._fingerprint) env._fingerprint.cacheable = false;
    const dynamic = dynamicLookup.get(dynamicKey)!;
    let rawResult: string;
    if (typeof dynamic === "string") {
      rawResult = dynamic;
    } else if (typeof dynamic === "function") {
      rawResult = String(
        await Promise.resolve(
          dynamic(buildExecContext(node, [], env, registry, globalOffset, depth, state))
        )
      );
    } else if (typeof dynamic === "object" && dynamic.handler) {
      rawResult = String(
        await Promise.resolve(
          dynamic.handler(buildExecContext(node, [], env, registry, globalOffset, depth, state))
        )
      );
    } else {
      rawResult = String(dynamic);
    }
    // Dynamic macros don't carry a terminal flag, so always check for nested
    // macros to stay consistent with registry macro behavior.
    return await expandIfNeeded(rawResult, env, registry, globalOffset, depth, state);
  }

  if (!def) {
    // Unknown macro — pass through as-is. The source text is used because the
    // parsed form loses spelling, such as shorthand operands and bare separators.
    // An unterminated macro is rebuilt so it cannot capture later text, and so is
    // one with escaped braces, whose escapes must still be consumed.
    if (node.unterminated || /\\[{}]/.test(node.raw)) return reconstructMacro(node);
    return node.raw;
  }

  if (def.volatile && env._fingerprint) env._fingerprint.cacheable = false;

  // Resolve arguments (unless handler wants raw AST)
  let resolvedArgs: string[];
  if (def.delayArgResolution) {
    resolvedArgs = [];
  } else {
    resolvedArgs = [];
    for (const argNodes of node.args) {
      resolvedArgs.push(
        await evaluateNodes(stripArgFraming(argNodes), env, registry, globalOffset, depth + 1, state)
      );
      if (state.halted) return "";
    }
  }

  if (state.halted) return "";

  const ctx = buildExecContext(node, resolvedArgs, env, registry, globalOffset, depth, state);

  try {
    const rawResult = String(await Promise.resolve(def.handler(ctx)));

    // Recursive inline expansion: if the handler returned text containing
    // unresolved macros, expand them immediately rather than deferring to
    // the next outer pass. This collapses multi-pass chains (e.g.
    // {{getvar::x}} → "{{user}}" → "Alice") into a single depth-first pass.
    // Terminal macros (guaranteed never to return {{...}}) skip the check.
    if (!def.terminal) {
      return await expandIfNeeded(rawResult, env, registry, globalOffset, depth, state);
    }

    return rawResult;
  } catch (err: any) {
    state.diagnostics.push({
      level: "error",
      message: `Error in macro {{${node.name}}}: ${err.message}`,
      macroName: node.name,
      offset: node.offset,
    });
    return "";
  }
}

/**
 * If `text` contains unresolved macro markers, parse and recursively evaluate
 * it inline. Returns the original text when no markers remain or when
 * expansion converges (no change).
 */
async function expandIfNeeded(
  text: string,
  env: MacroEnv,
  registry: MacroRegistry,
  globalOffset: number,
  depth: number,
  state: EvaluationState,
): Promise<string> {
  if (!text.includes("{{") || state.halted) return text;
  if (state.activeExpansions.has(text)) {
    state.diagnostics.push({
      level: "error",
      message: "Recursive macro expansion detected; leaving unresolved macro text",
    });
    return text;
  }

  const innerAst = parseForEvaluation(text, state);
  if (!innerAst) return text;

  state.activeExpansions.add(text);
  let expanded: string;
  try {
    expanded = await evaluateNodes(innerAst, env, registry, globalOffset, depth + 1, state);
  } finally {
    state.activeExpansions.delete(text);
  }
  // Convergence guard: avoid infinite recursion from self-referential
  // variables (e.g., x = "{{getvar::x}}") by checking if expansion
  // actually changed the text.
  return expanded !== text ? expanded : text;
}

async function evaluateScopedMacroNode(
  node: ScopedMacroNode,
  env: MacroEnv,
  registry: MacroRegistry,
  globalOffset: number,
  depth: number,
  state: EvaluationState,
): Promise<string> {
  const def = registry.getMacro(node.name);

  if (!def) {
    // Unknown scoped macro — evaluate body and return it
    return await evaluateNodes(node.body, env, registry, globalOffset, depth + 1, state);
  }

  if (def.volatile && env._fingerprint) env._fingerprint.cacheable = false;

  // Resolve arguments
  let resolvedArgs: string[];
  if (def.delayArgResolution) {
    resolvedArgs = [];
  } else {
    resolvedArgs = [];
    for (const argNodes of node.args) {
      resolvedArgs.push(
        await evaluateNodes(stripArgFraming(argNodes), env, registry, globalOffset, depth + 1, state)
      );
      if (state.halted) return "";
    }
  }

  // Delayed-resolution scoped macros (currently {{if}}) need access to the raw
  // body so they can choose which branch to resolve without triggering side
  // effects in the unselected branch.
  const body = def.delayArgResolution
    ? reconstructNodes(node.body)
    : await evaluateNodes(node.body, env, registry, globalOffset, depth + 1, state);

  if (state.halted) return "";

  const ctx: MacroExecContext = {
    name: node.name,
    args: resolvedArgs,
    rawArgs: node.args,
    flags: node.flags,
    commit: env.commit !== false,
    isScoped: true,
    body,
    bodySource: node.bodySource ?? body,
    bodyRaw: node.body,
    offset: node.offset,
    globalOffset,
    env,
    resolve: (text: string) => {
      const innerAst = parseForEvaluation(text, state);
      return innerAst ? evaluateNodes(innerAst, env, registry, globalOffset, depth + 1, state) : text;
    },
    resolveNodes: (nodes: AstNode[]) =>
      evaluateNodes(nodes, env, registry, globalOffset, depth + 1, state),
    ...(state.sourceOwner === "host"
      ? {
          resolvePromptSource: (input: string, sourceHint: string) =>
            resolvePromptSource(input, sourceHint, env),
        }
      : {}),
    warn: (message: string) => {
      state.diagnostics.push({ level: "warn", message, macroName: node.name, offset: node.offset });
    },
  };

  try {
    const rawResult = String(await Promise.resolve(def.handler(ctx)));

    // Recursive inline expansion — same pattern as evaluateMacroNode.
    if (!def.terminal) {
      return await expandIfNeeded(rawResult, env, registry, globalOffset, depth, state);
    }

    return rawResult;
  } catch (err: any) {
    state.diagnostics.push({
      level: "error",
      message: `Error in scoped macro {{${node.name}}}: ${err.message}`,
      macroName: node.name,
      offset: node.offset,
    });
    return "";
  }
}

function buildExecContext(
  node: MacroNode,
  resolvedArgs: string[],
  env: MacroEnv,
  registry: MacroRegistry,
  globalOffset: number,
  depth: number,
  state: EvaluationState,
): MacroExecContext {
  return {
    name: node.name,
    args: resolvedArgs,
    rawArgs: node.args,
    flags: node.flags,
    commit: env.commit !== false,
    isScoped: false,
    body: "",
    bodySource: "",
    bodyRaw: [],
    offset: node.offset,
    globalOffset,
    env,
    resolve: (text: string) => {
      const innerAst = parseForEvaluation(text, state);
      return innerAst ? evaluateNodes(innerAst, env, registry, globalOffset, depth + 1, state) : text;
    },
    resolveNodes: (nodes: AstNode[]) =>
      evaluateNodes(nodes, env, registry, globalOffset, depth + 1, state),
    ...(state.sourceOwner === "host"
      ? {
          resolvePromptSource: (input: string, sourceHint: string) =>
            resolvePromptSource(input, sourceHint, env),
        }
      : {}),
    warn: (message: string) => {
      state.diagnostics.push({ level: "warn", message, macroName: node.name, offset: node.offset });
    },
  };
}

function parseForEvaluation(input: string, state: EvaluationState): AstNode[] | null {
  try {
    return parse(input);
  } catch (err: any) {
    state.diagnostics.push({
      level: "error",
      message: `Macro parse failed: ${err?.message || String(err)}`,
    });
    state.halted = true;
    return null;
  }
}

function consumeMacroBudget(nodes: AstNode[], state: EvaluationState): boolean {
  if (state.halted) return false;

  let count = 0;
  for (const node of nodes) {
    if (node.type === "macro" || node.type === "scoped_macro") count++;
  }
  if (count === 0) return true;

  state.macroResolutions += count;
  if (state.macroResolutions <= state.maxMacroResolutions) return true;

  state.halted = true;
  state.diagnostics.push({
    level: "error",
    message: `Macro resolution budget exceeded (${state.maxMacroResolutions})`,
  });
  return false;
}

function snapshotEnvForInterceptor(env: MacroEnv, presetOwner?: string): MacroInterceptorEnv {
  const dyn: Record<string, string> = {};
  for (const k of Object.keys(env.dynamicMacros || {})) {
    const v = env.dynamicMacros[k];
    if (typeof v === "string") dyn[k] = v;
  }
  const extra = { ...env.extra };
  const frame = presetOwner ? env.ownedPresetFrame : undefined;
  if (frame && Array.isArray(extra.messages)) {
    extra.messages = extra.messages.map(message => frame.contents.has(message.id)
      ? { ...message, content: frame.contents.get(message.id) } : message);
  }
  if (presetOwner) {
    const ownMetadata = readOwnPresetMetadata(
      { [INTERNAL_PRESET_METADATA_KEY]: extra.presetMetadata },
      presetOwner,
    );
    extra.presetMetadata = ownMetadata === undefined ? {} : { [presetOwner]: ownMetadata };
    extra.activatedWorldInfoEntries = env.ownedPresetWorldInfoEntries;
  }
  return {
    commit: env.commit !== false,
    names: { ...env.names },
    character: { ...env.character },
    chat: { ...env.chat },
    system: { ...env.system },
    variables: {
      local: Object.fromEntries(env.variables.local),
      global: Object.fromEntries(env.variables.global),
      chat: { ...Object.fromEntries(env.variables.chat), ...frame?.variables },
    },
    ...(env.promptBlock
      ? {
          promptBlock: {
            ...(env.promptBlock.id !== undefined ? { id: env.promptBlock.id } : {}),
            ...(env.promptBlock.name !== undefined ? { name: env.promptBlock.name } : {}),
            ...(env.promptBlock.marker !== undefined ? { marker: env.promptBlock.marker } : {}),
            role: env.promptBlock.role,
            position: env.promptBlock.position,
            depth: env.promptBlock.depth,
          },
        }
      : {}),
    dynamicMacros: dyn,
    extra,
  };
}

function reconstructMacro(node: MacroNode): string {
  let str = "{{";
  if (node.flags.immediate) str += "!";
  if (node.flags.delayed) str += "?";
  if (node.flags.reevaluate) str += "~";
  if (node.flags.filter) str += ">";
  if (node.flags.close) str += "/";
  if (node.flags.preserveWhitespace) str += "#";
  str += node.name;
  for (const arg of node.args) {
    str += "::";
    for (const n of arg) {
      if (n.type === "text") str += n.value;
      else if (n.type === "macro") str += reconstructMacro(n);
    }
  }
  str += "}}";
  return str;
}

function reconstructScopedMacro(node: ScopedMacroNode): string {
  let str = "{{";
  if (node.flags.immediate) str += "!";
  if (node.flags.delayed) str += "?";
  if (node.flags.reevaluate) str += "~";
  if (node.flags.filter) str += ">";
  if (node.flags.preserveWhitespace) str += "#";
  str += node.name;
  for (const arg of node.args) {
    str += "::";
    str += reconstructNodes(arg);
  }
  str += "}}";
  str += reconstructNodes(node.body);
  str += `{{/${node.name}}}`;
  return str;
}

function reconstructNodes(nodes: AstNode[]): string {
  let str = "";
  for (const node of nodes) {
    if (node.type === "text") str += node.value;
    else if (node.type === "macro") str += reconstructMacro(node);
    else str += reconstructScopedMacro(node);
  }
  return str;
}
