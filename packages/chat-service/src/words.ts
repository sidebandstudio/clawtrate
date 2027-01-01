// Every sentence the service itself says in Slack or Discord, and on its own pages. A bot's words
// never come from here, and none of these holds a word of anyone's message. `bot` is the name the
// linking person gave the bot.
import type { ChatFailed } from "@clawtrate/core";

export const LINES = {
  working: (bot: string) => `${bot} is working on it.`,
  waiting: (bot: string) => `${bot} is waiting for you in Clawtrate.`,
  /** The same for an answer that is too long for the card its person would see. */
  tooLongToShow: (bot: string) =>
    `${bot}'s answer is too long to show here. Read it in Clawtrate before you post it.`,
  /** The computer or Clawtrate stopped in the middle of the run. */
  restarted: (bot: string) => `${bot} couldn't finish this because Clawtrate restarted. Ask again.`,
  unreachable: (bot: string) =>
    `${bot}'s computer can't be reached right now, so this won't run. Try again when it's awake.`,
  /** Its engine is too old for this service, so waiting wouldn't help. */
  outdated: (bot: string) =>
    `${bot}'s computer needs an update of Clawtrate before it can answer here. Update it there, then ask again.`,
  /** Until then (`HOLD_MS`). */
  held: (bot: string) =>
    `${bot}'s computer can't be reached right now. If it's back within two minutes, the answer comes here.`,
  /** The same once it already ran. An answer that waited too long to be posted is in Clawtrate. */
  away: (bot: string) =>
    `${bot}'s computer can't be reached right now. If it's back within a day, the answer comes here or in Clawtrate.`,
  /** In the place of that one after a day. */
  wasAway: (bot: string) => `${bot}'s computer wasn't back in time. Ask again.`,
  /** Only the link is known to be gone. Its bot may still be in Clawtrate. */
  gone: () => "No bot is linked here anymore. Link one in Clawtrate.",
  busy: (bot: string) => `${bot} has too much to do right now, so this won't run. Try again soon.`,
  refused: (bot: string) => `${bot} can't answer right now. You can see why in Clawtrate.`,
  /** The engine never gets such a message, so there is nothing to see in Clawtrate. */
  tooLong: (bot: string) => `This is too long for ${bot}. Send it shorter or in parts.`,
  askQuestion: () => "Write your question after @Clawtrate.",
  settled: () => "This was already settled.",
  /** To a press on a card whose answer waits no more, though nobody pressed there. */
  letGo: () => "This answer isn't waiting any more. Ask again if you still need it.",
  /** To a press on a card whose link is gone or was replaced: one with an answer, and any other. */
  cardEnded: () => "This can't be posted anymore. The bot was changed or unlinked.",
  pressEnded: () => "This doesn't work anymore. The bot was changed or unlinked.",
  /** To the person whose own link there just ended. */
  unlinked: () => "No bot is linked here anymore.",
  today: () => "You've reached today's limit. Try again tomorrow.",
  full: (service: "Slack" | "Discord") =>
    `Clawtrate has reached its limit in ${service} for today. Your bot still answers in Clawtrate.`,
  notLinked: () => "No bot of yours is linked here.",
  /** To someone whose own conversation is linked, about a channel that isn't. */
  channelNotLinked: () => "No bot of yours is linked in this channel.",
  openClawtrate: () => "Open Clawtrate",
  /** To "Ask" by someone with no bot in that workspace. */
  askNotLinked: () => "No bot of yours is linked in Slack.",
  /** Over the one field in which someone says what their bot should do with a message. */
  askTitle: () => "Ask my bot",
  askWhat: (bot: string) => `What should ${bot} do with this message?`,
  askHint: (bot: string) => `Leave it empty and ${bot} just answers the message.`,
  ask: () => "Ask",
  /** In the window, so what they wrote stays there: it was open for longer than Slack takes an answer. */
  askLate: () =>
    "This was open for too long. Copy your words, then choose “Ask my bot” on the message again.",
  /** The same once the link is gone or has another bot. */
  askChanged: () =>
    "The bot here was changed or unlinked. Copy your words, then choose “Ask my bot” on the message again.",
  /** Slack didn't say whether it opened the window. */
  askUnsure: () => "If no window opened, choose “Ask my bot” on the message again.",
  cancel: () => "Cancel",
  askElsewhere: () => "No bot of yours is linked in this channel. Ask in one you linked.",
  chosen: () => "Go back to Clawtrate to finish linking this channel.",
  /** The same where a bot of theirs is already: what they wrote there went to none. */
  chosenLinked: () =>
    "Go back to Clawtrate to finish linking this channel. Your message wasn't sent to a bot. If you finish, this bot replaces the one linked here.",
  chosenElsewhere: () => "You're already linking another channel. Finish or cancel that first.",
  /** In their own conversation once it is linked, which has nothing in it otherwise. */
  hello: (bot: string) =>
    `Hi, this is ${bot}. Write to me here. My answer comes in a thread under your message.`,
  /** To a direct message while its writer is linking and has no bot there yet. */
  linking: () => "Go back to Clawtrate to finish linking your bot.",
  onlyYou: () => "Only you can see this.",
  post: () => "Post",
  dont: () => "Don't post",
  "new-chat": () => "Start a new chat",
  see: () => "See it",
  stop: () => "Stop",
  /** To whoever pressed it, as the working line alone goes without a word. */
  stopped: () => "Stopped.",
  /** To a Stop that never reached the engine, which has too much on its hands. */
  stopLost: () => "Stop didn't get through. Press it again.",
  notYours: () => "This is for the person who asked.",
  threadName: () => "Clawtrate",
  // In a Discord server everyone reads these, so they say nothing of the bot, its work or the
  // reason. `person` stands for their Discord name.
  serverWorking: () => "Working on it",
  ready: (person: string) => `The answer is ready. Only ${person} can look at it first.`,
  noAnswer: () => "No answer was posted.",
  serverAway: () => "Clawtrate can't answer this right now. The answer comes later.",
  serverWaiting: (person: string) => `This waits for ${person} in Clawtrate.`,
  serverNot: (person: string) => `This won't run. ${person} can see why in Clawtrate.`,
  serverCouldnt: () => "Clawtrate couldn't answer this.",
  serverFailed: (person: string) =>
    `Clawtrate couldn't answer this. ${person} can see why in Clawtrate.`,
  serverNotLinked: (person: string) => `No bot of yours is linked here, ${person}.`,
  serverNewChat: () => "New chat. Ask again here.",
  noThreadWrite: () =>
    "Clawtrate can't write in threads here. Someone who runs this server can allow it.",
  noThread: () => "Clawtrate can't open a thread here. Someone who runs this server can allow it.",
  /** To whoever named the role that Discord made for the app. */
  pickApp: () => "To ask Clawtrate, pick the one marked APP in the list.",
} as const;

/** What a person reads alone of what waits for them. A reason this service doesn't know adds none. */
export const waitingLine = (bot: string, why?: unknown): string =>
  why === "too-long" ? LINES.tooLongToShow(bot) : LINES.waiting(bot);

/** What someone reads whose question got no answer there, and what they can do. */
export const FAILED: Record<ChatFailed["why"], (bot: string) => string> = {
  limit: (bot) => `${bot} couldn't answer because of a usage limit. Ask again later.`,
  "signed-out": (bot) =>
    `${bot} couldn't answer because it's signed out. Sign in again in Clawtrate, then ask again.`,
  model: (bot) =>
    `${bot} couldn't answer because its model isn't available. Choose another one in Clawtrate, then ask again.`,
  look: (bot) => `${bot} couldn't answer this. You can see why in Clawtrate.`,
  again: (bot) => `${bot} couldn't answer this. Ask again.`,
  kept: (bot) => `${bot}'s whole answer is in Clawtrate.`,
  changed: () => "This stopped because the bot's settings here changed in Clawtrate. Ask again.",
};
/** The same with the time a limit ends, which `at` writes as its service shows one. */
export const failedLine = (
  bot: string,
  { until, why }: ChatFailed,
  now: number,
  at: (until: number) => string,
): string =>
  why === "limit" && Number.isSafeInteger(until) && until! > now
    ? `${bot} couldn't answer because of a usage limit. It resets ${at(until!)}. Ask again after that.`
    : (Object.hasOwn(FAILED, why) ? FAILED[why] : FAILED.again)(bot);

export const PAGES = {
  back: {
    title: "Go back to Clawtrate",
    text: "Go back to Clawtrate to finish linking.",
    button: "Go back to Clawtrate",
  },
  admin: {
    title: "Your Slack admin has to approve Clawtrate first",
    text: "Nothing was linked. Start again in Clawtrate once they approve it.",
    button: "Go back to Clawtrate",
  },
  open: {
    title: "Link a bot in Clawtrate",
    text: "This button works on a computer with Clawtrate installed.",
    button: "Open Clawtrate",
  },
  /** Behind "Open Clawtrate" under a line that says a bot waits. */
  waiting: {
    title: "Your bot is waiting for you",
    text: "If the button does nothing, open Clawtrate yourself.",
    button: "Open Clawtrate",
  },
  refused: {
    title: "Nothing was linked",
    text: "You can start again in Clawtrate whenever you like.",
    button: "Go back to Clawtrate",
  },
  over: {
    title: "This link can't be used any more",
    text: "Each link works once, for ten minutes, in the browser that opened it. Start again in Clawtrate.",
  },
} as const;
