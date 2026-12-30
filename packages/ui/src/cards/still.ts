// When a request is answered elsewhere, the next decision can move under a pointer on its
// way to the first (#7286). Remember the places decisions leave for half a second. The chat
// following a reply through otherwise empty space never makes a decision unavailable.
export const STILL_MS = 500;
const LOOK_MS = 100;

type Place = Pick<DOMRect, "top" | "left" | "right" | "bottom">;
type Watched = {
  card: Element;
  place: Place;
  ready: boolean;
  tell: (ready: boolean) => void;
};
type Vacated = { button: Element; card: Element; place: Place; until: number; byHand?: boolean };

const watched = new Map<Element, Watched>();
const cards = new WeakMap<Element, number>();
// A card can briefly have no buttons between one set of choices and the next.
const lastPlaces = new WeakMap<Element, Vacated[]>();
let recent: Vacated[] = [];
let timer: ReturnType<typeof setInterval> | undefined;

const cardOf = (element: Element): Element => element.closest(".request") ?? element;
const overlaps = (a: Place, b: Place) =>
  Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom) &&
  Math.max(a.left, b.left) < Math.min(a.right, b.right);

function remember(button: Element, { card, place }: Pick<Watched, "card" | "place">, now: number) {
  if (place.right > place.left && place.bottom > place.top)
    recent.push({ button, card, place, until: now + STILL_MS });
}

/** Back always works, but a second click there must not answer the card below. */
export function rememberBack(button: Element): void {
  remember(
    button,
    { card: cardOf(button), place: button.getBoundingClientRect() },
    performance.now(),
  );
}

function replaces(button: Element, each: Watched, old: Vacated): boolean {
  if (old.button === button || !overlaps(old.place, each.place)) return false;
  if (old.byHand && old.card === each.card) return false;
  const other = watched.get(old.button);
  if (!other || old.card !== each.card) return true;
  // Options still together in one question scroll and rewrap as a group. Guard a swap
  // (Deny where Allow was), not one row scrolling past the previous row's position.
  return recent.some(
    (from) =>
      from.button === button && from.until === old.until && overlaps(from.place, other.place),
  );
}

// Measure the whole group before deciding which places changed hands. A click can come
// between two samples, and the button it was meant for might already have unmounted.
function look(changedByHand?: Element) {
  const now = performance.now();
  recent = recent.filter((old) => old.until > now);
  for (const [button, each] of watched) {
    const place = button.getBoundingClientRect();
    const was = each.place;
    if (each.ready && (place.top !== was.top || place.left !== was.left))
      remember(button, each, now);
    each.place = place;
  }
  // Opening, closing or editing a form frees its own choices. Other cards still
  // have to respect the places those buttons just left, even if they unmounted.
  if (changedByHand) {
    for (const old of recent) if (old.card === changedByHand) old.byHand = true;
  }
  for (const [button, each] of watched) {
    const ready =
      now >= cards.get(each.card)! && !recent.some((old) => replaces(button, each, old));
    if (ready === each.ready) continue;
    each.ready = ready;
    each.tell(ready);
  }
}

/** Watch only while there are decisions on screen. A new card also guards a key press. */
export function watchStill(button: Element, tell: (ready: boolean) => void): () => void {
  const card = cardOf(button);
  const now = performance.now();
  if (!cards.has(card)) cards.set(card, now + STILL_MS);
  const last = lastPlaces.get(card);
  if (last) {
    recent.push(...last);
    lastPlaces.delete(card);
  }
  // When permission returns the same choices can remount on the same card. Their old
  // places still belong to them, including when the whole row has moved in the meantime.
  const decision = button.getAttribute?.("data-decision");
  if (decision) {
    for (const old of recent) {
      if (old.card === card && old.button.getAttribute?.("data-decision") === decision)
        old.button = button;
    }
  }
  const each = { card, place: button.getBoundingClientRect(), ready: false, tell };
  watched.set(button, each);
  each.ready =
    now >= cards.get(card)! &&
    !recent.some((old) => old.until > now && replaces(button, each, old));
  tell(each.ready);
  timer ??= setInterval(look, LOOK_MS);
  return () => {
    if (each.ready) remember(button, each, performance.now());
    watched.delete(button);
    if (watched.size > 0) return;
    clearInterval(timer);
    timer = undefined;
    lastPlaces.set(
      card,
      recent.filter((old) => old.card === card),
    );
    recent = [];
  };
}

/** A form the person opened, closed or edited themselves can be used immediately. */
export function formChangedByHand(card: Element): void {
  queueMicrotask(() => look(card));
}

export function standsStill(button: Element): boolean {
  look();
  return watched.get(button)?.ready ?? true;
}

/** Shortcuts in a card and presses on its buttons respect the same unavailable state. */
export function cardStands(element: Element | null | undefined): boolean {
  if (!element?.closest) return true;
  const card = cardOf(element);
  if (watched.has(element)) return standsStill(element);
  return performance.now() >= (cards.get(card) ?? -Infinity);
}
