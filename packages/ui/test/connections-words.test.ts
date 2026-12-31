// Settings › Connections' words: what an account needs, who has access on it, what a bot holds,
// the question before Remove, an attempt's outcome, and which attempts are today's.
import {
  HostReplyLost,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type GoogleAccount,
  type GoogleActivity,
  type GoogleSendActivity,
} from "@clawtrate/core";
import { FAULT_UNKNOWN } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { mailWords } from "../src/cards/mail-words.ts";
import { AbilityRows } from "../src/connections/AccountPage.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { SignInDialog } from "../src/connections/ConnectGoogle.tsx";
import { ConnectionsList } from "../src/connections/ConnectionsList.tsx";
import {
  ABILITY_WORDS,
  abilityLine,
  ACCESS_WORDS,
  accountNeeds,
  accountState,
  allowedFor,
  answerLost,
  attemptName,
  attemptWords,
  changeFailed,
  googleOff,
  googleOffWords,
  hasAccess,
  haveAccess,
  holds,
  outcomeWord,
  mayAsk,
  renewFor,
  renewLine,
  SEND_ASK_OFFERED,
  sendWords,
  sendOf,
  startOfDay,
  todays,
} from "../src/connections/words.ts";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();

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

describe("Connections words", () => {
  it("#4249: Read calendar and Read Gmail say that the bot then reads without asking, also where a setup change turned them off", () => {
    expect(ABILITY_WORDS["calendar-read"].line).toBe("Reads events without asking each time.");
    expect(ABILITY_WORDS.read.line).toBe("Reads messages without asking each time.");
    expect(ABILITY_WORDS.draft.line).not.toContain("without asking");
    for (const ability of ["read", "calendar-read"] as const)
      expect(renewLine({}, { name: "Pip" }, ability)).toBe(
        "Turned off when Pip's setup changed. Once it's on, Pip reads without asking each time.",
      );
    expect(renewLine({}, { name: "Pip" }, "draft")).toBe(
      "Turned off when Pip's setup changed. Turn it on to allow it again.",
    );
  });

  it("#4249: with several people on the engine, Read calendar and Read Gmail say that they ask each time, and Save drafts says the same as before", () => {
    const asks = "Asks each time, because several people use this engine.";
    for (const ability of ["read", "calendar-read"] as const) {
      expect(abilityLine({}, ability)).toBe(ABILITY_WORDS[ability].line);
      expect(abilityLine({ readsAsk: true }, ability)).toBe(asks);
      expect(renewLine({ readsAsk: true }, { name: "Pip" }, ability)).toBe(
        "Turned off when Pip's setup changed. Once it's on, Pip asks each time, because several people use this engine.",
      );
    }
    expect(abilityLine({ readsAsk: true }, "draft")).toBe(ABILITY_WORDS.draft.line);
    expect(renewLine({ readsAsk: true }, { name: "Pip" }, "draft")).toBe(
      renewLine({}, { name: "Pip" }, "draft"),
    );
  });

  it.each([
    [undefined, "Reads events without asking each time."],
    [true as const, "Asks each time, because several people use this engine."],
  ])("#4249: a bot's switches on an account say how its reads ask (%s): %s", (readsAsk, line) => {
    const rows = renderToStaticMarkup(
      createElement(AbilityRows, {
        account: { ...desk, ...(readsAsk && { readsAsk }) },
        bot: { id: "pip", name: "Pip" } as Bot,
        busy: false,
        send: null,
        offer: { groups: ["mail", "calendar"], disconnect: true },
        onToggle: () => {},
      }),
    );
    expect(rows).toContain(line);
    expect(rows.includes("without asking each time")).toBe(!readsAsk);
  });

  it("#7379: Calendar alone counts only the bots that can use Calendar on the account", () => {
    const list = renderToStaticMarkup(
      createElement(ConnectionsList, {
        accounts: [desk],
        bots: [
          { id: "pip", name: "Pip" },
          { id: "otto", name: "Otto" },
        ] as Bot[],
        offer: { groups: ["calendar"], disconnect: true },
        onOpen: () => {},
      }),
    );
    expect(list).toContain("Pip has access");
    expect(list).not.toContain("Otto");
  });

  it("#7379: an unavailable group cannot be turned on, while its saved switches can go off", () => {
    const rows = (group: "calendar" | "mail", id: string) =>
      renderToStaticMarkup(
        createElement(AbilityRows, {
          account: desk,
          bot: { id, name: "Bot" } as Bot,
          busy: false,
          send: null,
          offer: { groups: [group], disconnect: true },
          onToggle: () => {},
        }),
      );
    const calendar = rows("calendar", "pip");
    expect(calendar).toContain("Gmail is unavailable here.");
    expect(calendar).not.toContain(ABILITY_WORDS.read.line);
    expect(calendar).toContain(ABILITY_WORDS["calendar-read"].line);
    expect(calendar).toMatch(/data-testid="access-draft"[^>]*disabled/);
    expect(calendar).not.toMatch(/data-testid="access-read"[^>]*disabled/);
    const mail = rows("mail", "otto");
    expect(mail).toContain("Calendar is unavailable here.");
    expect(mail).toMatch(/data-testid="access-calendar-read"[^>]*disabled/);
    expect(mail).not.toMatch(/data-testid="access-read"[^>]*disabled/);
  });

  it("#4249: where no Google account can be connected, the list says so of the bots' computer, and names nothing to install", () => {
    const list = (notHere?: string) =>
      renderToStaticMarkup(
        createElement(ConnectionsList, {
          accounts: [],
          bots: [],
          offer: undefined,
          onOpen: () => {},
          foot: notHere ? ACCESS_WORDS.notHereYet(notHere) : ACCESS_WORDS.listNote,
        }),
      ).replaceAll("&#x27;", "'");
    const said = "Emails and Google accounts aren't available yet for bots on Studio.";
    expect(list("Studio")).toContain(said);
    expect(list("Studio")).not.toMatch(/install|open/i);
    expect(list()).not.toContain("aren't available");
    expect(list()).toContain(ACCESS_WORDS.listNote);
  });

  it("#4249: says what an account needs after its address, in amber only when the owner has something to do", () => {
    expect(accountNeeds(desk)).toBeNull();
    expect(accountNeeds({ ...desk, confirmed: false })).toEqual({
      word: "Waiting to confirm",
      amber: true,
    });
    expect(accountNeeds({ ...desk, state: "needs-reconnect" })).toEqual({
      word: "Needs to sign in again",
      amber: true,
    });
    expect(accountNeeds({ ...desk, state: "disconnected", confirmed: false })).toEqual({
      word: "Disconnected",
      amber: false,
    });
    // Disconnected here while Google hasn't confirmed it: not a sign-in to renew.
    const left = { ...desk, state: "needs-reconnect" as const, revokePending: true as const };
    expect(accountNeeds(left)).toEqual({ word: "Removal not finished", amber: true });
    expect(accountState(left)?.title).toBe("Google may still list Clawtrate");
    // An engine from before says nothing true of the account's state.
    expect(accountNeeds({ ...desk, confirmed: false, grantsKnown: false })).toBeNull();
  });

  it("#4249: where the engine offers nothing of Google, the account says no bot can use it", () => {
    const none = { groups: [], disconnect: true };
    const said = "Google is off in this version. Bots can't use this account.";
    expect(googleOffWords).toBe(said);
    expect(accountNeeds(desk, none)).toEqual({ word: said, amber: false });
    // Its switches stay, to turn off what is allowed.
    expect(googleOff(desk, none)).toBe(true);
    expect(accountState(desk, none)).toBeNull();
    // Signing in again isn't there to do.
    const away = { ...desk, state: "needs-reconnect" as const };
    expect(accountNeeds(away, none)?.word).toBe(said);
    expect(accountState(away, none)).toEqual({
      title: "Google is off in this version",
      line: "Bots can't use this account.",
    });
    // With no word from the engine, a group offered, or no sign-in left to use, nothing is said.
    expect(googleOff(desk, undefined)).toBe(false);
    expect(googleOff(desk, { groups: ["mail"], disconnect: true })).toBe(false);
    expect(accountNeeds({ ...desk, state: "disconnected" }, none)?.word).toBe("Disconnected");
    expect(accountNeeds({ ...away, revokePending: true }, none)?.word).toBe("Removal not finished");
  });

  it("#4249: names the bots that have access, for VoiceOver", () => {
    expect(haveAccess(["Pip"])).toBe("Pip has access");
    expect(haveAccess(["Pip", "June"])).toBe("Pip and June have access");
    expect(haveAccess(["Pip", "June", "Otto"])).toBe("Pip, June and Otto have access");
  });

  it("#4249: lists a bot's abilities in Settings' order, and what Remove can take", () => {
    expect(allowedFor(desk, "pip")).toEqual(["read", "calendar-read"]);
    expect(allowedFor(desk, "june")).toEqual([]);
    // A stale grant is never counted as working.
    expect(renewFor(desk, "otto")).toEqual(["read"]);
    expect(allowedFor(desk, "otto")).toEqual(["draft"]);
    // A bot that holds only an Ask has nothing allowed, and something to remove.
    expect(allowedFor(desk, "wren")).toEqual([]);
    expect(holds(desk, "wren")).toBe(true);
    expect(holds(desk, "june")).toBe(false);
  });

  it("#4249: a bot has access only by what is in effect: something allowed, or sending on Ask", () => {
    const only = (entry: Partial<GoogleAccount["bots"][number]>) => ({
      ...desk,
      bots: [{ botId: "pip", allowed: [], renew: [], stored: true, ...entry }],
    });
    expect(hasAccess(only({ allowed: ["read"] }), "pip")).toBe(true);
    expect(hasAccess(only({ send: "ask" }), "pip")).toBe(true);
    expect(sendOf(only({ send: "ask" }), "pip")).toBe("ask");
    // Set before the bot last changed, or an old Ask on an ability: refused, though Remove takes it.
    for (const entry of [{ renew: ["read" as const] }, { send: "stale" as const }, {}]) {
      expect(hasAccess(only(entry), "pip")).toBe(false);
      expect(holds(only(entry), "pip")).toBe(true);
    }
    expect(hasAccess(desk, "june")).toBe(false);
  });

  it("#4249: names an attempt to send as Send email, and a draft as Save drafts", () => {
    expect(attemptName("send")).toBe("Send email");
    expect(attemptName("draft")).toBe("Save drafts");
  });

  it("#4249: Remove's question names the bot and the account, and that other bots keep theirs", () => {
    expect(ACCESS_WORDS.removeTitle("Pip")).toBe("Remove Pip's access?");
    expect(ACCESS_WORDS.removeBody("Pip", "desk@example.com")).toBe(
      "Pip will lose access to desk@example.com. Other bots keep their access.",
    );
    expect(ACCESS_WORDS.chooseNeedsUpdate).toBe(
      "Update the engine to choose which bots can use this account.",
    );
    expect(ACCESS_WORDS.readFailed(["club@example.com"])).toBe(
      "Today's activity on club@example.com couldn't be read.",
    );
  });

  it("#3950: says a change with no answer may not have gone through, and a refusal in its own words", () => {
    const line =
      "No answer came, so this may not have gone through. Check the access shown here before trying again.";
    const lost = Object.assign(new Error("Lost."), { name: "OutcomeUnknownError" });
    expect(changeFailed(lost)).toBe(line);
    // The browser's host passes only the words, and the desktop app puts Electron's before them.
    for (const before of ["", "Error invoking remote method 'x': OutcomeUnknownError: "])
      expect(
        changeFailed(
          new Error(
            `${before}Your bots' computer didn't confirm this. Check whether it changed before you try again.`,
          ),
        ),
      ).toBe(line);
    // The browser lost its own host first: the change may still have gone.
    expect(changeFailed(new HostReplyLost())).toBe(line);
    const refused = "The bot or account has changed.";
    expect(changeFailed(new Error(refused))).toBe(refused);
  });

  it("#5428: what the desktop app puts before a refusal is never shown, nor a fault of the program's own", () => {
    const over = (name: string, words: string) =>
      changeFailed(
        new Error(`Error invoking remote method 'clawtrate:command': ${name}: ${words}`),
      );
    expect(over("EngineRefusal", "Nothing was linked.")).toBe("Nothing was linked.");
    expect(over("Error", "Note: it is off.")).toBe("Note: it is off.");
    expect(changeFailed(new Error("Note: it is off."))).toBe("Note: it is off.");
    const fault = "Cannot read properties of undefined (reading 'id')";
    expect(over("TypeError", fault)).toBe(ACCESS_WORDS.unknown);
    expect(over("TypeError [ERR_INVALID_ARG_TYPE]", fault)).toBe(ACCESS_WORDS.unknown);
    expect(changeFailed(new TypeError(fault))).toBe(ACCESS_WORDS.unknown);
    // What the engine says of a fault of its own, where it can't tell whether the change was made.
    expect(over("EngineRefusal", FAULT_UNKNOWN)).toBe(ACCESS_WORDS.unknown);
    expect(changeFailed(new Error(FAULT_UNKNOWN))).toBe(ACCESS_WORDS.unknown);
    // The same from an engine before it had words for that.
    expect(over("EngineRefusal", "failed")).toBe(ACCESS_WORDS.unknown);
    expect(changeFailed(new Error("failed"))).toBe(ACCESS_WORDS.unknown);
  });

  it("#7303: a change the engine can't tell the outcome of counts as one with no answer, a refusal doesn't", () => {
    for (const before of ["", "Error invoking remote method 'x': EngineRefusal: "]) {
      expect(answerLost(new Error(before + FAULT_UNKNOWN))).toBe(true);
      expect(answerLost(new Error(`${before}Nothing was changed.`))).toBe(false);
    }
  });

  it("says an attempt was allowed or refused, Ask among the refused", () => {
    expect(outcomeWord("ok")).toEqual({ word: "Allowed", tone: "ok" });
    for (const outcome of ["blocked", "denied", "asked"] as const)
      expect(outcomeWord(outcome)).toEqual({ word: "Refused", tone: "off" });
    expect(outcomeWord("failed").word).toBe("Failed");
    expect(outcomeWord("pending").word).toBe("Trying");
  });

  it("#4177: an email Gmail never confirmed reads as its card, and one that failed as failed", () => {
    const email = { id: 1, at: 1, botId: "pip", botName: "Pip", ability: "send" as const };
    const lost = attemptWords({ ...email, outcome: "failed", unconfirmed: true });
    expect(lost).toEqual({
      title: "Pip · Send email",
      outcome: { word: "Not confirmed", tone: "warn" },
      advice: "Gmail didn't say whether it went, so check Sent in Gmail before sending it again.",
    });
    const card = mailWords("unconfirmed", { from: "desk@example.com" }, "Pip", true);
    expect([lost.outcome.word, lost.advice]).toEqual([card.title, card.line]);
    expect(attemptWords({ ...email, outcome: "failed" })).toEqual({
      title: "Pip · Send email",
      outcome: { word: "Failed", tone: "danger" },
    });
  });

  it("#4177: a refused press on Send is its device's or yours, never the bot's try", () => {
    const press = (more: Pick<GoogleSendActivity, "botName" | "pressedBy">) =>
      attemptWords({ id: 1, at: 1, botId: "pip", ability: "send", outcome: "blocked", ...more });
    const refused = { word: "Refused", tone: "off" };
    expect(press({ botName: "Pip", pressedBy: { device: "Kitchen iPad" } })).toEqual({
      title: "Kitchen iPad · Send Pip's email",
      outcome: refused,
    });
    expect(press({ botName: "Pip", pressedBy: { device: null } }).title).toBe(
      "A removed device · Send Pip's email",
    );
    expect(press({ botName: null, pressedBy: "owner" }).title).toBe(
      "You · Send a removed bot's email",
    );
    expect(press({ botName: "Pip" })).toEqual({ title: "Pip · Send email", outcome: refused });
  });

  it("keeps today's attempts, newest first", () => {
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
  });
});

describe("Send email's words", () => {
  const pip = { id: "pip", name: "Pip" };
  const holding = (send?: "ask" | "stale"): GoogleAccount => ({
    ...desk,
    bots: [{ botId: "pip", allowed: [], renew: [], ...(send && { send }), stored: true }],
  });

  it("#4244: the choice is out of the app until its constant is turned on", () => {
    expect(SEND_ASK_OFFERED).toBe(false);
  });

  it("#4244: says what is recorded, and where Ask can't be set, why", () => {
    const line = (account: GoogleAccount, canAsk = true) => sendWords(account, pip, canAsk);
    expect(line(holding())).toEqual({ text: "Requires your approval every time.", renew: false });
    expect(line({ ...desk, bots: [] })).toEqual({
      text: "Requires your approval every time.",
      renew: false,
    });
    expect(line(holding("ask"))).toEqual({
      text: "Requires your approval every time.",
      renew: false,
    });
    expect(line(holding("stale"))).toEqual({
      text: "Turned off when Pip's setup changed. Choose Ask to turn it on again.",
      renew: true,
    });
    // The sign-in holds no permission to send, whoever asks.
    const calendar: GoogleAccount = { ...holding(), offered: ["calendar-read"] };
    expect(line(calendar)).toEqual({
      text: "This account doesn't give this permission.",
      renew: false,
    });
    expect(mayAsk(calendar, true)).toBe(false);
    // The engine takes no Ask from this app: Off says so, and a recorded Ask still shows.
    expect(line(holding(), false).text).toBe("This can't be turned on from here.");
    expect(line(holding("stale"), false).text).toBe("This can't be turned on from here.");
    expect(line(holding("ask"), false).text).toBe("Requires your approval every time.");
    expect(mayAsk(holding(), false)).toBe(false);
    expect(mayAsk(holding(), true)).toBe(true);
  });

  it("#4244: no words here say that no bot can send, and drafts are said never to send", () => {
    expect(ACCESS_WORDS.whyNote).toBe(
      "Google has one permission for drafts and sending, so it mentions sending. Save drafts alone never sends: a draft stays in Gmail until you send it.",
    );
  });
});

describe("Sending, as the pages say it together", () => {
  const PIP = { id: "pip", name: "Pip" } as Bot;
  const APPROVED = "An email goes only when Send email is on Ask and you approve that email.";
  const offer = { groups: ["mail" as const, "calendar" as const], disconnect: true };
  const holding = (send?: "ask" | "stale", more: Partial<GoogleAccount> = {}): GoogleAccount => ({
    ...desk,
    bots: [{ botId: "pip", allowed: ["draft"], renew: [], stored: true, ...(send && { send }) }],
    ...more,
  });
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const rows = (account: GoogleAccount, canAsk: boolean | null, bot = PIP) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(AbilityRows, {
          ...{ account, bot, busy: false, offer, onToggle: () => {} },
          send: canAsk === null ? null : { canAsk, reviewed: 1, onChoose: () => {} },
        }),
      }),
    ).replaceAll("&#x27;", "'");
  /** Gmail's line on the card a sign-in starts from, where this app doesn't offer Ask. */
  const connecting = async (...accounts: GoogleAccount[]) => {
    let tree!: ReturnType<typeof create>;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(SignInDialog, {
            ...{ of: { kind: "connect" as const }, offer, accounts, reviewed: 1 },
            stamp: { gatewayId: "engine", target: 1, hello: 1 },
            fallbackFocus: { current: null },
            ...{ onDone: () => {}, onAgain: () => {}, onShow: () => {}, onClose: () => {} },
          }),
        }),
      );
    });
    const line = tree.root.findAll(
      ({ type, props }) => type === "small" && String(props.id).endsWith("-mail-line"),
    );
    const said = line.map(textOf);
    await act(() => tree.unmount());
    return said;
  };

  it("#6672: where sending isn't available, Save drafts' note says why Google mentions it and names no setting for it", async () => {
    for (const account of [holding(), holding("stale")]) {
      const page = rows(account, null);
      expect(page).toContain(ACCESS_WORDS.whyNote);
      expect(page).toContain("Not available yet.");
      expect(page).not.toContain(APPROVED);
      expect(page).not.toMatch(/on Ask|approv/);
    }
    expect(await connecting(holding())).toEqual([
      "Read mail and save drafts. Google will mention sending; no bot can send.",
    ]);
  });

  it("#6672: with Ask recorded for the bot, the note, the row and the connect card all say an email waits for approval", async () => {
    const page = rows(holding("ask"), null);
    expect(page).toContain(`${ACCESS_WORDS.whyNote} ${APPROVED}`);
    expect(page).toContain("Requires your approval every time.");
    expect(page).not.toContain("Not available yet.");
    expect(await connecting(holding("ask"))).toEqual([
      "Read mail and save drafts. Send an email only after you approve it.",
    ]);
    // Another bot on that account can't send, and its note doesn't say it could.
    expect(rows(holding("ask"), null, { id: "otto", name: "Otto" } as Bot)).not.toContain(APPROVED);
  });

  it("#6672: where Ask can be chosen the note says what it takes, and nowhere that it can't", () => {
    expect(rows(holding(), true)).toContain(APPROVED);
    // Not from this device, not with this sign-in, and not on this bot's model.
    expect(rows(holding(), false)).not.toContain(APPROVED);
    expect(rows(holding(undefined, { offered: ["calendar-read"] }), true)).not.toContain(APPROVED);
    expect(
      rows(holding(), true, { ...PIP, google: { access: "Not on this model." } }),
    ).not.toContain(APPROVED);
  });
});
