// The words of connecting a Google account and taking it away: what each sign-in and each removal
// came to, when a permission can be added, and the emails that wait before Disconnect.
import type { GoogleAccount, GoogleOffer, GoogleSignInAsk } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  accessAfter,
  addingName,
  againLine,
  canDisconnect,
  canSignIn,
  CONNECT_WORDS,
  connectedLine,
  groupLine,
  groupToAdd,
  heldGroups,
  leftOut,
  nextStep,
  offeredLine,
  removalEnded,
  removalQuestion,
  signInEnded,
  waitingLine,
} from "../src/connections/connect-words.ts";

const desk: GoogleAccount = {
  id: "desk",
  address: "desk@example.com",
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  grantsKnown: true,
  bots: [],
};
const BOTH: GoogleOffer = { groups: ["mail", "calendar"], disconnect: true };

describe("connecting a Google account", () => {
  it("#4249: says what this build can connect, and nothing it can't", () => {
    expect(offeredLine(["mail", "calendar"])).toBe("Gmail and Google Calendar");
    expect(offeredLine(["mail"])).toBe("Gmail");
    expect(offeredLine(["calendar"])).toBe("Google Calendar");
  });

  it("#4249: what Google is asked for says who presses Send only where sending can be on Ask", () => {
    expect(groupLine("mail", true)).toMatch(/each email still waits for you to press Send\.$/);
    expect(groupLine("mail", false)).toMatch(/no bot can send\.$/);
    expect(groupLine("calendar", true)).toBe(groupLine("calendar", false));
  });

  it("#4249: the card says who can't read Google data, in the exact words", () => {
    expect(CONNECT_WORDS.privacy).toContain(
      "No Clawtrate server can read your Google data or gets your Google sign-in.",
    );
  });

  it("#4249: each way a sign-in ends without an account has its own sentence, and one never known is not tried again", () => {
    const kinds = [
      "cancelled",
      "timed-out",
      "browser-unavailable",
      "unknown",
      "failed",
      "group-unavailable",
      "account-mismatch",
      "identity-unavailable",
      "nothing-granted",
    ] as const;
    const ask: GoogleSignInAsk = { kind: "connect", groups: ["mail"] };
    const said = kinds.map((kind) => signInEnded(kind, ask));
    expect(new Set(said.map(({ text }) => text)).size).toBe(kinds.length);
    expect(kinds.filter((kind) => !signInEnded(kind, ask).again)).toEqual([
      "unknown",
      "group-unavailable",
    ]);
    // Google can be the one that said no.
    expect(signInEnded("cancelled", ask).text).not.toMatch(/you/i);
    expect(
      signInEnded("unknown", { kind: "add", connectionId: "desk", group: "mail" }).text,
    ).toContain("this account");
  });

  it("#4249: a new account says what it was connected without, and that bots have no access", () => {
    expect(connectedLine(desk, ["mail", "calendar"])).toBe("Connected. All bot access is off.");
    expect(connectedLine({ ...desk, offered: ["read"] }, ["mail", "calendar"])).toBe(
      "Connected without Save drafts and Read calendar. All bot access is off.",
    );
    // What wasn't asked for isn't missing.
    expect(connectedLine({ ...desk, offered: ["read", "draft"] }, ["mail"])).toBe(
      "Connected. All bot access is off.",
    );
    // Signed in again with access kept: it doesn't say it is off.
    const kept = [{ botId: "pip", allowed: ["read" as const], renew: [], stored: true }];
    expect(connectedLine({ ...desk, bots: kept }, ["mail"])).not.toContain("off");
  });

  it("#4249: Add permission shows only where the engine would take it", () => {
    const mail: GoogleAccount = { ...desk, offered: ["read", "draft"] };
    expect(groupToAdd(mail, "calendar-read", BOTH)).toBe("calendar");
    expect(groupToAdd(mail, "read", BOTH)).toBeNull();
    // The group itself, or one the account holds, isn't offered here.
    expect(groupToAdd(mail, "calendar-read", { ...BOTH, groups: ["mail"] })).toBeNull();
    expect(groupToAdd(mail, "calendar-read", { ...BOTH, groups: ["calendar"] })).toBeNull();
    expect(groupToAdd(mail, "calendar-read", undefined)).toBeNull();
    for (const not of [
      { state: "needs-reconnect" as const },
      { state: "disconnected" as const },
      { confirmed: false },
      { grantsKnown: false },
      { revokePending: true as const },
    ])
      expect(groupToAdd({ ...mail, ...not }, "calendar-read", BOTH)).toBeNull();
  });

  it("#4249: adding names the whole group, or the one permission missing of it", () => {
    const calendar: GoogleAccount = { ...desk, offered: ["calendar-read"] };
    expect(heldGroups(calendar)).toEqual(["calendar"]);
    expect(addingName(calendar, "mail")).toBe("Gmail");
    expect(againLine(calendar)).toBe(
      "Google may ask about Calendar again. What's connected stays as it is.",
    );
    expect(addingName({ ...desk, offered: ["read", "calendar-read"] }, "mail")).toBe("Save drafts");
  });

  it("#4249: signing in again is offered to a confirmed account, and says what this version leaves out", () => {
    expect(canSignIn({ ...desk, state: "disconnected" }, BOTH)).toBe(true);
    expect(canSignIn({ ...desk, confirmed: false }, BOTH)).toBe(false);
    expect(canSignIn(desk, { groups: [], disconnect: true })).toBe(false);
    const kept = { botId: "pip", allowed: ["read" as const], renew: [], stored: true };
    expect(accessAfter({ ...desk, bots: [kept] })).toBe(
      "Bots keep the access they have, where Google still gives it.",
    );
    expect(accessAfter(desk)).toBe("No bot can use it until you turn its access on.");
    expect(leftOut(desk, BOTH)).toBeNull();
    expect(leftOut(desk, { ...BOTH, groups: ["calendar"] })).toContain("can't connect Gmail");
  });
});

describe("taking a Google account away", () => {
  it("#4249: an account no bot can use has one next step, only where the engine offers it", () => {
    const again = { word: "Sign in again", does: "sign-in" };
    expect(nextStep({ ...desk, state: "needs-reconnect" }, BOTH)).toEqual(again);
    expect(nextStep({ ...desk, state: "disconnected" }, BOTH)).toEqual(again);
    expect(nextStep({ ...desk, state: "disconnected", confirmed: false }, BOTH)).toBeNull();
    expect(nextStep({ ...desk, confirmed: false }, BOTH)).toEqual({
      word: "Disconnect",
      does: "disconnect",
    });
    // What is left of the sign-in serves only its removal: signing in again isn't the step.
    const left: GoogleAccount = { ...desk, state: "needs-reconnect", revokePending: true };
    expect(nextStep(left, BOTH)).toEqual({ word: "Remove", does: "disconnect" });
    expect(nextStep(left, { ...BOTH, disconnect: false })).toBeNull();
    expect(nextStep({ ...desk, state: "needs-reconnect" }, undefined)).toBeNull();
  });

  it("#4018: Disconnect is offered where the engine can, also with sign-in off or an unconfirmed account", () => {
    expect(canDisconnect(desk, { groups: [], disconnect: true })).toBe(true);
    expect(canDisconnect({ ...desk, confirmed: false }, BOTH)).toBe(true);
    expect(canDisconnect({ ...desk, state: "disconnected" }, BOTH)).toBe(false);
    expect(canDisconnect(desk, { ...BOTH, disconnect: false })).toBe(false);
    expect(canDisconnect(desk, undefined)).toBe(false);
  });

  it("#4018: the question says what goes, and asks about Google alone once only its removal is left", () => {
    expect(removalQuestion(desk)).toMatchObject({
      title: "Disconnect desk@example.com?",
      action: "Disconnect",
    });
    expect(removalQuestion({ ...desk, revokePending: true })).toMatchObject({
      title: "Remove Clawtrate from desk@example.com at Google?",
      action: "Remove",
    });
  });

  it("#4018: the question says which email waits, or how many", () => {
    const ask = { kind: "ask", id: "q" } as const;
    expect(waitingLine({ ...ask, waiting: 0 })).toBeNull();
    expect(
      waitingLine({ ...ask, waiting: 1, email: { bot: "Wren", subject: "Order for Friday" } }),
    ).toMatch(/^Wren's email “Order for Friday” is waiting for you\. /);
    expect(waitingLine({ ...ask, waiting: 1 })).toMatch(/^1 email is /);
    expect(waitingLine({ ...ask, waiting: 3 })).toMatch(/^3 emails are /);
  });

  it("#4018: only Google's own confirmation reads as disconnected, and only a removal here alone leads to Google's page", () => {
    const kinds = [
      "disconnected",
      "google-unconfirmed",
      "removed-here",
      "credential-kept",
      "unknown",
      "failed",
    ] as const;
    expect(removalEnded("cancelled")).toBeNull();
    expect(new Set(kinds.map((kind) => removalEnded(kind)!.text)).size).toBe(kinds.length);
    expect(kinds.filter((kind) => /^Disconnected/.test(removalEnded(kind)!.text))).toEqual([
      "disconnected",
    ]);
    expect(kinds.filter((kind) => removalEnded(kind)!.google)).toEqual(["removed-here"]);
    expect(kinds.filter((kind) => removalEnded(kind)!.tone === "ok")).toEqual([
      "disconnected",
      "removed-here",
    ]);
  });
});
