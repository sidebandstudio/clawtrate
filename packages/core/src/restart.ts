// A gateway restart, while it plausibly lasts (#913). OpenClaw 2026.10.6 and 2026.11.10 both
// broadcast `shutdown` to every connection, whatever its scopes, as they begin to close:
// `{reason, restartExpectedMs: 1500}` when the process restarts, `{reason}` alone when it stops
// (`resolveGatewayShutdownNotice`, `server-shutdown`; the close's caller, `run` in each build).
// Then every socket closes with 1012 "service restart", on a stop as on a restart, so the code
// says nothing. `restartExpectedMs` is the gateway's guess for a bare process, far below what a
// restart takes, so it is not the wait. A config write whose answer says it restarts the
// gateway (`sentinel.payload.stats.requiresRestart`) is a restart this app asked for; the
// gateway may first wait up to five minutes for running work, still connected.
//
// The fact lives beside the connection's status, never in it: `ConnectionState.restart` is set
// from the announcement, or from a drop soon after a restart this app asked for, and goes at the
// next hello, when the wait runs out (by the wall clock), when the gateway says it stops, when a
// reconnect is refused, when the connection stops or is pointed elsewhere. A client that doesn't
// read it sees the connection exactly as before.

import { asRecord } from "./mapping.ts";

export type ConnectionRestart = {
  /** `asked`: a write of this app's said it restarts the gateway; `announced`: the gateway said. */
  cause: "asked" | "announced";
  /** Epoch ms of the first sign: the gateway's announcement, or the drop after an ask. */
  since: number;
  /** Epoch ms when the wait ends: past it the connection reads as lost, as any other. */
  until: number;
};

/**
 * How long a restart plausibly takes, from its first sign to the connection being back. A
 * gateway on macOS can be silent for well over a minute after its announcement while it closes
 * its skill watchers, with its event loop blocked; `docs/decisions.md`, "A restarting gateway",
 * has the measurements behind it. One bound.
 */
export const RESTART_WAIT_MS = 180_000;

/**
 * How long after a write that restarts the gateway an announcement of a restart is that write's
 * (`cause: "asked"`): OpenClaw waits for running work up to `DEFAULT_RESTART_DEFERRAL_TIMEOUT_MS`,
 * 300 s, on both versions (`restart-budget`), still connected, with a minute's margin.
 */
export const RESTART_ASK_MS = 360_000;

/**
 * How long after a write that restarts the gateway a drop the gateway didn't announce is still
 * that restart. Both versions closed 2.2 to 3.4 s after the write's answer on development
 * gateways under load, and announce every restart 14 to 90 ms before they close; a restart that
 * first waits for running work announces itself too. A later unannounced drop is a stop, a crash
 * or the network, and is shown as any other.
 */
export const RESTART_DROP_MS = 15_000;

/**
 * How often a wait looks at the wall clock. The deadline is an epoch time, but a timer's clock
 * stops while a Linux host sleeps: a host that slept past the deadline reads it within this long
 * of waking, and at the first change of the connection before that.
 */
export const RESTART_CHECK_MS = 5_000;

/** Whether a `shutdown` event announces a restart: its `restartExpectedMs` is a number. */
export function announcesRestart(payload: unknown): boolean {
  const expected = asRecord(payload)?.restartExpectedMs;
  return typeof expected === "number" && Number.isFinite(expected);
}

/** Whether a gateway's answer to `method` says it restarts the gateway. */
export function answerRestarts(method: string, answer: unknown): boolean {
  if (method !== "config.patch" && method !== "config.apply") return false;
  const sentinel = asRecord(asRecord(answer)?.sentinel);
  return asRecord(asRecord(sentinel?.payload)?.stats)?.requiresRestart === true;
}

type RestartContext = {
  now: () => number;
  /** The fact as it is published now. */
  current: () => ConnectionRestart | null;
  publish: (restart: ConnectionRestart | null) => void;
  /** `RESTART_WAIT_MS` unless a test shortens it. */
  waitMs: () => number;
};

/** The restart fact of one client's connection, and the ask that may lead to it. */
export class RestartWatch {
  private askedAt: number | null = null;
  /** A wait was started on this connection: none starts again before the next hello. */
  private waited = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  private readonly ctx: RestartContext;

  constructor(ctx: RestartContext) {
    this.ctx = ctx;
  }

  /** A write of this app's was answered: the gateway restarts to apply it. */
  asked(): void {
    this.askedAt = this.ctx.now();
  }

  /** The gateway announced a restart on the open connection. */
  announced(): void {
    this.begin(this.askedWithin(RESTART_ASK_MS) ? "asked" : "announced");
  }

  /** The gateway said it stops (`shutdown` without `restartExpectedMs`): never a restart. */
  stopped(): void {
    this.askedAt = null;
    this.clear();
  }

  /** The connection dropped: a restart only soon after a write of this app's asked for one. */
  dropped(): void {
    if (this.askedWithin(RESTART_DROP_MS)) this.begin("asked");
    else this.askedAt = null;
  }

  /** A hello, a stop, a refused reconnect, or the host pointed elsewhere: nothing carries over. */
  end(): void {
    this.askedAt = null;
    this.waited = false;
    this.stopTimer();
  }

  /** Whether the published wait is past its deadline by the wall clock; its timer stops if so. */
  lapsed(): boolean {
    const current = this.ctx.current();
    if (!current || this.ctx.now() < current.until) return false;
    this.stopTimer();
    return true;
  }

  private askedWithin(ms: number): boolean {
    return this.askedAt !== null && this.ctx.now() - this.askedAt <= ms;
  }

  /** The first sign starts the wait; a later one, before the next hello, doesn't extend it. */
  private begin(cause: ConnectionRestart["cause"]): void {
    this.askedAt = null;
    if (this.waited || this.ctx.current()) return;
    this.waited = true;
    const since = this.ctx.now();
    this.ctx.publish({ cause, since, until: since + this.ctx.waitMs() });
    this.check();
  }

  /** Looks at the wall clock again at most `RESTART_CHECK_MS` later, until the deadline. */
  private check(): void {
    this.stopTimer();
    const current = this.ctx.current();
    if (!current) return;
    const left = current.until - this.ctx.now();
    if (left <= 0) return this.ctx.publish(null);
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.check();
      },
      Math.min(left, RESTART_CHECK_MS),
    );
  }

  private clear(): void {
    this.stopTimer();
    if (this.ctx.current()) this.ctx.publish(null);
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
