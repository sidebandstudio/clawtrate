// "Waiting for you" for a task whose `needs_` question outlived the gateway's wait
// (`late-questions.ts`). Once the gateway's question has ended, nothing the task list reads says a
// question is open, so the app keeps a hint with the person's preferences on the gateway
// (`users.prefs`, key `clawtrate.openQuestions`): each open question's task and its gateway id.
// It is a hint for the list and nothing else. The card is always drawn from the conversation's own
// record, and when the hint and the record disagree, the record wins the moment the task is open:
// the same reconciliation adds and removes entries, on every path, apart from any press.
//
// It can be wrong in three ways: no device of the person's was connected when the question ended
// (the task shows waiting only once it is opened here); it was answered from another app (it shows
// waiting until it is opened here); a connection with no user profile keeps it on the device.

export const OPEN_QUESTIONS_PREF_KEY = "clawtrate.openQuestions";
/** Entries kept, the oldest dropped first: about 4 KiB, the gateway's bound for one preference. */
export const MAX_OPEN_QUESTIONS = 30;

/**
 * One open question: its task's key, its id (`openQuestionId`), and when it was seen open. The
 * gateway's question record names its run and its questions but not the tool call, so a question
 * is known by its run and its first question's id, which both the record and the call carry.
 */
export type OpenQuestion = { key: string; id: string; since: number };

const KEY = /^agent:[^\s]{1,400}$/;
const ID = /^[^\s]{1,400}$/;

/** A question's id in the hint: its run and its first question's `id`. */
export const openQuestionId = (runId: string, questionId: string) => `${runId}/${questionId}`;

/** The hint as the gateway keeps it; anything else in it is dropped. */
export function parseOpenQuestions(raw: unknown): OpenQuestion[] {
  const list = Array.isArray((raw as { open?: unknown } | null)?.open)
    ? ((raw as { open: unknown[] }).open as unknown[])
    : [];
  const out: OpenQuestion[] = [];
  for (const each of list) {
    const entry = each as Partial<OpenQuestion> | null;
    if (
      typeof entry?.key === "string" &&
      KEY.test(entry.key) &&
      typeof entry.id === "string" &&
      ID.test(entry.id) &&
      typeof entry.since === "number" &&
      Number.isFinite(entry.since) &&
      !out.some((kept) => kept.id === entry.id)
    )
      out.push({ key: entry.key, id: entry.id, since: entry.since });
  }
  return out.slice(-MAX_OPEN_QUESTIONS);
}

/**
 * The hint with one task's entries made what its record says: `open` are the gateway ids of its
 * open questions now, `seen` every question its loaded record holds. An entry for a question the
 * record doesn't hold (an earlier page not loaded) stays. Null when nothing changes.
 */
export function reconcileOpenQuestions(
  hint: OpenQuestion[],
  key: string,
  open: string[],
  seen: string[],
  now: number,
): OpenQuestion[] | null {
  const others = hint.filter((entry) => entry.key !== key);
  const mine = hint.filter((entry) => entry.key === key);
  const kept = mine.filter((entry) => open.includes(entry.id) || !seen.includes(entry.id));
  const added = open
    .filter((id) => !mine.some((entry) => entry.id === id))
    .map((id) => ({ key, id, since: now }));
  if (kept.length === mine.length && added.length === 0) return null;
  return [...others, ...kept, ...added].slice(-MAX_OPEN_QUESTIONS);
}

/** The hint with one question added, as when the gateway says it ended unanswered. */
export function addOpenQuestion(hint: OpenQuestion[], entry: OpenQuestion): OpenQuestion[] | null {
  if (hint.some((each) => each.id === entry.id)) return null;
  return [...hint, entry].slice(-MAX_OPEN_QUESTIONS);
}

/** The oldest open question of a task, which its row's "Waiting for you" counts from. */
export function openQuestionOf(hint: OpenQuestion[], key: string): OpenQuestion | null {
  return hint.find((entry) => entry.key === key) ?? null;
}
