// What the desktop app keeps a second time of what is typed in its page and not sent or saved (#6853):
// the entries of the page's storage that hold it, as they are there. That is a message's draft, a
// message on its way, a form, an answer, a note, words on a page of Settings and an app entry waiting to save.
// An app entry can be kept here alone when storage is full. A secret answer is never copied. The
// themes a person made and the one in use are in the same copy (#6863), by a fixed list of their own.

/** The receipt for one write, and the fingerprint of any browser value it replaces. */
type Receipt = { token: string; prior?: string };
/** One entry as it is now, null for gone. */
export type DraftChange = { name: string; value: string | null; only?: Receipt };
/** App entries kept only in the file, by storage name and the receipt for that exact write. */
type Only = { only?: [name: string, receipt: Receipt][] };
/** All of them, under the id that the page's storage they are a copy of has too. */
export type DraftCopy = Only & { id: string; drafts: [name: string, value: string][] };
/** `id`: the one the copy on the disk has. `full`: the disk has no room for what is newer. */
export type DraftCopyState = { id: string | null; full: boolean; copied?: string[] };

/** What the app's host does for its page. */
export type DraftCopyHost = {
  /** The copy as it stands, null for none. */
  draftCopy(): Promise<DraftCopy | null>;
  /**
   * The page has these and no others. Without an id they get a new one. `aside`: what is on the
   * disk is put aside first, as the page couldn't take it.
   */
  draftsAre(all: Only & { id: string | null; drafts: DraftCopy["drafts"]; aside: boolean }): void;
  /** All that one step of the page changed: a draft that moved is never told as gone alone. */
  draftsChanged(changes: DraftChange[], atOnce: boolean): void;
  /** Hears the state once the page said what it has, and as it changes. */
  onDraftCopyState(listener: (state: DraftCopyState) => void): () => void;
};
/** The mode and the colours in the copy, as a page's first picture is painted from them. */
export type CopiedTheme = { id: string; theme: string | null; paint: string | null };

const COPIED =
  /^clawtrate\.draft(?:-(?:entry|app|hand-to|chips|tasks|files|file-order|engine-files|held-files|unread-files|private-files|arrived|sending|joining|writing|why|quotes|editing))?\.(.*)$/s;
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

/** What the choice of a theme writes (packages/ui/src/appearance/store.ts), but the pictures' size. */
const THEMES = new Set(
  [
    "saved-themes",
    "theme-settings",
    "themes",
    "theme",
    "extended",
    "bubbles",
    "paint",
    "appearance-stamp",
  ].map((key) => `clawtrate.${key}`),
);
export const isThemeEntry = (name: string): boolean => THEMES.has(name);
/** Whether the entry `name` is in the copy. */
export const isCopied = (name: string): boolean => isCopiedDraft(name) || isThemeEntry(name);

const themeIds = (list: string | null): unknown[] => {
  try {
    const all: unknown = JSON.parse(list ?? "[]");
    return Array.isArray(all) ? all.map((each) => (each as { id?: unknown } | null)?.id) : [];
  } catch {
    return [];
  }
};
/** Whether a theme that was in the entry `name` isn't now. */
export function losesTheme(name: string, was: string, value: string | null): boolean {
  if (name !== "clawtrate.saved-themes") return false;
  const left = new Set(themeIds(value));
  return themeIds(was).some((id) => !left.has(id));
}
