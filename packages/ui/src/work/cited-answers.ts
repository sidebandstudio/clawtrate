// What each finished answer of a conversation offers to open (`citedPlace`), worked out once and
// kept from one drawing to the next (#4223). The conversation is drawn again with every message, and
// each time the messages may be new copies of the same ones, so what an answer's offer depends on is
// compared as it reads: its words, what its run was given, the files handed over up to it, and
// whether the conversation is loaded from its start, with all its files.

import { attachmentsCut, MAX_HISTORY_FILES, type Run, type TranscriptItem } from "@clawtrate/core";
import { itemText } from "../message-words.ts";
import { citableFiles, citedPlace, runQuestions, type Asked, type Cited } from "./cited-place.ts";

type Kept = {
  reply: string;
  asked: readonly Asked[];
  /** How many files were handed over up to the answer. */
  files: number;
  whole: boolean;
  cited: Cited | null;
};

/**
 * The offers of one conversation's answers. Each drawing gives its messages, its runs and whether it
 * is loaded from its start, and asks for the answers it draws, by their run. `look` works one out.
 * A conversation holds only its newest `MAX_HISTORY_FILES` files: with that many, older ones may be
 * missing, so it counts as not loaded whole, and the press reads the task's list (#5262).
 */
export function citedAnswers(look: typeof citedPlace = citedPlace) {
  let kept: ReadonlyMap<string, Kept> = new Map();
  /** The files the last drawing held, in order, each as it reads. */
  let held: readonly string[] = [];
  return (
    items: readonly TranscriptItem[],
    runs: readonly Pick<Run, "id" | "anchorItemId">[],
    fromStart: boolean,
  ): ((answer: TranscriptItem, runId: string) => Cited | null) => {
    const questions = runQuestions(items, runs);
    const files: string[] = [];
    const names: string[] = [];
    const upTo = new Map<string, number>();
    let handed = 0;
    let whole = fromStart;
    for (const item of items) {
      handed += item.files?.length ?? 0;
      if (handed >= MAX_HISTORY_FILES || attachmentsCut(item)) whole = false;
      for (const each of citableFiles(item)) {
        files.push(JSON.stringify(each));
        names.push(each.file.name);
      }
      upTo.set(item.id, names.length);
    }
    // The first files that are the last drawing's too: an offer that looked at no others stands.
    let same = 0;
    while (same < files.length && files[same] === held[same]) same += 1;
    held = files;
    const before = kept;
    const now = new Map<string, Kept>();
    kept = now;
    const alike = (was: readonly Asked[], asked: readonly Asked[]) =>
      was.length === asked.length &&
      asked.every((each, at) => {
        const old = was[at]!;
        const count = each.before.length;
        return (
          each.id === old.id &&
          each.text === old.text &&
          count === old.before.length &&
          count <= same
        );
      });
    return (answer, runId) => {
      const reply = itemText(answer);
      const asked = questions.get(runId) ?? [];
      const count = upTo.get(answer.id) ?? 0;
      const was = before.get(answer.id);
      const stands =
        was !== undefined &&
        was.reply === reply &&
        was.whole === whole &&
        was.files === count &&
        count <= same &&
        alike(was.asked, asked);
      const cited = stands ? was.cited : look(reply, asked, names.slice(0, count), whole);
      now.set(answer.id, { reply, asked, files: count, whole, cited });
      return cited;
    };
  };
}
