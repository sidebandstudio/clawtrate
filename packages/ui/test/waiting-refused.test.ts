// A waiting message's buttons, when the engine refuses the press: the person reads why (#7252).
import {
  bridgeError,
  emptyActivity,
  HostReplyLost,
  type BridgeCommand,
  type ClawtrateBridge,
  type OutgoingMessage,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { OutgoingBubble } from "../src/LiveTurn.tsx";
import { MessageProvider, ThreadView } from "../src/Messages.tsx";
import { PRESS_UNANSWERED } from "../src/press-unanswered.ts";
import { act, create, drawnText, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const waiting = (extra: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  ...{ id: "m-1", text: "Water the beds too.", mode: "queue", status: "queued", runId: null },
  ...{ messageSeq: null, leftAt: null, createdAt: 1, error: null, attachments: [] },
  ...extra,
});

/** The chat whose first message `message` answers in a thread. */
const threadOf = (message: OutgoingMessage) =>
  ({
    ...emptyActivity,
    ...{ sessionKey: "garden", status: "ready", outbox: [message] },
    items: [
      {
        ...{ id: "m-0", messageId: "m-0", role: "assistant", timestamp: 1 },
        blocks: [{ kind: "text", text: "The beds are dry." }],
      },
    ],
  }) as unknown as Transcript;

/** The message drawn with its buttons, each press answered with `error`. */
async function drawn(
  message: OutgoingMessage,
  error: Error,
  where: "shelf" | "chat" | "thread" = "shelf",
) {
  const sent: BridgeCommand[] = [];
  const onNotice = vi.fn();
  const bridge = {
    getState: () => ({}),
    subscribe: () => () => {},
    send: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.reject(error);
    },
  } as unknown as ClawtrateBridge;
  const taskKey = "garden";
  const none = () => {};
  const row =
    where === "chat"
      ? createElement(OutgoingBubble, { message, taskKey, connected: false })
      : where === "thread"
        ? createElement(MessageProvider, {
            env: {
              ...{ taskKey, transcript: threadOf(message), botName: "Sol", canOperate: true },
              ...{ connected: true, openThread: none, announce: none },
            },
            children: createElement(ThreadView, { draftKey: "t", messageId: "m-0", onClose: none }),
          })
        : createElement(ShelfRow, {
            ...{ message, taskKey, stopping: false, asking: false, steers: true, engine: true },
            act: (action) => void action(),
            onTakenBack: () => {},
            onNotice,
          });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: row }));
  });
  return {
    sent,
    onNotice,
    words: () => drawnText(tree.root),
    press: (name: string) =>
      act(async () => {
        const [button] = tree.root.findAll(
          (node) => node.type === "button" && textOf(node) === name,
        );
        (button!.props.onClick as () => void)();
      }),
  };
}

it.each([
  ["Tell it now", "sendQueuedNow", "Couldn't tell it now."],
  ["Cancel", "cancelQueued", "Couldn't cancel this message."],
])("#7252: %s on a waiting message says why the engine refused it", async (name, type, title) => {
  const reason = "The running turn can't take a message now. This one waits for it.";
  const at = await drawn(waiting(), new Error(reason));
  await at.press(name);
  expect(at.sent).toEqual([{ type, key: "garden", messageId: "m-1" }]);
  expect(at.onNotice.mock.calls).toEqual([[{ title, reason }]]);
});

it("#7252: Take back on a message on its way says why it wasn't taken back, on the shelf and in the chat", async () => {
  const going = { onItsWay: true, carried: "waiting" } as const;
  const error = new Error("That message is not waiting.");
  const title = "Couldn't take this message back.";
  const shelf = await drawn(waiting({ ...going, status: "held" }), error);
  await shelf.press("Take back");
  expect(shelf.onNotice.mock.calls).toEqual([[{ title, reason: error.message }]]);
  const chat = await drawn(waiting({ ...going, mode: "new", status: "sending" }), error, "chat");
  expect(chat.words()).not.toContain(title);
  await chat.press("Take back");
  expect(chat.words()).toContain(`${title} ${error.message}`);
});

/** What crosses to the page of a send whose end the client couldn't find out: its words and kind. */
const kindOnly = bridgeError(
  ...(["It may have arrived.", undefined, undefined, undefined, undefined, "send-unsure"] as const),
);

it.each([
  [
    "as the engine's client names it",
    Object.assign(new Error("Lost."), { name: "OutcomeUnknownError" }),
  ],
  [
    "by its words alone, as the preview's host passes it",
    new Error("The engine didn't confirm it."),
  ],
  ["with the window's host", new HostReplyLost()],
  ["by its kind alone, as a message sent again comes back", kindOnly],
])(
  "#7252: a press whose answer was lost, %s, may have been done, and is never called failed",
  async (_, lost) => {
    for (const name of ["Tell it now", "Cancel"]) {
      const shelf = await drawn(waiting(), lost);
      await shelf.press(name);
      expect(shelf.onNotice.mock.calls, name).toEqual([[PRESS_UNANSWERED]]);
    }
    const failed = await drawn(waiting({ mode: "new", status: "failed" }), lost, "chat");
    await failed.press("Resend");
    expect(failed.words()).toContain(`${PRESS_UNANSWERED.title} ${PRESS_UNANSWERED.reason}`);
    expect(failed.words()).not.toContain("Couldn't send this message.");
  },
);

it("#7252: a refused Cancel in a reply thread says that alone, not that a reply couldn't be sent", async () => {
  const error = new Error("That message is not waiting.");
  const at = await drawn(waiting({ replyToId: "m-0" }), error, "thread");
  await at.press("Cancel");
  expect(at.words()).toContain(`Couldn't cancel this message. ${error.message}`);
  expect(at.words()).not.toContain("Couldn't send this reply");
});
