// Two windows on one engine. The question outlives the row that opened it.
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { keepWords, keptDraft, keptWords, readDraft, writeDraft } from "../src/kept-drafts.ts";
import {
  act,
  byClass,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  textOf,
  waitUntil,
  type Instance,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: ReactNode) => createElement("portal", null, children),
}));

setUpRailWorld();

const press = (node: Instance) =>
  act(() => {
    (node.props.onClick as () => void)();
  });

it("#5911: Delete in Settled asks again and keeps the draft after new work elsewhere", async () => {
  storage.clear();
  const { address } = await engine([
    [{ type: "ask", id: "q", kind: "question", prompt: "Which one?" }],
  ]);
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  const here = stamp(me.client);
  await me.apply({ type: "archiveTask", key, stamp: here, stop: false });
  const other = await me.apply({ type: "newTask", botId, label: "Other" });
  const writer = await peer(address);
  await until(writer.client, (state) => state.bots.some((each) => each.id === botId));
  const tree = await drawRail(me);
  await pressBot(tree, botId);
  const find = (id: string) => tree.root.findAllByProps({ "data-testid": id })[0];
  const dialog = () => find("rail-dialog");
  const confirm = () => dialog()!.findAllByProps({ "data-role": "confirm" })[0]!;
  const done = () => !dialog() || !confirm().props.disabled;
  const row = () => me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
  const draft = `engine:${here.gatewayId}|${key}`;
  const elsewhere = `engine:${here.gatewayId}|${other.key}`;
  const answer = `${draft}|q|question`;
  writeDraft(draft, "Unsent");
  writeDraft(elsewhere, "Keep this");
  try {
    await press(byClass(tree.root, "task task-more archived-toggle")[0]!);
    await waitUntil(() => !!find("archived-task"), "the settled row");
    await act(() => {
      (find("archived-task")!.props.onContextMenu as (event: unknown) => void)({
        preventDefault() {},
        detail: 0,
        currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 20 }) },
      });
    });
    const items = tree.root.findAllByProps({ role: "menuitem" });
    await press(items.find((item) => textOf(item) === "Delete…")!);
    await waitUntil(done, "the first Delete question to be ready");
    expect(textOf(dialog()!)).not.toContain("Its run is stopped first.");

    await act(async () => {
      await writer.apply({ type: "restoreTask", key, stamp: stamp(writer.client) });
      await writer.apply({ type: "openSession", key });
      await writer.apply({
        type: "sendMessage",
        key,
        mode: "auto",
        text: "New",
        attachmentIds: [],
      });
      await until(me.client, () => row()?.status === "waiting");
    });
    keepWords(answer, "The first one");
    await press(confirm());
    await waitUntil(done, "the first Delete to be answered");
    expect(row()?.status).toBe("waiting");
    expect(readDraft(draft)).toBe("Unsent");
    expect(keptDraft(draft)).toBe("Unsent");
    expect(keptWords(answer)).toBe("The first one");
    expect(textOf(dialog()!.findAllByProps({ id: "rail-dialog-body" })[0]!)).toMatch(
      /^This chat has new messages\..*Its run is stopped first\.$/,
    );

    await press(confirm());
    await waitUntil(() => !dialog(), "the new decision to delete the chat");
    expect(row()).toBeUndefined();
    expect(readDraft(draft)).toBe("");
    expect(keptDraft(draft)).toBe("");
    expect(keptWords(answer)).toBe("");
    expect(keptDraft(elsewhere)).toBe("Keep this");
    const sent = me.sockets.flatMap(({ sent }) => sent).filter((f) => f.kind === "task.delete");
    expect(sent).toHaveLength(2);
    for (const frame of sent)
      expect(frame.payload).toEqual({ taskId: key, ifRevision: expect.any(String) });
    expect(sent[0]!.payload).not.toEqual(sent[1]!.payload);
  } finally {
    writeDraft(draft, "");
    writeDraft(elsewhere, "");
    keepWords(answer, "");
    await act(() => tree.unmount());
  }
});
