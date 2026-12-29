// What deleting a bot with its folder kept takes away and leaves, in the words the delete dialog and
// the card of a bot's `delete_bot` share, so the two can't come to say different things.

export const APP_DELETE_REVIEW =
  "This bot has apps with entries. Update Clawtrate on this device to see what will be deleted.";

export const botGoesLine = (name: string): string =>
  `${name}, with its settings and its place in your sidebar`;

/** Said first of a bot whose move here hasn't ended. */
export const onlyCopyLine = (name: string): string => `This may be the only full copy of ${name}.`;

export const TASKS_STAY = "Its tasks and routines stay on this computer's disk";

/** The bot's one folder: what the engine's `BOT_OWN_FILES` and `BOT_OWN_FOLDERS` name. */
export const FOLDER_LINE = "Its folder, with its job, instructions, memory, skills and files";

/** An app's name, in quotes where it could read as part of the line it stands in. */
const appName = (name: string): string =>
  /[,.:;“”"]|\b(?:and|more)\b/i.test(name) ? `“${name}”` : name;

/**
 * The apps the bot made, for the person who deletes it. They leave Apps with the bot whether
 * its folder goes or stays, and Undo brings them back with it.
 */
export function appsGoLine({ count, names }: { count: number; names: string[] }): string {
  const goes =
    count === 1
      ? "Its app goes too, with everything kept in it"
      : `Its ${count} apps go too, with everything kept in them`;
  if (names.length === 0) return goes + ".";
  const more = count > names.length ? ` and ${count - names.length} more` : "";
  return `${goes}: ${names.map(appName).join(", ")}${more}.`;
}

/** The same on a bot's card, which everyone in the chat reads: how many, and no names. */
export const appsOnCardLine = (count: number): string =>
  count === 1
    ? "The app it made, with everything kept in it"
    : `The ${count} apps it made, with everything kept in them`;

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
