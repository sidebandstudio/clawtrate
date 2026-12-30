// Rules › Only these files while the bot's folder can't be read (#7070): the page says why, and
// "Use Only these files", which with nothing chosen allows no change at all, waits for the files.
import {
  ENGINE_AWAY,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { NOT_CONNECTED } from "../../engine-client/src/requests.ts";
import { BotRules } from "../src/bots/BotRules.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
});

const FILE = { path: "habits.md", name: "habits.md", kind: "file", size: 9, updatedAt: null };
const page = (...entries: object[]) => ({ entries });

/** Moss's rules, its folder read as `answers` says, one for each read. */
async function rules(answers: (object | Error)[], held: Partial<Bot> = {}) {
  const asked: BridgeCommand[] = [];
  const saved: unknown[] = [];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as ClawtrateBridge;
  const bot = { id: "moss", name: "Moss", ...held } as Bot;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(BotRules, {
          ...{ bot, name: "Moss", agent: "claude", decides: undefined, admin: true },
          changed: { rules: null, allowed: null },
          save: async (change) => void saved.push(change),
          remove: async () => {},
          onBack: () => {},
        }),
      }),
    );
  });
  const button = (words: string) =>
    tree!.root.findAll(({ type }) => type === "button").find((each) => textOf(each) === words);
  return {
    asked,
    saved,
    button,
    text: () => tree!.root.findAll(({ type }) => type === "p").map(textOf),
    files: () => tree!.root.findAll(({ props }) => props.type === "checkbox"),
    press: (words: string) => act(async () => (button(words)!.props.onClick as () => void)()),
  };
}

it("#7070: a folder that can't be read says why, and Only these files waits until something is listed", async () => {
  const at = await rules([new Error(ENGINE_AWAY), page(FILE)]);
  expect(at.text()).toContain(
    `Couldn't read Moss's folder, so there is nothing to choose from. ${ENGINE_AWAY}`,
  );
  expect(at.button("Use Only these files")!.props.disabled).toBe(true);
  await at.press("Try again");
  expect(at.asked.map(({ type }) => type)).toEqual(["listWorkspace", "listWorkspace"]);
  expect(at.files()).toHaveLength(1);
  expect(at.text().join(" ")).not.toContain("Couldn't read");
  expect(at.button("Try again")).toBeUndefined();
  expect(at.button("Use Only these files")!.props.disabled).toBe(false);
  await at.press("Use Only these files");
  expect(at.saved).toEqual([{ deny: [], writeOnly: [] }]);
});

it("#8384: Only these files shows the computer's connection advice without the desktop error prefix", async () => {
  const at = await rules([
    new Error(`Error invoking remote method 'clawtrate:command': Error: ${NOT_CONNECTED}`),
  ]);
  expect(at.text()).toContain(
    `Couldn't read Moss's folder, so there is nothing to choose from. ${ENGINE_AWAY}`,
  );
});

it("#7070: a reason that isn't a sentence of ours is left out, however it is written", async () => {
  for (const reason of ["Bot moss: EACCES.", "bot moss: EACCES", "No such bot.", "stale"]) {
    const at = await rules([new Error(reason)]);
    expect(at.text()).toContain("Couldn't read Moss's folder, so there is nothing to choose from.");
    expect(at.button("Try again")).toBeDefined();
    await act(() => tree!.unmount());
  }
});

it("#7070: an empty folder says that nothing is there to choose, and one still being read says nothing", async () => {
  const empty = await rules([page(), page(FILE)]);
  expect(empty.text()).toContain("Moss's folder has nothing in it to choose from.");
  expect(empty.button("Use Only these files")!.props.disabled).toBe(true);
  // A file can appear while the page is open.
  await empty.press("Try again");
  expect(empty.files()).toHaveLength(1);
  expect(empty.text().join(" ")).not.toContain("nothing in it");
  expect(empty.button("Use Only these files")!.props.disabled).toBe(false);
  await act(() => tree!.unmount());
  const reading = await rules([new Promise(() => {})]);
  expect(reading.text().join(" ")).not.toMatch(/nothing/);
  expect(reading.button("Use Only these files")!.props.disabled).toBe(true);
});

it("#7070: files limited before can still be freed while the folder can't be read", async () => {
  const kept = { deny: [], writeOnly: ["habits.md"], status: { deny: {}, writeOnly: "enforced" } };
  const at = await rules([new Error("It is away.")], { rules: kept } as unknown as Partial<Bot>);
  expect(at.button("Save files")!.props.disabled).toBe(true);
  expect(at.button("Allow any file")!.props.disabled).toBe(false);
});
