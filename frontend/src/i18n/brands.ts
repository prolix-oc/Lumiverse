/**
 * Product and technology names that are intentionally identical in every
 * locale. The audit skips these when looking for untranslated English, so a
 * "Dream Weaver" or "Memory Cortex" tab is not reported as a missing
 * translation in twenty languages.
 */
export const BRAND_TERMS = [
  'Loom',
  'Weaver',
  'Dream Weaver',
  'Lumia',
  'Spindle',
  'LumiHub',
  'Illarin',
  'Memory Cortex',
  'Cortex',
  'Sovereign Hand',
  'World Info',
  'Character Book',
  'Persona',
  'Databank',
  'SillyTavern',
  'OpenRouter',
  'Pollinations',
  'NanoGPT',
  'DeepSeek',
  'SearXNG',
  'Tavily',
  'Exa',
  'Ollama',
  'llama.cpp',
  'vLLM',
  'ComfyUI',
  'NovelAI',
  'Chub',
  'Civitai',
  'Qwen',
  'ElevenLabs',
  'Mistral',
  'Cohere',
  'OpenAI',
  'Anthropic',
  'Claude',
  'Gemini',
  'Llama',
  'Booru',
  'IRC',
  'HUD',
  'CHARX',
  'PNG',
  'JSON',
  'API URL',
  'LAN IP',
  'WebP',
  'AVIF',
  'LoRA',
  'MCP',
  'SQLite',
  'OOC',
  'TTS',
  'STT',
]

const normalized = new Set(BRAND_TERMS.map((term) => term.toLowerCase().replace(/[^a-z0-9 ]/g, '')))

/** True when the value is nothing but a product or technology name. */
export function isBrandValue(value: string): boolean {
  const candidate = value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!candidate) return true
  if (normalized.has(candidate)) return true
  // "Memory Cortex settings" in a word-for-word form still counts as a brand
  // when every remaining word is a known term.
  const words = candidate.split(' ')
  const known = new Set(BRAND_TERMS.flatMap((term) => term.toLowerCase().split(' ')))
  return words.every((word) => known.has(word))
}
