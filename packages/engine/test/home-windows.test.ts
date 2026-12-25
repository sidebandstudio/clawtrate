// The Windows home check's judgments (#2107), from the facts Windows PowerShell prints, and how a
// command names a home there. They run on every system. What needs a real Windows disk is in
// `serve.windows.test.ts`.
import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { CHAT_KEY_FILE } from "../src/chat/service-key.ts";
import { CONTROL_FILE } from "../src/control-windows.ts";
import {
  checkWindowsHome,
  judgeWindowsHome,
  parseHomeFacts,
  SERVE_PLACES,
  type HomeFactsReader,
  type HomePlace,
} from "../src/home-windows.ts";
import { LAN_FOLDER } from "../src/lan/key.ts";
import { refusalJson } from "../src/refusal.ts";
import { PROFILE_FOLDER } from "../src/memory/index.ts";
import { asideName, copyName, RECORD } from "../src/record-copy.ts";
import { defaultServeHome, sharingOffCommand } from "../src/serve.ts";
import { windowsWord } from "../src/shell-word.ts";
import { SUBSCRIPTIONS_FOLDER } from "../src/subscriptions/home.ts";
import { TUNNEL_RECORD } from "../src/tunnel/tunnel.ts";
import { TASK_FILES_FOLDER } from "../src/turns/files.ts";

const ME = "S-1-5-21-1-2-3-1001";
const OTHER = "S-1-5-21-1-2-3-1002";
const USERS = "S-1-5-32-545";
const SYSTEM = "S-1-5-18";
const ADMINS = "S-1-5-32-544";
const FULL = 0x1f01ff;
const READ = 0x1200a9;
/** An entry, inherited by files and folders made inside unless `flags` says otherwise. */
const ace = (sid: string, mask = FULL, flags = 3) =>
  `0,${flags},${(mask >>> 0).toString(16).padStart(8, "0")},${sid}`;
const PRIVATE = [ace(ME), ace(SYSTEM), ace(ADMINS)].join(";");
/** A folder above a home, as a profile's are: others may read and list it. */
const ABOVE = [ace(SYSTEM), ace(ADMINS), ace(ME), ace(USERS, READ)].join(";");

const HOME = "C:\\Users\\person\\engine";
const ABOVE_PATHS = ["C:\\", "C:\\Users", "C:\\Users\\person"];

/** What the script prints for the paths of `checkWindowsHome`, item by item, then `copies`. */
function factsFor(
  items: (string | ((path: string) => string))[],
  { drive = "3|NTFS", me = ME, copies = [] as string[] } = {},
): HomeFactsReader {
  return (paths) =>
    Promise.resolve(
      [
        `me|${me}`,
        `drive|${drive}`,
        ...paths.map((path, at) => {
          const item = items[at] ?? items.at(-1)!;
          return `${at}|${typeof item === "string" ? item : item(path)}`;
        }),
        ...copies,
      ].join("\n"),
    );
}

/** A private home with the folders above it as a profile's, and nothing yet inside. */
const usual = (overrides: Record<number, string> = {}): (string | ((p: string) => string))[] => {
  const above = ABOVE_PATHS.map(() => `16|${ME}|${ABOVE}`);
  above[0] = `16|${ADMINS}|${ABOVE}`;
  return [...above, `16|${ME}|${PRIVATE}`, ...SERVE_PLACES.map(() => "missing")].map(
    (item, at) => overrides[at] ?? item,
  );
};

describe("the Windows home check", () => {
  it("#2107: passes a private home on this computer's NTFS disk, with the folders above as a profile's", async () => {
    expect(await checkWindowsHome(HOME, "serve", factsFor(usual()))).toEqual({
      home: HOME,
      found: "ready",
    });
    expect(await checkWindowsHome(HOME, "reach", factsFor(usual()))).toEqual({
      home: HOME,
      found: "ready",
    });
  });

  it("#2107: refuses a home another account can open, saying what to do", async () => {
    const opened = usual({ 3: `16|${ME}|${PRIVATE};${ace(USERS, READ)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(opened))).rejects.toThrow(
      `Another account on this computer can open ${HOME}. Name a folder that isn't there yet with --home, and the engine makes it private to you. To keep this one, turn off inheritance in its advanced security settings, then remove the other accounts.`,
    );
    // So is a control file in it that another account could have written, for a command too.
    const control = SERVE_PLACES.findIndex(([name]) => name === CONTROL_FILE) + 4;
    const reachControl = 5;
    const file = `32|${OTHER}|${ace(OTHER)}`;
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ [control]: file }))),
    ).rejects.toThrow("belongs to another account");
    const reach = usual();
    reach[reachControl] = file;
    await expect(checkWindowsHome(HOME, "reach", factsFor(reach))).rejects.toThrow(
      "belongs to another account",
    );
  });

  it("#2107: refuses a home another account can write to, or move from above", async () => {
    const writable = usual({ 3: `16|${ME}|${PRIVATE};${ace(USERS, 0x1301bf)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(writable))).rejects.toThrow(
      "Another account on this computer can open",
    );
    const movable = usual({ 1: `16|${ADMINS}|${ABOVE};${ace(USERS, 0x10000, 0)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(movable))).rejects.toThrow(
      "Another account on this computer can move or change C:\\Users. Give the engine a new home outside it with --home, such as C:\\clawtrate-engine.",
    );
  });

  it("#2107: refuses a link or a junction on the way to the home or in it", async () => {
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ 2: `1040|${ME}|${ABOVE}` }))),
    ).rejects.toThrow(
      "C:\\Users\\person is a link or a junction; the engine reads nothing through one.",
    );
    const record = SERVE_PLACES.findIndex(([name]) => name === "record.sqlite") + 4;
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ [record]: `1056|${ME}|${PRIVATE}` }))),
    ).rejects.toThrow("record.sqlite is a link or a junction");
  });

  it("#2107: refuses a network folder, a removable disk, a subst drive and a disk that isn't NTFS", async () => {
    let asked = 0;
    const counting: HomeFactsReader = (...args) => ((asked += 1), factsFor(usual())(...args));
    for (const share of [
      "\\\\server\\share\\engine",
      "//server/share/engine",
      "\\\\?\\C:\\engine",
    ]) {
      await expect(checkWindowsHome(share, "serve", counting)).rejects.toThrow(
        "is not a folder on this computer's own disk; give the engine a home there.",
      );
    }
    expect(asked).toBe(0);
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "4|" })),
    ).rejects.toThrow("is not a folder on this computer's own disk");
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "2|" })),
    ).rejects.toThrow("is not a folder on this computer's own disk");
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "3|SUBST" })),
    ).rejects.toThrow(
      "is on a drive that stands for a folder. Give its full path on the original drive.",
    );
    for (const format of ["FAT32", "exFAT", "ReFS", ""]) {
      await expect(
        checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: `3|${format}` })),
        format,
      ).rejects.toThrow("is on a disk that isn't NTFS; give the engine a home on an NTFS disk.");
    }
  });

  it("#2107: refuses a home that passes no access list on to what is made in it", async () => {
    const kept = usual({ 3: `16|${ME}|${[ace(ME, FULL, 0), ace(SYSTEM, FULL, 0)].join(";")}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(kept))).rejects.toThrow(
      "does not pass its access list on to what is made in it",
    );
  });

  it("#2107: makes a missing home only for serve, and judges it again once made", async () => {
    const makes: boolean[] = [];
    const reader: HomeFactsReader = (paths, drive, at, make) => {
      makes.push(make);
      return factsFor(make ? usual() : usual({ 3: "missing" }))(paths, drive, at, make);
    };
    expect(await checkWindowsHome(HOME, "serve", reader)).toEqual({ home: HOME, found: "ready" });
    expect(makes).toEqual([false, true]);
    makes.length = 0;
    expect(await checkWindowsHome(HOME, "reach", reader)).toEqual({ home: HOME, found: "missing" });
    expect(makes).toEqual([false]);
    // Not where another account could first put a link at a missing folder above it.
    const addable = usual({ 1: `16|${ADMINS}|${ABOVE};${ace(USERS, 0x2, 0)}`, 2: "missing" });
    await expect(checkWindowsHome(HOME, "serve", factsFor(addable))).rejects.toThrow(
      "Another account on this computer can add to C:\\Users;",
    );
  });

  it("#2107: the default home passes where Codex's sandbox has let its accounts read every folder in the profile", async () => {
    // What a sandboxed Codex command adds to each folder directly in the profile, passed on to all
    // inside: read and run, for a group of accounts of its own.
    const codex = "S-1-5-21-1-2-3-1009";
    const added = ace(codex, READ);
    const passedOn = ace(codex, READ, 0x13);
    const home = defaultServeHome("C:\\Users\\person", "win32");
    const profile = `16|${ME}|${ABOVE}`;
    /** The facts for `asked`: its folders in the profile opened so, and a home `serve` made in them. */
    const opened: HomeFactsReader = (paths, drive, at, make) =>
      factsFor(
        paths.map((path, index) => {
          if (index > at) return "missing";
          const depth = path.split("\\").filter((part) => part !== "").length;
          if (depth <= 3) return profile;
          // Its own list, which takes nothing from above; Codex adds to it only directly in the profile.
          if (index === at) return `16|${ME}|${ace(ME)}${depth === 4 ? `;${added}` : ""}`;
          return `16|${ME}|${ABOVE};${depth === 4 ? added : passedOn}`;
        }),
      )(paths, drive, at, make);
    for (const use of ["serve", "reach"] as const) {
      expect(await checkWindowsHome(home, use, opened)).toEqual({
        home: "C:\\Users\\person\\AppData\\Local\\clawtrate-engine",
        found: "ready",
      });
      await expect(
        checkWindowsHome("C:\\Users\\person\\.clawtrate-engine", use, opened),
      ).rejects.toThrow("Another account on this computer can open");
    }
  });

  it("#2107: takes a home on a second disk whose root every signed-in account may change", async () => {
    const SIGNED_IN = "S-1-5-11";
    const MODIFY = 0x1301bf;
    const root = (rights: number) =>
      `22|${ADMINS}|${[ace(ADMINS), ace(SYSTEM), ace(SIGNED_IN, rights, 0), ace(SIGNED_IN, rights, 0xb)].join(";")}`;
    const on =
      (rootItem: string): HomeFactsReader =>
      (paths, drive, at, make) =>
        factsFor([rootItem, make ? `16|${ME}|${ace(ME)}` : "missing", "missing"])(
          paths,
          drive,
          at,
          make,
        );
    expect(await checkWindowsHome("D:\\engine", "serve", on(root(MODIFY)))).toEqual({
      home: "D:\\engine",
      found: "ready",
    });
    // Deleting what is in the root, or changing its list, still counts there.
    for (const more of [0x40, 0x40000, 0x80000]) {
      await expect(
        checkWindowsHome("D:\\engine", "serve", on(root(MODIFY | more))),
      ).rejects.toThrow(
        "can move or change D:\\. Give the engine a home on another disk with --home.",
      );
    }
    // A folder below the root can be deleted, so there the same entry is refused.
    const below = factsFor([root(READ), root(MODIFY), `16|${ME}|${ace(ME)}`, "missing"]);
    await expect(checkWindowsHome("D:\\bots\\engine", "serve", below)).rejects.toThrow(
      "can move or change D:\\bots. Give the engine a new home outside it with --home, such as D:\\clawtrate-engine.",
    );
  });

  it("#2107: judges every place that holds a secret, the record's copies among them", async () => {
    const opened = `|${ME}|${PRIVATE};${ace(USERS, READ, 0)}`;
    const refusal = (name: string) =>
      `Another account on this computer can open ${HOME}\\${name}. To make it private to you, turn off inheritance in its advanced security settings, then remove the other accounts.`;
    for (const [name, kind] of [
      ["bots", "16"],
      ["files", "16"],
      ["uploads", "16"],
      ["library", "16"],
      [TASK_FILES_FOLDER, "16"],
      [LAN_FOLDER, "16"],
      [PROFILE_FOLDER, "16"],
      [SUBSCRIPTIONS_FOLDER, "16"],
      ["question-previews", "16"],
      [CHAT_KEY_FILE, "32"],
      [TUNNEL_RECORD, "32"],
      [RECORD, "32"],
    ] as const) {
      const facts: HomeFactsReader = (paths, ...rest) =>
        factsFor(usual({ [paths.indexOf(win32.join(HOME, name))]: `${kind}${opened}` }))(
          paths,
          ...rest,
        );
      await expect(checkWindowsHome(HOME, "serve", facts), name).rejects.toThrow(refusal(name));
    }
    const copies = [
      copyName(3, 1_798_000_000_000),
      asideName(4, 1_798_000_000_000),
      `${asideName(4, 1_798_000_000_000)}-wal`,
      ".record-copy-0123456789ab",
      ".record-copy-id-0123456789ab",
    ];
    const own = copies.map((name) => `${name}|32|${ME}|${ace(ME, FULL, 0x10)}`);
    expect(await checkWindowsHome(HOME, "serve", factsFor(usual(), { copies: own }))).toEqual({
      home: HOME,
      found: "ready",
    });
    for (const [at, name] of copies.entries()) {
      const facts = factsFor(usual(), { copies: own.with(at, `${name}|32${opened}`) });
      await expect(checkWindowsHome(HOME, "serve", facts), name).rejects.toThrow(refusal(name));
      // A command opens none of them.
      expect(await checkWindowsHome(HOME, "reach", facts)).toMatchObject({ found: "ready" });
    }
    // Anything else after the paths is not the check's answer.
    const other = factsFor(usual(), { copies: [`notes.txt|32|${ME}|${ace(ME)}`] });
    await expect(checkWindowsHome(HOME, "serve", other)).rejects.toThrow("could not check");
  });

  it("#2107: says that Windows PowerShell couldn't run, or took too long", async () => {
    const failing = (error: object): HomeFactsReader => {
      return () => Promise.reject(Object.assign(new Error("Command failed"), error));
    };
    const blocked = `Windows PowerShell couldn't run its check. A security program or a rule on this computer may be blocking it. Allow it there, then try again.`;
    for (const [error, why] of [
      [{ code: "ENOENT", killed: false }, blocked],
      [{ code: 1, killed: false }, blocked],
      [
        { code: null, killed: true, signal: "SIGTERM" },
        "Windows PowerShell took too long. Try again in a moment.",
      ],
    ] as const) {
      await expect(checkWindowsHome(HOME, "reach", failing(error))).rejects.toThrow(
        `The engine could not check who can open ${HOME}: ${why}`,
      );
    }
    // The run's own time limit is told as such by Node.
    const late = await promisify(execFile)(process.execPath, ["-e", "setTimeout(() => {}, 1e5)"], {
      timeout: 50,
    }).catch((error: object) => error);
    await expect(checkWindowsHome(HOME, "reach", failing(late))).rejects.toThrow("took too long");
  });

  it("#2107: every refusal says what to do next, and has a reason of its own for --json", async () => {
    const [root, users, home] = [0, 1, 3];
    const at = (name: string) => SERVE_PLACES.findIndex(([each]) => each === name) + 4;
    const fresh =
      "Name a folder that isn't there yet with --home, and the engine makes it private to you.";
    const outside =
      "Give the engine a new home outside it with --home, such as C:\\clawtrate-engine.";
    const owner = "Make yourself its owner in its advanced security settings, then try again.";
    const out = "Move it out of the engine's home, then try again.";
    const theirs = `16|${OTHER}|${ABOVE}`;
    const cases: [Record<number, string>, string][] = [
      [{ [users]: "error" }, `could not check who can open C:\\Users. ${outside}`],
      [{ [home]: "error" }, `could not check who can open ${HOME}. ${fresh}`],
      [
        { [at("bots")]: "error" },
        "Try again in a moment. If this stays, give yourself full control of it in its advanced security settings, and leave it where it is.",
      ],
      [{ [users]: "1040" }, "reads nothing through one. Give --home the full path it leads to."],
      [{ [at("bots")]: "1040" }, "Put what it leads to in its place, then try again."],
      [
        { [users]: `32|${ME}|${PRIVATE}` },
        "C:\\Users is not a folder. Give --home a path that goes through folders only.",
      ],
      [{ [home]: `32|${ME}|${PRIVATE}` }, `${HOME} is not a folder. ${fresh}`],
      [{ [at("bots")]: `32|${ME}|${PRIVATE}` }, `\\bots is not a folder. ${out}`],
      [
        { [at("record.sqlite")]: `16|${ME}|${PRIVATE}` },
        `not a file the engine made; it is left as it is. ${out}`,
      ],
      [{ [root]: theirs }, "Give the engine a home on another disk with --home."],
      [
        { [users]: theirs },
        `C:\\Users belongs to another account; the engine leaves it as it is. ${outside}`,
      ],
      [
        { [home]: theirs },
        `${HOME} belongs to another account; the engine leaves it as it is. ${fresh}`,
      ],
      [{ [at("bots")]: theirs }, owner],
      [
        { [home]: `16|${ME}|${ace(ME, FULL, 0)}` },
        "have your own entry apply to this folder, subfolders and files, then try again.",
      ],
    ];
    for (const [changed, says] of cases) {
      const failed = await checkWindowsHome(HOME, "serve", factsFor(usual(changed))).catch(
        (error: unknown) => error,
      );
      expect((failed as Error).message).toContain(says);
      expect(refusalJson(failed)).toBe('{"refused":"home"}\n');
    }
    for (const failing of [
      checkWindowsHome("\\\\server\\share", "reach"),
      checkWindowsHome(HOME, "reach", () => Promise.reject(new Error("no"))),
      checkWindowsHome(HOME, "reach", () => Promise.resolve("")),
    ]) {
      expect(refusalJson(await failing.catch((error: unknown) => error))).toBe(
        '{"refused":"home"}\n',
      );
    }
  });

  it("#2107: names a home that passes where Codex may change every folder in the profile", async () => {
    // What a sandboxed Codex adds to each of them when it works in the profile folder itself.
    const codex = ace("S-1-5-21-1-2-3-1009", 0x1301bf);
    const opened: HomeFactsReader = (paths, drive, at, make) =>
      factsFor(
        paths.map((path, index) => {
          if (index > at) return "missing";
          if (index === at) return make ? `16|${ME}|${ace(ME)}` : "missing";
          return `16|${ME}|${ABOVE}${path.includes("AppData") ? `;${codex}` : ""}`;
        }),
      )(paths, drive, at, make);
    const refused = await checkWindowsHome(
      defaultServeHome("C:\\Users\\person", "win32"),
      "serve",
      opened,
    ).catch((error: Error) => error.message);
    expect(refused).toBe(
      "Another account on this computer can move or change C:\\Users\\person\\AppData. Give the engine a new home outside it with --home, such as C:\\clawtrate-engine.",
    );
    const named = / as (\S+)\.$/.exec(String(refused))![1]!;
    expect(await checkWindowsHome(named, "serve", opened)).toEqual({ home: named, found: "ready" });
  });

  it("#2107: refuses what it can't read or understand", async () => {
    await expect(checkWindowsHome(HOME, "serve", factsFor(usual({ 3: "error" })))).rejects.toThrow(
      `The engine could not check who can open ${HOME}.`,
    );
    await expect(
      checkWindowsHome(HOME, "serve", () => Promise.resolve("me|S-1-5-18\n")),
    ).rejects.toThrow(`The engine could not check who can open ${HOME}: Windows PowerShell`);
    expect(parseHomeFacts("me|S-1-5-18\ndrive|3|NTFS\n0|16|S-1-5-18|0,3,x,S-1-5-18\n", 1)).toBe(
      undefined,
    );
    // An entry without rights or SID is read as one that gives everything to anyone.
    const facts = parseHomeFacts(`me|${ME}\ndrive|3|NTFS\n0|16|${ME}|0,3,,\n`, 1)!;
    const paths: [string, HomePlace][] = [[HOME, "home"]];
    expect(judgeWindowsHome(HOME, paths, facts, "serve")).toEqual({
      refused: expect.stringContaining("Another account on this computer can open"),
    });
  });
});

describe("a home in a command printed on Windows", () => {
  it("#2107: is in double quotes, which cmd.exe and PowerShell both take off", () => {
    expect(windowsWord("C:\\engine")).toBe('"C:\\engine"');
    expect(windowsWord("D:\\it's my (engine) & more")).toBe('"D:\\it\'s my (engine) & more"');
    expect(sharingOffCommand(undefined, "D:\\my engine", "C:\\Users\\person", "win32")).toBe(
      'clawtrate-engine sharing off --home "D:\\my engine"',
    );
  });

  it("#2107: is left for the person to fill in where a shell would still read a character of it", () => {
    for (const mark of ["%", "$", "`", "\u201c", "\u201d", "\u201e"]) {
      expect(windowsWord(`C:\\a${mark}b`), mark).toBe("<the engine's folder>");
    }
  });
});
