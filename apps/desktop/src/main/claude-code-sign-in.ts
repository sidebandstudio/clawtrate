// Sign in to Claude Code on this Mac (#1657), answered on the desktop host. The page sends only its
// stamp: what starts is the host's own, the install its check has just found signed out, started
// with Claude Code's own `auth login` and nothing read of it (`claudeCodeSignInStarter`). One
// attempt at a time across every window, reserved before any wait; a press while one is going on
// the same gateway waits for that one and starts nothing, and a press on another gateway ends it
// and does nothing else: a fresh press starts its own. While a child it started hasn't been seen
// to exit, none other starts. The connection is watched: the proof, the gateway or the target
// gone, the attempt ends then, whatever a look is doing, and nothing brings it back. Every look at
// Claude Code goes through one queue (`ClaudeCodeLooks`), so no two run at once and none overlaps
// the start. Right before the start, with no wait after it, the page, the gateway's proof and the
// stamp are checked again, and the look just made must say signed out. The wait looks every five
// seconds, and once more when the program ends; the page, the proof and the stamp are checked again
// before each look starts and when it answers. It ends on the plan found, the program's end with no
// plan, the page or the proof or the gateway gone, and, at once whatever a look is doing, on
// Cancel, quit or ten minutes. However it ended, the program is ended by its own handle, and a
// look or an end that comes after that changes nothing.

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
import { STOP_GRACE_MS } from "../setup/programs.ts";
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
/**
 * When the wait is ended for its time: early enough that the child's end, asked to stop and then
 * killed after a grace each, is over by the ten minutes.
 */
export const SIGN_IN_DEADLINE_MS = SIGN_IN_LIMIT_MS - 2 * STOP_GRACE_MS;

/** The refusal of a look whose context went while it waited for its turn (F-681). */
export const LOOK_STALE = "The look was no longer wanted when its turn came.";

/** Every look at Claude Code, one at a time, in the order asked. */
export class ClaudeCodeLooks {
  private last: Promise<unknown> = Promise.resolve();

  /** `still`, asked when its turn comes: false, and `work` doesn't start (nothing is probed). */
  run<T>(work: () => Promise<T>, still?: () => boolean): Promise<T> {
    const next = this.last.then(() => {
      if (still && !still()) throw new Error(LOOK_STALE);
      return work();
    });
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
  /** Calls `listener` on every change of the client's state; the function it returns stops it. */
  watch: (listener: () => void) => () => void;
  /** The wait between looks. */
  sleep?: (ms: number) => Promise<void>;
  /** Calls `done` after `ms`, on its own clock; the function it returns clears it. */
  deadline?: (ms: number, done: () => void) => () => void;
};

type Attempt = {
  stamp: GatewayStamp;
  ended: Promise<ClaudeCodeSignInEnd>;
  /** Set once it is over, by whatever ended it: what it ends with. */
  over: ClaudeCodeSignInEnd | null;
  /** Cancelled, whenever: it answers so, even when Cancel came while it was ending otherwise. */
  cancelled: boolean;
  /** Settles when `over` is set: every wait of the attempt ends then. */
  overNow: Promise<typeof OVER>;
  endNow: () => void;
  child: ClaudeCodeSignInChild | null;
};

/** What a wait of an attempt answers once the attempt is over. */
const OVER = Symbol("over");

const sleepFor = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const deadlineFor = (ms: number, done: () => void) => {
  const timer = setTimeout(done, ms);
  return () => clearTimeout(timer);
};

/** The one sign-in this host may have going, across every window. */
export class ClaudeCodeSignIns {
  private attempt: Attempt | null = null;
  /** The child started last, until its own exit is seen: while it lives, none other starts. */
  private live: ClaudeCodeSignInChild | null = null;
  private stopped = false;

  /**
   * Sign in, for the page `caller` says is still the app's own, on the gateway `stamp` names, proved
   * on this Mac and connected now. A press while one is going on that gateway waits for that one;
   * one going on another gateway is ended first.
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
    const going = this.attempt;
    if (going) {
      if (sameStamp(going.stamp, stamp)) return going.ended;
      // Another gateway's: this press ends it, and that is all it does. Nothing waits to start
      // behind it, so there is nothing for a Cancel to withdraw; a fresh press starts its own.
      this.end(going, { ended: "stopped" });
      return Promise.resolve({ ended: "not-started" });
    }
    if (this.stopped) return Promise.resolve({ ended: "stopped" });
    // Reserved now, before any wait: a press after this one, from any window, finds it.
    let endNow = () => {};
    const overNow = new Promise<typeof OVER>((done) => (endNow = () => done(OVER)));
    let settle!: (end: ClaudeCodeSignInEnd) => void;
    const ended = new Promise<ClaudeCodeSignInEnd>((done) => (settle = done));
    const attempt: Attempt = {
      stamp,
      ended,
      over: null,
      cancelled: false,
      overNow,
      endNow,
      child: null,
    };
    this.attempt = attempt;
    void this.run(attempt, host, here).then((end) => {
      this.attempt = null;
      // Asked again once its program has ended, before any answer leaves: a Cancel that came
      // meanwhile wins, and a plan is said only for this page and gateway, proved, still.
      settle(
        attempt.cancelled
          ? { ended: "cancelled" }
          : (end.ended === "found" || end.ended === "changed") && !here()
            ? { ended: "stopped" }
            : end,
      );
    });
    return ended;
  }

  /** Cancel, from the app's own page: the attempt going on the gateway `stamp` names ends. */
  cancel(stamp: GatewayStamp, caller: () => boolean): void {
    const attempt = this.attempt;
    if (attempt && caller() && sameStamp(attempt.stamp, stamp)) {
      attempt.cancelled = true;
      this.end(attempt, { ended: "cancelled" });
    }
  }

  /** Whether a child it started is still running, as far as its own exit says. */
  left(): number {
    return this.live?.running() ? 1 : 0;
  }

  /** From now on none starts; one going ends, and this settles once its program has ended. */
  async stopAndWait(): Promise<void> {
    this.stopped = true;
    const attempt = this.attempt;
    if (attempt) {
      this.end(attempt, { ended: "stopped" });
      await attempt.ended;
    }
    await this.live?.end();
  }

  /** Over now: every wait of the attempt ends at once, and with it the wait, which ends its child. */
  private end(attempt: Attempt, end: ClaudeCodeSignInEnd): void {
    if (attempt.over) return;
    attempt.over = end;
    attempt.endNow();
  }

  /** The child is this host's until its own exit is seen. */
  private own(child: ClaudeCodeSignInChild): void {
    this.live = child;
    void child.exited.then(() => {
      if (this.live === child) this.live = null;
    });
  }

  private async run(
    attempt: Attempt,
    host: ClaudeCodeSignInHost,
    here: () => boolean,
  ): Promise<ClaudeCodeSignInEnd> {
    const find = host.find!;
    const sleep = host.sleep ?? sleepFor;
    // Still this attempt's to look for: not over, and the page, the proof and the gateway there.
    const going = () => attempt.over === null && here();
    // A look in its turn: skipped when the attempt is over or gone by the time its turn comes.
    const look = () => host.looks.run(async () => (going() ? find() : null)).catch(() => null);
    let clear = () => {};
    let unwatch = () => {};
    try {
      // The connection itself, watched: the proof, the gateway or the target gone, the attempt is
      // over at that moment, whatever a look is doing; a look that answers after, even once the same
      // gateway is back, finds it over.
      unwatch = host.watch(() => {
        if (!here()) this.end(attempt, { ended: "stopped" });
      });
      // The look and the start in one turn of the queue: no other look runs between them.
      const started = host.looks.run(async () => {
        if (!going()) return null;
        const found = await find().catch(() => null);
        // Right before the start, with no wait after it: still this page and gateway, nothing
        // ended it, no child of ours is alive, and the look just made found this very install
        // signed out.
        if (!going() || this.live || found?.check.status !== "signed-out" || !found.signIn)
          return null;
        const child = host.start(found.signIn);
        this.own(child);
        attempt.child = child;
        return child;
      });
      const child = await Promise.race([started, attempt.overNow]);
      if (child === OVER || child === null) return attempt.over ?? { ended: "not-started" };
      // Ten minutes on its own clock, whatever a look is doing, the child's end included.
      clear = (host.deadline ?? deadlineFor)(SIGN_IN_DEADLINE_MS, () =>
        this.end(attempt, { ended: "unfinished" }),
      );
      let exited = false;
      const exit = child.exited.then(() => void (exited = true));
      for (;;) {
        // Between looks: five seconds, or less when it is over or the program ends.
        if (!exited) await Promise.race([sleep(SIGN_IN_LOOK_MS), attempt.overNow, exit]);
        if (attempt.over) return attempt.over;
        if (!here()) return { ended: "stopped" };
        // Once after the program has ended, and then no more.
        const last = exited;
        const found = await Promise.race([look(), attempt.overNow]);
        // Over meanwhile: this look is too late to say anything.
        if (found === OVER || attempt.over) return attempt.over!;
        if (!here()) return { ended: "stopped" };
        const status = found?.check.status ?? "unknown";
        if (status === "plan") return { ended: "found" };
        if (status !== "signed-out" && status !== "unknown") return { ended: "changed" };
        if (last) return { ended: "unfinished" };
      }
    } catch {
      return attempt.over ?? { ended: "not-started" };
    } finally {
      unwatch();
      clear();
      // Over from here: a look still queued for it is skipped.
      attempt.over ??= { ended: "stopped" };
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
