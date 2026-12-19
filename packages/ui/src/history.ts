// Back and forward through the places a person has been in this window (F-625): a bot's
// conversation or a task, newest last, at most `HISTORY_LIMIT`, in memory only. Going somewhere
// new after going back drops what was ahead. A place that is gone is skipped. The history belongs
// to the gateway it was made on: on another gateway it starts empty, so nothing of one gateway is
// ever opened under another.

/** A place: a bot's conversation, its main one or a task, by the bot and the session's key. */
export type Place = { botId: string; key: string };

/** The gateway a history was made on: the host's target, and the gateway's identity once known. */
export type HistoryGateway = { target: number; gatewayId: string | null };

export type Visits = { gateway: HistoryGateway; places: Place[]; at: number };

export const HISTORY_LIMIT = 50;

export function emptyVisits(gateway: HistoryGateway): Visits {
  return { gateway, places: [], at: -1 };
}

const samePlace = (a: Place | undefined, b: Place) => a?.botId === b.botId && a.key === b.key;

/**
 * The history for the gateway shown now: the same one while it is the gateway it was made on (its
 * identity, once known, adopted), else an empty one.
 */
export function onGateway(visits: Visits, gateway: HistoryGateway): Visits {
  const was = visits.gateway;
  if (was.target === gateway.target && was.gatewayId === gateway.gatewayId) return visits;
  const same =
    was.target === gateway.target &&
    (was.gatewayId === null || gateway.gatewayId === null || was.gatewayId === gateway.gatewayId);
  if (!same) return emptyVisits(gateway);
  // Its identity unknown again for a moment: the same history, as it was.
  if (was.gatewayId !== null) return visits;
  return { ...visits, gateway: { target: gateway.target, gatewayId: gateway.gatewayId } };
}

/** A place opened: after the current one, dropping what was ahead; the oldest go past the limit. */
export function visited(visits: Visits, place: Place): Visits {
  if (samePlace(visits.places[visits.at], place)) return visits;
  const places = [...visits.places.slice(0, visits.at + 1), place].slice(-HISTORY_LIMIT);
  return { ...visits, places, at: places.length - 1 };
}

/** Back (-1) or forward (1) to the nearest place that still exists, or null when there is none. */
export function stepped(
  visits: Visits,
  direction: -1 | 1,
  exists: (place: Place) => boolean,
): { visits: Visits; place: Place } | null {
  for (let at = visits.at + direction; at >= 0 && at < visits.places.length; at += direction) {
    const place = visits.places[at]!;
    if (exists(place)) return { visits: { ...visits, at }, place };
  }
  return null;
}

/** The platform of the keyboard, independent of the machine running the bot. */
export const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

type Keys = Pick<
  KeyboardEvent,
  | "key"
  | "metaKey"
  | "ctrlKey"
  | "shiftKey"
  | "altKey"
  | "defaultPrevented"
  | "isComposing"
  | "keyCode"
  | "getModifierState"
>;

/** A control or an input method can already have the key, even before composition starts. */
export function shortcutAvailable(event: Keys): boolean {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.getModifierState("AltGraph")
  );
}

/**
 * The keys: ⌘[ and ⌘] on a Mac, Alt+Left and Alt+Right elsewhere; none while focus is in a text
 * field that holds text the keys could move in (`textHeld`). Back is -1, forward 1, else 0.
 */
export function historyKeyStep(event: Keys, mac: boolean, textHeld: boolean): -1 | 0 | 1 {
  if (textHeld || event.shiftKey || !shortcutAvailable(event)) return 0;
  if (mac) {
    if (!event.metaKey || event.ctrlKey || event.altKey) return 0;
    return event.key === "[" ? -1 : event.key === "]" ? 1 : 0;
  }
  if (!event.altKey || event.ctrlKey || event.metaKey) return 0;
  return event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
}

/** Tab strips leave modified arrows to navigation shortcuts. */
export function plainTabKey(event: Keys): boolean {
  return (
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && shortcutAvailable(event)
  );
}

/** Files and links also accept Ctrl+[ locally. It never steps through conversation history. */
export function localBackKey(event: Keys, mac: boolean, textHeld: boolean): boolean {
  if (event.ctrlKey && event.key === "[") {
    return (
      !event.altKey && !event.metaKey && !event.shiftKey && !textHeld && shortcutAvailable(event)
    );
  }
  return historyKeyStep(event, mac, textHeld) === -1;
}

/** Whether focus is in a text field that holds text. */
export function holdsText(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return element.value !== "";
  if (element instanceof HTMLInputElement)
    return (
      !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(
        element.type,
      ) && element.value !== ""
    );
  return element instanceof HTMLElement && element.isContentEditable && element.textContent !== "";
}

/**
 * A two-finger swipe on a trackpad, as the page gets it: horizontal wheel events one after
 * another, with no gap longer than `SWIPE_GAP_MS`. Once it has gone `SWIPE_PX` sideways, mostly
 * sideways, it goes back (to the right, the page's negative x) or forward, once for the whole
 * swipe and the glide after it. A swipe that began on something that scrolls sideways scrolls it.
 */
export type Swipe = { at: number; dx: number; dy: number; done: boolean; scroller: boolean };

export const SWIPE_PX = 120;
export const SWIPE_GAP_MS = 250;
/** The pixels of a wheel event given in lines. */
const LINE_PX = 16;

export function swipeStep(
  swipe: Swipe | null,
  wheel: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey">,
  now: number,
  beganOnScroller: () => boolean,
): { swipe: Swipe; step: -1 | 0 | 1 } {
  const fresh = swipe === null || now - swipe.at > SWIPE_GAP_MS;
  const from: Swipe = fresh
    ? { at: now, dx: 0, dy: 0, done: false, scroller: beganOnScroller() }
    : swipe;
  // A pinch (the wheel with Control) is not a swipe.
  if (wheel.ctrlKey) return { swipe: { ...from, at: now, done: true }, step: 0 };
  const scale = wheel.deltaMode === 1 ? LINE_PX : wheel.deltaMode === 2 ? 0 : 1;
  const next: Swipe = {
    ...from,
    at: now,
    dx: from.dx + wheel.deltaX * scale,
    dy: from.dy + Math.abs(wheel.deltaY * scale),
  };
  if (next.done || next.scroller) return { swipe: next, step: 0 };
  if (Math.abs(next.dx) < SWIPE_PX || Math.abs(next.dx) <= 2 * next.dy)
    return { swipe: next, step: 0 };
  return { swipe: { ...next, done: true }, step: next.dx < 0 ? -1 : 1 };
}

/** Whether `element`, or one around it inside `within`, scrolls sideways. */
export function scrollsSideways(element: Element | null, within: Element | null): boolean {
  for (let each = element; each && each !== within; each = each.parentElement) {
    if (each.scrollWidth <= each.clientWidth + 1) continue;
    const overflow = getComputedStyle(each).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}
