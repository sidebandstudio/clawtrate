// A system line from the engine in a chat on iPhone: a real engine in this process writes one when a
// bot schedules a routine, which the phone shows once, centred, as one text VoiceOver reads, with
// nothing to open under it. Every name is invented.

import { createEngineSession } from "@clawtrate/engine-client";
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
  // A bot that schedules a routine for itself, which the engine says in a line in the task.
  const schedule = {
    type: "tool",
    id: "plan",
    tool: "schedule_check_in",
    input: { text: "Water the beans", every_minutes: 60 },
  } as const;
  const running = await engine([[schedule, { type: "say", pieces: ["Done."] }]]);
  const me = await peer(running.address);
  const botId = await bot(me);
  const session = createEngineSession(me.client);
  const { key } = await session.apply({
    type: "createTask",
    botId,
    text: "Remind me to water",
    label: null,
  });
  const transcript = await until(me.client, (state) => {
    const found = state.transcripts[key];
    return found?.items.some((item) => item.role === "system") ? found : undefined;
  });
  const task = me.client.state.tasksByBot[botId]!.find((each) => each.key === key)!;
  const link = { connected: true, closed: false };
  const lines = chatRows(task, transcript, "Ada", Date.now(), link).filter(
    (row) => row.kind === "event",
  );
  expect(lines).toEqual([
    { kind: "event", id: expect.any(String), text: expect.stringMatching(/scheduled the routine/) },
  ]);
  const said = lines[0]!.text;

  let drawn!: ReactTestRenderer;
  await act(async () => {
    drawn = create(createElement(SystemLine, { line: lines[0]!.text }));
  });
  const texts = drawn.root.findAll((node) => (node.type as unknown) === "Text");
  expect(texts).toHaveLength(1);
  const [text] = texts;
  expect(text!.props.testID).toBe("event-line");
  expect(text!.props.children).toBe(said);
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
