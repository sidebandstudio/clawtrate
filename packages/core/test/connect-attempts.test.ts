// Get help's short history of failed attempts to connect (#1756, F-688): each attempt's kind from
// what its socket and the gateway reported, never a guess; at most ten within seven days, kept in
// the host's own storage under a digest of the gateway's address so it outlasts a restart; and no
// address, credential or gateway words in what is kept.

import { describe, expect, it } from "vitest";
import { type ConnectAttempt } from "../src/connect-errors.ts";
import { connectionCheck, restartCheck } from "../src/diagnostics.ts";
import { initialState } from "../src/types.ts";
import { URL_A } from "./client-harness.ts";

describe("F-688: the connection check", () => {
  const down = {
    ...initialState.connection,
    status: "reconnecting" as const,
    gatewayUrl: URL_A,
    target: 1,
  };
  const checkWith = (lastConnectFailure: ConnectAttempt["kind"] | null) =>
    connectionCheck({
      connection: down,
      origin: { gatewayId: null, target: 1 },
      read: { kind: "not-sent" },
      setup: undefined,
      lastConnectFailure,
    });

  it("F-688: says the last attempt's kind first, its reason apart from what could explain it, and nothing it wasn't told", () => {
    const approval = checkWith("approval");
    expect(approval).toMatchObject({
      outcome: "problem",
      line: "Your gateway answered, and wants this device approved.",
      causes: "No one has approved it on the gateway yet, or the request expired.",
    });
    expect(approval.reason).toMatch(/Clawtrate keeps trying by itself\.$/);
    // Not reported: the line it always had, and no causes.
    const unknown = checkWith("unknown");
    expect(unknown.line).toBe("This device can't reach your gateway.");
    expect(unknown.causes).toBeUndefined();
    expect(checkWith(null).line).toBe("This device can't reach your gateway.");
  });

  it("F-688: the restart check says the gateway rejected the pairing", () => {
    expect(
      restartCheck({
        connection: {
          ...down,
          error: { code: "PAIRING_REJECTED", message: "Pairing rejected", hint: null },
        },
        origin: { gatewayId: null, target: 1 },
        read: { kind: "not-sent" },
        setup: undefined,
      }),
    ).toMatchObject({ outcome: "problem", line: "The gateway rejected this device's pairing." });
  });
});
