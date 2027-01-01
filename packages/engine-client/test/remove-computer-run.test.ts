// Remove for a computer that runs the bots, on a real engine in this process with a second computer
// joined to it, both with scripted agents: what the sheet says follows the runs the engine has
// there, Cancel leaves them going, and Remove ends them. Every name is made up.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import type { ScriptStep } from "@clawtrate/agents";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { WorkRemoveSheet } from "../../ui/src/setup/WorkMachines.tsx";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";
import { otherComputer, SIGNED_IN } from "./other-computer.ts";

vi.mock("../../ui/src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", null, children),
  };
});

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Instance; unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};
beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("document", { activeElement: null });
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** Remove's sheet for `machineId` in this person's app, over what its engine sends. */
async function sheet({ client, apply }: Peer, machineId: string) {
  const sent: BridgeCommand[] = [];
  const over = { removed: vi.fn(), closed: vi.fn() };
  const bridge = {
    getState: () => client.state,
    subscribe: (listener: () => void) =>
      // Never waits: a frame can come while another change is still being drawn.
      client.store.subscribe(() => void act(() => listener())),
    invoke(command: BridgeCommand) {
      sent.push(command);
      return apply(command);
    },
  } as unknown as ClawtrateBridge;
  const machine = client.state.workMachines!.find((each) => each.id === machineId)!;
  let drawn!: ReturnType<typeof create>;
  await act(() => {
    drawn = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(WorkRemoveSheet, {
          ...{ machine, home: "this Mac", onRemoved: over.removed, onClose: over.closed },
        }),
      }),
    );
  });
  const button = (label: string) =>
    drawn.root.findAll((node) => node.type === "button" && textOf(node) === label)[0]!;
  return {
    ...over,
    sent,
    warning: () => {
      const [line] = drawn.root.findAll((node) => node.props.id === "work-remove-run");
      return line && textOf(line);
    },
    press: (label: string) => act(async () => (button(label).props.onClick as () => void)()),
    close: () => act(() => drawn.unmount()),
  };
}

const HELD: ScriptStep[] = [
  { type: "ask", id: "q1", kind: "question", prompt: "Which bed?" },
  { type: "say", pieces: ["Watered."] },
];
const interrupts = (bots: string, many = false) =>
  `${bots} ${many ? "have runs" : "has a run"} in progress on Old mill. Removing that computer can interrupt ${many ? "them" : "it"}.`;

it("#6469: Remove names the bots with a run on that computer as the engine has them, Cancel leaves the run to finish, and Remove ends one", async () => {
  const e = await engine([HELD], { remoteTurns: true, look: SIGNED_IN });
  const me = await peer(e.address);
  await connected(me.client);
  // Two computers run bots, and a third only opens the app.
  const mill = await otherComputer(e, me, [HELD, HELD]);
  const barn = await otherComputer(e, me, [HELD], "Barn");
  const { code } = (await me.client.call("device.code.create", {})) as { code: string };
  const viewer = await peer(e.address, { pair: { code, name: "Office" } });
  await connected(viewer.client);

  const task = async (name: string, move?: (botId: string) => Promise<unknown>) => {
    const botId = await bot(me, name);
    await move?.(botId);
    const { key } = await me.apply({ type: "newTask", botId, label: "Beds" });
    await me.apply({ type: "openSession", key });
    const now = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
    return {
      now,
      turns: () => me.client.record(key)!.turns,
      /** It starts, and its question holds it. */
      async start() {
        const text = "Water them";
        await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
        await until(me.client, () => now()?.asking?.live);
      },
      async answer() {
        const { requestId: questionId } = now()!.asking!;
        const answers = { answer: ["Bed 3"] };
        await me.apply({ type: "answerQuestion", key, questionId, answers });
        await until(me.client, () => now()?.status === "done" || now()?.status === "idle");
      },
    };
  };
  const wren = await task("Wren", mill.move);
  const moss = await task("Moss", mill.move);
  const fern = await task("Fern", barn.move);
  const reed = await task("Reed");

  // Runs on this engine's own computer and on the other one are no reason to warn.
  await reed.start();
  await fern.start();
  expect(reed.now()!.runningOn).toBeNull();
  expect(fern.now()!.runningOn).toBe(barn.machineId);
  const first = await sheet(me, mill.machineId);
  expect(first.warning()).toBeUndefined();

  // What it says follows the runs while it is open.
  await wren.start();
  expect(wren.now()!.runningOn).toBe(mill.machineId);
  await vi.waitFor(() => expect(first.warning()).toBe(interrupts("Wren")));
  await moss.start();
  await vi.waitFor(() => expect(first.warning()).toBe(interrupts("Moss and Wren", true)));
  await moss.answer();
  await vi.waitFor(() => expect(first.warning()).toBe(interrupts("Wren")));

  // The computer that only opens the app is told the same, in its own time, and is none a run is on.
  const theirs = await sheet(viewer, mill.machineId);
  await vi.waitFor(() => expect(theirs.warning()).toBe(interrupts("Wren")));
  await theirs.close();
  expect(viewer.client.state.workMachines!.map(({ name }) => name).toSorted()).toEqual([
    "Barn",
    "Old mill",
  ]);

  // Cancel: the same run goes on there, and finishes.
  const [run] = wren.turns();
  await first.press("Cancel");
  expect(first.closed).toHaveBeenCalledOnce();
  expect(first.sent).toEqual([]);
  await first.close();
  expect(wren.turns()).toEqual([run]);
  await wren.answer();
  expect(wren.turns()).toMatchObject([{ id: run!.id, status: "finished" }]);

  // The next one there is ended by Remove, as it said. The others go on.
  await wren.start();
  const second = await sheet(me, mill.machineId);
  expect(second.warning()).toBe(interrupts("Wren"));
  await second.press("Remove");
  await vi.waitFor(() => expect(second.removed).toHaveBeenCalledOnce());
  expect(second.sent).toEqual([{ type: "workMachineRemove", machineId: mill.machineId }]);
  await until(me.client, () => wren.turns()[1]?.status === "failed");
  await until(me.client, () => wren.now()?.runningOn === undefined);
  await second.close();
  expect(reed.now()).toMatchObject({ status: "waiting", runningOn: null });
  expect(fern.now()).toMatchObject({ status: "waiting", runningOn: barn.machineId });
}, 30_000);
