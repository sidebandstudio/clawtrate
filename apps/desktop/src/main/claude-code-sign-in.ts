// Sign in to Claude Code on this Mac (#1657), answered on the desktop host. The page sends only its
// stamp: what starts is the host's own, the install its check has just found signed out, started
// with Claude Code's own `auth login` and nothing read of it (`claudeCodeSignInStarter`). One
// attempt at a time across every window, reserved before any wait; a press while one is going
// waits for that one and starts nothing. Every look at Claude Code goes through one queue
// (`ClaudeCodeLooks`), so no two run at once and none overlaps the start. Right before the start,
// with no wait after it, the page, the gateway's proof and the stamp are checked again, and the look
// just made must say signed out. The wait looks every five seconds, and once more when the program
// ends, for ten minutes at most; it ends on the plan found, Cancel, the program's end with no plan,
// the time, the page gone or another gateway named, or quit, and whatever ended it, the program is ended by
// its own handle. A look or an end that comes after the wait is over changes nothing.

import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeSignInEnd,
  type GatewayStamp,
} from "@clawtrate/core";
import type {
  ClaudeCodeFound,
  ClaudeCodeSignInChild,
  ClaudeCodeSignInRequest,
} from "../setup/claude-code.ts";
import { ELSEWHERE, type ClaudeCodeClient } from "./claude-code-commands.ts";

export type ClaudeCodeSignInCommand = Extract<
  BridgeCommand,
  { type: "signInClaudeCode" | "cancelClaudeCodeSignIn" }
>;

export const isClaudeCodeSignInCommand = (
  command: BridgeCommand,
): command is ClaudeCodeSignInCommand =>
  command.type === "signInClaudeCode" || command.type === "cancelClaudeCodeSignIn";

/** How often the wait looks, and for how long at most. */
export const SIGN_IN_LOOK_MS = 5_000;
export const SIGN_IN_LIMIT_MS = 10 * 60_000;

/** Every look at Claude Code, one at a time, in the order asked. */
export class ClaudeCodeLooks {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.last.then(work);
    // Settled to nothing: the next look waits for this one, whatever it answered.
    this.last = next.catch(() => {});
    return next;
  }
}

export type ClaudeCodeSignInHost = {
  /** The look, with the install that answered: null where this host can't look. */
  find: (() => Promise<ClaudeCodeFound>) | null;
  looks: ClaudeCodeLooks;
  /** Starts Claude Code's own sign-in for that install, or throws before anything starts. */
  start: (request: ClaudeCodeSignInRequest) => ClaudeCodeSignInChild;
  client: Pick<ClaudeCodeClient, "state" | "gatewayOnThisMac">;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

type Attempt = {
  stamp: GatewayStamp;
  ended: Promise<ClaudeCodeSignInEnd>;
  /** Set once Cancel or quit ends it: what it ends with. */
  over: ClaudeCodeSignInEnd | null;
  /** Settles when `over` is set, so a wait between looks ends then. */
  overNow: Promise<void>;
  endNow: () => void;
  child: ClaudeCodeSignInChild | null;
};

const sleepFor = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The one sign-in this host may have going, across every window. */
export class ClaudeCodeSignIns {
  private attempt: Attempt | null = null;
  private stopped = false;

  /**
   * Sign in, for the page `caller` says is still the app's own, on the gateway `stamp` names, proved
   * on this Mac and connected now. A press while one is going waits for that one.
   */
  signIn(
    stamp: GatewayStamp,
    host: ClaudeCodeSignInHost,
    caller: () => boolean,
  ): Promise<ClaudeCodeSignInEnd> {
    const here = () =>
      host.find !== null &&
      host.client.gatewayOnThisMac() &&
      caller() &&
      sameStamp(gatewayStamp(host.client.state.connection), stamp);
    if (stamp.gatewayId === null || !here()) return Promise.reject(new Error(ELSEWHERE));
    if (this.attempt) return this.attempt.ended;
    if (this.stopped) return Promise.resolve({ ended: "stopped" });
    // Reserved now, before any wait: a press after this one, from any window, finds it.
    let endNow = () => {};
    const overNow = new Promise<void>((done) => (endNow = done));
    let settle!: (end: ClaudeCodeSignInEnd) => void;
    const ended = new Promise<ClaudeCodeSignInEnd>((done) => (settle = done));
    const attempt: Attempt = { stamp, ended, over: null, overNow, endNow, child: null };
    this.attempt = attempt;
    void this.run(attempt, host, here, caller).then((end) => {
      this.attempt = null;
      settle(end);
    });
    return ended;
  }

  /** Cancel, from the app's own page: the attempt going on the gateway `stamp` names ends. */
  cancel(stamp: GatewayStamp, caller: () => boolean): void {
    const attempt = this.attempt;
    if (attempt && caller() && sameStamp(attempt.stamp, stamp))
      this.end(attempt, { ended: "cancelled" });
  }

  /** Whether a sign-in it started is still running. */
  left(): number {
    return this.attempt?.child?.running() ? 1 : 0;
  }

  /** From now on none starts; one going ends, and this settles once its program has ended. */
  async stopAndWait(): Promise<void> {
    this.stopped = true;
    const attempt = this.attempt;
    if (!attempt) return;
    this.end(attempt, { ended: "stopped" });
    await attempt.ended;
  }

  private end(attempt: Attempt, end: ClaudeCodeSignInEnd): void {
    if (attempt.over) return;
    attempt.over = end;
    attempt.endNow();
  }

  private async run(
    attempt: Attempt,
    host: ClaudeCodeSignInHost,
    here: () => boolean,
    caller: () => boolean,
  ): Promise<ClaudeCodeSignInEnd> {
    const find = host.find!;
    const sleep = host.sleep ?? sleepFor;
    const now = host.now ?? Date.now;
    try {
      // The look and the start in one turn of the queue: no other look runs between them.
      const child = await host.looks.run(async () => {
        const found = await find().catch(() => null);
        // Right before the start, with no wait after it: still this page and gateway, nothing
        // ended it, and the look just made found this very install signed out.
        if (attempt.over || !here() || found?.check.status !== "signed-out" || !found.signIn)
          return null;
        return host.start(found.signIn);
      });
      if (!child) return attempt.over ?? { ended: "not-started" };
      attempt.child = child;
      const deadline = now() + SIGN_IN_LIMIT_MS;
      let exited = false;
      const exit = child.exited.then(() => void (exited = true));
      // The wait goes on through a reconnect of the same gateway (its name not read yet), and ends
      // when the page goes or another gateway is named.
      const waiting = () => {
        const connection = host.client.state.connection;
        return (
          caller() &&
          connection.target === attempt.stamp.target &&
          (connection.gatewayId === null || connection.gatewayId === attempt.stamp.gatewayId)
        );
      };
      for (;;) {
        // Between looks: five seconds, or less when it ends, the program does or the time is up.
        if (!exited)
          await Promise.race([
            sleep(Math.max(0, Math.min(SIGN_IN_LOOK_MS, deadline - now()))),
            attempt.overNow,
            exit,
          ]);
        if (attempt.over) return attempt.over;
        if (!waiting()) return { ended: "stopped" };
        // Once after the program has ended, and then no more.
        const last = exited || now() >= deadline;
        const found = await host.looks.run(find).catch(() => null);
        // Over meanwhile: this look is too late to say anything.
        if (attempt.over) return attempt.over;
        if (!waiting()) return { ended: "stopped" };
        const status = found?.check.status ?? "unknown";
        if (status === "plan") return { ended: "found" };
        if (status !== "signed-out" && status !== "unknown") return { ended: "changed" };
        if (last) return { ended: "unfinished" };
      }
    } catch {
      return attempt.over ?? { ended: "not-started" };
    } finally {
      // Ended here, by its own handle, however the wait ended.
      await attempt.child?.end();
    }
  }
}

/** Sign in and its Cancel, for the page `caller` says is still the app's own. */
export function answerClaudeCodeSignIn(
  command: ClaudeCodeSignInCommand,
  signIns: ClaudeCodeSignIns,
  host: ClaudeCodeSignInHost,
  caller: () => boolean,
): Promise<ClaudeCodeSignInEnd | void> {
  if (command.type === "cancelClaudeCodeSignIn")
    return Promise.resolve(signIns.cancel(command.stamp, caller));
  return signIns.signIn(command.stamp, host, caller);
}
