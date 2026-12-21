// A message OpenClaw 2026.11.12 answered about its earlier send (#1299): one stopped before it ran
// waits on the shelf as Not sent, in Clawtrate's words, never the gateway's, with Send and Remove;
// one the gateway asked to send again keeps its Unknown or Unconfirmed row, with Resend and Delete.

import {
  STOPPED_BEFORE_IT_REACHED,
  UNCONFIRMED_ERROR,
  UNKNOWN_ERROR,
  type ClawtrateBridge,
  type OutgoingMessage,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { OutgoingBubble } from "../src/LiveTurn.tsx";

const message = (
  status: OutgoingMessage["status"],
  error: string,
  extra: Partial<OutgoingMessage> = {},
): OutgoingMessage => ({
  id: "m-1",
  text: "Read this.",
  mode: "new",
  status,
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error,
  attachments: [],
  ...extra,
});

const withBridge = (children: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(BridgeProvider, { bridge: {} as ClawtrateBridge, children }));

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("the row of a message the gateway answered about its earlier send (#1299)", () => {
  it("stopped before it ran: Not sent on the shelf, in Clawtrate's words, with Send and Remove", () => {
    const html = withBridge(
      createElement(ShelfRow, {
        message: message("not-sent", STOPPED_BEFORE_IT_REACHED, {
          steer: "withdrawn",
          notSentReason: "stopped-before-it-ran",
        }),
        taskKey: "agent:pip:a",
        stopping: false,
        asking: false,
        steers: true,
        act: () => {},
        onTakenBack: () => {},
        onNotice: () => {},
      }),
    );
    expect(html).toContain('data-kind="not-sent"');
    // Carried as the row's reason, which wraps in full (as a row held for its files does), and
    // the message's text after it.
    expect(html).toContain('data-reason="stopped-before-it-ran"');
    expect(html).toContain(
      "<b>Not sent</b> <span>Stopped before it reached the bot. Send it again if you still want it.</span> <span>Read this.</span>",
    );
    expect(html).not.toContain("message ID");
    expect(buttons(html)).toEqual(["Send", "Remove"]);
  });

  for (const [status, error, words] of [
    ["unconfirmed", UNCONFIRMED_ERROR, "The gateway took it, but its history doesn&#x27;t show it"],
    ["unknown", UNKNOWN_ERROR, "Not known whether the gateway received it"],
  ] as const) {
    it(`asked to send the same again, ${status}: its row as before, with Resend and Delete`, () => {
      const html = withBridge(
        createElement(OutgoingBubble, {
          message: message(status, error),
          taskKey: "agent:pip:a",
          connected: true,
        }),
      );
      expect(html).toContain(`data-status="${status}"`);
      expect(html).toContain(words);
      expect(html).not.toContain("Failed");
      expect(buttons(html)).toEqual(["Resend", "Delete"]);
    });
  }
});
