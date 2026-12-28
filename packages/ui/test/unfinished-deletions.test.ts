// The permanent deletions that didn't finish: what their rows say and do, and the notice as the app
// opens. The engine is a stand-in, and every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type DeletedBot,
  type UnfinishedDeletion,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, useEffect, useState } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { UNFINISHED_WORDS, unfinishedLine } from "../src/bots/unfinished-words.ts";
import { useActionRunner, type RailNotice } from "../src/RailActions.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
type Renderer = { root: Node; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const window = { front: true };
let state: ClawtrateState;
let bridge: ClawtrateBridge;
vi.mock("../src/window-front.ts", () => ({ useWindowInFront: () => window.front }));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));
vi.mock("../src/bots/Dialog.tsx", () => ({
  Confirm: (props: Record<string, unknown>) =>
    createElement(
      "dialog",
      {},
      String(props.title),
      String(props.text),
      createElement("button", { onClick: props.onAction }, `Yes, ${String(props.action)}`),
      createElement("button", { onClick: props.onCancel }, "Cancel"),
    ),
}));
const { UnfinishedDeletions, useDeletionNotices } =
  await import("../src/bots/UnfinishedDeletions.tsx");

const OLD: UnfinishedDeletion = {
  ...{ id: "ada-5", name: "Ada", botId: "ada", path: "/bots/.removed/ada-5" },
};
const BUSY: UnfinishedDeletion = {
  ...{ id: "7", name: "Otto", path: "/bots/.removed/otto-6", filesLeft: "busy", triedAt: 5 },
};
const CHANGED: UnfinishedDeletion = { ...BUSY, id: "8", name: "Iris", filesLeft: "changed" };

let view: Renderer | undefined;
let sent: BridgeCommand[];
let left: UnfinishedDeletion[] | Error;
let deleted: DeletedBot[] = [];
let outcome: { folder?: "trash" | "deleted"; filesLeft?: UnfinishedDeletion["filesLeft"] } | Error;
const said: string[] = [];
afterEach(async () => {
  await act(() => view?.unmount());
  view = undefined;
  said.length = 0;
  deleted = [];
  window.front = true;
});

function engine(first: typeof left, more: Partial<ClawtrateState["connection"]> = {}) {
  sent = [];
  left = first;
  outcome = {};
  state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", engine: true, canManage: true, gatewayId: "gw", computer: "Atlas" },
      ...more,
    },
  };
  const invoke = async (command: BridgeCommand) => {
    if (command.type === "listDeletedBots") return { bots: deleted };
    sent.push(command);
    if (command.type === "finishDeletion") {
      if (outcome instanceof Error) throw outcome;
      if (outcome.filesLeft === undefined && Array.isArray(left))
        left = left.filter(({ id }) => id !== command.id);
      return outcome;
    }
    if (command.type === "dismissDeletion" && Array.isArray(left))
      return void (left = left.filter(({ id }) => id !== command.id));
    if (left instanceof Error) throw left;
    return left;
  };
  bridge = { invoke } as unknown as ClawtrateBridge;
}
const draw = () =>
  act(async () => {
    view = create(
      createElement(UnfinishedDeletions, { announce: (words: string) => void said.push(words) }),
    );
  });
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(view!.root);
const buttons = () => view!.root.findAll(({ type }) => type === "button");
const press = (label: string, nth = 0) =>
  act(async () => {
    const found = buttons().filter((each) => textOf(each) === label)[nth]!;
    (found.props.onClick as () => void)();
  });
const asked = () => sent.filter(({ type }) => type !== "listUnfinishedDeletions");

it("#6133: each says what is still there and why, and only one that can be tried has Delete", async () => {
  engine([OLD, BUSY, CHANGED]);
  await draw();
  expect(text()).toContain("Unfinished deletions");
  expect(text()).toContain("Clawtrate couldn't finish deleting Ada");
  expect(text()).toContain("Its chats and files are still on Atlas.");
  expect(text()).toContain(
    "Its chats were deleted, but files are still on Atlas. One is open in another program. Close it, then press Delete.",
  );
  expect(text()).toContain("couldn't verify this was still the bot's folder, so it left it alone.");
  expect(text()).toContain("Its folder: /bots/.removed/ada-5");
  // Something else is there now.
  expect(text()).toContain("Where its folder was: /bots/.removed/otto-6");
  expect(text()).toContain("tries again the next time the engine starts");
  expect(buttons().filter((each) => textOf(each) === "Delete")).toHaveLength(2);
  expect(asked()).toEqual([]);
});

it("#6133: a bot whose chats are still there is deleted after a yes, and nothing before it", async () => {
  engine([OLD]);
  await draw();
  await press("Delete");
  expect(text()).toContain("Delete Ada's chats and files?");
  await press("Cancel");
  expect(asked()).toEqual([]);
  await press("Delete");
  await press("Yes, Delete");
  expect(asked()).toEqual([{ type: "finishDeletion", id: "ada-5" }]);
  expect(buttons()).toEqual([]);
  expect(text()).toBe("Unfinished deletionsAda is deleted");
});

it("#6133: where there's a Trash only the chats are said to be gone for good, and the folder to be in it", async () => {
  engine([{ ...OLD, trash: true }, BUSY]);
  await draw();
  await press("Delete");
  expect(text()).toContain("Its chats can't be brought back.");
  outcome = { folder: "trash" };
  await press("Yes, Delete");
  expect(text()).toContain("Ada is deletedIts folder is in the Trash on Atlas.");
  expect(said).toEqual(["Ada is deleted. Its folder is in the Trash on Atlas."]);
  outcome = { folder: "deleted" };
  await press("Delete");
  expect(text()).toContain("Otto is deleted, with its folder");
  expect(text()).not.toContain("Trash");
});

it("#6133: a folder that isn't there is said to be missing, never to have open files", () => {
  const NO_FOLDER =
    "Clawtrate can't find its folder now, for example because its disk isn't connected.";
  const lines = (left: UnfinishedDeletion) => [
    unfinishedLine(left, "Atlas"),
    UNFINISHED_WORDS.unsure(left, "Atlas").text,
  ];
  const { path: _path, ...busy } = BUSY;
  expect(lines({ ...busy, missing: "folder" })[0]).toBe(`Its chats were deleted. ${NO_FOLDER}`);
  expect(lines({ ...busy, filesLeft: "changed", missing: "folder" })).toEqual([
    `Its chats were deleted. ${NO_FOLDER}`,
    `${NO_FOLDER} If it comes back, Clawtrate leaves it there and won't show it here.`,
  ]);
  expect(lines({ ...busy, filesLeft: "unavailable", missing: "bots" })[0]).toBe(
    "Its chats were deleted. Clawtrate can't find the bots folder now, so it couldn't finish.",
  );
  const { path: _old, ...old } = OLD;
  expect(lines({ ...old, missing: "folder" })).toEqual([
    `Its chats are still on Atlas. ${NO_FOLDER}`,
    `Ada's chats stay on Atlas, and you can't delete them here any more. ${NO_FOLDER}`,
  ]);
});

it("#6133: one that another window deletes now says so, can't be pressed, and is read until that ends", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  engine([OLD]);
  await draw();
  // The other window was first.
  left = [{ ...OLD, deleting: true }];
  outcome = new Error("It's being deleted.");
  await press("Delete");
  await press("Yes, Delete");
  expect(text()).toContain("Clawtrate couldn't finish deleting AdaIt's being deleted.");
  expect(text()).not.toContain("Couldn't do that");
  expect(said).toEqual(["It's being deleted."]);
  const before = asked().length;
  for (const label of ["Delete…", "Dismiss"]) {
    await press(label);
    // No question opens either.
    expect(text()).not.toContain("Cancel");
  }
  expect(asked()).toHaveLength(before);
  left = [BUSY];
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(text()).toContain("Clawtrate couldn't finish deleting Otto");
  const reads = sent.length;
  await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
  expect(sent).toHaveLength(reads);
});

it("#6133: a refused Delete whose row went meanwhile is said in its place, not shown as deleted", async () => {
  engine([OLD, BUSY]);
  await draw();
  // Another window dismissed it.
  left = [BUSY];
  outcome = new Error("It isn't on this list any more, and nothing was deleted.");
  await press("Delete");
  await press("Yes, Delete");
  const words = "Couldn't do that: It isn't on this list any more, and nothing was deleted.";
  expect(text()).toContain(`Unfinished deletionsAda${words}`);
  expect(text()).not.toContain("is deleted");
  expect(said).toEqual([words]);
  // The last row too: a list that is empty now says nothing of it being finished.
  left = [];
  outcome = new Error("It's being deleted.");
  await press("Delete");
  expect(text()).toBe("Unfinished deletionsOttoIt was already being deleted.");
  expect(said.at(-1)).toBe("It was already being deleted.");
});

it("#6133: what was said or asked of one computer's deletions goes with a switch to another", async () => {
  const other = () =>
    act(async () => {
      state = { ...state, connection: { ...state.connection, gatewayId: "other" } };
      view!.update(createElement(UnfinishedDeletions, { announce: () => {} }));
    });
  engine([OLD, BUSY]);
  await draw();
  await press("Delete", 1);
  expect(text()).toContain("Otto is deleted");
  left = [];
  await other();
  expect(text()).toBe("");
  engine([OLD]);
  await act(() => view!.unmount());
  await draw();
  await press("Delete");
  expect(text()).toContain("Delete Ada's chats and files?");
  await other();
  expect(text()).not.toContain("Delete Ada's chats and files?");
});

it("#6133: a file still held is said on its row, and so is a request that failed", async () => {
  engine([BUSY]);
  await draw();
  outcome = { filesLeft: "busy" };
  await press("Delete");
  expect(text()).toContain("It still couldn't be deleted. Its chats were deleted, but files");
  expect(said).toEqual(["It still couldn't be deleted."]);
  outcome = new Error("The connection closed.");
  await press("Delete");
  expect(text()).toContain("Couldn't do that: The connection closed.");
});

it("#6133: Dismiss asks first where the deletion can't be finished here afterwards", async () => {
  engine([OLD, BUSY]);
  await draw();
  await press("Dismiss", 1);
  expect(asked()).toEqual([{ type: "dismissDeletion", id: "7" }]);
  await press("Dismiss");
  expect(text()).toContain("Ada's chats and files stay on Atlas");
  await press("Yes, Dismiss");
  expect(asked()).toEqual([
    { type: "dismissDeletion", id: "7" },
    { type: "dismissDeletion", id: "ada-5" },
  ]);
});

it("#6133: nobody who may not delete a bot is shown any, nor is it asked for", async () => {
  engine([OLD], { canManage: false });
  await draw();
  expect(text()).toBe("");
  expect(sent).toEqual([]);
  await act(() => view!.unmount());
  engine(new Error("The connection closed."));
  await draw();
  expect(text()).toContain("couldn't read which deletions didn't finish");
});

it("#6133: a notice says once what was left as the app opened, and not what a deletion leaves later", async () => {
  engine([OLD, BUSY]);
  const notices: RailNotice[] = [];
  const see = vi.fn<() => void>();
  const tell = (notice: RailNotice) => void notices.push(notice);
  const Notice = ({ free }: { free: boolean }) => (
    useDeletionNotices(free, tell, see, () => {}),
    null
  );
  const show = (free: boolean) =>
    act(async () => {
      if (view) view.update(createElement(Notice, { free }));
      else view = create(createElement(Notice, { free }));
    });
  await show(false);
  expect(notices).toEqual([]);
  await show(true);
  await show(false);
  await show(true);
  expect(notices.map(({ text: words }) => words)).toEqual([
    "Clawtrate couldn't finish deleting 2 bots.",
  ]);
  notices[0]!.action!.onSelect();
  expect(see).toHaveBeenCalledOnce();

  await act(() => view!.unmount());
  view = undefined;
  notices.length = 0;
  engine([]);
  await show(true);
  left = [CHANGED];
  state = { ...state, connection: { ...state.connection, hello: 1 } };
  await show(true);
  expect(sent).toHaveLength(2);
  expect(notices).toEqual([]);
});

it("#6133: what others deleted and what didn't finish are each said, one after the other", async () => {
  engine([BUSY]);
  deleted = [{ id: 3, name: "Iris", at: 5, forGood: true, by: "Kim" }];
  // The one place both share, as the sidebar keeps it: what comes takes the place of what was there.
  const seen: string[] = [];
  let close = () => {};
  const Sidebar = () => {
    const [notice, setNotice] = useState<RailNotice | null>(null);
    close = () => setNotice(null);
    useEffect(() => void (notice && seen.push(notice.text)), [notice]);
    useDeletionNotices(notice === null, setNotice, close, () => {});
    return null;
  };
  await act(async () => {
    view = create(createElement(Sidebar));
  });
  expect(seen).toEqual([expect.stringContaining("Iris")]);
  await act(async () => close());
  expect(seen.slice(1)).toEqual(["Clawtrate couldn't finish deleting Otto."]);
  await act(async () => close());
  expect(seen).toHaveLength(2);
});

it("#6133: the notice counts down as deletions are finished or dismissed in Settings, and goes with the last", async () => {
  engine([OLD, BUSY, CHANGED]);
  let shown: RailNotice | null = null;
  let close = () => {};
  const Window = () => {
    const { notice, tell, swap, dismiss } = useActionRunner(() => {});
    shown = notice;
    close = dismiss;
    useDeletionNotices(notice === null, tell, close, swap);
    return createElement(UnfinishedDeletions, { announce: () => {} });
  };
  const words = () => shown?.text;
  await act(async () => {
    view = create(createElement(Window));
  });
  expect(words()).toBe("Clawtrate couldn't finish deleting 3 bots.");
  await press("Dismiss", 1);
  expect(words()).toBe("Clawtrate couldn't finish deleting 2 bots.");
  await press("Delete");
  await press("Yes, Delete");
  expect(words()).toBe("Clawtrate couldn't finish deleting Iris.");
  await press("Dismiss");
  await press("Yes, Dismiss");
  expect(shown).toBeNull();

  // Put away by the person, it doesn't come back for those left.
  await act(() => view!.unmount());
  engine([OLD, BUSY]);
  await act(async () => {
    view = create(createElement(Window));
  });
  await act(async () => close());
  await press("Dismiss", 1);
  expect(text()).toContain("Clawtrate couldn't finish deleting Ada");
  expect(shown).toBeNull();
});
