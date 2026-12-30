// A key that is held down presses nothing (#5578). A browser turns each repeat of a held Enter into
// another press of the button that has the keyboard, and lets a held Space press it once let go, also
// where the key went down elsewhere: on another button, or in another window. One of those buttons
// may allow something or send it. So this one place, for the whole page, leaves only a new press.
//
// It goes by the browser's own word for a repeat (`event.repeat`) and keeps nothing itself: a release
// that never came can't hold back the next press. A press by mouse, touch or a screen reader isn't a
// key, so it is never held back either.
//
// It covers what the browser presses. A field or card that acts on a key itself, such as ⌘↵ on an
// approval, looks at `event.repeat` there.

/** What Enter or Space presses, by the browser alone. Enter in a field sends the form it is in. */
const ENTER = "button, summary, input";
const SPACE = "button, summary, input:is([type='checkbox'], [type='radio'])";

type Key = { isComposing?: boolean; keyCode?: number };

/** Safari can end composition just before the key that accepts a suggestion, marked 229. */
export function composing(event: Key & { nativeEvent?: Key }): boolean {
  return (
    (event.nativeEvent ?? event).isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  );
}

/** Whether this is a held key's repeat that the browser would make a press of. */
export function pressesAgain(
  event: Pick<KeyboardEvent, "key" | "repeat" | "isComposing" | "keyCode" | "target">,
): boolean {
  if (!event.repeat || composing(event)) return false;
  const pressed = event.key === "Enter" ? ENTER : event.key === " " ? SPACE : null;
  return pressed !== null && (event.target as Partial<Element> | null)?.matches?.(pressed) === true;
}

/** Keeps held keys from pressing anything on the page, until the returned stop. */
export function ignoreHeldKeys(page: Window): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (pressesAgain(event)) event.preventDefault();
  };
  // On its way down, before a card or a dialog that stops the key from going further.
  page.addEventListener("keydown", onKey, { capture: true });
  return () => page.removeEventListener("keydown", onKey, { capture: true });
}
