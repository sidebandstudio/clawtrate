// The open bot's tasks scroll in a block of their own under a heading that stays (`.rail-tasks`).
// A row or the Settled group brought into view there comes in whole, and so does the top row left
// showing: the block moves only as far as it must, in whole rows, so a row never sits half under
// the heading. Its end is padded to a whole row so that holds at the bottom of the list too, and
// while rows go on below what it shows, they fade at its foot. Settled, closed, is held whole at the
// foot meanwhile, under that fade, and a row brought into view is never under it
// (styles: `.rail-tasks`).

/**
 * How far the tasks fade above the foot while there is more below: one value, the stylesheet's
 * (`--task-block-fade` on `.rail-tasks`), so what a row keeps clear of is what fades.
 */
function fadeOf(block: HTMLElement): number {
  return parseFloat(getComputedStyle(block).getPropertyValue("--task-block-fade")) || 0;
}

/**
 * The Settled group while it is closed: held at the block's foot while the tasks overflow, and
 * always in view there (styles: `.rail-tasks > .task-list > .archived-group`).
 */
function heldFoot(block: HTMLElement): HTMLElement | null {
  const group = block.querySelector<HTMLElement>(":scope > .task-list > .archived-group");
  return group?.querySelector(':scope > .archived-toggle[aria-expanded="false"]') ? group : null;
}

/** The room the held foot takes at the bottom of the block, its margin above it included. */
function footRoom(foot: HTMLElement | null): number {
  return foot ? foot.offsetHeight + (parseFloat(getComputedStyle(foot).marginTop) || 0) : 0;
}

/**
 * Where `element` is laid out, from a place shared by everything in the same block: its rows' rise
 * as they come in, or any other move, left out.
 */
function laidOut(element: HTMLElement, block: HTMLElement): number {
  let at = 0;
  let node: HTMLElement | null = element;
  while (node && block.contains(node)) {
    at += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return at;
}

/**
 * Where each row's top sits in the block's content, less where the first row sits at rest.
 * `withFoot`: the held foot's own place among them, where a row brought into view can stop.
 */
function boundaries(block: HTMLElement, withFoot = true): number[] {
  const foot = heldFoot(block);
  const tops = [...block.querySelectorAll<HTMLElement>(".task")]
    .filter((row) => !foot?.contains(row))
    .map((row) => laidOut(row, block));
  // The held foot is drawn where it is held, not where it lies: its own place is at the list's
  // end, which held never moves.
  if (foot && withFoot) {
    const list = foot.parentElement!;
    const after = parseFloat(getComputedStyle(foot).marginBottom) || 0;
    tops.push(laidOut(list, block) + list.offsetHeight - after - foot.offsetHeight);
  }
  tops.sort((a, b) => a - b);
  // The first row sits just under the heading at rest: a row brought to the top sits there too.
  const first = tops[0] ?? 0;
  return tops.map((at) => at - first);
}

/**
 * Room after the last row, so the block's furthest scroll is a row boundary: at the end of the list
 * the top row showing is whole, as anywhere else. A task row's boundary: the room sits above a held
 * Settled (styles), so Settled's own place moves with it and is no boundary for it.
 */
function fitEnd(block: HTMLElement): void {
  // Read without the room already there; never set to nothing first, which would pull the scroll
  // back to a shorter end.
  const was = parseFloat(block.style.getPropertyValue("--task-block-end")) || 0;
  const max = block.scrollHeight - block.clientHeight - was;
  let room = 0;
  if (max > 0) {
    const next = boundaries(block, false).find((at) => at >= max - 0.5);
    if (next !== undefined) room = Math.round(next - max);
  }
  if (room !== was) block.style.setProperty("--task-block-end", `${room}px`);
}

/**
 * Bring `element` (a row, or a group of rows) into view in its task block, if it is in one, with
 * every row left showing whole and clear of the fading foot. Does nothing when it is already in
 * view and the top row is whole.
 */
export function revealInTaskBlock(element: HTMLElement): void {
  const block = element.closest<HTMLElement>(".rail-tasks");
  if (!block) return;
  const foot = heldFoot(block);
  // Held at the foot, Settled is always in view.
  if (foot?.contains(element)) return;
  fitEnd(block);
  const max = block.scrollHeight - block.clientHeight;
  if (max <= 0) return;
  const at = boundaries(block);
  const first = block.querySelector<HTMLElement>(".task");
  const view = block.getBoundingClientRect();
  // The first row's top in the content, so `start` and `end` read as `at`'s do.
  const origin = (first?.getBoundingClientRect().top ?? view.top) - view.top + block.scrollTop;
  const box = element.getBoundingClientRect();
  const start = box.top - view.top + block.scrollTop - origin;
  const end = start + box.height;
  const now = block.scrollTop;
  // What shows below the heading: from `now` to `now + shown`, the held foot and the fade above
  // it left out, so a row brought into view is never under either.
  const shown = block.clientHeight - origin - fadeOf(block) - footRoom(foot);
  let target = now;
  if (start < now) target = start;
  else if (end > now + shown) target = end - shown;
  // The top row showing whole: the nearest row boundary at or past `target` the block can reach,
  // never past the element's own top, so the element stays in view.
  const whole = at.find((each) => each >= target - 0.5 && each <= Math.min(max, start) + 0.5);
  target = Math.max(0, Math.min(max, whole ?? Math.min(start, max)));
  if (Math.abs(target - now) >= 0.5) block.scrollTop = target;
}

/**
 * Move focus to a rail row. One in the task block comes into view whole (`revealInTaskBlock`);
 * any other is focused as the browser brings it into view.
 */
export function focusRow(row: HTMLElement | null | undefined): void {
  if (!row) return;
  if (!row.closest(".rail-tasks")) {
    row.focus();
    return;
  }
  row.focus({ preventScroll: true });
  revealInTaskBlock(row);
}

/**
 * Keeps the task block's end padded to a whole row and `data-more-below` on it while rows go on
 * below what it shows. A ref callback: it returns its own cleanup.
 */
export function watchTaskBlock(block: HTMLElement | null): (() => void) | undefined {
  if (!block || typeof ResizeObserver === "undefined") return undefined;
  const mark = () => {
    const more = block.scrollTop + block.clientHeight < block.scrollHeight - 1;
    block.toggleAttribute("data-more-below", more);
    // How tall Settled is where it is held, for the fade to end above it.
    const foot = more ? heldFoot(block) : null;
    if (foot) block.style.setProperty("--task-block-foot", `${footRoom(foot)}px`);
    else block.style.removeProperty("--task-block-foot");
  };
  const fit = () => {
    fitEnd(block);
    mark();
  };
  fit();
  block.addEventListener("scroll", mark, { passive: true });
  // The block's own size, and its list's: a list that grows or shrinks changes its end. Border
  // boxes, so the room `fitEnd` adds inside the block doesn't call it again.
  const sizes = new ResizeObserver(fit);
  sizes.observe(block, { box: "border-box" });
  const list = block.querySelector(":scope > .task-list");
  if (list) sizes.observe(list, { box: "border-box" });
  return () => {
    block.removeEventListener("scroll", mark);
    sizes.disconnect();
  };
}
