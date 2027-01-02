import type * as NodeFs from "node:fs/promises";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  initialState,
  mapSessionRow,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
  type DesktopUpdateState,
  type EngineUpdateState,
  type ThisMacUpdate,
  type UpdateComputer,
} from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import type { RestartAnswer, RestartQuestion } from "../../src/main/update/service.ts";
import { DOWNLOAD_PAGE, thisMacUpdate } from "../../src/main/update/this-mac.ts";
import { thisMacNotes, type ThisMacNote } from "../../src/main/update/this-mac-note.ts";
import { tempDir } from "./harness.ts";

/** What happens once a file is written, before whoever wrote it goes on. */
const atWrite = vi.hoisted((): { once?: (() => void) | undefined } => ({}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof NodeFs>();
  const write: typeof fs.writeFile = async (...of) => {
    await fs.writeFile(...of);
    atWrite.once?.();
  };
  return { ...fs, writeFile: write };
});

const folders: ReturnType<typeof tempDir>[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) dir.remove();
});

const OFFERED: DesktopUpdateState = {
  kind: "offered",
  version: "0.2.258",
  releaseDate: "2026-12-31T00:00:00Z",
  offerId: "a",
};
const VERIFIED: DesktopUpdateState = {
  kind: "verified",
  version: "0.2.258",
  offerId: "a",
  size: 9,
};

/** The update service's answers, one at a time, and an app on one version with one bot. */
function stand(options: { running?: string; dir?: ReturnType<typeof tempDir> } = {}) {
  const dir = options.dir ?? tempDir();
  if (!options.dir) folders.push(dir);
  let snapshot: DesktopUpdateSnapshot = {
    revision: 1,
    runningVersion: options.running ?? "0.2.257",
    runningTrack: "stable",
    tracks: [],
    selectedTrack: "stable",
    pendingTrack: null,
    lastCheck: null,
    preferenceIssue: null,
    lastAttempt: null,
    state: OFFERED,
    install: { kind: "unavailable-in-this-build", reason: "no-verified-download" },
  };
  const task = mapSessionRow({ key: "agent:otto:report", agentId: "otto" })!;
  let own: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected" },
    bots: [{ id: "otto", name: "Otto" } as ClawtrateState["bots"][number]],
    tasksByBot: { otto: [{ ...task, title: "Report", status: "idle" }] },
  };
  let busy = false;
  let quits = false;
  let overtaken = false;
  let separate: { row: UpdateComputer; state: ClawtrateState } | null = null;
  const seen: ThisMacUpdate[] = [];
  const set = (state: DesktopUpdateState, more: Partial<DesktopUpdateSnapshot> = {}) => {
    snapshot = {
      ...snapshot,
      state,
      install:
        state.kind === "verified"
          ? { kind: "restart-available", offerId: state.offerId }
          : { kind: "unavailable-in-this-build", reason: "no-verified-download" },
      revision: snapshot.revision + 1,
      ...more,
    };
    mac?.changed();
  };
  const taken = () => ({ outcome: "accepted" as const, snapshot });
  const download = vi.fn(async (_id: string) => {
    set(VERIFIED);
    return taken();
  });
  const check = vi.fn(async () => {
    set(OFFERED);
    return taken();
  });
  const answers: RestartAnswer[] = [];
  /** The question shows only where there is something to ask, as `restartQuestion` has it. */
  const shown = vi.fn();
  const askRestart = vi.fn(async (_id: string, _seen: number, question: RestartQuestion) => {
    if ((await question()) === "cancel") return taken();
    quits = true;
    set({ kind: "handed-to-system", version: "0.2.258", offerId: "a" });
    return taken();
  });
  // As the engine client does, it says at once that it began.
  const engineUpdate = {
    update: vi.fn((_now: boolean) => engineAt({ phase: "updating" })),
    dismiss: vi.fn(),
  };
  const notes = thisMacNotes(dir.path);
  const open = vi.fn();
  const question = vi.fn(() => (asking: () => void): RestartAnswer => {
    if (answers.length === 0) return undefined;
    asking();
    shown(seen.at(-1)?.step);
    return answers.shift();
  });
  const mac = thisMacUpdate({
    updates: {
      get: () => snapshot,
      check,
      download,
      askRestart,
      get quitsForUpdate() {
        return quits;
      },
    },
    rows: () => (separate ? [separate.row] : []),
    clients: () => new Map(separate ? [["home", { state: separate.state, engineUpdate }]] : []),
    own: () => own,
    busy: () => busy,
    question,
    overtaken: () => overtaken,
    notes,
    open,
    changed: (now) => seen.push(now),
    answerMs: 30,
  });
  const engineAt = (phase: EngineUpdateState | undefined, running = "0.2.256") => {
    const { engineUpdate: _, ...rest } = separate!.state;
    separate = {
      row: {
        ...separate!.row,
        running,
        engineVersion: running,
        ...(running !== "0.2.256" && { offered: null, reason: "current" as const }),
      },
      state: {
        ...rest,
        connection: { ...rest.connection, serverVersion: running },
        ...(phase && { engineUpdate: phase }),
      },
    };
    mac.changed();
  };
  return {
    ...{
      mac,
      dir,
      notes,
      open,
      seen,
      set,
      download,
      check,
      askRestart,
      answers,
      shown,
      question,
      engineUpdate,
    },
    engineAt,
    addEngine(offered = "0.2.258") {
      separate = {
        row: {
          ...{ kind: "engine", thisMac: true, name: "This Mac", homeId: "home", engineId: "e" },
          ...{ engineStartId: "s", running: "0.2.256", engineVersion: "0.2.256", lastSeen: null },
          ...{ offered, checkedAt: 1, work: [], reason: null },
        },
        state: {
          ...initialState,
          connection: {
            ...initialState.connection,
            status: "connected",
            gatewayId: "e",
            serverVersion: "0.2.256",
          },
        },
      };
      mac.changed();
    },
    bot(status: "running" | "idle") {
      own = {
        ...own,
        tasksByBot: { otto: own.tasksByBot.otto!.map((each) => ({ ...each, status })) },
      };
      mac.changed();
    },
    connected(on: boolean) {
      own = { ...own, connection: { ...own.connection, status: on ? "connected" : "connecting" } };
      mac.changed();
    },
    attempt(lastAttempt: DesktopUpdateSnapshot["lastAttempt"]) {
      snapshot = { ...snapshot, lastAttempt, state: { kind: "not-checked" } };
    },
    overtake: (on: boolean) => (overtaken = on),
    at: (kind: string) => vi.waitFor(() => expect(mac.get().step.kind).toBe(kind)),
    /** The step says "restarting" before the restart is asked for. What counts calls waits for this. */
    over: () => vi.waitFor(() => expect(mac.busy()).toBe(false)),
  };
}
const id = "0.2.258|";

it("#9097: looking starts nothing, and two presses download and restart once", async () => {
  const s = stand();
  await s.mac.open();
  expect(s.mac.get()).toMatchObject({
    running: { app: "0.2.257", engine: null },
    ready: { id, version: "0.2.258", app: "0.2.258", engine: null, downloaded: false },
    step: { kind: "idle" },
    last: null,
  });
  expect(s.download).not.toHaveBeenCalled();
  expect(await readdir(s.dir.path)).toEqual([]);

  expect(s.mac.update(id).outcome).toBe("started");
  expect(s.mac.update(id).outcome).toBe("started");
  await s.at("restarting");
  expect(s.mac.update(id).outcome).not.toBe("changed");
  await s.over();
  expect(s.download).toHaveBeenCalledOnce();
  expect(s.askRestart).toHaveBeenCalledOnce();
  expect(s.seen.map(({ revision }) => revision)).toEqual(s.seen.map((_, at) => at + 1));
});

it("#9097: a press on a version that is no longer the one ready starts nothing", async () => {
  const s = stand();
  await s.mac.open();
  expect(s.mac.update("0.2.250|").outcome).toBe("changed");
  expect(s.mac.update(undefined).outcome).toBe("refused");
  expect(s.mac.get().step.kind).toBe("idle");
  expect(s.download).not.toHaveBeenCalled();
});

it("#9097: a bot at work is named and finishes its turn, and then the restart comes by itself", async () => {
  const s = stand();
  await s.mac.open();
  s.bot("running");
  s.mac.update(id);
  await s.at("waiting");
  expect(s.mac.get()).toMatchObject({
    step: { kind: "waiting", for: "bots" },
    working: [{ bot: "Otto", title: "Report", asks: false }],
    ready: { downloaded: true },
  });
  expect(s.mac.busy()).toBe(true);
  expect(s.askRestart).not.toHaveBeenCalled();
  s.bot("idle");
  await s.at("restarting");
  await s.over();
  expect(s.askRestart).toHaveBeenCalledOnce();
});

it("#9097: a bot whose run the engine only tells of as the restart begins is waited for, unasked", async () => {
  const s = stand();
  await s.mac.open();
  // The update has the engine start nothing more, and hears what runs, before it asks.
  const given: RestartAnswer[] = [];
  s.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
    s.bot("running");
    given.push(await question());
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.answers.push("stop");
  s.mac.update(id);
  await s.at("waiting");
  expect(given).toEqual(["cancel"]);
  expect(s.shown).not.toHaveBeenCalled();
  expect(s.mac.get()).toMatchObject({
    step: { kind: "waiting", for: "bots" },
    working: [{ bot: "Otto" }],
    last: null,
  });
  s.answers.length = 0;
  s.bot("idle");
  await s.at("restarting");
  await s.over();
  expect(s.askRestart).toHaveBeenCalledTimes(2);
});

it("#9097: a bot that finished again before the restart was let go doesn't end the update", async () => {
  const s = stand();
  await s.mac.open();
  s.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
    s.bot("running");
    await question();
    s.bot("idle");
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.mac.update(id);
  await s.at("restarting");
  await s.over();
  expect(s.askRestart).toHaveBeenCalledTimes(2);
});

it("#9097: once macOS has the file, or with Update now, a bot at work is asked about", async () => {
  for (const now of [false, true]) {
    const s = stand();
    await s.mac.open();
    s.answers.push("cancel");
    const given: RestartAnswer[] = [];
    s.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
      if (!now) given.push(await question());
      s.bot("running");
      s.answers.push("stop");
      given.push(await question());
      return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
    });
    s.mac.update(id, { now });
    await vi.waitFor(() => expect(given).toEqual(now ? ["cancel"] : ["cancel", "stop"]));
    expect(s.shown).toHaveBeenCalledTimes(now ? 1 : 2);
  }
});

it("#9097: Update now asks about the bot, and Cancel goes back to waiting for it", async () => {
  const s = stand();
  await s.mac.open();
  s.bot("running");
  s.mac.update(id);
  await s.at("waiting");
  s.answers.push("cancel");
  s.mac.update(id, { now: true });
  await vi.waitFor(() => expect(s.shown).toHaveBeenCalledWith({ kind: "asking" }));
  await s.at("waiting");
  expect(s.mac.get().last).toBeNull();
  expect(s.mac.stop().outcome).toBe("stopped");
  expect(s.mac.get()).toMatchObject({ step: { kind: "idle" }, last: null, ready: { id } });
  s.bot("idle");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(s.askRestart).toHaveBeenCalledOnce();
  // The file is still here: the next press only restarts.
  s.mac.update(id);
  await s.at("restarting");
  expect(s.download).toHaveBeenCalledOnce();
});

it("#9097: Update now keeps the first press's question, which alone knows what was asked about then", async () => {
  const s = stand();
  await s.mac.open();
  s.bot("running");
  s.mac.update(id);
  await s.at("waiting");
  s.mac.update(id, { now: true });
  await s.at("restarting");
  expect(s.question).toHaveBeenCalledOnce();
});

it("#9097: a separate engine goes first, and its failure leaves the app as it is", async () => {
  const s = stand();
  s.addEngine();
  await s.mac.open();
  const both = "0.2.258|0.2.258";
  expect(s.mac.get()).toMatchObject({
    running: { app: "0.2.257", engine: "0.2.256" },
    ready: { id: both, engine: "0.2.258" },
  });
  s.mac.update(both);
  await vi.waitFor(() => expect(s.engineUpdate.update).toHaveBeenCalledWith(false));
  s.engineAt({ phase: "waiting" });
  expect(s.mac.get().step).toEqual({ kind: "waiting", for: "engine-bots" });
  // Once it is out, it can only be hurried.
  s.engineAt({ phase: "updating", waitsForBots: true });
  expect(s.mac.get().step).toEqual({ kind: "waiting", for: "engine-bots", out: true });
  expect(s.mac.stop().outcome).toBe("refused");
  s.engineAt({ phase: "restarting", long: true });
  expect(s.mac.get().step).toMatchObject({ kind: "engine", restarting: true, long: true });
  expect(s.download).not.toHaveBeenCalled();
  s.engineAt({ phase: "rolled-back", version: "0.2.256" });
  await s.at("idle");
  expect(s.mac.get()).toMatchObject({
    ready: { id: both },
    last: { kind: "failed", at: "engine", reason: "rolled-back", again: true },
  });
  expect(s.download).not.toHaveBeenCalled();

  // It can't keep the app on its old version: refused again, the app goes on without it.
  s.engineUpdate.update.mockImplementation(() => s.engineAt({ phase: "failed", reason: "busy" }));
  s.mac.update(both);
  await s.at("restarting");
  expect(s.engineUpdate.update).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(s.mac.busy()).toBe(false));
  expect(await s.notes.read()).toMatchObject({ at: "restart", engineLeft: true });

  // The new app says so, and then nothing is left of it.
  const next = stand({ running: "0.2.258", dir: s.dir });
  next.attempt({
    ...{ kind: "target-running", target: "0.2.258", from: "0.2.257" },
    ...{ track: "stable", running: "0.2.258" },
  });
  await next.mac.open();
  expect(next.mac.get().last).toMatchObject({ kind: "done", version: "0.2.258", engineLeft: true });
  expect(await next.notes.read()).toBeNull();
});

it("#9097: Not now while the press is still being noted leaves a separate engine as it is", async () => {
  const s = stand();
  s.addEngine();
  // Settings' own press waits for that engine's bots already.
  s.engineAt({ phase: "waiting" });
  await s.mac.open();
  s.mac.update("0.2.258|0.2.258");
  const noted = s.notes.read();
  expect(s.mac.stop().outcome).toBe("stopped");
  expect(await noted).toMatchObject({ at: "engine" });
  // The press ends by clearing its note.
  await vi.waitFor(async () => expect(await s.notes.read()).toBeNull());
  expect(s.engineUpdate.dismiss).toHaveBeenCalledOnce();
  expect(s.engineUpdate.update).not.toHaveBeenCalled();
  expect(s.download).not.toHaveBeenCalled();
});

it("#9097: a quit just before the restart is asked for doesn't ask for it", async () => {
  const s = stand();
  await s.mac.open();
  const write = s.notes.write;
  vi.spyOn(s.notes, "write").mockImplementation(async (note) => {
    await write(note);
    if (note.at === "restart") s.mac.close();
  });
  s.mac.update(id);
  await s.over();
  expect(s.download).toHaveBeenCalledOnce();
  expect(s.askRestart).not.toHaveBeenCalled();
  expect(await s.notes.read()).toBeNull();
});

it("#9097: a note still on its way to the disk as the app ends doesn't come back", async () => {
  const dir = tempDir();
  folders.push(dir);
  const notes = thisMacNotes(dir.path);
  const note: ThisMacNote = { from: "0.2.257", app: "0.2.258", engine: null, at: "file" };
  await notes.write(note);
  expect(await notes.read()).toEqual(note);
  const ends = vi.fn(notes.clearNow);
  atWrite.once = ends;
  await notes.write({ ...note, at: "waiting" });
  atWrite.once = undefined;
  expect(ends).toHaveBeenCalledOnce();
  expect(await thisMacNotes(dir.path).read()).toBeNull();
});

it("#9097: a separate engine without room for its update says how much it needs", async () => {
  const s = stand();
  s.addEngine();
  await s.mac.open();
  const room = { needed: 9, free: 4 };
  s.engineUpdate.update.mockImplementation(() =>
    s.engineAt({ phase: "failed", reason: "failed", detail: "no-room", missing: 5, room }),
  );
  s.mac.update("0.2.258|0.2.258");
  await vi.waitFor(() =>
    expect(s.mac.get().last).toMatchObject({ at: "engine", reason: "no-room", missing: 5, room }),
  );
  expect(s.download).not.toHaveBeenCalled();
});

it("#9097: a separate engine that is on its new version lets the app follow", async () => {
  const s = stand();
  s.addEngine();
  await s.mac.open();
  s.mac.update("0.2.258|0.2.258");
  await vi.waitFor(() => expect(s.engineUpdate.update).toHaveBeenCalled());
  s.engineAt({ phase: "updated", from: "0.2.256", to: "0.2.258" }, "0.2.258");
  await s.at("restarting");
  expect(s.engineUpdate.update).toHaveBeenCalledOnce();
  expect(s.download).toHaveBeenCalledOnce();
});

it("#9097: a separate engine whose update is later than the app's doesn't come along", async () => {
  const s = stand();
  s.addEngine("0.2.260");
  await s.mac.open();
  expect(s.mac.get().ready).toMatchObject({ id, engine: null });
});

it("#9097: a failed download says why and keeps the offer, and the next press looks again", async () => {
  const s = stand();
  await s.mac.open();
  s.download.mockImplementationOnce(async () => {
    s.set({
      kind: "failed",
      stage: "download",
      reason: "unreachable",
      retry: "check",
      lastOffer: { version: "0.2.258", releaseDate: "2026-12-31T00:00:00Z" },
    });
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.mac.update(id);
  await s.at("idle");
  expect(s.mac.get()).toMatchObject({
    ready: { id },
    last: { kind: "failed", at: "download", reason: "unreachable", again: true },
  });
  expect(s.askRestart).not.toHaveBeenCalled();
  s.mac.update(id);
  expect(s.mac.get().last).toBeNull();
  await s.at("restarting");
  expect(s.check).toHaveBeenCalledOnce();
});

it("#9097: without room for the update it says so and restarts nothing, and the next press looks again", async () => {
  const s = stand();
  await s.mac.open();
  s.askRestart.mockImplementationOnce(async () => {
    const needsRoom = { needed: 9, free: 4 };
    s.set(VERIFIED, { install: { kind: "restart-available", offerId: "a", needsRoom } });
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.mac.update(id);
  await vi.waitFor(() =>
    expect(s.mac.get()).toMatchObject({
      ready: { id, downloaded: true },
      step: { kind: "idle" },
      last: {
        ...{ kind: "failed", at: "restart", reason: "no-room", again: true },
        room: { needed: 9, free: 4 },
      },
    }),
  );
  expect(s.askRestart).toHaveBeenCalledOnce();
  s.mac.update(id);
  await s.at("restarting");
  expect(s.download).toHaveBeenCalledOnce();
});

it("#9443: a disk too full to write on says so, and the next press goes on with the same file", async () => {
  const s = stand();
  await s.mac.open();
  s.askRestart.mockImplementationOnce(async () => {
    const needsRoom = { needed: 0, free: 0, full: true as const };
    s.set(VERIFIED, { install: { kind: "restart-available", offerId: "a", needsRoom } });
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.mac.update(id);
  await vi.waitFor(() =>
    expect(s.mac.get()).toMatchObject({
      ready: { id, downloaded: true },
      last: { kind: "failed", at: "restart", reason: "disk-full", again: true },
    }),
  );
  s.mac.update(id);
  await s.at("restarting");
  expect(s.download).toHaveBeenCalledOnce();
});

it("#9097: the new version counts as done only once its engine has answered", async () => {
  const s = stand({ running: "0.2.258" });
  s.connected(false);
  s.attempt({
    ...{ kind: "target-running", target: "0.2.258", from: "0.2.257" },
    ...{ track: "stable", running: "0.2.258" },
  });
  await s.mac.open();
  expect(s.mac.get()).toMatchObject({ step: { kind: "confirming" }, last: null });
  s.connected(true);
  expect(s.mac.get()).toMatchObject({
    step: { kind: "idle" },
    last: { kind: "done", from: "0.2.257", version: "0.2.258", engineLeft: false },
  });
  s.mac.seen();
  expect(s.mac.get().last).toBeNull();
});

it("#9097: a new app whose engine stays silent says so, and is done when it answers after all", async () => {
  const s = stand({ running: "0.2.258" });
  s.connected(false);
  s.attempt({
    ...{ kind: "target-running", target: "0.2.258", from: "0.2.257" },
    ...{ track: "stable", running: "0.2.258" },
  });
  await s.mac.open();
  await vi.waitFor(() =>
    expect(s.mac.get().last).toMatchObject({ at: "after-restart", reason: "no-answer" }),
  );
  s.connected(true);
  expect(s.mac.get().last).toMatchObject({ kind: "done" });
});

it("#9097: a restart that came back with the old app says so", async () => {
  const s = stand();
  s.attempt({
    ...{ kind: "old-version-running", target: "0.2.258", from: "0.2.257" },
    ...{ track: "stable", running: "0.2.257" },
  });
  await s.mac.open();
  expect(s.mac.get().last).toMatchObject({ at: "restart", reason: "old-version", again: true });
});

/** A start of the old version after the restart handed over at `time`. `quit: null`: no record of it. */
async function missed(
  time: string,
  dir?: ReturnType<typeof tempDir>,
  {
    target = "0.2.258",
    quit = "finished",
  }: { target?: string; quit?: "finished" | "not-finished" | "not-read" | null } = {},
) {
  const s = stand(dir && { dir });
  s.attempt({
    ...{ kind: "old-version-running", target, from: "0.2.257", running: "0.2.257" },
    ...{ track: "stable", time, ...(quit && { quit }) },
  });
  await s.mac.open();
  return s;
}

it("#9097: the second restart in a row without the version leads to the download page", async () => {
  const first = await missed("one");
  expect(first.mac.get().last).toMatchObject({ reason: "old-version", again: true });
  expect(first.mac.get().last).not.toHaveProperty("byHand");
  // Opened again with no restart in between: still the first.
  const reopened = await missed("one", first.dir);
  expect(reopened.mac.get().last).toMatchObject({ again: true });
  const second = await missed("two", first.dir);
  const byHand = { at: "restart", reason: "old-version", again: false, byHand: true };
  expect(second.mac.get().last).toMatchObject(byHand);
  // Looking at it, or finding the same version again, doesn't lead back into the restart.
  second.mac.seen();
  second.set(OFFERED);
  expect(second.mac.get().last).toMatchObject(byHand);
  expect((await missed("two", first.dir)).mac.get().last).toMatchObject(byHand);
  second.mac.openDownloadPage();
  expect(second.open.mock.calls).toEqual([[DOWNLOAD_PAGE]]);
  expect(DOWNLOAD_PAGE).toBe("https://clawtrate.dev/download/");
});

it("#9097: only a restart that happened counts towards the download page", async () => {
  const first = await missed("one");
  // Nothing was handed over, or the app was stopped before it had quit.
  for (const [time, quit] of [
    ["two", null],
    ["three", "not-finished"],
    ["four", "not-read"],
  ] as const) {
    const s = await missed(time, first.dir, { quit });
    expect(s.mac.get().last).toMatchObject({ reason: "old-version", again: true });
  }
  const s = stand({ dir: first.dir });
  await s.mac.open();
  s.download.mockImplementation(async () => {
    s.set({ kind: "failed", stage: "download", reason: "unreachable" });
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.mac.update(id);
  await vi.waitFor(() => expect(s.mac.get().last).toMatchObject({ at: "download", again: true }));
  expect(await s.notes.misses()).toMatchObject({ count: 1, time: "one" });
});

it("#9097: a newer version, or one that is in, starts again from no restarts", async () => {
  const { dir } = await missed("one");
  const second = await missed("two", dir);
  second.set({ ...OFFERED, version: "0.2.259" } as DesktopUpdateState);
  expect(second.mac.get()).toMatchObject({ ready: { version: "0.2.259" }, last: null });
  expect(await second.notes.misses()).toBeNull();
  const newer = await missed("three", dir, { target: "0.2.259" });
  expect(newer.mac.get().last).toMatchObject({ version: "0.2.259", again: true });
  const inPlace = stand({ dir, running: "0.2.259" });
  await inPlace.mac.open();
  expect(await inPlace.notes.misses()).toBeNull();
});

it("#9097: the app killed halfway says so at its next start, and a person's own quit leaves nothing", async () => {
  const s = stand();
  await s.mac.open();
  s.download.mockImplementation(() => new Promise(() => {}));
  s.mac.update(id);
  await vi.waitFor(() => expect(s.download).toHaveBeenCalled());
  // Killed: nothing of it ran to its end.
  const next = stand({ dir: s.dir });
  await next.mac.open();
  expect(next.mac.get()).toMatchObject({
    ready: { id },
    last: { kind: "failed", at: "download", version: "0.2.258", reason: "interrupted" },
  });
  next.bot("running");
  next.mac.update(id);
  await next.at("waiting");
  next.mac.close();
  const quiet = stand({ dir: s.dir });
  await quiet.mac.open();
  expect(quiet.mac.get()).toMatchObject({ step: { kind: "idle" }, last: null });
});

it.each(["preparing", "handing-off"] as const)(
  "#9443: the person's own quit during the restart (%s) leaves nothing to report and no restart counted",
  async (kind) => {
    const first = await missed("one");
    const s = stand({ dir: first.dir });
    await s.mac.open();
    const asked = Promise.withResolvers<void>();
    s.askRestart.mockImplementationOnce(() => {
      s.set({ kind, version: "0.2.258", offerId: "a" });
      asked.resolve();
      return new Promise(() => {});
    });
    s.mac.update(id);
    await asked.promise;
    expect(s.mac.get().step.kind).toBe("restarting");
    expect(await s.notes.read()).toMatchObject({ at: "restart" });
    s.mac.close();
    const next = stand({ dir: first.dir });
    await next.mac.open();
    expect(next.mac.get()).toMatchObject({ ready: { id }, step: { kind: "idle" }, last: null });
    expect(await next.notes.misses()).toMatchObject({ count: 1, time: "one" });
  },
);

it("#9443: a quit once macOS has the update keeps the note for the next start", async () => {
  const s = stand();
  await s.mac.open();
  s.mac.update(id);
  await s.at("restarting");
  await s.over();
  s.mac.close();
  expect(await s.notes.read()).toMatchObject({ at: "restart" });
});

it("#9097: an update of the engine alone ends with the version that engine says", async () => {
  const s = stand();
  s.set({ kind: "nothing-newer" });
  s.addEngine("0.2.257");
  await s.mac.open();
  expect(s.mac.get().ready).toMatchObject({ id: "|0.2.257", app: null, engine: "0.2.257" });
  s.mac.update("|0.2.257");
  await vi.waitFor(() => expect(s.engineUpdate.update).toHaveBeenCalled());
  s.engineAt({ phase: "updated", from: "0.2.256", to: "0.2.257" }, "0.2.257");
  await s.at("idle");
  expect(s.mac.get()).toMatchObject({
    ready: null,
    last: { kind: "done", from: "0.2.256", version: "0.2.257" },
  });
  expect(s.askRestart).not.toHaveBeenCalled();
});

it("#9097: a note that is broken or from elsewhere says nothing", async () => {
  for (const text of ["", "{", '{"from":"x"}', JSON.stringify({ from: "0.2.1", app: null })]) {
    const s = stand();
    await writeFile(join(s.dir.path, "this-mac-update.json"), text);
    await writeFile(join(s.dir.path, "this-mac-restarts.json"), text);
    await s.mac.open();
    expect(s.mac.get()).toMatchObject({ step: { kind: "idle" }, last: null });
  }
  const s = stand();
  const note: ThisMacNote = { from: "0.2.257", app: "0.2.258", engine: null, at: "restart" };
  await s.notes.write(note);
  expect(await s.notes.read()).toEqual(note);
});

it("#9097: a restart that Settings asked about at the same moment isn't called a failure", async () => {
  const s = stand();
  await s.mac.open();
  s.askRestart.mockImplementationOnce(async () => ({
    outcome: "accepted",
    snapshot: {} as DesktopUpdateSnapshot,
  }));
  s.mac.update(id);
  await s.at("restarting");
  await vi.waitFor(() => expect(s.askRestart).toHaveBeenCalledTimes(2), { timeout: 3_000 });
  expect(s.mac.get().last).toBeNull();
});

it("#9097: after Keep working in a quit's question the update waits for the bot again, and says nothing failed", async () => {
  const s = stand();
  await s.mac.open();
  s.bot("running");
  s.mac.update(id);
  await s.at("waiting");
  const given: RestartAnswer[] = [];
  s.askRestart.mockImplementationOnce(async (_id, _seen, question) => {
    given.push(await question());
    // The quit asked about since then ended the restart before it asked again.
    s.overtake(true);
    s.answers.push("cancel");
    return { outcome: "accepted", snapshot: {} as DesktopUpdateSnapshot };
  });
  s.answers.push("stop");
  s.mac.update(id, { now: true });
  await vi.waitFor(() => expect(given).toEqual(["stop"]));
  await s.at("waiting");
  // The question was told, so it asks about the same bot anew.
  expect(s.answers).toEqual([]);
  expect(s.mac.get().last).toBeNull();
  s.overtake(false);
  s.bot("idle");
  await s.at("restarting");
  await s.over();
  expect(s.askRestart).toHaveBeenCalledTimes(2);
});
