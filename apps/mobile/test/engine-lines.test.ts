// The engine's lines in a chat on iPhone: what a step on the bot's skills left as it was, a
// subscription a bot checked, the end of the owner's connected accounts in a chat, and where a chat
// brought over ends, in the desktop's words, a path in the code face; a line the phone doesn't draw
// yet, or a kind this build doesn't know, draws nothing. Every name and path is invented.

import {
  emptyActivity,
  type EngineLine as Line,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { botMovedLine } from "../../../packages/engine/src/bots/ask-words.ts";
import { dayOf } from "../../../packages/ui/src/engine-lines.ts";
import { EngineLine } from "../src/components/EngineLine.tsx";
import { shownEngineLine, type ShownEngineLine } from "../src/presentation/engine-lines.ts";
import { FONTS, themeFor } from "../src/theme/index.ts";
import type * as ThemeModule from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";

vi.mock("react-native", () => ({
  Text: "Text",
  View: "View",
  StyleSheet: { hairlineWidth: 0.5 },
}));
vi.mock("../src/theme/index.ts", async (load) => {
  const theme = await load<typeof ThemeModule>();
  return { ...theme, useTheme: () => theme.themeFor("dark") };
});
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

/** The chat rows of Ada's task whose items are `lines`, each by its place, stamps left out. */
function rowsFor(lines: readonly Line[], on?: string) {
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
  const transcript: Transcript = {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: task.key,
    status: "ready",
    items: lines.map((engineLine, at) => ({
      id: String(at),
      role: "system" as const,
      model: null,
      timestamp: 1,
      blocks: [],
      engineLine,
    })),
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
  };
  return chatRows(task, transcript, "Ada", 0, { connected: true, closed: false }, undefined, {
    on,
  }).filter((row) => row.kind !== "stamp");
}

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
    expect(rowsFor([IN_THE_WAY, MADE, RENAMED, UNKNOWN, MORE])).toEqual([
      { kind: "engine-line", id: "0", ...shownEngineLine(IN_THE_WAY, "Ada") },
      { kind: "bot-line", id: "1", line: MADE, maker: "Ada", makerId: "ada" },
      { kind: "bot-line", id: "2", line: RENAMED, maker: "Ada", makerId: "ada" },
      { kind: "engine-line", id: "4", ...shownEngineLine(MORE, "Ada") },
    ]);
  });

  it("#5010: draws the line that ended the owner's connected accounts in a chat, in the Mac's words, naming the engine's computer", () => {
    const wrote: Line = { kind: "accounts-ended", name: "Noor" };
    expect(whole(shownEngineLine(wrote, "Ada"))).toBe(
      "Noor wrote here, so this chat can't use the owner's connected accounts any more. A new chat can.",
    );
    const unmarked: Line = { kind: "accounts-ended", device: "Phone", mark: "can" };
    expect(rowsFor([wrote, unmarked], "Studio")).toEqual([
      { kind: "engine-line", id: "0", ...shownEngineLine(wrote, "Ada") },
      {
        kind: "engine-line",
        id: "1",
        before:
          "Phone isn't marked as yours, so Ada can't use your connected accounts in this chat. " +
          "Mark it on Studio, then start a new chat.",
        path: null,
        after: "",
      },
    ]);
  });

  it("#5398: draws where a bot moved here from as a line in the engine's words, where the engine wrote it", () => {
    const moved: Line = {
      kind: "bot-moved",
      botId: "fern",
      from: "MacBook",
      permissions: "ask",
      routines: 1,
    };
    expect(whole(shownEngineLine(moved, "Fern"))).toBe(botMovedLine("Fern", moved));
    expect(rowsFor([moved])).toEqual([
      { kind: "engine-line", id: "0", before: botMovedLine("Ada", moved), path: null, after: "" },
    ]);
  });

  it("#5616: the line of a bot that moved here on an agent that decides by itself when it asks says so, in place of whether it asks", () => {
    const moved: Line = {
      kind: "bot-moved",
      botId: "fern",
      from: "MacBook",
      permissions: "ask",
      decides: "Kiro",
      routines: 1,
    };
    expect(rowsFor([moved])).toEqual([
      {
        kind: "engine-line",
        id: "0",
        before:
          "Ada moved here from MacBook, and keeps working there. Kiro decides by itself when it asks. One of Ada's routines is on.",
        path: null,
        after: "",
      },
    ]);
  });

  it("#4322: leaves out the card of a bot team a bot proposed, which only the computer's app draws", () => {
    const line: Line = {
      ...{ kind: "bot-team-proposed", botId: "ada", proposalId: "p", teamId: null, revision: null },
      team: { name: "Homes", goal: null, example: null, leadBotId: "ada", members: [] },
      receipt: null,
    };
    expect(rowsFor([IN_THE_WAY, line])).toEqual(rowsFor([IN_THE_WAY]));
  });

  it("#5777: a bot's suggestion of a new bot is its card; an older one in the chat is one line, unless a bot was made from it", () => {
    const line: Extract<Line, { kind: "bot-proposed" }> = {
      ...{ kind: "bot-proposed", botId: "ada", proposalId: "p", name: "Maple" },
      ...{ job: "Plans the week.", receipt: null },
    };
    const next = { ...line, proposalId: "next", name: "Willow" };
    const made = { ...line, proposalId: "made", receipt: { botId: "fern", name: "Fern" } };
    expect(rowsFor([line, made, next])).toEqual([
      {
        kind: "engine-line",
        id: "0",
        before: "Ada suggested a bot called Maple.",
        path: null,
        after: "",
      },
      { kind: "bot-proposal", id: "1", line: made, messageId: undefined },
      { kind: "bot-proposal", id: "2", line: next, messageId: undefined },
    ]);
  });

  it("#4531: only the newest proposal can be answered and a receipt keeps the days and time that were saved", () => {
    const line: Extract<Line, { kind: "brief-proposed" }> = {
      kind: "brief-proposed",
      botId: "ada",
      proposalId: "first",
      routineId: null,
      change: null,
      days: [1, 2, 3, 4, 5],
      time: "08:00",
      timeZone: "America/New_York",
      phone: true,
      receipt: null,
    };
    const next = { ...line, proposalId: "next", time: "09:00" };
    const kept = {
      ...line,
      proposalId: "kept",
      receipt: { did: "turned-on" as const, days: [2], time: "07:30", timeZone: "Europe/Paris" },
    };
    expect(rowsFor([line, kept, next])).toMatchObject([
      { kind: "engine-line", before: "Ada proposed weekdays at 8:00 AM New York." },
      { kind: "engine-line", before: "Turned on for Tuesday at 7:30 AM Paris." },
      { kind: "brief-proposal", line: next, bot: "Ada" },
    ]);
  });

  it("#4125: draws a subscription a bot checked as a quiet line in the Mac's words, and a bot's move as its own line with Undo", () => {
    const checked: Line = {
      kind: "subscription-checked",
      check: "signed-in",
      agent: "claude",
      subscription: null,
      models: 1,
    };
    expect(whole(shownEngineLine(checked, "Ada"))).toBe(
      "Your Claude plan is signed in. 1 model available.",
    );
    const read: Line = { ...checked, check: "models", agent: "codex", subscription: "Work" };
    expect(whole(shownEngineLine({ ...read, models: 0 }, "Ada"))).toBe(
      "Ada read the models for your ChatGPT plan\u00a0·\u00a0Work again: 0 models listed.",
    );
    const side = {
      agent: "codex",
      subscriptionId: "codex",
      subscription: null,
      modelId: null,
      model: null,
      effort: null,
    };
    const moved: Line = {
      kind: "runs-on-changed",
      botId: "ada",
      changeId: "c1",
      bot: "Ada",
      from: side,
      to: { ...side, agent: "claude", subscriptionId: "claude", modelId: "opus", model: "Opus" },
      undone: false,
    };
    expect(rowsFor([checked, moved])).toEqual([
      { kind: "engine-line", id: "0", ...shownEngineLine(checked, "Ada") },
      { kind: "bot-line", id: "1", line: moved, maker: "Ada", makerId: "ada" },
    ]);
  });

  it("#4657: draws a bot's own change to View only as a row of its own, with its bot, for its Undo", () => {
    const line: Line = { kind: "mac-view-only", botId: "ada", changeId: "v1", undone: false };
    expect(rowsFor([line])).toEqual([
      { kind: "bot-line", id: "0", line, maker: "Ada", makerId: "ada" },
    ]);
  });

  it("#4142: puts a bot's change to its own job, instructions or Ask before changes in the chat as its own line, with its maker", () => {
    const change = { kind: "bot-setting-changed", botId: "ada", changeId: "c1", undone: false };
    const job = { ...change, setting: "job", job: "Waters the beds.", jobCut: false } as Line;
    const instructions = { ...change, changeId: "c2", setting: "instructions" } as Line;
    const asking = { ...change, changeId: "c3", setting: "asking" } as Line;
    expect(rowsFor([job, instructions, asking])).toEqual([
      { kind: "bot-line", id: "0", line: job, maker: "Ada", makerId: "ada" },
      { kind: "bot-line", id: "1", line: instructions, maker: "Ada", makerId: "ada" },
      { kind: "bot-line", id: "2", line: asking, maker: "Ada", makerId: "ada" },
    ]);
  });

  it("#4277: puts a bot's change to its effort, fast mode or a routine in the chat as its own line, with its maker, and still leaves out a kind it doesn't know", () => {
    const run = { kind: "run-setting-changed", botId: "ada", changeId: "c1", undone: false };
    const effort = { ...run, setting: "effort", from: "low", to: "high" } as Line;
    const fast = { ...run, changeId: "c2", setting: "fast" } as Line;
    const routine: Line = {
      kind: "routine-changed",
      checkInId: "k1",
      messageId: "m1",
      name: "Rounds",
      change: "paused",
      undone: false,
    };
    expect(rowsFor([effort, UNKNOWN, fast, routine])).toEqual([
      { kind: "bot-line", id: "0", line: effort, maker: "Ada", makerId: "ada" },
      { kind: "bot-line", id: "2", line: fast, maker: "Ada", makerId: "ada" },
      { kind: "bot-line", id: "3", line: routine, maker: "Ada", makerId: "ada" },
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

  it("#5796: a chat brought over from OpenClaw shows where it ends: the day it came over in a heavier line, and what the bot does from here under it", async () => {
    const at = Date.UTC(2026, 11, 24, 12);
    const title = `Brought over from OpenClaw on ${dayOf(at)}`;
    const goesOn = "Ada goes on from here, with its memory and the last messages above.";
    const [row, later, ...rest] = rowsFor([
      { kind: "fresh-start", product: "openclaw", at, goesOn: true },
      { kind: "fresh-start", product: "openclaw", at },
    ]);
    expect(rest).toEqual([]);
    expect(row).toEqual({
      kind: "engine-line",
      id: "0",
      title,
      before: goesOn,
      path: null,
      after: "",
    });
    expect(later).toMatchObject({ title, before: "Ada can read these messages when you ask." });
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(EngineLine, { words: row as ShownEngineLine }));
    });
    const [line, heading, ...none] = renderer.root.findAll((node) => String(node.type) === "Text");
    expect(none).toEqual([]);
    expect(line!.props.testID).toBe("engine-line");
    expect(line!.children.filter((child) => typeof child === "string").join("")).toBe(goesOn);
    expect(heading!.children).toEqual([`${title}\n`]);
    expect(heading!.props.style).toContainEqual(
      expect.objectContaining({ fontFamily: FONTS.strong }),
    );
  });

  it("#5796: a rule in the border colour, with 16 points above and below it, shows where a chat brought over ends, and no other line has one", async () => {
    const styleOf = async (words: ShownEngineLine) => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(createElement(EngineLine, { words }));
      });
      return renderer.root.findAll((node) => String(node.type) === "Text")[0]!.props.style;
    };
    const ended = shownEngineLine({ kind: "fresh-start", product: "openclaw", at: 0 }, "Ada")!;
    expect(await styleOf(ended)).toContainEqual(
      expect.objectContaining({
        marginTop: 16,
        paddingTop: 16,
        borderTopWidth: 0.5,
        borderTopColor: themeFor("dark").c.border,
      }),
    );
    const plain = JSON.stringify(await styleOf(shownEngineLine(IN_THE_WAY, "Ada")!));
    expect(plain).not.toMatch(/border|marginTop/);
  });
});
