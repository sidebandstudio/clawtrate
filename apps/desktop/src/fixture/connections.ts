// Settings › Connections on the engine's owner (#3635, #4249): `connections=<scene>` gives the
// fixture two Google accounts with stand-in addresses, and answers the section's commands as the
// engine's client would, short of the engine. No account is real and nothing goes anywhere.
//   on            desk@example.com connected and confirmed, every bot off; club@example.com waiting
//                 to be confirmed; two attempts on desk today, one allowed and one refused
//   granted       as on, with every bot allowed something on desk, Otto to read the calendar
//   reconnect     as on, with desk needing to sign in again, which took every bot's access to it
//   disconnected  as on, with desk disconnected
//   failing       as granted, and every change is refused
//   stale         as on, with Otto's Read calendar allowed before Otto last changed
//   older         as on, from an engine that doesn't say whether each grant still works
//   calendar      as on, with club confirmed and connected for the calendar alone, and Pip under a
//                 long name
//   quiet         as on, with no attempts today
//   unreadable    as granted, with club's attempts unreadable
//   alone         desk alone, with only Otto allowed something on it
//   asking        as on, with Pip allowed to save drafts and set to ask before sending on desk, and
//                 a third attempt today: Pip's email, refused
//   pressed       as asking, with two emails of Pip's today in place of the one: Gmail never confirmed
//                 the older, and a Send pressed on another device was refused on the newer
//   asked         as on, with Pip set to ask before sending before Pip last changed
//   mixed         both connected, club for the calendar alone: Pip allowed on each, Otto on desk,
//                 Marlow's access turned off as it changed, and the other bots with none
//   paused        as mixed, while the engine can't open Pip's settings file
//   partly        as mixed, and every change on club is refused
//   botless       as on, with no bots
//   none          no account
//   lost          as on, with desk's drafts no longer given by the account
//   left          as on, with desk disconnected here and its removal at Google not finished
// Connecting and taking away an account is offered with `google=`, as this Mac's own engine offers
// it: `google=mail,calendar`, or one of them. `google=off` offers no sign-in, and Disconnect alone.
// A bot works while the browser is open, so the list moves on with the account as it was; and a
// sign-in answers before the list has what it did, as the desktop app's does.
//   &ends=<kind>      how the next sign-in ends: `waiting` until it is cancelled, `dropped` as the
//                     engine's connection goes and comes back, or any of GoogleSignIn's kinds; by
//                     default the account it asked for is connected
//   &lists=never      the list never gets what a sign-in did
//   &gives=<ability>  what Google gives of what was asked: this ability alone
//   &removal=<kind>   what becomes of a removal: any of GoogleRemoval's kinds; by default
//                     `disconnected`, or `removed-here` when only this computer's sign-in goes
//   &mail=1, &mail=3  the emails that wait on the account when the question is asked
// `&changes=<n>` takes that many changes of access; each after them is refused.
// `&sendchoice=on` offers the choice of Off or Ask for sending email, as the engine does to its owner
// on its own computer; `&sendchoice=elsewhere` as the engine does to anyone else.

import type {
  BridgeCommand,
  ClawtrateState,
  ConnectionsState,
  GoogleAbility,
  GoogleAccount,
  GoogleActivity,
  GoogleGroup,
  GoogleRemoval,
  GoogleRemovalAction,
  GoogleRemovalQuestion,
  GoogleSendActivity,
  GoogleSignIn,
  GoogleSignInAsk,
} from "@clawtrate/core";

const SCENES = [
  "on",
  "granted",
  "reconnect",
  "disconnected",
  "failing",
  "stale",
  "older",
  "calendar",
  "quiet",
  "unreadable",
  "alone",
  "asking",
  "guessed",
  "pressed",
  "asked",
  "mixed",
  "paused",
  "partly",
  "botless",
  "none",
  "lost",
  "left",
] as const;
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

/**
 * `account` once it needs signing in again, as the engine sends it: nothing can be used, no bot has
 * access any more, and what its sign-in had permission for is only kept.
 */
const away = ({ held = [], ...account }: GoogleAccount): GoogleAccount => {
  const had = account.offered.length > 0 ? account.offered : held;
  return {
    ...account,
    state: "needs-reconnect",
    offered: [],
    ...(had.length > 0 && { held: had }),
    bots: [],
  };
};

/** The account a new sign-in connects. */
const GARDEN: GoogleAccount = {
  ...DESK,
  id: "account-garden",
  address: "garden@example.com",
};
const GIVEN: Record<GoogleGroup, readonly GoogleAbility[]> = {
  mail: ["read", "draft"],
  calendar: ["calendar-read"],
};

/** Pip's long name (`calendar`). */
const LONG_NAME = "The allotment society's newsletter helper";

let failing = false;
/** How many changes of access are taken before each is refused (`&changes=`). */
let changesLeft = Infinity;
/** Every change on club is refused (`partly`). */
let clubFails = false;
/** What today's attempts read as: two on desk, and one on an account that isn't connected
 *  (`guessed`), none at all, or club's unreadable. */
let reads: "two" | "none" | "unreadable" | "sending" | "pressed" | "guessed" = "two";

/** Every bot allowed something on desk (`granted`), in the bots' order. */
const EVERY_BOT: GoogleAccount["bots"] = [
  { botId: "clawtrate-main-bot", allowed: ["read"], renew: [], stored: true },
  { botId: "marlow", allowed: ["draft"], renew: [], stored: true },
  { botId: "otto", allowed: ["calendar-read"], renew: [], stored: true },
  { botId: "pip", allowed: ["read", "draft"], renew: [], stored: true },
  { botId: "quartermaster", allowed: ["calendar-read"], renew: [], stored: true },
];

/** Pip, Otto and Marlow each their own on desk, and Pip the calendar on club (`mixed`). */
const SOME_ON_DESK: GoogleAccount["bots"] = [
  { botId: "marlow", allowed: [], renew: ["read"], stored: true },
  { botId: "otto", allowed: ["calendar-read"], renew: [], stored: true },
  { botId: "pip", allowed: ["read", "draft"], renew: [], stored: true },
];
const PIP_ON_CLUB: GoogleAccount["bots"] = [
  { botId: "pip", allowed: ["calendar-read"], renew: [], stored: true },
];

/** How the next sign-in and removal end, from the address. */
let answers = new URLSearchParams();
/** Ends the sign-in that waits, as Cancel does. */
let endSignIn: (() => void) | null = null;
/** The removal the last question was for, until it is answered. */
let asked: { id: string; connectionId: string; action: GoogleRemovalAction } | null = null;
let questions = 0;

export function connectionsScene(
  scene: ConnectionsScene,
  state: ClawtrateState,
  params: URLSearchParams,
): ClawtrateState {
  answers = params;
  // Sending is offered wherever a sign-in for Gmail is.
  const google = params.get("google") ?? (params.get("sendchoice") === "on" ? "mail,calendar" : "");
  const groups = (["mail", "calendar"] as const).filter((group) =>
    google.split(",").includes(group),
  );
  failing = scene === "failing";
  clubFails = scene === "partly";
  changesLeft = Number(params.get("changes") ?? Infinity);
  reads =
    scene === "quiet"
      ? "none"
      : scene === "unreadable"
        ? "unreadable"
        : scene === "asking"
          ? "sending"
          : scene === "pressed"
            ? "pressed"
            : scene === "guessed"
              ? "guessed"
              : "two";
  const desk: GoogleAccount =
    scene === "disconnected"
      ? { ...DESK, state: "disconnected", offered: [] }
      : scene === "granted" || scene === "failing" || scene === "unreadable"
        ? { ...DESK, bots: EVERY_BOT }
        : scene === "reconnect"
          ? away(DESK)
          : scene === "asking" || scene === "pressed"
            ? {
                ...DESK,
                bots: [{ botId: "pip", allowed: ["draft"], renew: [], send: "ask", stored: true }],
              }
            : scene === "asked"
              ? {
                  ...DESK,
                  bots: [{ botId: "pip", allowed: [], renew: [], send: "stale", stored: true }],
                }
              : scene === "alone"
                ? {
                    ...DESK,
                    bots: [{ botId: "otto", allowed: ["calendar-read"], renew: [], stored: true }],
                  }
                : scene === "stale"
                  ? {
                      ...DESK,
                      bots: [
                        { botId: "otto", allowed: [], renew: ["calendar-read"], stored: true },
                      ],
                    }
                  : ["mixed", "paused", "partly"].includes(scene)
                    ? { ...DESK, bots: SOME_ON_DESK }
                    : scene === "lost"
                      ? {
                          ...DESK,
                          offered: ["read", "calendar-read"],
                          scopeLoss: [{ ability: "draft", reason: "removed" }],
                        }
                      : scene === "left"
                        ? { ...away(DESK), revokePending: true }
                        : DESK;
  const accounts: GoogleAccount[] =
    scene === "older"
      ? [desk, CLUB].map((each) => ({ ...each, confirmed: false, grantsKnown: false }))
      : scene === "calendar"
        ? [desk, { ...CLUB, confirmed: true, offered: ["calendar-read" as const] }]
        : ["mixed", "paused", "partly"].includes(scene)
          ? [
              desk,
              { ...CLUB, confirmed: true, offered: ["calendar-read" as const], bots: PIP_ON_CLUB },
            ]
          : scene === "none"
            ? []
            : scene === "alone"
              ? [desk]
              : [desk, CLUB];
  if (scene === "paused")
    for (const each of accounts)
      each.bots = each.bots.map((bot) => (bot.botId === "pip" ? { ...bot, paused: true } : bot));
  const connections: ConnectionsState = { reviewed: 1, accounts };
  return {
    ...state,
    ...(scene === "calendar" && {
      bots: state.bots.map((bot) => (bot.id === "pip" ? { ...bot, name: LONG_NAME } : bot)),
    }),
    ...(scene === "botless" && { bots: [] }),
    connection: {
      ...state.connection,
      engine: true,
      computer: "Devbox",
      ...((groups.length > 0 || google === "off") && { google: { groups, disconnect: true } }),
    },
    connections,
  };
}

/** Today's two attempts on desk, minutes before the page's clock: Otto's allowed, Pip's refused. */
function activity(connectionId: string): GoogleActivity[] {
  if (connectionId !== DESK.id || reads === "none") return [];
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

/** Pip's try on an account that isn't connected, a minute before the page's clock (`guessed`). */
function guesses(): GoogleActivity[] {
  if (reads !== "guessed") return [];
  const at = Date.now() - 60_000;
  return [{ id: 1, at, botId: "pip", botName: "Pip", ability: "read", outcome: "blocked" }];
}

/**
 * Pip's email on desk, two minutes before the page's clock, refused (`asking`); or one Gmail never
 * confirmed then, and a minute later a press on another's Send, refused (`pressed`).
 */
function sends(connectionId: string): GoogleSendActivity[] {
  if (connectionId !== DESK.id || (reads !== "sending" && reads !== "pressed")) return [];
  const at = Date.now() - 2 * 60_000;
  const email = { id: 3, at, botId: "pip", botName: "Pip", ability: "send" as const };
  if (reads === "sending") return [{ ...email, outcome: "denied" }];
  return [
    { ...email, id: 5, at: at + 60_000, outcome: "blocked", pressedBy: { device: "Kitchen iPad" } },
    { ...email, outcome: "failed", unconfirmed: true },
  ];
}

/** The list with `account` as it is now, in its place, or last when it is new. */
const withAccount = (state: ClawtrateState, account: GoogleAccount): ClawtrateState => {
  const held = state.connections ?? { reviewed: 0, accounts: [] };
  const known = held.accounts.some((each) => each.id === account.id);
  return {
    ...state,
    connections: {
      reviewed: held.reviewed + 1,
      accounts: known
        ? held.accounts.map((each) => (each.id === account.id ? account : each))
        : [...held.accounts, account],
    },
  };
};

const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The presses answered as made while the connection was replaced. */
let moves = 0;

async function signIn(
  ask: GoogleSignInAsk,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<GoogleSignIn> {
  if (moves < Number(answers.get("moves") ?? 0)) {
    moves += 1;
    return { kind: "moved" };
  }
  const ends = answers.get("ends");
  const moveOn = (state: ClawtrateState): ClawtrateState =>
    state.connections
      ? {
          ...state,
          connections: { ...state.connections, reviewed: state.connections.reviewed + 1 },
        }
      : state;
  set(moveOn(get()));
  /** The answer goes first, and the list with the account as it left it comes after. */
  const answered = (
    kind: "connected" | "already-connected",
    account: GoogleAccount,
    changed = true,
  ): GoogleSignIn => {
    if (changed && answers.get("lists") !== "never")
      void after(60).then(() => set(withAccount(get(), account)));
    const now = get().connections?.reviewed ?? 0;
    return { kind, connectionId: account.id, reviewed: changed ? now + 1 : now };
  };
  if (ends === "waiting") {
    await new Promise<void>((end) => {
      endSignIn = end;
    });
    endSignIn = null;
    return { kind: "cancelled" };
  }
  if (ends === "dropped") {
    const { connections, ...rest } = get();
    set({ ...rest, connection: { ...rest.connection, status: "reconnecting" } });
    await after(60);
    void after(60).then(() =>
      set({
        ...get(),
        connection: { ...get().connection, status: "connected" },
        ...(connections && { connections }),
      }),
    );
    return { kind: "failed" };
  }
  if (ends === "already-connected") {
    const desk = get().connections?.accounts.find((each) => each.id === DESK.id) ?? DESK;
    // Google lists the app again for an account disconnected here: the engine says that first.
    return desk.state === "disconnected"
      ? answered(ends, { ...away(desk), revokePending: true })
      : answered(ends, desk, false);
  }
  if (ends) return { kind: ends } as GoogleSignIn;
  const was =
    ask.kind === "connect"
      ? GARDEN
      : get().connections?.accounts.find((each) => each.id === ask.connectionId);
  if (!was) return { kind: "failed" };
  const wanted = (ask.kind === "add" ? [ask.group] : ask.groups).flatMap((group) => GIVEN[group]);
  const gives = answers.get("gives");
  const given = wanted.filter((ability) => gives === null || ability === gives);
  const { revokePending: _pending, scopeLoss: _loss, held: _held, ...rest } = was;
  return answered("connected", {
    ...rest,
    state: "connected",
    confirmed: true,
    offered: DESK.offered.filter(
      (ability) => given.includes(ability) || (ask.kind === "add" && was.offered.includes(ability)),
    ),
  });
}

function removalAsk(connectionId: string, action: GoogleRemovalAction): GoogleRemovalQuestion {
  if (answers.get("removal") === "refused") return { kind: "failed" };
  asked = { id: `question-${++questions}`, connectionId, action };
  const waiting = Number(answers.get("mail") ?? 0);
  return {
    kind: "ask",
    id: asked.id,
    waiting,
    ...(waiting === 1 && { email: { bot: "Pip", subject: "Plot 14's key" } }),
  };
}

function removalAnswer(
  id: string,
  yes: boolean,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): GoogleRemoval {
  const question = asked;
  asked = null;
  if (!question || question.id !== id) return { kind: "failed" };
  if (!yes) return { kind: "cancelled" };
  const account = get().connections?.accounts.find((each) => each.id === question.connectionId);
  if (!account) return { kind: "failed" };
  const kind = (answers.get("removal") ??
    (question.action === "forget" ? "removed-here" : "disconnected")) as GoogleRemoval["kind"];
  const { revokePending: _pending, scopeLoss: _loss, held: _held, ...rest } = account;
  // As for a sign-in, the answer goes before the list has it.
  const later = (left: GoogleAccount) => void after(60).then(() => set(withAccount(get(), left)));
  if (kind === "disconnected" || kind === "removed-here")
    later({ ...rest, state: "disconnected", offered: [], bots: [] });
  else if (kind === "google-unconfirmed" || kind === "credential-kept")
    later({ ...away(account), revokePending: true });
  return { kind };
}

export function connectionsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  switch (command.type) {
    case "googleSignIn":
      return signIn(command.ask, get, set);
    case "googleSignInCancel":
      endSignIn?.();
      return Promise.resolve({ kind: "ending" });
    case "googleRemovalAsk":
      return Promise.resolve(removalAsk(command.connectionId, command.action));
    case "googleRemovalAnswer":
      return Promise.resolve(removalAnswer(command.id, command.yes, get, set));
  }
  if (
    command.type !== "setGoogleAccess" &&
    command.type !== "setGoogleSend" &&
    command.type !== "removeGoogleAccess" &&
    command.type !== "readGoogleActivity" &&
    command.type !== "readGoogleSendActivity"
  )
    return undefined;
  if (command.connectionId === null)
    return Promise.resolve(command.type === "readGoogleActivity" ? guesses() : []);
  const state = get();
  const held = state.connections;
  const account = held?.accounts.find((each) => each.id === command.connectionId);
  if (!held || !account) return Promise.reject(new Error("This isn't available yet."));
  if (command.type === "readGoogleActivity" || command.type === "readGoogleSendActivity")
    return reads === "unreadable" && account.id === CLUB.id
      ? Promise.reject(new Error("This isn't available yet."))
      : Promise.resolve(
          command.type === "readGoogleActivity" ? activity(account.id) : sends(account.id),
        );
  if (failing || (clubFails && account.id === CLUB.id) || changesLeft-- <= 0)
    return Promise.reject(new Error("The bot or account has changed."));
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
  // Remove takes everything the bot holds there.
  if (command.type === "removeGoogleAccess") {
    change({ ...account, bots: others });
    return Promise.resolve([]);
  }
  // As the engine keeps them: an Off drops the grant, an Allow is current, and drafts turned off
  // take sending with them.
  const was = account.bots.find((each) => each.botId === botId);
  if (command.type === "setGoogleSend") {
    const { send: _was, ...rest } = was ?? { botId, allowed: [], renew: [], stored: false };
    const asks = command.mode === "ask";
    const stored = asks || rest.allowed.length > 0 || rest.renew.length > 0;
    change({
      ...account,
      bots: stored
        ? [...others, { ...rest, ...(asks && { send: "ask" as const }), stored }]
        : others,
    });
    return Promise.resolve();
  }
  const { abilities, mode } = command;
  const send = mode === "off" && abilities.includes("draft") ? undefined : was?.send;
  const left = (list: readonly GoogleAbility[]) =>
    list.filter((ability) => !abilities.includes(ability));
  const allowed = [...left(was?.allowed ?? []), ...(mode === "allow" ? abilities : [])];
  const renew = left(was?.renew ?? []);
  const stored = allowed.length > 0 || renew.length > 0 || send !== undefined;
  change({
    ...account,
    bots: stored ? [...others, { botId, allowed, renew, ...(send && { send }), stored }] : others,
  });
  return Promise.resolve();
}
