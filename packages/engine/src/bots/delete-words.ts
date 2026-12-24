// What deleting a bot with its folder kept takes away and leaves, in the words the delete dialog and
// the card of a bot's `delete_bot` share, so the two can't come to say different things.

export const botGoesLine = (name: string): string =>
  `${name}, with its settings and its place in your sidebar`;

/** Said first of a bot whose move here hasn't ended. */
export const onlyCopyLine = (name: string): string => `This may be the only full copy of ${name}.`;

export const TASKS_STAY = "Its tasks and routines stay on this computer's disk";

/** The bot's one folder: what the engine's `BOT_OWN_FILES` and `BOT_OWN_FOLDERS` name. */
export const FOLDER_LINE = "Its folder, with its job, instructions, memory, skills and files";

export const saidElsewhereLine = (name: string): string => `What ${name} said in other bots' tasks`;

/**
 * What deleting a team's lead means for the team. The chats are the bot's own tasks, so they leave
 * the app with it whether its folder goes or stays; the lists beside it say what stays on disk.
 */
export function leadLine(name: string, { team, chats }: { team: string; chats: number }): string {
  const stays = `${name} leads the team ${team}. The team stays and needs a new lead`;
  if (chats === 0) return `${stays}.`;
  return `${stays}, but its ${chats === 1 ? "chat goes" : `${chats} chats go`} with ${name}.`;
}
