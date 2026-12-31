// Cancel of a sign-in on this computer, until the engine confirms it. Leaving setup ends no sign-in,
// so these are kept beside the page: opened again, it still says so, and starts no other meanwhile.
import {
  randomId,
  type AgentSignInStart,
  type ClawtrateBridge,
  type EngineAgent,
  type EngineAgentKind,
  type GatewayStamp,
} from "@clawtrate/core";
import { useEffect, useSyncExternalStore } from "react";

type Stop = {
  /** Which Cancel this is: an answer to one that is over changes nothing. */
  id: object;
  agent: EngineAgentKind;
  /** The named subscription it was for; none for the agent's own. */
  profileId: string | undefined;
  /** The computer it was pressed for. */
  on: GatewayStamp;
  /** Asked and not answered yet. Else its answer was lost or refused. */
  pending: boolean;
  /** The sign-in's own mark, once its start is answered. */
  attempt: string | undefined;
  /** Its start, while that isn't answered. */
  starting: boolean;
  /** The mark of the last sign-in that had ended by then, and whether this one was seen running. */
  before: EngineAgent["lastSignInId"];
  ran: boolean;
  /** Check again was pressed, when the last look was this one. */
  checked?: { lookedAt: EngineAgent["lookedAt"] };
};

function makeStops() {
  let stops: readonly Stop[] = [];
  const listeners = new Set<() => void>();
  return {
    read: () => stops,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: readonly Stop[]) {
      stops = next;
      for (const listener of listeners) listener();
    },
  };
}
const byBridge = new WeakMap<ClawtrateBridge, ReturnType<typeof makeStops>>();

/**
 * Whether both are of one computer. Going to another and back gives it a new target, so its engine's
 * id says it; the target does only while that isn't known, as when the connection has gone.
 */
export const sameComputer = (a: GatewayStamp, b: GatewayStamp): boolean =>
  a.gatewayId !== null && b.gatewayId !== null
    ? a.gatewayId === b.gatewayId
    : a.target === b.target;

/**
 * The mark of the sign-in a page shows, for its Cancel: its own while it waits for one, else that of
 * the one the engine says runs. An engine that can't stop one by its mark says none.
 */
export const shownAttempt = (
  row: EngineAgent,
  mine: { signIn?: string | undefined; attempt?: string | undefined } | undefined,
): string | undefined =>
  row.signingInId === undefined ||
  mine?.signIn === "pending" ||
  mine?.signIn === "started" ||
  mine?.signIn === "running"
    ? mine?.attempt
    : (row.signingInId ?? undefined);

/**
 * What a Cancel adds to name the sign-in it ends, where the engine takes a mark: then it ends that
 * one or none. With no mark known, a new one is given, so it never ends another's. An older engine
 * ends whichever runs.
 */
const stopOf = (row: EngineAgent, attempt: string | undefined): { attempt?: string } =>
  row.signingInId === undefined ? {} : { attempt: attempt ?? randomId() };

/** Whether the engine's row says another sign-in runs than the one `attempt` names. */
export const anotherRuns = (row: EngineAgent, attempt: string | undefined): boolean =>
  row.signingInId != null && row.signingInId !== attempt;

/**
 * Whether the engine's row says that sign-in is over. Only what it says counts: an engine that
 * started again has no look and no end to tell of, and that is no word that this one stopped.
 */
export function isOver(
  stop: Pick<Stop, "attempt" | "starting" | "before" | "ran" | "checked">,
  row: EngineAgent,
): boolean {
  if (row.state === "ready" || row.state === "needs-plan") return true;
  // Its own end, also while one started since runs.
  if (stop.attempt !== undefined && row.lastSignInId === stop.attempt) return true;
  if (row.signingIn || stop.starting) return false;
  if (stop.checked && row.lookedAt != null && row.lookedAt !== stop.checked.lookedAt) return true;
  const mark = row.lastSignInId;
  // An engine that gives no marks: this one was seen running and isn't now, as a row says that has
  // an end or a look to tell of.
  if (mark === undefined)
    return (
      stop.ran && stop.attempt === undefined && (row.lastSignIn !== null || row.lookedAt != null)
    );
  return (
    mark !== null && (stop.attempt === undefined ? mark !== stop.before : mark === stop.attempt)
  );
}

/**
 * The Cancels of the computer `on` that the engine hasn't confirmed, over its rows: those of the
 * agents' own sign-ins, or with `profileId`, that named subscription's alone, whose own is the row.
 */
export function useLocalStops(
  bridge: ClawtrateBridge,
  on: GatewayStamp,
  rows: readonly EngineAgent[],
  profileId?: string,
) {
  let store = byBridge.get(bridge);
  if (!store) byBridge.set(bridge, (store = makeStops()));
  const { read, subscribe, set } = store;
  const stops = useSyncExternalStore(subscribe, read, read);
  const rowOf = (stop: Stop) => rows.find((row) => row.agent === stop.agent);
  const here = stops.filter((stop) => stop.profileId === profileId && sameComputer(stop.on, on));
  const over = here.filter((stop) => {
    const row = rowOf(stop);
    return row !== undefined && isOver(stop, row);
  });

  useEffect(() => {
    if (over.length > 0) set(read().filter((stop) => !over.includes(stop)));
  });

  /** Changes the Cancel `id`, where it isn't over yet; `null` ends it. */
  const change = (id: object, next: Partial<Stop> | null) =>
    set(
      read().flatMap((stop) => (stop.id !== id ? stop : next === null ? [] : { ...stop, ...next })),
    );
  /** None while another sign-in runs: the page shows that one, with its own Cancel. */
  const of = (agent: EngineAgentKind): Stop | undefined =>
    here.find((stop) => {
      const row = rowOf(stop);
      return (
        stop.agent === agent && !over.includes(stop) && !(row && anotherRuns(row, stop.attempt))
      );
    });
  return {
    of,
    cancel(row: EngineAgent, attempt: string | undefined, start?: Promise<AgentSignInStart>) {
      const { agent } = row;
      const was = of(agent);
      if (was?.pending) return;
      const id = was?.id ?? {};
      if (was) change(id, { pending: true });
      else {
        const { gatewayId, target } = on;
        const stop: Stop = {
          ...{ id, agent, profileId, on: { gatewayId, target }, pending: true, attempt },
          ...{ starting: start !== undefined, before: row.lastSignInId, ran: row.signingIn },
        };
        // In place of one this agent had: over, or of a sign-in before the one that runs now.
        const before = here.filter((each) => each.agent === agent || over.includes(each));
        set([...read().filter((each) => !before.includes(each)), stop]);
        start?.then(
          (answer) =>
            change(
              id,
              // "Already": one runs, so this isn't over either.
              answer.result === "failed"
                ? null
                : { starting: false, attempt: attempt ?? answer.id },
            ),
          () => change(id, { starting: false }),
        );
      }
      // The engine has the start before the stop, so either answer, that it ended the sign-in or
      // that none runs, confirms it. Without one nothing is known.
      const named = {
        ...(profileId !== undefined && { profileId }),
        ...stopOf(row, was ? was.attempt : attempt),
      };
      bridge.invoke({ type: "stopAgentSignIn", agent, ...named }).then(
        () => change(id, null),
        () => change(id, { pending: false }),
      );
    },
    /** Check again was pressed: a look that ends from now on, with none running, confirms it too. */
    check(row: EngineAgent) {
      const stop = of(row.agent);
      if (stop) change(stop.id, { checked: { lookedAt: row.lookedAt } });
    },
  };
}
