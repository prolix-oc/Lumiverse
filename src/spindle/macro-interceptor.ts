import type { MacroEnv, OwnedPresetHistory } from "../macros/types";
import type { Preset } from "../types/preset";
import { isExtensionPresetMetadataNamespace } from "./preset-metadata-context";

export type MacroInterceptorPhase =
  | "prompt"
  | "display"
  | "response"
  | "other";

export interface MacroInterceptorEnv {
  readonly commit: boolean;
  readonly names: MacroEnv["names"];
  readonly character: MacroEnv["character"];
  readonly chat: MacroEnv["chat"];
  readonly system: MacroEnv["system"];
  readonly variables: {
    readonly local: Record<string, string>;
    readonly global: Record<string, string>;
    readonly chat: Record<string, string>;
  };
  readonly promptBlock?: MacroEnv["promptBlock"];
  readonly dynamicMacros: Record<string, string>;
  readonly extra: Record<string, unknown>;
}

export interface MacroInterceptorCtx {
  readonly template: string;
  readonly env: MacroInterceptorEnv;
  readonly commit: boolean;
  readonly phase: MacroInterceptorPhase;
  readonly sourceHint?: string;
  readonly sourceOwner?: { readonly extensionIdentifier: string };
  readonly assemblyId?: string;
  readonly userId?: string;
}

export interface MacroInterceptorRichResult {
  history?: OwnedPresetHistory;
  text: string;
  touchedVars?: readonly string[];
  volatile?: boolean;
}

export type MacroInterceptorResult = string | MacroInterceptorRichResult | void;

export interface MacroInterceptorRunResult {
  history?: OwnedPresetHistory;
  text: string;
  touchedVars: readonly string[];
  volatile: boolean;
  opaque: boolean;
}

export interface MacroInterceptor {
  extensionId: string;
  extensionIdentifier?: string;
  handlesOwnedSources?: boolean;
  userId?: string | null;
  priority: number;
  handler: (ctx: MacroInterceptorCtx) => Promise<MacroInterceptorResult>;
}

class MacroInterceptorChain {
  private handlers: MacroInterceptor[] = [];

  register(handler: MacroInterceptor): () => void {
    this.handlers.push(handler);
    this.handlers.sort((a, b) => a.priority - b.priority);

    return () => {
      const idx = this.handlers.indexOf(handler);
      if (idx !== -1) this.handlers = this.handlers.toSpliced(idx, 1);
    };
  }

  unregisterByExtension(extensionId: string): void {
    this.handlers = this.handlers.filter((h) => h.extensionId !== extensionId);
  }

  ownsMessageSource(extensions: Record<string, any>, userId: string | undefined): boolean {
    return this.handlers.some((h) => h.handlesOwnedSources && h.extensionIdentifier
      && (!h.userId || h.userId === userId)
      && extensions[h.extensionIdentifier]?.display_owner === true);
  }

  hasOwnedSourceHandler(extensionIdentifier: string, userId: string | undefined): boolean {
    return this.handlers.some((h) => h.handlesOwnedSources
      && h.extensionIdentifier === extensionIdentifier
      && (!h.userId || h.userId === userId));
  }

  async runOwned(ctx: MacroInterceptorCtx): Promise<MacroInterceptorRunResult | undefined> {
    const handler = this.handlers.find((h) => h.handlesOwnedSources
      && h.extensionIdentifier === ctx.sourceOwner?.extensionIdentifier
      && (!h.userId || h.userId === ctx.userId));
    if (!handler) return undefined;
    let result: MacroInterceptorResult;
    try {
      result = await handler.handler(ctx);
    } catch (err) {
      if (err instanceof OwnedMacroResultError) throw err;
      const detail = err instanceof Error ? err.message : String(err);
      throw new OwnedMacroResultError(handler.extensionIdentifier!, detail);
    }
    if (typeof result === "string") {
      return { text: result, touchedVars: [], volatile: false, opaque: true };
    }
    if (!result || typeof result.text !== "string") {
      throw new OwnedMacroResultError(handler.extensionIdentifier!);
    }
    return {
      text: result.text, touchedVars: result.touchedVars ?? [], volatile: result.volatile === true, opaque: false,
      ...(ctx.sourceHint === "prompt_source:preset_history" && result.history ? { history: result.history } : {}),
    };
  }

  async run(ctx: MacroInterceptorCtx): Promise<MacroInterceptorRunResult> {
    let template = ctx.template;
    const touchedVars = new Set<string>();
    let volatile = false;
    let opaque = false;

    for (const handler of this.handlers) {
      if (handler.userId && handler.userId !== ctx.userId) continue;
      try {
        const next = await handler.handler({ ...ctx, template });
        if (typeof next === "string") {
          if (next !== template) {
            template = next;
            opaque = true;
          }
        } else if (
          next &&
          typeof next === "object" &&
          typeof next.text === "string"
        ) {
          if (next.text !== template) template = next.text;
          if (next.touchedVars) {
            for (const v of next.touchedVars) touchedVars.add(v);
          }
          if (next.volatile) volatile = true;
        }
      } catch (err) {
        console.error(
          `[Spindle] Macro interceptor error from ${handler.extensionId}: ${err instanceof Error ? err.message : String(err)}`
        );
        if (err instanceof Error && err.stack) {
          console.error(err.stack);
        }
      }
    }

    return { text: template, touchedVars: [...touchedVars], volatile, opaque };
  }

  get count(): number {
    return this.handlers.length;
  }
}

export class OwnedMacroResultError extends Error {
  readonly extensionIdentifier: string;
  constructor(identifier: string, detail?: string) {
    super(detail
      ? `Macro source owner ${identifier} failed: ${detail}`
      : `Macro source owner ${identifier} returned no result`);
    this.name = "OwnedMacroResultError";
    this.extensionIdentifier = identifier;
  }
}

export class PresetPromptOwnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PresetPromptOwnerError";
  }
}

export interface PresetPromptOwner {
  readonly extensionIdentifier: string;
}

/**
 * Resolve the extension claiming `prompt_owner: true` under its own
 * `preset.metadata[<extId>]` namespace. Mirrors character `display_owner`
 * opt-in, failing loudly on ambiguous multi-owner metadata or an inactive
 * owner unless `prompt_owner_fallback: "host"` is explicitly configured.
 */
export function resolvePresetSourceOwner(
  preset: Pick<Preset, "metadata"> | null | undefined,
  userId: string | undefined,
): PresetPromptOwner | null {
  const metadata = preset?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }

  const claims: Array<{ extensionIdentifier: string; fallback: unknown }> = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (!isExtensionPresetMetadataNamespace(key)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const ns = value as Record<string, unknown>;
    if (ns.prompt_owner === true) {
      claims.push({ extensionIdentifier: key, fallback: ns.prompt_owner_fallback });
    }
  }

  if (claims.length === 0) return null;
  if (claims.length > 1) {
    const ids = claims.map((c) => c.extensionIdentifier).join(", ");
    throw new PresetPromptOwnerError(
      `Preset declares multiple prompt owners (${ids}); only one extension may claim prompt_owner`,
    );
  }

  const [{ extensionIdentifier, fallback }] = claims;
  if (macroInterceptorChain.hasOwnedSourceHandler(extensionIdentifier, userId)) {
    return { extensionIdentifier };
  }
  if (fallback === "host") return null;

  throw new PresetPromptOwnerError(
    `Preset requires extension "${extensionIdentifier}" to evaluate prompts, but it is not active or has not enabled owned source handling`,
  );
}

export const macroInterceptorChain = new MacroInterceptorChain();
