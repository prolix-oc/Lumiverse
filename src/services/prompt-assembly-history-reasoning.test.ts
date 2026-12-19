import { describe, expect, test } from "bun:test";

import { type LlmMessage } from "../llm/types";
import { __reasoningHistoryTest } from "./prompt-assembly.service";

describe("native reasoning prompt history", () => {
  test("hydrates persisted provider reasoning onto assistant messages", () => {
    const message = {
      is_user: false,
      extra: {
        reasoningCarrier: {
          type: "reasoning_details",
          details: [{ type: "reasoning.text", text: "Native reasoning" }],
        },
      },
    } as any;

    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message)).toEqual({
      reasoning_details: [{ type: "reasoning.text", text: "Native reasoning" }],
    });
  });

  test("hydrates a persisted optional Gemini thought signature onto its assistant message", () => {
    const message = {
      is_user: false,
      extra: {
        reasoningCarrier: {
          type: "gemini_thought_signature",
          signature: "opaque-gemini-signature",
        },
      },
    } as any;

    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message)).toEqual({
      thought_signature: "opaque-gemini-signature",
    });
  });

  test("keepInHistory removes old native carriers without converting them to CoT", () => {
    const messages: LlmMessage[] = [
      { role: "assistant", content: "Older", reasoning_content: "old native" },
      {
        role: "assistant",
        content: "Newest",
        thinking_blocks: [{ type: "thinking", thinking: "new native", signature: "sig" }],
      },
    ];

    __reasoningHistoryTest.stripReasoningFromChatHistory(messages, 0, 2, {
      keepInHistory: 1,
    });

    expect(messages[0]).toEqual({ role: "assistant", content: "Older" });
    expect(messages[1].thinking_blocks).toEqual([
      { type: "thinking", thinking: "new native", signature: "sig" },
    ]);
  });

  test("encrypted history replay is opt-in and retains the complete reasoning sequence", () => {
    const details = [{ type: "reasoning.text", text: "Summary", signature: "signature" },
      { type: "reasoning.encrypted", data: "opaque", format: "provider-format", index: 1 }];
    const message = { is_user: false, extra: { reasoningCarrier: {
      type: "reasoning_details", details, provider: "openrouter", model: "vendor/model",
    } } } as any;
    const connection = { provider: "openrouter", model: "vendor/model", metadata: {} } as any;
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({});
    connection.metadata.openrouter = { replay_encrypted_reasoning: true };
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({ reasoning_details: details });
    connection.model = "vendor/another-model";
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({});
    connection.model = "vendor/model";
    connection.provider = "other";
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({});
    connection.provider = "openrouter";
    delete message.extra.reasoningCarrier.model;
    delete message.extra.reasoningCarrier.provider;
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({});
    message.extra.generationMetrics = { model: "vendor/model", provider: "openrouter" };
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, connection)).toEqual({ reasoning_details: details });
  });

  test("saved continuation checkpoints cannot resume a newly assembled conversation", () => {
    const message = { is_user: false, extra: { reasoningCarrier: { type: "reasoning_details", details: [
      { type: "reasoning.encrypted", id: "gemini-continuation", data: "old-checkpoint" },
    ] } } } as any;
    expect(__reasoningHistoryTest.getStoredReasoningCarrier(message, {
      provider: "openrouter", metadata: { openrouter: { replay_encrypted_reasoning: true } },
    } as any)).toEqual({});
  });
});
