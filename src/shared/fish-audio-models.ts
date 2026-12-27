export const DEFAULT_FISH_AUDIO_MODEL = "s2.1-pro";

export const FISH_S2_MODELS = ["s2-pro", DEFAULT_FISH_AUDIO_MODEL, "s2.1-pro-free"];
export const FISH_S3_MODELS = ["s3-pro", "s3-pro-free"];
export const FISH_EXPRESSIVE_MODELS = [...FISH_S3_MODELS, ...FISH_S2_MODELS, "drama-3-preview"];

const FREE_MODELS = new Set(["s3-pro-free", "s2.1-pro-free"]);
const SAMPLING_PARAMETERS = new Set(["temperature", "top_p", "repetition_penalty"]);

export function supportsFishAudioParameter(model: string, parameter: string): boolean {
  if (parameter === "speed" || parameter === "volume") return !FREE_MODELS.has(model);
  return !FISH_S3_MODELS.includes(model) || !SAMPLING_PARAMETERS.has(parameter);
}
