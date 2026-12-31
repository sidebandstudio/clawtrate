// The "@" menu's files on the iPhone: the list it opens with holds only the start of a big folder.
import type { BridgeCommand, MenuRow } from "@clawtrate/core";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));

const { useMenuRead } = await import("../src/components/ComposerMenu.tsx");

afterEach(() => void vi.useRealTimers());

const file = (path: string): MenuRow => ({
  kind: "file",
  name: path.split("/").pop()!,
  description: null,
  insert: path,
});

it("#8857: what is typed after @ is searched for in the bot's folder, once typing rests", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "readComposerMenu" && command.query
      ? [file("app/main.ts"), file("reports/2026/main-report.md")]
      : { rows: [file("app/main.ts")], partial: true },
  );
  const runtime = { send, redact: (text: string) => text } as unknown as Runtime;
  let rows: MenuRow[] | null = null;
  function Menu({ query }: { query: string }) {
    rows = useMenuRead("task-1", "computer", "@", 1, [], query).rows;
    return null;
  }
  const at = (query: string) =>
    createElement(RuntimeContext.Provider, { value: runtime }, createElement(Menu, { query }));
  let renderer!: ReturnType<typeof create>;
  await act(async () => void (renderer = create(at(""))));
  expect(rows).toEqual([file("app/main.ts")]);
  for (const typed of ["m", "ma", "main"]) await act(async () => renderer.update(at(typed)));
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(rows).toEqual([file("app/main.ts"), file("reports/2026/main-report.md")]);
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => renderer.unmount());
});
