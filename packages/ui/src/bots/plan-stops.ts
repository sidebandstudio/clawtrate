import { useLayoutEffect, type RefObject } from "react";

/** From the top of the list's content, wherever it is scrolled to. */
type Span = { top: number; bottom: number };

/**
 * Where a list `height` high stops to show `row`: at the first of `tops`, its rows and headings, that
 * leaves the row's end in view, and never past the row's own top. One taller than the list starts at
 * its top.
 */
export const planStop = (tops: readonly number[], height: number, { top, bottom }: Span): number =>
  Math.min(top, tops.find((each) => each >= bottom - height) ?? bottom - height);

/** `--plan-rest`, the room under the last plan that lets the list's end stop so too. */
function place(list: HTMLElement, show: boolean) {
  if (!list.lastElementChild) return;
  const height = list.clientHeight;
  const start = list.getBoundingClientRect().top - list.scrollTop;
  const at = (element: Element): Span => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top: top - start, bottom: bottom - start };
  };
  const tops = [...list.querySelectorAll(".b-group, .b-choices > li")].map((each) => at(each).top);
  const end = at(list.lastElementChild).bottom;
  const last = planStop(tops, height, { top: tops.at(-1) ?? 0, bottom: end });
  const rest = end <= height ? 0 : Math.max(0, last + height - end);
  list.style.setProperty("--plan-rest", `${rest}px`);
  const row = show && end > height ? list.querySelector('[aria-checked="true"]') : null;
  if (!row) return;
  const span = at(row);
  if (span.top < list.scrollTop || span.bottom > list.scrollTop + height)
    list.scrollTop = planStop(tops, height, span);
}

const listIn = (form: HTMLElement | null) =>
  form?.querySelector<HTMLElement>('[data-testid="account-choices"]') ?? null;

/**
 * Keeps the chosen plan in view in the list inside `form`, which scrolls by itself in a narrow
 * window: as it is chosen or shown, and when the list's size changes. New `accounts` only measure it
 * again, so it stays where the person scrolled it.
 */
export function usePlanStops(
  form: RefObject<HTMLElement | null>,
  chosen: string | null,
  step: string,
  ready: boolean,
  accounts: unknown,
) {
  useLayoutEffect(() => {
    const list = listIn(form.current);
    if (list) place(list, false);
  }, [form, accounts]);
  useLayoutEffect(() => {
    const list = listIn(form.current);
    if (!list) return;
    place(list, true);
    const observer = new ResizeObserver(() => place(list, true));
    // Its border box: the room at its end isn't a change of size.
    observer.observe(list, { box: "border-box" });
    return () => observer.disconnect();
  }, [form, chosen, step, ready]);
}
