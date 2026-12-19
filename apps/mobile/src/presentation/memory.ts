// What a bot remembers, as the iPhone shows it (docs/engine-v2.md, Memory): the engine's items in
// three groups, each item's source line, and the chat's Forget on a "Remembered" row. Every word
// a person reads here is in MEMORY_WORDS, so the words can move to shared code with the Mac's.

import {
  engineRowTitle,
  lineOf,
  type ActionCall,
  type ActionLine,
  type MemoryEntry,
  type ReadingContext,
} from "@clawtrate/core";
import { rowTime } from "../../../../packages/ui/src/format.ts";
import { clawtrateToolRow } from "../../../../packages/ui/src/live.ts";

export const MEMORY_WORDS = {
  title: "Memory",
  aboutYou: "About you",
  aboutYouLine: "Shared with every bot that uses your profile.",
  remembers: (bot: string) => `${bot} remembers`,
  botLine: (bot: string) => `Only ${bot} sees these.`,
  conversationLine: "Only in this conversation.",
  /** A task's notes whose task the app no longer lists. */
  goneConversation: "A conversation no longer listed",
  goneBot: "A bot since removed",
  you: "You",
  earlier: "Earlier",
  usesProfile: "Uses your profile",
  usesProfileLine: (bot: string) => `${bot} gets what you've shared in About you.`,
  profileOff: (bot: string) => `About you is hidden: ${bot} doesn't use your profile.`,
  nothing: "Nothing remembered yet.",
  count: (n: number) => (n === 1 ? "1 memory" : `${n} memories`),
  edit: "Edit",
  forget: "Forget",
  add: "Add a memory",
  addTitle: (group: string) => `Add to ${group}`,
  save: "Save",
  cancel: "Cancel",
  forgot: "Forgot",
};

export type MemoryGroup = {
  /** Unique within the page: the scope, and the task for a task's notes. */
  key: string;
  scope: MemoryEntry["scope"];
  title: string;
  line: string;
  items: MemoryEntry[];
};

/**
 * The items in the order the page shows them: "About you" when the bot uses the profile, then the
 * bot's own, then one group for each conversation with notes, the most recently changed first.
 * The first two show even when empty, so there is somewhere to add.
 */
export function memoryGroups(
  items: readonly MemoryEntry[],
  bot: string,
  usesProfile: boolean,
  taskName: (taskId: string) => string | null,
): MemoryGroup[] {
  const of = (scope: MemoryEntry["scope"]) => items.filter((item) => item.scope === scope);
  const groups: MemoryGroup[] = [];
  if (usesProfile)
    groups.push({
      key: "personal",
      scope: "personal",
      title: MEMORY_WORDS.aboutYou,
      line: MEMORY_WORDS.aboutYouLine,
      items: of("personal"),
    });
  groups.push({
    key: "bot",
    scope: "bot",
    title: MEMORY_WORDS.remembers(bot),
    line: MEMORY_WORDS.botLine(bot),
    items: of("bot"),
  });
  const tasks = new Map<string, MemoryEntry[]>();
  for (const item of of("task")) {
    const id = item.taskId ?? "";
    tasks.set(id, [...(tasks.get(id) ?? []), item]);
  }
  const latest = (list: MemoryEntry[]) => Math.max(...list.map((item) => item.updatedAt));
  for (const [taskId, list] of [...tasks].sort(([, a], [, b]) => latest(b) - latest(a)))
    groups.push({
      key: `task:${taskId}`,
      scope: "task",
      title: taskName(taskId) ?? MEMORY_WORDS.goneConversation,
      line: MEMORY_WORDS.conversationLine,
      items: list,
    });
  return groups;
}

/** Who saved an item and when it last changed: "You · 5:36 PM", "Ada in Trip plans · Yesterday". */
export function sourceLine(
  item: MemoryEntry,
  botName: (botId: string) => string | null,
  taskName: (taskId: string) => string | null,
  now = Date.now(),
): string {
  const { source } = item;
  const who =
    source.by === "person"
      ? MEMORY_WORDS.you
      : source.by === "earlier"
        ? MEMORY_WORDS.earlier
        : `${botName(source.botId) ?? MEMORY_WORDS.goneBot} in ${
            taskName(source.taskId) ?? MEMORY_WORDS.goneConversation.toLowerCase()
          }`;
  return `${who} · ${rowTime(item.updatedAt, now)}`;
}

/**
 * The item a finished `remember` call saved, while it is still there: found by the call's scope,
 * its row's title and, for a task's notes, the row's task. The engine keeps no input of a call, so
 * a call without its scope is matched only when one item alone has its title. None for a call that
 * found the item already there (`existed`), since forgetting it would take away what was
 * remembered before.
 */
export function rememberedItem(
  call: ActionCall,
  items: readonly MemoryEntry[],
  taskId: string,
): MemoryEntry | null {
  if (call.engineTool !== "remember" || call.status !== "returned" || call.isError) return null;
  if (call.details?.existed === true || !call.engineTitle) return null;
  const { scope } = call.args;
  const found = items.filter(
    (item) =>
      engineRowTitle(item.text) === call.engineTitle &&
      (item.scope !== "task" || item.taskId === taskId) &&
      (typeof scope !== "string" || item.scope === scope),
  );
  return found.length === 1 ? found[0]! : null;
}

/** Where a chat keeps that the person forgot a call's memory from its card (`view-state.ts`). */
export const forgotKey = (callId: string) => `forgot:${callId}`;

const MEMORY_TOOLS = new Set(["remember", "forget"]);

/**
 * A call's line, with the Clawtrate tool row's words for the engine's memory tools: "Remembered
 * “…”", or "Forgot “…”" once the person forgot it from the chat. Any other call, and one that
 * didn't run to its end, keeps its line.
 */
export function shownLineOf(call: ActionCall, ctx: ReadingContext, forgot = false): ActionLine {
  const line = lineOf(call, ctx);
  if (!call.engineTool || !MEMORY_TOOLS.has(call.engineTool)) return line;
  const row = clawtrateToolRow(call, ctx, true);
  if (!row?.title) return line;
  // The row's words end in its title, quoted: the verb is what comes before.
  const object = `“${row.title}”`;
  const verbOf = (words: string) => words.slice(0, -(object.length + 1));
  const verb =
    line.outcome === "running"
      ? verbOf(row.running)
      : line.outcome !== "done" && line.outcome !== "made"
        ? null
        : forgot
          ? MEMORY_WORDS.forgot
          : verbOf(row.done);
  if (verb === null) return line;
  // `spoken` and `title` start with the line's verb and object: the row's words take their place.
  const said = [line.verb, line.object].filter(Boolean).join(" ").length;
  const words = `${verb} ${object}`;
  return {
    ...line,
    verb,
    object,
    running: row.running,
    spoken: words + line.spoken.slice(said),
    title: words + line.title.slice(said),
  };
}
