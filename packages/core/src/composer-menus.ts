// What the composer's "/" and "@" menus list (parity F-071, F-070), read from
// the gateway when a menu opens: the answer goes to the viewer that asked, and
// nothing of it stays in the state. Only a "/" row that was chosen is kept, its
// kind, name and text, with the draft of its message on that device.
//
// "/" lists the skills from the gateway's skill library that the task has
// (`skills.library.list {sessionKey}` `session.selections`): the person's own,
// tagged Your skill, and the others, tagged Team skill. Then the bot's skills a
// person may invoke (`skills.status {agentId}`, `userInvocable` and
// `eligible`), tagged Bot skill, and the gateway's slash commands that are not
// those skills (`chat.metadata` `commands`), tagged Command. Choosing one
// inserts its text alias, sent with the message as `chat.send` `message` text:
// the gateway runs a command or skill named that way (`/weather`, `/skill
// <name>`). No app's action is listed: the gateway lists apps' actions
// separately (`mcp.app.discover`), which this does not read.
//
// Neither `skills.status` nor `chat.metadata` lists a library skill, on
// OpenClaw 2026.10.6 or 2026.11.10. A library skill runs only in a task that
// has it, by its generated command name (`/skill s_tide_tabl_…`), never by its
// slug; a task has the library's enabled skills from when it started. A skill
// saved later is in the task's `session.attachable` only: "/" offers the
// person's own of those to a connection that holds `operator.write`, and
// choosing one attaches it to the task first (`skills.library.activate`).
//
// "@" lists the gateway's bots (`agents.list`, already in the state) and its
// routines (`cron.list`). OpenClaw's structured `chat.send` `mentions` are
// human profiles only, so a bot or routine is inserted as text ("@Marlow").
// Then the threads the list holds (`atMenuRows`), with room kept for the
// task's own bot's when there are more rows than a menu shows. One chosen is
// linked, as a thread dragged onto the composer is.
//
// What a row shows is scrubbed of the credentials the client holds (`scrub`) before it is cut to
// its bound, so no part of one is left; a row whose inserted text carries one is left out.

import { asRecord } from "./mapping.ts";
import { threadLinkMarkdown, UNTITLED_THREAD } from "./thread-link.ts";
import { typedMarks } from "./typed-marks.ts";
import type { Task } from "./types.ts";

/** One row of a composer menu. */
export type MenuRow = {
  /**
   * `skill` is the bot's; `your-skill` and `team-skill` are from the gateway's skill library. On the
   * engine, `file` is a file of the bot's folder: its name, the folder it is in as `description`,
   * and its path there as `insert`.
   */
  kind: "your-skill" | "team-skill" | "skill" | "command" | "bot" | "routine" | "thread" | "file";
  /** What the row shows: a library skill's slug, which is not what runs it. */
  name: string;
  description: string | null;
  /** The text the row puts in the message when chosen, a space after it. */
  insert: string;
  /** Other text aliases the gateway declares for this command or skill. */
  aliases?: readonly string[];
  /** The person's own library skill the task doesn't have yet: choosing it attaches it first. */
  attach?: { skillId: string; revision: string };
  /**
   * On the engine, whose a "/" row is: `bot` for a skill in the bot's own folder, `agent` for the
   * agent program's skill or command. Absent on a gateway.
   */
  source?: "bot" | "agent";
  /** A bot's row: that bot's id, which a message sent straight to it names. */
  botId?: string;
};

/**
 * A menu's rows; `partial` where more of the bot's files may match than they hold, since not all of
 * its folder was read.
 */
export type MenuAnswer = MenuRow[] | { rows: MenuRow[]; partial: true };

export const menuRowsOf = (answer: MenuAnswer): MenuRow[] =>
  Array.isArray(answer) ? answer : answer.rows;

/** The most rows one menu answer carries, and the longest description, so it fits one frame. */
export const MAX_MENU_ROWS = 200;
const MAX_NAME_CHARS = 120;
/** The longest text a row inserts. */
export const MAX_INSERT_CHARS = 256;
/** The longest menu filter query: nothing longer can match a row's name or inserted text. */
export const MAX_MENU_QUERY_CHARS = MAX_INSERT_CHARS;

/** Whether a row matches what the person typed after "/" or "@". */
export function matchesMenuQuery(row: MenuRow, query: string): boolean {
  const folded = (text: string) => typedMarks(text).normalize("NFC").toLowerCase();
  const needle = folded(query);
  return (
    !needle ||
    folded(row.name).includes(needle) ||
    (row.kind !== "thread" && row.kind !== "file" && folded(row.insert).includes(needle))
  );
}

function takeMatches(rows: MenuRow[], query: string): MenuRow[] {
  const matched = query ? rows.filter((row) => matchesMenuQuery(row, query)) : rows;
  return matched.slice(0, MAX_MENU_ROWS);
}

const cut = (text: string | null, max: number) =>
  text === null ? null : text.length > max ? `${text.slice(0, max - 1)}…` : text;
/** Any credential the client holds, taken out of a text the gateway sent. */
type Scrub = (text: string) => string;
const none: Scrub = (text) => text;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The "@" menu: the bots the state lists, then the routines a `cron.list` answer names. */
export function mentionRows(
  bots: Array<{ id: string; name: string }>,
  cronAnswer: unknown,
  scrub: Scrub = none,
  query = "",
): MenuRow[] {
  // A row whose inserted text carries a credential is left out.
  const rows: MenuRow[] = bots
    .filter((bot) => scrub(bot.name) === bot.name)
    .map((bot) => ({
      kind: "bot",
      name: cut(bot.name, MAX_NAME_CHARS)!,
      description: null,
      insert: `@${bot.name}`,
      botId: bot.id,
    }));
  const jobs = (
    Array.isArray(asRecord(cronAnswer)?.jobs) ? asRecord(cronAnswer)!.jobs : []
  ) as unknown[];
  for (const entry of jobs) {
    const job = asRecord(entry);
    // The gateway's own heartbeat is not a routine anyone made.
    if (!job || asRecord(job.payload)?.kind === "heartbeat") continue;
    const name = str(job.displayName) ?? str(job.name);
    if (!name || name.length + 1 > MAX_INSERT_CHARS || scrub(name) !== name) continue;
    rows.push({
      kind: "routine",
      name: cut(name, MAX_NAME_CHARS)!,
      description: job.enabled === false ? "Paused" : null,
      insert: `@${name}`,
    });
  }
  return takeMatches(rows, query);
}

/**
 * The "@" menu's threads: each task the list holds on the gateway of `gatewayId`, but the one the
 * message goes to, most recent first, with its bot's name. None while the identity isn't known; a
 * task whose title carries a credential the client holds is left out, as its link would carry it.
 */
export function threadMentionRows(
  tasks: readonly Pick<Task, "key" | "botId" | "title" | "updatedAt">[],
  gatewayId: string | null,
  current: string,
  botName: (botId: string) => string | null,
  scrub: Scrub = none,
): MenuRow[] {
  if (gatewayId === null) return [];
  return [...tasks]
    .filter((task) => task.key !== current && scrub(task.title) === task.title)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .flatMap((task) => {
      const thread = { link: { gateway: gatewayId, key: task.key }, title: task.title };
      const insert = threadLinkMarkdown(thread.link, thread.title);
      if (insert === null) return [];
      return [
        {
          kind: "thread" as const,
          name: cut(task.title || UNTITLED_THREAD, MAX_NAME_CHARS)!,
          description: botName(task.botId),
          insert,
          thread,
        },
      ];
    });
}

/** The most rows a composer's menu shows at once. */
export const MAX_SHOWN = 50;
/** The most of the bot's own tasks a long "@" menu makes room for among the rows it shows. */
const OWN_TASKS_SHOWN = 10;

/**
 * The "@" menu the composer shows: the menu's answer (its bots, routines and files), then the
 * tasks, as `threadMentionRows` lists them. When that is more than `MAX_SHOWN` rows, the tasks of
 * the bot the message is for (`botId`) go in among the answer's rows, so that up to
 * `OWN_TASKS_SHOWN` of them are shown however many bots there are; the other bots' tasks follow.
 */
export function atMenuRows(
  answer: readonly MenuRow[],
  botId: string,
  tasks: readonly Pick<Task, "key" | "botId" | "title" | "updatedAt">[],
  gatewayId: string | null,
  current: string,
  botName: (botId: string) => string | null,
  scrub: Scrub = none,
): MenuRow[] {
  const taskRows = (pick: (task: Pick<Task, "botId">) => boolean) =>
    threadMentionRows(tasks.filter(pick), gatewayId, current, botName, scrub);
  const rows = [...answer, ...taskRows(() => true)];
  if (rows.length <= MAX_SHOWN) return rows;
  const own = taskRows((task) => task.botId === botId);
  const head = MAX_SHOWN - Math.min(own.length, OWN_TASKS_SHOWN);
  return [
    ...answer.slice(0, head),
    ...own,
    ...answer.slice(head),
    ...taskRows((task) => task.botId !== botId),
  ];
}
