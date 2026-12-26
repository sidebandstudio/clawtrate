// Since when a dialog is the one in use (`on-top.ts`): as it opens over another, and again as the
// one over it goes. Plain stand-ins for the elements.
import { expect, it, vi } from "vitest";
import { noteTop, onTopSince, opened } from "../src/bots/on-top.ts";

it("#3873: a dialog's time on top starts anew when the one over it has gone", () => {
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
  const [first, second] = [{}, {}] as HTMLDialogElement[] as [HTMLDialogElement, HTMLDialogElement];
  opened.push(first);
  noteTop();
  noteTop();
  expect(onTopSince(first)).toBe(100);
  opened.push(second);
  noteTop();
  expect([onTopSince(first), onTopSince(second)]).toEqual([Infinity, 200]);
  opened.pop();
  noteTop();
  expect([onTopSince(first), onTopSince(second)]).toEqual([300, Infinity]);
  opened.pop();
  noteTop();
  expect([onTopSince(first), onTopSince(null)]).toEqual([Infinity, Infinity]);
  vi.restoreAllMocks();
});
