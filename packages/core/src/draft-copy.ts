// What the desktop app keeps a second time of a page's unsent messages (#6853): the entries of the
// page's storage that a message's draft and a message on its way are made of, as they are there.
// Nothing is in them that isn't in that storage: a secret answer never is.

/** One entry changed, null for gone. `count`: how many changes the page's storage has had by then. */
export type DraftChange = { name: string; value: string | null; count: number };
/** All of them, and the count they stand at. */
export type DraftCopy = { drafts: [name: string, value: string][]; count: number };

/** What the app's host does for its page. */
export type DraftCopyHost = {
  /** The copy as it stands, null for none; and whether the disk has no room for it. */
  draftCopy(): Promise<{ copy: DraftCopy | null; full: boolean }>;
  /** The page has these and no others. */
  draftsAre(all: DraftCopy): void;
  /** All that one step of the page changed: a draft that moved is never told as gone alone. */
  draftsChanged(changes: DraftChange[], atOnce: boolean): void;
  onDraftsFull(listener: (full: boolean) => void): () => void;
};

const COPIED =
  /^clawtrate\.draft(?:-(?:hand-to|chips|tasks|files|file-order|engine-files|held-files|private-files|arrived|sending|writing|answers|why|quotes))?\./;
/** Words of a form or an answer are kept under this name, apart from messages. */
const FORMS = "clawtrate.draft.kept/";

/** Whether the entry `name` is part of an unsent message, by a fixed list of kinds. */
export const isCopiedDraft = (name: string): boolean =>
  COPIED.test(name) && !name.startsWith(FORMS);
