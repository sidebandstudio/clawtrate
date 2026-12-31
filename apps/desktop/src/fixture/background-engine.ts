// This Mac's background engine in the fixture (`?background=`): the host is the desktop app on a
// Mac, and tells the window what it found there. `background` names it: a state (`starting`,
// `no-answer`, `stopped-both`, `stopped-launcher`, `stopped-service`, `stopped-neither`, `held`,
// `too-old`, `too-old-by-hand` where the app can't update it, `too-new`, `gone`), its update as it
// goes on (`updating`, `update-waits`), restarts it (`restarting`, `restarting-long`) or didn't go through (`update-failed`), one held closed after an
// update that has no way back from here (`held-by-hand`) or whose data couldn't be copied
// (`held-no-copy`), lost the copy to put back (`held-copy-gone`) or waits for a file (`held-blocked`), and its way back as it goes on (`going-back`) or failed (`back-failed`), the app on its bots
// while they load (`loading`) or with them read (`ready`), or an open one with an offer
// (`device-removed`, `computer-removed`, `opened-without`, `unfinished`, `session-unreadable`,
// `sharing-off`, `no-secure-storage`, `let-in`), with sharing off too (`…-sharing-off`),
// or with none (`bare`), waiting for a yes there (`waiting`), or that wait ended (`declined`,
// `expired`, `closed`), or none could start (`nobody`). The app is on its bots, or beside an engine of its own with `-beside`.
// Two are only beside: `both-beside`, a bot on each side, and `own-empty-beside`, the app's own engine
// with none; the background engine is listed there as the host lists it.
// `phones-out`: on its bots as one of its devices, while no phone can reach it, with Tailscale there to
// let them in; `phones-out-wifi` with the Wi-Fi alone.
// `answer` (`?backgroundanswer=`) is what every press ends in: `done` unless named. `port-in-use`,
// `not-started` and `login-items` are Start's; `tailscale-…` and `wifi-…`, with why, are Let devices in's, by that way.

import {
  BACKGROUND_ENGINE_SAYS,
  WHILE_OPEN,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BotHome,
  type BridgeCommand,
  type ClawtrateState,
  type LetInWay,
  type TailscaleProblem,
  type WifiProblem,
} from "@clawtrate/core";
import { PICTURE_WAIT_HERE } from "./other-computer.ts";

const STATES = ["starting", "no-answer", "held", "too-old", "too-new", "gone"] as const;
const OFFERS = [
  "device-removed",
  "computer-removed",
  "opened-without",
  "unfinished",
  "session-unreadable",
  "sharing-off",
  "no-secure-storage",
  "let-in",
] as const;
const ANSWERS = [
  "done",
  "changed",
  "sharing-off",
  "working",
  "sending",
  "busy",
  "failed",
  "refused",
  "port-in-use",
  "not-started",
  "login-items",
] as const;

const TAILSCALE: readonly TailscaleProblem[] = [
  "not-found",
  "not-running",
  "not-signed-in",
  "no-https",
  "no-port",
  "slow",
  "refused",
];
const WIFI: Record<string, WifiProblem> = {
  "wifi-port-taken": { kind: "port-taken", port: 4791 },
  "wifi-key-gone": { kind: "no-key", why: "gone" },
  "wifi-key-unreadable": { kind: "no-key", why: "unreadable" },
  "wifi-failed": { kind: "failed" },
};

/** Why Let devices in didn't by `way`, for `answer`; undefined for any other, which lets them in. */
function notLetIn(way: LetInWay, answer: string | null): BackgroundEngineAnswer | undefined {
  const tailscale = TAILSCALE.find((why) => `tailscale-${why}` === answer);
  if (tailscale && way === "tailscale") return { kind: "not-let-in", tailscale };
  const wifi = answer === null ? undefined : WIFI[answer];
  return wifi && way === "wifi" ? { kind: "not-let-in", wifi } : undefined;
}

/** What the host tells the window for `background`, or null for a name it doesn't know. */
export function backgroundEngineOf(background: string): BackgroundEngine | null {
  const beside = background.endsWith("-beside");
  const app = beside ? "beside" : "on";
  const name = beside ? background.slice(0, -"-beside".length) : background;
  const stopped = /^stopped-(both|launcher|service|neither)$/.exec(name)?.[1];
  if (stopped)
    return {
      state: "stopped",
      service: stopped === "both" || stopped === "service",
      launcher: stopped === "both" || stopped === "launcher",
      app,
    };
  const state = STATES.find((each) => each === name);
  const old = { state: "too-old", version: "1.4.0", launcher: true, app } as const;
  if (state === "too-old") return old;
  if (name === "too-old-by-hand") return { state: "too-old", version: "1.4.0", app };
  if (name === "updating") return { ...old, update: { state: "running" } };
  if (name === "restarting" || name === "restarting-long") {
    const long = name === "restarting-long" && { long: true as const };
    const update = { state: "running", restarting: true, ...long } as const;
    return { state: "stopped", service: true, launcher: true, update, app };
  }
  if (name === "update-waits") return { ...old, update: { state: "waiting" } };
  if (name === "update-failed") return { ...old, update: { state: "failed", why: "no-feed" } };
  if (state === "too-new") return { state, version: "1.6.0", app };
  const held = { state: "held", version: "1.5.0", why: "failing", app } as const;
  const goesBack = { ...held, launcher: true, back: "1.4.0" } as const;
  if (state === "held") return goesBack;
  if (name === "held-by-hand") return held;
  if (name === "held-no-copy") return { ...goesBack, why: "no-copy" };
  if (name === "held-copy-gone") return { state: "held", version: "1.5.0", app };
  if (name === "held-blocked")
    return {
      ...held,
      why: "blocked",
      retries: true,
      reason: "Another program is using ~/.clawtrate-engine/engine-start.json.",
    };
  if (name === "going-back") return { ...goesBack, update: { state: "running", back: true } };
  if (name === "back-failed")
    return { ...goesBack, update: { state: "failed", back: true, why: "rolled-back" } };
  if (state) return { state, app };
  const open = { state: "open", version: "1.5.0", sharing: true, app } as const;
  if (name === "loading" || name === "ready" || name === "bare") return open;
  if (!beside && name in PHONES_OUT) return open;
  if (beside && (name === "both" || name === "own-empty")) return open;
  if (name === "waiting") return { ...open, join: PICTURE_WAIT_HERE };
  const ended = (["declined", "expired", "closed", "nobody"] as const).find(
    (each) => each === name,
  );
  if (ended) return { ...open, offer: "unfinished", join: { ...PICTURE_WAIT_HERE, ended } };
  const off = name.endsWith("-sharing-off") && name !== "sharing-off";
  const offer = OFFERS.find(
    (each) => each === (off ? name.slice(0, -"-sharing-off".length) : name),
  );
  if (offer === undefined) return null;
  return { ...open, sharing: !(off || offer === "sharing-off"), offer };
}

/** What the engine there says to a device of it while no phone can reach it. */
const PHONES_OUT: Record<string, Partial<ClawtrateState["connection"]>> = Object.fromEntries(
  (["phones-out", "phones-out-wifi"] as const).map((name) => [
    name,
    {
      scopes: ["read", "operate", "manage"],
      googleAccounts: false,
      phoneCodes: true,
      tunnel: { on: false, available: name === "phones-out" },
      lan: { on: false, listening: false },
    },
  ]),
);

/** Whether the app on `background` has its bots read. */
export const readThere = (background: string): boolean =>
  background === "ready" || background in PHONES_OUT;

/**
 * The state as the host has it for `background`: on its bots, the app's connection waits for them,
 * none read yet, unless they are (`ready`); beside, it is on its own engine as ever, as its owner.
 */
export function onBackgroundEngine(
  state: ClawtrateState,
  engine: BackgroundEngine,
  ready: boolean,
  background = "",
): ClawtrateState {
  const connection = {
    ...state.connection,
    engine: true as const,
    computer: "this Mac",
    scopes: [...new Set([...state.connection.scopes, "owner", "manage"])],
    backgroundEngine: {
      ...engine,
      ...(engine.offer === "let-in" && state.bots.length > 0 && { lists: true as const }),
    },
    ...PHONES_OUT[background],
  };
  if (engine.app === "beside") return { ...state, connection };
  // Its name on the network, said only once that engine has let the app in.
  if (ready) connection.gatewayName = "studio.local";
  if (ready) {
    const { gatewayId, target, connectedAt } = connection;
    const read = { gatewayId, target, connectedAt };
    return {
      ...state,
      discovery: { ...state.discovery, tasksRead: read, botsRead: read },
      connection,
    };
  }
  return {
    ...state,
    bots: [],
    tasksByBot: {},
    discovery: { ...state.discovery, tasksRead: null, botsRead: null },
    connection: { ...connection, status: engine.state === "open" ? "connecting" : "reconnecting" },
  };
}

/**
 * The two sides of this Mac as the host lists them, by its names. `both-beside`: the app on its own
 * engine with Otto, and the background engine with Pip. `own-empty-beside`: the app's own engine with
 * no bots, and the app on the background engine with both. Any other state lists none.
 */
export function withBothSides(state: ClawtrateState, background: string): ClawtrateState {
  if (background !== "both-beside" && background !== "own-empty-beside") return state;
  const empty = background === "own-empty-beside";
  const side = (current: boolean, ids: readonly string[]) => ({
    current,
    connected: true,
    gatewayId: current ? state.connection.gatewayId : "other-side",
    bots: state.bots.filter((bot) => ids.includes(bot.id)),
    tasksByBot: Object.fromEntries(ids.map((id) => [id, state.tasksByBot[id] ?? []])),
  });
  const own: BotHome = {
    ...side(!empty, empty ? [] : ["otto"]),
    id: "here",
    name: `This Mac, ${WHILE_OPEN}`,
    kind: "here",
  };
  const other: BotHome = {
    ...side(empty, empty ? ["otto", "pip"] : ["pip"]),
    id: "background",
    name: "This Mac",
    ownName: "This Mac",
    kind: "code",
    thisMac: true,
  };
  const { id: botHomeId, bots, tasksByBot } = empty ? other : own;
  return { ...state, bots, tasksByBot, botHomeId, botHomes: [own, other] };
}

/** The answer to a background engine command, or undefined for any other command. */
export function backgroundEngineAnswer(
  command: BridgeCommand,
  answer: string | null,
  later: (run: () => void) => void,
): { value: Promise<unknown> } | undefined {
  if (!command.type.startsWith("backgroundEngine")) return undefined;
  // A screen's own look tells nothing more here.
  if (command.type === "backgroundEngineCheck") return { value: Promise.resolve(undefined) };
  // Its button is there only while a wait is, so there was one to end.
  if (command.type === "backgroundEngineCancel") return { value: Promise.resolve(true) };
  const out = command.type === "backgroundEngineLetIn" ? notLetIn(command.way, answer) : undefined;
  if (out) return { value: new Promise((resolve) => later(() => resolve(out))) };
  const kind = ANSWERS.find((each) => each === answer) ?? "done";
  // Busy and refused say why, in the host's own words for another press under way, and for a
  // button not for what is so now.
  const said: BackgroundEngineAnswer =
    kind === "busy"
      ? { kind, message: BACKGROUND_ENGINE_SAYS.pressing }
      : kind === "refused"
        ? { kind, message: BACKGROUND_ENGINE_SAYS["not-offered"] }
        : kind === "port-in-use"
          ? { kind: "not-started", why: kind, port: 4790 }
          : kind === "not-started"
            ? { kind, why: "failed" }
            : kind === "login-items"
              ? { kind: "not-started", why: "failed", loginItems: true }
              : { kind };
  return { value: new Promise((resolve) => later(() => resolve(said))) };
}
