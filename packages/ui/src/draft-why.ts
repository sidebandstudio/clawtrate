// Why a message is back in its box (#5864), kept with the draft it became: also while its chat isn't
// drawn (Routines, another computer) and across a restart, until its words are sent or changed or
// the person dismisses it.
import { DICTATION_WORDS } from "./dictation.ts";
import {
  carry,
  holdsKept,
  isSecretDraft,
  onCarried,
  onDropped,
  readDraft,
  storage,
} from "./kept-drafts.ts";

export type Why = {
  id: string;
  title: string;
  reason: string | null;
  /** Something to look at, where nothing went wrong. */
  tone?: "warn";
  /** The draft's words before what is said of it, where they can be put back. */
  original?: string;
  /** Its message holds a file added beside a secret: `reason` may name that (`keptReason`). */
  private?: true;
};
/** What is said, and the words of the draft it is said of. */
type Said = { words: string; lines: readonly Why[] };

const NONE: readonly Why[] = [];
/** What is said once of several messages that came back for the same reason, by what one says. */
const OF_SEVERAL = [
  {
    one: {
      title: "This message wasn't sent.",
      reason: "Clawtrate closed before it went out. It's back here.",
    },
    all: {
      title: "These messages weren't sent.",
      reason: "Clawtrate closed before they went out. They're back here.",
    },
  },
  {
    one: {
      title: "Couldn't send this message.",
      reason: "The connection was lost. Your message is back here.",
    },
    all: {
      title: "Couldn't send these messages.",
      reason: "The connection was lost. They're back here.",
    },
  },
  {
    one: {
      title: "Couldn't confirm this message.",
      reason: "It may have arrived. Look in the chat before you send it again.",
    },
    all: {
      title: "Couldn't confirm these messages.",
      reason: "They may have arrived. Look in the chat before you send them again.",
    },
  },
];
const FIXED = OF_SEVERAL.flatMap(({ one, all }) => [one.reason, all.reason]);
const PRIVATE_REASON =
  "It has a private file. Check the message and its files before you send it again.";
/**
 * The reason that is kept for a message with a file added beside a secret (#6804): one of the app's
 * own that names nothing, never another's, as an engine's may name the file in any form.
 */
export const keptReason = (reason: string | null): string | null =>
  reason === null || FIXED.includes(reason) ? reason : PRIVATE_REASON;
type Line = Omit<Why, "id">;
/** Said of a draft whose dictated words were never settled; `original`, where they replaced some. */
export const checkDictated = (original: string | null): Omit<Why, "id"> => ({
  ...{ title: DICTATION_WORDS.left.title, reason: DICTATION_WORDS.left.reason, tone: "warn" },
  ...(original !== null && { original }),
});
const same = (a: Line, b: Line) => a.title === b.title && a.reason === b.reason;
/** `lines` with `line`, the latest last: the same twice is one, that speaks of all where it can. */
function withLine(lines: readonly Why[], line: Why): Why[] {
  const both = OF_SEVERAL.find(({ one, all }) => same(line, one) || same(line, all));
  const alike = (each: Line) =>
    same(each, line) || (both !== undefined && (same(each, both.one) || same(each, both.all)));
  const others = lines.filter((each) => !alike(each));
  const several = both !== undefined && others.length < lines.length;
  const isPrivate = line.private || lines.some((each) => alike(each) && each.private);
  return [
    ...others,
    { ...line, ...(several && both.all), ...(isPrivate && { private: true as const }) },
  ];
}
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
    if (now && !isSecretDraft(key)) {
      const lines = now.lines.map((line) =>
        line.private ? { ...line, reason: keptReason(line.reason) } : line,
      );
      storage().setItem(keptAt(key), JSON.stringify({ ...now, lines }));
    } else storage().removeItem(keptAt(key));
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
/** What is said at `key`, for a draft that is `words` now: beside others, the original would end those. */
function linesFor(key: string, words: string): readonly Why[] {
  const now = at(key);
  if (now === null || now.words === words) return now?.lines ?? NONE;
  return now.lines.map(({ original: _, ...line }) => line);
}
/** Says it of the draft as it is now, beside what is said of what else came back to it. */
export function sayWhy(key: string, line: Line): void {
  const { title, reason, tone, original } = line;
  const id = `why:${Date.now()}:${Math.random()}`;
  const words = readDraft(key);
  const lines = withLine(linesFor(key, words), {
    ...{ id, title, reason },
    ...(tone && { tone }),
    ...(original !== undefined && { original }),
    ...(line.private && { private: true as const }),
  });
  put(key, { words, lines });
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
  const words = readDraft(to);
  const lines = linesFor(from, words).reduce(withLine, linesFor(to, words));
  endWhy(from);
  if (lines.length > 0) put(to, { words, lines });
}

onCarried((from, to) => carry(said, from, to));
onDropped((which) => {
  for (const key of [...said.keys()]) if (which(key)) said.delete(key);
});
