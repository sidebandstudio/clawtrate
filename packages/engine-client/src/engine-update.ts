// The engine's own update from the app (`engine.update`, docs/engine-v2.md), followed across the
// restart it makes, as `engineUpdate` in the state. The whole flow is here, so the desktop app and
// the phone only read it and send its three commands.
import type {
  ClawtrateState,
  EngineUpdateFailure,
  EngineUpdateState,
  Store,
} from "@clawtrate/core";
import type { Payload } from "@clawtrate/engine/wire";
import type { EngineClock } from "./clock.ts";
import { NotAvailable, OutcomeUnknownError } from "./errors.ts";
import { EngineRefusal } from "./requests.ts";

/** How long a restarting engine has to welcome this client again; then it is said not to run. */
export const RESTART_WAIT_MS = 5 * 60_000;
/**
 * While it waits for the bots, how long after the engine said turns run it asks again, though no
 * change of the tasks this client sees says they ended.
 */
export const WAIT_AGAIN_MS = 30_000;

export interface EngineUpdates {
  check(): void;
  /** At once with `now`; else once no task is running, queued or waiting on the person. */
  update(now: boolean): void;
  /** Ends a wait, or clears a check's answer or the update's end; an update that is out stays. */
  dismiss(): void;
}

/** The engine's words this client shows; any other is `failed`. */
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

const failure = (reason: unknown): EngineUpdateFailure =>
  typeof reason === "string" && Object.hasOwn(FAILURES, reason)
    ? (reason as EngineUpdateFailure)
    : "failed";

/** A call that did not answer: an engine from before it, a refusal, or no connection. */
const failureOf = (error: unknown): EngineUpdateFailure =>
  error instanceof NotAvailable
    ? "not-available"
    : error instanceof EngineRefusal
      ? error.reason === "not allowed"
        ? "not-allowed"
        : "failed"
      : "not-connected";

/** Whether a bot is at work: a restart now would stop it. */
const busy = (state: ClawtrateState): boolean =>
  Object.values(state.tasksByBot).some((tasks) =>
    tasks.some(({ status }) => status === "running" || status === "queued" || status === "waiting"),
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
} {
  const { store, call, clock } = options;
  /** Raised at each step: an answer or a timer of an earlier one is dropped. */
  let step = 0;
  let now = false;
  /** The engine's version and start when the update went. */
  let from = "";
  let sentTo: string | null = null;
  /** The start of the engine that welcomed this client last. */
  let startId: string | null = null;
  let unwatch = (): void => {};
  let cancelTimer = (): void => {};

  const phase = () => store.get().engineUpdate?.phase;
  const set = (next: EngineUpdateState | undefined) =>
    store.update((state) => {
      const { engineUpdate: _, ...rest } = state;
      return next === undefined ? rest : { ...rest, engineUpdate: next };
    });
  /** A new step: what waits for the one before stops. */
  const nextStep = () => {
    unwatch();
    cancelTimer();
    unwatch = cancelTimer = () => {};
    return ++step;
  };

  const shown = (answer: unknown): EngineUpdateState => {
    const { result, reason, current, newest, from: was, to } = (answer ?? {}) as Payload;
    if (result === "available" && typeof current === "string" && typeof newest === "string")
      return { phase: "available", current, newest };
    if (result === "current" && typeof current === "string") return { phase: "current", current };
    // The engine answered, so it was not restarted: the new version runs at its next start.
    if (result === "updated" && typeof was === "string" && typeof to === "string")
      return { phase: "updated", from: was, to, atNextStart: true };
    return { phase: "failed", reason: failure(reason) };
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
      if (busy(state)) due = true;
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
    const mine = nextStep();
    from = store.get().connection.serverVersion ?? "";
    sentTo = startId;
    set({ phase: "updating" });
    call("engine.update", now ? { now: true } : {}).then(
      (answer) => {
        if (mine !== step) return;
        if ((answer as Payload | null)?.reason === "turns-running" && !now) return wait(true);
        set(asked(shown(answer)));
      },
      (error: unknown) => {
        // Another engine, or none: what this client held of the update went with it.
        if (mine !== step || phase() !== "updating") return;
        if (!(error instanceof OutcomeUnknownError))
          return set({ phase: "failed", reason: failureOf(error), asked: true });
        set({ phase: "restarting" });
        cancelTimer = clock.after(RESTART_WAIT_MS, () => {
          if (mine === step && phase() === "restarting")
            set({ phase: "failed", reason: "not-running", asked: true });
        });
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
        (error: unknown) => mine === step && set({ phase: "failed", reason: failureOf(error) }),
      );
    },
    update(asked) {
      const at = phase();
      if (at === "updating" || at === "restarting") return;
      now = asked;
      const { connection } = store.get();
      if (connection.status !== "connected") {
        nextStep();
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
      startId = id;
      if (phase() !== "restarting") return;
      // The same start: the drop was not its restart, and the update may still run there, which a
      // second call joins. A new start says by its version whether the update took.
      if (id === sentTo) return send();
      nextStep();
      set(
        version !== from
          ? { phase: "updated", from, to: version }
          : { phase: "rolled-back", version: from },
      );
    },
    forget() {
      nextStep();
    },
  };
}
