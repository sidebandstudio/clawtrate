// T3 Code's sign-in window, run by the engine for the gateway connection (`t3-code.ts` has the
// steps). A press opens it; from then on the waiting, the asking again, the bound and the
// switch-off run here, whether or not Settings is shown. The link lives only in the attempt, which
// lives only for the window and the connection it was opened on: no attempt survives a connect,
// and every connect switches off a window the gateway still records, whatever its age. The state
// (`ClawtrateState.t3Code`) is what the gateway holds, read again when its settings change.

import {
  atT3sOwnPort,
  connectT3Code,
  disconnectT3Code,
  loadT3Code,
  markT3Window,
  proveT3SignIn,
  readLogin,
  sameAttempt,
  shownAddress,
  strayWindow,
  switchT3Code,
  t3Address,
  t3AddressAway,
  t3LinkAt,
  t3McpAddress,
  t3Planned,
  T3_SERVER,
  T3_WINDOW_MS,
  type T3Attempt,
  type T3CodeView,
  type T3Gateway,
  type T3Outcome,
  type T3Request,
} from "./t3-code.ts";
import { MAX_ERROR_JSON_CHARS } from "./state-bounds.ts";
import type { GatewayStamp } from "./types.ts";

/** What Settings shows of T3 Code, kept by the engine. */
export type T3CodeState = {
  /** What the gateway holds, as last read on this connection; null before the first read. */
  view: T3CodeView | null;
  /** Why the last read failed, until a read succeeds. */
  readFailed: string | null;
  /** This run of the app has a sign-in window open on this gateway. */
  waiting: boolean;
  /** How this run's last attempt ended, when it ended without a sign-in. */
  ended: "not-completed" | "unreachable" | null;
  /**
   * The address for the person to correct in the field: one an attempt couldn't reach T3 Code at;
   * on a gateway not known to be on this computer, after any press that didn't connect.
   */
  tried: string | null;
  /** This run's last press was on a gateway not known to be on this computer. */
  away: boolean;
  /**
   * Where a press with nothing typed goes, as the press chooses it (`t3Planned`), from the last
   * read; null when the person has to give an address.
   */
  planned: string | null;
  /**
   * The address the open window's sign-in started at, once the gateway gave its link: the one this
   * attempt sent. Null before, and once the attempt or the connection ends.
   */
  started: string | null;
};

export const initialT3Code: T3CodeState = {
  view: null,
  readFailed: null,
  waiting: false,
  ended: null,
  tried: null,
  away: false,
  planned: null,
  started: null,
};

export type T3StartAnswer =
  /** The link to open in the person's browser, once; the engine keeps it only for the window. */
  | {
      status: "link";
      link: string;
      /** The address this attempt chose and asked the gateway at: the link is for it. */
      url: string;
    }
  /** The attempt ended at once; the state says how. */
  | { status: "ended" }
  /** Saving the address or recording the window didn't go through: nothing more was sent. */
  | { status: "stopped"; outcome: T3Outcome };

/** How often an open window asks whether its link was used, and looks at the clock for its bound. */
export const T3_CHECK_MS = 3_000;

/** How many of the watch's ticks a window's switch-off is asked for before it is left on: a minute. */
const CLOSE_TICKS = 20;
/** The longest leaving a gateway waits for its window to be shut there. */
export const T3_LEAVE_MS = 5_000;

export type T3Timers = {
  after: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const realTimers: T3Timers = {
  after: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The host listening on this computer for the browser's return to a gateway on another computer:
 * on the loopback port of `returnTo`, for the one request on its path that carries the attempt's
 * `state`, until `signal` aborts. The address the browser came back to, whole, or null when none
 * came.
 */
export type T3CatchReturn = (
  returnTo: string,
  state: string,
  signal: AbortSignal,
) => Promise<{ taken: true } | { listening: true; returned: Promise<string | null> }>;

export type T3EngineDeps = {
  get: () => T3CodeState;
  set: (next: T3CodeState) => void;
  /** A read on the connection as it is now. */
  request: T3Request;
  /** Guarded access for a step: bound to a screen's stamp, or to the connection as it is (null). */
  gateway: (what: string, stamp: GatewayStamp | null) => Promise<T3Gateway>;
  /** This connection may write to the gateway's settings (admin, and a host that writes). */
  canWrite: () => boolean;
  /** The gateway has the sign-in by link (OpenClaw 2026.12.1). */
  linkSignIn: () => boolean;
  /** A development build: T3 Code's own port on this machine is never used. */
  devBuild?: () => boolean;
  /**
   * The gateway is known to run on this computer (a loopback address, or local connect's proved
   * route). Unknown is another computer.
   */
  local?: () => boolean;
  /** The host this app reaches the gateway at, for T3 Code published beside it. */
  gatewayHost?: () => string;
  /** The address the host offers for T3 Code on the gateway's own computer (`HostInfo.t3CodeAddress`). */
  offered?: () => string | null;
  /** How the host catches the browser's return here, when it can (the desktop app). */
  catchReturn?: () => T3CatchReturn | undefined;
  now?: () => number;
  timers?: T3Timers;
};

type Marks = { windowAt: null; signedInAt?: number };

/** A window being shut: asked for at each of the watch's ticks until a read shows it off. */
type Closing = {
  marks: Marks;
  /** Once the window is shut, or left on: with the last answer the gateway gave. */
  after: ((last: T3Outcome | null, off: boolean) => void) | undefined;
  ticks: number;
  asking: Promise<T3Outcome> | null;
  last: T3Outcome | null;
  done: Promise<void>;
  settle: () => void;
};

type Live = T3Attempt & {
  /** On a gateway not known to be here: what the field holds if this press doesn't connect. */
  retry: string | null;
  /** The link to open; null until the gateway gives it. */
  link: string | null;
  gateway: T3Gateway;
  poll: unknown;
  bound: unknown;
  /** How long the watch has ticked: the bound, whatever the clock says. */
  ticked: number;
  /** Ends this computer's listening for the return, for a gateway on another computer. */
  listening: AbortController | null;
  /** An ask, or the return's answer, is in flight for this attempt. */
  checking: boolean;
  closing: Closing | null;
};

const said = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_JSON_CHARS);

export class T3SignInEngine {
  /** The one open window of this run: its link, its bound and the entry it started on. */
  private live: Live | null = null;
  /** A press under way, from its first line: a second press meanwhile gets its answer. */
  private starting: Promise<T3StartAnswer> | null = null;
  private rereading: Promise<unknown> | null = null;
  private rereadAgain = false;
  private readonly deps: T3EngineDeps;
  private readonly now: () => number;
  private readonly timers: T3Timers;

  constructor(deps: T3EngineDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.timers = deps.timers ?? realTimers;
  }

  private patch(next: Partial<T3CodeState>): void {
    this.deps.set({ ...this.deps.get(), ...next });
  }

  private show(view: T3CodeView | null | undefined): void {
    if (view) this.patch(this.shown(view));
  }

  /** A view as the state holds it, with where a press with nothing typed would go. */
  private shown(read: T3CodeView): { view: T3CodeView; readFailed: null; planned: string | null } {
    const view = { ...read, linkSignIn: this.deps.linkSignIn() };
    const planned = t3Planned(
      view,
      this.deps.offered?.() ?? null,
      this.deps.local?.() ?? false,
      this.deps.gatewayHost?.() ?? "",
    );
    return { view, readFailed: null, planned };
  }

  /** What the gateway holds now; the state shows it, or why it couldn't be read. */
  async read(): Promise<T3CodeView> {
    try {
      const shown = this.shown(await loadT3Code(this.deps.request));
      this.patch(shown);
      return shown.view;
    } catch (error) {
      this.patch({ readFailed: said(error) });
      throw error;
    }
  }

  /** The gateway's settings changed: what is shown is read again, one read at a time. */
  configChanged(): void {
    if (this.deps.get().view === null && !this.live) return;
    if (this.rereading) {
      this.rereadAgain = true;
      return;
    }
    this.rereading = this.read()
      .catch(() => {})
      .finally(() => {
        this.rereading = null;
        if (this.rereadAgain) {
          this.rereadAgain = false;
          this.configChanged();
        }
      });
  }

  /**
   * Every connect, before anything is shown: no attempt survives it, and a window the gateway
   * still records is switched off, whatever its age. A switch-off that doesn't go through is
   * tried again at the next connect; meanwhile the state says it is on for every bot.
   */
  async connected(): Promise<void> {
    this.drop();
    this.deps.set(initialT3Code);
    if (!this.deps.linkSignIn() || !this.deps.canWrite()) return;
    const view = await this.read().catch(() => null);
    if (!view || !strayWindow(view)) return;
    try {
      const gateway = await this.deps.gateway("Switching T3 Code off", null);
      await this.close(gateway, { windowAt: null });
    } catch {
      await this.read().catch(() => {});
    }
  }

  /**
   * The connection is about to be closed or replaced (another gateway, setting up again, Reconnect,
   * Disconnect, Suspend): a window held is shut on its gateway first, waiting `T3_LEAVE_MS` at
   * most. One not shut by then is left to the next connect to that gateway. Never fails.
   */
  async leaving(): Promise<void> {
    const live = this.live;
    if (!live) return;
    let timer: unknown = null;
    try {
      const asked = this.shut(live, { windowAt: null });
      await Promise.race([
        live.closing!.done,
        // The connection already gone: nothing more can be asked on it.
        asked.then(
          () => new Promise<void>(() => {}),
          (error: unknown) =>
            live.gateway.stopped?.(error) ? undefined : new Promise<void>(() => {}),
        ),
        new Promise<void>((resolve) => (timer = this.timers.after(resolve, T3_LEAVE_MS))),
      ]);
      if (this.live === live) this.drop();
    } catch {
      // Leaving goes on: what is left is the next connect's.
    } finally {
      this.timers.clear(timer);
    }
  }

  /**
   * The person's press: the address saved, the window recorded, then opened, then the link. One
   * at a time. `remembered`: the address is the one saved or offered, not one the person gave for
   * this press.
   */
  start(address: string, stamp: GatewayStamp, remembered = false): Promise<T3StartAnswer> {
    this.starting ??= this.press(address, stamp, remembered).finally(() => (this.starting = null));
    return this.starting;
  }

  private async press(
    address: string,
    stamp: GatewayStamp,
    remembered: boolean,
  ): Promise<T3StartAnswer> {
    const held = this.live;
    if (held)
      return held.link && !held.closing
        ? { status: "link", link: held.link, url: held.url }
        : { status: "ended" };
    const checked = t3Address(address);
    if ("problem" in checked)
      return {
        status: "stopped",
        outcome: { status: "refused", reason: "address", problem: checked.problem },
      };
    if (this.deps.devBuild?.() && atT3sOwnPort(checked.url))
      return {
        status: "stopped",
        outcome: { status: "refused", reason: "address", problem: "own-port" },
      };
    // A gateway not known to be on this computer: its loopback isn't this computer's, so one
    // address is chosen before anything is written (`t3AddressAway`), and only a link a browser
    // here can follow is opened (`t3LinkAt`).
    const away = !(this.deps.local?.() ?? false);
    this.patch({ ended: null, tried: null, away });
    const gateway = await this.deps.gateway("Connecting T3 Code", stamp);
    let view = await loadT3Code(gateway.request);
    const choice = away
      ? t3AddressAway(
          remembered ? null : checked.url,
          view.entry === "ours" && view.signedInAt !== null ? view.url : null,
          this.deps.gatewayHost?.() ?? "",
        )
      : { url: t3McpAddress(checked.url), inferred: false, retry: null };
    if (!choice) {
      this.patch({ tried: "" });
      return { status: "ended" };
    }
    const chosen = choice.url;
    // The field shows at once only when no window is held; otherwise once it is shut.
    const stop = (outcome: T3Outcome, held = false): T3StartAnswer => {
      if ("view" in outcome) this.show(outcome.view);
      if (!held && choice.retry !== null) this.patch({ tried: choice.retry });
      return { status: "stopped", outcome };
    };
    if (view.entry === "theirs") return stop({ status: "refused", reason: "theirs" });
    // Another address than the one saved: the saved entry is taken out, switched off, first.
    if (view.entry === "ours" && view.url !== shownAddress(chosen)) {
      if (view.on) {
        const off = await switchT3Code(gateway, false, { windowAt: null });
        if (off.status !== "done") return stop(off);
      }
      const removed = await disconnectT3Code(gateway);
      if (removed.status !== "done") return stop(removed);
      view = removed.view;
    }
    if (view.entry === "none") {
      const saved = await connectT3Code(gateway, chosen);
      if (saved.status !== "done") return stop(saved);
    }
    const attempt: T3Attempt = { url: chosen, windowAt: this.now() };
    const marked = await markT3Window(gateway, attempt.windowAt);
    if (marked.status !== "done") return stop(marked);
    // Held from its record: from here a switch, the bound and Cancel shut the window.
    const live: Live = {
      ...attempt,
      retry: choice.retry,
      link: null,
      gateway,
      listening: null,
      checking: false,
      poll: null,
      bound: null,
      ticked: 0,
      closing: null,
    };
    this.live = live;
    this.watch(live);
    this.patch({ waiting: true, started: null });
    const shutMeanwhile = () => this.live !== live || live.closing !== null;
    const opened = await switchT3Code(gateway, true, {}, (seen) => sameAttempt(seen, attempt));
    if (shutMeanwhile()) return { status: "ended" };
    if (opened.status !== "done") {
      // Whatever went on goes off again; the window recorded goes with it.
      await this.shut(live, { windowAt: null }, this.fieldOnceShut(live)).catch(() => {});
      return stop(opened, true);
    }
    this.show(opened.view);
    let login: ReturnType<typeof readLogin>;
    try {
      login = readLogin(await gateway.request("mcp.authLogin", { serverName: T3_SERVER }));
    } catch (error) {
      if (gateway.stopped?.(error)) throw error;
      login = null;
    }
    if (shutMeanwhile()) return { status: "ended" };
    if (away && login && "link" in login && !t3LinkAt(login.link, chosen, choice.inferred))
      login = null;
    if (login === null && away) {
      // "Type it" only once a read shows the window shut: until then it reads as being shut.
      await this.shut(live, { windowAt: null }, (_last, off) => {
        if (off) this.patch({ ended: "unreachable", tried: choice.retry });
      });
      return { status: "ended" };
    }
    if (login === null) {
      await this.shut(live, { windowAt: null });
      this.patch({ ended: "unreachable", tried: checked.url });
      return { status: "ended" };
    }
    if ("authorized" in login) {
      // No new sign-in happened: the receipt keeps its earlier time.
      await this.shut(live, { windowAt: null });
      return { status: "ended" };
    }
    // A gateway on another computer: the browser can't reach its loopback callback, so this
    // computer listens on that port for the return and hands it to the gateway. When the port
    // can't be had here (a gateway on this computer reached by another name holds it), the
    // attempt goes on as on the same computer: asked again, and the proof decides.
    const catcher = this.deps.catchReturn?.();
    let listening: AbortController | null = null;
    let returned: Promise<string | null> | null = null;
    if (login.returnTo && login.state && catcher && away) {
      listening = new AbortController();
      const caught = await catcher(login.returnTo, login.state, listening.signal);
      if ("taken" in caught) listening = null;
      else returned = caught.returned;
    }
    if (shutMeanwhile()) {
      listening?.abort();
      return { status: "ended" };
    }
    live.link = login.link;
    live.listening = listening;
    this.patch({ started: live.url });
    if (returned) void returned.then((callbackUrl) => this.returned(live, callbackUrl));
    else this.tick(live);
    return { status: "link", link: login.link, url: chosen };
  }

  /**
   * Whether the window's link was used: asked on the engine's own timer and when the app comes
   * back to the front. The same link is still waiting; another one says the browser's return was
   * used, and the proof decides. Nothing is asked once the window has reached its bound.
   */
  async check(): Promise<void> {
    const live = this.live;
    if (!live || live.closing || live.link === null) return;
    if (this.over(live)) return this.finish(live, "timed-out").catch(() => {});
    if (live.checking) return;
    live.checking = true;
    try {
      // A return this computer listens for answers for itself: nothing is asked meanwhile.
      if (live.listening) return;
      let login: ReturnType<typeof readLogin>;
      try {
        login = readLogin(await live.gateway.request("mcp.authLogin", { serverName: T3_SERVER }));
      } catch (error) {
        if (live.gateway.stopped?.(error)) throw error;
        return; // asked again at the next tick; the bound ends it
      }
      if (this.live !== live || login === null) return;
      if ("link" in login && login.link === live.link) return;
      if ("authorized" in login) return await this.finish(live, "authorized");
      // The extra link that last ask made is left to expire on the gateway.
      const proved = await proveT3SignIn(live.gateway);
      // After every wait, only the attempt still current acts: Cancel and a new Connect meanwhile
      // leave this one's answer unused.
      if (this.live !== live) return;
      await this.finish(live, proved ? "proved" : "not-completed");
    } catch {
      // The connection changed under the step: the window stays held, for the watch, a switch
      // away or the next connect to shut.
    } finally {
      live.checking = false;
    }
  }

  /**
   * The browser came back to this computer: its whole address goes to the gateway, which finishes
   * the sign-in and says so for certain. Nothing is asked again.
   */
  private async returned(live: Live, callbackUrl: string | null): Promise<void> {
    if (this.live !== live || live.closing || callbackUrl === null) return;
    live.checking = true;
    try {
      const answer = await live.gateway
        .request("mcp.authLogin", { serverName: T3_SERVER, callbackUrl })
        .then(
          (out) => (out as { status?: unknown } | null)?.status,
          (error: unknown) => {
            if (live.gateway.stopped?.(error)) throw error;
            return null;
          },
        );
      if (this.live !== live) return;
      await this.finish(live, answer === "authorized" ? "proved" : "not-completed");
    } catch {
      // As `check`: the window stays held.
    } finally {
      live.checking = false;
    }
  }

  /**
   * How far the window is: by the clock from its time in the receipt, or by the watch's ticks,
   * whichever is further. A sleep, which holds timers back, is caught by the clock; a clock set
   * back can't stretch the bound.
   */
  private elapsed(live: Live): number {
    return Math.max(this.now() - live.windowAt, live.ticked);
  }

  private over(live: Live): boolean {
    return this.elapsed(live) >= T3_WINDOW_MS;
  }

  /**
   * The watch, from the window's record until it is shut: at least every `T3_CHECK_MS` it closes a
   * window past its bound, whatever ask or answer is still in flight, and asks again for the
   * switch-off of one closing, for `CLOSE_TICKS` ticks; after that what the gateway holds is shown,
   * on for every bot, with Turn off.
   */
  private watch(live: Live): void {
    const ms = live.closing
      ? T3_CHECK_MS
      : Math.min(Math.max(T3_WINDOW_MS - this.elapsed(live), 0), T3_CHECK_MS);
    live.bound = this.timers.after(() => {
      if (this.live !== live) return;
      live.ticked += ms;
      const closing = live.closing;
      if (closing && ++closing.ticks >= CLOSE_TICKS) {
        this.shutDone(live, false);
        void this.read().catch(() => {});
        return;
      }
      if (closing) void this.ask(live).catch(() => {});
      else if (this.over(live)) void this.finish(live, "timed-out").catch(() => {});
      this.watch(live);
    }, ms);
  }

  /** The next ask, `T3_CHECK_MS` after the last one ended, while the window is open. */
  private tick(live: Live): void {
    live.poll = this.timers.after(() => {
      void this.check().then(() => {
        if (this.live === live && !live.closing) this.tick(live);
      });
    }, T3_CHECK_MS);
  }

  /**
   * Cancel, or Turn off: the server switched off, read back. Nothing changes until the gateway
   * has admitted the call. Cancel shuts this attempt's entry only, held until a read shows it off;
   * Turn off, with no window held, asks once.
   */
  async end(stamp: GatewayStamp): Promise<T3Outcome> {
    const gateway = await this.deps.gateway("Switching T3 Code off", stamp);
    this.patch({ ended: null, tried: null });
    if (this.live) return this.shut(this.live, { windowAt: null }, this.fieldOnceShut(this.live));
    return this.close(gateway, { windowAt: null });
  }

  /** Disconnect: exactly Clawtrate's entry taken out, then its receipt; read back. As `end`. */
  async disconnect(stamp: GatewayStamp): Promise<T3Outcome> {
    const gateway = await this.deps.gateway("Disconnecting T3 Code", stamp);
    this.drop();
    this.patch({ ended: null, tried: null });
    const outcome = await disconnectT3Code(gateway);
    if ("view" in outcome) this.show(outcome.view);
    else await this.read().catch(() => {});
    return outcome;
  }

  private async finish(
    live: Live,
    how: "proved" | "not-completed" | "authorized" | "timed-out",
  ): Promise<void> {
    // An attempt that is no longer current ends nothing: not another attempt's timers, nor its window.
    if (this.live !== live || live.closing) return;
    // Only a used return followed by a passed proof stamps a new time; and only on the entry
    // this attempt started on.
    const marks =
      how === "proved" ? { windowAt: null, signedInAt: this.now() } : { windowAt: null };
    await this.shut(live, marks, (last, off) => {
      const connected = how === "proved" && last?.status === "done";
      this.patch({
        ended:
          last?.status === "changed" || connected || how === "authorized" ? null : "not-completed",
        ...(connected || live.retry === null || !off ? {} : { tried: live.retry }),
      });
    });
  }

  /**
   * The window shut: its switch-off asked for on this attempt's entry only, and the window held
   * until a read shows it off or shows the entry is no longer this attempt's. The watch asks again
   * at its ticks. The answer is the first ask's.
   */
  private shut(live: Live, marks: Marks, after?: Closing["after"]): Promise<T3Outcome> {
    if (!live.closing) {
      let settle = () => {};
      const done = new Promise<void>((resolve) => (settle = resolve));
      live.closing = { marks, after, ticks: 0, asking: null, last: null, done, settle };
      this.timers.clear(live.poll);
      live.listening?.abort();
    }
    return this.ask(live);
  }

  /** One ask for a closing window's switch-off; one at a time. */
  private ask(live: Live): Promise<T3Outcome> {
    const closing = live.closing!;
    closing.asking ??= this.close(live.gateway, closing.marks, live)
      .then((outcome) => {
        const view = "view" in outcome ? outcome.view : null;
        if (this.live === live) closing.last = outcome;
        if (this.live === live && view && !(view.on && sameAttempt(view, live)))
          this.shutDone(live, true);
        return outcome;
      })
      .finally(() => (closing.asking = null));
    return closing.asking;
  }

  /** The window is shut (`off`: a read showed it), or left on: it is no longer held. */
  private shutDone(live: Live, off: boolean): void {
    const closing = live.closing!;
    this.drop();
    closing.after?.(closing.last, off);
  }

  /** On a gateway not known to be here: once a read shows the window shut, the field. */
  private fieldOnceShut(live: Live): Closing["after"] {
    return (_last, off) => {
      if (off && live.retry !== null) this.patch({ tried: live.retry });
    };
  }

  /** Switch off, on `attempt`'s entry only when given; what is shown is what the gateway holds. */
  private async close(gateway: T3Gateway, marks: Marks, attempt?: T3Attempt): Promise<T3Outcome> {
    const outcome = await switchT3Code(
      gateway,
      false,
      marks,
      attempt ? (seen) => sameAttempt(seen, attempt) : undefined,
    );
    if ("view" in outcome && outcome.view) this.show(outcome.view);
    else await this.read().catch(() => {});
    return outcome;
  }

  /** The attempt ends here: its timers stop, its link is dropped, and leaving waits no more. */
  private drop(): void {
    const live = this.live;
    if (!live) return;
    this.live = null;
    this.timers.clear(live.poll);
    this.timers.clear(live.bound);
    live.listening?.abort();
    live.closing?.settle();
    this.patch({ waiting: false, started: null });
  }
}
