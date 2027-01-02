// This Mac's app and engine, updated with one press. It adds no second way to update: the file is the
// update service's, the restart is its guarded one with the same question, and a separate engine's
// update is the one its own computer's page starts. What is here is their order, the wait for bots,
// and a note on the disk of how far it was, so that the next start can say how it ended.
import {
  downloadBlocked,
  endsWithEngine,
  type ClawtrateState,
  type DesktopUpdateReply,
  type DesktopUpdateSnapshot,
  type EngineUpdateState,
  type ThisMacLast,
  type ThisMacReady,
  type ThisMacStep,
  type ThisMacUpdate,
  type ThisMacUpdateReply,
  type UpdateComputer,
  type UpdateTrack,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import type { RestartAnswer, RestartQuestion } from "./service.ts";
import type { ThisMacMisses, ThisMacNote, ThisMacNotes } from "./this-mac-note.ts";
import { isNewer, parseVersion } from "./version.ts";

/** How long the new app's engine, or a separate one after its update, may take to answer. */
export const ANSWER_MS = 60_000;
/** The same page for every version. Nothing a feed says ever reaches the browser. */
export const DOWNLOAD_PAGE = "https://clawtrate.dev/download/";
/** From this many restarts in a row without the version, another one is no way on. */
const MISSES = 2;
/** A wait also ends by what tells nobody, such as a call or a message on its way. */
const LOOK_MS = 1_000;

type Client = Pick<EngineClient, "state"> & {
  engineUpdate: Pick<EngineClient["engineUpdate"], "update" | "dismiss">;
};
type Failed = Extract<ThisMacLast, { kind: "failed" }>;

export interface ThisMacOptions {
  updates: {
    get(): DesktopUpdateSnapshot;
    check(track: UpdateTrack, revision: number): Promise<DesktopUpdateReply>;
    download(offerId: string): Promise<DesktopUpdateReply>;
    askRestart(id: string, seen: number, question: RestartQuestion): Promise<DesktopUpdateReply>;
    readonly quitsForUpdate: boolean;
  };
  /** The list's rows: a separate engine on this Mac is one of them. */
  rows(): UpdateComputer[];
  clients(): ReadonlyMap<string, Client>;
  /** The app's own engine; null where it has none. */
  own(): ClawtrateState | null;
  /** Whether a restart would cut something off that no bot does: a message on its way, a call. */
  busy(): boolean;
  /**
   * The restart's question, for what comes after this press. `asking` runs before it shows, and not
   * where there is nothing to ask.
   */
  question(): (asking: () => void) => RestartAnswer | Promise<RestartAnswer>;
  /** A quit was asked about since that question, or still is. The question then answers Cancel. */
  overtaken?(): boolean;
  notes: ThisMacNotes;
  /** Opens a page in the browser. */
  open(url: string): void;
  changed(now: ThisMacUpdate): void;
  answerMs?: number;
}

interface Run {
  app: string | null;
  engine: { home: string; id: string; from: string; version: string } | null;
  now: boolean;
  question: ReturnType<ThisMacOptions["question"]>;
  at: "engine" | "file" | "waiting" | "asking" | "restart";
  waitsFor: "bots" | "other";
  stopped: boolean;
  engineUpdated: string | null;
  engineLeft: boolean;
}

const IDLE: ThisMacStep = { kind: "idle" };
/** How often a check or a download may be turned down before the press says so. */
const TRIES = 5;
const idOf = (app: string | null, engine: string | null) => `${app ?? ""}|${engine ?? ""}`;
const newer = (version: string | null, than: string | null) => {
  const [a, b] = [parseVersion(version), parseVersion(than)];
  return a !== null && b !== null && isNewer(a, b);
};

export function thisMacUpdate(options: ThisMacOptions) {
  const { updates, notes } = options;
  const { runningVersion } = updates.get();
  let revision = 0;
  let run: Run | null = null;
  let last: ThisMacLast | null = null;
  /** A start after an update, until the engine it waits for says its version. */
  let confirming: { note: ThisMacNote; late: boolean } | null = null;
  let misses: ThisMacMisses | null = null;
  let closed = false;
  let published = "";
  /** The newest version seen for the app, kept while a check looks again or failed. */
  let app: { version: string; track: UpdateTrack | null } | null = null;
  /** The same for a separate engine: a try at its update clears what its own check found. */
  let engine: { home: string; id: string; from: string; version: string } | null = null;
  /** How often an engine refused a version, in this start. */
  const refusals = new Map<string, number>();
  let wake = Promise.withResolvers<void>();

  /** The next change, or `LOOK_MS`. */
  const next = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, LOOK_MS)));
    await Promise.race([wake.promise, late]);
    clearTimeout(timer);
  };

  const engineRow = () =>
    options.rows().find((row) => row.kind === "engine" && row.thisMac) ?? null;

  function appVersion({ state, selectedTrack }: DesktopUpdateSnapshot): string | null {
    const found =
      "version" in state
        ? state.version
        : state.kind === "failed" && state.lastOffer
          ? state.lastOffer.version
          : null;
    if (found !== null) app = { version: found, track: selectedTrack };
    else if ((state.kind !== "checking" && state.kind !== "failed") || app?.track !== selectedTrack)
      app = null;
    return app?.version ?? null;
  }

  function engineOffer(row: UpdateComputer | null, appTo: string | null) {
    if (!row?.homeId || !row.engineId) return (engine = null);
    const { homeId: home, engineId: id, running: from, offered, reason } = row;
    if (from !== null && reason === null && offered !== null)
      engine = { home, id, from, version: offered };
    else if (
      engine &&
      (engine.home !== home ||
        engine.id !== id ||
        reason === "current" ||
        reason === "next-start" ||
        (from !== null && from !== engine.from))
    )
      engine = null;
    // An app older than its engine would be the result. That engine's own page still has it.
    const held = reason !== null && from === null;
    return engine && !held && !newer(engine.version, appTo ?? runningVersion) ? engine : null;
  }

  function readyNow(snapshot: DesktopUpdateSnapshot, row: UpdateComputer | null) {
    const version = appVersion(snapshot);
    const its = engineOffer(row, version);
    if (version === null && !its) return null;
    const { state, install } = snapshot;
    const refused =
      version !== null &&
      install.kind === "unavailable-in-this-build" &&
      (downloadBlocked(install) ||
        (state.kind === "verified" && install.reason !== "artifact-changed"));
    const ready: ThisMacReady = {
      id: idOf(version, its?.version ?? null),
      version: version ?? its!.version,
      app: version,
      engine: its?.version ?? null,
      downloaded: state.kind === "verified" && install.kind === "restart-available",
      blocked: refused ? install.reason : null,
    };
    return { ready, engine: its };
  }

  /** What is under way stays what was pressed, whatever a later check finds. */
  const pressed = (of: Run): ThisMacReady => ({
    id: idOf(of.app, of.engine?.version ?? null),
    version: of.app ?? of.engine!.version,
    app: of.app,
    engine: of.engine?.version ?? null,
    downloaded: of.at === "waiting" || of.at === "asking" || of.at === "restart",
    blocked: null,
  });

  function working(its: { home: string } | null): ThisMacUpdate["working"] {
    const of = (state: Pick<ClawtrateState, "bots" | "tasksByBot">, all: boolean) =>
      state.bots.flatMap((bot) =>
        (state.tasksByBot[bot.id] ?? [])
          .filter(
            (task) =>
              endsWithEngine(task) ||
              (all && !task.teamHeld && (task.status === "waiting" || task.status === "queued")),
          )
          .map(({ title, status }) => ({ bot: bot.name, title, asks: status === "waiting" })),
      );
    const own = options.own();
    const other = its && options.clients().get(its.home)?.state;
    return [...(own ? of(own, false) : []), ...(other ? of(other, true) : [])];
  }

  /** What the restart waits for now, unless the person said not to. */
  function hold(): "bots" | "other" | null {
    const own = options.own();
    if (own && Object.values(own.tasksByBot).flat().some(endsWithEngine)) return "bots";
    return options.busy() ? "other" : null;
  }

  const engineState = (home: string): EngineUpdateState | undefined =>
    options.clients().get(home)?.state.engineUpdate;

  function step({ state }: DesktopUpdateSnapshot): ThisMacStep {
    if (confirming && !confirming.late)
      return { kind: "confirming", version: confirming.note.app ?? confirming.note.engine! };
    switch (state.kind) {
      case "handed-to-system":
        return updates.quitsForUpdate
          ? { kind: "restarting", version: state.version }
          : { kind: "next-quit", version: state.version };
      case "preparing":
      case "handing-off":
        // Its question may show again before the app quits.
        if (run?.at === "asking") break;
        return { kind: "restarting", version: state.version };
      case "downloading":
        if (run && run.at !== "file") break;
        return {
          kind: "downloading",
          version: state.version,
          received: state.received,
          expected: state.expected,
        };
    }
    switch (run?.at) {
      case undefined:
        return IDLE;
      case "waiting":
        return { kind: "waiting", for: run!.waitsFor };
      case "asking":
        return { kind: "asking" };
      case "restart":
        return { kind: "restarting", version: run!.app! };
      case "file":
        return { kind: "checking" };
      case "engine": {
        const now = engineState(run!.engine!.home);
        if (now?.phase === "waiting") return { kind: "waiting", for: "engine-bots" };
        if (now?.phase === "updating" && now.waitsForBots)
          return { kind: "waiting", for: "engine-bots", out: true };
        return {
          kind: "engine",
          version: run!.engine!.version,
          restarting: now?.phase === "restarting",
          long: now?.phase === "restarting" && now.long === true,
        };
      }
    }
  }

  function look() {
    const snapshot = updates.get();
    const row = engineRow();
    const at = readyNow(snapshot, row);
    const shown: Omit<ThisMacUpdate, "revision"> = {
      running: { app: snapshot.runningVersion, engine: row?.running ?? null },
      ready: run ? pressed(run) : (at?.ready ?? null),
      working: working(run ? run.engine : (at?.engine ?? null)),
      step: step(snapshot),
      last,
    };
    return { shown, engine: at?.engine ?? null };
  }
  const view = (): ThisMacUpdate => ({ revision, ...look().shown });

  function publish() {
    if (closed) return;
    const { shown } = look();
    const text = JSON.stringify(shown);
    if (text === published) return;
    published = text;
    revision += 1;
    options.changed({ revision, ...shown });
  }

  /** A newer version than the one that didn't go in starts from nothing. */
  function forget() {
    if (!misses || !newer(appVersion(updates.get()), misses.version)) return;
    misses = null;
    if (last?.kind === "failed" && last.byHand) last = null;
    void notes.keepMisses(null);
  }

  const reply = (outcome: ThisMacUpdateReply["outcome"]): ThisMacUpdateReply => ({
    outcome,
    now: view(),
  });

  /** One of the things it follows changed. */
  function changed() {
    if (closed) return;
    confirm();
    forget();
    const woken = wake;
    wake = Promise.withResolvers();
    woken.resolve();
    publish();
  }

  const fail = (at: Failed["at"], version: string, reason: string, more: Partial<Failed> = {}) => {
    last = {
      ...{ kind: "failed" as const, at, version, reason },
      ...{ engineUpdated: run?.engineUpdated ?? null, again: true },
      ...more,
    };
    return false as const;
  };

  const note = (of: Run, at: ThisMacNote["at"]) =>
    notes.write({
      from: runningVersion ?? "",
      app: of.app,
      engine: of.engine?.version ?? null,
      at,
      ...(of.engineUpdated !== null && { engineUpdated: true as const }),
      ...(of.engineLeft && { engineLeft: true as const }),
    });

  /** The separate engine, by its own update. False ends the run. */
  async function updateEngine(of: Run): Promise<boolean> {
    const { home, id, version } = of.engine!;
    of.at = "engine";
    await note(of, "engine");
    // "Not now" can come while it is written: Settings' own wait for the bots offers it already.
    if (of.stopped || closed) return false;
    const refuse = (reason: string, more: Partial<Failed> = {}) => {
      const count = (refusals.get(version) ?? 0) + 1;
      refusals.set(version, count);
      // It must not keep the app on an old version for good.
      if (count < 2 || of.app === null) return fail("engine", version, reason, more);
      of.engineLeft = true;
      return true;
    };
    const client = options.clients().get(home);
    if (client?.state.connection.gatewayId !== id) return refuse("not-connected");
    client.engineUpdate.update(of.now);
    for (;;) {
      if (of.stopped || closed) return false;
      publish();
      const now = engineState(home);
      switch (now?.phase) {
        case "checking":
        case "waiting":
        case "updating":
        case "restarting":
          await next();
          continue;
        case "updated":
          if (now.atNextStart) return refuse("next-start");
          of.engineUpdated = now.to;
          return true;
        case "rolled-back":
          return refuse("rolled-back");
        case "failed":
          return refuse(now.detail ?? (now.cutOff ? "unexpected" : now.reason), {
            ...(now.room && { room: now.room }),
            ...(now.missing !== undefined && { missing: now.missing }),
          });
        default: {
          // Nothing newer, or another device's update put it there first.
          const runs = options.clients().get(home)?.state.connection.serverVersion ?? null;
          if (runs === null || newer(version, runs)) return refuse("unexpected");
          of.engineUpdated = runs;
          return true;
        }
      }
    }
  }

  /** The app's file, here and checked; null ends the run. */
  async function fileOf(of: Run): Promise<string | null> {
    of.at = "file";
    await note(of, "file");
    let checked = false;
    let asked = false;
    let refused = 0;
    for (;;) {
      if (closed) return null;
      if (refused > TRIES) {
        fail("download", of.app!, "failed");
        return null;
      }
      publish();
      const snapshot = updates.get();
      const { state, install, selectedTrack } = snapshot;
      switch (state.kind) {
        case "checking":
        case "downloading":
          await next();
          continue;
        case "offered": {
          if (install.kind === "unavailable-in-this-build" && downloadBlocked(install)) {
            fail("download", state.version, install.reason, { again: false });
            return null;
          }
          of.app = state.version;
          const { outcome } = await updates.download(state.offerId);
          if (outcome === "accepted") asked = true;
          else {
            if (outcome !== "busy") refused += 1;
            await next();
          }
          continue;
        }
        case "verified":
          of.app = state.version;
          if (install.kind === "restart-available") return state.offerId;
          fail("download", state.version, install.reason, { again: false });
          return null;
        case "failed":
        case "handoff-failed":
          if (checked || asked) {
            const at =
              state.kind === "handoff-failed"
                ? "restart"
                : state.stage === "preferences"
                  ? "check"
                  : state.stage;
            fail(at, of.app!, state.reason);
            return null;
          }
          break;
        case "nothing-newer":
        case "not-checked":
          if (!checked) break;
          fail("check", of.app!, "failed");
          return null;
        default:
          // Settings or the menu restarts it at this moment.
          return null;
      }
      if (!selectedTrack) {
        fail("check", of.app!, "not-configured", { again: false });
        return null;
      }
      const { outcome } = await updates.check(selectedTrack, snapshot.revision);
      if (outcome === "accepted") checked = true;
      else {
        if (outcome !== "busy") refused += 1;
        await next();
      }
    }
  }

  async function restart(of: Run): Promise<void> {
    let offerId = await fileOf(of);
    let unasked = 0;
    while (offerId !== null && !closed && !of.stopped) {
      const held = of.now ? null : hold();
      if (held) {
        if (of.at !== "waiting") await note(of, "waiting");
        of.at = "waiting";
        of.waitsFor = held;
        publish();
        await next();
        continue;
      }
      const { state, revision: seen } = updates.get();
      if (state.kind !== "verified" || state.offerId !== offerId) {
        offerId = await fileOf(of);
        continue;
      }
      of.at = "restart";
      await note(of, "restart");
      if (closed) return;
      publish();
      let stays = false;
      let asked = false;
      let waits = false;
      const answered = (answer: RestartAnswer) => {
        of.at = "restart";
        stays = answer === "cancel";
        publish();
        return answer;
      };
      const { outcome } = await updates.askRestart(offerId, seen, () => {
        // By its first question the engine starts no run and has said which ones go on: the list can
        // be late with one that just began. It is waited for, as said, not asked about.
        waits = !asked && !of.now && hold() !== null;
        asked = true;
        if (waits) return "cancel";
        const answer = of.question(() => {
          of.at = "asking";
          publish();
        });
        return answer instanceof Promise ? answer.then(answered) : answered(answer);
      });
      const { state: after, install } = updates.get();
      if (after.kind === "failed") return void fail("download", of.app!, after.reason);
      if (after.kind === "handoff-failed") return void fail("restart", of.app!, after.reason);
      if (after.kind === "handoff-unconfirmed")
        return void fail("restart", of.app!, "unconfirmed", { again: false });
      // With macOS now: the app is about to quit, or the update goes in when it does.
      if (after.kind !== "verified") return;
      if (outcome !== "accepted") {
        await next();
        continue;
      }
      if (waits) continue;
      // The file stays, and the next press looks for room again.
      if (install.kind === "restart-available" && install.needsRoom)
        return void fail("restart", of.app!, install.needsRoom.full ? "disk-full" : "no-room", {
          room: install.needsRoom,
        });
      // Settings or the menu asked at the same moment and this was their answer, or the bots'
      // engine didn't say in time that it starts nothing new.
      if (!asked && unasked++ < TRIES) {
        await next();
        continue;
      }
      if (!stays && options.overtaken?.()) stays = (await of.question(() => {})) === "cancel";
      if (!stays) return void fail("restart", of.app!, "failed");
      if (hold() === null) return;
      of.now = false;
    }
  }

  async function go(of: Run) {
    try {
      if (of.engine && !(await updateEngine(of))) return;
      if (of.app !== null) return await restart(of);
      last = { kind: "done", from: of.engine!.from, version: of.engineUpdated!, engineLeft: false };
    } catch {
      fail("restart", of.app ?? of.engine!.version, "failed");
    } finally {
      // After a hand-over the next start reads what became of the engine.
      const handed = ["handed-to-system", "handoff-unconfirmed"].includes(updates.get().state.kind);
      if (!closed && !handed && (run === of || run === null)) await notes.clear();
      if (run === of) run = null;
      publish();
    }
  }

  /** After a start: the note and the service's record of the restart against what runs now. */
  function begin(saved: ThisMacNote | null, before: ThisMacMisses | null) {
    const { lastAttempt } = updates.get();
    misses = before;
    if (misses && (misses.version === runningVersion || newer(runningVersion, misses.version)))
      misses = null;
    if (lastAttempt && !lastAttempt.triedAgain) {
      const { kind, target, from } = lastAttempt;
      const same = saved?.app === target ? saved : null;
      if (kind === "target-running")
        confirming = {
          note: { engine: null, ...same, from, app: target, at: "restart" },
          late: false,
        };
      else if (kind === "old-version-running") {
        const { quit, time } = lastAttempt;
        // Only an app that quit for it restarted. The same restart is found at every later start.
        if (quit === "finished" && time && time !== misses?.time) {
          misses = { version: target, count: 1, time };
          if (before?.version === target) misses.count += before.count;
        }
        interrupted(same, target, "restart", "old-version");
        if (misses?.version === target && misses.count >= MISSES)
          last = { ...(last as Failed), again: false, byHand: true };
      }
    } else if (saved) {
      const { app: to, engine: its, at } = saved;
      if (to !== null && to === runningVersion) confirming = { note: saved, late: false };
      else if (at === "engine" && its !== null) confirming = { note: saved, late: false };
      else if (to !== null)
        interrupted(saved, to, at === "file" ? "download" : "restart", "interrupted");
    }
    if (!confirming) return void notes.clear();
    setTimeout(() => {
      if (!confirming || closed) return;
      const { note: of } = confirming;
      confirming.late = true;
      if (of.app !== null && of.app === runningVersion)
        fail("after-restart", of.app, "no-answer", { again: false });
      else fail("engine", of.engine!, "interrupted");
      publish();
    }, options.answerMs ?? ANSWER_MS).unref?.();
    confirm();
  }

  const interrupted = (of: ThisMacNote | null, version: string, at: Failed["at"], reason: string) =>
    fail(at, version, reason, { engineUpdated: of?.engineUpdated ? of.engine : null });

  /** Ends the wait of a start after an update, once the engine in question says its version. */
  function confirm() {
    if (!confirming) return;
    const { note: of } = confirming;
    const settled = () => {
      confirming = null;
      void notes.clear();
    };
    if (of.app !== null && of.app === runningVersion) {
      const own = options.own();
      if (own && own.connection.status !== "connected") return;
      settled();
      last = {
        ...{ kind: "done", from: of.from, version: of.app },
        engineLeft: of.engineLeft === true,
      };
      return;
    }
    const runs = engineRow()?.running;
    if (!runs) return;
    settled();
    const has = !newer(of.engine, runs);
    if (has && of.app === null)
      last = { kind: "done", from: of.from, version: of.engine!, engineLeft: false };
    else fail("engine", of.app ?? of.engine!, "interrupted", { engineUpdated: has ? runs : null });
  }

  return {
    get: view,
    changed,
    /** What the last start left is read once, before the page can press. */
    async open() {
      const [saved, before] = [await notes.read(), await notes.misses()];
      begin(saved, before);
      // On the disk before the page can press again.
      if (misses !== before) await notes.keepMisses(misses);
      forget();
      publish();
    },
    /** While it runs, nothing else may install the update by itself. */
    busy: () => run !== null,
    update(id: unknown, how?: unknown): ThisMacUpdateReply {
      const now = (how as { now?: unknown } | undefined)?.now === true;
      if (closed || typeof id !== "string") return reply("refused");
      if (run) {
        if (now && !run.now) {
          // The first press's question stays: nothing has asked about what is unsent since then.
          run.now = true;
          if (run.at === "engine")
            options.clients().get(run.engine!.home)?.engineUpdate.update(true);
          changed();
        }
        return reply("started");
      }
      const { shown, engine: its } = look();
      const { ready, step: at } = shown;
      // macOS may still have it from before: nothing else can begin until the app quit.
      if (updates.get().state.kind === "handoff-unconfirmed") return reply("refused");
      if (!ready || ready.blocked !== null || (at.kind !== "idle" && at.kind !== "downloading"))
        return reply("refused");
      if (ready.id !== id) return reply("changed");
      last = null;
      confirming = null;
      run = {
        ...{ app: ready.app, engine: its && { ...its } },
        ...{ now, question: options.question(), at: its ? "engine" : "file", waitsFor: "bots" },
        ...{ stopped: false, engineUpdated: null, engineLeft: false },
      };
      void go(run);
      publish();
      return reply("started");
    },
    stop(): ThisMacUpdateReply {
      if (!run || (run.at !== "waiting" && run.at !== "engine")) return reply("refused");
      if (run.at === "engine") {
        // One that is out can't be called back.
        if (engineState(run.engine!.home)?.phase !== "waiting") return reply("refused");
        options.clients().get(run.engine!.home)?.engineUpdate.dismiss();
      }
      run.stopped = true;
      run = null;
      changed();
      return reply("stopped");
    },
    seen(): ThisMacUpdateReply {
      // Without it "Update available" would lead into the same restart again.
      if (last?.kind !== "failed" || !last.byHand) last = null;
      publish();
      return reply("seen");
    },
    openDownloadPage: () => options.open(DOWNLOAD_PAGE),
    /** The app ends. A quit by the person before anything was installed leaves nothing to report. */
    close() {
      if (closed) return;
      closed = true;
      const began = run?.at === "engine" && engineState(run.engine!.home)?.phase !== "waiting";
      // Until macOS has the update no restart can have failed. What takes too long is in the
      // service's own record (`quitting`).
      const before = ["verified", "preparing", "handing-off"].includes(updates.get().state.kind);
      if (run && !began && (run.at !== "restart" || (before && !updates.quitsForUpdate)))
        notes.clearNow();
      wake.resolve();
    },
  };
}

export type ThisMacUpdater = ReturnType<typeof thisMacUpdate>;
