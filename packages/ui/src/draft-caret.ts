// Where the person was in a chat's unsent words as they opened a task from a link there: Back finds
// the caret or the selection in the same place (#6488). In memory only, and only for that way back:
// a chat opened any other way starts at the end of its words, as ever.
import { canFocus } from "./chat-focus.ts";
import { MAX_LAST_READ } from "./return-place.ts";

type Field = Pick<
  HTMLTextAreaElement,
  "value" | "selectionStart" | "selectionEnd" | "selectionDirection"
>;
/** `typing`: the link was the draft's own, so the box has the keyboard again too. */
export type DraftCaret = Field & { typing: boolean };

/** The message box drawn in `main`, if one is. */
export const messageBox = (main: Element | null): HTMLTextAreaElement | null =>
  main?.querySelector<HTMLTextAreaElement>(".composer-input") ?? null;

/** By engine and task (`chatOn`). */
const carets = new Map<string, DraftCaret>();

/** The person leaves `chat` by a link: `field` is its message box as it is now. */
export function leaveDraft(chat: string, field: Field | null, typing: boolean): void {
  carets.delete(chat);
  if (!field) return;
  const { value, selectionStart, selectionEnd, selectionDirection } = field;
  carets.set(chat, { value, selectionStart, selectionEnd, selectionDirection, typing });
  if (carets.size > MAX_LAST_READ) carets.delete(carets.keys().next().value!);
}

/** What `leaveDraft` kept of `chat`, once: the chat is shown again now, by Back or not. */
export function takeCaret(chat: string): DraftCaret | null {
  const caret = carets.get(chat) ?? null;
  carets.delete(chat);
  return caret;
}

/**
 * Back is in the chat `caret` was kept of, its box `field`. Words changed meanwhile keep the place
 * they opened with. The keyboard comes along only from `conversation` or from nowhere: what else has
 * it, another control or a dialog, keeps it.
 */
export function resumeDraft(
  field: HTMLTextAreaElement | null,
  caret: DraftCaret,
  conversation: Element | null,
): void {
  if (!field) return;
  if (field.value === caret.value)
    field.setSelectionRange(caret.selectionStart, caret.selectionEnd, caret.selectionDirection);
  const now = document.activeElement;
  const free = now === null || now === document.body || conversation?.contains(now);
  if (!caret.typing || !free || !canFocus(field)) return;
  if (!document.querySelector('[aria-modal="true"]')) field.focus({ preventScroll: true });
}
