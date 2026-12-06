import { pathToFileURL } from "node:url";
import type { NativeRunnerContext, NativeRunnerHandler } from "./native-runner-contract";
import { encodeNativeRunnerMessage, readNativeRunnerMessages, type NativeRunnerReply, type NativeRunnerRequest } from "./native-runner-protocol";

// This runtime executes only after explicit authorization for host-level execution.
// Keep library diagnostics separate from the session protocol.
const protocolWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
console.log = console.error.bind(console);
console.info = console.error.bind(console);
console.debug = console.error.bind(console);
const exit = process.exit.bind(process);
const controller = new AbortController();
let startup: Promise<NativeRunnerHandler> | undefined;
let runner: NativeRunnerHandler | undefined;
let requestInFlight = false;
let stopping = false;

function send(reply: NativeRunnerReply): void {
  if (!stopping) protocolWrite(encodeNativeRunnerMessage(reply));
}

async function start(request: Extract<NativeRunnerRequest, { type: "start" }>): Promise<NativeRunnerHandler> {
  process.chdir(request.workdir);
  const mod = await import(pathToFileURL(request.entryPath).href);
  const handler = mod.default;
  if (typeof handler !== "function") throw new Error("The native runner entry must export a default start function");

  controller.signal.throwIfAborted();
  const context: NativeRunnerContext = Object.freeze({
    sessionId: request.sessionId,
    userId: request.userId,
    signal: controller.signal,
  });
  const started = await handler(context) as NativeRunnerHandler;
  if (!started || typeof started.call !== "function" || (started.stop !== undefined && typeof started.stop !== "function")) {
    throw new Error("The native runner must return call(payload) and may return stop()");
  }
  return started;
}

async function handle(request: NativeRunnerRequest): Promise<void> {
  try {
    if (request.type === "start" && !startup) {
      startup = start(request);
      runner = await startup;
      send({ id: request.id, type: "ready" });
    } else if (request.type === "call" && runner) {
      const value = await runner.call(request.payload);
      if (value === undefined) throw new Error("Native runner call() must return a JSON value");
      send({ id: request.id, type: "result", value });
    } else {
      throw new Error("Unexpected native runner request");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    send({ id: request.id, type: "error", message: message.slice(0, 500) });
  }
}

async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  controller.abort();
  try {
    // If startup completes while shutdown is pending, close its result too.
    const started = await startup;
    await started?.stop?.();
  } catch {
    code = 1;
  }
  exit(code);
}

void readNativeRunnerMessages(Bun.stdin.stream().getReader(), message => {
  if (stopping) return;
  const request = message as NativeRunnerRequest;
  if (!request || !Number.isSafeInteger(request.id) || requestInFlight) throw new Error("Invalid native runner request");
  requestInFlight = true;
  void handle(request).catch(() => stop(1)).finally(() => { requestInFlight = false; });
}).then(() => stop(0), () => stop(1));

process.on("SIGTERM", () => { void stop(0); });
process.on("SIGINT", () => { void stop(0); });
