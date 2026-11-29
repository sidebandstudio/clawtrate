// A message the gateway refused because its task was deleted or archived elsewhere (#157, F-616):
// it stays in sight with the task it was written in, and goes nowhere but to a new task the
// person starts with it.
import type { ClawtrateBridge, OutgoingMessage } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { waitsOnScreen } from "../src/selection.ts";

const message = (extra: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  id: "m1",
  text: "Book the table for four",
  mode: "new",
  status: "not-sent",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: "This task was deleted or started over, so this message wasn't sent.",
  attachments: [],
  notSentReason: "task-gone",
  ...extra,
});

const row = (shown: OutgoingMessage) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: { getState: () => ({ bots: [] }) } as unknown as ClawtrateBridge,
      children: createElement(ShelfRow, {
        message: shown,
        taskKey: "agent:otto:dinner",
        botId: "otto",
        stopping: false,
        asking: false,
        act: () => {},
        onTakenBack: () => {},
        onNotice: () => {},
      }),
    }),
  );

describe("a message whose task is gone (#157)", () => {
  it("F-616: offers a new task with it and Remove, never Send, keeping its words and why", () => {
    for (const reason of ["task-gone", "task-archived"] as const) {
      const html = row(message({ notSentReason: reason }));
      expect(html).toContain("Book the table for four");
      expect(html).toContain(">Start a new task with this message</button>");
      expect(html).toContain(">Remove</button>");
      expect(html).not.toContain(">Send</button>");
      expect(html).toContain(`data-reason="${reason}"`);
    }
    expect(row(message())).toContain("so this message wasn&#x27;t sent.");
  });

  it("F-616: with files, which a new task can't take yet, it can only be removed", () => {
    const html = row(
      message({
        attachments: [{ fileName: "menu.pdf", mimeType: "application/pdf", sizeBytes: 9 }],
      }),
    );
    expect(html).not.toContain("Start a new task with this message");
    expect(html).not.toContain(">Send</button>");
    expect(html).toContain(">Remove</button>");
  });

  it("F-616: another Not sent message keeps Send and offers no new task", () => {
    const html = row(message({ notSentReason: "another-gateway", error: "Elsewhere." }));
    expect(html).toContain(">Send</button>");
    expect(html).not.toContain("Start a new task with this message");
  });

  it("F-616: a task that left the list stays on screen while a message of its may still be refused or waits after a refusal", () => {
    expect(waitsOnScreen(undefined)).toBe(false);
    expect(waitsOnScreen([])).toBe(false);
    for (const status of ["sending", "awaiting-access", "checking", "held"] as const)
      expect(waitsOnScreen([message({ status, notSentReason: undefined })]), status).toBe(true);
    expect(waitsOnScreen([message()])).toBe(true);
    expect(waitsOnScreen([message({ notSentReason: "task-archived" })])).toBe(true);
    // Settled, or waiting for another reason: the list's own choice stands, as before.
    for (const status of ["sent", "cancelled", "handled", "failed", "unconfirmed"] as const)
      expect(waitsOnScreen([message({ status, notSentReason: undefined })]), status).toBe(false);
    expect(waitsOnScreen([message({ notSentReason: "another-gateway" })])).toBe(false);
  });
});
