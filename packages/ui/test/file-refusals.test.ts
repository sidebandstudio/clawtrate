// A file the message box can't take says which one it is and why (#7027), on its chip and on Send. The
// real composer, on a stand-in for the host.
import {
  emptyActivity,
  initialState,
  newRun,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ENGINE_SEND_LIMITS } from "../../engine-client/src/fold/connection.ts";
import { FilesNotSentError } from "../../engine/src/remote.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { Composer, type AttachFiles } from "../src/Composer.tsx";
import { droppedFiles, isFolder, refusedFilesReason } from "../src/file-refusals.ts";
import { RunEnding } from "../src/LiveTurn.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => void vi.unstubAllGlobals());

const MB = 1024 * 1024;
/** The size a test gives the files of this name, which hold four bytes. */
const sizes: Record<string, number> = {
  "walk.mov": 30 * MB,
  "pond.mov": 30 * MB,
  "map.pdf": 4 * MB,
};

/** A drop of these names; one ending in "/" is a folder. */
function drop(...names: string[]) {
  const files = names.map((name) =>
    Object.defineProperty(new File(["held"], name.replace(/\/$/, "")), "size", {
      value: sizes[name] ?? 4,
    }),
  );
  const items = names.map((name) => ({
    kind: "file",
    webkitGetAsEntry: () => ({ isDirectory: name.endsWith("/") }),
  }));
  return { files, items: [{ kind: "string" }, ...items] } as unknown as DataTransfer;
}

/** The message box of a chat of its own, its host taking all but the files `refuses` names. */
async function box(task: string, refuses: Record<string, string> = {}, bot: Partial<Bot> = {}) {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const none = () => {};
  const connection = { ...initialState.connection, status: "connected", engine: true };
  const state = { ...initialState, connection } as unknown as ClawtrateState;
  let id = 0;
  const handed: string[] = [];
  const bridge = {
    ...{ getState: () => state, subscribe: () => none, info: { kind: "desktop" } },
    ...{ invoke: async () => [], send: async () => ({}) },
    attach: async ({ name, type, data }: { name: string; type: string; data: ArrayBuffer }) => {
      handed.push(name);
      if (refuses[name]) throw new Error(refuses[name]);
      return {
        id: `${++id}`,
        fileName: name,
        mimeType: type,
        sizeBytes: sizes[name] ?? data.byteLength,
      };
    },
  } as unknown as ClawtrateBridge;
  const attachFiles: { current: AttachFiles | null } = { current: null };
  let tree!: ReturnType<typeof create>;
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(ThreadLinksContext, {
            value: { engine: true, gatewayId: null, tasks: [], bot: none } as never,
            children: createElement(Composer, {
              ...{
                bot: { id: "ada", name: "Ada", ...bot },
                gateway: "engine:refusals",
                gatewayId: null,
              },
              ...{ taskKey: task, connected: true, canAnswer: true, notesHost: {}, notices: [] },
              ...{
                focusRef: { current: null },
                limits: ENGINE_SEND_LIMITS,
                onReview: none,
                onNotice: none,
              },
              ...{ onAnnounce: none, onDismissNotice: none, onClearNotices: none, attachFiles },
            } as unknown as ComponentProps<typeof Composer>),
          }),
        }),
      )),
  );
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  return {
    handed,
    async add(...names: string[]) {
      await act(() => attachFiles.current!(droppedFiles(drop(...names))));
      await settled();
      await settled();
    },
    chips: () =>
      tree.root
        .findAll(({ type, props }) => type === "li" && props.className === "chip")
        .map(textOf),
    /** Why Send is off; null while it can send. */
    waits: () =>
      tree.root.findAll(
        ({ type, props }) => type === "button" && props["aria-description"] !== undefined,
      )[0]?.props["aria-description"] ?? null,
    async remove(name: string) {
      const [button] = tree.root.findAllByProps({ "aria-label": `Remove ${name}` });
      await act(() => (button!.props as unknown as { onClick(): void }).onClick());
      await settled();
    },
    close: () => act(() => tree.unmount()),
  };
}

const FOLDER = "Folders can't be added. Add the files in it instead.";

it("#7027: a folder dropped with files says so on its own chip, and the files go once it is removed", async () => {
  const at = await box("t1");
  await at.add("beds.txt", "Photos/", "rota.txt");
  expect(at.chips()[1]).toBe(`Photos${FOLDER}`);
  // The folder is never read.
  expect(at.handed).toEqual(["beds.txt", "rota.txt"]);
  expect(at.waits()).toBe(`Remove Photos. ${FOLDER}`);
  await at.remove("Photos");
  expect(at.chips()).toEqual([
    expect.stringContaining("beds.txt"),
    expect.stringContaining("rota.txt"),
  ]);
  expect(at.waits()).toBeNull();
  await at.close();
});

it("#7027: Send names the files the app didn't take, never as too large", async () => {
  const full = "Too many files are waiting to be sent. Send or remove some first.";
  const at = await box("t2", { "beds.txt": full, "rota.txt": full });
  await at.add("beds.txt", "notes.txt");
  expect(at.chips()[0]).toBe(`beds.txt${full}`);
  expect(at.waits()).toBe(`Remove beds.txt. ${full}`);
  await at.add("rota.txt");
  expect(at.waits()).toBe("Remove beds.txt and rota.txt. They can't be sent.");
  await at.close();
});

it("#7027: dropped files arrive in order without folder information", () => {
  const { files } = drop("beds.txt", "rota.txt");
  expect(droppedFiles({ files }).map((file) => file.name)).toEqual(["beds.txt", "rota.txt"]);
  const items = { 0: { kind: "file" }, 1: { kind: "file" }, length: 2 };
  const result = droppedFiles({ files, items: items as unknown as DataTransferItemList });
  expect(result.map((file) => file.name)).toEqual(["beds.txt", "rota.txt"]);
  expect(result.map(isFolder)).toEqual([false, false]);
});

it("#7027: only a drop with one item for each file tells its folders", () => {
  const known = droppedFiles(drop("Photos/", "beds.txt"));
  expect(known.map(isFolder)).toEqual([true, false]);
  const { files, items } = drop("Photos/", "beds.txt");
  expect(droppedFiles({ files, items: [items[1]!] as never }).map(isFolder)).toEqual([
    false,
    false,
  ]);
  expect(refusedFilesReason([{ name: "beds.txt", error: null }])).toBeNull();
});

it("#9541: files over 64 MB together say before Send that they can't go to a bot on another computer", async () => {
  const over = "A message to a bot on another computer can carry up to 64 MB of files.";
  const at = await box("t3", {}, { worksOn: "m1" });
  await at.add("walk.mov", "pond.mov", "map.pdf");
  expect(at.waits()).toBeNull();
  await at.add("beds.txt");
  expect(at.waits()).toBe(over);
  await at.remove("map.pdf");
  expect(at.waits()).toBeNull();
  await at.close();
  const here = await box("t4");
  await here.add("walk.mov", "pond.mov", "map.pdf", "beds.txt");
  expect(here.waits()).toBeNull();
  await here.close();
});

it("#9541: a run whose files were over 64 MB has Try again only once its bot is on the engine's computer", async () => {
  const buttons = async (message: string, worksOn?: string) => {
    const connection = {
      ...initialState.connection,
      ...{ status: "connected", engine: true, canOperate: true, retryTargets: true },
      gatewayId: "engine-a",
    };
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
      ...{ state: "failed", outcomeKnown: true, anchorItemId: "m1", startedAt: 11, endedAt: 12 },
      error: { message, kind: "other" },
    } as Run;
    const transcript = {
      ...{ ...emptyActivity, sessionKey: "chat-1", outbox: [], runs: [run] },
      items: [{ id: "m1", role: "user", timestamp: 9, blocks: [], model: null }],
    } as unknown as Transcript;
    const bot = { id: "ada", name: "Ada", ...(worksOn && { worksOn }) } as Bot;
    const binding = { botId: "ada", provider: "claude", account: "claude:claude" };
    const state = {
      ...{ ...initialState, connection, bots: [bot], workMachines: [{ id: "m1", name: "Studio" }] },
      accounts: { ...initialState.accounts, bindings: [binding] },
    } as unknown as ClawtrateState;
    const bridge = {
      ...{ getState: () => state, subscribe: () => () => {}, info: { kind: "desktop" } },
      ...{ invoke: async () => [], send: async () => ({}) },
    } as unknown as ClawtrateBridge;
    const value = { connection, connected: true, transcript, taskKey: "chat-1" };
    let tree!: ReturnType<typeof create>;
    await act(
      () =>
        void (tree = create(
          createElement(BridgeProvider, {
            bridge,
            children: createElement(CardEnvContext.Provider, {
              value: value as unknown as CardEnv,
              children: createElement(RunEnding, { run, bot, transcript, taskKey: "chat-1" }),
            }),
          }),
        )),
    );
    return tree.root.findAll(({ type }) => type === "button").map(textOf);
  };
  const over = new FilesNotSentError("too-large").line();
  expect(await buttons(over, "m1")).not.toContain("Try again");
  expect(await buttons(over)).toContain("Try again");
  expect(await buttons(new FilesNotSentError("no-room", "map.pdf").line(), "m1")).toContain(
    "Try again",
  );
});
