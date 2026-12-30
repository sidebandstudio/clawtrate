// What a bot's agent offers to run by name from a message: the last list a session of the bot
// reported, kept on its row with when it came and the agent and subscription it came under. The
// list is that program's in that folder, so a bot whose agent or subscription changes has none
// until a session reports again. A report of the list as kept writes nothing; `commands_rev` goes
// up each time the list differs.
import type { DatabaseSync } from "node:sqlite";
import { agentCommands, isCommandName, isPromptOff, type AgentCommand } from "@clawtrate/agents";
import { settingWritten } from "../setting-written.ts";
import type { Decider, Payload, Projector, Reader, StateView } from "../types.ts";
import { ownSkillKey, skillGone } from "./skill-changes.ts";

/** What the list was reported under: the bot's agent and subscription. */
export const underOf = (agent: string, subscription: string): string =>
  JSON.stringify([agent, subscription]);

/**
 * What a report of the list a session of the bot gave, under the agent and subscription it was
 * opened with, changes: the list to keep, or nothing when it is the one kept already or comes from
 * a session of a setup the bot no longer has. A prompt of a tool server its rules turn off is left out.
 */
export function commandsReported(state: StateView, report: Payload): Payload | undefined {
  const { botId, agent, subscription, commands } = report;
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  if (bot === undefined || bot.agent !== agent || bot.subscription !== subscription) return;
  const under = underOf(bot.agent, bot.subscription);
  const deny = bot.rules?.deny ?? [];
  const listed = agentCommands(commands).filter(({ name }) => !isPromptOff(deny, name));
  const kept = state.keptCommands(bot.id);
  if (kept?.under === under && kept.commands === JSON.stringify(listed)) return;
  return { botId: bot.id, under, commands: listed };
}

/** What the turn runner reports, when `commandsReported` says it changes the list. */
export const BOT_COMMANDS_DECIDERS: Record<string, Decider> = {
  "bot.commands.report"(state, command) {
    const payload = commandsReported(state, command.payload);
    if (payload === undefined) return { events: [], effects: [] };
    return { events: [{ kind: "bot.commands.seen", payload }], effects: [] };
  },
  /**
   * Drop the command until a session reports again, unless this program still has its copy.
   */
  "bot.skill.removed"(state, command) {
    const { botId, name } = command.payload;
    if (typeof botId !== "string" || typeof name !== "string" || state.bot(botId) === undefined) {
      return { events: [], effects: [] };
    }
    const touched = state.madeDepth(botId) > 0 ? [{ kind: "bot.touched", payload: { botId } }] : [];
    return {
      events: [
        ...(command.payload.keptOther && state.bot(botId)?.agent === "codex"
          ? []
          : [skillGone(botId, name)]),
        ...settingWritten(state, ownSkillKey(botId, name), command.id),
        ...touched,
      ],
      effects: [],
    };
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
  "bot.skill.archived"(db, event) {
    const id = String(event.payload.botId);
    const row = db.prepare("SELECT commands_json FROM bots WHERE id = ?").get(id);
    if (row?.commands_json == null) return;
    const kept = JSON.parse(String(row.commands_json)) as AgentCommand[];
    const left = kept.filter((each) => each.kind !== "skill" || each.name !== event.payload.name);
    if (left.length === kept.length) return;
    db.prepare(
      "UPDATE bots SET commands_rev = commands_rev + 1, commands_json = ? WHERE id = ?",
    ).run(JSON.stringify(left), id);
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
  /** The bot's list, and when it last changed; empty, at null, before any was reported. */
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
 * by nothing or a space. Such a message goes to the agent as the person wrote it. A prompt of a tool
 * server the bot's rules turn off is never run, also while the list still has it.
 */
export function runsCommand(state: StateView, botId: string, text: string): boolean {
  const name = /^\/(\S+)(?:\s|$)/u.exec(text)?.[1];
  if (!isCommandName(name)) return false;
  if (isPromptOff(state.bot(botId)?.rules?.deny ?? [], name)) return false;
  const commands = state.keptCommands(botId)?.commands;
  return (
    !!commands && (JSON.parse(commands) as AgentCommand[]).some((entry) => entry.name === name)
  );
}
