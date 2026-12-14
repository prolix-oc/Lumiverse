import type { InterceptorMatchDTO, LlmMessageDTO } from "lumiverse-spindle-types";
import { DEFAULT_INTERCEPTOR_TIMEOUT_MS } from "../services/spindle-settings.service";
import { emitSpindlePreGenerationActivity } from "./pre-generation-activity";
import { readOwnPresetMetadata } from "./preset-metadata-context";
import {
  collectSourceMessageMetadata,
  restoreSourceMessageMetadata,
} from "./source-message-metadata";

export interface InterceptorBreakdownEntry {
  messageIndex: number;
  name: string;
  role: LlmMessageDTO["role"];
  content: string;
  extensionId: string;
  extensionName: string;
}

export interface InterceptorResult {
  messages: LlmMessageDTO[];
  parameters?: Record<string, unknown>;
  breakdown?: InterceptorBreakdownEntry[];
}

export interface Interceptor {
  required?: boolean;
  extensionId: string;
  extensionName?: string;
  userId?: string | null;
  priority: number; // lower = runs first
  /** Optional host-side filter supplied when the interceptor was registered. */
  match?: InterceptorMatchDTO;
  /** Manifest identifier whose preset metadata namespace `match.presetField` reads. */
  presetMetadataNamespace?: string;
  /**
   * Called immediately before each invocation to determine the wall-clock
   * budget for this interceptor. Resolving per-run (instead of at
   * registration) lets user-level `spindleSettings.interceptorTimeoutMs`
   * changes propagate live without requiring extensions to re-register.
   * Falls back to `DEFAULT_INTERCEPTOR_TIMEOUT_MS` if omitted.
   */
  resolveTimeoutMs?: () => number;
  handler: (
    messages: LlmMessageDTO[],
    context: unknown,
    signal?: AbortSignal,
  ) => Promise<InterceptorResult>;
}

function getChatId(context: unknown): string | null {
  if (!context || typeof context !== "object") return null;
  const chatId = (context as { chatId?: unknown }).chatId;
  return typeof chatId === "string" && chatId ? chatId : null;
}

function matchesInterceptorContext(match: InterceptorMatchDTO | undefined, context: unknown, presetMetadataNamespace?: string): boolean {
  if (!match) return true;
  if (!context || typeof context !== "object") return false;
  const value = context as Record<string, unknown>;

  if (match.generationTypes?.length) {
    if (typeof value.generationType !== "string" || !match.generationTypes.includes(value.generationType as never)) {
      return false;
    }
  }
  if (match.isDryRun !== undefined && value.isDryRun !== match.isDryRun) return false;

  const presetField = match.presetField;
  if (!presetField) return true;
  let field: unknown = readOwnPresetMetadata(value, presetMetadataNamespace);
  for (const key of presetField.path) {
    if (!field || typeof field !== "object" || Array.isArray(field)) {
      field = undefined;
      break;
    }
    field = (field as Record<string, unknown>)[key];
  }
  if (presetField.exists !== undefined && (field !== undefined) !== presetField.exists) return false;
  if (presetField.oneOf && !presetField.oneOf.some((candidate) => Object.is(candidate, field))) return false;
  if (presetField.notIn?.some((candidate) => Object.is(candidate, field))) return false;
  return true;
}

class InterceptorPipeline {
  private interceptors: Interceptor[] = [];

  register(interceptor: Interceptor): () => void {
    this.interceptors.push(interceptor);
    this.interceptors.sort((a, b) => a.priority - b.priority);

    return () => {
      // Keep the array stable for runs already awaiting an interceptor.
      const idx = this.interceptors.indexOf(interceptor);
      if (idx !== -1) this.interceptors = this.interceptors.toSpliced(idx, 1);
    };
  }

  unregisterByExtension(extensionId: string): void {
    this.interceptors = this.interceptors.filter(
      (i) => i.extensionId !== extensionId
    );
  }

  async run(
    messages: LlmMessageDTO[],
    context: unknown,
    userId?: string | null,
    signal?: AbortSignal,
  ): Promise<InterceptorResult> {
    let result = messages;
    const sourceMessageMetadata = collectSourceMessageMetadata(messages);
    let mergedParameters: Record<string, unknown> | undefined;
    const mergedBreakdown: InterceptorBreakdownEntry[] = [];
    const chatId = getChatId(context);

    for (const interceptor of this.interceptors) {
      if (interceptor.userId && interceptor.userId !== userId) {
        continue;
      }
      if (!matchesInterceptorContext(interceptor.match, context, interceptor.presetMetadataNamespace)) {
        continue;
      }
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
      let timeoutMs = DEFAULT_INTERCEPTOR_TIMEOUT_MS;
      if (interceptor.resolveTimeoutMs) {
        try {
          const resolved = interceptor.resolveTimeoutMs();
          if (Number.isFinite(resolved) && resolved > 0) timeoutMs = resolved;
        } catch (err) {
          console.warn(
            `[Spindle] Interceptor timeout resolver threw for ${interceptor.extensionId}:`,
            err
          );
        }
      }
      emitSpindlePreGenerationActivity({
        chatId,
        userId,
        phase: "interceptor",
        status: "started",
        extensionId: interceptor.extensionId,
        extensionName: interceptor.extensionName,
      });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let abortHandler: (() => void) | undefined;
      const controller = new AbortController();
      try {
        restoreSourceMessageMetadata(result, sourceMessageMetadata);
        const output = await Promise.race([
          interceptor.handler(result, context, controller.signal),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => {
                const error = new Error(`Interceptor from ${interceptor.extensionId} timed out (${Math.round(timeoutMs / 1000)}s)`);
                controller.abort(error);
                reject(error);
              },
              timeoutMs,
            );
            if (signal) {
              abortHandler = () => {
                const error = signal.reason ?? new DOMException("Aborted", "AbortError");
                controller.abort(error);
                reject(error);
              };
              signal.addEventListener("abort", abortHandler, { once: true });
              if (signal.aborted) abortHandler();
            }
          }),
        ]);
        result = output.messages;
        emitSpindlePreGenerationActivity({
          chatId,
          userId,
          phase: "interceptor",
          status: "completed",
          extensionId: interceptor.extensionId,
          extensionName: interceptor.extensionName,
        });
        if (output.parameters && Object.keys(output.parameters).length > 0) {
          mergedParameters = { ...mergedParameters, ...output.parameters };
        }
        if (output.breakdown && output.breakdown.length > 0) {
          mergedBreakdown.push(...output.breakdown);
        }
      } catch (err) {
        if (signal?.aborted) {
          emitSpindlePreGenerationActivity({
            chatId,
            userId,
            phase: "interceptor",
            status: "aborted",
            extensionId: interceptor.extensionId,
            extensionName: interceptor.extensionName,
          });
          throw err;
        }
        emitSpindlePreGenerationActivity({
          chatId,
          userId,
          phase: "interceptor",
          status: "error",
          extensionId: interceptor.extensionId,
          extensionName: interceptor.extensionName,
          error: err instanceof Error ? err.message : String(err),
        });
        console.error(
          `[Spindle] Interceptor error from ${interceptor.extensionId}:`,
          err
        );
        if (interceptor.required) throw err;
        // Continue with previous result on error
      } finally {
        if (timeout) clearTimeout(timeout);
        if (signal && abortHandler) {
          signal.removeEventListener("abort", abortHandler);
        }
      }
    }

    return {
      messages: result,
      parameters: mergedParameters,
      ...(mergedBreakdown.length > 0 ? { breakdown: mergedBreakdown } : {}),
    };
  }

  get count(): number {
    return this.interceptors.length;
  }
}

export const interceptorPipeline = new InterceptorPipeline();
