// An engine's update that the app started on its computer over SSH (`update` in
// `@clawtrate/machines`), followed to its end as `engineUpdate` in the state. The command's answer and
// the engine's own connection each say a part, and either may be cut off, so it is kept for the
// machine and outlives both. It never says updated before the engine is back on another version, and
// while the engine isn't back it goes on looking.

import { LONG_RESTART_MS, RESTART_WAIT_MS, type EngineUpdateState } from "@clawtrate/core";

/**
 * With no answer from the command, how long the engine has to stay on another version before it
 * counts: past the time in which its update may still go back (`UPDATE_WAITS.settle`).
 */
export const STAYS_MS = 30_000;

/**
 * How long after one look whether an engine runs there the next one is (`stopped`). While they can't
 * tell, as for a computer that is off, each wait is twice the one before, up to the longest.
 */
export const LOOK_AGAIN_MS = 60_000;
export const LOOK_LONGEST_MS = 15 * 60_000;

/** The engine isn't back yet. Nothing is offered: its update may still be under way. */
const NOT_BACK: EngineUpdateState = {
  ...{ phase: "failed", reason: "not-running", asked: true },
  ssh: "ran",
};
/** Neither version came up there. The engine is still looked for: someone may start it. */
const DOWN: EngineUpdateState = { ...NOT_BACK, ssh: "down" };
const NO_ANSWER: EngineUpdateState = {
  ...{ phase: "failed", reason: "not-connected", asked: true },
  ssh: "no-answer",
};
const CUT_OFF: EngineUpdateState = {
  ...{ phase: "failed", reason: "failed", asked: true, cutOff: true },
  ssh: "ran",
};

/**
 * How the command ended: `state`, an end to show as it is, or what the engine's connection has yet
 * to show. `updated`: it is done, to that version. `down`: neither version came up. `cut`: no answer
 * came, and it may go on there. `not-run`: nothing was started, and the person is asked again.
 */
export type CommandEnd =
  | { state: EngineUpdateState }
  | { updated: string }
  | "down"
  | "cut"
  | "not-run";

export type UpdateOverSsh = {
  readonly state: EngineUpdateState;
  /** It ended, one way or another: it can be put away, or tried again. */
  readonly over: boolean;
  /** Neither version runs there and nothing is under way: the version to try again from. */
  readonly down: string | null;
  /** The engine's connection may have changed. */
  look(): void;
  /** Someone pressed for a try to reach it: the looks there go on, the next within a minute. */
  pressed(): void;
  stop(): void;
};

/**
 * The looks of one absence of the engine: how many in a row said that none runs, how long the next
 * wait is, and the wait now running; null during a look, and once SSH asked for a sign-in.
 */
type Looks = { stopped: number; next: number; waits: number | null };

export function updateOverSsh(options: {
  /** The version the engine ran. */
  from: string;
  /** Its restart waits for no bot. */
  stopsBots: boolean;
  /** Tried again with neither version running there. */
  down?: boolean;
  /** The version of the engine this app is connected to now; null while it isn't. */
  running(): string | null;
  /**
   * Looks over SSH whether its computer says that no engine runs there; false where it can't tell,
   * and "asks" where SSH asked for a sign-in: no other look goes before a press.
   * Asked only when the command was cut and the engine is away longer than a restart may take.
   */
  stopped(signal: AbortSignal): Promise<boolean | "asks">;
  /**
   * Runs the command; `signal` ends only this end of it. `begins`: the update itself starts now,
   * and none of it can be under way any more after `limit`.
   */
  command(signal: AbortSignal, begins: (limit: number) => void): Promise<CommandEnd>;
  changed(): void;
  /** It has nothing more to say: the engine's own state counts again. */
  left(): void;
}): UpdateOverSsh {
  const { from, stopsBots, running, stopped, command, changed, left } = options;
  const updating: EngineUpdateState = { phase: "updating", ...(stopsBots && { stopsBots }) };
  let state: EngineUpdateState = updating;
  let over = false;
  /** Neither version runs, as far as is known: until the engine is seen again. */
  let down = options.down ?? false;
  /** Until its update begins, a drop of the connection is not its restart. */
  let begun = false;
  let said: Exclude<CommandEnd, { state: unknown } | "not-run"> | null = null;
  /** The engine has been away as long as a restart may take. */
  let gone = false;
  let stayed = false;
  /** Nothing the command started can still be under way. */
  let late = false;
  const ending = new AbortController();
  type Timer = ReturnType<typeof setTimeout> | undefined;
  let limit: Timer;
  let away: Timer;
  let stays: Timer;
  let looks: Timer;
  let long: Timer;
  let looking: Looks | null = null;

  const show = (next: EngineUpdateState) => {
    if (next === state || (next.phase === state.phase && next.phase !== "failed")) return;
    clearTimeout(long);
    state = next;
    // Said again while it goes on, it stays as it is: how long it takes counts from the first time.
    if (next.phase === "restarting")
      long = setTimeout(() => {
        state = { phase: "restarting", long: true };
        changed();
      }, LONG_RESTART_MS);
    changed();
  };
  const stop = () => {
    over = true;
    ending.abort();
    for (const timer of [limit, away, stays, looks, long]) clearTimeout(timer);
  };
  /** Updated another way since: how this one ended is no longer so. A finished one is said once. */
  const past = () => {
    const version = running();
    const expected = state.phase === "updated" && !state.atNextStart ? state.to : from;
    return version !== null && version !== expected;
  };
  const end = (next: EngineUpdateState) => {
    stop();
    state = next;
    if (past()) left();
    else changed();
  };
  /** Neither version is up once two looks in a row say so: one alone may fall into a restart. */
  const lookThere = async (mine: Looks) => {
    mine.waits = null;
    const none = await stopped(ending.signal).catch(() => false);
    if (over || looking !== mine) return;
    mine.stopped = none === true ? mine.stopped + 1 : 0;
    if (mine.stopped === 2) return ended("down");
    if (none === "asks") return;
    if (none) mine.next = LOOK_AGAIN_MS;
    lookAfter(mine.next);
    if (!none) mine.next = Math.min(mine.next * 2, LOOK_LONGEST_MS);
  };
  const lookAfter = (wait: number) => {
    const mine = looking!;
    clearTimeout(looks);
    mine.waits = wait;
    looks = setTimeout(() => void lookThere(mine), wait);
  };
  const look = () => {
    const version = running();
    if (version !== null) down = false;
    if (over) {
      if (past()) left();
      return;
    }
    if (!begun) return;
    if (version !== null) {
      clearTimeout(away);
      away = undefined;
      clearTimeout(looks);
      looking = null;
    }
    if (version === null || version === from) {
      clearTimeout(stays);
      stays = undefined;
      stayed = false;
    }
    const updated = said !== null && typeof said === "object" ? said.updated : null;
    if (version === null) {
      // It didn't run before either, so that it is away is no restart until its update is done.
      if (down && said !== "down" && updated === null) return show(late ? DOWN : updating);
      away ??= setTimeout(() => {
        gone = true;
        look();
      }, RESTART_WAIT_MS);
      if (gone && said === "cut" && looking === null)
        void lookThere((looking = { stopped: 0, next: LOOK_AGAIN_MS, waits: null }));
      return show(said === "down" ? DOWN : gone ? NOT_BACK : { phase: "restarting" });
    }
    gone = false;
    if (version !== from) {
      if (updated !== null || stayed) return end({ phase: "updated", from, to: version });
      stays ??= setTimeout(() => {
        stayed = true;
        look();
      }, STAYS_MS);
      return show({ phase: "restarting" });
    }
    // Done, and still on the version it ran: no service runs it, so nothing restarted it.
    if (updated !== null) return end({ phase: "updated", from, to: updated, atNextStart: true });
    if (said === "down") return end({ phase: "rolled-back", version: from, ssh: "ran" });
    if (late) return end(CUT_OFF);
    show(updating);
  };
  const begins = (after: number) => {
    if (over) return;
    begun = true;
    limit = setTimeout(() => {
      late = true;
      look();
    }, after);
    look();
  };
  const ended = (answer: CommandEnd) => {
    if (over) return;
    if (answer === "not-run") {
      stop();
      return left();
    }
    if (typeof answer === "object" && "state" in answer) return end(answer.state);
    if (!begun) return end(NO_ANSWER);
    said = answer;
    down ||= answer === "down";
    look();
  };
  command(ending.signal, begins).then(ended, () => ended("cut"));
  return {
    get state() {
      return state;
    },
    get over() {
      return over;
    },
    get down() {
      return down && (over || state === DOWN) ? from : null;
    },
    look,
    pressed() {
      if (over || said !== "cut" || looking === null) return;
      // One due within a minute stays: pressing again and again never puts it off.
      if (looking.waits !== null && looking.waits <= LOOK_AGAIN_MS) return;
      looking = { ...looking, next: LOOK_AGAIN_MS };
      lookAfter(LOOK_AGAIN_MS);
    },
    stop,
  };
}
