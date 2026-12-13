// When a chat on the engine keeps its composer while its connection comes back, and when Send
// waits (#2569): only on the engine it was writable on, never on a read-only host, an ended
// session, another engine, a kept view's own wait or a gateway, and back only once caught up.
import { initialState, type ConnectionState, type Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OTHER_WORDS } from "../src/OtherComputer.tsx";
import { reconnectHold, writableOwner } from "../src/reconnect-hold.ts";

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
    canWrite: true,
    ...change,
  };
}

const ready = (change: Partial<Transcript> = {}) =>
  ({ status: "ready", loadedAt: 300, ...change }) as Pick<
    Transcript,
    "status" | "loadedAt" | "behind"
  >;

const hold = (change: Partial<Parameters<typeof reconnectHold>[0]> = {}) =>
  reconnectHold({
    connection: connection({ status: "reconnecting" }),
    readOnly: false,
    interactive: false,
    owner: ENGINE,
    holding: false,
    transcript: ready(),
    ...change,
  });

describe("F-287: a writable engine chat while its connection comes back", () => {
  it("is owned by the engine it was writable on, by its id", () => {
    expect(writableOwner(connection(), true)).toBe(ENGINE);
    expect(writableOwner(connection(), false)).toBeNull();
    expect(writableOwner(connection({ status: "reconnecting" }), true)).toBeNull();
    expect(writableOwner(connection({}, true), true)).toBeNull();
  });

  it("holds Send while offline on that engine", () => {
    expect(hold()).toBe(OTHER_WORDS.holding);
    expect(hold({ connection: connection({ status: "connecting" }) })).toBe(OTHER_WORDS.holding);
  });

  it("holds Send once back until this chat's catch-up has come, then lets it go", () => {
    const back = connection({ status: "connected" });
    const base = { connection: back, interactive: true, holding: true };
    expect(hold({ ...base, transcript: ready({ behind: true }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...base, transcript: ready({ loadedAt: 100 }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...base, transcript: ready({ status: "loading" }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...base, transcript: ready() })).toBeNull();
  });

  it("asks nothing of a chat that wasn't held: a first open is as before", () => {
    expect(
      hold({ connection: connection(), interactive: true, transcript: ready({ behind: true }) }),
    ).toBeNull();
  });

  it("is never a way to write where the connection can't", () => {
    expect(hold({ connection: connection(), interactive: false, holding: true })).toBeNull();
  });

  it("leaves a read-only host, an ended session and a refused version to their own screens", () => {
    expect(hold({ readOnly: true })).toBeNull();
    for (const code of ["DEVICE_SESSION_ENDED", "PROTOCOL_MISMATCH"])
      expect(
        hold({
          connection: connection({
            status: "reconnecting",
            error: { code, message: "", hint: null },
          }),
        }),
      ).toBeNull();
  });

  it("never holds for another engine, an engine not yet named, a kept view or a gateway", () => {
    expect(
      hold({ connection: connection({ status: "reconnecting", gatewayId: "engine-2" }) }),
    ).toBeNull();
    expect(
      hold({ connection: connection({ status: "reconnecting", gatewayId: null }) }),
    ).toBeNull();
    expect(hold({ owner: null })).toBeNull();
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
