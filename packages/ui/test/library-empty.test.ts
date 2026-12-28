// What the Library says when a task has no files to list (#6566): a command can use a file without
// the engine recording one, so the words don't promise a file the bot only read or used that way.
// Mounted through the real Files tab on a stand-in bridge. Every name is made up.
import {
  initialState,
  type ClawtrateBridge,
  type TaskFile,
  type TaskFileList,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";

type Node = string | { props: Record<string, unknown>; children: Node[] | null };
type Renderer = {
  root: { findByProps(props: Record<string, unknown>): { props: { onClick(): void } } };
  toJSON(): Node | Node[] | null;
  unmount(): void;
};
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("document", { activeElement: null });
afterAll(() => vi.unstubAllGlobals());

const KEY = "agent:otto:totals";
const EMPTY =
  "Files Otto sends in chat, and files recorded as changed in this task, appear here. A file it only reads, or uses in a command, may not be listed.";
const NOW = Date.UTC(2026, 11, 28, 12, 30);

const listOf = (files: TaskFile[]): TaskFileList => ({
  key: KEY,
  root: null,
  folder: { kind: "workspace", sameAsWorkspace: true },
  gitCheckout: null,
  files,
  omitted: 0,
  checkedAt: NOW,
});
const changed: TaskFile = {
  path: "totals.csv",
  workspacePath: "totals.csv",
  name: "totals.csv",
  kind: "modified",
  missing: false,
  size: 120,
  updatedAt: NOW - 60_000,
};
/** The task after its bot ran a command, with the files it sent in chat. */
const afterCommand = (sent: string[] = []) =>
  ({
    sessionKey: KEY,
    hasMore: false,
    loadedAt: NOW,
    items: sent.map((name) => ({
      id: name,
      role: "assistant",
      timestamp: NOW - 30_000,
      blocks: [],
      model: null,
      files: [{ artifactId: name, name, mimeType: "text/csv", sizeBytes: 80, messageId: name }],
    })),
    runs: [
      {
        id: "r1",
        state: "completed",
        steps: [
          {
            kind: "tool",
            id: "tool:c1",
            toolName: "exec",
            status: "done",
            startedAt: NOW - 90_000,
            endedAt: NOW - 80_000,
          },
        ],
      },
    ],
  }) as unknown as Transcript;

const textOf = (node: Node | Node[] | null): string =>
  node === null
    ? ""
    : typeof node === "string"
      ? node
      : Array.isArray(node)
        ? node.map(textOf).join("")
        : textOf(node.children);

/** The Library of the task, each read of its list answered in turn. */
async function library(transcript: Transcript, ...answers: Array<TaskFileList | Error>) {
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string }) => {
      if (command.type !== "listTaskFiles") throw new Error("Not read here.");
      const answer = answers.shift();
      if (!answer || answer instanceof Error) throw answer ?? new Error("Read too often.");
      return answer;
    },
  } as unknown as ClawtrateBridge;
  let view!: Renderer;
  await act(async () => {
    view = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FilesTab, {
          bridge,
          botId: "otto",
          bot: "Otto",
          bots: [],
          taskKey: KEY,
          transcript,
          visible: true,
          online: true,
          connectedAt: NOW,
          request: null,
          drawer: false,
          now: NOW,
          announce: () => {},
          onShowInChat: null,
          onPathChange: () => {},
        }),
      }),
    );
  });
  onTestFinished(() => act(() => view.unmount()));
  return {
    text: () => textOf(view.toJSON()),
    refresh: () =>
      act(async () =>
        view.root.findByProps({ "aria-label": "Refresh the file list" }).props.onClick(),
      ),
  };
}

it("#6566: after a command that recorded no file, the empty Library says what it lists and what it may leave out", async () => {
  const { text } = await library(afterCommand(), listOf([]));
  expect(text()).toContain("No files yet");
  expect(text()).toContain(EMPTY);
});

it("#6566: a recorded change and a file sent in chat are listed apart, without the empty Library's words", async () => {
  const { text } = await library(afterCommand(["report.csv"]), listOf([changed]));
  expect(text()).toMatch(/Today.*report\.csv.*Changed in this task.*totals\.csv/);
  expect(text()).not.toContain("No files yet");
  expect(text()).not.toContain(EMPTY);
});

it("#6566: when a refresh fails, the Library says so and keeps what it had, empty or not", async () => {
  const empty = await library(afterCommand(), listOf([]), new Error("No answer."));
  await empty.refresh();
  expect(empty.text()).toContain("Couldn't refresh. Showing the list from ");
  expect(empty.text()).toContain(EMPTY);

  const listed = await library(afterCommand(), listOf([changed]), new Error("No answer."));
  await listed.refresh();
  expect(listed.text()).toContain("Couldn't refresh. Showing the list from ");
  expect(listed.text()).toContain("totals.csv");
  expect(listed.text()).not.toContain(EMPTY);
});

it("#6566: a Library that was never read says it couldn't load, not that there are no files", async () => {
  const { text } = await library(afterCommand(), new Error("No answer."));
  expect(text()).toContain("Couldn't load this task's files");
  expect(text()).not.toContain("No files yet");
  expect(text()).not.toContain(EMPTY);
});
