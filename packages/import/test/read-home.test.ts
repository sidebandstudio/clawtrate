import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { findOpenClawHomes, readOpenClawHome, type OpenClawHome } from "../src/index.ts";
import { DECOY, makeAgentDatabase, makeHome, makeStateDatabase, write } from "./make-home.ts";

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

describe("reading an OpenClaw home", () => {
  it("brings back both bots with their names, pictures, files and skills", async () => {
    const made = makeHome();
    const home = readOpenClawHome(made.dir);
    expect(home.version).toBe("2026.11.13");
    const [main, research] = home.bots;
    expect(main).toMatchObject({
      id: "main",
      name: "Pebble",
      emoji: "🪨",
      workspace: made.mainWorkspace,
    });
    expect(main?.picture).toEqual({
      kind: "file",
      path: join(made.mainWorkspace, "avatars/pebble.png"),
    });
    expect(main?.files.map((each) => each.name)).toEqual([
      "AGENTS.md",
      "IDENTITY.md",
      "MEMORY.md",
      "SOUL.md",
      "USER.md",
      "memory/2026-11-30.md",
      "memory/projects/garden.md",
    ]);
    expect(main?.files[0]).toMatchObject({
      size: 12,
      sha256: createHash("sha256").update("# AGENTS.md\n").digest("hex"),
    });
    expect(main?.skills.map(({ name, from, description }) => [name, from, description])).toEqual([
      ["brew", "workspace", "Makes coffee"],
      ["notes", "project", "Keeps notes tidy"],
      ["weather", "home", "Says if it rains"],
    ]);
    expect(why(home, "openclaw/skills/brew")).toEqual(["a skill of the same name comes first"]);
    for (const name of ["BOOT.md", "HEARTBEAT.md", "DREAMS.md", "memory/.dreams"]) {
      expect(why(home, `workspace/${name}`)).toEqual(["not brought over"]);
    }
    expect(why(home, "memory/photo.jpg")).toEqual(["not Markdown"]);

    expect(research).toMatchObject({
      id: "research",
      name: "Scout",
      emoji: "🔭",
      workspace: made.researchWorkspace,
    });
    expect(research?.picture).toEqual({ kind: "url", url: "https://example.com/scout.png" });
    expect(research?.files.map((each) => each.name)).toEqual(["AGENTS.md", "IDENTITY.md"]);
    expect(research?.skills.map((each) => each.name)).toEqual(["brew", "weather"]);
    expect(research?.chats).toEqual([]);
  });

  it("brings back schedules at a time, on an interval and on a cron expression, and names the rest", async () => {
    const home = readOpenClawHome(makeHome().dir);
    expect(
      home.schedules.map(({ source, agentId, when, message }) => ({
        job: source.job,
        agentId,
        when,
        message,
      })),
    ).toEqual([
      {
        job: "j-at",
        agentId: "main",
        when: { kind: "at", at: "2026-12-24T09:00:00Z" },
        message: "Wrap the presents",
      },
      {
        job: "j-every",
        agentId: "research",
        when: { kind: "every", everyMs: 3_600_000, anchorMs: 0 },
        message: "Check the inbox",
      },
      {
        job: "j-cron",
        agentId: "main",
        when: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
        message: "Morning brief",
      },
    ]);
    const left = home.skipped
      .filter((each) => each.what === "schedule")
      .map(({ where, why: reason }) => [where.split("(")[1], reason]);
    expect(left).toEqual([
      ["Nudge)", "job kind systemEvent"],
      ["Backup)", "job kind command"],
      ["Tidy)", "job kind script"],
      ["On mail)", "schedule kind event"],
      ["Tail)", "schedule kind stream"],
    ]);
  });

  it("brings back past chats in order, plain and compressed messages alike", async () => {
    const home = readOpenClawHome(makeHome().dir);
    const [plans, telegram] = home.bots[0]?.chats ?? [];
    expect(plans).toMatchObject({
      key: "agent:main:main",
      title: "Morning plans",
      startedAt: 1,
      updatedAt: 5,
    });
    const messages = await Array.fromAsync(plans?.messages() ?? []);
    expect(messages.map(({ source, role, text }) => [source.seq, role, text])).toEqual([
      [2, "user", "What's on today?"],
      [3, "assistant", "Two meetings."],
      [4, "toolResult", "10:00 standup"],
      [5, "assistant", "Standup at ten."],
    ]);
    expect(messages[1]).toMatchObject({
      at: Date.parse("2026-11-30T10:00:03.000Z"),
      toolCalls: [{ id: "call-1", name: "calendar", arguments: { day: "today" } }],
      skipped: [{ what: "thinking", count: 1 }],
    });
    expect(messages[2]?.toolResult).toEqual({
      toolCallId: "call-1",
      toolName: "calendar",
      isError: false,
    });
    expect(messages[3]?.skipped).toEqual([{ what: "picture", count: 1 }]);

    expect(telegram).toMatchObject({ key: "agent:main:telegram:direct:42", title: "Telegram" });
    const later = (await Array.fromAsync(telegram?.messages() ?? [])).map(({ source, text }) => [
      source.session,
      source.seq,
      text,
    ]);
    expect(later).toEqual([
      ["s-b1", 1, "Old hello"],
      ["s-b1", 2, "Archived reply"],
      ["s-b2", 1, "New hello"],
      ["s-b2", 2, "Hi again"],
    ]);
    expect(telegram?.skipped).toEqual([]);
  });

  it("returns nothing from a decoy and leaves the home byte for byte as it was", async () => {
    const made = makeHome();
    const before = treeHash(made.root);
    const home = readOpenClawHome(made.dir);
    const messages = await Promise.all(
      home.bots.flatMap((bot) => bot.chats.map((chat) => Array.fromAsync(chat.messages()))),
    );
    expect(JSON.stringify([home, messages])).not.toContain(DECOY);
    expect(why(home, "workspace/secret.md")).toEqual(["a link"]);
    expect(why(home, "memory/linked.md")).toEqual(["a link"]);
    expect(treeHash(made.root)).toEqual(before);
  });

  it("makes one bot `main` without entries, and skips a database a newer OpenClaw wrote or left mid-write", async () => {
    const dir = tempDir("oc-bare-");
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({ meta: { lastTouchedVersion: "2026.12.1" } }),
    );
    write(join(dir, "workspace/SOUL.md"), "# Soul\n");
    makeStateDatabase(join(dir, "state/openclaw.sqlite"), 43);
    makeAgentDatabase(join(dir, "agents/main/agent/openclaw-agent.sqlite"));
    write(join(dir, "agents/main/agent/openclaw-agent.sqlite-wal"), "frames");
    const home = readOpenClawHome(dir);
    expect(
      home.bots.map(({ id, name, workspace, chats }) => ({ id, name, workspace, chats })),
    ).toEqual([{ id: "main", name: "main", workspace: join(dir, "workspace"), chats: [] }]);
    expect(home.schedules).toEqual([]);
    expect(why(home, "state/openclaw.sqlite")).toEqual(["written by a newer OpenClaw"]);
    expect(why(home, "openclaw-agent.sqlite")).toEqual([
      "OpenClaw was not closed cleanly; open and close it once",
    ]);
  });
});

describe("finding OpenClaw homes", () => {
  it("finds the named, profile and older folders under the given home, and the one OPENCLAW_STATE_DIR names", async () => {
    const home = tempDir("oc-user-");
    for (const name of [".openclaw", ".openclaw-work", ".clawdbot", "moved/state", ".other"])
      mkdirSync(join(home, name), { recursive: true });
    write(join(home, ".moltbot"), "not a folder");
    expect(findOpenClawHomes({ home, env: { OPENCLAW_STATE_DIR: "moved/state" } })).toEqual([
      { dir: join(home, "moved/state"), from: "state-dir" },
      { dir: join(home, ".clawdbot"), from: "legacy" },
      { dir: join(home, ".openclaw"), from: "default" },
      { dir: join(home, ".openclaw-work"), from: "profile" },
    ]);
  });
});
