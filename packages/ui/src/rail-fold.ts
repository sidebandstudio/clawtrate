// The rail folding to its pictures and unfolding again (F-626), with motion. The width changes
// once, at the start, so the conversation wraps its text once; then everything is drawn from where
// it was and moved to where it now is, by transform and opacity alone: the rail's edge slides, each
// bot's picture travels to its new place, the conversation glides over by half the change, and
// the rest of the rail fades out and in. Pressed again mid-way, it turns round from where it is
// drawn. Under reduced motion it changes at once. Dragged by its edge, the same move is held by the
// pointer: each step of the drag puts it where the edge is under the pointer, and letting go plays
// the rest of it.

import { useLayoutEffect, useRef, type RefObject } from "react";
import type { RailMove } from "./rail-width.ts";

/** The rail's edge and the conversation: one move, eased to rest. */
const EDGE_CURVE = [0.32, 0.74, 0.2, 1] as const;
const EDGE_EASE = `cubic-bezier(${EDGE_CURVE.join(",")})`;
/** A bot's picture travelling to its new place, landing with the least overshoot. */
const PICTURE_EASE = "cubic-bezier(.16,.85,.23,1.015)";
/** The rail's names and rows as they were, fading as the edge passes them. */
const TRAIL_EASE = "cubic-bezier(.2,.44,.34,1)";
const FOLD_MS = 375;
/** Each picture a little after the one above it, all of them within this. */
const PICTURE_STEP_MS = 6;
const PICTURE_STAGGER_MAX_MS = 42;

/** Whether the person asked for less motion, in the system or the app's own setting. */
export function stillMotion(): boolean {
  if (globalThis.document?.documentElement.dataset.motion === "reduce") return true;
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
}

type Box = { x: number; y: number; width: number; height: number };
const boxOf = (element: Element): Box => {
  const at = element.getBoundingClientRect();
  return { x: at.left, y: at.top, width: at.width, height: at.height };
};
const shift = (x: number, y = 0) => `translate3d(${x}px, ${y}px, 0)`;

/** How far through the move, from 0 to 1, the edge has come `part` of its way on its curve. */
export function edgeTimeAt(part: number): number {
  const [x1, y1, x2, y2] = EDGE_CURVE;
  const at = (a: number, b: number, s: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const wanted = Math.min(1, Math.max(0, part));
  // The curve rises the whole way, so halving finds the point on it.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 32; step++) {
    const middle = (low + high) / 2;
    if (at(y1, y2, middle) < wanted) low = middle;
    else high = middle;
  }
  return at(x1, x2, (low + high) / 2);
}

/** Each bot's picture in the rail's list, by bot, where it is drawn and in the list's view. */
function pictures(rail: HTMLElement): Map<string, { node: HTMLElement; box: Box }> {
  const found = new Map<string, { node: HTMLElement; box: Box }>();
  const roster = rail.querySelector(".rail-roster");
  const view = roster?.getBoundingClientRect();
  for (const button of rail.querySelectorAll<HTMLElement>(".rail-roster [data-bot]")) {
    const node = button.querySelector<HTMLElement>(".presence");
    const bot = button.dataset.bot;
    if (!node || !bot) continue;
    const box = boxOf(node);
    if (!box.width || (view && (box.y + box.height <= view.top + 2 || box.y >= view.bottom - 2)))
      continue;
    found.set(button.dataset.row ?? bot, { node, box });
  }
  return found;
}

/** A copy that is only drawn: no focus, no names for a screen reader, nothing to find by id. */
function drawnOnly<T extends HTMLElement>(node: T): T {
  node.inert = true;
  node.setAttribute("aria-hidden", "true");
  for (const each of [node, ...node.querySelectorAll("[id], [data-testid]")]) {
    each.removeAttribute("id");
    each.removeAttribute("data-testid");
  }
  return node;
}

/** Copy the rail for the fade. Rows above and below the view keep their
 * space without cloning all their buttons, avatars and animation trees. */
function copyAsDrawn(rail: HTMLElement): HTMLElement {
  const roster = rail.querySelector<HTMLElement>(".rail-roster");
  const clone = (node: Node): Node => {
    if (!roster || !node.contains(roster)) return node.cloneNode(true);
    const copy = node.cloneNode(false) as HTMLElement;
    if (node === roster) {
      const space = (height: number) => {
        if (height <= 0) return;
        const spacer = document.createElement("li");
        spacer.style.height = `${height}px`;
        copy.append(spacer);
      };
      const view = roster.getBoundingClientRect();
      const scroll = roster.scrollTop;
      let bottom = 0;
      for (const row of roster.children) {
        const box = row.getBoundingClientRect();
        if (box.top >= view.bottom) break;
        if (box.bottom <= view.top) continue;
        if (!copy.firstChild) space(box.top - view.top + scroll);
        copy.append(row.cloneNode(true));
        bottom = box.bottom - view.top + scroll;
      }
      space(roster.scrollHeight - bottom);
    } else {
      for (const child of node.childNodes) copy.append(clone(child));
    }
    return copy;
  };
  const copy = drawnOnly(clone(rail) as HTMLElement);
  // Each moving picture has its own layer. The fading list needs just the
  // space underneath it, with no second copy of the avatar to lay out.
  for (const box of copy.querySelectorAll(".rail-roster [data-bot] .presence"))
    box.replaceChildren();
  // Copied mid-way: the copy is the rail at rest.
  delete copy.dataset.folding;
  return copy;
}

type Before = {
  /** The rail's right edge, as drawn, from the shell's left. */
  edge: number;
  /** The rail's own width, without its move. */
  laid: number;
  /** How much the rail's names are drawn, 0 to 1: all of them at rest open, none folded. */
  names: number;
  /** Each picture where it was drawn. */
  places: Map<string, { node: HTMLElement; box: Box }>;
  /** The rail with its names, to fade as the edge passes it: only folding. */
  trail: HTMLElement | null;
  scroll: number;
  /** Whether it folds to pictures, or unfolds from them. */
  folding: boolean;
};

type Running = {
  stop: () => void;
  flying: Map<string, HTMLElement>;
  /** How much the rail's names are drawn now. */
  names: () => number;
  /** The edge where the move began and where it ends, from the shell's left. */
  from: number;
  to: number;
  folding: boolean;
  /** Held with its edge drawn at this place (between `from` and `to`). */
  seek: (edge: number) => void;
  /** Held where it is. */
  hold: () => void;
  /** Played on from where it is held. */
  resume: () => void;
  /** The edge as drawn now, from the shell's left. */
  drawn: () => number;
};

function measure(
  shell: HTMLElement,
  running: Running | null,
  toward: boolean | undefined,
): Before | null {
  const rail = shell.querySelector<HTMLElement>(":scope > .rail");
  if (!rail) return null;
  const laid = rail.offsetWidth;
  if (!laid) return null;
  const left = shell.getBoundingClientRect().left;
  const edge = rail.getBoundingClientRect().right - left;
  // A rail with names folds, unless the turn says otherwise: from mid-unfold to a narrower width
  // with names, it still unfolds.
  const folding = toward ?? rail.dataset.width !== "pictures";
  const places = pictures(rail);
  // Turned round mid-way: the pictures are where their copies are drawn now.
  if (running)
    for (const [bot, node] of running.flying) {
      const box = boxOf(node);
      if (box.width) places.set(bot, { node, box });
    }
  // The rail's names fade out from as much as they are drawn: all of them at rest.
  const names = running ? running.names() : folding ? 1 : 0;
  const scroll = folding ? (rail.querySelector(".rail-roster")?.scrollTop ?? 0) : 0;
  const trail = folding ? copyAsDrawn(rail) : null;
  running?.stop();
  return { edge, laid, names, places, trail, scroll, folding };
}

function play(shell: HTMLElement, before: Before, done: () => void, held: boolean): Running | null {
  const rail = shell.querySelector<HTMLElement>(":scope > .rail");
  if (!rail || !rail.isConnected) return null;
  const { left, top } = shell.getBoundingClientRect();
  const width = rail.getBoundingClientRect().width;
  const delta = before.edge - width;
  if (Math.abs(delta) < 0.8) return null;
  const after = pictures(rail);
  const animations: Animation[] = [];
  const animate = (
    element: Element | null,
    frames: Keyframe[],
    duration: number,
    easing: string,
    delay = 0,
  ) => {
    if (!element) return;
    animations.push(element.animate(frames, { duration, easing, delay, fill: "both" }));
  };
  const stage = drawnOnly(document.createElement("div"));
  stage.className = "rail-fold-stage";
  const flying = new Map<string, HTMLElement>();
  let stopped = false;
  let backup: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(backup);
    window.removeEventListener("resize", stop);
    for (const animation of animations) animation.cancel();
    stage.remove();
    delete rail.dataset.folding;
    delete shell.dataset.folding;
    done();
  };
  rail.dataset.folding = before.folding ? "in" : "out";
  shell.dataset.folding = "";

  // The rail as it was, wiped by its edge as it passes and fading on the way.
  if (before.trail) {
    const mask = document.createElement("div");
    mask.className = "rail-fold-mask";
    mask.style.width = `${before.edge}px`;
    before.trail.style.width = `${before.laid}px`;
    mask.append(before.trail);
    stage.append(mask);
    animate(mask, [{ transform: "none" }, { transform: shift(-delta) }], FOLD_MS, EDGE_EASE);
    animate(before.trail, [{ transform: "none" }, { transform: shift(delta) }], FOLD_MS, EDGE_EASE);
    animate(before.trail, [{ opacity: before.names }, { opacity: 0 }], FOLD_MS * 0.34, TRAIL_EASE);
  }

  // Each bot's picture travels from where it was drawn to where it now is.
  let order = 0;
  for (const bot of new Set([...before.places.keys(), ...after.keys()])) {
    const from = before.places.get(bot);
    const to = after.get(bot);
    const at = (to ?? from)!;
    const copy = drawnOnly(at.node.cloneNode(true) as HTMLElement);
    copy.classList.add("rail-fold-picture");
    Object.assign(copy.style, {
      position: "absolute",
      left: `${at.box.x - left}px`,
      top: `${at.box.y - top}px`,
      width: `${at.box.width}px`,
      height: `${at.box.height}px`,
    });
    copy.style.setProperty("--size", `${at.box.width}px`);
    stage.append(copy);
    flying.set(bot, copy);
    const delay = Math.min(PICTURE_STAGGER_MAX_MS, order++ * PICTURE_STEP_MS);
    if (from && to) {
      const start = `${shift(from.box.x - to.box.x, from.box.y - to.box.y)} scale(${from.box.width / to.box.width})`;
      animate(
        copy,
        [{ transform: start }, { transform: "none" }],
        FOLD_MS - delay,
        PICTURE_EASE,
        delay,
      );
    } else if (to) {
      // Into view only now, with no row it was drawn in (the folded rail holds more bots than
      // the open one shows): it fades in where it lands, with the rest of the rail.
      animate(
        copy,
        [{ opacity: 0 }, { opacity: 1 }],
        FOLD_MS * (before.folding ? 0.42 : 0.48),
        "ease-out",
        FOLD_MS * (before.folding ? 0.48 : 0.39),
      );
    } else {
      // Out of view now: it goes where it was.
      animate(
        copy,
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: `${shift(0, 12)} scale(.87)` },
        ],
        FOLD_MS * 0.42,
        PICTURE_EASE,
        delay,
      );
    }
  }
  shell.append(stage);
  if (before.trail && before.scroll) {
    // The copy keeps the scroll of the list it was made from.
    const copied = before.trail.querySelector(".rail-roster");
    if (copied) copied.scrollTop = before.scroll;
  }

  // The rail's edge slides from where it was; what the rail holds now stays put under it and
  // fades in once the edge has passed most of the way.
  const edge = [{ transform: shift(delta) }, { transform: "none" }];
  const wall = rail.animate(edge, { duration: FOLD_MS, easing: EDGE_EASE, fill: "both" });
  animations.push(wall);
  animate(shell.querySelector(":scope > .rail-edge"), edge, FOLD_MS, EDGE_EASE);
  for (const part of rail.children) {
    animate(part, [{ transform: shift(-delta) }, { transform: "none" }], FOLD_MS, EDGE_EASE);
    // Unfolding, the names come in from as much as they were drawn.
    animate(
      part,
      [{ opacity: before.folding ? 0 : before.names }, { opacity: 1 }],
      FOLD_MS * (before.folding ? 0.42 : 0.48),
      "ease-out",
      FOLD_MS * (before.folding ? 0.48 : 0.39),
    );
  }
  // The conversation, centred in a pane that changed width, glides over by half the change.
  const center = shell.querySelector(":scope > .main-pane > .conversation");
  animate(center, [{ transform: shift(delta * 0.5) }, { transform: "none" }], FOLD_MS, EDGE_EASE);
  wall.onfinish = stop;
  window.addEventListener("resize", stop, { once: true });
  let paused = false;
  const hold = () => {
    if (paused) return;
    paused = true;
    clearTimeout(backup);
    for (const animation of animations) animation.pause();
  };
  const resume = () => {
    paused = false;
    const at = Number(wall.currentTime ?? 0);
    if (at >= FOLD_MS) return stop();
    // Each from where it is held: a start time set plays it on, where play() would begin a
    // finished one again.
    const start = Number(document.timeline.currentTime) - at;
    for (const animation of animations) animation.startTime = start;
    backup = setTimeout(stop, FOLD_MS - at + 180);
  };
  if (held) hold();
  else backup = setTimeout(stop, FOLD_MS + 180);
  const trail = before.trail;
  const firstPart = rail.firstElementChild;
  return {
    stop,
    flying,
    names: () => {
      const drawn = before.folding ? trail : firstPart;
      return drawn ? Number(getComputedStyle(drawn).opacity) : before.folding ? 0 : 1;
    },
    from: before.edge,
    to: width,
    folding: before.folding,
    seek: (edge) => {
      hold();
      const at = FOLD_MS * edgeTimeAt((before.edge - edge) / delta);
      for (const animation of animations) animation.currentTime = at;
    },
    hold,
    resume,
    drawn: () => rail.getBoundingClientRect().right - shell.getBoundingClientRect().left,
  };
}

export type RailFold = {
  /**
   * Just before the width changes for a fold or an unfold: notes where everything is drawn, and
   * the next render, which changes the width, moves it from there. `held`: the move waits at its
   * start for `seek`, as the pointer holds it. `folding`: which way it goes, when the rail as laid
   * out now doesn't say.
   */
  prepare: (held?: boolean, folding?: boolean) => void;
  /** The move under way, or null. */
  underWay: () => RailMove | null;
  /** Taken in hand: a move under way is held where it is; the edge as drawn, or null for none. */
  grab: () => number | null;
  /** The move held with its edge drawn here. */
  seek: (edge: number) => void;
  /** The move played on from where it is held, to its end. */
  release: () => void;
  /** The move ended where it was going, at once. */
  drop: () => void;
};

/** The rail's fold, moved, by a press of the key or button, or held by its edge's drag. */
export function useRailFold(shell: RefObject<HTMLElement | null>): RailFold {
  const pending = useRef<{ before: Before; held: boolean } | null>(null);
  const running = useRef<Running | null>(null);
  const prepare = (held = false, folding?: boolean) => {
    const element = shell.current;
    if (!element) return;
    if (stillMotion()) running.current?.stop();
    else {
      const before = measure(element, running.current, folding);
      pending.current = before && { before, held };
    }
  };
  // The render after `prepare`, whatever it changed (a width with names to another changes no
  // fold), takes what it noted: nothing measured is left for a later change to play from.
  useLayoutEffect(() => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    const element = shell.current;
    const rail = element?.querySelector<HTMLElement>(":scope > .rail");
    // Only the turn it was measured for: the rail as drawn now is the other way round.
    if (!element || !rail || (rail.dataset.width === "pictures") !== next.before.folding) return;
    running.current = play(element, next.before, () => (running.current = null), next.held);
  });
  useLayoutEffect(() => () => running.current?.stop(), []);
  return {
    prepare,
    underWay: () => running.current,
    grab: () => {
      const now = running.current;
      if (!now) return null;
      now.hold();
      return now.drawn();
    },
    seek: (edge) => running.current?.seek(edge),
    release: () => running.current?.resume(),
    drop: () => running.current?.stop(),
  };
}
