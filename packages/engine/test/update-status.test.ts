// How `clawtrate-engine status` says the last update ended (#5167): every sentence, its form as JSON,
// and what is not read. What an update leaves is `update.test.ts`'s to check. All made up here: no
// engine runs, and nothing is asked of the system.
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LAST_UPDATE_FILE, readLastUpdate } from "../src/last-update.ts";
import { runStatus } from "../src/serve.ts";
import { lastUpdateJson, lastUpdateLine, type UpdateSaid } from "../src/update-status.ts";

const AT = new Date(2026, 11, 23, 9, 15).getTime();
const LATE = new Date(2026, 11, 23, 21, 5).getTime();
const DAY = "Wednesday, December 23, 2026, 9:15 AM";
const UPDATE = { from: "0.2.214", to: "0.2.215", begunAt: AT, endedAt: AT };
const COMMAND = "clawtrate-engine update";
const AGAIN = " To try again, run `clawtrate-engine update`.";

/** What the computer's own setting says of its clock. */
const clock = (hour12: boolean) => {
  const real = new Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...real, hour12 });
};
beforeEach(() => clock(true));
afterEach(() => void vi.restoreAllMocks());

describe("#5167: the line on the last update", () => {
  it("#5167: says each end in a sentence of its own, with when", () => {
    const { endedAt: _, ...open } = UPDATE;
    const lines: [UpdateSaid, string][] = [
      [
        { ...UPDATE, result: "updated" },
        `The last update, on ${DAY}, went from 0.2.214 to 0.2.215.`,
      ],
      // Its end is not known: when it started is.
      [{ ...open, result: "updated" }, `The last update, on ${DAY}, went from 0.2.214 to 0.2.215.`],
      [
        { ...UPDATE, result: "installed" },
        `The last update, on ${DAY}, installed 0.2.215. The engine starts on it the next time it restarts.`,
      ],
      [
        { ...UPDATE, result: "rolled-back" },
        `The last update, on ${DAY}, didn't go through. The new engine didn't start, so this computer went back to 0.2.214.`,
      ],
      [
        { ...UPDATE, from: "0.2.215", to: "0.2.214", result: "back" },
        `On ${DAY}, this computer went back from 0.2.215 to 0.2.214.`,
      ],
      [
        { ...open, result: "cut-off" },
        `The last update, started on ${DAY}, was cut off. To finish it, run \`clawtrate-engine update\`.`,
      ],
      [
        { ...open, result: "unfinished" },
        `An update to 0.2.215, started on ${DAY}, isn't finished. To finish it, run \`clawtrate-engine update\`.`,
      ],
      [{ result: "running" }, "An update is running now."],
    ];
    for (const [said, line] of lines) expect(lastUpdateLine(said, COMMAND)).toBe(line);
  });

  it("#5167: one installed went through once the engine runs on it", () => {
    const said = { ...UPDATE, result: "installed" } as const;
    expect(lastUpdateLine(said, COMMAND, "0.2.214")).toContain("installed 0.2.215.");
    expect(lastUpdateLine(said, COMMAND, "0.2.215")).toBe(
      `The last update, on ${DAY}, went from 0.2.214 to 0.2.215.`,
    );
  });

  it("#5167: says why it didn't go through, true whenever it is read, and what to run", () => {
    const reasons: [Omit<UpdateSaid, "result">, string][] = [
      [{ reason: "no-feed" }, `Couldn't reach the update server.${AGAIN}`],
      [
        { reason: "bad-signature" },
        `The download wasn't signed by Clawtrate, so it wasn't installed.${AGAIN}`,
      ],
      [{ reason: "bad-feed" }, `The update server's answer couldn't be read.${AGAIN}`],
      [{ reason: "bad-download" }, `The download didn't finish intact.${AGAIN}`],
      [
        { reason: "bad-package" },
        `The download didn't pass its checks, so it wasn't installed.${AGAIN}`,
      ],
      [{ reason: "no-file" }, "There was no engine release for this kind of computer yet."],
      [{ reason: "not-newer" }, "The newest release was older than this engine."],
      [
        { reason: "busy" },
        `Another install or update was already running on this computer.${AGAIN}`,
      ],
      [
        { reason: "no-room", missing: 283_115_520 },
        "There wasn't enough free space on this computer to back up your data before the update. It needed about 300 MB more. Make some room, then run `clawtrate-engine update`.",
      ],
      [
        { reason: "no-room" },
        "There wasn't enough free space on this computer to back up your data before the update. Make some room, then run `clawtrate-engine update`.",
      ],
      [
        { reason: "disk-full" },
        "There wasn't enough free space on this computer for the update. Make some room, then run `clawtrate-engine update`.",
      ],
      [
        { reason: "failed" },
        `A file of the engine's on this computer couldn't be changed.${AGAIN}`,
      ],
      [
        { reason: "unexpected", step: "look" },
        `Something went wrong while updating this computer.${AGAIN}`,
      ],
      [
        { reason: "unexpected", step: "download" },
        `Something went wrong while downloading the update.${AGAIN}`,
      ],
      [
        { reason: "unexpected", step: "check" },
        `Something went wrong while checking the download.${AGAIN}`,
      ],
      [
        { reason: "unexpected", step: "place" },
        `Something went wrong while putting the new version in place.${AGAIN}`,
      ],
    ];
    for (const [why, words] of reasons)
      expect(lastUpdateLine({ ...UPDATE, ...why, result: "failed" }, COMMAND)).toBe(
        `The last update, on ${DAY}, didn't go through. ${words}`,
      );
  });

  it("#5167: has 12 or 24 hours as the computer does", () => {
    const line = () => lastUpdateLine({ ...UPDATE, endedAt: LATE, result: "updated" }, COMMAND);
    expect(line()).toContain("December 23, 2026, 9:05 PM, went");
    vi.restoreAllMocks();
    clock(false);
    expect(line()).toContain("December 23, 2026, 21:05, went");
  });
});

describe("#5167: status with no engine running", () => {
  /** macOS's own temporary folder is too long a path for the control socket. */
  const shortDir = () => {
    const long = process.platform === "darwin" && tmpdir().length > 20;
    return realpathSync(tempDir("st-", long ? "/tmp" : undefined));
  };
  const status = async (argv: string[], said: UpdateSaid | undefined, down = false) => {
    let text = "";
    const stdout = new Writable({
      write: (chunk: Buffer, _encoding, done) => ((text += chunk.toString("utf8")), done()),
    });
    const { platform } = process;
    const options = { argv, personHome: "/nobody", platform, stdout, lastUpdate: () => said };
    const serviceState = () => Promise.resolve(down ? ("stopped" as const) : undefined);
    await runStatus({ ...options, serviceState }).catch((error: Error) => (text = error.message));
    return text;
  };

  it("#5167: ends with the last update, its command with the home that was given, quoted", async () => {
    const home = join(shortDir(), "my home");
    mkdirSync(home);
    const said = { ...UPDATE, result: "failed", reason: "no-feed" } as const;
    const last = `\nThe last update, on ${DAY}, didn't go through. Couldn't reach the update server. To try again, run \`clawtrate-engine update --home '${home}'\`.`;
    for (const down of [false, true]) {
      const before = await status(["--home", home], undefined, down);
      expect(before).toContain(`No engine is running in ${home}`);
      expect(await status(["--home", home], said, down)).toBe(
        `${before.trimEnd()}${last}${down ? "\n" : ""}`,
      );
    }
  });

  it("#5167: --json has the same as fixed words and times, or null when none is known", async () => {
    const home = shortDir();
    const missing = 283_115_520;
    const why = { result: "failed", reason: "no-room", step: "check", missing } as const;
    const said = { ...UPDATE, ...why };
    const at = new Date(AT).toISOString();
    const json = async (update?: UpdateSaid) =>
      JSON.parse(await status(["--home", home, "--json"], update)) as unknown;
    expect(await json(said)).toEqual({
      ...{ running: false, home },
      lastUpdate: { ...said, begunAt: at, endedAt: at },
    });
    expect(await json()).toEqual({ running: false, home, lastUpdate: null });
    expect(JSON.stringify(lastUpdateJson({ result: "running" }))).toBe('{"result":"running"}');
  });
});

describe("#5167: what an update left is read only whole, and in this version's shape", () => {
  const { endedAt, ...begun } = UPDATE;
  const read = (put: (file: string) => void) => {
    const root = tempDir("last-update-");
    put(join(root, LAST_UPDATE_FILE));
    return readLastUpdate(root);
  };
  const holds = (value: unknown) =>
    read((file) => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)));

  it("#5167: one begun, and one ended", () => {
    for (const update of [
      begun,
      { ...UPDATE, home: "/srv/my home", result: "updated" },
      { from: "0.2.214", begunAt: AT, endedAt, result: "failed", reason: "no-feed", step: "look" },
    ])
      expect(holds(update)).toEqual(update);
  });

  it("#5167: anything else counts as none", () => {
    for (const other of [
      "",
      "{",
      "null",
      "[]",
      '"updated"',
      { from: "0.2.214" },
      { ...begun, from: "../0.2.214" },
      { ...begun, begunAt: "today" },
      { ...begun, begunAt: 8.64e15 + 1 },
      { ...UPDATE, endedAt: 8.64e15 + 1, result: "updated" },
      { ...begun, home: "here" },
      { ...begun, note: "from a later version" },
      { ...begun, result: "updated" },
      UPDATE,
      { ...UPDATE, result: "won" },
      { ...UPDATE, result: "failed" },
      { ...UPDATE, result: "failed", reason: "EACCES" },
      { ...UPDATE, result: "updated", reason: "no-feed" },
      { from: "0.2.214", begunAt: AT, endedAt, result: "updated" },
      { ...begun, home: `/${"h".repeat(9000)}` },
    ])
      expect(holds(other), JSON.stringify(other).slice(0, 90)).toBeUndefined();
    expect(read(() => {})).toBeUndefined();
    expect(read((file) => mkdirSync(file))).toBeUndefined();
    const elsewhere = join(tempDir("elsewhere-"), "update.json");
    writeFileSync(elsewhere, JSON.stringify(begun));
    expect(read((file) => symlinkSync(elsewhere, file))).toBeUndefined();
    rmSync(elsewhere);
  });
});
