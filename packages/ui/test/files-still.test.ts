// A chat that changes on every word leaves the lists in Files alone. Mounted through the real Files
// tab on a stand-in bridge, counting how often a listed file is read. Every name is made up.
import {
  initialState,
  type ClawtrateBridge,
  type TaskFile,
  type Transcript,
  type WorkspaceEntry,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";

type Found = { props: Record<string, unknown> };
type Renderer = {
  root: { findAll(match: (node: Found) => boolean): Found[] };
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
// The renderer the phone app's tests use, taken from where it is installed.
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

const NOW = Date.UTC(2026, 11, 28, 12, 30);

/** The chat after `words` words of a reply, with what its run has done so far. */
const chat = (sessionKey: string, words: number, steps: object[] = []) =>
  ({
    sessionKey,
    status: "ready",
    hasMore: false,
    loadedAt: NOW,
    items: [],
    runs: [{ id: "r1", state: "running", text: "word ".repeat(words), steps }],
  }) as unknown as Transcript;
const writing = (path: string) => ({
  ...{ kind: "tool", id: "tool:c1", toolName: "write", status: "running", startedAt: NOW },
  ...{ endedAt: null, files: { paths: [path] } },
});

type Asked = { type: string; path?: string };
/**
 * Files open on the task of `first`, on a bridge that answers reads with `answer`. Files remembers
 * where each task was, so every test has a task of its own.
 */
async function files(answer: (command: Asked) => unknown, first: Transcript) {
  const taskKey = first.sessionKey;
  const live = { status: "connected" as const, gatewayId: "engine-a", engine: true as const };
  const state = { ...initialState, connection: { ...initialState.connection, ...live } };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: Asked) => answer(command),
  } as unknown as ClawtrateBridge;
  const pane = (transcript: Transcript, bot = "Otto") =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FilesTab, {
        ...{ bridge, botId: "otto", bot, bots: [], taskKey, transcript },
        ...{ visible: true, online: true, connectedAt: NOW, request: null, drawer: false },
        ...{ now: NOW, announce() {}, onShowInChat: null, onPathChange() {} },
      }),
    });
  let view!: Renderer;
  await act(async () => void (view = create(pane(first))));
  onTestFinished(() => act(() => view.unmount()));
  return {
    show: (transcript: Transcript, bot?: string) =>
      act(async () => view.update(pane(transcript, bot))),
    press: (label: RegExp) => {
      const [button] = view.root.findAll(
        ({ props }) =>
          typeof props.onClick === "function" && label.test(String(props["aria-label"])),
      );
      if (!button) throw new Error(`nothing to press for ${label}`);
      return act(async () => (button.props.onClick as () => void)());
    },
    words: () => JSON.stringify(view.toJSON()),
  };
}
const listOf = (listed: TaskFile[]) => ({
  ...{ key: "any", root: null, files: listed, omitted: 0, checkedAt: NOW, gitCheckout: null },
  folder: { kind: "workspace", sameAsWorkspace: true },
});

it("#7749: a word in the chat leaves an open workspace folder's rows alone", async () => {
  let reads = 0;
  const entries = Array.from({ length: 200 }, (_, i): WorkspaceEntry => {
    const name = `note-${String((i * 7) % 200).padStart(3, "0")}.md`;
    return {
      ...{ path: name, kind: "file", size: 9, updatedAt: NOW },
      get name() {
        reads += 1;
        return name;
      },
    } as WorkspaceEntry;
  });
  const opened: string[] = [];
  const pane = await files(
    (command) => {
      if (command.type === "listTaskFiles") return listOf([]);
      if (command.type === "readWorkspaceFile") {
        opened.push(command.path!);
        return new Promise(() => {});
      }
      return {
        ...{ botId: "otto", path: "", entries, totalEntries: entries.length, offset: 0 },
        ...{ nextOffset: entries.length, checkedAt: 1, missing: false },
      };
    },
    chat("folder", 1),
  );
  await pane.press(/^Otto's workspace/);
  expect(reads).toBeGreaterThanOrEqual(entries.length);

  reads = 0;
  for (let words = 2; words <= 6; words += 1) await pane.show(chat("folder", words));
  expect(reads).toBe(0);

  // What a row says still follows the run and the bot.
  await pane.show(chat("folder", 7, [writing("note-007.md")]));
  expect(pane.words()).toContain("note-007.md, Otto is writing it");
  reads = 0;
  await pane.show(chat("folder", 8, [writing("note-007.md")]));
  expect(reads).toBe(0);
  await pane.show(chat("folder", 9, [writing("note-007.md")]), "Pip");
  expect(pane.words()).toContain("note-007.md, Pip is writing it");
  await pane.press(/^note-003\.md/);
  expect(opened).toEqual(["note-003.md"]);
});

it("#7749: a word in the chat leaves the Library's changed and sent files alone", async () => {
  let reads = 0;
  const counted = <T extends object>(name: string, rest: T) => ({
    ...rest,
    get name() {
      reads += 1;
      return name;
    },
  });
  const changed = Array.from({ length: 100 }, (_, i) => {
    const path = `plan-${String(i).padStart(3, "0")}.csv`;
    return counted(path, {
      ...{ path, workspacePath: path, kind: "modified", missing: false, size: 9 },
      updatedAt: NOW - i,
    }) as TaskFile;
  });
  const items = Array.from({ length: 100 }, (_, i) => ({
    ...{ id: `m${i}`, role: "assistant", timestamp: NOW, blocks: [], model: null },
    files: [
      counted(`sent-${i}.csv`, {
        ...{ artifactId: `a${i}`, mimeType: "text/csv", sizeBytes: 80, messageId: `m${i}` },
      }),
    ],
  })) as unknown as Transcript["items"];
  const sent = (words: number, steps?: object[]) => ({ ...chat("library", words, steps), items });
  const opened: string[] = [];
  const pane = await files((command) => {
    if (command.type === "listTaskFiles") return listOf(changed);
    if (command.type === "readTaskFile") opened.push(command.path!);
    return new Promise(() => {});
  }, sent(1));
  expect(pane.words()).toContain("sent-99.csv");
  expect(reads).toBeGreaterThanOrEqual(200);

  reads = 0;
  for (let words = 2; words <= 6; words += 1) await pane.show(sent(words));
  expect(reads).toBe(0);

  // What the Library says still follows the run, its messages, the pins and the bot.
  await pane.show(sent(7, [writing("plan-007.csv")]));
  expect(pane.words()).toContain("plan-007.csv, Otto is writing it");
  const command = { kind: "tool", id: "tool:c2", toolName: "exec", status: "running" };
  await pane.show(sent(8, [command]));
  expect(pane.words()).toContain("Otto ran commands since then.");
  await pane.show({ ...sent(9), items: items.slice(0, 50) });
  expect(pane.words()).not.toContain("sent-99.csv");
  await pane.show(sent(10), "Pip");
  expect(pane.words()).toContain("Pip's workspace, all files, by folder");
  await pane.press(/^Pin plan-003\.csv$/);
  expect(pane.words()).toContain("Unpin plan-003.csv");
  await pane.press(/^plan-005\.csv/);
  expect(opened).toEqual(["plan-005.csv"]);
});
