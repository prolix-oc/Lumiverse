import { uuidv4 } from "../utils/uuid";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import { getActiveFrontendSession, sendToFrontendSession } from "./frontend-session";

const requests = new Map<string, {
  userId: string;
  sessionId: string;
  resultEvent: EventType;
  finish: (payload: Record<string, unknown>) => void;
}>();
const slots = new Map<string, () => void>();

export function openPresentationRequest(options: {
  userId: string;
  openEvent: EventType;
  resultEvent: EventType;
  payload: Record<string, unknown>;
  onResult: (result: Record<string, unknown> | null) => void;
}): () => void {
  const { userId, openEvent, resultEvent, payload, onResult } = options;
  const sessionId = getActiveFrontendSession(userId);
  if (!sessionId) throw new Error("No active Lumiverse frontend is available for this request");

  const requestId = uuidv4();
  const slot = JSON.stringify([userId, sessionId, resultEvent]);
  slots.get(slot)?.();
  const finish = (result: Record<string, unknown> | null) => {
    if (!requests.delete(requestId)) return;
    unsubscribe();
    slots.delete(slot);
    onResult(result);
  };
  const cancel = () => {
    if (!requests.has(requestId)) return;
    sendToFrontendSession(userId, sessionId, {
      event: resultEvent, timestamp: Date.now(), payload: { requestId },
    });
    finish(null);
  };
  const unsubscribe = eventBus.on(EventType.FRONTEND_SESSION_CLOSED, message => {
    if (message.userId === userId && message.payload.frontendSessionId === sessionId) finish(null);
  });
  requests.set(requestId, { userId, sessionId, resultEvent, finish });
  slots.set(slot, cancel);
  if (!sendToFrontendSession(userId, sessionId, {
    event: openEvent, timestamp: Date.now(), payload: { ...payload, requestId },
  })) finish(null);
  return cancel;
}

export function submitPresentationResult(
  userId: string, sessionId: string | undefined, resultEvent: EventType, requestId: unknown,
  result: Record<string, unknown>,
): void {
  if (!sessionId || typeof requestId !== "string") return;
  const request = requests.get(requestId);
  if (request?.userId === userId && request.sessionId === sessionId && request.resultEvent === resultEvent) {
    request.finish(result);
  }
}
