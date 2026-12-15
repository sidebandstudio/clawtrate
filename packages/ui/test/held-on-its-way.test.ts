// A message sent on the engine while a question waits is held, and drawn at once as a row on its
// way, under an id the engine has never seen (#2507): it offers nothing to press until the engine's
// own message replaces it, which offers Edit and Cancel as any held message does.

import type { ClawtrateBridge, OutgoingMessage } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";

const held = (extra: Partial<OutgoingMessage>): OutgoingMessage => ({
  id: "m-1",
  text: "Keep the yearly ones too.",
  mode: "new",
  status: "held",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: null,
  attachments: [],
  ...extra,
});

const row = (message: OutgoingMessage) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(ShelfRow, {
        message,
        taskKey: "agent:otto:disk-space",
        stopping: false,
        asking: true,
        engine: true,
        act: () => {},
        onTakenBack: () => {},
        onNotice: () => {},
      }),
    }),
  );

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe("a held message on the engine", () => {
  it("F-468: on its way, is shown held with nothing to press", () => {
    const html = row(held({ id: "sending:1", onItsWay: true }));
    expect(html).toContain("Held until you answer");
    expect(html).toContain("Keep the yearly ones too.");
    expect(buttons(html)).toEqual([]);
  });

  it("F-468: once the engine has it, offers Edit and Cancel", () => {
    expect(buttons(row(held({})))).toEqual(["Edit", "Cancel"]);
  });
});
