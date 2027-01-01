// Why an install on Windows wasn't allowed to run, kept for its row, and when that row has no command
// to run by hand. On a made-up computer with made-up installers, as in install-windows.test.ts.
import { existsSync, writeFileSync } from "node:fs";
import type * as fsModule from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  END_MS,
  LOOK_LIMIT_MS,
  type WindowsInstall,
  type WindowsReady,
} from "../src/agents/install-windows.ts";
import {
  INSTALL_LIMIT_MS,
  INSTALL_SETTLE_MS,
  START_AGAIN_MS,
  type InstallAnswer,
} from "../src/agents/setup.ts";
import { JOB_EMPTY } from "../src/agents/install-windows-check.ts";
import { ICACLS, madeUpJob, windowsComputer } from "./windows-installs.ts";

/** What the made-up disk does with a kept reason: it can't be read or removed, or has no room. */
const disk = vi.hoisted(() => ({ unreadable: false, keeps: false, full: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof fsModule>();
  const error = (code: string) => Object.assign(new Error("made up"), { code });
  const isReason = (path: unknown) => /-refused(?:\.\w+)?$/u.test(String(path));
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      if (disk.unreadable && isReason(args[0])) throw error("EBUSY");
      return fs.readFileSync(...args);
    },
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      if (!disk.full || !isReason(args[0])) return fs.writeFileSync(...args);
      // As a full disk does: the file is there, with nothing in it.
      fs.writeFileSync(args[0], "");
      throw error("ENOSPC");
    },
    rmSync(...args: Parameters<typeof fs.rmSync>) {
      if (disk.keeps && isReason(args[0])) throw error("EPERM");
      fs.rmSync(...args);
    },
  };
});
beforeEach(() => void Object.assign(disk, { unreadable: false, keeps: false, full: false }));

const SETUP = "setup.exe";
/** How what checks the made-up installer and runs it ends when nothing of that one ran. */
const ENDS: Readonly<Record<number, Reason>> = {
  5: "blocked-by-policy",
  6: "could-not-check",
  7: "check-too-long",
  8: "not-genuine",
  9: "path-unreadable",
};
const COMMAND = "irm https://claude.ai/install.ps1 | iex";
type Reason = Extract<InstallAnswer, { result: "failed" }>["reason"];
const failed = (reason: string) => ({ result: "failed", reason });

/** What holds the last such installer's job. */
let job: ReturnType<typeof madeUpJob>;
/** An install that ends before its installer starts with each of `reasons`, then starts it. */
function madeUp(...reasons: Reason[]) {
  const ready = (folder: string): WindowsReady => ({
    launch: { command: join(folder, SETUP), args: [] },
    job: (job = madeUpJob()),
    failed: ({ code }) => (code === 0 ? undefined : (ENDS[code!] ?? "installer-failed")),
  });
  const claude: WindowsInstall = {
    files: [SETUP],
    async prepare({ folder, checked }) {
      const reason = reasons.shift();
      if (reason !== undefined) return reason;
      if (passes) writeFileSync(checked, "");
      return ready(folder);
    },
  };
  return { claude };
}
/** Whether it says that the check passed. */
let passes = true;
beforeEach(() => void (passes = true));

type Computer = ReturnType<typeof windowsComputer>;
/** What the row says of it, and whether it has the command. */
const said = (pc: Computer) => {
  const { installRefused, installCommand, canInstall } = pc.row("claude");
  return { installRefused, command: installCommand !== null, canInstall };
};
const REFUSED = { installRefused: "blocked-by-policy", command: false, canInstall: true };
const OPEN = { installRefused: undefined, command: true, canInstall: true };
/** The same computer once its engine has started again. */
const restarted = async (pc: Computer) => {
  await pc.work.close();
  return windowsComputer({ installs: madeUp(), home: pc.home, engine: pc.engine });
};
/** One whose last install was refused. */
const refusedOne = async (...then: Reason[]) => {
  const pc = windowsComputer({ installs: madeUp("blocked-by-policy", ...then) });
  await pc.work.lookAll();
  expect(await pc.install("claude")).toEqual(failed("blocked-by-policy"));
  expect(said(pc)).toEqual(REFUSED);
  return pc;
};

describe("an install on Windows that wasn't allowed to run", () => {
  it.each(["blocked-by-policy", "could-not-check", "check-too-long"] as const)(
    "#2109: its row says %s, with no command, until the program is there, through restarts and looks that find none",
    async (reason) => {
      const before = windowsComputer({ installs: madeUp(reason) });
      await before.work.lookAll();
      expect(before.row("claude").installCommand).toBe(COMMAND);
      expect(await before.install("claude")).toEqual(failed(reason));
      const kept = { ...REFUSED, installRefused: reason };
      expect(said(before)).toEqual(kept);
      expect(before.row("codex")).not.toHaveProperty("installRefused");
      expect(before.row("codex").installCommand).not.toBeNull();

      const pc = await restarted(before);
      expect(said(pc)).toEqual(kept);
      await pc.work.lookAll();
      expect(said(pc)).toEqual(kept);
      // It is there, and Windows doesn't start its file.
      pc.computer.broken = true;
      const look = pc.work.lookAll().then(() => true);
      await vi.waitFor(async () => {
        pc.clock.advance(START_AGAIN_MS);
        expect(await Promise.race([look, false])).toBe(true);
      });
      expect(pc.row("claude")).toMatchObject({ launcherRefused: true, state: "not-found" });
      expect(said(pc)).toEqual(kept);

      pc.computer.broken = false;
      pc.there.add("claude");
      await pc.work.lookAll();
      expect(pc.row("claude")).toMatchObject({ state: "not-signed-in" });
      expect(said(pc)).toEqual(OPEN);
      expect(said(await restarted(pc))).toEqual(OPEN);
    },
  );

  it.each([
    ["download-failed", false],
    ["cannot-start", false],
    ["as-administrator", false],
    ["disk-full", false],
    ["not-genuine", false],
    ["path-unreadable", false],
    ["busy", false],
    ["installer-failed", true],
    ["still-not-found", true],
    ["too-long", true],
    ["timed-out", true],
  ] as const)(
    "#2109: after a next install that ends with %s, that it wasn't allowed is over: %s",
    async (reason, over) => {
      const pc = await refusedOne(...(over ? [] : [reason]));
      const answer = pc.install("claude");
      if (over) {
        if (reason === "timed-out") pc.computer.stubborn = [SETUP];
        const setup = await pc.begun(SETUP);
        // The press alone ends nothing.
        expect(said(pc)).toEqual(REFUSED);
        if (reason === "installer-failed") setup.exit(1);
        if (reason === "still-not-found") setup.exit(0);
        if (reason === "too-long" || reason === "timed-out") {
          pc.clock.advance(INSTALL_LIMIT_MS);
          await vi.waitFor(() => expect(setup.ended).toBe(1));
        }
        await vi.waitFor(async () => {
          pc.clock.advance(reason === "timed-out" ? END_MS : INSTALL_SETTLE_MS);
          expect(await Promise.race([answer, undefined])).toBeDefined();
        });
      }
      expect(await answer).toEqual(failed(reason));
      expect(said(pc)).toEqual(over ? { ...OPEN, command: reason !== "timed-out" } : REFUSED);
      const again = await restarted(pc);
      // An installer that could still run as the engine closed: Windows is asked for its job first.
      if (reason === "timed-out") {
        expect(said(again)).toEqual({ ...OPEN, command: false });
        await vi.waitFor(() => expect(said(again)).toEqual(OPEN));
      } else expect(said(again)).toEqual(over ? OPEN : REFUSED);
    },
  );

  it("#2109: the last reason of the two is the one kept", async () => {
    const pc = await refusedOne("could-not-check");
    expect(await pc.install("claude")).toEqual(failed("could-not-check"));
    const again = await restarted(pc);
    expect(said(again)).toEqual({ ...REFUSED, installRefused: "could-not-check" });
  });

  it.each([
    ["empty", ""],
    ["nothing the engine knows", "made up"],
    ["locked as the engine starts", undefined],
  ])(
    "#2109: a kept reason that is %s counts as one that couldn't be checked, until the program is there",
    async (_, text) => {
      const before = await refusedOne();
      if (text === undefined) disk.unreadable = true;
      else writeFileSync(join(before.engine, "installs", "claude-refused"), text);
      const pc = await restarted(before);
      disk.unreadable = false;
      await pc.work.lookAll();
      expect(said(pc)).toEqual({ ...REFUSED, installRefused: "could-not-check" });
      // What is there stays as it is: the next start may read it.
      if (text === undefined) expect(said(await restarted(pc))).toEqual(REFUSED);
      pc.there.add("claude");
      if (text !== undefined) {
        await pc.work.lookAll();
        expect(said(pc)).toEqual(OPEN);
        expect(said(await restarted(pc))).toEqual(OPEN);
      }
    },
  );

  it("#2109: a kept reason that couldn't be removed goes with the next look that finds the program", async () => {
    const pc = await refusedOne();
    pc.there.add("claude");
    disk.keeps = true;
    await pc.work.lookAll();
    expect(said(pc)).toEqual(OPEN);
    disk.keeps = false;
    await pc.work.lookAll();
    expect(said(await restarted(pc))).toEqual(OPEN);
  });

  it("#2109: with no room to write a reason down, the one from before is still there after a restart", async () => {
    const pc = await refusedOne("could-not-check");
    disk.full = true;
    expect(await pc.install("claude")).toEqual(failed("could-not-check"));
    expect(said(pc)).toEqual({ ...REFUSED, installRefused: "could-not-check" });
    expect(said(await restarted(pc))).toEqual(REFUSED);
  });

  it.each(
    Object.entries(ENDS).flatMap(
      ([code, reason]) =>
        [
          [reason, "at once", Number(code)],
          [reason, "late", Number(code)],
        ] as const,
    ),
  )(
    "#2109: what checks the installer says %s, and that stands, also where Windows counts what ran only %s",
    async (reason, when, code) => {
      const pc = await refusedOne();
      const answer = pc.install("claude");
      const setup = await pc.begun(SETUP);
      job.counts = when === "at once";
      pc.computer.jobIs = "there";
      setup.exit(code);
      if (when === "late") {
        await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        pc.clock.advance(END_MS);
      }
      expect(await answer).toEqual(failed(reason));
      const kept = { ...REFUSED, installRefused: code < 8 ? reason : "blocked-by-policy" };
      expect(said(pc)).toEqual(kept);
      if (when === "late") {
        const { looks } = pc.computer;
        expect(pc.left()).toHaveLength(1);
        job.exit(JOB_EMPTY);
        await vi.waitFor(() => expect(pc.left()).toEqual([]));
        // The look after it has come too.
        await vi.waitFor(() => expect(pc.computer.looks).toBeGreaterThan(looks));
        await pc.work.lookAll();
        expect(said(pc)).toEqual(kept);
      }
      expect(said(await restarted(pc))).toEqual(kept);
    },
  );

  it.each([
    ["ends with no word of it", "could-not-check", "at once"],
    ["ends with no word of it", "could-not-check", "late"],
    ["goes on until the time limit", "check-too-long", "at once"],
    ["goes on until the time limit", "check-too-long", "late"],
  ] as const)(
    "#2109: where what checks the installer %s, nobody knows that it may run: %s, and no command, also where Windows counts only %s",
    async (how, reason, when) => {
      passes = false;
      const pc = await refusedOne();
      const answer = pc.install("claude");
      const setup = await pc.begun(SETUP);
      job.counts = when === "at once";
      if (reason === "could-not-check") setup.exit(1);
      else pc.clock.advance(INSTALL_LIMIT_MS);
      await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      await new Promise((resolve) => setTimeout(resolve, 20));
      pc.clock.advance(END_MS);
      expect(await answer).toEqual(failed(reason));
      const kept = { ...REFUSED, installRefused: reason };
      expect(said(pc)).toEqual(kept);
      job.exit(JOB_EMPTY);
      await vi.waitFor(() => expect(pc.left()).toEqual([]));
      expect(said(await restarted(pc))).toEqual(kept);
    },
  );

  it("#2109: a reason that couldn't be written down still stands until the engine starts again", async () => {
    const pc = windowsComputer({ installs: madeUp("blocked-by-policy") });
    writeFileSync(join(pc.engine, "installs"), "in the way");
    await pc.work.lookAll();
    expect(await pc.install("claude")).toEqual(failed("blocked-by-policy"));
    expect(said(pc)).toEqual(REFUSED);
    // The one case where the command comes back.
    expect(said(await restarted(pc))).toEqual(OPEN);
  });

  it.each([
    ["one of Windows' programs is missing", { installs: madeUp(), without: [ICACLS] }],
    ["installs are switched off", { installs: {} }],
  ])(
    "#2109: where the engine can't install since %s, a reason from before still stands, and without one the command is there",
    async (_, now) => {
      const before = await refusedOne();
      await before.work.close();
      const pc = windowsComputer({ ...now, home: before.home, engine: before.engine });
      await pc.work.lookAll();
      expect(said(pc)).toEqual({ ...REFUSED, canInstall: false });
      expect(pc.row("codex").installCommand).not.toBeNull();

      const other = windowsComputer(now);
      await other.work.lookAll();
      expect(said(other)).toEqual({ ...OPEN, canInstall: false });
    },
  );
});

describe("the command on a row on Windows", () => {
  it.each(["blocked-by-policy", "not-genuine", "download-failed"] as const)(
    "#2109: is gone from the press until the install is over, and comes back in between for no moment (%s)",
    async (reason) => {
      const pc = windowsComputer({ installs: madeUp(reason) });
      await pc.work.lookAll();
      const shown: boolean[] = [];
      pc.work.subscribe(() => shown.push(said(pc).command));
      const answer = pc.install("claude");
      expect(shown[0]).toBe(false);
      expect(said(pc).command).toBe(false);
      await answer;
      const comesBack = reason === "download-failed";
      expect(said(pc).command).toBe(comesBack);
      expect(shown.slice(0, -1)).not.toContain(true);
      expect(shown.at(-1)).toBe(comesBack);
    },
  );

  it.each(["not-genuine", "path-unreadable", "busy"] as const)(
    "#2109: stays away after %s, also after a look, until the next install or the engine's restart",
    async (reason) => {
      const pc = windowsComputer({ installs: madeUp(reason, "download-failed", reason) });
      expect(await pc.install("claude")).toEqual(failed(reason));
      await pc.work.lookAll();
      const away = { ...OPEN, command: false };
      expect(said(pc)).toEqual(away);
      expect(await pc.install("claude")).toEqual(failed("download-failed"));
      expect(said(pc)).toEqual(OPEN);
      expect(await pc.install("claude")).toEqual(failed(reason));
      expect(said(pc)).toEqual(away);
      expect(existsSync(join(pc.engine, "installs", "claude-refused"))).toBe(false);
      expect(said(await restarted(pc))).toEqual(OPEN);
    },
  );

  it("#2109: stays away while an installer that didn't end when told to may still run, and comes once it has", async () => {
    const pc = windowsComputer({ installs: madeUp() });
    pc.computer.stubborn = [SETUP];
    pc.computer.jobIs = "there";
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("timed-out"));
    // Also when a look would take too long: none is begun.
    const { looks } = pc.computer;
    pc.computer.look = new Promise(() => {});
    const again = pc.install("claude");
    await vi.waitFor(async () => {
      pc.clock.advance(LOOK_LIMIT_MS);
      expect(await Promise.race([again, undefined])).toBeDefined();
    });
    expect(await again).toEqual(failed("busy"));
    expect(pc.computer.looks).toBe(looks);
    expect(said(pc).command).toBe(false);
    pc.computer.look = undefined;
    setup.exit(1);
    await vi.waitFor(() => expect(said(pc)).toEqual(OPEN));
  });
});
