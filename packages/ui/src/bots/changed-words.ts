// The words for what people changed of what a bot goes by: the line in the owner's chat, the grey
// line under each changed thing in the bot's Settings, and who else may change it, over its
// switches in Settings › Connections. Pure, so the phone can take them too.
import type {
  BotChange,
  BotChangedPart,
  BotChanger,
  BotChangesSaid,
  EngineLine,
} from "@clawtrate/core";
import { ASK_FIRST_LABEL } from "./words.ts";

type ChangedLine = Extract<EngineLine, { kind: "bot-changed" }>;

const DAY = 86_400_000;
const midday = (at: number) => new Date(at).setHours(12, 0, 0, 0);

/** The day of a change, as a sentence names it: "today", "yesterday", "Monday", then "Dec 8". */
export function changedDay(at: number, now: number): string {
  const days = Math.round((midday(now) - midday(at)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return new Date(at).toLocaleDateString(
    "en-US",
    days < 7 ? { weekday: "long" } : { month: "short", day: "numeric" },
  );
}

const onDay = (at: number, now: number): string => {
  const day = changedDay(at, now);
  return day === "today" || day === "yesterday" ? day : `on ${day}`;
};

const listed = (each: readonly string[]): string =>
  each.length < 2 ? (each[0] ?? "") : `${each.slice(0, -1).join(", ")} and ${each.at(-1)}`;

const ALLOWED = "may do without asking";

/** How many things changed. */
export const thingsIn = ({ changes, more }: Pick<BotChangesSaid, "changes" | "more">): number =>
  changes.reduce((sum, { count = 1 }) => sum + count, more);

/** What changed of `bot`, in a fixed order: each thing once, its skills and its files counted. */
function partsWords(bot: string, changes: BotChangesSaid["changes"], more: number): string {
  const named = (what: BotChangedPart["what"]) => changes.filter((each) => each.what === what);
  const parts = [
    ...(["instructions", "job", "memory", "rules"] as const).filter((what) => named(what).length),
    ...(["skill", "file"] as const).flatMap((what) => {
      const [each] = named(what);
      if (each === undefined) return [];
      return [each.count === undefined ? `${what} ${each.name ?? ""}` : `${each.count} ${what}s`];
    }),
  ];
  const allowed = named("allowed").length > 0;
  // Nothing this app has a name for: only the bot is named.
  if (parts.length === 0) return allowed ? `what ${bot} ${ALLOWED}` : bot;
  return `${bot}'s ${listed([
    ...parts,
    ...(more > 0 ? [`${more} more thing${more === 1 ? "" : "s"}`] : []),
    ...(allowed ? [`what it ${ALLOWED}`] : []),
  ])}`;
}

/** Whose they are, by name up to two; undefined when nobody is known. */
const whose = ({ people, others, unknown }: BotChangesSaid): string | undefined => {
  const named = others > 0 ? [`${people.length + others} people`] : people;
  return named.length === 0
    ? undefined
    : listed([...named, ...(unknown ? ["someone unknown"] : [])]);
};

/**
 * What changed during runs, and who started those: never that they changed it, as that isn't known.
 * "Otto's instructions changed during a run that Kit started."
 */
function runsWords(runs: BotChangesSaid, bot: string): string {
  const { people, unknown, since, at } = runs;
  const one = since === at && people.length + (unknown ? 1 : 0) < 2;
  const who = whose(runs);
  return `${foundWords(runs, bot)} during ${one ? "a run" : "runs"}${who ? ` that ${who} started` : ""}.`;
}

/** What was found changed, or gone, with nobody known to have done it. */
function foundWords({ changes, more }: BotChangesSaid, bot: string): string {
  const [only] = changes;
  const did =
    thingsIn({ changes, more }) === 1 && only?.removed && only.name !== undefined
      ? "was removed"
      : "changed";
  return `${partsWords(bot, changes, more).replace(/^what /, "What ")} ${did}`;
}

/**
 * What the owner's chat says once of the bot `bot`: what others changed of it, then what changed
 * during the runs others started; or what changed outside its runs.
 */
export const botChangedWords = (line: ChangedLine, bot: string, now: number): string =>
  line.outside
    ? `${foundWords(line, bot)} outside its runs.`
    : [
        ...(line.runs === undefined || thingsIn(line) > 0 ? [madeWords(line, bot, now)] : []),
        ...(line.runs === undefined ? [] : [runsWords(line.runs, bot)]),
      ].join(" ");

/**
 * What others changed: "Kit changed Otto's instructions on Monday.", "Kit has changed Otto's
 * instructions and 2 skills since Monday."
 */
function madeWords(line: BotChangesSaid, bot: string, now: number): string {
  const { people, unknown, more } = line;
  const who = whose(line) ?? "Someone";
  const asking = line.changes.some(({ what }) => what === "asking");
  const changes = line.changes.filter(({ what }) => what !== "asking");
  const count = thingsIn({ changes, more });
  const last = onDay(line.at, now);
  if (count === 0) return `${who} turned off ${ASK_FIRST_LABEL} for ${bot} ${last}.`;
  const also = asking ? ` ${ASK_FIRST_LABEL} was turned off too.` : "";
  const parts = partsWords(bot, changes, more);
  // One thing one person did is said on its day; more of either since the first, and so is what a
  // bot came to remember over several days.
  const over =
    line.changes[0]?.what === "memory" && changedDay(line.since, now) !== changedDay(line.at, now);
  if (count === 1 && !over && people.length + (unknown ? 1 : 0) < 2) {
    const [only] = changes;
    const did = only?.removed && only.name !== undefined ? "removed" : "changed";
    return `${who} ${did} ${parts} ${last}.${also}`;
  }
  const first = changedDay(line.since, now);
  if (first === "today") return `${who} changed ${parts} today.${also}`;
  const have = people.length + (unknown ? 1 : 0) > 1 ? "have" : "has";
  return `${who} ${have} changed ${parts} since ${first}.${also}`;
}

/** Who made a change, as the bot's Settings names them. */
const whoOf = ({ by }: BotChange, start = false) =>
  by?.you ? (start ? "You" : "you") : (by?.name ?? (start ? "Someone" : "someone"));

/** For a change only known to have come during a run: "during a run that Kit started". */
const duringRun = ({ by }: NonNullable<BotChange["run"]>): string => {
  const who = by?.you ? "you" : by?.name;
  return `during a run${who === undefined ? "" : ` that ${who} started`}`;
};

/**
 * Under a changed thing in the bot's Settings: "Changed by Kit, Monday", or "Changed during a run
 * that Kit started, Monday" or "Changed outside its runs, Monday" when who made it isn't known.
 */
export function changedByWords(change: BotChange, now: number): string {
  const how = change.run ? duringRun(change.run) : `by ${whoOf(change)}`;
  return `Changed ${change.outside ? "outside its runs" : how}, ${changedDay(change.at, now)}`;
}

/**
 * Under a list, for one of its things that is gone: "Kit removed Invoices, Monday", or "Invoices was
 * removed during a run that Kit started, Monday".
 */
export const removedByWords = (change: BotChange, now: number): string =>
  `${
    change.run
      ? `${change.name} was removed ${duringRun(change.run)}`
      : `${whoOf(change, true)} removed ${change.name}`
  }, ${changedDay(change.at, now)}`;

/** Who else can change the bot, over its switches in Settings › Connections; null when nobody can. */
export function changersLine(changers: readonly BotChanger[], bot: string): string | null {
  const said = (["owner", "manager"] as const).flatMap((role) => {
    const names = changers.filter((each) => each.role === role).map(({ name }) => name);
    const word = role === "owner" ? "Owner" : "Manager";
    if (names.length === 0) return [];
    if (names.length > 2) return [`${names.length} ${word}s can change ${bot}.`];
    return names.length === 1
      ? [`${names[0]} is ${role === "owner" ? "an" : "a"} ${word} and can change ${bot}.`]
      : [`${listed(names)} are ${word}s and can change ${bot}.`];
  });
  return said.length === 0 ? null : said.join(" ");
}
