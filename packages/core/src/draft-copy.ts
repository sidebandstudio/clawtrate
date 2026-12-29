// What the desktop app keeps a second time of what is typed in its page and not sent or saved (#6853):
// the entries of the page's storage that hold it, as they are there. That is a message's draft, a
// message on its way, a form, an answer, a note, words on a page of Settings and an app entry waiting to save.
// Nothing is in them that isn't in that storage: a secret answer never is. Each is copied and given
// back whole, whatever it says.

/** One entry as it is now, null for gone. */
export type DraftChange = { name: string; value: string | null };
/** All of them, under the id that the page's storage they are a copy of has too. */
export type DraftCopy = { id: string; drafts: [name: string, value: string][] };
/** `id`: the one the copy on the disk has. `full`: the disk has no room for what is newer. */
export type DraftCopyState = { id: string | null; full: boolean };

/** What the app's host does for its page. */
export type DraftCopyHost = {
  /** The copy as it stands, null for none. */
  draftCopy(): Promise<DraftCopy | null>;
  /**
   * The page has these and no others. Without an id they get a new one. `aside`: what is on the
   * disk is put aside first, as the page couldn't take it.
   */
  draftsAre(all: { id: string | null; drafts: DraftCopy["drafts"]; aside: boolean }): void;
  /** All that one step of the page changed: a draft that moved is never told as gone alone. */
  draftsChanged(changes: DraftChange[], atOnce: boolean): void;
  /** Hears the state once the page said what it has, and as it changes. */
  onDraftCopyState(listener: (state: DraftCopyState) => void): () => void;
};

const COPIED =
  /^clawtrate\.draft(?:-(?:entry|app|hand-to|chips|tasks|files|file-order|engine-files|held-files|unread-files|private-files|arrived|sending|writing|why|quotes))?\.(.*)$/s;
/** A draft of one engine, by its verified id: a chat's or a bot page's, or a reply in a thread. */
const OF_ENGINE = /^(?:(?:kept\/)?engine:[^|]+\||\["engine:)/;
/** What is typed over a bot's own instructions, by its engine and the bot. */
const INSTRUCTIONS = /^clawtrate\.instructions-draft\.([^\n]+\n.*)$/s;

export const isStoredAppWrite = (name: string): boolean =>
  /^clawtrate\.app-writes\.[\w-]+\.[\w-]+:[\w-]+$/.test(name);

/** The draft that the entry `name` is a part of; null for an entry that isn't copied. */
export function copiedDraftOf(name: string): string | null {
  if (isStoredAppWrite(name)) return name;
  const instructions = INSTRUCTIONS.exec(name)?.[1];
  if (instructions !== undefined) return instructions;
  const key = COPIED.exec(name)?.[1];
  return key !== undefined && OF_ENGINE.test(key) ? key : null;
}
/**
 * Whether the entry `name` holds something typed and not sent or saved, by a fixed list of kinds. One that an old
 * version kept under an address says nothing of whose it is, and isn't copied.
 */
export const isCopiedDraft = (name: string): boolean => copiedDraftOf(name) !== null;
