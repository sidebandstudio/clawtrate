// Clawtrate's entry in Windows' startup list (#5665) on a real registry, through Windows PowerShell
// as the app runs it. Every key is this run's own, under the account's Software and removed at the
// end: Windows' own startup list is never opened, on any PC. The installer's part, on the real list
// of GitHub's runner, is in e2e-updates/windows-links-install-modes.spec.ts.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { APP_ID } from "../src/main/identity.ts";
import {
  signInCommand,
  signInMark,
  signInStart,
  windowsStartupList,
} from "../src/main/sign-in-start.ts";

describe.runIf(process.platform === "win32")("#5665: the startup list on Windows' registry", () => {
  const root = `Software\\ClawtrateTest-${randomUUID()}`;
  const keys = { run: `${root}\\Run`, approved: `${root}\\Approved`, install: `${root}\\Install` };
  const reg = (...args: string[]) => spawnSync("reg", args, { encoding: "utf8" });
  const add = (key: string, name: string, type: string, data: string) =>
    expect(
      reg("add", `HKCU\\${key}`, "/v", name, "/t", type, ...(data ? ["/d", data] : []), "/f")
        .status,
    ).toBe(0);
  /** The whole key as reg prints it, or null. */
  const whole = (key: string) => {
    const read = reg("query", `HKCU\\${key}`, "/s");
    return read.status === 0 ? read.stdout : null;
  };
  const list = windowsStartupList(keys);
  /** Off, as Windows writes it, with the time it was turned off. */
  const OFF = "0300000011223344aabbdc01";
  const ON = "020000000000000000000000";

  beforeEach(() => void reg("delete", `HKCU\\${root}`, "/f"));
  afterAll(() => {
    reg("delete", `HKCU\\${root}`, "/f");
    expect(whole(root)).toBeNull();
  });

  it("#5665: writes, reads and removes its own value, only over what it last saw, and leaves the others", async () => {
    const command = signInCommand("C:\\Büro 漢 it's\\Clawtrate");
    expect(await list.look()).toEqual({
      entry: null,
      windows: "on",
      forOne: null,
      forEveryone: null,
      did: false,
    });
    // A look makes no key.
    expect(whole(root)).toBeNull();
    add(keys.run, "Other", "REG_SZ", '"C:\\Other\\Other.exe"');
    add(keys.install, "InstallLocation", "REG_SZ", "C:\\Clawtrate");
    expect(await list.write(null, command)).toEqual({
      entry: { text: command },
      windows: "on",
      forOne: "C:\\Clawtrate",
      forEveryone: null,
      did: true,
    });
    // Another value came in meanwhile, or none is there: nothing is done.
    expect(await list.write(null, "x")).toMatchObject({ entry: { text: command }, did: false });
    expect(await list.write("y", "x")).toMatchObject({ entry: { text: command }, did: false });
    // Told apart to the letter, also by one that doesn't show.
    expect(await list.remove(`${command}\u00ad`)).toMatchObject({
      entry: { text: command },
      did: false,
    });
    expect(await list.write(command, "x")).toMatchObject({ entry: { text: "x" }, did: true });
    expect(await list.remove("x")).toMatchObject({ entry: null, did: true });
    expect(await list.remove("x")).toMatchObject({ entry: null, did: false });
    const left = whole(keys.run)!;
    expect(left).toContain("Other.exe");
    expect(left).not.toContain(APP_ID);
    // Of another kind, it is seen and never taken for its own.
    add(keys.run, APP_ID, "REG_EXPAND_SZ", "%TEMP%");
    expect(await list.remove("%TEMP%")).toMatchObject({ entry: { text: null }, did: false });
  }, 180_000);

  it("#5665: reads the person's choice in Windows, and takes what it can't read as such", async () => {
    for (const [type, data, says] of [
      ["REG_BINARY", ON, "on"],
      ["REG_BINARY", "000000000000000000000000", "on"],
      ["REG_BINARY", OFF, "off"],
      ["REG_BINARY", "070000000000000000000000", "off"],
      ["REG_BINARY", "03", "unreadable"],
      ["REG_BINARY", "", "unreadable"],
      ["REG_SZ", "02", "unreadable"],
      ["REG_DWORD", "2", "unreadable"],
    ] as const) {
      add(keys.approved, APP_ID, type, data);
      expect((await list.look()).windows, `${type} ${data}`).toBe(says);
    }
  }, 180_000);

  it("#5665: off in Windows stays off, byte for byte, as the setting goes off and on", async () => {
    const folder = tempDir("sign-in-app-");
    add(keys.install, "InstallLocation", "REG_SZ", folder);
    let keeps = true;
    const keeper = signInStart({
      list,
      app: join(folder, "Clawtrate.exe"),
      keepsRunning: () => keeps,
      bots: () => true,
      mark: signInMark(join(folder, "mark")),
    });
    expect(await keeper.settle()).toBe("on");
    add(keys.approved, APP_ID, "REG_BINARY", OFF);
    const choice = whole(keys.approved);
    expect(await keeper.settle()).toBe("off-in-windows");
    keeps = false;
    expect(await keeper.settle()).toBe("none");
    expect(whole(keys.run) ?? "").not.toContain(APP_ID);
    expect(whole(keys.approved)).toBe(choice);
    keeps = true;
    expect(await keeper.settle()).toBe("off-in-windows");
    expect(whole(keys.run)).toContain(signInCommand(folder));
    expect(whole(keys.approved)).toBe(choice);
    // Turned on in Windows, it opens; deleted there, it is never added again.
    add(keys.approved, APP_ID, "REG_BINARY", ON);
    expect(await keeper.settle()).toBe("on");
    reg("delete", `HKCU\\${keys.run}`, "/v", APP_ID, "/f");
    expect(await keeper.settle()).toBe("removed");
    expect(whole(keys.run) ?? "").not.toContain(APP_ID);
  }, 180_000);
});
