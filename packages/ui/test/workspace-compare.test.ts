// "Compare with…" on a file opened from the workspace, or from Changed in this task: which files it
// offers, which version of each is compared, and the way back. Mounted through the real pane on a
// stand-in bridge. Every name is made up.
import {
  initialState,
  type ClawtrateBridge,
  type TaskFile,
  type Transcript,
} from "@clawtrate/core";
import { FILE_GONE } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { expect, it } from "vitest";
import { stampTime } from "../src/format.ts";
import { FilesTab } from "../src/work/FilesTab.tsx";
import { act, byClass, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const at = (minute: number) => new Date(2026, 10, 12, 9, minute).getTime();
type Held = { text: string; at: number };

let tasks = 0;
/** The pane on a task whose bot's folder holds `held`, with a copy of beds.md sent in its chat. */
async function library(held: Record<string, Held>) {
  tasks += 1;
  const taskKey = `task-${tasks}`;
  let refused = false;
  const asked: string[] = [];
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...live, engine: true as const },
  };
  const transfer = (text: string) => ({
    ...{ id: null, chunks: 1 },
    data: Buffer.from(text).toString("base64"),
  });
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string; path: string }) => {
      const { type, path } = command;
      if (type === "listTaskFiles") {
        const files: TaskFile[] = ["beds.md", "paths.md"].map((name) => ({
          ...{ path: `plans/${name}`, workspacePath: `plans/${name}`, name, kind: "modified" },
          ...{ missing: false, size: 9, updatedAt: held[`plans/${name}`]!.at },
        }));
        return {
          ...{ key: taskKey, root: null, files, omitted: 0, checkedAt: 1, gitCheckout: null },
          folder: { kind: "workspace", sameAsWorkspace: true },
        };
      }
      if (type === "listWorkspace") {
        if (refused) throw new Error("not connected");
        const entries = path
          ? Object.entries(held).map(([each, { at }]) => ({
              ...{ path: each, name: each.split("/").pop()!, kind: "file", size: 9, updatedAt: at },
            }))
          : [{ path: "plans", name: "plans", kind: "directory", size: null, updatedAt: 1 }];
        const count = entries.length;
        return {
          ...{ botId: "parcel", path, entries, totalEntries: count, offset: 0 },
          ...{ nextOffset: count, checkedAt: 1, missing: false },
        };
      }
      asked.push(`${type} ${path ?? "sent copy"}`);
      if (type === "readChatFile") {
        const text = "Beans\nEarly peas\n";
        return {
          ...{ status: "content", mimeType: "text/plain", bytes: text.length },
          transfer: transfer(text),
        };
      }
      // As the engine's client says it.
      if (!held[path]) return { status: "failed", message: FILE_GONE, retryable: false };
      const { text, at } = held[path];
      return {
        ...{
          status: "content",
          kind: "text",
          mimeType: "text/plain",
          reader: "sessions.files.get",
        },
        facts: { name: path, path, size: text.length, updatedAt: at, mimeType: "text/plain" },
        ...{ bytes: text.length, hash: text, transfer: transfer(text) },
      };
    },
  } as unknown as ClawtrateBridge;
  const file = { artifactId: "a-1", messageId: "m-1", name: "beds.md", mimeType: "text/plain" };
  const item = { id: "m-1", role: "assistant", text: "", timestamp: at(5) };
  const transcript = {
    ...{ sessionKey: taskKey, runs: [], hasMore: false },
    items: [{ ...item, files: [{ ...file, sizeBytes: 17 }] }],
  } as unknown as Transcript;
  let tree!: Renderer;
  await act(
    () =>
      void (tree = create(
        createElement(FilesTab, {
          ...{ key: taskKey, bridge, taskKey, artifactRequest: null, visible: true, transcript },
          ...{ botId: "parcel", bot: "Parcel", bots: [], request: null, online: true },
          ...{ drawer: false, now: at(50), connectedAt: 1 },
          announce() {},
          onShowInChat: null,
          onPathChange() {},
        }),
      )),
  );
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 8; i += 1) await new Promise((done) => setTimeout(done, 0));
    });
  await settle();
  const find = (label: RegExp) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && label.test(String(node.props["aria-label"] ?? textOf(node))),
    )[0];
  const press = async (label: RegExp) => {
    const button = find(label);
    if (!button) throw new Error(`nothing to press for ${label}`);
    await act(() => (button.props.onClick as () => void)());
    await settle();
  };
  return {
    ...{ asked, find, press },
    refuse: (on: boolean) => void (refused = on),
    words: () =>
      tree.root
        .findAll((node) => typeof node.type === "string" && typeof node.props.children === "string")
        .map((node) => node.props.children)
        .join("\n"),
    choices: () => byClass(tree.root, "compare-choice").map(textOf),
    sides: () =>
      byClass(tree.root, "compare-sides")[0]!
        .findAll((node) => node.type === "p")
        .map(textOf),
    /** The changed lines, by the side they are on. */
    lines: () =>
      byClass(tree.root, "diff-line")
        .filter((line) => line.props["data-kind"] !== "same")
        .map((line) => `${line.props["data-kind"]} ${textOf(byClass(line, "lc")[0]!)}`)
        .map((line) => line.replace(/Only in the \w+ file: /, "")),
    bodyHidden: () => byClass(tree.root, "reader-body")[0]!.props.hidden === true,
  };
}

const folder = (): Record<string, Held> => ({
  "plans/beds.md": { text: "Beans\nPeas\n", at: at(10) },
  "plans/paths.md": { text: "Beans\nGravel\n", at: at(20) },
  "plans/map.png": { text: "", at: at(1) },
});
const IN = (name: string, minute: number) =>
  `${name}, in the workspace, changed ${stampTime(at(minute))}`;

it("#6743: two files of one folder are compared from Workspace and from Changed in this task, each side with its version, and closing goes back to the file", async () => {
  for (const from of ["workspace", "changed"]) {
    const held = folder();
    const pane = await library(held);
    if (from === "workspace") {
      await pane.press(/^Parcel's workspace/);
      await pane.press(/^plans/);
    }
    await pane.press(/^beds\.md, .*changed/);
    await pane.press(/^Compare beds\.md with another file$/);
    // The file open and a picture aren't offered. The copy sent earlier is, as what it is.
    expect(pane.choices()).toEqual([
      expect.stringMatching(/^beds\.md.*Sent /),
      expect.stringMatching(/^paths\.md.*In the workspace · changed /),
    ]);
    await pane.press(/^paths\.md/);
    expect(pane.sides()).toEqual([`− ${IN("beds.md", 10)}`, `+ ${IN("paths.md", 20)}`]);
    expect(pane.lines()).toEqual(["del Peas", "add Gravel"]);
    expect(pane.bodyHidden()).toBe(true);
    await pane.press(/^Close comparison$/);
    expect(pane.bodyHidden()).toBe(false);
    expect(pane.words()).toContain("beds.md");

    // Edited in place since: compared again, it is the file as it is now, at its new time.
    held["plans/paths.md"] = { text: "Beans\nBrick\n", at: at(30) };
    await pane.press(/^Compare beds\.md with another file$/);
    await pane.press(/^paths\.md/);
    expect(pane.sides()[1]).toBe(`+ ${IN("paths.md", 30)}`);
    expect(pane.lines()).toEqual(["del Peas", "add Brick"]);
    await pane.press(/^Close comparison$/);

    // The copy sent in the chat stays its own version, beside the file there now.
    await pane.press(/^Compare beds\.md with another file$/);
    await pane.press(/^beds\.md.*Sent/);
    expect(pane.sides()).toEqual([`− beds.md, sent ${stampTime(at(5))}`, `+ ${IN("beds.md", 10)}`]);
    expect(pane.lines()).toEqual(["del Early peas", "add Peas"]);
    await pane.press(/^Close comparison$/);

    // The other way round: from the other file, the same two versions on the same sides.
    await pane.press(/^Back/);
    await pane.press(/^paths\.md, .*changed/);
    await pane.press(/^Compare paths\.md with another file$/);
    await pane.press(/^beds\.md.*In the workspace/);
    expect(pane.sides()).toEqual([`− ${IN("beds.md", 10)}`, `+ ${IN("paths.md", 30)}`]);
    expect(pane.lines()).toEqual(["del Peas", "add Brick"]);
    // Back from there is the list it was opened from, with both files.
    await pane.press(/^Close comparison$/);
    await pane.press(/^Back/);
    expect(pane.find(/^beds\.md, .*changed/)).toBeDefined();
    expect(pane.find(/^paths\.md, .*changed/)).toBeDefined();
  }
});

it("#6743: a folder that can't be read or holds nothing to compare says so, with a way back", async () => {
  const held = folder();
  const pane = await library(held);
  await pane.press(/^beds\.md, .*changed/);
  pane.refuse(true);
  await pane.press(/^Compare beds\.md with another file$/);
  expect(pane.words()).toContain("The files to compare with couldn't be found.");
  pane.refuse(false);
  await pane.press(/^Try again$/);
  expect(pane.choices()).toHaveLength(2);
  await pane.press(/^Cancel$/);
  expect(pane.bodyHidden()).toBe(false);
});

it("#6743: a file edited while it was open is compared as it is now, on the side of its new time", async () => {
  for (const from of ["workspace", "changed"]) {
    const held = folder();
    const pane = await library(held);
    if (from === "workspace") {
      await pane.press(/^Parcel's workspace/);
      await pane.press(/^plans/);
    }
    await pane.press(/^beds\.md, .*changed/);
    held["plans/beds.md"] = { text: "Beans\nSquash\n", at: at(30) };
    await pane.press(/^Compare beds\.md with another file$/);
    await pane.press(/^paths\.md/);
    expect(pane.sides()).toEqual([`− ${IN("paths.md", 20)}`, `+ ${IN("beds.md", 30)}`]);
    expect(pane.lines()).toEqual(["del Gravel", "add Squash"]);
  }
});

it("#6743: a file removed while it was open, or once it was listed, is said to be gone as the pane says it", async () => {
  const held = folder();
  const pane = await library(held);
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^beds\.md, .*changed/);
  const beds = held["plans/beds.md"]!;
  delete held["plans/beds.md"];
  await pane.press(/^Compare beds\.md with another file$/);
  expect(pane.choices()).toEqual([]);
  expect(pane.words()).toContain(`Couldn't open beds.md. ${FILE_GONE}`);
  // It says a second try would find the same.
  expect(pane.find(/^Try again$/)).toBeUndefined();
  await pane.press(/^Cancel$/);
  held["plans/beds.md"] = beds;
  await pane.press(/^Compare beds\.md with another file$/);
  // The one chosen can go as well, after it was listed.
  delete held["plans/paths.md"];
  await pane.press(/^paths\.md/);
  expect(pane.words()).toContain(`Couldn't open paths.md. ${FILE_GONE}`);
  await pane.press(/^Close comparison$/);
  expect(pane.bodyHidden()).toBe(false);
});
