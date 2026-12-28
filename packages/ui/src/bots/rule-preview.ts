import { checkRules, denyingRule, RULES_ENFORCED, ruleStatuses } from "@clawtrate/agents/rules";
import type { Bot, ClawtrateState, Task } from "@clawtrate/core";
import { OWN, ownOf } from "@clawtrate/engine/ask-words";
import { transcriptInSync } from "../live-flags.ts";
import { liveRead } from "../task-model.ts";
import { withRule } from "./rule-words.ts";

export function rulePreview(
  { connection, discovery, accounts, bots, transcripts, tasksByBot }: ClawtrateState,
  bot: Bot,
  task: Task | null,
  agent: string | null,
  patterns: string[],
): { summary: string; detail?: string } | null {
  if (
    !connection.engine ||
    !connection.canManage ||
    connection.onlyReads ||
    (!connection.scopes.includes("owner") && !connection.ownersDevice)
  )
    return null;
  if (!patterns.every(ownOf))
    return { summary: "This rule can't be checked against past actions." };
  const chat = task && transcripts[task.key];
  if (
    connection.saved ||
    discovery.status !== "ready" ||
    accounts.status === "error" ||
    !liveRead(discovery.botsRead ?? null, connection) ||
    !liveRead(discovery.tasksRead, connection) ||
    !liveRead(accounts.readOn, connection) ||
    !bots.includes(bot) ||
    !task ||
    task.botId !== bot.id ||
    task.teamChat ||
    task.cantWrite ||
    task.whose ||
    task.unread ||
    task.noMessages ||
    !tasksByBot[bot.id]?.includes(task) ||
    chat?.sessionKey !== task.key ||
    chat.error ||
    chat.loadedAt === null ||
    connection.connectedAt === null ||
    !transcriptInSync(connection, chat) ||
    (task.lastRun && !chat.runs.some((run) => run.id === task.lastRun?.id))
  )
    return { summary: "Can't check past actions in this chat right now." };

  const rules = checkRules(withRule(bot.rules, ...patterns));
  if (!rules || "refused" in rules || agent === null)
    return { summary: "Can't preview this rule." };
  const statuses = ruleStatuses(rules, RULES_ENFORCED[agent] ?? []);
  if (
    bot.rules?.status.writeOnly === "not-enforced" ||
    Object.values(bot.rules?.status.deny ?? {}).includes("not-enforced") ||
    Object.values(statuses.deny).includes("not-enforced") ||
    statuses.writeOnly === "not-enforced"
  )
    return { summary: "Can't preview these rules. This bot's program can't enforce them all." };
  // Send now can put a queued message from an earlier page into a later run.
  if (chat.hasMore && !chat.earlierLimit)
    return { summary: "Load the earlier messages in this chat to check past actions." };
  const missing = { summary: "Part of this chat is missing. Can't check past actions." };
  if (chat.earlierLimit || chat.startsInRun || chat.cut?.length) return missing;
  const byYou = new Set<string>();
  const mixed = new Set<string>();
  for (const item of chat.items) {
    if (item.role === "system" && item.id.startsWith("too-large-")) return missing;
    if (item.role !== "user") continue;
    if (
      (item.directInstruction || (item.answers && item.from?.you)) &&
      (!item.from || (item.from.you && !item.from.unknown)) &&
      !item.sender &&
      !item.via &&
      !item.writerUnknown &&
      !item.broughtOver
    )
      byYou.add(item.id);
    else if (item.intoRun) mixed.add(item.intoRun);
    else if (item.answers || item.steered) return missing;
  }
  // A retry can reuse a message and the steering from an earlier attempt.
  for (const run of chat.runs) {
    if (run.cut?.length) return missing;
    if (run.anchorItemId && (mixed.has(run.id) || run.steers?.some((id) => !byYou.has(id))))
      byYou.delete(run.anchorItemId);
  }
  let matched = 0;
  let checked = 0;
  let incomplete = 0;
  let unsupported = 0;
  for (const run of chat.runs) {
    if (!run.anchorKeyed || !run.anchorItemId || !byYou.has(run.anchorItemId)) continue;
    incomplete += run.omittedTools ?? 0;
    for (const step of run.steps) {
      if (step.kind !== "tool") continue;
      if (
        run.state !== "completed" ||
        !run.outcomeKnown ||
        !run.endReadWhole ||
        run.endUnread ||
        run.recovery ||
        step.status !== "done"
      ) {
        incomplete++;
        continue;
      }
      // A reported name or title can look like a Clawtrate call on any server.
      const name = step.engineTool && OWN + step.engineTool;
      if (!name || !ownOf(name)) {
        unsupported++;
        continue;
      }
      checked++;
      if (!denyingRule(bot.rules?.deny ?? [], name) && denyingRule(rules.deny, name)) matched++;
    }
  }
  const detail = [
    "Only verified actions from your requests in this chat.",
    incomplete && `Skipped ${incomplete} incomplete ${incomplete === 1 ? "record" : "records"}.`,
    unsupported && `Couldn't verify ${unsupported} ${unsupported === 1 ? "action" : "actions"}.`,
    patterns.some((pattern) => statuses.deny[pattern] === "bypassable") &&
      "The bot could still do this another way.",
  ];
  return {
    summary: checked
      ? `This rule would have blocked ${matched} of ${checked} ${checked === 1 ? "action" : "actions"}.`
      : "No actions could be checked.",
    detail: detail.filter(Boolean).join(" "),
  };
}
