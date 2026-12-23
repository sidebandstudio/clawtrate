// What a page would lose if something else took its place: a dialog that is open, or words typed in
// a field that keeps them nowhere else. A link that shows what waits looks here first, and then
// leaves the person where they are (`Shell`).

/**
 * On a field, or what holds it: nothing typed there is lost when it leaves the screen, as a
 * message's draft is kept with its task, and a search only looks for something.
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

/** Whether leaving the page as it is now would close a dialog or lose words typed on it. */
export function leavingLoses(doc: Document): boolean {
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
