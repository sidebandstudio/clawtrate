import type {
  ClawtrateState,
  FileSearch,
  HelloStamp,
  RoutineHit,
  RoutineSearch,
} from "@clawtrate/core";
import { findIn } from "./match.ts";
import { Deadline, reason, SEARCH_WORDS } from "./rules.ts";

/** Bots whose files one batch searches. */
export const FILE_BATCH = 8;

type Idle = { status: "idle" } | { status: "searching" } | { status: "offline" };
export type RoutinesState =
  | Idle
  | { status: "failed"; error: string }
  | {
      status: "done";
      routines: RoutineHit[];
      last: RoutineSearch;
      revision: string | null;
      more: null | "loading" | "changed" | { error: string };
    };
type FileBot = {
  botId: string;
  state: "pending" | "done" | "failed";
  result?: FileSearch;
  error?: string;
  timedOut?: boolean;
  /** On the engine: not searched, as another folder read on the connection didn't finish. */
  unsent?: boolean;
  /**
   * On the engine: not searched for lack of a connection, or cut off by its connection ending. It
   * has no line of its own: the palette's offline line says it, and the same engine's return asks
   * afresh.
   */
  offline?: boolean;
};
export type FilesState =
  | { status: "idle" }
  | { status: "offline" }
  | { status: "short" }
  | { status: "unloaded" }
  | { status: "run"; bots: FileBot[]; roster: string[] };

/** The connection as a read's stamp, once an engine has welcomed it; else null. */
export const stampOf = (connection: ClawtrateState["connection"]): HelloStamp | null =>
  connection.status === "connected" && connection.gatewayId !== null
    ? { gatewayId: connection.gatewayId, target: connection.target, hello: connection.hello }
    : null;

export function routineResults(
  now: RoutinesState,
  page: RoutineSearch,
  offset: number,
): RoutinesState {
  if (offset === 0 || now.status !== "done")
    return {
      status: "done",
      routines: page.routines,
      last: page,
      revision: page.revision,
      more: null,
    };
  // Every page must come from the list the first page was cut from (search.md §7).
  if (page.revision !== now.revision || page.offset !== now.last.nextOffset)
    return { ...now, more: "changed" };
  return { ...now, routines: [...now.routines, ...page.routines], last: page, more: null };
}

export function pendingFiles(now: FilesState, botIds: string[], listed: string[]): FilesState {
  const bots = now.status === "run" ? [...now.bots] : [];
  for (const botId of botIds) {
    const index = bots.findIndex((each) => each.botId === botId);
    const pending: FileBot = { botId, state: "pending" };
    if (index >= 0) bots[index] = pending;
    else bots.push(pending);
  }

  return { status: "run", bots, roster: now.status === "run" ? now.roster : listed };
}

export async function fileResult(
  botId: string,
  ask: () => Promise<FileSearch>,
): Promise<FileBot | null> {
  try {
    const result = await ask();
    if (result.status === "dropped") return null;
    return result.status === "unsent"
      ? { botId, state: "failed", unsent: true }
      : result.status === "timed-out"
        ? { botId, state: "failed", timedOut: true }
        : result.status === "not-connected" || result.status === "cut-off"
          ? { botId, state: "failed", offline: true }
          : { botId, state: "done", result };
  } catch (error) {
    return { botId, state: "failed", error: reason(error), timedOut: error instanceof Deadline };
  }
}

export function settledFiles(now: FilesState, settled: FileBot): FilesState {
  return now.status === "run"
    ? { ...now, bots: now.bots.map((each) => (each.botId === settled.botId ? settled : each)) }
    : now;
}

export type SearchPlace =
  | { kind: "file"; botId: string; path: string }
  | { kind: "routine"; botId: string; id: string };

export type SearchMore = { kind: "files"; bots: string[] } | { kind: "routines"; offset: number };

type Result = { key: string; first: string; second: string; spoken: string; open: SearchPlace };
type Action = { key: string; label: string; open: SearchMore };
type Results = {
  rows: Result[];
  lines: string[];
  actions: Action[];
  searching: boolean;
  tone?: "danger";
};

export function filesGroup(
  files: FilesState,
  listedIds: string[],
  botName: (id: string) => string,
  where: string | undefined,
): Results {
  if (files.status !== "run")
    return { rows: [], lines: [], actions: [], searching: files.status === "idle" };
  // What is held follows the bots the sidebar lists now (F-562): a bot that left takes its
  // results, its coverage and its retries with it, and one that came is not asked yet.
  const fileBots = files.bots.filter((bot) => listedIds.includes(bot.botId));
  const roster = [
    ...files.roster.filter((id) => listedIds.includes(id)),
    ...listedIds.filter((id) => !files.roster.includes(id)),
  ];
  const settled = fileBots.every((bot) => bot.state !== "pending");
  const rows: Result[] = [];
  // Only a failure, with its Try again, and a search that stopped early have a line.
  const lines: string[] = [];
  const retries: Action[] = [];
  for (const bot of fileBots) {
    const name = botName(bot.botId);
    if (bot.state === "pending") continue;
    // Cut off with its connection, or never sent for lack of one: the offline line says it.
    if (bot.state === "failed" && bot.offline) continue;
    if (bot.state === "failed") {
      lines.push(
        bot.unsent
          ? SEARCH_WORDS.filesUnsent(name)
          : bot.timedOut
            ? `${name}: ${where ?? "the gateway"} didn't answer in 8 seconds.`
            : `${name}: ${where ?? "the gateway"} refused the search: ${bot.error ?? ""}.`,
      );
      retries.push({
        key: `files:retry:${bot.botId}`,
        label: SEARCH_WORDS.tryAgainFor(name),
        open: { kind: "files", bots: [bot.botId] },
      });
      continue;
    }
    const result = bot.result!;
    if (result.status !== "searched") continue;
    if (result.truncated) lines.push(SEARCH_WORDS.filesCut(name));
    for (const path of result.paths) {
      const slash = path.lastIndexOf("/");
      const file = path.slice(slash + 1);
      const folder = slash > 0 ? path.slice(0, slash) : "";
      rows.push({
        key: `file:${bot.botId}:${path}`,
        first: file,
        second: folder ? `${folder} · ${name}` : name,
        spoken: `File ${path}, ${name}`,
        open: { kind: "file", botId: bot.botId, path },
      });
    }
  }
  const next = roster
    .filter((id) => !fileBots.some((bot) => bot.botId === id))
    .slice(0, FILE_BATCH);
  if (next.length)
    retries.push({
      key: "files:next",
      label: `Search the next ${next.length} bots' files`,
      open: { kind: "files", bots: next },
    });
  return { rows, lines, actions: settled ? retries : [], searching: !settled };
}

export function routinesGroup(
  routines: RoutinesState,
  query: string,
  botName: (id: string) => string,
): Results {
  if (routines.status === "failed")
    return {
      rows: [],
      lines: [`Couldn't search routines: ${routines.error}.`],
      tone: "danger",
      actions: [
        {
          key: "routines:retry",
          label: SEARCH_WORDS.tryAgain,
          open: { kind: "routines", offset: 0 },
        },
      ],
      searching: false,
    };
  if (routines.status !== "done")
    return { rows: [], lines: [], actions: [], searching: routines.status !== "offline" };
  const { last, more } = routines;
  const total = last.total ?? routines.routines.length;
  const rows: Result[] = routines.routines.map((routine) => {
    const owner = botName(routine.botId);
    const onlyId =
      findIn(routine.id, query) !== null &&
      !findIn(routine.name, query) &&
      !findIn(routine.description, query) &&
      !findIn(routine.botId, query) &&
      !findIn(owner, query);
    const state = routine.enabled ? "On" : "Off";
    return {
      key: `routine:${routine.id}`,
      first: routine.name,
      spoken: `Routine ${routine.name}, ${owner}, ${state.toLowerCase()}. Opens routine.`,
      second: `${owner} · ${state}${onlyId ? ` · Matched its id, ${routine.id}` : ""}`,
      open: { kind: "routine", botId: routine.botId, id: routine.id },
    };
  });
  // Only what a person acts on, or a paging that stopped, has a line.
  const lines: string[] = [];
  const actions: Action[] = [];
  if (more === "changed")
    lines.push(
      "The list of routines changed while more were loading. Search again to see it from the start.",
    );
  else if (typeof more === "object" && more !== null) {
    lines.push(`Couldn't load more routines: ${more.error}.`);
    actions.push({
      key: "routines:more-retry",
      label: SEARCH_WORDS.tryAgain,
      open: { kind: "routines", offset: last.nextOffset ?? 0 },
    });
  } else if (last.hasMore && last.nextOffset !== null && more !== "loading") {
    actions.push({
      key: "routines:more",
      label: `Show ${Math.min(total - routines.routines.length, last.routines.length || 50)} more routines`,
      open: { kind: "routines", offset: last.nextOffset },
    });
  }
  return { rows, lines, actions, searching: more === "loading" };
}
