import { onRunnerMessage, sendRunnerMessage } from "../../services/runner-channel";

// Explicitly disable the native safeguard in this grandchild to exercise the
// launcher's process-group cleanup rather than accidentally relying on Bun.
const child = Bun.spawn([process.execPath, "--no-env-file", "-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {
  env: { ...process.env, BUN_FEATURE_FLAG_NO_ORPHANS: "0" }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
});
onRunnerMessage(message => {
  if (message.type === "exit") process.exit(0);
});
sendRunnerMessage({ type: "ready", payload: { descendantPid: child.pid } });
setInterval(() => {}, 1000);
