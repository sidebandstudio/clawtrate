import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  findHermesHomes,
  readHermesHome,
  summarizeHermesHome,
  type OpenClawHome,
} from "../../src/index.ts";
import {
  DECOY,
  hermesDatabase,
  makeHermesHome,
  makeStateDatabase,
  write,
} from "./make-hermes-home.ts";

/** Every entry under `dir` with its kind and, for a file, its bytes' hash; a link with its target. */
function treeHash(dir: string): string[] {
  const out: string[] = [];
  const walk = (path: string) => {
    for (const name of readdirSync(path).sort()) {
      const each = join(path, name);
      const stat = lstatSync(each);
      if (stat.isSymbolicLink()) out.push(`${each} -> ${readlinkSync(each)}`);
      else if (stat.isDirectory()) {
        out.push(`${each}/`);
        walk(each);
      } else out.push(`${each} ${createHash("sha256").update(readFileSync(each)).digest("hex")}`);
    }
  };
  walk(dir);
  return out;
}

const why = (home: OpenClawHome, where: string) =>
  home.skipped.filter((each) => each.where.endsWith(where)).map((each) => each.why);

describe("reading a Hermes home", () => {
  it("brings back every profile with its name, picture, files and skills, and marks the active one", () => {
    const made = makeHermesHome();
    const home = readHermesHome(made.dir);
    expect(home.bots.map(({ id, name, active }) => [id, name, active])).toEqual([
      ["default", "Atlas", false],
      ["coder", "Coder Bot", false],
      ["writer", "writer", true],
    ]);
    const [root, coder, writer] = home.bots;
    expect(root?.picture).toEqual({ kind: "file", path: join(made.dir, "assets/avatar.png") });
    expect(root?.files.map(({ name, path }) => [name, path])).toEqual([
      ["SOUL.md", join(made.dir, "SOUL.md")],
      ["AGENTS.md", join(made.dir, "AGENTS.md")],
      ["MEMORY.md", join(made.dir, "memories/MEMORY.md")],
      ["USER.md", join(made.dir, "memories/USER.md")],
    ]);
    expect(root?.files[0]).toMatchObject({
      size: 7,
      sha256: createHash("sha256").update("# Soul\n").digest("hex"),
    });
    expect(
      root?.skills.map(({ name, from, description, disabled }) => [
        name,
        from,
        description,
        disabled,
      ]),
    ).toEqual([
      ["brew", "profile", "Makes coffee", undefined],
      ["tidy", "profile", "Tidies up", true],
    ]);
    expect(why(home, "skills/_org")).toEqual(["an organisation's skills"]);
    expect(why(home, "skills/linked")).toEqual(["a link"]);
    expect(why(home, ".hermes/config.yaml")).toEqual(["outside the home"]);
    for (const name of ["CLAUDE.md", "todo.json", "memory_store.db"]) {
      expect(why(home, `.hermes/${name}`)).toEqual(["not brought over"]);
    }
    expect(why(home, "cron/output")).toEqual(["a folder that is never read"]);

    expect(coder?.picture).toEqual({ kind: "file", path: join(made.coder, "assets/avatar.webp") });
    expect(coder?.previousNames).toEqual(["helper"]);
    expect(coder?.files.map((each) => each.name)).toEqual(["SOUL.md"]);
    expect(why(home, "coder/AGENTS.md")).toEqual(["a link"]);
    expect(writer?.files.map((each) => each.name)).toEqual(["MEMORY.md"]);
    expect(writer?.picture).toBeUndefined();

    expect(summarizeHermesHome(home).bots).toEqual([
      { id: "default", files: 4, skills: 2, schedules: 3, chats: 3 },
      { id: "coder", files: 1, skills: 0, schedules: 1, chats: 0 },
      { id: "writer", files: 1, skills: 0, schedules: 0, chats: 0 },
    ]);
  });

  it("brings back the three kinds of schedule from both shapes of jobs.json, and skips a script job", () => {
    const made = makeHermesHome();
    const home = readHermesHome(made.dir);
    expect(
      home.schedules.map(({ source, agentId, name, enabled, when, message }) => ({
        job: source.job,
        agentId,
        name,
        enabled,
        when,
        message,
      })),
    ).toEqual([
      {
        job: "j-once",
        agentId: "default",
        name: "Presents",
        enabled: true,
        when: { kind: "at", at: "2026-12-24T09:00:00+00:00" },
        message: "Presents, please",
      },
      {
        job: "j-interval",
        agentId: "default",
        name: "Inbox",
        enabled: true,
        when: { kind: "every", everyMs: 1_800_000 },
        message: "Inbox, please",
      },
      {
        job: "j-cron",
        agentId: "default",
        name: "Brief",
        enabled: false,
        when: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
        message: "Brief, please",
      },
      {
        job: "j-coder",
        agentId: "coder",
        name: "Review",
        enabled: true,
        when: { kind: "every", everyMs: 3_600_000 },
        message: "Review the PRs",
      },
    ]);
    expect(why(home, "jobs.json (Backup)")).toEqual(["job kind script"]);
  });

  it("brings back plain and JSON-marked messages in order, a page at a time, as Hermes shows them", () => {
    const made = makeHermesHome();
    const [plain, tools] = readHermesHome(made.dir).bots[0]?.chats ?? [];
    expect(plain).toMatchObject({
      key: "s-plain",
      title: "Long chat",
      startedAt: 1_764_500_000_000,
      endedAt: 1_764_500_900_000,
      origin: { source: "cli" },
    });
    const lines = [...(plain?.messages() ?? [])];
    expect(lines.map((each) => each.text)).toEqual(
      Array.from({ length: 250 }, (_, n) => `line ${n}`),
    );
    expect(lines[1]).toMatchObject({ role: "assistant", at: 1_764_500_001_000 });

    expect(tools).toMatchObject({
      key: "s-tools",
      origin: { source: "telegram", chatType: "dm" },
      archived: true,
    });
    const messages = [...(tools?.messages() ?? [])];
    expect(
      messages.map(({ role, text, toolCalls, toolResult }) => ({
        role,
        text,
        toolCalls,
        toolResult,
      })),
    ).toEqual([
      { role: "user", text: "old question", toolCalls: [], toolResult: undefined },
      { role: "user", text: "Will it rain?", toolCalls: [], toolResult: undefined },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ id: "call-1", name: "weather", arguments: { city: "Oslo" } }],
        toolResult: undefined,
      },
      {
        role: "toolResult",
        text: "Rain at noon",
        toolCalls: [],
        toolResult: { toolCallId: "call-1", toolName: "weather", isError: false },
      },
      { role: "assistant", text: "Take an umbrella.", toolCalls: [], toolResult: undefined },
    ]);
    expect(messages[1]?.skipped).toEqual([{ what: "picture", count: 1 }]);
    expect(tools?.skipped).toEqual([
      {
        what: "2 messages",
        where: `${join(made.dir, "state.db")} (s-tools)`,
        why: "not shown in Hermes",
      },
    ]);
  });

  it("shows a compacted chat's tool result once, in display order, with its call kept in the tail", () => {
    const made = makeHermesHome();
    const compacted = readHermesHome(made.dir).bots[0]?.chats[2];
    expect(compacted?.key).toBe("s-compact");
    const messages = [...(compacted?.messages() ?? [])];
    expect(messages.map(({ role, text, toolCalls }) => [role, text, toolCalls.length])).toEqual([
      ["user", "Sunny tomorrow?", 0],
      ["assistant", "Checking.", 1],
      ["toolResult", "Sunny", 0],
      ["assistant", "Enjoy the sun.", 0],
    ]);
    expect(compacted?.skipped).toEqual([
      {
        what: "2 messages",
        where: `${join(made.dir, "state.db")} (s-compact)`,
        why: "not shown in Hermes",
      },
    ]);
  });

  it("returns nothing from a decoy and leaves the home byte-for-byte unchanged", () => {
    const made = makeHermesHome();
    const before = treeHash(made.root);
    const home = readHermesHome(made.dir);
    const messages = home.bots.flatMap((bot) => bot.chats.flatMap((chat) => [...chat.messages()]));
    const everything = JSON.stringify({ home, messages, chats: home.bots.map((bot) => bot.chats) });
    expect(everything).not.toContain(DECOY);
    expect(treeHash(made.root)).toEqual(before);
    for (const name of [
      ".env",
      "auth.json",
      "auth.json.bak",
      "google_token.json",
      "mcp-tokens",
      "home",
    ]) {
      expect(why(home, `.hermes/${name}`)).toEqual(["holds sign-ins or keys; never opened"]);
    }
    expect(why(home, "coder/.env")).toEqual(["holds sign-ins or keys; never opened"]);
    expect(why(home, ".hermes/logs")).toEqual(["a folder that is never read"]);
  });

  it("skips a state.db written by a newer Hermes, and one where messages is a view", () => {
    const made = makeHermesHome();
    rmSync(join(made.dir, "state.db"));
    makeStateDatabase(join(made.dir, "state.db"), 36);
    const viewed = hermesDatabase(
      join(made.coder, "state.db"),
      35,
      `CREATE TABLE schema_version (version INTEGER NOT NULL);
       CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL);
       CREATE TABLE stored (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
       CREATE VIEW messages AS SELECT * FROM stored;`,
    );
    viewed.close();
    const home = readHermesHome(made.dir);
    expect(home.bots.flatMap((bot) => bot.chats)).toEqual([]);
    expect(why(home, ".hermes/state.db")).toEqual(["written by a newer Hermes"]);
    expect(why(home, "coder/state.db")).toEqual(["a view or trigger where a table belongs"]);
  });
});

describe("finding Hermes homes", () => {
  it("looks only where the caller's home and settings say", () => {
    const home = tempDir("hermes-find-");
    mkdirSync(join(home, ".hermes"));
    write(join(home, "elsewhere/profiles/work/SOUL.md"), "# Work\n");
    mkdirSync(join(home, "Local/hermes"), { recursive: true });
    expect(findHermesHomes({ home, env: {} })).toEqual([
      { dir: join(home, ".hermes"), from: "default" },
    ]);
    expect(
      findHermesHomes({
        home,
        env: { HERMES_HOME: "elsewhere/profiles/work", LOCALAPPDATA: join(home, "Local") },
        platform: "win32",
      }),
    ).toEqual([
      { dir: join(home, "elsewhere"), from: "hermes-home" },
      { dir: join(home, "Local/hermes"), from: "local-app-data" },
      { dir: join(home, ".hermes"), from: "default" },
    ]);
  });
});
