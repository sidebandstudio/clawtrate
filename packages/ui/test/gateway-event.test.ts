// #637: a system event the gateway woke a task with, on a gateway that writes the event as its
// own row (OpenClaw 2026.11.10): the gateway's quiet line, with the event's text behind a
// disclosure that says the words aren't the gateway's or Clawtrate's own, and none of a person's
// or a bot's message parts. The mounted
// conversation is checked in visual/gateway-event.visual.spec.ts. Rows have the fields a
// development instance of 2026.11.10 returned, with made-up ids.

import { mapHistory } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GatewayEventLine, SystemLine } from "../src/GatewayEventLine.tsx";

const row = (text: string) => ({
  role: "user",
  content: text,
  timestamp: 1_800_000_000_000,
  idempotencyKey: "ev-key",
  provenance: { kind: "internal_system", sourceTool: "exec" },
  __openclaw: {
    senderIsOwner: false,
    transport: { channel: "webchat", messageId: "ev-key" },
    id: "ev-1",
    idempotencyKey: "ev-key",
    seq: 3,
  },
});

const markupOf = (text: string) => {
  const [item] = mapHistory([row(text)], { gatewayEvents: true });
  return renderToStaticMarkup(createElement(GatewayEventLine, { item: item! }));
};

describe("#637: the gateway's event line", () => {
  it("says the gateway started a turn, once, with the event's text behind a disclosure that says the words aren't the gateway's or Clawtrate's", () => {
    const markup = markupOf("Exec completed (b7d41c2e, code 0, 12s): the command you ran finished");
    expect(markup).toMatch(
      /^<div class="update-line" data-testid="gateway-event"><p class="event-line" data-side="center">The gateway started a turn by itself<\/p>/,
    );
    expect(markup).toMatch(
      /<details class="event-details"><summary class="event-line" data-side="center">Text that came with it<svg[^>]*aria-hidden="true"/,
    );
    // Before the words, always: whatever started the turn wrote them, not the gateway or Clawtrate.
    expect(markup).toContain(
      '<div class="card event-body"><p class="gateway-event-note">Written by whatever started this turn (a command, a bot or another app), not by the gateway or Clawtrate.</p><p class="gateway-event-text">',
    );
    expect(markup).toContain(
      '<p class="gateway-event-text">Exec completed (b7d41c2e, code 0, 12s): the command you ran finished</p>',
    );
  });

  it("has none of a message's parts: no avatar, bubble, name or actions, and no button but the disclosure", () => {
    const markup = markupOf("Exec completed (b7d41c2e, code 0, 12s): done");
    for (const part of ["avatar", "bubble", "msg", "msg-actions", "<button", "You"])
      expect(markup).not.toContain(part);
  });

  it("shows the event's text as text, never as markup, its line breaks kept", () => {
    const markup = markupOf("<img src=x onerror=alert(1)> **bold**\n[link](https://example.com)");
    expect(markup).not.toContain("<img");
    expect(markup).toContain(
      "&lt;img src=x onerror=alert(1)&gt; **bold**\n[link](https://example.com)",
    );
  });
});

describe("#637: a system item in the conversation (SystemLine)", () => {
  it("is the gateway's event line when the item carries an event's text", () => {
    const [item] = mapHistory([row("Exec completed (b7d41c2e, code 0, 12s): done")], {
      gatewayEvents: true,
    });
    const markup = renderToStaticMarkup(createElement(SystemLine, { item: item! }));
    expect(markup).toContain('data-testid="gateway-event"');
    expect(markup).toContain("Exec completed (b7d41c2e, code 0, 12s): done");
  });

  it("is the plain line alone otherwise, on 2026.10.6 and for a row without the event's shape", () => {
    for (const item of [
      mapHistory([row("Exec completed (b7d41c2e, code 0, 12s): done")])[0]!,
      mapHistory([{ ...row("typed by a client"), idempotencyKey: "other:user" }], {
        gatewayEvents: true,
      })[0]!,
    ])
      expect(renderToStaticMarkup(createElement(SystemLine, { item }))).toBe(
        '<p class="event-line" data-side="center">The gateway started a turn by itself</p>',
      );
  });
});

describe("#1061: the gateway's notice that a task changed", () => {
  const NOTICE =
    'Session "agent:marlow:newsletter-intro" changed (other actor). Reconcile before acting: session_status sessionKey "agent:marlow:newsletter-intro" changesSince 7.';
  // As OpenClaw 2026.10.6 stores it: its delivery names the event's occurrence, not its key.
  const notice = {
    ...row(NOTICE),
    provenance: { kind: "internal_system", sourceTool: "session" },
    idempotencyKey: "r2:user",
    __openclaw: {
      senderIsOwner: false,
      transport: { channel: "webchat", messageId: "occurrence-1" },
      id: "ev-2",
      idempotencyKey: "r2:user",
      seq: 3,
    },
  };

  it("is the gateway's line on 2026.10.6 too, with the notice behind the disclosure, said to be the gateway's own", () => {
    const [item] = mapHistory([notice]);
    const markup = renderToStaticMarkup(createElement(SystemLine, { item: item! }));
    expect(markup).toContain('data-testid="gateway-event"');
    expect(markup).toContain(
      `<p class="gateway-event-note">OpenClaw&#x27;s own notice to the bot that another task changed.</p><p class="gateway-event-text">${NOTICE.replaceAll('"', "&quot;")}</p>`,
    );
    expect(markup).not.toContain("Written by whatever started this turn");
    for (const part of ["avatar", "bubble", "msg-actions", "You"])
      expect(markup).not.toContain(part);
  });
});
