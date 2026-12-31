// What the computer can connect changes while Connect Google, Add a permission or Set up a task is
// open (#6515). The engine and Google are stand-ins: each sign-in is answered by the test alone.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GoogleAccount,
  type GoogleGroup,
  type GoogleOffer,
  type GoogleSignIn,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { SignInDialog, type SignInFor } from "../src/connections/ConnectGoogle.tsx";
import { SetUpTaskDialog } from "../src/connections/SetUpTask.tsx";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

// No page here: a card is drawn in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const BOTH: GoogleGroup[] = ["mail", "calendar"];
const offering = (...groups: GoogleGroup[]): GoogleOffer => ({ groups, disconnect: true });
const desk = (more: Partial<GoogleAccount> = {}): GoogleAccount => ({
  ...{ id: "desk", address: "the desk account", state: "connected", confirmed: true },
  ...{ offered: ["read", "draft", "calendar-read"], grantsKnown: true, bots: [], ...more },
});
const stamp = { gatewayId: "engine", target: 1, hello: 1 };
const PIP = { id: "pip", name: "Pip" } as Bot;

/** The host: every command it was sent, and each sign-in held until `end` answers it. */
function stage() {
  const sent: BridgeCommand[] = [];
  const held: ((how: GoogleSignIn) => void)[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.0.0-test" },
    getState: () => initialState as ClawtrateState,
    subscribe: () => () => {},
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return command.type === "googleSignIn"
        ? new Promise((done) => held.push(done))
        : Promise.resolve({ kind: "ending" });
    },
  } as unknown as ClawtrateBridge;
  return {
    ...{ bridge, sent },
    asks: () => sent.flatMap((each) => (each.type === "googleSignIn" ? [each.ask] : [])),
    end: (at: number, how: GoogleSignIn) => act(async () => held[at]!(how)),
  };
}

/** `draw` on that host, drawn again by `offers` with another offer. */
async function shown(
  host: ReturnType<typeof stage>,
  first: GoogleOffer | undefined,
  draw: (offer: GoogleOffer | undefined) => unknown,
) {
  const element = (offer: GoogleOffer | undefined) =>
    createElement(BridgeProvider, { bridge: host.bridge, children: draw(offer) as never });
  const createNodeMock = () => ({
    ...{ focus: () => {}, contains: () => false, style: {}, dataset: {} },
    ...{ querySelector: () => null, querySelectorAll: () => [], getClientRects: () => [] },
    ...{ addEventListener: () => {}, removeEventListener: () => {} },
    ...{ showModal: () => {}, close: () => {}, hasAttribute: () => false },
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(element(first), { createNodeMock })));
  onTestFinished(() => act(() => tree.unmount()));
  const all = (type: string, props: Record<string, unknown> = {}) =>
    tree.root.findAll(
      (node) =>
        node.type === type &&
        Object.entries(props).every(([key, value]) => node.props[key] === value),
    );
  const card = (id: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === id,
    )[0];
  const button = (name: string): Instance | undefined =>
    all("button").find((node) => textOf(node).trim() === name);
  return {
    ...{ all, card, button },
    offers: (offer: GoogleOffer | undefined) => act(async () => tree.update(element(offer))),
    /** The card goes, as while the engine restarts, and is there again with `offer`. */
    restart: async (offer: GoogleOffer) => {
      await act(async () =>
        tree.update(createElement(BridgeProvider, { bridge: host.bridge, children: null })),
      );
      expect(all("button")).toEqual([]);
      await act(async () => tree.update(element(offer)));
    },
    /** Each choice there is, and whether it is ticked. */
    choices: () =>
      all("input", { type: "checkbox" }).map((node) => [
        String(node.props["aria-labelledby"]).includes("-mail-") ? "mail" : "calendar",
        node.props.checked,
      ]),
    tick: (group: GoogleGroup, on = true) =>
      act(async () =>
        (
          all("input").find((node) => String(node.props["aria-labelledby"]).includes(`-${group}-`))!
            .props.onChange as (event: unknown) => void
        )({ target: { checked: on } }),
      ),
    alerts: () =>
      tree.root
        .findAll((node) => typeof node.type === "string" && node.props.role === "alert")
        .map(textOf),
    /** Whether Continue with Google can be pressed; undefined where it isn't there. */
    goes: () => {
      const node = button("Continue with Google");
      return node && node.props["aria-disabled"] !== true;
    },
    press: (name: string) => {
      const node = button(name);
      expect(node, name).toBeDefined();
      return act(async () => (node!.props.onClick as () => void)());
    },
  };
}

async function signIn(of: SignInFor, first: GoogleOffer, accounts: GoogleAccount[] = []) {
  const host = stage();
  const onClose = vi.fn();
  const view = await shown(host, first, (offer) =>
    createElement(SignInDialog, {
      ...{ of, offer: offer ?? offering(), accounts, reviewed: 1, stamp, onClose },
      ...{ fallbackFocus: { current: null }, onDone: vi.fn(), onAgain: vi.fn(), onShow: vi.fn() },
    }),
  );
  return { ...host, ...view, onClose };
}

describe("Connect Google, as what can be connected changes", () => {
  it("#6515: with nothing chosen, Calendar left alone is still a choice, and what changed is said", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.offers(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.alerts()).toEqual(["Gmail can't be connected here now. Check your choice."]);
    expect(card.goes()).toBe(false);
    expect(card.sent).toEqual([]);
    await card.tick("calendar");
    await card.press("Continue with Google");
    expect(card.asks()).toEqual([{ kind: "connect", groups: ["calendar"] }]);
  });

  it("#6515: Gmail chosen and gone is never swapped for Calendar, nor chosen again as it is back", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.offers(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.goes()).toBe(false);
    await card.press("Continue with Google");
    await card.offers(offering(...BOTH));
    expect(card.choices()).toEqual([
      ["mail", false],
      ["calendar", false],
    ]);
    expect(card.alerts()).toEqual(["Gmail can be connected here now too. Check your choice."]);
    expect(card.sent).toEqual([]);
  });

  it("#6515: a choice that still applies is kept", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.tick("calendar");
    await card.offers(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", true]]);
    expect(card.goes()).toBe(true);
    expect(card.sent).toEqual([]);
  });

  it("#6515: the only one there was isn't chosen for the person once there are two", async () => {
    const card = await signIn({ kind: "connect" }, offering("calendar"));
    expect(card.choices()).toEqual([]);
    expect(card.goes()).toBe(true);
    await card.offers(offering(...BOTH));
    expect(card.choices()).toEqual([
      ["mail", false],
      ["calendar", false],
    ]);
    expect(card.goes()).toBe(false);
  });

  it("#6515: with nothing left to connect it says so and closes, and starts nothing", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.offers(undefined);
    expect(card.alerts()).toEqual(["Google can't be connected here now."]);
    expect(card.choices()).toEqual([]);
    expect(card.goes()).toBeUndefined();
    expect(card.sent).toEqual([]);
    await card.press("Close");
    expect(card.onClose).toHaveBeenCalledOnce();
  });

  it("#6515: signing in again keeps what the account holds chosen, and what the person left out stays out", async () => {
    const again: SignInFor = { kind: "reconnect", accountId: "desk" };
    const card = await signIn(again, offering("calendar"), [desk()]);
    await card.offers(offering(...BOTH));
    // As a card opened now would start: leaving Gmail out would take it off the account.
    expect(card.choices()).toEqual([
      ["mail", true],
      ["calendar", true],
    ]);
    await card.tick("calendar", false);
    await card.offers(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.goes()).toBe(false);
    expect(card.sent).toEqual([]);
  });

  it("#6515: after a refusal, a changed offer is reviewed and the old request isn't sent again", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.press("Continue with Google");
    // The change comes while Google's page is open: the sign-in under way goes on.
    await card.offers(offering("calendar"));
    expect(card.sent).toHaveLength(1);
    await card.end(0, { kind: "timed-out" });
    expect(card.alerts()).toEqual([
      "Sign-in timed out.",
      "Gmail can't be connected here now. Check your choice.",
    ]);
    expect(card.button("Try again")).toBeUndefined();
    await card.press("Review choices");
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.asks()).toEqual([{ kind: "connect", groups: ["mail"] }]);
    await card.tick("calendar");
    await card.press("Continue with Google");
    expect(card.asks()[1]).toEqual({ kind: "connect", groups: ["calendar"] });
  });

  it("#6515: refused because it isn't offered any more, it leads to what is once that is known", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.press("Continue with Google");
    await card.end(0, { kind: "group-unavailable" });
    expect(card.button("Review choices")).toBeUndefined();
    await card.offers(offering("calendar"));
    await card.press("Review choices");
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.asks()).toHaveLength(1);
  });

  it("#6515: with the offer as it was, Try again asks for the same", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.press("Continue with Google");
    await card.end(0, { kind: "timed-out" });
    expect(card.alerts()).toEqual(["Sign-in timed out. Try again."]);
    await card.press("Try again");
    expect(card.asks()).toEqual([
      { kind: "connect", groups: ["mail"] },
      { kind: "connect", groups: ["mail"] },
    ]);
  });

  it("#6515: a press whose connection was replaced isn't made again for what the new one doesn't offer", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.press("Continue with Google");
    await card.offers(offering("calendar"));
    await card.end(0, { kind: "moved" });
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(card.asks()).toHaveLength(1);
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.alerts()).toEqual(["Gmail can't be connected here now. Check your choice."]);
  });

  it("#6515: nor is it made again once Gmail went and came back meanwhile: what shows now is asked for", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.press("Continue with Google");
    await card.offers(offering("calendar"));
    await card.offers(offering(...BOTH));
    await card.end(0, { kind: "moved" });
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(card.asks()).toHaveLength(1);
    expect(card.choices()).toEqual([
      ["mail", false],
      ["calendar", false],
    ]);
  });

  it("#6515: a sign-in that connected as the offer changed is still taken as connected", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH), [desk()]);
    await card.tick("mail");
    await card.press("Continue with Google");
    await card.offers(offering("calendar"));
    await card.end(0, { kind: "connected", connectionId: "desk", reviewed: 1 });
    expect(card.alerts()).toEqual([]);
    expect(card.asks()).toHaveLength(1);
  });
});

describe("Signing in again, once the person has left something out", () => {
  const again: SignInFor = { kind: "reconnect", accountId: "desk" };
  const calendarOnly = desk({ offered: ["calendar-read"] });
  const CALENDAR = [{ kind: "reconnect", connectionId: "desk", groups: ["calendar"] }];
  const left = [
    ["mail", false],
    ["calendar", true],
  ];

  it("#6515: Gmail unticked stays unticked as it goes and comes back, however often, and Continue asks for Calendar alone", async () => {
    const card = await signIn({ ...again }, offering(...BOTH), [desk()]);
    await card.tick("mail", false);
    for (const now of [offering("calendar"), offering(...BOTH), undefined, offering(...BOTH)])
      await card.offers(now);
    expect(card.choices()).toEqual(left);
    expect(card.sent).toEqual([]);
    await card.press("Continue with Google");
    expect(card.asks()).toEqual(CALENDAR);
  });

  it("#6515: Gmail only asked for before, never held, isn't asked for again once unticked", async () => {
    const card = await signIn({ ...again, asked: ["mail"] }, offering(...BOTH), [calendarOnly]);
    // As the card opens, what was just asked for is still chosen.
    expect(card.choices()).toEqual([
      ["mail", true],
      ["calendar", true],
    ]);
    await card.tick("mail", false);
    await card.offers(offering("calendar"));
    await card.offers(offering(...BOTH));
    expect(card.choices()).toEqual(left);
    await card.press("Continue with Google");
    expect(card.asks()).toEqual(CALENDAR);
  });

  it("#6515: what comes later is ticked only where the account holds it, never for having been asked for", async () => {
    const holds = await signIn({ ...again }, offering("calendar"), [desk()]);
    await holds.offers(offering(...BOTH));
    expect(holds.choices()[0]).toEqual(["mail", true]);
    const asked = { ...again, asked: ["mail" as const] };
    const card = await signIn(asked, offering("calendar"), [calendarOnly]);
    await card.offers(offering(...BOTH));
    expect(card.choices()).toEqual(left);
    await card.press("Continue with Google");
    expect(card.asks()).toEqual(CALENDAR);
  });

  it("#6515: after a restart the card that comes back still has it unticked, also when Gmail comes back later", async () => {
    const card = await signIn({ ...again }, offering(...BOTH), [desk()]);
    await card.tick("mail", false);
    await card.restart(offering(...BOTH));
    expect(card.choices()).toEqual(left);
    await card.restart(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", true]]);
    await card.offers(offering(...BOTH));
    expect(card.choices()).toEqual(left);
    expect(card.sent).toEqual([]);
    await card.press("Continue with Google");
    expect(card.asks()).toEqual(CALENDAR);
    // A card opened anew starts from what the account holds.
    const anew = await signIn({ ...again }, offering(...BOTH), [desk()]);
    expect(anew.choices()[0]).toEqual(["mail", true]);
  });

  it("#6515: after a restart that took Gmail, a new account's card doesn't choose Calendar in its place", async () => {
    const card = await signIn({ kind: "connect" }, offering(...BOTH));
    await card.tick("mail");
    await card.restart(offering("calendar"));
    expect(card.choices()).toEqual([["calendar", false]]);
    expect(card.goes()).toBe(false);
    expect(card.sent).toEqual([]);
  });

  it("#6515: ticked again by the person it is asked for, exactly as shown", async () => {
    const card = await signIn({ ...again }, offering(...BOTH), [desk()]);
    await card.tick("mail", false);
    await card.offers(offering("calendar"));
    await card.offers(offering(...BOTH));
    await card.tick("mail");
    await card.tick("calendar", false);
    await card.press("Continue with Google");
    expect(card.asks()).toEqual([{ kind: "reconnect", connectionId: "desk", groups: ["mail"] }]);
  });
});

describe("Add a permission, as what can be connected changes", () => {
  const add: SignInFor = { kind: "add", accountId: "desk", group: "calendar" };
  const mailOnly = desk({ offered: ["read", "draft"] });

  it.each<[string, GoogleOffer | undefined, string]>([
    ["it goes", offering("mail"), "Calendar can't be added here now."],
    [
      "what the account holds goes",
      offering("calendar"),
      "Gmail can't be connected here now, so Calendar can't be added.",
    ],
    ["everything goes", undefined, "Calendar can't be added here now."],
  ])("#6515: once %s it says so and asks Google nothing", async (_what, offer, said) => {
    const card = await signIn(add, offering(...BOTH), [mailOnly]);
    expect(card.goes()).toBe(true);
    await card.offers(offer);
    expect(card.alerts()).toEqual([said]);
    expect(card.goes()).toBeUndefined();
    expect(card.sent).toEqual([]);
    // Back, it can be added as before.
    await card.offers(offering(...BOTH));
    expect(card.alerts()).toEqual([]);
    expect(card.goes()).toBe(true);
  });

  it("#6515: a refused one isn't tried again while it can't be added", async () => {
    const card = await signIn(add, offering(...BOTH), [mailOnly]);
    await card.press("Continue with Google");
    await card.end(0, { kind: "failed" });
    await card.offers(offering("mail"));
    expect(card.alerts()).toEqual([
      "Google sign-in didn't finish.",
      "Calendar can't be added here now.",
    ]);
    expect(card.button("Try again")).toBeUndefined();
    expect(card.asks()).toHaveLength(1);
  });
});

describe("Adding Gmail's missing permission, as something else can be connected", () => {
  it("#6515: a change that has nothing to do with it leaves Try again as it was", async () => {
    const add: SignInFor = { kind: "add", accountId: "desk", group: "mail" };
    const card = await signIn(add, offering("mail"), [desk({ offered: ["read"] })]);
    await card.press("Continue with Google");
    await card.offers(offering(...BOTH));
    await card.end(0, { kind: "failed" });
    expect(card.alerts()).toEqual(["Google sign-in didn't finish. Try again in a moment."]);
    await card.press("Try again");
    expect(card.asks()).toEqual([
      { kind: "add", connectionId: "desk", group: "mail" },
      { kind: "add", connectionId: "desk", group: "mail" },
    ]);
  });
});

describe("Set up a task, as what can be connected changes", () => {
  it.each([
    ["Gmail alone stays", offering("mail")],
    ["nothing stays", undefined],
  ])(
    "#6515: with Add open and %s, it says so, and closing it never leaves an empty review",
    async (_what, offer) => {
      const host = stage();
      const onGone = vi.fn();
      const accounts = [desk({ offered: ["read", "draft"] })];
      const view = await shown(host, offering(...BOTH), (now) =>
        createElement(SetUpTaskDialog, {
          ...{ accounts, bots: [PIP], first: "pip", offer: now, reviewed: 1, stamp, busy: false },
          ...{ onAllow: vi.fn(async () => null), onView: vi.fn(), onGone, onClose: vi.fn() },
        }),
      );
      await act(async () =>
        (view.all("button", { "data-page": "task-calendar" })[0]!.props.onClick as () => void)(),
      );
      await view.press("Review access");
      await view.press("Add permission");
      expect(view.goes()).toBe(true);
      await view.offers(offer);
      expect(view.alerts()).toEqual(["Calendar can't be added here now."]);
      await view.press("Close");
      expect(view.card("connections-sign-in")).toBeUndefined();
      // Gmail's job is still there to choose; with none the card closes itself.
      if (offer) {
        expect(view.all("button", { "data-page": "task-draft" })).toHaveLength(1);
        expect(onGone).not.toHaveBeenCalled();
      } else expect(onGone).toHaveBeenCalledOnce();
      expect(host.sent).toEqual([]);
    },
  );
});
