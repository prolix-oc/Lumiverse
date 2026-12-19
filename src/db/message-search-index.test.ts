import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { searchableMessageText } from "./searchable-message";

const baseline = await Bun.file(new URL("./baseline.sql", import.meta.url)).text();
const migration = await Bun.file(new URL("./migrations/141_message_search.sql", import.meta.url)).text();
const marker = "-- 141_message_search.sql (folded into the baseline";

function openBaseline(): Database {
  const db = new Database(":memory:");
  db.run(baseline);
  db.run("INSERT INTO chats(id,user_id,character_id,name,metadata) VALUES('chat','owner','character','Chat','{}')");
  return db;
}

/** Previous release: everything the baseline holds before this migration existed. */
function openUpgrade(): Database {
  const db = new Database(":memory:");
  db.run(baseline.slice(0, baseline.indexOf(marker)));
  db.run("INSERT INTO chats(id,user_id,character_id,name,metadata) VALUES('chat','owner','character','Chat','{}')");
  return db;
}

function insert(db: Database, id: string, values: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id, chat_id: "chat", index_in_chat: 0, name: "Character", content: "", ...values };
  const columns = Object.keys(row);
  db.query(`INSERT INTO messages(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`).run(...columns.map(key => row[key] as any));
}

function matches(db: Database, query: string): string[] {
  return db.query(`SELECT m.message_id FROM messages_fts f JOIN message_search_text m ON m.rowid = f.rowid
    WHERE messages_fts MATCH ? ORDER BY m.message_id`).all(query).map((row: any) => row.message_id);
}

function projection(db: Database): Array<{ message_id: string; text: string }> {
  return db.query("SELECT message_id, text FROM message_search_text ORDER BY message_id").all() as any;
}

describe("message search index", () => {
  test("the projection view carries the shared searchable-text expression", () => {
    const db = openBaseline();
    const view = db.query("SELECT sql FROM sqlite_master WHERE name = 'message_search_source'").get() as { sql: string };
    expect(view.sql).toContain(searchableMessageText);
    db.close();
  });

  test("indexes active swipe text only", () => {
    const db = openBaseline();
    insert(db, "plain", { content: "the lantern flickers" });
    insert(db, "swiped", { content: "stale draft", swipes: JSON.stringify(["stale draft", "a brass key turns"]), swipe_id: 1 });
    insert(db, "empty", { content: "" });
    expect(projection(db)).toEqual([
      { message_id: "plain", text: "the lantern flickers" },
      { message_id: "swiped", text: "a brass key turns" },
    ]);
    expect(matches(db, '"brass key"')).toEqual(["swiped"]);
    expect(matches(db, '"stale draft"')).toEqual([]);
    db.close();
  });

  test("skips Loom-injected messages and falls back to content without swipe text", () => {
    const db = openBaseline();
    insert(db, "injected", { content: "hidden loom note", extra: JSON.stringify({ _loom_inject: { kind: "note" } }) });
    insert(db, "blank-swipe", { content: "superseded", swipes: JSON.stringify([""]), swipe_id: 0 });
    insert(db, "out-of-range", { content: "fallback text", swipes: JSON.stringify(["only"]), swipe_id: 3 });
    expect(projection(db)).toEqual([{ message_id: "out-of-range", text: "fallback text" }]);
    expect(matches(db, '"loom note"')).toEqual([]);
    expect(matches(db, '"fallback"')).toEqual(["out-of-range"]);
    expect(matches(db, '"superseded"')).toEqual([]);
    db.close();
  });

  test("edits, swipe changes, and deletes stay in sync", () => {
    const db = openBaseline();
    insert(db, "message", { content: "first version" });
    db.query("UPDATE messages SET content = 'second version' WHERE id = 'message'").run();
    expect(matches(db, '"first version"')).toEqual([]);
    expect(matches(db, '"second version"')).toEqual(["message"]);

    db.query("UPDATE messages SET swipes = ?, swipe_id = 0 WHERE id = 'message'").run(JSON.stringify(["third version"]));
    expect(matches(db, '"second version"')).toEqual([]);
    expect(matches(db, '"third version"')).toEqual(["message"]);
    expect(projection(db)).toEqual([{ message_id: "message", text: "third version" }]);

    db.query("UPDATE messages SET extra = ? WHERE id = 'message'").run(JSON.stringify({ _loom_inject: true }));
    expect(matches(db, '"third version"')).toEqual([]);
    expect(projection(db)).toEqual([]);

    db.query("UPDATE messages SET extra = '{}' WHERE id = 'message'").run();
    expect(matches(db, '"third version"')).toEqual(["message"]);

    db.query("DELETE FROM messages WHERE id = 'message'").run();
    expect(projection(db)).toEqual([]);
    expect(matches(db, '"third version"')).toEqual([]);
    db.close();
  });

  test("re-inserting a message id reuses the index entry", () => {
    const db = openBaseline();
    insert(db, "message", { content: "original" });
    db.query("INSERT OR REPLACE INTO messages(id,chat_id,index_in_chat,content) VALUES('message','chat',0,'replacement')").run();
    expect(projection(db)).toEqual([{ message_id: "message", text: "replacement" }]);
    expect(matches(db, '"original"')).toEqual([]);
    expect(matches(db, '"replacement"')).toEqual(["message"]);
    db.close();
  });

  test("deleting a chat drops its indexed messages", () => {
    const db = openBaseline();
    db.run("PRAGMA foreign_keys = ON");
    insert(db, "message", { content: "orphaned soon" });
    db.query("DELETE FROM chats WHERE id = 'chat'").run();
    expect(projection(db)).toEqual([]);
    expect(matches(db, '"orphaned"')).toEqual([]);
    db.close();
  });

  test("upgrading an existing database backfills every message", () => {
    const db = openUpgrade();
    insert(db, "old-user", { content: "remember the lighthouse", is_user: 1 });
    insert(db, "old-swipe", { content: "draft", swipes: JSON.stringify(["draft", "keep the compass"]), swipe_id: 1 });
    insert(db, "old-injected", { content: "loom only", extra: JSON.stringify({ _loom_inject: {} }) });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'message_search_text'").get()).toBeNull();

    db.run(migration);

    expect(projection(db)).toEqual([
      { message_id: "old-swipe", text: "keep the compass" },
      { message_id: "old-user", text: "remember the lighthouse" },
    ]);
    expect(matches(db, '"lighthouse"')).toEqual(["old-user"]);
    expect(matches(db, '"compass"')).toEqual(["old-swipe"]);

    insert(db, "new-message", { content: "after the upgrade" });
    expect(matches(db, '"after the upgrade"')).toEqual(["new-message"]);
    db.close();
  });
});
