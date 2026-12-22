// Where a search hit on a message another bot sent into this task lands (#4469): the chat draws
// it as a card of its own in the place of a message, a "Message from" line or, when it started no
// run here, a line that opens to its words, and the hit lands on that card. A message drawn as a
// message or a row still lands there. The chat is a stand-in that answers the selectors the
// landing asks; every text is invented.

import type { Transcript } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foundElement } from "../src/search/found.tsx";

/** A chat that draws exactly the elements named, by the selector the landing asks for each. */
function chat(drawn: Record<string, string>) {
  const elements = new Map(
    Object.entries(drawn).map(([selector, name]) => [selector, { name } as unknown as HTMLElement]),
  );
  return {
    scope: { querySelector: (selector: string) => elements.get(selector) ?? null } as Element,
    name: (element: HTMLElement | null) => (element as { name?: string } | null)?.name ?? null,
  };
}

const message = (id: string) => `.transcript [data-message="${id}"]`;
const row = (id: string) => `.transcript [data-item="${id}"]`;
const card = (id: string) => `.transcript [data-received="${id}"]`;

/** The person's message, another bot's message that started a run here, then the reply to it. */
const transcript = {
  items: [
    { id: "asked", role: "user", blocks: [], messageId: "m-asked" },
    { id: "from-bot", role: "user", blocks: [], messageId: "m-from-bot" },
    { id: "answer", role: "assistant", blocks: [], messageId: "m-answer" },
  ],
  runs: [],
} as unknown as Transcript;

beforeEach(() => vi.stubGlobal("CSS", { escape: (text: string) => text }));
afterEach(() => vi.unstubAllGlobals());

describe("#4469: a hit on a message another bot sent into this task", () => {
  it("lands on the card the chat draws for it, by the message's id or its item's", () => {
    const { scope, name } = chat({
      [card("from-bot")]: "card",
      [message("m-asked")]: "asked",
      [message("m-answer")]: "reply",
    });
    expect(name(foundElement(scope, transcript, "m-from-bot"))).toBe("card");
    expect(name(foundElement(scope, transcript, "from-bot"))).toBe("card");
  });

  it("lands where it always did on a message or a row the chat draws, and nowhere when none is", () => {
    const { scope, name } = chat({
      [message("m-asked")]: "asked",
      [row("answer")]: "answer's row",
      [card("answer")]: "card",
    });
    expect(name(foundElement(scope, transcript, "m-asked"))).toBe("asked");
    expect(name(foundElement(scope, transcript, "m-answer"))).toBe("answer's row");
    expect(foundElement(scope, transcript, "m-from-bot")).toBeNull();
  });
});
