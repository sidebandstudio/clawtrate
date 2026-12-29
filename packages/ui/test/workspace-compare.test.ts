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
import { expect, it, onTestFinished, vi } from "vitest";
import { stampTime } from "../src/format.ts";
import { FilesTab } from "../src/work/FilesTab.tsx";
import { COMPARE_WORDS } from "../src/work/ReaderCompare.tsx";
import {
  act,
  byClass,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const at = (minute: number) => new Date(2026, 10, 12, 9, minute).getTime();
/** `large`: past what the reader shows, and still saved whole. */
type Held = { text: string; at: number; large?: true; missing?: true; picture?: true };

let tasks = 0;
/** The pane on a task whose bot's folder holds `held`, with a copy of beds.md sent in its chat. */
async function library(held: Record<string, Held>, clip?: (files: TaskFile[]) => TaskFile[]) {
  tasks += 1;
  const taskKey = `task-${tasks}`;
  let refused = false;
  const asked: string[] = [];
  const saved: unknown[] = [];
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const task = { key: taskKey, filesRev: 1 };
  const state = {
    ...initialState,
    tasksByBot: { parcel: [task] },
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
    save: async ({ name, data }: { name: string; data: ArrayBuffer }) => {
      saved.push({ name, text: Buffer.from(data).toString() });
      return { status: "saved", name };
    },
    saveWorkFile: async (file: { name: string }) => {
      saved.push(file);
      return { status: "saved", name: file.name };
    },
    invoke: async (command: { type: string; path: string }) => {
      const { type, path } = command;
      if (type === "listTaskFiles") {
        const files: TaskFile[] = Object.entries(held).map(([each, { at, missing }]) => ({
          ...{ path: each, workspacePath: each, name: each.split("/").pop()!, kind: "modified" },
          ...{ missing: !!missing, size: missing ? null : 9, updatedAt: at },
        }));
        const rows = clip?.(files) ?? files;
        return {
          ...{
            key: taskKey,
            root: null,
            files: rows,
            omitted: files.length - rows.length,
            checkedAt: 1,
            gitCheckout: null,
          },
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
      if (!held[path] || held[path].missing)
        return { status: "failed", message: FILE_GONE, retryable: false };
      const { text, at, large, picture } = held[path];
      if (large)
        return {
          status: "cannot-show",
          facts: { name: path, path, size: 2e7, updatedAt: at, mimeType: null },
          limit: { code: "text-too-large", size: 2e7, limit: 5_242_880, savable: true },
        };
      const mimeType = picture ? "image/png" : "text/plain";
      return {
        ...{
          status: "content",
          kind: picture ? "image" : "text",
          mimeType,
          reader: "sessions.files.get",
        },
        facts: { name: path, path, size: text.length, updatedAt: at, mimeType },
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
  const draw = (visible: boolean) =>
    createElement(FilesTab, {
      ...{ key: taskKey, bridge, taskKey, artifactRequest: null, visible, transcript },
      ...{ botId: "parcel", bot: "Parcel", bots: [], request: null, online: true },
      ...{ drawer: false, now: at(50), connectedAt: 1 },
      announce() {},
      onShowInChat: null,
      onPathChange() {},
    });
  await act(() => void (tree = create(draw(true))));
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
    ...{ asked, saved, taskKey, find, press, tree },
    changed: async () => {
      task.filesRev++;
      await act(async () => tree.update(draw(true)));
      await settle();
    },
    visible: async (value: boolean) => {
      await act(() => tree.update(draw(value)));
      await settle();
    },
    content: () => drawnText(byClass(tree.root, "reader-body")[0]!),
    missing: () =>
      tree.root.findAll((node) => node.props["data-testid"] === "reader-missing").map(textOf),
    /** Compare and Save over the open file, in their order. */
    bar: () =>
      tree.root
        .findAll((node) => node.type === "button")
        .map((node) => String(node.props["aria-label"] ?? textOf(node)))
        .filter((label) => /^(Compare|Save) /.test(label)),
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
    await pane.press(/^Swap/);
    expect(pane.sides()).toEqual([`− ${IN("paths.md", 20)}`, `+ ${IN("beds.md", 10)}`]);
    expect(pane.lines()).toEqual(["del Gravel", "add Peas"]);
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

it("#6742: beside Compare, a small file saves what is open and one too large to show saves whole by where it is, from Workspace and from Changed in this task", async () => {
  for (const from of ["workspace", "changed"]) {
    const pane = await library({
      ...folder(),
      "plans/log.md": { text: "", at: at(40), large: true },
    });
    if (from === "workspace") {
      await pane.press(/^Parcel's workspace/);
      await pane.press(/^plans/);
    }
    await pane.press(/^beds\.md, .*changed/);
    expect(pane.bar()).toEqual(["Compare beds.md with another file", "Save beds.md"]);
    // The large one is offered, and says why it can't be compared.
    await pane.press(/^Compare /);
    await pane.press(/^log\.md/);
    expect(pane.words()).toContain(COMPARE_WORDS.tooLong);
    await pane.press(/^Close comparison$/);
    await pane.press(/^Save beds\.md$/);
    expect(pane.saved).toEqual([{ name: "beds.md", text: "Beans\nPeas\n" }]);

    await pane.press(/^Back/);
    await pane.press(/^log\.md, .*changed/);
    expect(pane.words()).toContain("Files up to 5 MB are shown here.");
    expect(new Set(pane.bar())).toEqual(new Set(["Save log.md"]));
    await pane.press(/^Save log\.md$/);
    const path = "plans/log.md";
    expect(pane.saved.slice(1)).toEqual([
      {
        file:
          from === "workspace"
            ? { kind: "workspace", botId: "parcel", path }
            : { kind: "task", key: pane.taskKey, path },
        name: "log.md",
        stamp: { gatewayId: "engine-a", target: 1 },
      },
    ]);
  }
});

it("#7510: a recorded workspace edit refreshes the open file, Copy and Save while Library stays visible", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const held = folder();
  const pane = await library(held);
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^beds\.md, .*changed/);
  expect(pane.content()).toContain("Peas");
  const reads = () => pane.asked.filter((each) => each === "readWorkspaceFile plans/beds.md");
  const initial = reads().length;
  expect(initial).toBeGreaterThan(0);
  held["plans/paths.md"]!.at = at(35);
  await pane.changed();
  expect(reads()).toHaveLength(initial);
  const text = "Beans\nRadishes\n";
  // The event can predate the disk time of the previous read.
  held["plans/beds.md"] = { text, at: at(8) };
  await pane.changed();
  expect(pane.content()).toContain("Radishes");
  expect(reads()).toHaveLength(initial + 1);
  await pane.press(/^Copy the text of beds\.md$/);
  expect(writeText).toHaveBeenCalledWith(text);
  await pane.press(/^Save beds\.md$/);
  expect(pane.saved).toEqual([{ name: "beds.md", text }]);
  held["plans/beds.md"]!.missing = true;
  await pane.changed();
  expect(pane.missing()).toEqual([expect.stringContaining("Showing what was loaded at")]);
  expect(pane.content()).toContain("Radishes");
});

it("#7510: the first edit in this chat refreshes a workspace file opened before it was listed", async () => {
  const held = folder();
  let touched = false;
  const pane = await library(held, (files) =>
    touched ? files : files.filter((file) => file.path !== "plans/beds.md"),
  );
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^beds\.md, .*changed/);
  expect(pane.content()).toContain("Peas");

  touched = true;
  const text = "Beans\nRadishes\n";
  held["plans/beds.md"] = { text, at: at(35) };
  await pane.changed();
  expect(pane.content()).toContain("Radishes");
  await pane.press(/^Save beds\.md$/);
  expect(pane.saved).toEqual([{ name: "beds.md", text }]);
});

it("#7510: a clipped list leaves the open comparison alone and a matching edit is ready when it closes", async () => {
  const held = folder();
  let clipped = true;
  const pane = await library(held, (files) =>
    clipped ? [{ ...files[0]!, worksOn: "studio", updatedAt: at(30) }, files[1]!] : files,
  );
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^beds\.md, .*changed/);
  await pane.press(/^Compare beds\.md with another file$/);
  await pane.press(/^paths\.md/);
  const reads = () =>
    pane.asked.filter((each) => each === "readWorkspaceFile plans/beds.md").length;
  const initial = reads();
  // The first local row arrives late, drops out and comes back unchanged.
  clipped = false;
  await pane.changed();
  expect(reads()).toBe(initial);
  clipped = true;
  await pane.changed();
  expect(reads()).toBe(initial);
  clipped = false;
  await pane.changed();
  expect(reads()).toBe(initial);

  const text = "Beans\nRadishes\n";
  held["plans/beds.md"] = { text, at: at(35) };
  await pane.changed();
  expect(reads()).toBe(initial + 1);
  expect(pane.lines()).toEqual(["del Peas", "add Gravel"]);
  await pane.press(/^Close comparison$/);
  expect(pane.content()).toContain("Radishes");
  await pane.press(/^Save beds\.md$/);
  expect(pane.saved).toEqual([{ name: "beds.md", text }]);
});

it("#7375: returning to Library refreshes a changed task file and marks the last copy when it is gone", async () => {
  const held = folder();
  const pane = await library(held);
  await pane.press(/^beds\.md, .*changed/);
  expect(pane.content()).toContain("Peas");
  await pane.visible(false);
  // The task's last event time did not move when another task replaced the file.
  held["plans/beds.md"] = { text: "Beans\nRadishes\n", at: at(10) };
  await pane.visible(true);
  expect(pane.content()).toContain("Radishes");
  await pane.press(/^Save beds\.md$/);
  expect(pane.saved).toEqual([{ name: "beds.md", text: "Beans\nRadishes\n" }]);

  await pane.visible(false);
  held["plans/beds.md"]!.missing = true;
  await pane.visible(true);
  expect(pane.missing()).toEqual([expect.stringContaining("Showing what was loaded at")]);
  expect(pane.content()).toContain("Radishes");

  await pane.visible(false);
  held["plans/beds.md"] = { text: "Carrots\n", at: at(10) };
  await pane.visible(true);
  expect(pane.missing()).toEqual([]);
  expect(pane.content()).toContain("Carrots");
});

it("#7378: Copy cells keeps the selection on return only while the table has the same contents", async () => {
  const path = "plans/crops.csv";
  const held = { [path]: { text: "Crop,Count\nBeans,1\nPeas,2\n", at: at(1) } };
  const pane = await library(held);
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^crops\.csv/);
  const grid = pane.tree.root.findAllByProps({ role: "grid" })[0]!;
  await act(() =>
    (grid.props.onKeyDown as (event: unknown) => void)({
      key: "a",
      ctrlKey: true,
      metaKey: true,
      preventDefault() {},
    }),
  );
  const selection = () => byClass(pane.tree.root, "table-selection");
  expect(selection()).toHaveLength(1);
  await pane.visible(false);
  held[path].at = at(2);
  await pane.visible(true);
  expect(selection()).toHaveLength(1);
  await pane.visible(false);
  held[path].text = "Crop,Count\nCarrots,3\n";
  await pane.visible(true);
  expect(pane.content()).toContain("Carrots");
  expect(selection()).toHaveLength(0);
});

it("#7382: the reader tries a replacement picture after the previous one could not be drawn", async () => {
  const held = folder();
  const path = "plans/map.png";
  held[path] = { picture: true, text: "part", at: at(1) };
  const pane = await library(held);
  await pane.press(/^Parcel's workspace/);
  await pane.press(/^plans/);
  await pane.press(/^map\.png/);
  const images = () =>
    pane.tree.root.findAll((node) => node.type === "img" && node.props.alt === "map.png");
  const first = images()[0]!;
  await act(() => (first.props.onError as () => void)());
  expect(images()).toHaveLength(0);
  await pane.visible(false);
  held[path] = { picture: true, text: "complete", at: at(2) };
  await pane.visible(true);
  expect(images()).toHaveLength(1);
  expect(images()[0]!.props.src).toBe(
    "data:image/png;base64," + Buffer.from("complete").toString("base64"),
  );
});
