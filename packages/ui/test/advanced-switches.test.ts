// #3888: "Show thinking" and "Show commands", in Settings › Advanced, keep the preferences they had
// in General: each is off until a person turns it on, each on its own, and a choice already saved
// on this device is kept.

import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Renderer } from "./rail-harness.ts";

// A render that subscribes, as a window does (a markup render has no store to read).
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => void): void };

/** This device's storage, holding these saved choices. */
const storage = (saved: Record<string, string>) => ({
  getItem: (key: string) => saved[key] ?? null,
  setItem: () => {},
  removeItem: () => {},
});

/**
 * What each switch reads with these choices saved, from a fresh load of the preferences, as a new
 * window has, so nothing read before is kept.
 */
async function read(saved: Record<string, string>) {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage(saved));
  const { useShowCommands, useShowThinking } = await import("../src/preferences.ts");
  let shown = { commands: false, thinking: false };
  function Probe() {
    shown = { commands: useShowCommands()[0], thinking: useShowThinking()[0] };
    return null;
  }
  act(() => {
    create(createElement(Probe));
  });
  return shown;
}

afterEach(() => vi.unstubAllGlobals());

describe("#3888: the Advanced switches' choices", () => {
  it("are both off when nothing is saved", async () => {
    expect(await read({})).toEqual({
      commands: false,
      thinking: false,
    });
  });

  it("keep a choice saved before they moved, each on its own", async () => {
    expect(await read({ "clawtrate.commands": "show" })).toEqual({
      commands: true,
      thinking: false,
    });
    expect(await read({ "clawtrate.thinking": "show" })).toEqual({
      commands: false,
      thinking: true,
    });
  });
});

async function advanced(saved: Record<string, string>) {
  vi.resetModules();
  let blocked = true;
  vi.stubGlobal("localStorage", {
    ...storage(saved),
    setItem(key: string, value: string) {
      if (blocked) throw new Error("Full");
      saved[key] = value;
    },
    removeItem(key: string) {
      if (blocked) throw new Error("Blocked");
      delete saved[key];
    },
  });
  const { AdvancedPage } = await import("../src/settings/AdvancedPage.tsx");
  const { useShowCommands, useShowThinking } = await import("../src/preferences.ts");
  const announce = vi.fn();
  const draw = () => createElement(AdvancedPage, { announce, onOpenCredits() {} });
  let tree!: Renderer;
  act(() => {
    tree = create(draw());
  });
  const byId = (id: string) => tree.root.findAllByProps({ id })[0]?.props;
  const click = (props: Record<string, unknown> | undefined) =>
    act(() => (props!.onClick as () => void)());
  const row = (key: "commands" | "thinking") => {
    const id = `show-${key}`;
    const control = () => tree.root.findAllByProps({ "data-testid": id })[0]!.props;
    return {
      toggle: () => click(control()),
      retry: () => click(byId(`${id}-retry`)),
      problem: () => byId(`${id}-problem`)?.children,
      shown: () => [
        control()["aria-checked"],
        (key === "commands" ? useShowCommands : useShowThinking).get(),
      ],
    };
  };
  return {
    row,
    announce,
    allow() {
      blocked = false;
    },
    reopen() {
      act(() => tree.update(null));
      act(() => tree.update(draw()));
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#7944: hidden commands and thinking stay hidden here and retry saves each choice separately", async () => {
  const saved = { "clawtrate.commands": "show", "clawtrate.thinking": "show" };
  const page = await advanced(saved);
  const commands = page.row("commands");
  const thinking = page.row("thinking");
  commands.toggle();
  expect(commands.shown()).toEqual([false, false]);
  expect(commands.problem()).toContain("Off in this window, on next time.");
  expect(page.announce).toHaveBeenLastCalledWith(`Show commands. ${commands.problem()}`);
  expect(thinking.problem()).toBeUndefined();
  thinking.toggle();
  page.reopen();
  expect(thinking.shown()).toEqual([false, false]);
  expect(thinking.problem()).toBe(commands.problem());
  expect(saved["clawtrate.commands"]).toBe("show");
  commands.retry();
  expect(commands.problem()).toContain("Couldn't keep this on this device.");
  page.allow();
  commands.retry();
  expect(commands.shown()).toEqual([false, false]);
  expect(commands.problem()).toBeUndefined();
  expect(page.announce).toHaveBeenLastCalledWith("Commands hidden");
  expect(thinking.problem()).toContain("Off in this window, on next time.");
  page.close();
  expect(await read(saved)).toEqual({ commands: false, thinking: true });
});

it("#7944: a failed switch on reports the saved off choice and a blocked read cannot confirm off", async () => {
  const page = await advanced({});
  const thinking = page.row("thinking");
  thinking.toggle();
  expect(thinking.shown()).toEqual([true, true]);
  expect(thinking.problem()).toContain("On in this window, off next time.");
  vi.stubGlobal("localStorage", undefined);
  thinking.toggle();
  expect(thinking.shown()).toEqual([false, false]);
  expect(thinking.problem()).toContain("Couldn't check what's saved on this device.");
  expect(page.announce).toHaveBeenLastCalledWith(`Show thinking. ${thinking.problem()}`);
  page.close();
});
