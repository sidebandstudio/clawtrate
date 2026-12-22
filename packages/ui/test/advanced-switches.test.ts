// #3888: "Show thinking" and "Show commands", in Settings › Advanced, keep the preferences they had
// in General: each is off until a person turns it on, each on its own, and a choice already saved
// on this device is kept.

import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// A render that subscribes, as a window does (a markup render has no store to read).
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): unknown; act(work: () => void): void };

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
