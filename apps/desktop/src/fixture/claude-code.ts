// The fixture's Claude Code on the gateway's Mac (#1657), chosen by `claude=`: what the host's
// check finds (`plan`, `other`, `signed-out`, `not-found`, `unknown`, `unavailable`), and how the
// move and the bot's first reply go: `noreply` (still waiting), `fails` (the run fails), `two` (an
// unrelated run of the task finished first, while the asked one still runs), `noruntime` (the reply
// came and the gateway didn't say what answered it), `otherroute` (the gateway says another runtime
// answered it), `notapplied` (the gateway took the move and hasn't applied it), `unread` (its apply
// couldn't be read back), `noask` (the first reply couldn't be asked), `changed` (Undo finds the
// bot's model changed since) and `unconfirmed` (Undo sent, its apply not read back). The move and its Undo answer as the desktop host does, the first
// reply arriving in the new task the host asked it in.

import {
  gatewayStamp,
  newRun,
  REPLY_CHECK_TEXT,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeStatus,
  type ClaudeCodeUndo,
  type ClawtrateState,
  type RunState,
} from "@clawtrate/core";
import { emptyTranscript } from "./rail.ts";

const STATUSES: ClaudeCodeStatus[] = [
  "plan",
  "other",
  "signed-out",
  "not-found",
  "unknown",
  "unavailable",
];
const MODEL = "anthropic/claude-sonnet-5-5";
/** The run the fixture's host asks the first reply in: its own message's. */
const ASKED_RUN = "plan-check-run";

/** The task the first reply is asked in, with its run as `param` says. */
function askedTask(state: ClawtrateState, botId: string, param: string | null, now: number) {
  const key = `agent:${botId}:plan-check`;
  const runState: RunState =
    param === "noreply" || param === "two" ? "running" : param === "fails" ? "failed" : "completed";
  const asked = {
    id: "plan-check-ask",
    role: "user" as const,
    timestamp: now - 4_000,
    blocks: [{ kind: "text" as const, text: REPLY_CHECK_TEXT }],
    model: null,
  };
  const answered = {
    id: "plan-check-reply",
    role: "assistant" as const,
    timestamp: now - 1_000,
    blocks: [{ kind: "text" as const, text: "Yes, I can reply on your plan." }],
    model: MODEL,
  };
  // What the gateway says answered the run: the Claude Code runtime, unless `param` says otherwise.
  const provider =
    param === "noruntime" ? null : param === "otherroute" ? "anthropic" : "claude-cli";
  const run = (id: string, state = runState) =>
    newRun(
      id,
      {
        state,
        origin: id === ASKED_RUN ? "local" : "gateway",
        bound: true,
        provider,
        ...(state === "completed"
          ? { answeredInHistory: true as const, ranInHistory: true as const }
          : {}),
        ...(state === "running" ? {} : { endedAt: now - 1_000 }),
      },
      now - 4_000,
    );
  return {
    key,
    state: {
      ...state,
      transcripts: {
        ...state.transcripts,
        [key]: {
          ...emptyTranscript(key, now),
          items: runState === "completed" || param === "two" ? [asked, answered] : [asked],
          runs:
            param === "two" ? [run("other-run", "completed"), run(ASKED_RUN)] : [run(ASKED_RUN)],
        },
      },
    },
  };
}

/** The answer to one of the route's commands; undefined for any other. */
export function claudeCodeCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  param: string | null,
  now: number,
): unknown {
  const state = get();
  switch (command.type) {
    case "checkClaudeCode": {
      const status = STATUSES.find((each) => each === param) ?? (param ? "plan" : "unavailable");
      return {
        status,
        version: status === "unavailable" || status === "not-found" ? null : "2.1.120",
        plan: status === "plan" ? "max" : null,
      } satisfies ClaudeCodeCheck;
    }
    case "useClaudeCode": {
      if (!sameStamp(command.stamp, gatewayStamp(state.connection)))
        throw new Error("This change was made for another gateway, so nothing was sent.");
      if (!state.connection.canAdmin)
        throw new Error("Changing a bot's settings needs admin access.");
      const applied = param === "notapplied" ? "no" : param === "unread" ? "unknown" : "yes";
      const move: ClaudeCodeMove = {
        id: "move-1",
        botId: command.botId,
        applied,
        key: null,
        runId: null,
        askError: null,
      };
      if (applied !== "yes") return move;
      if (param === "noask") return { ...move, askError: "The gateway refused the new task." };
      const task = askedTask(state, command.botId, param, now);
      set(task.state);
      return { ...move, key: task.key, runId: ASKED_RUN };
    }
    case "undoClaudeCode":
      if (!sameStamp(command.stamp, gatewayStamp(state.connection)))
        throw new Error("This change was made for another gateway, so nothing was sent.");
      if (command.id !== "move-1")
        throw new Error("This change wasn't made here, so there's nothing of it to put back.");
      return (
        param === "changed"
          ? { kept: ["model"], restored: false }
          : { kept: [], restored: param !== "unconfirmed" }
      ) satisfies ClaudeCodeUndo;
    default:
      return undefined;
  }
}
