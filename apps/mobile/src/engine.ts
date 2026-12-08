// The app on an engine instead of a gateway: the engine's client and its session, chosen once at
// start (`runtime.ts`). What the screens call on core's client directly is sent here as its bridge
// command, which the session answers or refuses, or is refused at once when it has none.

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

/**
 * The engine at `url` alone hears the credential, the owner's or a device session's: a connect to
 * any other address, typed or saved, is refused before the engine's client sees it.
 */
export function engineClient(
  open: (url: string) => EngineSocket,
  url: string,
  as: { credential: string } | { device: PairedDevice },
): { client: PhoneClient; session: BridgeSession; engine: EngineClient } {
  const engine = createEngineClient({ open, ...as });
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
    refreshProfileBot: refuseRead,
    readProfileSettings: refuseRead,
    readProfileInstruction: refuseRead,
    readProfileSkills: refuseRead,
    readProfileSkillCard: refuseRead,
    readProfileSkillFile: refuseRead,
    readProfileModel: refuseRead,
    eraseDevicePairing: refuseRead,
    eraseDesktopSignIn: refuseRead,
    // Answered at once on a gateway; the engine has no command for them.
    linkTasks: refuse,
    peekTakeBack: refuse,
    requireNoPendingGatewayMessages: refuse,
  };
  return { client, session, engine };
}
