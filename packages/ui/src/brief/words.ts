// What a brief in its bot's chat says from the engine's record, never from the reply's words: the
// line saying what it read, from the summary's counts, and whether the brief can be drawn at all
// or falls back to the reply's words.
import type { BriefCount, BriefSummary, RoutineBrief, TranscriptItem } from "@clawtrate/core";

/** Each part of the read line, in its order: its noun, singular and plural, after the count. */
const PARTS = [
  ["overnight", "task", "tasks"],
  ["questions", "question waiting", "questions waiting"],
  ["approvals", "approval waiting", "approvals waiting"],
  ["failed", "failed task", "failed tasks"],
  ["routines", "routine due today", "routines due today"],
] as const;

/** "20 of 21 tasks" when the list was cut, "12 tasks" when not; null when there were none. */
function part({ handed, total }: BriefCount, one: string, many: string): string | null {
  if (total <= 0) return null;
  const noun = total === 1 ? one : many;
  return handed < total ? `${handed} of ${total} ${noun}` : `${total} ${noun}`;
}

/** Parts joined with commas, "and" before the last. */
function joined(parts: readonly string[]): string {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * What a brief read, as one line, the same words the engine ends the brief's text with:
 * "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting and 2 routines due
 * today.", "Read 2 routines due today." when routines are all it read, and "Read nothing." when
 * every count is zero. A part whose total is zero is left out; one cut to nothing still shows its
 * cut ("0 of 1 approval waiting").
 */
export function readLine(read: BriefSummary): string {
  const parts = PARTS.flatMap(([kind, one, many]) => {
    const count = read[kind];
    const words = count && part(count, one, many);
    return words ? [{ kind, words }] : [];
  });
  if (parts.length === 0) return "Read nothing.";
  if (parts.every((each) => each.kind === "routines")) return `Read ${parts[0]!.words}.`;
  const bots = read.bots === 1 ? "1 bot's" : `${read.bots} bots'`;
  return `Read ${bots} work since the last brief: ${joined(parts.map((each) => each.words))}.`;
}

/**
 * An item's brief, when it can be drawn as one: null for a reply with none, and for one the state
 * cut anything of (its `cut` names `routineBrief` or a path under it: rows past the page's limit,
 * words cut short, an id kept as its digest). Such a reply is drawn as its words, as an app from
 * before briefs draws it, never as a brief with something missing.
 */
export function drawnBrief(
  item: Pick<TranscriptItem, "routineBrief" | "cut">,
): RoutineBrief | null {
  if (!item.routineBrief) return null;
  const cut = item.cut?.some((path) => /^routineBrief(?=$|[.[])/.test(path)) ?? false;
  return cut ? null : item.routineBrief;
}
