// The rail folding to its pictures and unfolding again (F-626), with motion. The width changes
// once, at the start, so the conversation wraps its text once; then everything is drawn from where
// it was and moved to where it now is, by transform and opacity alone: the rail's edge slides, each
// bot's picture travels to its new place, the conversation glides over by half the change, and
// the rest of the rail fades out and in. Pressed again mid-way, it turns round from where it is
// drawn. Under reduced motion it changes at once.

import { useLayoutEffect, useRef, type RefObject } from "react";

/** The rail's edge and the conversation: one move, eased to rest. */
const EDGE_EASE = "cubic-bezier(.32,.74,.2,1)";
/** A bot's picture travelling to its new place, landing with the least overshoot. */
const PICTURE_EASE = "cubic-bezier(.16,.85,.23,1.015)";
/** The rail's names and rows as they were, fading as the edge passes them. */
const TRAIL_EASE = "cubic-bezier(.2,.44,.34,1)";
const FOLD_MS = 375;
/** Each picture a little after the one above it, all of them within this. */
const PICTURE_STEP_MS = 6;
const PICTURE_STAGGER_MAX_MS = 42;

/** Whether the person asked for less motion, in the system or the app's own setting. */
function stillMotion(): boolean {
  if (globalThis.document?.documentElement.dataset.motion === "reduce") return true;
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
}

type Box = { x: number; y: number; width: number; height: number };
const boxOf = (element: Element): Box => {
  const at = element.getBoundingClientRect();
  return { x: at.left, y: at.top, width: at.width, height: at.height };
};
const shift = (x: number, y = 0) => `translate3d(${x}px, ${y}px, 0)`;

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
    found.set(bot, { node, box });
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

/** The rail as it is drawn, to fade: the rows below the list's view are left out of the copy. */
function copyAsDrawn(rail: HTMLElement): HTMLElement {
  const copy = drawnOnly(rail.cloneNode(true) as HTMLElement);
  const roster = rail.querySelector(".rail-roster");
  const copied = copy.querySelector(".rail-roster");
  if (roster && copied) {
    const bottom = roster.getBoundingClientRect().bottom;
    const rows = [...roster.children];
    const copies = [...copied.children];
    rows.forEach((row, index) => {
      if (row.getBoundingClientRect().top >= bottom) copies[index]?.remove();
    });
  }
  return copy;
}

type Before = {
  /** The rail's right edge, as drawn, from the shell's left. */
  edge: number;
  /** Each picture where it was drawn. */
  places: Map<string, { node: HTMLElement; box: Box }>;
  /** The rail as it was, to fade as the edge passes it: only from a rail at rest. */
  trail: HTMLElement | null;
  /** Whether it folds to pictures, or unfolds from them. */
  folding: boolean;
};

type Running = { stop: () => void; flying: Map<string, HTMLElement> };

function measure(shell: HTMLElement, running: Running | null): Before | null {
  const rail = shell.querySelector<HTMLElement>(":scope > .rail");
  if (!rail || !rail.offsetWidth) return null;
  const left = shell.getBoundingClientRect().left;
  const edge = rail.getBoundingClientRect().right - left;
  const folding = rail.dataset.width !== "pictures";
  const places = pictures(rail);
  // Turned round mid-way: the pictures are where their copies are drawn now.
  if (running)
    for (const [bot, node] of running.flying) {
      const box = boxOf(node);
      if (box.width) places.set(bot, { node, box });
    }
  const trail = folding && !running ? copyAsDrawn(rail) : null;
  running?.stop();
  return { edge, places, trail, folding };
}

function play(shell: HTMLElement, before: Before, done: () => void): Running | null {
  const rail = shell.querySelector<HTMLElement>(":scope > .rail");
  if (!rail || !rail.isConnected) return null;
  const left = shell.getBoundingClientRect().left;
  const width = rail.getBoundingClientRect().width;
  const delta = before.edge - width;
  if (Math.abs(delta) < 0.8) return null;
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
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(backup);
    window.removeEventListener("resize", stop);
    shell.removeEventListener("pointerdown", grabbed, true);
    for (const animation of animations) animation.cancel();
    stage.remove();
    delete rail.dataset.folding;
    delete shell.dataset.folding;
    done();
  };
  const grabbed = (event: PointerEvent) => {
    if ((event.target as Element | null)?.closest(".rail-edge")) stop();
  };
  rail.dataset.folding = before.folding ? "in" : "out";
  shell.dataset.folding = "";

  // The rail as it was, wiped by its edge as it passes and fading on the way.
  if (before.trail) {
    const mask = document.createElement("div");
    mask.className = "rail-fold-mask";
    mask.style.width = `${before.edge}px`;
    before.trail.style.width = `${before.edge}px`;
    mask.append(before.trail);
    stage.append(mask);
    animate(mask, [{ transform: "none" }, { transform: shift(-delta) }], FOLD_MS, EDGE_EASE);
    animate(before.trail, [{ transform: "none" }, { transform: shift(delta) }], FOLD_MS, EDGE_EASE);
    animate(before.trail, [{ opacity: 1 }, { opacity: 0 }], FOLD_MS * 0.34, TRAIL_EASE);
  }

  // Each bot's picture travels from where it was drawn to where it now is.
  const after = pictures(rail);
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
      top: `${at.box.y - shell.getBoundingClientRect().top}px`,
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
  if (before.trail) {
    // The copy keeps the scroll of the list it was made from.
    const roster = rail.querySelector(".rail-roster");
    const copied = before.trail.querySelector(".rail-roster");
    if (roster && copied) copied.scrollTop = roster.scrollTop;
  }

  // The rail's edge slides from where it was; what the rail holds now stays put under it and
  // fades in once the edge has passed most of the way.
  const edge = [{ transform: shift(delta) }, { transform: "none" }];
  const wall = rail.animate(edge, { duration: FOLD_MS, easing: EDGE_EASE, fill: "both" });
  animations.push(wall);
  animate(shell.querySelector(":scope > .rail-edge"), edge, FOLD_MS, EDGE_EASE);
  for (const part of rail.children) {
    animate(part, [{ transform: shift(-delta) }, { transform: "none" }], FOLD_MS, EDGE_EASE);
    animate(
      part,
      [{ opacity: 0 }, { opacity: 1 }],
      FOLD_MS * (before.folding ? 0.42 : 0.48),
      "ease-out",
      FOLD_MS * (before.folding ? 0.48 : 0.39),
    );
  }
  // The conversation, centred in a pane that changed width, glides over by half the change.
  const center = shell.querySelector(":scope > .main-pane > .conversation");
  animate(center, [{ transform: shift(delta * 0.5) }, { transform: "none" }], FOLD_MS, EDGE_EASE);
  wall.onfinish = stop;
  const backup = setTimeout(stop, FOLD_MS + 180);
  window.addEventListener("resize", stop, { once: true });
  // The edge taken in hand mid-way: the fold ends where it was going, and the pointer has the width.
  shell.addEventListener("pointerdown", grabbed, true);
  return { stop, flying };
}

/**
 * The rail's fold, moved. `prepare` goes just before the width changes for a fold or an unfold: it
 * notes where everything is drawn, and the render that changes `folded` moves it from there.
 */
export function useRailFold(
  shell: RefObject<HTMLElement | null>,
  folded: boolean,
): { prepare: () => void } {
  const pending = useRef<Before | null>(null);
  const running = useRef<Running | null>(null);
  const prepare = () => {
    const element = shell.current;
    if (!element) return;
    if (stillMotion()) running.current?.stop();
    else pending.current = measure(element, running.current);
  };
  useLayoutEffect(() => {
    const before = pending.current;
    pending.current = null;
    const element = shell.current;
    const rail = element?.querySelector<HTMLElement>(":scope > .rail");
    // Only the turn it was measured for: the rail as drawn now is the other way round.
    if (!before || !element || !rail || (rail.dataset.width === "pictures") !== before.folding)
      return;
    running.current = play(element, before, () => (running.current = null));
  }, [shell, folded]);
  useLayoutEffect(() => () => running.current?.stop(), []);
  return { prepare };
}
