// Settings › App access on the engine's owner (#3635): `connections=<scene>` gives the fixture two
// Google accounts with stand-in addresses, and answers the section's commands as the engine's
// client would, short of the engine. No account is real and nothing goes anywhere.
//   on            desk@example.com connected and confirmed, every bot off; club@example.com waiting
//                 to be confirmed; two attempts on desk today, one allowed and one refused
//   granted       as on, with Otto allowed to read the calendar on desk
//   disconnected  as on, with desk disconnected
//   failing       as granted, and every change is refused
//   stale         as on, with Otto's Read calendar allowed before Otto last changed
//   older         as on, from an engine that doesn't say whether each grant still works
//   calendar      as on, with club confirmed and connected for the calendar alone, and Pip under a
//                 long name

import type {
  BridgeCommand,
  ClawtrateState,
  ConnectionsState,
  GoogleAbility,
  GoogleAccount,
  GoogleActivity,
} from "@clawtrate/core";

const SCENES = ["on", "granted", "disconnected", "failing", "stale", "older", "calendar"] as const;
export type ConnectionsScene = (typeof SCENES)[number];

export const isConnectionsScene = (value: string | null): value is ConnectionsScene =>
  SCENES.some((scene) => scene === value);

const DESK: GoogleAccount = {
  id: "account-desk",
  address: "desk@example.com",
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  grantsKnown: true,
  bots: [],
};
const CLUB: GoogleAccount = {
  id: "account-club",
  address: "club@example.com",
  state: "connected",
  confirmed: false,
  offered: ["read", "draft", "calendar-read"],
  grantsKnown: true,
  bots: [],
};

/** Pip's long name (`calendar`). */
const LONG_NAME = "The allotment society's newsletter helper";

let failing = false;

export function connectionsScene(scene: ConnectionsScene, state: ClawtrateState): ClawtrateState {
  failing = scene === "failing";
  const desk: GoogleAccount =
    scene === "disconnected"
      ? { ...DESK, state: "disconnected", offered: [] }
      : scene === "granted" || scene === "failing"
        ? {
            ...DESK,
            bots: [{ botId: "otto", allowed: ["calendar-read"], renew: [], stored: true }],
          }
        : scene === "stale"
          ? {
              ...DESK,
              bots: [{ botId: "otto", allowed: [], renew: ["calendar-read"], stored: true }],
            }
          : DESK;
  const accounts =
    scene === "older"
      ? [desk, CLUB].map((each) => ({ ...each, confirmed: false, grantsKnown: false }))
      : scene === "calendar"
        ? [desk, { ...CLUB, confirmed: true, offered: ["calendar-read" as const] }]
        : [desk, CLUB];
  const connections: ConnectionsState = { reviewed: 1, accounts };
  return {
    ...state,
    ...(scene === "calendar" && {
      bots: state.bots.map((bot) => (bot.id === "pip" ? { ...bot, name: LONG_NAME } : bot)),
    }),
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
  if (command.type !== "setGoogleAccess" && command.type !== "readGoogleActivity") return undefined;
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
  const { botId } = command;
  const others = account.bots.filter((each) => each.botId !== botId);
  // As the engine keeps them: an Off drops the grant, an Allow is current.
  const { abilities, mode } = command;
  const was = account.bots.find((each) => each.botId === botId);
  const left = (list: readonly GoogleAbility[]) =>
    list.filter((ability) => !abilities.includes(ability));
  const allowed = [...left(was?.allowed ?? []), ...(mode === "allow" ? abilities : [])];
  const renew = left(was?.renew ?? []);
  const stored = allowed.length > 0 || renew.length > 0;
  change({
    ...account,
    bots: stored ? [...others, { botId, allowed, renew, stored }] : others,
  });
  return Promise.resolve();
}
