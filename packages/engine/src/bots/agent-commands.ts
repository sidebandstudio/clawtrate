// What a bot's agent offers to run by name from a message: the last list a session of the bot
// reported, kept on its row with when it came and the agent and subscription it came under. The
// list is that program's in that folder, so a bot whose agent or subscription changes has none
// until a session reports again. `commands_rev` goes up each time the list differs.
import type { DatabaseSync } from "node:sqlite";
import { agentCommands, isCommandName, type AgentCommand } from "@clawtrate/agents";
import type { Decider, Payload, Projector, Reader } from "../types.ts";

/** What the list was reported under: the bot's agent and subscription. */
const underOf = (agent: string, subscription: string): string =>
  JSON.stringify([agent, subscription]);

/**
 * What the turn runner reports: the list a session of the bot gave, under the agent and
 * subscription it was opened with. One from a session of a setup the bot no longer has is dropped.
 */
export const BOT_COMMANDS_DECIDERS: Record<string, Decider> = {
  "bot.commands.report"(state, command) {
    const { botId, agent, subscription, commands } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    if (bot === undefined || bot.agent !== agent || bot.subscription !== subscription) {
      return { events: [], effects: [] };
    }
    const under = underOf(bot.agent, bot.subscription);
    const payload = { botId: bot.id, under, commands: agentCommands(commands) };
    return { events: [{ kind: "bot.commands.seen", payload }], effects: [] };
  },
};

export const BOT_COMMANDS_PROJECTORS: Record<string, Projector> = {
  "bot.commands.seen"(db, event) {
    const id = String(event.payload.botId);
    const stored = JSON.stringify(event.payload.commands);
    db.prepare(
      `UPDATE bots SET commands_rev = commands_rev + (COALESCE(commands_json, '[]') IS NOT ?),
         commands_json = ?, commands_at = ?, commands_under = ? WHERE id = ?`,
    ).run(stored, stored, event.occurredAt, String(event.payload.under), id);
  },
};

/** Forgets the bot's list once its agent or subscription is not the one it was reported under. */
export function forgetCommandsOf(db: DatabaseSync, botId: string): void {
  const row = db
    .prepare("SELECT agent, subscription, commands_under FROM bots WHERE id = ?")
    .get(botId);
  if (row === undefined || row.commands_under === null) return;
  if (row.commands_under === underOf(String(row.agent), String(row.subscription ?? row.agent))) {
    return;
  }
  db.prepare(
    `UPDATE bots SET commands_rev = commands_rev + (COALESCE(commands_json, '[]') IS NOT '[]'),
       commands_json = NULL, commands_at = NULL, commands_under = NULL WHERE id = ?`,
  ).run(botId);
}

export const BOT_COMMANDS_READERS: Record<string, Reader> = {
  /** The bot's list, and when it was reported; empty, at null, before any was. */
  "bot.commands"(db, payload: Payload) {
    const { botId } = payload;
    const row =
      typeof botId === "string"
        ? db.prepare("SELECT commands_json, commands_at FROM bots WHERE id = ?").get(botId)
        : undefined;
    if (row === undefined) return { refused: "That bot does not exist." };
    const at = row.commands_at === null ? null : Number(row.commands_at);
    const commands: unknown =
      row.commands_json === null ? [] : JSON.parse(String(row.commands_json));
    return { value: { commands, at } };
  },
};

/**
 * Whether `text` runs one of the listed entries: it starts with a "/" and a listed name, followed
 * by nothing or a space. Such a message goes to the agent as the person wrote it.
 */
export function runsCommand(text: string, commands: readonly AgentCommand[]): boolean {
  const name = /^\/(\S+)(?:\s|$)/u.exec(text)?.[1];
  return isCommandName(name) && commands.some((entry) => entry.name === name);
}
