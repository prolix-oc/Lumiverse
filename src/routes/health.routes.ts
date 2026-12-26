import { Hono } from "hono";
import { getMediaStorage } from "../storage/media-storage";

/**
 * Storage health for the shell to display.
 *
 * Deliberately tiny and cheap: the probe behind it is cached for 15 seconds and
 * answers from memory after that, so a polling banner cannot turn into a request
 * storm against the object store.
 */
const app = new Hono();

app.get("/storage", async (c) => {
  const storage = getMediaStorage();
  const health = await storage.health();
  return c.json({
    driver: health.kind,
    durable: health.durable,
    ok: health.ok,
    checkedAt: health.checkedAt,
    lastError: health.lastError,
    lastWriteAt: health.lastWriteAt,
    counters: {
      materialised: health.materialised,
      persisted: health.persisted,
    },
  });
});

export { app as healthRoutes };
