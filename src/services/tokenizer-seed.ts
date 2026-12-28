import { getDb } from "../db/connection";
import { runDatabaseStatements } from "../db/queries";
import type { SqlStatementOperation } from "../db/execution-protocol";

// Kimi K2 / K2.5 / K3 tiktoken pre-tokenization regex. Ported from
// `tokenization_kimi.py` in moonshotai/Kimi-K2.5. K3 ships the same regex and
// BPE vocabulary. The original uses Java-style
// set intersection `[...&&[^\p{Han}]]` to exclude Han from Latin letter groups;
// JS regex u flag doesn't support `&&`, so we swap it for a `(?!\p{Script=Han})`
// negative lookahead before each Latin char. Also `\p{Han}` is non-standard in
// JS — use `\p{Script=Han}`.
const KIMI_PAT_STR = [
  "[\\p{Script=Han}]+",
  "[^\\r\\n\\p{L}\\p{N}]?(?:(?!\\p{Script=Han})[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}])*(?:(?!\\p{Script=Han})[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}])+(?i:'s|'t|'re|'ve|'m|'ll|'d)?",
  "[^\\r\\n\\p{L}\\p{N}]?(?:(?!\\p{Script=Han})[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}])+(?:(?!\\p{Script=Han})[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}])*(?i:'s|'t|'re|'ve|'m|'ll|'d)?",
  "\\p{N}{1,3}",
  " ?[^\\s\\p{L}\\p{N}]+[\\r\\n]*",
  "\\s*[\\r\\n]+",
  "\\s+(?!\\S)",
  "\\s+",
].join("|");

const BUILT_IN_CONFIGS = [
  {
    id: "openai-o200k",
    name: "OpenAI o200k_base",
    type: "openai",
    config: JSON.stringify({ encoding: "o200k_base" }),
  },
  {
    id: "openai-cl100k",
    name: "OpenAI cl100k_base",
    type: "openai",
    config: JSON.stringify({ encoding: "cl100k_base" }),
  },
  {
    id: "claude",
    name: "Claude",
    type: "huggingface",
    // NOTE: @lenml/tokenizer-claude@3.7.2 (Sep 2025) predates Claude Opus 4.7
    // (Apr 2026), which shipped a new tokenizer that produces ~1.0–1.35x more
    // tokens for the same input. Counts for Opus 4.7+ are a lower bound until
    // an updated package ships.
    config: JSON.stringify({ package: "@lenml/tokenizer-claude" }),
  },
  {
    id: "gemma-3",
    name: "Gemini / Gemma 3",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/unsloth/gemma-3-4b-it/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/unsloth/gemma-3-4b-it/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "kimi-k2",
    name: "Moonshot Kimi K2 / K2.5",
    type: "tiktoken",
    config: JSON.stringify({
      url: "https://huggingface.co/moonshotai/Kimi-K2.5/resolve/main/tiktoken.model",
      configUrl: "https://huggingface.co/moonshotai/Kimi-K2.5/resolve/main/tokenizer_config.json",
      pat_str: KIMI_PAT_STR,
    }),
  },
  {
    id: "glm-4",
    name: "Z.ai GLM-4 (4.5/4.6/4.7)",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/zai-org/GLM-4.7/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/zai-org/GLM-4.7/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "glm-5",
    name: "Z.ai GLM-5 (5/5.1)",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/zai-org/GLM-5.1/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/zai-org/GLM-5.1/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "grok",
    name: "xAI Grok (2 / 3 / 4.x)",
    type: "huggingface",
    // Grok-2 weights were open-sourced; 3 / 4 / 4.1 / 4.20 are closed. Using
    // the Grok-2 tokenizer as best-effort for the 3/4 line — xAI's tokenizer
    // scheme likely evolved incrementally (like OpenAI cl100k→o200k), so the
    // drift is small enough for context-budget counting. The Hugging-Face-
    // compatible conversion lives at alvarobartt/grok-2-tokenizer; xai-org/grok-2
    // itself only ships a custom `tokenizer.tok.json` our loader can't read.
    config: JSON.stringify({
      url: "https://huggingface.co/alvarobartt/grok-2-tokenizer/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/alvarobartt/grok-2-tokenizer/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "mistral",
    name: "Mistral (Large 3 / Small 4 / Magistral / Pixtral / Codestral)",
    type: "huggingface",
    // Mistral-Large-3 ships the current-generation Tekken tokenizer shared
    // across the 2025–2026 Mistral family (mistral-*, mixtral, magistral,
    // pixtral, devstral, voxtral, ministral, codestral). Older v0.1/v0.2/v0.3
    // 7B/Mixtral lines used a smaller 32k SentencePiece vocab — counts for
    // those will drift high but remain closer than the chars/4 fallback.
    config: JSON.stringify({
      url: "https://huggingface.co/mistralai/Mistral-Large-3-675B-Instruct-2512/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/mistralai/Mistral-Large-3-675B-Instruct-2512/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "qwen-3",
    name: "Alibaba Qwen (1 / 2 / 2.5 / 3)",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/Qwen/Qwen3-8B/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/Qwen/Qwen3-8B/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "qwen-3-5",
    name: "Alibaba Qwen 3.5",
    type: "huggingface",
    // Qwen3.5 shifted the tokenizer vs Qwen3 — emoji / rare-char handling
    // differs measurably — so it gets its own entry instead of falling back
    // to qwen-3.
    config: JSON.stringify({
      url: "https://huggingface.co/Qwen/Qwen3.5-27B/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/Qwen/Qwen3.5-27B/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "glm-5-2",
    name: "Z.ai GLM-5.2",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/zai-org/GLM-5.2/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/zai-org/GLM-5.2/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "minimax-m3",
    name: "MiniMax M3",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/MiniMaxAI/MiniMax-M3/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/MiniMaxAI/MiniMax-M3/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "mimo-v2-5",
    name: "Xiaomi MiMo-V2.5",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/XiaomiMiMo/MiMo-V2.5/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/XiaomiMiMo/MiMo-V2.5/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "mimo-v2-5-pro",
    name: "Xiaomi MiMo-V2.5-Pro",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/XiaomiMiMo/MiMo-V2.5-Pro/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/XiaomiMiMo/MiMo-V2.5-Pro/resolve/main/tokenizer_config.json",
    }),
  },
  // Xiaomi publishes the V2.6 tokenizers in the official RL checkpoints.
  {
    id: "mimo-v2-6-pro",
    name: "Xiaomi MiMo-V2.6-Pro",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Pro-RL/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Pro-RL/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "mimo-v2-6-flash",
    name: "Xiaomi MiMo-V2.6-Flash",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Flash-RL/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Flash-RL/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "gemma-4",
    name: "Google Gemma 4",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/google/gemma-4-31B-it/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/google/gemma-4-31B-it/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "kimi-k2-7-code",
    name: "Moonshot Kimi K2.7 Code",
    type: "tiktoken",
    config: JSON.stringify({
      url: "https://huggingface.co/moonshotai/Kimi-K2.7-Code/resolve/main/tiktoken.model",
      configUrl: "https://huggingface.co/moonshotai/Kimi-K2.7-Code/resolve/main/tokenizer_config.json",
      pat_str: KIMI_PAT_STR,
    }),
  },
  {
    id: "kimi-k3",
    name: "Moonshot Kimi K3",
    type: "tiktoken",
    config: JSON.stringify({
      url: "https://huggingface.co/moonshotai/Kimi-K3/resolve/main/tiktoken.model",
      configUrl: "https://huggingface.co/moonshotai/Kimi-K3/resolve/main/tokenizer_config.json",
      pat_str: KIMI_PAT_STR,
    }),
  },
  {
    id: "deepseek-v4-1-flash",
    name: "DeepSeek V4.1 Flash",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    type: "huggingface",
    config: JSON.stringify({
      url: "https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/resolve/main/tokenizer.json",
      configUrl: "https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/resolve/main/tokenizer_config.json",
    }),
  },
  {
    id: "approximate-4",
    name: "Rough Estimate (chars/4)",
    type: "approximate",
    config: JSON.stringify({ charsPerToken: 4 }),
  },
];

// Patterns match both bare model ids (`gpt-4o`) and namespaced ids served by
// aggregators / managed runtimes:
//   `/` — OpenRouter, e.g. `openai/gpt-4o`, `anthropic/claude-3.5-sonnet`
//   `:` — Vertex-style publisher prefixes, e.g. `publishers/anthropic:claude-3-5-sonnet`
//   `.` — AWS Bedrock, e.g. `anthropic.claude-3-5-sonnet-20241022-v2:0`
const BUILT_IN_PATTERNS = [
  { id: "pat-openai-o200k", tokenizer_id: "openai-o200k", pattern: "(?:^|[/:.])(?:gpt-4o|gpt-[5-9]|o[1-9]|chatgpt-)", priority: 100 },
  { id: "pat-openai-cl100k", tokenizer_id: "openai-cl100k", pattern: "(?:^|[/:.])gpt-(?:4(?!o)|3\\.5)", priority: 90 },
  { id: "pat-claude", tokenizer_id: "claude", pattern: "(?:^|[/:.])claude-", priority: 80 },
  // Gemini 4 includes Helium, whose model ID omits the version number.
  { id: "pat-gemini-4", tokenizer_id: "gemma-4", pattern: "(?:^|[/:.])gemini-(?:4|helium|(?:carbon|hydrogen|neon)-latest)(?=$|[-.:@])", priority: 85 },
  // OpenRouter's rolling Pro and Flash aliases currently resolve to Carbon and Helium.
  { id: "pat-gemini-4-openrouter-aliases", tokenizer_id: "gemma-4", pattern: "(?:^|[/:.])~google/gemini-(?:pro|flash)-latest(?=$|[:@])", priority: 85 },
  { id: "pat-gemini", tokenizer_id: "gemma-3", pattern: "(?:^|[/:.])(?:gemini-|gemma-)", priority: 80 },
  // Covers bare ids (`kimi-k2`, `kimi-k2.5`), Moonshot native (`kimi-latest`),
  // and OpenRouter-prefixed (`moonshotai/kimi-k2.5`).
  { id: "pat-kimi", tokenizer_id: "kimi-k2", pattern: "(?:^|[/:.])kimi-", priority: 80 },
  // GLM-5 first so `glm-5.1` doesn't get captured by the looser glm-4 pattern
  // if priorities ever collapse. Covers `z-ai/glm-5-turbo`, `glm-5.1`, etc.
  { id: "pat-glm-5", tokenizer_id: "glm-5", pattern: "(?:^|[/:.])glm-5", priority: 85 },
  { id: "pat-glm-4", tokenizer_id: "glm-4", pattern: "(?:^|[/:.])glm-4", priority: 80 },
  // Covers `grok-2`, `grok-3`, `grok-4`, `grok-4.1`, `grok-4.20-beta`, plus
  // OpenRouter's `x-ai/grok-4.20-beta` and xAI-native `grok-4-0709` style ids.
  { id: "pat-grok", tokenizer_id: "grok", pattern: "(?:^|[/:.])grok-", priority: 80 },
  // Mistral family — explicit roster so we don't accidentally eat unrelated
  // names. Covers `mistral-*`, `mixtral-*`, `ministral-*`, `codestral-*`,
  // `magistral-*`, `pixtral-*`, `devstral-*`, `voxtral-*`, and the
  // `open-mistral-*` / `open-mixtral-*` legacy family.
  { id: "pat-mistral", tokenizer_id: "mistral", pattern: "(?:^|[/:.])(?:mistral-|mixtral-|ministral-|codestral-|magistral-|pixtral-|devstral-|voxtral-|open-mi[sx]tral-)", priority: 80 },
  // Qwen 3.5 first (same priority-stacking trick as glm-5 over glm-4).
  // `qwen-?3[-.]5` catches `qwen3.5-*`, `qwen-3.5-*`, `qwen3-5-*`, `qwen-3-5-*`.
  { id: "pat-qwen-3-5", tokenizer_id: "qwen-3-5", pattern: "(?:^|[/:.])qwen-?3[-.]5", priority: 85 },
  { id: "pat-qwen-3", tokenizer_id: "qwen-3", pattern: "(?:^|[/:.])qwen", priority: 80 },
  // GLM 5.2/5.3 before the looser glm-5 / glm-4 patterns. GLM 5.3 uses
  // the same tokenizer as 5.2.
  { id: "pat-glm-5-2", tokenizer_id: "glm-5-2", pattern: "(?:^|[/:.])glm-5[-.]?[23]", priority: 90 },
  // MiniMax M3 (text / vision / agent variants).
  { id: "pat-minimax-m3", tokenizer_id: "minimax-m3", pattern: "(?:^|[/:.])minimax-?m3", priority: 80 },
  // Xiaomi MiMo-V2.5 family — Pro first so the larger 1T model doesn't fall
  // through to the base V2.5 pattern.
  { id: "pat-mimo-v2-5-pro", tokenizer_id: "mimo-v2-5-pro", pattern: "(?:^|[/:.])mimo-?v2[-.]5[-.]?pro", priority: 85 },
  { id: "pat-mimo-v2-5", tokenizer_id: "mimo-v2-5", pattern: "(?:^|[/:.])mimo-?v2[-.]5", priority: 80 },
  { id: "pat-mimo-v2-6-pro", tokenizer_id: "mimo-v2-6-pro", pattern: "(?:^|[/:.])mimo-?v2[-.]6[-.]?pro", priority: 85 },
  { id: "pat-mimo-v2-6-flash", tokenizer_id: "mimo-v2-6-flash", pattern: "(?:^|[/:.])mimo-?v2[-.]6[-.]?flash", priority: 85 },
  // Google Gemma 4 before the looser gemma-3 / gemini pattern.
  { id: "pat-gemma-4", tokenizer_id: "gemma-4", pattern: "(?:^|[/:.])gemma-4", priority: 85 },
  // Moonshot Kimi K2.7 Code before the general kimi- pattern.
  { id: "pat-kimi-k2-7-code", tokenizer_id: "kimi-k2-7-code", pattern: "(?:^|[/:.])kimi-?k2[-.]7[-.]?code", priority: 85 },
  // Kimi K3 before the general kimi- pattern. Its BPE is currently identical
  // to K2.5, but a dedicated config lets it be refreshed independently.
  { id: "pat-kimi-k3", tokenizer_id: "kimi-k3", pattern: "(?:^|[/:.])kimi-?k3", priority: 85 },
  // DeepSeek V4 family — V4.1 and Pro first so they don't fall through to
  // the looser V4 Flash pattern.
  { id: "pat-deepseek-v4-1-flash", tokenizer_id: "deepseek-v4-1-flash", pattern: "(?:^|[/:.])deepseek-?v4[-.]?1[-.]?flash", priority: 90 },
  // `deepseek-flash` is DeepSeek's canonical, unversioned API model id and is
  // currently served by DeepSeek-V4.1-Flash-1017, so it resolves to the V4.1
  // Flash tokenizer. Versioned ids keep their own entries: `deepseek-v4-flash`
  // and dated releases below still use the V4 Flash tokenizer, which is the
  // accurate encoding for those pinned checkpoints.
  { id: "pat-deepseek-flash", tokenizer_id: "deepseek-v4-1-flash", pattern: "(?:^|[/:.])deepseek-?flash", priority: 90 },
  { id: "pat-deepseek-v4-pro", tokenizer_id: "deepseek-v4-pro", pattern: "(?:^|[/:.])deepseek-?v4[-.]?pro", priority: 85 },
  { id: "pat-deepseek-v4-flash", tokenizer_id: "deepseek-v4-flash", pattern: "(?:^|[/:.])deepseek-?v4[-.]?flash", priority: 80 },
  { id: "pat-fallback", tokenizer_id: "approximate-4", pattern: ".*", priority: -1 },
];

const UPSERT_CONFIG_SQL = `INSERT INTO tokenizer_configs (id, name, type, config, is_built_in, updated_at)
     VALUES (?, ?, ?, ?, 1, unixepoch())
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, config=excluded.config, is_built_in=1, updated_at=unixepoch()`;
const UPSERT_PATTERN_SQL = `INSERT INTO tokenizer_model_patterns (id, tokenizer_id, pattern, priority, is_built_in, updated_at)
     VALUES (?, ?, ?, ?, 1, unixepoch())
     ON CONFLICT(id) DO UPDATE SET tokenizer_id=excluded.tokenizer_id, pattern=excluded.pattern, priority=excluded.priority, is_built_in=1, updated_at=unixepoch()`;

function tokenizerSeedStatements(): SqlStatementOperation[] {
  return [
    ...BUILT_IN_CONFIGS.map(c => ({ sql: UPSERT_CONFIG_SQL, bindings: [c.id, c.name, c.type, c.config] })),
    ...BUILT_IN_PATTERNS.map(p => ({ sql: UPSERT_PATTERN_SQL, bindings: [p.id, p.tokenizer_id, p.pattern, p.priority] })),
  ];
}

/** Synchronous compatibility API for local fixtures and synchronous helpers. */
export function seedTokenizers(): void {
  const db = getDb();

  db.transaction(() => {
    for (const operation of tokenizerSeedStatements()) {
      const statement = db.prepare(operation.sql);
      try { statement.run(...operation.bindings!); }
      finally { statement.finalize(); }
    }
  }).immediate();

  console.log("[Startup] Built-in tokenizer configs + model patterns seeded.");
}

/** Complete seeding atomically off-process, retrying only acknowledged busy rollbacks. */
export async function seedTokenizersAsync(): Promise<void> {
  await runDatabaseStatements(tokenizerSeedStatements());
  console.log("[Startup] Built-in tokenizer configs + model patterns seeded.");
}
