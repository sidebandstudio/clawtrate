// First run's offer of this Mac (BotComputer.tsx): a held or earlier key never says yes for the
// person. Return on "Create bot", still repeating when the offer opens, pressed its "Set up".

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BotComputer, consentKey } from "../src/setup/BotComputer.tsx";

describe("the offer of this Mac", () => {
  it("opens on the chosen place, never on the button that consents", () => {
    // The dialog notes what had focus as it first renders; a static render has no document.
    vi.stubGlobal("document", { activeElement: null });
    const html = renderToStaticMarkup(
      createElement(BotComputer, { bridge: {} as never, bot: "Juniper", onClose: () => {} }),
    );
    const setUp = /<button[^>]*>Set up<\/button>/.exec(html)?.[0] ?? "";
    expect(setUp).not.toBe("");
    expect(setUp).not.toContain("data-b-focus");
    expect(html).toMatch(/<button[^>]*role="radio"[^>]*data-b-focus=""/);
    vi.unstubAllGlobals();
  });

  it("is pressed by a key only when that key went down while it was open", () => {
    // A Return held from "Create bot": only its repeats and its release reach the offer.
    const held = new Set<string>();
    expect(consentKey({ type: "keydown", key: "Enter", repeat: true }, held)).toBe(false);
    expect(consentKey({ type: "keyup", key: "Enter", repeat: false }, held)).toBe(false);
    // A Space whose press came before the offer: its release presses nothing.
    expect(consentKey({ type: "keyup", key: " ", repeat: false }, held)).toBe(false);
    // A press begun on it, and its release.
    const fresh = new Set<string>();
    expect(consentKey({ type: "keydown", key: " ", repeat: false }, fresh)).toBe(true);
    expect(consentKey({ type: "keyup", key: " ", repeat: false }, fresh)).toBe(true);
    expect(consentKey({ type: "keydown", key: "Enter", repeat: false }, fresh)).toBe(true);
    // Held on after that: its repeats are refused.
    expect(consentKey({ type: "keydown", key: "Enter", repeat: true }, fresh)).toBe(false);
  });
});
