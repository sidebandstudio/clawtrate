// When the card of a message sent straight to another bot (#4324) is open: by itself while that bot
// waits for the person, and as they left it once they opened or folded it. The transcripts are the
// engine client's fold of Ada's task and of each task her messages opened.
import { initialState, type Bot, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import type { StoredEvent, Task as EngineTask } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { HandedCard } from "../src/cards/HandedCard.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import {
  act,
  create,
  setOpen,
  setUpOpenWatch,
  setUpRailWorld,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();

const BOTS = ["ada", "bo", "cy"].map((id) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
})) as unknown as Bot[];

/**
 * What each bot asks now, by its id: a question's words. `ended`: Bo's run for the message failed.
 * `unread`: Bo's task can't be loaded.
 */
type Asked = { bo?: string; cy?: string; ended?: boolean; unread?: boolean };

type Payload = Record<string, unknown>;
function fold(id: string, events: [string, Payload][]) {
  const task = { id, botId: id, title: id, status: "idle" } as unknown as EngineTask;
  const rest = { messages: [], turns: [], items: [], requests: [], earlier: false };
  const empty = fromSnapshot({ t: "task.snapshot", taskId: id, sequence: 0, task, ...rest });
  const stored = events.map(
    ([kind, payload], at) =>
      ({
        sequence: at + 1,
        eventId: `${id}-e${at}`,
        commandId: `${id}-c${at}`,
        taskId: id,
        occurredAt: at,
        kind,
        payload,
      }) as StoredEvent,
  );
  return transcriptOf(id, applyEvents(empty, stored), 100, undefined, BOTS);
}

/** Ada's task, a message in it sent to each of Bo and Cy, whose runs ask what `asked` says. */
function stateOf(asked: Asked): ClawtrateState {
  const said = { role: "person", text: "Check bed 3." };
  const theirs = (["bo", "cy"] as const).map((id) => {
    const question = asked[id];
    return {
      row: {
        key: id,
        botId: id,
        status: question ? "waiting" : "running",
        ...(question && { waitingFor: "question" }),
      },
      transcript: fold(id, [
        ["message.sent", { ...said, messageId: `${id}-m`, ordinal: 1, startsTurn: "t1" }],
        ["turn.began", { turnId: "t1", canSteer: false }],
        ...(question
          ? [
              [
                "request.changed",
                {
                  turnId: "t1",
                  requestId: question,
                  kind: "question",
                  prompt: question,
                  options: [{ id: "a", label: "Bed 3" }],
                  status: "open",
                },
              ] as [string, Payload],
            ]
          : []),
      ]),
    };
  });
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canAnswer: true,
    },
    bots: BOTS,
    tasksByBot: { bo: [theirs[0]!.row], cy: [theirs[1]!.row] },
    transcripts: {
      ada: fold("ada", [
        ...["bo", "cy"].map((id, at): [string, Payload] => [
          "message.sent",
          {
            ...said,
            messageId: `to-${id}`,
            ordinal: at + 1,
            handedTo: { botId: id, taskId: id, state: "open" },
          },
        ]),
        ...(asked.ended
          ? [
              ["handoff.target", { taskId: "bo", targetState: "open", targetEnd: "failed" }] as [
                string,
                Payload,
              ],
            ]
          : []),
      ]),
      bo: {
        ...theirs[0]!.transcript,
        ...(asked.unread && { status: "error", questions: [] }),
      },
      cy: theirs[1]!.transcript,
    },
  } as unknown as ClawtrateState;
}

/** What has the page's focus. */
const focused = () => document.activeElement as unknown;
const focus = (on: unknown) => void Object.assign(document, { activeElement: on });

let chats = 0;
const drawn: Renderer[] = [];
afterEach(async () => {
  for (const tree of drawn.splice(0)) await act(() => tree.unmount());
  focus(null);
});

/** Ada's chat, each time a chat of its own: what is left open or folded is kept by its task. */
function chat(first: Asked = {}) {
  const taskKey = `ada-${++chats}`;
  let state = stateOf(first);
  const listeners = new Set<(state: ClawtrateState) => void>();
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  const Here = () => {
    const transcript = useClawtrateState().transcripts.ada!;
    return createElement(CardScope, {
      taskKey,
      transcript,
      children: transcript.items.map((item) =>
        createElement(HandedCard, { key: item.id, item, handed: item.handedTo! }),
      ),
    });
  };
  // Bo's card on the page: its line, what it shows of a request, and what stays, as "Open in Bo".
  const line = { focus: () => focus(line) };
  const answer = {};
  const openIn = {};
  const details = {
    querySelector: () => line,
    contains: (node: unknown) => [line, answer, openIn].includes(node as never),
  };
  const cy = { querySelector: () => null };
  const request = { contains: (node: unknown) => node === answer, closest: () => details };
  const onPage = (element: { type: unknown; props: Payload }) =>
    element.props.id === "card-handed-to-bo"
      ? details
      : element.props.id === "card-handed-to-cy"
        ? cy
        : element.type === "div" && Object.keys(element.props).join() === "children"
          ? request
          : null;
  let tree!: Renderer;
  const card = (id: string): Instance =>
    tree.root.findAllByProps({ "data-testid": "handed-card" })[id === "bo" ? 0 : 1]!;
  const isOpen = (id = "bo") => card(id).props.open as boolean;
  const toggled = (id: string, open: boolean) =>
    act(() => setOpen(id === "bo" ? details : cy, open));
  return {
    card,
    line,
    answer,
    openIn,
    isOpen,
    asks: (id = "bo") =>
      card(id).findAll((node) => node.props["data-testid"] === "question-card").length > 0,
    word: (id = "bo") => card(id).findAll((node) => node.props.className === "state")[0]!.props.children, // prettier-ignore
    open: () =>
      act(() => {
        tree = (create as (element: unknown, options: unknown) => Renderer)(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(
              OpenTaskContext.Provider,
              { value: () => {} },
              createElement(Here),
            ),
          }),
          { createNodeMock: onPage },
        );
        drawn.push(tree);
      }),
    leave: () => act(() => drawn.splice(drawn.indexOf(tree), 1)[0]!.unmount()),
    /** The engine tells what the bots ask now, and the browser of each card that moved by it. */
    async tell(asked: Asked) {
      const before = { bo: isOpen("bo"), cy: isOpen("cy") };
      state = stateOf(asked);
      await act(() => {
        for (const listener of listeners) listener(state);
      });
      for (const id of ["bo", "cy"] as const)
        if (isOpen(id) !== before[id]) await toggled(id, isOpen(id));
    },
    /** The person clicks the card's line. */
    click: (id = "bo") => toggled(id, !isOpen(id)),
  };
}

describe("when the card of a message sent to another bot is open (#4324)", () => {
  it("#4324: it opens by itself when the bot asks, folds once that is answered, and opens for the next question", async () => {
    const ada = chat();
    await ada.open();
    expect([ada.isOpen(), ada.word()]).toEqual([false, "Working"]);
    await ada.tell({ bo: "Which bed?" });
    expect([ada.isOpen(), ada.asks(), ada.word()]).toEqual([true, true, "Waiting for you"]);
    await ada.tell({});
    expect([ada.isOpen(), ada.asks(), ada.word()]).toEqual([false, false, "Working"]);
    await ada.tell({ bo: "Which row?" });
    expect([ada.isOpen(), ada.asks()]).toEqual([true, true]);
  });

  it("#4324: once the person folded it, it stays folded, for the next question and after leaving the chat too", async () => {
    const ada = chat();
    await ada.open();
    await ada.tell({ bo: "Which bed?" });
    await ada.click();
    expect([ada.isOpen(), ada.asks(), ada.word()]).toEqual([false, false, "Waiting for you"]);
    await ada.tell({});
    await ada.tell({ bo: "Which row?" });
    expect([ada.isOpen(), ada.word()]).toEqual([false, "Waiting for you"]);
    await ada.leave();
    await ada.open();
    expect(ada.isOpen()).toBe(false);
  });

  it("#4324: once the person opened it, it stays open after the answer", async () => {
    const ada = chat();
    await ada.open();
    await ada.click();
    expect(ada.isOpen()).toBe(true);
    await ada.tell({ bo: "Which bed?" });
    expect(ada.asks()).toBe(true);
    await ada.tell({});
    expect([ada.isOpen(), ada.asks()]).toEqual([true, false]);
  });

  it("#4324: a chat opened while the bot waits shows the card open from the start, and each card is its own", async () => {
    const ada = chat({ bo: "Which bed?", cy: "Which can?" });
    await ada.open();
    expect([ada.isOpen("bo"), ada.isOpen("cy")]).toEqual([true, true]);
    await ada.click("bo");
    expect([ada.isOpen("bo"), ada.isOpen("cy")]).toEqual([false, true]);
    await ada.tell({ bo: "Which bed?" });
    expect([ada.isOpen("bo"), ada.isOpen("cy")]).toEqual([false, false]);
  });

  it("#4324: opening leaves the focus where it is, and folding with it inside gives it to the card's line", async () => {
    const ada = chat();
    await ada.open();
    const field = {};
    focus(field);
    await ada.tell({ bo: "Which bed?" });
    expect(focused()).toBe(field);
    await ada.tell({});
    expect(focused()).toBe(field);
    for (const inside of [ada.answer, ada.openIn]) {
      await ada.tell({ bo: "Which bed?" });
      focus(inside);
      await ada.tell({});
      expect([ada.isOpen(), focused() === ada.line]).toEqual([false, true]);
    }
  });

  it("#4324: a request that outlived its run can still be answered, and only then does the card say how the run ended", async () => {
    const ada = chat();
    await ada.open();
    await ada.tell({ bo: "Which bed?", ended: true });
    expect([ada.isOpen(), ada.asks(), ada.word()]).toEqual([true, true, "Waiting for you"]);
    await ada.tell({ ended: true });
    expect([ada.isOpen(), ada.asks(), ada.word()]).toEqual([false, false, "Failed"]);
  });

  it("#4324: when the bot's task can't be loaded, the card says it needs the person and opens that task", async () => {
    const ada = chat({ bo: "Which bed?", unread: true });
    await ada.open();
    const says = (className: string) =>
      ada.card("bo").findAll((node) => node.props.className === className);
    expect(says("exchange-note").map((node) => node.props.children)).toEqual([
      "Bo needs your approval.",
    ]);
    expect(says("button").map((node) => node.props.children)).toEqual(["Open in Bo"]);
  });
});
