// The way to the other bot's task beside a folded Sent line stays once that bot answers, and goes
// once it asks, stops or fails. With the keyboard on it then, the line has it (#6626). Made-up bots.
import { initialState, type Bot, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, Fragment, useLayoutEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { BotMessageCardView } from "../src/cards/MessagedCard.tsx";
import { scrollToMessage } from "../src/reading-line.ts";
import {
  act,
  create,
  setUpOpenWatch,
  setUpRailWorld,
  textOf,
  type Instance,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();

const HERE = "lark-task";
const THEIRS = "moss-task";
const BOTS = ["Lark", "Moss"].map((name) => ({ id: name.toLowerCase(), name })) as Bot[];
const state = { ...initialState, tasksByBot: {} } as ClawtrateState;
const bridge = {
  getState: () => state,
  subscribe: () => () => {},
  invoke: async () => ({ status: "unsupported" }),
} as unknown as ClawtrateBridge;
const focus = (on: unknown) => void Object.assign(document, { activeElement: on });
afterEach(() => focus(null));

/** A part of the page that takes the keyboard as it is drawn. */
function Takes({ on }: { on: object }) {
  useLayoutEffect(() => focus(on), [on]);
  return null;
}

/** The line of Lark's message to Moss, folded, with the keyboard on the way to Moss's task. */
async function onTheWay() {
  const control = (name: string) => ({ name, focus: () => focus(controls[name]) });
  const controls: Record<string, object> = { line: control("line"), way: control("way") };
  const details = { querySelector: () => controls.line, contains: () => false };
  const drawn = (state: string, more: object = {}, takes: object | null = null) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardEnvContext.Provider, {
        value: {
          ...{ taskKey: HERE, bot: BOTS[0], bots: BOTS },
          connection: { ...initialState.connection, status: "connected", engine: true },
          transcript: { items: [], runs: [], approvals: [], questions: [] },
          ...{ runOf: () => undefined, transcripts: {}, openTask: () => {} },
        } as unknown as CardEnv,
        children: createElement(
          Fragment,
          null,
          takes && createElement(Takes, { on: takes }),
          createElement(BotMessageCardView, {
            card: {
              ...{ id: "tool:c1", stepId: "s1", runId: "r1", engine: true, requestedAt: 1 },
              ...{ text: "Count the shelves.", reply: null, resultAt: 2, state },
              ...{ recipientRunId: "moss-run", ...more },
              recipient: {
                ...{ id: "moss", agentId: "moss", name: "Moss", sessionKey: THEIRS },
                source: "result",
              },
            } as never,
            read: { state: "available", raw: null, load: () => {} },
          }),
        ),
      }),
    });
  let tree!: ReturnType<typeof create>;
  const ways = () =>
    tree.root.findAll(({ type, props }) => type === "div" && props.className === "peer-line peer-send")
      .flatMap((send) => (send.props.children as unknown[]).slice(1).filter(Boolean)); // prettier-ignore
  await act(async () => {
    tree = create(drawn("sent"), {
      createNodeMock: (node: Instance) =>
        node.type === "details"
          ? details
          : node.type === "button" && textOf(node) === "Open in Moss"
            ? controls.way
            : null,
    });
  });
  expect(ways()).toHaveLength(1);
  focus(controls.way);
  return {
    becomes: (state: string, more?: object, takes?: object) =>
      act(async () => tree.update(drawn(state, more, takes))),
    leave: () => act(async () => tree.unmount()),
    /** The control of the exchange with the keyboard. The page takes it from one that is gone. */
    keyboard() {
      const on = document.activeElement as unknown;
      if (on === controls.way) return ways().length > 0 ? "way" : null;
      return on === controls.line ? "line" : on;
    },
  };
}

const ENDS: [string, string, object, string, string][] = [
  ["answers", "replied", { reply: { text: "Nine." } }, "way", "it stays there"],
  ["asks the person", "recipient-waiting", {}, "line", "the message's line has it"],
  ["is stopped", "recipient-stopped", {}, "line", "the message's line has it"],
  ["fails", "failed", { recipientRunState: "failed" }, "line", "the message's line has it"],
];
for (const [what, state, more, keeps, then] of ENDS)
  it(`#6626: when the other bot ${what} with the keyboard on the way to its task, ${then}`, async () => {
    const card = await onTheWay();
    expect(card.keyboard()).toBe("way");
    await card.becomes(state, more);
    expect(card.keyboard()).toBe(keeps);
    await card.leave();
  });

it("#6626: a keyboard moved elsewhere just as the way goes is not taken back", async () => {
  const card = await onTheWay();
  const box = { name: "message field", isConnected: true };
  await card.becomes("failed", { recipientRunState: "failed" }, box);
  expect(card.keyboard()).toBe(box);
  await card.leave();
});

it("#6626: the keyboard anywhere else stays there as the way goes, and leaving the chat gives the line nothing", async () => {
  const card = await onTheWay();
  const box = { name: "message field" };
  focus(box);
  await card.becomes("failed", { recipientRunState: "failed" });
  expect(card.keyboard()).toBe(box);
  await card.leave();
  const left = await onTheWay();
  await left.leave();
  expect((document.activeElement as unknown as { name: string }).name).toBe("way");
});

it("#6626: a message arrived at is centred while it fits, and a longer one shows its top, where its line is", () => {
  vi.stubGlobal("Element", class {});
  const placed = (height: number) => {
    let block: unknown;
    scrollToMessage(
      {
        ...{ parentElement: null, getBoundingClientRect: () => ({ height }) },
        closest: (what: string) => (what === ".transcript" ? { clientHeight: 600 } : null),
        scrollIntoView: (to: { block: unknown }) => (block = to.block),
      } as unknown as Element,
      "fit",
    );
    return block;
  };
  expect([placed(80), placed(400), placed(401), placed(2400)]).toEqual([
    ...["center", "center", "start", "start"],
  ]);
  vi.unstubAllGlobals();
});
