// When a chat on the engine keeps its composer while its connection comes back, and when Send
// waits (#2569): only for a task confirmed writable on that engine, never on a read-only host, an
// ended or refused connection, another engine, a kept view's own wait or a gateway, and back only
// once this chat's catch-up on the new connection has come.
import { initialState, type ConnectionState, type Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OTHER_WORDS } from "../src/OtherComputer.tsx";
import {
  awayReason,
  confirmedNow,
  nextConfirmations,
  reconnectHold,
  type Confirmations,
  type Confirmed,
} from "../src/reconnect-hold.ts";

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
    canOperate: true,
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
    expect(hold()).toBe(OTHER_WORDS.away);
    expect(hold({ connection: connection({ status: "connecting" }) })).toBe(OTHER_WORDS.away);
  });

  it("#6007: while a restart is known it waits with the words that sending works again after it, and back with the chat's own", () => {
    const words = "You can keep writing. Sending works again after the restart.";
    for (const status of ["connecting", "reconnecting"] as const)
      expect(hold({ connection: connection({ status }), restarting: true })).toBe(words);
    // Any other wait keeps today's words.
    expect(hold({ restarting: false })).toBe("Can't reach this bot's computer right now.");
    const back = { connection: connection(), interactive: true, restarting: true };
    expect(hold({ ...back, transcript: ready({ behind: true }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...back, transcript: ready() })).toBeNull();
  });

  it("#6007: while the engine is away there is always one reason Send waits, and none once it is there or on a gateway", () => {
    for (const status of ["connecting", "reconnecting", "error", "disconnected"] as const) {
      expect(awayReason(connection({ status }), true)).toBe(OTHER_WORDS.awayRestarting);
      expect(awayReason(connection({ status }), false)).toBe(OTHER_WORDS.away);
      expect(awayReason(connection({ status }, true), true)).toBeNull();
    }
    expect(awayReason(connection(), true)).toBeNull();
  });

  it("#8836: while this computer's disk is full Send waits for room, and with room it waits or goes as before", () => {
    const words = "This bot can't answer until the disk has room.";
    const full = connection({ status: "reconnecting", diskFull: true });
    expect(hold({ connection: full })).toBe(words);
    expect(hold({ connection: full, restarting: true })).toBe(words);
    expect(awayReason(full, false)).toBe(words);
    // Try again, or another reason since: it is only away.
    expect(hold()).toBe("Can't reach this bot's computer right now.");
    expect(hold({ connection: connection(), interactive: true })).toBeNull();
  });

  it("waits once back until this chat's catch-up has come, then lets go", () => {
    const back = { connection: connection(), interactive: true };
    expect(hold({ ...back, transcript: ready({ behind: true }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...back, transcript: ready({ status: "loading" }) })).toBe(OTHER_WORDS.holding);
    expect(hold({ ...back, transcript: ready() })).toBeNull();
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

  it("leaves an error and a refusal to their own screens", () => {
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

describe("F-287: the window's confirmations, task by task", () => {
  const none: Confirmations = new Map();
  /** The window drawn with `taskKey` open on `on`, its history ready unless `transcript` says. */
  const draw = (
    map: Confirmations,
    on: ConnectionState,
    taskKey: string | null,
    transcript = ready(),
    interactive = true,
  ) => nextConfirmations(map, on, interactive, taskKey, transcript);

  it("keeps each task's own, through switching A to B to A and a reconnect", () => {
    const first = connection({ hello: 1 });
    let map = draw(none, first, "a");
    map = draw(map, first, "b");
    // Back to A, and an unconfirmed C opened too: neither takes A's or B's away.
    map = draw(map, first, "c", ready({ status: "loading" }));
    expect([...map.keys()].sort()).toEqual(["a", "b"]);
    // Offline: kept as they were.
    map = draw(map, connection({ status: "reconnecting", hello: 1 }), "a");
    expect(map.get("a")).toEqual({ engineId: ENGINE, target: 1, hello: 1 });
    // Back, A behind: A is held by its own confirmation from before.
    const back = connection({ hello: 2 });
    map = draw(map, back, "a", ready({ behind: true }));
    expect(map.get("a")).toEqual({ engineId: ENGINE, target: 1, hello: 1 });
    expect(
      reconnectHold({
        connection: back,
        interactive: true,
        confirmed: map.get("a"),
        transcript: ready({ behind: true }),
      }),
    ).toBe(OTHER_WORDS.holding);
    // B's own catch-up comes first: B is confirmed anew, A still waits.
    map = draw(map, back, "b");
    expect(map.get("b")).toEqual({ engineId: ENGINE, target: 1, hello: 2 });
    expect(map.get("a")).toEqual({ engineId: ENGINE, target: 1, hello: 1 });
  });

  it("is the same map when nothing changed", () => {
    const map = draw(none, connection(), "a");
    expect(draw(map, connection(), "a")).toBe(map);
    expect(draw(map, connection({ status: "reconnecting" }), "a")).toBe(map);
  });

  it("takes them all back when the engine comes back read-only", () => {
    const map = draw(none, connection(), "a");
    expect(draw(map, connection({ hello: 3 }), "a", ready(), false).size).toBe(0);
  });

  it("takes back another engine's when a different engine is connected", () => {
    const map = draw(none, connection(), "a");
    const other = draw(map, connection({ gatewayId: "engine-2" }), "b");
    expect([...other.keys()]).toEqual(["b"]);
    expect(other.get("b")?.engineId).toBe("engine-2");
  });

  it("takes them all back when access ends there or the engine is forgotten here", () => {
    const map = draw(none, connection(), "a");
    const ended = {
      code: "DEVICE_SESSION_ENDED",
      message: "This device was removed on that machine.",
      hint: null,
    };
    expect(draw(map, connection({ status: "error", error: ended }), "a").size).toBe(0);
    expect(draw(map, connection({ status: "disconnected", gatewayId: null }), "a").size).toBe(0);
  });
});
