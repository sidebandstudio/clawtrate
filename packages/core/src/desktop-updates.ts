import type { ThisMacUpdates } from "./this-mac-update.ts";
import type { EngineUpdateFailure } from "./types.ts";

/** Desktop release updates belong to this device, independently of the gateway. */
export type UpdateTrack = "stable" | "nightly";

export type DesktopUpdateFailure =
  | "not-configured"
  | "development-build"
  | "no-updater"
  | "invalid-version"
  | "unsupported-system"
  | "no-file-for-this-system"
  | "unreachable"
  | "timed-out"
  /** These five only through a proxy the system names. */
  | "proxy-sign-in"
  | "proxy-refused"
  | "proxy-unreachable"
  | "proxy-unsupported"
  | "certificate-refused"
  | "http-status"
  | "address-refused"
  | "redirect-refused"
  | "too-large"
  | "malformed-feed"
  | "feed-signature-refused"
  | "wrong-track"
  | "size-mismatch"
  | "artifact-changed"
  | "hash-mismatch"
  | "write-failed";

export type UpdateInstallRefusal =
  | "no-verified-download"
  | "build-not-signed"
  | "windows-install-pending-trial"
  | "windows-all-users"
  | "windows-registration-failed"
  | "no-installer-path"
  /**
   * Windows: the path of this copy's folder holds a single quote, which an installer built before
   * apps/desktop/packaging/installer.nsh had its own running-app check can't read, so the copy
   * updates only by running the installer.
   */
  | "windows-folder-quote"
  /**
   * macOS runs this copy from a hidden read-only place, as it does an app opened from Downloads
   * (#5730): it can move itself to Applications, or, `-finder`, only the person can. In
   * `mac-in-applications` the person moved it there while it was open.
   */
  | "mac-translocated"
  | "mac-translocated-finder"
  | "mac-in-applications"
  | "artifact-changed"
  | "mac-designated-requirement"
  | "inspection-failed"
  | "running-signature-untrusted"
  | "installer-version"
  | "mac-archive"
  | "mac-bundle-identifier"
  | "mac-architecture";

/**
 * Why the Mac installer's inspection of a download ended in `inspection-failed`. Only codes,
 * counts and the system version: never file contents, paths or anything secret.
 */
export interface UpdateInspectionFailure {
  /**
   * `hold-archive`: keeping a private copy of the download; `start-helper`: starting the
   * inspection helper; `running-signature`: the helper's signature-only call; `archive`: its
   * full call on the download.
   */
  stage: "hold-archive" | "start-helper" | "running-signature" | "archive";
  /** The helper's exit code; null when it did not exit by itself. */
  exitCode: number | null;
  /** The signal that ended the helper, such as SIGKILL. */
  signal: string | null;
  /**
   * What the helper printed. `reported`: it printed inspection-failed itself; `complete`: a
   * result line, refused for its exit; `unrecognized`: a line no result names. Null when it
   * never ran.
   */
  output: "empty" | "no-line-ending" | "too-long" | "unrecognized" | "reported" | "complete" | null;
  /** The helper's own words for the step that failed, such as `parent-code -67065`. */
  helperStep: string | null;
  /** A system error code, such as ENOENT, never its message. */
  errorCode: string | null;
  durationMs: number;
  /** The operating system and its version, such as `macOS 15.7.9`. */
  system: string;
}

/**
 * A copy the Mac installer made to check a download that it then couldn't remove. It never
 * changes the inspection's answer; the update folder is cleared again at the next start and
 * the next check.
 */
export interface UpdateCleanupFailure {
  /** `checked-copy`: the unpacked app the helper checked; `held-copy`: the private copy of the download. */
  copy: "checked-copy" | "held-copy";
  /** A system error code, such as ENOTEMPTY, never its message. */
  errorCode: string;
}

/** Bytes a copy of this computer's record needs, and the bytes free for it. */
export interface UpdateRoom {
  readonly needed: number;
  readonly free: number;
}

export type UpdateInstallCapability =
  | {
      kind: "unavailable-in-this-build";
      reason: UpdateInstallRefusal;
      /** Set with `inspection-failed` when the installer recorded why. */
      failure?: UpdateInspectionFailure;
      cleanup?: UpdateCleanupFailure;
    }
  | {
      kind: "restart-available";
      cleanup?: UpdateCleanupFailure;
      offerId: string;
      /** Confirm that macOS installs on the next quit even if restart cannot finish. */ completesOnQuit?: true;
      /**
       * Set while the update waits for room: its first start copies the record, and the last look
       * found too little for that. A restart looks again, and goes on once there is enough.
       * `full`: a write failed on a full disk, or macOS has no room to unpack the update, and the
       * numbers say nothing.
       */
      needsRoom?: UpdateRoom & { readonly full?: true };
    };

/** Set only from a prior handoff record and the running version on this launch. */
export interface UpdateAttemptOutcome {
  kind: "target-running" | "old-version-running" | "unconfirmed";
  target: string;
  track: UpdateTrack;
  from: string;
  running: string | null;
  /** When it was handed over. Every later start that still finds this record says the same time. */
  time?: string;
  /**
   * When the update did not take, and the build that handed it off records its quit: whether
   * that app finished quitting (`quitMs` after it asked to) or was stopped first, or that its
   * record is there and couldn't be read. macOS installs a staged update only once the app has
   * quit.
   */
  quit?: "finished" | "not-finished" | "not-read";
  quitMs?: number;
  /** Since this start the person began another download, or a restart into an update began. */
  triedAgain?: true;
}

export type DesktopUpdateState =
  | { kind: "preparing"; offerId: string; version: string }
  /** macOS may complete this authorized handoff on any later quit. */
  | { kind: "handed-to-system"; offerId: string; version: string }
  /** The native updater requested the archive, but Electron did not confirm staging. */
  | { kind: "handoff-unconfirmed"; offerId: string; version: string }
  | { kind: "handing-off"; offerId: string; version: string }
  | {
      kind: "handoff-failed";
      version: string;
      /** `mac-updater-refused`: the macOS updater stopped before it requested the archive. */
      reason:
        | UpdateInstallRefusal
        | "attempt-not-saved"
        | "installer-failed"
        | "mac-updater-refused";
      /** Set with `inspection-failed` when the installer recorded why. */
      failure?: UpdateInspectionFailure;
    }
  | { kind: "not-checked" }
  | { kind: "checking" }
  | { kind: "nothing-newer" }
  | { kind: "offered"; version: string; releaseDate: string; offerId: string }
  | {
      kind: "downloading";
      version: string;
      received: number;
      expected: number;
      /** After the last byte: moving the file into place, then reading it back to check it. */
      step?: "moving" | "verifying";
      /** Started by the app itself, with background downloads on: not shown until it is ready. */
      background?: true;
    }
  /** After writing, this file matched the feed’s size and SHA-512. Installing must check the exact bytes again. */
  | { kind: "verified"; offerId: string; version: string; size: number }
  | {
      kind: "failed";
      reason: DesktopUpdateFailure;
      stage: "check" | "download" | "preferences";
      /** A download failed for this checked release. Retry requires a fresh check. */
      lastOffer?: { version: string; releaseDate: string };
      retry?: "check";
    };

/** A download, or a hand-over to the installer, that failed. */
export type FailedUpdateTry =
  | Extract<DesktopUpdateState, { kind: "handoff-failed" }>
  | (Extract<DesktopUpdateState, { kind: "failed" }> & { stage: "download" });

export interface DesktopUpdateSnapshot {
  /** Monotonically increasing within this host process. */
  revision: number;
  /** Null when the host has no desktop release version or its version failed validation. */
  runningVersion: string | null;
  runningTrack: UpdateTrack | null;
  /** Configured tracks only. Each source is a hostname. */
  tracks: ReadonlyArray<{ track: UpdateTrack; source: string }>;
  selectedTrack: UpdateTrack | null;
  pendingTrack: UpdateTrack | null;
  /** Most recent complete feed read accepted by this host. */
  lastCheck: { track: UpdateTrack; readAt: string } | null;
  /** Most recent local settings or storage problem, separate from the release result. */
  preferenceIssue:
    | "attempt-not-read"
    | "preferences-not-read"
    | "track-not-saved"
    | "last-check-not-saved"
    | "update-folder-unavailable"
    | null;
  state: DesktopUpdateState;
  install: UpdateInstallCapability;
  lastAttempt: UpdateAttemptOutcome | null;
  /**
   * Windows only: the last try of this run that failed, and the version it was for. Kept while the
   * app's own checks offer an update again, until the person tries again or a download succeeds
   * where one had failed. `noRoom`: the version a restart since then stopped for, as it didn't fit.
   */
  lastFailure?: {
    version: string;
    track: UpdateTrack;
    state: FailedUpdateTry;
    noRoom?: string | undefined;
  };
  /**
   * The running build's own facts, for support: its UTC release date and the
   * commit it was built from, each null when the build doesn't carry it. Absent
   * when it carries neither.
   */
  build?: { readonly releaseDate: string | null; readonly commit: string | null };
  /**
   * What the builds add (F-554), from the lists the site serves beside the feed,
   * read only inside a check. Absent before a check, when the
   * check read no lists, and when they name nothing to show.
   */
  /**
   * Raised, with `revision` unchanged, when only `whatsNew` changed (F-554): it
   * orders those snapshots. Commands are checked against `revision` alone, so the
   * lists arriving never makes a command stale. Absent until the lists first arrive.
   */
  listsRevision?: number;
  /** Set when the person chose to have updates downloaded in the background. */
  backgroundDownload?: true;
  /**
   * Whether a downloaded update installs by itself while the Mac is idle: on unless the person
   * turned it off. Absent where the host can't (every system but the Mac).
   */
  idleInstall?: boolean;
  /**
   * Set while the update in `state` installs with no press once the Mac is idle, by all the host
   * goes by: the switches above, that nothing asks for a password, and that it wasn't tried before.
   */
  installsByItself?: true;
  /** macOS asks for an administrator's password to install here: no update installs by itself then. */
  asksPassword?: true;
  whatsNew?: {
    /** Builds newer than the running one, up to the one offered, newest first. */
    readonly coming: ReadonlyArray<{ readonly version: string; readonly items: readonly string[] }>;
    /** What the running build added, when the lists name it. */
    readonly running: readonly string[] | null;
  };
}

export type DesktopUpdateOutcome = "accepted" | "busy" | "stale" | "invalid" | "superseded";
export interface DesktopUpdateReply {
  outcome: DesktopUpdateOutcome;
  snapshot: DesktopUpdateSnapshot;
}

/**
 * Exposed as bridge.desktopUpdates. The host also checks by itself, at launch and every hour.
 * Check and Download contact the release source. Confirmed Restart may serve a local handoff.
 */
export interface DesktopUpdates {
  /** Read only. Null while the host has no list, including builds with chat updates off. */
  computers?(): Promise<UpdateComputer[] | null>;
  /** Only a signal. Read the new list through the same page check as the first. */
  onComputersChanged?(listener: () => void): () => void;
  /** This Mac's app and engine with one press. Absent in builds with chat updates off. */
  thisMac?: ThisMacUpdates;
  get(): Promise<DesktopUpdateSnapshot>;
  subscribe(listener: (snapshot: DesktopUpdateSnapshot) => void): () => void;
  check(expectedTrack: UpdateTrack, expectedRevision: number): Promise<DesktopUpdateReply>;
  chooseTrack(track: UpdateTrack): Promise<DesktopUpdateReply>;
  /** A stale or unknown identity leaves the current snapshot alone. */
  download(offerId: string): Promise<DesktopUpdateReply>;
  /** Whether a newer build the app finds by itself is downloaded without asking. */
  setBackgroundDownload(on: boolean): Promise<DesktopUpdateReply>;
  /** Whether a downloaded update installs by itself while the Mac is idle. */
  setIdleInstall(on: boolean): Promise<DesktopUpdateReply>;
  /**
   * Moves this copy to Applications, unless it is there already, and opens it there. The host asks and says the rest itself;
   * this ends when nothing moved.
   */
  moveToApplications(): Promise<void>;
  /**
   * Accepted means preparation began. Only lastAttempt observes the running version after relaunch.
   * A request made while another for the same offer had no answer yet, as `seenRevision` tells, is
   * that one: it gets the same answer, and the person is asked nothing again.
   */
  restart(offerId: string, seenRevision: number): Promise<DesktopUpdateReply>;
}

/** One installation the desktop host knows about. Only a null reason means ready here. */
export interface UpdateComputer {
  kind: "app" | "bundle" | "engine";
  /** On this computer, including a separately installed background engine. */
  thisMac: boolean;
  name: string;
  homeId: string | null;
  engineId: string | null;
  engineStartId: string | null;
  /** The app for a bundle. The engine's own welcome is kept separately even if they differ. */
  running: string | null;
  engineVersion: string | null;
  lastSeen: { version: string; at: number } | null;
  offered: string | null;
  checkedAt: number | null;
  work: { bot: string; title: string }[];
  reason:
    | null
    | UpdateInstallRefusal
    | EngineUpdateFailure
    | "offline"
    | "connecting"
    | "ended"
    | "replaced"
    | "key-changed"
    | "key-missing"
    | "passphrase"
    | "unchecked"
    | "checking"
    | "current"
    | "not-verified"
    | "next-start"
    | "in-progress"
    | "unknown-version";
}
