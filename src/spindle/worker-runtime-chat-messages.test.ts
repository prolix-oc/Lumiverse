import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

for (const mode of ["worker", "process"] as const) {
  test(`lean chat API preserves options, sparse swipes and scoped patches over ${mode} transport`, async () => {
    const directory = await mkdtemp(join(tmpdir(), `spindle-lean-chat-${mode}-`));
    const entry = join(directory, "backend.mjs");
    await Bun.write(entry, `
      const options = { tail: 2, light: true, includeExtra: false, ownMetadataOnly: true };
      spindle.registerMacro({ name: 'read', handler: ({ env }) => {
        const { local, chat, global } = env.variables;
        return [local.get('name'), chat.has('seen'), global.get('theme'), local.has('missing')].join('|');
      } });
      spindle.registerMacro({ name: 'write', handler: () => spindle.chat.updateMessage('chat', 'message', { ownMetadata: null }) });
      const full = await spindle.chat.getMessages('chat');
      const lean = await spindle.chat.getMessages('chat', options);
      const appended = await spindle.chat.appendMessage('chat', { role: 'assistant', content: 'reply', name: 'Character', characterId: 'character', metadata: { run: 'run' } }, { triggerGeneration: true, generation: { target_character_id: 'character' } });
      await spindle.chat.updateMessage('chat', 'message', { ownMetadata: { selected: true } });
      await spindle.chat.updateMessage('chat', 'message', { ownMetadata: null });
      spindle.sendToFrontend({ full, lean, appended });
    `);
    const completed = Promise.withResolvers<any>();
    const cors = Promise.withResolvers<any>();
    let macro = Promise.withResolvers<any>();
    const requests: any[] = [];
    const full = [{ id: "message", content: "B", swipe_id: 1, swipes: ["A", "B"], extra: { hidden: true }, hidden: true }];
    const lean = [{ id: "message", content: "B", swipe_id: 1, swipes: [null, "B"], hidden: true, metadata: { lean_chat: { selected: true } } }];
    let send: (message: unknown) => void;
    const onMessage = (message: any) => {
      if (message.type === "permissions_get_granted") {
        send({ type: "response", requestId: message.requestId, result: ["chat_mutation", "cors_proxy"] });
      } else if (message.type === "cors_request") {
        send({ type: "response", requestId: message.requestId, result: { body: "AQ==", encoding: "base64" } });
      } else if (message.type === "chat_get_messages" || message.type === "chat_update_message" || message.type === "chat_append_message") {
        requests.push(message);
        send({ type: "response", requestId: message.requestId, result: message.type === "chat_append_message" ? { id: "new-message", generationId: "generation" } : message.type === "chat_update_message" ? true : message.options ? lean : full });
      } else if (message.type === "frontend_message") {
        if (message.payload.type === "__cors_proxy_response") cors.resolve(message);
        else completed.resolve(message.payload);
      }
      else if (message.type === "macro_result") macro.resolve(message);
      else if (message.type === "log" && message.level === "error") completed.reject(new Error(message.message));
    };
    let worker: Worker | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    const runtime = join(import.meta.dir, "worker-runtime.ts");
    if (mode === "worker") {
      worker = new Worker(runtime);
      worker.onmessage = event => onMessage(event.data);
      worker.onerror = error => completed.reject(error);
      send = message => worker!.postMessage(message);
    } else {
      child = Bun.spawn([process.execPath, runtime], { stdout: "ignore", stderr: "pipe", ipc: onMessage });
      send = message => child!.send(message);
    }
    const timer = setTimeout(() => {
      completed.reject(new Error("Lean chat runtime timed out"));
      macro.reject(new Error("Lean chat macro timed out"));
      cors.reject(new Error("Sandbox CORS bridge timed out"));
    }, 5000);
    try {
      send({
        type: "init",
        manifest: { identifier: "lean_chat", entry_backend: pathToFileURL(entry).href, permissions: ["chat_mutation", "cors_proxy"] },
        storagePath: directory,
        host: { descriptorVersion: 1, lumiverseVersion: "test", capabilities: { "chat-lean-messages-v1": 1 }, extensionInstallationId: "lean_chat" },
      });
      expect(await completed.promise).toEqual({ full, lean, appended: { id: "new-message", generationId: "generation" } });
      expect(requests).toHaveLength(5);
      expect(requests[0].options).toBeUndefined();
      expect(requests[1].options).toEqual({ tail: 2, light: true, includeExtra: false, ownMetadataOnly: true });
      expect(requests[2].message).toEqual({ role: "assistant", content: "reply", name: "Character", characterId: "character", metadata: { run: "run" } });
      expect(requests[2].options).toEqual({ triggerGeneration: true, generation: { target_character_id: "character" } });
      expect(requests[3].patch).toEqual({ ownMetadata: { selected: true } });
      expect(requests[4].patch).toEqual({ ownMetadata: null });
      expect(new Set(requests.map(request => request.requestId)).size).toBe(5);
      send({ type: "event", event: "__macro_invoke__", payload: { requestId: "preview", name: "write", context: { commit: false } } });
      expect((await macro.promise).error).toContain("not allowed during non-committing macro resolution");
      expect(requests).toHaveLength(5);
      macro = Promise.withResolvers<any>();
      send({ type: "event", event: "__macro_invoke__", payload: {
        requestId: "variables", name: "read", context: { env: {
          variables: { local: { name: "Aster" }, chat: { seen: "" }, global: { theme: "dark" } },
        } },
      } });
      expect(await macro.promise).toMatchObject({ requestId: "variables", result: "Aster|true|dark|false" });
      const frontendSessionId = "a".repeat(32);
      send({ type: "frontend_message", userId: "requesting-user", frontendSessionId, payload: {
        type: "__cors_proxy_request", requestId: "media", url: "https://media-fixture.invalid/image.png",
      } });
      expect(await cors.promise).toMatchObject({ userId: "requesting-user", frontendSessionId, payload: {
        type: "__cors_proxy_response", requestId: "media", result: { body: "AQ==", encoding: "base64" },
      } });
    } finally {
      clearTimeout(timer);
      worker?.terminate();
      if (child) { child.kill(); await child.exited; }
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);
}
