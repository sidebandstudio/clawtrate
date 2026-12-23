// Every sentence the service itself says in Slack or Discord, and on its own pages. A bot's words
// never come from here, and none of these holds a word of anyone's message. `bot` is the name the
// linking person gave the bot.
export const LINES = {
  working: (bot: string) => `${bot} is working on it.`,
  waiting: (bot: string) => `${bot} is waiting for you in Clawtrate.`,
  unreachable: (bot: string) =>
    `${bot}'s computer can't be reached right now, so this won't run. Try again when it's awake.`,
  gone: (bot: string) => `${bot} isn't in Clawtrate any more. Link another bot there.`,
  busy: (bot: string) => `${bot} has too much to do right now, so this won't run. Try again soon.`,
  refused: (bot: string) => `${bot} can't take this. Look in Clawtrate to see why.`,
  settled: () => "This was already settled.",
  today: () => "You've reached today's limit. Try again tomorrow.",
  full: (service: "Slack" | "Discord") =>
    `Clawtrate has reached its limit in ${service} for today. Your bot still answers in Clawtrate.`,
  notLinked: () => "No bot of yours is linked here. You can link one in Clawtrate, in Settings.",
  chosen: () => "Go back to Clawtrate to finish linking this channel.",
  /** The same where a bot of theirs is already: what they wrote there went to none. */
  chosenLinked: () =>
    "Go back to Clawtrate to finish linking this channel. Your message wasn't sent to a bot. If you finish, this bot replaces the one linked here.",
  chosenElsewhere: () => "You're already linking another channel. Finish or cancel that first.",
  onlyYou: () => "Only you can see this.",
  post: () => "Post",
  dont: () => "Don't post",
  "new-chat": () => "Start a new chat",
  see: () => "See it",
  stop: () => "Stop",
  notYours: () => "This is for the person who asked.",
  threadName: () => "Clawtrate",
  // In a Discord server everyone reads these, so they say nothing of the bot, its work or the
  // reason. `person` stands for their Discord name.
  serverWorking: () => "Working on it",
  ready: (person: string) => `The answer is ready. Only ${person} can look at it first.`,
  noAnswer: () => "No answer was posted.",
  serverWaiting: (person: string) => `This waits for ${person} in Clawtrate.`,
  serverNot: (person: string) => `This won't run. ${person} can see why in Clawtrate.`,
  serverCouldnt: () => "Clawtrate couldn't answer this.",
  serverNotLinked: (person: string) =>
    `No bot of yours is linked here, ${person}. You can link one in Clawtrate, in Settings.`,
  serverNewChat: () => "New chat. Ask again here.",
  noThread: () => "Clawtrate can't open a thread here. Someone who runs this server can allow it.",
} as const;

export const PAGES = {
  back: {
    title: "Go back to Clawtrate",
    text: "Clawtrate finishes the rest.",
    button: "Go back to Clawtrate",
  },
  admin: {
    title: "Your Slack admin has to approve Clawtrate first",
    text: "Nothing was linked. Start again in Clawtrate once they approve it.",
    button: "Go back to Clawtrate",
  },
  refused: {
    title: "Nothing was linked",
    text: "You can start again in Clawtrate whenever you like.",
  },
  over: {
    title: "This link can't be used any more",
    text: "Each link works once, for ten minutes, in the browser that opened it. Start again in Clawtrate.",
  },
} as const;
