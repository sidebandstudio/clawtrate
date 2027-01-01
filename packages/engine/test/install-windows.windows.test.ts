// What Windows itself does for an install there (`agents/install-windows.ts`): who may use the
// folder it closes, what a program it starts gets, and links on the way. Nothing is fetched, and
// Node, copied into the folder, stands in for an installer.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { madeNotes } from "../src/agents/install-left.ts";
import { JOB_EMPTY } from "../src/agents/install-windows-check.ts";
import {
  installOnWindows,
  windowsPlaces,
  type WindowsInstall,
} from "../src/agents/install-windows.ts";
import { spawnAwayProgram, spawnSetUpProgram } from "../src/agents/setup.ts";

const system = (program: string) => join(process.env.SystemRoot!, "System32", program);

/** An install by `install` for a person of its own, whose name has an apostrophe as in O'Brien. */
function computer() {
  const home = realpathSync.native(mkdtempSync(join(tempDir("install-"), "o'brien-")));
  const local = join(home, "AppData", "Local");
  mkdirSync(join(local, "Temp"), { recursive: true });
  const temp = join(local, "Temp");
  const windows = windowsPlaces(
    { SYSTEMROOT: process.env.SystemRoot!, USERPROFILE: home, LOCALAPPDATA: local },
    home,
    existsSync,
  )!;
  const run = (install: WindowsInstall) =>
    installOnWindows({
      ...{ agent: "codex", install, windows, home, notes: madeNotes(join(home, "left")) },
      start: (launch) => spawnSetUpProgram(launch),
      startTalk: spawnAwayProgram,
      after(ms, fn) {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      now: Date.now,
      closing: new AbortController().signal,
      step: () => {},
      pathLeft: () => {},
      isThere: async () => false,
      stopped: () => false,
      began: () => {},
      ended: () => {},
      endedLate: () => {},
      uncounted: () => {},
      limitMs: 60_000,
    });
  return { home, temp, windows, run };
}

describe.runIf(process.platform === "win32")("an install on real Windows", () => {
  it.each(["as usual", "nothing"])(
    "#2109: its folder is the person's own: they have everything, the system may read, nobody else has any access, and what is put in it has the same, where the folder above passes on %s",
    async (passes) => {
      const pc = computer();
      const me = /S-1-[\d-]+/u.exec(
        execFileSync(system("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }),
      )![0];
      // With nothing to pass on, Windows gives a new folder the entries of the account that makes it.
      if (passes === "nothing")
        for (const args of [["/reset"], ["/inheritance:r", "/grant:r", `*${me}:F`]])
          execFileSync(system("icacls.exe"), [pc.temp, ...args, "/q"]);
      const seen: string[] = [];
      const result = await pc.run({
        files: ["setup.exe"],
        async prepare({ folder }) {
          writeFileSync(join(folder, "setup.exe"), "made up");
          for (const path of [folder, join(folder, "setup.exe")]) {
            const saved = join(pc.home, "access.txt");
            execFileSync(system("icacls.exe"), [path, "/save", saved, "/q"]);
            seen.push(readFileSync(saved, "utf16le"));
          }
          // The owner by their SID: the person, or the administrators where the person is one.
          const owner = `(Get-Item -LiteralPath .).GetAccessControl('Owner').GetOwner([Security.Principal.SecurityIdentifier]).Value`;
          const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", owner];
          seen.push(
            execFileSync(pc.windows.powershell, args, { cwd: folder, encoding: "utf8" }).trim(),
          );
          return "not-genuine";
        },
      });
      expect(result).toBe("not-genuine");
      const [folder, file, owner] = seen;
      /** Each entry of a list of permissions: who, and what they may do. */
      const entries = (text: string) =>
        [...text.matchAll(/\(A;[^;]*;([^;]+);;;([^)]+)\)/gu)].map(
          ([, may, who]) => `${who} ${may}`,
        );
      // Closed to what is above it (`P`): the owner has everything (`FA`), the system may read.
      expect(folder).toMatch(/^D:P/mu);
      expect(entries(folder!).toSorted()).toEqual(["OW FA", "SY 0x1200a9"]);
      expect(entries(file!).toSorted()).toEqual(["OW FA", "SY 0x1200a9"]);
      expect([me, "S-1-5-32-544"]).toContain(owner);
      expect(readdirSync(pc.temp)).toEqual([]);
    },
    120_000,
  );

  it("#2109: the program it starts from there has the fixed environment and nothing of the engine's, and the folder goes after it", async () => {
    const pc = computer();
    const out = join(pc.home, "environment.json");
    const result = await pc.run({
      files: ["setup.exe"],
      async prepare({ folder }) {
        const command = join(folder, "setup.exe");
        copyFileSync(process.execPath, command);
        // As its permissions change, so does the time of its last change: it is still the folder made.
        execFileSync(system("icacls.exe"), [folder, "/grant", "*S-1-5-18:(OI)(CI)RX", "/q"]);
        const code = `fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))`;
        return {
          launch: { command, args: ["-e", code] },
          // It starts no other program, so it runs in none.
          job: {
            name: "",
            holder: {
              exited: Promise.resolve({ code: JOB_EMPTY, signal: null, started: true }),
              ...{ address: Promise.resolve(undefined), end: async () => {}, write: () => true },
            },
          },
          failed: ({ code: ended }) => (ended === 0 ? undefined : "installer-failed"),
        };
      },
    });
    expect(result).toBe("ran");
    const given = JSON.parse(readFileSync(out, "utf8")) as Record<string, string>;
    // Windows may leave out a variable that is empty. No other may differ.
    const filled = (env: Readonly<Record<string, string>>) =>
      Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
    expect(filled(given)).toEqual(filled(pc.windows.env));
    expect(readdirSync(pc.temp)).toEqual([]);
  }, 120_000);

  it("#2109: a junction in the place of the temporary folder is refused, and nothing is put where it leads", async () => {
    const pc = computer();
    const elsewhere = tempDir("elsewhere-");
    rmdirSync(pc.temp);
    symlinkSync(elsewhere, pc.temp, "junction");
    const install: WindowsInstall = { files: [], prepare: async () => "not-genuine" };
    expect(await pc.run(install)).toBe("cannot-start");
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});
