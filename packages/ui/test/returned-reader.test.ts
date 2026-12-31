// The Files pane as the person moves between tasks with a file open: an answer that comes after its
// task or its machine was left never paints what is open now, even a file of the same name and id.
// Mounted through the real pane on a stand-in bridge whose answers the test gives. Every name is
// made up.
import {
  initialState,
  type ChatFileRead,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, vi } from "vitest";
import type { ArtifactRequest } from "../src/work/ArtifactReader.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";

type Element = { type: unknown; props: Record<string, unknown> & { onClick(): void } };
type Renderer = {
  root: { findAll(is: (each: Element) => boolean): Element[] };
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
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

type Command = { type: string; key: string; stamp: { gatewayId: string } };

const content = (text: string): ChatFileRead => ({
  status: "content",
  mimeType: "text/plain",
  bytes: text.length,
  transfer: { id: null, chunks: 1, data: Buffer.from(text).toString("base64") },
});
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

it("#6465: an answer for the task or the machine left never paints the file open now, and each opening reads once", async () => {
  const asked: { from: string; answer(read: ChatFileRead): void }[] = [];
  let state: ClawtrateState = initialState;
  const on = (gatewayId: string, target: number) => {
    const live = { status: "connected" as const, gatewayId, target, connectedAt: target };
    state = { ...initialState, connection: { ...initialState.connection, ...live } };
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: (command: Command) =>
      new Promise((answer) => {
        if (command.type !== "readChatFile") return;
        asked.push({ from: `${command.stamp.gatewayId} ${command.key}`, answer });
      }),
  } as unknown as ClawtrateBridge;
  let nonce = 0;
  /** slip.txt pressed in the task's conversation: the same name and id in each. */
  const pressed = (taskKey: string): ArtifactRequest => {
    const { gatewayId, target, connectedAt } = state.connection;
    const shown = { gatewayId, target, connectedAt };
    const file = { artifactId: "f-1", name: "slip.txt", mimeType: "text/plain", sizeBytes: 6 };
    nonce += 1;
    return { taskKey, file, sentAt: null, shown, openedOn: shown, rowId: "row-1", nonce };
  };
  // Keyed by its task, as the Work panel keys it.
  const pane = (taskKey: string, artifactRequest: ArtifactRequest | null) =>
    createElement(FilesTab, {
      ...{ key: taskKey, bridge, taskKey, artifactRequest },
      ...{ botId: "parcel", bot: "Parcel", bots: [], transcript: undefined, request: null },
      ...{ visible: true, online: true, drawer: false, now: 0 },
      connectedAt: state.connection.connectedAt,
      announce() {},
      onShowInChat: null,
      onPathChange() {},
    });
  let tree: Renderer | undefined;
  const show = async (element: unknown) => {
    await act(() => void (tree ? tree.update(element) : (tree = create(element))));
    await settle();
  };
  const words = () => JSON.stringify(tree!.toJSON());

  on("engine-a", 1);
  await show(pane("mixed", pressed("mixed")));
  await show(pane("main", pressed("main")));
  // Back, with nothing pressed: the pane opens the file it had open here.
  await show(pane("mixed", null));
  expect(asked.map(({ from }) => from)).toEqual([
    "engine-a mixed",
    "engine-a main",
    "engine-a mixed",
  ]);
  asked[1]!.answer(content("Amber\n"));
  asked[0]!.answer({ status: "failed", message: "The file didn't load." });
  await settle();
  expect(words()).toContain("slip.txt");
  expect(words()).not.toMatch(/Amber|Couldn't open/);

  // Another machine with the same task: nothing of the first is open, whatever it still answers.
  on("engine-b", 2);
  await show(pane("mixed", null));
  asked[2]!.answer(content("Cedar\n"));
  await settle();
  expect(words()).not.toMatch(/slip\.txt|Cedar/);
  await show(pane("mixed", pressed("mixed")));
  asked[3]!.answer(content("Birch\n"));
  await settle();
  expect(words()).toContain("Birch");
  expect(asked.map(({ from }) => from).slice(3)).toEqual(["engine-b mixed"]);
  await act(() => tree!.unmount());
});

it("#6565: a file too large to show offers Save once the host found it, and a late answer for the task left offers nothing", async () => {
  const asked: { key: string; answer(read: ChatFileRead): void }[] = [];
  const saved: unknown[] = [];
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, ...live },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: (command: Command) =>
      new Promise((answer) => {
        if (command.type === "readChatFile") asked.push({ key: command.key, answer });
      }),
    saveHanded: async (file: { name: string }) => {
      saved.push(file);
      return { status: "saved", name: file.name };
    },
  } as unknown as ClawtrateBridge;
  const shown = { gatewayId: "engine-a", target: 1, connectedAt: 1 };
  /** slip.zip of 6 MB, received in both tasks: one name, and a file of its own in each. */
  const pane = (taskKey: string, nonce: number) =>
    createElement(FilesTab, {
      ...{ key: taskKey, bridge, taskKey, connectedAt: 1 },
      artifactRequest: {
        ...{ taskKey, sentAt: null, shown, openedOn: shown, rowId: "row-1", nonce },
        file: {
          artifactId: `f-${taskKey}`,
          name: "slip.zip",
          mimeType: "application/zip",
          sizeBytes: 6_291_456,
        },
      },
      ...{ botId: "parcel", bot: "Parcel", bots: [], transcript: undefined, request: null },
      ...{ visible: true, online: true, drawer: false, now: 0 },
      announce() {},
      onShowInChat: null,
      onPathChange() {},
    });
  let tree: Renderer | undefined;
  const show = async (element: unknown) => {
    await act(() => void (tree ? tree.update(element) : (tree = create(element))));
    await settle();
  };
  const words = () => JSON.stringify(tree!.toJSON());
  const saves = () =>
    tree!.root.findAll(
      ({ type, props }) => type === "button" && props["aria-label"] === "Save slip.zip",
    );

  await show(pane("cedar", 1));
  await show(pane("amber", 2));
  expect(asked.map(({ key }) => key)).toEqual(["cedar", "amber"]);
  asked[0]!.answer({ status: "too-large", limit: 5_242_880 });
  await settle();
  expect(saves()).toHaveLength(0);
  asked[1]!.answer({ status: "too-large", limit: 5_242_880 });
  await settle();
  expect(words()).toContain("too big to show here. Save it to open it in another app.");
  await act(() => saves()[0]!.props.onClick());
  await settle();
  const stamp = { gatewayId: "engine-a", target: 1 };
  expect(saved).toEqual([{ taskId: "amber", fileId: "f-amber", name: "slip.zip", stamp }]);

  // Back in the first task, where the engine no longer gives the file: it says so, with no Save.
  await show(pane("cedar", 3));
  expect(asked).toHaveLength(3);
  asked[2]!.answer({ status: "failed", message: "The file didn't load." });
  await settle();
  expect(words()).toContain("The file didn't load.");
  expect(saves()).toHaveLength(0);
  await act(() => tree!.unmount());
});
