// What Clawtrate does with its entry in Windows' startup list (#5665), on a list in memory that
// keeps the entry and the person's choice in Windows apart, as the registry does. The registry
// itself is in sign-in-start.windows.test.ts, and the installer's part in
// e2e-updates/windows-links-install-modes.spec.ts.
import type { ClawtrateState } from "@clawtrate/core";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { APP_ID } from "../src/main/identity.ts";
import { addedOnceFile, type AddedOnce } from "../src/main/login-item.ts";
import {
  botsLiveHere,
  personsOwnWindowsApp,
  signInCommand,
  signInStart,
  windowsStartupList,
  type StartupList,
  type StartupLook,
} from "../src/main/sign-in-start.ts";

const HOME = "C:\\Users\\sam\\AppData\\Local\\Programs\\Clawtrate";
const OURS = `"${HOME}\\Clawtrate.exe" --at-login`;

/** A PC: its registry, the apps on its disk, the setting, the bots and Clawtrate's own mark. */
function pc(over: Partial<ReturnType<typeof start>> = {}) {
  const it = { ...start(), ...over };
  const look = (did = false): StartupLook => ({
    entry: it.entry === null ? null : { text: it.entry },
    windows: it.windows,
    forOne: it.forOne,
    forEveryone: it.forEveryone,
    did,
  });
  const list: StartupList = {
    look: async () => look(),
    async write(before, command) {
      it.calls.push(`write ${command}`);
      if (it.entry !== before || it.refuses) return look();
      it.entry = command;
      return look(true);
    },
    async remove(before) {
      it.calls.push(`remove ${before}`);
      it.beforeRemove?.();
      if (it.entry !== before || it.refuses) return look();
      it.entry = null;
      return look(true);
    },
  };
  const once: AddedOnce = {
    added: () => it.marked,
    mark: () => it.keepsMark && (it.marked = true),
    unmark: () => void (it.marked = false),
  };
  /** A start of Clawtrate from `folder`, and what Settings says once it has looked. */
  const settle = (folder = HOME) =>
    signInStart({
      list,
      app: `${folder}\\Clawtrate.exe`,
      keepsRunning: () => it.keeps,
      bots: () => it.bots,
      once,
      exists: (path) => it.apps.some((app) => app.toLowerCase() === path.toLowerCase()),
      isSame: (one, other) => one.toLowerCase() === other.toLowerCase(),
    }).settle();
  return { it, settle, list, once };
}
const start = () => ({
  entry: null as string | null,
  windows: "on" as StartupLook["windows"],
  forOne: HOME as string | null,
  forEveryone: null as string | null,
  apps: [`${HOME}\\Clawtrate.exe`],
  keeps: true,
  bots: true as boolean | null,
  marked: false,
  keepsMark: true,
  /** The registry takes no change, as under a policy. */
  refuses: false,
  beforeRemove: null as (() => void) | null,
  calls: [] as string[],
});

describe("#5665: Clawtrate opens as its person signs in to Windows", () => {
  it("#5665: adds its entry once bots live here with Keep running on, and only once", async () => {
    const { it: here, settle } = pc({ bots: false });
    expect(await settle()).toBe("none");
    here.bots = null;
    expect(await settle()).toBe("none");
    expect(here.calls).toEqual([]);
    here.bots = true;
    expect(await settle()).toBe("on");
    expect(here.entry).toBe(OURS);
    expect(signInCommand(HOME)).toBe(OURS);
    expect(await settle()).toBe("on");
    expect(here.calls).toEqual([`write ${OURS}`]);
  });

  it("#5665: takes its entry away as the setting goes off and as the last bot leaves, and adds it again after", async () => {
    const { it: here, settle } = pc();
    await settle();
    here.keeps = false;
    expect(await settle()).toBe("none");
    expect(here.entry).toBeNull();
    here.keeps = true;
    expect(await settle()).toBe("on");
    expect(here.entry).toBe(OURS);
    here.bots = false;
    expect(await settle()).toBe("none");
    expect(here.entry).toBeNull();
    // An engine that hasn't said which bots it has takes nothing away.
    here.bots = true;
    await settle();
    here.bots = null;
    expect(await settle()).toBe("on");
    expect(here.entry).toBe(OURS);
  });

  it("#5665: off in Windows stays off through the setting, an update, a reinstall and a moved install", async () => {
    const { it: here, settle } = pc();
    await settle();
    here.windows = "off";
    here.calls.length = 0;
    // Each later start, as after an update: nothing is written.
    expect(await settle()).toBe("off-in-windows");
    expect(here.calls).toEqual([]);
    // The setting off and on: listed again so it can be turned on in Windows, and still off there.
    here.keeps = false;
    expect(await settle()).toBe("none");
    expect(here.windows).toBe("off");
    here.keeps = true;
    expect(await settle()).toBe("off-in-windows");
    expect(here.entry).toBe(OURS);
    expect(here.windows).toBe("off");
    // Uninstalled, with the entry and the mark, and installed again.
    here.entry = null;
    here.marked = false;
    expect(await settle()).toBe("off-in-windows");
    expect(here.windows).toBe("off");
    // Installed elsewhere, with the old entry left: one that is off isn't touched.
    here.calls.length = 0;
    here.forOne = "D:\\Clawtrate";
    here.apps = ["D:\\Clawtrate\\Clawtrate.exe"];
    expect(await settle("D:\\Clawtrate")).toBe("off-in-windows");
    expect(here.entry).toBe(OURS);
    expect(here.calls).toEqual([]);
    // Turned on in Windows by the person, it is put right at the next look.
    here.windows = "on";
    expect(await settle("D:\\Clawtrate")).toBe("on");
    expect(here.entry).toBe('"D:\\Clawtrate\\Clawtrate.exe" --at-login');
  });

  it("#5665: a choice in Windows that can't be read counts as off, and adds nothing", async () => {
    const { it: here, settle } = pc({ windows: "unreadable" });
    expect(await settle()).toBe("off-in-windows");
    expect(here.calls).toEqual([]);
    expect(here.marked).toBe(false);
    here.entry = '"C:\\Gone\\Clawtrate.exe" --at-login';
    expect(await settle()).toBe("off-in-windows");
    here.entry = OURS;
    expect(await settle()).toBe("off-in-windows");
    expect(here.calls).toEqual([]);
  });

  it("#5665: an entry the person deleted is never added again, also after the setting went off and on", async () => {
    const { it: here, settle } = pc();
    await settle();
    here.entry = null;
    here.calls.length = 0;
    expect(await settle()).toBe("removed");
    here.keeps = false;
    expect(await settle()).toBe("none");
    here.keeps = true;
    expect(await settle()).toBe("removed");
    here.bots = false;
    await settle();
    here.bots = true;
    expect(await settle()).toBe("removed");
    expect(here.calls).toEqual([]);
  });

  it("#5665: an entry deleted by the person just as Clawtrate takes it away counts as theirs", async () => {
    const { it: here, settle } = pc();
    await settle();
    here.keeps = false;
    here.beforeRemove = () => (here.entry = null);
    await settle();
    here.beforeRemove = null;
    here.keeps = true;
    expect(await settle()).toBe("removed");
  });

  it("#5665: the mark is kept before the entry is written, and without it nothing is", async () => {
    const { it: here, settle } = pc({ keepsMark: false });
    expect(await settle()).toBe("none");
    expect(here.calls).toEqual([]);
  });

  it("#5665: an entry Windows doesn't take leaves no mark, so a later look tries again", async () => {
    const { it: here, settle } = pc({ refuses: true });
    expect(await settle()).toBe("none");
    expect(here.marked).toBe(false);
    here.refuses = false;
    expect(await settle()).toBe("on");
    // One it can't take away keeps the mark.
    here.refuses = true;
    here.keeps = false;
    expect(await settle()).toBe("none");
    expect(here.entry).toBe(OURS);
    expect(here.marked).toBe(true);
  });

  it("#5665: an entry that starts an app that is gone is put right, or taken away when none is wanted", async () => {
    const old = '"C:\\Old\\Clawtrate.exe" --at-login';
    const { it: here, settle } = pc({ entry: old, marked: true });
    expect(await settle()).toBe("on");
    expect(here.entry).toBe(OURS);
    here.entry = old;
    here.keeps = false;
    await settle();
    expect(here.entry).toBeNull();
  });

  it.each([
    ["another copy of Clawtrate", '"E:\\Clawtrate\\Clawtrate.exe" --at-login'],
    ["this copy without its switch", `"${HOME}\\Clawtrate.exe"`],
    ["this copy with more", `${OURS} --more`],
    ["another program", '"C:\\Other\\Other.exe" --at-login'],
    ["nothing", ""],
  ])("#5665: an entry under its name that starts %s is left as it is", async (_what, entry) => {
    const { it: here, settle } = pc({
      entry,
      apps: [`${HOME}\\Clawtrate.exe`, "E:\\Clawtrate\\Clawtrate.exe"],
    });
    expect(await settle()).toBe("none");
    here.keeps = false;
    expect(await settle()).toBe("none");
    here.bots = false;
    expect(await settle()).toBe("none");
    expect(here.entry).toBe(entry);
    expect(here.calls).toEqual([]);
  });

  it("#5665: installed for everyone it adds nothing and says so, and takes away what its own earlier copy left", async () => {
    const all = "C:\\Program Files\\Clawtrate";
    const { it: here, settle } = pc({
      forOne: null,
      forEveryone: all,
      apps: [`${all}\\Clawtrate.exe`],
    });
    expect(await settle(all)).toBe("everyone");
    expect(here.calls).toEqual([]);
    here.entry = OURS;
    expect(await settle(all)).toBe("everyone");
    expect(here.entry).toBeNull();
    // With the setting off there is nothing to say.
    here.keeps = false;
    expect(await settle(all)).toBe("none");
    // Another copy, for this account alone, is still there and opens at sign-in.
    here.keeps = true;
    here.apps.push(`${HOME}\\Clawtrate.exe`);
    here.forOne = HOME;
    here.entry = OURS;
    expect(await settle(all)).toBe("none");
    expect(here.entry).toBe(OURS);
    // That copy's own start keeps its entry, with the one for everyone beside it.
    expect(await settle()).toBe("on");
  });

  it("#5665: a copy no installer put there has no entry, and a path too long for Windows adds none", async () => {
    const { it: here, settle } = pc({ entry: OURS, marked: true });
    expect(await settle("C:\\Downloads\\win-unpacked")).toBe("none");
    here.keeps = false;
    expect(await settle("C:\\Downloads\\win-unpacked")).toBe("none");
    expect(here.entry).toBe(OURS);
    const long = `C:\\${"a".repeat(250)}`;
    const far = pc({ forOne: long });
    expect(await far.settle(long)).toBe("none");
    expect([...here.calls, ...far.it.calls]).toEqual([]);
  });

  it("#5665: looks run one at a time, and a look that fails changes nothing and says nothing", async () => {
    const { it: here, list, once } = pc();
    let going = 0;
    const look = vi.fn(async () => {
      expect(++going).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      going -= 1;
      if (look.mock.calls.length === 1) throw new Error("no PowerShell");
      return list.look();
    });
    const keeper = signInStart({
      list: { ...list, look },
      app: `${HOME}\\Clawtrate.exe`,
      keepsRunning: () => here.keeps,
      bots: () => here.bots,
      once,
      exists: () => true,
    });
    const first = keeper.settle();
    await vi.waitFor(() => expect(look).toHaveBeenCalledOnce());
    // Asked twice while the first runs: one more look answers both, with what holds by then.
    const [second, third] = [keeper.settle(), keeper.settle()];
    expect(await first).toBe("none");
    expect(here.calls).toEqual([]);
    expect(await Promise.all([second, third])).toEqual(["on", "on"]);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it("#5665: only a person's own installed Windows app has an entry", () => {
    expect(personsOwnWindowsApp("win32", true, "production")).toBe(true);
    expect(personsOwnWindowsApp("win32", false, "production")).toBe(false);
    expect(personsOwnWindowsApp("win32", true, "sandbox")).toBe(false);
    expect(personsOwnWindowsApp("darwin", true, "production")).toBe(false);
  });

  it("#5665: bots live here only as this PC's own engine lists one, and nothing is known before it has", () => {
    const state = (over: object) =>
      ({
        connection: { status: "connected" },
        discovery: { botsRead: { gatewayId: "here", target: 1, connectedAt: 1 } },
        bots: [{ id: "a" }],
        tasksByBot: {},
        ...over,
      }) as unknown as ClawtrateState;
    expect(botsLiveHere(state({}))).toBe(true);
    expect(botsLiveHere(state({ bots: [] }))).toBe(false);
    expect(botsLiveHere(state({ bots: [], discovery: { botsRead: null } }))).toBeNull();
    expect(botsLiveHere(state({ connection: { status: "connecting" }, bots: [] }))).toBeNull();
    expect(botsLiveHere(null)).toBeNull();
  });

  it("#5665: the mark is a file in the data folder", () => {
    const once = addedOnceFile(join(tempDir("sign-in-"), "sign-in-start"));
    expect(once.added()).toBe(false);
    expect(once.mark()).toBe(true);
    expect(once.added()).toBe(true);
    once.unmark();
    expect(once.added()).toBe(false);
  });
});

describe("#5665: what is asked of the registry", () => {
  const said = (text: string) => `text ${Buffer.from(text).toString("base64")}`;

  it("#5665: names Clawtrate's own value, and gives a folder's name back in any letters", async () => {
    const run = vi.fn(async () => ({
      stdout: `${said('"C:\\Büro 漢\\Clawtrate.exe" --at-login')}|off|${said("C:\\Büro 漢")}|none|True`,
    }));
    const list = windowsStartupList(undefined, run);
    expect(await list.remove("the old one")).toEqual({
      entry: { text: '"C:\\Büro 漢\\Clawtrate.exe" --at-login' },
      windows: "off",
      forOne: "C:\\Büro 漢",
      forEveryone: null,
      did: true,
    });
    const [script, values] = run.mock.calls[0] as unknown as [string, Record<string, string>];
    expect(values).toEqual({
      CLAWTRATE_SIGN_IN_NAME: APP_ID,
      CLAWTRATE_SIGN_IN_RUN: "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
      CLAWTRATE_SIGN_IN_APPROVED:
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run",
      CLAWTRATE_SIGN_IN_INSTALL: "Software\\ccda9b3a-da36-5fc3-9c37-0011d2510f25",
      CLAWTRATE_SIGN_IN_DO: "remove",
      CLAWTRATE_SIGN_IN_BEFORE: "the old one",
      CLAWTRATE_SIGN_IN_COMMAND: "",
    });
    // The person's choice in Windows is only ever read, and only the entry's key is opened to write.
    expect(script.match(/CLAWTRATE_SIGN_IN_APPROVED/g)).toHaveLength(1);
    expect(script).toContain("$choice=Read-Value $user $env:CLAWTRATE_SIGN_IN_APPROVED $name");
    expect(script.match(/CreateSubKey\([^)]*\)|OpenSubKey\([^)]*,[^)]*\)/g)).toEqual([
      "CreateSubKey($run)",
      "OpenSubKey($run,$true)",
    ]);
    expect(script.match(/\.(?:SetValue|DeleteValue|DeleteSubKey\w*)\(\$?\w*/g)).toEqual([
      ".SetValue($name",
      ".DeleteValue($name",
    ]);
  });

  it("#5665: an entry of another kind has no text, and an answer cut short is no answer", async () => {
    const answers = ["other|unreadable|none|none|False", "none|on", ""];
    const list = windowsStartupList(undefined, async () => ({ stdout: answers.shift()! }));
    expect(await list.look()).toMatchObject({ entry: { text: null }, windows: "unreadable" });
    await expect(list.look()).rejects.toThrow("no answer");
    await expect(list.look()).rejects.toThrow("no answer");
  });
});
