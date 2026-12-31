import type { Bot, ClawtrateState, ConnectionState, EngineAgent, Run } from "@clawtrate/core";
import { runsComputer } from "../access.ts";
import { workingBots } from "../engine-update.ts";
import {
  AGENT_FACTS,
  FIRST_RUN_WORDS as W,
  onWindows,
  type UPDATE_WITH_GET,
} from "./first-run-words.ts";

export const mayUpdateAgent = (connection: ConnectionState) =>
  connection.canManage && runsComputer(connection);

export const blocksBot = (
  row: EngineAgent | undefined,
  bot: Pick<Bot, "permissions" | "worksOn">,
) =>
  bot.worksOn == null &&
  (row?.programNeeds === "runs" || (row?.programNeeds === "asks" && bot.permissions === "ask"));

export function updateForRun(
  row: EngineAgent | undefined,
  bot: Bot,
  run: Run,
  last: Run | undefined,
) {
  return run.error?.kind === "other" && last?.id === run.id && blocksBot(row, bot);
}

export function updateByHand(row: EngineAgent, words: typeof UPDATE_WITH_GET = W) {
  if (row.homebrewAhead) return { line: words.homebrewAhead, check: false };
  const version = row.updateTo ?? row.updateFrom;
  if (version !== undefined)
    return {
      line: words.updateYourself(AGENT_FACTS[row.agent].name, version, row.updateTo === undefined),
      check: true,
    };
  if (row.updateCommand !== undefined)
    return {
      line: onWindows(row.installCommand) ? W.updateInPowerShell : words.updateByHand,
      command: row.updateCommand,
      check: true,
    };
  return null;
}

type Work = Pick<ClawtrateState, "accounts" | "bots" | "tasksByBot">;

// Queued runs start after the update. Bots working elsewhere use another copy.
function updateWaits(row: EngineAgent, { accounts, bots, tasksByBot }: Work) {
  const on = bots.filter(
    ({ id, worksOn }) =>
      !worksOn &&
      accounts.bindings.some((each) => each.botId === id && each.provider === row.agent),
  );
  const asking = workingBots({ bots: on, tasksByBot }, ["waiting"]);
  const working = workingBots({ bots: on, tasksByBot }, ["running", "waiting"]);
  const once = W.updatesOnce(AGENT_FACTS[row.agent].name, working);
  return asking === null ? once : `${once} ${W.waitForAnswer(asking)}`;
}

export function agentUpdate(
  row: EngineAgent | undefined,
  work: Work,
  press: "pending" | "failed" | null,
  words: typeof UPDATE_WITH_GET = W,
) {
  const waits = row?.updateWaits ? updateWaits(row, work) : undefined;
  const running = waits !== undefined || row?.updating === true || press === "pending";
  const failed = (press === "failed" || row?.updateBroke === true) && !running;
  const name = row && AGENT_FACTS[row.agent].name;
  return {
    running,
    waits,
    failed,
    failure:
      name && failed ? (row.updateBroke ? W.brokeUpdating(name) : W.didntUpdate(name)) : null,
    label: !running && row?.canUpdate ? (failed ? W.tryAgain : W.update) : null,
    byHand: row && !running && (failed || !row.canUpdate) ? updateByHand(row, words) : null,
  };
}
