import { join } from "node:path";
import { spawnBundleBackend } from "../bundle-backend";

const backend = spawnBundleBackend({
  cmd: [process.execPath, join(import.meta.dir, "orphan-backend-child.ts")],
  env: { ...process.env }, desktop: true, serve: true,
  onMessage(message: any) { process.send!({ backendPid: backend.pid, descendantPid: message.payload.descendantPid }); },
  onError(error) { throw new Error(error); }, onDisconnect() {},
});
process.on("message", () => process.exit(0));
