import { afterEach, expect, spyOn, test } from "bun:test";
import { convertUiWorkflowToApi } from "../comfyui-import";
import { ComfyUIImageProvider } from "./comfyui";
import { GoogleGeminiImageProvider } from "./google-gemini";

let fetchSpy: ReturnType<typeof spyOn> | undefined;
afterEach(() => fetchSpy?.mockRestore());

test.each([
  ["gemini-3-pro-image-preview", { aspectRatio: "3:2", imageSize: "2K" }, { aspectRatio: "3:2", imageSize: "2K" }],
  ["gemini-3.1-flash-image", { imageSize: "4K" }, { imageSize: "4K" }],
  ["gemini-2.5-flash-image", { aspectRatio: "3:2", imageSize: "1K" }, { aspectRatio: "3:2" }],
] as const)("Gemini sends the supported image settings for %s", async (model, parameters, expected) => {
  fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "AQ==" } }] } }],
  }));
  await new GoogleGeminiImageProvider().generate("fixture", "", { prompt: "image", model, parameters });
  const [[, init]] = fetchSpy.mock.calls;
  expect(JSON.parse(String(init.body)).generationConfig.imageConfig).toEqual(expected);
});

test("ComfyUI imports linked widgets and still advances over their stored values", () => {
  const workflow = {
    nodes: [
      { id: 1, type: "IntValue" },
      { id: 2, type: "EmptyLatentImage", inputs: [
        { name: "width", link: 1, widget: { name: "width" } },
        { name: "height", widget: { name: "height" } },
      ], widgets_values: [512, 768, 1] },
    ],
    links: [[1, 1, 0, 2, 0, "INT"]],
  };
  expect(convertUiWorkflowToApi(workflow)["2"].inputs).toEqual({ width: ["1", 0], height: 768, batch_size: 1 });
});

test.each([
  { schema: [["model.safetensors"]] },
  { schema: ["COMBO", { options: ["model.safetensors"] }] },
])("ComfyUI lists checkpoints from either schema", async ({ schema }) => {
  fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    CheckpointLoaderSimple: { input: { required: { ckpt_name: schema } } },
  }));
  expect(await new ComfyUIImageProvider().listModels("", "https://comfy-fixture.invalid")).toEqual([
    { id: "model.safetensors", label: "model" },
  ]);
});
