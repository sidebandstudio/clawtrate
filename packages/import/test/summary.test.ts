import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import {
  all,
  makeAgentDatabase,
  makeHome,
  makeStateDatabase,
  message,
  treeHash,
  write,
} from "./make-home.ts";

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
            storesFromNewer: 0,
            scheduleKinds: 5,
            linkedFiles: 2,
            filesBeside: 4,
            messagesNotReadYet: 0,
            unreadableEvents: 0,
            unreadableSchedules: 0,
            skillsOff: 0,
            skillFolders: 0,
            eventsOverLimit: 0,
            workspacesNotFound: 0,
            filesUnreadable: 0,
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
            storesFromNewer: 0,
            scheduleKinds: 0,
            linkedFiles: 0,
            filesBeside: 0,
            messagesNotReadYet: 0,
            unreadableEvents: 0,
            unreadableSchedules: 0,
            skillsOff: 0,
            skillFolders: 0,
            eventsOverLimit: 0,
            workspacesNotFound: 0,
            filesUnreadable: 0,
          },
        },
      ],
      noBot: { schedules: 0, scheduleKinds: 0 },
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

  it("has a line for schedules of no bot in the result, so its numbers add up", () => {
    // Two bots and no default: a schedule naming none has no bot to run it.
    const dir = tempDir("oc-nobot-");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: {}, research: {} } } }),
    );
    write(join(dir, "workspace-main/SOUL.md"), "# Soul\n");
    write(join(dir, "workspace-research/SOUL.md"), "# Soul\n");
    makeStateDatabase(join(dir, "state/openclaw.sqlite"));
    const db = new DatabaseSync(join(dir, "state/openclaw.sqlite"));
    const job = db.prepare(
      `INSERT INTO cron_jobs (store_key, job_id, owner_agent_id, name, enabled, payload_kind, job_json, updated_at)
       VALUES ('default', ?, ?, ?, 1, 'agentTurn', ?, 1)`,
    );
    const every = { kind: "every", everyMs: 60_000 };
    for (const [id, owner, payload] of [
      ["j-ghost", "ghost", { kind: "agentTurn", message: "For a removed bot" }],
      ["j-none", null, { kind: "agentTurn", message: "For no bot" }],
      ["j-ghost-kind", "ghost", { kind: "systemEvent", text: "nudge" }],
      ["j-none-kind", null, { kind: "command", argv: ["x"] }],
    ] as const)
      job.run(id, owner, id, JSON.stringify({ schedule: every, payload }));
    db.close();
    const home = readOpenClawHome(dir);
    const { summary } = home;
    expect(summary.noBot).toEqual({ schedules: 2, scheduleKinds: 2 });
    const sum = (field: (each: (typeof summary.each)[number]) => number) =>
      summary.each.reduce((total, each) => total + field(each), 0);
    expect(sum((each) => each.schedules) + summary.noBot.schedules).toBe(home.schedules.length);
    const kinds = home.skipped.filter((each) => each.left === "scheduleKinds").length;
    expect(sum((each) => each.left.scheduleKinds) + summary.noBot.scheduleKinds).toBe(kinds);
  });
});
