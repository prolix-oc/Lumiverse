import { describe, expect, spyOn, test } from "bun:test";
import { getConnectionRouletteConfig, listConnectionModelsPreview, resolveEffectiveApiUrl, resolveNanoGptSubscriptionUsageUrl } from "./connections.service";

describe("resolveEffectiveApiUrl", () => {
  test("preserves explicitly configured NanoGPT hosts", () => {
    expect(resolveEffectiveApiUrl({
      provider: "nanogpt",
      api_url: "https://nano-gpt.com/api/v1",
    })).toBe("https://nano-gpt.com/api/v1");

    expect(resolveEffectiveApiUrl({
      provider: "nanogpt",
      api_url: "https://proxy.example/api/v1",
      metadata: { use_subscription_api: true },
    })).toBe("https://proxy.example/api/subscription/v1");
  });

  test("uses the current Z.AI general endpoint by default", () => {
    expect(resolveEffectiveApiUrl({ provider: "zai", api_url: "", metadata: {} })).toBe("https://api.z.ai/api/paas/v4");
  });

  test("switches Z.AI to the coding plan endpoint when enabled", () => {
    expect(resolveEffectiveApiUrl({
      provider: "zai",
      api_url: "https://api.z.ai/api/paas/v4",
      metadata: { use_coding_plan_endpoint: true },
    })).toBe("https://api.z.ai/api/coding/paas/v4");
  });

  test("normalizes legacy Z.AI v1 urls", () => {
    expect(resolveEffectiveApiUrl({
      provider: "zai",
      api_url: "https://api.z.ai/v1",
      metadata: {},
    })).toBe("https://api.z.ai/api/paas/v4");

    expect(resolveEffectiveApiUrl({
      provider: "zai",
      api_url: "https://api.z.ai/v1",
      metadata: { use_coding_plan_endpoint: true },
    })).toBe("https://api.z.ai/api/coding/paas/v4");
  });

  test("resolves Google Vertex and Vertex TTS endpoints from vertex_region", () => {
    expect(resolveEffectiveApiUrl({
      provider: "google_vertex",
      api_url: "",
      metadata: { vertex_region: "us-central1" },
    })).toBe("https://us-central1-aiplatform.googleapis.com");

    expect(resolveEffectiveApiUrl({
      provider: "google_vertex_tts",
      api_url: "",
      metadata: { vertex_region: "us-central1" },
    })).toBe("https://us-central1-aiplatform.googleapis.com");

    expect(resolveEffectiveApiUrl({
      provider: "google_vertex_tts",
      api_url: "",
      metadata: { vertex_region: "global" },
    })).toBe("https://aiplatform.googleapis.com");

    expect(resolveEffectiveApiUrl({
      provider: "google_vertex_tts",
      api_url: "",
      metadata: {},
    })).toBe("https://aiplatform.googleapis.com");
  });
});

test.each([
  [false, "https://api.nano-gpt.com/api/v1/models"],
  [true, "https://api.nano-gpt.com/api/subscription/v1/models"],
])("NanoGPT model preview uses the direct host with subscription mode %s", async (useSubscriptionApi, expectedUrl) => {
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "model" }] }));
  try {
    const preview = await listConnectionModelsPreview("user", {
      provider: "nanogpt",
      api_url: "",
      metadata: { use_subscription_api: useSubscriptionApi },
    });
    expect(preview.models).toEqual(["model"]);
    expect(fetchSpy.mock.calls[0][0]).toBe(expectedUrl);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("NanoGPT subscription usage uses the direct host by default and honors a configured host", () => {
  expect(resolveNanoGptSubscriptionUsageUrl({})).toBe("https://api.nano-gpt.com/api/subscription/v1/usage");
  expect(resolveNanoGptSubscriptionUsageUrl({ api_url: "https://proxy.example/api/v1" })).toBe("https://proxy.example/api/subscription/v1/usage");
});

describe("getConnectionRouletteConfig", () => {
  test("normalizes roulette target ids", () => {
    expect(getConnectionRouletteConfig({
      metadata: {
        connection_roulette: {
          connection_ids: [" a ", "", "b", "a", 42, "c"],
        },
      },
    })).toEqual({ connection_ids: ["a", "b", "c"] });
  });

  test("falls back to an empty roulette config", () => {
    expect(getConnectionRouletteConfig({ metadata: {} })).toEqual({ connection_ids: [] });
  });
});
