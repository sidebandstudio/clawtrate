// Real decisions with a controlled layout and clock. A press on a new card, or where another
// decision just stood, must not answer it by mistake (#7286).
import {
  initialState,
  type ApprovalCard,
  type ApprovalMail,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type QuestionCard,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { DecideButton } from "../src/cards/DecideButton.tsx";
import { MailCardView } from "../src/cards/MailCard.tsx";
import { QuestionCardView } from "../src/cards/QuestionCard.tsx";
import { cardStands, formChangedByHand, STILL_MS } from "../src/cards/still.ts";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
});
const trees: ReturnType<typeof create>[] = [];
afterEach(async () => {
  await act(() => trees.splice(0).forEach((tree) => tree.unmount()));
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A decision laid out at `top` of the window. */
function laidOut(top: number, card = {}, decision?: string) {
  const at = { top, left: 40 };
  const button = {
    getBoundingClientRect: () => ({ ...at, right: at.left + 100, bottom: at.top + 40 }),
    closest: () => card,
    getAttribute: (name: string) => (name === "data-decision" ? decision : null),
    focus() {},
  };
  return { card, at, button };
}
type Laid = ReturnType<typeof laidOut>;
/** Something in the chat that an event comes from. */
const within = (chat: object) => ({ closest: () => chat, matches: () => false });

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
    remove: () => act(() => tree.unmount()),
    arriving: () => props()["data-arriving"] === "",
    /** What VoiceOver is told. */
    unavailable: () => props()["aria-disabled"] === true,
    /** `detail`: how many clicks; none for a key's press. */
    press: (detail = 1) => act(() => (props().onClick as (event: object) => void)({ detail })),
  };
}
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("#7286: a card that has just appeared takes no press for half a second, by pointer or by key, and then it does", async () => {
  const at = await drawn(laidOut(200));
  expect([at.arriving(), at.unavailable()]).toEqual([true, true]);
  await at.press();
  await at.press(0);
  await wait(STILL_MS - 1);
  await at.press();
  expect(at.pressed).not.toHaveBeenCalled();
  await wait(1);
  expect([at.arriving(), at.unavailable()]).toEqual([false, false]);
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

it("#7286: another device answers the request above and the next Allow takes its place", async () => {
  const first = await drawn(laidOut(200, {}, "allow-once"));
  const next = laidOut(420, {}, "allow-once");
  const allow = await drawn(next);
  await wait(STILL_MS);
  await first.remove();
  // Even a click between two looks must see the replacement.
  next.at.top = 200;
  await allow.press();
  expect([allow.arriving(), allow.unavailable()]).toEqual([true, true]);
  await wait(STILL_MS - 1);
  await allow.press(0);
  expect(allow.pressed).not.toHaveBeenCalled();
  await wait(1);
  expect([allow.arriving(), allow.unavailable()]).toEqual([false, false]);
  await allow.press();
  expect(allow.pressed).toHaveBeenCalledOnce();
});

it("#7286: Allow works immediately while a bot writes above or below it and the chat follows", async () => {
  const on = laidOut(420);
  const allow = await drawn(on);
  await wait(STILL_MS);
  on.at.top += 100;
  await allow.press();
  on.at.top -= 150;
  await allow.press();
  expect(allow.pressed).toHaveBeenCalledTimes(2);
  expect([allow.arriving(), allow.unavailable()]).toEqual([false, false]);
});

it("#7286: Deny moving into Allow's place on the same card is guarded only while it overlaps", async () => {
  const on = laidOut(200);
  const other = laidOut(200, on.card);
  other.at.left = 160;
  const allow = await drawn(on);
  const deny = await drawn(other);
  await wait(STILL_MS);
  on.at.left = 160;
  other.at.left = 40;
  await deny.press();
  expect(deny.pressed).not.toHaveBeenCalled();
  expect(deny.unavailable()).toBe(true);
  await allow.press();
  expect(allow.pressed).not.toHaveBeenCalled();
  other.at.top += 40;
  await deny.press();
  expect(deny.pressed).toHaveBeenCalledOnce();
});

it("#7286: what a press opens on a card that was there, such as Allow and save, can be pressed at once", async () => {
  const on = laidOut(200);
  await drawn(on);
  await wait(5 * STILL_MS);
  const opened = await drawn(laidOut(250, on.card));
  expect(opened.arriving()).toBe(false);
  await opened.press();
  await opened.press(0);
  expect(opened.pressed).toHaveBeenCalledTimes(2);
});

it("#7286: a choice can scroll into a sibling's old place without a swap", async () => {
  const top = laidOut(100);
  const next = laidOut(150, top.card);
  await drawn(top);
  const choice = await drawn(next);
  await wait(STILL_MS);
  top.at.top -= 50;
  next.at.top -= 50;
  await choice.press();
  expect(choice.pressed).toHaveBeenCalledOnce();
});

it("#7286: restoring the same decision on the same card after a permission change accepts the first press", async () => {
  const on = laidOut(200, {}, "allow-once");
  const run = await drawn(laidOut(150, on.card, "allow-run"));
  const allow = await drawn(on);
  await wait(STILL_MS);
  await run.remove();
  await allow.remove();
  await drawn(laidOut(100, on.card, "allow-run"));
  const again = await drawn(laidOut(150, on.card, "allow-once"));
  await again.press();
  expect(again.pressed).toHaveBeenCalledOnce();
});

it("#7286: a replacement on the same card waits only for the rest of the half second", async () => {
  const on = laidOut(200);
  const allow = await drawn(on);
  await wait(STILL_MS);
  await allow.remove();
  await wait(300);
  const deny = await drawn(laidOut(200, on.card));
  await deny.press();
  expect(deny.pressed).not.toHaveBeenCalled();
  await wait(STILL_MS - 300);
  await deny.press();
  expect(deny.pressed).toHaveBeenCalledOnce();
});

it("#7286: closing a form leaves its own choices usable but guards the next card in the form's place", async () => {
  const form = laidOut(200);
  const save = await drawn(form);
  const below = laidOut(420);
  const allow = await drawn(below);
  await wait(STILL_MS);
  await save.remove();
  // The restored choice and the next card cover different parts of the old button.
  const restored = await drawn(laidOut(175, form.card));
  below.at.top = 220;
  formChangedByHand(form.card as Element);
  await act(async () => {});
  expect([restored.arriving(), restored.unavailable()]).toEqual([false, false]);
  await restored.press();
  expect(restored.pressed).toHaveBeenCalledOnce();
  await wait(50);
  await allow.press();
  expect(allow.pressed).not.toHaveBeenCalled();
  expect([allow.arriving(), allow.unavailable()]).toEqual([true, true]);
  await wait(STILL_MS - 51);
  await allow.press();
  expect(allow.pressed).not.toHaveBeenCalled();
  await wait(1);
  expect([allow.arriving(), allow.unavailable()]).toEqual([false, false]);
  await allow.press();
  expect(allow.pressed).toHaveBeenCalledOnce();
});

it("#7286: a form opened by hand does not free a button in another card", async () => {
  const form = laidOut(200);
  const below = laidOut(420);
  const first = await drawn(laidOut(100));
  const save = await drawn(form);
  const allow = await drawn(below);
  await wait(STILL_MS);
  await first.remove();
  form.at.top += 40;
  below.at.top = 100;
  formChangedByHand(form.card as Element);
  await act(async () => {});
  await save.press();
  await allow.press();
  expect(save.pressed).toHaveBeenCalledOnce();
  expect(allow.pressed).not.toHaveBeenCalled();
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
    ...{ from: "desk@example", to: ["seeds@example"], cc: [], bcc: [] },
    ...{ subject: "Seeds", body: "Two bags, please.", digest: "5f".repeat(32), state: "waiting" },
  };
  const card = {
    ...{ id: "a1", kind: "plugin", status: "pending", runId: "u1", action: { kind: "tool", mail } },
    ...{ allowedDecisions: ["allow-once", "deny"], inFlight: [], createdAt: 1, expiresAt: null },
    you: { answer: true, decline: true },
  } as unknown as ApprovalCard;
  const may = { status: "connected", engine: true, canApprove: true, scopes: ["owner", "approve"] };
  const connection = {
    ...initialState.connection,
    ...may,
    gatewayId: "studio",
    target: 1,
    connectedAt: 1,
  };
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

/** Fern's question on its card, with `typed` in the field for the person's own answer. */
async function question(typed: string) {
  class AnswerField {
    closest() {
      return { dataset: { question: "answer" } };
    }
  }
  vi.stubGlobal("HTMLTextAreaElement", AnswerField);
  const card = {
    ...{ id: "q1", runId: "u1", status: "pending", createdAt: 1, expiresAt: null, answers: null },
    questions: [
      {
        ...{ id: "answer", header: "", question: "Which bed?", options: [], optionsOmitted: 0 },
        ...{ multiSelect: false, allowsOther: true },
      },
    ],
    ...{ submitting: false, error: null, raw: { kind: "question" }, ordinary: true },
    ...{ sent: null, settledBy: [] },
  } as unknown as QuestionCard;
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = {
    ...initialState.connection,
    ...may,
    gatewayId: "studio",
    target: 1,
    connectedAt: 1,
  };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  const sent: string[] = [];
  const value = {
    ...{ taskKey: "t1", bot: { id: "fern", name: "Fern" }, bots: [], connection, connected: true },
    ...{ transcript: { questions: [card] }, runOf: () => undefined },
    invoke: async ({ type }: BridgeCommand) => void sent.push(type),
  } as unknown as CardEnv;
  const on = laidOut(200);
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge,
        children: createElement(CardEnvContext.Provider, {
          value,
          children: createElement(QuestionCardView, { card, domId: "q" }),
        }),
      }),
      {
        createNodeMock: ({ type }: { type: unknown }) =>
          type === "button" ? { ...on.button } : null,
      },
    );
  });
  trees.push(tree);
  type Props = Record<"value" | "onChange" | "onKeyDown", never>;
  const props = (is: (each: { type: unknown; props: Record<string, unknown> }) => boolean) =>
    tree.root.findAll(is)[0]!.props as unknown as Props;
  const field = () => props(({ type }) => type === "textarea");
  const type = (value: string) =>
    act(() => (field().onChange as (event: object) => void)({ target: { value } }));
  if (typed) await type(typed);
  const own = new AnswerField();
  const key = (name: string) => ({
    ...{ key: name, nativeEvent: {}, currentTarget: within(on.card), target: own },
    ...{ preventDefault() {}, stopPropagation() {} },
  });
  const press = (at: Props, name: string) =>
    act(async () => (at.onKeyDown as (event: object) => void)(key(name)));
  return {
    sent,
    words: () => field().value as string,
    enter: () => press(field(), "Enter"),
    escape: () =>
      press(
        props(({ props: each }) => each["data-testid"] === "question-card"),
        "Escape",
      ),
  };
}

it("#7286: Enter in the field of a question that has just appeared answers nothing yet, and what is typed there stays", async () => {
  const at = await question("The north bed");
  await at.enter();
  expect([at.sent, at.words()]).toEqual([[], "The north bed"]);
  await wait(STILL_MS);
  await at.enter();
  expect(at.sent).toEqual(["answerQuestion"]);
});

it("#7286: Escape skips no question that has just appeared, and clears what is typed there at once", async () => {
  const at = await question("The north bed");
  await at.escape();
  expect([at.sent, at.words()]).toEqual([[], ""]);
  await at.escape();
  expect(at.sent).toEqual([]);
  await wait(STILL_MS);
  await at.escape();
  expect(at.sent).toEqual(["dismissQuestion"]);
});
