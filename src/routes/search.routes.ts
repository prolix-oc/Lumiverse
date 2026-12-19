import { Hono } from "hono";
import type {} from "../auth/middleware";
import { GlobalSearchValidationError, parseSearchKinds, searchEverything } from "../services/global-search.service";
import {
  MessageSearchValidationError,
  searchMessagesGlobal,
  type MessageSearchRole,
} from "../services/message-search.service";
import { searchMessagesSemantic } from "../services/semantic-search.service";

const app = new Hono();

function numberParam(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function roleParam(raw: string | undefined): MessageSearchRole | undefined | null {
  if (raw === undefined || raw === "") return undefined;
  return raw === "user" || raw === "character" ? raw : null;
}

// GET /api/v1/search?q=&kinds=messages,chats,characters,world_books&limit=
app.get("/", (c) => {
  const userId = c.get("userId");
  c.header("Cache-Control", "private, no-store");
  const role = roleParam(c.req.query("role"));
  if (role === null) return c.json({ error: 'role must be "user" or "character"' }, 400);
  try {
    return c.json(searchEverything(userId, {
      query: c.req.query("q") ?? "",
      kinds: parseSearchKinds(c.req.query("kinds")),
      limit: numberParam(c.req.query("limit")),
      chatId: c.req.query("chat_id") || undefined,
      characterId: c.req.query("character_id") || undefined,
      role,
    }));
  } catch (error) {
    if (error instanceof GlobalSearchValidationError || error instanceof MessageSearchValidationError) {
      return c.json({ error: error.message, code: error.code }, 400);
    }
    throw error;
  }
});

// GET /api/v1/search/semantic?q=&limit=&chat_id=&character_id=&role=
app.get("/semantic", async (c) => {
  const userId = c.get("userId");
  c.header("Cache-Control", "private, no-store");
  const role = roleParam(c.req.query("role"));
  if (role === null) return c.json({ error: 'role must be "user" or "character"' }, 400);
  try {
    return c.json(await searchMessagesSemantic(userId, {
      query: c.req.query("q") ?? "",
      limit: numberParam(c.req.query("limit")),
      chatId: c.req.query("chat_id") || undefined,
      characterId: c.req.query("character_id") || undefined,
      role,
    }));
  } catch (error) {
    if (error instanceof MessageSearchValidationError) return c.json({ error: error.message, code: error.code }, 400);
    throw error;
  }
});

// GET /api/v1/search/messages?q=&limit=&offset=&chat_id=&character_id=&role=
app.get("/messages", (c) => {
  const userId = c.get("userId");
  c.header("Cache-Control", "private, no-store");
  const role = roleParam(c.req.query("role"));
  if (role === null) return c.json({ error: 'role must be "user" or "character"' }, 400);
  try {
    return c.json(searchMessagesGlobal(userId, {
      query: c.req.query("q") ?? "",
      limit: numberParam(c.req.query("limit")),
      offset: numberParam(c.req.query("offset")),
      chatId: c.req.query("chat_id") || undefined,
      characterId: c.req.query("character_id") || undefined,
      role,
    }));
  } catch (error) {
    if (error instanceof MessageSearchValidationError) return c.json({ error: error.message, code: error.code }, 400);
    throw error;
  }
});

export const searchRoutes = app;
