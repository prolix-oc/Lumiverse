process.on("message", (message: any) => {
  if (message.type === "process_batch") process.send!({ type: "processing" });
  // Deliberately ignore shutdown to exercise the host's forced-kill deadline.
});
process.on("SIGTERM", () => {});
process.send!({ type: "ready" });
setInterval(() => {}, 1000);
