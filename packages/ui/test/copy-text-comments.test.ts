// More, Copy text on the person's own message that answers a passage with a comment.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { MessageProvider, MessageUnit, messageOf } from "../src/Messages.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

const copied = vi.hoisted((): string[] => []);
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/clipboard.ts", async (actual) => ({
  ...(await actual<object>()),
  copyText: async (text: string) => (copied.push(text), "copied"),
}));
setUpRailWorld();

/** Sends `text` with a comment on the bot's words, then presses More, Copy text on it. */
async function copyOf(text: string, comment?: string) {
  const { address } = await engine([
    [{ type: "say", pieces: ["Again again."] }],
    [{ type: "say", pieces: ["Done."] }],
  ]);
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Start", label: null });
  const answer = await until(me.client, (state) =>
    state.transcripts[key]?.items.find((item) => item.role === "assistant"),
  );
  const quotes = comment !== undefined && [
    { messageId: answer.messageId!, at: 6, text: "again", comment },
  ];
  const { messageId } = await me.apply({
    ...{ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] },
    ...(quotes && { quotes }),
  } as Parameters<typeof me.apply>[0] & { type: "sendMessage" });
  await until(me.client, (state) =>
    state.transcripts[key]?.items.find((each) => each.messageId === messageId),
  );
  const transcript = me.client.state.transcripts[key]!;
  const said: string[] = [];
  const env = {
    ...{ taskKey: key, botName: "Ada", transcript, canOperate: true, connected: true },
    openThread() {},
    announce: (words: string) => void said.push(words),
  };
  let tree!: Renderer;
  const unit = createElement(MessageUnit, {
    message: messageOf(transcript, messageId!),
    children: "Mine",
  });
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(me),
        children: createElement(MessageProvider, { env, children: unit } as never),
      }),
    );
  });
  const button = tree.root.findAll(
    (node) => node.type === "button" && String(node.props["aria-label"]).startsWith("More for"),
  )[0]!;
  const currentTarget = { getBoundingClientRect: () => ({}), isConnected: true, focus() {} };
  await act(() => (button.props.onClick as (event: unknown) => void)({ currentTarget }));
  const entries = tree.root.findAll((node) => node.type === Menu)[0]!.props.entries as MenuEntry[];
  const entry = entries.find((each) => each.kind === "item" && each.label === "Copy text");
  copied.length = 0;
  if (entry?.kind === "item") await act(async () => entry.onSelect());
  await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  await act(() => tree.unmount());
  return { offered: entry !== undefined, copied: [...copied], said };
}

it("#9410: Copy text takes the comments of a message before its words", async () => {
  expect(await copyOf("Ship it.", "Keep this one.")).toEqual({
    offered: true,
    copied: ["Keep this one.\n\nShip it."],
    said: ["Copied text"],
  });
});

it("#9410: Copy text on a message of comments alone takes them", async () => {
  expect(await copyOf("", "Keep this one.")).toMatchObject({ copied: ["Keep this one."] });
});

it("#9410: a message with a passage and no text of its own offers no Copy text", async () => {
  expect(await copyOf("", "")).toEqual({ offered: false, copied: [], said: [] });
});
