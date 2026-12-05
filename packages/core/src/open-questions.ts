// "Waiting for you" for a task whose `needs_` question outlived the gateway's wait
// (`late-questions.ts`). Once the gateway's question has ended, nothing the task list reads says a
// question is open, so the app keeps a hint with the person's preferences on the gateway
// (`users.prefs`, key `clawtrate.openQuestions`): one entry a task, `{ key, session, since }`, the
// task's key, its incarnation (the gateway's session id and its `lifecycleRevision`, which a
// reset changes while the id stays) and a time. Nothing the bot wrote is in it.
//
// It is believed only for the same session: a list row whose session id differs is not waiting,
// and the entry goes at the next write. The card is always drawn from the conversation's own
// record, and the same reconciliation adds and removes a task's entry whenever that record
// changes. It can be wrong in two ways: no device of the person's was connected when the question
// ended (the task shows waiting once it is opened here), or it was answered from another app (it
// shows waiting until it is opened here). A connection with no user profile keeps it on the device.

import { utf8Bytes } from "./bytes.ts";

export const OPEN_QUESTIONS_PREF_KEY = "clawtrate.openQuestions";
/** The stored value's size in UTF-8, well under the gateway's 4,096-byte bound for a preference. */
export const MAX_OPEN_QUESTIONS_BYTES = 3_584;
/** Entries a stored value can hold at most, whatever their size (the state's bound). */
export const MAX_OPEN_QUESTIONS = 64;

export type OpenQuestion = { key: string; session: string; since: number };

const KEY = /^agent:[^\s]{1,400}$/;
const SESSION = /^[^\s]{1,200}$/;

const plain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};
const own = (record: Record<string, unknown>, name: string): unknown =>
  Object.hasOwn(record, name) ? record[name] : undefined;

/** The stored value's size, as the gateway measures it. */
export const openQuestionsBytes = (open: OpenQuestion[]) =>
  utf8Bytes(JSON.stringify({ open })).length;

/** The hint as the gateway keeps it: own fields of plain records, exact kinds; the rest dropped. */
export function parseOpenQuestions(raw: unknown): OpenQuestion[] {
  const list = plain(raw) ? own(raw, "open") : undefined;
  if (!Array.isArray(list)) return [];
  const out: OpenQuestion[] = [];
  for (const each of list) {
    if (out.length >= MAX_OPEN_QUESTIONS || !plain(each)) continue;
    const key = own(each, "key");
    const session = own(each, "session");
    const since = own(each, "since");
    if (
      typeof key === "string" &&
      KEY.test(key) &&
      typeof session === "string" &&
      SESSION.test(session) &&
      typeof since === "number" &&
      Number.isFinite(since) &&
      !out.some((kept) => kept.key === key) &&
      openQuestionsBytes([...out, { key, session, since }]) <= MAX_OPEN_QUESTIONS_BYTES
    )
      out.push({ key, session, since });
  }
  return out;
}

/**
 * The hint with one task's entry made what its record says: `open` while it has an open question
 * in session `session`. An entry of another session is replaced; a new one is added only while it
 * fits, never by dropping another. Null when nothing changes.
 */
export function reconcileOpenQuestion(
  hint: OpenQuestion[],
  key: string,
  session: string,
  open: boolean,
  now: number,
): OpenQuestion[] | null {
  const mine = hint.find((entry) => entry.key === key);
  if (open && mine?.session === session) return null;
  if (!open && !mine) return null;
  const others = hint.filter((entry) => entry.key !== key);
  if (!open) return others;
  if (!KEY.test(key) || !SESSION.test(session)) return mine ? others : null;
  const next = [...others, { key, session, since: now }];
  if (next.length > MAX_OPEN_QUESTIONS || openQuestionsBytes(next) > MAX_OPEN_QUESTIONS_BYTES)
    return mine ? others : null;
  return next;
}

/** The hint without the entries a list row says belong to another session of their task. */
export function withoutStale(
  hint: OpenQuestion[],
  sessionOf: (key: string) => string | null | undefined,
): OpenQuestion[] {
  return hint.filter((entry) => {
    const session = sessionOf(entry.key);
    return session === undefined || session === null || session === entry.session;
  });
}

/** A task's entry, when it is for the session its row shows: what its "Waiting for you" counts from. */
export function openQuestionOf(
  hint: OpenQuestion[],
  key: string,
  session: string | null | undefined,
): OpenQuestion | null {
  const entry = hint.find((each) => each.key === key);
  return entry && session && entry.session === session ? entry : null;
}
