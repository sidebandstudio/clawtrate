// The card that asks before a bot's message goes to another bot (#6674) lists all that goes: the
// message whole, each file, and how much of the conversation. The card is the engine client's fold of
// the engine's request; how it looks is in visual/.
import { initialState, type Bot } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { enforce } from "../../core/src/bounds.ts";
import { APPROVAL } from "../../core/src/state-bounds.ts";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";

const request = (more: Partial<AgentRequest>): AgentRequest => ({
  ...{ id: "r1", turnId: "u1", taskId: "task-a", kind: "approval", prompt: "Message June: Look" },
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  ...{ status: "open", answer: null, createdAt: 1 },
  ...more,
});

function drawn(more: Partial<AgentRequest>) {
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", engine: true, canApprove: true },
  };
  const env = {
    ...{ taskKey: "task-a", bot: { id: "ada", name: "Ada" } as Bot, bots: [], connection },
    ...{ connected: true, runOf: () => undefined },
  } as unknown as CardEnv;
  // As the app keeps it: nothing the card lists is lost at the bounds of its state.
  const card = enforce(APPROVAL, approvalCard(request(more), "ada")) as never;
  const html = renderToStaticMarkup(
    createElement(
      CardEnvContext.Provider,
      { value: env },
      createElement(ApprovalCardView, { card, domId: "card" }),
    ),
  );
  const list = (name: string) =>
    [
      ...(
        html.match(new RegExp(`<ul[^>]*aria-label="${name}">(.*?)</ul>`, "u"))?.[1] ?? ""
      ).matchAll(/<li>(.*?)<\/li>/gu),
    ].map(([, item]) =>
      item!
        .replace(/<svg.*?<\/svg>/gu, "")
        .replace(/<[^>]+>/gu, " ")
        .replace(/\s+/gu, " ")
        .trim(),
    );
  return {
    ...{ html, files: list("Files"), chat: list("From this chat") },
    open: /<details class="request-full" open=""/u.test(html),
  };
}

describe("#6674: the card for a message to another bot", () => {
  it.each([
    [{ messages: 1 }, "The conversation so far 1 message"],
    [{ messages: 12 }, "The conversation so far 12 messages"],
    [{ messages: 7, part: true }, "Part of the conversation so far newest 7 messages"],
  ] as const)("#6674: lists the conversation that goes with it: %o", (chat, words) => {
    const card = drawn({ toBot: { chat }, files: [{ name: "stock.csv", size: 2048 }] });
    expect(card.chat).toEqual([words]);
    expect(card.files).toEqual(["stock.csv 2 KB"]);
    // Before the buttons, with nothing to open first.
    expect(card.html.indexOf(words.split(" so far")[0]!)).toBeLessThan(
      card.html.indexOf("request-actions"),
    );
  });

  it("#6674: lists no conversation where none goes, nor on any other card", () => {
    expect(drawn({ toBot: {} }).chat).toEqual([]);
    expect(drawn({}).chat).toEqual([]);
  });

  it("#6674: a long message is on screen whole from the start, and other cards keep theirs folded", () => {
    const text = `Count the shortage. ${"Then check the next shelf. ".repeat(20)}Tell nobody else.`;
    const long = drawn({ toBot: {}, text });
    expect(long.open).toBe(true);
    expect(long.html).toContain("Tell nobody else.");
    expect(drawn({ text }).open).toBe(false);
    expect(drawn({ toBot: {} }).open).toBe(false);
  });

  it("#6674: once answered, it still says what went", () => {
    const settled = { status: "answered", answer: { optionId: "allow_once" } };
    expect(drawn({ ...settled, toBot: { chat: { messages: 3 } } }).chat).toEqual([
      "The conversation so far 3 messages",
    ]);
  });
});
