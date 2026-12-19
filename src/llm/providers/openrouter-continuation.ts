import type { GenerationRequest, GenerationUsage, StreamChunk } from "../types";
import type { OpenRouterConnectionSettings } from "./openrouter";

export const OPENROUTER_CONTINUATION_MAX_TOKENS = 262_144;
const DEFAULT_OUTPUT_BUDGET = 65_536;
const MAX_CONTINUATION_HOPS = 16;

/** Stored checkpoints must never resume a newly assembled prompt. Keep each
 * remaining reasoning sequence intact, or omit it as a whole. Live tool-call
 * continuations bypass history hydration and always retain their carrier. */
export function openRouterHistoryReasoning(
  details: Record<string, unknown>[],
  connection?: { provider: string; model: string; metadata?: Record<string, any> } | null,
  origin?: Record<string, unknown>,
): Record<string, unknown>[] {
  const replay = details.filter((detail) => detail?.id !== "gemini-continuation");
  if (!replay.some((detail) => detail?.type === "reasoning.encrypted")) return replay;
  if (connection?.provider !== "openrouter" || connection.metadata?.openrouter?.replay_encrypted_reasoning !== true) return [];
  if (origin?.model !== connection.model || origin?.provider !== "openrouter") return [];
  return replay;
}

/** Gemini long decode: https://openrouter.ai/docs/cookbook/evaluate-and-optimize/model-migrations/gemini-4 */
export class OpenRouterContinuation {
  private readonly settings: OpenRouterConnectionSettings | undefined;
  private readonly increment: number;
  private readonly ceiling: number;
  private budget: number;
  private outputTokens = 0;
  private hops = 0;
  private lastToken: string | undefined;

  constructor(private readonly original: GenerationRequest) {
    this.settings = original.parameters?._openrouter;
    const configured = original.parameters?.max_tokens;
    this.budget = typeof configured === "number" && Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_OUTPUT_BUDGET;
    this.increment = this.budget;
    const limit = this.settings?.continuation_max_tokens;
    this.ceiling = Math.max(this.budget,
      typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : OPENROUTER_CONTINUATION_MAX_TOKENS);
  }

  next(terminal: StreamChunk, usage: GenerationUsage | undefined): GenerationRequest | undefined {
    this.outputTokens += usage?.completion_tokens ?? 0;
    const token = terminal.reasoning_details?.findLast((d) =>
      d.id === "gemini-continuation" && d.type === "reasoning.encrypted"
      && typeof d.data === "string" && d.data.length > 0);
    if (this.settings?.auto_continue !== true || terminal.finish_reason !== "length"
      || terminal.stop_details?.type === "refusal"
      || !token || token.data === this.lastToken || this.hops >= MAX_CONTINUATION_HOPS
      || this.original.signal?.aborted || this.outputTokens >= this.ceiling) return;

    // MAX_TOKENS has spent the whole cumulative budget. Unknown native reasons
    // use the same rule; CONTINUATION can retain its unspent budget.
    const exhausted = terminal.stop_details?.category !== "CONTINUATION";
    const spent = exhausted ? Math.max(this.budget, this.outputTokens) : this.outputTokens;
    const budget = exhausted || this.budget <= spent
      ? Math.min(this.ceiling, spent + this.increment)
      : this.budget;
    if (budget <= spent) return;
    this.budget = budget;
    this.lastToken = token.data as string;
    this.hops++;
    return {
      ...this.original,
      messages: [...this.original.messages, { role: "assistant", content: "", reasoning_details: [token] }],
      parameters: { ...this.original.parameters, max_tokens: budget },
    };
  }
}

/** Usage is per billed request; merge numeric counts/costs, including nested details. */
function sumUsageFields(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const result = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const previous = result[key];
    result[key] = typeof value === "number" ? (typeof previous === "number" ? previous : 0) + value
      : value && typeof value === "object" && !Array.isArray(value)
        ? sumUsageFields(previous && typeof previous === "object" && !Array.isArray(previous) ? previous as Record<string, unknown> : {}, value as Record<string, unknown>)
        : value;
  }
  return result;
}

export function addOpenRouterUsage(a: GenerationUsage | undefined, b: GenerationUsage | undefined): GenerationUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    provider_raw: sumUsageFields(a.provider_raw ?? {}, b.provider_raw ?? {}),
  };
}
