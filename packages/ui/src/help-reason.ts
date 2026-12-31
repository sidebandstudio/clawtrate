// Why the run Get help was opened about failed, as the engine recorded it (#6495). The checks name
// a failure by its kind alone, which leaves out two reasons the run in the chat has: a rule the
// agent couldn't enforce, and the limit of its free models. Read from that one run, so never from a
// retry, a later failure or a step that failed, and the same from an older engine.
//
// The Mac's panel alone shows these, and says when Ask sends one (`HelpCause`).
import type { ClawtrateState, HelpCheck, RunError } from "@clawtrate/core";
import { HELP_ASK_WORDS } from "./help-ask.ts";
import { untilWords } from "./bots/runs-on-words.ts";

/** A reason Ask may send, in fixed words. */
export type HelpCause = "rules" | "free-models";

type Read = Pick<ClawtrateState, "connection" | "help" | "transcripts">;

function errorOf({ connection, help, transcripts }: Read): RunError | null {
  const asked = help?.subject?.run;
  if (connection.engine !== true || asked === undefined) return null;
  const run = transcripts[asked.key]?.runs.find((each) => each.id === asked.runId);
  return run?.state === "failed" ? run.error : null;
}

export function helpCause(state: Read): HelpCause | null {
  return causeOf(errorOf(state));
}

function causeOf(error: RunError | null): HelpCause | null {
  if (error?.kind === "other" && error.rules === true) return "rules";
  if (error?.kind === "usage-limit" && error.free === true) return "free-models";
  return null;
}

/** `check` with the reason the engine recorded for the run, or that it recorded none. */
export function withReason(
  check: HelpCheck,
  state: Read & Pick<ClawtrateState, "bots">,
): HelpCheck {
  if (check.id !== "attempt" || check.outcome !== "problem") return check;
  const error = errorOf(state);
  const { canManage } = state.connection;
  switch (causeOf(error)) {
    case "rules":
      return {
        ...check,
        line: "The agent couldn't enforce the bot's rules for this run.",
        instead: canManage
          ? "Review Rules in the bot's settings, then try again."
          : "Someone who can change this bot's settings needs to review its rules.",
      };
    case "free-models": {
      const now = state.help?.checkedAt ?? 0;
      const line = "This run reached the limit for free models.";
      const until = error?.resetsAt;
      const canChoose =
        canManage &&
        !state.connection.onlyReads &&
        state.connection.status === "connected" &&
        state.bots.some((bot) => bot.id === state.help?.subject?.botId);
      return {
        ...check,
        line:
          until !== undefined && until > now
            ? `${line} ${HELP_ASK_WORDS.limitUntil(untilWords(until, now))}`
            : line,
        ...(canChoose ? { fix: "model" as const } : {}),
      };
    }
  }
  // The engine's own line, which says what to do instead (`RunError.detail`), as the chat shows it.
  if (
    check.unexplained &&
    error?.kind === "other" &&
    error.detail !== undefined &&
    error.message !== ""
  )
    return { ...check, line: error.message };
  // An incomplete transcript must not displace a specific reason in the check.
  if (check.unexplained)
    return {
      ...check,
      line: "Get help couldn't determine why this run failed.",
      reason: "The engine recorded a failure without a reason Get help recognizes.",
    };
  return check;
}
