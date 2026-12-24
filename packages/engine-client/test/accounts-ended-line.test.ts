// The line that says a bot can't use the owner's connected accounts in a chat any more, as this
// client is told it and the conversation draws it.
import type { EngineLine as Line } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CardEnvContext, type CardEnv } from "../../ui/src/cards/context.tsx";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

/**
 * What the conversation says in Otto's chat, on an app that calls the engine's computer this, and
 * its own `here` when it says that it works with another computer's bots.
 */
function drawn(line: object, computer: string, here?: string) {
  const message = { id: "m1", taskId: "t1", role: "system", text: "", status: "whole" };
  const none = {
    turnId: null,
    fromBot: null,
    checkInId: null,
    reactions: [],
    files: [],
    links: [],
  };
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    task: null,
    sequence: 1,
    messages: [{ ...message, ...none, line, createdAt: 50, ordinal: 1 }],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  } as unknown as Parameters<typeof fromSnapshot>[0]);
  const shown = transcriptOf("t1", record, 0).items[0]?.engineLine as Line;
  const children = createElement(EngineLine, { line: shown, bot: "Otto" });
  const connection = { computer, ...(here !== undefined && { otherComputer: { here } }) };
  const value = { connection } as unknown as CardEnv;
  return renderToStaticMarkup(createElement(CardEnvContext, { value, children }))
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'");
}

it("#3617: a chat says that a phone nobody marked ended the use of the owner's accounts, and where to mark it", () => {
  const line = { kind: "accounts-ended", device: "Phone", mark: "can" };
  expect(drawn(line, "this Mac")).toBe(
    "Phone isn't marked as yours, so Otto can't use your connected accounts in this chat. Mark it on this Mac, then start a new chat.",
  );
  // On the phone itself the computer is named.
  expect(drawn({ ...line, answered: true }, "Studio")).toMatch(
    / Mark it on Studio, then start a new chat\.$/,
  );
  // Once it is marked.
  expect(drawn({ ...line, mark: "done" }, "this Mac")).toBe(
    "This chat has messages from before Phone was marked as yours, so Otto can't use your connected accounts here. Start a new chat.",
  );
  expect(drawn({ kind: "accounts-ended", name: "Noor", answered: true }, "this Mac")).toBe(
    "Noor answered here, so this chat can't use the owner's connected accounts any more. A new chat can.",
  );
});

it("#3617: while a phone can't be marked, the line says where a new chat has the owner's accounts", () => {
  const line = { kind: "accounts-ended", device: "iPhone" };
  const next = (rest: object, computer: string, here?: string) => {
    const [, said, step] = /^(.+ in this chat\.) (.+)$/.exec(
      drawn({ ...line, ...rest }, computer, here),
    )!;
    expect(said).toBe(
      "iPhone isn't marked as yours, so Otto can't use your connected accounts in this chat.",
    );
    return step;
  };
  // The owner's own app, and a Mac and a browser they marked.
  expect(next({ works: "here" }, "this Mac")).toBe("Start a new chat on this Mac.");
  expect(next({ works: "here" }, "Studio", "this Mac")).toBe("Start a new chat on this Mac.");
  expect(next({ works: "here" }, "Studio")).toBe("Start a new chat here.");
  // A device whose words aren't the owner's: never "this Mac", also on one.
  expect(next({ works: "marked" }, "Studio", "this Mac")).toBe(
    "Start a new chat on a device that's marked as yours.",
  );
  expect(next({}, "Studio", "this Mac")).toBe(
    "Mark another of your devices on Studio, then start a new chat on it.",
  );
});
