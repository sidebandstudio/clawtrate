// The bot list's room in the rail. Every bot shows while they fit over the open bot's tasks, which
// keep a fixed reserve (styles: `--rail-tasks-reserve` on `.rail`); past that the list scrolls in
// the room left, cut just past a row's top, so the next row's top shows and fades and no row is cut
// through its letters, and "All N bots" is offered. Three bot rows show whatever the room: on a
// window too short for them and the tasks' reserve, the tasks give way. Showing every bot only grows
// the list downward: the rows on screen stay where they are, the list's end held open below them
// until it is scrolled up to.

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The rows a list's cut can fall between: each bot's row, a pinned bot, a section's name. */
const ROWS = ".bot-group, .pin-grid > li, .rail-section, .rail-hidden, .rail-empty";

/**
 * Rows whose words start at the top of their box, a section's name and the hidden bots: each starts
 * where the room above it does, so the faded top the list ends on is that room, never their words.
 */
const WORDS_AT_TOP = ".rail-section, .rail-hidden";

/** A length the stylesheet sets on `element`, in px; NaN while it sets none. */
function length(element: Element, name: string): number {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  return value ? parseFloat(value) : Number.NaN;
}

/** How far the list fades at its foot while more bots are below (`--rail-roster-fade`). */
function rosterFade(roster: HTMLElement): number {
  return length(roster, "--rail-roster-fade") || 0;
}

/** The open bot's row, while the list holds it. */
function openRow(roster: HTMLElement): HTMLElement | null {
  return roster.querySelector<HTMLElement>('[data-bot][aria-current="true"]');
}

/**
 * How far the list must scroll to show `row` whole, clear of its fading foot while more of the list
 * goes on below the row; 0 when it does. At the list's end nothing fades.
 */
export function scrollToShow(roster: HTMLElement, row: HTMLElement): number {
  const at = row.getBoundingClientRect();
  const box = roster.getBoundingClientRect();
  const below =
    contentTop(row, roster) + row.offsetHeight < roster.scrollHeight - heldOf(roster) - 1;
  const foot = box.bottom - (below ? rosterFade(roster) : 0);
  if (at.top < box.top - 1) return Math.floor(at.top - box.top);
  if (at.bottom > foot + 1) return Math.ceil(at.bottom - foot);
  return 0;
}

/** The room held open under the last row (`--rail-roster-hold`), in px. */
function heldOf(roster: HTMLElement): number {
  return parseFloat(roster.style.getPropertyValue("--rail-roster-hold")) || 0;
}

function hold(roster: HTMLElement, px: number): void {
  if (px > 0.5) roster.style.setProperty("--rail-roster-hold", `${Math.ceil(px)}px`);
  else roster.style.removeProperty("--rail-roster-hold");
}

/** Where `element` starts in the list's content, a row's glide or easing left out. */
function contentTop(element: HTMLElement, roster: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = element;
  while (node && node !== roster) {
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  if (node === roster) return top;
  return (
    element.getBoundingClientRect().top - roster.getBoundingClientRect().top + roster.scrollTop
  );
}

/** Where each row of `selector` starts in the list's content, top first. */
function rowTops(roster: HTMLElement, selector = ROWS): number[] {
  const tops = new Set<number>();
  for (const row of roster.querySelectorAll<HTMLElement>(selector)) {
    if (row.offsetHeight === 0) continue;
    const above = row.matches(WORDS_AT_TOP) ? parseFloat(getComputedStyle(row).marginTop) || 0 : 0;
    tops.add(Math.round(contentTop(row, roster) - above));
  }
  return [...tops].sort((a, b) => a - b);
}

/** The rows that hold bots: a bot's row, a row of pinned bots. Not a section's name. */
const BOT_ROWS = ".bot-group, .pin-grid > li";

/**
 * The room three bot rows take, with whatever section names sit above them, and the top of the next
 * row fading under them while there are more; the whole list when it holds no more than that.
 */
function threeBotRows(roster: HTMLElement, tops: number[], fade: number, content: number): number {
  const bots = rowTops(roster, BOT_ROWS);
  if (bots.length <= 3) return content;
  const next = tops.find((top) => top > bots[2]!);
  return next === undefined ? content : next + fade;
}

/** An element's height with its margins: what it takes of a column. */
function outer(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (
    element.offsetHeight +
    (parseFloat(style.marginTop) || 0) +
    (parseFloat(style.marginBottom) || 0)
  );
}

/**
 * The room the bot list may take: the rail's column less everything else in it and, unless every
 * bot is shown, the open bot's tasks at their reserve, never at what they hold. "All N bots" is
 * counted as room: it shows only when the bots don't fit without it.
 */
function roomOf(list: HTMLElement, view: HTMLElement, every: boolean): number {
  const style = getComputedStyle(list);
  let room =
    list.clientHeight -
    (parseFloat(style.paddingTop) || 0) -
    (parseFloat(style.paddingBottom) || 0);
  if (!every) room -= length(list, "--rail-tasks-reserve") || 0;
  for (const child of list.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.classList.contains("rail-all-row") || child.classList.contains("rail-tasks"))
      continue;
    if (child === view) {
      const own = getComputedStyle(child);
      room -= (parseFloat(own.marginTop) || 0) + (parseFloat(own.marginBottom) || 0);
    } else room -= outer(child);
  }
  return room;
}

/** Mark the list while bots go on below what it shows, for its fade. */
function markMore(roster: HTMLElement): void {
  const end = roster.scrollHeight - heldOf(roster);
  roster.toggleAttribute("data-more-below", roster.scrollTop + roster.clientHeight < end - 1);
}

/** The room held under the last row, no more than keeps the rows where they are. */
function trim(roster: HTMLElement): void {
  const held = heldOf(roster);
  if (!held) return;
  const content = roster.scrollHeight - held;
  hold(roster, Math.min(held, roster.scrollTop - (content - roster.clientHeight)));
}

type RoomState = { enabled: boolean; all: boolean };

/**
 * Note whether the open bot's row shows, while the list is laid out with its tasks under it: it
 * stays in view as the room changes, unless the person scrolled it away. A list not laid out (the
 * rail hidden in one pane, Settings in its place) keeps what it last had.
 */
function noteOpen(roster: HTMLElement, all: boolean, openInView: { current: boolean }): void {
  if (all || roster.clientHeight === 0) return;
  const open = openRow(roster);
  openInView.current = open === null || scrollToShow(roster, open) === 0;
}

/**
 * Measure the list's room and apply it (`useRosterRoom`). `closing`: every bot's view has just
 * closed on the same open bot, which leaves the list's place as it is.
 */
function measureRoom(
  roster: HTMLElement | null,
  list: HTMLElement | null,
  { enabled, all: every }: RoomState,
  openInView: { current: boolean },
  setCrowded: (crowded: boolean) => void,
  closing = false,
): void {
  const view = roster?.parentElement;
  if (!roster || !list || !view) return;
  if (!enabled || list.clientHeight === 0) {
    roster.style.removeProperty("--rail-roster-fit");
    list.style.removeProperty("--rail-tasks-least");
    hold(roster, 0);
    roster.removeAttribute("data-more-below");
    return;
  }
  const content = roster.scrollHeight - heldOf(roster);
  const fade = rosterFade(roster);
  const tops = rowTops(roster);
  // A very short window caps the list (styles: `--rail-roster-cap`, none at 0).
  const cap = length(roster, "--rail-roster-cap") || 0;
  const capped = cap > 0;
  const room = capped ? cap : roomOf(list, view, every);
  // Three bot rows show whatever the room, the top of the next row fading under them while there
  // are more: past the room, they take it from the tasks. A short window's cap too.
  const least = every ? 0 : threeBotRows(roster, tops, fade, content);
  if (!every) setCrowded(content > Math.max(room, least) + 0.5);
  // The room once "All N bots" takes its own, while it shows.
  const row = list.querySelector<HTMLElement>(":scope > .rail-all-row");
  const own = room - (row && !capped ? outer(row) : 0);
  const avail = Math.max(own, least);
  // The open bot in view stays in view as the room changes; backing out of every bot's view keeps
  // the list's place instead.
  const open = every ? null : openRow(roster);
  const kept = open !== null && openInView.current && !closing;
  let fit: number | null = null;
  if (content > avail + 0.5) {
    const cut = tops.filter((top) => top > 0 && top + fade <= avail + 0.5).at(-1);
    fit = cut === undefined ? Math.max(0, avail) : cut + fade;
  }
  const next = fit === null ? "" : `${Math.floor(fit)}px`;
  if (roster.style.getPropertyValue("--rail-roster-fit") !== next) {
    if (next) roster.style.setProperty("--rail-roster-fit", next);
    else roster.style.removeProperty("--rail-roster-fit");
  }
  // What the three rows take past the list's room comes off the tasks' least height: they scroll
  // in what is left, Settled still at their foot.
  const over = every || capped ? 0 : Math.ceil((fit ?? content) - own);
  const block = length(list, "--rail-tasks-block") || 0;
  const tasksLeast = over > 0 ? `${Math.max(0, Math.floor(block - over))}px` : "";
  if (list.style.getPropertyValue("--rail-tasks-least") !== tasksLeast) {
    if (tasksLeast) list.style.setProperty("--rail-tasks-least", tasksLeast);
    else list.style.removeProperty("--rail-tasks-least");
  }
  if (every) trim(roster);
  else hold(roster, 0);
  if (kept) {
    const by = scrollToShow(roster, open);
    if (by) roster.scrollBy({ top: by, behavior: "instant" });
  }
  noteOpen(roster, every, openInView);
  markMore(roster);
}

/**
 * The list's room, kept as the rail changes: whether every bot fits (else "All N bots" is
 * offered), the list's height cut just past a row's top, its fade, and the room held under its last
 * row while every bot is shown. `enabled`: the list is the rail's own (not folded to pictures).
 * `all`: every bot's view is open. `unmeasured`: the offer where nothing is laid out. `shown`: the
 * list is drawn. `change`: what can change the list's rows, in a render.
 */
export function useRosterRoom(
  list: RefObject<HTMLElement | null>,
  roster: RefObject<HTMLElement | null>,
  options: { enabled: boolean; all: boolean; unmeasured: boolean; shown: boolean; change: string },
): {
  /** Whether "All N bots" is offered: not every bot fits. */
  crowded: boolean;
  /** Call before every bot's view opens: the rows on screen are held where they are. */
  holdRows: () => void;
  /** Call as the list scrolls. */
  onScroll: () => void;
} {
  const { enabled, all, unmeasured, shown, change } = options;
  const [crowded, setCrowded] = useState<boolean | null>(null);
  const state = useRef<RoomState>({ enabled, all });
  const openInView = useRef(true);
  // Before the measure below, in the same commit.
  useLayoutEffect(() => {
    state.current = { enabled, all };
  });

  // "All N bots" coming or going changes the room too. Closing it is told apart: the list keeps
  // its place, and a bot chosen there is brought into view by the open bot's own reveal.
  const wasAll = useRef(all);
  useLayoutEffect(() => {
    const closing = wasAll.current && !all;
    wasAll.current = all;
    measureRoom(roster.current, list.current, state.current, openInView, setCrowded, closing);
  }, [list, roster, enabled, all, change, crowded, shown]);

  useLayoutEffect(() => {
    const listElement = list.current;
    const rosterElement = roster.current;
    if (!listElement || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() =>
      measureRoom(roster.current, list.current, state.current, openInView, setCrowded),
    );
    sizes.observe(listElement, { box: "border-box" });
    if (rosterElement) sizes.observe(rosterElement, { box: "border-box" });
    return () => sizes.disconnect();
    // The list is drawn anew when the bots go and come back: watch the one drawn.
  }, [list, roster, enabled, shown]);

  return {
    crowded: crowded ?? unmeasured,
    holdRows: () => {
      const rosterElement = roster.current;
      const listElement = list.current;
      // Enough to keep the scroll wherever the list grows to; trimmed once it is drawn.
      if (rosterElement && listElement)
        hold(rosterElement, rosterElement.scrollTop + listElement.clientHeight);
    },
    onScroll: () => {
      const rosterElement = roster.current;
      // Folded, or not the rail's own list: no fade, nothing kept.
      if (!rosterElement || !state.current.enabled) return;
      if (state.current.all) trim(rosterElement);
      noteOpen(rosterElement, state.current.all, openInView);
      markMore(rosterElement);
    },
  };
}
