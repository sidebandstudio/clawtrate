// F-514: removing the OpenClaw that Clawtrate set up (docs/design/setup.md §11), against the
// install's stand-ins only (fixtures/install-stand-in.ts): a stand-in `openclaw` whose uninstall
// plays OpenClaw's, including its logs-folder race, a stand-in service manager, and every folder
// under a temporary home. The real removal runs only on hosted runners
// (.github/workflows/setup-install.yml).

import { ClawtrateClient, type SetupRemoval } from "@clawtrate/core";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeGateway, memoryStorage, testHost } from "../../../packages/core/test/fake-gateway.ts";
import { takeLock } from "../src/setup/attempt-lock.ts";
import {
  messageBoxOptions,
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
import { InstallRunner } from "../src/setup/install-runner.ts";
import { standIn, type StandIn } from "./fixtures/install-stand-in.ts";

let open: StandIn[] = [];
afterEach(async () => {
  await Promise.all(open.map((stand) => stand.close()));
  open = [];
});

const runner = new InstallRunner();

function installer(stand: StandIn, extra: Partial<InstallOptions> = {}): Installer {
  return new Installer({
    place: stand.place,
    pins: stand.pins,
    run: (request, check) => {
      check(request);
      return runner.run(request, check);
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
  expect(outcome.ok).toBe(true);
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
    expect(uninstalls(stand)).toEqual([
      "openclaw --profile clawtrate uninstall --service --state --workspace --yes --non-interactive",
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

  it("F-514: OpenClaw's logs-folder race is run once more and, when it comes again, reported with what is left", async () => {
    const once = await installed();
    writeFileSync(join(once.home, "stand-in-uninstall"), "logs-once");
    const retried = (await remove(once)).outcome;
    expect(retried).toMatchObject({ phase: "done", failure: null });
    expect(uninstalls(once)).toHaveLength(2);
    expect(existsSync(once.place.stateDir)).toBe(false);

    const twice = await installed();
    writeFileSync(join(twice.home, "stand-in-uninstall"), "logs-always");
    const { outcome, steps } = await remove(twice);
    expect(outcome).toMatchObject({ phase: "failed", failure: "logs", refusal: null });
    expect(steps).toEqual([1]);
    expect(uninstalls(twice)).toHaveLength(2);
    // Never said removed while the profile's folder is there; the program stays for the next try.
    expect(states(outcome)).toEqual({
      service: "removed",
      "service-file": "trash",
      profile: "left",
      program: "left",
      record: "left",
    });
  });

  it("F-514: a removal stopped part way is finished by the next press", async () => {
    const stand = await installed();
    writeFileSync(join(stand.home, "stand-in-uninstall"), "logs-always");
    expect((await remove(stand)).outcome.failure).toBe("logs");
    // The race took the profile's owner file: the record's identity proves the folder instead.
    expect(existsSync(layout(stand.place, stand.pins).owner)).toBe(false);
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

  it("F-514: a removal with Keep stopped after the program went, taken up without Keep, keeps its record and says the data can't be deleted", async () => {
    const stand = await installed();
    await expect(
      installer(stand).remove(recordId(stand), true, (step) => {
        // Stopped after the program is removed, before the record is.
        if (step === 3) throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(json(stand.place.recordFile).stage).toBe("removing");
    const left = inventory(stand.place.stateDir);

    const { outcome } = await remove(stand, false);
    expect(outcome).toMatchObject({ phase: "failed", failure: "data" });
    expect(states(outcome)).toMatchObject({ profile: "left", program: "removed", record: "left" });
    expect(inventory(stand.place.stateDir)).toBe(left);
    expect(json(stand.place.recordFile).stage).toBe("removing");
    expect(await installer(stand).installed()).toMatchObject({
      unfinished: true,
      profileLeft: true,
    });

    // Finishing without deleting them leaves the folder as it is, and never says it was kept whole.
    const finished = (await remove(stand, true)).outcome;
    expect(finished).toMatchObject({ phase: "done", failure: null });
    expect(states(finished).profile).toBe("left");
    expect(inventory(stand.place.stateDir)).toBe(left);
    expect(existsSync(stand.place.recordFile)).toBe(false);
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
    const held = await takeLock(lock, process.platform, 0);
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

describe("F-514: the host's removal, as the page sees it", () => {
  /** A controller over a stand-in installer whose removal waits for `finish`; its dialog says `answer`. */
  function controller(answer = true) {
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
    });
    return { setup, seen, asked, removals, finish: (outcome: RemovalOutcome) => finish(outcome) };
  }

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
