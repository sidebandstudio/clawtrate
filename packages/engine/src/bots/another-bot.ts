// What a bot changes of another bot of the person's, when they ask it to in its chat (#9114), as
// entries of `setting-changes.ts`: its name, effort, job, instructions and Ask before changes. The
// line and its Undo are in the chat the person asked in. Only a person's own message asks for any.
// Its picture is the entry a bot's own is (`BOT_PICTURE` in `record.ts`).
import { levelName } from "@clawtrate/agents";
import { effortOn } from "../agents/models.ts";
import type { SettingEntry } from "../setting-changes.ts";
import { settingKey } from "../setting-written.ts";
import type { NewEvent, StateView } from "../types.ts";
import type { SettingChange } from "../wire/frames.ts";
import type { BotRow } from "./record.ts";
import { modelOf } from "./run-settings.ts";

/** The settings of another bot's kept in a file, whose Undo the server puts back. */
const FILES = { "bot-job": "job", "bot-instructions": "instructions" } as const;
type OtherFile = keyof typeof FILES;

const fileOf = (key: string): OtherFile | undefined =>
  (Object.keys(FILES) as OtherFile[]).find((each) => key.startsWith(settingKey(each, "")));

/** What a line of another bot's job or instructions is of, and the setting a person allows. */
export const otherFileKey = (setting: "job" | "instructions", botId: string): string =>
  settingKey(`bot-${setting}`, botId);
export const isOtherFileKey = (key: string): boolean => fileOf(key) !== undefined;
/** The bot such a line is of. */
export const otherFileBot = (key: string): string => key.slice(key.indexOf(":") + 1);

export const otherFileSaid = (by: string, bot: string, setting: "job" | "instructions"): string =>
  `${by} changed ${bot}'s ${setting}.`;

/** The sentence of such a line once it is undone. */
export function otherFileUndone({ setting }: SettingChange, state: StateView): string {
  const bot = state.bot(otherFileBot(setting))?.name ?? "";
  return `${bot} has the ${FILES[fileOf(setting)!]} it had before.`;
}

/** What marks the change itself undone, beside its line. */
export const otherFileBack = (changeId: string, messageId: string, taskId: string): NewEvent => ({
  kind: "bot.setting.undone",
  taskId,
  payload: { changeId, messageId },
});

/** The level a bot runs at with `effort` set: its model's own where there is none. */
function level(state: StateView, bot: BotRow, effort: unknown): string {
  const shown = typeof effort === "string" ? effort : effortOn(modelOf(state, bot), null);
  return shown === null ? "its model's own level" : levelName(shown);
}

export const ANOTHER_BOT: Readonly<Record<string, SettingEntry>> = {
  /** `of` is the bot, the value its effort. */
  "bot-effort": {
    command: "bot.update",
    place: "the bot's settings",
    personsOnly: true,
    managers: true,
    read: (state, of) => state.bot(of)?.effort,
    write: (of, value) => ({ botId: of, effort: value }),
    words(state, of, from, to) {
      const bot = state.bot(of);
      if (bot === undefined) return undefined;
      const [was, now] = [level(state, bot, from), level(state, bot, to)];
      return {
        said: (by) => `${by} changed how hard ${bot.name} thinks from ${was} to ${now}.`,
        undone: `${bot.name} thinks at ${was} again.`,
        card: `Change how hard ${bot.name} thinks from ${was} to ${now}?`,
      };
    },
  },
  /** `of` is the bot, the value its Ask before changes: "ask" or "full". */
  "bot-asks": {
    command: "bot.update",
    place: "the bot's settings",
    personsOnly: true,
    managers: true,
    access: (_from, to) => (to === "ask" ? "less" : "more"),
    read: (state, of) => state.bot(of)?.permissions,
    write: (of, value) => ({ botId: of, permissions: value }),
    words(state, of, _from, to) {
      const bot = state.bot(of)?.name;
      if (bot === undefined) return undefined;
      return to === "ask"
        ? {
            said: (by) => `${by} turned on Ask before changes for ${bot}.`,
            undone: `Ask before changes is off again for ${bot}.`,
            card: `Turn on Ask before changes for ${bot}?`,
          }
        : {
            said: (by) => `${by} turned off Ask before changes for ${bot}.`,
            undone: `Ask before changes is on again for ${bot}.`,
            card:
              `Let ${bot} work without asking you first?\n` +
              `From its next run, ${bot} changes things and runs commands without asking you.`,
          };
    },
  },
};
