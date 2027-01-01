// Moving this computer's bots to the engine it joined as a machine (#2535). On this computer's
// engine: whether it has joined one and how its last move went (`engineWork`, from the shell), and
// the bots a person moves. On the engine they go to: a person letting a computer that joined it
// (`workMachines`) bring some bots.

/** Whether this computer has joined another engine, and its last move there. */
export type EngineWork = {
  joined: boolean;
  /** The computer it joined, in full as that engine named itself; none when it didn't. */
  computer?: string;
  move?: EngineMove;
};

/**
 * The bots go one at a time in order, and a move stops at the first that can't: `moved` ended,
 * having gone, been removed there or been left for the original computer to finish.
 */
export type EngineMove = {
  id: string;
  /** `closedToAll`: closed to some bots here, it takes messages from no other bot there. */
  bots: {
    id: string;
    name: string;
    removedThere?: true;
    otherJoin?: string;
    closedToAll?: true;
  }[];
  moved: number;
  state: "moving" | "moved" | "stopped";
  /** That engine has yet to allow the bot moving now, and the move waits for it. */
  waitsForAllow?: true;
  /** Why it stopped, in the engine's words. */
  reason?: string;
  /** The bot of several that can't go, which kept the others here: they go without it. */
  cantGo?: string;
  /** Where the unfinished copy is, for someone who can manage this move. */
  unfinished?: { engineId: string; botId: string; createdAt: number };
};

/** The most bots one move takes, and one allowing lets a computer bring. */
export const MOVE_BOTS_MAX = 100;
/** The longest reason a stopped move keeps: an engine's sentence, and what to do for the others. */
export const MAX_MOVE_REASON_CHARS = 700;

/** A move asked for: the shell says how it goes from here. */
export type MoveStart =
  | { kind: "started"; moveId: string }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };

/** A person letting a computer bring at most some bots, for a while (`machine.move.allow`). */
export type MoveAllow =
  | { kind: "allowed" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };
