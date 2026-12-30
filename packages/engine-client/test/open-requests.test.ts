// A task's open requests as the engine lists them, folded into the row the notifier reads.
import {
  endsWithEngine,
  enforceState,
  initialState,
  MAX_OPEN_REQUEST_IDS,
  type Task,
} from "@clawtrate/core";
import { SETTING_CARD, type ShellTask } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { taskOf } from "../src/fold/shell.ts";

const row = (fields: Partial<ShellTask>): ShellTask =>
  ({
    id: "t1",
    botId: "ada",
    title: "Garden",
    status: "waiting",
    waitingFor: "question",
    agentSessionId: null,
    agentSubscription: null,
    titleSource: "person",
    pinned: false,
    unread: false,
    archivedAt: null,
    startedBy: null,
    isMain: false,
    model: null,
    effort: null,
    fast: null,
    fastUnavailable: false,
    createdAt: 1,
    updatedAt: 2,
    lastSequence: 3,
    lastMessageAt: null,
    preview: "",
    ...fields,
  }) as ShellTask;

const open = (count: number, turnId = "turn-1") =>
  Array.from({ length: count }, (_, at) => ({ requestId: `q${at}`, turnId }));

describe("open requests", () => {
  it("#7244: the exact question keeps its lifetime without guessing from the task or an older engine", () => {
    const asking = {
      requestId: "q1",
      turnId: "turn-1",
      kind: "question" as const,
      prompt: "Key?",
      createdAt: 1,
      live: true as const,
    };
    const task = taskOf(row({ asking: { ...asking, endsWithRun: true } }), undefined);
    const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
    expect(state.tasksByBot.ada![0]!.asking).toMatchObject({
      requestId: "turn-1:q1",
      endsWithRun: true,
    });
    expect(taskOf(row({ asking, liveHiddenQuestion: true }), undefined).asking).not.toHaveProperty(
      "endsWithRun",
    );
  });

  it("#7403: a second request only counts as an approval when the engine says so", () => {
    const requests = { openRequests: open(2) };
    const task = taskOf(row({ ...requests, liveApproval: true }), undefined);
    const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
    expect(endsWithEngine(state.tasksByBot.ada![0]!)).toBe(true);
    expect(endsWithEngine(taskOf(row(requests), undefined))).toBe(false);
  });

  it("#7081: the task keeps the engine's hidden question flag and assumes nothing from an older engine", () => {
    const task = taskOf(row({ liveHiddenQuestion: true, openRequests: open(2) }), undefined);
    const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
    expect(state.tasksByBot.ada![0]).toHaveProperty("liveHiddenQuestion", true);
    expect(taskOf(row({ openRequests: open(2) }), undefined)).not.toHaveProperty(
      "liveHiddenQuestion",
    );
  });

  it("#3923: names each open request as the task's asking names it, and an empty list as none open", () => {
    const asking = {
      requestId: "q0",
      turnId: "turn-1",
      kind: "question" as const,
      prompt: "Which?",
      createdAt: 1,
    };
    const folded = taskOf(row({ asking, openRequests: open(2) }), undefined);
    expect(folded.openRequests).toEqual(["turn-1:q0", "turn-1:q1"]);
    expect(folded.openRequests).toContain(folded.asking?.requestId);
    expect(taskOf(row({ status: "running", openRequests: [] }), undefined).openRequests).toEqual(
      [],
    );
  });

  it("#4299: an asking only the owner may allow keeps the engine's mark, and one without it has none", () => {
    const asking = {
      requestId: "a0",
      turnId: "turn-1",
      kind: "approval" as const,
      prompt: "Open the page?",
      createdAt: 1,
    };
    expect(taskOf(row({ asking: { ...asking, ownerOnly: true } }), undefined).asking).toMatchObject(
      { ownerOnly: true },
    );
    expect(taskOf(row({ asking }), undefined).asking).not.toHaveProperty("ownerOnly");
  });

  it("#4317: an asking whose run still goes keeps the engine's mark, and one without it has none", () => {
    const asking = {
      requestId: "q0",
      turnId: "turn-1",
      kind: "question" as const,
      prompt: "Which?",
      createdAt: 1,
    };
    expect(taskOf(row({ asking: { ...asking, live: true } }), undefined).asking).toMatchObject({
      live: true,
    });
    expect(taskOf(row({ asking }), undefined).asking).not.toHaveProperty("live");
  });

  it("#5794: a tool in Needs you keeps its own server through the state bounds", () => {
    const action = { kind: "tool" as const, server: "s".repeat(190), tool: "t".repeat(75) };
    const asked = { requestId: "a0", turnId: "turn-1", kind: "approval" as const, prompt: "Go?" };
    const task = taskOf(row({ asking: { ...asked, createdAt: 1, action } }), undefined);
    const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
    expect(state.tasksByBot.ada?.[0]?.asking?.action).toEqual(action);
  });

  it("#4144: a bot asking to turn its Ask before changes off keeps the engine's mark", () => {
    const asking = {
      requestId: "a0",
      turnId: "turn-1",
      kind: "approval" as const,
      prompt: "Let Ada work without asking you first?",
      createdAt: 1,
    };
    const marked = row({ asking: { ...asking, stopAsking: true } });
    expect(taskOf(marked, undefined).asking).toMatchObject({ stopAsking: true });
    expect(taskOf(row({ asking }), undefined).asking).not.toHaveProperty("stopAsking");
  });

  it("#3873: a setting's card is marked by its id, so its two lines are the question and what a yes allows", () => {
    const asking = {
      turnId: "turn-1",
      kind: "approval" as const,
      prompt: "Let Ada use this Mac without asking?\nIn all its chats and routines.",
      createdAt: 1,
    };
    const as = (requestId: string) =>
      taskOf(row({ asking: { ...asking, requestId } }), undefined).asking;
    expect(as(`${SETTING_CARD}uses-mac:1`)).toMatchObject({
      setting: "uses-mac",
      prompt: asking.prompt,
    });
    expect(as("a0")).not.toHaveProperty("setting");
  });

  it("#4731: a question sent as its words keeps the engine's mark, and one without it has none", () => {
    const asking = {
      requestId: "q0",
      turnId: "turn-1",
      kind: "question" as const,
      prompt: "Which?",
      createdAt: 1,
    };
    const marked = row({ asking: { ...asking, inWords: true } });
    expect(taskOf(marked, undefined).asking).toMatchObject({ inWords: true });
    expect(taskOf(row({ asking }), undefined).asking).not.toHaveProperty("inWords");
  });

  it("#6585: an approval keeps its title and the call of its kind, whatever else an engine sends", () => {
    const calls = { command: "rm a.txt", paths: ["notes/plan.md"], tool: "WebSearch" };
    const shown = (action: object, more: object = {}) => {
      const about = { requestId: "a0", turnId: "turn-1", kind: "approval", prompt: "Asks" };
      const asking = { ...about, createdAt: 1, action, ...more } as NonNullable<
        ShellTask["asking"]
      >;
      const task = taskOf(row({ asking }), undefined);
      const state = { ...initialState, tasksByBot: { ada: [task] } };
      expect(enforceState(state).tasksByBot.ada?.[0]?.asking).toEqual(task.asking);
      return task.asking;
    };
    const { command, paths, tool } = calls;
    const kinds = {
      command: { command },
      file_change: { paths },
      tool: { tool },
      access: { paths },
    };
    for (const [kind, call] of Object.entries(kinds)) {
      expect(shown({ kind, ...call })?.action).toEqual({ kind, ...call });
      expect(shown({ kind, ...calls })?.action).toEqual({ kind, ...call });
    }
    expect(shown({ kind: "command", command }, { title: "Delete a.txt?" })?.title).toBe(
      "Delete a.txt?",
    );
    expect(shown({ kind: "command", command })).not.toHaveProperty("title");
  });

  it("#3923: leaves out a list it can't take whole: absent, too long or of another shape", () => {
    expect(taskOf(row({}), undefined)).not.toHaveProperty("openRequests");
    const full = taskOf(row({ openRequests: open(MAX_OPEN_REQUEST_IDS) }), undefined);
    expect(full.openRequests).toHaveLength(MAX_OPEN_REQUEST_IDS);
    const odd = [
      open(MAX_OPEN_REQUEST_IDS + 1),
      [{ requestId: "q1" }],
      [{ requestId: "", turnId: "turn-1" }],
      ["turn-1:q1"],
      { requestId: "q1", turnId: "turn-1" },
    ];
    for (const openRequests of odd)
      expect(taskOf(row({ openRequests } as unknown as ShellTask), undefined)).not.toHaveProperty(
        "openRequests",
      );
  });

  it("#3923: a long request id is kept as the same digest in the list as in the task's asking", () => {
    const long = "r".repeat(2_000);
    const asking = {
      requestId: long,
      turnId: "turn-1",
      kind: "question" as const,
      prompt: "Which?",
      createdAt: 1,
    };
    const task = taskOf(
      row({ asking, openRequests: [{ requestId: long, turnId: "turn-1" }, ...open(1)] }),
      undefined,
    );
    const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
    const kept = state.tasksByBot.ada![0] as Task;
    expect(kept.asking!.requestId.length).toBeLessThan(long.length);
    expect(kept.openRequests).toEqual([kept.asking!.requestId, "turn-1:q0"]);
  });

  it("#3617: a chat that waits for someone else says so, and nothing it waits on this person for", () => {
    const theirs = taskOf(
      row({ status: "running", waitingFor: null, waitsForOthers: true }),
      undefined,
    );
    expect(theirs).toMatchObject({ status: "running", waitsForOthers: true });
    for (const field of ["waitingFor", "asking"]) expect(theirs).not.toHaveProperty(field);
    expect(taskOf(row({}), undefined)).not.toHaveProperty("waitsForOthers");
  });

  it("#5833: an asking keeps the one file a tool reads and where it is, only whole", () => {
    const placeOf = (place: unknown) => {
      const action = { kind: "tool" as const, tool: "Read", place } as NonNullable<
        NonNullable<ShellTask["asking"]>["action"]
      >;
      const asking = {
        ...{ requestId: "a0", turnId: "turn-1", kind: "approval" as const },
        ...{ prompt: "Read: /x/june.pdf", createdAt: 1, action },
      };
      const task = taskOf(row({ asking }), undefined);
      const state = enforceState({ ...initialState, tasksByBot: { ada: [task] } });
      return state.tasksByBot.ada![0]!.asking?.action?.place;
    };
    const place = { name: "june.pdf", folder: "~/Documents" };
    expect(placeOf(place)).toEqual(place);
    expect(placeOf({ ...place, search: true, more: 1 })).toEqual({ ...place, search: true });
    expect(placeOf({ name: "june.pdf" })).toBeUndefined();
    expect(placeOf(undefined)).toBeUndefined();
  });
});
