// A person's own picture, read back from their gateway when this app holds no
// copy (#469). The route's answers are as a development gateway on OpenClaw
// 2026.10.6 gave them: a ticket answer of `available`, `mimeType`, `sizeBytes`,
// `mediaTicket` and `mediaTicketExpiresAt`, then the bytes for the ticket.
//
// The qualifying-address rule is the product's: these clients connect at
// `wss://gateway.example`, and the fake fetch stands in for its HTTPS origin.

import { describe, expect, it } from "vitest";
import { inboundRef, MAX_SENT_SOURCES, sentSources } from "../src/mapping.ts";
import { FIRST, SECOND, SHOT, sentRow } from "./sent-attachments-rows.ts";

describe("F-557: which reference a person's picture is read back by", () => {
  it("F-557: only `media://inbound/<id>` exactly, with nothing to decode and nothing else named", () => {
    expect(inboundRef(SHOT.url)).toBe(SHOT.url);
    for (const value of [
      "media://inbound/",
      "media://inbound/.",
      "media://inbound/..",
      "media://inbound/a/b.png",
      "media://inbound/..%2FAGENTS.md",
      "media://inbound/a\\b.png",
      "media://inbound/a.png?x=1",
      "media://inbound/a.png#x",
      "media://inbound/a b.png",
      "media://inbound/a\u0000.png",
      "media://outbound/a.png",
      "media://user@inbound/a.png",
      "file:///tmp/a.png",
      "https://gateway.example/a.png",
      "/state/media/inbound/a.png",
      "AGENTS.md",
      `media://inbound/${"a".repeat(600)}.png`,
      42,
      null,
    ])
      expect(inboundRef(value), String(value)).toBeNull();
  });

  it("F-557: a person's own rows give their files' references by row key and place; a bot's or the gateway's rows, and an entry's local path, give none", () => {
    const withPath = { ...SECOND, path: "/state/media/inbound/second.png" };
    const pathOnly = { ...FIRST, url: undefined, path: "/state/media/inbound/first.png" };
    const sources = sentSources([
      sentRow("m1", "one", [SHOT]),
      sentRow("m2", "two", [pathOnly, withPath]),
      // A bot's row naming media, and a turn the gateway wrote itself: neither is the person's.
      { role: "assistant", content: "x", __openclaw: { id: "a1", media: [FIRST] } },
      { role: "toolResult", content: "x", __openclaw: { id: "t1", media: [FIRST] } },
      {
        role: "user",
        content: "resume",
        provenance: { kind: "internal_system" },
        __openclaw: { id: "g1", idempotencyKey: "g1:user", media: [FIRST] },
      },
      // A row with no idempotency key is asked for by its id.
      { role: "user", content: "", __openclaw: { id: "row-x", media: [FIRST] } },
    ]);
    expect([...sources.entries()].sort()).toEqual(
      [
        ["m1:user\u00000", SHOT.url],
        ["m2:user\u00001", SECOND.url],
        ["row-x\u00000", FIRST.url],
      ].sort(),
    );
  });

  it(`F-557: at most ${MAX_SENT_SOURCES} references are kept for a task, the newest`, () => {
    const rows = Array.from({ length: MAX_SENT_SOURCES + 5 }, (_, i) =>
      sentRow(`m${i}`, `p${i}`, [SHOT], i + 1),
    );
    const sources = sentSources(rows);
    expect(sources.size).toBe(MAX_SENT_SOURCES);
    expect(sources.has(`m${MAX_SENT_SOURCES + 4}:user\u00000`)).toBe(true);
    expect(sources.has("m4:user\u00000")).toBe(false);
  });
});
