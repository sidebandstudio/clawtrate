// What deleting a bot with its folder kept takes away and leaves, in the words the delete dialog and
// the card of a bot's `delete_bot` share, so the two can't come to say different things. And what
// stays off when one is put back, which Settings and a bot's `put_back_bot` say.

export const botGoesLine = (name: string): string =>
  `${name}, with its settings and its place in your sidebar`;

/** Said first of a bot whose move here hasn't ended. */
export const onlyCopyLine = (name: string): string => `This may be the only full copy of ${name}.`;

/** The bot's tasks, on either side: the files in them are the engine's copies, outside its folder. */
export const TASKS_LINE = "Its tasks, with the files sent in them";
export const TASKS_STAY = `${TASKS_LINE}, and its routines`;

/** The bot's one folder: what the engine's `BOT_OWN_FILES` and `BOT_OWN_FOLDERS` name. */
export const FOLDER_LINE = "Its folder, with its job, instructions, memory, skills and files";

/** An app's name, in quotes where it could read as part of the line it stands in. */
const appName = (name: string): string =>
  /[,.:;“”"]|\b(?:and|more)\b/i.test(name) ? `“${name}”` : name;

/** The card is visible to everyone in the chat, so only the dialog gives names. */
export function appsStayLine(count: number, names?: string[]): string {
  const what = count === 1 ? "Your saved app stays" : `Your ${count} saved apps stay`;
  if (!names) return `${what} in Apps.`;
  const more = count > names.length ? ` and ${count - names.length} more` : "";
  return `${what} in Apps (${names.map(appName).join(", ")}${more}).`;
}

/** On an older engine deleting the bot still takes its apps. */
export function appsGoLine({ count, names }: { count: number; names: string[] }): string {
  const goes =
    count === 1
      ? "Its app goes too, with everything kept in it"
      : `Its ${count} apps go too, with everything kept in them`;
  if (names.length === 0) return goes + ".";
  const more = count > names.length ? ` and ${count - names.length} more` : "";
  return `${goes}: ${names.map(appName).join(", ")}${more}.`;
}

/** The other bots' routines that stay paused with it: the first by name, and how many more. */
function teamRoutinesLine(routines: { bot: string; name: string }[], too: boolean): string[] {
  const [first] = routines;
  if (first === undefined) return [];
  const more = routines.length - 1;
  const what =
    `${first.bot}'s routine ${first.name}` +
    (more === 0 ? "" : ` and ${more} ${more === 1 ? "other" : "others"}`);
  return [`${what} ${more === 0 ? "stays" : "stay"} paused${too ? " too" : ""}.`];
}

/**
 * Of a bot put back later: what the person has to turn on or give again. None for one with neither.
 * With `shared`, others read it too, so it never says which access or links the bot had.
 */
export function staysOffLine(
  bot: {
    routines: number;
    teamRoutines?: { bot: string; name: string }[];
    accounts?: boolean;
    links?: boolean;
  },
  shared = false,
): string {
  const { routines, teamRoutines = [], accounts, links } = bot;
  const again = [
    ...(accounts ? ["access to your accounts"] : []),
    ...(links ? ["a Slack or Discord link"] : []),
  ];
  return [
    ...(routines > 0
      ? [routines === 1 ? "Its routine stays paused." : "Its routines stay paused."]
      : []),
    ...teamRoutinesLine(teamRoutines, routines > 0),
    ...(shared
      ? ["Any access it had to your accounts and any Slack or Discord link has to be given again."]
      : again.length > 0
        ? [`You have to give it ${again.join(" and ")} again.`]
        : []),
  ].join(" ");
}

/** Why a deleted bot's folder couldn't go back in place, by its file work's code, and what to do. */
export function notBackLine(failure: unknown, botId: string): string {
  if (failure === "not-found") return "Its folder is gone.";
  if (failure === "exists")
    return `Another folder called ${botId} is in its place. Move or rename that folder, then try again.`;
  if (failure === "disk-full")
    return "The disk of the bot's computer is full. Free some space there, then try again.";
  return "Its folder couldn't be moved back. Close any program that uses it, then try again.";
}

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
