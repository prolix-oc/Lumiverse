/**
 * Snapshot of public per-token API rates (USD per 1,000,000 tokens, Dec 2026)
 * across OpenRouter, Anthropic, DeepSeek, Moonshot (Kimi), OpenAI, Google Gemini,
 * xAI Grok, Z.ai GLM, Qwen, Mistral, Meta Llama, MiniMax, Cohere, and common RP models.
 *
 * Used strictly for local, offline Year in Review playful cost estimation—never
 * makes external network calls and never substitutes for provider billing records.
 */

export interface ModelTokenRate {
  /** Standard uncached input USD per 1M tokens. */
  inputPerMillion: number;
  /** Output / completion USD per 1M tokens. */
  outputPerMillion: number;
  /** Prompt cache hit / read USD per 1M tokens (defaults to inputPerMillion if unsupported). */
  cacheReadPerMillion?: number;
  /** Prompt cache creation / write USD per 1M tokens (defaults to inputPerMillion if unsupported). */
  cacheWritePerMillion?: number;
}

/** Conservative mid-tier blended benchmark ($1.50/M input, $7.50/M output) used only for unattributed fallback comparisons. */
export const BENCHMARK_FALLBACK_RATE: ModelTokenRate = {
  inputPerMillion: 1.5,
  outputPerMillion: 7.5,
};

const ZERO_RATE: ModelTokenRate = { inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 };

const LOCAL_PROVIDERS: Readonly<Record<string, true>> = {
  ollama: true,
  llamacpp: true,
  'llama.cpp': true,
  koboldcpp: true,
  vllm: true,
  tabby: true,
  tabbyapi: true,
  oobabooga: true,
  'text-generation-webui': true,
  lmstudio: true,
  local: true,
};

function rate(
  inputPerMillion: number,
  outputPerMillion: number,
  cacheReadPerMillion?: number,
  cacheWritePerMillion?: number,
): ModelTokenRate {
  return { inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion };
}

/** Exact normalized model slugs (after stripping vendor prefix when unambiguous, date stamps, and routing tags). */
const EXACT_RATES: Readonly<Record<string, ModelTokenRate>> = {
  // Anthropic Claude (identical on Anthropic Direct & OpenRouter)
  'claude-fable-5.2': rate(8, 40, 0.2, 10),
  'claude-fable-latest': rate(8, 40, 0.2, 10),
  'claude-fable-5.1': rate(10, 50, 0.25, 12.5),
  'claude-fable-5': rate(10, 50, 1, 12.5),
  'claude-opus-5.5': rate(4, 20, 0.2, 5),
  'claude-opus-latest': rate(4, 20, 0.2, 5),
  'claude-opus-5': rate(5, 25, 0.5, 6.25),
  'claude-opus-4.8': rate(5, 25, 0.5, 6.25),
  'claude-opus-4.7': rate(5, 25, 0.5, 6.25),
  'claude-opus-4.6': rate(5, 25, 0.5, 6.25),
  'claude-opus-4.5': rate(5, 25, 0.5, 6.25),
  'claude-opus-4.1': rate(15, 75, 1.5, 18.75),
  'claude-opus-4': rate(15, 75, 1.5, 18.75),
  'claude-3-opus': rate(15, 75, 1.5, 18.75),
  'claude-sonnet-5.5': rate(2, 10, 0.1, 2.5),
  'claude-sonnet-latest': rate(2, 10, 0.1, 2.5),
  'claude-sonnet-5': rate(2, 10, 0.2, 2.5),
  'claude-sonnet-4.6': rate(3, 15, 0.3, 3.75),
  'claude-sonnet-4.5': rate(3, 15, 0.3, 3.75),
  'claude-sonnet-4': rate(3, 15, 0.3, 3.75),
  'claude-3.7-sonnet': rate(3, 15, 0.3, 3.75),
  'claude-3-7-sonnet': rate(3, 15, 0.3, 3.75),
  'claude-3.5-sonnet': rate(3, 15, 0.3, 3.75),
  'claude-3-5-sonnet': rate(3, 15, 0.3, 3.75),
  'claude-haiku-5.5': rate(0.1, 0.5, 0.01, 0.125),
  'claude-haiku-latest': rate(0.1, 0.5, 0.01, 0.125),
  'claude-haiku-4.5': rate(1, 5, 0.1, 1.25),
  'claude-3.5-haiku': rate(0.8, 4, 0.08, 1),
  'claude-3-5-haiku': rate(0.8, 4, 0.08, 1),
  'claude-3-haiku': rate(0.25, 1.25, 0.03, 0.3),

  // OpenAI
  'gpt-6.2-astra-pro': rate(8, 40, 0.4, 10),
  'gpt-6.2-astra': rate(8, 40, 0.4, 10),
  'gpt-astra-latest': rate(8, 40, 0.4, 10),
  'gpt-6-astra-pro': rate(10, 50, 1, 12.5),
  'gpt-6-astra': rate(10, 50, 1, 12.5),
  'gpt-6.2-sol-pro': rate(2, 10, 0.1, 2.5),
  'gpt-6.2-sol': rate(2, 10, 0.1, 2.5),
  'gpt-6.1-sol-pro': rate(2, 10, 0.1, 2.5),
  'gpt-6.1-sol': rate(2, 10, 0.1, 2.5),
  'gpt-6-sol-pro': rate(2, 10, 0.2, 2.5),
  'gpt-6-sol': rate(2, 10, 0.2, 2.5),
  'gpt-sol-latest': rate(2, 10, 0.1, 2.5),
  'gpt-6.1-terra-pro': rate(1, 5, 0.05, 1.25),
  'gpt-6.1-terra': rate(1, 5, 0.05, 1.25),
  'gpt-terra-latest': rate(1, 5, 0.05, 1.25),
  'gpt-6-luna-pro': rate(0.1, 0.5, 0.01, 0.125),
  'gpt-6-luna': rate(0.1, 0.5, 0.01, 0.125),
  'gpt-luna-latest': rate(0.1, 0.5, 0.01, 0.125),
  'gpt-5.6-sol-pro': rate(5, 30, 0.5),
  'gpt-5.6-sol': rate(5, 30, 0.5),
  'gpt-5.6-terra-pro': rate(2, 12, 0.2),
  'gpt-5.6-terra': rate(2, 12, 0.2),
  'gpt-5.6-luna-pro': rate(0.2, 1.2, 0.02),
  'gpt-5.6-luna': rate(0.2, 1.2, 0.02),
  'gpt-chat-latest': rate(5, 30, 0.5),
  'gpt-5.5-pro': rate(30, 180),
  'gpt-5.5': rate(5, 30, 0.5),
  'gpt-5.4-pro': rate(30, 180),
  'gpt-5.4': rate(2.5, 15, 0.25),
  'gpt-5.4-mini': rate(0.75, 4.5, 0.075),
  'gpt-mini-latest': rate(0.75, 4.5, 0.075),
  'gpt-5.4-nano': rate(0.2, 1.25, 0.02),
  'gpt-5.3-codex': rate(1.75, 14, 0.175),
  'gpt-5.2-pro': rate(21, 168),
  'gpt-5.2-codex': rate(1.75, 14, 0.175),
  'gpt-5.2-chat': rate(1.75, 14, 0.175),
  'gpt-5.2': rate(1.75, 14, 0.175),
  'gpt-5.1-codex-max': rate(1.25, 10, 0.125),
  'gpt-5.1-codex': rate(1.25, 10, 0.13),
  'gpt-5.1-codex-mini': rate(0.25, 2, 0.03),
  'gpt-5.1': rate(1.25, 10, 0.125),
  'gpt-5-pro': rate(15, 120),
  'gpt-5': rate(1.25, 10, 0.125),
  'gpt-5-mini': rate(0.25, 2, 0.025),
  'gpt-5-nano': rate(0.05, 0.4, 0.005),
  'gpt-4.1': rate(2, 8, 0.5),
  'gpt-4.1-mini': rate(0.4, 1.6, 0.1),
  'gpt-4.1-nano': rate(0.1, 0.4, 0.03),
  'gpt-4o': rate(2.5, 10, 1.25),
  'chatgpt-4o-latest': rate(5, 15),
  'gpt-4o-mini': rate(0.15, 0.6, 0.075),
  'o3-pro': rate(20, 80),
  'o3': rate(2, 8, 0.5),
  'o3-mini': rate(1.1, 4.4, 0.55),
  'o4-mini': rate(1.1, 4.4, 0.275),
  'o1': rate(15, 60, 7.5),
  'o1-mini': rate(1.1, 4.4, 0.55),

  // Google Gemini
  'gemini-4-carbon': rate(4, 20, 0.2, 0.375),
  'gemini-carbon-latest': rate(4, 20, 0.2, 0.375),
  'gemini-4-argon': rate(4, 20, 0.2, 0.375),
  'gemini-pro-latest': rate(4, 20, 0.2, 0.375),
  'gemini-4-neon': rate(3, 15, 0.15, 0.0833),
  'gemini-neon-latest': rate(3, 15, 0.15, 0.0833),
  'gemini-4-hydrogen': rate(1.5, 7.5, 0.075, 0.0833),
  'gemini-hydrogen-latest': rate(1.5, 7.5, 0.075, 0.0833),
  'gemini-helium': rate(1.5, 7.5, 0.075, 0.0833),
  'gemini-flash-latest': rate(1.5, 7.5, 0.075, 0.0833),
  'gemini-omni-1.2-flash': rate(1.5, 9),
  'gemini-omni-1.1-flash': rate(1.5, 9),
  'gemini-3.8-flash': rate(0.825, 4.125, 0.0825, 0.0417),
  'gemini-3.7-flash': rate(0.75, 3.75, 0.075, 0.0417),
  'gemini-3.6-flash': rate(0.75, 3.75, 0.075, 0.0417),
  'gemini-3.5-flash': rate(1.5, 9, 0.15, 0.0833),
  'gemini-3.5-flash-lite': rate(0.3, 2.5, 0.03, 0.0833),
  'gemini-3.1-pro': rate(2, 12, 0.2),
  'gemini-3.1-pro-preview': rate(2, 12, 0.2),
  'gemini-3-pro': rate(2, 12, 0.2),
  'gemini-3.1-flash': rate(0.5, 3, 0.05),
  'gemini-3-flash': rate(0.5, 3, 0.05),
  'gemini-3-flash-preview': rate(0.5, 3, 0.05),
  'gemini-3.1-flash-lite': rate(0.25, 1.5, 0.025, 0.0833),
  'gemini-3.1-flash-lite-preview': rate(0.25, 1.5, 0.025),
  'gemini-2.5-pro': rate(1.25, 10, 0.125),
  'gemini-2.5-pro-preview': rate(1.25, 10, 0.125),
  'gemini-2.5-flash': rate(0.3, 2.5, 0.03),
  'gemini-2.5-flash-lite': rate(0.1, 0.4, 0.01),
  'gemini-2.0-flash': rate(0.1, 0.4, 0.025),

  // xAI Grok
  'grok-4.7': rate(2, 6, 0.5),
  'grok-4.6': rate(2, 6, 0.5),
  'grok-4.5': rate(2, 6, 0.3),
  'grok-4': rate(2, 6, 0.3),
  'grok-latest': rate(2, 6, 0.5),
  'grok-4.3': rate(1.25, 2.5, 0.2),
  'grok-4.20': rate(1.25, 2.5, 0.2),
  'grok-4.20-multi-agent': rate(1.25, 2.5, 0.2),
  'grok-3': rate(3, 15, 0.75),
  'grok-3-mini': rate(0.3, 0.5, 0.075),

  // Z.ai GLM
  'glm-5.4': rate(1.4, 4.4, 0.26),
  'glm-5.3-prime': rate(1.68, 5.28, 0.336),
  'glm-5.3-flashx': rate(0.37, 1.25, 0.075),
  'glm-5.3-flash': rate(0.15, 0.5, 0.03),
  'glm-5.3': rate(0.28, 1.4, 0.0689),
  'glm-5.1': rate(1.4, 4.4, 0.26),
  'glm-5-turbo': rate(1.2, 4, 0.24),
  'glm-5v-turbo': rate(1.2, 4, 0.24),
  'glm-latest': rate(1.2, 4, 0.24),
  'glm-5': rate(1, 3.2, 0.2),
  'glm-4.7': rate(0.4, 1.75, 0.08),
  'glm-4.6': rate(0.5, 2, 0.1),
  'glm-4.5': rate(0.6, 2.2, 0.11),
  'glm-4.5-air': rate(0.2, 1.1, 0.03),

  // Qwen
  'qwen4-max': rate(1.425, 4.275, 0.0713, 1.7813),
  'qwen3.8-max-prime': rate(4, 12, 0.5),
  'qwen3.8-max': rate(2, 6, 0.25),
  'qwen3.8-flash': rate(0.15, 0.47, 0.016),
  'qwen3.7-max': rate(1.475, 4.425, 0.295, 1.8438),
  'qwen3.7-plus': rate(0.32, 1.28, 0.064, 0.4),
  'qwen3.7-flash': rate(0.03, 0.13, 0.006, 0.038),
  'qwen3.6-plus': rate(0.325, 1.95),
  'qwen3.6-flash': rate(0.1875, 1.125),

  // Mistral
  'mistral-large-4-0': rate(0.7, 2.1, 0.07),
  'mistral-large-2512': rate(0.5, 1.5, 0.05),
  'mistral-large': rate(2, 6, 0.2),
  'mistral-medium-3-5': rate(1.5, 7.5),
  'mistral-small-2603': rate(0.15, 0.6, 0.015),
  'codestral-2508': rate(0.3, 0.9, 0.03),

  // Meta Llama & Muse
  'llama-4-maverick': rate(0.35, 1, 0.17),
  'llama-4-scout': rate(0.1, 0.3),
  'llama-3.3-70b-instruct': rate(0.59, 0.79, 0.295),
  'llama-3.1-405b-instruct': rate(1, 3),
  'llama-3.1-70b-instruct': rate(0.72, 0.72),
  'llama-3.1-8b-instruct': rate(0.05, 0.08, 0.025),
  'muse-wonder': rate(4, 20),
  'muse-spark-1.3': rate(1.25, 4.25),
  'muse-spark-1.2': rate(1.25, 4.25),
  'muse-ember': rate(0.1, 0.5),

  // MiniMax, Cohere, Amazon, Perplexity & Popular Creative/RP Fine-Tunes
  'minimax-m3.1-flash': rate(0.075, 0.3, 0.0075),
  'minimax-m3': rate(0.3, 1.2, 0.06),
  'minimax-m2.7': rate(0.6, 1.8),
  'minimax-m2.5': rate(0.3, 1.2, 0.06),
  'command-a-plus': rate(0.3, 1.5),
  'command-a': rate(2.5, 10),
  'command-r-plus': rate(2.5, 10),
  'ergo-1.0': rate(1, 3, 0.03),
  'nova-premier-v1': rate(2.5, 12.5),
  'nova-pro-v1': rate(0.8, 3.2),
  'sonar-pro': rate(3, 15),
  'sonar-reasoning-pro': rate(2, 8),
  'sonar': rate(1, 1),
  'hermes-4-405b': rate(1, 3, 0.2),
  'magnum-v4-72b': rate(2.5, 5),
  'skyfall-36b-v2': rate(0.55, 0.8),
  'cydonia-24b-v4.1': rate(0.3, 0.5),
  'unslopnemo-12b': rate(0.4, 0.4),
  'mythomax-l2-13b': rate(0.3, 0.5),
  'weaver': rate(0.3, 0.5),
  'l3-lunaris-8b': rate(0.04, 0.05),
};

/** Direct official DeepSeek API rates vs OpenRouter marketplace rates. */
const DEEPSEEK_DIRECT_RATES: Readonly<Record<string, ModelTokenRate>> = {
  'deepseek-v4-pro': rate(1.32, 3.96, 0.044),
  'deepseek-v4-pro-0813': rate(1.32, 3.96, 0.044),
  'deepseek-flash': rate(0.3, 1.2, 0.006),
  'deepseek-v4.1-flash': rate(0.3, 1.2, 0.006),
  'deepseek-v4.1-flash-1017': rate(0.3, 1.2, 0.006),
  'deepseek-v4-flash': rate(0.3, 1.2, 0.006),
  'deepseek-reasoner': rate(0.55, 2.19, 0.14),
  'deepseek-r1': rate(0.55, 2.19, 0.14),
  'deepseek-chat': rate(0.27, 1.1, 0.07),
  'deepseek-v3.2': rate(0.28, 0.42, 0.028),
  'deepseek-v3': rate(0.27, 1.1, 0.07),
};

const DEEPSEEK_OPENROUTER_RATES: Readonly<Record<string, ModelTokenRate>> = {
  'deepseek-v4.1-flash-1017': rate(0.02, 0.2, 0.001),
  'deepseek-v4.1-flash': rate(0.051, 0.48, 0.018),
  'deepseek-v4-pro-0813': rate(0.275, 4.3, 0.274),
  'deepseek-v4-pro': rate(0.5916, 1.5239, 0.22),
  'deepseek-pro-latest': rate(0.1235, 4.4),
  'deepseek-flash-latest': rate(0.02, 0.2, 0.001),
  'deepseek-v4-flash-0731': rate(0.13, 0.23, 0.125),
  'deepseek-v4-flash': rate(0.09, 0.18, 0.018),
  'deepseek-v3.2': rate(0.26, 0.38, 0.13),
  'deepseek-v3.2-exp': rate(0.27, 0.41),
  'deepseek-v3.1-terminus': rate(0.27, 1),
  'deepseek-chat-v3.1': rate(0.25, 0.95, 0.13),
  'deepseek-chat-v3': rate(0.25, 1),
  'deepseek-chat': rate(0.2574, 1.0287, 0.13),
  'deepseek-r1': rate(0.5, 2.15, 0.35),
  'deepseek-reasoner': rate(0.5, 2.15, 0.35),
};

/** Direct official Moonshot (Kimi) API rates vs OpenRouter marketplace rates. */
const MOONSHOT_DIRECT_RATES: Readonly<Record<string, ModelTokenRate>> = {
  'kimi-k3.1-pro-highspeed': rate(4, 20, 0.2, 4),
  'kimi-k3.1-pro': rate(2, 10, 0.2),
  'kimi-k3': rate(3, 15, 0.3, 3),
  'kimi-k2.7-code': rate(0.95, 4, 0.16),
  'kimi-k2.6': rate(0.95, 4, 0.16),
  'kimi-k2.5': rate(0.6, 3, 0.15),
  'kimi-k2': rate(0.6, 3, 0.15),
  'kimi-latest': rate(2, 10, 0.2),
  'moonshot-v1-128k': rate(2, 5),
  'moonshot-v1-32k': rate(0.6, 2.5),
  'moonshot-v1-8k': rate(0.6, 2.5),
};

const MOONSHOT_OPENROUTER_RATES: Readonly<Record<string, ModelTokenRate>> = {
  'kimi-k3.1-pro': rate(0.253, 8.8, 0.18),
  'kimi-pro-latest': rate(0.2403, 8.1523, 0.18),
  'kimi-k3': rate(0.192, 16, 0.182),
  'kimi-latest': rate(0.1453, 12.2894, 0.18),
  'kimi-k2.7-code': rate(0.63, 3.5, 0.15),
  'kimi-k2.6': rate(0.65, 3.41, 0.15),
  'kimi-k2.5': rate(0.6, 3, 0.15),
  'kimi-k2': rate(0.6, 3, 0.15),
};

const FAMILY_PATTERNS: ReadonlyArray<readonly [RegExp, ModelTokenRate]> = [
  // Anthropic families
  [/claude-fable-5\.2/, rate(8, 40, 0.2, 10)],
  [/claude-fable/, rate(10, 50, 0.25, 12.5)],
  [/claude-opus-5\.5/, rate(4, 20, 0.2, 5)],
  [/claude-opus-(?:5|4\.[5-9])/, rate(5, 25, 0.5, 6.25)],
  [/claude-(?:opus-4|3-opus)/, rate(15, 75, 1.5, 18.75)],
  [/claude-sonnet-5/, rate(2, 10, 0.1, 2.5)],
  [/claude-(?:sonnet-4|3[.-][57]-sonnet)/, rate(3, 15, 0.3, 3.75)],
  [/claude-haiku-5/, rate(0.1, 0.5, 0.01, 0.125)],
  [/claude-haiku-4/, rate(1, 5, 0.1, 1.25)],
  [/claude-3[.-]5-haiku/, rate(0.8, 4, 0.08, 1)],
  [/claude-3-haiku/, rate(0.25, 1.25, 0.03, 0.3)],

  // DeepSeek families
  [/deepseek-v4(?:\.\d+)?-flash/, rate(0.15, 0.6, 0.018)],
  [/deepseek-v4-pro/, rate(0.95, 3.96, 0.13)],
  [/deepseek-(?:r1|reasoner)/, rate(0.55, 2.19, 0.14)],
  [/deepseek-(?:chat|v3)/, rate(0.27, 1.05, 0.1)],

  // Moonshot / Kimi families
  [/kimi-k3\.1-pro-highspeed/, rate(4, 20, 0.2, 4)],
  [/kimi-k3\.1/, rate(2, 10, 0.2)],
  [/kimi-k3/, rate(3, 15, 0.3)],
  [/kimi-k2\.[67]/, rate(0.8, 3.7, 0.15)],
  [/kimi-k2/, rate(0.6, 3, 0.15)],
  [/moonshot-v1/, rate(0.6, 2.5)],

  // OpenAI families
  [/gpt-6(?:\.\d+)?-astra/, rate(8, 40, 0.4, 10)],
  [/gpt-6(?:\.\d+)?-sol/, rate(2, 10, 0.1, 2.5)],
  [/gpt-6(?:\.\d+)?-terra/, rate(1, 5, 0.05, 1.25)],
  [/gpt-6(?:\.\d+)?-luna/, rate(0.1, 0.5, 0.01, 0.125)],
  [/gpt-5\.[45]-pro/, rate(30, 180)],
  [/gpt-5\.(?:5|6-sol)/, rate(5, 30, 0.5)],
  [/gpt-5\.4-mini/, rate(0.75, 4.5, 0.075)],
  [/gpt-5\.4-nano/, rate(0.2, 1.25, 0.02)],
  [/gpt-5\.4/, rate(2.5, 15, 0.25)],
  [/gpt-5\.[23]/, rate(1.75, 14, 0.175)],
  [/gpt-5(?:\.1)?-(?:codex-)?mini/, rate(0.25, 2, 0.025)],
  [/gpt-5-nano/, rate(0.05, 0.4, 0.005)],
  [/gpt-5/, rate(1.25, 10, 0.125)],
  [/gpt-4\.1-mini/, rate(0.4, 1.6, 0.1)],
  [/gpt-4\.1-nano/, rate(0.1, 0.4, 0.03)],
  [/gpt-4\.1/, rate(2, 8, 0.5)],
  [/gpt-4o-mini/, rate(0.15, 0.6, 0.075)],
  [/gpt-4o/, rate(2.5, 10, 1.25)],

  // Google Gemini & Gemma families
  [/gemini-4-(?:carbon|argon)/, rate(4, 20, 0.2, 0.375)],
  [/gemini-4-neon/, rate(3, 15, 0.15, 0.0833)],
  [/gemini-4-hydrogen/, rate(1.5, 7.5, 0.075, 0.0833)],
  [/gemini-helium/, rate(1.5, 7.5, 0.075, 0.0833)],
  [/gemini-3\.[678]-flash/, rate(0.75, 3.75, 0.075)],
  [/gemini-3\.5-flash-lite/, rate(0.3, 2.5, 0.03)],
  [/gemini-3\.5-flash/, rate(1.5, 9, 0.15)],
  [/gemini-3(?:\.1)?-pro/, rate(2, 12, 0.2)],
  [/gemini-3(?:\.1)?-flash-lite/, rate(0.25, 1.5, 0.025)],
  [/gemini-3(?:\.1)?-flash/, rate(0.5, 3, 0.05)],
  [/gemini-2\.5-pro/, rate(1.25, 10, 0.125)],
  [/gemini-2\.5-flash-lite/, rate(0.1, 0.4, 0.01)],
  [/gemini-2\.5-flash/, rate(0.3, 2.5, 0.03)],
  [/gemma-[34]-/, rate(0.1, 0.35)],

  // xAI, GLM, Qwen, Mistral, Llama, RP
  [/grok-4\.[567]/, rate(2, 6, 0.5)],
  [/grok-4/, rate(1.25, 2.5, 0.2)],
  [/grok-3-mini/, rate(0.3, 0.5, 0.075)],
  [/grok-[23]/, rate(3, 15, 0.75)],
  [/glm-5\.\d+-flash/, rate(0.15, 0.5, 0.03)],
  [/glm-5/, rate(1.2, 4, 0.24)],
  [/glm-4/, rate(0.5, 1.8, 0.1)],
  [/qwen(?:4|3\.[78])-max/, rate(1.5, 4.5, 0.25)],
  [/qwen3\.\d+-flash/, rate(0.12, 0.47, 0.016)],
  [/qwen3/, rate(0.3, 1.5, 0.06)],
  [/mistral-large/, rate(0.7, 2.1, 0.07)],
  [/mistral-small/, rate(0.15, 0.6, 0.015)],
  [/llama-4-maverick/, rate(0.35, 1, 0.17)],
  [/llama-3\.[13]-70b/, rate(0.59, 0.79, 0.295)],
  [/magnum-v\d+-72b/, rate(2.5, 5)],
  [/euryale-70b|anubis-70b|rocio-70b/, rate(0.6, 0.9)],
  [/cydonia-24b/, rate(0.3, 0.5)],
  [/nemotron-3-(?:ultra|550b)/, rate(0.5, 2.15)],
  [/nemotron-3/, rate(0.08, 0.3)],
];

const rateCache = new Map<string, ModelTokenRate | null>();

function normalizeModelSlug(rawModel: string): { vendor: string; slug: string; isFree: boolean; isBatch: boolean } {
  let cleaned = rawModel.trim().toLowerCase();
  if (cleaned.startsWith('~')) cleaned = cleaned.slice(1);
  const parts = cleaned.split(':');
  const base = parts[0];
  const tags = parts.slice(1);
  const isFree = base === 'openrouter/free' || tags.includes('free');
  const isBatch = tags.includes('batch');
  const slash = base.indexOf('/');
  const vendor = slash >= 0 ? base.slice(0, slash) : '';
  let slug = slash >= 0 ? base.slice(slash + 1) : base;
  // Strip Vertex @date and trailing release stamps like -20250929, -2026-11-20, -08-2024
  slug = slug
    .replace(/@20\d{6}$/, '')
    .replace(/-(?:20\d{6}|20\d{2}-\d{2}-\d{2}|\d{2}-\d{4})$/, '')
    .replace(/-(?:v\d+:\d+)$/, '')
    .replace(/^claude-(fable|opus|sonnet|haiku)-(\d+)-(\d+)\b/, 'claude-$1-$2.$3')
    .replace(/^claude-(\d+)-(\d+)-(opus|sonnet|haiku)\b/, 'claude-$1.$2-$3');
  return { vendor, slug, isFree, isBatch };
}

function applyBatchDiscount(found: ModelTokenRate, isBatch: boolean): ModelTokenRate {
  if (!isBatch) return found;
  return {
    inputPerMillion: found.inputPerMillion * 0.5,
    outputPerMillion: found.outputPerMillion * 0.5,
    cacheReadPerMillion: found.cacheReadPerMillion !== undefined ? found.cacheReadPerMillion * 0.5 : undefined,
    cacheWritePerMillion: found.cacheWritePerMillion !== undefined ? found.cacheWritePerMillion * 0.5 : undefined,
  };
}

/** Resolve per-million USD token rates for a model/provider pair, or null if unrecognized. */
export function resolveModelTokenRate(model: string, provider?: string | null): ModelTokenRate | null {
  const cleanProvider = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  if (cleanProvider && LOCAL_PROVIDERS[cleanProvider]) return ZERO_RATE;
  const trimmed = model.trim();
  if (!trimmed) return null;

  const cacheKey = `${cleanProvider}\0${trimmed}`;
  const cached = rateCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const { vendor, slug, isFree, isBatch } = normalizeModelSlug(trimmed);
  if (isFree) {
    rateCache.set(cacheKey, ZERO_RATE);
    return ZERO_RATE;
  }

  let resolved: ModelTokenRate | null = null;
  if (cleanProvider === 'deepseek') {
    resolved = DEEPSEEK_DIRECT_RATES[slug] ?? null;
  } else if (cleanProvider === 'openrouter' && (vendor === 'deepseek' || slug.startsWith('deepseek-'))) {
    resolved = DEEPSEEK_OPENROUTER_RATES[slug] ?? null;
  } else if (vendor === 'deepseek' || slug.startsWith('deepseek-')) {
    resolved = vendor === 'deepseek'
      ? (DEEPSEEK_OPENROUTER_RATES[slug] ?? DEEPSEEK_DIRECT_RATES[slug] ?? null)
      : (DEEPSEEK_DIRECT_RATES[slug] ?? DEEPSEEK_OPENROUTER_RATES[slug] ?? null);
  }

  if (!resolved) {
    if (cleanProvider === 'moonshot') {
      resolved = MOONSHOT_DIRECT_RATES[slug] ?? null;
    } else if (cleanProvider === 'openrouter' && (vendor === 'moonshotai' || slug.startsWith('kimi-'))) {
      resolved = MOONSHOT_OPENROUTER_RATES[slug] ?? null;
    } else if (vendor === 'moonshotai' || slug.startsWith('kimi-') || slug.startsWith('moonshot-')) {
      resolved = vendor === 'moonshotai'
        ? (MOONSHOT_OPENROUTER_RATES[slug] ?? MOONSHOT_DIRECT_RATES[slug] ?? null)
        : (MOONSHOT_DIRECT_RATES[slug] ?? MOONSHOT_OPENROUTER_RATES[slug] ?? null);
    }
  }

  if (!resolved) {
    resolved = EXACT_RATES[slug] ?? null;
  }

  if (!resolved) {
    for (const [pattern, candidate] of FAMILY_PATTERNS) {
      if (pattern.test(slug)) {
        resolved = candidate;
        break;
      }
    }
  }

  const finalRate = resolved ? applyBatchDiscount(resolved, isBatch) : null;
  if (rateCache.size > 2048) rateCache.clear();
  rateCache.set(cacheKey, finalRate);
  return finalRate;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export interface VersionCostCalculation {
  usd: number;
  uncachedUsd: number;
  exactGatewayCost: boolean;
}

/**
 * Compute USD cost for a single reply version given recorded input/output counts,
 * optional `provider_raw` usage details (cache hits, gateway `cost`), and model/provider.
 */
export function estimateVersionTokenCost(
  inputTokens: number,
  outputTokens: number,
  model: string,
  provider?: string | null,
  providerRaw?: Record<string, unknown> | null,
): VersionCostCalculation | null {
  const rawCost = providerRaw && typeof providerRaw.cost === 'number' && Number.isFinite(providerRaw.cost) && providerRaw.cost >= 0
    ? providerRaw.cost
    : null;
  const matched = resolveModelTokenRate(model, provider);

  if (rawCost === null && !matched) return null;

  const rateToUse = matched ?? BENCHMARK_FALLBACK_RATE;
  const uncachedUsd = (inputTokens * rateToUse.inputPerMillion + outputTokens * rateToUse.outputPerMillion) / 1_000_000;

  if (rawCost !== null) {
    return {
      usd: rawCost,
      uncachedUsd: matched ? Math.max(rawCost, uncachedUsd) : rawCost,
      exactGatewayCost: true,
    };
  }

  // Extract prompt cache read / write breakdown if recorded by Anthropic, OpenRouter, OpenAI, DeepSeek, or Moonshot
  let cacheRead = 0;
  let cacheWrite = 0;
  if (providerRaw && typeof providerRaw === 'object') {
    const details = providerRaw.prompt_tokens_details as Record<string, unknown> | undefined;
    cacheRead = nonNegativeInt(providerRaw.cache_read_input_tokens)
      || nonNegativeInt(details?.cached_tokens)
      || nonNegativeInt(providerRaw.prompt_cache_hit_tokens)
      || nonNegativeInt(providerRaw.cached_tokens);
    cacheWrite = nonNegativeInt(providerRaw.cache_creation_input_tokens)
      || nonNegativeInt(details?.cache_write_tokens);
  }

  const boundedRead = Math.min(inputTokens, cacheRead);
  const boundedWrite = Math.min(Math.max(0, inputTokens - boundedRead), cacheWrite);
  const uncachedInput = Math.max(0, inputTokens - boundedRead - boundedWrite);

  const readRate = rateToUse.cacheReadPerMillion ?? rateToUse.inputPerMillion;
  const writeRate = rateToUse.cacheWritePerMillion ?? rateToUse.inputPerMillion;
  const usd = (
    uncachedInput * rateToUse.inputPerMillion +
    boundedRead * readRate +
    boundedWrite * writeRate +
    outputTokens * rateToUse.outputPerMillion
  ) / 1_000_000;

  return { usd, uncachedUsd, exactGatewayCost: false };
}

/** Format a USD estimate cleanly across zero, sub-cent, standard, and high-roller totals. */
export function formatReviewUsd(usd: number, locale = 'en-US'): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.01) return '<$0.01';
  const maximumFractionDigits = usd >= 1000 ? 0 : 2;
  const minimumFractionDigits = usd >= 1000 ? 0 : 2;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits,
    maximumFractionDigits,
  }).format(usd);
}
