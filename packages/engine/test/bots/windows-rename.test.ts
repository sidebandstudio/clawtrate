// A bot's folder is renamed into place onto the empty folder that holds its name. Windows refuses
// a folder renamed onto a folder that is there; these tests give the rename one that does.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { BotError, createBot, listBots, moveBot, type Rename } from "../../src/index.ts";

const failed = (code: string): Error => Object.assign(new Error(code), { code });

/** Renames as Windows does: a folder onto a folder that is there is refused with EPERM. */
const windows =
  (calls: string[][] = [], before?: (to: string, call: number) => void): Rename =>
  (from, to) => {
    calls.push([from, to]);
    before?.(to, calls.length);
    if (existsSync(to) && statSync(from).isDirectory()) throw failed("EPERM");
    renameSync(from, to);
  };

const refusal = (run: () => unknown): { code: string; message: string } => {
  try {
    run();
  } catch (error) {
    if (error instanceof BotError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("not refused");
};

const ada = { name: "Ada", job: "Reads the news.", agent: "claude" } as const;

describe("a bot's folder renamed into place where a folder cannot replace another", () => {
  it("makes the bot, and a second of the name gets the next name", () => {
    const root = tempDir("bots-");
    const calls: string[][] = [];
    const first = createBot(root, ada, windows(calls));
    // The rename onto the claim was refused, then made once the claim was removed.
    expect(calls.map(([, to]) => to)).toEqual([join(root, "ada"), join(root, "ada")]);
    const second = createBot(root, ada, windows());

    expect([first.id, second.id]).toEqual(["ada", "ada-2"]);
    expect(readdirSync(root).sort()).toEqual(["ada", "ada-2"]);
    expect(readFileSync(join(root, "ada", "SOUL.md"), "utf8")).toBe("Reads the news.\n");
    expect(listBots(root)).toEqual({ bots: [first, second], notBots: [] });
  });

  it("fails as unavailable when the name is taken between the remove and the rename, and leaves nothing of its own", () => {
    const root = tempDir("bots-");
    const rename = windows([], (to, call) => {
      if (call === 2) mkdirSync(to);
    });

    expect(refusal(() => createBot(root, ada, rename)).code).toBe("unavailable");
    // What took the name stays as it was; no half-made bot is left.
    expect(readdirSync(root)).toEqual(["ada"]);
    expect(readdirSync(join(root, "ada"))).toEqual([]);
  });

  it("does not fall back on any other rename error, and removes its claim and its temporary folder", () => {
    const root = tempDir("bots-");
    const calls: string[][] = [];
    const rename: Rename = (from, to) => {
      calls.push([from, to]);
      throw failed("EACCES");
    };

    const { code, message } = refusal(() => createBot(root, ada, rename));
    expect([code, message]).toEqual(["unavailable", "creating a bot: EACCES"]);
    expect(calls).toHaveLength(1);
    expect(readdirSync(root)).toEqual([]);
  });

  it("moves a bot to a free folder", () => {
    const root = tempDir("bots-");
    const bot = createBot(root, ada);

    expect(moveBot(root, bot.id, "news", windows())).toEqual({ ...bot, id: "news" });
    expect(readdirSync(root)).toEqual(["news"]);
    expect(readFileSync(join(root, "news", "SOUL.md"), "utf8")).toBe("Reads the news.\n");
  });

  it("leaves a bot where it was when its new folder is taken between the remove and the rename", () => {
    const root = tempDir("bots-");
    const bot = createBot(root, ada);
    const rename = windows([], (to, call) => {
      if (call === 2) mkdirSync(to);
    });

    expect(refusal(() => moveBot(root, bot.id, "news", rename)).code).toBe("unavailable");
    expect(readdirSync(root).sort()).toEqual(["ada", "news"]);
    expect(readdirSync(join(root, "news"))).toEqual([]);
    expect(listBots(root).bots).toEqual([bot]);
  });

  it("does not fall back on any other error of a move, and removes its claim", () => {
    const root = tempDir("bots-");
    const bot = createBot(root, ada);
    const calls: string[][] = [];
    const rename: Rename = (from, to) => {
      calls.push([from, to]);
      throw failed("EACCES");
    };

    const { code, message } = refusal(() => moveBot(root, bot.id, "news", rename));
    expect([code, message]).toEqual(["unavailable", "bot ada: EACCES"]);
    expect(calls).toHaveLength(1);
    expect(readdirSync(root)).toEqual(["ada"]);
    expect(listBots(root).bots).toEqual([bot]);
  });
});
