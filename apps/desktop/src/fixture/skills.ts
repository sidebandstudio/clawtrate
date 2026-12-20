// A bot's skills on the fixture's engine (#3651), kept in memory as the engine keeps them in a
// bot's folder: each bot starts with none of its own and an agent that has reported none. Add,
// save, remove and Undo act on that copy; Remove keeps the skill to put back, never deleting it.
import type { BotSkillRead, BridgeCommand } from "@clawtrate/core";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";

type Kept = { text: string; hash: string };
type SkillCommand = Extract<
  BridgeCommand,
  {
    type:
      | "listBotSkills"
      | "readBotSkill"
      | "addBotSkill"
      | "saveBotSkill"
      | "removeBotSkill"
      | "restoreBotSkill";
  }
>;

export const SKILL_COMMANDS: readonly string[] = [
  "listBotSkills",
  "readBotSkill",
  "addBotSkill",
  "saveBotSkill",
  "removeBotSkill",
  "restoreBotSkill",
] satisfies SkillCommand["type"][];

const hashOf = (text: string) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

export function skillCommands(now: () => number) {
  const bots = new Map<string, { own: Map<string, Kept>; archive: Map<string, [string, Kept]> }>();
  const of = (botId: string) => {
    let bot = bots.get(botId);
    if (!bot) bots.set(botId, (bot = { own: new Map(), archive: new Map() }));
    return bot;
  };
  const kept = (text: string): Kept => ({
    text,
    hash: hashOf(text).toString(16).padStart(64, "0"),
  });
  return async (command: SkillCommand) => {
    const bot = of(command.botId);
    const taken = (name: string) =>
      [...bot.own.keys()].some((each) => each.toLowerCase() === name.toLowerCase());
    switch (command.type) {
      case "listBotSkills":
        return {
          own: [...bot.own.keys()].map((name) => ({ name, editable: true })),
          agent: [],
        };
      case "readBotSkill": {
        const skill = bot.own.get(command.name);
        if (!skill) throw new Error("That bot has no such skill.");
        const { description, body } = splitSkill(skill.text);
        const { hash } = skill;
        return {
          name: command.name,
          description,
          text: body,
          hash,
          editable: true,
        } satisfies BotSkillRead;
      }
      case "addBotSkill": {
        if (taken(command.name))
          throw new Error(
            `This bot already has a skill named ${command.name}. Choose another name.`,
          );
        const { name, description, text } = command;
        bot.own.set(name, kept(joinSkill("", name, { description, body: text })));
        return;
      }
      case "saveBotSkill": {
        const skill = bot.own.get(command.name);
        if (skill?.hash !== command.hash) throw new Error("This file changed since it was read.");
        const { name, description, text } = command;
        bot.own.set(name, kept(joinSkill(skill.text, name, { description, body: text })));
        return;
      }
      case "removeBotSkill": {
        const skill = bot.own.get(command.name);
        if (!skill) throw new Error("That bot has no such skill in its skills folder.");
        const archived = `${command.name}-${now()}`;
        bot.archive.set(archived, [command.name, skill]);
        bot.own.delete(command.name);
        return { archived };
      }
      case "restoreBotSkill": {
        const entry = bot.archive.get(command.archived);
        if (!entry) throw new Error("That skill is no longer in the bot's archive.");
        bot.own.set(...entry);
        bot.archive.delete(command.archived);
        return;
      }
    }
  };
}
