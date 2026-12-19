import {
  sameStamp,
  type ClawtrateBridge,
  type EngineAgentKind,
  type GatewayStamp,
} from "@clawtrate/core";

// A start may have reached the engine. The desktop forwards the error through IPC and
// the web host keeps just its message.
export const unconfirmed = (error: unknown) =>
  error instanceof Error &&
  (error.name === "OutcomeUnknownError" || error.message.includes("The engine didn't confirm it."));

export function signInTarget(bridge: ClawtrateBridge, stamp: GatewayStamp | null) {
  const connection = bridge.getState().connection;
  return { stamp, device: connection?.deviceId, owner: connection?.scopes.includes("owner") };
}

type Target = ReturnType<typeof signInTarget>;
const sameDevice = (a: Target, b: Target) => a.device === b.device && a.owner === b.owner;

export function stillHere(bridge: ClawtrateBridge, target: Target) {
  const { connection } = bridge.getState();
  return (
    target.stamp === null ||
    (connection.engine &&
      sameStamp(target.stamp, connection) &&
      sameDevice(target, signInTarget(bridge, connection)))
  );
}

type Stop = {
  target: Target;
  done: Promise<boolean>;
  retry(hello: number): void;
};

// A stop belongs to the bridge even if the step closes. A fresh press on a reopened
// page waits for it, so an old stop can never cancel the new sign-in.
const stopping = new WeakMap<ClawtrateBridge, Map<EngineAgentKind, Stop>>();

export function pendingStop(bridge: ClawtrateBridge, agent: EngineAgentKind, target: Target) {
  const stop = stopping.get(bridge)?.get(agent);
  if (
    stop &&
    (sameStamp(stop.target.stamp, target.stamp) || (!stop.target.stamp && !target.stamp)) &&
    sameDevice(stop.target, target)
  )
    return stop;
}

/** Only the stop survives a drop. The mounted step alone decides whether to start again. */
export function stopAway(
  bridge: ClawtrateBridge,
  agent: EngineAgentKind,
  target: Target,
  hello: number,
): Stop {
  const { stamp } = target;
  const stops = stopping.get(bridge) ?? new Map<EngineAgentKind, Stop>();
  stopping.set(bridge, stops);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  let sent: number | undefined;
  let unsubscribe: (() => void) | undefined;
  const finish = (confirmed: boolean) => {
    unsubscribe?.();
    if (stops.get(agent) === stop) stops.delete(agent);
    resolve(confirmed);
  };
  const follow = () => {
    const { connection } = bridge.getState();
    if (connection.status !== "connected") return;
    if (!stillHere(bridge, target)) return finish(false);
    retry(connection.hello);
  };
  function retry(on: number) {
    if ((sent !== undefined && sent >= on) || stops.get(agent) !== stop) return;
    if (!sameDevice(target, signInTarget(bridge, stamp))) return finish(false);
    sent = on;
    bridge.invoke({ type: "stopAgentSignIn", agent, away: true, ...(stamp && { stamp }) }).then(
      () => {
        if (sent === on) finish(true);
      },
      (error: unknown) => {
        if (sent !== on) return;
        const offline =
          error instanceof Error && error.message.includes("Not connected to the engine.");
        if (!stamp || (!unconfirmed(error) && !offline)) return finish(false);
        // A welcome may already have arrived while the host was forwarding the rejection.
        unsubscribe ??= bridge.subscribe(follow);
        follow();
      },
    );
  }
  const stop = { target, done: promise, retry };
  stops.set(agent, stop);
  retry(hello);
  return stop;
}
