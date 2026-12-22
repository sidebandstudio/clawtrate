// Settings › App access's words: an account's state, a bot's line, the three asks naming who loses
// access, an attempt's outcome, and which attempts are today's.
import { HostReplyLost, type GoogleAccount, type GoogleActivity } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  ACCESS_WORDS,
  accountLine,
  allowedFor,
  botLine,
  changeFailed,
  outcomeWord,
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
  grantsKnown: true,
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
    // A bot that holds only an Ask has nothing allowed.
    expect(botLine(desk, "wren")).toBe("All access off");
    expect(botLine({ ...desk, confirmed: false }, "pip")).toBe("No access until confirmed");
    expect(botLine({ ...desk, state: "disconnected" }, "pip")).toBe("Account disconnected");
  });

  it("names who loses access in each ask", () => {
    expect(turnOffWords("Pip", "calendar-read", "desk@example.com")).toEqual({
      title: "Turn off Read calendar for Pip?",
      body: "Pip loses access to reading the calendar on desk@example.com. Other bots keep theirs.",
    });
    expect(ACCESS_WORDS.chooseNeedsUpdate).toBe(
      "Update the engine to choose which bots can use this account.",
    );
  });

  it("#3950: says a change with no answer may not have gone through, and a refusal in its own words", () => {
    const line =
      "No answer came, so this may not have gone through. Check the access shown here before trying again.";
    const lost = Object.assign(new Error("Lost."), { name: "OutcomeUnknownError" });
    expect(changeFailed(lost)).toBe(line);
    // The browser's host passes only the words, and the desktop app puts Electron's before them.
    for (const before of ["", "Error invoking remote method 'x': OutcomeUnknownError: "])
      expect(changeFailed(new Error(`${before}The engine didn't confirm it.`))).toBe(line);
    // The browser lost its own host first: the change may still have gone.
    expect(changeFailed(new HostReplyLost())).toBe(line);
    const refused = "The bot or account has changed.";
    expect(changeFailed(new Error(refused))).toBe(refused);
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
