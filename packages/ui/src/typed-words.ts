// What a page would lose if something else took its place: a dialog that is open, or words typed in
// a field that keeps them nowhere else. A link that shows what waits looks here first, and then
// leaves the person where they are (`Shell`).

/**
 * On a field, or what holds it: nothing typed there is lost when it leaves the screen or
 * Clawtrate restarts, as a message's draft is kept with its task, and a search only looks for
 * something.
 */
const KEEPS = '[data-keeps-words], [role="search"]';
const FIELDS =
  'textarea, input:is(:not([type]), [type="text"], [type="email"], [type="url"], [type="password"])';
/** The Work drawer closes for a chat as it does by hand, so it is none of these. */
const DIALOGS = 'dialog[open], [role="dialog"]:not(#work-panel), [role="alertdialog"]';

/** What each field held when it first took focus. Coming back to the window focuses it again. */
const began = new WeakMap<EventTarget, string>();

const isField = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement =>
  target instanceof HTMLElement && target.matches(FIELDS);

/** Follows the fields of the page, until the returned stop. */
export function watchTypedWords(doc: Document): () => void {
  const onFocus = ({ target }: FocusEvent) => {
    if (isField(target) && !began.has(target)) began.set(target, target.value);
  };
  doc.addEventListener("focusin", onFocus);
  return () => doc.removeEventListener("focusin", onFocus);
}

/** An incoming link leaves an active editor, recording, frame or dialog alone. */
export function leavingLoses(doc: Document): boolean {
  if (doc.activeElement?.tagName === "IFRAME" || doc.querySelector(".composer[data-draft]"))
    return true;
  if ([...doc.querySelectorAll(DIALOGS)].some((each) => each.getClientRects().length > 0))
    return true;
  return [...doc.querySelectorAll(FIELDS)].some(
    (field) =>
      isField(field) &&
      began.has(field) &&
      field.value !== began.get(field) &&
      !field.closest(KEEPS),
  );
}

/** How often what was typed is looked at again: a field that is saved or closed tells nobody. */
const LOOK_MS = 1000;

/**
 * Follows the words typed in the fields on `doc` that a restart would end (`KEEPS`, and a list's
 * search box, aside): `since` is when the last of them were typed, while one has text the person
 * hasn't sent, saved, taken back or closed; else null. It counts what was typed and never keeps or
 * tells it. `look` runs as that may have changed.
 */
export function followTyped(
  doc: Document,
  look: () => void,
): { since: () => number | null; stop: () => void } {
  const typed = new Map<HTMLInputElement | HTMLTextAreaElement, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const since = () => {
    for (const field of typed.keys())
      if (!field.isConnected || field.value.trim() === "" || field.value === began.get(field))
        typed.delete(field);
    if (typed.size === 0) {
      clearInterval(timer);
      timer = undefined;
    } else timer ??= setInterval(look, LOOK_MS);
    return typed.size > 0 ? Math.max(...typed.values()) : null;
  };
  const onInput = ({ target }: Event) => {
    if (!isField(target) || target.closest(`${KEEPS}, [role="combobox"]`)) return;
    if (!began.has(target)) began.set(target, "");
    typed.set(target, Date.now());
    look();
  };
  const unwatch = watchTypedWords(doc);
  doc.addEventListener("input", onInput, true);
  return {
    since,
    stop: () => {
      unwatch();
      doc.removeEventListener("input", onInput, true);
      clearInterval(timer);
    },
  };
}
