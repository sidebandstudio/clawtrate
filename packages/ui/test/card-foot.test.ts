// A card's foot with "Show commands" off holds only its actions, so with none to offer it draws
// nothing: a Messaged card whose task was archived has no Open and must not keep an empty row.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CardFoot } from "../src/cards/parts.tsx";

vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
}));

const disclosure = { open: false, id: "raw", toggle: () => {}, onPanelKey: () => {} };
const foot = (...children: unknown[]) =>
  renderToStaticMarkup(
    createElement(CardFoot, { disclosure, raw: { state: "loading" } }, ...(children as [])),
  );

it("F-124: a card foot with no action to offer draws no empty row", () => {
  expect(foot(false, null, undefined)).toBe("");
  expect(foot(false, createElement("button", null, "Open"))).toBe(
    '<div class="card-actions"><button>Open</button></div>',
  );
});
