// A message drawn only in part (#1257): it says so where it is drawn and offers the rest, Show all
// draws it whole, a failed read says why and keeps the notice, and Copy and the thread take the
// whole text, read first, or say why not and copy nothing.

import type { ClawtrateBridge, TranscriptItem } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { messageOf, userCut } from "../src/Messages.tsx";
import {
  CUT_WORDS,
  CutMarkdown,
  CutNotice,
  LiveCutNotice,
  WholeReadsProvider,
  wholeMessageText,
  type WholeReads,
} from "../src/whole-text.tsx";

const WHOLE = `${"The report covers the disk, the logs and the backups. ".repeat(400)}The end.`;
const SHOWN = WHOLE.slice(0, 16_000);

const item = (role: "user" | "assistant", text: string, cut: boolean): TranscriptItem => ({
  id: `${role}-1`,
  role,
  timestamp: 1,
  model: null,
  messageId: `row-${role}`,
  blocks: [{ kind: "text", text, ...(role === "assistant" ? { messageId: `row-${role}` } : {}) }],
  ...(cut ? { cut: ["blocks[0].text"] } : {}),
});

type State = ReturnType<WholeReads["get"]>;

/** Reads as the conversation holds them, each item in `state`; `read` answers with `answer`. */
function reads(state: State, answer?: TranscriptItem | Error) {
  const asked: string[] = [];
  const value: WholeReads = {
    get: () => state,
    read: async (itemId) => {
      asked.push(itemId);
      if (!answer || answer instanceof Error) throw answer ?? new Error("none");
      return answer;
    },
    holdPlace: () => {},
    focusWhenRead: () => {},
    takeFocus: () => false,
  };
  return { value, asked };
}

function render(node: ReactNode, value: WholeReads) {
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(WholeReadsProvider, { reads: value, children: node }),
    }),
  );
}

const drawn = (text: string, cut: { itemId: string } | undefined, state: State) => {
  const { value } = reads(state);
  return render(
    [
      createElement(CutMarkdown, { key: "t", text, cut }),
      createElement(CutNotice, { key: "n", text, cut }),
    ],
    value,
  );
};

const cut = { itemId: "assistant-1", messageId: "row-assistant" };

describe("a message drawn only in part (#1257)", () => {
  it("a whole message shows no notice", () => {
    const html = drawn("All of it.", undefined, undefined);
    expect(html).not.toContain("cut-notice");
    expect(html).not.toContain(CUT_WORDS.showAll);
  });

  it("a cut one says so where it is drawn, with Show all", () => {
    const html = drawn(SHOWN, cut, undefined);
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(CUT_WORDS.notice).toBe("Only the start of this message is shown.");
    expect(html).toMatch(/<button[^>]*data-testid="show-all"[^>]*>Show all<\/button>/);
    expect(html).not.toContain("cut-failed");
  });

  it("Show all is held while the read is under way", () => {
    const html = drawn(SHOWN, cut, { status: "reading" });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Show all</);
  });

  it("read whole, it shows all of its text and no notice", () => {
    const html = drawn(SHOWN, cut, { status: "read", item: item("assistant", WHOLE, false) });
    expect(html).toContain("The end.");
    expect(html).not.toContain("cut-notice");
  });

  it("a failed read says why and keeps the notice and Show all", () => {
    const reason = "The gateway didn't answer in time.";
    const html = drawn(SHOWN, cut, { status: "failed", reason });
    expect(html).toContain(`<span>${CUT_WORDS.notice}</span>`);
    expect(html).toContain(`Couldn&#x27;t read the rest: ${reason.replace("'", "&#x27;")}`);
    expect(html).toContain(">Show all</button>");
    expect(html).not.toContain("The end.");
  });

  it("an item read whole that no longer holds the message says so", () => {
    const other = item("assistant", "Something else entirely.", false);
    const html = drawn(SHOWN, cut, { status: "read", item: other });
    expect(html).toContain(
      `Couldn&#x27;t read the rest: The gateway no longer has this message.`,
    );
  });

  it("a live reply past its bound says only its start shows until it ends", () => {
    expect(renderToStaticMarkup(createElement(LiveCutNotice))).toContain(
      "Only the start shows until the reply ends.",
    );
  });
});

describe("Copy and the thread on a message drawn only in part (#1257)", () => {
  const transcript = (each: TranscriptItem) =>
    ({ items: [each], outbox: [], runs: [] }) as unknown as Parameters<typeof messageOf>[0];

  it("Copy of a bot's cut reply reads it whole first and copies all of it", async () => {
    const message = messageOf(transcript(item("assistant", SHOWN, true)), "row-assistant")!;
    expect(message.cut).toEqual(cut);
    const { value, asked } = reads(undefined, item("assistant", WHOLE, false));
    await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
    expect(asked).toEqual(["assistant-1"]);
  });

  it("Copy of a person's own cut message does the same", async () => {
    const own = item("user", SHOWN, true);
    expect(userCut(own)).toEqual({ itemId: "user-1" });
    const message = messageOf(transcript(own), "row-user")!;
    const { value } = reads(undefined, item("user", WHOLE, false));
    await expect(wholeMessageText(message, value)).resolves.toBe(WHOLE);
  });

  it("Copy says why when the rest can't be read, and copies nothing shortened", async () => {
    const message = messageOf(transcript(item("assistant", SHOWN, true)), "row-assistant")!;
    const { value } = reads(undefined, new Error("The gateway didn't answer in time."));
    await expect(wholeMessageText(message, value)).rejects.toThrow(
      "The gateway didn't answer in time.",
    );
  });

  it("Copy of a whole message reads nothing", async () => {
    const message = messageOf(transcript(item("assistant", "Short.", false)), "row-assistant")!;
    expect(message.cut).toBeUndefined();
    const { value, asked } = reads(undefined);
    await expect(wholeMessageText(message, value)).resolves.toBe("Short.");
    expect(asked).toEqual([]);
  });
});
