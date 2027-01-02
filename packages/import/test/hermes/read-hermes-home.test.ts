import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  findHermesHomes,
  readHermesHome,
  summarize,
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
import { all } from "../make-home.ts";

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
  it("brings back every profile with its name, picture, files and skills, and marks the active one", async () => {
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
    expect(root?.skills.map(({ name, from, description }) => [name, from, description])).toEqual([
      ["brew", "profile", "Makes coffee"],
    ]);
    expect(why(home, "skills/house/tidy")).toEqual(["turned off in Hermes"]);
    expect(why(home, "skills/_org")).toEqual(["an organisation's skills"]);
    expect(why(home, "skills/linked")).toEqual(["a link"]);
    expect(why(home, resolve("/opt/team-skills"))).toEqual(["outside the home"]);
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
      { id: "default", files: 4, skills: 1, schedules: 3, chats: 3 },
      { id: "coder", files: 1, skills: 0, schedules: 1, chats: 0 },
      { id: "writer", files: 1, skills: 0, schedules: 0, chats: 0 },
    ]);
  });

  it("brings back the three kinds of schedule from both shapes of jobs.json, and skips a script job", async () => {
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

  it("brings back plain and JSON-marked messages in order, a page at a time, as Hermes shows them", async () => {
    const made = makeHermesHome();
    const [plain, tools] = readHermesHome(made.dir).bots[0]?.chats ?? [];
    expect(plain).toMatchObject({
      key: "s-plain",
      title: "Long chat",
      startedAt: 1_764_500_000_000,
      endedAt: 1_764_500_900_000,
      origin: { source: "cli" },
    });
    const lines = await all(plain?.messages() ?? []);
    expect(lines.map((each) => each.text)).toEqual(
      Array.from({ length: 250 }, (_, n) => `line ${n}`),
    );
    expect(lines[1]).toMatchObject({ role: "assistant", at: 1_764_500_001_000 });

    expect(tools).toMatchObject({
      key: "s-tools",
      origin: { source: "telegram", chatType: "dm" },
      archived: true,
    });
    const messages = await all(tools?.messages() ?? []);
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

  it("shows a compacted chat's tool result once, in display order, with its call kept in the tail", async () => {
    const made = makeHermesHome();
    const compacted = readHermesHome(made.dir).bots[0]?.chats[2];
    expect(compacted?.key).toBe("s-compact");
    const messages = await all(compacted?.messages() ?? []);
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

  it("returns nothing from a decoy and leaves the home byte-for-byte unchanged", async () => {
    const made = makeHermesHome();
    const before = treeHash(made.root);
    const home = readHermesHome(made.dir);
    const messages = (
      await Promise.all(home.bots.flatMap((bot) => bot.chats.map((chat) => all(chat.messages()))))
    ).flat();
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

  it("skips a state.db written by a newer Hermes, and one where messages is a view", async () => {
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
  it("looks only where the caller's home and settings say", async () => {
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
      { dir: join(home, "elsewhere"), from: "hermes-home", profile: "work" },
      { dir: join(home, "Local/hermes"), from: "local-app-data" },
      { dir: join(home, ".hermes"), from: "default" },
    ]);
    // A profile that is not there gives nothing, not the folder above it.
    expect(findHermesHomes({ home, env: { HERMES_HOME: "elsewhere/profiles/gone" } })).toEqual([
      { dir: join(home, ".hermes"), from: "default" },
    ]);
  });

  it("marks the profile HERMES_HOME names active, whatever active_profile says", async () => {
    const made = makeHermesHome();
    const [candidate] = findHermesHomes({
      home: made.root,
      env: { HERMES_HOME: join(made.dir, "profiles/coder") },
    });
    expect(candidate).toEqual({ dir: made.dir, from: "hermes-home", profile: "coder" });
    const home = readHermesHome(made.dir, { activeProfile: candidate?.profile ?? "missing" });
    expect(home.bots.filter((bot) => bot.active).map((bot) => bot.id)).toEqual(["coder"]);
  });
});

describe("a one-off job that already ran", () => {
  it("#9428: a job set to run a number of times stays there, and one with skills names them", () => {
    const dir = tempDir("hermes-limits-");
    const job = (name: string, more: object) => ({
      ...{ id: name, name, prompt: "Ask how the knee is.", ...more },
      schedule: { kind: "interval", minutes: 60 },
    });
    write(
      join(dir, "cron/jobs.json"),
      JSON.stringify({
        jobs: [
          job("five", { repeat: { times: 5, completed: 3 } }),
          job("ever", { repeat: { times: null, completed: 4 }, skills: [] }),
          job("coffee", { skills: ["brew"], skill: "brew" }),
          job("both", { skills: ["brew", "milk"] }),
          job("older", { skill: "brew" }),
          {
            ...job("once", { repeat: { times: 1, completed: 0 } }),
            schedule: { kind: "once", run_at: "2099-01-01T09:00:00+00:00" },
          },
        ],
      }),
    );
    const home = readHermesHome(dir);
    expect(home.schedules.map(({ name, message }) => [name, message])).toEqual([
      ["ever", "Ask how the knee is."],
      ["coffee", "Use the brew skill.\n\nAsk how the knee is."],
      ["both", "Use the brew, milk skills.\n\nAsk how the knee is."],
      ["older", "Use the brew skill.\n\nAsk how the knee is."],
      ["once", "Ask how the knee is."],
    ]);
    expect(why(home, "jobs.json (five)")).toEqual(["set to run a number of times"]);
  });

  it("comes back finished and off, so it never runs again", async () => {
    const dir = tempDir("hermes-jobs-");
    const once = (run_at: string) => ({ kind: "once", run_at });
    const job = (id: string, extra: object) => ({
      id,
      name: id,
      prompt: "Hello",
      enabled: true,
      ...extra,
    });
    write(
      join(dir, "cron/jobs.json"),
      JSON.stringify({
        jobs: [
          job("completed", { schedule: once("2099-01-01T09:00:00+00:00"), state: "completed" }),
          job("failed", { schedule: once("2099-01-01T09:00:00+00:00"), state: "error" }),
          job("ran", {
            schedule: once("2020-01-01T09:00:00+00:00"),
            last_run_at: "2020-01-01T09:00:05+00:00",
          }),
          job("waiting", { schedule: once("2099-01-01T09:00:00+00:00") }),
          job("recurring", { schedule: { kind: "interval", minutes: 5 }, state: "error" }),
        ],
      }),
    );
    expect(
      readHermesHome(dir).schedules.map(({ name, enabled, finished }) => [name, enabled, finished]),
    ).toEqual([
      ["completed", false, true],
      ["failed", false, true],
      ["ran", false, true],
      ["waiting", true, undefined],
      ["recurring", true, undefined],
    ]);
  });
});

describe("the time zone a routine runs in", () => {
  it("#8566: is the job's own, else the one the profile's settings name, when there is such a zone", () => {
    const dir = tempDir("hermes-zone-");
    const daily = (id: string, extra: object = {}) => ({
      id,
      prompt: "Good morning",
      schedule: { kind: "cron", expr: "0 8 * * *" },
      ...extra,
    });
    const jobs = JSON.stringify([daily("own", { timezone: "Asia/Tokyo" }), daily("plain")]);
    write(join(dir, "cron/jobs.json"), jobs);
    write(join(dir, "config.yaml"), "timezone: America/New_York\n");
    write(join(dir, "profiles/other/cron/jobs.json"), jobs);
    write(join(dir, "profiles/other/config.yaml"), "timezone: Mars/Base\n");
    const zones = readHermesHome(dir).schedules.map(({ when }) => "tz" in when && when.tz);
    expect(zones).toEqual(["Asia/Tokyo", "America/New_York", "Asia/Tokyo", false]);
  });
});

describe("what a Hermes bot leaves behind", () => {
  const leftOf = (dir: string) =>
    summarize(readHermesHome(dir)).each.map(({ id, left }) => [
      id,
      Object.fromEntries(Object.entries(left).filter(([, count]) => count > 0)),
    ]);

  it("#8565: is counted for its bot: linked notes and skills, routines that don't run here", () => {
    const made = makeHermesHome();
    const notes = join(made.root, "notes.md");
    write(notes, "Likes tea.\n");
    rmSync(join(made.writer, "memories/MEMORY.md"));
    symlinkSync(notes, join(made.writer, "memories/MEMORY.md"));
    expect(leftOf(made.dir)).toEqual([
      ["default", { scheduleKinds: 1, linkedFiles: 1, skillsOff: 1, skillFolders: 1 }],
      ["coder", { linkedFiles: 1 }],
      ["writer", { linkedFiles: 1 }],
    ]);
  });

  it("#8737: names each folder of skills outside the profile, and none whose skills came over", () => {
    const made = makeHermesHome();
    const own = join(made.dir, "skills");
    const dirs = ["skills", "./skills/house", own, "../team", "~/team-skills", "skills-shared"];
    write(join(made.dir, "config.yaml"), `skills:\n  external_dirs: ${JSON.stringify(dirs)}\n`);
    const folders = readHermesHome(made.dir).skipped.filter(({ left }) => left === "skillFolders");
    expect(folders.map(({ where }) => where)).toEqual([
      join(made.root, "team"),
      join(homedir(), "team-skills"),
      join(made.dir, "skills-shared"),
    ]);
  });

  it("#8565: is counted for its bot: a folder of skills that is a link", () => {
    const made = makeHermesHome();
    const skills = join(made.dir, "skills");
    renameSync(skills, join(made.root, "skills"));
    symlinkSync(join(made.root, "skills"), skills);
    expect(leftOf(made.dir)[0]).toEqual([
      "default",
      { scheduleKinds: 1, linkedFiles: 1, skillFolders: 1 },
    ]);
    expect(readHermesHome(made.dir).bots[0]?.skills).toEqual([]);
  });

  it("#8565: is counted for its bot: chats and routines that couldn't be read", () => {
    const made = makeHermesHome();
    rmSync(join(made.dir, "state.db"));
    makeStateDatabase(join(made.dir, "state.db"), 36);
    write(join(made.coder, "state.db"), "not a database");
    write(join(made.coder, "cron/jobs.json"), '{"jobs": [');
    expect(leftOf(made.dir)).toEqual([
      [
        "default",
        { storesFromNewer: 1, scheduleKinds: 1, linkedFiles: 1, skillsOff: 1, skillFolders: 1 },
      ],
      ["coder", { unreadableStores: 1, linkedFiles: 1, unreadableSchedules: 1 }],
      ["writer", {}],
    ]);
  });
});

describe("a file built to make the reader hang or throw", () => {
  /** Nine levels, each a list of nine aliases of the one before: billions of names once expanded. */
  const aliasBomb = (key: string) => {
    const lines = ['a0: &a0 ["x"]'];
    for (let n = 1; n < 9; n += 1)
      lines.push(`a${n}: &a${n} [${Array.from({ length: 9 }, () => `*a${n - 1}`).join(", ")}]`);
    return `${lines.join("\n")}\n${key}: [*a8, *a8, *a8, *a8, *a8, *a8, *a8, *a8, *a8]\n`;
  };

  it("is skipped, quickly, and nothing it holds is thrown", async () => {
    const dir = tempDir("hermes-hostile-");
    write(join(dir, "profile.yaml"), aliasBomb("previous_names"));
    write(join(dir, "config.yaml"), `skills:\n${aliasBomb("disabled").replace(/^/gm, "  ")}`);
    write(join(dir, "profiles/odd/profile.yaml"), "previous_names: [helper, {toString: 123}, 7]\n");
    write(join(dir, "profiles/odd/config.yaml"), "skills:\n  external_dirs: [{toString: 123}]\n");
    const db = hermesDatabase(join(dir, "state.db"), 35);
    db.exec(`INSERT INTO sessions (id, source, started_at) VALUES ('s', 'cli', 1);
      INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, timestamp)
      VALUES ('s', 'assistant', '', '[{"id": {"toString": 1}, "function": {"name": {"toString": 1}}}]', NULL, 1);`);
    db.close();
    const started = performance.now();
    const home = readHermesHome(dir);
    const messages = (
      await Promise.all(home.bots.flatMap((bot) => bot.chats.map((chat) => all(chat.messages()))))
    ).flat();
    expect(performance.now() - started).toBeLessThan(500);
    expect(why(home, join(dir, "profile.yaml"))).toEqual(["could not be read"]);
    expect(why(home, join(dir, "config.yaml"))).toEqual(["could not be read"]);
    expect(home.bots[1]?.previousNames).toEqual(["helper"]);
    expect(home.skipped).toContainEqual({
      what: "2 entries of previous_names",
      where: join(dir, "profiles/odd/profile.yaml"),
      why: "not a name",
    });
    expect(home.skipped).toContainEqual({
      what: "1 entry of skills.external_dirs",
      where: join(dir, "profiles/odd/config.yaml"),
      why: "not a name",
    });
    expect(messages[0]?.toolCalls).toEqual([{ id: "", name: "", arguments: {} }]);
  });
});

describe("what holds sign-ins in a profile", () => {
  it("is reported as never opened, in any letter case, with the copies Hermes leaves beside it", async () => {
    const dir = tempDir("hermes-stores-");
    const stores = [
      "AUTH.JSON",
      ".Env.bak-1",
      "config.yaml.bak-20261201t101010z",
      "gateway-connections.json",
      "gateway-connection-tokens.json.corrupt-1",
      "bws_cache.json",
      "feishu_comment_pairing.json",
      "google_chat_user_tokens",
    ];
    for (const name of stores) write(join(dir, name), "placeholder\n");
    for (const name of [".ssh", "state-snapshots", "Platforms", "backups"])
      write(join(dir, name, "placeholder"), "placeholder\n");
    write(join(dir, "config.yaml.bak-my-note"), "placeholder\n");
    const home = readHermesHome(dir);
    for (const name of [...stores, ".ssh", "state-snapshots", "Platforms", "backups"])
      expect(why(home, `/${name}`)).toEqual(["holds sign-ins or keys; never opened"]);
    expect(why(home, "/config.yaml.bak-my-note")).toEqual(["not brought over"]);
  });
});
