// Settings › App access's words: an account's state, a bot's line, the three asks naming who loses
// access, an attempt's outcome, and which attempts are today's.
import type { GoogleAccount, GoogleActivity } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  accountLine,
  allowedFor,
  botLine,
  holdsAny,
  disconnectWords,
  outcomeWord,
  removeWords,
  renewFor,
  startOfDay,
  todays,
  todayTab,
  turnOffWords,
} from "../src/connections/words.ts";

const desk: GoogleAccount = {
  id: "desk",
  address: "desk@example.com",
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  bots: [
    { botId: "pip", allowed: ["calendar-read", "read"], renew: [], stored: true },
    { botId: "otto", allowed: ["draft"], renew: ["read"], stored: true },
    // Only an Ask: nothing allowed, though Remove has a grant to take.
    { botId: "wren", allowed: [], renew: [], stored: true },
  ],
};
/** `desk` with Otto's entry changed. */
const otto = (change: Partial<GoogleAccount["bots"][number]>): GoogleAccount => ({
  ...desk,
  bots: desk.bots.map((each) => (each.botId === "otto" ? { ...each, ...change } : each)),
});

describe("App access words", () => {
  it("says an account's state, waiting before anything else", () => {
    expect(accountLine(desk)).toBe("Connected");
    expect(accountLine({ ...desk, confirmed: false })).toBe("Waiting to confirm");
    expect(accountLine({ ...desk, state: "needs-reconnect" })).toBe("Needs to sign in again");
    expect(accountLine({ ...desk, state: "disconnected", confirmed: false })).toBe("Disconnected");
  });

  it("lists a bot's abilities in Settings' order and counts them under its name", () => {
    expect(allowedFor(desk, "pip")).toEqual(["read", "calendar-read"]);
    expect(botLine(desk, "pip")).toBe("2 allowed · Sending off");
    expect(botLine(desk, "june")).toBe("All access off");
    // A stale grant is never counted as working, and its line shows alone.
    expect(renewFor(desk, "otto")).toEqual(["read"]);
    expect(botLine(desk, "otto")).toBe("1 to turn on again");
    expect(botLine(otto({ allowed: [] }), "otto")).toBe("1 to turn on again");
    expect(botLine(otto({ renew: ["read", "calendar-read"] }), "otto")).toBe("2 to turn on again");
    expect(botLine(otto({ renew: [] }), "otto")).toBe("1 allowed · Sending off");
    // A bot that holds only an Ask has nothing allowed, and Remove still has a grant to take.
    expect(botLine(desk, "wren")).toBe("All access off");
    expect(holdsAny(desk, "wren")).toBe(true);
    expect(holdsAny(desk, "june")).toBe(false);
    expect(botLine({ ...desk, confirmed: false }, "pip")).toBe("No access until confirmed");
    expect(botLine({ ...desk, state: "disconnected" }, "pip")).toBe("Account disconnected");
  });

  it("names who loses access in each ask", () => {
    expect(turnOffWords("Pip", "calendar-read", "desk@example.com")).toEqual({
      title: "Turn off Read calendar for Pip?",
      body: "Pip loses access to reading the calendar on desk@example.com. Other bots keep theirs.",
    });
    expect(removeWords("Pip", ["read", "calendar-read"], "desk@example.com")).toEqual({
      title: "Remove Pip's access to desk@example.com?",
      body: "Pip loses Read Gmail and Read calendar. Other bots keep theirs.",
    });
    expect(disconnectWords("desk@example.com", ["Pip"]).body).toBe(
      "Pip loses access. If it's connected again, every bot starts with access off.",
    );
    expect(disconnectWords("desk@example.com", ["Pip", "Otto", "June"]).body).toBe(
      "Pip, Otto and June lose access. If it's connected again, every bot starts with access off.",
    );
    expect(disconnectWords("desk@example.com", [])).toEqual({
      title: "Disconnect desk@example.com?",
      body: "No bot has access to it now. If it's connected again, every bot starts with access off.",
    });
  });

  it("says an attempt was allowed or refused, Ask among the refused", () => {
    expect(outcomeWord("ok")).toEqual({ word: "Allowed", tone: "ok" });
    for (const outcome of ["blocked", "denied", "asked"] as const)
      expect(outcomeWord(outcome)).toEqual({ word: "Refused", tone: "refused" });
    expect(outcomeWord("failed").word).toBe("Failed");
    expect(outcomeWord("pending").word).toBe("Trying");
  });

  it("keeps today's attempts, newest first, and counts them on the tab", () => {
    const now = new Date(2026, 11, 20, 9, 30).getTime();
    const at = (hours: number, id: number): GoogleActivity => ({
      id,
      at: now + hours * 3_600_000,
      botId: "pip",
      botName: "Pip",
      ability: "read",
      outcome: "ok",
    });
    expect(startOfDay(now)).toBe(new Date(2026, 11, 20).getTime());
    expect(todays([at(-10, 1), at(-2, 2), at(-1, 3), at(-1, 4)], now).map((row) => row.id)).toEqual(
      [4, 3, 2],
    );
    expect(todayTab(null)).toBe("Today");
    expect(todayTab(3)).toBe("Today · 3");
  });
});
