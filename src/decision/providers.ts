import type { DecisionModelDTO, DecisionProviderDTO, DecisionResult, DecisionEvaluationInput } from "./contract";
import { DecisionValidationError, inspectDecisionAnswers, isRecord, usesDecisionImages, validateDecisionResult, type DecisionAnswerReport } from "./validation";
import { fetchProviderJson, describeProviderError, clampErrorMessage, ProviderRequestError } from "../utils/provider-errors";
import { redactRequestValue } from "../utils/redact-request";

const PROVIDERS: DecisionProviderDTO[] = [
  { id: "openrouter", name: "OpenRouter", capabilities: { apiKeyRequired: true, defaultUrl: "https://openrouter.ai/api/v1", suggestedModel: "~typesafe/jev-latest", modelListStyle: "dynamic" } },
  { id: "typesafe", name: "TypeSafe", capabilities: { apiKeyRequired: true, defaultUrl: "https://api.typesafe.ai/v1", suggestedModel: "jev-latest", modelListStyle: "dynamic" } },
  { id: "nanogpt", name: "NanoGPT", capabilities: { apiKeyRequired: true, defaultUrl: "https://nano-gpt.com/api/v1", suggestedModel: "typesafe/jev-latest", modelListStyle: "dynamic" } },
  { id: "inception", name: "Inception", capabilities: { apiKeyRequired: true, defaultUrl: "https://api.inceptionlabs.ai/v1", suggestedModel: "mercury-decide", modelListStyle: "dynamic" } },
  { id: "nvidia-nim", name: "NVIDIA NIM", capabilities: { apiKeyRequired: true, defaultUrl: "https://integrate.api.nvidia.com/v1", suggestedModel: "nvidia/nemotron-3.5-decision-8b", modelListStyle: "dynamic" } },
];
export function listProviders(): DecisionProviderDTO[] { return structuredClone(PROVIDERS); }
export function getProvider(id: string): DecisionProviderDTO {
  const provider = PROVIDERS.find((p) => p.id === id);
  if (!provider) throw new DecisionValidationError(`Unknown Decision provider: ${id}`);
  return provider;
}
export function resolveDecisionApiUrl(profile: { provider: string; api_url?: string }): string {
  const provider = getProvider(profile.provider);
  let url: URL;
  try { url = new URL(profile.api_url?.trim() || provider.capabilities.defaultUrl); }
  catch { throw new DecisionValidationError("API URL must be an absolute HTTP or HTTPS base URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new DecisionValidationError("API URL must have no credentials, query, or fragment");
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname.endsWith("/v1")) url.pathname += "/v1";
  return url.toString().replace(/\/+$/, "");
}
export function decisionEvaluationUrl(profile: { provider: string; api_url?: string }): string {
  const url = new URL(resolveDecisionApiUrl(profile));
  url.pathname = profile.provider === "openrouter"
    ? `${url.pathname.slice(0, -3)}/alpha/decisions`
    : (profile.provider === "nanogpt" || profile.provider === "inception")
      ? `${url.pathname}/decisions`
      : `${url.pathname}/systemone`;
  return url.toString();
}
export function isUnsupportedDecisionModel(provider: string, model: string): boolean {
  // OpenRouter's decision catalog includes Tev1, which uses chat completions.
  return provider === "openrouter" && /^togethercomputer\/tev1-/i.test(model);
}
export function redactDecisionError(error: unknown, apiKey = ""): string {
  return clampErrorMessage(String(redactRequestValue(describeProviderError(error), apiKey ? [apiKey] : [])));
}
function decisionModelPricing(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const pricing: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    // OpenRouter reports strings; NanoGPT reports USD per million tokens as numbers.
    if (typeof raw === "string") pricing[key] = raw;
    else if (typeof raw === "number" && Number.isFinite(raw)) pricing[key] = String(raw);
  }
  return Object.keys(pricing).length ? pricing : undefined;
}
export async function fetchDecisionModels(profile: { provider: string; api_url?: string }, apiKey: string, signal?: AbortSignal): Promise<DecisionModelDTO[]> {
  const provider = getProvider(profile.provider);
  const isNvidia = provider.id === "nvidia-nim";
  const url = new URL(`${resolveDecisionApiUrl(profile)}/models`);
  if (profile.provider === "openrouter") url.searchParams.set("output_modalities", "decisions");
  else if (profile.provider === "nanogpt") url.searchParams.set("detailed", "true");
  const data = await fetchProviderJson<unknown>(provider.name, "model listing", url, {
    headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  const raw = isRecord(data) ? (profile.provider === "typesafe" ? data.models : data.data) : undefined;
  if (!Array.isArray(raw)) throw new Error("Provider returned an invalid model catalog");
  const models = new Map<string, DecisionModelDTO>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = profile.provider === "typesafe" ? item.name : item.id;
    if (typeof id !== "string" || !id.trim()) continue;
    // Inception advertises modalities at the top level and mixes chat and decision models.
    const architecture = profile.provider === "inception" ? item : isRecord(item.architecture) ? item.architecture : {};
    if (profile.provider === "inception" && (!Array.isArray(item.supported_endpoints) || !item.supported_endpoints.includes("decisions"))) continue;
    // NVIDIA Build advertises full route paths in its shared model catalog.
    if (isNvidia && (!Array.isArray(item.supported_endpoints) || !item.supported_endpoints.includes("/v1/systemone"))) continue;
    const inputModalities = isNvidia ? ["text"] : Array.isArray(architecture.input_modalities) ? architecture.input_modalities.filter((v): v is string => typeof v === "string") : [];
    const outputModalities = isNvidia ? ["decisions"] : Array.isArray(architecture.output_modalities) ? architecture.output_modalities.filter((v): v is string => typeof v === "string") : [];
    if (profile.provider === "openrouter" && Array.isArray(architecture.output_modalities) && !architecture.output_modalities.includes("decisions")) continue;
    // NanoGPT mixes chat and decision models in one detailed catalog; keep only Decision models.
    if (profile.provider === "nanogpt" && !outputModalities.includes("decisions")) continue;
    const supported = isNvidia || profile.provider === "inception" || profile.provider === "typesafe" || profile.provider === "nanogpt" || /^~?typesafe\/jev-|^(cloudflare\/clef|perplexity\/pplx-decider|upstage\/solar-decide|inception\/mercury-decide|liquid\/d1|openai\/gpt-6-luna-decisions)/.test(id);
    const pricing = decisionModelPricing(item.pricing);
    models.set(id, {
      id, label: profile.provider !== "typesafe" && typeof item.name === "string" ? item.name : id,
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(profile.provider === "typesafe" ? { input_modalities: ["text", "image"] } : inputModalities.length ? { input_modalities: inputModalities } : {}),
      ...(outputModalities.length ? { output_modalities: outputModalities } : {}),
      ...(typeof item.context_length === "number" ? { context_length: item.context_length } : {}),
      ...(pricing ? { pricing } : {}),
      protocol: isUnsupportedDecisionModel(profile.provider, id) ? "unsupported" : supported ? "supported" : "unverified",
    });
  }
  return [...models.values()].sort((a, b) => a.label.localeCompare(b.label));
}
export function validateDecisionParameters(provider: string, parameters: unknown): Record<string, unknown> {
  if (!isRecord(parameters)) throw new DecisionValidationError("default_parameters must be an object");
  const keys = Object.keys(parameters);
  if (!keys.length) return {};
  // Only an explicit routing configuration is supported initially.
  if (provider !== "openrouter" || keys.some((key) => key !== "provider") || !isRecord(parameters.provider)) throw new DecisionValidationError("Decision defaults only support OpenRouter provider routing");
  const routing = parameters.provider;
  const arrayKeys = ["order", "only", "ignore"];
  const booleanKeys = ["allow_fallbacks", "require_parameters", "zdr"];
  for (const [key, value] of Object.entries(routing)) {
    if (arrayKeys.includes(key) && Array.isArray(value) && value.every((v) => typeof v === "string" && v.trim())) continue;
    if (booleanKeys.includes(key) && typeof value === "boolean") continue;
    if (key === "data_collection" && (value === "allow" || value === "deny")) continue;
    if (key === "sort" && ["price", "throughput", "latency"].includes(String(value))) continue;
    throw new DecisionValidationError(`Unsupported Decision routing option: ${key}`);
  }
  return { provider: routing };
}
type DecisionProviderProfile = { provider: string; api_url?: string; model: string; default_parameters: Record<string, unknown> };

async function requestProviderDecision(profile: DecisionProviderProfile, apiKey: string, input: DecisionEvaluationInput, signal?: AbortSignal, onDispatch?: () => void): Promise<unknown> {
  const provider = getProvider(profile.provider);
  const model = input.model?.trim() || profile.model.trim();
  if (!model) throw new DecisionValidationError("Select a Decision model for this connection");
  if (isUnsupportedDecisionModel(profile.provider, model)) throw new DecisionValidationError("This model uses chat completions and does not support the Decision API");
  const images = usesDecisionImages(input);
  if (images && profile.provider !== "typesafe") throw new DecisionValidationError("Images and Box questions need a TypeSafe Decision connection");
  const isNvidia = provider.id === "nvidia-nim";
  // NVIDIA Build's hosted API expects text state. Encode structured state as JSON text.
  const state = isNvidia && typeof input.state !== "string" ? JSON.stringify(input.state) : input.state;
  const body = {
    ...validateDecisionParameters(profile.provider, profile.default_parameters), model, state, questions: input.questions,
    ...(input.assets && !isNvidia ? { assets: input.assets } : {}),
  };
  signal?.throwIfAborted();
  onDispatch?.();
  return fetchProviderJson<unknown>(provider.name, "decision evaluation", decisionEvaluationUrl(profile), {
    method: "POST", headers: {
      Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json",
      ...(profile.provider === "openrouter" ? { "HTTP-Referer": "https://lumiverse.chat", "X-Title": "Lumiverse" } : {}),
      ...(images ? { "TypeSafe-Danger-Zone-Images": "true" } : {}),
    },
    body: JSON.stringify(body), redirect: "error", signal,
  });
}

function invalidDecisionResponse(profile: DecisionProviderProfile, error: unknown): ProviderRequestError {
  return new ProviderRequestError({ provider: getProvider(profile.provider).name, operation: "decision evaluation",
    code: "invalid_decision_response", detail: error instanceof Error ? error.message : "Invalid Decision response", retryable: true });
}

export async function evaluateProviderDecision(profile: DecisionProviderProfile, apiKey: string, input: DecisionEvaluationInput, signal?: AbortSignal): Promise<DecisionResult> {
  const value = await requestProviderDecision(profile, apiKey, input, signal);
  try { validateDecisionResult(value, input.questions); }
  catch (error) { throw invalidDecisionResponse(profile, error); }
  // Return only the public envelope; never relay arbitrary provider body fields.
  return { model: value.model, answers: value.answers, ...(value.usage !== undefined ? { usage: value.usage } : {}), ...(value.id !== undefined ? { id: value.id } : {}), ...(value.provider !== undefined ? { provider: value.provider } : {}) };
}

/** Internal Cortex path: return only individually validated answers, with
 * explicit issues for candidates that require retry or host-side deferral. */
export async function evaluateProviderDecisionAnswers(profile: DecisionProviderProfile, apiKey: string, input: DecisionEvaluationInput, signal?: AbortSignal, onDispatch?: () => void): Promise<DecisionAnswerReport> {
  const value = await requestProviderDecision(profile, apiKey, input, signal, onDispatch);
  try { return inspectDecisionAnswers(value, input.questions); }
  catch (error) { throw invalidDecisionResponse(profile, error); }
}
