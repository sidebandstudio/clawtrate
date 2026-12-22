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
// joins it. `elsewhere` (F-681): a gateway the host can't prove is on this Mac; nothing is checked,
// and a move is made unchecked; `setElsewhere` gains or loses the proof. A move and its Undo are
// refused, as the host refuses them, when the mode or the connection their card showed has
// changed. Set up, where the check finds no Claude Code: `not-found` offers it, `nolock` doesn't
// (no lock, today's words), `installing` finds one under way (another copy's), `unseen` an attempt
// whose end no run saw (no Try again), `setupfailed` an end this run saw (Try again, its cause),
// `setupnolock` the same with the lock no longer usable (its cause, no Try again); a
// press installs until the test ends it (`endSetUp`: found turns the check to signed out), and
// `failSetUpRead` makes the next read of its state fail.

import {
  CONNECTION_CHANGED,
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeShown,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeSetUpState,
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
  "elsewhere",
  "unavailable",
];

/** The route's commands, answered as the host does; undefined for any other command. */
export function claudeCodeFixture(param: string | null) {
  const moves: ClaudeCodeMove[] = [];
  const setUpParam = ["nolock", "installing", "unseen", "setupfailed", "setupnolock"].includes(
    param ?? "",
  );
  /** `elsewhere-viadefault`: elsewhere, and after Undo the gateway's default still routes it. */
  const viaDefault = param === "viadefault" || param === "elsewhere-viadefault";
  let status: ClaudeCodeStatus =
    param === "elsewhere-viadefault"
      ? "elsewhere"
      : param === "pro"
        ? "plan"
        : setUpParam
          ? "not-found"
          : (STATUSES.find((each) => each === param) ?? (param ? "plan" : "unavailable"));
  let setUp: ClaudeCodeSetUpState =
    param === "nolock"
      ? { phase: "none", available: false }
      : param === "installing"
        ? { phase: "installing" }
        : param === "unseen"
          ? { phase: "unfinished", retry: false, cause: null }
          : param === "setupfailed" || param === "setupnolock"
            ? { phase: "unfinished", retry: param === "setupfailed", cause: { kind: "network" } }
            : { phase: "none", available: true };
  let setUpsStarted = 0;
  let setUpReadFails = false;
  /** Ends the install under way: found, Claude Code is there and signed out. */
  const endSetUp = (ended: "found" | "failed") => {
    if (ended === "found") {
      status = "signed-out";
      setUp = { phase: "none", available: true };
    } else setUp = { phase: "unfinished", retry: true, cause: null };
  };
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
  /** As the host holds a press and its Undo to what their card showed (F-681). */
  const held = (state: ClawtrateState, shown: ClaudeCodeShown) => {
    const mode = status === "elsewhere" ? "elsewhere" : "local";
    if (shown.mode === "local" && mode !== "local")
      throw new Error("This works in Clawtrate for Mac, for a gateway on the same Mac.");
    if (shown.mode !== mode || shown.hello !== state.connection.hello)
      throw new Error(CONNECTION_CHANGED);
  };
  /** The gateway proven on this Mac now (`false`: the host can't check), or not. */
  const setElsewhere = (on: boolean) => {
    status = on ? "elsewhere" : "plan";
    plan = on ? null : "max";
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
      case "claudeCodeSetUp":
        if (setUpReadFails) {
          setUpReadFails = false;
          throw new Error("The install's state couldn't be read.");
        }
        return status === "not-found" ? setUp : { phase: "none", available: true };
      case "setUpClaudeCode": {
        here(state, command.stamp);
        // As the host: one at a time; none without the lock or after an end no run saw.
        const may =
          status === "not-found" &&
          ((setUp.phase === "none" && setUp.available) ||
            (setUp.phase === "unfinished" && setUp.retry));
        if (!may) return { started: false };
        setUpsStarted++;
        setUp = { phase: "installing" };
        return { started: true };
      }
      case "cancelClaudeCodeSignIn":
        if (signIn && sameStamp(command.stamp, gatewayStamp(state.connection)))
          endSignIn("cancelled");
        return null;
      case "checkClaudeCode":
        return {
          status,
          version: ["unavailable", "not-found", "elsewhere"].includes(status) ? null : "2.1.120",
          plan,
          ...(status === "unavailable"
            ? {}
            : {
                shown: {
                  mode: status === "elsewhere" ? "elsewhere" : "local",
                  hello: state.connection.hello,
                },
              }),
        } satisfies ClaudeCodeCheck;
      case "claudeCodeMoves":
        return sameStamp(command.stamp, gatewayStamp(state.connection)) ? [...moves] : [];
      case "useClaudeCode": {
        here(state, command.stamp);
        held(state, command.shown);
        if (!state.connection.canManage)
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
          onThisMac: command.shown.mode === "local",
        };
        const earlier = moves.findIndex((each) => each.botId === command.botId);
        if (earlier >= 0) moves.splice(earlier, 1);
        moves.push(move);
        return move;
      }
      case "undoClaudeCode": {
        here(state, command.stamp);
        held(state, command.shown);
        const at = moves.findIndex((each) => each.id === command.id);
        if (at < 0)
          throw new Error("This change wasn't made here, so there's nothing of it to put back.");
        if (param === "undorefused") throw new Error("The gateway refused the change.");
        const throughProgram = viaDefault;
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
    setElsewhere,
    endSetUp,
    failSetUpRead: () => void (setUpReadFails = true),
    /** How many installs the host started. */
    setUps: () => setUpsStarted,
    /** How many sign-ins the host started, and whether one waits. */
    signIns: () => ({ started, waiting: signIn !== null }),
  });
}
