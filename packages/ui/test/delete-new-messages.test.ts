// The question before a chat or a bot is deleted, while someone writes there from another device:
// it comes again and says so, and nothing is deleted (#5911). The real sidebar and the real Delete
// bot… dialog over a real engine in this process.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { DeleteBot } from "../src/bots/DeleteBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  act,
  bridgeFor,
  create,
  drawRail,
  pressBot,
  setUpRailWorld,
  taskBlock,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));
// A native <dialog> is a browser's own: here only what it holds.
vi.mock("../src/bots/Dialog.tsx", async (original) => ({
  ...(await original<object>()),
  Dialog: ({ children }: { children: unknown }) => createElement("dialog", {}, children as never),
}));
setUpRailWorld();

/** Otto with a chat, "Beds", answered once, and another device that writes in it. */
async function beds() {
  const { address } = await engine([
    [{ type: "say", pieces: ["Four."] }],
    [{ type: "say", pieces: ["Five."] }],
  ]);
  const me = await peer(address);
  const other = await peer(address);
  const botId = await bot(me, "Otto");
  const { key } = await me.apply({ type: "createTask", botId, text: "Beds?", label: "Beds" });
  const task = (who: Peer) => who.client.state.tasksByBot[botId]?.find((each) => each.key === key);
  const saw = (who: Peer, text: string) =>
    until(who.client, () => task(who)?.preview === text && task(who)?.status === "done");
  await saw(me, "Four.");
  const write = async () => {
    await other.apply({ type: "openSession", key });
    const text = "And the wall?";
    await other.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await act(() => saw(me, "Five.").then(() => {}));
  };
  /** The other device names the chat anew. */
  const rename = async (label: string) => {
    await other.apply({ type: "renameTask", key, label, stamp: stamp(other.client) });
    await act(() => until(me.client, () => task(me)?.title === label).then(() => {}));
  };
  return { me, botId, key, task: () => task(me), write, rename };
}

const button = (tree: Renderer, label: string) =>
  tree.root.findAll((node) => node.type === "button" && textOf(node) === label)[0];
/** `detail`: how many clicks came one upon the other, as a browser counts them; 0 from the keyboard. */
const press = (tree: Renderer, label: string, detail = 1) =>
  act(async () => (button(tree, label)!.props.onClick as (event: unknown) => void)({ detail }));

/** Otto's chat, and the question before its delete, asked from its row's menu. */
async function asked() {
  const s = await beds();
  /** What the question puts the keyboard on, each time it does. */
  const focused: string[] = [];
  const createNodeMock = ({ props }: Instance) =>
    props.role === "dialog"
      ? {
          querySelector: (of: string) =>
            of.includes("cancel") ? { focus: () => focused.push("Cancel") } : null,
        }
      : null;
  const tree = await drawRail(s.me, {}, { createNodeMock });
  await pressBot(tree, s.botId);
  const row = () =>
    taskBlock(tree)?.findAllByProps({ "data-testid": "task", "data-key": s.key })[0];
  await waitUntil(() => row() !== undefined, "the chat's row");
  const rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  const at = {
    currentTarget: { getBoundingClientRect: () => rect, closest: () => null },
    ...{ clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} },
  };
  await act(async () => (row()!.props.onContextMenu as (event: unknown) => void)(at));
  const [item] = tree.root.findAll(
    (node) => node.type === "button" && textOf(node).startsWith("Delete…"),
  );
  await act(async () => (item!.props.onClick as (event: unknown) => void)(at));
  const question = () => tree.root.findAllByProps({ "data-testid": "rail-dialog" })[0];
  await waitUntil(() => question() !== undefined, "the question");
  const said = () => question()?.findAllByProps({ role: "alert" }).map(textOf);
  const refused = () => waitUntil(() => said()?.length !== 0, "the answer");
  return { ...s, tree, focused, question, said, refused };
}

it("#5911: the question before a chat's delete comes again with its new messages and its name now, and then deletes it", async () => {
  const s = await asked();
  await s.write();
  await s.rename("Garden");
  await press(s.tree, "Delete");
  await s.refused();
  expect(s.said()).toEqual(["This chat has new messages."]);
  expect(textOf(s.question()!)).toContain("Delete “Garden”?");
  expect(s.task()?.preview).toBe("Five.");

  await press(s.tree, "Delete");
  await waitUntil(() => s.question() === undefined, "the question to go");
  expect(s.task()).toBeUndefined();
});

it("#5911: a double-click on Delete never deletes what came between its two clicks", async () => {
  const s = await asked();
  await s.write();
  await press(s.tree, "Delete", 1);
  await s.refused();
  await press(s.tree, "Delete", 2);
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(s.said()).toEqual(["This chat has new messages."]);
  expect(s.task()?.preview).toBe("Five.");
});

it("#5911: a held Enter never answers the question that came again, which starts on Cancel", async () => {
  const s = await asked();
  await s.write();
  expect(s.focused).toEqual(["Cancel"]);
  await press(s.tree, "Delete", 0);
  await s.refused();
  expect(s.focused).toEqual(["Cancel", "Cancel"]);
  // The browser presses the button under a held Enter again and again, unless that is prevented.
  let prevented = 0;
  const held = {
    ...{ key: "Enter", repeat: true, keyCode: 13, nativeEvent: { isComposing: false } },
    ...{ target: { tagName: "BUTTON" }, preventDefault: () => (prevented += 1) },
  };
  await act(async () => (s.question()!.props.onKeyDown as (event: unknown) => void)(held));
  expect(prevented).toBe(1);
  expect(s.said()).toEqual(["This chat has new messages."]);
  expect(s.task()?.preview).toBe("Five.");
});

it("#5911: the question before a bot's delete comes again with its new messages, and then deletes it", async () => {
  const s = await beds();
  const closed: unknown[][] = [];
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(s.me),
        children: createElement(DeleteBot, {
          bot: { id: s.botId, name: "Otto", isDefault: false },
          connection: s.me.client.state.connection,
          onClose: (...args) => void closed.push(args),
        }),
      }),
      { createNodeMock: () => ({ focus() {}, querySelector: () => null }) },
    );
  });
  const byId = (testId: string) => tree.root.findAllByProps({ "data-testid": testId })[0];
  const type = async () => {
    await waitUntil(() => byId("delete-type")?.props.disabled === false, "the field");
    await act(async () =>
      (byId("delete-type")!.props.onChange as (event: unknown) => void)({
        target: { value: "Otto" },
      }),
    );
  };
  await type();
  await s.write();
  await press(tree, "Delete Otto");
  await waitUntil(() => byId("delete-note") !== undefined || closed.length > 0, "the answer");
  expect(
    byId("delete-note")
      ?.findAll((node) => node.type === "p")
      .map(textOf),
  ).toEqual(["This bot has new messages."]);
  expect(closed).toEqual([]);
  expect(s.me.client.bot(s.botId)?.status).toBe("ready");

  // Its name is typed again: Delete waits for it, so a double-click or a held Enter does nothing.
  expect(byId("delete-type")!.props.value).toBe("");
  expect(button(tree, "Delete Otto")!.props.disabled).toBe(true);
  await type();
  await press(tree, "Delete Otto");
  await waitUntil(() => closed.length > 0, "the bot to go");
  expect(closed[0]![0]).toBe(true);
  expect(s.me.client.state.bots).toEqual([]);
});
