import {
  computerOn,
  loopbackHost,
  type Bot,
  type BotHome,
  type ConnectionState,
} from "@clawtrate/core";
import { BOTS_COMPUTER } from "./bots-computer.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let asked = -1;
let zone = "";
/** This device's time zone, asked once a minute: asking makes a formatter too. */
function deviceZone(): string {
  const minute = Math.floor(Date.now() / MINUTE);
  if (minute !== asked) {
    asked = minute;
    zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  return zone;
}

// Reuse the formatters across rows. Constructing one for every timestamp
// takes longer than drawing the messages in a large conversation.
// Each keeps the zone it was made in, so a device that travels needs new ones.
function dateFormat(options: Intl.DateTimeFormatOptions) {
  let formatter: Intl.DateTimeFormat | undefined;
  let madeIn = "";
  return (timestamp: number) => {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return date.toString();
    if (!formatter || madeIn !== deviceZone()) {
      madeIn = deviceZone();
      formatter = new Intl.DateTimeFormat(undefined, options);
    }
    return formatter.format(date);
  };
}

const weekday = dateFormat({ weekday: "short" });
export const dayOfMonth = dateFormat({ month: "short", day: "numeric" });
const stampDay = dateFormat({ weekday: "short", month: "short", day: "numeric" });
const stampDayAndYear = dateFormat({
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const clock = dateFormat({ hour: "numeric", minute: "2-digit" });
export const clockWithSeconds = dateFormat({
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
const longDayFormat = dateFormat({ weekday: "long", month: "short", day: "numeric" });
const dateAndTime = dateFormat({
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const dateYearAndTime = dateFormat({
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const dateAndSecond = dateFormat({
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function dayIndex(timestamp: number): number {
  const date = new Date(timestamp);
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY);
}

/** In January "Dec 28" can only be last week's; "Jan 12" needs its year. */
const yearGoesUnsaid = (timestamp: number, now: number) =>
  Math.abs(daysAgo(timestamp, now)) < 183 ||
  new Date(timestamp).getFullYear() === new Date(now).getFullYear();

/** Whole calendar days between a time and now, in the viewer's time zone. */
export function daysAgo(timestamp: number, now = Date.now()): number {
  return dayIndex(now) - dayIndex(timestamp);
}

/**
 * A calendar time for lists and activity descriptions: today as "5:36 PM", then "Yesterday", a weekday
 * within the week, and "Nov 9" after that, with its year once that could be taken for this one.
 */
export function rowTime(timestamp: number | null, now = Date.now()): string {
  if (timestamp === null) return "";
  const days = daysAgo(timestamp, now);
  if (days <= 0) return clockTime(timestamp);
  if (days === 1) return "Yesterday";
  if (days < 7) return weekday(timestamp);
  return yearGoesUnsaid(timestamp, now) ? dayOfMonth(timestamp) : dayAndYear(timestamp);
}

/** A stamp between messages: "Today 5:36 PM", "Yesterday 9:02 AM", "Mon, Nov 9 2:14 PM", "Mon, Jan 12, 2026 9:00 AM". */
export function stampTime(timestamp: number, now = Date.now()): string {
  const days = daysAgo(timestamp, now);
  if (days <= 0) return `Today ${clockTime(timestamp)}`;
  if (days === 1) return `Yesterday ${clockTime(timestamp)}`;
  const day = yearGoesUnsaid(timestamp, now) ? stampDay(timestamp) : stampDayAndYear(timestamp);
  return `${day} ${clockTime(timestamp)}`;
}

/** A day as a brief's head names it: "Thursday, Dec 17". */
export function longDay(timestamp: number): string {
  return longDayFormat(timestamp);
}

/** The same day with no weekday, as a brief's head names it at phone width: "Dec 17". */
export function shortDay(timestamp: number): string {
  return dayOfMonth(timestamp);
}

const dayAndYear = dateFormat({ month: "short", day: "numeric", year: "numeric" });

/** A day in a list that may go back years: "Dec 17", and "Dec 17, 2025" in another year. */
export function listDay(timestamp: number, now = Date.now()): string {
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear();
  return sameYear ? dayOfMonth(timestamp) : dayAndYear(timestamp);
}

export function clockTime(timestamp: number | null): string {
  return timestamp === null ? "" : clock(timestamp);
}

export function fullDate(timestamp: number | null, now = Date.now()): string {
  if (timestamp === null) return "";
  return yearGoesUnsaid(timestamp, now) ? dateAndTime(timestamp) : dateYearAndTime(timestamp);
}

/** `fullDate` to the second: "Dec 17, 5:36:09 PM". */
export function exactDate(timestamp: number | null): string {
  return timestamp === null ? "" : dateAndSecond(timestamp);
}

/**
 * On the engine, the machine its bots live on, as a sentence names it: "this Mac" or "this PC" for
 * the engine's own owner, the machine's name to a paired app, and "your computer" when it isn't
 * told (`connection.computer`). `start`: at the head of a sentence, "This Mac", "Your computer".
 */
export function machineName(connection: { computer?: string | undefined }, start = false): string {
  const name =
    connection.computer === undefined || connection.computer === "this computer"
      ? "your computer"
      : connection.computer;
  return start ? atStart(name) : name;
}

/**
 * This computer as Settings › Computers names it: "this Mac", "this PC"; by the host's
 * platform while its engine hasn't said, which the host passes on as "this computer".
 */
export const hereOf = (connection: ConnectionState, platform?: string): string => {
  const said = connection.otherComputer?.here ?? connection.computer;
  return said === undefined || said === "this computer" ? computerOn(platform) : said;
};

/** The computer as the sidebar names it, including the local fallback. */
export const computerLabel = (computer: string | undefined): string =>
  atStart(computer ?? "this computer");

/**
 * A machine's name at the head of a sentence: "This Mac", "Your computer". Only the app's own names
 * change, whole: any other may be one a person gave ("this old Mac").
 */
export const atStart = (name: string): string =>
  /^(this (Mac|PC|computer|iPhone)|your computer|the computer it runs on)$/.test(name)
    ? name[0]!.toUpperCase() + name.slice(1)
    : name;

/**
 * A computer's name where it stands alone or begins a sentence: "This Mac" for this computer;
 * another's as it is, for a person may have given it. Inside a sentence: `homeInside`.
 */
export const homeLabel = (home: Pick<BotHome, "kind" | "name">): string =>
  home.kind === "here" ? atStart(home.name) : home.name;

/** Text a person wrote, ended as a sentence: its own final mark kept, else a period added. */
export const sentence = (text: string): string => (/[.!?…。！？]$/u.test(text) ? text : `${text}.`);

/** Names joined as a person says them: "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Names with a comma before the last word too: "A", "A or B", "A, B, or C". */
export const listed = (names: readonly string[], last: "and" | "or"): string =>
  names.length < 3
    ? names.join(` ${last} `)
    : `${names.slice(0, -1).join(", ")}, ${last} ${names.at(-1)}`;

/** On the engine, the machine's name for words that take one; on a gateway, undefined. */
export const engineMachine = (connection: {
  engine?: true | undefined;
  computer?: string | undefined;
}): string | undefined => (connection.engine === true ? machineName(connection) : undefined);

/**
 * On a device that isn't the owner's, the computer where what only the owner may allow is allowed:
 * the one the bots live on, as the sidebar names it. Undefined on the owner's own app.
 */
export const allowedOn = (connection: {
  scopes: readonly string[];
  computer?: string | undefined;
}): string | undefined => {
  if (connection.scopes.includes("owner")) return undefined;
  const { computer } = connection;
  return computer === undefined || computer === "this computer" ? BOTS_COMPUTER : computer;
};

/**
 * The bots live on another computer than this one: one added here, also by its owner, or the one
 * this device joined.
 */
export const botsElsewhere = (
  connection: Pick<ConnectionState, "scopes" | "otherComputer">,
): boolean => connection.otherComputer?.current === true || !connection.scopes.includes("owner");

/** The same Mac in Computer use and in a chat, even on a device without a screen viewer. */
export const sessionMac = (connection: ConnectionState): string =>
  botsElsewhere(connection) ? machineName(connection) : "this Mac";

export const waitingForMac = (mac: string) =>
  mac === "this Mac" ? "Waiting while you use the Mac" : `Waiting while someone uses ${mac}`;

/** This Mac to its owner. A paired manager needs the engine to offer its own screen. */
export function availableMac(connection: ConnectionState): string | undefined {
  if (connection.scopes.includes("owner")) return "this Mac";
  if (connection.macComputer && connection.scopes.includes("manage"))
    return machineName(connection);
  return undefined;
}

export function availableScreen(
  connection: ConnectionState,
  bot: Bot | undefined,
): string | undefined {
  if (!connection.engine || !bot) return;
  if (connection.virtualScreen && connection.scopes.includes("manage"))
    return machineName(connection);
  return bot.canUseMac === undefined || connection.macAccessOnly
    ? undefined
    : availableMac(connection);
}

export function gatewayLabel(url: string | null): string {
  if (!url) return "No gateway";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A connection that is offline between its tries, as Settings on the Mac and the iPhone says it. */
export const OFFLINE_TRYING_AGAIN = "Offline, trying again";

/** The gateway as this device names it: the name given here, or else its address. */
export function gatewayTitle(connection: {
  gatewayUrl: string | null;
  gatewayName: string | null;
}) {
  return connection.gatewayName ?? gatewayLabel(connection.gatewayUrl);
}

/**
 * The Gateway's first row names the gateway, never its address: the name it was given, else
 * "This computer" when it runs here, else its host when that is a name, else "Another
 * computer" for an IP address. The address is on Details.
 */
export function gatewayRowName(connection: {
  gatewayUrl: string | null;
  gatewayName: string | null;
}): string {
  if (connection.gatewayName) return connection.gatewayName;
  let host = "";
  try {
    host = new URL(connection.gatewayUrl ?? "").hostname;
  } catch {
    // No address, or not one: nothing to name it by.
  }
  if (loopbackHost(host)) return "This computer";
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
  return host && !ip ? host : "Another computer";
}

/**
 * A task's context use, for its header: "Context: 18,432 of 128,000 tokens".
 * Null unless the task's row carries both figures: a task before its first run
 * has none yet, and a line saying so would read as an error. "about" marks a
 * count the gateway says is from before the latest run.
 */
export function contextValue(
  context: { used: number; window: number; fresh: boolean } | undefined,
): string | null {
  if (!context) return null;
  const n = (value: number) => value.toLocaleString(undefined);
  return `${context.fresh ? "" : "about "}${n(context.used)} of ${n(context.window)} tokens`;
}

export function contextWords(context: Parameters<typeof contextValue>[0]): string | null {
  const value = contextValue(context);
  return value === null ? null : `Context: ${value}`;
}
