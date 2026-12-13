// When a chat on the engine keeps its composer while its connection comes back, and when Send
// waits (#2569): only for a task confirmed writable on that engine, never on a read-only host, an
// ended or refused connection, another engine, a kept view's own wait or a gateway, and back only
// once this chat's catch-up on the new connection has come.
import { initialState, type ConnectionState, type Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OTHER_WORDS } from "../src/OtherComputer.tsx";
import { confirmedNow, reconnectHold, type Confirmed } from "../src/reconnect-hold.ts";

const ENGINE = "engine-1";

/** An engine connection, `change` over it; `gateway` drops the engine's mark. */
function connection(change: Partial<ConnectionState> = {}, gateway = false): ConnectionState {
  const { engine: _engine, ...plain } = initialState.connection;
  return {
    ...plain,
    ...(gateway ? {} : { engine: true as const }),
    status: "connected",
    gatewayId: ENGINE,
    connectedAt: 200,
    target: 1,
    hello: 2,
    canWrite: true,
    ...change,
  };
}

const ready = (change: Partial<Transcript> = {}) =>
  ({ status: "ready", loadedAt: 300, ...change }) as Pick<
    Transcript,
    "status" | "loadedAt" | "behind"
  >;

/** Confirmed on the connection before this one (its first hello). */
const before: Confirmed = { engineId: ENGINE, target: 1, hello: 1 };

const hold = (change: Partial<Parameters<typeof reconnectHold>[0]> = {}) =>
  reconnectHold({
    connection: connection({ status: "reconnecting" }),
    readOnly: false,
    interactive: false,
    confirmed: before,
    transcript: ready(),
    ...change,
  });

describe("F-287: a task confirmed writable on the engine", () => {
  it("is confirmed only while writable and in sync there, by the engine's id and its connection", () => {
    expect(confirmedNow(connection(), true, ready())).toEqual({
      engineId: ENGINE,
      target: 1,
      hello: 2,
    });
    expect(confirmedNow(connection(), false, ready())).toBeNull();
    expect(confirmedNow(connection(), true, ready({ behind: true }))).toBeNull();
    expect(confirmedNow(connection({ status: "reconnecting" }), true, ready())).toBeNull();
    expect(confirmedNow(connection({}, true), true, ready())).toBeNull();
  });
});

describe("F-287: Send while its engine connection comes back", () => {
  it("waits while offline on the engine the task was confirmed on", () => {
    expect(hold()).toBe(OTHER_WORDS.holding);
    expect(hold({ connection: connection({ status: "connecting" }) })).toBe(OTHER_WORDS.holding);
  });

  it("waits once back until this chat's catch-up has come, then lets go", () => {
    const back = { connection: connection(), interactive: true };
    expect(hold({ ...back, transcript: ready({ behind: true }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...back, transcript: ready({ status: "loading" }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...back, transcript: ready() })).toBeNull();
  });

  it("keeps waiting for a task whose catch-up hasn't come, whatever other task was opened since", () => {
    // Its confirmation is from before this connection: switching tasks doesn't change that.
    const back = {
      connection: connection(),
      interactive: true,
      transcript: ready({ behind: true }),
    };
    expect(hold({ ...back, confirmed: before })).toBe(OTHER_WORDS.holding);
  });

  it("asks nothing of a task never confirmed: a first open is as before", () => {
    const back = {
      connection: connection(),
      interactive: true,
      transcript: ready({ behind: true }),
    };
    expect(hold({ ...back, confirmed: undefined })).toBeNull();
    expect(hold({ ...back, confirmed: null })).toBeNull();
  });

  it("waits by the follow's answer, whatever the clocks say", () => {
    // The clock didn't move, or went back: time alone would call the old history in sync.
    for (const connectedAt of [100, 90]) {
      for (const back of [
        connection({ connectedAt }),
        // On another port, the host connected it again: a new target.
        connection({ connectedAt, target: 2, hello: 1 }),
      ]) {
        const behind = ready({ loadedAt: 100, behind: true });
        expect(hold({ connection: back, interactive: true, transcript: behind })).toBe(
          OTHER_WORDS.holding,
        );
        // The answer came, though the clock says it loaded before the connection: let go.
        expect(
          hold({ connection: back, interactive: true, transcript: ready({ loadedAt: 80 }) }),
        ).toBeNull();
      }
    }
  });

  it("waits while a task confirmed before is explicitly behind, even on the same connection", () => {
    const same: Confirmed = { engineId: ENGINE, target: 1, hello: 2 };
    expect(
      hold({
        connection: connection(),
        interactive: true,
        confirmed: same,
        transcript: ready({ behind: true }),
      }),
    ).toBe(OTHER_WORDS.holding);
    expect(
      hold({ connection: connection(), interactive: true, confirmed: same, transcript: ready() }),
    ).toBeNull();
  });

  it("is never a way to write where the connection can't", () => {
    expect(
      hold({ connection: connection(), interactive: false, transcript: ready({ behind: true }) }),
    ).toBeNull();
  });

  it("leaves a read-only host, an error and a refusal to their own screens", () => {
    expect(hold({ readOnly: true })).toBeNull();
    for (const code of [
      "DEVICE_SESSION_ENDED",
      "PROTOCOL_MISMATCH",
      "AUTH_TOKEN_MISMATCH",
      "MALFORMED",
    ]) {
      const error = { code, message: "The engine refused this connection.", hint: null };
      expect(hold({ connection: connection({ status: "reconnecting", error }) })).toBeNull();
      expect(hold({ connection: connection({ status: "error", error }) })).toBeNull();
    }
  });

  it("never waits for another engine, an engine not yet named, a kept view or a gateway", () => {
    expect(
      hold({ connection: connection({ status: "reconnecting", gatewayId: "engine-2" }) }),
    ).toBeNull();
    expect(
      hold({ connection: connection({ status: "reconnecting", gatewayId: null }) }),
    ).toBeNull();
    expect(
      hold({
        connection: connection({
          status: "reconnecting",
          saved: { at: 1, tasks: [], url: null, engineId: ENGINE },
        }),
      }),
    ).toBeNull();
    expect(hold({ connection: connection({ status: "reconnecting" }, true) })).toBeNull();
  });
});
