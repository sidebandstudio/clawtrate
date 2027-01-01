// This Mac's app, updated with one press from the chat. It adds no second way to update: the file is
// the update service's, and the restart is its guarded one with the same question. What is here is
// the wait for bots, and a note on the disk of how far it was, so that the next start can say how it
// ended.
import {
  downloadBlocked,
  endsWithEngine,
  type ClawtrateState,
  type DesktopUpdateReply,
  type DesktopUpdateSnapshot,
  type ThisMacLast,
  type ThisMacReady,
  type ThisMacStep,
  type ThisMacUpdate,
  type ThisMacUpdateReply,
  type UpdateTrack,
} from "@clawtrate/core";
import type { RestartAnswer, RestartQuestion } from "./service.ts";
import type { ThisMacNote, ThisMacNotes } from "./this-mac-note.ts";

/** How long the new app's engine may take to answer. */
export const ANSWER_MS = 60_000;
/** A wait also ends by what tells nobody, such as a call or a message on its way. */
const LOOK_MS = 1_000;

type Failed = Extract<ThisMacLast, { kind: "failed" }>;

export interface ThisMacOptions {
  updates: {
    get(): DesktopUpdateSnapshot;
    check(track: UpdateTrack, revision: number): Promise<DesktopUpdateReply>;
    download(offerId: string): Promise<DesktopUpdateReply>;
    askRestart(id: string, seen: number, question: RestartQuestion): Promise<DesktopUpdateReply>;
    readonly quitsForUpdate: boolean;
  };
  /** The app's own engine; null where it has none. */
  own(): ClawtrateState | null;
  /** Whether a restart would cut something off that no bot does: a message on its way, a call. */
  busy(): boolean;
  /**
   * The restart's question, for what comes after this press. `asking` runs before it shows, and not
   * where there is nothing to ask.
   */
  question(): (asking: () => void) => RestartAnswer | Promise<RestartAnswer>;
  notes: ThisMacNotes;
  changed(now: ThisMacUpdate): void;
  answerMs?: number;
}

interface Run {
  app: string;
  now: boolean;
  question: ReturnType<ThisMacOptions["question"]>;
  at: "file" | "waiting" | "asking" | "restart";
  waitsFor: "bots" | "other";
  stopped: boolean;
}

const IDLE: ThisMacStep = { kind: "idle" };
/** How often a check or a download may be turned down before the press says so. */
const TRIES = 5;

export function thisMacUpdate(options: ThisMacOptions) {
  const { updates, notes } = options;
  const { runningVersion } = updates.get();
  let revision = 0;
  let run: Run | null = null;
  let last: ThisMacLast | null = null;
  /** A start after an update, until the app's engine answers. */
  let confirming: { note: ThisMacNote; late: boolean } | null = null;
  let closed = false;
  let published = "";
  /** The newest version seen for the app, kept while a check looks again or failed. */
  let app: { version: string; track: UpdateTrack | null } | null = null;
  let wake = Promise.withResolvers<void>();

  /** The next change, or `LOOK_MS`. */
  const next = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, LOOK_MS)));
    await Promise.race([wake.promise, late]);
    clearTimeout(timer);
  };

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

  function readyNow(snapshot: DesktopUpdateSnapshot): ThisMacReady | null {
    const version = appVersion(snapshot);
    if (version === null) return null;
    const { state, install } = snapshot;
    const refused =
      install.kind === "unavailable-in-this-build" &&
      (downloadBlocked(install) ||
        (state.kind === "verified" && install.reason !== "artifact-changed"));
    return {
      ...{ id: version, version },
      downloaded: state.kind === "verified" && install.kind === "restart-available",
      blocked: refused ? install.reason : null,
    };
  }

  /** What is under way stays what was pressed, whatever a later check finds. */
  const pressed = (of: Run): ThisMacReady => ({
    ...{ id: of.app, version: of.app, downloaded: of.at !== "file", blocked: null },
  });

  function working(): ThisMacUpdate["working"] {
    const own = options.own();
    if (!own) return [];
    return own.bots.flatMap((bot) =>
      (own.tasksByBot[bot.id] ?? [])
        .filter(endsWithEngine)
        .map(({ title, status }) => ({ bot: bot.name, title, asks: status === "waiting" })),
    );
  }

  /** What the restart waits for now, unless the person said not to. */
  function hold(): "bots" | "other" | null {
    const own = options.own();
    if (own && Object.values(own.tasksByBot).flat().some(endsWithEngine)) return "bots";
    return options.busy() ? "other" : null;
  }

  function step({ state }: DesktopUpdateSnapshot): ThisMacStep {
    if (confirming && !confirming.late) return { kind: "confirming", version: confirming.note.app };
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
        return { kind: "restarting", version: run!.app };
      case "file":
        return { kind: "checking" };
    }
  }

  function look(): Omit<ThisMacUpdate, "revision"> {
    const snapshot = updates.get();
    return {
      running: { app: snapshot.runningVersion },
      ready: run ? pressed(run) : readyNow(snapshot),
      working: working(),
      step: step(snapshot),
      last,
    };
  }
  const view = (): ThisMacUpdate => ({ revision, ...look() });

  function publish() {
    if (closed) return;
    const shown = look();
    const text = JSON.stringify(shown);
    if (text === published) return;
    published = text;
    revision += 1;
    options.changed({ revision, ...shown });
  }

  const reply = (outcome: ThisMacUpdateReply["outcome"]): ThisMacUpdateReply => ({
    outcome,
    now: view(),
  });

  /** One of the things it follows changed. */
  function changed() {
    if (closed) return;
    confirm();
    const woken = wake;
    wake = Promise.withResolvers();
    woken.resolve();
    publish();
  }

  const fail = (at: Failed["at"], version: string, reason: string, more: Partial<Failed> = {}) => {
    last = { kind: "failed", at, version, reason, again: true, ...more };
  };

  const note = (of: Run, at: ThisMacNote["at"]) =>
    notes.write({ from: runningVersion ?? "", app: of.app, at });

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
        fail("download", of.app, "failed");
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
            fail(at, of.app, state.reason);
            return null;
          }
          break;
        case "nothing-newer":
        case "not-checked":
          if (!checked) break;
          fail("check", of.app, "failed");
          return null;
        default:
          // Settings or the menu restarts it at this moment.
          return null;
      }
      if (!selectedTrack) {
        fail("check", of.app, "not-configured", { again: false });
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
      publish();
      let stays = false;
      let asked = false;
      const answered = (answer: RestartAnswer) => {
        of.at = "restart";
        stays = answer === "cancel";
        publish();
        return answer;
      };
      const { outcome } = await updates.askRestart(offerId, seen, () => {
        asked = true;
        const answer = of.question(() => {
          of.at = "asking";
          publish();
        });
        return answer instanceof Promise ? answer.then(answered) : answered(answer);
      });
      const { state: after, install } = updates.get();
      if (after.kind === "failed") return void fail("download", of.app, after.reason);
      if (after.kind === "handoff-failed") return void fail("restart", of.app, after.reason);
      if (after.kind === "handoff-unconfirmed")
        return void fail("restart", of.app, "unconfirmed", { again: false });
      // With macOS now: the app is about to quit, or the update goes in when it does.
      if (after.kind !== "verified") return;
      if (outcome !== "accepted") {
        await next();
        continue;
      }
      // The file stays, and the next press looks for room again.
      if (install.kind === "restart-available" && install.needsRoom)
        return void fail("restart", of.app, "no-room", { room: install.needsRoom });
      // Settings or the menu asked at the same moment and this was their answer, or the bots'
      // engine didn't say in time that it starts nothing new.
      if (!asked && unasked++ < TRIES) {
        await next();
        continue;
      }
      if (!stays) return void fail("restart", of.app, "failed");
      if (hold() === null) return;
      of.now = false;
    }
  }

  async function go(of: Run) {
    try {
      await restart(of);
    } catch {
      fail("restart", of.app, "failed");
    } finally {
      // After a hand-over the service's own record says how it ended.
      if (!closed && (run === of || run === null)) await notes.clear();
      if (run === of) run = null;
      publish();
    }
  }

  /** After a start: the note and the service's record of the restart against what runs now. */
  function begin(saved: ThisMacNote | null) {
    const { lastAttempt } = updates.get();
    if (lastAttempt && !lastAttempt.triedAgain) {
      const { kind, target, from } = lastAttempt;
      if (kind === "target-running")
        confirming = { note: { from, app: target, at: "restart" }, late: false };
      else if (kind === "old-version-running") fail("restart", target, "old-version");
    } else if (saved) {
      const { app: to, at } = saved;
      if (to === runningVersion) confirming = { note: saved, late: false };
      else fail(at === "file" ? "download" : "restart", to, "interrupted");
    }
    if (!confirming) return void notes.clear();
    setTimeout(() => {
      if (!confirming || closed) return;
      confirming.late = true;
      fail("after-restart", confirming.note.app, "no-answer", { again: false });
      publish();
    }, options.answerMs ?? ANSWER_MS).unref?.();
    confirm();
  }

  /** Ends the wait of a start after an update, once the app's engine has answered. */
  function confirm() {
    if (!confirming) return;
    const own = options.own();
    if (own && own.connection.status !== "connected") return;
    const { from, app: version } = confirming.note;
    confirming = null;
    void notes.clear();
    last = { kind: "done", from, version };
  }

  return {
    get: view,
    changed,
    /** What the last start left is read once, before the page can press. */
    async open() {
      begin(await notes.read());
      publish();
    },
    /** While it runs, nothing else may install the update by itself. */
    busy: () => run !== null,
    update(id: unknown, how?: unknown): ThisMacUpdateReply {
      const now = (how as { now?: unknown } | undefined)?.now === true;
      if (closed || typeof id !== "string") return reply("refused");
      if (run) {
        if (now && !run.now) {
          run.now = true;
          run.question = options.question();
          changed();
        }
        return reply("started");
      }
      const { ready, step: at } = look();
      // macOS may still have it from before: nothing else can begin until the app quit.
      if (updates.get().state.kind === "handoff-unconfirmed") return reply("refused");
      if (!ready || ready.blocked !== null || (at.kind !== "idle" && at.kind !== "downloading"))
        return reply("refused");
      if (ready.id !== id) return reply("changed");
      last = null;
      confirming = null;
      run = {
        ...{ app: ready.version, now, question: options.question() },
        ...{ at: "file", waitsFor: "bots", stopped: false },
      };
      void go(run);
      publish();
      return reply("started");
    },
    stop(): ThisMacUpdateReply {
      if (run?.at !== "waiting") return reply("refused");
      run.stopped = true;
      run = null;
      changed();
      return reply("stopped");
    },
    seen(): ThisMacUpdateReply {
      last = null;
      publish();
      return reply("seen");
    },
    /** The app ends. A quit by the person before anything was installed leaves nothing to report. */
    close() {
      if (closed) return;
      closed = true;
      if (run && (run.at !== "restart" || updates.get().state.kind === "verified"))
        notes.clearNow();
      wake.resolve();
    },
  };
}

export type ThisMacUpdater = ReturnType<typeof thisMacUpdate>;
