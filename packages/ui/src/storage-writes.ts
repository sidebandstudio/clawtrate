import { isKeptSend } from "./kept-sends.ts";

/**
 * Tells of each change to what this page keeps in the browser's storage, whichever code makes it:
 * a draft, a message on its way, a setting. The desktop app then has it written to the disk
 * (`typedOnDisk` in apps/desktop/src/main/typed-on-disk.ts), `atOnce` for a message about to leave
 * its box.
 */
export function followStorageWrites(tell: (atOnce: boolean) => void): void {
  // On the prototype: a function set on the storage itself would be kept there as an item.
  const kept = Storage.prototype;
  const { setItem, removeItem } = kept;
  kept.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    if (this === localStorage) tell(isKeptSend(key));
  };
  kept.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    if (this === localStorage) tell(false);
  };
}
