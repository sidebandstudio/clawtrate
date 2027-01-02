// The words of Slack and Discord in Settings › Connections: linking a bot to a place there, the
// links, and what a linked bot can do. The service is named as an adjective where a sentence names
// it ("your Slack messages"), and a person never sees how the link works inside.
import {
  CHAT_FILE_MAX_BYTES,
  serviceChannel,
  type Bot,
  type ChatServiceName,
  type ClawtrateState,
  type ServiceLink,
  type ServiceLinking,
  type ServiceLinkPlace,
  type ServiceLinksState,
} from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";
import { WORKS_ON_WORDS } from "../bots/works-on-words.ts";
import { clockTime, daysAgo, listDay, listed, machineName } from "../format.ts";

export const SERVICE_NAMES: Record<ChatServiceName, string> = {
  slack: "Slack",
  discord: "Discord",
};

const EXPIRED = { title: "The time ran out", line: "Nothing was linked." };
const ADMIN = "Your Slack admin has to approve Clawtrate first";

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
  /** The same from the page of one that has a link already. */
  another: {
    slack: "Ask a bot in another Slack workspace.",
    discord: "Ask a bot in another Discord channel.",
  },
  transit:
    "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.",
  add: (service: ChatServiceName) => `Add to ${SERVICE_NAMES[service]}`,
  more: (service: ChatServiceName) => `Manage ${SERVICE_NAMES[service]}`,
  workspace: "Slack workspace",
  unnamedWorkspace: "A Slack workspace",
  links: "Links",
  canDo: "What a linked bot can do",
  answerName: "Answer from its memory and Knowledge",
  answerLine:
    "It knows the files in its Knowledge, not files from your chats in Clawtrate. In a channel, check for anything private before you post.",
  openKnowledge: "Open Knowledge",
  whoSees: "Who sees the answers",
  onlyYou: "Only you",
  onlyPosted: "Only you, until you post one",
  /** The message shortcut, whose one name is the same for everybody. */
  askName: "Ask my bot",
  askLinked:
    "On any message in Slack, open “…”, then Connect to apps. It works in the channels you linked, and only you see the answer.",
  askLine: {
    slack:
      "On a Slack message, open “…”, then Connect to apps. Link the channel or your direct messages in that workspace first. Only you see the answer.",
    discord:
      "On a Discord message, open its menu, then Apps. Link the channel or your direct messages first. Only you see the answer.",
  },
  channelName: { slack: "Post a reply", discord: "Answer in a channel" },
  channelLine: {
    slack: "You alone see each answer first, with Post and Don't post.",
    discord: "Use /ask in a channel. You alone see each answer first.",
  },
  serverName: "Mention it in a channel",
  serverLine:
    "Write @Clawtrate in a channel you linked. Someone who manages the server has to add it first.",
  addServer: "Add to server",
  /** Under how to ask in a channel that was just linked. */
  serverToo: "To ask with @Clawtrate too, add it to the server.",
  /**
   * While a bot only answers, it reads what the person attached and sends no file back. A file
   * someone else sent is never fetched. How large each may be differs by its kind and by the bot's
   * agent program, and the bot says which file it couldn't read.
   */
  sendFilesName: "Send files",
  sendFilesLine: "It reads the pictures and text files you attach yourself.",
  /** Where the bot may use its tools: in the person's own conversation alone. */
  filesName: "Send and get files",
  filesLine: (service: ChatServiceName) =>
    `Up to ${CHAT_FILE_MAX_BYTES[service] / 1024 / 1024} MB each, both ways.`,
  filesDirectLine: (service: ChatServiceName) =>
    `Up to ${CHAT_FILE_MAX_BYTES[service] / 1024 / 1024} MB each, both ways, in your direct messages.`,
  faceName: "Use its own name",
  /** Slack alone: Discord shows every answer as Clawtrate's. */
  faceLine: "Answers in Slack carry the bot's name.",
  /** From the person's own conversation: it waits for a mention or the command in the channel. */
  linkChannel: "Link a channel",
  /** In its place while only channels are linked: that link starts from their own messages. */
  linkDirect: "Link direct messages",
  linkChannelAsking: (service: ChatServiceName) => `Asking ${SERVICE_NAMES[service]}…`,
  readName: "Read channel",
  readLine: (place: string) =>
    `The last messages in ${place}, only when you ask something that needs them.`,
  /** Before Slack's own page opens. */
  askRead: (bot: string, place: string) => `Let ${bot} read ${place}?`,
  /** What Slack will ask, and what the switch means: in the question, and behind the "i". */
  readMeans: (bot: string, place: string) => [
    `Slack will ask to let Clawtrate view the messages in every public channel it was added to, and the names of public channels. ${bot} reads only ${place}: its last messages, and only when you ask something that needs them.`,
    "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.",
  ],
  /** Behind the "i" alone, after those. */
  readMore: (bot: string, place: string) =>
    `Once ${bot} has read ${place} in a chat, it can't use your accounts there. Turning this off stops the reading at once. Slack keeps the permission until Clawtrate is removed there.`,
  readAsking: "Waiting for Slack in your browser",
  /** Why it is still off after a try to turn it on. */
  readEnded: {
    expired: `${EXPIRED.title}, so it's still off.`,
    admin: `${ADMIN}.`,
    refused: "Couldn't turn it on.",
    "other-account": "That was another Slack account, so it's still off.",
  },
  readOff: (bot: string, place: string) => `${bot} no longer reads ${place}`,
  chooseName: "Choose channel",
  chooseLine: "Only this channel is linked.",
  chooseTitle: (bot: string) => `Which channel should ${bot} answer in?`,
  chooseReading: "Reading the channels…",
  chooseFailed: "Couldn't read the channels.",
  chooseNone: "Clawtrate isn't in another public channel. Add it there in Slack first.",
  /** Without Read channel there is no list: the channel says itself which it is. */
  chooseMention:
    "Clawtrate can list channels only while Read channel is on. You can also link another channel by mentioning Clawtrate there.",
  chosenNow: "linked now",
  placeTitle: (bot: string, from: string, to: string) => `Move ${bot} from ${from} to ${to}?`,
  placeLine: (from: string) =>
    `Anything not answered yet in ${from} stops. Read channel starts off in the new channel.`,
  placeMoved: (bot: string, to: string) => `${bot} now answers in ${to}`,
  ownTools: (bot: string) => `Let ${bot} use its tools and accounts`,
  useLine: "It asks on your own device before a change, a command, a web address or an email.",
  askUse: (bot: string, service: ChatServiceName) =>
    `Let ${bot} use its tools and accounts from ${SERVICE_NAMES[service]}?`,
  /** First in that question, which stands without the row: the row's line and `toolsMeans`' first in one. */
  askFirst:
    "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
  turnOn: "Turn on",
  /** What else the switch means, behind the "i" beside the row's own line. */
  toolsMeans: (bot: string, service: ChatServiceName): string[] => [
    "The first use of a connected account in a request asks too.",
    `Once a chat there has run a command or read something another person wrote, ${bot} can't use your accounts in it. Start a new chat to use them again.`,
    "Settings, other bots, saved logins and the computer's screen are never used from there.",
    ...(service === "slack"
      ? ["Whoever runs your Slack workspace may be able to read this chat."]
      : []),
  ],
  useCodex: "Not possible with Codex yet.",
  useUpdate: "Claude Code on this bot's computer needs an update first.",
  ownToolsOn: (bot: string, service: ChatServiceName) =>
    `${bot} can use its tools and accounts from ${SERVICE_NAMES[service]}`,
  ownToolsOff: (bot: string, service: ChatServiceName) =>
    `${bot} only answers from its memory and Knowledge in ${SERVICE_NAMES[service]}`,
  onlyYouSlack: (workspace: string | null) =>
    `Only you, in your direct messages with Clawtrate${workspace === null ? "" : ` in ${workspace}`}`,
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
    moved: (_service: ChatServiceName, bot: string, own = true) =>
      `${own ? "You linked this place" : "This place was linked"} from another computer, so ${bot} no longer answers there.`,
    ended: (_service: ChatServiceName, bot: string, own = true) =>
      `This link ended, so ${bot} no longer answers there.${own ? " Link it again to go on." : ""}`,
    unrevoked: (service: ChatServiceName) =>
      `Unlinked, but ${SERVICE_NAMES[service]} didn't confirm that Clawtrate's sign-in there ended. Remove Clawtrate in ${SERVICE_NAMES[service]} to be sure.`,
  },
  /** For a reason this app doesn't know, as a newer engine may send. */
  troubleOther: (bot: string) => `${bot} can't answer there right now.`,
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
    outdated: "Needs an update",
    bot: "A bot can't answer there",
  },
  needsOther: "Can't answer there",
  unreachable: (service: ChatServiceName) => `${SERVICE_NAMES[service]} can't reach your bots`,
  unreachableLine: (computer: string) =>
    `Clawtrate's server and ${computer} can't reach each other right now, so your bots can't answer. Check the internet connection on ${computer}.`,
  /** In its place once the engine on that computer (`machineName`) is too old for the service. */
  outdatedLine: (service: ChatServiceName, computer: string) =>
    `Clawtrate on ${computer} needs an update. After that your bots answer in ${SERVICE_NAMES[service]} again.`,
  outdatedFirst: (service: ChatServiceName, computer: string) =>
    `Clawtrate on ${computer} needs an update before you can link ${SERVICE_NAMES[service]}.`,
  /** Beside it, where that page has the update and this one doesn't. */
  openUpdates: "Open Updates",
  tryAgain: "Try again",
  cleanup: (service: ChatServiceName) =>
    `Unlinked. Still removing Clawtrate from ${SERVICE_NAMES[service]}.`,
  /** Over a waiting line, or how it ended, on a page that already has a link. */
  linkingName: "Linking a bot",
  /** The two presses in the browser, each by the name its own page gives it. */
  waitBrowser: {
    slack: "Press Allow in your browser, then Go back to Clawtrate.",
    discord: "Press Authorize in your browser, then Go back to Clawtrate.",
  },
  waitCommand: {
    slack: "Waiting for you to mention Clawtrate in Slack",
    discord: "Waiting for /clawtrate link in Discord",
  },
  ended: {
    cancelled: "Not linked. Nothing changed.",
    expired: `${EXPIRED.title}. ${EXPIRED.line}`,
    admin: "Not linked. Your Slack admin has to approve Clawtrate first.",
    refused: "Couldn't link. Nothing changed. You can try again.",
    unsure:
      "Couldn't link. The bot on your other computer may have stopped answering. Link this conversation again.",
  },
  /** For an end this app doesn't know, as a newer engine may send: something may be linked. */
  endedOther:
    "Clawtrate can't tell how this ended. Check whether the bot is listed here before you link it again.",
  expiredTitle: EXPIRED.title,
  expiredLine: EXPIRED.line,
  startAgain: "Start again",
  /** For a way back from the browser that nothing waits for, whether it ran out or was cancelled. */
  lateReturn:
    "That was too late, so nothing new was linked. To link a bot, start again here with Add app.",
  /**
   * For one that comes once the app started again: the engine still waits, and can't be answered.
   * `startAgain` stands beside it.
   */
  unfinished: {
    slack: "Adding Slack didn't finish.",
    discord: "Adding Discord didn't finish.",
  },
  unlinked: "Unlinked. Linking again starts over.",
  adminTitle: ADMIN,
  adminLine:
    "No link was made. Once they approve it, open Slack in Settings › Connections and press Add to Slack again.",
  noBots: (agents: string) =>
    `This works with Claude Code bots for now. Yours run on ${agents}. Make a bot on Claude Code, or choose a Claude Code subscription for one in Bot settings › Runs on.`,
  /** Every bot works on another computer than the engine's, `here` (`machineName`). */
  noBotsHere: (whose: string, here: string, service: ChatServiceName) =>
    `${whose}. Only bots that work on ${here} can answer in ${SERVICE_NAMES[service]}.`,
  oneWorksOn: (bot: string, computer: string) => `${bot} works on ${computer}`,
  allWorkOn: (computer: string | undefined) => `Your bots work on ${computer ?? "other computers"}`,
  /** Some work on another computer, and the others run on another agent. */
  noBotsFit: (here: string, service: ChatServiceName) =>
    `Only Claude Code bots that work on ${here} can answer in ${SERVICE_NAMES[service]} for now.`,
  noBotsNow: "None of your bots can be linked right now.",
  /** Under a bot's name: the agent it runs on, unless something else keeps it from being linked. */
  cannot: (agent: string | undefined) =>
    agent === undefined
      ? "Not available right now."
      : `Runs on ${agent}. Only Claude Code bots can answer here for now.`,
  cannotHere: (computer: string, here: string) =>
    `Works on ${computer}. Only bots on ${here} can answer here.`,
  /** The same of a bot that is linked, in place of `goesTo`. */
  cannotRuns: (bot: string, agent: string) =>
    `${bot} runs on ${agent}. Only Claude Code bots can answer here for now.`,
  cannotWorks: (bot: string, computer: string, here: string) =>
    `${bot} works on ${computer}. Only bots on ${here} can answer here.`,
  onlyTheirs: (by: string) => `Only ${by} can change it.`,
  pickLabel: (service: ChatServiceName) => `Which bot answers in ${SERVICE_NAMES[service]}`,
  answersNow: "answers now",
  canUse: (bot: string, direct: boolean) =>
    direct
      ? `${bot} answers from its memory and Knowledge.`
      : `${bot} answers from its memory and Knowledge, so an answer can hold something private. You see each one before you post it.`,
  letAnswerYou: (bot: string, service: ChatServiceName) =>
    `Let ${bot} answer you in ${SERVICE_NAMES[service]}?`,
  /** In a title, while no bot can be linked. */
  aBot: "a bot",
  /** In a channel by its name, or in either kind of place while the link is made. */
  letAnswerIn: (bot: string, place: string) => `Let ${bot} answer in ${place}?`,
  /** A channel with no name, by what the person did there. */
  whereMentioned: {
    slack: (time: string) => `the channel where you mentioned Clawtrate at ${time}`,
    discord: (time: string) => `the channel where you used /clawtrate link at ${time}`,
  },
  thisChannel: "this channel",
  commandTitle: {
    slack: "Mention Clawtrate in the channel",
    discord: "Use /clawtrate link in Discord",
  },
  commandLine: (bot: string) => `Type it in the channel where you want to ask ${bot}.`,
  /** The bot is chosen after, once the engine knows the channel. */
  mentionLine:
    "Write @Clawtrate in the channel you want to link. You choose the bot here before anything is linked.",
  /** Slack holds a mention in a channel the app isn't in, and passes it on once the app is added. */
  mentionAdd: "If Slack says Clawtrate isn't in the channel, press Add Them.",
  signedInAs: "Signed in to Discord as",
  signedIn: "Signed in as",
  wrongAccount: "Wrong account? Cancel, and switch accounts in your browser.",
  place: "Place",
  openIn: (service: ChatServiceName) => `Open in ${SERVICE_NAMES[service]}`,
  laterIgnored: "A later mention was ignored.",
  elsewhere:
    "This conversation is linked on another of your computers. If you link it here, the bot there stops answering.",
  linkHere: "Link here instead",
  linkedTitle: (bot: string) => `${bot} is linked`,
  linkedDirect: (bot: string, service: ChatServiceName) =>
    `Send Clawtrate a message in ${SERVICE_NAMES[service]} to ask ${bot}.`,
  /** In Discord by the command: a mention there is heard only where the app was added to the server. */
  linkedChannel: {
    slack: (bot: string, place: string | null) =>
      `Mention Clawtrate in ${place ?? "that channel"} to ask ${bot}.`,
    discord: (bot: string, place: string | null) =>
      `Use /ask ${place === null ? "there" : `in ${place}`} to ask ${bot}.`,
  },
  openService: (service: ChatServiceName) => `Open ${SERVICE_NAMES[service]}`,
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
export const askUseMeans = (bot: string, service: ChatServiceName): string[] => [
  SERVICE_WORDS.askFirst,
  ...SERVICE_WORDS.toolsMeans(bot, service).slice(1),
];

/** Where a page's links are: the Slack workspace, or the places in Discord, of any server. */
export function whereWords(links: readonly ServiceLink[], now = Date.now()): string {
  const [first] = links;
  if (first?.service === "slack") return first.workspace ?? SERVICE_WORDS.unnamedWorkspace;
  const places = links
    .filter((each) => !each.direct)
    .map((each) => `${placeName(each, now)}${inServer(each, links)}`);
  if (links.some((each) => each.direct)) places.unshift("Direct messages");
  else if (first?.place === null) places[0] = capital(places[0]!);
  return places.length > 2 ? `${places[0]} and ${places.length - 1} more` : places.join(" and ");
}

/** What the app knows of the engine's computer and of the others its bots work on. */
type Computers = Pick<ClawtrateState, "connection" | "workMachines">;
type Linked = Pick<Bot, "id" | "name" | "worksOn">;

/**
 * Why a bot can't be linked: the name of the agent it runs on, or of the other computer it works
 * on; neither for any other reason, one of a newer engine's too. Undefined when it can be.
 */
export function whyNot(
  state: ServiceLinksState,
  bot: Omit<Linked, "name">,
  { workMachines }: Pick<Computers, "workMachines"> = {},
): { agent?: string; computer?: string } | undefined {
  const why = state.cannotLink.find((each) => each.botId === bot.id)?.why;
  if (why === undefined) return undefined;
  const agent = ENGINE_AGENT_NAMES[why];
  if (agent !== undefined) return { agent };
  if (why !== "other" || bot.worksOn === undefined) return {};
  const machine = workMachines?.find((each) => each.id === bot.worksOn);
  return { computer: machine?.name ?? WORKS_ON_WORDS.elsewhere };
}

/** Why a bot can't be chosen, under its name; undefined when it can. */
export function cannotWords(state: ServiceLinksState, bot: Linked, computers: Computers) {
  const why = whyNot(state, bot, computers);
  return (
    why &&
    (why.computer === undefined
      ? SERVICE_WORDS.cannot(why.agent)
      : SERVICE_WORDS.cannotHere(why.computer, machineName(computers.connection)))
  );
}

/**
 * Where a link that stands goes, or why its bot can't answer there until something is changed. One
 * that only isn't ready, as while its folder can't be found, can be again by itself.
 */
export function goesLine(
  state: ServiceLinksState,
  { botId, by }: Pick<ServiceLink, "botId" | "by">,
  bot: Omit<Linked, "id">,
  computers: Computers,
): string {
  const why = whyNot(state, { ...bot, id: botId }, computers);
  const { name } = bot;
  const line =
    why?.agent !== undefined
      ? SERVICE_WORDS.cannotRuns(name, why.agent)
      : why?.computer !== undefined
        ? SERVICE_WORDS.cannotWorks(name, why.computer, machineName(computers.connection))
        : SERVICE_WORDS.goesTo(name);
  return by === null ? line : `${line} ${SERVICE_WORDS.onlyTheirs(by)}`;
}

export const servicesNamed = (services: readonly ChatServiceName[], last: "and" | "or"): string =>
  listed(
    services.map((service) => SERVICE_NAMES[service]),
    last,
  );

/** Why none can be added on a device that isn't the owner's. `here`: this one, when it can be marked. */
export const onceMarkedLine = (
  services: readonly ChatServiceName[],
  here: string | null,
  computer: string,
): string => {
  const named = servicesNamed(services, "or");
  return here === null
    ? `Only the owner can add ${named}. If that's you, use Clawtrate on ${computer}.`
    : `To add ${named}, mark ${here} as yours first.`;
};

/** Why no bot can be linked, or null when one can. */
export function noBotsLine(
  state: ServiceLinksState,
  bots: readonly Linked[],
  service: ChatServiceName,
  computers: Computers,
): string | null {
  const why = bots.map((bot) => whyNot(state, bot, computers));
  if (why.some((each) => each === undefined)) return null;
  const agents = new Set(why.flatMap((each) => each?.agent ?? []));
  const elsewhere = new Set(why.flatMap((each) => each?.computer ?? []));
  const known = why.every((each) => each?.agent !== undefined || each?.computer !== undefined);
  if (bots.length === 0 || !known) return SERVICE_WORDS.noBotsNow;
  const here = machineName(computers.connection);
  if (elsewhere.size === 0) return SERVICE_WORDS.noBots(listed([...agents], "and"));
  if (agents.size > 0) return SERVICE_WORDS.noBotsFit(here, service);
  const [computer] = elsewhere;
  return SERVICE_WORDS.noBotsHere(
    bots.length === 1
      ? SERVICE_WORDS.oneWorksOn(bots[0]!.name, computer!)
      : SERVICE_WORDS.allWorkOn(elsewhere.size === 1 ? computer : undefined),
    here,
    service,
  );
}

/** Why a bot no longer answers in a link's place. `cleanup` is the row's own line. */
export function troubleLine(link: ServiceLink, bot: string): string {
  const { service, trouble } = link;
  if (trouble === "cleanup") return SERVICE_WORDS.cleanup(service);
  return trouble !== null && Object.hasOwn(SERVICE_WORDS.trouble, trouble)
    ? SERVICE_WORDS.trouble[trouble](service, bot, link.by === null)
    : SERVICE_WORDS.troubleOther(bot);
}

/** What a workspace needs, on its row of the list. */
export const needsWords = (needs: keyof typeof SERVICE_WORDS.needs): string =>
  Object.hasOwn(SERVICE_WORDS.needs, needs) ? SERVICE_WORDS.needs[needs] : SERVICE_WORDS.needsOther;

/** Files, as true of every one of the person's own links that answers. */
export function filesWords(service: ChatServiceName, own: readonly Pick<ServiceLink, "use">[]) {
  if (!own.some((each) => each.use === "on"))
    return { name: SERVICE_WORDS.sendFilesName, line: SERVICE_WORDS.sendFilesLine };
  return {
    name: SERVICE_WORDS.filesName,
    line: own.every((each) => each.use === "on")
      ? SERVICE_WORDS.filesLine(service)
      : SERVICE_WORDS.filesDirectLine(service),
  };
}

/** A place as a sentence names it: a link's own, or one that is still to be linked. */
type Named = Pick<ServiceLinkPlace, "place" | "direct"> &
  Partial<Pick<ServiceLink, "by" | "linkedAt">>;

/** When a channel was linked: "at 10:10 PM", and with its day once that isn't today. */
export const linkedWhen = (at: number, now: number) =>
  daysAgo(at, now) === 0 ? `at ${clockTime(at)}` : `on ${listDay(at, now)} at ${clockTime(at)}`;

/** A channel whose name the service didn't give, in a sentence: a linked one by when it was. */
const unnamed = (link: Named, now: number) =>
  link.linkedAt === undefined
    ? "a channel"
    : `the channel ${link.by ?? "you"} linked ${linkedWhen(link.linkedAt, now)}`;

/** The place a link answers in, as its row's title: "#rota", or the person's conversation. */
export function placeTitle(link: ServiceLink, now = Date.now()): string {
  if (link.place !== null) return link.place;
  if (link.direct)
    return link.by === null
      ? "Your direct messages with Clawtrate"
      : `${link.by}'s direct messages with Clawtrate`;
  return capital(unnamed(link, now).replace(/^the /, ""));
}

/** The channel's server in Discord, only where that tells it from another of the same name beside it. */
function inServer(link: ServiceLink, beside: readonly ServiceLink[]): string {
  const { server } = serviceChannel(link, beside);
  return server ? ` in ${server}` : "";
}
/** What tells a place from another of the same name beside it, after that name: when it was linked. */
function linkedApart(link: ServiceLink, beside: readonly ServiceLink[], now: number): string {
  const title = placeTitle(link, now);
  const twin = beside.some((each) => each.id !== link.id && placeTitle(each, now) === title);
  // One the service gave no name for says so already.
  return twin && (link.direct || link.place !== null)
    ? `, linked ${linkedWhen(link.linkedAt, now)}`
    : "";
}

/** `placeTitle`, told from the others beside it: "#general in Bandsite", by its server or its time. */
export const placeTitleBeside = (
  link: ServiceLink,
  beside: readonly ServiceLink[],
  now = Date.now(),
): string => `${placeTitle(link, now)}${inServer(link, beside) || linkedApart(link, beside, now)}`;

/** `placeWords`, told from the others beside it. A server's name says by itself that it is Discord. */
export function placeWordsBeside(
  link: ServiceLink,
  beside: readonly ServiceLink[],
  withWorkspace = false,
  now = Date.now(),
): string {
  const server = inServer(link, beside);
  return server
    ? `${placeName(link, now)}${server}`
    : `${placeWords(link, withWorkspace)}${linkedApart(link, beside, now)}`;
}

/**
 * The place's name in a sentence that already says the service: "#rota", "the channel you linked at
 * 10:10 PM".
 */
export const placeName = (link: Named, now = Date.now()): string =>
  link.place ?? unnamed(link, now);

/**
 * The place in a sentence: "your Slack messages", "#rota in Discord". With a named workspace, as an
 * unlink names it: "your Slack messages in Harbour Press".
 */
export function placeWords(
  link: Named & Pick<ServiceLinkPlace, "service" | "workspace">,
  withWorkspace = false,
): string {
  if (link.direct) {
    const messages = `your ${SERVICE_NAMES[link.service]} messages`;
    return withWorkspace && link.workspace !== null ? `${messages} in ${link.workspace}` : messages;
  }
  return `${placeName(link)} in ${SERVICE_NAMES[link.service]}`;
}

/** What is said once a move is made. */
export function movedWords(
  link: ServiceLink,
  beside: readonly ServiceLink[],
  from: string,
  to: string,
): string {
  if (link.direct)
    return `Your ${SERVICE_NAMES[link.service]} messages now go to ${to}, not ${from}.`;
  const server = inServer(link, beside);
  const where = server ? `${placeName(link)}${server}` : placeWords(link);
  return `${link.place === null ? capital(where) : where} now goes to ${to}, not ${from}.`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The engine's refusals that say no more than the note, the row or the card of an ended linking. */
const OVER = ["Nothing was linked.", "This can't be finished any more. Start again."];
export const onlySaysOver = (refusal: string): boolean => OVER.includes(refusal);

/** The note a row keeps once linking ended with nothing linked. */
export function endedNote(linking: ServiceLinking | null, service: ChatServiceName): string | null {
  if (linking?.step !== "ended" || linking.service !== service) return null;
  if (linking.why === "outdated") return SERVICE_WORDS.needs.outdated;
  return Object.hasOwn(SERVICE_WORDS.ended, linking.why)
    ? SERVICE_WORDS.ended[linking.why]
    : SERVICE_WORDS.endedOther;
}
