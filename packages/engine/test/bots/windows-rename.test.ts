// A bot's folder is renamed into place onto the empty folder that holds its name. Windows refuses
// a folder renamed onto a folder that is there, and a folder whose file a scanner holds for a
// moment; these tests give the rename one that does.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { BotError, createBot, listBots, moveBot, type FolderCalls } from "../../src/index.ts";
import { untilDiskClockMoves } from "../clock-tick.ts";

type Calls = Partial<FolderCalls>;

const expectPauses = (times: number) => {
  const wait = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
  onTestFinished(() => {
    const pauses = wait.mock.calls.map((call) => call[3]);
    wait.mockRestore();
    expect(pauses).toEqual(Array(times).fill(100));
  });
};

const failed = (code: string): Error => Object.assign(new Error(code), { code });

/**
 * Renames as Windows does: a folder onto a folder that is there is refused with EPERM, and a call
 * `held` names is refused with EBUSY, as while a file in the folder is held. `before` runs first.
 */
const windows = (
  options: {
    calls?: string[][];
    before?: (to: string, call: number) => void;
    held?: (call: number) => boolean;
  } = {},
): Calls => {
  const calls = options.calls ?? [];
  return {
    rename(from, to) {
      calls.push([from, to]);
      options.before?.(to, calls.length);
      if (options.held?.(calls.length) === true) throw failed("EBUSY");
      if (existsSync(to) && statSync(from).isDirectory()) throw failed("EPERM");
      renameSync(from, to);
    },
  };
};

/** A rename that always fails with `code`, counting its calls. */
const always = (code: string, calls: string[][] = []): Calls => ({
  rename(from, to) {
    calls.push([from, to]);
    throw failed(code);
  },
});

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
    const first = createBot(root, ada, windows({ calls }));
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
    const rename = windows({ before: (to, call) => call === 2 && mkdirSync(to) });

    expect(refusal(() => createBot(root, ada, rename))).toEqual({
      code: "unavailable",
      message: "the name was taken",
    });
    // What took the name stays as it was; no half-made bot is left.
    expect(readdirSync(root)).toEqual(["ada"]);
    expect(readdirSync(join(root, "ada"))).toEqual([]);
  });

  it.each([
    ["another empty folder", (to: string) => mkdirSync(to)],
    [
      "a link to a folder",
      (to: string) =>
        symlinkSync(tempDir("elsewhere-"), to, process.platform === "win32" ? "junction" : "dir"),
    ],
    ["a file", (to: string) => writeFileSync(to, "not a bot")],
  ])("leaves the name alone when its claim was replaced by %s", (_, replace) => {
    const root = tempDir("bots-");
    let replaced: ReturnType<typeof lstatSync> | undefined;
    const rename = windows({
      before: (to, call) => {
        if (call !== 1) return;
        // Made before the claim is removed, so it is certainly another entry, then put in place.
        replace(`${to}.new`);
        rmdirSync(to);
        renameSync(`${to}.new`, to);
        replaced = lstatSync(to);
      },
    });

    expect(refusal(() => createBot(root, ada, rename))).toEqual({
      code: "unavailable",
      message: "the name was taken",
    });
    expect(readdirSync(root)).toEqual(["ada"]);
    const there = lstatSync(join(root, "ada"));
    expect([there.ino, there.isSymbolicLink(), there.isFile()]).toEqual([
      replaced?.ino,
      replaced?.isSymbolicLink(),
      replaced?.isFile(),
    ]);
  });

  it("tells a folder made where its claim was from the claim by its birth time when the inode is the same", () => {
    const root = tempDir("bots-");
    // Two folders made in one clock tick can have the same birth time. Give the replacement
    // a distinct birth time while simulating a file system that reuses the claim's inode.
    let birthtimeNs = 1n;
    const sameInode: FolderCalls["stat"] = (path) => {
      const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      return entry && Object.assign(entry, { dev: 1n, ino: 1n, birthtimeNs });
    };
    const rename = windows({
      before: (to, call) => {
        if (call !== 1) return;
        untilDiskClockMoves();
        rmdirSync(to);
        mkdirSync(to);
        birthtimeNs = 2n;
      },
    });

    expect(refusal(() => createBot(root, ada, { ...rename, stat: sameInode }))).toEqual({
      code: "unavailable",
      message: "the name was taken",
    });
    expect(readdirSync(root)).toEqual(["ada"]);
    expect(readdirSync(join(root, "ada"))).toEqual([]);
  });

  it("tries again while the folder is held, on the first rename and after the claim is removed", () => {
    expectPauses(2);
    const root = tempDir("bots-");
    const calls: string[][] = [];
    // Held, then onto the claim, then held again, then made.
    const bot = createBot(root, ada, windows({ calls, held: (call) => call === 1 || call === 3 }));

    expect(calls).toHaveLength(4);
    expect(readdirSync(root)).toEqual(["ada"]);
    expect(listBots(root).bots).toEqual([bot]);
  });

  it("fails with the rename's own error when the folder stays held, and leaves nothing", () => {
    expectPauses(5);
    const root = tempDir("bots-");
    const calls: string[][] = [];

    expect(refusal(() => createBot(root, ada, always("EBUSY", calls)))).toEqual({
      code: "unavailable",
      message: "creating a bot: EBUSY",
    });
    expect(calls).toHaveLength(6);
    expect(readdirSync(root)).toEqual([]);
  });

  it("does not try again on any other rename error, and removes its claim and its temporary folder", () => {
    expectPauses(0);
    const root = tempDir("bots-");
    const calls: string[][] = [];

    expect(refusal(() => createBot(root, ada, always("EIO", calls)))).toEqual({
      code: "unavailable",
      message: "creating a bot: EIO",
    });
    expect(calls).toHaveLength(1);
    expect(readdirSync(root)).toEqual([]);
  });

  it("reports a folder that cannot be moved as the rename's own error, not as a name taken", () => {
    expectPauses(5);
    const root = tempDir("bots-");

    expect(refusal(() => createBot(root, ada, always("EPERM")))).toEqual({
      code: "unavailable",
      message: "creating a bot: EPERM",
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it("reports the rename's own error when its claim was gone before it", () => {
    expectPauses(5);
    const root = tempDir("bots-");
    const rename: Calls = {
      rename(_, to) {
        if (existsSync(to)) rmdirSync(to);
        throw failed("EPERM");
      },
    };

    expect(refusal(() => createBot(root, ada, rename))).toEqual({
      code: "unavailable",
      message: "creating a bot: EPERM",
    });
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
    const rename = windows({ before: (to, call) => call === 2 && mkdirSync(to) });

    expect(refusal(() => moveBot(root, bot.id, "news", rename)).code).toBe("unavailable");
    expect(readdirSync(root).sort()).toEqual(["ada", "news"]);
    expect(readdirSync(join(root, "news"))).toEqual([]);
    expect(listBots(root).bots).toEqual([bot]);
  });

  it.each(["EIO", "EPERM"])(
    "leaves a bot where it was when its move fails with %s, and removes its claim",
    (code) => {
      const root = tempDir("bots-");
      const bot = createBot(root, ada);

      expectPauses(code === "EIO" ? 0 : 5);
      expect(refusal(() => moveBot(root, bot.id, "news", always(code)))).toEqual({
        code: "unavailable",
        message: `bot ada: ${code}`,
      });
      expect(readdirSync(root)).toEqual(["ada"]);
      expect(listBots(root).bots).toEqual([bot]);
    },
  );
});
