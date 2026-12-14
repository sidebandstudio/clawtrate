// Every Copy in the app shows a check for 1.5 seconds after a press that copied, then goes back
// (`copied.tsx`), first run's and a command's too. The hook's own clock, drawn by a small stand-in for React's: a
// state and an effect, re-run on each change, so the check can be read against fake time.

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandBlock } from "../src/bots/parts.tsx";
import { COPIED_MS, CopyFace, useCopied } from "../src/copied.tsx";
import { Code } from "../src/setup/FirstRun.tsx";

const copied: string[] = [];
/** What the next copies give back, in turn; then each copies. */
const results = vi.hoisted((): string[] => []);
vi.mock("../src/clipboard.ts", () => ({
  copyText: (text: string) => {
    copied.push(text);
    return Promise.resolve(results.shift() ?? "copied");
  },
}));

const harness = vi.hoisted(() => {
  const slots: unknown[] = [];
  const deps = new Map<number, unknown[]>();
  const cleanups = new Map<number, () => void>();
  let at = 0;
  let draw: () => void = () => {};
  return {
    slots,
    deps,
    cleanups,
    /** Draw `hook` from a fresh start, and again on every change of its state. */
    run(hook: () => void) {
      for (const cleanup of cleanups.values()) cleanup();
      slots.length = 0;
      deps.clear();
      cleanups.clear();
      draw = () => {
        at = 0;
        const effects: Array<() => void> = [];
        harness.pending = effects;
        hook();
        for (const effect of effects) effect();
      };
      draw();
    },
    useState(initial: unknown) {
      const slot = at++;
      if (!(slot in slots)) slots[slot] = initial;
      const set = (next: unknown) => {
        slots[slot] =
          typeof next === "function" ? (next as (was: unknown) => unknown)(slots[slot]) : next;
        draw();
      };
      return [slots[slot], set];
    },
    useEffect(effect: () => void | (() => void), list: unknown[]) {
      const slot = at++;
      const before = deps.get(slot);
      if (before && before.every((value, index) => value === list[index])) return;
      deps.set(slot, list);
      harness.pending.push(() => {
        cleanups.get(slot)?.();
        const cleanup = effect();
        if (cleanup) cleanups.set(slot, cleanup);
      });
    },
    pending: [] as Array<() => void>,
  };
});

vi.mock("react", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useState: (initial: unknown) => harness.useState(initial),
  useEffect: (effect: () => void | (() => void), list: unknown[]) =>
    harness.useEffect(effect, list),
  useRef: (initial: unknown) => ({ current: initial }),
}));

describe("every Copy", () => {
  afterEach(() => vi.useRealTimers());

  it("shows a check for 1.5 seconds after a press, then goes back", () => {
    vi.useFakeTimers();
    expect(COPIED_MS).toBe(1500);
    let now!: ReturnType<typeof useCopied>;
    harness.run(() => {
      now = useCopied();
    });
    expect(now.copied).toBe(false);
    now.mark();
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(1499);
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(1);
    expect(now.copied).toBe(false);
    // A second press inside the time starts it again.
    now.mark();
    vi.advanceTimersByTime(1000);
    now.mark();
    vi.advanceTimersByTime(1000);
    expect(now.copied).toBe(true);
    vi.advanceTimersByTime(500);
    expect(now.copied).toBe(false);
  });
});

/** The first element in `node`'s tree that `pick` takes. */
function find(node: ReactNode, pick: (element: ReactElement) => boolean): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (pick(node)) return node;
  const { children } = node.props as { children?: ReactNode };
  for (const child of [children].flat()) {
    const found = find(child, pick);
    if (found) return found;
  }
  return null;
}

describe("first run's Copy", () => {
  afterEach(() => vi.useRealTimers());

  const COMMAND = "sudo loginctl enable-linger sam";

  it("copies a command as its own string, and shows the check for 1.5 seconds", async () => {
    vi.useFakeTimers();
    copied.length = 0;
    let tree: ReactNode = null;
    harness.run(() => {
      tree = Code({ line: COMMAND });
    });
    const press = () =>
      (
        find(
          tree,
          (element) => typeof (element.props as { onClick?: unknown }).onClick === "function",
        )!.props as { onClick: () => void }
      ).onClick();
    const checked = () =>
      (find(tree, (element) => element.type === CopyFace)!.props as { copied: boolean }).copied;
    expect(checked()).toBe(false);
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(copied).toEqual([COMMAND]);
    expect(checked()).toBe(true);
    await vi.advanceTimersByTimeAsync(COPIED_MS - 1);
    expect(checked()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(checked()).toBe(false);
  });
});

describe("a command's Copy", () => {
  afterEach(() => vi.useRealTimers());

  it("says Copied on its status line only while the check shows, so a second copy is said again", async () => {
    vi.useFakeTimers();
    let tree: ReactNode = null;
    harness.run(() => {
      tree = CommandBlock({ command: "clawtrate-engine pair", label: "Copy command" });
    });
    const press = () =>
      (
        find(tree, (element) => element.type === "button")!.props as { onClick: () => void }
      ).onClick();
    const status = () =>
      (
        find(tree, (element) => (element.props as { role?: string }).role === "status")!.props as {
          children: string;
        }
      ).children;
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe("Copied command");
    await vi.advanceTimersByTimeAsync(COPIED_MS);
    expect(status()).toBe("");
    press();
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe("Copied command\u00a0");
  });

  const commandBlock = () => {
    let tree: ReactNode = null;
    harness.run(() => {
      tree = CommandBlock({ command: "clawtrate-engine pair", label: "Copy command" });
    });
    return {
      press: () =>
        (
          find(tree, (element) => element.type === "button")!.props as { onClick: () => void }
        ).onClick(),
      status: () =>
        (
          find(tree, (element) => (element.props as { role?: string }).role === "status")!
            .props as { children: string }
        ).children,
      checked: () =>
        (find(tree, (element) => element.type === CopyFace)!.props as { copied: boolean }).copied,
    };
  };

  it("says each of three copies inside 1.5 seconds, its words changed each time", async () => {
    vi.useFakeTimers();
    const block = commandBlock();
    const said: string[] = [];
    for (const at of [0, 500, 1000]) {
      if (at > 0) await vi.advanceTimersByTimeAsync(500);
      block.press();
      await vi.advanceTimersByTimeAsync(0);
      said.push(block.status());
    }
    expect(said.map((words) => words.trim())).toEqual([
      "Copied command",
      "Copied command",
      "Copied command",
    ]);
    // A live region says words again only when they change.
    expect(said[1]).not.toBe(said[0]);
    expect(said[2]).not.toBe(said[1]);
  });

  it("says at once that a refused copy left the command selected, even right after one that copied", async () => {
    vi.useFakeTimers();
    const block = commandBlock();
    block.press();
    await vi.advanceTimersByTimeAsync(0);
    expect(block.status()).toBe("Copied command");
    await vi.advanceTimersByTimeAsync(500);
    results.push("manual");
    block.press();
    await vi.advanceTimersByTimeAsync(0);
    expect(block.status()).toBe("The command is selected. Copy it with your keyboard.");
    expect(block.checked()).toBe(false);
  });
});
