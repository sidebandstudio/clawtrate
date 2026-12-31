// The words of Settings › Connections: each Google account, what each bot may do on it, and
// today's attempts. Few and plain; a person is named "the owner".
import type {
  Bot,
  GoogleAbility,
  GoogleAccount,
  GoogleActivity,
  GoogleOffer,
  GoogleSendActivity,
} from "@clawtrate/core";
import { MAIL_NOT_CONFIRMED } from "../cards/mail-words.ts";
import { refusalClass, refusalWords } from "../refusal-words.ts";
import type { Job } from "./task-words.ts";

export const ACCESS_WORDS = {
  section: "Connections",
  google: "Google",
  googleAccount: "Google account",
  accounts: "Google accounts",
  connectedApps: "Connected apps",
  activity: "Activity",
  more: "Manage Google",
  switchAccount: "Switch",
  permissions: "Permissions",
  manageAccess: "Manage access",
  noAccess: "No access",
  notHereYet: (computer: string) =>
    `Emails and Google accounts aren't available yet for bots on ${computer}.`,
  listNote: "Access to an account is separate for every bot. A new bot starts with none.",
  /** To a Member, who is shown no account: who connects one, for `bot` or for each. */
  askOwner: (bot = "each bot") =>
    `Ask the owner to connect an account, such as Gmail, and choose what ${bot} can do with it.`,
  bot: "Bot",
  taskBlocked: (bot: string, job: Job) =>
    `${bot} can't ${job === "calendar" ? "read Calendar" : "use Gmail"} on this model. Choose another bot.`,
  allBots: "All bots",
  today: "Today",
  send: "Send email",
  sendLine: "Not available yet.",
  off: "Off",
  ask: "Ask",
  sendApproval: "Requires your approval every time.",
  sendNotHere: "This can't be turned on from here.",
  sendRenew: (bot: string) =>
    `Turned off when ${bot}'s setup changed. Choose Ask to turn it on again.`,
  draftsOffTitle: "Turn off drafts and sending?",
  draftsOffBody: (bot: string, address: string) =>
    `Turning off Save drafts turns off Send email too. ${bot} can't do either from ${address}, and an email still waiting for you won't be sent.`,
  draftsOffAction: "Turn off both",
  notHeld: "This account doesn't give this permission.",
  renew: (bot: string) => `Turned off when ${bot}'s setup changed. Turn it on to allow it again.`,
  renewRead: (bot: string) =>
    `Turned off when ${bot}'s setup changed. Once it's on, ${bot} reads without asking each time.`,
  renewReadAsks: (bot: string) =>
    `Turned off when ${bot}'s setup changed. Once it's on, ${bot} asks each time, because several people use this engine.`,
  readAsks: "Asks each time, because several people use this engine.",
  whyNote:
    "Google has one permission for drafts and sending, so it mentions sending. Save drafts alone never sends: a draft stays in Gmail until you send it.",
  /** After it, only where the bot asks to send or can be set to. */
  whySends: "An email goes only when Send email is on Ask and you approve that email.",
  approveLine:
    "Only the person who connected this account can approve an email. Every send needs a separate review.",
  paused: "Access paused",
  /** After the account's address on the list, for the bots it holds for. */
  pausedFor: (names: readonly string[]) =>
    `Access paused for ${names.length === 1 ? names[0] : `${names.length} bots`}`,
  /** Once on a page, over the bot's switches, which stay as they were set. */
  pausedLine: (bot: string) =>
    `${bot}'s access is paused because Clawtrate couldn't open its settings file. Close any program using the file. The access comes back once the file can be opened.`,
  startsOff: (bot: string) => `Everything here starts off. Choose only what ${bot} needs.`,
  remove: (bot: string) => `Remove ${bot}'s access`,
  removeTitle: (bot: string) => `Remove ${bot}'s access?`,
  removeBody: (bot: string, address: string) =>
    `${bot} will lose access to ${address}. Other bots keep their access.`,
  removeAction: "Remove access",
  removeLine: "Keep this account connected for other bots.",
  cancel: "Cancel",
  close: "Close",
  disconnected: "Account disconnected",
  disconnectedLine: (address: string) =>
    `No bot has access to ${address}. Other accounts are unchanged.`,
  waiting: "Waiting to confirm this account",
  waitingLine: (address: string) =>
    `No bot gets access to ${address} until Google confirms whose account it is.`,
  signInAgain: "This account needs to sign in again",
  signInAgainLine: (address: string) => `No bot can use ${address} until it's signed in again.`,
  stillListed: "Google may still list Clawtrate",
  stillListedLine: "No bot here can use this account.",
  googleOff: "Google is off in this version",
  googleOffLine: "Bots can't use this account.",
  chooseNeedsUpdate: "Update the engine to choose which bots can use this account.",
  noBots: "No bots yet. A new bot starts with all access off.",
  /** In the permissions' place once the bot chosen is gone. */
  botGone: "That bot is gone. Choose another.",
  chooseBot: "Choose a bot",
  notConnected: "An account that isn't connected",
  notConnectedIn: "an account that isn't connected",
  /** In the page's place while it has no account to show. */
  loadingAccounts: "Loading…",
  shownOn: (computer: string) => `Google accounts are only shown on ${computer}.`,
  notShown: "Google accounts aren't shown here.",
  noActivity: "No activity today",
  noActivityLine: "Allowed and refused actions will appear here.",
  loading: "Reading today's activity…",
  /** Beside Today: when all of it was last read. */
  updatedAt: (time: string) => `Updated at ${time}`,
  readFailed: (addresses: readonly string[]) =>
    `Today's activity on ${listed(addresses)} couldn't be read.`,
  tryAgain: "Try again",
  ownerOnly: "Only you can see this. It leaves out what was read or written.",
  removedBot: "A removed bot",
  removedDevice: "A removed device",
  you: "You",
  /** What someone's press on Send was, after who pressed: the email is the bot's, the press isn't. */
  sendPressed: (bot: string | null) => `Send ${bot ?? "a removed bot"}'s email`,
  unknown:
    "No answer came, so this may not have gone through. Check the access shown here before trying again.",
} as const;

/** T3 Code's row, and its line under Add an app where it isn't installed. */
export const T3_WORDS = {
  name: "T3 Code",
  nameOn: (computer: string) => `T3 Code on ${computer}`,
  line: "Lets every bot read your T3 Code threads, write in them and start new ones.",
  on: "On",
  off: "Off",
  /** After the engine's reason, on a device that can be marked as the owner's. `here`: this one. */
  markFirst: (why: string, here: string) => `${why} If that's you, mark ${here} as yours first.`,
  turned: (on: boolean) => `T3 Code turned ${on ? "on" : "off"} for your bots`,
  get: "Get T3 Code",
  install: (computer: string) => `Clawtrate couldn’t find T3 Code on ${computer}.`,
} as const;

/**
 * Whether Send email can be set to Ask on the account's page. Off until the engine and the page
 * offer it: then its row gets its choice, and the line about who approves an email shows.
 */
export const SEND_ASK_OFFERED = false;

/** Whether the bot asks to send from the account, as the engine recorded it: `stale` is off. */
export const sendOf = (account: GoogleAccount, botId: string): "ask" | "stale" | undefined =>
  accessOf(account, botId)?.send;

/** Whether the owner can set Ask there: the engine takes it, and the sign-in may send. */
export const mayAsk = (account: GoogleAccount, canAsk: boolean): boolean =>
  canAsk && account.offered.includes("draft");

/**
 * An email of the bot's can wait for approval there: it is on Ask, or the owner can set that (`canAsk`,
 * which is false where this app doesn't offer it).
 */
export const canSend = (
  account: GoogleAccount,
  bot: Pick<Bot, "id" | "google">,
  canAsk: boolean,
): boolean =>
  sendOf(account, bot.id) === "ask" ||
  (bot.google?.access === undefined && mayAsk(account, canAsk));

/**
 * Send email's line: what is recorded, or else why it can't be set, or how. Not `onModel`: the bot's
 * model may not use an account, which the page says once, and no line here says to choose Ask.
 */
export function sendWords(
  account: GoogleAccount,
  bot: Pick<Bot, "id" | "name">,
  canAsk: boolean,
  onModel = true,
): { text: string; renew: boolean } {
  const send = sendOf(account, bot.id);
  if (send === "ask") return { text: ACCESS_WORDS.sendApproval, renew: false };
  if (!account.offered.includes("draft")) return { text: ACCESS_WORDS.notHeld, renew: false };
  if (!canAsk) return { text: ACCESS_WORDS.sendNotHere, renew: false };
  if (send === "stale" && onModel) return { text: ACCESS_WORDS.sendRenew(bot.name), renew: true };
  return { text: ACCESS_WORDS.sendApproval, renew: false };
}

/** The abilities in the order Settings lists them. */
export const ABILITY_ORDER: readonly GoogleAbility[] = ["read", "draft", "calendar-read"];

export const ABILITY_WORDS: Record<GoogleAbility, { name: string; line: string }> = {
  read: { name: "Read Gmail", line: "Reads messages without asking each time." },
  draft: { name: "Save drafts", line: "Write drafts in Gmail without sending them." },
  "calendar-read": { name: "Read calendar", line: "Reads events without asking each time." },
};

/** The ability's line on the account: a read there says when it asks each time all the same. */
export const abilityLine = (
  { readsAsk }: Pick<GoogleAccount, "readsAsk">,
  ability: GoogleAbility,
): string =>
  readsAsk && ability !== "draft" ? ACCESS_WORDS.readAsks : ABILITY_WORDS[ability].line;

/**
 * The line of an ability turned off as the bot's setup changed. One that reads says what turning it
 * on means here too, as its own line does.
 */
export function renewLine(
  { readsAsk }: Pick<GoogleAccount, "readsAsk">,
  { name }: Pick<Bot, "name">,
  ability: GoogleAbility,
): string {
  if (ability === "draft") return ACCESS_WORDS.renew(name);
  return readsAsk ? ACCESS_WORDS.renewReadAsks(name) : ACCESS_WORDS.renewRead(name);
}

/** Names in a sentence: "Pip", "Pip and June", "Pip, June and Otto". */
export function listed(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What the faces on an account's row say to a screen reader. */
export const haveAccess = (names: readonly string[]): string =>
  `${listed(names)} ${names.length === 1 ? "has" : "have"} access`;

/**
 * No bot can use a kept account: the engine says it offers nothing of Google, so it gives bots no
 * Google tools, whatever is allowed. False where it doesn't say, and on an account whose sign-in is
 * gone or serves only its removal, which says that itself.
 */
export const googleOff = (account: GoogleAccount, offer: GoogleOffer | undefined): boolean =>
  offer?.groups.length === 0 &&
  account.grantsKnown &&
  account.state !== "disconnected" &&
  !account.revokePending;

/** That, in full. */
export const googleOffWords = `${ACCESS_WORDS.googleOff}. ${ACCESS_WORDS.googleOffLine}`;

/**
 * What an account needs, after its address on the list: nothing when it's well, or when an engine
 * from before can't say. Amber when the owner has something to do.
 */
export function accountNeeds(
  account: GoogleAccount,
  offer?: GoogleOffer,
): { word: string; amber: boolean } | null {
  if (!account.grantsKnown) return null;
  if (account.state === "disconnected") return { word: "Disconnected", amber: false };
  // What is left of the sign-in serves only its removal, which waits for the owner.
  if (account.revokePending) return { word: "Removal not finished", amber: true };
  if (googleOff(account, offer)) return { word: googleOffWords, amber: false };
  if (!account.confirmed) return { word: "Waiting to confirm", amber: true };
  if (account.state === "needs-reconnect") return { word: "Needs to sign in again", amber: true };
  return null;
}

/**
 * What an account that no bot can use says in the permissions' place; none when their switches can
 * be shown. An engine from before can't say which grants still work, nor truly whether the account
 * is confirmed: no switch, count or state word could be true, so a line alone.
 */
export function accountState(
  account: GoogleAccount,
  offer?: GoogleOffer,
): { title: string | null; line: string } | null {
  const { address } = account;
  if (!account.grantsKnown) return { title: null, line: ACCESS_WORDS.chooseNeedsUpdate };
  if (account.state === "disconnected")
    return { title: ACCESS_WORDS.disconnected, line: ACCESS_WORDS.disconnectedLine(address) };
  if (account.revokePending)
    return { title: ACCESS_WORDS.stillListed, line: ACCESS_WORDS.stillListedLine };
  // While connected, its switches stay, to turn off what is allowed.
  if (googleOff(account, offer) && (!account.confirmed || account.state !== "connected"))
    return { title: ACCESS_WORDS.googleOff, line: ACCESS_WORDS.googleOffLine };
  if (!account.confirmed)
    return { title: ACCESS_WORDS.waiting, line: ACCESS_WORDS.waitingLine(address) };
  if (account.state === "needs-reconnect")
    return { title: ACCESS_WORDS.signInAgain, line: ACCESS_WORDS.signInAgainLine(address) };
  return null;
}

/** What the bot holds on the account: its one entry, or none. */
const accessOf = (account: GoogleAccount, botId: string) =>
  account.bots.find((each) => each.botId === botId);

/** The abilities a bot has set to Allow on the account, in Settings' order. */
export const allowedFor = (account: GoogleAccount, botId: string): GoogleAbility[] =>
  ABILITY_ORDER.filter((ability) => accessOf(account, botId)?.allowed.includes(ability));

/** The abilities a bot was allowed before it last changed, turned off until turned on again. */
export const renewFor = (account: GoogleAccount, botId: string): GoogleAbility[] =>
  ABILITY_ORDER.filter((ability) => accessOf(account, botId)?.renew.includes(ability));

/** The bot has access on the account that is in effect: something allowed, or sending on Ask. */
export const hasAccess = (account: GoogleAccount, botId: string): boolean =>
  allowedFor(account, botId).length > 0 || sendOf(account, botId) === "ask";

/** What the bot has there is in effect but for its settings file, which the engine couldn't open. */
export const isPaused = (account: GoogleAccount, botId: string): boolean =>
  hasAccess(account, botId) && accessOf(account, botId)?.paused === true;

/** The bot holds something on the account, whatever its value: Remove has something to take. */
export const holds = (account: GoogleAccount, botId: string): boolean =>
  accessOf(account, botId)?.stored === true;

/**
 * What a change that failed says: the refusal's own words, or that no answer came. The desktop app
 * passes only an error's words, after Electron's own, so the words decide too. A fault of the
 * program's own says nothing a person can use: it is told as no answer, as one is where the engine
 * can't tell whether it was done.
 */
export function changeFailed(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const name = refusalClass(text) ?? (error instanceof Error ? error.name : "");
  const words = refusalWords(text);
  const fault = words === "failed" || /^(?:Type|Range|Reference|Syntax)Error$/.test(name);
  return fault || answerLost(error) ? ACCESS_WORDS.unknown : words;
}

/** Whether the change was made isn't known: its answer never came, or the engine can't tell. */
export function answerLost(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  const name = refusalClass(text) ?? (error instanceof Error ? error.name : "");
  return (
    name === "OutcomeUnknownError" ||
    refusalWords(text).startsWith("It isn't known whether this was done.") ||
    /didn't confirm|Lost the preview host/.test(text)
  );
}

/** What an attempt was, as its row names it. */
export const attemptName = (ability: GoogleAbility | GoogleSendActivity["ability"]): string =>
  ability === "send" ? ACCESS_WORDS.send : ABILITY_WORDS[ability].name;

/** An attempt's outcome, as its row says it. Ask is refused at use. */
export function outcomeWord(outcome: GoogleActivity["outcome"]): {
  word: string;
  tone: "ok" | "danger" | "off";
} {
  switch (outcome) {
    case "ok":
      return { word: "Allowed", tone: "ok" };
    case "blocked":
    case "denied":
    case "asked":
      return { word: "Refused", tone: "off" };
    case "failed":
      return { word: "Failed", tone: "danger" };
    case "pending":
      return { word: "Trying", tone: "off" };
  }
}

/**
 * An attempt as its row says it: who and what, how it ended, and what to do about it if anything. A
 * refused press on Send is the person's or the device's that pressed, and an email Gmail never
 * confirmed says what its card says.
 */
export function attemptWords(attempt: GoogleActivity | GoogleSendActivity): {
  title: string;
  outcome: ReturnType<typeof outcomeWord> | { word: string; tone: "warn" };
  advice?: string;
} {
  const { ability, botName } = attempt;
  const outcome = outcomeWord(attempt.outcome);
  if (ability === "send" && attempt.pressedBy) {
    const { pressedBy } = attempt;
    const who =
      pressedBy === "owner" ? ACCESS_WORDS.you : (pressedBy.device ?? ACCESS_WORDS.removedDevice);
    return { title: `${who} · ${ACCESS_WORDS.sendPressed(botName)}`, outcome };
  }
  const title = `${botName ?? ACCESS_WORDS.removedBot} · ${attemptName(ability)}`;
  if (ability === "send" && attempt.unconfirmed)
    return {
      title,
      outcome: { word: MAIL_NOT_CONFIRMED.title, tone: "warn" },
      advice: MAIL_NOT_CONFIRMED.line,
    };
  return { title, outcome };
}

/** The start of the day `now` is in, on this device's clock. */
export function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Today's attempts, newest first. */
export const todays = <Row extends Pick<GoogleActivity, "id" | "at">>(
  activity: readonly Row[],
  now: number,
): Row[] =>
  activity.filter((each) => each.at >= startOfDay(now)).sort((a, b) => b.at - a.at || b.id - a.id);
