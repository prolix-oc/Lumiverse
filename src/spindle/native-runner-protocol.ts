import type { NativeRunnerValue } from "./native-runner-contract";

const MAX_FRAME_BYTES = 1024 * 1024;

export type NativeRunnerRequestBody = { type: "start"; entryPath: string; workdir: string; sessionId: string; userId: string }
  | { type: "call"; payload: NativeRunnerValue };

export type NativeRunnerRequest = { id: number } & NativeRunnerRequestBody;

export type NativeRunnerReply = { id: number } & (
  | { type: "ready" }
  | { type: "result"; value: NativeRunnerValue }
  | { type: "error"; message: string }
);

export function encodeNativeRunnerMessage(message: NativeRunnerRequest | NativeRunnerReply): string {
  let remaining = MAX_FRAME_BYTES;
  const frame = JSON.stringify(message, (key, value) => {
    // Also bound serialization work on inputs with shared object references.
    remaining -= 1 + Buffer.byteLength(key) + (typeof value === "string" ? Buffer.byteLength(value) : 0);
    if (remaining < 0) throw new Error("Native runner message exceeds the size limit");
    return value;
  });
  if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) throw new Error("Native runner message exceeds the size limit");
  return `${frame}\n`;
}

/** Read bounded UTF-8 JSON lines from either end of the private session channel. */
export async function readNativeRunnerMessages(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  receive: (message: unknown) => void,
): Promise<void> {
  const frame = Buffer.alloc(MAX_FRAME_BYTES);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length;) {
        const newline = value.indexOf(10, offset);
        const end = newline < 0 ? value.length : newline;
        const bytes = value.subarray(offset, end);
        if (length + bytes.length > frame.length) throw new Error("Native runner message exceeds the size limit");
        frame.set(bytes, length);
        length += bytes.length;
        if (newline < 0) break;
        receive(JSON.parse(decoder.decode(frame.subarray(0, length))));
        length = 0;
        offset = newline + 1;
      }
    }
    if (length !== 0) throw new Error("Native runner pipe closed mid-message");
  } finally {
    reader.releaseLock();
  }
}
