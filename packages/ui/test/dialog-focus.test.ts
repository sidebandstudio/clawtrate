// Where a dialog puts focus as it opens: only on something that can take it, shown and its own,
// and its own ring when nothing can. Stand-ins for the elements: each answers the one selector it
// is found by, whether it is drawn, and which dialog holds it.
import { describe, expect, it, vi } from "vitest";
import { focusInside } from "../src/bots/Dialog.tsx";

type Stand = { focus: () => void };

function open(each: { found: string; shown?: boolean; in?: object }[]) {
  const dialog = {
    dataset: {} as Record<string, string>,
    querySelectorAll: (_: string) => [] as Stand[],
  };
  const elements = each.map(({ found, shown = true, in: holder = dialog }) => ({
    found,
    focus: vi.fn(),
    closest: () => holder,
    getClientRects: () => (shown ? [{}] : []),
  }));
  dialog.querySelectorAll = (selector) =>
    elements.filter((element) => selector.includes(element.found));
  focusInside(dialog as unknown as HTMLDialogElement);
  return { focused: elements.findIndex((element) => element.focus.mock.calls.length > 0), dialog };
}

const ASKS = "[data-b-focus]:not([disabled])";
const TITLE = "h2[tabindex]";
const BUTTON = "button:not([disabled])";

describe("focus as a dialog opens", () => {
  it("passes over a control that asks for focus but isn't shown", () => {
    expect(open([{ found: ASKS, shown: false }, { found: TITLE }]).focused).toBe(1);
  });

  it("passes over a control in a dialog inside this one", () => {
    expect(open([{ found: BUTTON, in: {} }, { found: BUTTON }]).focused).toBe(1);
  });

  it("keeps focus and shows its ring when nothing inside can take it", () => {
    const { focused, dialog } = open([{ found: BUTTON, shown: false }]);
    expect(focused).toBe(-1);
    expect(dialog.dataset).toEqual({ ring: "" });
  });

  it("shows no ring when something took focus", () => {
    expect(open([{ found: TITLE }]).dialog.dataset).toEqual({});
  });
});
