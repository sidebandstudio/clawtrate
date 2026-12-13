import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, type OpenClawChat } from "../src/index.ts";
import {
  agentDatabase,
  all,
  message,
  type Row,
  write,
  writeChat,
  writeEvents,
} from "./make-home.ts";

const DB = "agents/main/agent/openclaw-agent.sqlite";

/** A home with one bot `main` whose database holds one chat of `rows`. */
function homeWithChat(rows: Row[]): string {
  const dir = tempDir("oc-tree-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  const db = agentDatabase(join(dir, DB));
  writeChat(db, "agent:main:main", { sessionId: "s-1" }, [{ id: "s-1", rows }]);
  db.close();
  return dir;
}

const onlyChat = (dir: string): OpenClawChat => {
  const chat = readOpenClawHome(dir).bots[0]?.chats[0];
  if (!chat) throw new Error("no chat");
  return chat;
};

const texts = async (chat: OpenClawChat) => (await all(chat.messages())).map((each) => each.text);

/** The texts a chat gave before its read failed, and whether it failed. */
async function cut(chat: OpenClawChat): Promise<{ texts: string[]; cut: boolean }> {
  const seen: string[] = [];
  try {
    for await (const each of chat.messages()) seen.push(each.text);
    return { texts: seen, cut: false };
  } catch {
    return { texts: seen, cut: true };
  }
}

describe("a chat as OpenClaw shows it", () => {
  it("replaces rewritten messages by their copies and leaves the originals out", async () => {
    const chat = onlyChat(
      homeWithChat([
        { seq: 1, event: message("m1", "user", "Long question") },
        { seq: 2, event: message("m2", "assistant", "Long answer") },
        // A branch rewrite: copies from the root, each naming the entry it replaces.
        {
          seq: 3,
          event: { ...message("c1", "user", "Question"), parentId: null, supersedesEntryId: "m1" },
        },
        {
          seq: 4,
          compressed: true,
          event: {
            ...message("c2", "assistant", "Answer"),
            parentId: "c1",
            supersedesEntryId: "m2",
          },
        },
        { seq: 5, event: message("m3", "user", "Thanks") },
      ]),
    );
    expect(await texts(chat)).toEqual(["Question", "Answer", "Thanks"]);
    expect(chat.skipped).toEqual([
      expect.objectContaining({ what: "2 messages", why: "on a branch OpenClaw no longer shows" }),
    ]);
  });

  it("follows a leaf control to the branch it selects, and its descendants through it", async () => {
    const chat = onlyChat(
      homeWithChat([
        { seq: 1, event: message("a1", "user", "Pick a colour") },
        { seq: 2, event: message("a2", "assistant", "Blue") },
        { seq: 3, event: { ...message("b2", "assistant", "Red"), parentId: "a1" } },
        { seq: 4, event: { type: "leaf", id: "l1", parentId: "b2", targetId: "a2" } },
        { seq: 5, event: { ...message("a3", "user", "Blue it is"), parentId: "l1" } },
      ]),
    );
    expect(await texts(chat)).toEqual(["Pick a colour", "Blue", "Blue it is"]);
    expect(chat.skipped.map((each) => each.what)).toEqual(["1 message"]);
  });
});

describe("reading a chat's messages later", () => {
  it("counts a chat whose database it can open but not query, and ends it with what was read", async () => {
    const dir = homeWithChat([{ seq: 1, event: message("a1", "user", "Hello") }]);
    const chat = onlyChat(dir);
    const db = new DatabaseSync(join(dir, DB));
    db.exec("DROP TABLE transcript_events");
    db.close();
    expect(await cut(chat)).toEqual({ texts: [], cut: false });
    expect(chat.skipped).toEqual([
      {
        what: "messages",
        where: `${join(dir, DB)} (agent:main:main)`,
        why: "could not be read",
        left: "unreadableChats",
        count: 1,
      },
    ]);
    expect(readOpenClawHome(dir).skipped).toContainEqual({
      what: "database",
      where: join(dir, DB),
      why: "could not be read",
      left: "unreadableStores",
      count: 1,
      bot: "main",
    });
  });

  it("reads rows OpenClaw added after the home was read, while it still runs", async () => {
    const dir = homeWithChat([{ seq: 1, event: message("a1", "user", "Hello") }]);
    const chat = onlyChat(dir);
    const live = new DatabaseSync(join(dir, DB), { enableForeignKeyConstraints: false });
    try {
      writeEvents(live, "s-1", [
        { seq: 2, event: { ...message("a2", "assistant", "Hi"), parentId: "a1" } },
      ]);
      expect(await texts(chat)).toEqual(["Hello", "Hi"]);
    } finally {
      live.close();
    }
  });

  it("counts the chat and ends it with what was read when the database has gone or become a link", async () => {
    const dir = homeWithChat([{ seq: 1, event: message("a1", "user", "Hello") }]);
    const gone = onlyChat(dir);
    const linked = onlyChat(dir);
    const moved = join(dir, "moved.sqlite");
    renameSync(join(dir, DB), moved);
    expect(await cut(gone)).toEqual({ texts: [], cut: false });
    expect(gone.skipped.map(({ why, left }) => [why, left])).toEqual([
      ["missing", "unreadableChats"],
    ]);
    symlinkSync(moved, join(dir, DB));
    expect(await cut(linked)).toEqual({ texts: [], cut: false });
    expect(linked.skipped.map(({ why, left }) => [why, left])).toEqual([
      ["a link", "unreadableChats"],
    ]);
  });
});
