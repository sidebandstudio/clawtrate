// F-514: removing the OpenClaw that Clawtrate set up (docs/design/setup.md §11), against the
// install's stand-ins only (fixtures/install-stand-in.ts): a stand-in `openclaw` whose uninstall
// of the service plays OpenClaw's, a stand-in service manager, and every folder under a temporary
// home. The real removal runs only on hosted runners (.github/workflows/setup-install.yml).

import { ClawtrateClient, type SetupRemoval } from "@clawtrate/core";
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import type * as fsPromises from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeGateway, memoryStorage, testHost } from "../../../packages/core/test/fake-gateway.ts";
import {
  holdShared,
  openShared,
  takeLock,
  testLock,
  type HeldLock,
  type LockState,
} from "../src/setup/attempt-lock.ts";
import {
  messageBoxOptions,
  OPERATION_LIFETIME_MS,
  removalConfirmation,
  SetupController,
  type Confirmation,
} from "../src/setup/controller.ts";
import {
  computerPlace,
  InstallRefusedError,
  Installer,
  layout,
  type InstallOptions,
  type RemovalOutcome,
} from "../src/setup/install.ts";
import { InstallRunner, type InstallRequest } from "../src/setup/install-runner.ts";
import { standIn, type StandIn } from "./fixtures/install-stand-in.ts";

// A seam at the removal's own file moves: what another process does between two of them.
const between = vi.hoisted(() => ({
  rename: null as ((from: string, to: string) => void) | null,
  mkdir: null as ((path: string) => void) | null,
  lstat: null as ((path: string, stat: Stats) => void) | null,
  beforeLstat: null as ((path: string) => void) | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof fsPromises>();
  return {
    ...real,
    // A failed move rejects, as the real one does.
    rename: async (...args: Parameters<typeof real.rename>) => {
      between.rename?.(String(args[0]), String(args[1]));
      return real.rename(...args);
    },
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      between.mkdir?.(String(args[0]));
      return real.mkdir(...args);
    },
    lstat: async (...args: Parameters<typeof real.lstat>) => {
      between.beforeLstat?.(String(args[0]));
      const stat = await real.lstat(...args);
      between.lstat?.(String(args[0]), stat as Stats);
      return stat;
    },
  };
});

let open: StandIn[] = [];
afterEach(async () => {
  between.rename = null;
  between.mkdir = null;
  between.lstat = null;
  between.beforeLstat = null;
  await Promise.all(open.map((stand) => stand.close()));
  open = [];
});

const runner = new InstallRunner();

function installer(stand: StandIn, extra: Partial<InstallOptions> = {}): Installer {
  return new Installer({
    place: stand.place,
    pins: stand.pins,
    run: (request, check, lock, unwatched, keeperFirst) => {
      check(request);
      return runner.run(request, check, lock, unwatched, keeperFirst);
    },
    personsApp: false,
    accountHome: homedir(),
    env: {},
    statusWaitMs: 1_000,
    sleep: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 50))),
    ...extra,
  });
}

/** A stand-in with OpenClaw set up on it, as the installer leaves it. */
async function installed(options: Parameters<typeof standIn>[0] = {}): Promise<StandIn> {
  const stand = await standIn(options);
  open.push(stand);
  const outcome = await installer(stand).run(() => {});
  // The whole outcome, so a failed set-up says which step and why.
  expect(outcome).toMatchObject({ ok: true });
  return stand;
}

/** A stand-in with nothing set up, for its pins. */
async function installedPins(): Promise<StandIn> {
  const stand = await standIn();
  open.push(stand);
  return stand;
}

/** The install id Clawtrate's record names now, as the host reads it before its dialog asks. */
const recordId = (stand: StandIn) =>
  existsSync(stand.place.recordFile) ? String(json(stand.place.recordFile).id) : "";

async function remove(stand: StandIn, keepData = false, extra: Partial<InstallOptions> = {}) {
  const steps: number[] = [];
  const outcome = await installer(stand, extra).remove(recordId(stand), keepData, (step) =>
    steps.push(step),
  );
  return { outcome, steps };
}

const states = (outcome: RemovalOutcome) =>
  Object.fromEntries(outcome.report.map(({ item, state }) => [item, state]));
const uninstalls = (stand: StandIn) => stand.calls().filter((line) => line.includes(" uninstall"));
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

/** Every entry under a folder with its bytes: what a refusal must leave as it was. */
function inventory(dir: string): string {
  if (!existsSync(dir)) return "(absent)";
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        out.push(`${path}/`);
        walk(path);
      } else if (entry.isSymbolicLink()) out.push(`${path} ->`);
      else out.push(`${path} ${readFileSync(path, "base64")}`);
    }
  };
  walk(dir);
  return out.join("\n");
}

describe("F-514: removing the OpenClaw Clawtrate set up", () => {
  it("F-514: offers only what its record names, removes the service, the profile, the program and the record, and reports each", async () => {
    const stand = await installed();
    expect(await installer(stand).installed()).toEqual({
      version: "2026.10.6",
      unfinished: false,
      profileLeft: false,
    });
    const { outcome, steps } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "done", refusal: null, failure: null });
    expect(steps).toEqual([1, 2, 3]);
    // OpenClaw's uninstall removes the service only: Clawtrate deletes the folders it proved.
    expect(uninstalls(stand)).toEqual([
      "openclaw --profile clawtrate uninstall --service --yes --non-interactive",
    ]);
    expect(outcome.report).toEqual([
      { item: "service", state: "removed" },
      { item: "service-file", state: "trash" },
      { item: "profile", state: "removed" },
      { item: "program", state: "removed" },
      { item: "record", state: "removed" },
    ]);
    // Nothing of the install in Clawtrate's app data, its lock file and set-aside folder included.
    expect(readdirSync(stand.appData)).toEqual([]);
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(await installer(stand).installed()).toBeNull();
  });

  it("F-514: deleting the data never touches a workspace outside the profile's folder, and deletes the ones inside it", async () => {
    const stand = await installed();
    const inside = join(stand.place.stateDir, "workspace");
    // Another install's workspace, which the profile's settings name too.
    const shared = join(stand.home, ".openclaw", "workspace");
    for (const dir of [inside, shared]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "AGENTS.md"), "a bot's notes");
    }
    // Named as OpenClaw names an agent's workspace, which its `uninstall --workspace` deletes.
    const config = join(stand.place.stateDir, "openclaw.json");
    writeFileSync(
      config,
      JSON.stringify({
        ...json(config),
        agents: {
          list: [
            { id: "main", workspace: inside },
            { id: "notes", workspace: shared },
          ],
        },
      }),
    );
    const before = inventory(shared);
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(states(outcome).profile).toBe("removed");
    expect(inventory(shared)).toBe(before);
    expect(existsSync(stand.place.stateDir)).toBe(false);
  });

  it("F-514: a folder that takes the profile's place during the removal isn't deleted, and the record stays", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "replaced");
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(states(outcome).profile).toBe("left");
    expect(readFileSync(join(stand.place.stateDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  /** The profile's own workspace, inside its folder, which OpenClaw's uninstall keeps. */
  const workspace = (stand: StandIn) => {
    const notes = join(stand.place.stateDir, "workspace", "AGENTS.md");
    mkdirSync(dirname(notes));
    writeFileSync(notes, "a bot's notes");
    return notes;
  };

  /** Another process's folder, put where the profile's was, the profile's own moved away first. */
  const replace = (stand: StandIn) => {
    const { stateDir } = stand.place;
    if (existsSync(stateDir)) renameSync(stateDir, join(stand.home, "moved-away"));
    mkdirSync(stateDir);
    writeFileSync(join(stateDir, "keep-me"), "someone's\n");
  };

  it("F-514: a folder put in the profile's place after its identity is checked is never deleted, and the record stays", async () => {
    const stand = await installed();
    workspace(stand);
    let swapped = false;
    const { outcome } = await remove(stand, false, {
      beforeWrite: (path, at) => {
        if (at !== "delete" || swapped || !path.startsWith(stand.place.stateDir)) return;
        swapped = true;
        replace(stand);
      },
    });
    expect(swapped).toBe(true);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(states(outcome).profile).toBe("left");
    expect(readFileSync(join(stand.place.stateDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: a folder put in the profile's place just before it is set aside goes back, and nothing is deleted", async () => {
    const stand = await installed();
    workspace(stand);
    let swapped = false;
    between.rename = (from) => {
      if (swapped || from !== stand.place.stateDir) return;
      swapped = true;
      replace(stand);
    };
    const { outcome } = await remove(stand);
    expect(swapped).toBe(true);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(readFileSync(join(stand.place.stateDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(readdirSync(stand.home).filter((name) => name.includes("-removing-"))).toEqual([]);
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  /** A removal without Keep that stops with the profile set aside, not yet deleted. */
  const stopSetAside = async (stand: StandIn) => {
    const stop = installer(stand, {
      beforeWrite: (path, at) => {
        if (at === "delete" && path.includes(".openclaw-clawtrate-removing-"))
          throw new Error("stopped");
      },
    });
    await expect(stop.remove(recordId(stand), false, () => {})).rejects.toThrow("stopped");
    expect(existsSync(stand.place.stateDir)).toBe(false);
  };

  it("F-514: a profile set aside by a removal that stopped there goes back when the next one keeps it", async () => {
    const stand = await installed();
    const notes = workspace(stand);
    await stopSetAside(stand);
    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(states(outcome).profile).toBe("left");
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
  });

  it("F-514: a kept profile that can't be put back keeps the record, and the next Keep puts it back", async () => {
    const stand = await installed();
    const notes = workspace(stand);
    await stopSetAside(stand);
    between.rename = (from) => {
      if (from.includes(".openclaw-clawtrate-removing-"))
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    const blocked = (await remove(stand, true)).outcome;
    between.rename = null;
    expect(blocked).toMatchObject({ phase: "failed", failure: "restore" });
    expect(states(blocked)).toMatchObject({ profile: "left", program: "left", record: "left" });
    expect(json(stand.place.recordFile).stage).toBe("removing");
    expect(existsSync(stand.place.stateDir)).toBe(false);

    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-514: a kept profile whose set-aside place can't be read isn't said to be there, and the record stays", async () => {
    const stand = await installed();
    const notes = workspace(stand);
    between.beforeLstat = (path) => {
      if (path.includes(".openclaw-clawtrate-removing-"))
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    const unread = (await remove(stand, true)).outcome;
    between.beforeLstat = null;
    expect(unread).toMatchObject({ phase: "failed", failure: "unconfirmed" });
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
    expect(json(stand.place.recordFile).stage).toBe("removing");

    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
  });

  it("F-514: a place no look could read is reported as couldn't check, never as still there", async () => {
    const stand = await installed();
    workspace(stand);
    await stopSetAside(stand);
    between.beforeLstat = (path) => {
      if (path.includes(".openclaw-clawtrate-removing-") || path.includes("Library/Logs/openclaw"))
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    const { outcome } = await remove(stand, true);
    between.beforeLstat = null;
    expect(outcome).toMatchObject({ phase: "failed", failure: "unconfirmed" });
    // The profile's own place is empty and its set-aside place unreadable; the log unreadable too.
    expect(states(outcome)).toMatchObject({ profile: "unknown", log: "unknown", program: "left" });
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: a record write stopped before it was put in place leaves its file, and the next removal goes ahead", async () => {
    const stand = await installed();
    const kept = join(stand.root, "kept-scratch");
    let left = "";
    const stopped = await remove(stand, false, {
      beforeWrite: (path, at) => {
        if (at !== "write" || !path.includes(".removing.")) return;
        // The app stops here, so the file it made stays where it is.
        linkSync(path, kept);
        left = path;
        throw new Error("stopped");
      },
    });
    expect(stopped.outcome).toMatchObject({ phase: "failed", failure: "record" });
    renameSync(kept, left);
    expect(json(stand.place.recordFile).stage).toBe("installed");
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(existsSync(left)).toBe(true);
  });

  it("F-514: a record, program folder, profile or service that doesn't prove the same install refuses, says which, and changes nothing", async () => {
    const stand = await installed();
    const at = layout(stand.place, stand.pins);
    const record = readFileSync(stand.place.recordFile, "utf8");
    const swaps: Array<[SetupRemoval["refusal"], string, string]> = [
      [
        "record",
        stand.place.recordFile,
        JSON.stringify({ ...json(stand.place.recordFile), stage: "onboarded" }),
      ],
      ["program", at.record, JSON.stringify({ ...json(at.record), id: "someone-else" })],
      ["profile", at.owner, JSON.stringify({ id: "someone-else" })],
      [
        "service",
        stand.place.serviceFile,
        readFileSync(stand.place.serviceFile, "utf8").replace(
          /<string>\/bin\/sh<\/string>/,
          "<string>/usr/bin/true</string>",
        ),
      ],
    ];
    for (const [refusal, file, text] of swaps) {
      const was = readFileSync(file, "utf8");
      writeFileSync(file, text);
      const before = inventory(stand.root);
      const { outcome, steps } = await remove(stand);
      expect(outcome).toEqual({ phase: "refused", refusal, failure: null, report: [], port: null });
      expect(steps).toEqual([]);
      expect(inventory(stand.root)).toBe(before);
      writeFileSync(file, was);
    }
    expect(uninstalls(stand)).toEqual([]);
    expect(readFileSync(stand.place.recordFile, "utf8")).toBe(record);
    // A record that isn't there offers nothing to remove.
    unlinkSync(stand.place.recordFile);
    expect(await installer(stand).installed()).toBeNull();
    expect((await remove(stand)).outcome.refusal).toBe("record");
  });

  it("F-514: a failed uninstall is reported with what is left, and nothing of the profile or program goes", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "fails");
    const kept = inventory(stand.place.stateDir);
    const { outcome, steps } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "failed", failure: "uninstall", refusal: null });
    expect(steps).toEqual([1]);
    expect(uninstalls(stand)).toHaveLength(1);
    expect(states(outcome)).toEqual({
      service: "left",
      profile: "left",
      program: "left",
      record: "left",
    });
    expect(inventory(stand.place.stateDir)).toBe(kept);
  });

  it("F-514: a removal stopped part way is finished by the next press", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "fails");
    expect((await remove(stand)).outcome.failure).toBe("uninstall");
    // The profile is proved by the identity the record kept: its owner file doesn't count.
    unlinkSync(layout(stand.place, stand.pins).owner);
    expect(json(stand.place.recordFile).stage).toBe("removing");
    // The profile's folder is named as left only while it is the one the record names.
    expect(await installer(stand).installed()).toEqual({
      version: "2026.10.6",
      unfinished: true,
      profileLeft: true,
    });
    unlinkSync(join(stand.home, "stand-in-uninstall"));
    const { outcome, steps } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(steps).toEqual([1, 2, 3]);
    expect(states(outcome)).toMatchObject({
      service: "removed",
      profile: "removed",
      program: "removed",
      record: "removed",
    });
    expect(readdirSync(stand.appData)).toEqual([]);
  });

  it("F-514: a removal with Keep stopped after the program went, taken up without Keep, deletes the profile it proves and never touches a program folder", async () => {
    const stand = await installed();
    await expect(
      installer(stand).remove(recordId(stand), true, (step) => {
        // Stopped after the program is removed, before the record is.
        if (step === 3) throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(json(stand.place.recordFile).stage).toBe("removing");
    expect(await installer(stand).installed()).toMatchObject({
      unfinished: true,
      profileLeft: true,
    });

    // Neither the program nor its set-aside place is there: nothing of the program is deleted.
    const deleted: string[] = [];
    const { outcome } = await remove(stand, false, {
      beforeWrite: (path, at) => void (at === "delete" && deleted.push(path)),
    });
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(states(outcome)).toMatchObject({ profile: "removed", program: "removed" });
    expect(deleted.filter((path) => path.includes(".openclaw-uninstalling-"))).toEqual([]);
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-514: a kept profile that isn't back in its place keeps the record, its set-aside folder gone before Keep or while it goes back", async () => {
    const stand = await installed();
    const notes = workspace(stand);
    await stopSetAside(stand);
    const aside = join(stand.home, `.openclaw-clawtrate-removing-${recordId(stand)}`);
    const elsewhere = join(stand.home, "moved-elsewhere");
    renameSync(aside, elsewhere);
    const missing = (await remove(stand, true)).outcome;
    expect(missing).toMatchObject({ phase: "failed", failure: "unconfirmed" });
    expect(json(stand.place.recordFile).stage).toBe("removing");

    // Proved set aside, then moved away just before it goes back.
    renameSync(elsewhere, aside);
    between.rename = (from) => {
      if (from === aside) renameSync(aside, elsewhere);
    };
    const moved = (await remove(stand, true)).outcome;
    between.rename = null;
    expect(moved).toMatchObject({ phase: "failed", failure: "unconfirmed" });
    expect(json(stand.place.recordFile).stage).toBe("removing");

    renameSync(elsewhere, aside);
    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
  });

  it("F-514: a kept profile moved away while the program is deleted keeps the record, and isn't said deleted", async () => {
    const stand = await installed();
    const elsewhere = join(stand.home, "moved-elsewhere");
    const { outcome } = await remove(stand, true, {
      beforeWrite: (path, at) => {
        if (at === "delete" && basename(path).startsWith(".openclaw-uninstalling-"))
          renameSync(stand.place.stateDir, elsewhere);
      },
    });
    expect(outcome).toMatchObject({ phase: "failed", failure: "unconfirmed" });
    expect(outcome.report).toContainEqual({ item: "profile", state: "unknown" });
    expect(json(stand.place.recordFile).stage).toBe("removing");

    renameSync(elsewhere, stand.place.stateDir);
    expect((await remove(stand, true)).outcome).toMatchObject({ phase: "done" });
  });

  /** Puts an empty folder at `place` once, after the removal's check, as it moves a folder there. */
  const emptyAtMove = (place: string) => {
    let made: Stats | null = null;
    const put = (path: string) => {
      if (path !== place || made) return;
      mkdirSync(place);
      made = lstatSync(place);
    };
    between.mkdir = put;
    between.rename = (_from, to) => put(to);
    return () => made;
  };

  it("F-514: an empty folder put where the profile is set aside, after the check and before the move, is never replaced, and the record stays", async () => {
    const stand = await installed();
    const aside = join(
      dirname(stand.place.stateDir),
      `.openclaw-clawtrate-removing-${recordId(stand)}`,
    );
    const made = emptyAtMove(aside);
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(lstatSync(aside).ino).toBe(made()?.ino);
    expect(readdirSync(aside)).toEqual([]);
    expect(existsSync(join(stand.place.stateDir, ".clawtrate-owner.json"))).toBe(true);
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: an empty folder put in the profile's place, after Keep's check and before the profile goes back, is never replaced, and the record stays", async () => {
    const stand = await installed();
    const notes = workspace(stand);
    await stopSetAside(stand);
    const made = emptyAtMove(stand.place.stateDir);
    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "failed", failure: "restore" });
    expect(lstatSync(stand.place.stateDir).ino).toBe(made()?.ino);
    expect(readdirSync(stand.place.stateDir)).toEqual([]);
    expect(json(stand.place.recordFile).stage).toBe("removing");

    between.mkdir = null;
    between.rename = null;
    rmdirSync(stand.place.stateDir);
    expect((await remove(stand, true)).outcome).toMatchObject({ phase: "done" });
    expect(readFileSync(notes, "utf8")).toBe("a bot's notes");
  });

  it("F-514: a program folder moved between the delete's two looks, so that both miss it, keeps the record", async () => {
    const stand = await installed();
    const { programDir } = stand.place;
    const aside = join(dirname(programDir), `.openclaw-uninstalling-${recordId(stand)}`);
    // From the profile's delete on: there as the set-aside place is looked at, and back as its own.
    let armed = false;
    let moves = 0;
    between.beforeLstat = (path) => {
      if (armed && path === programDir && moves === 0) {
        renameSync(programDir, aside);
        moves = 1;
      } else if (armed && path === aside && moves === 1) {
        renameSync(aside, programDir);
        moves = 2;
      }
    };
    const { outcome } = await remove(stand, false, {
      beforeWrite: (path, at) => {
        if (at === "delete" && basename(path).startsWith(".openclaw-clawtrate-removing-"))
          armed = true;
      },
    });
    expect(moves).toBe(2);
    expect(outcome).toMatchObject({ phase: "failed", failure: "program" });
    expect(existsSync(join(programDir, ".clawtrate-install.json"))).toBe(true);
    expect(json(stand.place.recordFile).stage).toBe("removing");

    between.beforeLstat = null;
    expect((await remove(stand)).outcome).toMatchObject({ phase: "done" });
  });

  it("F-514: a folder put in the profile's place after it was proved, before OpenClaw's uninstall runs, is never deleted", async () => {
    const stand = await installed();
    const { outcome } = await remove(stand, false, {
      beforeWrite: (path, at) => {
        if (at === "write" && path.includes(".removing.")) replace(stand);
      },
    });
    expect(uninstalls(stand)).toHaveLength(1);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(readFileSync(join(stand.place.stateDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: on Try again, and when a removal that stopped with the profile set aside is taken up, a folder in the profile's place is never deleted", async () => {
    const retried = await installed();
    writeFileSync(join(retried.home, "stand-in-uninstall"), "fails");
    expect((await remove(retried)).outcome.failure).toBe("uninstall");
    unlinkSync(join(retried.home, "stand-in-uninstall"));
    // Swapped once Try again has proved the profile under the lock, before the uninstall runs.
    let looks = 0;
    between.lstat = (path) => {
      if (path === retried.place.stateDir && (looks += 1) === 2) replace(retried);
    };
    const again = (await remove(retried)).outcome;
    between.lstat = null;
    expect(looks).toBeGreaterThan(2);
    expect(again).toMatchObject({ phase: "failed", failure: "profile" });
    expect(readFileSync(join(retried.place.stateDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(json(retried.place.recordFile).stage).toBe("removing");

    const resumed = await installed();
    workspace(resumed);
    await stopSetAside(resumed);
    const aside = join(resumed.home, `.openclaw-clawtrate-removing-${recordId(resumed)}`);
    renameSync(aside, join(resumed.home, "moved-away"));
    mkdirSync(aside);
    writeFileSync(join(aside, "keep-me"), "someone's\n");
    const { outcome } = await remove(resumed);
    expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
    expect(readFileSync(join(aside, "keep-me"), "utf8")).toBe("someone's\n");
    expect(json(resumed.place.recordFile).stage).toBe("removing");
  });

  it("F-514: without the install's lock nothing is removed: a held lock is busy, and one that can't be taken says so", async () => {
    const stand = await installed();
    const before = inventory(stand.root);
    // Off this computer's own disk a lock can't be trusted, so none is taken.
    const { outcome, steps } = await remove(stand, false, { onLocalDisk: async () => false });
    expect(outcome).toEqual({
      phase: "refused",
      refusal: "lock",
      failure: null,
      report: [],
      port: null,
    });
    expect(steps).toEqual([]);
    expect(inventory(stand.root)).toBe(before);
    const lock = join(dirname(stand.place.recordFile), "openclaw-install.lock");
    // As the app takes it: setup's last keeper lets go a moment after its command has ended.
    const held = await takeLock(lock, process.platform);
    if (typeof held === "string") throw new Error(`not taken: ${held}`);
    try {
      const busy = await remove(stand);
      expect(busy.outcome.refusal).toBe("busy");
      expect(busy.steps).toEqual([]);
    } finally {
      await held.release();
    }
    expect(uninstalls(stand)).toEqual([]);
    expect(json(stand.place.recordFile).stage).toBe("installed");
  });

  it("F-514: a folder where the program is set aside that isn't the program is left alone, at the start and when a stopped removal is taken up", async () => {
    const stand = await installed();
    const aside = join(
      dirname(stand.place.programDir),
      `.openclaw-uninstalling-${recordId(stand)}`,
    );
    const plant = () => {
      mkdirSync(aside);
      writeFileSync(join(aside, "not-openclaw"), "kept");
    };
    plant();
    const first = (await remove(stand)).outcome;
    expect(first).toMatchObject({ phase: "failed", failure: "aside" });
    expect(states(first).program).toBe("left");
    expect(readFileSync(join(aside, "not-openclaw"), "utf8")).toBe("kept");
    expect(existsSync(stand.place.programDir)).toBe(true);

    rmSync(aside, { recursive: true });
    // As a removal stopped after setting the program aside leaves it, then another folder there.
    const program = join(stand.root, "program-elsewhere");
    renameSync(stand.place.programDir, program);
    plant();
    const resumed = (await remove(stand)).outcome;
    expect(resumed).toMatchObject({ phase: "failed", failure: "aside" });
    expect(readFileSync(join(aside, "not-openclaw"), "utf8")).toBe("kept");

    // The program itself, set aside, is the folder the record names, and goes.
    rmSync(aside, { recursive: true });
    renameSync(program, aside);
    const finished = (await remove(stand)).outcome;
    expect(finished).toMatchObject({ phase: "done", failure: null });
    expect(existsSync(aside)).toBe(false);
  });

  it("F-514: a folder in the program's place with its device and inode but another birth time isn't deleted", async () => {
    const stand = await installed();
    // As ext4 does: the inode the program folder freed, given at once to a folder made in its place.
    between.lstat = (path, stat) => {
      if (path.includes(".openclaw-uninstalling-")) stat.birthtimeMs += 1;
    };
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "failed", failure: "program" });
    expect(states(outcome).program).toBe("left");
    expect(existsSync(stand.place.programDir)).toBe(true);
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: the delete stays on the proved folder's own filesystem, and a folder it couldn't empty is left with the record", async () => {
    const stand = await installed();
    // Stands in for a folder of another filesystem inside the profile, which the delete doesn't
    // descend into: something it can't remove. No real mount is made.
    const mounted = join(stand.place.stateDir, "mounted");
    mkdirSync(mounted);
    writeFileSync(join(mounted, "kept"), "someone's\n");
    chmodSync(mounted, 0o555);
    const requests: InstallRequest[] = [];
    try {
      const { outcome } = await remove(stand, false, {
        run: (request, check, lock, unwatched, keeperFirst) => {
          requests.push(request);
          check(request);
          return runner.run(request, check, lock, unwatched, keeperFirst);
        },
      });
      const empty = requests.find((request) => request.args[2] === "clawtrate-empty");
      expect(empty?.args[1]).toContain(
        process.platform === "darwin"
          ? "exec /usr/bin/find -x . -mindepth 1 -delete;"
          : "exec /usr/bin/find . -xdev -mindepth 1 -delete;",
      );
      expect(outcome).toMatchObject({ phase: "failed", failure: "profile" });
      expect(states(outcome).profile).toBe("left");
      const aside = readdirSync(stand.home).find((name) =>
        name.startsWith(".openclaw-clawtrate-removing-"),
      );
      expect(readFileSync(join(stand.home, aside!, "mounted", "kept"), "utf8")).toBe("someone's\n");
      expect(json(stand.place.recordFile).stage).toBe("removing");
    } finally {
      const aside = readdirSync(stand.home).find((name) =>
        name.startsWith(".openclaw-clawtrate-removing-"),
      );
      if (aside) chmodSync(join(stand.home, aside, "mounted"), 0o755);
    }
  });

  it("F-514: a set-aside folder whose birth time, read from inside it, isn't the record's isn't deleted", async () => {
    const stand = await installed();
    // Every look of the app's at the program's folder sees a birth time a millisecond later than
    // its own, so the record and each check agree; only the shell started inside it reads its own.
    between.lstat = (path, stat) => {
      if (path === stand.place.programDir || path.includes(".openclaw-uninstalling-"))
        stat.birthtimeMs += 1;
    };
    const { outcome } = await remove(stand);
    between.lstat = null;
    expect(outcome).toMatchObject({ phase: "failed", failure: "program" });
    const aside = readdirSync(dirname(stand.place.programDir)).find((name) =>
      name.startsWith(".openclaw-uninstalling-"),
    );
    expect(readdirSync(join(dirname(stand.place.programDir), aside!))).not.toEqual([]);
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: where the computer reports no birth time, the removal refuses before anything changes", async () => {
    for (const keepData of [false, true]) {
      const stand = await installed();
      between.lstat = (_path, stat) => {
        stat.birthtimeMs = 0;
      };
      const before = inventory(stand.root);
      const { outcome, steps } = await remove(stand, keepData);
      between.lstat = null;
      expect(outcome).toEqual({
        phase: "refused",
        refusal: "unreadable",
        failure: null,
        report: [],
        port: null,
      });
      expect(steps).toEqual([]);
      expect(inventory(stand.root)).toBe(before);
      expect(uninstalls(stand)).toEqual([]);
      expect(json(stand.place.recordFile).stage).toBe("installed");
    }
  });

  it("F-514: keeping the gateway's settings, bots and conversations leaves the profile's folder as it was", async () => {
    const stand = await installed({ platform: "linux" });
    const kept = inventory(stand.place.stateDir);
    const { outcome } = await remove(stand, true);
    expect(uninstalls(stand)).toEqual([
      "openclaw --profile clawtrate uninstall --service --yes --non-interactive",
    ]);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(outcome.report).toEqual([
      { item: "service", state: "removed" },
      { item: "profile", state: "kept" },
      { item: "program", state: "removed" },
      { item: "record", state: "removed" },
    ]);
    expect(inventory(stand.place.stateDir)).toBe(kept);
    expect(existsSync(stand.place.serviceFile)).toBe(false);
  });

  it("F-514: a folder put in the set-aside place after the one there was proved is never deleted, the profile's or the program's, at first or taken up", async () => {
    /** Someone's folder in the set-aside place, and the proved one moved away. */
    const swap = (stand: StandIn, aside: string) => {
      renameSync(aside, join(stand.home, `proved-${basename(aside)}`));
      mkdirSync(aside);
      writeFileSync(join(aside, "keep-me"), "someone's\n");
    };
    const cases = [
      { name: ".openclaw-clawtrate-removing-", failure: "profile", resumed: false },
      { name: ".openclaw-clawtrate-removing-", failure: "profile", resumed: true },
      { name: ".openclaw-uninstalling-", failure: "program", resumed: false },
      { name: ".openclaw-uninstalling-", failure: "program", resumed: true },
    ] as const;
    for (const { name, failure, resumed } of cases) {
      const stand = await installed();
      const deleting = (path: string, at: string) => at === "delete" && path.includes(name);
      if (resumed) {
        const stop = installer(stand, {
          beforeWrite: (path, at) => {
            if (deleting(path, at)) throw new Error("stopped");
          },
        });
        await expect(stop.remove(recordId(stand), false, () => {})).rejects.toThrow("stopped");
      }
      let aside = "";
      const { outcome } = await remove(stand, false, {
        beforeWrite: (path, at) => {
          if (!deleting(path, at)) return;
          aside = path;
          swap(stand, path);
        },
      });
      expect(outcome).toMatchObject({ phase: "failed", failure });
      expect(readFileSync(join(aside, "keep-me"), "utf8")).toBe("someone's\n");
      expect(json(stand.place.recordFile).stage).toBe("removing");
    }
    // Four removals, each starting real shells: about 3 s alone, more on a busy machine.
  }, 60_000);

  it("F-514: a removal on the real computer runs only in a person's app or on a hosted runner", async () => {
    const root = mkdtempSync(join(tmpdir(), "clawtrate-remove-"));
    try {
      const place = computerPlace({
        home: join(root, "home"),
        appData: join(root, "App Data"),
        platform: "darwin",
        target: "darwin-arm64",
        env: {},
      });
      const ran: string[] = [];
      const install = new Installer({
        place,
        pins: (await installedPins()).pins,
        run: async (request) => {
          ran.push(request.program);
          throw new Error("nothing runs");
        },
        personsApp: false,
        accountHome: homedir(),
        env: {},
      });
      await expect(install.remove("none", false, () => {})).rejects.toBeInstanceOf(
        InstallRefusedError,
      );
      expect(ran).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** Where a lock can be taken: macOS, or Linux with util-linux `flock`. */
const lockable =
  process.platform === "darwin" || (process.platform === "linux" && existsSync("/usr/bin/flock"));

async function until(check: () => boolean | Promise<boolean>, ms: number) {
  for (const end = Date.now() + ms; !(await check());) {
    if (Date.now() > end) throw new Error(`not so after ${ms} ms`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

describe.skipIf(!lockable)("F-514: a removal whose app ended abruptly", () => {
  it("F-514: while the uninstall it started still runs, another app's removal is busy and starts nothing, and goes ahead once it has ended", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "waits");
    const app = spawn(
      process.execPath,
      [
        join(import.meta.dirname, "fixtures", "remove-in-another-app.ts"),
        JSON.stringify({
          place: stand.place,
          pins: stand.pins,
          id: recordId(stand),
          accountHome: homedir(),
        }),
      ],
      { stdio: "ignore" },
    );
    const ended = new Promise((done) => app.once("exit", done));
    try {
      await until(() => existsSync(join(stand.home, "stand-in-uninstall-running")), 20_000);
      app.kill("SIGKILL");
      await ended;
      // Its whole hold on the attempt's lock went with it.
      const lock = join(dirname(stand.place.recordFile), "openclaw-install.lock");
      await until(async () => (await testLock(lock, process.platform)) === "free", 5_000);
      const busy = await remove(stand);
      expect(busy.outcome).toMatchObject({ phase: "refused", refusal: "busy" });
      expect(uninstalls(stand)).toHaveLength(1);
      expect(existsSync(stand.place.stateDir)).toBe(true);
    } finally {
      writeFileSync(join(stand.home, "stand-in-uninstall-go"), "");
    }
    const inner = join(dirname(stand.place.recordFile), "openclaw-install-inner.lock");
    await until(async () => (await testLock(inner, process.platform)) === "free", 10_000);
    // Its output went nowhere once its app ended, so it may not have finished: the next one runs.
    const { outcome } = await remove(stand);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(readdirSync(stand.appData)).toEqual([]);
  }, 60_000);

  it("F-514: while a folder delete it started still runs, another app's Keep is busy and puts nothing back, and goes ahead once it has ended", async () => {
    const stand = await installed();
    const running = join(stand.home, "delete-running");
    const go = join(stand.home, "delete-go");
    const app = spawn(
      process.execPath,
      [
        join(import.meta.dirname, "fixtures", "remove-in-another-app.ts"),
        JSON.stringify({
          place: stand.place,
          pins: stand.pins,
          id: recordId(stand),
          accountHome: homedir(),
          slow: { running, go },
        }),
      ],
      { stdio: "ignore" },
    );
    const ended = new Promise((done) => app.once("exit", done));
    try {
      await until(() => existsSync(running), 20_000);
      app.kill("SIGKILL");
      await ended;
      const lock = join(dirname(stand.place.recordFile), "openclaw-install.lock");
      await until(async () => (await testLock(lock, process.platform)) === "free", 5_000);
      const busy = await remove(stand, true);
      expect(busy.outcome).toMatchObject({ phase: "refused", refusal: "busy" });
      expect(existsSync(stand.place.stateDir)).toBe(false);
    } finally {
      writeFileSync(go, "");
    }
    const inner = join(dirname(stand.place.recordFile), "openclaw-install-inner.lock");
    await until(async () => (await testLock(inner, process.platform)) === "free", 10_000);
    // Delete had begun: Keep puts back what is left of the folder, once the delete has ended.
    const { outcome } = await remove(stand, true);
    expect(outcome).toMatchObject({ phase: "done", failure: null });
    expect(readdirSync(stand.place.stateDir)).toEqual([]);
  }, 60_000);

  it("F-514: an uninstall another app starts between this removal's check and its taking of the lock keeps it busy", async () => {
    const stand = await installed();
    const inner = join(dirname(stand.place.recordFile), "openclaw-install-inner.lock");
    let asks = 0;
    // Set in a callback, which narrowing doesn't follow.
    let held = null as number | HeldLock | LockState | null;
    try {
      const { outcome } = await remove(stand, false, {
        // Asked once in the check and once just before the lock is taken: the other app's
        // uninstall starts, under its own keeper, between the two.
        keepersLetGo: async () => {
          asks += 1;
          if (asks === 2)
            held =
              process.platform === "darwin"
                ? openShared(inner, "darwin")
                : await holdShared(inner, process.platform);
          return true;
        },
      });
      expect(asks).toBe(2);
      expect(outcome).toMatchObject({ phase: "refused", refusal: "busy" });
      expect(uninstalls(stand)).toEqual([]);
      expect(json(stand.place.recordFile).stage).toBe("installed");
    } finally {
      if (typeof held === "number") closeSync(held);
      else if (typeof held === "object" && held) await held.release();
    }
  });

  it("F-514: an uninstall taken up where its keeper can't start never runs, and the record stays", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "fails");
    expect((await remove(stand)).outcome).toMatchObject({ phase: "failed", failure: "uninstall" });
    unlinkSync(join(stand.home, "stand-in-uninstall"));
    expect(uninstalls(stand)).toHaveLength(1);
    const noKeeper = new InstallRunner({
      startKeeper: () => {
        throw new Error("no keeper");
      },
    });
    const { outcome } = await remove(stand, false, {
      run: (request, check, lock, unwatched, keeperFirst) =>
        noKeeper.run(request, check, lock, unwatched, keeperFirst),
    });
    expect(outcome).toMatchObject({ phase: "failed", failure: "uninstall" });
    expect(uninstalls(stand)).toHaveLength(1);
    expect(existsSync(stand.place.serviceFile)).toBe(true);
    expect(json(stand.place.recordFile).stage).toBe("removing");
  });

  it("F-514: a removal whose keeper can't start runs nothing, and the next isn't kept busy by the record's age", async () => {
    const stand = await installed();
    const noKeeper = new InstallRunner({
      startKeeper: () => {
        throw new Error("no keeper");
      },
    });
    const { outcome } = await remove(stand, false, {
      run: (request, check, lock, unwatched, keeperFirst) =>
        noKeeper.run(request, check, lock, unwatched, keeperFirst),
    });
    expect(outcome).toMatchObject({ phase: "failed", failure: "uninstall" });
    expect(uninstalls(stand)).toHaveLength(0);
    // Nothing ran unwatched, so only a held lock, never the record's age, keeps it busy.
    expect(json(stand.place.recordFile)).toMatchObject({ stage: "removing", lock: 1 });
    expect((await remove(stand)).outcome).toMatchObject({ phase: "done" });
  });
});

describe("F-514: the host's removal, as the page sees it", () => {
  /** A controller over a stand-in installer whose removal waits for `finish`; its dialog says `answer`. */
  function controller(
    answer = true,
    extra: Partial<ConstructorParameters<typeof SetupController>[0]> = {},
  ) {
    const client = new ClawtrateClient(testHost(new FakeGateway(), memoryStorage()));
    const seen: SetupRemoval[] = [];
    client.store.subscribe((state) => {
      const removal = state.setup?.removal;
      if (removal && seen.at(-1) !== removal) seen.push(removal);
    });
    let finish: (outcome: RemovalOutcome) => void = () => {};
    const asked: Confirmation[] = [];
    const removals: boolean[] = [];
    const fake = {
      installed: async () => ({ version: "2026.11.13", unfinished: false, profileLeft: false }),
      installedId: async () => "install-1",
      remove: (_id: string, keepData: boolean, progress: (step: number) => void) =>
        new Promise<RemovalOutcome>((done) => {
          removals.push(keepData);
          progress(1);
          progress(2);
          finish = done;
        }),
    } as unknown as Installer;
    const setup = new SetupController({
      client,
      open: async () => {
        throw new Error("no look here");
      },
      stopPrograms: () => {},
      confirm: async (confirmation) => {
        asked.push(confirmation);
        return answer;
      },
      installer: () => fake,
      ...extra,
    });
    return { setup, seen, asked, removals, finish: (outcome: RemovalOutcome) => finish(outcome) };
  }

  const tick = () => new Promise((done) => setTimeout(done, 0));

  /** A client whose selected gateway is `url` until `disconnect` forgets it. */
  function selected(url: string, disconnect: () => Promise<void>) {
    const at = { url: url as string | null };
    const client = {
      setSetup: () => {},
      store: { subscribe: () => () => {} },
      get state() {
        return { connection: { gatewayUrl: at.url, status: "connected" } };
      },
      disconnect: () => disconnect().then(() => void (at.url = null)),
    };
    return client as unknown as ClawtrateClient;
  }

  it("F-514: a second press while the host's dialog asks changes nothing, and Cancel leaves no refusal", async () => {
    let answer: (yes: boolean) => void = () => {};
    const { setup, seen, removals } = controller(true, {
      confirm: () => new Promise<boolean>((done) => (answer = done)),
    });
    const first = setup.remove(true);
    await tick();
    await setup.remove(true);
    answer(false);
    await first;
    expect(seen).toEqual([]);
    expect(removals).toEqual([]);
  });

  it("F-514: a look that ends after a removal failed leaves the report and its Try again", async () => {
    let endLook: (error: Error) => void = () => {};
    const { setup, finish } = controller(true, {
      open: () => new Promise((_, fail) => (endLook = fail)),
    });
    const looking = setup.look();
    const removing = setup.remove(false);
    await tick();
    const report: RemovalOutcome["report"] = [{ item: "program", state: "left" }];
    finish({ phase: "failed", refusal: null, failure: "program", report, port: null });
    await removing;
    endLook(new Error("the look stopped"));
    await looking;
    expect(setup.current.phase).not.toBe("looking");
    expect(setup.current.removal).toMatchObject({ phase: "failed", failure: "program", report });
  });

  it("F-514: the removed gateway is forgotten before the report shows, and one that couldn't be is listed", async () => {
    let forget: () => void = () => {};
    const waiting = controller(true, {
      client: selected("ws://127.0.0.1:41234", () => new Promise<void>((done) => (forget = done))),
    });
    const removing = waiting.setup.remove(false);
    await tick();
    waiting.finish({ phase: "done", refusal: null, failure: null, report: [], port: 41234 });
    await tick();
    expect(waiting.setup.current.removal?.phase).toBe("removing");
    forget();
    await removing;
    expect(waiting.setup.current.removal).toMatchObject({ phase: "done", report: [] });

    const failing = controller(true, {
      client: selected("ws://127.0.0.1:41234", () => Promise.reject(new Error("kept"))),
    });
    const ended = failing.setup.remove(false);
    await tick();
    failing.finish({ phase: "done", refusal: null, failure: null, report: [], port: 41234 });
    await ended;
    expect(failing.setup.current.removal).toMatchObject({
      report: [{ item: "gateway", state: "left" }],
      forget: "ws://127.0.0.1:41234",
    });
  });

  it("F-514: the quit waits until the removed gateway is forgotten and the report is published", async () => {
    let forget: () => void = () => {};
    const { setup, finish } = controller(true, {
      client: selected("ws://127.0.0.1:41234", () => new Promise<void>((done) => (forget = done))),
    });
    const removing = setup.remove(false);
    await tick();
    finish({ phase: "done", refusal: null, failure: null, report: [], port: 41234 });
    await tick();
    let quit = false;
    const closing = setup.close().then(() => void (quit = true));
    await tick();
    expect(quit).toBe(false);
    forget();
    await closing;
    expect(setup.current.removal).toMatchObject({ phase: "done", report: [] });
    await removing;
  });

  it("F-514: a yes given after the consent's two minutes starts nothing, and the sheet still asks", async () => {
    let now = 0;
    const { setup, seen, removals } = controller(true, {
      now: () => now,
      confirm: async () => {
        now += OPERATION_LIFETIME_MS + 1;
        return true;
      },
    });
    await setup.remove(false);
    expect(removals).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("F-514: nothing is removed until the host's own dialog says yes, and it names what goes and the data's fate", async () => {
    const { setup, seen, asked, removals } = controller(false);
    await setup.remove(true);
    expect(asked).toEqual([removalConfirmation(true)]);
    expect(asked[0]?.detail).toContain("settings, bots and conversations stay");
    expect(removalConfirmation(false).detail).toContain("can't be brought back");
    expect(removals).toEqual([]);
    expect(seen).toEqual([]);
    // Return in the host's dialog is Cancel: removing takes a press of Remove OpenClaw itself.
    for (const keepData of [true, false]) {
      const options = messageBoxOptions(removalConfirmation(keepData));
      expect(options.buttons[options.defaultId]).toBe("Cancel");
      expect(options.cancelId).toBe(options.defaultId);
    }
  });

  it("F-514: an install set up again while the host's dialog asked is refused and left as it is", async () => {
    const stand = await installed();
    const confirmed = recordId(stand);
    const setup = new SetupController({
      client: new ClawtrateClient(testHost(new FakeGateway(), memoryStorage())),
      open: async () => {
        throw new Error("no look here");
      },
      stopPrograms: () => {},
      confirm: async () => {
        // Meanwhile, removed and set up again from another window: a new install.
        expect((await remove(stand)).outcome.phase).toBe("done");
        expect((await installer(stand).run(() => {})).ok).toBe(true);
        return true;
      },
      installer: () => installer(stand),
    });
    await setup.remove(false);
    expect(recordId(stand)).not.toBe(confirmed);
    expect(setup.current.removal).toMatchObject({ phase: "refused", refusal: "replaced" });
    expect(uninstalls(stand)).toHaveLength(1);
    expect(await installer(stand).installed()).toMatchObject({ unfinished: false });
    expect(existsSync(stand.place.programDir)).toBe(true);
  });

  it("F-514: each step is published, a second press while one runs changes nothing, and the report stays until closed", async () => {
    const { setup, seen, removals, finish } = controller();
    expect(await setup.installed()).toEqual({
      version: "2026.11.13",
      unfinished: false,
      profileLeft: false,
    });
    const removing = setup.remove(true);
    await new Promise((done) => setTimeout(done, 0));
    await setup.remove(false);
    expect(removals).toEqual([true]);
    expect(seen.map(({ phase, step, refusal }) => [phase, step, refusal])).toEqual([
      ["removing", 0, null],
      ["removing", 1, null],
      ["removing", 2, null],
    ]);
    const report: RemovalOutcome["report"] = [{ item: "service", state: "removed" }];
    finish({ phase: "done", refusal: null, failure: null, report, port: null });
    await removing;
    expect(setup.current.removal).toEqual({
      phase: "done",
      step: 2,
      keepData: true,
      refusal: null,
      failure: null,
      report,
    });
    setup.closeRemoval();
    expect(setup.current.removal ?? null).toBeNull();
  });
});
