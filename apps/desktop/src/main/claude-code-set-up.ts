// Set up installs Claude Code on this Mac (#1657), answered on the desktop host. The page sends only
// its stamp. One attempt for the whole app, reserved before any wait. The installer is fetched
// first; then, in one turn of the queue every look at Claude Code takes (`ClaudeCodeLooks`), the
// existing check must find no Claude Code, the page, the gateway's proof and the stamp must still
// hold, and with no wait after that the start record is written and `lockf` starts the attempt's
// script under the lock every copy of the app shares (`setup/claude-code-install.ts`).
//
// The install is the one thing allowed to outlive its card: nothing here ends it, not the page
// going, nor the gateway, nor quit, nor any time. What the card says comes from what the app saw:
// - Its start ended normally (an exit code, zero or not): the attempt's script and record go, and
//   Try again is offered, once the check finds no Claude Code and the new start takes the lock.
// - `lockf` couldn't take the lock (75): another copy's install holds it; this attempt's script
//   never ran and goes; the card shows installing for ten minutes from the press.
// - Its end not normal (a signal, or 70), or never seen by this run (a start record left by an
//   earlier run): it fails closed. The record stays, no start is offered again, and the card says
//   the install didn't finish, with Check again and Claude Code's own page; for ten minutes from
//   the record's start it says installing, as the app can't tell.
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
  NOT_NORMAL,
  type ClaudeCodeInstallChild,
  type ClaudeCodeInstallRequest,
  type InstallEnd,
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

/** The app's own record of a start: the start time and nothing else. */
export type StartRecord = {
  read(): { at: number } | "malformed" | null;
  write(at: number): void;
  remove(): void;
};

export type ClaudeCodeSetUpHost = {
  /** The look, with the install that answered: null where this host can't look. */
  find: (() => Promise<ClaudeCodeFound>) | null;
  looks: ClaudeCodeLooks;
  client: Pick<ClaudeCodeClient, "state" | "gatewayOnThisMac">;
  /** Whether `/usr/bin/lockf` is there and may be run: without the lock, nothing starts. */
  lockUsable: () => Promise<boolean>;
  /** Anthropic's installer, fetched: its bytes. */
  fetch: () => Promise<Uint8Array>;
  /** A new attempt's own folder holding `script`: the script's path. */
  prepare: (script: Uint8Array) => Promise<string>;
  /** The start of that script under the lock. */
  request: (script: string) => ClaudeCodeInstallRequest;
  /** Starts it, or throws before anything starts. */
  start: (request: ClaudeCodeInstallRequest) => ClaudeCodeInstallChild;
  record: StartRecord;
  /** An attempt's folder, removed by the run that saw that attempt end. */
  removeAttempt: (script: string) => void;
  now?: () => number;
};

type Attempt = { script: string | null; child: ClaudeCodeInstallChild | null; startedAt: number };

/** The one install this app may have going, across every window, and what it saw end. */
export class ClaudeCodeSetUps {
  private attempt: Attempt | null = null;
  /** The last attempt this run saw end, and whether normally. */
  private seen: { normal: boolean; cause: ClaudeCodeSetUpCause | null } | null = null;
  /** When a press found the lock held by another copy's install. */
  private busySince: number | null = null;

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
    const now = host.now ?? Date.now;
    const attempt: Attempt = { script: null, child: null, startedAt: now() };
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
      if (this.attempt === attempt) this.attempt = null;
      return { started: false };
    };
    try {
      // No lock, no install.
      if (!(await host.lockUsable())) return release();
      // Fail closed: an attempt on record, or one this run saw end not normally.
      if (host.record.read() !== null || (this.seen && !this.seen.normal)) return release();
      let bytes: Uint8Array;
      try {
        bytes = await host.fetch();
      } catch {
        this.seen = { normal: true, cause: { kind: "network" } };
        return release();
      }
      let script: string;
      try {
        script = await host.prepare(bytes);
      } catch (error) {
        // No room for it on this Mac: said, and Try again stays (nothing started).
        if ((error as NodeJS.ErrnoException).code === "ENOSPC")
          this.seen = { normal: true, cause: { kind: "room" } };
        return release();
      }
      attempt.script = script;
      const find = host.find!;
      const child = await host.looks.run(async () => {
        const found = await find().catch(() => null);
        // Right before the start, with no wait after it: still this page and gateway, proved, a
        // fresh look that finds no Claude Code, and no attempt on record.
        if (!here() || found?.check.status !== "not-found" || host.record.read() !== null)
          return null;
        host.record.write(now());
        try {
          return host.start(host.request(script));
        } catch (error) {
          host.record.remove();
          throw error;
        }
      });
      if (!child) {
        host.removeAttempt(script);
        return release();
      }
      attempt.child = child;
      this.seen = null;
      this.busySince = null;
      void child.exited.then((end) => this.ended(attempt, end, host));
      return { started: true };
    } catch {
      if (attempt.script && !attempt.child) host.removeAttempt(attempt.script);
      return release();
    }
  }

  /** What this run saw of an attempt's end, and what goes with it. */
  private ended(attempt: Attempt, end: InstallEnd, host: ClaudeCodeSetUpHost): void {
    if (this.attempt === attempt) this.attempt = null;
    const script = attempt.script!;
    if (!end.started) {
      // Nothing ran.
      host.removeAttempt(script);
      host.record.remove();
      this.seen = { normal: true, cause: { kind: "refused" } };
    } else if (end.signal !== null || end.code === null || end.code === NOT_NORMAL) {
      // Not a normal end: its writer may still run. The record and the script stay; it fails closed.
      this.seen = { normal: false, cause: null };
    } else if (end.code === LOCK_BUSY) {
      // Another copy's install holds the lock: this attempt's script never ran.
      host.removeAttempt(script);
      host.record.remove();
      this.busySince = attempt.startedAt;
    } else {
      host.removeAttempt(script);
      host.record.remove();
      this.seen = { normal: true, cause: end.code === 0 ? null : { kind: "other" } };
    }
  }

  /**
   * The check found Claude Code: the start record goes, and what was said of an earlier end. An
   * install still running stays as it is, and so does the lock.
   */
  found(record: StartRecord): void {
    record.remove();
    this.seen = null;
  }

  /** What the card shows, for the page `caller` says is still the app's own. */
  async state(host: ClaudeCodeSetUpHost, caller: () => boolean): Promise<ClaudeCodeSetUpState> {
    const now = (host.now ?? Date.now)();
    if (!CLAUDE_CODE_SET_UP || host.find === null || !host.client.gatewayOnThisMac() || !caller())
      return { phase: "none", available: false };
    if (this.attempt) return { phase: "installing" };
    if (this.seen && !this.seen.normal) return { phase: "unfinished", retry: false, cause: null };
    const record = host.record.read();
    if (record !== null) {
      const at = record === "malformed" ? null : record.at;
      return at !== null && at <= now && now - at < SET_UP_HOLD_MS
        ? { phase: "installing" }
        : { phase: "unfinished", retry: false, cause: null };
    }
    if (this.busySince !== null && now - this.busySince < SET_UP_HOLD_MS)
      return { phase: "installing" };
    if (this.seen) return { phase: "unfinished", retry: true, cause: this.seen.cause };
    return { phase: "none", available: await host.lockUsable() };
  }
}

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
