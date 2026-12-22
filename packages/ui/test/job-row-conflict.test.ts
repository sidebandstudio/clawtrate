// The job's row in a bot's Settings after a save is refused because the job changed elsewhere
// (#2514, F-627): the refusal is told in its own words even as the desktop's IPC prefixes it, the
// row reads the job again, and opens no field until that read is back. Also the row's Change
// button's name, which keeps a job's own final period (#4164). Mounted through the real component
// on a stand-in bridge. Every name is made up.
import { JOB_CHANGED, type ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
let bridge: ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const { JobRow } = await import("../src/bots/JobRow.tsx");

const STAMP = { gatewayId: "engine-a", target: 1 };
const BOT = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

const text = (node: Instance): string =>
  [node.props.children]
    .flat()
    .map((child) => (typeof child === "string" ? child : ""))
    .join("");
const changeButton = () =>
  tree!.root.findAll(
    (node) => node.props["data-bs-job"] !== undefined && node.props.onClick !== undefined,
  );
const input = () => tree!.root.findAll((node) => node.props["aria-label"] === "What Pip is for")[0];
const key = (name: string) => ({
  key: name,
  preventDefault() {},
  stopPropagation() {},
  nativeEvent: { repeat: false, isComposing: false, keyCode: name === "Enter" ? 13 : 27 },
});

describe("F-627: a job saved over one changed elsewhere, on the desktop", () => {
  it.each([
    { kind: "a job", next: "Brisk and exact.", document: false },
    { kind: "a full personality", next: "# Garden guide\n\nBe clear and exact.", document: true },
  ])("F-627: keeps the draft after another window saves $kind", async ({ next, document }) => {
    const jobs = ["Waters the beds.", next];
    const onPersonality = vi.fn();
    let reads = 0;
    let release: () => void = () => {};
    bridge = {
      invoke: async (command: { type: string }) => {
        if (command.type === "readBotJob") {
          const job = jobs[reads++]!;
          if (reads > 1) await new Promise<void>((resolve) => (release = resolve));
          return { job, stamp: STAMP };
        }
        if (command.type === "setBotJob")
          throw new Error(
            `Error invoking remote method 'clawtrate:command': Error: ${JOB_CHANGED}`,
          );
        throw new Error(command.type);
      },
    } as unknown as ClawtrateBridge;
    await act(async () => {
      tree = create(
        createElement(JobRow, {
          bot: BOT,
          connection: {
            status: "connected",
            canManage: true,
            connectedAt: 1,
            engine: true,
          } as never,
          onPersonality,
          visible: true,
          announce: () => {},
        }),
        { createNodeMock: () => ({ focus() {}, select() {} }) },
      );
    });
    await act(async () => (changeButton()[0]!.props.onClick as () => void)());
    await act(async () =>
      (input()!.props.onChange as (event: unknown) => void)({
        target: { value: "Plans my week." },
      }),
    );
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Enter")));

    const alert = tree!.root.findAll((node) => node.props.role === "alert")[0]!;
    expect(text(alert)).toBe(JOB_CHANGED);
    expect(reads).toBe(2);
    if (document) {
      // Reading the other edit must not dismiss the conflict or lose the draft.
      await act(async () => release());
      expect(input()?.props.value).toBe("Plans my week.");
      expect(tree!.root.findAll((node) => node.props.role === "alert").map(text)).toEqual([
        JOB_CHANGED,
      ]);
      await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
      expect(changeButton().map(text)).toEqual(["View personality"]);
      await act(async () => (changeButton()[0]!.props.onClick as () => void)());
      expect(onPersonality).toHaveBeenCalledOnce();
      return;
    }
    // Put away before the job is read again: nothing to open a field on the old job with.
    await act(async () => (input()!.props.onKeyDown as (event: unknown) => void)(key("Escape")));
    expect(changeButton()).toHaveLength(0);
    await act(async () => release());
    expect(changeButton().map(text)).toEqual(["Brisk and exact."]);
  });
});

describe("#4164: the job's Change button, on the desktop", () => {
  it.each([
    { kind: "a job that ends in one", job: "Waters the beds.", name: "Waters the beds. Change" },
    { kind: "a job with none", job: "Waters the beds", name: "Waters the beds. Change" },
    { kind: "a job that ends in a question", job: "Why wilt?", name: "Why wilt? Change" },
    { kind: "no job", job: null, name: "Not set yet. Change" },
  ])("#4164: its name has one period before Change for $kind", async ({ job, name }) => {
    bridge = {
      invoke: async (command: { type: string }) => {
        if (command.type === "readBotJob") return { job, stamp: STAMP };
        throw new Error(command.type);
      },
    } as unknown as ClawtrateBridge;
    await act(async () => {
      tree = create(
        createElement(JobRow, {
          bot: BOT,
          connection: {
            status: "connected",
            canManage: true,
            connectedAt: 1,
            engine: true,
          } as never,
          visible: true,
          announce: () => {},
        }),
      );
    });
    expect(changeButton().map((node) => node.props["aria-label"])).toEqual([
      `What it's for: ${name}`,
    ]);
  });
});
