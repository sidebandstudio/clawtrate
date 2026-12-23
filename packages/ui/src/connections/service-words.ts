// The words of Slack and Discord in Settings › Connections: linking a bot to a place there, the
// links, and what a linked bot can do. The service is named as an adjective where a sentence names
// it ("your Slack messages"), and a person never sees how the link works inside.
import {
  CHAT_FILE_MAX_BYTES,
  type ChatServiceName,
  type ServiceLink,
  type ServiceLinking,
  type ServiceLinkPlace,
  type ServiceLinksState,
} from "@clawtrate/core";

export const SERVICE_NAMES: Record<ChatServiceName, string> = {
  slack: "Slack",
  discord: "Discord",
};

export const SERVICE_WORDS = {
  /** Said before the service opens, as `docs/engine-v2.md` gives it. */
  permission: {
    slack:
      "Slack will ask to let Clawtrate view your direct messages with it. Clawtrate gets each new one as you send it, and never looks back at older ones.",
    discord: "Clawtrate checks who you are once so only you can ask this bot.",
  },
  /** What linking gives, on the row of a service with no link yet. */
  offer: {
    slack: "Ask a bot from your Slack direct messages.",
    discord: "Ask a bot privately from Discord.",
  },
  transit:
    "Messages pass through Clawtrate's server on their way to your computer. It doesn't keep or log them.",
  add: (service: ChatServiceName) => `Add to ${SERVICE_NAMES[service]}`,
  more: (service: ChatServiceName) => `Manage ${SERVICE_NAMES[service]}`,
  workspace: { slack: "Slack workspace", discord: "Discord server" },
  unnamedWorkspace: { slack: "A Slack workspace", discord: "A Discord server" },
  directDiscord: "Direct messages in Discord",
  links: "Links",
  canDo: "What a linked bot can do",
  answerName: "Answer from its own files",
  answerLine: (service: ChatServiceName) => `Its answers go to ${SERVICE_NAMES[service]}.`,
  whoSees: "Who sees the answers",
  onlyYou: "Only you",
  onlyPosted: "Only you, until you post one",
  /** The message shortcut, whose one name is the same for everybody. */
  askName: "Ask my bot",
  askLine: {
    slack:
      "On any message in Slack, open “…”, then Connect to apps. It works in every channel, and you alone see the answer.",
    discord: "On a message in Discord, open its menu, then Apps. You alone see the answer.",
  },
  channelName: { slack: "Post a reply", discord: "Answer in a channel" },
  channelLine: {
    slack: "You alone see each answer first, with Post and Don't post, in Slack and in Clawtrate.",
    discord:
      "Mention Clawtrate in a channel, and it answers in a thread. You alone see each answer first.",
  },
  filesName: "Send and get files",
  filesLine: (service: ChatServiceName) =>
    `Up to ${CHAT_FILE_MAX_BYTES[service] / 1024 / 1024} MB each, both ways.`,
  faceName: "Use its own name",
  faceLine: {
    slack: "Answers in Slack carry the bot's name and one of Clawtrate's pictures.",
    discord: "Answers in Discord come from Clawtrate and say the bot's name.",
  },
  /** How a channel in Slack is linked: there, by mentioning the app, and then here. */
  linkChannel: "To link a channel, mention Clawtrate there, then choose the bot here.",
  readName: "Read channel",
  readLine: (place: string) =>
    `The last messages in ${place}, only when you ask something that needs them.`,
  /** Before Slack's own page opens. */
  askRead: (bot: string, place: string) => `Let ${bot} read ${place}?`,
  /** What Slack will ask, and what the switch means: in the question, and behind the "i". */
  readMeans: (place: string) => [
    `Slack will ask to let Clawtrate view every public channel it was added to, with its messages. Your bot reads only ${place}.`,
    "Once it has read the channel, accounts stay closed for the rest of that chat.",
  ],
  readOff: (bot: string, place: string) => `${bot} no longer reads ${place}`,
  chooseName: "Choose channel",
  chooseLine: "Only this channel is linked.",
  chooseTitle: (bot: string) => `Which channel should ${bot} answer in?`,
  chooseReading: "Reading the channels…",
  chooseFailed: "Couldn't read the channels.",
  chooseNone: "Clawtrate isn't in another public channel. Add it there in Slack first.",
  /** Without Read channel there is no list: the channel says itself which it is. */
  chooseMention: "Mention Clawtrate in the channel you want, then choose the bot here.",
  chosenNow: "linked now",
  placeTitle: (bot: string, from: string, to: string) => `Move ${bot} from ${from} to ${to}?`,
  placeLine: (from: string) =>
    `Anything not answered yet in ${from} stops. Read channel starts off in the new channel.`,
  placeMoved: (bot: string, to: string) => `${bot} now answers in ${to}`,
  ownTools: (bot: string) => `Let ${bot} use its tools and accounts`,
  useLine: "It asks on your own device before a change, a command, a web address or an email.",
  askUse: (bot: string, service: ChatServiceName) =>
    `Let ${bot} use its tools and accounts from ${SERVICE_NAMES[service]}?`,
  /** First in that question, which stands without the row: the row's line and `useMeans`' first in one. */
  askFirst:
    "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
  turnOn: "Turn on",
  /** What else the switch means, behind the "i" beside the row's own line. */
  useMeans: {
    slack: [
      "The first use of a connected account in a request asks too.",
      "After a command, a web page, a forwarded message or someone else's file, accounts stay closed for the rest of that chat.",
      "Settings, other bots, saved logins and the computer's screen are never used from there.",
      "Whoever runs your Slack workspace may be able to read this chat.",
    ],
    discord: [
      "The first use of a connected account in a request asks too.",
      "After a command, a web page, a forwarded message or someone else's file, accounts stay closed for the rest of that chat.",
      "Settings, other bots, saved logins and the computer's screen are never used from there.",
    ],
  },
  useCodex: "Not possible with Codex yet.",
  ownToolsOn: (bot: string, service: ChatServiceName) =>
    `${bot} can use its tools and accounts from ${SERVICE_NAMES[service]}`,
  ownToolsOff: (bot: string, service: ChatServiceName) =>
    `${bot} only answers from its own files in ${SERVICE_NAMES[service]}`,
  onlyYouSlack: "Only you, in your direct messages with Clawtrate",
  changeBot: "Change bot",
  change: "Change",
  unlink: "Unlink",
  /** In its place where the link is over already, so nothing is left to unlink. */
  takeOff: "Take off the list",
  takenOff: "Taken off the list",
  cancel: "Cancel",
  done: "Done",
  link: "Link",
  linking: "Linking…",
  move: "Move",
  moving: "Moving…",
  unlinking: "Unlinking…",
  goesTo: (bot: string) => `Goes to ${bot}.`,
  othersGoesTo: (bot: string, by: string) => `Goes to ${bot}. Only ${by} can change it.`,
  /** Why a bot no longer answers in a place, in a sentence. */
  trouble: {
    "app-removed": (service: ChatServiceName, bot: string) =>
      `Clawtrate was removed in ${SERVICE_NAMES[service]}, so ${bot} no longer answers there.`,
    "sign-in-ended": (service: ChatServiceName, bot: string) =>
      `Clawtrate's sign-in to ${SERVICE_NAMES[service]} ended, so ${bot} no longer answers there.`,
    "permission-missing": (service: ChatServiceName, bot: string) =>
      `Clawtrate is missing a permission in ${SERVICE_NAMES[service]}, so ${bot} can't answer there.`,
    "place-gone": (service: ChatServiceName, bot: string) =>
      `This place is gone in ${SERVICE_NAMES[service]}, so ${bot} no longer answers there.`,
    moved: (_service: ChatServiceName, bot: string) =>
      `You linked this place from another computer, so ${bot} no longer answers there.`,
    ended: (_service: ChatServiceName, bot: string) =>
      `This link ended, so ${bot} no longer answers there. Link it again to go on.`,
    unrevoked: (service: ChatServiceName) =>
      `Unlinked, but ${SERVICE_NAMES[service]} didn't confirm that Clawtrate's sign-in there ended. Remove Clawtrate in ${SERVICE_NAMES[service]} to be sure.`,
  },
  /** The button that repairs it, beside Unlink or `takeOff`. Any other can only be taken away. */
  repair: {
    "app-removed": (service: ChatServiceName) => `Add to ${SERVICE_NAMES[service]}`,
    "sign-in-ended": () => "Sign in again",
    "permission-missing": (service: ChatServiceName) => `Allow in ${SERVICE_NAMES[service]}`,
    ended: (service: ChatServiceName) => `Add to ${SERVICE_NAMES[service]}`,
  },
  /** The same on the list, in a few words. */
  needs: {
    "app-removed": "Removed there",
    "sign-in-ended": "Needs to sign in again",
    "permission-missing": "Needs a permission",
    "place-gone": "A place is gone",
    moved: "Linked from another computer",
    ended: "Link ended",
    unrevoked: "Remove it in Slack",
    unreachable: "Can't be reached",
  },
  unreachable: (service: ChatServiceName) => `${SERVICE_NAMES[service]} can't reach your bots`,
  unreachableLine:
    "Clawtrate's server and your computer can't reach each other right now, so your bots can't answer.",
  tryAgain: "Try again",
  cleanup: (service: ChatServiceName) =>
    `Unlinked. Still removing Clawtrate from ${SERVICE_NAMES[service]}.`,
  /** Over a waiting line, or how it ended, on a page that already has a link. */
  linkingName: "Linking a bot",
  waitBrowser: (service: ChatServiceName) =>
    `Waiting for ${SERVICE_NAMES[service]} in your browser`,
  waitCommand: "Waiting for /clawtrate link in Discord",
  ended: {
    cancelled: "Not linked. Nothing changed.",
    expired: "That request ended. Nothing changed.",
    admin: "Not linked. Your Slack admin has to approve Clawtrate first.",
    refused: "Couldn't link. Nothing changed.",
  },
  unlinked: "Unlinked. Linking again starts over.",
  adminTitle: "Your Slack admin has to approve Clawtrate first",
  adminLine: "No link was made. Once they approve it, press Add to Slack again.",
  noBots: "Your bots run on Codex. Not available here yet.",
  noBotsNow: "None of your bots can be linked right now.",
  cannot: {
    codex: "Runs on Codex. Not available here yet.",
    other: "Not available right now.",
  },
  pickLabel: (service: ChatServiceName) => `Which bot answers in ${SERVICE_NAMES[service]}`,
  answersNow: "answers now",
  canUse: (bot: string, service: ChatServiceName) =>
    `${bot} can answer from its own files. Its answers go to ${SERVICE_NAMES[service]}.`,
  linkSlack: (bot: string, workspace: string | null) =>
    workspace === null
      ? `Link ${bot} to your Slack messages?`
      : `Link ${bot} to your Slack messages in ${workspace}?`,
  /** In a title, while no bot can be linked. */
  aBot: "a bot",
  linkHere: (bot: string) => `Link ${bot} here?`,
  linkChannelTitle: (bot: string, place: string) => `Link ${bot} to ${place}?`,
  linkMentioned: (bot: string, time: string) =>
    `Link ${bot} to the channel where you mentioned Clawtrate at ${time}?`,
  linkUnnamed: (bot: string) => `Link ${bot} to this channel?`,
  commandTitle: "Use /clawtrate link in Discord",
  commandLine: (bot: string) =>
    `Type it in the channel or direct message where you want to ask ${bot}.`,
  signedInAs: "Signed in to Discord as",
  waitingCommand: "Waiting for /clawtrate link",
  place: "Place",
  usedAt: "Where you used /clawtrate link",
  mentionedAt: "Where you mentioned Clawtrate",
  openInSlack: "Open in Slack",
  laterIgnored: "A later mention was ignored.",
  linkedTitle: (bot: string) => `${bot} is linked`,
  linkedSlack: (bot: string) => `Message Clawtrate in Slack to ask ${bot}.`,
  linkedChannel: (bot: string, place: string) => `Mention Clawtrate in ${place} to ask ${bot}.`,
  linkedIn: (bot: string, where: string) => `${bot} is linked in ${where}`,
  pickTitle: (where: string) => `Which bot answers ${where}?`,
  pickLine: (bot: string) => `Now ${bot}. You'll confirm before it moves.`,
  moveTitle: (where: string, from: string, to: string) => `Move ${where} from ${from} to ${to}?`,
  moveLine: (from: string) =>
    `${from} stops answering there, and anything it hasn't answered yet stops.`,
  unlinkTitle: (bot: string, where: string) => `Unlink ${bot} from ${where}?`,
  unlinkLine: "New requests and pending replies will stop.",
  unlinkDone: (bot: string, where: string) => `${bot} unlinked from ${where}`,
  removedBot: "A removed bot",
} as const;

/** Everything the switch means, in the question before it goes on. */
export const askUseMeans = (service: ChatServiceName): string[] => [
  SERVICE_WORDS.askFirst,
  ...SERVICE_WORDS.useMeans[service].slice(1),
];

/** Where a page's links are: the workspace or server by name, or the person's own Discord messages. */
export function workspaceTitle(
  link: Pick<ServiceLinkPlace, "service" | "workspace" | "direct">,
): string {
  if (link.workspace !== null) return link.workspace;
  return link.service === "discord" && link.direct
    ? SERVICE_WORDS.directDiscord
    : SERVICE_WORDS.unnamedWorkspace[link.service];
}

/** Why no bot can be linked, or null when one can. */
export function noBotsLine(state: ServiceLinksState, bots: readonly { id: string }[]) {
  const why = bots.map((bot) => state.cannotLink.find((each) => each.botId === bot.id)?.why);
  if (why.some((each) => each === undefined)) return null;
  return why.length > 0 && why.every((each) => each === "codex")
    ? SERVICE_WORDS.noBots
    : SERVICE_WORDS.noBotsNow;
}

/** A place whose name the service didn't give, in a sentence. */
const unnamed = (link: Pick<ServiceLinkPlace, "direct">) =>
  link.direct ? "a direct message" : "a channel";

/** The place a link answers in, as its row's title: "#rota", or the person's conversation. */
export function placeTitle(link: ServiceLink): string {
  if (link.place !== null) return link.place;
  if (link.service === "slack" && link.direct)
    return link.by === null
      ? "Your direct messages with Clawtrate"
      : `${link.by}'s direct messages with Clawtrate`;
  return capital(unnamed(link));
}

/** The place's name in a sentence that already says the service: "#rota", "a channel". */
export const placeName = (link: Pick<ServiceLinkPlace, "place" | "direct">): string =>
  link.place ?? unnamed(link);

/**
 * The place in a sentence: "your Slack messages", "#rota in Discord". With the workspace, as an
 * unlink names it: "your Slack messages in Harbour Press".
 */
export function placeWords(
  link: Pick<ServiceLinkPlace, "service" | "place" | "direct" | "workspace">,
  withWorkspace = false,
): string {
  if (link.service === "slack" && link.direct)
    return withWorkspace && link.workspace !== null
      ? `your Slack messages in ${link.workspace}`
      : "your Slack messages";
  return `${placeName(link)} in ${SERVICE_NAMES[link.service]}`;
}

/** What is said once a move is made. */
export function movedWords(
  link: Pick<ServiceLinkPlace, "service" | "place" | "direct" | "workspace">,
  from: string,
  to: string,
): string {
  if (link.service === "slack" && link.direct)
    return `Your Slack messages now go to ${to}, not ${from}.`;
  return `${capital(placeWords(link))} now goes to ${to}, not ${from}.`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The note a row keeps once linking ended with nothing linked. */
export function endedNote(linking: ServiceLinking | null, service: ChatServiceName): string | null {
  return linking?.step === "ended" && linking.service === service
    ? SERVICE_WORDS.ended[linking.why]
    : null;
}
