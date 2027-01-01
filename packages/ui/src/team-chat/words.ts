// What a bot team's open chat says (#4322), in words: who asked whom, who is at work, and what a
// screen reader hears as that changes. Each from the engine's record, a bot by its own name.
import type { TeamAtWork, TeamChat, TeamMember, TeamMemberState, TeamPart } from "@clawtrate/core";
import { joinNames } from "../format.ts";
import { HANDED_WORDS } from "../cards/handed-words.ts";
import { unsure } from "../task-model.ts";

/** The most faces one line shows before it counts the rest. */
export const TEAM_FACES = 5;

/** The longest a line's names run before the rest are counted. */
const NAMES_CHARS = 40;

/** Names in a line that has little room: up to three short ones, else the first and how many more. */
export function fewNames(names: readonly string[]): string {
  const all = joinNames(names);
  if (names.length < 2 || (names.length <= 3 && all.length <= NAMES_CHARS)) return all;
  const two = names.slice(0, 2).join(", ");
  const shown = names.length > 3 && two.length <= NAMES_CHARS ? 2 : 1;
  return `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`;
}

export const actionsWord = (count: number) => `${count} ${count === 1 ? "action" : "actions"}`;

export const TEAM_CHAT_WORDS = {
  who: "Who can see this?",
  leads: (lead: string) => `${lead} leads`,
  /**
   * Who reads what a person writes. In a chat through the lead, what the other bots see is true for
   * every bot in it, one asked by another helper too. `who` may see an open one (`whoMaySee`).
   */
  sees: (lead: string, goal: boolean, route: TeamChat["route"], who = "Any bot on the team") =>
    [
      `Your messages go to ${lead}, or to the bot you name with @.`,
      route === "lead"
        ? `From this chat, each other bot sees only what it's asked${goal ? ", the goal" : ""} and its own part.`
        : `${who} may see messages here, including details from your accounts. Helpers may get only part of the chat.`,
      "Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
    ]
      .filter(Boolean)
      .join(" "),
  stop: (team: string) => `Stop everyone in ${team}`,
  stopping: "Stopping everyone…",
  stoppingSaid: (team: string) => `Stopping everyone in ${team}`,
  notStopped: (team: string, failure: unknown) =>
    unsure(failure) ? `${team} may still be working.` : `Couldn't stop everyone in ${team}.`,
} as const;

export const OPEN_CHAT_WORDS = {
  /** `by` null: what a person asked, by naming the bot. */
  asked: (by: string, names: readonly string[]) => `${by} asked ${fewNames(names)}`,
  /** After the asking bot's name, over its words. */
  askedOne: (bot: string) => `asked ${bot}`,
  showAsked: "Show what it asked.",
  late: (by: string | null, at: string) =>
    by === null ? `Late, to what was asked at ${at}` : `Late, to what ${by} asked at ${at}`,
  open: (bot: string) => `Open in ${bot}`,
  answerOf: (bot: string, all: boolean) => `${all ? "Show all" : "Show less"} of ${bot}'s answer`,
  also: "Also answered",
  later: "Answered later",
  out: (names: readonly string[]) => `${joinNames(names)} didn't answer.`,
  goTo: (bot: string) => `Go to ${bot}'s answer`,
  finished: (bot: string) => `${bot} finished.`,
  noAnswer: (bot: string) => `${bot} finished without an answer.`,
  notAnswered: (bot: string) => `${bot} couldn't answer.`,
  /** As the card of any message to a bot says it. */
  halted: HANDED_WORDS.stopped,
  stoppedTitle: "Asked the team to stop",
  notUndone: "Completed actions are not undone.",
  lastSeen: "Last seen: ",
  show: "Show the team.",
  hide: "Hide the team.",
  hasAnswered: (bot: string) => `${bot} has answered`,
  backTo: (bot: string) => `Back to ${bot}'s answer`,
} as const;

type Name = (botId: string) => string;

const said = (names: readonly string[], one: string, many: string) =>
  names.length === 0 ? [] : [`${fewNames(names)} ${names.length > 1 ? many : one}`];

export type AtWorkWords = { needs: string | null; works: string | null; past: string[] };

/** Who needs the person, who works and who is done, each at most once. */
export function atWorkWords({ members }: TeamAtWork, name: Name): AtWorkWords {
  const of = (...states: TeamMemberState[]) =>
    members.filter(({ state }) => states.includes(state)).map(({ botId }) => name(botId));
  const [needs = null] = said(of("needs"), "needs you", "need you");
  const [works = null] = said(of("working"), "is working", "are working");
  return {
    ...{ needs, works },
    past: [
      ...said(of("paused"), "is paused", "are paused"),
      ...said(of("answered"), "has answered", "have answered"),
      ...said(of("failed"), "couldn't answer", "couldn't answer"),
      ...said(of("no-answer"), "finished without an answer", "finished without an answer"),
      ...said(of("stopped"), "was stopped", "were stopped"),
    ],
  };
}

/** The same as one text. */
export const atWorkSaid = (atWork: TeamAtWork, name: Name): string => {
  const { needs, works, past } = atWorkWords(atWork, name);
  const all = [needs, works, ...past].filter((each) => each !== null);
  return all.length === 0 ? "" : `${all.join(". ")}.`;
};

/** A bot's place in the opened list. `out`: whom the lead waits for. */
export function memberWord(
  { state, at, usedUp }: TeamMember,
  out: readonly string[],
  clock: (at: number) => string,
): string {
  switch (state) {
    case "needs":
      return "Needs you";
    case "paused":
      return "Paused";
    case "working":
      return "Working";
    case "waiting":
      return out.length === 0 ? "Waiting" : `Waiting for ${fewNames(out)}`;
    case "answered":
      return at === null ? "Answered" : `Answered ${clock(at)}`;
    case "failed":
      return usedUp ? "Plan used up" : "Couldn't answer";
    case "no-answer":
      return "Finished without an answer";
    case "stopped":
      return "Stopped";
  }
}

type StopRows = Extract<TeamPart, { kind: "stopped" }>["rows"];

/** A request alone says nothing about how a run ended, even when it disappeared from the chat. */
export function stopResult({ was, run }: StopRows[number]) {
  if (was === "answered" || was === "queued") return was;
  if (
    !run?.outcomeKnown ||
    run.endedAt === null ||
    run.recovery?.outcome === "unknown" ||
    run.restarted
  )
    return "asked";
  if (run.state === "completed") return "finished";
  if (run.state === "stopped" && !run.stopUnconfirmed) return "stopped";
  if (run.state === "failed" && run.error?.kind !== "machine-away") return "failed";
  return "asked";
}

/** The latest Stop, including a result that arrived after the request. */
export function stopSaid(rows: StopRows, name: Name): string {
  const lines = rows.flatMap((row) => {
    const bot = name(row.botId);
    switch (stopResult(row)) {
      case "asked":
        return [`Asked ${bot} to stop.`];
      case "finished":
        return [`${bot} finished.`];
      case "stopped":
        return [`${bot} stopped.`];
      case "failed":
        return [`${bot} couldn't finish.`];
      case "queued":
        return [`Cancelled ${bot}'s run before it started.`];
      case "answered":
        return [];
    }
  });
  return lines.join(" ") || `${OPEN_CHAT_WORDS.stoppedTitle}.`;
}

/** What a chat was, for what its next change says. */
export type TeamHeard = {
  atWork: TeamAtWork | null;
  lastAnswer: string | null;
  /** How many Stops, answers, and runs that ended with none, the chat has a row for. */
  stops: number;
  stop?: StopRows;
  answers: number;
  ends: number;
  /** The bots stopped in their own tasks, by task: each has its row, and is in no other count. */
  halted: ReadonlyMap<string, string>;
};

/**
 * What a screen reader hears of a change: what happened, then only who is still at it, never
 * everyone again. Null for a change that is no news.
 */
export function teamSaid(before: TeamHeard, now: TeamHeard, name: Name): string | null {
  const changed = now.stop?.some((row, i) => {
    const prior = before.stop?.[i];
    return prior?.runId === row.runId && stopResult(prior) !== stopResult(row);
  });
  if (now.stops > before.stops || changed) return stopSaid(now.stop ?? [], name);
  const was = new Map(before.atWork?.members.map((each) => [each.botId, each]));
  const lead = now.atWork?.alone === false ? now.atWork.members[0]?.botId : undefined;
  const others = (now.atWork?.members ?? []).filter(({ botId }) => botId !== lead);
  const news: string[] = [];
  const asked = others.filter(
    ({ botId, state }) => (state === "working" || state === "needs") && !was.has(botId),
  );
  if (lead !== undefined && asked.length > 0)
    news.push(`${name(lead)} asked ${joinNames(asked.map(({ botId }) => name(botId)))}.`);
  const turned = (state: TeamMemberState) =>
    (now.atWork?.members ?? [])
      .filter((each) => each.state === state && was.get(each.botId)?.state !== state)
      .map(({ botId }) => botId);
  for (const botId of turned("paused")) news.push(`${name(botId)} is paused.`);
  const answered = turned("answered").map(name);
  if (answered.length > 0)
    news.push(`${joinNames(answered)} ${answered.length > 1 ? "have" : "has"} answered.`);
  for (const botId of turned("failed")) {
    const { usedUp } = others.find((each) => each.botId === botId) ?? {};
    news.push(`${name(botId)} couldn't answer${usedUp ? ": its plan is used up" : ""}.`);
  }
  const halted = [...now.halted].filter(([key]) => !before.halted.has(key)).map(([, id]) => id);
  for (const botId of halted) news.push(OPEN_CHAT_WORDS.halted(name(botId)));
  for (const botId of turned("needs")) news.push(`${name(botId)} needs you.`);
  if (news.length > 0) {
    const still = others.filter(({ state }) => state === "working").map(({ botId }) => name(botId));
    if (answered.length > 0 && still.length > 0)
      news.push(`${fewNames(still)} ${still.length > 1 ? "are" : "is"} still working.`);
    return news.join(" ");
  }
  if (before.atWork === null || now.atWork !== null) return null;
  // All of it is over: whose answer ended it, and after whom.
  const { alone, members } = before.atWork;
  const [first, ...rest] = members;
  if (alone) {
    const names = joinNames(members.map(({ botId }) => name(botId)));
    if (now.ends > before.ends) return `${names} couldn't answer.`;
    return now.answers > before.answers ? `${names} has answered.` : null;
  }
  if (first === undefined || now.lastAnswer === before.lastAnswer) return null;
  const after = rest.filter(({ state }) => state === "answered").map(({ botId }) => name(botId));
  return `${name(first.botId)} has answered${after.length ? `, after ${joinNames(after)}` : ""}.`;
}
