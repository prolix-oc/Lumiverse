import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import type { VectorFilter } from "../services/vector-store";
import type {} from "../auth/middleware";

const searches: Array<{ filter: VectorFilter; limit: number; vector: number[] }> = [];
let hits: Array<{ source_id: string; similarity: number }> = [];
let chatVectorizationEnabled = true;
let embeddingFails = false;

// Spread the real modules so every other consumer of these barrels keeps its
// exports; only the two entry points this route depends on are replaced.
const actualStore = await import("../services/vector-store");
mock.module("../services/vector-store", () => ({
  ...actualStore,
  getActiveVectorStore: async () => ({
    vectorSearch: async (options: { filter: VectorFilter; limit: number; vector: number[] }) => {
      searches.push({ filter: options.filter, limit: options.limit, vector: options.vector });
      return hits.map(hit => ({ id: `row-${hit.source_id}`, source_id: hit.source_id, content: "", metadata_json: "{}", similarity: hit.similarity, lexicalScore: null, vector: null }));
    },
  }),
}));

const actualEmbeddings = await import("../services/embeddings.service");
mock.module("../services/embeddings.service", () => ({
  ...actualEmbeddings,
  isChatMemoryVectorizationEnabled: () => chatVectorizationEnabled,
  embedQuery: async () => {
    if (embeddingFails) throw new Error("embedding provider down");
    return [0.25, 0.5];
  },
}));

const { searchRoutes } = await import("./search.routes");

const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", "owner"); await next(); });
app.route("/search", searchRoutes);

async function semantic(params: Record<string, string | number> = {}) {
  const url = new URLSearchParams(Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])));
  const response = await app.request(`/search/semantic?${url}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return await response.json() as {
    available: boolean; reason?: string; query: string;
    hits: Array<{ id: string; chat_id: string; chat_name: string; index_in_chat: number; is_user: number; excerpt: string; chunk_id: string; score: number }>;
  };
}

function seed() {
  const db = getDb();
  db.run("PRAGMA foreign_keys = OFF");
  db.run("INSERT INTO characters(id,user_id,name) VALUES('kira','owner','Kira'),('other','other','Other')");
  db.run("INSERT INTO chats(id,user_id,character_id,name) VALUES('chat-a','owner','kira','Kira'),('chat-b','owner','kira','Kira night'),('chat-other','other','other','Foreign')");
  db.run(`INSERT INTO messages(id,chat_id,index_in_chat,is_user,name,content,send_date)
    VALUES('m1','chat-a',0,0,'Kira','The lantern gutters at the door',100),
          ('m2','chat-a',1,1,'You','Do we go inside?',200),
          ('m3','chat-b',0,1,'You','The storm finally breaks',300),
          ('m4','chat-other',0,0,'Other','Their secret lantern',400)`);
  db.run(`INSERT INTO chat_chunks(id,chat_id,start_message_id,end_message_id,message_ids,content,token_count,message_count,created_at,updated_at)
    VALUES('chunk-a1','chat-a','m1','m1','["m1"]','Kira stands at the door as the lantern gutters.',10,1,0,0),
          ('chunk-a2','chat-a','m2','m2','["m2"]','You ask whether to go inside.',10,1,0,0),
          ('chunk-b1','chat-b','m3','m3','["m3"]','The storm finally breaks over the harbor.',10,1,0,0),
          ('chunk-other','chat-other','m4','m4','["m4"]','Their secret lantern glows.',10,1,0,0),
          ('chunk-gone','chat-a','missing','missing','["missing"]','A chunk whose message was deleted.',10,1,0,0)`);
}

beforeEach(async () => {
  searches.length = 0;
  hits = [];
  chatVectorizationEnabled = true;
  embeddingFails = false;
  closeDatabase();
  initDatabase(":memory:");
  getDb().run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  seed();
});
afterEach(closeDatabase);

describe("GET /search/semantic", () => {
  test("maps chunks to their first message in similarity order", async () => {
    hits = [
      { source_id: "chunk-b1", similarity: 0.91 },
      { source_id: "chunk-a1", similarity: 0.72 },
    ];
    const result = await semantic({ q: "it starts raining" });
    expect(result.available).toBe(true);
    expect(result.hits.map(hit => hit.id)).toEqual(["m3", "m1"]);
    expect(result.hits[0]).toMatchObject({ chat_id: "chat-b", chat_name: "Kira night", index_in_chat: 0, score: 0.91, chunk_id: "chunk-b1" });
    expect(result.hits[0].excerpt).toBe("The storm finally breaks over the harbor.");
    expect(searches[0].vector).toEqual([0.25, 0.5]);
  });

  test("scopes vectors to the user and the requested chat", async () => {
    hits = [{ source_id: "chunk-a1", similarity: 0.8 }, { source_id: "chunk-other", similarity: 0.95 }];
    const result = await semantic({ q: "lantern", chat_id: "chat-a" });
    expect(result.hits.map(hit => hit.id)).toEqual(["m1"]);
    expect(searches[0].filter).toEqual({
      op: "and",
      clauses: [
        { op: "eq", field: "user_id", value: "owner" },
        { op: "eq", field: "source_type", value: "chat_chunk" },
        { op: "eq", field: "owner_id", value: "chat-a" },
      ],
    });
  });

  test("resolves a character filter into that character's chats", async () => {
    hits = [{ source_id: "chunk-b1", similarity: 0.9 }];
    await semantic({ q: "storm", character_id: "kira" });
    expect(searches[0].filter).toEqual({
      op: "and",
      clauses: [
        { op: "eq", field: "user_id", value: "owner" },
        { op: "eq", field: "source_type", value: "chat_chunk" },
        { op: "in", field: "owner_id", values: ["chat-a", "chat-b"] },
      ],
    });
  });

  test("drops chunks from another user or with a deleted first message", async () => {
    hits = [
      { source_id: "chunk-other", similarity: 0.99 },
      { source_id: "chunk-gone", similarity: 0.97 },
      { source_id: "chunk-a2", similarity: 0.6 },
    ];
    const result = await semantic({ q: "lantern" });
    expect(result.hits.map(hit => hit.id)).toEqual(["m2"]);
  });

  test("applies the message-role filter", async () => {
    hits = [
      { source_id: "chunk-a1", similarity: 0.9 },
      { source_id: "chunk-a2", similarity: 0.8 },
    ];
    expect((await semantic({ q: "door", role: "user" })).hits.map(hit => hit.id)).toEqual(["m2"]);
    expect((await semantic({ q: "door", role: "character" })).hits.map(hit => hit.id)).toEqual(["m1"]);
  });

  test("reports why meaning search is unavailable", async () => {
    chatVectorizationEnabled = false;
    const disabled = await semantic({ q: "lantern" });
    expect(disabled).toMatchObject({ available: false, reason: "disabled", hits: [] });

    chatVectorizationEnabled = true;
    embeddingFails = true;
    const failed = await semantic({ q: "lantern" });
    expect(failed).toMatchObject({ available: true, reason: "failed", hits: [] });
  });

  test("returns nothing for a blank query without calling the provider", async () => {
    const result = await semantic({ q: "  " });
    expect(result).toMatchObject({ available: true, hits: [] });
    expect(searches.length).toBe(0);
  });

  test("rejects an unknown role", async () => {
    const response = await app.request("/search/semantic?q=hi&role=system");
    expect(response.status).toBe(400);
  });
});
