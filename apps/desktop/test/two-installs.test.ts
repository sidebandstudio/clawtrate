// A PC can have two copies of Clawtrate, one for every user and one for a single account. An
// uninstaller has the list of the files its own version installed, so in the other copy's folder it
// could remove a person's file (#8783). nsis-stand-in.ts runs the templates' and installer.nsh's own
// lines over made-up folders. Nothing here runs on Windows.

import { beforeEach, expect, it } from "vitest";
import { Computer, UNINSTALLER } from "./nsis-stand-in.ts";

const USER = "C:\\Local\\Programs\\Clawtrate";
const MACHINE = "C:\\Program Files\\Clawtrate";
const APP = ["Clawtrate.exe", "resources\\app.asar"];
/** Only the old version installed this file. */
const GONE = "zz-gone.dll";
const OLD = [...APP, GONE];
const TEMPORARY = "T:\\plugins\\old-uninstaller.exe";
const look = (folder: string) => `look for a running Clawtrate in ${folder}`;
const close = (folder: string) => `close Clawtrate in ${folder}`;

let pc: Computer;
beforeEach(() => {
  pc = new Computer();
});

/** An old copy for every user and a new one for this account, which holds a file of the person's. */
function two(user = "new") {
  pc.install("HKLM", MACHINE, "old", OLD);
  pc.install("HKCU", USER, user, user === "old" ? OLD : APP);
  if (user === "new") pc.files.set(`${USER}\\${GONE}`, "mine");
  pc.running.add(MACHINE).add(USER);
}

/** Everything on the computer that an uninstall can change. */
const state = () => ({
  files: [...pc.files].filter(([path]) => !path.startsWith("T:")),
  registry: [...pc.registry],
  running: [...pc.running],
});

for (const [what, args, pick] of [
  ["a silent uninstall that doesn't say which copy", "/S", undefined],
  ["a silent uninstall told to remove the other copy", "/S /currentuser", undefined],
  ["the wizard with the other copy picked", "", "one"],
] as const)
  it(`#8783: ${what} stops before it closes or removes anything`, () => {
    two();
    const before = state();
    expect(pc.uninstall(MACHINE, args, pick)).toBe(2);
    expect(state()).toEqual(before);
    // Only the wizard has somebody to tell. A message without an answer would hold a silent run.
    expect(pc.did).toEqual(
      pick
        ? [expect.stringMatching(/not the one for the Clawtrate in this folder:[^]*Programs/)]
        : [],
    );
  });

it("#8783: a silent uninstall that doesn't say which copy stops also when both are the same version", () => {
  two("old");
  const before = state();
  expect(pc.uninstall(MACHINE, "/S")).toBe(2);
  expect(state()).toEqual(before);
});

it("#8783: the uninstaller of a copy Windows doesn't know leaves the known copy's folder alone", () => {
  two();
  const stray = "D:\\Old\\Clawtrate";
  pc.install("HKLM", stray, "old", OLD);
  pc.registry.set("HKLM install InstallLocation", MACHINE);
  const before = state();
  expect(pc.uninstall(stray, "/S")).toBe(2);
  expect(state()).toEqual(before);
});

it("#8783: a folder whose uninstaller is gone keeps its files from another copy's uninstaller", () => {
  two();
  pc.files.delete(`${USER}\\${UNINSTALLER}`);
  const before = state();
  expect(pc.uninstall(MACHINE, "/S /currentuser")).toBe(2);
  expect(state()).toEqual(before);
});

it("#8783: an uninstaller that can't be compared removes nothing", () => {
  pc.install("HKCU", USER, "old", OLD);
  pc.unreadable = true;
  const before = state();
  expect(pc.uninstall(USER, "/S /currentuser")).toBe(2);
  expect(state()).toEqual(before);
});

for (const [hive, folder, mode] of [
  ["HKLM", MACHINE, "/allusers"],
  ["HKCU", USER, "/currentuser"],
] as const)
  it(`#8783: beside another copy, the command Windows keeps for ${hive} still removes the copy it names`, () => {
    two();
    expect(pc.uninstall(folder, `${mode} /S`)).toBe(0);
    expect(pc.left(folder)).toEqual(hive === "HKCU" ? [GONE] : []);
    const other = hive === "HKCU" ? MACHINE : USER;
    expect([...pc.running]).toEqual([other]);
    expect(pc.left(other)).toEqual(OLD);
    expect(pc.registry.has(`${hive} install InstallLocation`)).toBe(false);
    expect(pc.registry.size).toBe(2);
  });

it("#8783: one folder that Windows has for both can still be uninstalled", () => {
  pc.install("HKLM", USER, "old", OLD);
  pc.install("HKCU", USER, "old", OLD);
  expect(pc.uninstall(USER, "/S /currentuser")).toBe(0);
  expect(pc.left(USER)).toEqual([]);
});

it("#8783: a silent uninstall looks for a running Clawtrate in the folder it settles on", () => {
  // The same version, copied by hand to a second folder.
  const copied = "D:\\Copied\\Clawtrate";
  pc.install("HKCU", copied, "new", APP);
  pc.install("HKCU", USER, "new", APP);
  pc.running.add(USER);
  expect(pc.uninstall(copied, "/S")).toBe(0);
  expect(pc.did.slice(0, 4)).toEqual([look(copied), look(USER), close(USER), look(USER)]);
  expect(pc.left(USER)).toEqual([]);
  expect(pc.left(copied)).toEqual(APP);
});

it("#8783: an install for every user doesn't run the first copy's uninstaller in the second one's folder", () => {
  two();
  pc.files.delete(`${USER}\\${UNINSTALLER}`);
  pc.running.clear();
  expect(pc.setup("all", MACHINE, "--updated /S")).toBe(0);
  expect(pc.did.filter((one) => one.startsWith("start "))).toEqual([
    `start ${TEMPORARY} /S /KEEP_APP_DATA /allusers --updated for ${MACHINE}`,
  ]);
  expect(pc.left(MACHINE)).toEqual([]);
  expect(pc.left(USER)).toEqual([...APP, GONE]);
  expect(pc.read(`${USER}\\${GONE}`)).toBe("mine");
});

it("#8783: an install for every user stops when the first copy's uninstaller can't be put away", () => {
  two();
  pc.files.delete(`${USER}\\${UNINSTALLER}`);
  pc.held.add(TEMPORARY);
  expect(pc.setup("all", MACHINE, "--updated /S")).toBe(2);
  expect(pc.did.filter((one) => one.startsWith("start "))).toHaveLength(1);
  expect(pc.read(`${USER}\\${GONE}`)).toBe("mine");
});

it("#8783: an install for every user still removes both copies, each with its own uninstaller", () => {
  two();
  expect(pc.setup("all", MACHINE, "--updated /S")).toBe(0);
  expect(pc.did.filter((one) => one.startsWith("start "))).toEqual([
    `start ${TEMPORARY} /S /KEEP_APP_DATA /allusers --updated for ${MACHINE}`,
    `start ${TEMPORARY} /S /KEEP_APP_DATA /currentuser --updated for ${USER}`,
  ]);
  expect(pc.left(MACHINE)).toEqual([]);
  expect(pc.left(USER)).toEqual([GONE]);
  expect(pc.registry.size).toBe(0);
});

it("#8783: an install still repairs a copy whose uninstaller is gone", () => {
  pc.install("HKCU", USER, "old", OLD);
  pc.files.delete(`${USER}\\${UNINSTALLER}`);
  expect(pc.setup("CurrentUser", USER, "/S")).toBe(0);
  expect(pc.did).toEqual([look(USER)]);
});

it("#8783: a failed removal still ends an install as the packager's own installer does", () => {
  pc.install("HKCU", USER, "old", OLD);
  pc.held.add(`${USER}\\Clawtrate.exe`);
  expect(pc.setup("CurrentUser", USER, "--updated /S")).toBe(2);
  expect(pc.did.at(-1)).toBe("message: $(uninstallFailed): 2");
  expect(pc.left(USER)).toEqual(OLD);
});

for (const [hive, folder, mode, pick] of [
  ["HKCU", USER, "/currentuser", "one"],
  ["HKLM", MACHINE, "/allusers", "all"],
] as const) {
  const removed = [
    ...OLD.map((name) => `delete ${folder}\\${name}`),
    `delete ${folder}\\${UNINSTALLER}`,
    `remove key ${hive} uninstall`,
    `remove key ${hive} install`,
  ];
  for (const [how, args, picked] of [
    ["from Windows Settings", mode, pick],
    ["silently from Windows Settings", `${mode} /S`, undefined],
    ["silently with no copy named", "/S", undefined],
  ] as const)
    it(`#8783: the only copy, ${hive}, is uninstalled ${how} as before`, () => {
      pc.install(hive, folder, "old", OLD);
      pc.files.set(`${folder}\\notes.txt`, "mine");
      pc.running.add(folder);
      expect(pc.uninstall(folder, args, picked)).toBe(0);
      const asks = picked ? ["message: $(appRunning)"] : [];
      expect(pc.did).toEqual([look(folder), ...asks, close(folder), look(folder), ...removed]);
      expect(pc.left(folder)).toEqual(["notes.txt"]);
    });
}

it("#8783: the only copy is updated as before", () => {
  pc.install("HKCU", USER, "old", OLD);
  pc.files.set(`${USER}\\notes.txt`, "mine");
  expect(pc.setup("CurrentUser", USER, "--updated /S")).toBe(0);
  expect(pc.did).toEqual([
    look(USER),
    `start ${TEMPORARY} /S /KEEP_APP_DATA /currentuser --updated for ${USER}`,
    look(USER),
    ...[...OLD, UNINSTALLER].map((name) => `move ${USER}\\${name}`),
    "remove key HKCU uninstall",
    "remove key HKCU install",
  ]);
  expect(pc.left(USER)).toEqual(["notes.txt"]);
});

it("#8783: a copy whose folder is gone can still be taken off Windows' list", () => {
  const moved = "D:\\Moved\\Clawtrate";
  pc.install("HKCU", moved, "new", APP);
  pc.registry.set("HKCU install InstallLocation", USER);
  expect(pc.uninstall(moved, "/currentuser /S")).toBe(0);
  expect(pc.registry.size).toBe(0);
  expect(pc.left(moved)).toEqual(APP);
});
