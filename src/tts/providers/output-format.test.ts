import { afterEach, expect, spyOn, test } from "bun:test";
import { CartesiaTtsProvider } from "./cartesia";
import { ElevenLabsTtsProvider } from "./elevenlabs";

let fetchSpy: ReturnType<typeof spyOn> | undefined;
afterEach(() => fetchSpy?.mockRestore());

test.each([false, true])("Cartesia and ElevenLabs prefer the explicit format with streaming=%s", async (stream) => {
  fetchSpy = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(new Uint8Array([1])))
    .mockResolvedValueOnce(new Response(new Uint8Array([1])));
  const request = { text: "hello", model: "model", voice: "voice", parameters: { output_format: "mp3" } };
  const cartesia = new CartesiaTtsProvider();
  const elevenLabs = new ElevenLabsTtsProvider();
  const requests = [
    { provider: cartesia, outputFormat: "wav" },
    { provider: elevenLabs, outputFormat: "pcm_16000" },
  ];
  for (const { provider, outputFormat } of requests) {
    if (stream) {
      for await (const _ of provider.synthesizeStream("fixture", "", { ...request, outputFormat })) { /* drain */ }
    } else {
      await provider.synthesize("fixture", "", { ...request, outputFormat });
    }
  }

  const [[, cartesiaInit], [elevenLabsUrl]] = fetchSpy.mock.calls;
  expect(JSON.parse(String(cartesiaInit.body)).output_format).toMatchObject({ container: "wav", encoding: "pcm_s16le" });
  expect(new URL(String(elevenLabsUrl)).searchParams.get("output_format")).toBe("pcm_16000");
});
