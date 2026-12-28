// What the desktop app keeps a second time of a page's unsent messages (#6853): the entries of the
// page's storage that a message's draft and a message on its way are made of, as they are there.
// Nothing is in them that isn't in that storage: a secret answer never is. Each is copied and given
// back whole, whatever it says.

/** One entry changed, null for gone. `count`: how many changes the page's storage has had by then. */
export type DraftChange = { name: string; value: string | null; count: number };
/** All of them, and the count they stand at. */
export type DraftCopy = { drafts: [name: string, value: string][]; count: number };
/**
 * `full`: the disk has no room for the copy. `stale`: the copy holds something that was sent,
 * emptied or deleted since, and could neither be written nor removed.
 */
export type DraftCopyState = { full: boolean; stale: boolean };

/** What the app's host does for its page. */
export type DraftCopyHost = {
  /** The copy as it stands, null for none. */
  draftCopy(): Promise<{ copy: DraftCopy | null; state: DraftCopyState }>;
  /** The page has these and no others. */
  draftsAre(all: DraftCopy): void;
  /** All that one step of the page changed: a draft that moved is never told as gone alone. */
  draftsChanged(changes: DraftChange[], atOnce: boolean): void;
  onDraftCopyState(listener: (state: DraftCopyState) => void): () => void;
};

const COPIED =
  /^clawtrate\.draft(?:-(?:entry|hand-to|chips|tasks|files|file-order|engine-files|held-files|private-files|arrived|sending|writing|answers|why|quotes))?\.(.*)$/s;
/** A draft of one engine, by its verified id: a chat's or a bot page's, or a reply in a thread. */
const OF_ENGINE = /^(?:engine:[^|]+\||\["engine:)/;

/** The draft that the entry `name` is a part of; null for an entry that isn't copied. */
export function copiedDraftOf(name: string): string | null {
  const key = COPIED.exec(name)?.[1];
  return key !== undefined && OF_ENGINE.test(key) ? key : null;
}
/**
 * Whether the entry `name` is part of an unsent message, by a fixed list of kinds. One that an old
 * version kept under an address says nothing of whose it is, and isn't copied.
 */
export const isCopiedDraft = (name: string): boolean => copiedDraftOf(name) !== null;
