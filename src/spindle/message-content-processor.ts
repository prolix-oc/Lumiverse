import { emitSpindlePreGenerationActivity } from "./pre-generation-activity";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";

export type MessageContentProcessorOrigin =
  | "create"
  | "update"
  | "swipe_add"
  | "swipe_update"
  | "render";

export interface MessageContentProcessorCtx {
  chatId: string;
  messageId?: string;
  content: string;
  isUser: boolean;
  extra?: Record<string, unknown>;
  origin: MessageContentProcessorOrigin;
  swipeIndex?: number;
  userId: string;
}

export interface MessageContentProcessorResult {
  content?: string;
  extra?: Record<string, unknown>;
}

export interface MessageContentProcessor {
  extensionId: string;
  extensionName?: string;
  userId?: string | null;
  priority: number;
  handler: (
    ctx: MessageContentProcessorCtx
  ) => Promise<MessageContentProcessorResult | void>;
}

const MESSAGE_CONTENT_PROCESSOR_TIMEOUT_MS = 10_000;

class MessageContentProcessorChain {
  private handlers: MessageContentProcessor[] = [];

  register(handler: MessageContentProcessor): () => void {
    this.handlers.push(handler);
    this.handlers.sort((a, b) => a.priority - b.priority);
    eventBus.emit(EventType.DISPLAY_MESSAGE_PROCESSORS_CHANGED, {}, handler.userId ?? undefined);

    return () => {
      const idx = this.handlers.indexOf(handler);
      if (idx !== -1) {
        this.handlers = this.handlers.toSpliced(idx, 1);
        eventBus.emit(EventType.DISPLAY_MESSAGE_PROCESSORS_CHANGED, {}, handler.userId ?? undefined);
      }
    };
  }

  unregisterByExtension(extensionId: string): void {
    const removed = this.handlers.filter(handler => handler.extensionId === extensionId);
    this.handlers = this.handlers.filter(
      (h) => h.extensionId !== extensionId
    );
    if (removed.some(handler => !handler.userId)) {
      eventBus.emit(EventType.DISPLAY_MESSAGE_PROCESSORS_CHANGED, {});
    } else {
      for (const userId of new Set(removed.map(handler => handler.userId!))) {
        eventBus.emit(EventType.DISPLAY_MESSAGE_PROCESSORS_CHANGED, {}, userId);
      }
    }
  }

  async run(
    ctx: MessageContentProcessorCtx,
    userId?: string | null,
    signal?: AbortSignal,
  ): Promise<MessageContentProcessorCtx> {
    let result = ctx;

    for (const handler of this.handlers) {
      if (handler.userId && handler.userId !== userId) {
        continue;
      }
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }

      emitSpindlePreGenerationActivity({
        chatId: result.chatId,
        userId,
        phase: "message_content_processor",
        status: "started",
        extensionId: handler.extensionId,
        extensionName: handler.extensionName,
      });

      let timeout: ReturnType<typeof setTimeout> | undefined;
      let abortHandler: (() => void) | undefined;
      try {
        const patch = await Promise.race([
          handler.handler(result),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () =>
                reject(
                  new Error(
                    `Message content processor from ${handler.extensionId} timed out (${Math.round(MESSAGE_CONTENT_PROCESSOR_TIMEOUT_MS / 1000)}s)`
                  )
                ),
              MESSAGE_CONTENT_PROCESSOR_TIMEOUT_MS,
            );
            if (signal) {
              abortHandler = () =>
                reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
              signal.addEventListener("abort", abortHandler, { once: true });
            }
          }),
        ]);
        if (patch) {
          const nextExtra =
            patch.extra !== undefined
              ? { ...(result.extra ?? {}), ...patch.extra }
              : result.extra;
          result = {
            ...result,
            ...(patch.content !== undefined ? { content: patch.content } : {}),
            ...(nextExtra !== result.extra ? { extra: nextExtra } : {}),
          };
        }
        emitSpindlePreGenerationActivity({
          chatId: result.chatId,
          userId,
          phase: "message_content_processor",
          status: "completed",
          extensionId: handler.extensionId,
          extensionName: handler.extensionName,
        });
      } catch (err) {
        if (signal?.aborted) {
          emitSpindlePreGenerationActivity({
            chatId: result.chatId,
            userId,
            phase: "message_content_processor",
            status: "aborted",
            extensionId: handler.extensionId,
            extensionName: handler.extensionName,
          });
          throw err;
        }
        emitSpindlePreGenerationActivity({
          chatId: result.chatId,
          userId,
          phase: "message_content_processor",
          status: "error",
          extensionId: handler.extensionId,
          extensionName: handler.extensionName,
          error: err instanceof Error ? err.message : String(err),
        });
        console.error(
          `[Spindle] Message content processor error from ${handler.extensionId}:`,
          err
        );
      } finally {
        if (timeout) clearTimeout(timeout);
        if (signal && abortHandler) {
          signal.removeEventListener("abort", abortHandler);
        }
      }
    }

    return result;
  }

  get count(): number {
    return this.handlers.length;
  }

  hasForUser(userId?: string | null): boolean {
    return this.handlers.some((handler) => !handler.userId || handler.userId === userId);
  }
}

export const messageContentProcessorChain = new MessageContentProcessorChain();
