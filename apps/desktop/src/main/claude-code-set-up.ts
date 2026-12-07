// Set up installs Claude Code on this Mac (#1657), answered on the desktop host. The page sends only
// its stamp. One attempt for the whole app, reserved before any wait. The lock must be usable (its
// folder and file this person's own and writable by no one else); the installer is fetched and
// written whole; then, in one turn of the queue every look at Claude Code takes
// (`ClaudeCodeLooks`), the page, the gateway's proof and the stamp must hold before the look and
// again after it, the existing check must find no Claude Code, the lock must still be usable (a
// folder that became writable by others during the download starts nothing), and with no wait
// after that the start record shared by every copy of the app is reserved for this attempt and
// `lockf` starts the attempt's script under the lock every copy shares
// (`setup/claude-code-install.ts`).
//
// The install is the one thing allowed to outlive its card: nothing here ends it, not the page
// going, nor the gateway, nor quit, nor any time. What the card says comes from what the app saw:
// - Its start ended normally (an exit code other than 70, 71 and 75): the attempt's script and
//   its own record go, and Try again is offered while the lock is usable, once the check finds no
//   Claude Code, the shared record is free and the new start takes the lock. `lockf`'s 73 (it
//   couldn't create the lock file) started nothing, and the card says the installer wasn't
//   allowed to start. Its 1 for a shell it couldn't start is the installer's own 1 too, so that
//   reads as an ordinary end.
// - An end the app can't tell apart from `lockf`'s own (70, 75, and 71, which can follow the
//   start), a signal, or no code: it fails closed. The record and the script stay; the card says
//   installing for ten minutes from the record's start, as the app can't tell, then that the
//   install didn't finish, with Check again and Claude Code's own page, never Try again.
// - A start record no run of this app saw end, whoever's, readable or not: the same.
// - `lockf` couldn't be started at all (`ENOENT`, `EACCES`): no usable lock, today's words.
// The record goes when the check finds Claude Code. Ten minutes alone permits nothing.

import {
  CLAUDE_CODE_SET_UP,
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeSetUpCause,
  type ClaudeCodeSetUpState,
  type GatewayStamp,
} from "@clawtrate/core";
import type { ClaudeCodeFound } from "../setup/claude-code.ts";
import {
  LOCK_BUSY,
  LOCK_CANT_CREATE,
  LOCK_SYSTEM,
  NOT_NORMAL,
  type ClaudeCodeInstallChild,
  type InstallEnd,
  type PreparedAttempt,
  type Reservation,
} from "../setup/claude-code-install.ts";
import { ELSEWHERE, type ClaudeCodeClient } from "./claude-code-commands.ts";
import type { ClaudeCodeLooks } from "./claude-code-sign-in.ts";

export type ClaudeCodeSetUpCommand = Extract<
  BridgeCommand,
  { type: "setUpClaudeCode" | "claudeCodeSetUp" }
>;

export const isClaudeCodeSetUpCommand = (
  command: BridgeCommand,
): command is ClaudeCodeSetUpCommand =>
  command.type === "setUpClaudeCode" || command.type === "claudeCodeSetUp";

/** How long the card says installing for a start it can't see the end of. */
export const SET_UP_HOLD_MS = 10 * 60_000;

/** Why `lockf` couldn't be started at all: the lock tool isn't usable here. */
const unusableStart = (error: string | undefined) => error === "ENOENT" || error === "EACCES";

/**
 * The record of a start, shared by every copy of the app: the start time and nothing else,
 * reserved exclusively, and removed by an attempt only while it is still its own.
 */
export type StartRecord = {
  read(): { at: number } | "malformed" | null;
  /** Reserved for this attempt, or null when a record is already there. */
  reserve(at: number): Reservation | null;
  /** Removed only while it is still `mine`. */
  release(mine: Reservation): void;
  /** The records' names there now, taken before a look starts. Throws when they can't be read. */
  names(): readonly string[];
  /** The records `before` names removed, whoever's: a look that began after listing them found Claude Code. */
  remove(before: readonly string[]): void;
};

export type ClaudeCodeSetUpHost = {
  /** The look, with the install that answered: null where this host can't look. */
  find: (() => Promise<ClaudeCodeFound>) | null;
  looks: ClaudeCodeLooks;
  client: Pick<ClaudeCodeClient, "state" | "gatewayOnThisMac">;
  /** Whether the lock may be used here, asked again right before the start: without it, nothing starts. */
  lockUsable: () => boolean;
  /** Anthropic's installer, fetched: its bytes. */
  fetch: () => Promise<Uint8Array>;
  /** The installer: it prepares an attempt and starts only one it prepared, once. */
  installer: {
    prepare(bytes: Uint8Array): Promise<PreparedAttempt>;
    /** Starts it, or throws before anything starts. */
    start(attempt: PreparedAttempt): ClaudeCodeInstallChild;
    /** Its folder, removed by the run that saw that attempt end. */
    remove(attempt: PreparedAttempt): void;
  };
  record: StartRecord;
  now?: () => number;
};

type Attempt = {
  prepared: PreparedAttempt | null;
  child: ClaudeCodeInstallChild | null;
  /** The start record this attempt reserved. */
  reservation: Reservation | null;
};

/** Runs a cleanup step; a step that fails leaves its thing as it is and stops nothing else. */
const quietly = (step: () => void): void => {
  try {
    step();
  } catch {
    // Left as it is.
  }
};

/** The one install this app may have going, across every window, and what it saw end. */
export class ClaudeCodeSetUps {
  private attempt: Attempt | null = null;
  /**
   * The last attempt this run saw end: normally, with a cause or none; or closed (an end the app
   * can't tell apart, or a signal), which nothing but the check finding Claude Code reopens.
   */
  private seen: { normal: true; cause: ClaudeCodeSetUpCause | null } | { normal: false } | null =
    null;
  /** `lockf` couldn't be started at all: no usable lock for the rest of this run. */
  private unusable = false;

  /**
   * Set up, for the page `caller` says is still the app's own, on the gateway `stamp` names,
   * proved on this Mac and connected now: whether an install started.
   */
  setUp(
    stamp: GatewayStamp,
    host: ClaudeCodeSetUpHost,
    caller: () => boolean,
  ): Promise<{ started: boolean }> {
    const here = () =>
      host.find !== null &&
      host.client.gatewayOnThisMac() &&
      caller() &&
      sameStamp(gatewayStamp(host.client.state.connection), stamp);
    if (!CLAUDE_CODE_SET_UP || stamp.gatewayId === null || !here())
      return Promise.reject(new Error(ELSEWHERE));
    // One for the whole app: a press while one is reserved or running starts nothing.
    if (this.attempt) return Promise.resolve({ started: false });
    const attempt: Attempt = { prepared: null, child: null, reservation: null };
    this.attempt = attempt;
    return this.run(attempt, host, here);
  }

  private async run(
    attempt: Attempt,
    host: ClaudeCodeSetUpHost,
    here: () => boolean,
  ): Promise<{ started: boolean }> {
    const now = host.now ?? Date.now;
    const release = () => {
      // The slot is freed whatever the folder's cleanup does.
      if (this.attempt === attempt) this.attempt = null;
      if (attempt.prepared && !attempt.child)
        quietly(() => host.installer.remove(attempt.prepared!));
      return { started: false };
    };
    try {
      // No lock, no install; and closed is closed.
      if (this.unusable || !host.lockUsable()) return release();
      if (this.seen?.normal === false || host.record.read() !== null) return release();
      let bytes: Uint8Array;
      try {
        bytes = await host.fetch();
      } catch {
        this.seen = { normal: true, cause: { kind: "network" } };
        return release();
      }
      try {
        attempt.prepared = await host.installer.prepare(bytes);
      } catch (error) {
        // No room for it on this Mac: said, and Try again stays (nothing started).
        if ((error as NodeJS.ErrnoException).code === "ENOSPC")
          this.seen = { normal: true, cause: { kind: "room" } };
        return release();
      }
      const prepared = attempt.prepared;
      const find = host.find!;
      const child = await host.looks.run(async () => {
        // Before the look (which runs Claude Code's probes): still this page and gateway, proved,
        // and no start on record.
        if (!here() || host.record.read() !== null) return null;
        const found = await find().catch(() => null);
        // Right before the start, with no wait after it: still this page and gateway, proved, a
        // fresh look that finds no Claude Code, the lock still usable, and the shared record
        // reserved for this attempt.
        if (!here() || found?.check.status !== "not-found" || !host.lockUsable()) return null;
        const mine = host.record.reserve(now());
        if (!mine) return null;
        attempt.reservation = mine;
        try {
          return host.installer.start(prepared);
        } catch (error) {
          quietly(() => host.record.release(mine));
          attempt.reservation = null;
          throw error;
        }
      });
      if (!child) return release();
      attempt.child = child;
      this.seen = null;
      // Whatever the end's cleanup does, nothing is left unhandled.
      void child.exited.then((end) => this.ended(attempt, end, host)).catch(() => {});
      return { started: true };
    } catch {
      return release();
    }
  }

  /** What this run saw of an attempt's end, and what goes with it. */
  private ended(attempt: Attempt, end: InstallEnd, host: ClaudeCodeSetUpHost): void {
    if (this.attempt === attempt) this.attempt = null;
    const prepared = attempt.prepared!;
    // The record's release, the slot and the folder's cleanup each happen whatever the others do.
    const release = () =>
      attempt.reservation && quietly(() => host.record.release(attempt.reservation!));
    const removeFolder = () => quietly(() => host.installer.remove(prepared));
    if (!end.started) {
      // Nothing ran: its folder and its own record go.
      removeFolder();
      release();
      if (unusableStart(end.error)) this.unusable = true;
      else this.seen = { normal: true, cause: { kind: "refused" } };
    } else if (
      end.signal !== null ||
      end.code === null ||
      [NOT_NORMAL, LOCK_SYSTEM, LOCK_BUSY].includes(end.code)
    ) {
      // An end the app can't tell from `lockf`'s own, or not normal: its writer may still run.
      // The record and the script stay; it fails closed.
      this.seen = { normal: false };
    } else {
      removeFolder();
      release();
      // `lockf` couldn't create the lock file, so nothing ran: said. Any other end with an error
      // says no more than the card's title: no cause line.
      this.seen = {
        normal: true,
        cause: end.code === LOCK_CANT_CREATE ? { kind: "refused" } : null,
      };
    }
  }

  /**
   * The check found Claude Code: the start record goes, and what was said of an earlier end. An
   * install still running stays as it is, and so does the lock.
   */
  found(record: StartRecord, before: readonly string[]): void {
    this.seen = null;
    record.remove(before);
  }

  /** What the card shows, for the page `caller` says is still the app's own. */
  async state(host: ClaudeCodeSetUpHost, caller: () => boolean): Promise<ClaudeCodeSetUpState> {
    const now = (host.now ?? Date.now)();
    if (!CLAUDE_CODE_SET_UP || host.find === null || !host.client.gatewayOnThisMac() || !caller())
      return { phase: "none", available: false };
    if (this.attempt) return { phase: "installing" };
    const record = host.record.read();
    // A start on record, or an end this run saw and can't tell: installing while the record is
    // young, then didn't finish, and never Try again.
    if (record !== null || this.seen?.normal === false) {
      const at = record === null || record === "malformed" ? null : record.at;
      return at !== null && at <= now && now - at < SET_UP_HOLD_MS
        ? { phase: "installing" }
        : { phase: "unfinished", retry: false, cause: null };
    }
    const usable = !this.unusable && host.lockUsable();
    // Try again only while a press could start: the lock may have gone unusable since.
    if (this.seen) return { phase: "unfinished", retry: usable, cause: this.seen.cause };
    return { phase: "none", available: usable };
  }
}

/**
 * A look, after which the start records go when it found Claude Code: only those listed before it
 * began, which its finding speaks for; a record another copy published since stays. A list that
 * can't be read removes nothing. A cleanup that fails never changes what the look found.
 */
export const lookThenClean =
  (setUps: ClaudeCodeSetUps, record: StartRecord, find: () => Promise<ClaudeCodeFound>) =>
  async (): Promise<ClaudeCodeFound> => {
    let before: readonly string[] = [];
    try {
      before = record.names();
    } catch {
      // Nothing is removed for a look whose records couldn't be listed.
    }
    const found = await find();
    if (["plan", "other", "signed-out"].includes(found.check.status))
      try {
        setUps.found(record, before);
      } catch {
        // Left as it is: the look's answer stands.
      }
    return found;
  };

/** Set up and its state, for the page `caller` says is still the app's own. */
export function answerClaudeCodeSetUp(
  command: ClaudeCodeSetUpCommand,
  setUps: ClaudeCodeSetUps,
  host: ClaudeCodeSetUpHost,
  caller: () => boolean,
): Promise<{ started: boolean } | ClaudeCodeSetUpState> {
  if (command.type === "claudeCodeSetUp") return setUps.state(host, caller);
  return setUps.setUp(command.stamp, host, caller);
}
