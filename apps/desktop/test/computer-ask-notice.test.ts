// The notification of a question a bot on another computer brings up (#3873): when one is shown, what
// it says, and what choosing it does. The notifier is a stand-in; no notification here is a real one.
import type { ComputerAsk, ComputerAsks } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import { followAsks } from "../src/main/computer-ask-notice.ts";

const ASK: ComputerAsk = {
  ...{ id: "ask-1", from: "mini-2", what: "add", name: "pi", address: "pi.example" },
  ...{ askedAt: 0, expiresAt: 600_000 },
};

function followed() {
  let tell: (now: ComputerAsks | undefined) => void = () => {};
  const chosen = vi.fn();
  const shown: { body: string; choose: () => void; end: ReturnType<typeof vi.fn> }[] = [];
  const openWindow = vi.fn();
  const follow = (listener: typeof tell) => {
    tell = listener;
    return () => {};
  };
  const showOwn = (body: string, choose: () => void) => {
    const end = vi.fn();
    shown.push({ body, choose, end });
    return end;
  };
  followAsks({ follow, chosen }, { showOwn }, openWindow);
  return { shown, chosen, openWindow, tell: (now?: ComputerAsks) => tell(now) };
}

it("#3873: it names the computer that asks, never the one to add, and goes with its question", () => {
  const e = followed();
  e.tell({ ask: ASK });
  e.tell({ ask: { ...ASK, chosen: true } });
  expect(e.shown.map(({ body }) => body)).toEqual([
    "A bot on mini-2 wants to change your computers.",
  ]);
  expect(e.shown[0]!.end).not.toHaveBeenCalled();
  e.tell();
  expect(e.shown[0]!.end).toHaveBeenCalledTimes(1);
  e.tell({ notDone: { id: "ask-1", what: "add", name: "pi", why: "reach" } });
  expect(e.shown).toHaveLength(1);
});

it("#3873: choosing it brings the window and opens that question; one soon after a no has none", () => {
  const e = followed();
  e.tell({ ask: { ...ASK, quiet: true } });
  expect(e.shown).toEqual([]);
  e.tell();
  e.tell({ ask: { ...ASK, id: "ask-2" } });
  e.shown[0]!.choose();
  expect(e.openWindow).toHaveBeenCalledTimes(1);
  expect(e.chosen.mock.calls).toEqual([["ask-2"]]);
});
