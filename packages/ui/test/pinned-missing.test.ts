// A pinned file that isn't where it was when the Library looks again. Mounted through the real pane
// on a stand-in bridge. Every name is made up.
import { initialState, type ClawtrateBridge, type TaskFile } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, vi } from "vitest";
import { forgetHeldPins } from "../src/work/library-pins.ts";
import { FilesTab } from "../src/work/FilesTab.tsx";

type Instance = {
  props: Record<string, unknown> & { onClick?: () => void };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; toJSON(): unknown; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const listens = { addEventListener() {}, removeEventListener() {} };
vi.stubGlobal("document", { ...listens, activeElement: null, documentElement: { dataset: {} } });
vi.stubGlobal("window", { ...listens, matchMedia: () => ({ ...listens, matches: false }) });
afterAll(() => vi.unstubAllGlobals());

const row = (name: string, missing = false): TaskFile => ({
  ...{ path: name, workspacePath: name, name, kind: "modified", missing },
  ...{ size: missing ? null : 40, updatedAt: 1 },
});

it("#6741: a pinned file that is missing stays in Pinned by its name, can be looked for again or unpinned, and works once it is back", async () => {
  let files = [row("seeds.md"), row("beds.md"), row("paths.md")];
  let reads = 0;
  let unchecked = 0;
  let failRefresh = false;
  const stored = new Map<string, string>();
  let writes = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem(key: string, value: string) {
      if (key.includes("libraryPins:")) writes++;
      stored.set(key, value);
    },
    removeItem(key: string) {
      if (key.includes("libraryPins:")) writes++;
      stored.delete(key);
    },
  });
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...live, engine: true as const },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string }) => {
      if (command.type !== "listTaskFiles") throw new Error(`not expected: ${command.type}`);
      reads += 1;
      if (failRefresh) throw new Error("Could not read the file list.");
      return {
        ...{
          key: "main",
          root: null,
          files,
          unchecked,
          omitted: 0,
          checkedAt: reads,
          gitCheckout: null,
        },
        folder: { kind: "workspace", sameAsWorkspace: true },
      };
    },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  const mount = () =>
    act(
      () =>
        void (tree = create(
          createElement(FilesTab, {
            ...{ key: "main", bridge, taskKey: "main", artifactRequest: null, visible: true },
            ...{ botId: "parcel", bot: "Parcel", bots: [], transcript: undefined, request: null },
            ...{ online: true, drawer: false, now: 0, connectedAt: 1 },
            announce() {},
            onShowInChat: null,
            onPathChange() {},
          }),
        )),
    );
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  await mount();
  await settle();
  const restart = async () => {
    await act(() => tree.unmount());
    forgetHeldPins();
    await mount();
    await settle();
  };
  const buttons = (label: RegExp) =>
    tree.root.findAll(
      ({ props }) =>
        typeof props.onClick === "function" &&
        label.test(String(props["aria-label"] ?? props.children)),
    );
  const press = async (label: RegExp) => {
    const [button] = buttons(label);
    if (!button) throw new Error(`nothing to press for ${label}`);
    await act(() => button.props.onClick!());
    await settle();
  };
  /** The rows under Pinned, as each is read out. */
  const pinned = () =>
    tree.root
      .findAll(({ props }) => props["data-testid"] === "library-pinned")
      .flatMap((list) => list.findAll(({ props }) => props.className === "file-row"))
      .map(({ props }) => String(props["aria-label"]));
  const words = () => JSON.stringify(tree.toJSON());

  await press(/^Pin seeds\.md$/);
  await press(/^Filter and sort$/);
  await press(/^Pinned/);
  // An unchecked file has no name in the engine's answer. Never reconstruct it from a pin.
  files = [row("beds.md"), row("paths.md")];
  unchecked = 1;
  await press(/^Refresh the file list$/);
  expect(words()).toContain("1 file couldn't be checked.");
  expect(words()).not.toContain("seeds.md");
  expect(words()).toContain("No pins among the files checked");
  expect(writes).toBe(1);
  unchecked = 0;
  files = [row("seeds.md"), row("beds.md"), row("paths.md")];
  await press(/^Refresh the file list$/);
  expect(pinned()).toEqual([expect.stringMatching(/^seeds\.md/)]);
  await press(/^Filter and sort$/);
  await press(/^All files/);
  await press(/^Pin beds\.md$/);
  expect(pinned()).toEqual([
    expect.stringMatching(/^beds\.md/),
    expect.stringMatching(/^seeds\.md/),
  ]);
  expect(words()).not.toContain("Check again");

  // One pinned file and one that isn't are moved away: only the pinned one keeps a place.
  files = [row("seeds.md", true), row("beds.md"), row("paths.md", true)];
  await press(/^Refresh the file list$/);
  expect(pinned()).toEqual([
    expect.stringMatching(/^beds\.md/),
    expect.stringMatching(/^seeds\.md.*missing/),
  ]);
  expect(words()).toContain("seeds.md isn't there now.");
  expect(buttons(/pin paths\.md$/i)).toEqual([]);

  // Looked for again: still away, then back where it was, with its pin and no more said of it.
  await press(/^Check again$/);
  expect(pinned()[1]).toMatch(/missing/);
  await restart();
  expect(pinned()[1]).toMatch(/^seeds\.md.*missing/);
  expect(writes).toBe(2);
  files = [row("seeds.md"), row("beds.md"), row("paths.md", true)];
  await press(/^Check again$/);
  expect(pinned()[1]).toMatch(/^seeds\.md(?!.*missing)/);
  expect(words()).not.toContain("isn't there now");
  expect(words()).not.toContain("Check again");

  // Both away: said once. Each can be unpinned while it is, and then has no pin to give it.
  files = [row("seeds.md", true), row("beds.md", true), row("paths.md", true)];
  await press(/^Refresh the file list$/);
  expect(words()).toContain("2 pinned files aren't there now.");
  failRefresh = true;
  await press(/^Check again$/);
  expect(words()).toContain("Couldn't refresh.");
  expect(writes).toBe(2);
  await press(/^Unpin seeds\.md$/);
  expect(pinned()).toEqual([expect.stringMatching(/^beds\.md.*missing/)]);
  expect(writes).toBe(3);
  failRefresh = false;
  expect(buttons(/pin seeds\.md$/i)).toEqual([]);
  files = [row("seeds.md"), row("beds.md"), row("paths.md")];
  await press(/^Try again$/);
  expect(words()).not.toContain("Couldn't refresh.");
  await restart();
  expect(pinned()).toEqual([expect.stringMatching(/^beds\.md/)]);
  await press(/^Unpin beds\.md$/);
  expect(writes).toBe(4);
  await restart();
  expect(pinned()).toEqual([]);
  await act(() => tree.unmount());
});
