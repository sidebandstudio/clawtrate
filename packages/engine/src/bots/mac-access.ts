// Whether a bot uses its engine's Mac without asking (#3873), which it changes for itself from its
// chat as an entry of `setting-changes.ts`. The person's switch ("Can use this Mac") does two things:
// on, it gives the bot's own yes; off, it takes that and the yes of each of its tasks ("Allow for
// this task"). So the line keeps every yes that stood, and Undo gives back exactly those: the switch
// turned back would give a bot that had only a task's yes more than it had. The tables that take its
// parts import one another, so this module imports none of them: it is there whichever comes first.
import type { SettingEntry } from "../setting-changes.ts";
import { settingKey, settingWritten } from "../setting-written.ts";
import type { Decider, MacYes, NewEvent, Projector, StateView } from "../types.ts";
import type { MacLevel } from "../wire/frames.ts";

export const macLevelOf = (bot: { macViewOnly: boolean }): MacLevel =>
  bot.macViewOnly ? "view" : "control";

/**
 * What every write of a yes to this Mac adds, and each change of the level, which may take one: the
 * lines that say whether the bot asks can't be undone past it.
 */
export const macAccessWritten = (state: StateView, botId: string, commandId: string): NewEvent[] =>
  settingWritten(state, settingKey("uses-mac", botId), commandId);

/** The bot, when it is ready and works on this engine's own Mac. */
export function onThisMac(state: StateView, botId: unknown) {
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  return bot?.status === "ready" && bot.worksOn === null ? bot : undefined;
}

/** What a yes given now covers: control (1), or looking alone (2) on View only. One for control stays. */
const yesNow = (state: StateView, botId: string, before: number): 1 | 2 =>
  before === 1 || state.bot(botId)?.macViewOnly !== true ? 1 : 2;

/** What stands once the bot asks before each use, or never does. Undefined for a bot with no Mac. */
export function macYesTo(state: StateView, botId: string, withoutAsking: boolean) {
  if (onThisMac(state, botId) === undefined) return undefined;
  if (!withoutAsking) return { bot: 0, chats: {} } satisfies MacYes;
  const { bot, chats } = state.macYes(botId);
  return { bot: yesNow(state, botId, bot), chats } satisfies MacYes;
}

type OnMac = { name: string; macViewOnly: boolean };

/** What a yes lets the bot do now: on View only it looks and no more, whatever its yes was for. */
const does = (bot: OnMac) => (bot.macViewOnly ? "see" : "use");

/** What the bot may do without asking by `yes`, as a sentence that says it is back. */
function backTo(bot: OnMac, { bot: own, chats }: MacYes): string {
  const { name } = bot;
  if (own > 0) return `${name} may ${does(bot)} this Mac without asking, as before.`;
  const given = Object.values(chats);
  if (given.length === 0) return `${name} asks before it uses this Mac, as before.`;
  const where =
    given.length === 1 ? "in the chat you allowed" : `in the ${given.length} chats you allowed`;
  return `${name} may ${does(bot)} this Mac ${where}, as before.`;
}

/** How far a yes to its card goes, also in a chat the bot started itself; then with a team. */
const REACH = "In all its chats and routines, until you turn it off.";
const TEAM_REACH = "In all its chats and routines when only you asked, until you turn it off.";

export const MAC_ACCESS: SettingEntry = {
  // The person's switch is a call, not a command: `computer.permission` is what it writes.
  command: "computer.set",
  place: "the bot's settings",
  read: (state, of) => (onThisMac(state, of) === undefined ? undefined : state.macYes(of)),
  // A yes covers the level its card asked about, and nothing once that changed.
  write(of, value) {
    const { bot } = value as MacYes;
    return { botId: of, on: bot > 0, ...(bot > 0 && { level: bot === 2 ? "view" : "control" }) };
  },
  // A chat deleted since has no yes to lose or to get back.
  left(state, value) {
    const { bot, chats } = value as MacYes;
    const there = Object.entries(chats).filter(([taskId]) => state.task(taskId) !== undefined);
    return { bot, chats: Object.fromEntries(there) } satisfies MacYes;
  },
  putBack: (state, of, was, commandId) => ({
    events: [
      { kind: "computer.restored", payload: { botId: of, yes: was } },
      ...macAccessWritten(state, of, commandId),
    ],
    effects: [],
  }),
  access: (_from, to) => ((to as MacYes).bot > 0 ? "more" : "less"),
  words(state, of, from, to) {
    const bot = state.bot(of);
    if (bot === undefined) return undefined;
    const undone = backTo(bot, from as MacYes);
    return (to as MacYes).bot === 0
      ? {
          said: () => `From now on ${bot.name} asks before it uses this Mac.`,
          undone,
          card: `Make ${bot.name} ask before it uses this Mac?`,
        }
      : {
          said: () => `${bot.name} may ${does(bot)} this Mac without asking.`,
          undone,
          card:
            `Let ${bot.name} ${does(bot)} this Mac without asking?\n` +
            (state.team() ? TEAM_REACH : REACH),
        };
  },
};

/** The person's switch, their yes to a card, and what the entry above writes. */
export const macPermission: Decider = (state, { id, payload }) => {
  const { botId, taskId, on, level } = payload;
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  // A yes to a card covers what the card asked for (`level`), so none once that changed.
  if (level !== undefined && bot && level !== macLevelOf(bot))
    return { refused: "That bot's level changed." };
  if (bot?.status !== "ready" || bot.worksOn !== null || typeof on !== "boolean")
    return { refused: "This bot can't use this Mac." };
  if (taskId !== undefined && (typeof taskId !== "string" || state.task(taskId)?.botId !== bot.id))
    return { refused: "That task is not this bot's." };
  return {
    events: [
      {
        kind: "computer.changed",
        payload: { botId, on, ...(taskId !== undefined && { taskId }) },
      },
      ...macAccessWritten(state, bot.id, id),
    ],
    effects: [],
  };
};

export const MAC_ACCESS_PROJECTORS: Record<string, Projector> = {
  /** Every yes as it stood. A task deleted since has none to get back. */
  "computer.restored"(db, { payload }) {
    const botId = String(payload.botId);
    const { bot, chats } = payload.yes as MacYes;
    db.prepare("UPDATE bots SET can_use_mac = ? WHERE id = ?").run(bot, botId);
    db.prepare("UPDATE tasks SET can_use_mac = 0 WHERE bot_id = ?").run(botId);
    const give = db.prepare("UPDATE tasks SET can_use_mac = ? WHERE id = ? AND bot_id = ?");
    for (const [taskId, yes] of Object.entries(chats)) give.run(yes, taskId, botId);
  },
};
