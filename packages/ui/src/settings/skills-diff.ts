// What differs between two skills of one name, part by part, for Settings › Skills: when to use it,
// the instructions, then each file. Every part that differs is there, one that can't be shown too.
import type { SkillFiles } from "@clawtrate/core";
import { compareTexts, linesOf, type Row } from "../work/compare.ts";
import { SKILLS_WORDS as W } from "./skills-words.ts";

/** How the two are named: "the shared one", "Wren's own". */
export type Sides = { left: string; right: string };
export type DiffPart = {
  title: string;
  /** A file as it is written, not prose. */
  code: boolean;
  /** The lines, with some that differ; null where only `notes` tells. */
  rows: Row[] | null;
  notes: string[];
};
export type SkillDiff = {
  parts: DiffPart[];
  /** A script, or what the skill says beside its words, differs: more than text to read. */
  runs: "script" | "settings" | null;
  /** Alike in every file. */
  same: boolean;
};

/** Blanks a person can't see the difference of. Any other hidden character is a change. */
const isBlank = (line: string) => /^[ \t\r]*$/u.test(line);
const bare = (head: string) => head.replace(/^\ufeff|[ \t\r\n]+/gu, "");
const oneEnd = (text: string) => text.replaceAll("\r\n", "\n").replace(/\n$/u, "");

/**
 * What a line of prose is compared by: a step that only moved down its list, or a line with other
 * blanks at its end, is the same line. A number is a list's only where it counts on from the one
 * before it, or begins at 0 or 1: "30. June" is no step.
 */
function proseKeys(lines: readonly string[]): string[] {
  const counted = new Map<string, number>();
  return lines.map((line) => {
    const text = line.replace(/[ \t\r]+$/u, "");
    const step = /^([ \t]*)(\d{1,9})(?=[.)] )/u.exec(text);
    if (!step) return text;
    const [found, indent, digits] = step as unknown as [string, string, string];
    const number = Number(digits);
    if (number > 1 && number !== (counted.get(indent) ?? 0) + 1) return text;
    counted.set(indent, number);
    // No text holds this character, so no line is taken for a step.
    return `${indent}\0${text.slice(found.length)}`;
  });
}

/** Less than this of a changed line is as it was: marking its words would mark all of it. */
const MARKED_FROM = 0.3;
const marked = (row: Row): Row => {
  if (row.kind === "same" || !row.parts) return row;
  const kept = row.parts.reduce((sum, part) => sum + (part.changed ? 0 : part.text.length), 0);
  return kept < row.text.length * MARKED_FROM ? { ...row, parts: null } : row;
};

/** One part, or null where only blanks differ. */
function partOf(title: string, code: boolean, left: string, right: string): DiffPart | null {
  if (oneEnd(left) === oneEnd(right)) return null;
  const result = compareTexts(left, right, undefined, code ? undefined : proseKeys);
  if (result.status === "same" || result.status === "line-ends") return null;
  if (result.status !== "compared") return { title, code, rows: null, notes: [W.tooMuch] };
  const rows = result.rows.filter((row) => code || !isBlank(row.text)).map(marked);
  const differ = rows.some((row) => row.kind !== "same");
  // Lines shown as the same that aren't quite: only the right one is drawn. Empty lines aren't.
  const was = linesOf(left);
  const quiet =
    !differ || rows.some((row) => row.kind === "same" && was[row.left - 1] !== row.text);
  const notes = quiet ? [differ ? W.numbersToo : W.numbersOnly] : [];
  return { title, code, rows: differ ? rows : null, notes };
}

export function skillDiff(left: SkillFiles, right: SkillFiles, sides: Sides): SkillDiff {
  const parts: DiffPart[] = [];
  let runs: SkillDiff["runs"] = null;
  if (left.main && right.main) {
    const when = partOf(W.when, false, left.main.description, right.main.description);
    let rest = partOf(W.settings, true, left.main.rest, right.main.rest);
    // The same description in other quotes, say: shown as it is written.
    if (!when && !rest && bare(left.main.head) !== bare(right.main.head))
      rest = partOf(W.settings, true, left.main.head, right.main.head);
    if (rest) runs = "settings";
    const main = [when, partOf(W.instructions, false, left.main.text, right.main.text), rest];
    parts.push(...main.filter((part) => part !== null));
    if (left.main.executable !== right.main.executable) {
      const notes = [W.runsOnlyIn(left.main.executable ? sides.left : sides.right)];
      parts.push({ title: "SKILL.md", code: true, rows: null, notes });
    }
  } else parts.push({ title: W.instructions, code: false, rows: null, notes: [W.cantShow] });

  const paths = [...new Set([...left.files, ...right.files].map((file) => file.path))].sort();
  for (const path of paths) {
    const [was, now] = [left, right].map((side) => side.files.find((each) => each.path === path));
    if (was && now && was.hash === now.hash && was.executable === now.executable) continue;
    const script = was?.executable === true || now?.executable === true;
    if (script) runs = "script";
    const title = W.file(path, script);
    const texts = [was, now].map((file) => (file ? file.text : ""));
    const shown = texts.every((text) => text !== null);
    const lines = shown ? partOf(title, true, texts[0]!, texts[1]!) : null;
    const part: DiffPart = lines ?? { title, code: true, rows: null, notes: [] };
    if (!was || !now) part.notes.push(W.onlyIn(was ? sides.left : sides.right));
    else if (was.executable !== now.executable)
      part.notes.push(W.runsOnlyIn(was.executable ? sides.left : sides.right));
    if (!shown) part.notes.push(W.cantShow);
    if (!part.rows && part.notes.length === 0) part.notes.push(W.sameWords);
    parts.push(part);
  }
  return { parts, runs, same: left.hash !== null && left.hash === right.hash };
}
