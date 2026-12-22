// Core's state with no client behind it, for the phone's tests that draw a chat from it: a
// connection that can write, and the tasks' transcripts as the test writes them or the engine
// client's fold makes them, in a store the screens read and the test changes as the client would.
// Nothing here reads a gateway or an engine.

import { createStore, initialState, type ClawtrateState, type Transcript } from "@clawtrate/core";

/** What core has read on the connection: its bots and tasks, on this gateway and hello. */
const read = (connection: ClawtrateState["connection"]): ClawtrateState["discovery"] => {
  const stamp = {
    gatewayId: connection.gatewayId,
    target: connection.target,
    connectedAt: connection.connectedAt,
  };
  return { ...initialState.discovery, status: "ready", tasksRead: stamp, botsRead: stamp };
};

/**
 * Connected, able to write, answer and approve, its bots and tasks read, with what else `fields`
 * gives. `on` changes the connection: `{ engine: true, computer, gatewayId }` is an engine's.
 */
export function connected(
  fields: Partial<ClawtrateState> = {},
  on: Partial<ClawtrateState["connection"]> = {},
): ClawtrateState {
  const connection: ClawtrateState["connection"] = {
    ...initialState.connection,
    status: "connected",
    gatewayId: "gateway-test",
    target: 1,
    canOperate: true,
    canAnswer: true,
    canApprove: true,
    connectedAt: 1,
    hello: 1,
    paired: true,
    ...on,
  };
  return { ...initialState, connection, discovery: read(connection), ...fields };
}

/** A store of `state` as a client keeps it, for the runtime's `client` and the screens. */
export function plainClient(state: ClawtrateState) {
  const store = createStore(state);
  return {
    store,
    get state() {
      return store.get();
    },
    /** The whole state changed by `change`. */
    set(change: (now: ClawtrateState) => ClawtrateState) {
      store.update(change);
    },
    /** The transcript of `key` put in place of whatever was there. */
    put(transcript: Transcript) {
      store.update((now) => ({
        ...now,
        transcripts: { ...now.transcripts, [transcript.sessionKey]: transcript },
      }));
    },
    /**
     * The connection dropped and back, as the client goes through it: not connected, then
     * connected on the next hello, with `gatewayId` the one that answers now, its bots and tasks read
     * again on it, and every transcript read again, the same as it was, into new objects.
     */
    reconnect(gatewayId = store.get().connection.gatewayId) {
      store.update((now) => ({
        ...now,
        connection: { ...now.connection, status: "disconnected" },
      }));
      store.update((now) => {
        const connection = {
          ...now.connection,
          status: "connected" as const,
          gatewayId,
          hello: now.connection.hello + 1,
          connectedAt: (now.connection.connectedAt ?? 0) + 1,
        };
        return {
          ...now,
          connection,
          discovery: read(connection),
          transcripts: Object.fromEntries(
            Object.entries(now.transcripts).map(([key, each]) => [
              key,
              JSON.parse(JSON.stringify(each)) as Transcript,
            ]),
          ),
        };
      });
    },
    stop() {},
  };
}
export type PlainClient = ReturnType<typeof plainClient>;
