import { expect, test } from "bun:test";
import { registerFrontendSession } from "./frontend-session";
import { openPresentationRequest, submitPresentationResult } from "./presentation-requests";
import { EventType } from "../ws/events";

test("interactive responses stay bound to the chosen account, document and prompt type", () => {
  const document = "a".repeat(32);
  const otherDocument = "b".repeat(32);
  const received: string[] = [];
  const register = (userId: string, sessionId: string) => registerFrontendSession(userId, sessionId, {
    send: value => received.push(value), close() {}, closed() {},
  });
  const unregister = [register("owner", otherDocument), register("owner", document), register("other", document)];
  const results: unknown[] = [];
  const cancel = openPresentationRequest({
    userId: "owner", openEvent: EventType.SPINDLE_CONFIRM_OPEN, resultEvent: EventType.SPINDLE_CONFIRM_RESULT,
    payload: { title: "Review the fixture" }, onResult: result => results.push(result),
  });
  try {
    expect(received).toHaveLength(1);
    const { payload: { requestId } } = JSON.parse(received[0]);
    const result = { confirmed: true };
    submitPresentationResult("other", document, EventType.SPINDLE_CONFIRM_RESULT, requestId, result);
    submitPresentationResult("owner", otherDocument, EventType.SPINDLE_CONFIRM_RESULT, requestId, result);
    submitPresentationResult("owner", document, EventType.SPINDLE_MODAL_RESULT, requestId, result);
    expect(results).toEqual([]);
    submitPresentationResult("owner", document, EventType.SPINDLE_CONFIRM_RESULT, requestId, result);
    submitPresentationResult("owner", document, EventType.SPINDLE_CONFIRM_RESULT, requestId, result);
    expect(results).toEqual([result]);
    expect(received).toHaveLength(1);
  } finally {
    cancel();
    for (const remove of unregister) remove();
  }
});
