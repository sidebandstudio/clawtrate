// What a restart would lose and isn't in the outbox: files added to a composer and passages from
// Ask about this live only in this window, so Restart asks first while any wait.
import { describe, expect, it } from "vitest";
import { quoteOf } from "@clawtrate/core";
import { addQuote, heldQuoteCount, quotesAt, removeQuote } from "../src/quotes.ts";
import { followUnsent, holdFiles, holdRecording, holdWords } from "../src/unsent-here.ts";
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

describe("#4317: unsent work in the window", () => {
  it("#4317: tells main once when a composer starts and stops holding words or files", () => {
    const told: boolean[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    holdWords("a", true);
    holdWords("a", true);
    holdFiles("b", 2);
    holdWords("a", false);
    holdFiles("b", 0);
    stop();
    holdWords("a", true);
    holdWords("a", false);
    expect(told).toEqual([false, true, false]);
  });

  it("#4658: a recording that waits holds an update back, and Restart asks nothing about it", () => {
    const told: boolean[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    holdRecording(true);
    holdWords("a", true);
    holdWords("a", false);
    holdRecording(false);
    stop();
    expect(told).toEqual([false, true, false]);
    expect(restartWaitingMessages(none, { files: 0, passages: 0 })).toBe("");
  });
});
