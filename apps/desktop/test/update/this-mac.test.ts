import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  initialState,
  mapSessionRow,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
  type DesktopUpdateState,
  type ThisMacUpdate,
} from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import type { RestartAnswer, RestartQuestion } from "../../src/main/update/service.ts";
import { thisMacUpdate } from "../../src/main/update/this-mac.ts";
import { thisMacNotes, type ThisMacNote } from "../../src/main/update/this-mac-note.ts";
import { tempDir } from "./harness.ts";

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
  const notes = thisMacNotes(dir.path);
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
    own: () => own,
    busy: () => busy,
    question: () => (asking) => {
      if (answers.length === 0) return undefined;
      asking();
      shown(seen.at(-1)?.step);
      return answers.shift();
    },
    notes,
    changed: (now) => seen.push(now),
    answerMs: 30,
  });
  return {
    ...{ mac, dir, notes, seen, set, download, check, askRestart, answers, shown },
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
    at: (kind: string) => vi.waitFor(() => expect(mac.get().step.kind).toBe(kind)),
  };
}
const id = "0.2.258";

it("#9097: looking starts nothing, and two presses download and restart once", async () => {
  const s = stand();
  await s.mac.open();
  expect(s.mac.get()).toMatchObject({
    running: { app: "0.2.257" },
    ready: { id, version: "0.2.258", downloaded: false },
    step: { kind: "idle" },
    last: null,
  });
  expect(s.download).not.toHaveBeenCalled();
  expect(await readdir(s.dir.path)).toEqual([]);

  expect(s.mac.update(id).outcome).toBe("started");
  expect(s.mac.update(id).outcome).toBe("started");
  await s.at("restarting");
  expect(s.mac.update(id).outcome).not.toBe("changed");
  expect(s.download).toHaveBeenCalledOnce();
  expect(s.askRestart).toHaveBeenCalledOnce();
  expect(s.seen.map(({ revision }) => revision)).toEqual(s.seen.map((_, at) => at + 1));
});

it("#9097: a press on a version that is no longer the one ready starts nothing", async () => {
  const s = stand();
  await s.mac.open();
  expect(s.mac.update("0.2.250").outcome).toBe("changed");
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
  expect(s.askRestart).toHaveBeenCalledOnce();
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
    last: { kind: "done", from: "0.2.257", version: "0.2.258" },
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

it("#9097: a note that is broken or from elsewhere says nothing", async () => {
  for (const text of ["", "{", '{"from":"x"}', JSON.stringify({ from: "0.2.1", app: null })]) {
    const s = stand();
    await writeFile(join(s.dir.path, "this-mac-update.json"), text);
    await s.mac.open();
    expect(s.mac.get()).toMatchObject({ step: { kind: "idle" }, last: null });
  }
  const s = stand();
  const note: ThisMacNote = { from: "0.2.257", app: "0.2.258", at: "restart" };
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
