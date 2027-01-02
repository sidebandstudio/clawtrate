// The words of bringing bots over, for any screen: plain text, no React and no DOM.
import type { ImportProduct, ImportRoutineWarning } from "@clawtrate/core";
import { PRODUCT_NAMES } from "../engine-lines.ts";
import { listed } from "../format.ts";

export { PRODUCT_NAMES };

/** `n thing` or `n things`. */
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "Found 4 in OpenClaw and 2 in Hermes": each product's bots, joined. */
export function foundWords(found: readonly { product: ImportProduct; bots: number }[]): string {
  const parts = found.map(({ product, bots }) => `${bots} in ${PRODUCT_NAMES[product]}`);
  const joined =
    parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Found ${joined}`;
}

/** What one bot holds or brought, zeros left out: "112 chats · 3 routines, paused · 5 skills". */
export function countsWords(
  counts: { chats: number; newMessages?: number; routines: number; skills: number },
  paused = 0,
): string {
  const parts: string[] = [];
  if (counts.chats > 0) parts.push(many(counts.chats, "chat"));
  if (counts.newMessages) parts.push(many(counts.newMessages, "new message"));
  if (counts.routines > 0) {
    const routines = many(counts.routines, "routine");
    parts.push(paused > 0 ? `${routines}, paused` : routines);
  }
  if (counts.skills > 0) parts.push(many(counts.skills, "skill"));
  return parts.join(" · ");
}

const areHere = (n: number) =>
  n === 0 ? "No bots came over" : n === 1 ? "1 bot is here" : `${n} bots are here`;

/** Which sign-ins and keys stay behind, those `kept` by the programs named, and which can come. */
const keysStay = (kept: string) =>
  `The sign-ins and keys that ${kept} keeps stay behind. A key saved in a chat, note, routine or skill can come along.`;

const limitWords = new Map([
  ["read", "could only read files"],
  ["allowed", "could only use certain tools"],
  ["denied", "couldn't use some tools"],
  ["sandbox", "ran in a sandbox"],
  ["someChats", "ran some chats in a sandbox"],
  ["folderOnly", "could only use files in its folder"],
  ["included", "may have had limits that Clawtrate couldn't read"],
  ["readOnly", "couldn't change files in its folder"],
  ["noWorkspace", "couldn't reach its folder"],
  ["ask", "asked before commands"],
  ["askSome", "asked before some commands"],
  ["commands", "could only run certain commands"],
  ["noCommands", "couldn't run commands"],
]);

export function limitsLine(name: string, limits: string[]): string {
  const parts = new Set(
    limits.map((kind) => limitWords.get(kind) ?? "had limits that Clawtrate couldn't read"),
  );
  return `${name} ${listed([...parts], "and")}.`;
}

export const BRING_WORDS = {
  limitsStay: "These limits don't come along.",
  chosenFor: (names: string[], possible: boolean) =>
    `Chosen because ${listed(names, "and")} ${possible ? "may have had" : "had"} limits.`,
  title: "Bring your bots over",
  /** What Search finds it by, each from its first letters on. */
  foundBy: [
    "Bring your bots over",
    "Bring bots over",
    "Bring over",
    "Import bots",
    PRODUCT_NAMES.openclaw,
  ],
  lede: "Bringing bots over copies them here. Nothing changes where they are now.",
  bringOver: "Bring over",
  bringThemOver: "Bring them over",
  onThisComputer: (n: number, where: string) => `${many(n, "bot")} on ${where}`,
  /** A source's line while its home is read again. */
  lookingAgain: "Looking…",
  keys: keysStay(`${PRODUCT_NAMES.openclaw} or ${PRODUCT_NAMES.hermes}`),
  from: (product: ImportProduct) => `From ${PRODUCT_NAMES[product]}`,
  runsOn: "Runs on",
  agentLost: "Clawtrate couldn't confirm what these bots would run on. Choose again.",
  /** What a bot runs on, before anything is chosen for it. */
  choose: "Choose",
  /** Beside an agent that has only its own free models. */
  freeModels: "Free models",
  /** While a bot can be put on them, and once one is: `name` is the agent whose models they are. */
  freeModelsRisk: (name: string) =>
    `The companies behind ${name}'s free models may use a bot's chats and memory to improve them. Don't choose them for a bot that knows anything private.`,
  priceUnknown: (note: string) =>
    note.replace(/^Free(?:\.|$)/u, "OpenCode didn't say what it costs."),
  /** The model OpenCode starts new bots on, by its name and with its own note where it has one. */
  startsOn: (model: string, note?: string) => (note === undefined ? model : `${model} · ${note}`),
  startsLine: (model: string, note: string) =>
    `OpenCode's model for new bots: ${model} · ${note.replace(/\.?$/u, ".")}`,
  startsRisk:
    "A bot's memory comes with it, so don't choose this for one that knows anything private.",
  /** A paid one: `id` is OpenCode's, whose first part is the provider the messages go to. */
  startsPaid: (model: string, id: string) => {
    const to = id.slice(0, Math.max(id.indexOf("/"), 0));
    return `OpenCode's model for new bots: ${model}. Messages go to ${to === "" || to === "opencode" ? "OpenCode" : to}. Its plan or usage rates apply.`;
  },
  /** While free models are off on the computer: at a bot's row, then above the owner's button. */
  freeOff: "Free models off",
  freeStartOff: (where: string) => `Free models are off on ${where}.`,
  freeStartNext:
    "No other agent is ready. Bring your bots over once free models are on, or set up another agent.",
  /** Ticked bots with nothing to run on: what holds the press. */
  chooseFor: (names: readonly string[]) =>
    names.length === 1
      ? `Choose what ${names[0]} runs on.`
      : `Choose what ${names.length} bots run on.`,
  /** Then, with no agent there to choose: the one that is a step away, or none. */
  freeModelsOff: (name: string, where: string) =>
    `${name} isn't set up on ${where} yet. Choose its free models or connect a provider, then bring your bots over.`,
  signedOut: (name: string, where: string) =>
    `${name} isn't signed in on ${where}. Sign in, then bring your bots over.`,
  noAgent: (where: string) =>
    `No agent is ready on ${where} yet. Set one up, then bring your bots over.`,
  routineWarning: (warning: ImportRoutineWarning, stage: "choose" | "result") => {
    if (warning === "unchecked")
      return stage === "choose"
        ? "Clawtrate couldn't check for routines, so none will come over."
        : "Clawtrate couldn't check for routines, so none came over. Bring your bots over again later to get them.";
    return warning.withoutBot === 1
      ? "1 routine stays in OpenClaw because its bot isn't there any more."
      : `${warning.withoutBot} routines stay in OpenClaw because their bots aren't there any more.`;
  },
  footnote: (product: ImportProduct, unchecked = false) =>
    `${
      product === "hermes"
        ? "Chats arrive as finished tasks."
        : "Each bot's main chat arrives in its conversation; its other chats as finished tasks."
    }${unchecked ? "" : " Routines arrive paused."} ${keysStay(PRODUCT_NAMES[product])}`,
  /** Behind the "i" after the footnote. */
  footnoteMore: (where: string) =>
    `A bot's instructions, picture, memory and skills with their files come with it. Its other files, such as a CSV or PDF, stay where they are. It hasn't read its earlier chats; its memory carries what it knew. Bots here use the agents on ${where}.`,
  bring: (n: number) => `Bring ${many(n, "bot")} over`,
  bringNew: "Bring over what's new",
  bringNewAnd: (n: number) => `Bring over what's new and add ${many(n, "bot")}`,
  bringing: (n: number) => `Bringing ${many(n, "bot")} over`,
  here: "Here",
  next: "Next",
  chatsOf: (done: number, total: number) => `${done} of ${many(total, "chat")}`,
  canClose: "You can close this. It carries on and tells you when it's done.",
  stop: "Stop",
  areHere,
  /** Under "No bots came over": what to do next, by whether anything says why. */
  noneCame: (left: number) =>
    left > 0
      ? "Open what stayed behind to see why, then bring them over again."
      : "Bring them over again to try once more.",
  /** An import that ended before every bot was finished: its title, and each such bot's line. */
  stoppedPartway: "Stopped partway",
  incomplete: (came: string) => (came === "" ? "Not complete yet" : `${came} · not complete yet`),
  notBrought: "Not brought over yet",
  notUpdated: "Not updated yet",
  notConfirmed: (before: boolean) => `Couldn't confirm it ${before ? "was updated" : "came over"}`,
  /**
   * At a bot already here: nothing of it is new, nothing new came while something stayed behind, or
   * only changes to its notes and work came.
   */
  noneNew: "Nothing new",
  noneNewCame: "Nothing new came over",
  updated: "Updated",
  /** Under those: what Finish does. */
  finish: "Finish",
  finishRest: "Finish brings the rest. Nothing already here is copied twice.",
  /** The same where the engine can't tell every bot: what looking at the source again does. */
  finishFrom: (product: ImportProduct) =>
    `Check ${PRODUCT_NAMES[product]} again to see what's left and bring it over. Nothing already here is copied twice.`,
  open: "Open",
  undo: "Undo",
  undoTitle: (names: readonly string[]) =>
    `Remove ${names.length === 1 ? names[0] : many(names.length, "bot")} again?`,
  keep: "Keep",
  remove: "Remove",
  /** `stay`: after Finish, how many bots here from before it this leaves alone. */
  undoWarning: (
    n: number,
    product: ImportProduct,
    again: boolean,
    alsoChats: boolean,
    stay: number,
  ) => {
    const program = PRODUCT_NAMES[product];
    const them = n === 1 ? "it" : "them";
    return [
      `Chats, memory, skills, routines, files and unsaved apps go too, also what's new since you brought ${them} over.`,
      n === 1
        ? `The original in ${program} stays as it is.`
        : `The originals in ${program} stay as they are.`,
      again && `You can bring ${them} over again.`,
      stay > 0 &&
        `This removes only the ${n === 1 ? "bot" : "bots"} you just brought over. ${stay === 1 ? "The one from before stays." : "The ones from before stay."}`,
      alsoChats &&
        "In bots already here, only chats added this time go, unless they changed since.",
    ]
      .filter(Boolean)
      .join(" ");
  },
  done: "Done",
  stayedBehind: (n: number) => `${many(n, "thing")} stayed behind`,
  pausedNote: (product: ImportProduct) =>
    `Routines are paused so nothing runs twice. Turn them on here once they're off in ${PRODUCT_NAMES[product]}.`,
  whatStayed: "What stayed behind",
  showEveryItem: "Show every item",
  everyItem: "Every item",
  /** Past what the engine lists in one run: counted, not listed. */
  notListed: (n: number) => (n === 1 ? "1 more isn't listed." : `${n} more aren't listed.`),
  alreadyHere: "Already here",
  /** The same while another bot here has its name: by the name and label it has here. */
  alreadyHereAs: (name: string) => `Already here as ${name}`,
  nothingNew: "nothing new",
  checkMessages: "Check for new messages",
  newMessages: (n: number) => (n === 0 ? "No new messages came over" : many(n, "new message")),
  /** In the list, while a bot's note or file is there and can't be opened. */
  cantBeRead: (n: number) => `${many(n, "file")} can't be read`,
  /** At a bot that is here without them, beside Try again. */
  notRead: (n: number) =>
    `${many(n, "file")} couldn't be read. Check that your user can open ${n === 1 ? "it" : "them"}, then press Try again.`,
  /** Before the press, at a bot whose name another bot here has: `label` is the one it gets. */
  willBeSeparate: (name: string, label: string) =>
    `You already have a bot named ${name}. This one stays separate, labeled ${label}.`,
  /** The same once it is here, with the label it has now, if any. */
  isSeparate: (name: string, label: string | null) =>
    `Separate from your other ${name}${label === null ? "" : `, labeled ${label}`}.`,
  newChats: (n: number) => many(n, "new chat"),
  notComplete: "not complete yet",
  isNew: "New",
  keptHere: "Changes you made to a bot here are kept.",
  /** A source in the way: why, when the engine says (`folder`, `settings`), else the plain one. */
  cantRead: (product: ImportProduct, where: string, why?: "folder" | "settings") => {
    const name = PRODUCT_NAMES[product];
    if (why === "folder")
      return `Your user can't open ${name}'s folder on ${where}. Fix its owner or permissions, then press Try again.`;
    if (why === "settings")
      return `${name}'s settings file on ${where} couldn't be read. Check that ${name} starts there, then press Try again.`;
    return `Couldn't read ${name} on ${where}. Press Try again.`;
  },
  /**
   * After Undo, under the sources' title until the sheet closes: the bots and chats it removed, and
   * the chats it kept because they were written in, or changed, since they came.
   */
  removed: (bots: number, chats: number, kept: number, changed: number, product: ImportProduct) => {
    const went = [bots > 0 ? many(bots, "bot") : "", chats > 0 ? many(chats, "chat") : ""]
      .filter((part) => part !== "")
      .join(" and ");
    return [
      went === "" ? "" : `Removed the ${went} brought over.`,
      kept === 0
        ? ""
        : `Kept ${many(kept, "chat")} that ${kept === 1 ? "has" : "have"} new messages.`,
      changed === 0
        ? ""
        : `Kept ${many(changed, "chat")} that changed after ${changed === 1 ? "it was" : "they were"} brought over.`,
      `Nothing changed in ${PRODUCT_NAMES[product]}.`,
    ]
      .filter((line) => line !== "")
      .join(" ");
  },
  /**
   * An Undo that stopped before it finished, on its panel: how many of the bots went, never that
   * all did. Undo can be pressed again for the rest.
   */
  undoStopped: (removed: number, total: number) =>
    removed === 0
      ? `Undo didn't finish${total === 0 ? "" : ", and no bots were removed"}. Press Undo to try again.`
      : `Undo stopped after removing ${removed} of ${many(total, "bot")}. Press Undo to remove the rest.`,
  /**
   * A removal Undo sent that the engine never confirmed: by the bot's name when there is one bot,
   * else all of them, and as chats when one was a chat brought to a bot already here. A later
   * press never sends it again.
   */
  removalUnsure: (name: string | null, chats: boolean) =>
    name === null
      ? `We couldn't confirm which ${chats ? "bots and chats" : "bots"} were removed. Check the bot list before trying Undo again.`
      : chats
        ? `We couldn't confirm whether the chats brought over to ${name} were removed. Check ${name} before trying Undo again.`
        : `We couldn't confirm whether ${name} was removed. Check the bot list before trying Undo again.`,
  /** A start the engine never confirmed, on the machine it went to, until the notice is closed. */
  startUnsure: (where: string) =>
    `We couldn't confirm whether the import started on ${where}. It may still be running.`,
  /** On a start whose outcome is unknown, while nothing has started there: keeps it from starting. */
  preventLateStart: "Prevent a late start",
  /** That start, read on its machine: refused there, or kept from starting there. */
  startRefused: (where: string) => `This import didn't start on ${where}.`,
  startSettled: (where: string) => `This import didn't start on ${where} and won't start later.`,
  /** An agent's run whose end couldn't be read, on the machine it runs on: Check again reads it. */
  checkFailed: (where: string) => `We couldn't check whether the import finished on ${where}.`,
  checkAgain: "Check again",
  /** The sheet's title while what an import did isn't known: its end, or whether it started. */
  importStatus: "Import status",
  /** The landed panel's title once an Undo stopped before it was sure of every bot. */
  undoStoppedTitle: "Undo stopped",
  /** The sheet's title, and its notice, while Undo removes bots. */
  undoing: "Undoing…",
  /** A bot's line when Undo sent its removal and never heard whether it went. */
  removalUnconfirmed: "Removal unconfirmed",
  /** A bot already here's line when Undo sent a removal of a chat brought to it, never confirmed. */
  chatRemovalUnconfirmed: "Chat removal unconfirmed",
  /** A Stop the engine didn't take, while the import still runs. */
  stopStillRunning: "The import is still running. Try Stop again.",
  /** A Stop the engine didn't take, when what became of the import can't be read. */
  stopUnsure: "We couldn't confirm whether the import stopped.",
  /** The notice when a run ends with the sheet closed. */
  noticeDone: (n: number, product: ImportProduct, left: number) =>
    `${areHere(n)} from ${PRODUCT_NAMES[product]}.${left > 0 ? ` ${many(left, "thing")} stayed behind.` : ""}`,
  noticePartway: (here: number, total: number, incomplete = 0) =>
    `Bringing bots over stopped partway. ${here} of ${total} are here.${incomplete > 0 ? ` ${incomplete} ${incomplete === 1 ? "isn't" : "aren't"} complete yet.` : ""}`,
  /** The same where an older engine lost count of some of them. */
  noticeUnsure: "Bringing bots over stopped partway. We couldn't confirm which bots came over.",
  /** Some bots are here, and each other one says on its own row why it isn't. */
  noticeRefused: (here: number, total: number) =>
    `${here} of ${total} bots are here. Choose again what the rest run on.`,
  /** A start the engine refused: `said` is what changed, or it can't hold a bot to what was shown. */
  startChanged: (said: string) => `No bots came over. ${said}`,
  startNeedsUpdate:
    "No bots came over. Update Clawtrate on your bots' machine to bring them over on OpenCode, or choose another agent.",
  /** A bot that wasn't made, in the engine's words, and its own way to choose again. */
  notMade: (said: string) => (said === "" ? "It couldn't be made." : said),
  show: "Show",
  /** The row on a machine's page, its grey line when nothing is found. */
  noneYet: (name: string) => `None found on ${name} yet`,
  tryAgain: "Try again",
  close: "Close",
  back: "Back",
  makeANewBot: "Make a new bot",
  copiesHere: "Copies them here. Nothing changes where they are now.",
  comeOverOn: (name: string) => `They come over on ${name}. Nothing changes where they are now.`,
  afterOneIsReady: "After one is ready.",
  noneFoundOn: (name: string) => `No bots found in OpenClaw on ${name}.`,
  /** Nothing found, with no OpenClaw home there to name. */
  noneFound: (name: string) => `No bots found on ${name}.`,
  /** The look itself got no answer, and nothing was shown before. */
  cantLook: (name: string) => `Couldn't check for bots on ${name}.`,
  /** A routine paused because it came over, on its own settings, naming where it came from. */
  routinePaused: (from: ImportProduct = "openclaw") =>
    `Paused when it came over. Turn it on once it's off in ${PRODUCT_NAMES[from]}.`,
  /** Choose folder, under the sources on this Mac's engine. */
  folderTitle: "A folder Clawtrate didn't find",
  folderLine: "OpenClaw or Hermes kept somewhere unusual, or copied from another computer.",
  chooseFolder: "Choose folder",
  /** On a machine's engine, whose folders this Mac's picker can't reach: the path, typed. */
  typeFolder: "Type a folder path",
  folderTyped: (name: string) =>
    `Type the full path of an OpenClaw or Hermes folder kept somewhere unusual on ${name}.`,
  folderPath: (name: string) => `Folder path on ${name}`,
  folderPathExample: "/path/to/.openclaw",
  lookInFolder: "Look in folder",
  checkingFolder: "Checking…",
  folderRefused: "That folder can't be used. Choose an OpenClaw or Hermes folder your user owns.",
  folderRefusedTyped: "That folder isn't an OpenClaw or Hermes folder your user owns.",
  /** The engine takes no folder through a link: the one it points to is. */
  folderLink: "A linked folder can't be used. Choose the folder it points to.",
  folderLinkTyped: "A linked folder can't be used. Type the folder it points to.",
  folderMissing: "There's no folder at that path.",
  /** The check itself failed, a dropped link or no answer: nothing is known of the folder. */
  folderFailed: "That folder couldn't be checked. Try again.",
  /** On Windows, whatever the folder: trying again can't help. */
  folderWindows: "Bringing bots over from a folder you choose isn't available on Windows yet.",
  /** The app moved to another engine, or this one reconnected, before the chosen folder was read. */
  folderInterrupted: "That folder wasn't checked because the connection changed. Choose it again.",
  folderEmpty: "No OpenClaw or Hermes bots in that folder.",
  checkForUpdates: "Check for updates",
} as const;

/**
 * A home as its row names it: the default home by its product alone; a profile by its folder's
 * suffix; the OpenClaw Clawtrate set up as such; any other folder by its name.
 */
export function homeName(product: ImportProduct, folder: string): string {
  const name = PRODUCT_NAMES[product];
  if (product === "hermes")
    return folder === ".hermes" || folder === "hermes" ? name : `${name} · ${folder}`;
  if ([".openclaw", ".clawdbot", ".moltbot"].includes(folder)) return name;
  if (folder === ".openclaw-clawtrate") return `${name} · set up by Clawtrate`;
  const profile = /^\.openclaw-(.+)$/.exec(folder)?.[1];
  return `${name} · ${profile ?? folder}`;
}

/**
 * What stayed behind, in plain groups, each by the engine's codes. A code no group names is
 * counted under "Couldn't be read", last; what a person changed here, kept, is not something left
 * behind.
 */
export const LEFT_GROUPS: readonly {
  title: string;
  line: string | null | ((product: ImportProduct) => string);
  codes: string[];
}[] = [
  {
    title: "Skill files that look like keys",
    line: "Clawtrate leaves the ones it recognizes where they are.",
    codes: ["skillSecretFiles"],
  },
  {
    title: "Pictures and files inside messages",
    line: "Only the words come over. Messages with just pictures or files stay behind.",
    codes: ["messagePictures", "messageFiles"],
  },
  {
    title: "Other files in a bot's folder",
    line: "They stay where they are. Copy the ones your bot needs by hand.",
    codes: ["filesBeside"],
  },
  {
    title: "Links to files kept elsewhere",
    line: "Not followed.",
    codes: ["linkedFiles", "skillLinks", "filesNotPlain", "skillFilesNotPlain", "pictureNotPlain"],
  },
  {
    title: "Messages not read this time",
    line: (product) =>
      `${PRODUCT_NAMES[product]} was writing while they were read. Bring over again to fetch them.`,
    codes: ["messagesNotReadYet", "chatsCutShort"],
  },
  {
    title: "Chats Clawtrate couldn't save completely",
    line: (product) =>
      `Nothing in ${PRODUCT_NAMES[product]} was changed. The next time you bring the bot over, Clawtrate tries them again.`,
    codes: ["chatsFailed"],
  },
  {
    title: "Skills with what looks like a key in SKILL.md",
    line: "Take the key out of that file, then bring the skill over again.",
    codes: ["skillsWithKey"],
  },
  {
    title: "Skill files that couldn't be checked for keys",
    line: "They are locked or packed in a way that can't be checked, or take too long to check. Copy the ones your bot needs by hand.",
    codes: ["skillFilesUnchecked", "skillsUnchecked"],
  },
  {
    title: "Skills not finished copying",
    line: "Bring over again to finish them.",
    codes: ["skillsIncomplete"],
  },
  {
    title: "Skills with a name already used",
    line: "Your bot already has a different skill with this name.",
    codes: ["skillNameTaken"],
  },
  {
    title: "Skills turned off in Hermes",
    line: "To bring one over, turn it on in Hermes, then bring over again.",
    codes: ["skillsOff"],
  },
  {
    title: "Folders with more skills outside Hermes",
    line: "They stay where they are. Copy the skills your bot needs by hand.",
    codes: ["skillFolders"],
  },
  {
    title: "The oldest messages of very long chats",
    line: "Past what one bring-over carries. The newest came over.",
    codes: ["eventsOverLimit"],
  },
  {
    title: "Files not found",
    line: "Clawtrate couldn't find or read the workspace folder.",
    codes: ["workspacesNotFound"],
  },
  {
    title: "Files Clawtrate couldn't save here",
    line: "Check that you can save files here, then bring your bots over again.",
    codes: ["filesUnwritten", "skillFilesUnwritten"],
  },
  {
    title: "Files over the size limit",
    line: "They stay where they are. Copy the ones your bot needs by hand.",
    codes: ["filesTooLarge", "skillFilesTooLarge", "pictureTooLarge"],
  },
  {
    title: "Routines with a time zone Clawtrate can't use",
    line: (product) => `They stay as they are in ${PRODUCT_NAMES[product]}.`,
    codes: ["scheduleZones"],
  },
];

/** A bot's database a newer version wrote: its own group, with Check for updates for its count. */
const newerGroup = (product: ImportProduct) => ({
  title: `A chat from a newer ${PRODUCT_NAMES[product]}`,
  line: "Update Clawtrate, then bring over what's new.",
  codes: ["storesFromNewer"],
  update: true as const,
});

/**
 * Routines read fine whose kind of schedule doesn't run here: one row, its line by its count, just
 * before "Couldn't be read".
 */
const routinesGroup = (product: ImportProduct, count: number) => ({
  title: "Routines that can't run here yet",
  line:
    count === 1
      ? `Clawtrate can't run its schedule yet. It stays in ${PRODUCT_NAMES[product]}.`
      : `Clawtrate can't run their schedule yet. They stay in ${PRODUCT_NAMES[product]}.`,
  count,
});

/**
 * Bots this version can't run, by the engine's `botNotOffered`, one a bot: nothing of them came
 * over. Their own row and count, just before the routines' row; never "Couldn't be read".
 */
const unsupportedGroup = (count: number) => ({
  title:
    count === 1 ? "A bot that uses an unsupported agent" : "Bots that use an unsupported agent",
  line:
    count === 1
      ? "This version of Clawtrate can't run its agent. Nothing changed for this bot."
      : "This version of Clawtrate can't run their agent. Nothing changed for these bots.",
  count,
});

/**
 * Bots whose own folder isn't at its path, by the engine's codes: nothing is there (`…Missing`), or
 * another folder is (`…Replaced`). `folder…` is one stopped part way, and what came before stays.
 */
const noFolder = ["botMissing", "folderMissing"];
const otherFolder = ["botReplaced", "folderReplaced"];
const missingFolderGroup = (
  product: ImportProduct,
  count: number,
  isOther: boolean,
  isPartWay: boolean,
) => ({
  title: count === 1 ? "A bot's folder is missing" : "Folders of some bots are missing",
  line: [
    isOther &&
      `Nothing ${isPartWay ? "more " : ""}was changed in ${count === 1 ? "the" : "any"} folder that's there now.`,
    count === 1
      ? `The bot's chats are still in ${PRODUCT_NAMES[product]}. Put the bot's own folder back, then bring it over again.`
      : `The bots' chats are still in ${PRODUCT_NAMES[product]}. Put each bot's own folder back, then bring them over again.`,
  ]
    .filter(Boolean)
    .join(" "),
  count,
  names: true as const,
});

/** Bots whose folder can't be told to be theirs; `isPartWay` when something came to one before. */
const unconfirmed = ["botUnconfirmed", "folderUnconfirmed"];
const unconfirmedGroup = (product: ImportProduct, count: number, isPartWay: boolean) => ({
  title:
    count === 1 ? "A bot's folder can't be confirmed" : "Folders of some bots can't be confirmed",
  line: [
    count === 1
      ? "Clawtrate can't tell whether the folder is this bot's, because its settings file (bot.json) can't be read, or is damaged or missing."
      : "Clawtrate can't tell whether the folders are these bots', because their settings files (bot.json) can't be read, or are damaged or missing.",
    `Nothing ${isPartWay ? "more " : ""}was changed in ${count === 1 ? "it" : "them"}.`,
    count === 1
      ? `The bot's chats are still in ${PRODUCT_NAMES[product]}. Check that Clawtrate can open the folder. If it is this bot's folder and the file is damaged or missing, put back only that file from a backup. Then bring the bot over again.`
      : `The bots' chats are still in ${PRODUCT_NAMES[product]}. Check that Clawtrate can open the folders. If a folder is the bot's own and its file is damaged or missing, put back only that file from a backup. Then bring the bots over again.`,
  ].join(" "),
  count,
  names: true as const,
});

/** The group every other code goes under, `unreadableChats` among them. */
const unreadGroup = (product: ImportProduct) => ({
  title: "Couldn't be read",
  line: `They stay as they are in ${PRODUCT_NAMES[product]}.`,
});

/**
 * Codes that are changes made here, kept, a correction and a bot deleted meanwhile among them: never
 * counted as left behind.
 */
const KEPT = new Set(["filesKept", "schedulesRemoved", "memoryCorrected", "botRemoved"]);

/** A bot's own notes and files that were there and didn't come: trying again may bring them. */
export const notReadOf = (left: Readonly<Record<string, number>>): number =>
  ["filesUnreadable", "filesVanished", "filesChanged"].reduce(
    (total, code) => total + (left[code] ?? 0),
    0,
  );

/** The groups with a count, in order, zeros left out, each with the codes it holds; then the total. */
export function leftGroups(
  left: Readonly<Record<string, number>>,
  product: ImportProduct,
  warning?: ImportRoutineWarning,
) {
  const newer = newerGroup(product);
  // As drawn, the newer version's group goes after pictures and files inside messages.
  const drawn = [...LEFT_GROUPS.slice(0, 2), newer, ...LEFT_GROUPS.slice(2)];
  const routines = ["scheduleKinds"];
  const unsupported = "botNotOffered";
  const named = new Set([
    ...drawn.flatMap((group) => group.codes),
    ...routines,
    unsupported,
    ...noFolder,
    ...otherFolder,
    ...unconfirmed,
  ]);
  const sum = (codes: (code: string) => boolean) =>
    Object.entries(left).reduce((total, [code, n]) => (codes(code) ? total + n : total), 0);
  const holds = (has: (code: string) => boolean) => ({ has, count: sum(has) });
  const notOffered = holds((code) => code === unsupported);
  const kinds = holds((code) => routines.includes(code));
  const missing = holds((code) => noFolder.includes(code) || otherFolder.includes(code));
  const isOther = otherFolder.some((code) => (left[code] ?? 0) > 0);
  const doubted = holds((code) => unconfirmed.includes(code));
  const groups = [
    {
      ...missingFolderGroup(product, missing.count, isOther, (left.folderReplaced ?? 0) > 0),
      ...missing,
    },
    {
      ...unconfirmedGroup(product, doubted.count, (left.folderUnconfirmed ?? 0) > 0),
      ...doubted,
    },
    ...drawn.map((group) => ({
      title: group.title,
      line: typeof group.line === "function" ? group.line(product) : group.line,
      ...holds((code) => group.codes.includes(code)),
      ...("update" in group ? { update: true as const } : {}),
    })),
    { ...unsupportedGroup(notOffered.count), ...notOffered },
    {
      title: "Routines without a bot",
      line: `They stay as they are in ${PRODUCT_NAMES[product]}.`,
      count: warning && warning !== "unchecked" ? warning.withoutBot : 0,
      // This count belongs to the home. No bot lists these routines among its items.
      has: () => false,
    },
    { ...routinesGroup(product, kinds.count), ...kinds },
    { ...unreadGroup(product), ...holds((code) => !named.has(code) && !KEPT.has(code)) },
  ].filter((group) => group.count > 0);
  return { groups, total: groups.reduce((total, group) => total + group.count, 0) };
}
