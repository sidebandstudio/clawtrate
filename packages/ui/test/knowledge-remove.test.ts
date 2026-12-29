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
async function page() {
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
    said,
    until,
    press,
    button,
    root: tree.root,
    choose: async (label: string) => {
      const radio = await until(() =>
        tree.root.findAllByProps({ role: "radio" }).find((node) => words(node).startsWith(label)),
      );
      await act(() => (radio.props.onClick as () => void)());
    },
    pick: async (name: string, text: string) => {
      const input = tree.root.findAllByProps({ type: "file" })[0]!;
      const pick = input.props.onChange as (event: { target: { files: File[] } }) => void;
      await act(() => pick({ target: { files: [new File([text], name)] } }));
      await until(() => tree.root.findAllByProps({ value: text }).length > 0);
    },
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

it("#7331: saving and removing a note in About you name every bot that uses the profile", async () => {
  const e = await page();
  await e.choose("Remember this");
  await e.choose("About you");
  await e.pick("trip.txt", "Prefers the night ferry.");
  await e.press("Remember for Ada");
  await e.until(() => e.said.length > 0);
  const saved = "Saved to About you for every bot that uses your profile.";
  expect(e.said).toEqual([saved]);
  expect(e.text()).toContain(saved);
  await e.press(OPTIONS("Prefers the night ferry."));
  await e.press(REMOVE);
  const card = e.root.findAllByProps({ role: "group" })[0]!;
  expect(card.props["aria-label"]).toBe(
    "Remove this from About you for every bot that uses your profile?",
  );
  expect(words(card)).not.toContain("Ada stops getting this.");
  const remove = card.findAll((node) => node.type === "button" && words(node) === "Remove")[0]!;
  await act(() => (remove.props.onClick as () => void)());
  await e.until(() => e.said.includes(MEMORY_REMOVED));
  await e.until(() => !e.text().includes("Prefers the night ferry."));
  expect(e.file()).toBe(PLAN + OTHER);
});

it("#7332: remembering a file's words without adding the file leaves the memory in place", async () => {
  const e = await page();
  await e.choose("Remember this");
  await e.pick("trip.txt", "Prefers the night ferry.");
  await e.press("Remember for Ada");
  await e.until(() => e.button(OPTIONS("Prefers the night ferry.")));
  expect(e.said).toEqual(["Saved to Ada's memory."]);
  expect(e.text()).toContain("trip.txt isn't in Ada's files. The memory is still here.");
  expect(e.text()).not.toContain("was removed");
  await e.press(OPTIONS("Prefers the night ferry."));
  await e.press(REMOVE);
  expect(e.text()).toContain("Remove this memory?Ada stops getting this.");
  expect(e.button(REMOVE_MEMORY)).toBeDefined();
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
