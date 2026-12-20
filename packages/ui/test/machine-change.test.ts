// A live region's place on the machine it speaks for (#2652), mounted: a confirmed change of
// machine empties it as the render happens, the first machine verified and a reconnect to the same
// one change nothing, and a write from a render before a confirmed change says nothing after it,
// even once the machine it was made on is chosen again.
import { createRequire } from "node:module";
import { createElement, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useMachineChange } from "../src/machine-change.ts";

type Renderer = { update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What the region says, and its write, as of each render. */
type Seen = { words: string; say: (words: string) => void };
let seen: Seen[] = [];

/** A region on `machine`: its words, and a write guarded as the app's are. */
function Region({ machine }: { machine: string | null }) {
  const [words, setWords] = useState("");
  const stillOn = useMachineChange(machine, () => setWords(""));
  seen.push({
    words,
    say: (next) => {
      if (stillOn()) setWords(next);
    },
  });
  return null;
}

let tree: Renderer | undefined;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  seen = [];
});

const on = (machine: string | null) => createElement(Region, { machine });
const mount = (machine: string | null) =>
  act(() => {
    tree = create(on(machine));
  });
const to = (machine: string | null) => act(() => tree!.update(on(machine)));
const say = (write: Seen["say"], words: string) => act(() => write(words));
const now = () => seen.at(-1)!;

describe("a live region across a change of machine", () => {
  it("is emptied on a confirmed change to another machine", async () => {
    await mount("engine-a");
    await say(now().say, "Started as a new task");
    expect(now().words).toBe("Started as a new task");
    await to("engine-b");
    expect(now().words).toBe("");
  });

  it("keeps what it said through the first machine verified and a reconnect to the same one", async () => {
    await mount(null);
    await say(now().say, "Started as a new task");
    await to("engine-a");
    expect(now().words).toBe("Started as a new task");
    // A reconnect: the same id again, at any address.
    await to("engine-a");
    expect(now().words).toBe("Started as a new task");
    await say(now().say, "Sends when it's done");
    expect(now().words).toBe("Sends when it's done");
  });

  it("says nothing of a write from a render of the machine before; the new machine's own are said", async () => {
    await mount("engine-a");
    // A press made on A: its answer comes once B is confirmed.
    const late = now().say;
    await to("engine-b");
    await say(late, "Started as a new task");
    expect(now().words).toBe("");
    await say(now().say, "Sends when it's done");
    expect(now().words).toBe("Sends when it's done");
  });

  it("A to B to A: what A said before does not come back, and a write from B's render says nothing on A", async () => {
    await mount("engine-a");
    await say(now().say, "Started as a new task");
    await to("engine-b");
    const onB = now().say;
    await to("engine-a");
    expect(now().words).toBe("");
    await say(onB, "Sends when it's done");
    expect(now().words).toBe("");
  });

  it("a write from the first A, answered after A to B to A, says nothing: the second A's own line stays", async () => {
    await mount("engine-a");
    const firstA = now().say;
    await to("engine-b");
    await to("engine-a");
    await say(now().say, "Sends when it's done");
    await say(firstA, "Started as a new task");
    expect(now().words).toBe("Sends when it's done");
  });

  it("a write made before the first machine is verified is said once it is", async () => {
    await mount(null);
    const before = now().say;
    await to("engine-a");
    await say(before, "Started as a new task");
    expect(now().words).toBe("Started as a new task");
  });
});
