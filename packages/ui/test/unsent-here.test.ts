// What a restart would lose and isn't in the outbox: files added to a composer and passages from
// Ask about this live only in this window, so Restart asks first while any wait.
import { describe, expect, it } from "vitest";
import { quoteOf } from "@clawtrate/core";
import { addQuote, heldQuoteCount, quotesAt, removeQuote } from "../src/quotes.ts";
import { restartWaitingMessages } from "../src/update-restart.ts";

const none = { transcripts: {}, tasksByBot: {}, bots: [] };

describe("F-231: what a restart would discard", () => {
  it("names files and passages that live only in this window", () => {
    expect(restartWaitingMessages(none)).toBe("");
    expect(restartWaitingMessages(none, { files: 1, passages: 0 })).toBe(
      "1 file added to a message hasn't been sent yet. Restarting discards it.",
    );
    expect(restartWaitingMessages(none, { files: 3, passages: 2 })).toBe(
      "3 files added to messages haven't been sent yet. Restarting discards them. 2 passages chosen with Ask about this haven't been sent yet. Restarting discards them.",
    );
  });

  it("counts every passage held in the window", () => {
    const place = { gatewayId: "gateway-unsent", taskKey: "agent:otto:disk" };
    const before = heldQuoteCount();
    expect(addQuote(place, quoteOf("Photos: 212 GB", "disk-report.md", "line 3")!)).toBe("added");
    expect(heldQuoteCount()).toBe(before + 1);
    removeQuote(place, quotesAt(place)[0]!.id);
    expect(heldQuoteCount()).toBe(before);
  });
});
