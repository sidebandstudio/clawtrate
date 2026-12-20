// A brief's read line and whether a brief can be drawn (#3503). The line comes from the summary's
// counts alone, in every form the brief's words take, and each form is checked against the
// engine's own `readLine` for the same summary, so the app and the engine's stored text never
// say different things. A brief the state cut anything of is drawn as its reply's words.
import {
  boundHistoryBriefs,
  emptyActivity,
  enforceState,
  initialState,
  MAX_BRIEF_ID_CHARS,
  MAX_CUT_PATHS,
  MAX_ID_CHARS,
  type BriefRow,
  type BriefSummary,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { readLine as engineReadLine } from "../../engine/src/briefs/commands.ts";
import { dayWords, drawnBrief, readLine } from "../src/brief/words.ts";

const count = (handed: number, total = handed) => ({ handed, total });

/** Each form of the read line, with the summary that gives it. */
const FORMS: [string, BriefSummary, string][] = [
  [
    "every part, and before the last",
    {
      since: 1,
      bots: 3,
      overnight: count(12),
      questions: count(2),
      approvals: count(1),
      failed: count(1),
    },
    "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting, 1 approval waiting and 1 failed task.",
  ],
  [
    "one bot, a capped list",
    { since: 1, bots: 1, overnight: count(20, 21) },
    "Read 1 bot's work since the last brief: 20 of 21 tasks.",
  ],
  [
    "routines last among the others",
    { since: 1, bots: 3, overnight: count(12), questions: count(2), routines: count(2) },
    "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting and 2 routines due today.",
  ],
  [
    "every part singular",
    {
      since: 1,
      bots: 1,
      overnight: count(1),
      questions: count(1),
      approvals: count(1),
      failed: count(1),
      routines: count(1),
    },
    "Read 1 bot's work since the last brief: 1 task, 1 question waiting, 1 approval waiting, 1 failed task and 1 routine due today.",
  ],
  [
    "every part plural, failed tasks capped",
    {
      since: 1,
      bots: 2,
      questions: count(3),
      approvals: count(2),
      failed: count(4, 6),
    },
    "Read 2 bots' work since the last brief: 3 questions waiting, 2 approvals waiting and 4 of 6 failed tasks.",
  ],
  [
    "a part cut to nothing stays, one with nothing in it goes",
    { since: 1, bots: 1, overnight: count(1), approvals: count(0, 1), failed: count(0) },
    "Read 1 bot's work since the last brief: 1 task and 0 of 1 approval waiting.",
  ],
  ["routines only", { since: 1, bots: 2, routines: count(2) }, "Read 2 routines due today."],
  [
    "routines only, capped",
    { since: 1, bots: 2, routines: count(3, 5) },
    "Read 3 of 5 routines due today.",
  ],
  ["one routine only", { since: 1, bots: 1, routines: count(1) }, "Read 1 routine due today."],
  [
    "every count zero",
    { since: 1, bots: 0, overnight: count(0), questions: count(0), routines: count(0) },
    "Read nothing.",
  ],
  ["no kind read", { since: 0, bots: 0 }, "Read nothing."],
];

describe("#3503: what a brief read, in one line", () => {
  for (const [name, read, words] of FORMS)
    it(`#3503: ${name}, as the engine says it`, () => {
      expect(readLine(read)).toBe(words);
      expect(engineReadLine(read)).toBe(words);
    });
});

describe("#3503: whether a brief can be drawn", () => {
  const brief = {
    routineId: "routine-1",
    title: "Monday brief",
    needsYou: [],
    today: [],
    overnight: [],
    read: { since: 1, bots: 0 },
  };
  const item = (cut?: string[]): Pick<TranscriptItem, "routineBrief" | "cut"> => ({
    routineBrief: brief,
    ...(cut === undefined ? {} : { cut }),
  });

  it("#3503: is the item's brief when the state cut nothing of it", () => {
    expect(drawnBrief(item())).toBe(brief);
    expect(drawnBrief(item(["blocks[0].text", "files[2<]"]))).toBe(brief);
    const otherCuts = Array.from({ length: MAX_CUT_PATHS - 1 }, (_, i) => `blocks[${i}].text`);
    expect(drawnBrief(item(otherCuts))).toBe(brief);
  });

  it("#3503: falls back when later cuts push a brief's path out of the list", () => {
    const items = boundHistoryBriefs([
      {
        id: "m1",
        role: "assistant",
        timestamp: 1,
        model: null,
        blocks: Array.from({ length: MAX_CUT_PATHS }, (_, i) => ({
          kind: "text" as const,
          text: "Reply",
          messageId: `m${i}` + "x".repeat(MAX_ID_CHARS),
        })),
        routineBrief: { ...brief, routineId: "r".repeat(MAX_BRIEF_ID_CHARS + 1) },
      },
    ]);
    expect(items[0]!.cut).toEqual(["routineBrief.routineId"]);
    const kept = enforceState({
      ...initialState,
      transcripts: {
        chat: {
          ...emptyActivity,
          sessionKey: "chat",
          status: "ready",
          items,
          error: null,
          hasMore: false,
          live: null,
          linkedRuns: {},
          interSession: [],
          mcpTools: {},
          loadedAt: 1,
        },
      },
    }).transcripts.chat!.items[0]!;
    expect(kept.routineBrief).toBeDefined();
    expect(kept.cut).toHaveLength(MAX_CUT_PATHS);
    expect(kept.cut).not.toContain("routineBrief.routineId");
    expect(drawnBrief(kept)).toBeNull();
  });

  it("#3503: falls back to the reply's words when the state cut anything of the brief", () => {
    // As the state writes them: rows past the page's limit, words cut short, the brief dropped.
    for (const path of [
      "routineBrief.needsYou[8<]",
      "routineBrief.today[2].text",
      "routineBrief.overnight[0].sources[1].taskId",
      "routineBrief.title",
      "routineBrief",
    ])
      expect(drawnBrief(item([path]))).toBeNull();
  });

  it("#3503: draws the two newest full briefs of a page, the older one as its words, as the engine client keeps them", () => {
    const row: BriefRow = {
      text: "Otto cleared the cache.",
      sources: [{ kind: "task", taskId: "t1", botId: "otto" }],
      answers: [],
    };
    const rows = Array.from({ length: 8 }, () => row);
    const full = { ...brief, needsYou: rows, today: rows, overnight: rows };
    const items: TranscriptItem[] = [1, 2, 3].map((n) => ({
      id: `m${n}`,
      role: "assistant",
      timestamp: n,
      blocks: [{ kind: "text", text: "## Brief", messageId: `m${n}` }],
      model: null,
      routineBrief: full,
    }));
    const kept = boundHistoryBriefs(items);
    expect(kept.map((each) => drawnBrief(each) !== null)).toEqual([false, true, true]);
  });

  it("#3558: draws a brief with no routine behind it, which the state keeps whole and counts like any other", () => {
    const row: BriefRow = {
      text: "Otto cleared the cache.",
      sources: [{ kind: "task", taskId: "t1", botId: "otto" }],
      answers: [],
    };
    const rows = Array.from({ length: 8 }, () => row);
    const asked = { ...brief, routineId: null, needsYou: rows, today: rows, overnight: rows };
    const items: TranscriptItem[] = [1, 2, 3].map((n) => ({
      id: `m${n}`,
      role: "assistant",
      timestamp: n,
      blocks: [{ kind: "text", text: "## Brief", messageId: `m${n}` }],
      model: null,
      routineBrief: n === 2 ? { ...asked, routineId: "routine-1" } : asked,
    }));
    // The page's row limit is shared the same way: the oldest loses its rows.
    const kept = boundHistoryBriefs(items);
    expect(kept.map((each) => drawnBrief(each) !== null)).toEqual([false, true, true]);
    const newest = enforceState({
      ...initialState,
      transcripts: {
        chat: {
          ...emptyActivity,
          sessionKey: "chat",
          status: "ready",
          items: kept,
          error: null,
          hasMore: false,
          live: null,
          linkedRuns: {},
          interSession: [],
          mcpTools: {},
          loadedAt: 1,
        },
      },
    }).transcripts.chat!.items[2]!;
    expect(newest.routineBrief).toEqual(asked);
    expect(newest.cut).toBeUndefined();
    expect(drawnBrief(newest)).toEqual(asked);
  });

  it("#3503: is none for a reply with no brief, or a path that only starts the same way", () => {
    expect(drawnBrief({})).toBeNull();
    expect(drawnBrief(item(["routineBriefs"]))).toBe(brief);
  });
});

it("#3624: names tomorrow by the dates in the routine's zone across both clock changes", () => {
  const day = (now: string, next: string) =>
    dayWords(Date.parse(next), Date.parse(now), "America/New_York");
  expect.soft(day("2026-03-08T04:30Z", "2026-03-08T16:00Z")).toBe("tomorrow");
  expect.soft(day("2026-11-01T04:15Z", "2026-11-02T14:00Z")).toBe("tomorrow");
  expect(day("2026-03-08T04:30Z", "2026-03-09T04:30Z")).toBe("Monday, Mar 9");
  expect(day("2026-11-01T04:15Z", "2026-11-02T04:15Z")).toBe("today");
});
