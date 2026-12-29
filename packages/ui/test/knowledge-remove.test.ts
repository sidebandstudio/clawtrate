// Remove on a memory in a bot's Knowledge page, on a real in-process engine: it takes the memory as
// it was listed when its card opened, never one whose link changed elsewhere since.
import { gatewayStamp } from "@clawtrate/core";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { bot, engine, peer } from "../../engine-client/test/engine.ts";
import { KnowledgePage } from "../src/bots/BotKnowledge.tsx";
import {
  MEMORY_NOT_REMOVED,
  MEMORY_REMOVED,
  OPTIONS,
  REMOVE,
  REMOVE_MEMORY,
  REMOVE_STEPS,
  STEPS_NOT_REMOVED,
} from "../src/bots/knowledge-words.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const PLAN = "- See [the plan](https://example.com/one).\n";
const MOVED = "- See [the plan](https://example.com/two).\n";
const OTHER = "- Likes tea.\n";

function words(node: Instance | string): string {
  if (typeof node === "string") return node;
  const { children } = node as unknown as { children: (Instance | string)[] };
  return children.map(words).join("");
}

/** The page of a bot that remembers the plan from a passage given here, and has a note of its own. */
async function page(withSteps = false) {
  const { address, home } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me, "Ada", "Helps with the garden.");
  const at = join(home, "bots", botId, "MEMORY.md");
  await me.apply({
    type: "addMemoryItem",
    botId,
    scope: "bot",
    text: PLAN.slice(2),
    from: { kind: "passage" },
    stamp: gatewayStamp(me.client.state.connection),
  });
  expect(readFileSync(at, "utf8")).toBe(PLAN);
  writeFileSync(at, PLAN + OTHER);
  const steps = join(home, "bots", botId, "skills", "watering", "SKILL.md");
  const stamp = gatewayStamp(me.client.state.connection);
  if (withSteps)
    await me.apply({
      type: "addBotSkill",
      botId,
      name: "watering",
      description: "Water the beds.",
      text: "Start inside.",
      from: { kind: "passage" },
      stamp,
    });
  const said: string[] = [];
  const nothing = () => {};
  function Page({ activity }: { activity: string }) {
    const { connection } = useClawtrateState();
    return createElement(KnowledgePage, {
      ...{ botId, name: "Ada", usesProfile: true, visible: true, admin: true, connection },
      ...{ activity, show: null, changes: { by: () => null, gone: () => [] } },
      ...{ announce: (line: string) => said.push(line), onBack: nothing, onShow: nothing },
    });
  }
  const bridge = bridgeFor(me);
  const drawn = (activity: string) =>
    createElement(BridgeProvider, { bridge, children: createElement(Page, { activity }) });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(drawn("0"));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
  const until = async <T>(read: () => T | undefined | false): Promise<T> => {
    for (let tries = 0; tries < 400; tries++) {
      const value = read();
      if (value) return value;
      await settle();
    }
    throw new Error(`never shown: ${words(tree.root)}`);
  };
  const button = (name: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || words(node) === name),
    )[0];
  const press = async (name: string) => {
    const found = await until(() => button(name));
    await act(async () => (found.props.onClick as () => void)());
  };
  return {
    steps,
    me,
    botId,
    stamp,
    said,
    until,
    press,
    button,
    text: () => words(tree.root),
    file: () => readFileSync(at, "utf8"),
    write: (text: string) => writeFileSync(at, text),
    /** The page lists what the bot has again, as after its next turn. */
    refresh: async () => {
      await act(async () => tree.update(drawn("1")));
      for (let turn = 0; turn < 20; turn++) await settle();
    },
    ask: async () => {
      await press(OPTIONS("See the plan."));
      await press(REMOVE);
      await until(() => button(REMOVE_MEMORY));
    },
  };
}

it("#7551: a question in Knowledge cannot take away steps changed under the same name", async () => {
  const e = await page(true);
  await e.press(OPTIONS("watering"));
  await e.press(REMOVE);
  await e.until(() => e.button(REMOVE_STEPS));
  const { steps } = await e.me.apply({ type: "listBotReferences", botId: e.botId });
  const next = readFileSync(e.steps, "utf8").replace("Start inside.", "Start outside.");
  expect(next).toContain("Start outside.");
  writeFileSync(e.steps, next);
  await e.press(REMOVE_STEPS);
  await e.until(() => e.said.length > 0);
  expect(e.said).toEqual([STEPS_NOT_REMOVED]);
  expect(e.text()).toContain(STEPS_NOT_REMOVED);
  expect(e.button(REMOVE_STEPS)).toBeUndefined();
  expect(readFileSync(e.steps, "utf8")).toBe(next);

  // The engine checks too if the steps changed after the page's last read.
  const stepsRevision = steps[0]!.revision!;
  expect(stepsRevision).toMatch(/^[a-f0-9]{64}$/);
  await expect(
    e.me.apply({
      type: "removeBotSkill",
      botId: e.botId,
      name: "watering",
      stepsRevision,
      stamp: e.stamp,
    }),
  ).rejects.toThrow();
  expect(readFileSync(e.steps, "utf8")).toBe(next);
  await e.press(REMOVE);
  await e.press(REMOVE_STEPS);
  await e.until(() => e.said.length > 1);
  expect((await e.me.apply({ type: "listBotReferences", botId: e.botId })).steps).toEqual([]);
});

describe("#6390: Remove on a memory in Knowledge", () => {
  it("#6390: a link changed elsewhere stays when the page lists it before the answer", async () => {
    const e = await page();
    await e.ask();
    e.write(MOVED + OTHER);
    await e.refresh();
    if (e.button(REMOVE_MEMORY)) await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.length > 0);
    expect(e.file()).toBe(MOVED + OTHER);
    expect(e.said).toEqual([MEMORY_NOT_REMOVED]);
    expect(e.text()).toContain(MEMORY_NOT_REMOVED);
    expect(e.button(REMOVE_MEMORY)).toBeUndefined();

    // Asked again, it is the memory as it is listed now.
    await e.press(REMOVE);
    expect(e.text()).not.toContain(MEMORY_NOT_REMOVED);
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.includes(MEMORY_REMOVED));
    expect(e.file()).toBe(OTHER);
  });

  it("#6390: a link changed elsewhere stays when the page hasn't listed it yet", async () => {
    const e = await page();
    await e.ask();
    e.write(MOVED + OTHER);
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.length > 0);
    expect(e.file()).toBe(MOVED + OTHER);
    expect(e.said).toEqual([MEMORY_NOT_REMOVED]);
    await e.until(() => !e.button(REMOVE_MEMORY));
    // Said on the page too, in the memory's own row.
    expect(e.text()).toContain(MEMORY_NOT_REMOVED);
  });

  it("#6390: a list read again with nothing changed leaves the card, and it removes the memory", async () => {
    const e = await page();
    await e.ask();
    await e.refresh();
    await e.press(REMOVE_MEMORY);
    await e.until(() => e.said.includes(MEMORY_REMOVED));
    expect(e.file()).toBe(OTHER);
  });
});
