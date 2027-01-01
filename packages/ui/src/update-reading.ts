import type {
  ConnectionState,
  DesktopUpdates,
  EngineUpdateState,
  DesktopUpdateSnapshot,
  DesktopUpdateReply,
  HostInfo,
  UpdateTrack,
} from "@clawtrate/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { repairFor } from "@clawtrate/core";

import { runsComputer } from "./access.ts";
import { waitsForBots } from "./engine-update.ts";
import { botsElsewhere, machineName } from "./format.ts";
import { downloadBlocked, handoffLocked, restartCapability } from "./update-restart.ts";

type Reading = {
  snapshot: DesktopUpdateSnapshot | null;
  localChoice: UpdateTrack | null;
  working: boolean;
  message: string | null;
  /** The last action was a restart asked for in the title bar, so Settings opens to say `message`. */
  fromTitleBar?: boolean;
  /** Clawtrate copies itself to Applications (#5730). */
  moving?: boolean;
};

type Command =
  | { kind: "check"; track: UpdateTrack; revision: number }
  | { kind: "choose"; track: UpdateTrack }
  | { kind: "restart"; offerId: string; fromTitleBar: boolean }
  | { kind: "download"; offerId: string };

/** How long a restart waits for its host to take it. */
export const RESTART_ANSWER_MS = 30_000;

/** Once that is over: the request can still reach the host, so nothing has failed yet. */
const NO_ANSWER_YET =
  "There's been no answer to the restart request yet. Clawtrate may still restart.";

const unanswered = {
  restart: "Couldn't get a reply to the restart request.",
  check: "Couldn't get a reply to the update check.",
  download: "Couldn't get a reply to the download request.",
  choose: "Couldn't get a reply to the track change.",
};

const failure = {
  restart: "Couldn't start the restart.",
  check: "Couldn't start the update check.",
  download: "Couldn't start the download.",
  choose: "Couldn't change the update track.",
};

/** One host session. Revision orders host facts; a command owns only its local feedback. */
export class UpdateReading {
  private value: Reading = { snapshot: null, localChoice: null, working: false, message: null };
  private listeners = new Set<() => void>();
  private choice: Extract<Command, { kind: "choose" }> | null = null;
  private work: Command | null = null;
  /** The last one asked for, also once it is over: only its own late answer still says something. */
  private last: Command | null = null;
  private readRequest: symbol | null = null;
  private readonly host: DesktopUpdates;
  constructor(host: DesktopUpdates) {
    this.host = host;
  }
  get = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(patch: Partial<Reading>) {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener();
  }
  private accept = (next: DesktopUpdateSnapshot) => {
    const current = this.value.snapshot;
    // Newer by `revision`, or, at the same revision, by `listsRevision`: only what
    // the builds add changed (F-554).
    if (
      current &&
      (next.revision < current.revision ||
        (next.revision === current.revision &&
          (next.listsRevision ?? 0) <= (current.listsRevision ?? 0)))
    )
      return;
    if (current && next.revision === current.revision) {
      // Only what the builds add changed (F-554): the screen's own feedback stays.
      this.set({ snapshot: next });
      return;
    }
    if (
      this.choice &&
      (next.pendingTrack === this.choice.track ||
        (next.pendingTrack === null && next.selectedTrack === this.choice.track))
    )
      this.choice = null;
    if (next.pendingTrack) this.work = null;
    this.set({
      snapshot: next,
      localChoice: this.choice?.track ?? null,
      message: null,
      working: this.work !== null,
    });
  };
  private async read() {
    const request = Symbol();
    this.readRequest = request;
    try {
      const snapshot = await this.host.get();
      if (this.readRequest === request) this.accept(snapshot);
    } catch {
      if (this.readRequest === request && !this.value.snapshot)
        this.set({ message: "Couldn't read update settings.", working: false });
    } finally {
      if (this.readRequest === request) this.readRequest = null;
    }
  }
  retryRead = () => {
    if (this.readRequest || this.value.working || this.value.snapshot || !this.value.message)
      return;
    this.set({ working: true });
    return this.read();
  };
  connect = () => {
    const stop = this.host.subscribe(this.accept);
    void this.read();
    return () => {
      this.readRequest = null;
      stop();
    };
  };
  private async send(command: Command) {
    const { snapshot, localChoice } = this.value;
    if (
      !snapshot ||
      localChoice ||
      snapshot.pendingTrack ||
      handoffLocked(snapshot.state) ||
      this.work?.kind === "restart"
    )
      return;
    if (command.kind === "download" && downloadBlocked(snapshot.install)) return;
    if (command.kind === "restart" && restartCapability(snapshot)?.offerId !== command.offerId)
      return;
    const choosing = command.kind === "choose";
    if (choosing ? command.track === snapshot.selectedTrack : this.work) return;
    this.last = command;
    if (choosing) {
      this.work = null;
      this.choice = command;
      this.set({
        localChoice: command.track,
        working: false,
        message: null,
        fromTitleBar: false,
      });
    } else {
      this.work = command;
      const fromTitleBar = command.kind === "restart" && command.fromTitleBar;
      this.set({ working: true, message: null, fromTitleBar });
    }
    // A host that took the restart publishes at once: only one that did nothing yet is given up on.
    let givenUp = false;
    const limit =
      command.kind === "restart"
        ? setTimeout(() => {
            if (this.work !== command || this.value.snapshot?.revision !== snapshot.revision)
              return;
            givenUp = true;
            this.work = null;
            this.set({ working: false, message: NO_ANSWER_YET });
          }, RESTART_ANSWER_MS)
        : undefined;
    /**
     * Whether this command's answer still says something. A late one does until something else is
     * asked for: in that message's place, or where a newer snapshot has cleared it.
     */
    const heard = () =>
      (choosing ? this.choice : this.work) === command || (givenUp && this.last === command);
    try {
      let reply: DesktopUpdateReply;
      switch (command.kind) {
        case "restart":
          reply = await this.host.restart(command.offerId, snapshot.revision);
          break;
        case "check":
          reply = await this.host.check(command.track, command.revision);
          break;
        case "download":
          reply = await this.host.download(command.offerId);
          break;
        case "choose":
          reply = await this.host.chooseTrack(command.track);
          break;
      }
      const late = givenUp && heard();
      if (late) this.set({ message: null });
      this.accept(reply.snapshot);
      const current = this.value.snapshot!;
      // A refused restart whose offer is gone by the reply, with no restart under way instead:
      // nothing newer on the screen says why it didn't restart, so the refusal does.
      const refusedGone =
        command.kind === "restart" &&
        (reply.outcome === "stale" || reply.outcome === "superseded") &&
        !restartCapability(current) &&
        !handoffLocked(current.state);
      if (
        (!late && !heard()) ||
        current.revision !== reply.snapshot.revision ||
        current.pendingTrack ||
        (current.state.kind !== "not-checked" &&
          current.revision !== snapshot.revision &&
          !refusedGone &&
          !(command.kind === "restart" && restartCapability(current)?.offerId === command.offerId))
      )
        return;
      if (reply.outcome === "stale" || reply.outcome === "superseded") {
        this.set({
          message:
            command.kind === "download" || command.kind === "restart"
              ? "This offer is no longer current."
              : command.kind === "choose"
                ? "This update track choice is no longer current."
                : current.selectedTrack !== command.track
                  ? "The update track changed. Check the selected source again."
                  : "The update result changed. Review it before checking again.",
        });
      } else if (reply.outcome === "busy" && command.kind === "restart")
        this.set({ message: "Another update action is in progress." });
      else if (reply.outcome === "invalid") this.set({ message: failure[command.kind] });
    } catch {
      const current = this.value.snapshot!;
      // A newer snapshot that shows the restart under way or failed speaks for itself. Any other
      // one says nothing about the request, so this does.
      const unsaid =
        command.kind === "restart" &&
        !current.pendingTrack &&
        !handoffLocked(current.state) &&
        current.state.kind !== "handoff-failed";
      if (heard() && (snapshot.revision === current.revision || unsaid))
        this.set({ message: unanswered[command.kind] });
    } finally {
      clearTimeout(limit);
      if (choosing && this.choice === command) {
        this.choice = null;
        this.set({ localChoice: null });
      } else if (this.work === command) {
        this.work = null;
        this.set({ working: false });
      }
    }
  }
  check = (track: UpdateTrack, revision: number) => this.send({ kind: "check", track, revision });
  chooseTrack = (track: UpdateTrack) => this.send({ kind: "choose", track });
  restart = (offerId: string, fromTitleBar = false) =>
    this.send({ kind: "restart", offerId, fromTitleBar });
  download = (offerId: string) => this.send({ kind: "download", offerId });
  /** A setting, not an update action: it never waits for one, and a refusal leaves it as it was. */
  setBackgroundDownload = (on: boolean) =>
    this.host.setBackgroundDownload(on).then(
      (reply) => this.accept(reply.snapshot),
      () => {},
    );
  moveToApplications = async () => {
    if (this.value.moving) return;
    this.set({ moving: true });
    // The host says itself why nothing moved.
    await this.host.moveToApplications().catch(() => {});
    this.set({ moving: false });
  };
  setIdleInstall = (on: boolean) =>
    this.host.setIdleInstall(on).then(
      (reply) => this.accept(reply.snapshot),
      () => {},
    );
}

// The three release numbers accepted by the desktop updater (main/update/version.ts).
const release = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** The app's version, when the engine at `version` is an older release than it; else null. */
export function appAheadOf(
  version: string,
  snapshot: DesktopUpdateSnapshot | null,
  info: HostInfo,
): string | null {
  if (!snapshot) return null;
  const { state } = snapshot;
  if (state.kind === "failed" && state.reason === "development-build") return null;
  const app =
    info.kind === "web" && state.kind === "failed" && state.reason === "no-updater"
      ? info.version
      : snapshot.runningVersion;
  if (!app || !release.test(app) || !release.test(version)) return null;
  const current = app.split(".").map(Number);
  const engine = version.split(".").map(Number);
  const first = engine.findIndex((part, i) => part !== current[i]);
  return first !== -1 && engine[first]! < current[first]! ? app : null;
}

export function engineBehind(
  connection: ConnectionState,
  snapshot: DesktopUpdateSnapshot | null,
  info: HostInfo,
) {
  const { computer, serverVersion: version } = connection;
  if (
    !connection.engine ||
    connection.status !== "connected" ||
    connection.saved ||
    connection.bundledEngine ||
    !computer ||
    !version
  )
    return null;
  const app = appAheadOf(version, snapshot, info);
  return app === null ? null : { computer, version, app };
}

export function useDesktopUpdateSnapshot(
  host: DesktopUpdates,
  connection: ConnectionState,
  info: HostInfo,
  engineUpdate?: EngineUpdateState,
) {
  const store = useMemo(() => new UpdateReading(host), [host]);
  const reading = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => store.connect(), [store]);
  const engine = engineBehind(connection, reading.snapshot, info);
  // Who may not update the engine still sees that it is older, and nothing to do about it.
  const engineKept = !runsComputer(connection);
  const phase = engineKept ? undefined : engineUpdate?.phase;
  // A wait for the bots can still be ended or hurried from the panel.
  const engineUpdating = phase === "updating" || phase === "restarting";
  const engineWaits = engineUpdating && waitsForBots(engineUpdate);
  // A timeout can leave us disconnected, without a version to compare or a way back
  // to the explanation in the panel unless the failure itself keeps the button up.
  const engineFailed = !engineKept && repairFor(engineUpdate) === "failed";
  // Older than the app, and still the newest there is: its check found nothing to update to.
  const engineNewest = phase === "current";
  return {
    ...reading,
    computer: { name: machineName(connection), own: !botsElsewhere(connection) },
    ...(engine && { engine }),
    ...(engineKept && { engineKept }),
    ...(engineUpdating && { engineUpdating }),
    ...(engineWaits && { engineWaits }),
    ...(engineFailed && { engineFailed }),
    ...(engineNewest && { engineNewest }),
    /** The host the reading follows, with the chat's place kept over a restart. */
    host,
    pending: reading.snapshot?.pendingTrack ?? reading.localChoice,
    retryRead: store.retryRead,
    check: store.check,
    download: store.download,
    restart: store.restart,
    chooseTrack: store.chooseTrack,
    setBackgroundDownload: store.setBackgroundDownload,
    setIdleInstall: store.setIdleInstall,
    moveToApplications: store.moveToApplications,
  };
}
