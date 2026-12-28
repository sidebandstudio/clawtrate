import { isPressedForm } from "./bots/bot-forms.ts";
import { isFileOrder, isHeldFileList, isUnreadFileList } from "./kept-files.ts";
import { isKeptSend } from "./kept-sends.ts";

/**
 * Tells of each change to what this page keeps in the browser's storage, whichever code makes it:
 * a draft, a message on its way, a setting. The desktop app then has it written to the disk
 * (`typedOnDisk` in apps/desktop/src/main/typed-on-disk.ts). A message leaving its box, a Create
 * about to go with one, and changes to the lists of saved or unreadable files or to their order,
 * can't wait for a pause in typing: the next start finds a copy only by its name there.
 */
export function followStorageWrites(tell: (atOnce: boolean) => void): void {
  // On the prototype: a function set on the storage itself would be kept there as an item.
  const kept = Storage.prototype;
  const { setItem, removeItem } = kept;
  const isFiles = (key: string) => isHeldFileList(key) || isUnreadFileList(key) || isFileOrder(key);
  kept.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    if (this === localStorage) tell(isKeptSend(key) || isPressedForm(key, value) || isFiles(key));
  };
  kept.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    if (this === localStorage) tell(isFiles(key));
  };
}
