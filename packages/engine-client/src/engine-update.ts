// The engine's own update from the app (`engine.update`, docs/engine-v2.md), followed across the
// restart it makes, as `engineUpdate` in the state. The whole flow is here, so the desktop app and
// the phone only read it and send its three commands.
import {
  LONG_RESTART_MS,
  RESTART_WAIT_MS,
  type ClawtrateState,
  type EngineUpdateFailure,
  type EngineUpdateState,
  type Store,
} from "@clawtrate/core";
import { roomSaid } from "@clawtrate/engine/update-words";
import type { Payload } from "@clawtrate/engine/wire";
import type { EngineClock } from "./clock.ts";
import { NotAvailable, OutcomeUnknownError } from "./errors.ts";
import { EngineRefusal } from "./requests.ts";

/** How long the engine's update waits for its bots before it restarts all the same (`update.ts`). */
export const TURNS_WAIT_MS = 10 * 60_000;
/**
 * While it waits for the bots, how long after the engine said turns run it asks again, though no
 * change of the tasks this client sees says they ended.
 */
export const WAIT_AGAIN_MS = 30_000;

export interface EngineUpdates {
  check(): void;
  /**
   * At once with `now`; else once no task is running, queued or waiting on the person. With `now`
   * while the engine's update waits for its bots, that wait ends.
   */
  update(now: boolean): void;
  /** Ends a wait, or clears a check's answer or the update's end; an update that is out stays. */
  dismiss(): void;
}

type Failed = Extract<EngineUpdateState, { phase: "failed" }>;

/** The engine's words this client shows as they are. */
const FAILURES: Record<EngineUpdateFailure, true> = {
  "not-packaged": true,
  "no-feed": true,
  "bad-signature": true,
  "bad-feed": true,
  "no-file": true,
  "not-newer": true,
  "bad-download": true,
  "bad-package": true,
  busy: true,
  root: true,
  "not-supported": true,
  "not-available": true,
  "not-allowed": true,
  "not-connected": true,
  "not-running": true,
  failed: true,
};

const UNEXPECTED: Failed = { phase: "failed", reason: "failed", detail: "unexpected" };

/** The engine's answer that it was not made. */
export const updateFailure = ({ reason, missing, room, inApp }: Payload): Failed => {
  switch (reason) {
    case "cut-off":
      return { phase: "failed", reason: "failed", cutOff: true };
    case "no-room": {
      const both = roomSaid(room);
      return {
        ...{ phase: "failed", reason: "failed", detail: reason },
        ...(typeof missing === "number" && missing > 0 && { missing }),
        ...(both && { room: both }),
      };
    }
    case "disk-full":
      return { phase: "failed", reason: "failed", detail: reason };
    case "not-packaged":
      return { phase: "failed", reason, ...(inApp === true && { detail: "in-app" }) };
    // The engine is there, as it answers: this is an earlier update, not this client's own wait.
    case "not-running":
      return { phase: "failed", reason, detail: "unfinished" };
    default:
      return typeof reason === "string" && Object.hasOwn(FAILURES, reason)
        ? { phase: "failed", reason: reason as EngineUpdateFailure }
        : UNEXPECTED;
  }
};

/** A call that did not answer: an engine from before it, a refusal, or no connection. */
const failureOf = (error: unknown): Failed => {
  if (error instanceof NotAvailable) return { phase: "failed", reason: "not-available" };
  if (!(error instanceof EngineRefusal)) return { phase: "failed", reason: "not-connected" };
  return error.reason === "not allowed" ? { phase: "failed", reason: "not-allowed" } : UNEXPECTED;
};

/** Whether the chats were read on the connection open now, not kept from an earlier one. */
export const chatsReadNow = ({ connection, discovery }: ClawtrateState): boolean => {
  const read = discovery.tasksRead;
  return (
    read !== null &&
    read.gatewayId === connection.gatewayId &&
    read.target === connection.target &&
    read.connectedAt === connection.connectedAt
  );
};

/** Whether a bot is at work: a restart now would stop it. */
export const botsAtWork = (state: ClawtrateState): boolean =>
  Object.values(state.tasksByBot).some((tasks) =>
    tasks.some(
      ({ status, teamHeld }) =>
        !teamHeld && (status === "running" || status === "queued" || status === "waiting"),
    ),
  );

export function createEngineUpdates(options: {
  store: Store<ClawtrateState>;
  call(kind: string, payload: Payload): Promise<unknown>;
  clock: EngineClock;
}): EngineUpdates & {
  /**
   * The engine welcomes this client, with the id of its start and its version: before the state
   * says it is connected, as a waiting update sends at that.
   */
  welcomed(startId: string, version: string): void;
  /** This client let go of the engine, and of the update with it: what it waits on is dropped. */
  forget(): void;
  /** Whether the engine's update waits for its bots, as each shell says (`updateWaits`). */
  waits(on: boolean): void;
} {
  const { store, call, clock } = options;
  /** Raised at each step: an answer or a timer of an earlier one is dropped. */
  let step = 0;
  let now = false;
  /** The engine's version and start when the update went. */
  let from = "";
  let sentTo: string | null = null;
  /** The start and the version of the engine that welcomed this client last. */
  let startId: string | null = null;
  let ran: string | null = null;
  let unwatch = (): void => {};
  let cancelTimer = (): void => {};
  let cancelLong = (): void => {};
  /** The update's call was cut off with the connection: a welcome then says how it went. */
  let dropped = false;
  /** Its wait to be back is over, and said so: one that comes back after all still says how it went. */
  let late = false;
  /** What the engine's last shell said: its update, from this device or another, waits for bots. */
  let engineWaits = false;

  const phase = () => store.get().engineUpdate?.phase;
  const waitsForBots = () => {
    const update = store.get().engineUpdate;
    return update?.phase === "updating" && update.waitsForBots === true;
  };
  const set = (next: EngineUpdateState | undefined) =>
    store.update((state) => {
      const { engineUpdate: _, ...rest } = state;
      return next === undefined ? rest : { ...rest, engineUpdate: next };
    });
  /** A new step: what waits for the one before stops. */
  const nextStep = () => {
    unwatch();
    cancelTimer();
    cancelLong();
    unwatch = cancelTimer = cancelLong = () => {};
    dropped = late = false;
    return ++step;
  };
  /**
   * The restart is next, or goes on. How long it takes counts from the first time this is said, and
   * here, so that a page opened later and another window say the same.
   */
  const restarting = () => {
    if (phase() === "restarting") return;
    const mine = step;
    set({ phase: "restarting" });
    cancelLong = clock.after(LONG_RESTART_MS, () => {
      if (mine === step && phase() === "restarting") set({ phase: "restarting", long: true });
    });
  };

  const shown = (answer: unknown): EngineUpdateState => {
    const said = (answer ?? {}) as Payload;
    const { result, current, newest, from: was, to } = said;
    if (result === "available" && typeof current === "string" && typeof newest === "string")
      return { phase: "available", current, newest };
    if (result === "current" && typeof current === "string") return { phase: "current", current };
    // The engine answered, so it was not restarted: the new version runs at its next start.
    if (result === "updated" && typeof was === "string" && typeof to === "string")
      return { phase: "updated", from: was, to, atNextStart: true };
    return updateFailure(said);
  };
  /** The answer to an update the person asked for, which a check's never is. */
  const asked = (state: EngineUpdateState): EngineUpdateState =>
    state.phase === "current" || state.phase === "failed" ? { ...state, asked: true } : state;

  /**
   * Sends the update once no bot this client sees is at work. After the engine said turns run, it
   * asks again only once bots it sees were at work and finished, or `WAIT_AGAIN_MS` later: never at
   * each change while the engine sees work this client does not.
   */
  const wait = (refused: boolean) => {
    const mine = nextStep();
    set({ phase: "waiting" });
    let due = !refused;
    const look = () => {
      const state = store.get();
      if (mine !== step) return;
      if (state.engineUpdate?.phase !== "waiting") return void nextStep();
      if (botsAtWork(state)) due = true;
      else if (due && state.connection.status === "connected") send();
    };
    unwatch = store.subscribe(look);
    if (refused) {
      cancelTimer = clock.after(WAIT_AGAIN_MS, () => {
        due = true;
        look();
      });
    } else look();
  };

  const send = () => {
    // Now, while the engine's update waits for its bots: the wait ends, and the restart is next.
    const hurry = now && engineWaits;
    const mine = nextStep();
    from = store.get().connection.serverVersion ?? "";
    sentTo = startId;
    if (hurry) restarting();
    else set({ phase: "updating" });
    call("engine.update", now ? { now: true } : {}).then(
      (answer) => {
        if (mine !== step) return;
        if ((answer as Payload | null)?.reason === "turns-running" && !now) return wait(true);
        set(asked(shown(answer)));
      },
      (error: unknown) => {
        // Another engine, or none: what this client held of the update went with it.
        const at = phase();
        if (mine !== step || (at !== "updating" && at !== "restarting")) return;
        if (!(error instanceof OutcomeUnknownError)) return set(asked(failureOf(error)));
        dropped = true;
        // The engine still waited for its bots: the drop may be this device's, with no restart
        // begun. It stays as it was, and has the whole wait to be back as well as the restart.
        const waited = waitsForBots();
        if (!waited) restarting();
        cancelTimer = clock.after(
          waited ? TURNS_WAIT_MS + RESTART_WAIT_MS : RESTART_WAIT_MS,
          () => {
            if (mine !== step) return;
            late = true;
            set({ phase: "failed", reason: waited ? "not-connected" : "not-running", asked: true });
          },
        );
      },
    );
  };

  return {
    check() {
      const at = phase();
      if (at === "checking" || at === "waiting" || at === "updating" || at === "restarting") return;
      const mine = nextStep();
      set({ phase: "checking" });
      call("engine.update.check", {}).then(
        (answer) => mine === step && set(shown(answer)),
        (error: unknown) => mine === step && set(failureOf(error)),
      );
    },
    update(asked) {
      const at = phase();
      const hurry = asked && waitsForBots() && !dropped;
      if ((at === "updating" || at === "restarting") && !hurry) return;
      now = asked;
      const { connection } = store.get();
      if (connection.status !== "connected") {
        // One cut off before may have gone through: the engine still says so once it is back.
        const unheard = late;
        nextStep();
        dropped = late = unheard;
        return set({ phase: "failed", reason: "not-connected", asked: true });
      }
      if (now) send();
      else wait(false);
    },
    dismiss() {
      const at = phase();
      if (at === undefined || at === "updating" || at === "restarting") return;
      nextStep();
      set(undefined);
    },
    welcomed(id, version) {
      const other = ran !== null && version !== ran;
      startId = id;
      ran = version;
      engineWaits = false;
      if (!dropped) {
        // Updated another way since: how the last update ended is no longer so, nor what a check
        // found. Keep a success only while the version it names is running.
        const last = store.get().engineUpdate;
        const ended =
          last?.phase === "available" ||
          last?.phase === "failed" ||
          last?.phase === "rolled-back" ||
          last?.phase === "current" ||
          last?.phase === "updated";
        if (other && ended) set(undefined);
        return;
      }
      // The same start: the drop was not its restart, and the update may still run there, which a
      // second call joins, unless its wait is over. A new start says by its version whether the
      // update took.
      if (id === sentTo && !late) return send();
      nextStep();
      if (id === sentTo) return set(undefined);
      set(
        version !== from
          ? { phase: "updated", from, to: version }
          : { phase: "rolled-back", version: from },
      );
    },
    forget() {
      nextStep();
    },
    waits(on) {
      engineWaits = on;
      if (phase() !== "updating" || on === waitsForBots()) return;
      // Its wait ended, or a device asked for now: the restart is next.
      if (on) set({ phase: "updating", waitsForBots: true });
      else restarting();
    },
  };
}
