// What a bot does to its own skills with `remove_skill` when the person asks (#3873), and its lines.
// A skill is a folder and no part of the record, so the tool moves it with the functions Settings'
// own Remove and Undo call (`skill-edits.ts`), and the line then says what was done. The line is the
// one every bot-made change has (`setting-changes.ts`): for its Undo the server moves the folder
// back, and only then marks the line. A person's own Remove, or their Undo of it, of the same skill
// takes the Undo of the bot's lines away.
import { nameInWords } from "@clawtrate/core";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey, settingWritten } from "../setting-written.ts";
import type { Decider, NewEvent, StateView } from "../types.ts";
import type { SettingChange } from "../wire/frames.ts";
import type { By } from "./changes.ts";
import type { OwnSkills } from "./own-skills.ts";

export const OWN_SKILL = "own-skill";
const PREFIX = settingKey(OWN_SKILL, "");
/** What a change says of a skill in the bot's `skills/`; of one removed, its folder in the archive. */
const THERE = "there";

/** What a line of the bot's skill `name` is of. */
export const ownSkillKey = (botId: string, name: string): string => `${PREFIX}${botId}/${name}`;
/** Whether a line's setting is a bot's own skill, whose folder only the server can move back. */
export const isOwnSkillKey = (setting: string): boolean => setting.startsWith(PREFIX);

/** The skill a line is of, and the archive's folder the change moved it to, or put it back from. */
export function skillMoved({ setting, botId, from, to }: SettingChange) {
  const name = setting.slice(ownSkillKey(botId, "").length);
  return to === THERE
    ? { name, back: true, archived: String(from) }
    : { name, back: false, archived: String(to) };
}

export const OWN_SKILL_WORDS = {
  removed: (bot: string, name: string) => `${bot} removed its skill ${nameInWords(name)}.`,
  keptOther: (bot: string, name: string) =>
    `${bot} removed one copy of its skill ${nameInWords(name)}. Codex still has its copy.`,
  back: (bot: string, name: string) => `${bot} put its skill ${nameInWords(name)} back.`,
  /** The line of each, once it is undone. */
  hasAgain: (bot: string, name: string) => `${bot} has its skill ${nameInWords(name)} again.`,
  removedAgain: (bot: string, name: string) =>
    `${bot}'s skill ${nameInWords(name)} was removed again.`,
} as const;

/** The sentence of a line once it is undone. */
export function ownSkillUndone(change: SettingChange, state: StateView, keptOther = false): string {
  const bot = state.bot(change.botId)?.name ?? "";
  const { name, back } = skillMoved(change);
  if (!back) return OWN_SKILL_WORDS.hasAgain(bot, name);
  return keptOther ? OWN_SKILL_WORDS.keptOther(bot, name) : OWN_SKILL_WORDS.removedAgain(bot, name);
}

/** Neither agent program loads the bot's skill now, so the list it last reported drops it. */
export const skillGone = (botId: string, name: string): NewEvent => ({
  kind: "bot.skill.archived",
  payload: { botId, name },
});

/**
 * Undoes what the line `change` says was done to a skill, or says why it was left as it is. One put
 * back goes to the folder it came from, which an older line's Undo names. A move already made, by a
 * press the engine stopped in before the line said so, is taken as done.
 */
export function putSkillBack(
  { has, inArchive, remove, putBack }: Pick<OwnSkills, "has" | "inArchive" | "remove" | "putBack">,
  change: SettingChange,
  by: By,
): { reason: string } | "keptOther" | undefined {
  const { name, back, archived } = skillMoved(change);
  const { botId } = change;
  // The other installed copy can still make has() true after Undo moved this one.
  if (back && inArchive(botId, archived))
    return archived.endsWith("-claude") ? "keptOther" : undefined;
  if (!back && has(botId, name) && !inArchive(botId, archived)) return undefined;
  const moved = back ? remove(botId, name, by, archived) : putBack(botId, archived, by);
  if ("refused" in moved) return { reason: back ? SETTING_CHANGE_CHANGED_SINCE : moved.refused };
  return "keptOther" in moved && moved.keptOther ? "keptOther" : undefined;
}

export const SKILL_CHANGE_DECIDERS: Record<string, Decider> = {
  /** The engine's, as it is about to archive a bot's own skill: only its receipt counts (`removalId`). */
  "skill.removing": () => ({ events: [], effects: [] }),
  /**
   * The engine's, for what the bot `botId` did to its own skill `name` in its task `taskId`; no client
   * sends it. It is only told: the folder was moved, so its line comes whatever became of the run.
   */
  "skill.moved.bot"(state, command, newId) {
    const { botId, taskId, name, archived, back } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id)
      return { refused: "That task is not the bot's." };
    const [skill, folder] = [String(name), String(archived)];
    const key = ownSkillKey(bot.id, skill);
    const keptOther = command.payload.keptOther === true;
    const [from, to] = back === true ? [folder, THERE] : [THERE, folder];
    const change: SettingChange = {
      changeId: command.id,
      setting: key,
      botId: bot.id,
      from,
      to,
      undone: false,
    };
    return {
      events: [
        ...settingWritten(state, key, command.id),
        ...(back === true || (keptOther && bot.agent === "codex")
          ? []
          : [skillGone(bot.id, skill)]),
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: OWN_SKILL_WORDS[back === true ? "back" : keptOther ? "keptOther" : "removed"](
              bot.name,
              skill,
            ),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            change,
          },
        },
      ],
      effects: [],
    };
  },
};
