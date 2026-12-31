import { linkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_CHAT_EVENTS, MAX_LINE_CHARS } from "../src/limits.ts";
import { readOpenClawHome, summarize, type OpenClawHome } from "../src/index.ts";
import { Forward } from "../src/streams.ts";
import { agentDatabase, all, message, treeHash, write, writeChat } from "./make-home.ts";

const SESSIONS = "agents/main/sessions";

/** A transcript as an older OpenClaw wrote it: its header, then one event a line. */
const transcript = (id: string, events: object[]) =>
  [{ type: "session", version: 3, id, timestamp: "2026-11-30T10:00:00.000Z", cwd: "/" }, ...events]
    .map((line) => JSON.stringify(line))
    .join("\n") + "\n";

function fileHome(): string {
  const dir = tempDir("oc-files-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  write(
    join(dir, SESSIONS, "sessions.json"),
    JSON.stringify({
      "agent:main:main": { sessionId: "f-1", label: "Garden", sessionStartedAt: 3, updatedAt: 7 },
      "agent:main:telegram:direct:42": {
        sessionId: "f-2",
        displayName: "Telegram",
        updatedAt: 9,
        // Where the older OpenClaw was installed; only the name is used.
        sessionFile: "/elsewhere/.openclaw/agents/main/sessions/renamed.jsonl",
      },
      "agent:main:gone": { sessionId: "f-3", updatedAt: 1 },
      "agent:main:linked": { sessionId: "f-4", updatedAt: 1 },
    }),
  );
  write(
    join(dir, SESSIONS, "f-1.jsonl"),
    transcript("f-1", [
      {
        type: "message",
        id: "a1",
        parentId: null,
        timestamp: "2026-11-30T10:00:01.000Z",
        message: { role: "user", content: "Tomatoes?" },
      },
      {
        type: "message",
        id: "a2",
        parentId: "a1",
        timestamp: "2026-11-30T10:00:02.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "Water daily." }] },
      },
      {
        type: "message",
        id: "b2",
        parentId: "a1",
        timestamp: "2026-11-30T10:00:03.000Z",
        message: { role: "assistant", content: "Weekly." },
      },
      { type: "leaf", id: "l1", parentId: "b2", targetId: "a2" },
      {
        type: "message",
        id: "a3",
        parentId: "l1",
        timestamp: "2026-11-30T10:00:04.000Z",
        message: { role: "user", content: "Thanks" },
      },
    ]),
  );
  write(
    join(dir, SESSIONS, "renamed.jsonl"),
    transcript("f-2", [message("t1", "user", "Hi"), message("t2", "assistant", "Hello")]),
  );
  write(join(dir, "outside.jsonl"), transcript("f-4", [message("x1", "user", "Elsewhere")]));
  symlinkSync(join(dir, "outside.jsonl"), join(dir, SESSIONS, "f-4.jsonl"));
  write(join(dir, SESSIONS, "stray.jsonl"), transcript("f-9", []));
  return dir;
}

const texts = async (home: OpenClawHome) =>
  Promise.all(
    (home.bots[0]?.chats ?? []).map(async (chat) => [
      chat.key,
      chat.from,
      (await all(chat.messages())).map((each) => each.text),
    ]),
  );

describe("chats an older OpenClaw kept as files", () => {
  it("come back from a home that has only those, in the order OpenClaw shows them", async () => {
    const dir = fileHome();
    const before = treeHash(dir);
    const home = readOpenClawHome(dir);
    const [garden, telegram] = home.bots[0]?.chats ?? [];
    expect(garden).toMatchObject({ title: "Garden", startedAt: 3, updatedAt: 7, from: "file" });
    expect(telegram).toMatchObject({ title: "Telegram", updatedAt: 9 });
    expect(await texts(home)).toEqual([
      ["agent:main:main", "file", ["Tomatoes?", "Water daily.", "Thanks"]],
      ["agent:main:telegram:direct:42", "file", ["Hi", "Hello"]],
    ]);
    expect(garden?.skipped.map((each) => each.why)).toEqual([
      "on a branch OpenClaw no longer shows",
    ]);
    const index = join(dir, SESSIONS, "sessions.json");
    expect(home.skipped).toEqual(
      expect.arrayContaining([
        {
          what: "chat",
          where: `${index} (agent:main:gone)`,
          why: "missing",
          left: "unreadableChats",
          count: 1,
          bot: "main",
        },
        {
          what: "chat",
          where: `${index} (agent:main:linked)`,
          why: "a link",
          left: "unreadableChats",
          count: 1,
          bot: "main",
        },
        {
          what: "chat file",
          where: join(dir, SESSIONS, "stray.jsonl"),
          why: "not in the chat list",
        },
      ]),
    );
    expect(JSON.stringify(home)).not.toContain("Elsewhere");
    expect(treeHash(dir)).toEqual(before);
  });

  it("#8006: only replies still in the chat at the end of the copy need another import", async () => {
    for (const goBack of [false, true]) {
      const dir = fileHome();
      const home = readOpenClawHome(dir);
      const reading = home.bots[0]!.chats[0]!.messages();
      expect((await reading.next()).value?.text).toBe("Tomatoes?");
      const extra = [
        { ...message("a4", "assistant", "Discarded"), parentId: "a3" },
        { ...message("b4", "assistant", "Replacement"), parentId: "a3" },
        ...(goBack ? [{ type: "leaf", id: "l2", parentId: "b4", targetId: "a3" }] : []),
      ];
      writeFileSync(
        join(dir, SESSIONS, "f-1.jsonl"),
        extra.map((e) => JSON.stringify(e) + "\n").join(""),
        { flag: "a" },
      );
      const before = treeHash(dir);
      await all({ [Symbol.asyncIterator]: () => reading });
      expect(summarize(home).each[0]?.left.messagesNotReadYet).toBe(goBack ? 0 : 1);
      const retry = await texts(readOpenClawHome(dir));
      expect(retry[0]?.[2]).toEqual([
        "Tomatoes?",
        "Water daily.",
        "Thanks",
        ...(goBack ? [] : ["Replacement"]),
      ]);
      expect(treeHash(dir)).toEqual(before);
    }
  });

  it("come back once when the database has them too: the database's", async () => {
    const dir = fileHome();
    const db = agentDatabase(join(dir, "agents/main/agent/openclaw-agent.sqlite"));
    // The same key as one file chat, and the same id as another.
    writeChat(db, "agent:main:main", { sessionId: "s-1" }, [
      { id: "s-1", rows: [{ seq: 1, event: message("d1", "user", "From the database") }] },
    ]);
    writeChat(db, "agent:main:telegram", { sessionId: "f-2" }, [
      { id: "f-2", rows: [{ seq: 1, event: message("d2", "user", "Moved by Doctor") }] },
    ]);
    db.close();
    const before = treeHash(dir);
    const home = readOpenClawHome(dir);
    expect(await texts(home)).toEqual([
      ["agent:main:main", "database", ["From the database"]],
      ["agent:main:telegram", "database", ["Moved by Doctor"]],
    ]);
    const index = join(dir, SESSIONS, "sessions.json");
    for (const key of ["agent:main:main", "agent:main:telegram:direct:42"])
      expect(home.skipped).toContainEqual({
        what: "chat",
        where: `${index} (${key})`,
        why: "already in the database",
      });
    expect(treeHash(dir)).toEqual(before);
  });
});

/** A home whose bot `main` has chat list `index` and the transcript `files` beside it. */
function listHome(index: object, files: Record<string, string> = {}): string {
  const dir = tempDir("oc-list-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  write(join(dir, SESSIONS, "sessions.json"), JSON.stringify(index));
  for (const [name, text] of Object.entries(files)) write(join(dir, SESSIONS, name), text);
  return dir;
}

const said = (text: string) => transcript("x", [message("m1", "user", text)]);

describe("the files an older chat list names", () => {
  it("are never reached through a session id or file name that leaves the bot's folder", async () => {
    const dir = listHome({
      "agent:main:a": { sessionId: "../agent/codex-home/sessions/rollout" },
      "agent:main:b": { sessionId: "../../../credentials/oauth" },
      "agent:main:c": { sessionId: "../../research/sessions/r-1" },
      "agent:main:d": { sessionId: "x", sessionFile: "../../../credentials/file.jsonl" },
    });
    write(join(dir, "agents/main/agent/codex-home/sessions/rollout.jsonl"), said("FAKE-1"));
    write(join(dir, "credentials/oauth.jsonl"), said("FAKE-2"));
    write(join(dir, "agents/research/sessions/r-1.jsonl"), said("FAKE-3"));
    write(join(dir, "credentials/file.jsonl"), said("FAKE-4"));
    const before = treeHash(dir);
    const home = readOpenClawHome(dir);
    const text = JSON.stringify([home, await texts(home)]);
    for (const n of [1, 2, 3, 4]) expect(text).not.toContain(`FAKE-${n}`);
    const index = join(dir, SESSIONS, "sessions.json");
    for (const key of ["a", "b", "c"])
      expect(home.skipped).toContainEqual({
        what: "chat",
        where: `${index} (agent:main:${key})`,
        why: "a name OpenClaw does not allow",
        left: "unreadableChats",
        count: 1,
        bot: "main",
      });
    expect(treeHash(dir)).toEqual(before);
  });

  it("are refused when hard linked, or written by a newer OpenClaw", async () => {
    const dir = listHome(
      { "agent:main:new": { sessionId: "n-1" }, "agent:main:hard": { sessionId: "h-1" } },
      {
        "n-1.jsonl": `${JSON.stringify({ type: "session", version: 5, id: "n-1" })}\n`,
        "h-1.jsonl": said("FAKE-5"),
      },
    );
    linkSync(join(dir, SESSIONS, "h-1.jsonl"), join(tempDir("oc-elsewhere-"), "same.jsonl"));
    const home = readOpenClawHome(dir);
    expect(home.bots[0]?.chats).toEqual([]);
    const why = (key: string) =>
      home.skipped.find((each) => each.where.endsWith(`(agent:main:${key})`))?.why;
    expect(why("new")).toBe("written by a newer OpenClaw");
    expect(why("hard")).toBe("a file with more than one name");
  });

  it("#7896: a discarded answer stays out when a chat file changes during import", async () => {
    const question = { ...message("m1", "user", "When?"), parentId: null };
    const shown = { ...message("m2", "assistant", "Friday"), parentId: "m1" };
    const hidden = { ...message("m3", "assistant", "Saturday"), parentId: "m1" };
    const leaf = { type: "leaf", id: "l1", parentId: "m3", targetId: "m2" };
    const dir = listHome(
      { main: { sessionId: "f-1" } },
      { "f-1.jsonl": transcript("f-1", [question, shown, hidden, leaf]) },
    );
    const home = readOpenClawHome(dir);
    // Both versions show Friday. Only the order on disk changes between navigation and reading.
    const take = Forward.prototype.take;
    const spy = vi.spyOn(Forward.prototype, "take").mockImplementationOnce(function (
      this: Forward<unknown>,
      wanted,
    ) {
      writeFileSync(
        join(dir, SESSIONS, "f-1.jsonl"),
        transcript("f-1", [question, hidden, shown, leaf]),
      );
      return take.call(this, wanted);
    });
    try {
      expect(await texts(home)).toEqual([["main", "file", ["When?"]]]);
      expect(summarize(home).each[0]?.left.messagesNotReadYet).toBe(1);
    } finally {
      spy.mockRestore();
    }
    const before = treeHash(dir);
    expect(await texts(readOpenClawHome(dir))).toEqual([["main", "file", ["When?", "Friday"]]]);
    expect(treeHash(dir)).toEqual(before);
  });

  it("report a line that is JSON but not an object as unreadable", async () => {
    const dir = listHome(
      { "agent:main:main": { sessionId: "f-1" } },
      {
        "f-1.jsonl": `${transcript("f-1", [message("m1", "user", "kept")])}null\n123\n`,
      },
    );
    const chat = readOpenClawHome(dir).bots[0]?.chats[0];
    expect((await all(chat?.messages() ?? [])).map((each) => each.text)).toEqual(["kept"]);
    expect(chat?.skipped.map(({ what, why }) => [what, why])).toEqual([
      ["message", "could not be read"],
      ["message", "could not be read"],
    ]);
  });

  it("count a transcript that can't be read for good, a line over the limit, and end its chat without a throw", async () => {
    const dir = listHome({ "agent:main:main": { sessionId: "f-1" } });
    const said = JSON.stringify({
      type: "message",
      id: "m1",
      message: { role: "user", content: "Hi" },
    });
    writeFileSync(join(dir, SESSIONS, "f-1.jsonl"), `${said}\n"${"x".repeat(MAX_LINE_CHARS)}"\n`);
    const home = readOpenClawHome(dir);
    const chat = home.bots[0]?.chats[0];
    expect(await all(chat?.messages() ?? [])).toEqual([]);
    expect(chat?.skipped).toEqual([
      {
        what: "messages",
        where: join(dir, SESSIONS, "f-1.jsonl"),
        why: "a line over the reader's length limit",
        left: "unreadableChats",
        count: 1,
      },
    ]);
    expect(summarize(home).each[0]?.left.unreadableChats).toBe(1);
  });

  it("stop at the reader's limit of events in one chat, keeping the newest, and count how many were left", async () => {
    const dir = listHome({ "agent:main:main": { sessionId: "f-1" } });
    const lines = Array.from({ length: MAX_CHAT_EVENTS + 5 }, (_, index) =>
      JSON.stringify({ type: "message", id: `m${index}`, message: { role: "user", content: "x" } }),
    );
    writeFileSync(join(dir, SESSIONS, "f-1.jsonl"), `${lines.join("\n")}\n`);
    const chat = readOpenClawHome(dir).bots[0]?.chats[0];
    const read = await all(chat?.messages() ?? []);
    expect(read).toHaveLength(MAX_CHAT_EVENTS);
    // The five oldest lines are the ones left.
    expect(read[0]?.source.seq).toBe(6);
    expect(read.at(-1)?.source.seq).toBe(MAX_CHAT_EVENTS + 5);
    expect(chat?.skipped).toEqual([
      {
        what: "5 events",
        where: join(dir, SESSIONS, "f-1.jsonl"),
        why: "over the reader's limit of events in one chat",
        left: "eventsOverLimit",
        count: 5,
      },
    ]);
  }, 30_000);
});

describe("an older chat list beside the database", () => {
  /** A home whose database holds chat `key` with window `window`, and whose chat list is `index`. */
  function bothHome(key: string, window: string, index: object, files: Record<string, string>) {
    const dir = listHome(index, files);
    const db = agentDatabase(join(dir, "agents/main/agent/openclaw-agent.sqlite"));
    writeChat(db, key, { sessionId: window }, [
      { id: window, rows: [{ seq: 1, event: message("d1", "user", "From the database") }] },
    ]);
    db.close();
    return readOpenClawHome(dir);
  }

  it("matches keys with keys and ids with ids: an id that is another chat's key is its own chat", async () => {
    const home = bothHome(
      "work",
      "s-1",
      { "agent:main:notes": { sessionId: "work" } },
      { "work.jsonl": said("Notes") },
    );
    expect(await texts(home)).toEqual([
      ["work", "database", ["From the database"]],
      ["agent:main:notes", "file", ["Notes"]],
    ]);
  });

  it("knows a chat by OpenClaw's form of its key: `main`, and letter case", async () => {
    const home = bothHome(
      "agent:main:main",
      "s-1",
      { main: { sessionId: "f-1" }, "Agent:Main:Telegram": { sessionId: "f-2" } },
      { "f-1.jsonl": said("Old main"), "f-2.jsonl": said("Old telegram") },
    );
    expect((await texts(home)).map(([key]) => key)).toEqual([
      "agent:main:main",
      "Agent:Main:Telegram",
    ]);
    expect(home.skipped.filter((each) => each.why === "already in the database")).toHaveLength(1);
  });

  it("has one chat for two keys of one transcript, and never calls a brought-in file unlisted", async () => {
    const home = bothHome(
      "agent:main:main",
      "s-1",
      {
        "agent:main:main": { sessionId: "f-1" },
        "agent:main:a": { sessionId: "f-2" },
        "agent:main:A": { sessionId: "f-3", sessionFile: "f-2.jsonl" },
      },
      { "f-1.jsonl": said("In the database"), "f-2.jsonl": said("Once") },
    );
    expect((await texts(home)).map(([key]) => key)).toEqual(["agent:main:main", "agent:main:a"]);
    expect(home.skipped.map((each) => each.why)).not.toContain("not in the chat list");
    expect(home.skipped.map((each) => each.why)).toContain("a second entry for this chat");
  });
});
