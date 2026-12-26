// A file a step wrote, opened in the Work pane: its source line goes to that step with "Show in
// chat" only while the chat draws steps, with Show commands on (#3888). Its changes, drawn once the
// file is read, are checked on the engine (e2e-engine/run-files.spec.ts).
import {
  emptyActivity,
  initialState,
  type ClawtrateBridge,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StepRef } from "../src/work/links.tsx";
import { Reader } from "../src/work/Reader.tsx";

// Drawn once on the server: a store's snapshot is its current one.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

const TASK = "agent:ada:main";
const PATH = "notes/plan.md";

const written: Step = {
  id: "tool:w1",
  kind: "tool",
  title: "write",
  toolName: "write",
  toolCallId: "w1",
  status: "done",
  startedAt: 1_000,
  endedAt: 1_001,
  argsText: null,
  output: null,
  result: null,
  error: null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: null,
  files: { paths: [PATH], changed: true, created: null },
} as unknown as Step;

const transcript = {
  ...emptyActivity,
  sessionKey: TASK,
  status: "ready",
  items: [],
  runs: [
    {
      id: "run-1",
      state: "completed",
      bound: true,
      origin: "local",
      steps: [written],
      pendingCards: [],
      closedCards: [],
    } as unknown as Run,
  ],
  error: null,
  hasMore: false,
} as unknown as Transcript;

const bridge = {
  invoke: () => new Promise(() => {}),
  getState: () => initialState,
  subscribe: () => () => {},
} as unknown as ClawtrateBridge;

const draw = (onShowInChat: ((step: StepRef) => void) | null) =>
  renderToStaticMarkup(
    createElement(Reader, {
      bridge,
      source: { kind: "task", key: TASK, path: PATH },
      bot: "Ada",
      transcript,
      list: null,
      now: 2_000,
      initialView: null,
      focusStep: null,
      backLabel: "Back",
      onBack: () => {},
      onShowInChat,
      announce: () => {},
      headingRef: { current: null },
    }),
  );

describe("a file a step wrote, in the Work pane", () => {
  it("#3888: with Show commands off, its source line names the step's bot and offers no Show in chat", () => {
    const html = draw(null);
    expect(html).toMatch(/class="reader-source"><span>Written by Ada at [^<]+<\/span><\/p>/);
    expect(html).not.toContain("Show in chat");
  });

  it("#3888: with Show commands on, its source line goes to the step with Show in chat", () => {
    expect(draw(() => {})).toMatch(
      /class="reader-source"><span>Written by Ada at [^<]+<\/span><button[^>]*>Show in chat<\/button><\/p>/,
    );
  });
});
