import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../db/connection";
import { searchRoutes } from "./search.routes";
import type {} from "../auth/middleware";

const app = new Hono();
app.use("*", async (c, next) => { c.set("userId", "owner"); await next(); });
app.route("/search", searchRoutes);

async function search(query: string, params: Record<string, string | number> = {}) {
  const url = new URLSearchParams({ q: query, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const response = await app.request(`/search/messages?${url}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return await response.json() as {
    query: string; mode: string; total: number; has_more: boolean;
    hits: Array<{ id: string; chat_id: string; chat_name: string; character_name: string | null; index_in_chat: number; is_user: number; excerpt: string }>;
  };
}

function insertMessage(id: string, chatId: string, index: number, values: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id, chat_id: chatId, index_in_chat: index, name: "Character", content: "", ...values };
  const columns = Object.keys(row);
  getDb().query(`INSERT INTO messages(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`)
    .run(...columns.map(key => row[key] as any));
}

beforeEach(async () => {
  closeDatabase(); initDatabase(":memory:");
  const db = getDb();
  db.run("PRAGMA foreign_keys = OFF");
  db.run(await Bun.file(new URL("../db/baseline.sql", import.meta.url)).text());
  db.query("INSERT INTO characters(id,user_id,name) VALUES('kira','owner','Kira'),('moss','owner','Moss'),('foreign','other','Private')").run();
  db.query("INSERT INTO chats(id,user_id,character_id,name,metadata) VALUES('chat-a','owner','kira','Kira','{}'),('chat-b','owner','moss','Moss','{}'),('chat-other','other','foreign','Foreign','{}')").run();
  db.query("UPDATE characters SET creator = 'aurelia', tags = ? WHERE id = 'kira'").run(JSON.stringify(["harbor", "keeper"]));
  db.query("INSERT INTO world_books(id,name,user_id) VALUES('book-1','Harbor Lore','owner'),('book-other','Foreign Lore','other')").run();
  db.query("INSERT INTO world_book_entries(id,world_book_id,uid,comment,key,keysecondary,content) VALUES('entry-1','book-1','u1','The brass key','[\"brass key\"]','[]','A brass key opens the lighthouse door.'),('entry-2','book-1','u2','Tide tables','[\"tide\"]','[]','The tide turns at dusk.'),('entry-other','book-other','u3','Foreign brass','[\"brass\"]','[]','brass from elsewhere')").run();
  insertMessage("a1", "chat-a", 0, { content: "The lighthouse keeper waves", is_user: 1, name: "You", send_date: 100 });
  insertMessage("a2", "chat-a", 1, { content: "placeholder", swipes: JSON.stringify(["old draft", "a brass key turns"]), swipe_id: 1, send_date: 200 });
  insertMessage("b1", "chat-b", 0, { content: "lighthouse on the cliff", send_date: 300 });
  insertMessage("other1", "chat-other", 0, { content: "lighthouse secret", send_date: 400 });
  insertMessage("loom", "chat-a", 2, { content: "loom injected lighthouse", extra: JSON.stringify({ _loom_inject: { type: "note" } }), send_date: 500 });
  insertMessage("cjk", "chat-a", 3, { content: "我们一起去灯塔吧", send_date: 600 });
  insertMessage("long", "chat-b", 1, { content: `${"filler ".repeat(120)}the needle sits here`, send_date: 700 });
});
afterEach(closeDatabase);

describe("GET /search/messages", () => {
  test("finds matches across the user's chats only", async () => {
    const result = await search("lighthouse");
    expect(result.mode).toBe("word");
    expect(result.total).toBe(2);
    expect(result.hits.map(hit => hit.id)).toEqual(["b1", "a1"]);
    expect(result.hits[1]).toMatchObject({ chat_id: "chat-a", chat_name: "Kira", character_name: "Kira", index_in_chat: 0, is_user: 1 });
  });

  test("skips Loom-injected messages and inactive swipes", async () => {
    expect((await search("loom injected")).total).toBe(0);
    expect((await search("old draft")).total).toBe(0);
    const hit = await search("brass key");
    expect(hit.hits.map(row => row.id)).toEqual(["a2"]);
    expect(hit.hits[0].excerpt).toContain("a brass key turns");
  });

  test("filters by chat, character, and role", async () => {
    expect((await search("lighthouse", { chat_id: "chat-b" })).hits.map(hit => hit.id)).toEqual(["b1"]);
    expect((await search("lighthouse", { character_id: "kira" })).hits.map(hit => hit.id)).toEqual(["a1"]);
    expect((await search("lighthouse", { role: "user" })).hits.map(hit => hit.id)).toEqual(["a1"]);
    expect((await search("lighthouse", { role: "character" })).hits.map(hit => hit.id)).toEqual(["b1"]);
  });

  test("falls back to substring matching for short and CJK queries", async () => {
    const short = await search("灯塔");
    expect(short.mode).toBe("substring");
    expect(short.hits.map(hit => hit.id)).toEqual(["cjk"]);
    const word = await search("一起");
    expect(word.hits.map(hit => hit.id)).toEqual(["cjk"]);
  });

  test("pages with limit and offset", async () => {
    const first = await search("lighthouse", { limit: 1 });
    expect(first.hits.map(hit => hit.id)).toEqual(["b1"]);
    expect(first.has_more).toBe(true);
    const second = await search("lighthouse", { limit: 1, offset: 1 });
    expect(second.hits.map(hit => hit.id)).toEqual(["a1"]);
    expect(second.has_more).toBe(false);
  });

  test("keeps the match inside the excerpt for long messages", async () => {
    const result = await search("needle");
    expect(result.hits[0].id).toBe("long");
    expect(result.hits[0].excerpt).toContain("needle");
    expect(result.hits[0].excerpt.length).toBeLessThanOrEqual(200);
  });

  test("treats quotes, operators, and wildcards literally", async () => {
    expect((await search('" OR *')).total).toBe(0);
    insertMessage("quoted", "chat-a", 4, { content: 'she said "hi" 100% of the time' });
    expect((await search('"hi"')).hits.map(hit => hit.id)).toEqual(["quoted"]);
    expect((await search("0% of")).hits.map(hit => hit.id)).toEqual(["quoted"]);
  });

  test("returns an empty result for a blank query", async () => {
    const result = await search("   ");
    expect(result).toMatchObject({ total: 0, hits: [], has_more: false });
  });

  test("rejects an unknown role", async () => {
    const response = await app.request("/search/messages?q=hi&role=system");
    expect(response.status).toBe(400);
  });
});

async function searchAll(params: Record<string, string | number> = {}) {
  const url = new URLSearchParams(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])));
  const response = await app.request(`/search?${url}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return await response.json() as {
    query: string; limit: number;
    messages?: { total: number; hits: Array<{ id: string }> };
    chats?: { total: number; hits: Array<{ id: string; character_name: string | null }> };
    characters?: { total: number; hits: Array<{ id: string; name: string; tags: string[] }> };
    world_books?: { total: number; hits: Array<{ book_id: string; book_name: string; entry_id: string | null; label: string; excerpt: string }> };
  };
}

describe("GET /search", () => {
  test("returns every kind by default and only the requested kinds when asked", async () => {
    const all = await searchAll({ q: "brass" });
    expect(all.limit).toBe(5);
    expect(all.messages?.hits.map(hit => hit.id)).toEqual(["a2"]);
    expect(all.world_books?.hits.map(hit => hit.entry_id)).toEqual(["entry-1"]);
    expect(all.chats?.total).toBe(0);
    expect(all.characters?.total).toBe(0);

    const messagesOnly = await searchAll({ q: "brass", kinds: "messages" });
    expect(messagesOnly.messages?.total).toBe(1);
    expect(messagesOnly.chats).toBeUndefined();
    expect(messagesOnly.characters).toBeUndefined();
    expect(messagesOnly.world_books).toBeUndefined();
  });

  test("matches chats by their own name and their character name", async () => {
    const byName = await searchAll({ q: "moss", kinds: "chats" });
    expect(byName.chats?.hits.map(hit => hit.id)).toEqual(["chat-b"]);
    expect(byName.chats?.hits[0].character_name).toBe("Moss");
    const byCharacter = await searchAll({ q: "kira", kinds: "chats" });
    expect(byCharacter.chats?.hits.map(hit => hit.id)).toEqual(["chat-a"]);
    const byGroupName = await searchAll({ q: "Moss", kinds: "chats" });
    expect(byGroupName.chats?.total).toBe(1);
  });

  test("matches characters by name, creator, and tags", async () => {
    const byName = await searchAll({ q: "kira", kinds: "characters" });
    expect(byName.characters?.hits[0]).toMatchObject({ id: "kira", name: "Kira", tags: ["harbor", "keeper"] });
    const byCreator = await searchAll({ q: "aurelia", kinds: "characters" });
    expect(byCreator.characters?.hits.map(hit => hit.id)).toEqual(["kira"]);
    const byTag = await searchAll({ q: "harbor", kinds: "characters" });
    expect(byTag.characters?.hits.map(hit => hit.id)).toEqual(["kira"]);
  });

  test("matches lorebook entries and the books themselves", async () => {
    const entry = await searchAll({ q: "lighthouse", kinds: "world_books" });
    expect(entry.world_books?.hits[0]).toMatchObject({ book_id: "book-1", book_name: "Harbor Lore", entry_id: "entry-1", label: "The brass key" });
    expect(entry.world_books?.hits[0].excerpt).toContain("lighthouse");
    const book = await searchAll({ q: "Harbor Lore", kinds: "world_books" });
    expect(book.world_books?.hits[0]).toMatchObject({ book_id: "book-1", entry_id: null, label: "Harbor Lore" });
  });

  test("never leaks another user's chats, characters, or books", async () => {
    expect((await searchAll({ q: "foreign", kinds: "chats" })).chats?.total).toBe(0);
    expect((await searchAll({ q: "Private", kinds: "characters" })).characters?.total).toBe(0);
    const books = await searchAll({ q: "elsewhere", kinds: "world_books" });
    expect(books.world_books?.total).toBe(0);
  });

  test("caps hits per kind but reports the full total", async () => {
    const result = await searchAll({ q: "keeper", kinds: "messages", limit: 1 });
    expect(result.messages?.total).toBe(1);
    const chats = await searchAll({ q: "a", kinds: "chats", limit: 1 });
    expect(chats.chats?.total).toBe(1);
  });

  test("rejects an unknown kind", async () => {
    const response = await app.request("/search?q=hi&kinds=messages,telepathy");
    expect(response.status).toBe(400);
  });

  test("returns empty groups for a blank query", async () => {
    const result = await searchAll({ q: "  " });
    expect(result.messages).toMatchObject({ total: 0, hits: [] });
    expect(result.chats).toMatchObject({ total: 0, hits: [] });
    expect(result.characters).toMatchObject({ total: 0, hits: [] });
    expect(result.world_books).toMatchObject({ total: 0, hits: [] });
  });
});
