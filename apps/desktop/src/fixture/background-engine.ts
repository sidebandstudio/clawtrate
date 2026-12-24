// This Mac's background engine in the fixture (`?background=`): the host is the desktop app on a
// Mac, and tells the window what it found there. `background` names it: a state (`starting`,
// `no-answer`, `stopped-both`, `stopped-launcher`, `stopped-service`, `stopped-neither`, `held`,
// `too-old`, `too-new`, `gone`), the app on its bots while they load (`loading`) or with them read
// (`ready`), or an open one
// with an offer (`device-removed`, `computer-removed`, `opened-without`, `unfinished`,
// `session-unreadable`, `sharing-off`, `no-secure-storage`, `let-in`), with sharing off too (`…-sharing-off`),
// or with none (`bare`), waiting for a yes there (`waiting`), or that wait ended (`declined`,
// `expired`, `closed`), or none could start (`nobody`). The app is on its bots, or beside an engine of its own with `-beside`.
// `answer` (`?backgroundanswer=`) is what every press ends in: `done` unless named.

import {
  BACKGROUND_ENGINE_SAYS,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BridgeCommand,
  type ClawtrateState,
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
] as const;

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
  if (state === "too-old") return { state, version: "1.4.0", app };
  if (state === "too-new") return { state, version: "1.6.0", app };
  if (state === "held") return { state, version: "1.5.0", why: "failing", app };
  if (state) return { state, app };
  const open = { state: "open", version: "1.5.0", sharing: true, app } as const;
  if (name === "loading" || name === "ready" || name === "bare") return open;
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

/**
 * The state as the host has it for `background`: on its bots, the app's connection waits for them,
 * none read yet, unless they are (`ready`); beside, it is on its own engine as ever, as its owner.
 */
export function onBackgroundEngine(
  state: ClawtrateState,
  engine: BackgroundEngine,
  ready: boolean,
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
  };
  if (engine.app === "beside") return { ...state, connection };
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
  const kind = ANSWERS.find((each) => each === answer) ?? "done";
  // Busy and refused say why, in the host's own words for another press under way, and for a
  // button not for what is so now.
  const said: BackgroundEngineAnswer =
    kind === "busy"
      ? { kind, message: BACKGROUND_ENGINE_SAYS.pressing }
      : kind === "refused"
        ? { kind, message: BACKGROUND_ENGINE_SAYS["not-offered"] }
        : { kind };
  return { value: new Promise((resolve) => later(() => resolve(said))) };
}
