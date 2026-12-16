// The check of the engine's home on Windows. Its judgement runs on every system, given what
// Windows would print for a made-up home. On Windows, the check also runs Windows PowerShell on
// folders and files in a temporary folder of the test's own. No folder on disk is ever given a rule
// for another account: those cases are only ever made up.
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { POWERSHELL_MS } from "../src/control-windows.ts";
import {
  checkWindowsHome,
  checkWindowsPlaces,
  parseHomeFacts,
  readHomeFacts,
  type HomeAce,
  type HomeFactsReader,
  type HomeItem,
} from "../src/home-windows.ts";
import { LAUNCHER_FILE } from "../src/service-windows.ts";

const ME = "S-1-5-21-1000-2000-3000-1001";
const OTHER = "S-1-5-21-1000-2000-3000-1002";
const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const AUTHENTICATED_USERS = "S-1-5-11";
const USERS = "S-1-5-32-545";
const EVERYONE = "S-1-1-0";
const CREATOR_OWNER = "S-1-3-0";
const APP_PACKAGES = "S-1-15-3-65536-1-2-3-4-5-6-7-8";

const FULL = 0x1f01ff;
const READ = 0x1200a9;
const MODIFY = 0x1301bf;
/** Delete, and generic execute, write and read, as Windows prints it: a signed number. */
const SDGXGWGR = 0xe0010000 | 0;
const OI = 0x1;
const CI = 0x2;
const OICI = 0x3;
const NO_PROPAGATE = 0x4;
const INHERIT_ONLY = 0x8;
const INHERITED = 0x10;

const allow = (sid: string, mask = FULL, flags = 0): HomeAce => ({ type: 0, flags, mask, sid });
const deny = (sid: string): HomeAce => ({ type: 1, flags: 0, mask: FULL, sid });
const folder = (owner: string, aces: HomeAce[] | null) => ({ attributes: 0x10, owner, aces });
const file = (owner: string, aces: HomeAce[] | null) => ({ attributes: 0x20, owner, aces });

const HOME = "C:\\Users\\person\\.clawtrate-engine";

/**
 * The folders above the home as Windows 11 keeps them (read from one on 2026-12-12; the SIDs of
 * its account and of an app package are made up).
 */
const ABOVE: Record<string, HomeItem> = {
  "C:\\": folder(TRUSTED_INSTALLER, [
    allow(AUTHENTICATED_USERS, 0x4),
    allow(AUTHENTICATED_USERS, SDGXGWGR, OICI | INHERIT_ONLY),
    allow(SYSTEM, FULL, OICI),
    allow(ADMINISTRATORS, FULL, OICI),
    allow(USERS, READ, OICI),
    allow(APP_PACKAGES, 0x1000a1),
  ]),
  "C:\\Users": folder(SYSTEM, [
    allow(EVERYONE, 0xa0000000 | 0, OICI | INHERIT_ONLY),
    allow(EVERYONE, READ),
    allow(SYSTEM, FULL, OICI),
    allow(ADMINISTRATORS, FULL, OICI),
    allow(USERS, READ),
  ]),
  "C:\\Users\\person": folder(SYSTEM, [
    allow(SYSTEM, FULL, OICI),
    allow(ADMINISTRATORS, FULL, OICI),
    allow(ME, FULL, OICI),
    allow(APP_PACKAGES, 0x100020),
  ]),
};
/** A home `serve` made: this user's, with one rule of theirs, protected, inherited inside. */
const MADE = folder(ME, [allow(ME, FULL, OICI)]);
const MADE_FILE = file(ME, [allow(ME, FULL, INHERITED)]);

/** What the check's script prints for `items`, as Windows PowerShell prints it. */
const printed = (items: readonly HomeItem[], drive = "3|NTFS"): string =>
  [
    `me|${ME}`,
    `drive|${drive}`,
    ...items.map((item, index) => {
      if (typeof item === "string") return `${index}|${item}`;
      if (item.owner === undefined) return `${index}|${item.attributes}`;
      const aces =
        item.aces === null || item.aces === undefined
          ? "null"
          : item.aces.map((ace) => `${ace.type},${ace.flags},${ace.mask},${ace.sid}`).join(";");
      return `${index}|${item.attributes}|${item.owner}|${aces}`;
    }),
    "",
  ].join("\r\n");

/**
 * A stand-in for Windows PowerShell that prints `items[path]` for each path it is given, missing
 * for any other, and `made` once it is asked to make one; `calls` is each run.
 */
function windowsSays(items: Record<string, HomeItem>, made: Record<string, HomeItem> = {}) {
  const calls: { paths: readonly string[]; drive: string; home: number; make: boolean }[] = [];
  const read: HomeFactsReader = async (paths, drive, home, make) => {
    calls.push({ paths, drive, home, make });
    const now = make ? { ...items, ...made } : items;
    return printed(paths.map((path) => now[path] ?? "missing"));
  };
  return { read, calls };
}

const check = async (
  items: Record<string, HomeItem>,
  use: "serve" | "reach" = "reach",
  home = HOME,
) => (await checkWindowsHome(home, use, windowsSays(items).read)).found;

describe("the Windows home check's judgement", () => {
  it("takes a home under the person's own folder, as serve makes it or as Explorer does", async () => {
    expect(await check({ ...ABOVE, [HOME]: MADE })).toBe("ready");
    const files = Object.fromEntries(
      ["serve.json", "control.json", "record.sqlite", "record.sqlite-wal"].map((name) => [
        win32.join(HOME, name),
        MADE_FILE,
      ]),
    );
    expect(await check({ ...ABOVE, [HOME]: MADE, ...files }, "serve")).toBe("ready");
    // Made the usual way: inherited from the person's folder, rules for no one else, not protected.
    const usual = folder(ME, [
      allow(SYSTEM, FULL, OICI | INHERITED),
      allow(ADMINISTRATORS, FULL, OICI | INHERITED),
      allow(ME, FULL, OICI | INHERITED),
    ]);
    expect(await check({ ...ABOVE, [HOME]: usual })).toBe("ready");
    // Made by the administrators, as over an administrator's network logon; a rule for whoever
    // makes something inside, and another account's deny rule.
    const byAdmins = folder(ADMINISTRATORS, [
      allow(ME, FULL, OICI),
      allow(CREATOR_OWNER, FULL, OICI | INHERIT_ONLY),
      deny(OTHER),
    ]);
    expect(await check({ ...ABOVE, [HOME]: byAdmins })).toBe("ready");
  });

  it("finds a home that is not there missing, and serve makes it, then judges it again", async () => {
    expect(await check(ABOVE)).toBe("missing");
    expect(await check({ "C:\\": ABOVE["C:\\"]! })).toBe("missing");
    const { read, calls } = windowsSays(ABOVE, { [HOME]: MADE });
    expect(await checkWindowsHome(HOME, "serve", read)).toEqual({ home: HOME, found: "ready" });
    expect(calls).toEqual([
      { paths: calls[0]!.paths, drive: "C:\\", home: 3, make: false },
      { paths: calls[0]!.paths, drive: "C:\\", home: 3, make: true },
    ]);
    // The folders from the disk down, then the home and what is kept in it.
    expect(calls[0]!.paths).toEqual([
      "C:\\",
      "C:\\Users",
      "C:\\Users\\person",
      HOME,
      ...[
        "bots",
        "files",
        "task-files",
        "uploads",
        "record.sqlite",
        "record.sqlite-wal",
        "record.sqlite-shm",
        "record.sqlite-journal",
        "serve.json",
        "control.json",
        "control.json.new",
        LAUNCHER_FILE,
        "service.log",
        "service.log.1",
      ].map((name) => win32.join(HOME, name)),
    ]);
    // A folder above it missing too is made with it.
    const deeper = `${HOME}\\inner`;
    const both = windowsSays(ABOVE, { [HOME]: MADE, [deeper]: MADE });
    expect((await checkWindowsHome(deeper, "serve", both.read)).found).toBe("ready");
    expect(both.calls.map(({ home, make }) => ({ home, make }))).toEqual([
      { home: 4, make: false },
      { home: 4, make: true },
    ]);
    // One that is made wrong, or not at all, is refused.
    const wrong = windowsSays(ABOVE, { [HOME]: folder(OTHER, [allow(OTHER)]) });
    await expect(checkWindowsHome(HOME, "serve", wrong.read)).rejects.toThrow(
      `${HOME} belongs to another account; the engine leaves it as it is.`,
    );
    await expect(checkWindowsHome(HOME, "serve", windowsSays(ABOVE).read)).rejects.toThrow(
      `The engine could not make its home ${HOME}.`,
    );
  });

  it("makes a folder on the way to the home only where no other account could put one there first", async () => {
    // The disk's top folder lets any signed-in account add a folder, as a link in place of the one
    // serve is about to make, which the home would then be made through.
    const home = "C:\\work\\home";
    const { read, calls } = windowsSays(
      { "C:\\": ABOVE["C:\\"]! },
      { "C:\\work": MADE, [home]: MADE },
    );
    await expect(checkWindowsHome(home, "serve", read)).rejects.toThrow(
      "Another account on this computer can add to C:\\; give the engine a home in a folder only you can change.",
    );
    expect(calls.map(({ make }) => make)).toEqual([false]);
    // Under a folder only this user's can add to, as their own, it is made; a command finds none.
    expect(await check({ ...ABOVE }, "reach", home)).toBe("missing");
    const person = "C:\\Users\\person";
    const adds = folder(SYSTEM, [allow(ME), allow(OTHER, 0x2), allow(OTHER, 0x4)]);
    const deeper = `${person}\\work\\home`;
    for (const each of [allow(OTHER, 0x2), allow(OTHER, 0x4), allow(OTHER, 0x40000000)]) {
      const above = { ...ABOVE, [person]: folder(SYSTEM, [allow(ME), each]) };
      await expect(checkWindowsHome(deeper, "serve", windowsSays(above).read)).rejects.toThrow(
        `Another account on this computer can add to ${person}; give the engine a home in a folder only you can change.`,
      );
    }
    const made = windowsSays(ABOVE, { [`${person}\\work`]: MADE, [deeper]: MADE });
    expect((await checkWindowsHome(deeper, "serve", made.read)).found).toBe("ready");
    // The home itself, made right in such a folder, has nothing made through it: one put there
    // first is judged as it is.
    const engine = "C:\\engine";
    const top = windowsSays({ "C:\\": ABOVE["C:\\"]! }, { [engine]: MADE });
    expect((await checkWindowsHome(engine, "serve", top.read)).found).toBe("ready");
    const there = { ...ABOVE, [person]: adds };
    expect(
      (await checkWindowsHome(HOME, "serve", windowsSays(there, { [HOME]: MADE }).read)).found,
    ).toBe("ready");
  });

  it("refuses a home another account could open, and anything inside it another could open", async () => {
    const opens = (path: string) =>
      `Another account on this computer can open ${path}; the engine leaves it as it is.`;
    // Made in a folder of the disk's own, it inherits a rule for every signed-in account.
    const inherited = folder(ME, [
      allow(ADMINISTRATORS, FULL, OICI | INHERITED),
      allow(SYSTEM, FULL, OICI | INHERITED),
      allow(USERS, READ, OICI | INHERITED),
      allow(AUTHENTICATED_USERS, MODIFY, INHERITED),
    ]);
    await expect(check({ ...ABOVE, [HOME]: inherited })).rejects.toThrow(opens(HOME));
    for (const aces of [
      [allow(ME, FULL, OICI), allow(EVERYONE, READ)],
      // Passed on only to what is made inside.
      [allow(ME, FULL, OICI), allow(OTHER, FULL, OICI | INHERIT_ONLY)],
      // An entry Windows gave no SID for.
      [allow(ME, FULL, OICI), allow("")],
      // No access list at all lets everyone in.
      null,
    ]) {
      await expect(check({ ...ABOVE, [HOME]: folder(ME, aces) })).rejects.toThrow(opens(HOME));
    }
    const record = win32.join(HOME, "record.sqlite");
    await expect(
      check(
        { ...ABOVE, [HOME]: MADE, [record]: file(ME, [allow(ME), allow(USERS, READ)]) },
        "serve",
      ),
    ).rejects.toThrow(opens(record));
    const kept = win32.join(HOME, "control.json");
    await expect(
      check({ ...ABOVE, [HOME]: MADE, [kept]: file(OTHER, [allow(ME)]) }),
    ).rejects.toThrow(`${kept} belongs to another account; the engine leaves it as it is.`);
  });

  it("refuses a home, or its folder of bots, that passes no rule on to all that is made in it", async () => {
    // A file or folder made in it would take the process's own default access list instead.
    const passes = (path: string) =>
      `${path} does not pass its access list on to what is made in it; the engine leaves it as it is.`;
    for (const flags of [0, OI, CI, OICI | NO_PROPAGATE, OICI | NO_PROPAGATE | INHERIT_ONLY]) {
      await expect(
        check({ ...ABOVE, [HOME]: folder(ME, [allow(ME, FULL, flags)]) }),
      ).rejects.toThrow(passes(HOME));
    }
    // A deny rule passed on lets nothing in.
    const denies = folder(ME, [allow(ME), { ...deny(OTHER), flags: OICI }]);
    await expect(check({ ...ABOVE, [HOME]: denies })).rejects.toThrow(passes(HOME));
    const bots = win32.join(HOME, "bots");
    const flat = folder(ME, [allow(ME, FULL, INHERITED)]);
    await expect(check({ ...ABOVE, [HOME]: MADE, [bots]: flat }, "serve")).rejects.toThrow(
      passes(bots),
    );
    // One rule passed on all the way down is enough, though the home itself does not use it.
    for (const aces of [
      [allow(ME), allow(ME, FULL, OICI | INHERIT_ONLY)],
      [allow(ME), allow(CREATOR_OWNER, FULL, OICI | INHERIT_ONLY)],
    ]) {
      expect(await check({ ...ABOVE, [HOME]: folder(ME, aces) }, "serve")).toBe("ready");
    }
  });

  it("refuses a folder serve keeps or sweeps files in that is a link, not a folder, or open to another account", async () => {
    for (const name of ["files", "task-files", "uploads"]) {
      const path = win32.join(HOME, name);
      const serving = (item: HomeItem) => check({ ...ABOVE, [HOME]: MADE, [path]: item }, "serve");
      await expect(serving({ attributes: 0x10 | 0x400 })).rejects.toThrow(
        `${path} is a link; the engine reads nothing through one.`,
      );
      await expect(serving(MADE_FILE)).rejects.toThrow(`${path} is not a folder.`);
      await expect(
        serving(folder(ME, [allow(ME, FULL, OICI | INHERITED), allow(USERS, READ, OICI)])),
      ).rejects.toThrow(
        `Another account on this computer can open ${path}; the engine leaves it as it is.`,
      );
      // Made inside the home, it takes the home's rule; a command that reaches the engine reads none.
      expect(await serving(folder(ME, [allow(ME, FULL, OICI | INHERITED)]))).toBe("ready");
      expect(await check({ ...ABOVE, [HOME]: MADE, [path]: { attributes: 0x10 | 0x400 } })).toBe(
        "ready",
      );
    }
  });

  it("judges a task's folder and copy an earlier engine left as the home check judges what it keeps", async () => {
    const task = win32.join(HOME, "task-files", "t1");
    const copy = win32.join(task, "f1", "notes.txt");
    const places = [
      [task, "folder"],
      [copy, "file"],
    ] as const;
    const inherited = folder(ME, [allow(ME, FULL, OICI | INHERITED)]);
    const judged = (items: Record<string, HomeItem>) => {
      const said = windowsSays(items);
      return { done: checkWindowsPlaces(places, said.read), calls: said.calls };
    };
    const fine = judged({ [task]: inherited, [copy]: MADE_FILE });
    await fine.done;
    // Nothing is made, and no path is taken for a home or a folder above one.
    expect(fine.calls).toEqual([{ paths: [task, copy], drive: "C:\\", home: -1, make: false }]);
    await judged({ [task]: inherited }).done;
    await expect(
      judged({ [task]: folder(ME, [allow(ME, FULL, OICI), allow(EVERYONE, READ, OICI)]) }).done,
    ).rejects.toThrow(`Another account on this computer can open ${task}`);
    await expect(
      judged({ [task]: inherited, [copy]: file(ME, [allow(ME), allow(USERS, MODIFY)]) }).done,
    ).rejects.toThrow(`Another account on this computer can open ${copy}`);
    await expect(judged({ [task]: folder(OTHER, [allow(ME, FULL, OICI)]) }).done).rejects.toThrow(
      `${task} belongs to another account`,
    );
    await expect(judged({ [task]: folder(ME, [allow(ME)]) }).done).rejects.toThrow(
      `${task} does not pass its access list on`,
    );
    await expect(judged({ [task]: { attributes: 0x10 | 0x400 } }).done).rejects.toThrow(
      `${task} is a link`,
    );
    await expect(checkWindowsPlaces(places, async () => "not the facts")).rejects.toThrow(
      `The engine could not check who can open ${task}.`,
    );
  });

  it("refuses a home under a folder another account could move, delete or change", async () => {
    const changes = (path: string) =>
      `Another account on this computer can move or change ${path}; give the engine a home only you can change.`;
    // A folder made at the disk's top inherits that any signed-in account may change it.
    const shared = folder(ADMINISTRATORS, [
      allow(ADMINISTRATORS, FULL, OICI | INHERITED),
      allow(SYSTEM, FULL, OICI | INHERITED),
      allow(USERS, READ, OICI | INHERITED),
      allow(AUTHENTICATED_USERS, MODIFY, INHERITED),
      allow(AUTHENTICATED_USERS, SDGXGWGR, OICI | INHERIT_ONLY | INHERITED),
    ]);
    const home = "C:\\work\\home";
    await expect(
      check({ "C:\\": ABOVE["C:\\"]!, "C:\\work": shared, [home]: MADE }, "reach", home),
    ).rejects.toThrow(changes("C:\\work"));
    const person = "C:\\Users\\person";
    for (const right of [0x10000, 0x40000, 0x80000, 0x10000000, 0x40]) {
      const above = { ...ABOVE, [person]: folder(SYSTEM, [allow(ME), allow(OTHER, right)]) };
      await expect(check({ ...above, [HOME]: MADE })).rejects.toThrow(changes(person));
    }
    // Reading, listing, adding and a rule only for what is made inside are not changing.
    const harmless = folder(SYSTEM, [
      allow(ME),
      allow(OTHER, READ | 0x4 | 0x2),
      allow(OTHER, FULL, OICI | INHERIT_ONLY),
      deny(OTHER),
    ]);
    expect(await check({ ...ABOVE, [person]: harmless, [HOME]: MADE })).toBe("ready");
    // An entry Windows gave no rights or SID for, another account as the owner, no access list.
    for (const item of [
      folder(SYSTEM, [allow(ME), { type: 17, flags: 0, mask: -1, sid: "" }]),
      folder(OTHER, [allow(ME)]),
      folder(SYSTEM, null),
    ]) {
      await expect(check({ ...ABOVE, [person]: item, [HOME]: MADE })).rejects.toThrow(person);
    }
  });

  it("refuses a home on a drive subst made, whose folder's own folders above it were never read", async () => {
    // `subst S: C:\Users\other\shared` gives S: the disk of the folder it stands for.
    const home = "S:\\engine";
    const shared = "C:\\Users\\other\\shared";
    const there = windowsSays({ "S:\\": MADE, [home]: MADE });
    const standsFor = (root: string) => (root.toUpperCase() === "S:\\" ? shared : root);
    const refused = `${home} is on a drive that stands for ${shared}; give the engine a home by its path there.`;
    await expect(checkWindowsHome(home, "serve", there.read, standsFor)).rejects.toThrow(refused);
    await expect(checkWindowsHome(home, "reach", there.read, standsFor)).rejects.toThrow(refused);
    // Refused before anything is made there.
    const missing = windowsSays({ "S:\\": MADE }, { [home]: MADE });
    await expect(checkWindowsHome(home, "serve", missing.read, standsFor)).rejects.toThrow(refused);
    expect(missing.calls.map(({ make }) => make)).toEqual([false]);
    // A command finds a missing home missing, wherever it is: nothing in it is read.
    expect(
      (await checkWindowsHome(home, "reach", windowsSays({ "S:\\": MADE }).read, standsFor)).found,
    ).toBe("missing");
    // A drive whose root can't be named is not taken; a drive that is its own disk keeps its result.
    const unnamed = () => {
      throw new Error("not named");
    };
    await expect(checkWindowsHome(home, "serve", there.read, unnamed)).rejects.toThrow(
      `The engine could not check who can open ${home}.`,
    );
    expect((await checkWindowsHome(home, "serve", there.read, (root) => root)).found).toBe("ready");
    expect(
      (
        await checkWindowsHome(
          HOME,
          "serve",
          windowsSays({ ...ABOVE, [HOME]: MADE }).read,
          standsFor,
        )
      ).found,
    ).toBe("ready");
  });

  it("refuses links, the wrong kind of entry and a disk that is not this computer's own", async () => {
    const link = { attributes: 0x10 | 0x400 };
    await expect(check({ ...ABOVE, "C:\\Users\\person": link, [HOME]: MADE })).rejects.toThrow(
      "C:\\Users\\person is a link; the engine reads nothing through one.",
    );
    await expect(check({ ...ABOVE, [HOME]: link })).rejects.toThrow(`${HOME} is a link`);
    const kept = win32.join(HOME, "serve.json");
    await expect(
      check({ ...ABOVE, [HOME]: MADE, [kept]: { attributes: 0x20 | 0x400 } }),
    ).rejects.toThrow(`${kept} is a link`);
    await expect(check({ ...ABOVE, [HOME]: MADE_FILE })).rejects.toThrow(
      `${HOME} is not a folder.`,
    );
    await expect(check({ ...ABOVE, [HOME]: MADE, [kept]: MADE })).rejects.toThrow(
      `${kept} is not a file the engine made; it is left as it is.`,
    );
    await expect(check({ ...ABOVE, [HOME]: MADE, [kept]: "error" })).rejects.toThrow(
      `The engine could not check who can open ${kept}.`,
    );
    // What is below a link, which the script does not look at, is never judged.
    const throughLink: Record<string, HomeItem> = { ...ABOVE, [HOME]: link };
    const cut: HomeFactsReader = async (paths, _drive, home) =>
      printed(paths.map((path, index) => (index <= home ? throughLink[path]! : "unread")));
    await expect(checkWindowsHome(HOME, "serve", cut)).rejects.toThrow(`${HOME} is a link`);
    // One the script did not look at, where it would have, is not taken.
    await expect(
      checkWindowsHome(HOME, "reach", async (paths) =>
        printed(paths.map((path) => ({ ...ABOVE, [HOME]: MADE })[path] ?? "unread")),
      ),
    ).rejects.toThrow(`The engine could not check who can open ${win32.join(HOME, "serve.json")}.`);

    // On another computer's disk, a removable one or one without access lists, the script looks at
    // no path, and the home is neither judged nor made.
    const elsewhere = `${HOME} is not a folder on this computer's own disk; give the engine a home there.`;
    for (const drive of ["4|", "2|", "1|", "3|FAT32", "3|exFAT", "3|"]) {
      const calls: boolean[] = [];
      const read: HomeFactsReader = async (paths, _drive, _home, make) => {
        calls.push(make);
        return printed(
          paths.map(() => "unread"),
          drive,
        );
      };
      await expect(checkWindowsHome(HOME, "serve", read)).rejects.toThrow(elsewhere);
      expect(calls).toEqual([false]);
    }
  });

  it("refuses another spelling of a local path, or another computer's, before it asks Windows anything", async () => {
    const { read, calls } = windowsSays({});
    for (const home of [
      "\\\\?\\C:\\Users\\person\\h",
      "\\\\.\\C:\\Users\\person\\h",
      "//?/C:/engine/person/h",
      "\\\\localhost\\C$\\Users\\person\\h",
      "\\\\server\\share\\h",
      "//server/share/h",
      // Not complete, which `resolve` would take for folders on this disk.
      "\\\\server",
      "\\/server",
      "/\\server\\share",
      "//./",
      "//?/",
      // `resolve` takes this for a folder on this disk named `??`.
      "\\??\\UNC\\server\\share\\h",
      "C:\\Users\\person\\h?",
      "C:\\Users\\person\\h*",
      "C:\\Users\\person\\<h>",
      'C:\\Users\\person\\"h"',
      "C:\\Users\\person\\h|x",
      "C:\\Users\\person\\h.",
      "C:\\Users\\person\\h ",
      "C:\\Users\\person.\\h",
      "C:\\Users\\person\\h::$DATA",
      "C:\\Users\\person\\h:stream\\inner",
      "C:\\",
    ]) {
      await expect(checkWindowsHome(home, "serve", read)).rejects.toThrow(
        `${home} is not a folder on this computer's own disk; give the engine a home there.`,
      );
    }
    expect(calls).toEqual([]);
  });

  it("checks a drive alone or a folder from the current one as its full path, and gives that path", async () => {
    // The current folder on a drive this computer has no folder kept for, made up: nothing here
    // is ever opened, and nothing at the top of a drive is named.
    const work = "Q:\\fixture\\work";
    vi.spyOn(process, "cwd").mockReturnValue(work);
    onTestFinished(() => void vi.restoreAllMocks());
    const kept = (home: string) => ["serve.json", "control.json"].map((name) => `${home}\\${name}`);
    for (const [given, full] of [
      ["Q:", work],
      ["Q:.", work],
      ["eng", `${work}\\eng`],
      ["Q:eng", `${work}\\eng`],
      [".\\eng\\..\\eng", `${work}\\eng`],
    ] as const) {
      const { read, calls } = windowsSays({});
      expect(await checkWindowsHome(given, "reach", read)).toEqual({
        home: full,
        found: "missing",
      });
      const { paths } = calls[0]!;
      expect(paths.slice(paths.indexOf(full))).toEqual([full, ...kept(full)]);
      // Joined to the drive alone, a name would be at the drive's top instead.
      for (const path of kept("Q:")) expect(paths).not.toContain(path);
    }
    const made = windowsSays({ ...ABOVE }, { "Q:\\": MADE, "Q:\\fixture": MADE, [work]: MADE });
    const serving = await checkWindowsHome("Q:", "serve", made.read, (root) => root);
    expect(serving).toEqual({ home: work, found: "ready" });
    expect(made.calls.map(({ paths, home }) => paths[home])).toEqual([work, work]);
  });

  it("refuses when Windows PowerShell fails or prints anything but its facts", async () => {
    const failing: HomeFactsReader = () => Promise.reject(new Error("powershell failed"));
    await expect(checkWindowsHome(HOME, "reach", failing)).rejects.toThrow(
      `The engine could not check who can open ${HOME}.`,
    );
    const facts = printed([...Object.values(ABOVE), MADE, "missing", "missing"]);
    expect(parseHomeFacts(facts, 6)).toMatchObject({ me: ME, drive: { type: 3, format: "NTFS" } });
    expect(parseHomeFacts(printed(["unread"], "4|"), 1)).toEqual({
      me: ME,
      drive: { type: 4, format: "" },
      items: ["unread"],
    });
    for (const other of [
      "",
      facts.replace(`me|${ME}`, "me|someone"),
      facts.replace("drive|3|NTFS", "drive|three|NTFS"),
      facts.replace("\r\n5|missing", ""),
      facts.replace("5|missing", "6|missing"),
      facts.replace("5|missing", "5|missing|more"),
      facts.replace("5|missing", "5|unread|more"),
      facts.replace("5|missing", "5|16|S-1-5-18"),
      facts.replace("5|missing", "5|16|S-1-5-18|0,0,1,x"),
      `${facts}extra\r\n`,
    ]) {
      expect(parseHomeFacts(other, 6)).toBeUndefined();
      await expect(checkWindowsHome(HOME, "reach", async () => other)).rejects.toThrow(
        `The engine could not check who can open ${HOME}.`,
      );
    }
  });
});

/** Windows PowerShell, with no module path from a PowerShell 7 that may have started the test. */
const powershell = (script: string, values: Record<string, string>): string =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"),
      ),
      ...values,
    },
  });

/**
 * The owner, each access entry's SID and the access list as SDDL of `path`, and this user's SID,
 * read from the binary form, so an account SDDL writes as two letters is compared as its SID.
 */
function accessOf(path: string) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "if ([IO.Directory]::Exists($env:ACCESS_PATH)) { $acl = [IO.Directory]::GetAccessControl($env:ACCESS_PATH) }",
    "else { $acl = [IO.File]::GetAccessControl($env:ACCESS_PATH) }",
    "$raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)",
    "$raw.Owner.Value",
    "@(foreach ($ace in $raw.DiscretionaryAcl) { $ace.SecurityIdentifier.Value }) -join ','",
    "$acl.GetSecurityDescriptorSddlForm('Access')",
  ].join("\n");
  const [me, owner, sids, sddl] = powershell(script, { ACCESS_PATH: path }).trim().split(/\r?\n/);
  return { me, owner, sids, sddl };
}

/** Makes each folder this user's alone, with one rule of theirs passed on as its pair says. */
const madeWith = (folders: readonly (readonly [string, string])[]) =>
  powershell(
    [
      "$ErrorActionPreference = 'Stop'",
      "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User",
      "$paths = $env:MADE_PATHS.Split([char]10)",
      "$passed = $env:MADE_PASSED.Split([char]10)",
      "for ($i = 0; $i -lt $paths.Length; $i++) {",
      "  $acl = New-Object Security.AccessControl.DirectorySecurity",
      "  $acl.SetOwner($me)",
      "  $acl.SetAccessRuleProtection($true, $false)",
      "  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($me, 'FullControl', $passed[$i], 'None', 'Allow')))",
      "  [void][IO.Directory]::CreateDirectory($paths[$i], $acl)",
      "}",
    ].join("\n"),
    {
      MADE_PATHS: folders.map(([path]) => path).join("\n"),
      MADE_PASSED: folders.map(([, passed]) => passed).join("\n"),
    },
  );

/** The check's own Windows PowerShell run, with what it was given and printed for each run. */
function printedBy() {
  const runs: { paths: readonly string[]; make: boolean; drive: string; lines: string[] }[] = [];
  const read: HomeFactsReader = async (paths, drive, home, make) => {
    const stdout = await readHomeFacts(paths, drive, home, make);
    const [, driveLine = "", ...lines] = stdout.split(/\r?\n/).filter((line) => line !== "");
    runs.push({ paths, make, drive: driveLine, lines });
    return stdout;
  };
  return { read, runs };
}

describe.runIf(process.platform === "win32")("the Windows home check on this computer", () => {
  // First, so its runs are this file's first. Each run ends within POWERSHELL_MS, so 125 seconds
  // hold both, and a failure gives only each run's outcome and seconds, never a path or what
  // Windows PowerShell printed: a slow run, one killed at that limit and one that never started
  // each read differently.
  it("gives a folder's facts twice, the second within a test's 15 seconds", async () => {
    const folder = tempDir("home-windows-");
    const runs: { outcome: string; seconds: number }[] = [];
    for (let run = 0; run < 2; run += 1) {
      const started = performance.now();
      const outcome = await readHomeFacts([folder], win32.parse(folder).root, 0, false).then(
        (stdout) => (parseHomeFacts(stdout, 1) === undefined ? "other output" : "facts"),
        (error: { code?: unknown; killed?: boolean }) =>
          error.killed === true ? "killed at the limit" : `failed with ${String(error.code)}`,
      );
      runs.push({ outcome, seconds: Math.round((performance.now() - started) / 100) / 10 });
    }
    const said = JSON.stringify(runs);
    expect(
      runs.map(({ outcome }) => outcome),
      said,
    ).toEqual(["facts", "facts"]);
    expect(runs[1]!.seconds, said).toBeLessThan(15);
    expect(2 * POWERSHELL_MS).toBeLessThan(125_000);
  }, 125_000);

  it("makes a missing home for serve with one rule of this user's, and never for a command", async () => {
    const home = join(tempDir("home-windows-"), "above", "home");
    expect(await checkWindowsHome(home, "reach")).toEqual({ home, found: "missing" });
    expect(existsSync(win32.dirname(home))).toBe(false);
    expect(await checkWindowsHome(home, "serve")).toEqual({ home, found: "ready" });
    for (const made of [home, win32.dirname(home)]) {
      const access = accessOf(made);
      expect(access.owner).toBe(access.me);
      expect(access.sids).toBe(access.me);
      expect(access.sddl).toMatch(/^D:P\(A;OICI;FA;;;[^)]+\)$/);
    }
    // What is made inside takes that rule alone.
    mkdirSync(join(home, "bots"));
    writeFileSync(join(home, "serve.json"), "{}\n");
    const kept = accessOf(join(home, "serve.json"));
    expect(kept.sids).toBe(kept.me);
    expect(kept.sddl).toMatch(/^D:\(A;ID;FA;;;[^)]+\)$/);
    expect((await checkWindowsHome(home, "serve")).found).toBe("ready");
    expect((await checkWindowsHome(home, "reach")).found).toBe("ready");
  });

  it("takes a folder made the usual way in this user's own temporary folder", async () => {
    const home = join(tempDir("home-windows-"), "home");
    mkdirSync(home);
    expect(await checkWindowsHome(home, "reach")).toEqual({ home, found: "ready" });
  });

  it("refuses a home of this user's alone whose rule files made in it would not take, and writes nothing there", async () => {
    const root = tempDir("home-windows-");
    // One rule of this user's, passed on to nothing, or to folders alone.
    const homes = [
      [join(root, "none"), "None"],
      [join(root, "folders"), "ContainerInherit"],
    ] as const;
    madeWith(homes);
    for (const [home] of homes) {
      await expect(checkWindowsHome(home, "serve")).rejects.toThrow(
        `${home} does not pass its access list on to what is made in it; the engine leaves it as it is.`,
      );
      expect(readdirSync(home)).toEqual([]);
    }
  });

  it("looks at nothing below a junction, though a home with its files is there", async () => {
    const root = tempDir("home-windows-");
    const target = join(root, "target");
    mkdirSync(join(target, "home", "bots"), { recursive: true });
    for (const name of ["serve.json", "control.json", "record.sqlite"]) {
      writeFileSync(join(target, "home", name), "");
    }
    const through = join(root, "through");
    symlinkSync(target, through, "junction");
    const { read, runs } = printedBy();
    await expect(checkWindowsHome(join(through, "home"), "serve", read)).rejects.toThrow(
      `${through} is a link; the engine reads nothing through one.`,
    );
    expect(runs.map(({ make }) => make)).toEqual([false]);
    const { paths, lines } = runs[0]!;
    const at = paths.indexOf(through);
    // The junction's attributes alone, then nothing after it.
    expect(lines[at]).toMatch(new RegExp(`^${at}\\|\\d+$`));
    expect(Number(lines[at]!.split("|")[1]) & 0x400).toBe(0x400);
    expect(lines.slice(at + 1)).toEqual(paths.slice(at + 1).map((_, i) => `${at + 1 + i}|unread`));
    expect(lines).toHaveLength(paths.length);
  });

  it("looks at no path, and makes nothing, on a drive that is not this computer's own disk", async () => {
    // A letter Windows has no drive for: nothing, not even a share, is behind it.
    const letters = powershell("[Environment]::GetLogicalDrives() -join ','", {}).trim();
    const free = "ZYXWVUTSRQPONMLKJIHGFEDB"
      .split("")
      .find((letter) => !letters.toUpperCase().includes(`${letter}:`));
    expect(free).toBeDefined();
    const home = `${free}:\\clawtrate-home-check\\home`;
    const { read, runs } = printedBy();
    await expect(checkWindowsHome(home, "serve", read)).rejects.toThrow(
      `${home} is not a folder on this computer's own disk; give the engine a home there.`,
    );
    expect(runs.map(({ make }) => make)).toEqual([false]);
    const { paths, drive } = runs[0]!;
    expect(drive).toMatch(/^drive\|1\|$/);
    expect(runs[0]!.lines).toEqual(paths.map((_, i) => `${i}|unread`));
  });

  it("refuses a home reached through a junction, and makes nothing at its target", async () => {
    const root = tempDir("home-windows-");
    const target = join(root, "target");
    mkdirSync(target);
    symlinkSync(target, join(root, "through"), "junction");
    for (const home of [join(root, "through"), join(root, "through", "home")]) {
      await expect(checkWindowsHome(home, "serve")).rejects.toThrow(
        `${join(root, "through")} is a link; the engine reads nothing through one.`,
      );
    }
    expect(readdirSync(target)).toEqual([]);
  });

  it("refuses a file in the home's place, a folder in a file's, and a file with another name", async () => {
    const root = tempDir("home-windows-");
    const home = join(root, "home");
    writeFileSync(home, "");
    await expect(checkWindowsHome(home, "serve")).rejects.toThrow(`${home} is not a folder.`);

    const other = join(root, "other");
    await checkWindowsHome(other, "serve");
    mkdirSync(join(other, "serve.json"));
    await expect(checkWindowsHome(other, "reach")).rejects.toThrow(
      `${join(other, "serve.json")} is not a file the engine made; it is left as it is.`,
    );
    const third = join(root, "third");
    await checkWindowsHome(third, "serve");
    const kept = join(third, "control.json");
    writeFileSync(kept, "{}\n");
    linkSync(kept, join(root, "second-name"));
    await expect(checkWindowsHome(third, "reach")).rejects.toThrow(
      `${kept} has more than one name; the engine leaves it as it is.`,
    );
  });
});
