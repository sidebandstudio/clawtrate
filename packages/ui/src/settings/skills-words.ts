// What Settings › Skills says.
const one = (names: string, count: number, single: string, several: string) =>
  `${names} ${count === 1 ? single : several}`;
const their = (count: number) => (count === 1 ? "its" : "their");

export const SKILLS_WORDS = {
  loading: "Loading skills…",
  again: "Try again",
  find: "Find a skill",
  findHint: "Find a skill or a bot",
  notFound: "No skill or bot with that name.",
  notFoundHere: "No skill with that name.",
  none: "No skills yet. Write one here, or ask a bot to write down how it did something.",
  lead: "Open a skill and turn on another bot. Both then follow one text, and you change it in one place.",
  shared: "Shared",
  own: "Each bot's own",
  on: (names: string) => (names === "" ? "Not on any bot" : `On ${names}`),
  changed: (names: string, count: number) =>
    `${names} changed ${count === 1 ? "its" : "their"} own`,
  whose: (bot: string) => `${bot}'s own`,
  alike: (names: string) => `${names} have the same one, every file alike.`,
  differs: (whose: string) => `Not the same as ${whose}.`,
  theShared: "the shared one",
  gone: (name: string) => `${name} isn't here any more.`,

  onBots: "On these bots",
  away: "Works on another computer, where shared skills don't reach yet.",
  follows: "Follows its own changes.",
  nextRun: "From its next run",
  offNextRun: "Off from its next run",
  hasSame: "Has the same one.",
  hasOwn: (name: string) => `Has its own ${name}.`,
  itsOwn: "Its own",
  isOn: "On",
  isOff: "Off",
  followOne: "They follow one text. A change here reaches all of them.",
  followNext: "Turn on another bot and both follow this text.",
  followFirst: "Turn on a bot and it follows this text.",
  reaches: (names: string) => `A change here reaches ${names}.`,
  noneFollows: "No bot follows the shared text now.",
  editFirst: "Save or cancel your change before you turn on another bot.",
  onlyIts: (bot: string) => `${bot} keeps this one where only it changes it.`,
  turnedOn: (bot: string) => `On for ${bot} from its next run`,
  turnedOff: (bot: string) => `Off for ${bot} from its next run`,
  offChanged: (name: string, bot: string) =>
    `${name} is off for ${bot}. Its changes go to its archive at its next run.`,

  openSkills: (bot: string) => `Open ${bot}'s skills`,
  undo: "Undo",
  undone: "Undone",
  told: "What just changed",

  says: "What it says",
  edit: "Edit",
  when: "When to use it",
  whenHint: "What it does and when to use it",
  instructions: "Instructions",
  file: (path: string, runs: boolean) => (runs ? `${path}, a script it can run` : path),
  follow: (names: string, count: number) =>
    `${one(names, count, "follows", "follow")} this from ${their(count)} next run.`,
  followsNone: "No bot follows this one.",
  keepOwn: (names: string, count: number) =>
    `${names} ${count === 1 ? "keeps its" : "keep their"} own.`,
  changedSince: "This skill changed since you began. It says this now:",
  overIt: "Saving puts your text in its place.",
  cancel: "Cancel",
  save: "Save",
  saved: (names: string, count: number) =>
    count === 0
      ? "Saved."
      : `Saved. ${one(names, count, "follows", "follow")} it from ${their(count)} next run.`,

  fresh: "New skill",
  add: "Add skill",
  name: "Name",
  nameHint: "tide-table",
  badName:
    "A skill's name starts with a letter or digit and has only letters, digits, dots, dashes and underscores.",
  taken: (name: string) => `There's already a skill called ${name}.`,
  nextBots: "Next you pick its bots.",
  followsNext: (bot: string) => `${bot} follows it from its next run.`,
  added: (name: string) => `Added ${name}`,
};
