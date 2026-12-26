// Two windows of one browser on the same chat (#5866): a message's draft is one, so what is written in
// one window is there in the other. The browser tells every other window of a change to its storage.
import { partOf, takeKept } from "./kept-drafts.ts";

/** Calls `read` now, and whenever another window changed what is kept of the draft `key`. */
export function followWindows(key: string, read: () => void): () => void {
  // No name: the browser's storage was emptied. The words on the screen stay.
  const heard = ({ key: name }: StorageEvent) => {
    if (name !== null && partOf(name, key) && takeKept(key)) read();
  };
  // Also as the page is shown again: one the browser had put away was told nothing meanwhile.
  const again = () => {
    if (takeKept(key)) read();
  };
  globalThis.addEventListener?.("storage", heard);
  globalThis.addEventListener?.("pageshow", again);
  takeKept(key);
  read();
  return () => {
    globalThis.removeEventListener?.("storage", heard);
    globalThis.removeEventListener?.("pageshow", again);
  };
}
