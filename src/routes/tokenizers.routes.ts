import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireOwner } from "../auth/middleware";
import * as adminSvc from "../services/tokenizer-admin.service";
import * as tokenizerSvc from "../services/tokenizer.service";
import * as resolveSvc from "../services/tokenizer-resolve.service";
import * as hfSvc from "../services/huggingface.service";
import { resolveConnection } from "../services/connections.service";

const app = new Hono();
const publicTokenizerBodyLimit = bodyLimit({
  maxSize: 256 * 1024,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

app.post("/warm", publicTokenizerBodyLimit, async (c) => {
  const body = await c.req.json();
  if (!body || typeof body !== "object" || Array.isArray(body)
    || (body.connection_id !== undefined && (typeof body.connection_id !== "string" || !body.connection_id || body.connection_id.length > 200))
    || (body.chat_id !== undefined && (typeof body.chat_id !== "string" || body.chat_id.length > 200))) {
    return c.json({ error: "Invalid connection_id or chat_id" }, 400);
  }
  const connection = resolveConnection(c.get("userId"), body.connection_id);
  if (!connection) return c.json({ error: "Connection not found" }, 404);
  // Keep selection responsive; the generation path joins any outstanding load.
  void import("../services/tokenizer-warmup.service")
    .then(({ warmAssemblyTokenizer }) => warmAssemblyTokenizer(connection.model, body.chat_id ?? null))
    .catch(() => {});
  return c.json({ queued: true }, 202);
});

// ---- Tokenizer Configs ----

app.get("/", requireOwner, (c) => {
  return c.json(adminSvc.listConfigs());
});

app.post("/", requireOwner, async (c) => {
  const body = await c.req.json();
  if (!body.name || !body.type) return c.json({ error: "name and type are required" }, 400);
  try {
    const config = adminSvc.createConfig(body);
    return c.json(config, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// HuggingFace access token (owner-only, write-only).
app.get("/hf-token", requireOwner, async (c) => {
  return c.json({ configured: await hfSvc.hasHfToken() });
});

app.put("/hf-token", requireOwner, async (c) => {
  const body = await c.req.json().catch(() => null);
  const token = body?.token;
  if (typeof token !== "string" && token !== null) {
    return c.json({ error: "token must be a string or null" }, 400);
  }
  try {
    return c.json(await hfSvc.setHfToken(token));
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

app.put("/:id", requireOwner, async (c) => {
  const id = c.req.param("id")!;
  const body = await c.req.json();
  const result = adminSvc.updateConfig(id, body);
  if (!result) return c.json({ error: "Not found" }, 404);
  return c.json(result);
});

app.delete("/:id", requireOwner, async (c) => {
  const id = c.req.param("id")!;
  try {
    const deleted = adminSvc.deleteConfig(id);
    if (!deleted) return c.json({ error: "Not found" }, 404);
    return c.json({ deleted: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 403);
  }
});

app.post("/test", requireOwner, async (c) => {
  const body = await c.req.json();
  if (!body.tokenizer_id || !body.text) return c.json({ error: "tokenizer_id and text are required" }, 400);
  try {
    const count = await tokenizerSvc.countWithTokenizer(body.tokenizer_id, body.text);
    const config = tokenizerSvc.getConfig(body.tokenizer_id);
    return c.json({
      tokenizer_id: body.tokenizer_id,
      tokenizer_name: config?.name || "Unknown",
      token_count: count,
      char_count: body.text.length,
      chars_per_token: count > 0 ? +(body.text.length / count).toFixed(2) : 0,
    });
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

app.post("/count", publicTokenizerBodyLimit, async (c) => {
  const body = await c.req.json();
  if (!body.model_id || !body.text) return c.json({ error: "model_id and text are required" }, 400);
  const count = await tokenizerSvc.countForModel(body.model_id, body.text);
  return c.json({
    token_count: count,
    char_count: body.text.length,
  });
});

app.post("/count-batch", publicTokenizerBodyLimit, async (c) => {
  const body = await c.req.json();
  if (!body.model_id || !Array.isArray(body.texts)) {
    return c.json({ error: "model_id and texts are required" }, 400);
  }
  if (body.texts.length > tokenizerSvc.MAX_COUNT_BATCH_TEXTS) {
    return c.json({ error: `Batch exceeds the ${tokenizerSvc.MAX_COUNT_BATCH_TEXTS}-item cap` }, 413);
  }
  if (body.texts.some((text: unknown) => typeof text !== "string")) {
    return c.json({ error: "texts must contain only strings" }, 400);
  }

  const results: Array<{ token_count: number | null; char_count: number }> = [];
  const deadline = performance.now() + tokenizerSvc.TOKENIZER_FOREGROUND_WAIT_MS;
  for (let index = 0; index < body.texts.length; index += 1) {
    const text = body.texts[index] as string;
    results.push({
      token_count: await tokenizerSvc.countForModel(body.model_id, text, Math.max(0, deadline - performance.now())),
      char_count: text.length,
    });
    if ((index + 1) % tokenizerSvc.COUNT_BATCH_YIELD_EVERY === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return c.json({ results });
});

// Resolve a pasted HuggingFace model URL / slug into a verified, installable
// tokenizer suggestion (or a reason it can't be used). Always 200 on a valid
// request so the UI can render the unavailable/unsupported reason cleanly.
app.post("/resolve", requireOwner, async (c) => {
  const body = await c.req.json();
  if (!body.url || typeof body.url !== "string") return c.json({ error: "url is required" }, 400);
  const result = await resolveSvc.resolveTokenizer(body.url);
  return c.json(result);
});

// Install a resolved tokenizer (config + optional model-match rule) atomically.
app.post("/install", requireOwner, async (c) => {
  const body = await c.req.json();
  if (!body.name || !body.type) return c.json({ error: "name and type are required" }, 400);
  try {
    const result = adminSvc.installResolved(body);
    return c.json(result, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

// ---- Model Patterns ----

app.get("/patterns", requireOwner, (c) => {
  return c.json(adminSvc.listPatterns());
});

app.post("/patterns", requireOwner, async (c) => {
  const body = await c.req.json();
  if (!body.tokenizer_id || !body.pattern) return c.json({ error: "tokenizer_id and pattern are required" }, 400);
  try {
    const pattern = adminSvc.createPattern(body);
    return c.json(pattern, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

app.put("/patterns/:id", requireOwner, async (c) => {
  const id = c.req.param("id")!;
  const body = await c.req.json();
  try {
    const result = adminSvc.updatePattern(id, body);
    if (!result) return c.json({ error: "Not found" }, 404);
    return c.json(result);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }
});

app.delete("/patterns/:id", requireOwner, async (c) => {
  const id = c.req.param("id")!;
  try {
    const deleted = adminSvc.deletePattern(id);
    if (!deleted) return c.json({ error: "Not found" }, 404);
    return c.json({ deleted: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 403);
  }
});

app.post("/patterns/test", publicTokenizerBodyLimit, async (c) => {
  const body = await c.req.json();
  if (!body.model_id) return c.json({ error: "model_id is required" }, 400);
  const tokenizerId = tokenizerSvc.getTokenizerIdForModel(body.model_id);
  if (!tokenizerId) return c.json({ matched: false, tokenizer_id: null, tokenizer_name: null });
  const config = tokenizerSvc.getConfig(tokenizerId);
  return c.json({
    matched: true,
    tokenizer_id: tokenizerId,
    tokenizer_name: config?.name || null,
  });
});

export { app as tokenizersRoutes };
