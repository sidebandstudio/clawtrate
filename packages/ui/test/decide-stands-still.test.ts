// A button that decides something takes a press only once it has stood still where it is for half a
// second (#7286): another device's answer can fold the request above, and the next one comes to stand
// under a click meant for the first. The real buttons and cards; their places are given here, and the
// clock moves only when the test says. Every name is invented.
import {
  initialState,
  type ApprovalCard,
  type ApprovalMail,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { DecideButton } from "../src/cards/DecideButton.tsx";
import { MailCardView } from "../src/cards/MailCard.tsx";
import { cardStands, STILL_MS } from "../src/cards/still.ts";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
let hands: Record<string, (event: object) => void> = {};
beforeEach(() => {
  hands = {};
  vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
  vi.stubGlobal("window", {
    addEventListener: (kind: string, hand: (event: object) => void) => (hands[kind] = hand),
    removeEventListener: (kind: string) => void delete hands[kind],
  });
});
const trees: ReturnType<typeof create>[] = [];
afterEach(async () => {
  await act(() => trees.splice(0).forEach((tree) => tree.unmount()));
  // With no such button left, nothing is watched and nothing listens.
  expect([vi.getTimerCount(), Object.keys(hands)]).toEqual([0, []]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A card, laid out at `top` of the window in a chat scrolled to `scrolled`. */
function laidOut(top: number) {
  const chat = { scrollTop: 0 };
  const card = {};
  const at = { top, left: 40 };
  const button = {
    getBoundingClientRect: () => ({ ...at }),
    closest: (what: string) => (what === ".transcript" ? chat : card),
    focus() {},
  };
  return { chat, card, at, button };
}
type Laid = ReturnType<typeof laidOut>;

/** "Allow" on a card laid out as `on` says. */
async function drawn(on: Laid) {
  const pressed = vi.fn();
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(createElement(DecideButton, { onClick: pressed, children: "Allow" }), {
      createNodeMock: () => on.button,
    });
  });
  trees.push(tree);
  const props = () =>
    tree.root.findAll(({ type }) => type === "button")[0]!.props as Record<string, unknown>;
  return {
    pressed,
    arriving: () => props()["data-arriving"] === "" && props()["aria-disabled"] === true,
    /** `detail`: how many clicks; none for a key's press. */
    press: (detail = 1) => act(() => (props().onClick as (event: object) => void)({ detail })),
  };
}
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("#7286: a card that has just appeared takes no press for half a second, by pointer or by key, and then it does", async () => {
  const at = await drawn(laidOut(200));
  expect(at.arriving()).toBe(true);
  await at.press();
  await at.press(0);
  await wait(STILL_MS - 1);
  await at.press();
  expect(at.pressed).not.toHaveBeenCalled();
  await wait(1);
  expect(at.arriving()).toBe(false);
  await at.press();
  await at.press(0);
  expect(at.pressed).toHaveBeenCalledTimes(2);
});

it("#7286: on a card that has been there for a while a press counts at once", async () => {
  const at = await drawn(laidOut(200));
  await wait(5 * STILL_MS);
  await at.press();
  expect(at.pressed).toHaveBeenCalledOnce();
});

it("#7286: a card that comes to stand where another was takes no click until it stands still, also one that comes between two looks", async () => {
  const on = laidOut(420);
  const at = await drawn(on);
  await wait(5 * STILL_MS);
  on.at.top = 200;
  await at.press();
  expect(at.pressed).not.toHaveBeenCalled();
  expect(at.arriving()).toBe(true);
  // Still on its way: the half second is from where it comes to rest.
  await wait(300);
  on.at.top = 180;
  await wait(400);
  await at.press();
  expect(at.pressed).not.toHaveBeenCalled();
  // A key goes to the button that has the keyboard, wherever that is now.
  await at.press(0);
  expect(at.pressed).toHaveBeenCalledOnce();
  await wait(STILL_MS);
  expect(at.arriving()).toBe(false);
  await at.press();
  expect(at.pressed).toHaveBeenCalledTimes(2);
});

it("#7286: what the person scrolls themselves can be pressed at once; what the chat scrolls under them can't", async () => {
  const on = laidOut(420);
  const at = await drawn(on);
  await wait(5 * STILL_MS);
  const scroll = (by: number) => {
    on.chat.scrollTop += by;
    on.at.top -= by;
  };
  hands.wheel!({ type: "wheel" });
  scroll(150);
  await at.press();
  expect(at.pressed).toHaveBeenCalledOnce();
  await wait(5 * STILL_MS);
  scroll(150);
  await at.press();
  expect(at.pressed).toHaveBeenCalledOnce();
  expect(at.arriving()).toBe(true);
});

it("#7286: letters typed and a pointer that only moves are no scroll of the person's own", async () => {
  const on = laidOut(420);
  const at = await drawn(on);
  await wait(5 * STILL_MS);
  hands.keydown!({ type: "keydown", key: "a" });
  hands.pointermove!({ type: "pointermove", buttons: 0 });
  on.chat.scrollTop = 150;
  on.at.top = 270;
  await at.press();
  expect(at.pressed).not.toHaveBeenCalled();
});

it("#7286: what a press opens on a card that was there, such as Allow and save, can be pressed at once", async () => {
  const on = laidOut(200);
  await drawn(on);
  await wait(5 * STILL_MS);
  const opened = await drawn({ ...on, button: { ...on.button } });
  expect(opened.arriving()).toBe(false);
  await opened.press();
  await opened.press(0);
  expect(opened.pressed).toHaveBeenCalledTimes(2);
});

it("#7286: a shortcut in a card goes by the card, and one that has no such button is never held back", async () => {
  const on = laidOut(200);
  await drawn(on);
  const card = { closest: () => on.card } as unknown as Element;
  expect(cardStands(card)).toBe(false);
  await wait(STILL_MS);
  expect(cardStands(card)).toBe(true);
  expect(cardStands({ closest: () => ({}) } as unknown as Element)).toBe(true);
  expect(cardStands(null)).toBe(true);
});

it("#7286: an email's Send doesn't go out by a click that came as its card did", async () => {
  const mail: ApprovalMail = {
    ...{ from: "desk@example.com", to: ["seeds@example.com"], cc: [], bcc: [] },
    ...{ subject: "Seeds", body: "Two bags, please.", digest: "5f".repeat(32), state: "waiting" },
  };
  const card = {
    ...{ id: "a1", kind: "plugin", status: "pending", runId: "u1", action: { kind: "tool", mail } },
    ...{ allowedDecisions: ["allow-once", "deny"], inFlight: [], createdAt: 1, expiresAt: null },
    you: { answer: true, decline: true },
  } as unknown as ApprovalCard;
  const may = { status: "connected", engine: true, canApprove: true, scopes: ["owner", "approve"] };
  const connection = { ...initialState.connection, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const value = {
    ...{ taskKey: "t1", bot: { id: "fern", name: "Fern" }, bots: [], connection, connected: true },
    ...{ transcript: { runs: [] }, runOf: () => undefined },
    invoke: async (command: BridgeCommand) => void sent.push(command),
  } as unknown as CardEnv;
  const on = laidOut(200);
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge,
        children: createElement(CardEnvContext.Provider, {
          value,
          children: createElement(MailCardView, {
            ...{ card, mail, domId: "a1", resultRef: { current: null } },
            track: { onFocus() {}, onBlur() {} },
          }),
        }),
      }),
      {
        createNodeMock: ({ type }: { type: unknown }) =>
          type === "button" ? { ...on.button } : null,
      },
    );
  });
  trees.push(tree);
  const send = () =>
    act(async () => {
      const button = tree.root.findAll(
        (each) => each.type === "button" && textOf(each) === "Send",
      )[0]!;
      (button.props.onClick as (event: object) => void)({ detail: 1 });
    });
  await send();
  expect(sent).toEqual([]);
  await wait(STILL_MS);
  await send();
  expect(sent).toMatchObject([{ type: "resolveApproval", decision: "allow-once" }]);
});
