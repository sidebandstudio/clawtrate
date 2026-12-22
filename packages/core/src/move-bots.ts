// Moving this computer's bots to the engine it joined as a machine (#2535). On this computer's
// engine: whether it has joined one and how its last move went (`engineWork`, from the shell), and
// the bots a person moves. On the engine they go to: the computers that joined it, and a person
// letting one of them bring some bots.

/** Whether this computer has joined another engine, and its last move there. */
export type EngineWork = {
  joined: boolean;
  move?: EngineMove;
};

/** The bots go one at a time in order, and a move stops at the first that can't: `moved` went. */
export type EngineMove = {
  id: string;
  bots: { id: string; name: string }[];
  moved: number;
  state: "moving" | "moved" | "stopped";
  /** That engine has yet to allow the bot moving now, and the move waits for it. */
  waitsForAllow?: true;
  /** Why it stopped, in the engine's words. */
  reason?: string;
};

/** The most bots one move takes, and one allowing lets a computer bring. */
export const MOVE_BOTS_MAX = 100;
/** The longest reason a stopped move keeps: the engine's sentence, or the other engine's. */
export const MAX_MOVE_REASON_CHARS = 500;

/** A move asked for: the shell says how it goes from here. */
export type MoveStart =
  | { kind: "started"; moveId: string }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };

/** A computer that joined the engine in use to run its bots, as `machines.list` gives it. */
export type MoveMachine = { id: string; name: string; connected: boolean };
export type MoveMachinesRead = { kind: "listed"; machines: MoveMachine[] } | { kind: "failed" };

/** A person letting a computer bring at most some bots, for a while (`machine.move.allow`). */
export type MoveAllow =
  | { kind: "allowed" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };
