// A link in a bot's reply never reads a path. The engine points a reply's link to a file in the
// bot's folder at the file it handed this task, `clawtrate://file/<engine>/<task>/<file>`. Each
// file card in the chat offers its own open under that exact reference, so the link opens the
// file as its card does. The list unmounts a card far off screen, so the chat keeps an open for
// each file it holds (`ChatFileLinks`). Any other reference is the link's words alone.
import { createContext, type Dispatch, type RefObject } from "react";

export const FILE_LINK = "clawtrate://file/";

export const fileReference = (engine: string, task: string, file: string) =>
  FILE_LINK + [engine, task, file].map(encodeURIComponent).join("/");

export function createFileLinks() {
  const opens = new Map<string, () => void>();
  let held: ReadonlyMap<string, () => void> = new Map();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };
  return {
    offer(reference: string, open: () => void) {
      opens.set(reference, open);
      changed();
      return () => {
        if (opens.get(reference) !== open) return;
        opens.delete(reference);
        changed();
      };
    },
    /** The opens of every file the chat holds, for those with no card on screen. */
    hold(files: ReadonlyMap<string, () => void>) {
      held = files;
      changed();
    },
    opener: (reference: string) => opens.get(reference) ?? held.get(reference) ?? null,
    /** Changes with each open offered or taken back, for a view that reads many links at once. */
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type FileLinks = ReturnType<typeof createFileLinks>;

export const FileLinksContext = createContext<FileLinks | null>(null);

/** Whether the chat is in front: one covered by another stays mounted. */
export const ChatInFrontContext = createContext(true);

/** Brings the chat to the page that begins with `page`, where its revisions are drawn. */
export const ShowPageContext = createContext<((page: string, title: string) => void) | null>(null);

export type AppField = {
  page: RefObject<{
    measureInWindow(done: (x: number, y: number, width: number, height: number) => void): void;
  } | null>;
  top: number;
  bottom: number;
};
export type AppFieldReport =
  | (AppField & { tapped: boolean })
  | { page: AppField["page"]; blur: true }
  | { page: AppField["page"]; layout: true };
export const AppFieldContext = createContext<Dispatch<AppFieldReport> | null>(null);

/** Opens a saved app over the chat it was made in. */
export const OpenAppContext = createContext<((appId: string) => void) | null>(null);
