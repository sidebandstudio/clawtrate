// The words for what people changed of what a bot goes by: the line in the owner's chat, the grey
// line under each changed thing in the bot's Settings, and who else may change it, over its
// switches in Settings › Connections. Pure, so the phone can take them too.
import {
  nameInWords,
  type BotChange,
  type BotChangedPart,
  type BotChanger,
  type BotChangesSaid,
  type EngineLine,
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
      return [
        each.count === undefined
          ? `${what} ${nameInWords(each.name ?? "")}`
          : `${each.count} ${what}s`,
      ];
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

/** The same where it starts a sentence. */
const partsStart = (bot: string, { changes, more }: Pick<BotChangesSaid, "changes" | "more">) =>
  partsWords(bot, changes, more).replace(/^what /, "What ");

/** "was" or "were", as what `partsWords` names asks for. */
function wereWord({ changes, more }: Pick<BotChangesSaid, "changes" | "more">): "was" | "were" {
  const named = changes.filter(({ what }) => what !== "allowed");
  const several = named.length > 0 && thingsIn({ changes, more }) > 1;
  const plural = named.some(({ what }) => what === "instructions" || what === "rules");
  return several || plural ? "were" : "was";
}

/** By name up to two, else how many; undefined when nobody is known. */
const whose = ({ people, others }: Pick<BotChangesSaid, "people" | "others">): string | undefined =>
  people.length === 0
    ? undefined
    : listed(others > 0 ? [`${people.length + others} people`] : people);

/**
 * What changed during runs, and who started those: never that they changed it, as that isn't known.
 * "Otto's instructions changed during a run that Kit started."
 */
function runsWords(runs: BotChangesSaid, bot: string): string {
  const { people, others, unknown, since, at } = runs;
  const one = since === at && people.length + (unknown ? 1 : 0) < 2;
  const who = whose(runs);
  const during = `${foundWords(runs, bot)} during ${one ? "a run" : "runs"}`;
  if (who === undefined) return `${during}.`;
  if (!unknown) return `${during} that ${who} started.`;
  // Each of them started one of their own.
  const least = people.length === 1 ? "one" : people.length + others;
  return `${during}, at least ${least} of them started by ${who}.`;
}

/** What was found changed, or gone, with nobody known to have done it. */
function foundWords({ changes, more }: BotChangesSaid, bot: string): string {
  const [only] = changes;
  const did =
    thingsIn({ changes, more }) === 1 && only?.removed && only.name !== undefined
      ? "was removed"
      : "changed";
  return `${partsStart(bot, { changes, more })} ${did}`;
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
 * instructions and 2 skills since Monday." Where nobody is known no line says "someone": "Otto's
 * instructions were changed from Ana's iPhone on Monday."
 */
function madeWords(line: BotChangesSaid, bot: string, now: number): string {
  const { people, unknown, more } = line;
  const some = whose(line);
  // Only when all of it is known to be theirs.
  const who = unknown ? undefined : some;
  const from = line.device === undefined ? "" : ` from ${line.device}`;
  const least = unknown && some !== undefined ? `, at least once by ${some}` : "";
  const asking = line.changes.some(({ what }) => what === "asking");
  const changes = line.changes.filter(({ what }) => what !== "asking");
  const count = thingsIn({ changes, more });
  const last = onDay(line.at, now);
  if (count === 0)
    return who === undefined
      ? `${ASK_FIRST_LABEL} was turned off for ${bot}${from} ${last}${least}.`
      : `${who} turned off ${ASK_FIRST_LABEL} for ${bot} ${last}.`;
  const also = asking ? ` ${ASK_FIRST_LABEL} was turned off too.` : "";
  const parts = partsWords(bot, changes, more);
  const were = `${partsStart(bot, { changes, more })} ${wereWord({ changes, more })}`;
  // One thing one person did is said on its day; more of either since the first, and so is what a
  // bot came to remember over several days.
  const over =
    line.changes[0]?.what === "memory" && changedDay(line.since, now) !== changedDay(line.at, now);
  if (count === 1 && !over && people.length + (unknown ? 1 : 0) < 2) {
    const [only] = changes;
    const gone = only?.removed && only.name !== undefined;
    if (who !== undefined) return `${who} ${gone ? "removed" : "changed"} ${parts} ${last}.${also}`;
    // "Removed from Ana's iPhone" would say it had been on the iPhone.
    return `${were} ${gone ? "removed" : `changed${from}`} ${last}.${also}`;
  }
  const first = changedDay(line.since, now);
  const when = first === "today" ? first : `since ${first}`;
  if (who === undefined) return `${were} changed${from} ${when}${least}.${also}`;
  if (first === "today") return `${who} changed ${parts} today.${also}`;
  return `${who} ${people.length > 1 ? "have" : "has"} changed ${parts} ${when}.${also}`;
}

/** Who made a change, as the bot's Settings names them; undefined when that isn't known. */
const whoOf = ({ by }: BotChange, start = false): string | undefined =>
  by?.you ? (start ? "You" : "you") : by?.name;

/** For a change only known to have come during a run: "during a run that Kit started". */
const duringRun = ({ by }: NonNullable<BotChange["run"]>): string => {
  const who = by?.you ? "you" : by?.name;
  return `during a run${who === undefined ? "" : ` that ${who} started`}`;
};

/**
 * Under a changed thing in the bot's Settings: "Changed by Kit, Monday", or "Changed during a run
 * that Kit started, Monday" or "Changed outside its runs, Monday" when who made it isn't known, else
 * "Changed from Ana's iPhone, Monday" or "Changed on Monday".
 */
export function changedByWords(change: BotChange, now: number): string {
  const { run, outside, device, at } = change;
  const who = whoOf(change);
  const how = outside
    ? "outside its runs"
    : run
      ? duringRun(run)
      : who !== undefined
        ? `by ${who}`
        : device !== undefined && `from ${device}`;
  return how ? `Changed ${how}, ${changedDay(at, now)}` : `Changed ${onDay(at, now)}`;
}

/**
 * Under a list, for one of its things that is gone: "Kit removed Invoices, Monday", or "Invoices was
 * removed during a run that Kit started, Monday", or "Invoices was removed on Monday".
 */
export function removedByWords(change: BotChange, now: number): string {
  const { run, at } = change;
  const name = nameInWords(change.name ?? "");
  const day = changedDay(at, now);
  if (run) return `${name} was removed ${duringRun(run)}, ${day}`;
  const who = whoOf(change, true);
  return who === undefined
    ? `${name} was removed ${onDay(at, now)}`
    : `${who} removed ${name}, ${day}`;
}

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
