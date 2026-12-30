// Whether a button that decides something has stood still long enough for a press to be meant for it
// (#7286). Another device can answer the request above: it folds away and the next one comes to stand
// where it was, under a pointer on its way to the first. So a press counts only once the button has
// been where it is for half a second, as in the question that lets a device in (`useSettled`).
//
// What the person scrolls themselves, in the chat the card is in, moves nothing under them; what the
// chat scrolls itself does (`scrolledByChat`). And what their press opens in a card that was there
// already, such as its form, can be pressed at once. A key goes to the button that has the keyboard,
// wherever that has moved to, so for a key only the card itself has to have been there.

export const STILL_MS = 500;
/** How often the buttons are looked at, while there are any. A press looks for itself. */
const LOOK_MS = 100;
/** For this long after a wheel, a finger or a scroll key, a scroll is the person's own. */
const BY_HAND_MS = 300;
/** Pixels that are no move: a layout rounds. */
const SAME_PX = 2;

type Place = { top: number; left: number; /** Its top in what scrolls. */ inside: number };
/** `still`: a press by pointer counts. `there`: its card has been there, so a key's counts. */
export type Stands = { still: boolean; there: boolean };
type Watched = {
  place: Place;
  since: number;
  /** When it was looked at last. */
  looked: number;
  told: Stands;
  tell: (stands: Stands) => void;
};

const watched = new Map<Element, Watched>();
/** When each card that decides something was first seen. */
const cards = new WeakMap<Element, number>();
/** When each chat was last scrolled by the person, and by itself. */
const byHand = new WeakMap<Element, number>();
const byItself = new WeakMap<Element, number>();
let stop: (() => void) | null = null;

/** The chat `scroller` is about to scroll, or has scrolled, by no hand: to follow its end, say. */
export const scrolledByChat = (scroller: Element): void =>
  void byItself.set(scroller, performance.now());

const cardOf = (element: Element): Element => element.closest(".request") ?? element;
const chatOf = (element: Element): Element | null => element.closest(".transcript");
function placeOf(element: Element): Place {
  const { top, left } = element.getBoundingClientRect();
  return { top, left, inside: top + (chatOf(element)?.scrollTop ?? 0) };
}
const apart = (a: number, b: number) => Math.abs(a - b) > SAME_PX;

function look(element: Element, now: number): boolean {
  const each = watched.get(element);
  if (each === undefined) return true;
  const place = placeOf(element);
  const was = each.place;
  if (apart(place.top, was.top) || apart(place.left, was.left)) {
    const chat = chatOf(element);
    const scrolled = !apart(place.inside, was.inside) && !apart(place.left, was.left);
    const theirs =
      chat !== null &&
      now - (byHand.get(chat) ?? -Infinity) < BY_HAND_MS &&
      (byItself.get(chat) ?? -Infinity) < each.looked;
    if (!(scrolled && theirs)) each.since = now;
    each.place = place;
  }
  each.looked = now;
  const still = now - each.since >= STILL_MS;
  const there = cardStands(element);
  if (still !== each.told.still || there !== each.told.there) {
    each.told = { still, there };
    each.tell(each.told);
  }
  return still;
}

const SCROLL_KEYS = ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "];
function begin(): () => void {
  const hand = (event: Event) => {
    const chat = scrolledIn(event);
    if (chat) byHand.set(chat, performance.now());
  };
  // A key as it comes out of the page: one that a control took itself scrolled nothing.
  const kinds = ["wheel", "touchmove", "pointermove", "keydown"];
  for (const kind of kinds)
    window.addEventListener(kind, hand, { capture: kind !== "keydown", passive: true });
  const timer = setInterval(() => {
    const now = performance.now();
    for (const element of [...watched.keys()]) look(element, now);
  }, LOOK_MS);
  return () => {
    clearInterval(timer);
    for (const kind of kinds)
      window.removeEventListener(kind, hand, { capture: kind !== "keydown" });
  };
}

/**
 * The chat that the person scrolls by this, or null: by a wheel or a finger over it, its scroll bar, or
 * a scroll key pressed in it that no control took.
 */
function scrolledIn(event: Event): Element | null {
  const target = event.target as Partial<Element> | null;
  const chat = target?.closest?.(".transcript") ?? null;
  if (event.type === "pointermove")
    return (event as PointerEvent).buttons !== 0 && target === chat ? chat : null;
  if (event.type !== "keydown") return chat;
  const takes = target?.matches?.(
    "button, a, input, textarea, select, summary, [role='radio'], [role='checkbox']",
  );
  const scrolls = SCROLL_KEYS.includes((event as KeyboardEvent).key);
  return scrolls && !takes && !event.defaultPrevented ? chat : null;
}

/** Watches the button `element` until the returned stop. `tell` hears each change, and the first state at once. */
export function watchStill(element: Element, tell: (stands: Stands) => void): () => void {
  const now = performance.now();
  const card = cardOf(element);
  const seen = cards.get(card) ?? now;
  cards.set(card, seen);
  const still = now - seen >= STILL_MS;
  const told = { still, there: still };
  const since = still ? -Infinity : seen;
  watched.set(element, { place: placeOf(element), since, looked: now, told, tell });
  tell(told);
  stop ??= begin();
  return () => {
    watched.delete(element);
    if (watched.size > 0) return;
    stop?.();
    stop = null;
  };
}

/**
 * Opening or closing the form, or changing its validation message, moves its own buttons.
 * Measure after focus and the chat's mutation observer have placed them, before the next press.
 * Keep any wait already in progress. Other cards moved by this one still have to settle.
 */
export function formChangedByHand(card: Element): void {
  queueMicrotask(() => {
    for (const [element, each] of watched) {
      if (cardOf(element) === card) each.place = placeOf(element);
    }
  });
}

/** Whether a press on the button by pointer counts now. One that isn't watched counts. */
export const standsStill = (element: Element): boolean => look(element, performance.now());

/** Whether a key pressed in the card that `element` is in counts now: the card has been there. */
export function cardStands(element: Element | null | undefined): boolean {
  const seen = element?.closest && cards.get(cardOf(element));
  return seen === undefined || performance.now() - seen >= STILL_MS;
}
