// Settings › Computer use's setup card while a task has a yes to the Mac of its own (#6671): its last
// step says what then happens in each chat. On a real engine with a scripted agent. The Mac and
// macOS's answers are stand-ins.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ComputerUsePage, computerUseWords as W } from "../src/settings/ComputerUsePage.tsx";
import { act, bridgeFor, create, setUpRailWorld, textOf, waitUntil } from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => void vi.unstubAllGlobals());

/** One look at the Mac a turn. No task here has more turns. */
const LOOKS = ["first", "second", "third"].map(
  (id) =>
    [{ type: "tool", id, tool: "computer", tell: true, input: { action: "screenshot" } }] as const,
);

it("#6671: with one task allowed, setup says so, that task alone goes ahead, and once it is removed every task asks", async () => {
  let pictures = 0;
  // Whether macOS gives Screen Recording: to the engine's Mac and to the page alike.
  let recording = true;
  const { address } = await engine(LOOKS, {
    computerHost: {
      async perform({ action }) {
        if (!recording) return { status: "recording" };
        if (action !== "screenshot") return { status: "ready" };
        pictures += 1;
        return { status: "picture", width: 160, height: 90, png: "AAAA" };
      },
      close() {},
    },
  });
  const me = await peer(address);
  const finch = await bot(me, "Finch");
  const lark = await bot(me, "Lark");
  const task = (key: string) =>
    Object.values(me.client.state.tasksByBot)
      .flat()
      .find((each) => each.key === key)!;
  const make = async (botId: string, label: string) =>
    (await me.apply({ type: "newTask", botId, label })).key;
  const invoice = await make(finch, "Check the invoice");
  const once = await make(finch, "Look once");
  const other = await make(lark, "Water the plants");
  /** The bot looks at the Mac there; whether it asked first, and then its yes, if it gets one. */
  const look = async (key: string, decision?: "allow-run" | "allow-once") => {
    const before = pictures;
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Look." });
    await until(
      me.client,
      () => pictures > before || task(key).asking?.action?.computer === "consent",
    );
    const asked = task(key).asking;
    if (asked && decision)
      await me.apply({
        ...{ type: "resolveApproval", key, approvalId: asked.requestId },
        ...{ decision, expiresInDays: null },
      } as BridgeCommand & { type: "resolveApproval" });
    if (!asked || decision)
      await until(me.client, () => pictures > before && task(key).status !== "running");
    return asked !== undefined;
  };
  expect(await look(invoice, "allow-once")).toBe(true);
  expect(await look(once, "allow-run")).toBe(true);

  recording = false;
  const comeBack = new Set<() => void>();
  vi.stubGlobal("window", {
    ...globalThis.window,
    addEventListener: (type: string, heard: () => void) =>
      void (type === "focus" && comeBack.add(heard)),
    removeEventListener() {},
  });
  const bridge = {
    ...bridgeFor(me),
    macPermissions: { read: async () => ({ recording, accessibility: true }), open() {} },
  } as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ComputerUsePage, { announce() {} }),
      }),
    );
  });
  const find = (testId: string) => tree.root.findAllByProps({ "data-testid": testId })[0]!;
  expect(textOf(find("computer-use-set-up"))).toBe(W.continueSetup);
  await act(async () => (find("computer-use-set-up").props.onClick as () => void)());
  const step = () =>
    find("computer-use-setup-bots")
      .findAll((node) => typeof node.type === "string")
      .map(textOf)
      .join("\n");
  // The yes for one run is over, so it is no exception.
  expect(step()).toContain(
    "Bots with their switch off ask in each run, except in 1 task you allowed.",
  );
  expect(step()).toContain("Asks, except in 1 task");
  // Screen Recording is given again, and the window comes back from System Settings.
  expect(find("computer-use-setup-recording-open")).toBeDefined();
  recording = true;
  await act(async () => comeBack.forEach((heard) => heard()));
  expect(find("computer-use-setup-recording-open")).toBeUndefined();
  await act(async () => {
    expect(await look(invoice)).toBe(false);
    expect(await look(once, "allow-run")).toBe(true);
    expect(await look(other, "allow-run")).toBe(true);
  });
  expect(step()).toContain("except in 1 task you allowed.");

  // Lark is turned on: it goes ahead everywhere, and what the step says of the others still holds.
  await me.apply({ type: "setBotComputer", botId: lark, on: true, stamp: stamp(me.client) });
  const larkOn = () => me.client.state.bots.find(({ id }) => id === lark)?.canUseMac === true;
  await waitUntil(larkOn, "Lark's switch");
  expect(step()).toContain(
    "Bots with their switch off ask in each run, except in 1 task you allowed.",
  );
  await act(async () => {
    expect(await look(other)).toBe(false);
    expect(await look(once, "allow-run")).toBe(true);
  });

  await me.apply({ type: "endTaskMac", key: invoice, stamp: stamp(me.client) });
  await waitUntil(() => task(invoice).mayUseMac !== true, "the access to go");
  expect(step()).toContain(W.goAheadLine);
  expect(step()).not.toContain("except in");
  await act(async () => {
    expect(await look(invoice)).toBe(true);
  });
});
