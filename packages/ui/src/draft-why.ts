// Why a message is back in its box (#5864), kept with the draft it became: also while its chat isn't
// drawn (Routines, another computer) and across a restart, until its words are sent or changed or
// the person dismisses it.
import { holdsKept, isSecretDraft, onDropped, readDraft, storage } from "./kept-drafts.ts";

export type Why = { id: string; title: string; reason: string | null };
/** What is said, and the words of the draft it is said of. */
type Said = { words: string; lines: readonly Why[] };

const NONE: readonly Why[] = [];
/** By draft key, once looked for in the browser's storage: null for none. */
const said = new Map<string, Said | null>();
const readers = new Set<() => void>();
export function onWhy(read: () => void): () => void {
  readers.add(read);
  return () => void readers.delete(read);
}
const keptAt = (key: string) => `clawtrate.draft-why.${key}`;

function stored(key: string): Said | null {
  try {
    const kept = JSON.parse(storage().getItem(keptAt(key)) ?? "null") as Partial<Said> | null;
    if (typeof kept?.words !== "string" || !Array.isArray(kept.lines)) return null;
    // Of a message with no words, what else it held says whether it is there still.
    const quoted = () => storage().getItem(`clawtrate.draft-quotes.${key}`) !== null;
    if (kept.words === "" && !holdsKept(key) && !quoted()) return null;
    return { words: kept.words, lines: kept.lines };
  } catch {
    return null;
  }
}
function at(key: string): Said | null {
  if (!said.has(key)) said.set(key, stored(key));
  return said.get(key)!;
}
function put(key: string, now: Said | null): void {
  said.set(key, now);
  try {
    // With the words it is said of, so for a secret's it stays in this window, as they do.
    if (now && !isSecretDraft(key)) storage().setItem(keptAt(key), JSON.stringify(now));
    else storage().removeItem(keptAt(key));
  } catch {
    // Storage may be full or unavailable; it is still said in this window.
  }
  for (const read of [...readers]) read();
}

/** Why the draft of `key` is in its box, the latest last; none once its words are others. */
export function whyBack(key: string): readonly Why[] {
  const now = at(key);
  return now !== null && now.words === readDraft(key) ? now.lines : NONE;
}
/** Says it of the draft as it is now, beside what is said of what else came back to it. */
export function sayWhy(key: string, { title, reason }: Omit<Why, "id">): void {
  const others = (at(key)?.lines ?? NONE).filter(
    (each) => each.title !== title || each.reason !== reason,
  );
  const id = `why:${Date.now()}:${Math.random()}`;
  put(key, { words: readDraft(key), lines: [...others, { id, title, reason }] });
}
/** The person dismissed `id`; without one, all of it: the draft was sent, or its words changed. */
export function endWhy(key: string, id?: string): void {
  const now = at(key);
  if (now === null) return;
  const lines = id === undefined ? NONE : now.lines.filter((each) => each.id !== id);
  put(key, lines.length > 0 ? { ...now, lines } : null);
}
/** The draft of `from` went to `to` (`followDraft`), as part of what is there. */
export function moveWhy(from: string, to: string): void {
  const lines = [...(at(to)?.lines ?? NONE), ...(at(from)?.lines ?? NONE)];
  endWhy(from);
  if (lines.length > 0) put(to, { words: readDraft(to), lines });
}

onDropped((which) => {
  for (const key of [...said.keys()]) if (which(key)) said.delete(key);
});
