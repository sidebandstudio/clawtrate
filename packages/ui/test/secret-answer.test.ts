// The answer to a question its program marks as a secret (#4124), typed in the message box: never in the
// browser's storage, through the real composer. No engine; the bridge is a stand-in.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { act, create, setUpRailWorld, storage } from "./rail-harness.ts";

setUpRailWorld();
const KEY = "made-up-gate-key";
const kept = () => [...storage.values()].join();
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

const event = (sequence: number, kind: string, payload: object) =>
  ({
    ...{ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
    ...{ kind, payload, occurredAt: sequence },
  }) as never;
const empty = fromSnapshot({
  ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
  task: { id: "t1", botId: "ada", title: "Garden", status: "waiting", waitingFor: "question" },
  ...{ messages: [], turns: [], items: [], requests: [] },
} as never);
const asked = (secret: boolean) =>
  applyEvents(empty, [
    event(1, "message.sent", {
      ...{ messageId: "m1", role: "person", text: "Hi", ordinal: 1, startsTurn: "u1" },
    }),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
    event(3, "request.changed", {
      ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which key?" },
      ...{ options: [], status: "open", ...(secret && { secret }) },
    }),
  ]);
const elsewhere = event(4, "request.answered", {
  ...{ turnId: "u1", requestId: "q1", answer: { text: "Another one" } },
});

let boxes = 0;
/** One composer over the question of `record`, whose answer is refused once `refuse` is called. */
async function box(record: ReturnType<typeof asked>) {
  const on = { gatewayId: "e1", target: 1, connectedAt: 9 };
  const may = { status: "connected", engine: true, canAnswer: true, canOperate: true };
  const connection = { ...initialState.connection, ...on, ...may };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  let refuse = (_: Error) => {};
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
    invoke: ({ type }: { type: string }) =>
      type === "answerQuestion"
        ? new Promise((_, no) => (refuse = no))
        : Promise.resolve(type === "listArchived" ? { tasks: [], more: false } : null),
  } as unknown as ClawtrateBridge;
  const gateway = `engine:box-${++boxes}`;
  const none = () => {};
  const draw = (now: typeof record) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Composer, {
        ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "e1", taskKey: "t1" },
        ...{ transcript: transcriptOf("t1", now, 50), connected: true, canAnswer: true },
        ...{
          notesHost: {},
          notices: [],
          needsYou: null,
          limits: null,
          focusRef: { current: null },
        },
        ...{ onReview: none, onNotice: none, onDismissNotice: none, onClearNotices: none },
        onAnnounce: none,
      } as unknown as ComponentProps<typeof Composer>),
    });
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(draw(record))));
  type Field = { value: string; onChange(event: unknown): void; onKeyDown(event: unknown): void };
  const field = () =>
    tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!.props as unknown as Field;
  return {
    value: () => field().value,
    type: (value: string) =>
      act(() => field().onChange({ target: { value, selectionStart: value.length } })),
    async send() {
      const currentTarget = { selectionStart: 0, selectionEnd: 0, setSelectionRange: none };
      const at = { preventDefault: none, stopPropagation: none, currentTarget };
      await act(() => field().onKeyDown({ ...at, key: "Enter", nativeEvent: {} }));
      await settle();
    },
    show: (now: typeof record) => act(() => tree.update(draw(now))),
    async refuse() {
      refuse(new Error("That question is no longer open."));
      await settle();
    },
    end: () => act(() => tree.unmount()),
  };
}

it("#4124: a secret answer typed in the message box is never stored, nor when it is refused after its question went", async () => {
  for (const goes of [false, true]) {
    const record = asked(true);
    const on = await box(record);
    await on.type(KEY);
    expect(kept()).not.toContain(KEY);
    await on.send();
    expect(on.value()).toBe("");
    if (goes) await on.show(applyEvents(record, [elsewhere]));
    await on.refuse();
    expect(on.value()).toBe(KEY);
    expect(kept()).not.toContain(KEY);
    // The box holds part of it for as long as it isn't empty.
    await on.type(`${KEY}s`);
    expect(kept()).not.toContain(KEY);
    await on.type("");
    await on.end();
  }
});

it("#4124: the answer to any other question is there after a restart, also once it was refused", async () => {
  const on = await box(asked(false));
  await on.type("Coast path");
  expect(kept()).toContain("Coast path");
  await on.send();
  expect(kept()).not.toContain("Coast path");
  await on.refuse();
  expect(kept()).toContain("Coast path");
  await on.end();
});
