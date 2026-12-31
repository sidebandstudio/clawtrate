import { isCopied, isStoredAppWrite } from "@clawtrate/core";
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
 * `copied` is told each part of an unsent message or a theme that was written, what it was before
 * and is now.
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
  // Flush the first change, once a second while typing, and at Create and discard.
  const routine = /^clawtrate\.draft\.engine:[^|]+\|routine-form\|/;
  let lastRoutine = "";
  let flushed = 0;
  const routineDue = (key: string, value: string) => {
    if (!routine.test(key)) return false;
    const now = Date.now();
    const recent = lastRoutine === key && now >= flushed && now - flushed < 1000;
    if (recent && value !== "null" && !value.startsWith('{"pending":true')) return false;
    lastRoutine = key;
    flushed = now;
    return true;
  };
  kept.setItem = function (this: Storage, key: string, value: string) {
    const copies = copied && this === localStorage && isCopied(key);
    const was = copies ? this.getItem(key) : null;
    setItem.call(this, key, value);
    if (this !== localStorage) return;
    const atOnce =
      isKeptSend(key) ||
      isPressedForm(key, value) ||
      immediate(key) ||
      takesAppOut(key, value) ||
      routineDue(key, value);
    tell(atOnce);
    if (copies) copied(key, was, value, atOnce);
  };
  kept.removeItem = function (this: Storage, key: string) {
    const copies = copied && this === localStorage && isCopied(key);
    const was = copies ? this.getItem(key) : null;
    removeItem.call(this, key);
    if (this === localStorage) {
      if (lastRoutine === key) lastRoutine = "";
      tell(immediate(key) || routine.test(key));
    }
    if (copies) copied(key, was, null, true);
  };
}
