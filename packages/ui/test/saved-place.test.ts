// After a save on this computer, the button that shows the file in its folder (#8996), on each
// screen that saves something of a bot's. The host stands in for the desktop's: it answers each save
// with a receipt, and a press asks it for that one alone. A picture's own is in save-original.test.ts.
import {
  initialState,
  type ChatFile,
  type ClawtrateBridge,
  type ClawtrateState,
  type FileRead,
  type SavedPlace,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AppHistory } from "../src/apps/AppHistory.tsx";
import { BotFiles } from "../src/BotFiles.tsx";
import { saveView } from "../src/bots/file-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { FilesSaved, MessageFilesProvider, useMessageFiles } from "../src/MessageFiles.tsx";
import type { MessageFiles } from "../src/message-files.ts";
import { ReplyCodeBlock } from "../src/work/CodeBlock.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

vi.mock("../src/bots/Dialog.tsx", () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  Confirm: () => null,
}));
setUpRailWorld();

const SHOW = "Show in File Explorer";
const MISSING = "Couldn’t find the saved file.";
const SHOWN = { gatewayId: "engine-a", target: 1, connectedAt: 1 };
const STAMP = { gatewayId: "engine-a", target: 1 };
const state: ClawtrateState = {
  ...initialState,
  connection: { ...initialState.connection, ...SHOWN, status: "connected", engine: true },
};
const file = (id: string, name = `${id}.zip`): ChatFile => ({
  ...{ artifactId: id, name, mimeType: "application/zip", sizeBytes: 900 },
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

/** The desktop's host: each save gives a receipt of its own, and `there` says if its file still is. */
function desktop(more: object = {}) {
  let saves = 0;
  const place = (): SavedPlace => ({ id: `place-${(saves += 1)}`, showLabel: SHOW });
  const saved = async ({ name }: { name: string }) => ({
    ...{ status: "saved" as const, name, place: place() },
  });
  const there = vi.fn(async (_id: string) => true);
  const bridge = {
    ...{ getState: () => state, subscribe: () => () => {}, send: async () => {}, invoke: vi.fn() },
    ...{ save: saved, saveHanded: saved, saveWorkFile: saved, saveAppExport: saved },
    saveHandedFiles: async ({ fileIds }: { fileIds: string[] }) => ({
      ...{ status: "done", files: fileIds.map((name) => ({ status: "saved", name })) },
      place: place(),
    }),
    showPicture: there,
    ...more,
  } as unknown as ClawtrateBridge;
  return { bridge, there };
}

async function draw(bridge: ClawtrateBridge, children: ReactNode) {
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }), {
      createNodeMock: () => ({
        ...{ focus() {}, contains: () => false, querySelector: () => null, closest: () => null },
        ...{ querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
        getAttribute: () => null,
      }),
    });
  });
  await settle();
}
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));
/** Every word on screen, in order. */
const words = () => {
  const said = (node: unknown): string =>
    Array.isArray(node)
      ? node.map(said).join("")
      : typeof node === "string"
        ? node
        : said((node as { children?: unknown } | null)?.children ?? []);
  return said((tree as unknown as { toJSON(): unknown }).toJSON());
};
const buttons = (name: string) =>
  tree!.root
    .findAll(
      ({ type, props }) =>
        type === "button" && (props["aria-label"] === name || props["aria-label"] === undefined),
    )
    .filter((each) => each.props["aria-label"] === name || textOf(each) === name);
async function press(name: string) {
  const [button] = buttons(name);
  if (!button) throw new Error(`nothing to press for ${name}`);
  await act(async () => (button.props.onClick as (event: object) => void)({ detail: 1 }));
  await settle();
}

/** Saves, then: the words and the button, one press that shows it, and one after the file went. */
async function shows(there: ReturnType<typeof desktop>["there"], said: string, id = "place-1") {
  expect(words()).toContain(`${said}${SHOW}`);
  expect(buttons(SHOW)).toHaveLength(1);
  await press(SHOW);
  expect(there.mock.calls).toEqual([[id]]);
  expect(words()).toContain(`${said}${SHOW}`);
  there.mockResolvedValue(false);
  await press(SHOW);
  expect(there.mock.calls).toEqual([[id], [id]]);
  expect(words()).toContain(MISSING);
  expect(words()).not.toContain(said);
  expect(buttons(SHOW)).toHaveLength(0);
}

describe("#8996: a saved file offers to show where it is", () => {
  it("#8996: on its card, and a second save has a button of its own", async () => {
    const { bridge, there } = desktop();
    await draw(bridge, createElement(BotFiles, { taskKey: "t1", files: [file("plan")] }));
    expect(buttons(SHOW)).toHaveLength(0);
    await press("Save plan.zip");
    await shows(there, "Saved.");
    there.mockClear().mockResolvedValue(true);
    await press("Save plan.zip");
    await shows(there, "Saved.", "place-2");
  });

  it("#8996: a host that can't look says so as well", async () => {
    const { bridge, there } = desktop();
    await draw(bridge, createElement(BotFiles, { taskKey: "t1", files: [file("plan")] }));
    await press("Save plan.zip");
    there.mockRejectedValue(new Error("not the app's page"));
    await press(SHOW);
    expect(words()).toContain(MISSING);
    expect(words()).not.toContain("app's page");
  });

  it.each([
    [1, "Saved plan.zip"],
    [3, "Saved 3 files"],
  ])("#8996: from a message's menu, %i at once with one button", async (count, said) => {
    const files = ["plan", "notes", "costs"].slice(0, count).map((id) => file(id));
    const message: MessageFiles = { ...{ key: "m1", alone: true, files }, first: "i1", last: "i1" };
    const announce = vi.fn();
    const Menu = () =>
      createElement("button", {
        ...{ type: "button", "aria-label": "Save them" },
        onClick: useMessageFiles("m1")!.save,
      });
    const { bridge, there } = desktop();
    await draw(
      bridge,
      createElement(
        MessageFilesProvider,
        { taskKey: "t1", items: [], messages: [message], announce, children: null },
        createElement(Menu),
        createElement(FilesSaved, { itemId: "i1" }),
      ),
    );
    await press("Save them");
    await shows(there, said);
    // Its line stands in no live region, so both are said.
    expect(announce.mock.calls).toEqual([[said], [MISSING]]);
  });

  it.each(["a file sent in the chat", "a file of the bot's folder"])(
    "#8996: in the preview of %s, with the words on screen",
    async (kind) => {
      const { bridge, there } = desktop({
        invoke: async (command: { type: string }) => {
          if (command.type === "readChatFile") return { status: "too-large", limit: 5_242_880 };
          if (command.type === "listWorkspace")
            return {
              ...{ botId: "parcel", path: "", totalEntries: 1, offset: 0, nextOffset: 1 },
              ...{ checkedAt: 1, missing: false },
              entries: [
                { path: "slip.zip", name: "slip.zip", kind: "file", size: 9, updatedAt: 1 },
              ],
            };
          if (command.type === "readWorkspaceFile")
            return {
              status: "cannot-show",
              facts: {
                ...{ name: "slip.zip", path: "slip.zip", size: 2e7 },
                updatedAt: 1,
                mimeType: null,
              },
              limit: { code: "text-too-large", size: 2e7, limit: 5_242_880, savable: true },
            } satisfies FileRead;
          return {
            ...{
              key: "folder",
              root: null,
              files: [],
              omitted: 0,
              checkedAt: 1,
              gitCheckout: null,
            },
            folder: { kind: "workspace", sameAsWorkspace: true },
          };
        },
      });
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      onTestFinished(() => void vi.unstubAllGlobals());
      const announce = vi.fn();
      const sent = kind === "a file sent in the chat";
      // The pane opens a task where it was left, so each has one of its own.
      const taskKey = sent ? "sent" : "folder";
      const opened = {
        ...{ taskKey, sentAt: null, shown: SHOWN, openedOn: SHOWN },
        nonce: 1,
      };
      await draw(
        bridge,
        createElement(FilesTab, {
          ...{ bridge, taskKey, connectedAt: 1, visible: true, online: true, now: 0 },
          artifactRequest: sent ? { ...opened, rowId: "row-1", file: file("slip") } : null,
          ...{ botId: "parcel", bot: "Parcel", bots: [], transcript: undefined, request: null },
          ...{ drawer: false, onShowInChat: null },
          announce,
          onPathChange() {},
        }),
      );
      if (!sent) {
        for (const label of [/^Parcel's workspace/, /^slip\.zip/]) {
          const [row] = tree!.root.findAll(
            ({ type, props }) => type === "button" && label.test(String(props["aria-label"])),
          );
          await act(async () => (row!.props.onClick as () => void)());
          await settle();
        }
      }
      await press("Save slip.zip");
      const [line] = tree!.root.findAll(({ props }) => props.className === "files-alert");
      expect(line!.props["data-tone"]).toBe("quiet");
      await shows(there, "Saved slip.zip");
      // Said once each: the line itself is no live region.
      expect(line!.props.role).toBeUndefined();
      expect(announce.mock.calls).toEqual([["Saved slip.zip"], [MISSING]]);
    },
  );

  it("#8996: under a page's source saved from an answer, and again once that file is gone", async () => {
    const { bridge, there } = desktop();
    const page = { kind: "html", first: false, refusal: null } as never;
    await draw(
      bridge,
      createElement(ReplyCodeBlock, { text: "<p>Hello</p>\n", language: "html", page }),
    );
    await press("Save source");
    await shows(there, "Saved visual.html");
    // The line stays while it saves again: the button is back for the new file.
    there.mockClear().mockResolvedValue(true);
    await press("Save source");
    await shows(there, "Saved visual.html", "place-2");
  });

  it("#8996: after an app's export", async () => {
    const app = {
      ...{ id: "a", name: "Seeds", icon: "leaf", tint: "moss", changed: 1, versions: [] },
      collections: [],
    };
    const { bridge, there } = desktop({ invoke: async () => app });
    await draw(
      bridge,
      createElement(AppHistory, {
        ...{ page: "Export", unsaved: 0, appId: "a", stamp: STAMP, interactive: true },
        ...{ manages: true, phone: false, version: 1 },
        onPreview() {},
        onClose() {},
      }),
    );
    await act(async () => {
      const [first] = tree!.root.findAll(
        ({ type, props }) => type === "button" && props["aria-label"] === undefined,
      );
      (first!.props.onClick as () => void)();
    });
    await settle();
    await shows(there, "Saved Seeds.json");
  });

  it("#8996: a bot's export carries the place its save gave, and no other ending does", () => {
    const place = { id: "place-1", showLabel: SHOW };
    const name = "wren.clawtrate-bot.json";
    expect(saveView({ status: "saved", name, place }, 900)).toMatchObject({ done: true, place });
    expect(saveView("download", 900)).not.toHaveProperty("place");
    for (const target of ["saved-anyway", "unknown"] as const)
      expect(
        saveView({ status: "failed", message: "The disk is full.", target }, 900),
      ).not.toHaveProperty("place");
  });
});

describe("#8996: no button where the save gave no place", () => {
  it("#8996: the same file was there already, or the dialog was closed", async () => {
    const ends = [
      { status: "failed", message: "The file changed.", target: "saved-anyway" },
      { status: "cancelled" },
    ];
    const { bridge } = desktop({ saveHanded: async () => ends.shift() });
    await draw(bridge, createElement(BotFiles, { taskKey: "t1", files: [file("plan")] }));
    await press("Save plan.zip");
    expect(words()).toContain("The file already there has the same contents.");
    expect(buttons(SHOW)).toHaveLength(0);
    await press("Save plan.zip");
    expect(buttons(SHOW)).toHaveLength(0);
  });

  it("#8996: a browser's download, which goes where the browser says", async () => {
    const link = { style: {}, click() {}, remove() {} };
    const doc = document as unknown as Record<string, unknown>;
    Object.assign(doc, { createElement: () => link });
    Object.assign(doc.body as object, { appendChild() {} });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL() {} });
    onTestFinished(() => {
      vi.unstubAllGlobals();
      delete doc.createElement;
    });
    const { bridge } = desktop({
      ...{ save: undefined, saveHanded: undefined, showPicture: undefined },
      invoke: async () => ({
        ...{ status: "content", mimeType: "application/zip", bytes: 2 },
        transfer: { id: null, chunks: 1, data: "aGk=" },
      }),
    });
    await draw(bridge, createElement(BotFiles, { taskKey: "t1", files: [file("plan")] }));
    await press("Save plan.zip");
    expect(words()).toContain("Handed to your browser's downloads.");
    expect(buttons(SHOW)).toHaveLength(0);
  });
});
