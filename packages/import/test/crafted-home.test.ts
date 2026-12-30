// Homes made to lead the reader into the folders and tables it must never open.
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome, type OpenClawHome } from "../src/index.ts";
import { DatabaseSync } from "node:sqlite";
import {
  agentDatabase,
  all,
  DECOY,
  makeStateDatabase,
  message,
  write,
  writeChat,
} from "./make-home.ts";

/** A folder holding what a reader must not bring back: a name line, a skill and a memory file. */
function decoyFolder(path: string): void {
  write(join(path, "IDENTITY.md"), `- Name: ${DECOY}\n`);
  write(
    join(path, "skills", DECOY, "SKILL.md"),
    `---\nname: ${DECOY}\ndescription: ${DECOY}\n---\n`,
  );
  write(join(path, "memory", `${DECOY}.md`), `${DECOY}\n`);
  write(join(path, `${DECOY}.txt`), DECOY);
}

function home(entries: object): string {
  const dir = tempDir("oc-crafted-");
  write(join(dir, "openclaw.json"), JSON.stringify({ agents: { entries } }));
  return dir;
}

const nothingFrom = async (result: OpenClawHome) => {
  const messages = await Promise.all(
    result.bots.flatMap((bot) => bot.chats.map((chat) => all(chat.messages()))),
  );
  expect(JSON.stringify([result, messages])).not.toContain(DECOY);
};

describe("a workspace or agent folder the settings point at", () => {
  it.each([
    ["credentials", "credentials"],
    ["codex-home", "agents/main/agent/codex-home"],
    ["a folder inside codex-home", "agents/main/agent/codex-home/inner"],
    ["state", "state"],
    ["the agents folder", "agents"],
    ["the home itself", "."],
  ])("is refused when it is %s", async (_, rel) => {
    const dir = tempDir("oc-crafted-");
    const target = join(dir, rel);
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: { workspace: target, agentDir: target } } } }),
    );
    if (rel === ".") write(join(dir, "IDENTITY.md"), `- Name: ${DECOY}\n`);
    else decoyFolder(target);
    const result = readOpenClawHome(dir);
    // The bot comes, with nothing from the folder.
    expect(
      result.bots.map(({ id, workspace, files, skills }) => ({ id, workspace, files, skills })),
    ).toEqual([{ id: "main", workspace: undefined, files: [], skills: [] }]);
    expect(result.skipped).toContainEqual(
      expect.objectContaining({
        what: "bot workspace",
        why: "a folder that is never read",
        left: "workspacesNotFound",
      }),
    );
    await nothingFrom(result);
  });

  it("counts, never names, what it leaves in a workspace outside the home", async () => {
    const outside = tempDir("oc-elsewhere-");
    write(join(outside, "SOUL.md"), "# Soul\n");
    write(join(outside, `${DECOY}.txt`), "x");
    mkdirSync(join(outside, DECOY));
    const result = readOpenClawHome(home({ main: { workspace: outside } }));
    expect(result.bots[0]?.files.map((each) => each.name)).toEqual(["SOUL.md"]);
    expect(result.skipped).toContainEqual({
      what: "2 files",
      where: outside,
      why: "not brought over",
      left: "filesBeside",
      count: 2,
      bot: "main",
    });
    await nothingFrom(result);
  });
});

describe("a folder the reader finds by its own name", () => {
  it("is not followed when it is a link out of the home", async () => {
    const dir = home({ main: {} });
    const outside = tempDir("oc-outside-");
    decoyFolder(outside);
    symlinkSync(outside, join(dir, "workspace"));
    mkdirSync(join(dir, "agents/main"), { recursive: true });
    symlinkSync(outside, join(dir, "agents/main/agent"));
    const result = readOpenClawHome(dir);
    expect(result.skipped).toContainEqual({
      what: "bot workspace",
      where: join(dir, "workspace"),
      why: "a link",
      left: "workspacesNotFound",
      count: 1,
      bot: "main",
    });
    await nothingFrom(result);
  });

  it("is not followed for the agent folder's skills", async () => {
    const dir = home({ main: {} });
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const outside = tempDir("oc-outside-");
    decoyFolder(outside);
    mkdirSync(join(dir, "agents/main"), { recursive: true });
    symlinkSync(outside, join(dir, "agents/main/agent"));
    const result = readOpenClawHome(dir);
    expect(result.bots[0]?.skills).toEqual([]);
    await nothingFrom(result);
  });
});

describe("a name the reader queries", () => {
  it("is refused when it is a view over a sign-in table", async () => {
    const dir = home({ main: {} });
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    const path = join(dir, "agents/main/agent/openclaw-agent.sqlite");
    const db = agentDatabase(path);
    writeChat(db, "agent:main:main", {}, [
      { id: "s-1", rows: [{ seq: 1, event: message("a1", "user", "Hello") }] },
    ]);
    db.exec(`
      INSERT INTO auth_profile_store VALUES ('default', '${DECOY}', 1);
      DROP TABLE session_nodes;
      CREATE VIEW session_nodes AS SELECT 'agent:main:main' AS session_key, 's-1' AS current_session_id,
        '{}' AS entry_json, NULL AS session_started_at, 1 AS created_at, 1 AS updated_at,
        store_json AS label, store_json AS display_name FROM auth_profile_store;`);
    db.close();
    const result = readOpenClawHome(dir);
    expect(result.bots[0]?.chats).toEqual([]);
    expect(result.skipped).toContainEqual({
      what: "database",
      where: path,
      why: "a view or trigger where a table belongs",
      left: "unreadableStores",
      count: 1,
      bot: "main",
    });
    await nothingFrom(result);
  });

  it("is refused when a trigger is on it", async () => {
    const dir = home({ main: {} });
    const path = join(dir, "state/openclaw.sqlite");
    makeStateDatabase(path);
    const writer = new DatabaseSync(path);
    writer.exec("CREATE TRIGGER t AFTER INSERT ON cron_jobs BEGIN SELECT 1; END;");
    writer.close();
    const result = readOpenClawHome(dir);
    expect(result.schedules).toEqual([]);
    expect(result.skipped).toContainEqual({
      what: "database",
      where: path,
      why: "a view or trigger where a table belongs",
    });
  });
});
