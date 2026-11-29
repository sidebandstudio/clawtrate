// A message OpenClaw 2026.11.12 answered about its earlier send (#1299): one stopped before it ran
// that a press couldn't send on is Failed, in Clawtrate's words, never the gateway's; one still
// queued stays Unconfirmed. Each row offers Resend and Delete.

import {
  STOPPED_BEFORE_IT_RAN,
  UNCONFIRMED_ERROR,
  type ClawtrateBridge,
  type OutgoingMessage,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { OutgoingBubble } from "../src/LiveTurn.tsx";

const message = (status: OutgoingMessage["status"], error: string): OutgoingMessage => ({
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
});

function row(outgoing: OutgoingMessage): string {
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(OutgoingBubble, {
        message: outgoing,
        taskKey: "agent:pip:a",
        connected: true,
      }),
    }),
  );
}

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("the row of a message the gateway answered about its earlier send (#1299)", () => {
  it("stopped before it ran: Failed, with Clawtrate's words, Resend and Delete", () => {
    const html = row(message("failed", STOPPED_BEFORE_IT_RAN));
    expect(html).toContain('data-status="failed"');
    expect(html).toContain(
      '<span title="Stopped before it was sent on. Resend sends it again.">Failed to send</span>',
    );
    expect(html).not.toContain("message ID");
    expect(buttons(html)).toEqual(["Resend", "Delete"]);
  });

  it("still queued: Unconfirmed, with Resend and Delete", () => {
    const html = row(message("unconfirmed", UNCONFIRMED_ERROR));
    expect(html).toContain('data-status="unconfirmed"');
    expect(html).toContain("The gateway took it, but its history doesn&#x27;t show it");
    expect(html).not.toContain("Failed");
    expect(buttons(html)).toEqual(["Resend", "Delete"]);
  });
});
