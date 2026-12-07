import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readOpenClawHome } from "../src/index.ts";
import { all, makeAgentDatabase, makeHome, message, treeHash, write } from "./make-home.ts";

describe("the summary", () => {
  it("counts what the result holds and what stayed behind, by bot and reason", async () => {
    const made = makeHome();
    const { dir } = made;
    // An archive gone (two messages), a bot removed from the settings with its chats,
    // a file chat with its transcript and one without, and a chat list that can't be read.
    const cold = join(dir, "agents/main/sessions/cold");
    for (const name of readdirSync(cold)) rmSync(join(cold, name));
    makeAgentDatabase(join(dir, "agents/ghost/agent/openclaw-agent.sqlite"));
    write(
      join(dir, "agents/main/sessions/sessions.json"),
      JSON.stringify({
        "agent:main:old": { sessionId: "f-1" },
        "agent:main:lost": { sessionId: "f-2" },
      }),
    );
    write(
      join(dir, "agents/main/sessions/f-1.jsonl"),
      `${JSON.stringify(message("a1", "user", "Hi"))}\n`,
    );
    write(join(dir, "agents/research/sessions/sessions.json"), "{ not json");
    const before = treeHash(made.root);
    const home = readOpenClawHome(dir);
    expect(home.summary).toEqual({
      bots: { found: 2, skipped: 1 },
      each: [
        {
          id: "main",
          files: 7,
          skills: 3,
          schedules: 2,
          chats: 3,
          left: {
            archivedMessages: 2,
            unreadableChats: 1,
            unreadableStores: 0,
            scheduleKinds: 5,
            linkedFiles: 2,
          },
        },
        {
          id: "research",
          files: 2,
          skills: 2,
          schedules: 1,
          chats: 0,
          left: {
            archivedMessages: 0,
            unreadableChats: 0,
            unreadableStores: 1,
            scheduleKinds: 0,
            linkedFiles: 0,
          },
        },
      ],
    });
    // The same numbers as the result itself.
    for (const [index, bot] of home.bots.entries()) {
      expect(home.summary.each[index]).toMatchObject({
        id: bot.id,
        files: bot.files.length,
        skills: bot.skills.length,
        chats: bot.chats.length,
        schedules: home.schedules.filter((each) => each.agentId === bot.id).length,
      });
    }
    const telegram = home.bots[0]?.chats.find((chat) => chat.key.includes("telegram"));
    expect(telegram?.skipped).toEqual([
      expect.objectContaining({ what: "2 messages", why: "missing", count: 2 }),
    ]);
    expect(home.skipped.filter((each) => each.what === "bot")).toHaveLength(1);
    for (const chat of home.bots.flatMap((bot) => bot.chats)) await all(chat.messages());
    expect(treeHash(made.root)).toEqual(before);
  });
});
