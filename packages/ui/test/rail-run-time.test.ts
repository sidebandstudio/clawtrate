// How long a working task has run, in the sidebar, from what a real engine says of its run.
import { expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { act, drawRail, pressBot, setUpRailWorld, waitUntil } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: ReactNode) => createElement("portal", null, children),
}));
setUpRailWorld();

it("#9378: a working task in the sidebar says how long it has run", async () => {
  const go = Promise.withResolvers<void>();
  const { address } = await engine(
    [
      [
        { type: "say", pieces: ["On it."] },
        { type: "pause", ms: 1 },
      ],
    ],
    { agent: { clock: { sleep: () => go.promise } } },
  );
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Water the beds" });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({ type: "sendMessage", key, text: "Go", mode: "auto", attachmentIds: [] });
  const task = await until(me.client, (state) =>
    state.tasksByBot[botId]?.find((each) => each.key === key && each.status === "running"),
  );
  // The engine said when its run began.
  expect(task.running?.startedAt).toBeTypeOf("number");
  const tree = await drawRail(me);
  const row = () =>
    tree.root.findAll((n) => n.type === "button" && n.props["data-testid"] === "task")[0];
  await act(async () => {});
  if (!row()) await pressBot(tree, botId);
  await waitUntil(() => row() !== undefined, "the task's row");
  const glyphs = row()!.findAll((n) => n.props["data-state"] === "working");
  expect(glyphs.length, "the row shows it works").toBeGreaterThan(0);
  const times = row()!.findAll((n) => n.type === "time");
  go.resolve();
  expect(times.length, "the row says how long").toBe(1);
});
