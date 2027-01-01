// The words of what waits for the person from Slack and Discord in a chat (#4187): a message that
// came late, a reply others there would see, and what became of each. Every line says only what the
// engine recorded: a reply is "Posted" once the service confirmed it, and never before.

import {
  chatPostWords,
  waitsForAnswer,
  type ServiceWaitCard,
  type TaskServiceWait,
} from "@clawtrate/core";
import { linkedWhen, placeName, SERVICE_NAMES } from "../connections/service-words.ts";
import { clockTime, daysAgo, listDay } from "../format.ts";
import { pressFailed } from "./mail-words.ts";
import type { ShownWait } from "./service-waits.ts";

type Place = Pick<TaskServiceWait, "place" | "service" | "workspace">;

/**
 * The place with its service: "#rota on Slack", or "Slack" for one with no name to say. With its
 * workspace, two channels of one name are told apart: "#rota in Harbour Press on Slack".
 */
const whereOf = ({ place, service, workspace }: Place): string => {
  const name = workspace ? `${place ?? "a channel"} in ${workspace}` : place;
  return name === null ? SERVICE_NAMES[service] : `${name} on ${SERVICE_NAMES[service]}`;
};

/**
 * Where a reply would be posted, as Settings tells that channel from the others there: one with no
 * name by when it was linked, and one of the same name by its server or that time.
 */
export function postPlace(
  wait: Place & Pick<TaskServiceWait, "channel">,
  now = Date.now(),
): string {
  const { channel, place, workspace } = wait;
  if (!channel) return whereOf(wait);
  const { linkedAt, sameName, server } = channel;
  if (place === null) {
    const name = placeName({ place, direct: false, linkedAt }, now);
    return workspace ? `${name} in ${workspace}` : name;
  }
  const where = whereOf({ ...wait, ...(server && { workspace: server }) });
  return sameName && !server ? `${where}, linked ${linkedWhen(linkedAt, now)}` : where;
}

/** The question one that waits asks: on its card, above the message field and in Needs you. */
export const waitTitle = (
  wait: Pick<ServiceWaitCard, "stands" | "channel"> & Place,
  now = Date.now(),
): string =>
  wait.stands === "start" ? "Answer this now?" : `Post this in ${postPlace(wait, now)}?`;

export const whoSees = ({ direct, place }: Pick<ServiceWaitCard, "direct"> & Place): string =>
  direct
    ? "Only you see it there."
    : place === null
      ? "Everyone there sees it."
      : `Everyone in ${place} sees it.`;

const joined = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The answer's files that don't go; null when all of them do. */
export function staysLine(files: readonly { name: string; stays: boolean }[]): string | null {
  const names = files.filter(({ stays }) => stays).map(({ name }) => name);
  if (names.length === 0) return null;
  return `${joined(names)} can't be sent there. ${names.length === 1 ? "It stays" : "They stay"} here.`;
}

/** Why an answer the person didn't ask to read waits for them, and what ends that. */
export function readFirstLine({
  accounts,
  canAllow,
}: NonNullable<ServiceWaitCard["readFirst"]>): string {
  const read = accounts.length === 0 ? "answers" : `answers with ${joined(accounts)}`;
  const account = accounts.length > 1 ? "accounts" : "account";
  const ends = canAllow
    ? `Allow the ${account} for a request, or start a new chat, to end that.`
    : "To end that, start a new chat.";
  return `You asked to read ${read} first, so answers in this chat wait for you. ${ends}`;
}

/** What the bot was given of the other messages there, to write the answer. */
export const writtenLine = ({
  place,
  read,
}: Pick<ServiceWaitCard, "place"> & Required<Pick<ServiceWaitCard, "read">>): string =>
  `Written after reading ${read === "thread" ? "this thread in " : ""}${place ?? "the channel"}.`;

const when = (at: number, now: number): string => {
  const days = daysAgo(at, now);
  const day = days <= 0 ? "" : days === 1 ? "yesterday " : `on ${listDay(at, now)} `;
  return `${day}at ${clockTime(at)}`;
};

/**
 * Where and when a message that got here too late to start by itself was asked. The second time names
 * its day if it's another.
 */
export function lateLine(
  { at, direct, sentAt, ...wait }: Pick<ServiceWaitCard, "at" | "direct" | "sentAt"> & Place,
  now = Date.now(),
): string {
  const where = whereOf(direct ? { ...wait, place: "your direct messages" } : wait);
  const today = daysAgo(at, now) <= 0;
  const came =
    daysAgo(sentAt, now) === daysAgo(at, now)
      ? `at ${clockTime(at)}`
      : `${today ? "today " : ""}${when(at, now)}`;
  return `Asked in ${where} ${when(sentAt, now)}. It got here late, ${came}.`;
}

const ENDED = "This isn't waiting any more";

/**
 * What became of one: its title, and a line where there is more to say. `gone`: the engine tells of
 * it no more, so nothing can be answered here.
 */
export function outcomeWords(
  wait: Pick<ServiceWaitCard, "stands" | "reply"> & Place,
  { gone = false, dismissed = false }: { gone?: boolean; dismissed?: boolean } = {},
): { title: string; line: string | null } {
  const { place, reply, service, stands } = wait;
  const name = SERVICE_NAMES[service];
  if (gone && dismissed)
    return { title: stands === "start" ? "Not answered." : "Not posted.", line: null };
  if (gone && stands === "start") return { title: `${ENDED}.`, line: null };
  if (gone && stands === "post")
    return {
      title: ENDED,
      line: `The link to ${name} ended or moved, so it can't be posted from here.`,
    };
  if (stands === "posting" && !gone)
    return { title: "Posting…", line: `Waiting for ${name} to confirm it.` };
  if (stands === "expired" && reply?.part)
    return {
      title: `Only part of this was posted in ${place ?? name}`,
      line: `The whole answer is here, but the rest can no longer be posted to ${name}.`,
    };
  if (stands === "expired")
    return {
      title:
        service === "discord"
          ? "The answer is here, but it can no longer be posted to Discord."
          : `Not posted. ${name} stopped waiting, so the answer is only here.`,
      line: null,
    };
  // The link went while it was on its way: nobody can say now whether it is there.
  return chatPostWords(
    stands === "posting" ? "uncertain" : stands === "start" || stands === "post" ? "ended" : stands,
    name,
    place,
    reply,
    !gone && reply?.again === true,
  );
}

/** A reply longer than this shows its start first. */
const FOLD_LENGTH = 1_200;
const FOLD_LINES = 16;

/** The start of a reply too long to show at once, ending at a whole word; null for one that isn't. */
export function startOf(text: string): string | null {
  const lines = text.split("\n");
  if (text.length <= FOLD_LENGTH && lines.length <= FOLD_LINES) return null;
  const top = lines.slice(0, FOLD_LINES).join("\n");
  if (top.length <= FOLD_LENGTH) return top.trimEnd();
  const cut = top.slice(0, FOLD_LENGTH);
  return cut.replace(/\s+\S*$/u, "").replace(/[\uD800-\uDBFF]$/u, "");
}

/** The words are whole before anyone says yes. A different reply starts folded again. */
export function serviceCard(wait: ShownWait, opened: string | null) {
  const { gone, stands, reply } = wait;
  const open = !gone && waitsForAnswer(stands);
  const again = !gone && stands === "failed" && reply?.again === true;
  const hidden = open && reply?.hidden === true;
  const shows = reply !== undefined && (open || again || (stands === "posting" && !gone));
  const cut = shows && opened !== reply.digest ? startOf(reply.text) : null;
  const stays = shows ? staysLine(reply.files) : null;
  const words = open
    ? { title: waitTitle(wait), line: stands === "start" ? lateLine(wait) : whoSees(wait) }
    : outcomeWords(wait, wait);
  return { ...words, open, again, hidden, cut, stays, shown: shows ? reply : undefined };
}

export const SERVICE_CARD_WORDS = {
  answer: "Answer",
  dontAnswer: "Don’t answer",
  post: "Post",
  dontPost: "Don’t post",
  tryAgain: "Try again",
  showAll: "Show all of it",
  onlyStart: "This is only the start.",
  hidden: "Part of this can't be shown here, so you can't post it from here.",
  readFirst: "Read all of it before you post it.",
  reply: "The reply",
  files: "Files that go with it",
  changed: "The answer has changed. Look at it again.",
} as const;

/** What a press that didn't go through says: `changed`, the answer isn't the one it was for. */
export const pressWords = (error: unknown, changed: boolean): string =>
  changed ? SERVICE_CARD_WORDS.changed : pressFailed(error);
