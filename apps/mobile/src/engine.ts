// The app on an engine instead of a gateway: the engine's client and its session, chosen once at
// start (`runtime.ts`). What the screens call on core's client directly is sent here as its bridge
// command, which the session answers or refuses, or is refused at once when it has none.

import {
  threadLinkMarkdown,
  type AttachmentStore,
  type BridgeCommand,
  type BridgeSession,
  type ClawtrateClient,
  type LinkedThread,
} from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  ENGINE_SEND_LIMITS,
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
 * The links of these tasks, for a chip, from the client's own list: the rule of the engine
 * client's `linkTasks` handler (`LINK_COMMANDS` in its links.ts), whose send checks them again.
 */
function linkedOn(engine: EngineClient, keys: readonly string[]): LinkedThread[] {
  const { connection, tasksByBot } = engine.state;
  const engineId = connection.gatewayId;
  if (connection.status !== "connected" || engineId === null) return [];
  const tasks = Object.values(tasksByBot).flat();
  return keys.flatMap((key) => {
    const task = tasks.find((each) => each.key === key);
    if (task === undefined) return [];
    const thread = { link: { gateway: engineId, key }, title: task.title };
    return threadLinkMarkdown(thread.link, thread.title) === null ? [] : [thread];
  });
}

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
 * how many more times the client may dial, from when a session is let go (`forgetEngine`). A
 * message's files are held in `attachments`, made with the engine's limits (`ENGINE_ATTACHMENTS`).
 */
export function engineClient(
  open: (url: string) => EngineSocket,
  url: string,
  as: { credential: string } | { device: PairedDevice },
  attachments: AttachmentStore,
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
  // The composer checks a message against the limits `attachments` holds files to.
  const engine = createEngineClient({ open: gated, ...as, fileLimits: ENGINE_SEND_LIMITS });
  const engineSession = createEngineSession(engine, { attachments });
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
    linkTasks: (keys) => linkedOn(engine, keys),
    // Answered at once on a gateway; the engine has no command for them.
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
