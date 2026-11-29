// A message that won't go because its task was deleted, started over or archived elsewhere, or a
// steer whose turn ended (#157, F-616): it stays in sight with the task it was written in, and
// goes only where the person chooses.
import type { ClawtrateBridge, OutgoingMessage } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { holdWhileSending, sendUnderWay, waitsOnScreen } from "../src/selection.ts";

const plain: OutgoingMessage = {
  id: "m1",
  text: "Book the table for four",
  mode: "new",
  status: "not-sent",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: "This task was deleted, so this message wasn't sent.",
  attachments: [],
};
const gone: OutgoingMessage = { ...plain, notSentReason: "task-gone" };
const withStatus = (status: OutgoingMessage["status"]): OutgoingMessage => ({ ...plain, status });

const row = (shown: OutgoingMessage) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: { getState: () => ({ bots: [] }) } as unknown as ClawtrateBridge,
      children: createElement(ShelfRow, {
        message: shown,
        taskKey: "agent:otto:dinner",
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
    for (const reason of ["task-gone", "task-reset", "task-archived"] as const) {
      const html = row({ ...plain, notSentReason: reason });
      expect(html).toContain("Book the table for four");
      expect(html).toContain(">Start a new task with this message</button>");
      expect(html).toContain(">Remove</button>");
      expect(html).not.toContain(">Send</button>");
      expect(html).not.toContain("Send as a new message");
      expect(html).toContain(`data-reason="${reason}"`);
    }
    expect(row(gone)).toContain("so this message wasn&#x27;t sent.");
  });

  it("F-616: with files, which go with it, it still offers a new task", () => {
    const html = row({
      ...gone,
      attachments: [{ fileName: "menu.pdf", mimeType: "application/pdf", sizeBytes: 9 }],
    });
    expect(html).toContain(">Start a new task with this message</button>");
    expect(html).not.toContain(">Send</button>");
  });

  it("F-616: a steer whose turn ended offers it as a new message, never Send", () => {
    const html = row({
      ...plain,
      mode: "steer",
      notSentReason: "turn-ended",
      error: "The turn it was for is no longer running, so it wasn't sent.",
    });
    expect(html).toContain(">Send as a new message</button>");
    expect(html).toContain(">Remove</button>");
    expect(html).not.toContain(">Send</button>");
    expect(html).not.toContain("Start a new task with this message");
  });

  it("F-616: another Not sent message keeps Send and offers neither", () => {
    const html = row({ ...plain, notSentReason: "another-gateway", error: "Elsewhere." });
    expect(html).toContain(">Send</button>");
    expect(html).not.toContain("Start a new task with this message");
    expect(html).not.toContain("Send as a new message");
  });

  it("F-616: a task that left the list stays on screen while a message of its may still be refused or waits after a refusal", () => {
    expect(waitsOnScreen(undefined)).toBe(false);
    expect(waitsOnScreen([])).toBe(false);
    for (const status of ["sending", "awaiting-access", "checking", "held", "queued"] as const)
      expect(waitsOnScreen([withStatus(status)]), status).toBe(true);
    for (const reason of ["task-gone", "task-reset", "task-archived"] as const)
      expect(waitsOnScreen([{ ...plain, notSentReason: reason }]), reason).toBe(true);
    // Settled, or waiting for another reason: the list's own choice stands, as before.
    for (const status of ["sent", "cancelled", "handled", "failed", "unconfirmed"] as const)
      expect(waitsOnScreen([withStatus(status)]), status).toBe(false);
    expect(waitsOnScreen([{ ...plain, notSentReason: "another-gateway" }])).toBe(false);
    expect(waitsOnScreen([{ ...plain, notSentReason: "turn-ended" }])).toBe(false);
  });

  it("F-616: a send under way holds its task until each send lets go, once, however often its release runs", () => {
    const key = "agent:otto:dinner";
    expect(sendUnderWay(key)).toBe(false);
    const first = holdWhileSending(key);
    const second = holdWhileSending(key);
    expect(sendUnderWay(key)).toBe(true);
    first();
    first();
    // The second send still holds it: the first's release counted once.
    expect(sendUnderWay(key)).toBe(true);
    second();
    expect(sendUnderWay(key)).toBe(false);
    expect(sendUnderWay("agent:otto:other")).toBe(false);
  });
});
