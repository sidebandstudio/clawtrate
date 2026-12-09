// The app on an engine instead of a gateway: the engine's client and its session, chosen once at
// start (`runtime.ts`). What the screens call on core's client directly is sent here as its bridge
// command, which the session answers or refuses, answered from the engine's client
// (`engine-profile.ts`), or refused at once when it has none.

import type { BridgeCommand, BridgeSession, ClawtrateClient } from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  NotAvailable,
  type EngineClient,
  type EngineSocket,
  type HostClient,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { engineProfile } from "./engine-profile.ts";

/** What the app calls on its client, apart from the session's commands. */
export type PhoneClient = HostClient &
  Pick<
    ClawtrateClient,
    | "refreshProfileBot"
    | "readProfileSettings"
    | "readProfileInstruction"
    | "readProfileSkills"
    | "readProfileSkillCard"
    | "readProfileSkillFile"
    | "readProfileModel"
    | "readComposerMenu"
    | "linkTasks"
    | "peekTakeBack"
    | "readUsage"
    | "requireNoPendingGatewayMessages"
    | "eraseDevicePairing"
    | "eraseDesktopSignIn"
    | "disconnect"
  >;

const refuse = (): never => {
  throw new NotAvailable();
};
const refuseRead = async (): Promise<never> => refuse();

/** A socket that never reaches the network: it closes as soon as it is made. */
function closedSocket(): EngineSocket {
  const socket: EngineSocket = {
    readyState: 3,
    send: () => {},
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  setTimeout(() => socket.onclose?.({ code: 1006, reason: "" } as never), 0);
  return socket;
}

/**
 * The engine at `url` alone hears the credential, the owner's or a device session's: a connect to
 * any other address, typed or saved, is refused before the engine's client sees it. `dials` limits
 * how many more times the client may dial, from when a session is let go (`forgetEngine`).
 */
export function engineClient(
  open: (url: string) => EngineSocket,
  url: string,
  as: { credential: string } | { device: PairedDevice },
): {
  client: PhoneClient;
  session: BridgeSession;
  engine: EngineClient;
  dials: (left: number | null) => void;
} {
  let left: number | null = null;
  const gated = (address: string) => {
    if (left === null) return open(address);
    if (left <= 0) return closedSocket();
    left -= 1;
    return open(address);
  };
  const engine = createEngineClient({ open: gated, ...as });
  const engineSession = createEngineSession(engine);
  const elsewhere = (command: BridgeCommand) => command.type === "connect" && command.url !== url;
  const session: BridgeSession = {
    ...engineSession,
    apply: (command) =>
      elsewhere(command) ? Promise.reject(new NotAvailable()) : engineSession.apply(command),
  };
  const client: PhoneClient = {
    store: engine.store,
    get state() {
      return engine.state;
    },
    start: (options) => engine.start(options),
    stop: () => engine.stop(),
    connect: async (options) => {
      if (options.url !== url) refuse();
      return engine.connect(options);
    },
    savedSettings: () => engine.savedSettings(),
    disconnect: async () => engine.disconnect(),
    readComposerMenu: (key, trigger, query) =>
      session.apply({ type: "readComposerMenu", key, trigger, ...(query ? { query } : {}) }),
    readUsage: ({ botId, period, timeZone, detail }, stamp) =>
      session.apply({
        type: "readUsage",
        botId,
        period,
        timeZone,
        detail,
        ...(stamp && { stamp }),
      }),
    ...engineProfile(engine),
    // A skill's text: the engine has no read of it yet, and the profile asks for none here.
    readProfileSkillCard: refuseRead,
    readProfileSkillFile: refuseRead,
    eraseDevicePairing: refuseRead,
    eraseDesktopSignIn: refuseRead,
    // Answered at once on a gateway; the engine has no command for them.
    linkTasks: refuse,
    peekTakeBack: refuse,
    requireNoPendingGatewayMessages: refuse,
  };
  return {
    client,
    session,
    engine,
    dials: (dials) => {
      left = dials;
    },
  };
}
