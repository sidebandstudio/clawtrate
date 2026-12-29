// A waiting message's buttons, when the engine refuses the press: the person reads why (#7252).
import type { BridgeCommand, ClawtrateBridge, OutgoingMessage } from "@clawtrate/core";
import { HostReplyLost } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { OutgoingBubble } from "../src/LiveTurn.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const waiting = (extra: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  ...{ id: "m-1", text: "Water the beds too.", mode: "queue", status: "queued", runId: null },
  ...{ messageSeq: null, leftAt: null, createdAt: 1, error: null, attachments: [] },
  ...extra,
});

/** The message drawn with its buttons, each press answered with `error`. */
async function drawn(message: OutgoingMessage, error: Error, where: "shelf" | "chat" = "shelf") {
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
  const row =
    where === "chat"
      ? createElement(OutgoingBubble, { message, taskKey, connected: false })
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
    words: () => textOf(tree.root),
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

it("#7252: a press whose answer was lost with the window's host isn't called refused", async () => {
  const at = await drawn(waiting(), new HostReplyLost());
  await at.press("Cancel");
  expect(at.onNotice).not.toHaveBeenCalled();
});
