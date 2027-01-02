import type { ClawtrateState, EngineAgentKind, RoutineRun } from "@clawtrate/core";
import { runsComputer } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { requestAgentsPage } from "./agents-page.ts";
import { FIRST_RUN_WORDS } from "./first-run-words.ts";

/**
 * The agent to set up after `run` of the bot found its program missing, as the card in its chat
 * offers it. A run doesn't say what it ran on, and the bot can have moved since: only while the
 * program the bot runs on now isn't on the engine's computer.
 */
export function setUpTarget(
  { connection, accounts, bots, engineAgents }: ClawtrateState,
  botId: string,
  run: Pick<RoutineRun, "failure" | "elsewhere">,
): EngineAgentKind | null {
  if (
    run.failure !== "not-found" ||
    run.elsewhere !== false ||
    !connection.engine ||
    connection.status !== "connected" ||
    !connection.canManage ||
    !runsComputer(connection) ||
    bots.find((each) => each.id === botId)?.worksOn !== undefined
  )
    return null;
  const binding = accounts.bindings.find((each) => each.botId === botId);
  const account = accounts.accounts.find((each) => each.id === binding?.account);
  const row = engineAgents?.find((each) => each.agent === account?.provider);
  if (!row || account?.status !== "not-found") return null;
  return row.agent === "claude" || row.agent === "codex" || row.signsInBy ? row.agent : null;
}

export function SetUpButton({ botId, run }: { botId: string; run: RoutineRun }) {
  const agent = setUpTarget(useClawtrateState(), botId, run);
  const bridge = useBridge();
  if (agent === null) return null;
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      onClick={() => {
        // The bot may have moved since this was drawn.
        if (setUpTarget(bridge.getState(), botId, run) === agent) requestAgentsPage(agent);
      }}
    >
      {FIRST_RUN_WORDS.setUp}
    </button>
  );
}
