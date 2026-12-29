import { isCopiedDraft, isStoredAppWrite } from "@clawtrate/core";
import { isPressedForm } from "./bots/bot-forms.ts";
import { takesAppOut } from "./kept-drafts.ts";
import { isFileOrder, isHeldFileList, isUnreadFileList } from "./kept-files.ts";
import { isKeptSend } from "./kept-sends.ts";

/**
 * Tells of each change to what this page keeps in the browser's storage, whichever code makes it:
 * a draft, a message on its way, a setting. The desktop app then has it written to the disk
 * (`typedOnDisk` in apps/desktop/src/main/typed-on-disk.ts). A message leaving its box, a Create
 * about to go with one, and changes to the lists of saved or unreadable files or to their order,
 * can't wait for a pause in typing: the next start finds a copy only by its name there. Nor can an
 * app that was taken out of a draft: its words must not come back with it.
 * An app entry can go to the engine as soon as it is made. A refusal must stop it going again.
 */
export function followStorageWrites(
  tell: (atOnce: boolean) => void,
  copied?: (name: string, was: string | null, value: string | null, atOnce: boolean) => void,
): void {
  // On the prototype: a function set on the storage itself would be kept there as an item.
  const kept = Storage.prototype;
  const { setItem, removeItem } = kept;
  const immediate = (key: string) =>
    isHeldFileList(key) || isUnreadFileList(key) || isFileOrder(key) || isStoredAppWrite(key);
  kept.setItem = function (this: Storage, key: string, value: string) {
    const copies = copied && this === localStorage && isCopiedDraft(key);
    const was = copies ? this.getItem(key) : null;
    setItem.call(this, key, value);
    if (this !== localStorage) return;
    const atOnce =
      isKeptSend(key) || isPressedForm(key, value) || immediate(key) || takesAppOut(key, value);
    tell(atOnce);
    if (copies) copied(key, was, value, atOnce);
  };
  kept.removeItem = function (this: Storage, key: string) {
    const copies = copied && this === localStorage && isCopiedDraft(key);
    const was = copies ? this.getItem(key) : null;
    removeItem.call(this, key);
    if (this === localStorage) tell(immediate(key));
    if (copies) copied(key, was, null, true);
  };
}
