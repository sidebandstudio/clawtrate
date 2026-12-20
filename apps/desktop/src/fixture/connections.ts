// Settings › App access on the engine's owner (#3635): `connections=<scene>` gives the fixture two
// Google accounts with stand-in addresses, and answers the section's commands as the engine's
// client would, short of the engine. No account is real and nothing goes anywhere.
//   on            desk@example.com connected and confirmed, every bot off; club@example.com waiting
//                 to be confirmed; two attempts on desk today, one allowed and one refused
//   granted       as on, with Otto allowed to read the calendar on desk
//   disconnected  as on, with desk disconnected
//   failing       as granted, and every change is refused
//   stale         as on, with Otto's Read calendar allowed before Otto last changed

import type {
  BridgeCommand,
  ClawtrateState,
  ConnectionsState,
  GoogleAccount,
  GoogleActivity,
} from "@clawtrate/core";

const SCENES = ["on", "granted", "disconnected", "failing", "stale"] as const;
export type ConnectionsScene = (typeof SCENES)[number];

export const isConnectionsScene = (value: string | null): value is ConnectionsScene =>
  SCENES.some((scene) => scene === value);

const DESK: GoogleAccount = {
  id: "account-desk",
  address: "desk@example.com",
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  allowed: [],
  renew: [],
  stored: [],
};
const CLUB: GoogleAccount = {
  id: "account-club",
  address: "club@example.com",
  state: "connected",
  confirmed: false,
  offered: ["read", "draft", "calendar-read"],
  allowed: [],
  renew: [],
  stored: [],
};

let failing = false;

export function connectionsScene(scene: ConnectionsScene, state: ClawtrateState): ClawtrateState {
  failing = scene === "failing";
  const desk: GoogleAccount =
    scene === "disconnected"
      ? { ...DESK, state: "disconnected", offered: [] }
      : scene === "granted" || scene === "failing"
        ? {
            ...DESK,
            allowed: [{ botId: "otto", ability: "calendar-read" }],
            stored: [{ botId: "otto", ability: "calendar-read" }],
          }
        : scene === "stale"
          ? {
              ...DESK,
              renew: [{ botId: "otto", ability: "calendar-read" }],
              stored: [{ botId: "otto", ability: "calendar-read" }],
            }
          : DESK;
  const connections: ConnectionsState = { reviewed: 1, accounts: [desk, CLUB] };
  return {
    ...state,
    connection: { ...state.connection, engine: true, computer: "Devbox" },
    connections,
  };
}

/** Today's two attempts on desk, minutes before the page's clock: Otto's allowed, Pip's refused. */
function activity(connectionId: string): GoogleActivity[] {
  if (connectionId !== DESK.id) return [];
  const now = Date.now();
  return [
    {
      id: 2,
      at: now - 4 * 60_000,
      botId: "pip",
      botName: "Pip",
      ability: "read",
      outcome: "blocked",
    },
    {
      id: 1,
      at: now - 11 * 60_000,
      botId: "otto",
      botName: "Otto",
      ability: "calendar-read",
      outcome: "ok",
    },
  ];
}

export function connectionsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  if (
    command.type !== "setGoogleAccess" &&
    command.type !== "disconnectGoogle" &&
    command.type !== "readGoogleActivity"
  )
    return undefined;
  const state = get();
  const held = state.connections;
  const account = held?.accounts.find((each) => each.id === command.connectionId);
  if (!held || !account) return Promise.reject(new Error("This isn't available yet."));
  if (command.type === "readGoogleActivity") return Promise.resolve(activity(account.id));
  if (failing) return Promise.reject(new Error("The bot or account has changed."));
  const change = (next: GoogleAccount) =>
    set({
      ...state,
      connections: {
        reviewed: held.reviewed + 1,
        accounts: held.accounts.map((each) => (each.id === next.id ? next : each)),
      },
    });
  if (command.type === "disconnectGoogle") {
    change({
      ...account,
      state: "disconnected",
      offered: [],
      allowed: [],
      renew: [],
      stored: [],
    });
    return Promise.resolve();
  }
  const { botId, abilities, mode } = command;
  const other = (each: { botId: string; ability: string }) =>
    each.botId !== botId || !abilities.includes(each.ability as never);
  const others = account.allowed.filter(other);
  const kept = account.stored.filter(other);
  change({
    ...account,
    allowed: mode === "allow" ? [...others, { botId, ability: abilities[0]! }] : others,
    renew: account.renew.filter(other),
    stored: mode === "allow" ? [...kept, { botId, ability: abilities[0]! }] : kept,
  });
  return Promise.resolve();
}
