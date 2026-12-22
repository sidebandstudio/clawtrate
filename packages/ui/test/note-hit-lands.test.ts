// Where a search hit on a bot's progress note lands (#4453). With Show commands and Show thinking
// off, a finished run's notes aren't drawn, so the hit lands on that run's reply, or, with no reply,
// on the line that says how the run ended, else the person's message. A note that is drawn, such as
// one in a run still going, is landed on itself. The chat is a stand-in that answers the selectors
// the landing asks; every text is invented.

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
const ending = (id: string) => `.transcript [data-run="${id}"]`;

const item = (id: string, role: "user" | "assistant", more: object = {}) => ({
  id,
  role,
  blocks: [],
  messageId: `m-${id}`,
  ...more,
});

/** The person's message, the run's note, a steer of the person's if asked, then its reply if any. */
function transcript(state: string, reply: boolean, steered = false): Transcript {
  return {
    items: [
      item("asked", "user"),
      item("note", "assistant", { progress: true, runId: "turn-1" }),
      ...(steered ? [item("steer", "user")] : []),
      ...(reply ? [item("answer", "assistant", { runId: "turn-1" })] : []),
      item("next", "user"),
    ],
    runs: [{ id: "turn-1", state, anchorItemId: "asked" }],
  } as unknown as Transcript;
}

beforeEach(() => vi.stubGlobal("CSS", { escape: (text: string) => text }));
afterEach(() => vi.unstubAllGlobals());

describe("#4453: a hit on a progress note the chat doesn't draw", () => {
  it("lands on its finished run's reply", () => {
    const { scope, name } = chat({
      [message("m-answer")]: "reply",
      [ending("turn-1")]: "ending",
      [message("m-asked")]: "asked",
    });
    expect(name(foundElement(scope, transcript("completed", true), "m-note", false))).toBe("reply");
  });

  it("lands on the reply past a steer or an answer the person gave in the run", () => {
    const { scope, name } = chat({
      [message("m-answer")]: "reply",
      [message("m-steer")]: "steer",
      [ending("turn-1")]: "ending",
    });
    expect(name(foundElement(scope, transcript("completed", true, true), "m-note", false))).toBe(
      "reply",
    );
  });

  it("goes on past a reply the chat doesn't draw, to the line that says how the run ended", () => {
    const { scope, name } = chat({ [ending("turn-1")]: "ending", [message("m-asked")]: "asked" });
    expect(name(foundElement(scope, transcript("failed", true), "m-note", false))).toBe("ending");
  });

  it("with no reply, lands on the line that says how the run ended, else the person's message", () => {
    const ended = chat({ [ending("turn-1")]: "ending", [message("m-asked")]: "asked" });
    expect(
      ended.name(foundElement(ended.scope, transcript("failed", false), "m-note", false)),
    ).toBe("ending");
    const quiet = chat({ [row("asked")]: "asked" });
    expect(
      quiet.name(foundElement(quiet.scope, transcript("stopped", false), "m-note", false)),
    ).toBe("asked");
  });

  it("waits while its run goes on, and lands on the note wherever it is drawn", () => {
    const { scope, name } = chat({ [message("m-answer")]: "reply" });
    expect(foundElement(scope, transcript("running", false), "m-note", false)).toBeNull();
    const live = chat({ [message("m-note")]: "note", [message("m-answer")]: "reply" });
    expect(live.name(foundElement(live.scope, transcript("running", false), "m-note", false))).toBe(
      "note",
    );
    // With either switch on the note is drawn in place: until it is, nothing stands in for it.
    expect(name(foundElement(scope, transcript("completed", true), "m-note", true))).toBeNull();
  });
});
