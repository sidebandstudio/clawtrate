// The card of an app in a chat, on an engine whose version has no apps: it keeps the app's name and
// says what is so, where it used to draw nothing.
import type { ChatFile, ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AppCard } from "../src/apps/AppCard.tsx";
import { BridgeProvider } from "../src/bridge.tsx";

const card = (state: object) => {
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const file = { app: "lifts", name: "Lifts.html" } as ChatFile;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, { bridge, children: createElement(AppCard, { file }) }),
  );
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

it("an app's card says it isn't available where the engine has no apps, and that it is removed only where it has", () => {
  const connected = { status: "connected" };
  expect(card({ connection: { ...connected, apps: false } })).toBe(
    "Lifts Not available in this version",
  );
  expect(card({ connection: { ...connected, apps: true }, apps: [] })).toBe("Lifts Removed");
  // The same engine back without them: the list it sent before is still there for a moment.
  const listed = [{ id: "lifts", name: "Lifts", saved: true }];
  expect(card({ connection: { ...connected, apps: false }, apps: listed })).toBe(
    "Lifts Not available in this version",
  );
  // Nothing is said before it is known: while it connects, or before the first list.
  expect(card({ connection: { status: "connecting", apps: false } })).toBe("");
  expect(card({ connection: { ...connected, apps: true } })).toBe("");
});
