import type {
  DesktopUpdateSnapshot,
  DesktopUpdateOutcome,
  DesktopUpdateReply,
  DesktopUpdateState,
  DesktopUpdateFailure,
  KeyValueStore,
  UpdateTrack,
  UpdateInspectionFailure,
  UpdateInstallRefusal,
  UpdateRoom,
} from "@clawtrate/core";
import { updateTryFailed } from "@clawtrate/core";
import type { FindProxy } from "@clawtrate/engine/desktop-transfer";
import { randomUUID } from "node:crypto";
import type { LookupFunction } from "node:net";
import { join } from "node:path";
import { clearUpdateDirectory, prepareUpdateDirectory } from "../private-update-directory.ts";
import { checkFeedAddress, type LoopbackHttpForTests } from "./address.ts";
import { watchUpdateFile } from "../update-file-watch.ts";
import { UpdateEngine } from "./engine.ts";
import type { UpdateInstaller, VerifiedArtifact } from "./install.ts";
import { readAttempt, attemptOutcome, type UpdateQuit } from "./attempt.ts";
import { readCheck, type StoredUpdatePreferences } from "./preferences.ts";
import { whatsNewView, type BuildNotes } from "./whats-new.ts";
import { readWhatsNew } from "./whats-new-read.ts";
import { fileKeyFor, parseReleaseDate } from "./feed.ts";
import { formatVersion, parseVersion, versionTrack } from "./version.ts";

type Verified = Extract<DesktopUpdateState, { kind: "verified" }>;
type Restartable = Extract<DesktopUpdateSnapshot["install"], { kind: "restart-available" }>;
export type RestartAnswer = "keep" | "stop" | "cancel" | "again" | undefined;
/** Answered later where the question doesn't hold this process, as on Windows. */
export type RestartQuestion = () => RestartAnswer | Promise<RestartAnswer>;

export interface UpdateServiceOptions {
  version: string;
  packaged: boolean;
  platform: string;
  arch: string;
  /** Dedicated exclusively to the update service. */
  downloadDir: string;
  feeds: Record<UpdateTrack, string | null>;
  releaseDate: string | null;
  /** The commit the build was made from, for the details under Settings → Updates. */
  commit?: string | null;
  store: Pick<KeyValueStore, "get" | "set"> & {
    readPreferences?: () => Promise<StoredUpdatePreferences>;
    /** Records, synchronously, that the app quit after a handoff. */
    markQuit?: (quit: UpdateQuit) => void;
    readQuit?: () => Promise<UpdateQuit | null>;
    /** Drops the attempt and its quit record once the attempted version is running. */
    forgetAttempt?: () => Promise<void>;
  };
  changed: (snapshot: DesktopUpdateSnapshot) => void;
  installer?: UpdateInstaller;
  /** Only a packaged Windows build reads the installer's machine registration. */
  windowsRegistration?: (signal: AbortSignal) => Promise<"all" | "absent" | null>;
  /** The keys a Windows build checks its feed's signature with (windows-feed.ts). */
  signedFeedKeys?: readonly string[];
  /** The way the system names for an address: a proxy, or `DIRECT`. */
  findProxy?: FindProxy;
  /** How a name is looked up, so that a quit doesn't wait for one. */
  lookup?: LookupFunction;
  quitAfterLaunch?: () => void;
  /**
   * With `true`, resolves once no bot on this computer starts a run, from the last look before the
   * installer until the app quits for it. With `false`, what waited starts. `holdsAnswers`: nor is
   * an answer to a bot taken, and one that came just before counts in the look that follows.
   * `afterQuestion`: the question may have stood so long that the connection was lost meanwhile.
   */
  pauseRuns?: (
    on: boolean,
    startsOnly?: boolean,
    holdsAnswers?: boolean,
    afterQuestion?: boolean,
  ) => Promise<void | boolean>;
  /** Whether installing asks for an administrator's password: then nothing installs by itself. */
  asksPassword?: () => boolean;
  /**
   * Whether the drives have room for this update. With `false`, the person has been told. `"full"`:
   * they haven't, and it waits for another try.
   */
  hasRoom?: (file: VerifiedArtifact) => Promise<boolean | "full">;
  /**
   * The room an update that keeps its record in schema `record` needs and doesn't have here; null
   * when it has it, needs none, or that can't be known.
   */
  room?: (record: number) => Promise<UpdateRoom | null>;
  loopbackHttpForTests?: LoopbackHttpForTests;
}

/** How often the app checks by itself, after the check at launch. */
export const QUIET_CHECK_EVERY_MS = 60 * 60 * 1000;
/** How often, while a downloaded update waits, a Mac looks whether it is idle enough to install it. */
export const IDLE_CHECK_EVERY_MS = 60 * 1000;
/** macOS takes an update in within seconds, and on a slow Mac within half a minute. */
export const TAKES_MS = 2 * 60 * 1000;

/** A paired device can start an upload while macOS prepares the update. Never hold
 * runs waiting for a device list that may not come back. */
async function stillIdle(ready: () => Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), 1000)));
  try {
    return await Promise.race([ready(), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function idleCapability(installer?: UpdateInstaller): DesktopUpdateSnapshot["install"] {
  const reason = installer ? (installer.unavailable ?? "no-verified-download") : "build-not-signed";
  return { kind: "unavailable-in-this-build", reason };
}

/** `install` as it is once its update has the room it needs. */
function withRoom(install: Restartable): Restartable {
  const rest = { ...install };
  delete rest.needsRoom;
  return rest;
}

function failed(reason: DesktopUpdateFailure): DesktopUpdateState {
  return { kind: "failed", stage: "check", reason };
}

function unavailable(
  options: UpdateServiceOptions,
  version: string | null,
  track: UpdateTrack | null,
): DesktopUpdateState | null {
  if (!options.packaged) return failed("development-build");
  if (!version) return failed("invalid-version");
  if (!fileKeyFor(options.platform, options.arch)) return failed("unsupported-system");
  if (!track) return failed("not-configured");
  return null;
}

/** The build's date and commit, for support (F-561); absent when the build carries neither. */
function buildFacts(options: UpdateServiceOptions): Pick<DesktopUpdateSnapshot, "build"> {
  const releaseDate = options.releaseDate ? parseReleaseDate(options.releaseDate) : null;
  const commit = options.commit && /^[0-9a-f]{40}$/.test(options.commit) ? options.commit : null;
  return releaseDate || commit ? { build: { releaseDate, commit } } : {};
}

interface AskedRestart {
  readonly id: unknown;
  readonly answer: Promise<DesktopUpdateReply>;
  /** The revision it was answered at; null before that. */
  until: number | null;
}

export class DesktopUpdateService {
  private engine: UpdateEngine | null = null;
  private work: Promise<void> | null = null;
  private pendingInstall: DesktopUpdateSnapshot["install"] | null = null;
  private fileWatch: ReturnType<typeof watchUpdateFile> | null = null;
  private switching = false;
  private pausing = false;
  private closed = false;
  private nativeSubmitted = false;
  /** The attempt macOS is still taking in, by its time. */
  private taking: string | null = null;
  /** The download under way was started by the app itself (background downloads). */
  private downloadingInBackground = false;
  private quietChecks: ReturnType<typeof setInterval> | null = null;
  /** The quiet check's feed read while it runs: one read at a time, whoever asked. */
  private quietRead: Promise<unknown> | null = null;
  private windowsRegistration: UpdateServiceOptions["windowsRegistration"];
  private windowsRead: Promise<void> | null = null;
  private windowsPress = false;
  private deferredWindowsOffer: string | null = null;
  /**
   * Set while the quiet check's result shows and the older downloads still clear. `pressed`: the
   * person already pressed Download on the offer it shows.
   */
  private quietClear: { pressed: boolean } | null = null;
  private idleChecks: ReturnType<typeof setInterval> | null = null;
  /** The look at an idle Mac while it runs, and the install it may begin. */
  private idleLook: Promise<void> | null = null;
  /** The version this run began installing by itself: it never begins that one again. */
  private idleTried: string | null = null;
  /** The attempt handed off in this run, and when the app was asked to quit for it. */
  private handoff: { time: string; quitAskedAt: number | null } | null = null;
  private readonly shutdownSignal = new AbortController();
  private readonly options: UpdateServiceOptions;
  private snapshot: DesktopUpdateSnapshot;
  private constructor(options: UpdateServiceOptions, snapshot: DesktopUpdateSnapshot) {
    this.options = options;
    this.windowsRegistration = options.windowsRegistration;
    this.snapshot = snapshot;
  }

  static async start(options: UpdateServiceOptions): Promise<DesktopUpdateService> {
    const version = parseVersion(options.version);
    const tracks = (["stable", "nightly"] as const).flatMap((track) => {
      const address = checkFeedAddress(options.feeds[track], options.loopbackHttpForTests);
      return address.ok ? [{ track, source: address.url.hostname }] : [];
    });
    // Three numbers don't name a track (issue #438): a build with only a Beta feed is a
    // Beta build. Otherwise the version's shape decides, as it always has.
    const runningTrack =
      version &&
      (version.length === 3 && tracks.length === 1 && tracks[0]!.track === "nightly"
        ? "nightly"
        : versionTrack(version));
    let selectedTrack =
      tracks.find((t) => t.track === runningTrack)?.track ?? tracks[0]?.track ?? null;
    let lastCheck: DesktopUpdateSnapshot["lastCheck"] = null;
    let preferenceIssue: DesktopUpdateSnapshot["preferenceIssue"] = null;
    let lastAttempt: DesktopUpdateSnapshot["lastAttempt"] = null;
    let backgroundDownload = false;
    let idleInstall = true;
    try {
      const stored = await options.store.readPreferences?.();
      if (stored?.invalid.size)
        preferenceIssue = stored.invalid.has("attempt")
          ? "attempt-not-read"
          : "preferences-not-read";
      const saved = stored ? stored.prefs.selectedTrack : await options.store.get("selectedTrack");
      selectedTrack = tracks.find((t) => t.track === saved)?.track ?? selectedTrack;
      backgroundDownload = stored
        ? stored.prefs.backgroundDownload === true
        : (await options.store.get("backgroundDownload").catch(() => null)) === "true";
      idleInstall = stored
        ? stored.prefs.idleInstall !== false
        : (await options.store.get("idleInstall").catch(() => null)) !== "false";
      if (stored) lastCheck = stored.prefs.lastCheck ?? null;
      else {
        // A bad last check must not hide the attempt read below.
        try {
          const raw = await options.store.get("lastCheck");
          if (raw !== null) lastCheck = readCheck(JSON.parse(raw));
        } catch {
          preferenceIssue = "preferences-not-read";
        }
      }
      try {
        const raw = stored ? null : await options.store.get("attempt");
        const attempt = stored?.prefs.attempt ?? (raw ? readAttempt(JSON.parse(raw)) : null);
        const quit = attempt && ((await options.store.readQuit?.().catch(() => null)) ?? null);
        if (attempt)
          lastAttempt = attemptOutcome(attempt, version ? formatVersion(version) : null, quit);
        // The person's own quit before the restart: nothing failed, so the update is offered again.
        const early = quit !== null && "early" in quit && quit.attempt === attempt?.time;
        // Reported this once; a later start on another version, a downgrade by hand
        // included, is not this attempt's result.
        if (lastAttempt?.kind === "target-running" || early)
          await options.store.forgetAttempt?.().catch(() => {});
        if (lastAttempt?.kind !== "target-running" && early) lastAttempt = null;
      } catch {
        preferenceIssue = "attempt-not-read";
      }
    } catch {
      preferenceIssue = "preferences-not-read";
    }
    try {
      // Until the first check knows which copy this is, leave any earlier download alone.
      if (!options.windowsRegistration) await clearUpdateDirectory(options.downloadDir);
    } catch {
      preferenceIssue ??= "update-folder-unavailable";
    }
    return new DesktopUpdateService(options, {
      revision: 0,
      runningVersion: version ? formatVersion(version) : null,
      runningTrack,
      tracks,
      selectedTrack,
      pendingTrack: null,
      lastCheck,
      preferenceIssue,
      state: unavailable(options, version ? options.version : null, selectedTrack) ?? {
        kind: "not-checked",
      },
      install: idleCapability(options.installer),
      lastAttempt,
      ...(backgroundDownload && { backgroundDownload: true }),
      ...(options.platform === "darwin" && { idleInstall }),
      ...buildFacts(options),
    });
  }

  get(): DesktopUpdateSnapshot {
    if (this.snapshot.install.kind === "restart-available" && !this.fileWatch?.current())
      this.changedFile();
    return this.snapshot;
  }

  private changedFile() {
    if (this.snapshot.install.kind === "restart-available") {
      this.retireFile();
      this.publish({
        kind: "failed",
        stage: "download",
        reason: "artifact-changed",
        retry: "check",
      });
    }
  }

  private retireFile() {
    this.fileWatch?.close();
    this.fileWatch = null;
    this.options.installer?.retire?.();
  }

  /** The builds' lists the current check read (F-554); null before a check and when it read none. */
  private notes: { engine: UpdateEngine; track: UpdateTrack; builds: BuildNotes[] } | null = null;

  /** The snapshot with what the current check's lists say for its state (F-554). */
  private withNotes(snapshot: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
    const rest = { ...snapshot };
    delete rest.whatsNew;
    // Kept until the check has its answer: while it still says Checking, nothing shows.
    const notes =
      this.notes && this.notes.engine === this.engine && snapshot.state.kind !== "checking"
        ? this.notes
        : null;
    const view =
      notes &&
      whatsNewView(
        notes.builds,
        snapshot.runningVersion,
        "version" in snapshot.state ? snapshot.state.version : null,
        notes.track,
      );
    return view ? { ...rest, whatsNew: view } : rest;
  }

  /**
   * Reads the builds' lists beside the feed, after `engine`'s check has its
   * answer. Its result, or its failure, changes only what the pane lists: no
   * state the updater reads, and never the check.
   */
  private async readNotes(
    engine: UpdateEngine,
    track: UpdateTrack,
    feed: URL,
    runningVersion: string,
  ) {
    const builds = await readWhatsNew(
      feed,
      `Clawtrate/${runningVersion}`,
      {},
      this.options.findProxy,
      this.options.lookup,
    );
    if (this.closed || this.engine !== engine || !builds) return;
    this.notes = { engine, track, builds };
    // Its own counter: `revision`, which commands are checked against, stays as it is.
    this.snapshot = this.withNotes({
      ...this.snapshot,
      listsRevision: (this.snapshot.listsRevision ?? 0) + 1,
    });
    try {
      this.options.changed(this.snapshot);
    } catch {
      // A closing renderer cannot change what a check found.
    }
  }

  /**
   * Whether the update there is installs with no press once the Mac is idle: what `installIfIdle`
   * goes by, and what a snapshot says as `installsByItself`. A version that began once, in this run
   * or an earlier one, is left for Restart to Update.
   */
  private installsByItself(at: DesktopUpdateSnapshot): boolean {
    const { state, install, idleInstall, backgroundDownload, lastAttempt } = at;
    if (state.kind !== "offered" && state.kind !== "downloading" && state.kind !== "verified")
      return false;
    if (!idleInstall || !backgroundDownload || !this.installs) return false;
    if (state.kind === "verified" && (install.kind !== "restart-available" || install.needsRoom))
      return false;
    if (this.idleTried === state.version || lastAttempt?.target === state.version) return false;
    return this.options.asksPassword?.() !== true;
  }

  /** The snapshot with what follows from the rest of it. */
  private complete(snapshot: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
    const rest = this.withNotes(snapshot);
    delete rest.installsByItself;
    delete rest.asksPassword;
    if (rest.idleInstall !== undefined && this.options.asksPassword?.() === true)
      rest.asksPassword = true;
    return this.installsByItself(rest) ? { ...rest, installsByItself: true } : rest;
  }

  private publish(state: DesktopUpdateState) {
    let install = idleCapability(this.options.installer);
    if (state.kind === "verified") install = this.pendingInstall ?? install;
    else if (state.kind === "failed" && state.reason === "artifact-changed")
      install = { kind: "unavailable-in-this-build", reason: state.reason };
    else if (
      state.kind === "handoff-failed" &&
      state.reason !== "attempt-not-saved" &&
      state.reason !== "installer-failed" &&
      state.reason !== "mac-updater-refused"
    )
      install = {
        kind: "unavailable-in-this-build",
        reason: state.reason,
        ...(state.failure && { failure: state.failure }),
      };
    this.pendingInstall = null;
    if (install.kind === "restart-available" && !this.fileWatch?.current()) {
      this.retireFile();
      install = { kind: "unavailable-in-this-build", reason: "artifact-changed" };
      state = { kind: "failed", stage: "download", reason: "artifact-changed", retry: "check" };
    }
    this.keepFailure(state);
    this.snapshot = this.complete({
      ...this.snapshot,
      state,
      install,
      revision: this.snapshot.revision + 1,
    });
    try {
      this.options.changed(this.snapshot);
    } catch {
      // A closing renderer cannot interrupt hashing or change a transfer result.
    }
  }

  /** On Windows, a failed try stays beside what the app's own checks find next (#8696). */
  private keepFailure(state: DesktopUpdateState) {
    if (this.options.platform !== "win32") return;
    const { state: before, selectedTrack: track, lastFailure } = this.snapshot;
    if (state.kind === "verified" && lastFailure?.state.kind === "failed") this.forgetFailure();
    if (!updateTryFailed(state) || !track) return;
    // The app's own download says nothing about a hand-over that failed.
    if (state.kind === "failed" && lastFailure?.state.kind === "handoff-failed") return;
    // A download that changed after its check names no version: the state it ends does.
    const of = "version" in state ? state : (state.lastOffer ?? before);
    if ("version" in of)
      this.snapshot = { ...this.snapshot, lastFailure: { version: of.version, track, state } };
  }

  private forgetFailure() {
    this.snapshot = { ...this.snapshot };
    delete this.snapshot.lastFailure;
  }

  /** The same state and install with a new fact beside them, such as the last check's time. */
  private republish() {
    this.snapshot = this.complete({ ...this.snapshot, revision: this.snapshot.revision + 1 });
    try {
      this.options.changed(this.snapshot);
    } catch {
      // A closing renderer cannot change what the service holds.
    }
  }

  /** Why nothing installs where this copy runs from, once that has changed (#5730). */
  misplaced(reason: UpdateInstallRefusal): void {
    if (this.closed || !this.options.installer) return;
    this.options.installer.unavailable = reason;
    this.publish(this.snapshot.state);
  }

  /** The installer's record of why an inspection failed, for that refusal only. */
  private failureFor(reason: string): { failure?: UpdateInspectionFailure } {
    const failure = reason === "inspection-failed" && this.options.installer?.inspectionFailure;
    return failure ? { failure } : {};
  }

  /** The person's last restart request. */
  private asked: AskedRestart | null = null;

  private get restarting() {
    return (
      this.pausing ||
      this.snapshot.state.kind === "preparing" ||
      this.snapshot.state.kind === "handing-off" ||
      this.snapshot.state.kind === "handed-to-system" ||
      this.snapshot.state.kind === "handoff-unconfirmed"
    );
  }

  /** Another try begins, so the screen stops reporting the last one. */
  private triedAgain() {
    this.forgetFailure();
    const { lastAttempt } = this.snapshot;
    if (lastAttempt)
      this.snapshot = { ...this.snapshot, lastAttempt: { ...lastAttempt, triedAgain: true } };
  }

  private reply(outcome: DesktopUpdateOutcome): DesktopUpdateReply {
    return { outcome, snapshot: this.snapshot };
  }

  async chooseTrack(track: unknown): Promise<DesktopUpdateReply> {
    if (this.closed) return this.reply("invalid");
    if (this.restarting || this.switching) return this.reply("busy");
    if (
      (track !== "stable" && track !== "nightly") ||
      !this.snapshot.tracks.some((t) => t.track === track)
    )
      return this.reply("invalid");
    if (track === this.snapshot.selectedTrack) return this.reply("accepted");
    this.switching = true;
    this.retireFile();
    const previous = this.engine;
    this.engine = null;
    previous?.cancel();
    this.snapshot = { ...this.snapshot, pendingTrack: track };
    this.publish({ kind: "not-checked" });
    const state: DesktopUpdateState = unavailable(
      this.options,
      this.snapshot.runningVersion,
      track,
    ) ?? { kind: "not-checked" };
    let issue: DesktopUpdateSnapshot["preferenceIssue"] = "update-folder-unavailable";
    try {
      await this.work;
      if (this.closed) return this.reply("superseded");
      await this.clearDownloads();
      if (this.closed) return this.reply("superseded");
      issue = "track-not-saved";
      await this.write("selectedTrack", track);
      issue = null;
    } catch {
      // The phase identifies the failed local operation.
    }
    if (this.closed) return this.reply("superseded");
    if (issue) {
      this.snapshot = { ...this.snapshot, preferenceIssue: issue };
    } else {
      this.snapshot = { ...this.snapshot, selectedTrack: track };
      this.clearIssue("track-not-saved");
      this.clearIssue("update-folder-unavailable");
    }
    this.switching = false;
    this.snapshot = { ...this.snapshot, pendingTrack: null };
    this.publish(state);
    return this.reply("accepted");
  }

  /**
   * Main only, from `will-quit`: the app is about to exit. After a handoff, record that it got
   * this far, so the next start can tell a quit that finished from one that was stopped.
   */
  quitting(now = Date.now()): void {
    // One it didn't take in for so long has failed, and the quit only ended the wait for it.
    if (this.taking !== null && now - Date.parse(this.taking) < TAKES_MS)
      return this.options.store.markQuit?.({ attempt: this.taking, early: true });
    if (!this.handoff) return;
    const { time, quitAskedAt } = this.handoff;
    // No quit time when nothing asked the app to quit for the update (an unconfirmed handoff).
    this.options.store.markQuit?.({
      attempt: time,
      // The wall clock can move back between the two: a quit is still a quit, of no time.
      ...(quitAskedAt !== null && { ms: Math.max(0, now - quitAskedAt) }),
    });
  }

  /** An update was handed to the system in this run: it goes in as the app quits, or after. */
  get handedOff(): boolean {
    return this.handoff !== null;
  }

  /** Whether the app quits for that by itself. Otherwise the update waits for the next quit. */
  get quitsForUpdate(): boolean {
    return this.handoff !== null && this.handoff.quitAskedAt !== null;
  }

  shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.quietChecks) clearInterval(this.quietChecks);
    if (this.idleChecks) clearInterval(this.idleChecks);
    this.pendingInstall = null;
    this.shutdownSignal.abort();
    this.retireFile();
    this.engine?.cancel();
    this.engine = null;
    this.snapshot = {
      ...this.snapshot,
      revision: this.snapshot.revision + 1,
      install: idleCapability(this.options.installer),
      pendingTrack: null,
      state:
        this.snapshot.state.kind === "handing-off" && this.nativeSubmitted
          ? { ...this.snapshot.state, kind: "handoff-unconfirmed" }
          : this.restarting
            ? this.snapshot.state
            : { kind: "not-checked" },
    };
  }

  /** Main only. Validate the current offer and its kept file again before use. */
  async recheckVerified(offerId: string): Promise<boolean> {
    const { state } = this.snapshot;
    const engine = this.engine;
    if (state.kind !== "verified" || state.offerId !== offerId || !engine) return false;
    const valid = await engine.recheckFile(offerId, this.snapshot.selectedTrack, state.version);
    if (this.engine !== engine || this.snapshot.state !== state) return false;
    if (!valid) {
      this.retireFile();
      this.publish({
        kind: "failed",
        stage: "download",
        reason: "artifact-changed",
        retry: "check",
      });
    }
    return valid;
  }

  private clearIssue(issue: NonNullable<DesktopUpdateSnapshot["preferenceIssue"]>) {
    if (this.snapshot.preferenceIssue === issue)
      this.snapshot = { ...this.snapshot, preferenceIssue: null };
  }

  private clearDownloads() {
    if (this.windowsRegistration) return;
    return clearUpdateDirectory(this.options.downloadDir);
  }

  /** A bot must not queue a download behind a Windows check. A person's own press can wait. */
  get checkingWindowsInstallation(): boolean {
    return (
      this.windowsRead !== null ||
      (!!this.windowsRegistration &&
        this.snapshot.state.kind === "offered" &&
        !this.options.installer?.unavailable)
    );
  }

  /** A check and a press can share the same read. Only a definite answer lasts. */
  private checkWindows(): Promise<void> {
    if (this.windowsRead) return this.windowsRead;
    const read = this.windowsRegistration;
    const installer = this.options.installer;
    if (!read || !installer || this.closed) return Promise.resolve();
    this.windowsRead = (async () => {
      const result = await read(this.shutdownSignal.signal).catch(() => null);
      if (this.closed) return;
      if (result === "all") {
        installer.unavailable = "windows-all-users";
        try {
          await clearUpdateDirectory(this.options.downloadDir);
        } catch {
          this.snapshot = { ...this.snapshot, preferenceIssue: "update-folder-unavailable" };
        }
      } else if (
        !installer.unavailable ||
        installer.unavailable === "windows-registration-failed"
      ) {
        installer.unavailable = result === "absent" ? null : "windows-registration-failed";
      }
      if (result !== null) this.windowsRegistration = undefined;
      else if (this.snapshot.state.kind === "offered")
        this.deferredWindowsOffer = this.snapshot.state.offerId;
      if (!this.closed) this.publish(this.snapshot.state);
    })().finally(() => {
      this.windowsRead = null;
    });
    return this.windowsRead;
  }

  private runWork(
    engine: UpdateEngine,
    initial: DesktopUpdateState,
    run: () => Promise<DesktopUpdateState | undefined>,
    failure: DesktopUpdateState,
  ): Promise<void> {
    const work = Promise.resolve()
      .then(run)
      .catch(() => failure)
      .then((state) => {
        // Observers can act on the terminal state as soon as they receive it.
        this.work = null;
        this.quietClear = null;
        if (this.engine === engine && state) this.publish(state);
      });
    this.work = work;
    this.publish(initial);
    return work;
  }

  /** An engine for one offer. It reports progress only while it is the service's own. */
  private newEngine(
    offerId: string,
    track: UpdateTrack,
    runningVersion: string,
    onFeedRead: () => void,
  ): UpdateEngine {
    const engine: UpdateEngine = new UpdateEngine({
      offerId,
      currentVersion: runningVersion,
      track,
      feedAddress: this.options.feeds[track],
      buildReleaseDate: this.options.releaseDate,
      downloadDir: join(this.options.downloadDir, offerId),
      platform: this.options.platform,
      arch: this.options.arch,
      ...(this.options.signedFeedKeys && { signedFeedKeys: this.options.signedFeedKeys }),
      ...(this.options.findProxy && { findProxy: this.options.findProxy }),
      ...(this.options.lookup && { lookup: this.options.lookup }),
      ...(this.options.loopbackHttpForTests && {
        loopbackHttpForTests: this.options.loopbackHttpForTests,
      }),
      onFeedRead,
      onState: (state) => {
        if (this.engine !== engine) return;
        if (state.kind === "downloading" && state.received !== 0)
          this.publish({
            kind: "downloading",
            version: state.version,
            received: state.received,
            expected: state.total,
            ...(state.step && { step: state.step }),
            ...(this.downloadingInBackground && { background: true }),
          });
      },
    });
    return engine;
  }

  /**
   * One write to the preferences file at a time: each reads the whole file and replaces it, so
   * two at once could undo each other. Every write of it goes through here.
   */
  private writes: Promise<unknown> = Promise.resolve();
  private write(key: string, value: string): Promise<void> {
    const write = this.writes.then(() => this.options.store.set(key, value));
    this.writes = write.catch(() => {});
    return write;
  }

  private async saveCheck(lastCheck: NonNullable<DesktopUpdateSnapshot["lastCheck"]>) {
    try {
      await this.write("lastCheck", JSON.stringify(lastCheck));
      if (!this.closed) this.clearIssue("last-check-not-saved");
    } catch {
      if (!this.closed && this.snapshot.lastCheck === lastCheck)
        this.snapshot = { ...this.snapshot, preferenceIssue: "last-check-not-saved" };
    }
  }

  /** Main only: a quiet check now and then every hour, until the service shuts down. */
  checkHourly(): void {
    if (this.closed || this.quietChecks) return;
    void this.checkQuietly();
    this.quietChecks = setInterval(() => void this.checkQuietly(), QUIET_CHECK_EVERY_MS);
    this.quietChecks.unref?.();
  }

  /**
   * The check the app makes by itself. It reads the feed without showing Checking, and a
   * failure changes nothing. It changes the screen only when there was nothing to show yet or
   * when the feed no longer offers the build shown: a different build then replaces it, or
   * nothing newer does, and its download is dropped, so Restart only ever installs what the
   * feed offers now. Nothing downloads unless background downloads are on.
   */
  async checkQuietly(): Promise<void> {
    const before = this.snapshot;
    const current = this.engine;
    const { runningVersion, selectedTrack, state } = before;
    if (this.closed || this.restarting || this.switching || this.work || this.quietRead) return;
    if (
      !selectedTrack ||
      !runningVersion ||
      unavailable(this.options, runningVersion, selectedTrack)
    )
      return;
    if (state.kind === "checking" || state.kind === "downloading") return;
    const offerId = selectedTrack + "-" + randomUUID();
    let checkedAt: string | null = null;
    const engine = this.newEngine(offerId, selectedTrack, runningVersion, () => {
      checkedAt = new Date().toISOString();
    });
    const read = engine.check().catch(() => null);
    this.quietRead = read;
    const result = await read.finally(() => {
      if (this.quietRead === read) this.quietRead = null;
    });
    // Anything that happened meanwhile, a press included, wins over what this read found.
    if (
      this.closed ||
      this.engine !== current ||
      this.snapshot.revision !== before.revision ||
      this.restarting ||
      this.switching ||
      this.work
    ) {
      engine.cancel();
      return;
    }
    if (checkedAt) {
      const lastCheck = { track: selectedTrack, readAt: checkedAt };
      this.snapshot = { ...this.snapshot, lastCheck };
      void this.saveCheck(lastCheck);
    }
    const blank =
      state.kind === "not-checked" || state.kind === "nothing-newer" || state.kind === "failed";
    const shown = state.kind === "offered" || state.kind === "verified" ? state.version : null;
    const changed =
      result?.kind === "available"
        ? blank || result.version !== shown
        : result?.kind === "up-to-date" && (blank || shown !== null);
    if (!changed || !result) {
      engine.cancel();
      if (checkedAt) this.republish();
      if (this.windowsRegistration) await this.checkWindows();
      // Registration can recover while the feed is down. Wait for the feed to confirm that offer.
      if (
        result?.kind === "available" &&
        state.kind === "offered" &&
        state.offerId === this.deferredWindowsOffer &&
        this.snapshot.backgroundDownload &&
        this.installs &&
        !this.windowsPress &&
        this.engine === current
      )
        await this.download(state.offerId, true);
      return;
    }
    this.retireFile();
    current?.cancel();
    this.engine = engine;
    this.notes = null;
    const feed = checkFeedAddress(
      this.options.feeds[selectedTrack],
      this.options.loopbackHttpForTests,
    );
    if (feed.ok) void this.readNotes(engine, selectedTrack, feed.url, runningVersion);
    const next: DesktopUpdateState =
      result.kind === "available"
        ? { kind: "offered", version: result.version, releaseDate: result.releaseDate, offerId }
        : { kind: "nothing-newer" };
    // The older download goes before anything else may start: a Download pressed on the offer
    // meanwhile waits until it is gone.
    const clear = { pressed: false };
    this.quietClear = clear;
    await this.runWork(
      engine,
      next,
      async () => {
        try {
          await this.clearDownloads();
        } catch {
          if (this.engine === engine)
            this.snapshot = { ...this.snapshot, preferenceIssue: "update-folder-unavailable" };
        }
        return undefined;
      },
      next,
    );
    if (this.windowsRegistration) await this.checkWindows();
    if (
      next.kind === "offered" &&
      !clear.pressed &&
      !this.windowsPress &&
      this.snapshot.backgroundDownload &&
      this.installs &&
      this.engine === engine
    )
      await this.download(offerId, true);
  }

  /** Whether this build can install what it downloads: only then does it download unasked. */
  private get installs(): boolean {
    return (
      !this.windowsRegistration && !!this.options.installer && !this.options.installer.unavailable
    );
  }

  /** Whether a newer build the app finds by itself downloads without a press. */
  async setBackgroundDownload(on: unknown): Promise<DesktopUpdateReply> {
    if (this.closed || typeof on !== "boolean") return this.reply("invalid");
    if (on && !this.installs && !this.windowsRegistration) return this.reply("invalid");
    try {
      await this.write("backgroundDownload", String(on));
    } catch {
      return this.reply("invalid");
    }
    if (this.closed) return this.reply("superseded");
    const rest = { ...this.snapshot };
    delete rest.backgroundDownload;
    this.snapshot = on ? { ...rest, backgroundDownload: true } : rest;
    this.republish();
    const { state } = this.snapshot;
    if (on && state.kind === "offered") {
      const start = () => {
        if (
          this.snapshot.state === state &&
          this.snapshot.backgroundDownload &&
          this.installs &&
          !this.windowsPress
        )
          void this.download(state.offerId, true);
      };
      // A manual check can show an offer before Windows answers. The switch stays usable meanwhile.
      if (this.windowsRead) void this.windowsRead.then(start);
      else start();
    }
    return this.reply("accepted");
  }

  /** Whether a downloaded update installs by itself while the Mac is idle; a Mac's alone. */
  async setIdleInstall(on: unknown): Promise<DesktopUpdateReply> {
    if (this.closed || typeof on !== "boolean" || this.snapshot.idleInstall === undefined)
      return this.reply("invalid");
    try {
      await this.write("idleInstall", String(on));
    } catch {
      return this.reply("invalid");
    }
    if (this.closed) return this.reply("superseded");
    this.snapshot = { ...this.snapshot, idleInstall: on };
    this.republish();
    return this.reply("accepted");
  }

  /**
   * Main only, on a Mac: once a minute, `installIfIdle`, until the service shuts down. `idle` reads
   * whether the Mac is idle enough (`idle-install.ts`); `working` answers the quit's question
   * without a dialog, "keep" while any work on that file's one list holds it.
   */
  installWhenIdle(idle: () => Promise<boolean>, working: () => "keep" | undefined): void {
    if (this.closed || this.idleChecks) return;
    this.idleChecks = setInterval(
      () => void this.installIfIdle(idle, working),
      IDLE_CHECK_EVERY_MS,
    );
    this.idleChecks.unref?.();
  }

  /**
   * Looks whether the downloaded update has the room its first start needs, and says in the
   * snapshot what changed. True: it hasn't, so it stays downloaded and this version goes on.
   * `unasked`: the minute's look, which nobody pressed.
   */
  private async waitsForRoom(
    state: Verified,
    install: Restartable,
    unasked = false,
  ): Promise<boolean> {
    const { room: look } = this.options;
    const record = this.engine?.offeredRecord;
    if (!look || !record) return false;
    const before = this.snapshot.state;
    const room = await look(record).catch(() => null);
    if (this.closed || this.snapshot.state !== before) return false;
    // A check that began meanwhile would drop what it reads once this says anything new.
    if (unasked && this.quietRead) return true;
    const { install: shown } = this.snapshot;
    const was = shown.kind === "restart-available" ? shown.needsRoom : undefined;
    if (room?.needed !== was?.needed || room?.free !== was?.free) {
      this.pendingInstall = { ...withRoom(install), ...(room && { needsRoom: room }) };
      this.publish(state);
    }
    return room !== null;
  }

  /**
   * Restart to Update with no press and no dialog, while a downloaded update waits that
   * `installsByItself`, and `idle` holds: `idle` is read again before the update goes to macOS and before quitting.
   * One that waits for room is looked at again first, whether or not it installs by itself, but not
   * while the hourly check reads the feed: the next minute looks.
   */
  async installIfIdle(
    idle: () => Promise<boolean>,
    working: () => "keep" | undefined,
  ): Promise<void> {
    const at = this.get();
    const { state, install } = at;
    if (this.closed || this.idleLook || this.restarting || this.switching || this.work) return;
    if (state.kind !== "verified") return;
    if (install.kind !== "restart-available" || install.offerId !== state.offerId) return;
    // Only another try shows that a full disk has room again.
    if (install.needsRoom?.full) return;
    if (install.needsRoom ? this.quietRead : !this.installsByItself(at)) return;
    // A look that fails holds the update, as a condition would; the next minute looks again.
    const holds = () => idle().catch(() => false);
    const look = (async () => {
      if (install.needsRoom) {
        if (await this.waitsForRoom(state, install, true)) return;
        if (!this.installsByItself(this.snapshot)) return;
      }
      if (!(await holds()) || this.snapshot.state !== state) return;
      this.idleTried = state.version;
      await this.restart(state.offerId, working, holds);
      // Held just before the handoff: nothing began, and a later minute may try again.
      if (this.snapshot.state.kind === "verified") {
        this.idleTried = null;
        this.republish();
      }
    })();
    this.idleLook = look;
    await look.finally(() => {
      this.idleLook = null;
    });
  }

  async check(expectedTrack: unknown, expectedRevision: unknown): Promise<DesktopUpdateReply> {
    if (this.closed) return this.reply("invalid");
    if (this.restarting || this.switching || this.work) return this.reply("busy");
    if (expectedTrack !== "stable" && expectedTrack !== "nightly") return this.reply("invalid");
    if (
      typeof expectedRevision !== "number" ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    )
      return this.reply("invalid");
    const { runningVersion, selectedTrack } = this.snapshot;
    if (!selectedTrack) return this.reply("invalid");
    if (expectedTrack !== selectedTrack || expectedRevision !== this.snapshot.revision)
      return this.reply("stale");
    if (!runningVersion || unavailable(this.options, runningVersion, selectedTrack))
      return this.reply("invalid");
    this.retireFile();
    this.engine?.cancel();
    const offerId = selectedTrack + "-" + randomUUID();
    let checkedAt: string | null = null;
    const engine: UpdateEngine = this.newEngine(offerId, selectedTrack, runningVersion, () => {
      if (this.engine === engine) checkedAt = new Date().toISOString();
    });
    this.engine = engine;
    this.notes = null;
    await this.runWork(
      engine,
      { kind: "checking" },
      async () => {
        // A quiet read under way finishes first; it then gives way to this check.
        await this.quietRead;
        if (this.engine !== engine) return;
        try {
          await this.clearDownloads();
        } catch {
          if (this.engine === engine) {
            this.snapshot = { ...this.snapshot, preferenceIssue: "update-folder-unavailable" };
            return failed("write-failed");
          }
          return;
        }
        if (this.engine !== engine) return;
        const result = await engine.check();
        if (this.engine !== engine) return;
        // What the builds add (F-554): read once, only after the check has its answer from
        // the feed, and never awaited, so it neither decides nor delays anything.
        const feed = checkFeedAddress(
          this.options.feeds[selectedTrack],
          this.options.loopbackHttpForTests,
        );
        if (feed.ok && (result.kind === "available" || result.kind === "up-to-date"))
          void this.readNotes(engine, selectedTrack, feed.url, runningVersion);
        this.clearIssue("update-folder-unavailable");
        const lastCheck = checkedAt ? { track: selectedTrack, readAt: checkedAt } : null;
        if (lastCheck) {
          this.snapshot = { ...this.snapshot, lastCheck };
          this.publish(this.snapshot.state);
          await this.saveCheck(lastCheck);
        }
        switch (result.kind) {
          case "available":
            return {
              kind: "offered",
              version: result.version,
              releaseDate: result.releaseDate,
              offerId,
            };
          case "up-to-date":
            return { kind: "nothing-newer" };
          case "not-configured":
            return failed("not-configured");
          case "failed":
            return failed(result.cause);
        }
      },
      failed("unreachable"),
    );
    if (this.engine !== engine) return this.reply("superseded");
    // Release the Check button's command now so Download can share the pending lookup.
    if (this.windowsRegistration) void this.checkWindows();
    return this.reply("accepted");
  }

  /** `background`: started by the app itself, never by the renderer's request. */
  async download(id: unknown, background = false): Promise<DesktopUpdateReply> {
    const { state } = this.snapshot;
    const engine = this.engine;
    if (this.closed) return this.reply("invalid");
    if (this.options.installer?.unavailable === "windows-all-users") return this.reply("invalid");
    if (this.restarting || this.switching) return this.reply("busy");
    if (this.quietClear && !background) {
      // The offer already shows, so the press counts: it waits for the clearing, then starts
      // only if that offer still stands.
      if (state.kind === "offered" && state.offerId === id) this.quietClear.pressed = true;
      await this.work;
      if (this.closed) return this.reply("invalid");
      if (this.engine !== engine) return this.reply("stale");
    }
    if (this.work) return this.reply("busy");
    if (typeof id !== "string" || !id) return this.reply("invalid");
    if (!engine || state.kind !== "offered" || state.offerId !== id) return this.reply("stale");
    if (this.windowsRegistration) {
      if (background || this.windowsPress) return this.reply("busy");
      this.windowsPress = true;
      try {
        await this.checkWindows();
      } finally {
        this.windowsPress = false;
      }
      if (!this.installs) return this.reply("invalid");
      // A track change, another check or a shutdown may have retired the offer meanwhile.
      return this.download(id);
    }
    const expected = engine.offeredBytes;
    if (expected === null) return this.reply("stale");
    const downloadFailure = (reason: DesktopUpdateFailure): DesktopUpdateState => ({
      kind: "failed",
      stage: "download",
      reason,
      retry: "check",
      lastOffer: { version: state.version, releaseDate: state.releaseDate },
    });
    this.downloadingInBackground = background;
    if (!background) this.triedAgain();
    await this.runWork(
      engine,
      {
        kind: "downloading",
        version: state.version,
        received: 0,
        expected,
        ...(background && { background: true }),
      },
      async () => {
        if (this.engine !== engine) return;
        try {
          // The first check deferred cleanup. Replace the old file only for a new download.
          if (this.options.windowsRegistration) await this.clearDownloads();
          if (this.engine !== engine) return;
          await prepareUpdateDirectory(this.options.downloadDir, state.offerId);
        } catch {
          if (this.engine === engine)
            this.snapshot = { ...this.snapshot, preferenceIssue: "update-folder-unavailable" };
          return downloadFailure("write-failed");
        }
        if (this.engine !== engine) return;
        const result = await engine.download();
        if (this.engine !== engine) return;
        if (result.kind === "ready") {
          const installer = this.options.installer;
          let install = idleCapability(this.options.installer);
          if (installer && !installer.unavailable) {
            // Watched before its bytes are read again: the watch compares with its first look, so
            // one that began after the read would take a change made in between for the download.
            try {
              this.fileWatch = watchUpdateFile(result.path, () => this.changedFile());
            } catch {
              return downloadFailure("artifact-changed");
            }
            const file = await engine.verifiedArtifact(
              id,
              this.snapshot.selectedTrack,
              result.version,
            );
            if (this.engine !== engine) return;
            if (!file) {
              this.retireFile();
              return downloadFailure("artifact-changed");
            }
            const reason = await installer.inspect(file).catch(() => "inspection-failed" as const);
            if (this.engine !== engine) return;
            if (!this.fileWatch?.current() || reason === "artifact-changed") {
              this.retireFile();
              return downloadFailure("artifact-changed");
            }
            if (reason) this.retireFile();
            const cleanup = installer.cleanupFailure;
            install = reason
              ? {
                  kind: "unavailable-in-this-build",
                  reason,
                  ...this.failureFor(reason),
                  ...(cleanup && { cleanup }),
                }
              : {
                  kind: "restart-available",
                  offerId: id,
                  ...(installer.completesOnQuit && { completesOnQuit: true }),
                  ...(cleanup && { cleanup }),
                };
          }
          this.pendingInstall = install;
          return {
            kind: "verified",
            offerId: state.offerId,
            version: result.version,
            size: expected,
          };
        }
        if (result.kind === "failed") return downloadFailure(result.cause);
      },
      downloadFailure("write-failed"),
    );
    return this.reply(this.engine === engine ? "accepted" : "superseded");
  }

  /**
   * Restart to Update, as the person asked for it in the window, which had seen revision `seen`.
   * `confirmQuit` may ask them something, and the window hears no answer until they have chosen, so
   * a newer revision tells it first that the restart was taken. A request from before that answer,
   * read only now, is the same one.
   */
  askRestart(
    id: unknown,
    seen: unknown,
    confirmQuit: RestartQuestion,
  ): Promise<DesktopUpdateReply> {
    const last = this.asked;
    if (
      last &&
      last.id === id &&
      (last.until === null || (typeof seen === "number" && seen < last.until))
    )
      return last.answer.then(({ outcome }) => this.reply(outcome));
    const answer = Promise.resolve()
      .then(() =>
        this.restart(id, () => {
          this.republish();
          const answered = (choice: RestartAnswer) => {
            if (choice === "cancel") this.republish();
            return choice;
          };
          const choice = confirmQuit();
          return choice instanceof Promise ? choice.then(answered) : answered(choice);
        }),
      )
      .finally(() => {
        asked.until = this.snapshot.revision;
      });
    const asked: AskedRestart = { id, answer, until: null };
    this.asked = asked;
    return answer;
  }

  /** `ready`: a failed check before staging leaves the offer intact, one after defers the quit. */
  async restart(
    id: unknown,
    confirmQuit?: RestartQuestion,
    ready?: () => Promise<boolean>,
  ): Promise<DesktopUpdateReply> {
    const runs = { paused: false };
    const before = this.handoff;
    try {
      return await this.handOver(runs, id, confirmQuit, ready);
    } finally {
      // They stay paused only for a quit this handoff asked for: any other end lets them start.
      const quits = this.handoff !== before && this.handoff!.quitAskedAt !== null;
      if (runs.paused && !quits) void this.options.pauseRuns!(false);
    }
  }

  private async handOver(
    runs: { paused: boolean },
    id: unknown,
    confirmQuit?: RestartQuestion,
    ready?: () => Promise<boolean>,
  ): Promise<DesktopUpdateReply> {
    const { state, selectedTrack, install, runningVersion } = this.get();
    const engine = this.engine;
    const installer = this.options.installer;
    if (this.closed || typeof id !== "string" || !id) return this.reply("invalid");
    if (this.restarting || this.switching || this.work) return this.reply("busy");
    if (state.kind !== "verified" || state.offerId !== id) return this.reply("stale");
    if (
      !installer ||
      !engine ||
      !selectedTrack ||
      !runningVersion ||
      install.kind !== "restart-available" ||
      install.offerId !== id
    )
      return this.reply("invalid");
    // Before anything is asked or stopped: without room for it, this version just goes on.
    if (this.options.room && engine.offeredRecord !== null) {
      this.pausing = true;
      const waits = await this.waitsForRoom(state, install).finally(() => (this.pausing = false));
      if (waits) return this.reply("accepted");
      if (this.closed || this.snapshot.state !== state) return this.reply("superseded");
    }
    const capability = withRoom(install);
    let answered = false;
    const pause = async (startsOnly: boolean, holdsAnswers?: true) => {
      const { pauseRuns } = this.options;
      if (!pauseRuns) return true;
      runs.paused = true;
      return (
        (await pauseRuns(true, startsOnly, holdsAnswers, answered).catch(() => false)) !== false
      );
    };
    // For a manual restart, stop new runs before asking which ones may end. Keep the
    // verified offer intact for Cancel, and renew the pause after a long question.
    if (confirmQuit && !ready && installer.completesOnQuit && this.options.pauseRuns) {
      this.pausing = true;
      try {
        if (!(await pause(true))) return this.reply("accepted");
      } finally {
        this.pausing = false;
      }
      if (this.closed || this.snapshot.state !== state) return this.reply("superseded");
    }
    // Once macOS has the archive, Cancel can no longer prevent an install on quit.
    const asked = confirmQuit?.();
    let choice: RestartAnswer;
    if (asked instanceof Promise) {
      // Everything here goes on behind this question, so nothing else may begin.
      this.pausing = true;
      try {
        choice = await asked.catch(() => "cancel" as const);
      } finally {
        this.pausing = false;
      }
      if (this.closed || this.snapshot.state !== state) return this.reply("superseded");
    } else choice = asked;
    if (choice === "cancel") return this.reply("accepted");
    answered = !ready;
    const letGo = () => {
      if (!runs.paused) return;
      runs.paused = false;
      void this.options.pauseRuns!(false);
    };
    if (choice === "keep") letGo();
    const version = state.version;
    const fail = (
      reason:
        | UpdateInstallRefusal
        | "attempt-not-saved"
        | "installer-failed"
        | "mac-updater-refused",
    ) => {
      this.taking = null;
      this.retireFile();
      this.publish({ kind: "handoff-failed", version, reason, ...this.failureFor(reason) });
      return this.reply("accepted");
    };
    const { lastAttempt, lastFailure } = this.snapshot;
    /** Nothing was tried: the update stays ready, and what an earlier try ended in shows again. */
    const putBack = (noRoom?: string, back: DesktopUpdateSnapshot["install"] = capability) => {
      if (this.closed) return this.reply("superseded");
      const kept = lastFailure && { lastFailure: { ...lastFailure, noRoom } };
      this.snapshot = { ...this.snapshot, lastAttempt, ...kept };
      this.pendingInstall = back;
      this.publish(state);
      return this.reply("accepted");
    };
    /** The checked file is still good: it waits for room, and for a press. */
    const waitForPress = () =>
      putBack(undefined, { ...capability, needsRoom: { needed: 0, free: 0, full: true } });
    this.triedAgain();
    this.publish({ kind: "preparing", version, offerId: id });
    const file = await engine.verifiedArtifact(id, selectedTrack, version);
    if (this.closed) return this.reply("superseded");
    if (!file) return fail("artifact-changed");
    const refused = await installer.inspect(file).catch(() => "inspection-failed" as const);
    if (this.closed) return this.reply("superseded");
    if (refused) return fail(refused);
    if (!this.fileWatch?.current()) return fail("artifact-changed");
    // The Windows installer waits for a quit that nothing can take back once it has started, so
    // that one looks again right before it (below).
    const looksAgain =
      confirmQuit && !ready && this.options.quitAfterLaunch && !installer.completesOnQuit;
    if (this.options.pauseRuns && choice !== "keep" && !looksAgain) {
      if (!(await pause(!!installer.completesOnQuit)) && installer.completesOnQuit) {
        this.pendingInstall = capability;
        this.publish(state);
        return this.reply("accepted");
      }
      if (this.closed) return this.reply("superseded");
      if (!this.fileWatch?.current()) return fail("artifact-changed");
    }
    const room = await this.options.hasRoom?.(file).catch(() => true);
    if (room === false) return putBack(version);
    if (room === "full") return waitForPress();
    // Again: the person's answer can take hours, and the room can be gone since.
    if (await this.waitsForRoom(state, capability))
      return putBack(undefined, this.snapshot.install);
    if (this.closed) return this.reply("superseded");
    if (ready && !(await ready())) {
      if (this.closed) return this.reply("superseded");
      this.pendingInstall = capability;
      this.publish(state);
      return this.reply("accepted");
    }
    if (this.closed) return this.reply("superseded");
    const time = new Date().toISOString();
    const attempt = { target: version, track: selectedTrack, from: runningVersion, time };
    if (installer.completesOnQuit) this.taking = time;
    try {
      await this.write(
        "attempt",
        JSON.stringify({
          ...attempt,
          phase: "handoff",
          ...(this.options.store.markQuit && { marksQuit: true }),
        }),
      );
    } catch (error) {
      if (this.closed) return this.reply("superseded");
      if (!["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return fail("attempt-not-saved");
      this.taking = null;
      return waitForPress();
    }
    // A failure before anything reached the system owes no quit: the attempt is kept without
    // that mark, so the next start doesn't report a quit that never had to happen.
    const failBeforeHandoff = async (reason: Parameters<typeof fail>[0]) => {
      await this.write("attempt", JSON.stringify({ ...attempt, phase: "handoff" })).catch(() => {});
      return fail(reason);
    };
    if (looksAgain) {
      // What came since the answer is asked about with no run starting meanwhile, and each yes can
      // outlast the pause. Nothing is waited for between the last look and the installer. No
      // answer is taken from that look on, as nobody would be asked about the bot it sets to work.
      const ask = async () => {
        try {
          return this.closed ? "cancel" : await confirmQuit();
        } catch {
          return "cancel";
        }
      };
      let answer: RestartAnswer;
      do {
        answer = (await pause(true)) ? await ask() : "cancel";
        if (answer === undefined) answer = (await pause(false, true)) ? await ask() : "cancel";
      } while (answer === "again");
      if (this.closed) return this.reply("superseded");
      if (answer === "cancel") {
        this.writes = this.writes.then(() => this.options.store.forgetAttempt?.()).catch(() => {});
        await this.writes;
        return putBack();
      }
    }
    if (this.closed) return this.reply("superseded");
    this.publish({ kind: "handing-off", version, offerId: id });
    if (this.closed) return this.reply("superseded");
    if (!this.fileWatch?.current()) return failBeforeHandoff("artifact-changed");
    let handed = false;
    const reason = await installer
      .launch(
        file,
        this.shutdownSignal.signal,
        async (): Promise<"defer" | void> => {
          if (this.closed || handed) return "defer";
          if (installer.completesOnQuit) {
            // Native preparation and each question can both outlast the pause. Refresh even
            // when the first look saw no work. Program exits still count during every question.
            let answer: RestartAnswer = choice;
            if (answer !== "keep") {
              do {
                answer = (await pause(true)) && !this.closed ? await confirmQuit?.() : "cancel";
              } while (answer === "again");
            }
            if (this.closed) return "defer";
            const defer =
              answer === "keep" ||
              answer === "cancel" ||
              !(await pause(false)) ||
              this.closed ||
              (ready !== undefined && !(await stillIdle(ready)));
            if (this.closed) return "defer";
            handed = true;
            this.taking = null;
            this.handoff = { time, quitAskedAt: defer ? null : Date.now() };
            this.publish({ kind: "handed-to-system", version, offerId: id });
            if (defer) {
              letGo();
              return "defer";
            }
          }
        },
        () => {
          this.nativeSubmitted = true;
          // macOS may install it on any later quit.
          this.handoff ??= { time, quitAskedAt: null };
        },
      )
      .catch(() => "installer-failed" as const);
    if (this.closed) return this.reply("superseded");
    this.taking = null;
    this.retireFile();
    if (handed) return this.reply("accepted");
    if (this.nativeSubmitted) {
      this.publish({ kind: "handoff-unconfirmed", version, offerId: id });
      return this.reply("accepted");
    }
    if (reason) return failBeforeHandoff(reason);
    // The installer is running: the quit it waits for is this handoff's (quitting, will-quit).
    this.handoff = { time, quitAskedAt: this.options.quitAfterLaunch ? Date.now() : null };
    this.options.quitAfterLaunch?.();
    return this.reply("accepted");
  }
}
