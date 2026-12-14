// A system line from the engine in a chat on iPhone: a real engine in this process stops a turn it
// was running when it restarts and says so in a line of its own, which the phone shows once,
// centred, as one text VoiceOver reads, with nothing to open under it. Every name is invented.

import { createEngineSession } from "@clawtrate/engine-client";
import { RESTARTED_LINE } from "../../../packages/engine/src/index.ts";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { SystemLine } from "../src/components/SystemLine.tsx";
import type * as ThemeModule from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";

vi.mock("react-native", () => ({ Text: "Text", View: "View", Pressable: "Pressable" }));
vi.mock("../src/theme/index.ts", async (load) => {
  const theme = await load<typeof ThemeModule>();
  return { ...theme, useTheme: () => theme.themeFor("dark") };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("F-699: a plain system line from the engine shows once, centred, readable by VoiceOver, with no empty disclosure", async () => {
  // A turn still waiting on its question when the engine closes.
  const first = await engine([[{ type: "ask", id: "q1", kind: "question", prompt: "Which bed?" }]]);
  const before = await peer(first.address);
  const botId = await bot(before);
  const { key } = await before.apply({
    type: "createTask",
    botId,
    text: "Plant the beans",
    label: null,
  });
  await until(before.client, (state) => state.transcripts[key]?.runs[0]?.state === "running");
  before.client.stop();
  await first.close();

  // Started again on the same home, the engine stops that turn with its line.
  const again = await engine([], { home: first.home });
  const me = await peer(again.address);
  const session = createEngineSession(me.client);
  await until(me.client, (state) => state.connection.status === "connected");
  await session.apply({ type: "openSession", key });
  const transcript = await until(me.client, (state) => {
    const found = state.transcripts[key];
    return found?.items.some((item) => item.role === "system") ? found : undefined;
  });
  const task = me.client.state.tasksByBot[botId]!.find((each) => each.key === key)!;
  const link = { connected: true, closed: false };
  const lines = chatRows(task, transcript, "Ada", Date.now(), link).filter(
    (row) => row.kind === "event",
  );
  expect(lines).toEqual([{ kind: "event", id: expect.any(String), text: RESTARTED_LINE }]);

  let drawn!: ReactTestRenderer;
  await act(async () => {
    drawn = create(createElement(SystemLine, { line: lines[0]!.text }));
  });
  const texts = drawn.root.findAll((node) => (node.type as unknown) === "Text");
  expect(texts).toHaveLength(1);
  const [text] = texts;
  expect(text!.props.testID).toBe("event-line");
  expect(text!.props.children).toBe(RESTARTED_LINE);
  expect(text!.props.style).toEqual(expect.arrayContaining([{ textAlign: "center" }]));
  // Read as it is, and nothing hides it from VoiceOver.
  expect(text!.props.accessibilityLabel).toBeUndefined();
  expect(text!.props.accessibilityElementsHidden).toBeUndefined();
  expect(text!.props.accessible).not.toBe(false);
  // No disclosure, empty or not.
  expect(drawn.root.findAll((node) => (node.type as unknown) === "Pressable")).toEqual([]);
  expect(drawn.root.findAll((node) => node.props.testID === "event-text-toggle")).toEqual([]);
  act(() => drawn.unmount());
});
