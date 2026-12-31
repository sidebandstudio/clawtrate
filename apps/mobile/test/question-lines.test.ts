// The short lines that say what a bot asked, on iPhone, outside its open card (#4731): the asked line
// on a connection the question isn't sent to, and a late card once it folds. Each says the
// question's words as its card does: a link's own words, never its brackets or address. Every name
// and address is invented.

import { initialState, type LateQuestion } from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import type { ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { AskedLine, LateQuestionCard } from "../src/components/QuestionCard.tsx";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { mount } from "./fixtures/render.ts";

const text = vi.hoisted(() => ({ scale: 1 }));
vi.mock("react-native", async () => ({
  ...(await import("./animated-native.ts")).animatedNative(),
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  TextInput: "TextInput",
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: text.scale, scale: 3 }),
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("../src/host/index.ts", () => ({}));
// These lines draw only text; the open card's Markdown is left out.
vi.mock("../src/components/Markdown.tsx", () => ({}));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: () => ({
    redact: (text: string) => text,
    drafts: { place: () => ({ key: "here" }) },
    questions: {},
  }),
}));

const ASKED = "Read [the guide](https://plants.example.com/guide) and **move** the pots?";
const WORDS = "Read the guide and move the pots?";
const READ_ONLY = { ...initialState.connection, status: "connected" as const, canOperate: false };

async function drawn(element: ReactElement) {
  const renderer = await mount(
    createElement(ThemeContext.Provider, { value: themeFor("light") }, element),
  );
  return (id: string) =>
    renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

/** A late question whose turn has gone on: folded to a line. */
function late() {
  const card: LateQuestion = {
    id: "late:run-1:call-1",
    runId: "run-1",
    toolCallId: "call-1",
    stepId: "step-1",
    kind: "plain",
    questions: [{ id: "pots", question: ASKED, options: ["Yes", "No"] }],
    waitMs: 60_000,
    state: "closed",
    askedAt: 1,
    gatewayIds: [],
  };
  return createElement(LateQuestionCard, {
    card,
    sessionId: "s1",
    botName: "Wren",
    taskKey: "t1",
    connection: READ_ONLY,
    opened: { gatewayId: "engine-1", target: 1 },
    wait: null,
  });
}

describe("what a bot asked, outside its open card, on iPhone", () => {
  it("#4731: the asked line says the question's words, without a link's brackets or address", async () => {
    const find = await drawn(
      createElement(AskedLine, {
        row: { kind: "asked", id: "call_ask", title: "Asking you a question", question: ASKED },
        connection: READ_ONLY,
      }),
    );
    expect(textOf(find("question-asked-text"))).toBe(WORDS);
    expect(find("question-asked-line").props.accessibilityLabel).toContain(WORDS);
  });

  it("#4731: a late question folded once closed says its words, without a link's brackets or address", async () => {
    const find = await drawn(late());
    const folded = find("late-question-folded");
    expect(folded.props.accessibilityLabel).toBe(`Wren asked · ${WORDS}`);
    expect(textOf(folded)).toBe(`Wren asked · ${WORDS}`);
  });

  it.each([
    [1, 1],
    [3.12, undefined],
  ])("#8957: at text size %s a folded late question takes %s line", async (scale, lines) => {
    text.scale = scale;
    const find = await drawn(late());
    const words = find("late-question-folded").findAll(
      (node) => String(node.type) === "Text" && textOf(node) === `Wren asked · ${WORDS}`,
    );
    expect(words[0]!.props.numberOfLines).toBe(lines);
    text.scale = 1;
  });
});
