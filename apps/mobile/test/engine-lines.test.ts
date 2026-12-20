// The engine's lines in a chat on iPhone: what a step on the bot's skills left as it was, in the
// desktop's words, its path in the code face; a line the phone doesn't draw yet, or a kind this
// build doesn't know, draws nothing. Every name and path is invented.

import {
  emptyActivity,
  type EngineLine as Line,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { EngineLine } from "../src/components/EngineLine.tsx";
import { shownEngineLine } from "../src/presentation/engine-lines.ts";
import { FONTS } from "../src/theme/index.ts";
import type * as ThemeModule from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../src/theme/index.ts", async (load) => {
  const theme = await load<typeof ThemeModule>();
  return { ...theme, useTheme: () => theme.themeFor("dark") };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const IN_THE_WAY: Line = {
  kind: "skill-left",
  reason: "in-the-way",
  name: "beans",
  path: ".claude/skills/beans",
};
const UNNAMED: Line = { ...IN_THE_WAY, name: null, path: ".agents/skills/x" };
const PLACE: Line = { kind: "skill-left", reason: "place", name: null, path: ".claude/skills" };
const MORE: Line = { kind: "skills-left", count: 3 };
const MADE: Line = {
  kind: "bot-made",
  botId: "fern",
  name: "Fern",
  makeId: "make-1",
  job: "Waters the beds.",
  jobCut: false,
  undone: false,
};
const RENAMED = {
  kind: "bot-renamed",
  botId: "fern",
  from: "Fern",
  to: "Bramble",
  undone: false,
} as unknown as Line;
const UNKNOWN = { kind: "bot-sang", song: "la" } as unknown as Line;

const whole = (words: ReturnType<typeof shownEngineLine>) =>
  words && words.before + (words.path ?? "") + words.after;

describe("the engine's lines on iPhone", () => {
  it("#3548: draws a call the bot's rules blocked as one row, in the Mac's plain words", () => {
    const blocked: Line = {
      kind: "blocked",
      what: "using mail's send",
      rule: "no mcp__mail__send",
    };
    expect(whole(shownEngineLine(blocked, "Tutor"))).toBe(
      "Blocked: using mail's send. Rule: Can't use mail to send.",
    );
  });

  it("says each skill line in the desktop's words, its path apart", () => {
    expect(shownEngineLine(IN_THE_WAY, "Ada")).toEqual({
      before: 'The skill "beans" isn\'t set up: something at ',
      path: ".claude/skills/beans",
      after: " is in the way. It was left as it is.",
    });
    expect(whole(shownEngineLine(UNNAMED, "Ada"))).toBe(
      "A skill isn't set up: something at .agents/skills/x is in the way. It was left as it is.",
    );
    expect(shownEngineLine(PLACE, "Ada")).toEqual({
      before: "Ada's skills couldn't be set up in ",
      path: ".claude/skills",
      after: ".",
    });
    expect(shownEngineLine(MORE, "Ada")).toEqual({
      before: "3 more couldn't be set up.",
      path: null,
      after: "",
    });
  });

  it("has no plain words for a bot's made or rename line, drawn with its buttons, or a kind this build doesn't know", () => {
    for (const line of [MADE, RENAMED, UNKNOWN]) expect(shownEngineLine(line, "Ada")).toBeNull();
  });

  it("puts a line in the chat where the engine wrote it, a bot's own with its maker, and leaves out a kind it doesn't know", () => {
    const task: Task = {
      key: "agent:ada:beds",
      botId: "ada",
      sessionId: null,
      title: "Beds",
      preview: null,
      updatedAt: null,
      status: "idle",
      unread: false,
    };
    const item = (id: string, engineLine: Line) => ({
      id,
      role: "system" as const,
      model: null,
      timestamp: 1,
      blocks: [],
      engineLine,
    });
    const transcript: Transcript = {
      ...emptyActivity,
      linkedRuns: {},
      interSession: [],
      mcpTools: {},
      sessionKey: task.key,
      status: "ready",
      items: [
        item("a", IN_THE_WAY),
        item("b", MADE),
        item("c", RENAMED),
        item("d", UNKNOWN),
        item("e", MORE),
      ],
      error: null,
      hasMore: false,
      live: null,
      loadedAt: 1,
    };
    const rows = chatRows(task, transcript, "Ada", 0, { connected: true, closed: false }).filter(
      (row) => row.kind !== "stamp",
    );
    expect(rows).toEqual([
      { kind: "engine-line", id: "a", ...shownEngineLine(IN_THE_WAY, "Ada") },
      { kind: "bot-line", id: "b", line: MADE, maker: "Ada" },
      { kind: "bot-line", id: "c", line: RENAMED, maker: "Ada" },
      { kind: "engine-line", id: "e", ...shownEngineLine(MORE, "Ada") },
    ]);
  });

  it("draws a line as the desktop does: a quiet centred line, its path in the code face", async () => {
    const draw = async (line: Line) => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(createElement(EngineLine, { words: shownEngineLine(line, "Ada")! }));
      });
      const root = renderer.root;
      return root.findAll((node) => String(node.type) === "Text");
    };
    const textOf = (node: ReactTestInstance): string =>
      node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
    const [line, path, ...rest] = await draw(IN_THE_WAY);
    expect(rest).toEqual([]);
    expect(line!.props.testID).toBe("engine-line");
    expect(textOf(line!)).toBe(whole(shownEngineLine(IN_THE_WAY, "Ada")));
    expect(line!.props.style).toContainEqual(expect.objectContaining({ textAlign: "center" }));
    expect(textOf(path!)).toBe(".claude/skills/beans");
    expect(path!.props.style).toContainEqual({ fontFamily: FONTS.mono });
    const [more, ...none] = await draw(MORE);
    expect(none).toEqual([]);
    expect(textOf(more!)).toBe("3 more couldn't be set up.");
  });
});
