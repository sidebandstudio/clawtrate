// Settings › Connections by bot: the line that says what a bot can use across the Google accounts.
import type { GoogleAccount } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botLine, botsToldApart, heldAccounts } from "../src/connections/bot-words.ts";
import { isPaused } from "../src/connections/words.ts";

const account = (id: string, more: Partial<GoogleAccount> = {}): GoogleAccount => ({
  id,
  address: `${id}@example.com`,
  state: "connected",
  confirmed: true,
  offered: ["read", "draft", "calendar-read"],
  grantsKnown: true,
  bots: [],
  ...more,
});
const holding = (...allowed: GoogleAccount["bots"][number]["allowed"]) => ({
  bots: [{ botId: "pip", allowed, renew: [], stored: true }],
});
const none = { text: "No access", google: false, amber: false };
const turnedOff = { text: "Turned off when its setup changed", google: false, amber: true };
const line = (...accounts: GoogleAccount[]) => botLine(accounts, "pip");

const named = (id: string, name: string, theme: string | null) => ({
  id,
  name,
  theme,
  emoji: null,
  avatarUrl: null,
  model: null,
  isDefault: false,
});

describe("Connections: bots that share a name", () => {
  const invoices = named("north", "Reed", "Invoices");
  const travel = named("south", "Reed", "Travel");
  const kite = named("notes", "Kite", "Letters");
  const shown = (...bots: Parameters<typeof botsToldApart>[0]) =>
    botsToldApart(bots).map(({ id, name }) => [id, name]);

  it("#6647: bots that share a name have their label after it, and no other bot does", () => {
    expect(shown(invoices, kite, travel)).toEqual([
      ["north", "Reed · Invoices"],
      ["notes", "Kite"],
      ["south", "Reed · Travel"],
    ]);
    // Written another way, it is still the same name to a person.
    expect(shown(invoices, named("south", " reed", "Travel"))[0]).toEqual([
      "north",
      "Reed · Invoices",
    ]);
    expect(shown(invoices, named("south", "Reed", null))).toEqual([
      ["north", "Reed · Invoices"],
      ["south", "Reed"],
    ]);
    // The bots themselves keep their names, and a list with nothing to tell apart is the same list.
    expect([invoices.name, travel.name]).toEqual(["Reed", "Reed"]);
    const apart = [invoices, kite];
    expect(botsToldApart(apart)).toBe(apart);
  });

  it("#6647: bots that share a name and a label are counted in the order of the list", () => {
    for (const label of [null, "Travel"]) {
      const name = label ? "Reed · Travel" : "Reed";
      expect(shown(named("west", "Reed", label), invoices, named("south", "Reed", label))).toEqual([
        ["west", `1 of 2 · ${name}`],
        ["north", "Reed · Invoices"],
        ["south", `2 of 2 · ${name}`],
      ]);
    }
    // A name that reads as another's with its label is counted with it.
    expect(shown(invoices, travel, named("east", "Reed · Travel", null))).toEqual([
      ["north", "Reed · Invoices"],
      ["south", "1 of 2 · Reed · Travel"],
      ["east", "2 of 2 · Reed · Travel"],
    ]);
  });

  it("#6647: a bot named like a counted one is counted with them, so no two names read the same", () => {
    const [north, south] = [named("north", "Reed", null), named("south", "Reed", null)];
    expect(shown(north, south, named("east", "1 of 2 · Reed", null))).toEqual([
      ["north", "1 of 3 · Reed"],
      ["south", "2 of 3 · Reed"],
      ["east", "3 of 3 · 1 of 2 · Reed"],
    ]);
    // Written another way, or like the count that follows from counting it.
    const others = ["１ OF 2 ·  reed", "3 of 3 · Reed", "2 of 4 · Reed", "1 of 2 · Reed · Travel"];
    const travel = [named("a", "Reed", "Travel"), named("b", "Reed", "Travel")];
    const all = [north, south, ...travel, ...others.map((name, at) => named(`o${at}`, name, null))];
    // In any order: the bots a list has are the owner's, and so are their names.
    for (let from = 0; from < all.length; from++) {
      const list = [...all.slice(from), ...all.slice(0, from)];
      const names = botsToldApart(list).map(({ name }) =>
        name.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase(),
      );
      expect(new Set(names).size).toBe(all.length);
      expect(botsToldApart(list).map(({ id }) => id)).toEqual(list.map(({ id }) => id));
    }
  });
});

describe("Connections by bot", () => {
  it("#4249: names each app a bot can use once, across the accounts", () => {
    expect(line(account("desk", holding("read", "draft")))?.text).toBe("Gmail");
    expect(line(account("desk", holding("calendar-read")))?.text).toBe("Calendar");
    expect(
      line(account("desk", holding("calendar-read")), account("club", holding("draft"))),
    ).toEqual({ text: "Gmail and Calendar", google: true, amber: false });
  });

  it("#7379: By bot lists only the Google services offered here, keeping saved access removable", () => {
    const calendar = { groups: ["calendar" as const], disconnect: true };
    const mail = { groups: ["mail" as const], disconnect: true };
    const both = account("desk", holding("read", "calendar-read"));
    expect(botLine([both], "pip", calendar)?.text).toBe("Calendar");
    expect(botLine([both], "pip", mail)?.text).toBe("Gmail");
    const desk = account("desk", {
      bots: [{ botId: "pip", allowed: ["read"], renew: [], send: "ask", stored: true }],
    });
    expect(botLine([desk], "pip", calendar)?.text).toBe("Gmail is unavailable here.");
    expect(botLine([desk], "pip", calendar, ["slack"])?.text).toBe("Slack");
    expect(heldAccounts([desk], "pip")).toEqual([desk]);
    expect(botLine([desk], "pip", mail)?.text).toBe("Gmail");
    // Paused is said of what it can use here.
    const paused = account("desk", {
      bots: [{ botId: "pip", allowed: ["read"], renew: [], stored: true, paused: true }],
    });
    expect(botLine([paused], "pip", calendar)?.text).toBe("Gmail is unavailable here.");
    expect(botLine([paused], "pip", mail)?.text).toBe("Access paused");
  });

  it("#4249: an Ask to send is access to Gmail, and one from before the bot changed is not", () => {
    const asking = (send: "ask" | "stale") =>
      account("desk", { bots: [{ botId: "pip", allowed: [], renew: [], send, stored: true }] });
    expect(line(asking("ask"))).toEqual({ text: "Gmail", google: true, amber: false });
    expect(line(asking("stale"))).toEqual(turnedOff);
  });

  it("#4249: a bot with nothing in effect has no access, whatever the engine still keeps for it", () => {
    expect(line(account("desk"))).toEqual(none);
    expect(line(account("desk", holding()))).toEqual(none);
    expect(botLine([account("desk", holding("read"))], "otto")).toEqual(none);
    expect(botLine([], "pip")).toEqual(none);
    // Where the engine offers nothing of Google, what the bot holds there can't be used.
    const off = { groups: [], disconnect: true };
    expect(botLine([account("desk", holding("read"))], "pip", off)).toEqual({
      text: "Google is off in this version",
      google: true,
      amber: false,
    });
    expect(botLine([account("desk", holding("read"))], "otto", off)).toEqual(none);
  });

  it("#4249: access turned off as the bot's setup changed is said, never as access", () => {
    const stale = account("desk", {
      bots: [{ botId: "pip", allowed: [], renew: ["read"], stored: true }],
    });
    expect(line(stale)).toEqual(turnedOff);
    // What is in effect elsewhere is what the bot can use.
    expect(line(stale, account("club", holding("calendar-read")))?.text).toBe("Calendar");
  });

  it("#8823: a bot whose settings file can't be opened has its access paused, only where it has some", () => {
    const paused = (id: string, more: Partial<GoogleAccount["bots"][number]> = {}) =>
      account(id, {
        bots: [
          { botId: "pip", allowed: ["read"], renew: [], stored: true, paused: true, ...more },
          { botId: "otto", allowed: ["read"], renew: [], stored: true },
        ],
      });
    const said = { text: "Access paused", google: true, amber: true };
    expect(line(paused("desk"))).toEqual(said);
    expect(line(paused("desk", { allowed: [], send: "ask" }))).toEqual(said);
    expect(botLine([paused("desk")], "pip", undefined, ["slack"])).toEqual(said);
    expect(botLine([paused("desk")], "otto")?.text).toBe("Gmail");
    // Nothing it has works anyway: that is what is said.
    expect(line(paused("desk", { allowed: [] }))).toEqual(none);
    expect(line(paused("desk", { allowed: [], renew: ["read"] }))).toEqual(turnedOff);
    const off = { groups: [], disconnect: true };
    expect(botLine([paused("desk")], "pip", off)?.text).toBe("Google is off in this version");
    expect(botLine([paused("desk")], "pip", off, ["slack"])?.text).toBe("Slack");
    expect(["pip", "otto"].map((id) => isPaused(paused("desk"), id))).toEqual([true, false]);
    expect(isPaused(paused("desk", { allowed: [] }), "pip")).toBe(false);
  });

  it("#4249: an account that needs to sign in again gives no access, and another still does", () => {
    const away = account("desk", { state: "needs-reconnect", offered: [] });
    expect(line(away)).toEqual(none);
    expect(line(away, account("club", holding("calendar-read")))?.text).toBe("Calendar");
  });

  it("#4249: an account that is disconnected or not confirmed gives no access", () => {
    expect(line(account("desk", { state: "disconnected", ...holding("read") }))).toEqual(none);
    expect(line(account("desk", { confirmed: false, ...holding("read") }))).toEqual(none);
  });

  it("#4249: nothing is said before an engine has, or by one that can't say which grants work", () => {
    expect(botLine(undefined, "pip")).toBeNull();
    expect(line(account("desk", { grantsKnown: false, ...holding("read") }))).toBeNull();
  });

  it("#4187: names the services a bot answers in after what it can use on the accounts", () => {
    const both = account("desk", holding("read", "calendar-read"));
    const answers = (of: GoogleAccount[], ...services: ("slack" | "discord")[]) =>
      botLine(of, "pip", undefined, services);
    expect(answers([both], "slack")).toEqual({
      text: "Gmail, Calendar and Slack",
      google: true,
      amber: false,
    });
    const alone = { text: "Slack", google: false, amber: false };
    expect(answers([account("desk")], "slack")).toEqual(alone);
    expect(answers([], "slack", "discord")?.text).toBe("Slack and Discord");
    // What can't be used of Google is never named with it.
    expect(botLine([both], "pip", { groups: [], disconnect: true }, ["slack"])).toEqual(alone);
  });

  it("#6358: where the engine shows no accounts, a bot's line has the services it answers in alone", () => {
    expect(botLine(undefined, "pip", undefined, ["slack"])).toEqual({
      text: "Slack",
      google: false,
      amber: false,
    });
  });

  it("#4249: removing all of a bot's access takes each account it holds something on", () => {
    const accounts = [
      account("desk", holding()),
      account("club"),
      account("shop", { grantsKnown: false, ...holding("read") }),
    ];
    expect(heldAccounts(accounts, "pip").map((each) => each.id)).toEqual(["desk"]);
    expect(heldAccounts(accounts, "otto")).toEqual([]);
  });
});
