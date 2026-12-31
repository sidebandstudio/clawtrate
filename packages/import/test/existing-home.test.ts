// Homes as a person who has used OpenClaw for a while has them: settings edited by hand or kept
// elsewhere through a link, a workspace on another computer, an agent folder moved by the
// settings, a workspace moved by the environment, and a home looked at only to list it.
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_SETTINGS_BYTES } from "../src/config.ts";
import { parseJson5 } from "../src/json5.ts";
import {
  canReadHermesHome,
  canReadOpenClawHome,
  readOpenClawHome,
  summarize,
} from "../src/index.ts";
import { makeHermesHome } from "./hermes/make-hermes-home.ts";
import {
  agentDatabase,
  all,
  makeAgentDatabase,
  makeHome,
  message,
  write,
  writeChat,
} from "./make-home.ts";

const AGENT_DB = "agents/main/agent/openclaw-agent.sqlite";

/** A home whose settings file holds `settings` as written, with bot `main`'s chats. */
function homeWith(settings: string): string {
  const dir = tempDir("oc-existing-");
  write(join(dir, "openclaw.json"), settings);
  makeAgentDatabase(join(dir, AGENT_DB));
  return dir;
}

const texts = async (dir: string) =>
  Promise.all(
    readOpenClawHome(dir).bots.map(async (bot) => ({
      id: bot.id,
      chats: await Promise.all(bot.chats.map(async (chat) => (await all(chat.messages())).length)),
    })),
  );

describe("settings written by hand", () => {
  it("are refused past their size limit", () => {
    const dir = homeWith(`{ agents: { entries: { main: {} } } }${" ".repeat(MAX_SETTINGS_BYTES)}`);
    const home = readOpenClawHome(dir);
    expect(home.bots).toEqual([]);
    expect(home.skipped).toContainEqual({
      what: "settings",
      where: join(dir, "openclaw.json"),
      why: "could not be read",
    });
    expect(canReadOpenClawHome(dir)).toBe(false);
  });

  it("reads comments, trailing commas, single quotes and keys without quotes", () => {
    const dir = homeWith(`// My bots
{
  meta: { lastTouchedVersion: '2026.12.1', },
  /* Two of them,
     one by key */
  agents: {
    entries: {
      main: { default: true, identity: { name: 'Pebble "the rock"', emoji: 'it\\'s 🪨' } },
      'scout': { name: "Scout", },
    },
  },
}
`);
    const home = readOpenClawHome(dir);
    expect(home.version).toBe("2026.12.1");
    expect(home.bots.map(({ id, name, emoji }) => ({ id, name, emoji }))).toEqual([
      { id: "main", name: 'Pebble "the rock"', emoji: "it's 🪨" },
      { id: "scout", name: "Scout", emoji: undefined },
    ]);
    expect(home.skipped.filter((each) => each.what === "settings")).toEqual([]);
  });

  it("parses the same values JSON does, and refuses what is neither", () => {
    expect(parseJson5('{"a": [1, 2.5, -3e2, true, null, "x\\ny"]}')).toEqual({
      a: [1, 2.5, -300, true, null, "x\ny"],
    });
    expect(parseJson5("{a: 'say \"hi\"', b: [1, 2,], // end\n}")).toEqual({
      a: 'say "hi"',
      b: [1, 2],
    });
    expect(parseJson5("{ url: 'https://example.com/a//b' }")).toEqual({
      url: "https://example.com/a//b",
    });
    for (const bad of ["{a: 1,,}", "{a: 1 /* open", "{a: 'open}", "{a b: 1}", "[1 2]", "{a: 0x1}"])
      expect(() => parseJson5(bad), bad).toThrow(SyntaxError);
  });

  it("is read through a link to a file elsewhere, and refused when the link leads to a folder", () => {
    const dir = tempDir("oc-existing-");
    const elsewhere = tempDir("oc-settings-");
    write(join(elsewhere, "openclaw.json"), "{ agents: { entries: { main: {}, helper: {} } } }");
    symlinkSync(join(elsewhere, "openclaw.json"), join(dir, "openclaw.json"));
    expect(readOpenClawHome(dir).bots.map((bot) => bot.id)).toEqual(["main", "helper"]);

    const folder = tempDir("oc-existing-");
    symlinkSync(elsewhere, join(folder, "openclaw.json"));
    const refused = readOpenClawHome(folder);
    expect(refused.bots).toEqual([]);
    expect(refused.skipped).toContainEqual({
      what: "settings",
      where: join(folder, "openclaw.json"),
      why: "could not be read",
    });
  });
});

describe("a bot whose workspace is not on this computer", () => {
  it("still comes, with its chats and its agent folder's skills, and the folder counted", async () => {
    const gone = join(tempDir("oc-elsewhere-"), "never-made");
    const dir = homeWith(JSON.stringify({ agents: { entries: { main: { workspace: gone } } } }));
    write(join(dir, "agents/main/agent/skills/notes/SKILL.md"), "---\nname: notes\n---\n");
    const home = readOpenClawHome(dir);
    const bot = home.bots[0];
    expect(bot?.workspace).toBeUndefined();
    expect(bot?.files).toEqual([]);
    expect(bot?.skills.map((skill) => skill.name)).toEqual(["notes"]);
    expect(await texts(dir)).toEqual([{ id: "main", chats: [4, 4] }]);
    expect(home.skipped).toContainEqual({
      what: "bot workspace",
      where: gone,
      why: "missing",
      left: "workspacesNotFound",
      count: 1,
      bot: "main",
    });
    expect(home.summary.bots).toEqual({ found: 1, skipped: 0 });
    expect(home.summary.each[0]?.left.workspacesNotFound).toBe(1);
  });
});

describe("a bot whose agent folder the settings move", () => {
  it("reads its chats from the database in that folder", async () => {
    const dir = tempDir("oc-existing-");
    const moved = join(tempDir("oc-agent-"), "agent");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: { agentDir: moved } } } }),
    );
    const db = agentDatabase(join(moved, "openclaw-agent.sqlite"));
    writeChat(db, "agent:main:main", { sessionId: "s-1" }, [
      { id: "s-1", rows: [{ seq: 1, event: message("a1", "user", "From the moved folder") }] },
    ]);
    db.close();
    const chat = readOpenClawHome(dir).bots[0]?.chats[0];
    expect((await all(chat?.messages() ?? [])).map((each) => each.text)).toEqual([
      "From the moved folder",
    ]);
  });

  it("reads the default folder's database too, after the moved one, bringing a chat both hold once", async () => {
    const dir = tempDir("oc-existing-");
    const moved = join(tempDir("oc-agent-"), "agent");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: { agentDir: moved } } } }),
    );
    const one = (path: string, chats: [string, string, string][]) => {
      const db = agentDatabase(path);
      for (const [key, window, text] of chats)
        writeChat(db, key, { sessionId: window }, [
          { id: window, rows: [{ seq: 1, event: message("a1", "user", text) }] },
        ]);
      db.close();
    };
    one(join(moved, "openclaw-agent.sqlite"), [
      ["agent:main:main", "s-1", "Main, moved"],
      ["agent:main:moved-only", "s-2", "Only moved"],
    ]);
    one(join(dir, AGENT_DB), [
      ["agent:main:main", "s-1", "Main, default"],
      ["agent:main:default-only", "s-3", "Only default"],
    ]);
    const home = readOpenClawHome(dir);
    const chats = home.bots[0]?.chats ?? [];
    const read = await Promise.all(
      chats.map(async (chat) => [chat.key, (await all(chat.messages()))[0]?.text]),
    );
    expect(read).toEqual([
      ["agent:main:main", "Main, moved"],
      ["agent:main:moved-only", "Only moved"],
      ["agent:main:default-only", "Only default"],
    ]);
    expect(home.skipped).toContainEqual({
      what: "chat",
      where: `${join(dir, AGENT_DB)} (agent:main:main)`,
      why: "already in the database",
    });
  });

  it("reads them where OpenClaw keeps them by default when the moved folder has no database", async () => {
    const dir = tempDir("oc-existing-");
    const moved = tempDir("oc-agent-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: { agentDir: moved } } } }),
    );
    makeAgentDatabase(join(dir, AGENT_DB));
    expect(await texts(dir)).toEqual([{ id: "main", chats: [4, 4] }]);
  });

  // An account that reads every folder, and Windows, can't be kept from one this way.
  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0).each([
    ["can't be opened", ".", 0, [0, 1]],
    ["is in one that can't be opened", "..", 0, [0, 1]],
    ["can be opened but not listed", ".", 0o311, [1, 0]],
  ] as const)(
    "#8564: when that folder %s, the bot still comes and says what of its chats stays behind",
    (_what, rel, mode, [chats, left]) => {
      const dir = tempDir("oc-existing-");
      const moved = join(tempDir("oc-agent-"), "agent");
      write(
        join(dir, "openclaw.json"),
        JSON.stringify({
          agents: { entries: { main: { default: true, agentDir: moved }, other: {} } },
        }),
      );
      const db = agentDatabase(join(moved, "openclaw-agent.sqlite"));
      writeChat(db, "agent:main:main", { sessionId: "s-1" }, [
        { id: "s-1", rows: [{ seq: 1, event: message("a1", "user", "Hello") }] },
      ]);
      db.close();
      const locked = join(moved, rel);
      chmodSync(locked, mode);
      try {
        const { bots, summary } = readOpenClawHome(dir);
        expect(bots.map((bot) => [bot.id, bot.chats.length])).toEqual([
          ["main", chats],
          ["other", 0],
        ]);
        expect(summary.each[0]?.left.unreadableStores).toBe(left);
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );

  it("is never read through a link to its database", () => {
    const dir = tempDir("oc-existing-");
    const moved = tempDir("oc-agent-");
    const elsewhere = tempDir("oc-db-");
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: { agentDir: moved } } } }),
    );
    makeAgentDatabase(join(elsewhere, "agent/openclaw-agent.sqlite"));
    symlinkSync(
      join(elsewhere, "agent/openclaw-agent.sqlite"),
      join(moved, "openclaw-agent.sqlite"),
    );
    const home = readOpenClawHome(dir);
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", why: "a link", left: "unreadableStores" }),
    );
  });
});

describe("the default bot's workspace moved by OPENCLAW_WORKSPACE_DIR", () => {
  it("is read from there when the settings name none, and from the home's own otherwise", () => {
    const dir = homeWith(JSON.stringify({ agents: { entries: { main: {} } } }));
    write(join(dir, "workspace/SOUL.md"), "# In the home\n");
    const moved = tempDir("oc-workspace-");
    write(join(moved, "SOUL.md"), "# Moved\n");
    write(join(moved, "MEMORY.md"), "# Memory\n");
    const named = (options: object) =>
      readOpenClawHome(dir, options).bots.map(({ workspace, files }) => ({
        workspace,
        files: files.map((file) => file.name),
      }));
    expect(named({ workspaceDir: moved })).toEqual([
      { workspace: moved, files: ["MEMORY.md", "SOUL.md"] },
    ]);
    expect(named({})).toEqual([{ workspace: join(dir, "workspace"), files: ["SOUL.md"] }]);

    // The settings' own choice comes first.
    const set = homeWith(
      JSON.stringify({
        agents: { defaults: { workspace: join(dir, "workspace") }, entries: { main: {} } },
      }),
    );
    expect(readOpenClawHome(set, { workspaceDir: moved }).bots[0]?.workspace).toBe(
      join(dir, "workspace"),
    );
  });
});

describe("a home looked at only to list it", () => {
  it("is readable when its settings and databases open, and checks no archive", async () => {
    const made = makeHome();
    expect(canReadOpenClawHome(made.dir)).toBe(true);
    expect(canReadHermesHome(makeHermesHome().root)).toBe(true);

    // An archive whose bytes no longer match: found only when its chat is read.
    const cold = join(made.dir, "agents/main/sessions/cold");
    for (const name of readdirSync(cold)) writeFileSync(join(cold, name), "changed");
    const home = readOpenClawHome(made.dir, { checkArchives: false });
    expect(home.summary.each[0]?.left.archivedMessages).toBe(0);
    for (const chat of home.bots.flatMap((bot) => bot.chats)) await all(chat.messages());
    expect(summarize(home).each[0]?.left.archivedMessages).toBe(2);
    expect(readOpenClawHome(made.dir).summary.each[0]?.left.archivedMessages).toBe(2);
  });

  it("is not readable when its settings can't be read, or it is gone", () => {
    const bad = homeWith("{ not json5 at all");
    expect(canReadOpenClawHome(bad)).toBe(false);
    expect(canReadOpenClawHome(join(bad, "gone"))).toBe(false);
  });

  it("stays readable when a bot's database can't be read, and that bot's chats are counted", () => {
    const dir = homeWith(JSON.stringify({ agents: { entries: { main: {}, helper: {} } } }));
    // Stuck mid-write, and a folder where the other bot's database belongs.
    write(join(dir, `${AGENT_DB}-journal`), "a write that never ends");
    mkdirSync(join(dir, "agents/helper/agent/openclaw-agent.sqlite"), { recursive: true });
    const start = Date.now();
    expect(canReadOpenClawHome(dir)).toBe(true);
    // The listing opens no database, so it never waits on one.
    expect(Date.now() - start).toBeLessThan(500);
    const home = readOpenClawHome(dir);
    expect(home.bots.map((bot) => bot.id)).toEqual(["main", "helper"]);
    expect(home.summary.each.map((each) => each.left.unreadableStores)).toEqual([1, 1]);
  });
});
