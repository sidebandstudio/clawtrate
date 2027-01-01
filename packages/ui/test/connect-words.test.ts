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
  connectedLine,
  emptyLine,
  goesTo,
  goesWithout,
  groupLine,
  groupToAdd,
  heldGroups,
  leftOut,
  nextStep,
  offeredLine,
  removalEnded,
  removalQuestion,
  shownGroups,
  signInEnded,
  throughServer,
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

  it("#4249: where sending can be on Ask, Gmail's line says an email goes only once it is approved", () => {
    expect(groupLine("mail", true)).toBe(
      "Read mail and save drafts. Send an email only after you approve it.",
    );
  });

  it("#4249: where sending isn't offered, Gmail's line says no bot can send", () => {
    expect(groupLine("mail", false)).toBe(
      "Read mail and save drafts. Google will mention sending; no bot can send.",
    );
    expect(groupLine("calendar", true)).toBe(groupLine("calendar", false));
  });

  it("#5314: the card says where what a bot uses goes, by what this build connects", () => {
    expect(goesTo(["mail", "calendar"])).toBe(
      "What a bot uses from your mail or calendar goes to its AI provider, such as Anthropic or OpenAI. No Clawtrate server gets your Google sign-in.",
    );
    expect(goesTo(["calendar"])).toContain("What a bot uses from your calendar goes to");
    expect(goesTo(["mail"])).toContain("What a bot uses from your mail goes to");
  });

  it("#5314: the card names Clawtrate's server only for a service this build offers", () => {
    expect(throughServer([])).toBeNull();
    expect(throughServer(["slack", "discord"])).toBe(
      "If you ask in Slack or Discord, the bot's answer passes through Clawtrate's server. It isn't kept there.",
    );
    expect(throughServer(["slack"])).toMatch(/^If you ask in Slack, the bot's answer/);
  });

  it("#9282: with no connection yet, Slack and Discord are named only where this build can link them", () => {
    expect(emptyLine([])).toBe("Connect an account to choose what bots can do.");
    expect(emptyLine(["slack", "discord"])).toBe(
      "Connect an account to choose what bots can do. Add Slack or Discord to write to them there.",
    );
    expect(emptyLine(["slack"])).toMatch(/ do\. Add Slack to write to them there\.$/);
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
      "account-mismatch",
    ]);
    // Google can be the one that said no.
    expect(signInEnded("cancelled", ask).text).not.toMatch(/you/i);
    expect(
      signInEnded("unknown", { kind: "add", connectionId: "desk", group: "mail" }).text,
    ).toContain("this account");
  });

  it("#8061: an address collision leaves the new account unconnected and a wrong reconnect can be retried", () => {
    const ask: GoogleSignInAsk = { kind: "connect", groups: ["mail"] };
    const elsewhere = signInEnded("account-mismatch", ask);
    expect(elsewhere).toEqual({
      text: "This address is already in your list. The new account wasn't connected.",
      again: false,
      listed: true,
    });
    expect(
      signInEnded("account-mismatch", {
        kind: "reconnect",
        connectionId: "desk",
        groups: ["mail"],
      }),
    ).toEqual({ text: "That isn't the account you chose. Try again.", again: true });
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

  it("#4249: signing in again starts from what the account had, and says what goes without a part of it", () => {
    const away: GoogleAccount = {
      ...desk,
      state: "needs-reconnect",
      offered: [],
      held: ["read", "calendar-read"],
    };
    expect(heldGroups(away)).toEqual(["mail", "calendar"]);
    expect(leftOut(away, { ...BOTH, groups: ["mail"] })).toContain("can't connect Calendar");
    expect(goesWithout(away, BOTH, ["mail", "calendar"])).toBeNull();
    expect(goesWithout(away, BOTH, ["mail"])).toBe(
      "Signing in again without Calendar takes it off this account.",
    );
    // Nothing chosen can't be signed in to, and a group that isn't offered is said elsewhere.
    expect(goesWithout(away, BOTH, [])).toBeNull();
    expect(goesWithout(away, { ...BOTH, groups: ["mail"] }, ["mail"])).toBeNull();
    // On a connected account bots still use it: their access goes too.
    const used = (entry: Partial<GoogleAccount["bots"][number]>): GoogleAccount => ({
      ...desk,
      bots: [{ botId: "pip", allowed: [], renew: [], stored: true, ...entry }],
    });
    const both = "Signing in again without Gmail takes it off this account.";
    expect(goesWithout(used({ allowed: ["read"] }), BOTH, ["calendar"])).toBe(
      `${both} Bots lose their access to it.`,
    );
    expect(goesWithout(used({ send: "ask" }), BOTH, ["calendar"])).toBe(
      `${both} Bots lose their access to it.`,
    );
    expect(goesWithout(used({ allowed: ["calendar-read"] }), BOTH, ["calendar"])).toBe(both);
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

  it("#5701: an account's page has rows for what this build offers and what the account holds, and its Disconnect speaks of Gmail only with Gmail", () => {
    const calendar: GoogleAccount = { ...desk, offered: ["calendar-read"] };
    const alone: GoogleOffer = { ...BOTH, groups: ["calendar"] };
    expect(shownGroups(calendar, alone)).toEqual(["calendar"]);
    expect(shownGroups(calendar, BOTH)).toEqual(["mail", "calendar"]);
    // Held already.
    expect(shownGroups(desk, alone)).toEqual(["mail", "calendar"]);
    expect(shownGroups({ ...calendar, offered: [], held: ["read"] }, alone)).toEqual([
      "mail",
      "calendar",
    ]);
    // Nothing is offered, as on another device: what is held still shows.
    expect(shownGroups(calendar, undefined)).toEqual(["calendar"]);
    expect(shownGroups(desk, undefined)).toEqual(["mail", "calendar"]);
    expect(removalQuestion(calendar).text).toBe(
      "All bots will lose access to this account, on any other computer where it's connected too.",
    );
    expect(removalQuestion(desk).text).toContain("drafts in Gmail stay there");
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
