// Settings › Connections' "Set up a task": which jobs and accounts it offers, what counts as
// missing for a bot, and how what is missing is turned on.
import type {
  BridgeCommand,
  ClawtrateState,
  GoogleAbility,
  GoogleAccount,
  GoogleOffer,
} from "@clawtrate/core";
import { initialState } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { turnOn } from "../src/connections/task-access.ts";
import {
  choicesFor,
  failedWords,
  jobsFor,
  missingFor,
  rowAdded,
  shortOf,
  TASK_WORDS,
  type Job,
} from "../src/connections/task-words.ts";
import { ACCESS_WORDS } from "../src/connections/words.ts";

const PIP = { id: "pip", name: "Pip" };
const OFFER: GoogleOffer = { groups: ["mail", "calendar"], disconnect: true };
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
const holding = (
  allowed: GoogleAbility[],
  more: Partial<GoogleAccount["bots"][number]> = {},
): Partial<GoogleAccount> => ({
  bots: [{ botId: "pip", allowed, renew: [], stored: true, ...more }],
});
const names = (of: GoogleAccount, job: Job, offer?: GoogleOffer) =>
  missingFor(of, PIP, job, offer).map(({ ability }) => ability);

describe("Set up a task: what is missing", () => {
  it("#4249: only what the job needs and the bot doesn't have on that account is missing", () => {
    expect(names(account("desk"), "draft")).toEqual(["read", "draft"]);
    expect(names(account("desk"), "calendar")).toEqual(["calendar-read"]);
    expect(names(account("desk", holding(["read"])), "draft")).toEqual(["draft"]);
    expect(names(account("desk", holding(["read", "draft"])), "draft")).toEqual([]);
    // Another account's access, or another bot's, is not this one's.
    expect(names(account("club"), "draft")).toEqual(["read", "draft"]);
    expect(
      missingFor(
        account("desk", holding(["read", "draft"])),
        { id: "otto", name: "Otto" },
        "draft",
        OFFER,
      ),
    ).toHaveLength(2);
  });

  it("#4249: access turned off as the bot's setup changed is missing, in the page's words", () => {
    const stale = account("desk", holding(["read"], { renew: ["draft"] }));
    expect(missingFor(stale, PIP, "draft", OFFER)).toEqual([
      { ability: "draft", line: ACCESS_WORDS.renew("Pip"), renew: true, add: null },
    ]);
    const reads = account("desk", holding(["draft"], { renew: ["read"] }));
    expect(missingFor(reads, PIP, "draft", OFFER)).toEqual([
      { ability: "read", line: ACCESS_WORDS.renewRead("Pip"), renew: true, add: null },
    ]);
  });

  it("#4249: with several people on the engine, a missing read says that it asks each time", () => {
    const lines = (more: Partial<GoogleAccount>) =>
      missingFor(account("desk", more), PIP, "calendar", OFFER).map(({ line }) => line);
    expect(lines({})).toEqual(["Reads events without asking each time."]);
    expect(lines({ readsAsk: true })).toEqual([
      "Asks each time, because several people use this engine.",
    ]);
  });

  it("#4249: sending on Ask or turned off neither counts nor is listed", () => {
    for (const send of ["ask", "stale"] as const) {
      expect(names(account("desk", holding(["read", "draft"], { send })), "draft")).toEqual([]);
      expect(names(account("desk", holding([], { send })), "draft")).toEqual(["read", "draft"]);
    }
  });

  it("#4249: a permission the sign-in doesn't hold is added first, where that is offered", () => {
    const calendar = account("club", { offered: ["calendar-read"] });
    expect(missingFor(calendar, PIP, "draft", OFFER)).toEqual([
      { ability: "read", line: ACCESS_WORDS.notHeld, renew: false, add: "mail" },
      { ability: "draft", line: ACCESS_WORDS.notHeld, renew: false, add: "mail" },
    ]);
    const lost = account("desk", {
      offered: ["read", "calendar-read"],
      scopeLoss: [{ ability: "draft", reason: "removed" }],
    });
    expect(missingFor(lost, PIP, "draft", OFFER)).toMatchObject([
      { ability: "read", add: null },
      { ability: "draft", line: ACCESS_WORDS.notHeld, add: "mail" },
    ]);
  });
});

describe("Set up a task: what it offers", () => {
  it("#4249: a job is listed only where a connected account can be used for it", () => {
    const calendar = account("club", { offered: ["calendar-read"] });
    expect(jobsFor([account("desk")], OFFER)).toEqual(["draft", "calendar"]);
    expect(jobsFor([calendar], OFFER)).toEqual(["draft", "calendar"]);
    expect(jobsFor([], OFFER)).toEqual([]);
    // What this build doesn't offer can't be turned on, whatever the account still holds.
    expect(jobsFor([account("desk")], { groups: ["calendar"], disconnect: true })).toEqual([
      "calendar",
    ]);
    expect(jobsFor([account("desk")], { groups: [], disconnect: true })).toEqual([]);
    for (const away of [
      { state: "needs-reconnect" },
      { state: "disconnected" },
      { confirmed: false },
      { revokePending: true },
      { grantsKnown: false },
    ] satisfies Partial<GoogleAccount>[])
      expect(jobsFor([account("desk", away)], OFFER)).toEqual([]);
  });

  it("#4249: nothing is listed where the engine doesn't say it offers Google: it takes no Allow there", () => {
    expect(jobsFor([account("desk")], undefined)).toEqual([]);
    expect(choicesFor([account("desk")], "draft", undefined)).toEqual([]);
  });

  it("#4249: an account that needs something is named with it, and one that can't do the job isn't listed", () => {
    const accounts = [
      account("desk", { state: "needs-reconnect" }),
      account("club", { offered: ["calendar-read"] }),
      account("shop"),
    ];
    const listed = (job: Job, offer: GoogleOffer) =>
      choicesFor(accounts, job, offer).map(({ account: { id }, needs }) => [id, needs]);
    // Mail can't be added to an account that holds a group this build doesn't offer.
    expect(listed("draft", { groups: ["mail"], disconnect: true })).toEqual([
      ["desk", "Needs to sign in again"],
      ["shop", null],
    ]);
    expect(listed("calendar", OFFER)).toEqual([
      ["desk", "Needs to sign in again"],
      ["club", null],
      ["shop", null],
    ]);
  });
});

describe("Set up a task: what is said when it didn't all go through", () => {
  it("#4249: what is on of what was asked is named as it is recorded now, before why it ended", () => {
    const failed = { asked: ["read", "draft"] as GoogleAbility[], text: "It ended." };
    const said = (of: GoogleAccount | undefined) => failedWords(failed, of, PIP);
    expect(said(account("desk", holding(["read"])))).toBe("Read Gmail is on for Pip. It ended.");
    expect(said(account("desk", holding(["read", "draft"])))).toBe(
      "Read Gmail and Save drafts are on for Pip. It ended.",
    );
    // Access the job didn't ask for isn't its doing.
    expect(said(account("desk", holding(["calendar-read"])))).toBe("It ended.");
    expect(said(undefined)).toBe("It ended.");
  });

  it("#4249: refused partway because something changed, it says what is on, what isn't and what to do", () => {
    const said = (allowed: GoogleAbility[], text = "The bot or account has changed.") =>
      failedWords({ asked: ["read", "draft"], text }, account("desk", holding(allowed)), PIP);
    expect(said(["read"])).toBe(
      "Read Gmail is on for Pip, but Save drafts isn't. The bot or the account changed just now. Check it, then allow access again.",
    );
    // With nothing on, the refusal alone; and no answer is never called a change.
    expect(said([])).toBe("The bot or account has changed.");
    expect(said(["read"], ACCESS_WORDS.unknown)).toBe(
      `Read Gmail is on for Pip. ${ACCESS_WORDS.unknown}`,
    );
  });

  it("#4249: an account that needs to sign in again is said as that, whatever the answer was", () => {
    const away = account("desk", { state: "needs-reconnect", offered: [] });
    for (const text of ["The bot or account has changed.", TASK_WORDS.changed])
      expect(failedWords({ asked: ["read", "draft"], text }, away, PIP)).toBe(
        "Access isn't on for Pip. Sign in to desk@example.com again, then allow access.",
      );
  });

  it("#4249: a row that comes to the list is a new one, and a row that goes is not", () => {
    const short = (allowed: GoogleAbility[]) =>
      shortOf(missingFor(account("desk", holding(allowed)), PIP, "draft", OFFER));
    expect(rowAdded(short(["read"]), short([]))).toBe(true);
    expect(rowAdded(short(["read", "draft"]), short(["draft"]))).toBe(true);
    expect(rowAdded(short([]), short(["read"]))).toBe(false);
    expect(rowAdded(short(["read"]), short(["read", "draft"]))).toBe(false);
  });
});

/** A bridge whose engine takes each change as `answer` says, one event after the other. */
function bridgeOn(
  start: GoogleAccount,
  answer: (
    command: Extract<BridgeCommand, { type: "setGoogleAccess" }>,
    at: number,
  ) => GoogleAccount | null,
) {
  let state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, google: OFFER },
    connections: { reviewed: 7, accounts: [start] },
  };
  const listeners = new Set<(now: ClawtrateState) => void>();
  const sent: Extract<BridgeCommand, { type: "setGoogleAccess" }>[] = [];
  const bridge = {
    getState: () => state,
    subscribe(listener: (now: ClawtrateState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async invoke(command: BridgeCommand) {
      if (command.type !== "setGoogleAccess") throw new Error("unexpected");
      sent.push(command);
      const next = answer(command, sent.length);
      // The list comes after the answer, as it can over the window's own channel.
      setTimeout(() => {
        const { connections: _before, ...rest } = state;
        state = next
          ? { ...rest, connections: { reviewed: 7 + sent.length * 10, accounts: [next] } }
          : rest;
        for (const listener of listeners) listener(state);
      });
    },
  } as unknown as Parameters<typeof turnOn>[0];
  const press = () =>
    turnOn(bridge, {
      job: "draft",
      accountId: "desk",
      bot: PIP,
      missing: missingFor(start, PIP, "draft", OFFER),
      seen: 7,
      stamp: { gatewayId: "engine", target: 1, hello: 1 },
    });
  return { sent, press, listeners };
}

describe("Set up a task: turning it on", () => {
  afterEach(() => vi.useRealTimers());

  it("#4249: each access is its own command, the next held to the list without the one before", async () => {
    const { sent, press, listeners } = bridgeOn(account("desk"), (_command, at) =>
      account("desk", holding(at === 1 ? ["read"] : ["read", "draft"])),
    );
    expect(await press()).toBeNull();
    expect(sent.map(({ abilities, mode, reviewed }) => [abilities, mode, reviewed])).toEqual([
      [["read"], "allow", 7],
      [["draft"], "allow", 17],
    ]);
    expect(listeners.size).toBe(0);
  });

  it("#4249: a refusal ends it there, in the refusal's own words", async () => {
    const { sent, press } = bridgeOn(account("desk"), () => {
      throw new Error("The account or bot is unavailable.");
    });
    expect(await press()).toBe("The account or bot is unavailable.");
    expect(sent).toHaveLength(1);
  });

  it("#4249: access that changed between two commands ends it, with the rest not sent", async () => {
    // The bot's setup changed: what was just turned on is off again.
    const { sent, press } = bridgeOn(account("desk"), () =>
      account("desk", holding([], { renew: ["read"] })),
    );
    expect(await press()).toBe(TASK_WORDS.changed);
    expect(sent).toHaveLength(1);
  });

  it("#4249: a connection that drops between two commands ends it as not known", async () => {
    const { sent, press } = bridgeOn(account("desk"), () => null);
    expect(await press()).toBe(ACCESS_WORDS.unknown);
    expect(sent).toHaveLength(1);
  });

  it("#4249: a list that never shows the change ends it as not known", async () => {
    vi.useFakeTimers();
    const { sent, press, listeners } = bridgeOn(account("desk"), () => account("desk"));
    const answer = press();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await answer).toBe(ACCESS_WORDS.unknown);
    expect(sent).toHaveLength(1);
    expect(listeners.size).toBe(0);
  });
});
