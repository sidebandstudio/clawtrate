import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import { agentDatabase, message, write, writeChat } from "./make-home.ts";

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
