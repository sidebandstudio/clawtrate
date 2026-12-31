// The keys of an input method in a reply thread: its suggestion's, never the thread's (#7272). The
// real thread on a stand-in for the host. Every text is invented.
import { initialState, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { MessageProvider, ThreadView } from "../src/Messages.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();

const none = () => {};
const RECORD = applyEvents(
  fromSnapshot({
    ...{ t: "task.snapshot", taskId: "t1", sequence: 0, earlier: false },
    task: { id: "t1", botId: "ada", title: "Beds", status: "idle", waitingFor: null },
    ...{ messages: [], turns: [], items: [], requests: [] },
  } as never),
  [
    {
      ...{ sequence: 1, eventId: "e1", commandId: "c1", taskId: "t1", occurredAt: 1 },
      kind: "message.sent",
      payload: { messageId: "m1", role: "person", text: "Which bed?", ordinal: 1 },
    },
  ] as never,
);

it("#7272: Escape and Return an input method takes leave a reply thread open and send nothing", async () => {
  const sent: string[] = [];
  let closes = 0;
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "sendMessage") sent.push(command.text);
    return { messageId: "m2" };
  };
  const state = { ...initialState, tasksByBot: {} };
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke, send: invoke },
  } as unknown as ClawtrateBridge;
  const env = {
    ...{ taskKey: "t1", transcript: transcriptOf("t1", RECORD, 50), botName: "Ada" },
    ...{ canOperate: true, connected: true, openThread: none, announce: none },
  };
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(MessageProvider, {
            env,
            children: createElement(ThreadView, {
              ...{ draftKey: "thread-composition", messageId: "m1" },
              onClose: () => void (closes += 1),
            }),
          } as unknown as ComponentProps<typeof MessageProvider>),
        }),
      )),
  );
  const named = (id: string) => tree.root.findAllByProps({ "data-testid": id })[0]!.props;
  /** A key in the field, which goes on up to the thread as the page's own do. */
  const press = (key: string, isComposing: boolean, keyCode: number) =>
    act(async () => {
      let stopped = false;
      const event = {
        ...{ key, keyCode, shiftKey: false, repeat: false, nativeEvent: { isComposing, keyCode } },
        ...{ preventDefault: none, stopPropagation: () => (stopped = true) },
      };
      (named("thread-input").onKeyDown as (event: unknown) => void)(event);
      if (!stopped) (named("thread").onKeyDown as (event: unknown) => void)(event);
      await Promise.resolve();
    });
  await act(() =>
    (named("thread-input").onChange as (event: unknown) => void)({
      target: { value: "みどり" },
    }),
  );
  // As the browser marks a key while it composes, and as Safari marks the one that ends it.
  for (const [isComposing, code] of [
    [true, 27],
    [false, 229],
  ] as const) {
    await press("Escape", isComposing, code);
    await press("Enter", isComposing, code === 27 ? 13 : 229);
  }
  expect([closes, sent, named("thread-input").value]).toEqual([0, [], "みどり"]);
  await press("Enter", false, 13);
  expect(sent).toEqual(["みどり"]);
  await press("Escape", false, 27);
  expect(closes).toBe(1);
  await act(() => tree.unmount());
});
