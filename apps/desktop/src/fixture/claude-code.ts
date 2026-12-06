// The fixture's Claude Code on the gateway's Mac (#1657), chosen by `claude=`: what the host's
// check finds (`plan`, `pro`, `other`, `signed-out`, `not-found`, `unknown`, `unavailable`), and how
// the move and its Undo go: `notapplied` (the gateway took the move and hasn't applied it), `unread`
// (its apply couldn't be read back), `changed` (Undo finds the bot's model changed since),
// `unconfirmed` (Undo sent, its apply not read back: the move still stands), `undorefused` (Undo
// refused), `viadefault` (after Undo the gateway's own default still runs the bot's model through
// Claude Code) and `moverefused` (the move refused: the plan gone right before it). The move and
// its Undo answer as the desktop host does: the moves are kept here, and `claudeCodeMoves` says
// which stand, the latest for each bot. Sign in waits, as the host's does, until the test ends it
// (`endSignIn`: found turns the check to the plan) or the page cancels it; a press while one waits
// joins it.

import {
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeSignInEnd,
  type ClaudeCodeStatus,
  type ClaudeCodeUndo,
  type ClawtrateState,
} from "@clawtrate/core";

const STATUSES: ClaudeCodeStatus[] = [
  "plan",
  "other",
  "signed-out",
  "not-found",
  "unknown",
  "unavailable",
];

/** The route's commands, answered as the host does; undefined for any other command. */
export function claudeCodeFixture(param: string | null) {
  const moves: ClaudeCodeMove[] = [];
  let status: ClaudeCodeStatus =
    param === "pro"
      ? "plan"
      : (STATUSES.find((each) => each === param) ?? (param ? "plan" : "unavailable"));
  let plan: ClaudeCodeMove["plan"] = status !== "plan" ? null : param === "pro" ? "pro" : "max";
  /** The sign-in waiting, and how many the host was asked to start. */
  let signIn: {
    end: (end: ClaudeCodeSignInEnd) => void;
    ended: Promise<ClaudeCodeSignInEnd>;
  } | null = null;
  let started = 0;
  /** Ends the sign-in waiting: found signs Claude Code in to the plan first. */
  const endSignIn = (ended: ClaudeCodeSignInEnd["ended"]) => {
    if (ended === "found") {
      status = "plan";
      plan = "max";
    }
    signIn?.end({ ended });
    signIn = null;
  };
  const here = (state: ClawtrateState, stamp: Parameters<typeof sameStamp>[0]) => {
    if (!sameStamp(stamp, gatewayStamp(state.connection)))
      throw new Error("This change was made for another gateway, so nothing was sent.");
  };
  const answer = (command: BridgeCommand, state: ClawtrateState): unknown => {
    switch (command.type) {
      case "signInClaudeCode": {
        here(state, command.stamp);
        if (status !== "signed-out" && !signIn) return Promise.resolve({ ended: "not-started" });
        if (!signIn) {
          started++;
          let end!: (end: ClaudeCodeSignInEnd) => void;
          const ended = new Promise<ClaudeCodeSignInEnd>((done) => (end = done));
          signIn = { end, ended };
        }
        return signIn.ended;
      }
      case "cancelClaudeCodeSignIn":
        if (signIn && sameStamp(command.stamp, gatewayStamp(state.connection)))
          endSignIn("cancelled");
        return null;
      case "checkClaudeCode":
        return {
          status,
          version: status === "unavailable" || status === "not-found" ? null : "2.1.120",
          plan,
        } satisfies ClaudeCodeCheck;
      case "claudeCodeMoves":
        return sameStamp(command.stamp, gatewayStamp(state.connection)) ? [...moves] : [];
      case "useClaudeCode": {
        here(state, command.stamp);
        if (!state.connection.canAdmin)
          throw new Error("Changing a bot's settings needs admin access.");
        if (param === "moverefused")
          throw new Error(
            "Claude Code on this Mac isn't signed in to a Claude plan now, so the bot wasn't pointed at it. Check again.",
          );
        const move: ClaudeCodeMove = {
          id: `move-${moves.length + 1}`,
          botId: command.botId,
          applied: param === "notapplied" ? "no" : param === "unread" ? "unknown" : "yes",
          plan,
        };
        const earlier = moves.findIndex((each) => each.botId === command.botId);
        if (earlier >= 0) moves.splice(earlier, 1);
        moves.push(move);
        return move;
      }
      case "undoClaudeCode": {
        here(state, command.stamp);
        const at = moves.findIndex((each) => each.id === command.id);
        if (at < 0)
          throw new Error("This change wasn't made here, so there's nothing of it to put back.");
        if (param === "undorefused") throw new Error("The gateway refused the change.");
        const throughProgram = param === "viadefault";
        const undo: ClaudeCodeUndo =
          param === "changed"
            ? { kept: ["model"], restored: false, throughProgram }
            : { kept: [], restored: param !== "unconfirmed", throughProgram };
        if (undo.restored) moves.splice(at, 1);
        return undo;
      }
      default:
        return undefined;
    }
  };
  return Object.assign(answer, {
    endSignIn,
    /** How many sign-ins the host started, and whether one waits. */
    signIns: () => ({ started, waiting: signIn !== null }),
  });
}
