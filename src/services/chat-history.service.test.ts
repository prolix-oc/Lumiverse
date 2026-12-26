import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initDatabase, closeDatabase } from "../db/connection";
import { ChatHistoryReader, type HistoryRequest } from "../db/chat-history-search";
import { readChatHistory } from "./chat-history.service";
import type { ChatHistoryPage, ChatHistoryScope, ChatHistoryWindow } from "../shared/chat-history-search";

let dir: string;
let db: ReturnType<typeof initDatabase>;
const signal = new AbortController().signal;
const solo = { characterId: "character" };
function search(scope: ChatHistoryScope, query: string, mode: "chats" | "messages" = "messages", cursor?: string) {
  return readChatHistory({ kind: "search", userId: "owner", scope, query, mode, cursor }, signal) as Promise<ChatHistoryPage>;
}
function message(id: string, chat: string, index: number, text: string, swipes = "[]", extra = "{}") {
  db.query("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)").run(id, chat, index, text, swipes, 1, extra, "Alice", 0);
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "chat-history-"));
  db = initDatabase(join(dir, "fixture.db"));
  db.exec(`
    CREATE TABLE characters(id TEXT PRIMARY KEY, user_id TEXT, name TEXT);
    CREATE TABLE settings(user_id TEXT, key TEXT, value TEXT);
    CREATE TABLE chats(id TEXT PRIMARY KEY,user_id TEXT,character_id TEXT,name TEXT,created_at INT,updated_at INT,metadata TEXT);
    CREATE TABLE messages(id TEXT PRIMARY KEY,chat_id TEXT,index_in_chat INT,content TEXT,swipes TEXT,swipe_id INT,extra TEXT,name TEXT,is_user INT);
    CREATE INDEX chat_order ON messages(chat_id,index_in_chat);
    INSERT INTO characters VALUES ('character','owner','Captain');
    INSERT INTO chats VALUES ('solo','owner','character','Voyage',1,5,'{}'),
      ('group','owner','character','Crew',2,5,'{"group":true,"character_ids":["a","a","b"]}'),
      ('one','owner','character','Solo crew',2,5,'{"group":true,"character_ids":["a"]}'),
      ('hidden','owner','hidden-character','Buried',1,3,'{"hidden_from_recent":true}'),
      ('hidden-character','owner','hidden-character','Secret',1,3,'{}'),
      ('foreign','guest','character','Voyage elsewhere',1,7,'{}');
    INSERT INTO settings VALUES ('owner','landingHiddenCharacterIds','["hidden-character"]');
  `);
});
afterEach(async () => {
  closeDatabase();
  // The reader releases its SQLite handle asynchronously on Windows.
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 10) throw error;
      await Bun.sleep(30);
    }
  }
});

describe("isolated chat history reader", () => {
  test("searches active persisted text, skips injections, refreshes after edits and deletes", async () => {
    message("active","solo",1,"stale",JSON.stringify(["old","東京 HELLO"]));
    message("empty","solo",2,"hello",JSON.stringify(["old",""]));
    message("internal","solo",3,"hello","[]",'{"_loom_inject":"block"}');
    message("legacy","solo",4,"hello","broken","broken");
    message("other","foreign",5,"hello");
    expect((await search(solo,"hello")).hits.map(h => h.messageId)).toEqual(["legacy","active"]);
    expect((await search(solo,"東京")).hits[0]?.excerpt).toBe("東京 HELLO");
    expect((await search(solo,"stale")).hits).toHaveLength(0);
    db.run("UPDATE messages SET swipe_id=0 WHERE id='active'");
    db.run("DELETE FROM messages WHERE id='legacy'");
    expect((await search(solo,"hello")).hits).toHaveLength(0);
    expect((await search(solo,"old")).hits[0]?.messageId).toBe("active");
  });

  test("uses exact member sets, owner scoping and landing visibility", async () => {
    for (const id of ["solo","one","group","foreign","hidden","hidden-character"]) message("m-"+id,id,0,"signal");
    expect((await search({ memberIds: ["a","b"] },"signal")).hits.map(h=>h.chatId)).toEqual(["group"]);
    expect((await search({ memberIds: ["a"] },"signal")).hits.map(h=>h.chatId)).toEqual(["one"]);
    expect((await search(solo,"signal")).hits.map(h=>h.chatId)).toEqual(["solo"]);
    expect((await search({all:true},"signal")).hits.map(h=>h.chatId).sort()).toEqual(["group","one","solo"]);
    expect((await search({all:true},"captain","chats")).hits).toHaveLength(3);
    expect((await search({all:true},"voyage","chats")).hits.map(h=>h.chatId)).toEqual(["solo"]);
  });

  test("keyset pages cover tied positions, span chats and reject another query's cursor", async () => {
    for (let i=0; i<71; i++) message("m"+i,i%2?"group":"solo",Math.floor(i/4),"needle");
    const ids: string[] = [];
    let next: string | undefined;
    do {
      const page = await search({all:true},"needle","messages",next);
      expect(page.hits).toHaveLength(Math.min(25, 71 - ids.length));
      ids.push(...page.hits.map(h=>h.messageId!));
      expect(new Set(ids).size).toBe(ids.length);
      next = page.next ?? undefined;
      if (next) expect(await search({all:true},"other","messages",next).catch(error => error.message)).toBe("Invalid search cursor");
    } while (next);
    expect(ids).toHaveLength(71);
    expect(new Set(ids).size).toBe(71);
  });

  test("time slices, including a yield on the 25th match, never create a user page", async () => {
    for (let i = 0; i < 155; i++) message("id-" + i, "solo", i, i % 3 === 0 && i < 150 ? "match" : "unrelated");
    // Force one inspected row per transaction, independent of machine speed.
    const reader = new ChatHistoryReader(db, 0);
    const request: HistoryRequest = { kind: "search", userId: "owner", scope: solo, query: "match", mode: "messages" };
    const read = async (slice: HistoryRequest, signal: AbortSignal, remaining: number) =>
      reader.run(slice, () => signal.aborted, remaining);
    const first = await readChatHistory(request, signal, read) as ChatHistoryPage;
    expect(first.hits).toHaveLength(25);
    expect(first.next).toBeTruthy();
    const last = await readChatHistory({ ...request, cursor: first.next! }, signal, read) as ChatHistoryPage;
    expect(last.hits).toHaveLength(25);
    expect(last.next).toBeNull();
    expect([...first.hits, ...last.hits].map(hit => hit.messageId))
      .toEqual(Array.from({ length: 50 }, (_, i) => "id-" + (147 - i * 3)));
  });

  test("resumes a chat updated between pages without replaying earlier chats", async () => {
    db.run("UPDATE chats SET updated_at=8 WHERE id='group'");
    message("earlier", "group", 0, "needle");
    for (let i = 0; i < 49; i++) message("m" + i, "solo", i, "needle");
    const first = await search({all:true}, "needle");
    expect(first.hits[0]?.messageId).toBe("earlier");
    expect(first.hits).toHaveLength(25);
    db.run("UPDATE chats SET updated_at=9 WHERE id='solo'");
    message("new", "solo", 50, "needle");
    const second = await search({all:true}, "needle", "messages", first.next!);
    expect(second.hits.map(hit => hit.messageId)).toEqual(Array.from({length:25}, (_, i) => "m" + (24 - i)));
    expect(second.next).toBeNull();
  });

  test("opens bounded context by stable ID and omits injections and foreign rows", async () => {
    for (let i=0; i<100; i++) message("m"+i,"solo",i,"old",JSON.stringify(["old","visible"]),i===49?'{"_loom_inject":1}':"{}");
    const window = (userId: string, messageId: string) => readChatHistory({ kind: "window", chatId: "solo", userId, messageId }, signal) as Promise<ChatHistoryWindow | null>;
    const page = (await window("owner","m50"))!;
    expect(page.turns).toHaveLength(11);
    expect(page.turns[5]?.id).toBe("m50");
    expect(page.turns[5]?.text).toBe("visible");
    expect(page.older).toBe("m43");
    expect(page.newer).toBe("m56");
    expect(await window("owner","m49")).toBeNull();
    expect(await window("guest","m50")).toBeNull();
    db.run("DELETE FROM messages WHERE id='m50'");
    expect(await window("owner","m50")).toBeNull();
  });
});
