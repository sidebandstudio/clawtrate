// What a bot remembers, as the iPhone shows it (docs/engine-v2.md, Memory). The groups, their
// words and the source line are the Mac's (`memory-groups.ts`); here are the iPhone's own words,
// the chat's Forget on a "Remembered" row, that row's line, and the receipt of a replaced item.

import {
  lineOf,
  type ActionCall,
  type ActionLine,
  type Bot,
  type MemoryChange,
  type MemoryEntry,
  type ReadingContext,
} from "@clawtrate/core";
import { clawtrateToolRow } from "../../../../packages/ui/src/live.ts";
import { rememberedItem } from "../../../../packages/ui/src/memory/memory-groups.ts";
import {
  differsLine,
  receiptLine,
  receiptTitle,
  savedLine,
} from "../../../../packages/ui/src/memory/receipt-words.ts";

export const MEMORY_WORDS = {
  title: "Memory",
  nothing: "Nothing saved yet.",
  /** A task's notes whose task the app no longer lists, as the Mac names it. */
  aConversation: "A conversation",
  count: (n: number) => (n === 1 ? "1 memory" : `${n} memories`),
  edit: "Edit",
  forget: "Forget",
  add: "Add",
  addAboutYou: "Add something about you",
  addRemembers: (bot: string) => `Add something ${bot} remembers`,
  save: "Save",
  cancel: "Cancel",
  forgot: "Forgot",
  undo: "Undo",
};

/**
 * The item a finished `remember` call saved, while it is still there (`rememberedItem`). None for a
 * call that found its item already there (`existed`), whose item isn't the call's.
 */
export function forgetTarget(
  call: ActionCall,
  items: readonly MemoryEntry[],
  taskId: string,
): MemoryEntry | null {
  if (call.engineTool !== "remember" || call.status !== "returned" || call.isError) return null;
  if (call.existed === true || !call.engineTitle) return null;
  return rememberedItem(items, call.engineTitle, taskId);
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

export type ReceiptView = {
  title: string;
  /** What the item was and is, in order; `old` is struck through. */
  values: { label: string; text: string; old: boolean; saved: string | null }[];
  differs: string | null;
  line: string;
  /** Undo's accessible name, while Undo is offered. */
  undo: string | null;
};

/**
 * The receipt of an item a bot's `replace_memory` replaced, laid out as the Mac's
 * `MemoryReceipt`: the old text struck, with who saved it, then the bot's. Undone, the old text
 * stands again and the bot's is struck. `writes`: this device may undo it here.
 */
export function receiptView(
  change: MemoryChange,
  botId: string,
  bots: readonly Pick<Bot, "id" | "name" | "usesProfile">[],
  writes: boolean,
  now = Date.now(),
): ReceiptView {
  const bot = bots.find((each) => each.id === botId)?.name ?? "";
  const profileBots = bots.filter((each) => each.usesProfile !== false).map((each) => each.name);
  const saved = savedLine(
    change.was,
    (id) => bots.find((each) => each.id === id)?.name ?? null,
    now,
  );
  const was = { text: change.was.text, saved };
  return {
    title: receiptTitle(change, bot),
    values:
      change.state === "undone"
        ? [
            { label: "Now", ...was, old: false },
            { label: "Undone", text: change.text, old: true, saved: null },
          ]
        : [
            { label: "Before", ...was, old: true },
            {
              label: change.state === "done" ? "Now" : `${bot}'s update`,
              text: change.text,
              old: false,
              saved: null,
            },
          ],
    differs: differsLine(change),
    line: receiptLine(change, bot, profileBots),
    undo: change.state === "done" && writes ? `Undo: ${bot} updated ${change.text}` : null,
  };
}
