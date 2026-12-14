import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, summarize } from "../src/index.ts";
import { agentDatabase, database, message, write, writeChat } from "./make-home.ts";
import { STATE_TABLES } from "./openclaw-tables.ts";

/** A home with `agents` as the settings' `agents` and a workspace for each of `workspaces`. */
function home(agents: unknown, workspaces: string[]): string {
  const dir = tempDir("oc-roster-");
  write(join(dir, "openclaw.json"), JSON.stringify({ agents }));
  for (const name of workspaces) write(join(dir, name, "SOUL.md"), "# Soul\n");
  return dir;
}

function chatIn(dir: string, id: string): void {
  const db = agentDatabase(join(dir, "agents", id, "agent/openclaw-agent.sqlite"));
  writeChat(db, `agent:${id}:main`, {}, [
    { id: `s-${id}`, rows: [{ seq: 1, event: message("a1", "user", "Hello") }] },
  ]);
  db.close();
}

describe("the bots in the settings", () => {
  it("names each bot by its id as OpenClaw writes it, once", () => {
    const dir = home(
      { entries: { Main: { default: true }, main: { name: "Again" }, Research: {}, "my bot": {} } },
      ["workspace", "workspace-research", "workspace-my-bot"],
    );
    chatIn(dir, "research");
    // The default bot beside others comes over for its chat (below).
    chatIn(dir, "main");
    const result = readOpenClawHome(dir);
    expect(result.bots.map(({ id, workspace }) => [id, workspace])).toEqual([
      ["main", join(dir, "workspace")],
      ["research", join(dir, "workspace-research")],
      ["my-bot", join(dir, "workspace-my-bot")],
    ]);
    expect(result.bots[1]?.chats.map((each) => each.key)).toEqual(["agent:research:main"]);
    expect(result.skipped).toContainEqual(
      expect.objectContaining({ what: "bot", where: "main", why: "a second entry for this bot" }),
    );
  });

  it("reads the older list when there are no entries, and no bot from empty entries", () => {
    const listed = readOpenClawHome(
      home({ list: [{ id: "Helper", identity: { name: "Helper" } }] }, ["workspace"]),
    );
    expect(listed.bots.map(({ id, name }) => [id, name])).toEqual([["helper", "Helper"]]);
    expect(readOpenClawHome(home({ entries: {} }, ["workspace"])).bots).toEqual([]);
  });

  it("reports a bot that is gone from the settings but still has chats", () => {
    const dir = home({ entries: { main: {} } }, ["workspace"]);
    chatIn(dir, "old");
    expect(readOpenClawHome(dir).skipped).toContainEqual({
      what: "bot",
      where: join(dir, "agents/old"),
      why: "removed from the settings, with 1 chat",
    });
  });
});

describe("the bots OpenClaw shows", () => {
  const ids = (dir: string) => readOpenClawHome(dir).bots.map((bot) => bot.id);
  /** Explicit ownership, `main` the system agent, and four bots of the person's beside it. */
  const fleet = () =>
    home(
      {
        defaults: { systemAgent: { agentId: "main" } },
        ownership: "explicit",
        entries: {
          main: { identity: { name: "main" } },
          "clawtrate-main-bot": { identity: { name: "Juniper" } },
          otto: {},
          marlow: {},
          pip: {},
        },
      },
      ["workspace-clawtrate-main-bot", "workspace-otto", "workspace-marlow", "workspace-pip"],
    );

  it("leaves out the gateway's own bot beside others, uncounted and unreported", () => {
    const dir = fleet();
    const result = readOpenClawHome(dir);
    expect(result.bots.map((bot) => bot.id)).toEqual([
      "clawtrate-main-bot",
      "otto",
      "marlow",
      "pip",
    ]);
    expect(summarize(result).bots).toEqual({ found: 4, skipped: 0 });
    // Its workspace was never made, and nothing about it is reported either.
    expect(result.skipped).toEqual([]);
  });

  it("brings the gateway's own bot over when it has a chat of its own", () => {
    const dir = fleet();
    chatIn(dir, "main");
    const result = readOpenClawHome(dir);
    expect(result.bots.map((bot) => bot.id)).toEqual([
      "main",
      "clawtrate-main-bot",
      "otto",
      "marlow",
      "pip",
    ]);
    expect(result.bots[0]?.chats).toHaveLength(1);
    // Brought over, its missing workspace is counted as any bot's is.
    expect(result.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", bot: "main" }),
    );
  });

  /** One routine that names no bot: a turn, or a kind of job that doesn't come over. */
  const routineIn = (dir: string, payload: { kind: string; [field: string]: unknown }) => {
    const db = database(join(dir, "state/openclaw.sqlite"), STATE_TABLES, 42);
    db.prepare(
      "INSERT INTO config_machine_state VALUES ('cron.defaultStoreKey', '\"default\"', 1)",
    ).run();
    db.prepare(
      `INSERT INTO cron_jobs (store_key, job_id, owner_agent_id, name, enabled, agent_id, payload_kind, job_json, sort_order, updated_at)
       VALUES ('default', 'j-1', NULL, 'Brief', 1, NULL, ?, ?, 0, 1)`,
    ).run(
      payload.kind,
      JSON.stringify({
        id: "j-1",
        name: "Brief",
        schedule: { kind: "cron", expr: "0 8 * * *" },
        payload,
      }),
    );
    db.close();
  };

  it("brings the gateway's own bot over with a routine that names no bot, which runs on it", () => {
    for (const payload of [
      { kind: "agentTurn", message: "Morning brief" },
      { kind: "systemEvent", text: "nudge" },
    ]) {
      const dir = fleet();
      routineIn(dir, payload);
      const result = readOpenClawHome(dir);
      expect(
        result.bots.map((bot) => bot.id),
        payload.kind,
      ).toEqual(["main", "clawtrate-main-bot", "otto", "marlow", "pip"]);
      const summary = summarize(result);
      // The routine is main's, and nothing belongs to no bot.
      expect(summary.noBot, payload.kind).toEqual({ schedules: 0, scheduleKinds: 0 });
      const main = summary.each.find((each) => each.id === "main");
      expect((main?.schedules ?? 0) + (main?.left.scheduleKinds ?? 0), payload.kind).toBe(1);
    }
  });

  it("brings `main` alone from a home with no roster", () => {
    expect(ids(home({}, ["workspace"]))).toEqual(["main"]);
  });

  it("leaves out the bot OpenClaw names as its own, as the earlier app did", () => {
    // Without explicit ownership the one marked default is the gateway's own.
    expect(ids(home({ list: [{ id: "main", default: true }, { id: "otto" }] }, []))).toEqual([
      "otto",
    ]);
    // Alone, it is the person's bot.
    expect(ids(home({ entries: { main: { default: true } } }, []))).toEqual(["main"]);
    // An explicit roster ignores the mark, and names no system agent: each bot is the person's.
    expect(
      ids(home({ ownership: "explicit", entries: { main: { default: true }, otto: {} } }, [])),
    ).toEqual(["main", "otto"]);
    // A system agent that isn't in the roster names no bot.
    expect(
      ids(
        home(
          {
            ownership: "explicit",
            defaults: { systemAgent: { agentId: "ghost" } },
            entries: { main: {}, otto: {} },
          },
          [],
        ),
      ),
    ).toEqual(["main", "otto"]);
    // Without explicit ownership a system agent names nothing, and nothing marked names no owner.
    expect(
      ids(
        home(
          { defaults: { systemAgent: { agentId: "main" } }, entries: { main: {}, otto: {} } },
          [],
        ),
      ),
    ).toEqual(["main", "otto"]);
  });
});
