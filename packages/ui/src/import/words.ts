// The words of bringing bots over, for any screen: plain text, no React and no DOM.
import type { ImportProduct } from "@clawtrate/core";

/** A product's own name, as the screen shows its row. */
export const PRODUCT_NAMES: Record<ImportProduct, string> = {
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

/** "7 Dec" in the reader's own order. */
export const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The line where a conversation brought over ends, and what follows it. */
export const freshStartWords = (product: ImportProduct, at: number, bot: string) => ({
  title: `Brought over from ${PRODUCT_NAMES[product]} on ${dayOf(at)}`,
  line: `${bot} starts fresh from here, with its memory.`,
});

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
  counts: { chats: number; routines: number; skills: number },
  paused = 0,
): string {
  const parts: string[] = [];
  if (counts.chats > 0) parts.push(many(counts.chats, "chat"));
  if (counts.routines > 0) {
    const routines = many(counts.routines, "routine");
    parts.push(paused > 0 ? `${routines}, paused` : routines);
  }
  if (counts.skills > 0) parts.push(many(counts.skills, "skill"));
  return parts.join(" · ");
}

export const BRING_WORDS = {
  title: "Bring your bots over",
  lede: "Bringing bots over copies them here. Nothing changes where they are now.",
  bringOver: "Bring over",
  bringThemOver: "Bring them over",
  onThisComputer: (n: number, where: string) => `${many(n, "bot")} on ${where}`,
  keysNever: "Sign-ins and keys never come over.",
  from: (product: ImportProduct) => `From ${PRODUCT_NAMES[product]}`,
  runsOn: "Runs on",
  footnote: (product: ImportProduct) =>
    product === "hermes"
      ? "Chats arrive as finished tasks. Routines and check-ins arrive paused. Sign-ins and keys stay behind."
      : "Each bot's main chat arrives in its conversation; its other chats as finished tasks. Routines and check-ins arrive paused. Sign-ins and keys stay behind.",
  bring: (n: number) => `Bring ${many(n, "bot")} over`,
  bringNew: "Bring over what's new",
  bringing: (n: number) => `Bringing ${many(n, "bot")} over`,
  here: "Here",
  next: "Next",
  chatsOf: (done: number, total: number) => `${done} of ${many(total, "chat")}`,
  canClose: "You can close this. It carries on and tells you when it's done.",
  stop: "Stop",
  areHere: (n: number) => (n === 1 ? "1 bot is here" : `${n} bots are here`),
  open: "Open",
  undo: "Undo",
  done: "Done",
  stayedBehind: (n: number) => `${many(n, "thing")} stayed behind`,
  pausedNote:
    "Routines and check-ins are paused so nothing runs twice. Turn them on here once they're off in OpenClaw.",
  whatStayed: "What stayed behind",
  alreadyHere: "Already here",
  nothingNew: "nothing new",
  newChats: (n: number) => many(n, "new chat"),
  isNew: "New",
  keptHere: "Changes you made to a bot here are kept.",
  notClosed: (product: ImportProduct) =>
    `It wasn't closed cleanly. Open ${PRODUCT_NAMES[product]}, close it once, then try again.`,
  tryAgain: "Try again",
  checkForUpdates: "Check for updates",
  close: "Close",
  back: "Back",
  makeANewBot: "Make a new bot",
  startFresh: "Start fresh. It takes a minute.",
  newBot: "New bot",
  copiesHere: "Copies them here. Nothing changes where they are now.",
  comeOverOn: (name: string) => `They come over on ${name}. Nothing changes where they are now.`,
  afterOneIsReady: "After one is ready.",
  foundOn: (n: number, name: string) => `Found ${n} in OpenClaw on ${name}`,
  noneFoundOn: (name: string) => `No bots found in OpenClaw on ${name}.`,
  /** A routine paused because it came over, on its own settings. */
  routinePaused: "Paused when it came over. Turn it on once it's off in OpenClaw.",
} as const;

/**
 * What stayed behind, in plain groups, each by the engine's codes. A code no group names is
 * counted under "Could not be read"; what a person changed here, kept, is not something left
 * behind. The three last groups' codes are this client's own until the engine names them.
 */
export const LEFT_GROUPS: readonly { title: string; line: string | null; codes: string[] }[] = [
  {
    title: "Sign-ins and keys",
    line: "Never opened. Your bots use the Codex or Claude Code signed in here.",
    codes: ["skillSecretFiles"],
  },
  {
    title: "Pictures and files inside messages",
    line: "The messages came over without them.",
    codes: ["messagePictures", "messageFiles"],
  },
  {
    title: "Links to files kept elsewhere",
    line: "Not followed.",
    codes: ["linkedFiles", "skillLinks", "filesNotPlain", "skillFilesNotPlain", "pictureNotPlain"],
  },
  {
    title: "Messages not read this time",
    line: "OpenClaw was writing while they were read. Bring over again to fetch them.",
    codes: ["messagesNotRead", "chatsCutShort"],
  },
  {
    title: "The oldest messages of very long chats",
    line: "Past what one bring-over carries. The newest came over.",
    codes: ["oldestMessages"],
  },
  {
    title: "Files not found",
    line: "Not where OpenClaw said they were. The bot and its chats came over.",
    codes: ["filesNotFound"],
  },
];

/** The group every other code goes under. */
export const UNREAD_GROUP = { title: "Could not be read", line: null } as const;

/** Codes that are a person's own changes here, kept: never counted as left behind. */
const KEPT = new Set(["filesKept", "schedulesRemoved"]);

/** The groups with a count, in order, zeros left out; then the total. */
export function leftGroups(left: Readonly<Record<string, number>>) {
  const named = new Set(LEFT_GROUPS.flatMap((group) => group.codes));
  const sum = (codes: (code: string) => boolean) =>
    Object.entries(left).reduce((total, [code, n]) => (codes(code) ? total + n : total), 0);
  const groups = [
    ...LEFT_GROUPS.map((group) => ({
      title: group.title,
      line: group.line,
      count: sum((code) => group.codes.includes(code)),
    })),
    { ...UNREAD_GROUP, count: sum((code) => !named.has(code) && !KEPT.has(code)) },
  ].filter((group) => group.count > 0);
  return { groups, total: groups.reduce((total, group) => total + group.count, 0) };
}
