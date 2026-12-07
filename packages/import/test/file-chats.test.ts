import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, type OpenClawHome } from "../src/index.ts";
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
