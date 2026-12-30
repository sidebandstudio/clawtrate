// The fixture's connection, as the engine client folds the engine's welcome (`welcomed`): this
// Mac's own engine letting its owner in, as the shipped app connects, or a paired device of a
// lower tier. No engine runs; the frame is the one the engine would send.
import { INTERACTIVE_SCOPES, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { ENGINE_PROTOCOL } from "@clawtrate/engine/wire";
import { ENGINE_SEND_LIMITS, welcomed, type Welcome } from "@clawtrate/engine-client/fold";

/** The address the desktop host dials its own engine on; the port is the system's pick. */
const ENGINE_URL = "ws://localhost:52741/ws";

/** The scopes the engine grants each tier (`packages/engine/src/wire/scopes.ts`). */
const ENGINE_TIERS = {
  owner: ["read", "operate", "manage", "owner"],
  manage: ["read", "operate", "manage"],
  operate: ["read", "operate"],
  read: ["read"],
} as const satisfies Record<string, Welcome["scopes"]>;

type EngineTier = keyof typeof ENGINE_TIERS;

function welcome(engineId: string, tier: EngineTier): Welcome {
  return {
    t: "welcome",
    ...(tier === "owner" && { connections: true as const, unknownAccounts: true as const }),
    replyQuotes: true,
    quoteTags: true,
    pushKinds: true,
    routineRestore: true,
    sendsAtReset: true,
    waitsAsSent: true,
    calls: true,
    briefs: true,
    briefRoutines: true,
    routineGuards: true,
    pageRevisions: true,
    handTo: {},
    sendsAsRun: true,
    // Only whoever is shown the computers can name one for a retry.
    ...((tier === "owner" || tier === "manage") && { retryTargets: true as const }),
    protocol: ENGINE_PROTOCOL,
    engineId,
    startId: "start-fixture-0001",
    version: "0.1.0",
    scopes: [...ENGINE_TIERS[tier]],
    computer: { host: "Studio", os: "macOS (Darwin 25.1.0)", arch: "arm64" },
  };
}

export function engineWelcomed(
  base: ConnectionState,
  engineId: string,
  now: number,
  tier: EngineTier = "owner",
): ConnectionState {
  const { bundledEngine: _, ...rest } = base;
  return {
    ...welcomed(
      { ...rest, gatewayUrl: ENGINE_URL },
      welcome(engineId, tier),
      now,
      ENGINE_SEND_LIMITS,
    ),
    // Only the owner uses the engine bundled with the app.
    ...(tier === "owner" && { bundledEngine: true as const }),
  };
}

export function withEngineTier(connection: ConnectionState, tier: EngineTier): ConnectionState {
  const { status, hello, connectedAt, retryAt, error } = connection;
  return {
    ...engineWelcomed(connection, connection.gatewayId ?? "", connectedAt ?? 0, tier),
    status,
    hello,
    connectedAt,
    retryAt,
    error,
  };
}

// This Mac's engine already lets its owner write, answer and approve.
export const interactive = (state: ClawtrateState): ClawtrateState =>
  state.connection.engine
    ? state
    : {
        ...state,
        connection: {
          ...state.connection,
          scopes: [...INTERACTIVE_SCOPES],
          gatewayRequestedScopes: [...INTERACTIVE_SCOPES],
          canOperate: true,
          canAnswer: true,
          canApprove: true,
        },
      };
