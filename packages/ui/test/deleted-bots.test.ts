// The notice of the bots others deleted (#3617): the owner is told once, when they can see it. Every
// name is made up.
import { initialState, type ClawtrateBridge, type DeletedBot } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

type Renderer = { update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const window = { front: true };
let bridge: ClawtrateBridge;
const state = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", engine: true },
};
vi.mock("../src/window-front.ts", () => ({ useWindowInFront: () => window.front }));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));
const { useDeletedNotice } = await import("../src/bots/DeletedBots.tsx");

it("#3617: the owner is told of a deleted bot once, when the app is in front and says nothing else", async () => {
  const bots: DeletedBot[] = [
    { id: 7, name: "Otto", at: Date.now(), forGood: true, by: "Kit" },
    { id: 6, name: "Ada", at: Date.now(), forGood: true, by: "Kit", told: true },
  ];
  const said: number[][] = [];
  const invoke = async (command: { type: string; ids?: number[] }) =>
    command.type === "deletedBotsSaid" ? void said.push(command.ids!) : { bots };
  bridge = { invoke } as unknown as ClawtrateBridge;
  const notices: string[] = [];
  const tell = ({ text }: { text: string }) => void notices.push(text);
  const Notice = ({ free }: { free: boolean }) => (useDeletedNotice(free, tell), null);
  let view!: Renderer;
  onTestFinished(() => act(() => view.unmount()));
  const draw = (free: boolean, front: boolean) =>
    act(async () => {
      window.front = front;
      if (view) view.update(createElement(Notice, { free }));
      else view = create(createElement(Notice, { free }));
    });

  await draw(true, false);
  await draw(false, true);
  expect([notices, said]).toEqual([[], []]);
  await draw(true, true);
  expect(notices).toEqual([expect.stringMatching(/^Kit deleted Otto for good today at /)]);
  expect(said).toEqual([[7]]);
  await draw(true, false);
  await draw(true, true);
  expect(notices).toHaveLength(1);
  expect(said).toHaveLength(1);
});
