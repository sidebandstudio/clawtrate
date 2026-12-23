// Who last changed each part of a bot, as its Settings read it from the engine (#3617): an engine
// from before answers nothing, and then nothing is said. Every name is made up.
import { initialState, type BotChange, type ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import type { ShownChanges } from "../src/bots/use-changes.ts";

type Renderer = { unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { useBotChanges } = await import("../src/bots/use-changes.ts");

/** What the bot's page is given to show, once `answer` came. */
async function shown(answer: () => Promise<BotChange[]>): Promise<ShownChanges> {
  bridge = { invoke: answer } as unknown as ClawtrateBridge;
  const connection = { ...initialState.connection, status: "connected", engine: true } as const;
  let given!: ShownChanges;
  const Page = () => {
    given = useBotChanges("otto", connection, true, Date.now(), "");
    return null;
  };
  let view!: Renderer;
  await act(async () => {
    view = create(createElement(Page));
  });
  await act(() => view.unmount());
  return given;
}

it("#3617: with an engine that keeps no changes, a bot's Settings say nothing of them", async () => {
  const changes = await shown(() => Promise.reject(new Error("Unknown request.")));
  expect(changes.by("instructions")).toBeNull();
  expect(changes.by(["rules", "allowed"])).toBeNull();
  expect(changes.gone("skill", [])).toEqual([]);
});

it("#3617: the Rules row names the newer of a change to the rules and one to what a bot may do without asking", async () => {
  const at = Date.now();
  const rules: BotChange = { what: "rules", at, by: { name: "Kit" } };
  const allowed: BotChange = { what: "allowed", at, by: { name: "Theo" } };
  const row = async (...newestFirst: BotChange[]) =>
    (await shown(() => Promise.resolve(newestFirst))).by(["rules", "allowed"]);
  expect(await row(rules, allowed)).toBe("Changed by Kit, today");
  expect(await row(allowed, rules)).toBe("Changed by Theo, today");
});
