/** Gemini Helium supports minimal/low/medium/high/xhigh.
 * https://docs.cloud.google.com/gemini/platform/models/guides/gemini-helium
 */
export function isGeminiHelium(model: string | null | undefined): boolean {
  return !!model && /(?:^|\/)gemini-helium(?=$|[-.:@])/i.test(model.trim());
}

/** Hydrogen, Neon, and Helium support xhigh. Hydrogen/Neon omit minimal.
 * https://ai.google.dev/gemini-api/docs/thinking
 * https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
 */
export function supportsGeminiXhigh(model: string | null | undefined): boolean {
  return isGeminiHelium(model)
    || (!!model && /(?:^|\/)gemini-4-(?:hydrogen|neon)(?=$|[-.:@])/i.test(model.trim()));
}

export function isGemini38Tts(model: string): boolean {
  return /(?:^|\/)gemini-3\.8-flash(?:-lite)?-tts(?:$|[-:])/i.test(model.trim());
}
