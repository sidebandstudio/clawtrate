import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_CHAT_EVENTS } from "../src/limits.ts";
import { RETRY_FOR_MS, openDatabase, type DatabaseKind } from "../src/database.ts";
import { seeRoot } from "../src/files.ts";
import { readOpenClawHome, summarize } from "../src/index.ts";
import {
  agentDatabase,
  all,
  makeAgentDatabase,
  makeStateDatabase,
  message,
  type Row,
  write,
  writeArchive,
  writeChat,
  writeEvents,
} from "./make-home.ts";

const AGENT = "agents/main/agent/openclaw-agent.sqlite";
const STATE = "state/openclaw.sqlite";

/** Opens `rel` inside `dir` as the reader does, with `dir` seen where it leads now. */
function openIn(dir: string, rel: string, kind: DatabaseKind) {
  const seen = seeRoot(dir);
  if (seen === undefined) throw new Error(`${dir} is not a folder`);
  return openDatabase(dir, seen, rel, kind);
}

function home(): string {
  const dir = tempDir("oc-live-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  makeStateDatabase(join(dir, STATE));
  makeAgentDatabase(join(dir, AGENT));
  return dir;
}

/** The database file and its `-wal`, the two a reader must never change. */
const bytes = (dir: string) =>
  [AGENT, `${AGENT}-wal`, STATE, `${STATE}-wal`].map((rel) =>
    createHash("sha256")
      .update(readFileSync(join(dir, rel)))
      .digest("hex"),
  );

/** The bot database and its `-wal`, which must still be there. */
const agentBytes = (dir: string) =>
  [AGENT, `${AGENT}-wal`].map((rel) =>
    createHash("sha256")
      .update(readFileSync(join(dir, rel)))
      .digest("hex"),
  );

describe("a home OpenClaw has open", () => {
  it("gives the chats and schedules committed so far, and leaves the database and its -wal as they were", async () => {
    const dir = home();
    // OpenClaw running: each database open in WAL mode, with writes not yet checkpointed.
    const agent = new DatabaseSync(join(dir, AGENT), { enableForeignKeyConstraints: false });
    const state = new DatabaseSync(join(dir, STATE));
    try {
      writeEvents(agent, "s-a", [
        { seq: 6, event: { ...message("m6", "user", "One more thing"), parentId: "m5" } },
      ]);
      state
        .prepare(
          `INSERT INTO cron_jobs (store_key, job_id, name, enabled, payload_kind, job_json, updated_at)
           VALUES ('default', 'j-new', 'New', 1, 'agentTurn', ?, 2)`,
        )
        .run(
          JSON.stringify({
            schedule: { kind: "at", at: "2027-01-01T00:00:00Z" },
            payload: { kind: "agentTurn", message: "New year" },
          }),
        );
      // The -shm is OpenClaw's own shared-memory scratch file; a reader marks it, so it is left out here.
      const before = bytes(dir);
      const result = readOpenClawHome(dir);
      const texts = (await all(result.bots[0]?.chats[0]?.messages() ?? [])).map(
        (each) => each.text,
      );
      expect(texts.at(-1)).toBe("One more thing");
      expect(result.schedules.map((each) => each.source.job)).toContain("j-new");
      expect(bytes(dir)).toEqual(before);
    } finally {
      agent.close();
      state.close();
    }
  });

  it("leaves the database and its -wal as a writer that closes during a read left them, and then reads its rows", async () => {
    const dir = home();
    const writer = new DatabaseSync(join(dir, AGENT), { enableForeignKeyConstraints: false });
    writeEvents(writer, "s-a", [
      { seq: 6, event: { ...message("m6", "user", "Before"), parentId: "m5" } },
    ]);
    // The reader's own connection, open and in a read.
    const reader = openIn(dir, AGENT, "agent");
    if ("why" in reader) throw new Error(reader.why);
    expect(
      reader.db
        .prepare("SELECT max(seq) AS n FROM transcript_events WHERE session_id = 's-a'")
        .get()?.n,
    ).toBe(6);
    writeEvents(writer, "s-a", [
      { seq: 7, event: { ...message("m7", "assistant", "After"), parentId: "m6" } },
    ]);
    writer.close();
    const left = agentBytes(dir);
    reader.db.close();
    expect(agentBytes(dir)).toEqual(left);
    const chat = readOpenClawHome(dir).bots[0]?.chats[0];
    const texts = (await all(chat?.messages() ?? [])).map((each) => each.text);
    expect(texts.slice(-2)).toEqual(["Before", "After"]);
    expect(agentBytes(dir)).toEqual(left);
  });

  it("skips a database left with a -wal and no -shm", async () => {
    const dir = home();
    write(join(dir, `${AGENT}-wal`), "frames");
    expect(readOpenClawHome(dir).skipped).toContainEqual({
      what: "database",
      where: join(dir, AGENT),
      why: "OpenClaw was not closed cleanly; open and close it once",
      left: "unreadableStores",
      count: 1,
      bot: "main",
    });
  });
});

/** Removes `path` from another process after `ms`, while this one waits in a synchronous read. */
function removeLater(path: string, ms: number) {
  const child = spawn(
    process.execPath,
    ["-e", `setTimeout(() => require("node:fs").rmSync(${JSON.stringify(path)}), ${ms})`],
    { stdio: "ignore" },
  );
  return once(child, "exit");
}

describe("a running OpenClaw's ordinary moments", () => {
  it("reads a database once a write in progress ends within the wait", async () => {
    const dir = home();
    const journal = join(dir, `${AGENT}-journal`);
    write(journal, "a write in progress");
    const removed = removeLater(journal, 300);
    const start = Date.now();
    const opened = openIn(dir, AGENT, "agent");
    const took = Date.now() - start;
    await removed;
    if ("why" in opened) throw new Error(opened.why);
    opened.db.close();
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(RETRY_FOR_MS);
  });

  it("skips a database still mid-write when the wait is over", () => {
    const dir = home();
    write(join(dir, `${AGENT}-journal`), "a write that never ends");
    const start = Date.now();
    const opened = openIn(dir, AGENT, "agent");
    const took = Date.now() - start;
    expect(opened).toEqual({ why: "OpenClaw was not closed cleanly; open and close it once" });
    expect(took).toBeGreaterThanOrEqual(RETRY_FOR_MS - 500);
    expect(took).toBeLessThan(RETRY_FOR_MS + 1000);
  });

  it("counts messages archived or removed between its two passes, and ones written while it read, as not read this time", async () => {
    const dir = tempDir("oc-live-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const rows: Row[] = Array.from({ length: 250 }, (_, index) => ({
      seq: index + 1,
      event: message(`m${index + 1}`, index % 2 ? "assistant" : "user", `Message ${index + 1}`),
    }));
    const db = agentDatabase(join(dir, AGENT));
    writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
    db.close();
    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    if (!chat) throw new Error("no chat");
    const reading = chat.messages();
    // The first pass is over and the first page of the second is read.
    const first = await reading.next();
    expect(first.value?.text).toBe("Message 1");
    const writer = new DatabaseSync(join(dir, AGENT), { enableForeignKeyConstraints: false });
    writer.exec("DELETE FROM transcript_events WHERE session_id = 's-1' AND seq = 240");
    writeEvents(writer, "s-1", [
      { seq: 251, event: { ...message("m251", "user", "Late"), parentId: "m250" } },
    ]);
    writer.close();
    const rest = await all({ [Symbol.asyncIterator]: () => reading });
    expect(rest).toHaveLength(248);
    expect(chat.skipped).toEqual([
      {
        what: "1 message",
        where: `${join(dir, AGENT)} (agent:main:main)`,
        why: "archived or removed while the chat was read",
        left: "messagesNotReadYet",
        count: 1,
      },
      {
        what: "1 message",
        where: `${join(dir, AGENT)} (agent:main:main)`,
        why: "written while the chat was read",
        left: "messagesNotReadYet",
        count: 1,
      },
    ]);
    expect(summarize(home).each[0]?.left.messagesNotReadYet).toBe(2);
  });

  it("keeps the newest events of a chat over the reader's limit, the newest window first", async () => {
    const dir = tempDir("oc-long-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const rows = (prefix: string, count: number): Row[] =>
      Array.from({ length: count }, (_, index) => ({
        seq: index + 1,
        event: message(`${prefix}${index}`, "user", `${prefix} ${index}`),
      }));
    const db = agentDatabase(join(dir, AGENT));
    db.exec("BEGIN");
    writeChat(db, "agent:main:main", { sessionId: "s-2" }, [
      { id: "s-1", rows: rows("old", 10) },
      { id: "s-2", rows: rows("new", MAX_CHAT_EVENTS - 3) },
    ]);
    db.exec("COMMIT");
    db.close();
    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    const read = (await all(chat?.messages() ?? [])).map((each) => each.text);
    // Room for three of the older window's ten: its last three.
    expect(read.slice(0, 4)).toEqual(["old 7", "old 8", "old 9", "new 0"]);
    expect(read).toHaveLength(MAX_CHAT_EVENTS);
    expect(read.at(-1)).toBe(`new ${MAX_CHAT_EVENTS - 4}`);
    expect(chat?.skipped).toContainEqual(
      expect.objectContaining({ what: "7 events", left: "eventsOverLimit", count: 7 }),
    );
    expect(summarize(home).each[0]?.left.eventsOverLimit).toBe(7);
  }, 120_000);
});

/** The messages of `chat` read until it ends or is cut short. */
async function readUntilCut(chat: { messages(): AsyncGenerator<unknown> }) {
  let read = 0;
  try {
    for await (const _ of chat.messages()) read += 1;
    return { read, cut: false };
  } catch {
    return { read, cut: true };
  }
}

describe("a database stuck mid-write while its chats are read", () => {
  it("is waited for once, then each of its chats is cut short at once", async () => {
    const dir = tempDir("oc-stuck-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const db = agentDatabase(join(dir, AGENT));
    for (let index = 0; index < 8; index += 1)
      writeChat(db, `agent:main:chat-${index}`, { sessionId: `s-${index}` }, [
        { id: `s-${index}`, rows: [{ seq: 1, event: message("a1", "user", `Chat ${index}`) }] },
      ]);
    db.close();
    const home = readOpenClawHome(dir);
    const chats = home.bots[0]?.chats ?? [];
    expect(chats).toHaveLength(8);
    write(join(dir, `${AGENT}-journal`), "a write that never ends");
    const start = Date.now();
    const results = [];
    for (const chat of chats) results.push(await readUntilCut(chat));
    expect(Date.now() - start).toBeLessThan(RETRY_FOR_MS + 1000);
    expect(results).toEqual(Array.from({ length: 8 }, () => ({ read: 0, cut: true })));
    // Not read this time: nothing counted as lost for good.
    expect(summarize(home).each[0]?.left.unreadableChats).toBe(0);
  }, 30_000);

  it("cuts a chat whose archive is kept in the database, and counts none of its messages as lost", async () => {
    const dir = tempDir("oc-stuck-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const path = join(dir, AGENT);
    const db = agentDatabase(path);
    const rows: Row[] = [
      { seq: 1, cold: true, event: message("o1", "user", "Old hello") },
      { seq: 2, cold: true, event: message("o2", "assistant", "Old reply") },
      { seq: 3, event: message("n3", "user", "New hello") },
    ];
    writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
    writeArchive(db, path, "s-1", rows);
    // The archive's bytes kept in the database, as a restored backup has them.
    const cold = join(dir, "agents/main/sessions/cold");
    const [file] = readdirSync(cold);
    const bytes = readFileSync(join(cold, file as string));
    db.prepare(
      "UPDATE session_transcript_cold_archives SET storage = 'sqlite', archive_blob = ?",
    ).run(bytes);
    db.prepare("UPDATE session_transcript_cold_archive_chunks SET archive_blob = ?").run(bytes);
    db.close();
    rmSync(cold, { recursive: true });
    const whole = readOpenClawHome(dir).bots[0]?.chats[0];
    expect((await all(whole?.messages() ?? [])).map((each) => each.text)).toEqual([
      "Old hello",
      "Old reply",
      "New hello",
    ]);

    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    if (!chat) throw new Error("no chat");
    write(join(dir, `${AGENT}-journal`), "a write that never ends");
    expect(await readUntilCut(chat)).toEqual({ read: 0, cut: true });
    expect(summarize(home).each[0]?.left.archivedMessages).toBe(0);
  }, 30_000);
});
