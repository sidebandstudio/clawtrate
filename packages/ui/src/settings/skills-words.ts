// What Settings › Skills says.
import type { WaitingSkill } from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";

const one = (names: string, count: number, single: string, several: string) =>
  `${names} ${count === 1 ? single : `each ${several}`}`;
const their = (count: number) => (count === 1 ? "its" : "their");
/** Shared copies stay in place while any run of that bot is using the folder. */
const fromNext = (kind: "own" | "shared" = "shared") =>
  kind === "own" ? "from its next run" : "from the next run that starts on its own";
/** At the start of a line: "the shared one" is "The shared one". */
export const capital = (words: string) => words.slice(0, 1).toUpperCase() + words.slice(1);

/**
 * Why one of a bot's own skills is still in its archive, as the engine says it, and what that means
 * for a newer one of the name, where the bot's program can't see it.
 */
export const waitingLine = ({ why, unseenBy }: WaitingSkill) => {
  const program = unseenBy && ENGINE_AGENT_NAMES[unseenBy];
  return program ? `${why} ${program} doesn't see the newer skill now.` : why;
};
/** The same where the skill `shown` is what a person looks at, so another name is said first. */
export const waitingBeside = (skill: WaitingSkill, shown: string) =>
  skill.name === undefined || skill.name === shown
    ? waitingLine(skill)
    : `${skill.name}: ${waitingLine(skill)}`;

export const SKILLS_WORDS = {
  loading: "Loading skills…",
  /** One of a bot's own whose name isn't said to this person. */
  ownUnnamed: "One of its own skills",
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
  nextRun: "Used from the next run that starts on its own.",
  offNextRun: "Off from the next run that starts on its own.",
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
  turnedOn: (bot: string) => `On for ${bot} ${fromNext()}`,
  turnedOff: (bot: string) => `Off for ${bot} ${fromNext()}`,
  offChanged: (name: string, bot: string) =>
    `${name} is off for ${bot} ${fromNext()}. Its changes go to its archive then.`,

  which: (name: string, bot: string) => `Which ${name} should ${bot} use?`,
  whichText: (bot: string, other: string) =>
    `${bot} has its own, and a bot has one skill of each name. If it uses ${other}, its own goes to its archive.`,
  others: (bot: string) => `${bot}'s`,
  takeOf: (other: string) => `Use ${other}`,
  keep: (bot: string) => `Keep ${bot}'s own`,
  kept: (bot: string, name: string) => `${bot} keeps its own ${name}`,
  uses: (bot: string, other: string) =>
    `${bot} uses ${other} ${fromNext()}. Its own goes to its archive.`,

  changedItself: (bot: string) => `${bot} changed this for itself`,
  see: "See what's different",
  different: "What's different",
  comparing: "Comparing…",
  cantOpen: "This device can't open a bot's files, so it can't show what's different.",
  followsAgain: (bot: string) =>
    `${bot} follows the shared one ${fromNext()}. Its own goes to its archive.`,
  useEvery: "Use for every bot",
  everyFoot: (names: string, count: number, bot: string, script: boolean) =>
    `Use it for every bot, and ${one(names, count, "follows", "follow")} ${bot}'s${script ? ", with the changed script," : ""} ${fromNext()}.`,
  noOther: "No other bot is on this skill.",
  usesNow: (names: string, count: number, bot: string) =>
    count === 0
      ? "This is the shared one now."
      : `${one(names, count, "follows", "follow")} ${bot}'s ${fromNext()}.`,
  clashFoot: (bot: string, other: string) =>
    `If ${bot} uses ${other}, its own goes to its archive.`,
  settings: "Its other settings",
  onlyIn: (side: string) => `Only in ${side}.`,
  runsOnlyIn: (side: string) => `Only ${side} can run it.`,
  cantShow: "It can't be shown here.",
  numbersToo: "List numbers and spacing differ too.",
  numbersOnly: "Only list numbers and spacing differ.",
  nothing: "Nothing differs.",
  sameWords: "The words are the same. Only the spacing differs.",
  tooMuch: "Too much of it differs to show line by line.",

  join: "Join them",
  joinOf: (name: string, names: string) => `Join ${name} on ${names}`,
  joined: (name: string, names: string) => `${names} follow one ${name} now.`,

  delete: "Delete skill",
  deleteAsk: (name: string) => `Delete ${name}?`,
  deleteIt: "Delete",
  stops: (names: string, count: number, kind: "own" | "shared" = "shared") =>
    count === 0
      ? "No bot uses it."
      : `${one(names, count, "stops", "stop")} using it ${fromNext(kind)}.`,
  canUndo: "You can undo this.",
  /** Of a bot's own: only a shared one is kept under Deleted, so its Undo is there just after. */
  canUndoOwn: (bot: string) => `It goes to ${bot}'s archive. You can undo this right after.`,
  changesGo: (names: string, count: number) =>
    `${names}'s own changes go to ${their(count)} archive${count === 1 ? "" : "s"}.`,
  deletedNow: (name: string) => `Deleted ${name}.`,
  keptOther: (name: string) => `Removed this copy of ${name}. The other copy is still in place.`,
  deleted: "Deleted",
  keptFor: "Kept for up to 30 days.",
  wasOn: (names: string) => (names === "" ? "Not on a bot here." : `Was on ${names}`),
  nameTaken: (name: string) =>
    `There's another shared skill named ${name} now. Delete that one first.`,
  bringBack: "Bring back",
  bringBackOf: (name: string) => `Bring back ${name}`,
  isBack: (name: string, names: string) =>
    names === "" ? `${name} is back.` : `${name} is back on ${names}.`,

  openSkills: (bot: string) => `Open ${bot}'s skills`,
  undo: "Undo",
  undone: "Undone",
  told: "What just changed",

  says: "What it says",
  edit: "Edit",
  when: "When to use it",
  whenHint: "What it does and when to use it",
  description: "Description",
  instructions: "Instructions",
  remove: "Remove",
  removed: (skill: string, bot: string) => `Removed ${skill}. It's in ${bot}'s archive.`,
  botOnly: (bot: string, agent: string) =>
    `${bot} wrote this skill where ${agent} keeps skills, so only ${bot} changes it.`,
  file: (path: string, runs: boolean) => (runs ? `${path}, a script it can run` : path),
  follow: (names: string, count: number, kind: "own" | "shared" = "shared") =>
    `${one(names, count, "follows", "follow")} this ${fromNext(kind)}.`,
  followsNone: "No bot follows this one.",
  keepOwn: (names: string, count: number) =>
    `${names} ${count === 1 ? "keeps its" : "keep their"} own.`,
  changedSince: "This skill changed since you began. It says this now:",
  anotherSince: "Another skill has this name now. It says this:",
  overIt: "Saving puts your text in its place.",
  cancel: "Cancel",
  save: "Save",
  saved: (names: string, count: number, kind: "own" | "shared" = "shared") =>
    count === 0
      ? "Saved."
      : `Saved. ${one(names, count, "follows", "follow")} it ${fromNext(kind)}.`,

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
