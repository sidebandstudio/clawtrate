// A file's Changes on the engine: which request each change belongs to, the way back to it, and what
// was recorded of the change. Mounted through the real pane on a stand-in bridge. Every name is
// made up.
import {
  fileChanges,
  initialState,
  newRun,
  type ClawtrateBridge,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { requestRow, revealFileRow } from "../src/work/change-request.ts";
import { revealStep, type StepRef } from "../src/work/links.tsx";
import { ChangesView } from "../src/work/Reader.tsx";
import { FilesTab } from "../src/work/FilesTab.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const PATH = "beds.md";
/** A run's edit of the file, whose call shares its id with every other run's. */
const edit = (at: number, call = "call_1") =>
  ({
    ...{ id: `tool:${call}`, kind: "tool", title: "Edit", toolName: "edit", toolCallId: call },
    ...{ status: "done", startedAt: at, endedAt: at, argsText: null },
    files: { paths: [PATH], created: null },
  }) as unknown as Step;
/** `anchor`: the message the run is drawn by; `known`: it is known to have started the run. */
const run = (id: string, at: number, anchor: string | null, known = true) => ({
  ...newRun(id, { state: "completed", origin: "gateway", steps: [edit(at)] }, at),
  ...{ anchorItemId: anchor, anchorKeyed: known },
});
const said = (id: string, text: string) => ({
  ...{ id, messageId: id, role: "user", timestamp: 1, model: null },
  blocks: [{ kind: "text", text }],
});

type FollowUp = Pick<
  Transcript["items"][number],
  "steered" | "intoRun" | "followsCall" | "steerWaiting"
>;
let tasks = 0;
/** The file's Changes, newest first, with the patch recorded for each run in `patches`. */
function changesOf(
  runs: ReturnType<typeof run>[],
  items: (ReturnType<typeof said> & FollowUp)[],
  patches: Record<string, string> = {},
  commands = false,
) {
  tasks += 1;
  const taskKey = `task-${tasks}`;
  const transcript = {
    sessionKey: taskKey,
    status: "ready",
    runs,
    items,
    hasMore: false,
  } as unknown as Transcript;
  return showChanges(transcript, patches, commands);
}

async function showChanges(
  transcript: Transcript,
  patches: Record<string, string> = {},
  commands = false,
) {
  const taskKey = transcript.sessionKey;
  const live = { status: "connected" as const, gatewayId: "engine-a", target: 1, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...live, engine: true as const },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string; runId: string }) => {
      if (command.type === "listTaskFiles")
        return {
          ...{ key: taskKey, root: null, omitted: 0, checkedAt: 1, gitCheckout: null },
          files: [
            {
              ...{ path: PATH, workspacePath: PATH, name: PATH, kind: "modified" },
              ...{ missing: false, size: 6, updatedAt: 3 },
            },
          ],
          folder: { kind: "workspace", sameAsWorkspace: true },
        };
      if (command.type === "readStepRaw") {
        const patch = patches[command.runId];
        const result = patch === undefined ? {} : { details: { patch } };
        const { runId } = command;
        return { status: "available", raw: { source: "history", runId, call: null, result } };
      }
      return {
        ...{ status: "content", kind: "text", mimeType: "text/plain", bytes: 6, hash: "a" },
        ...{ reader: "sessions.files.get" },
        facts: { name: PATH, path: PATH, size: 6, updatedAt: 3, mimeType: "text/plain" },
        transfer: { id: null, chunks: 1, data: Buffer.from("Beans\n").toString("base64") },
      };
    },
  } as unknown as ClawtrateBridge;
  const shown: string[] = [];
  const steps: StepRef[] = [];
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(FilesTab, {
        ...{ key: taskKey, bridge, taskKey, artifactRequest: null, visible: true, transcript },
        ...{ botId: "parcel", bot: "Parcel", bots: [], online: true, drawer: false },
        ...{ now: 9, connectedAt: 1 },
        request: null,
        announce() {},
        onShowInChat: commands ? (step: StepRef) => void steps.push(step) : null,
        onShowRequest: (itemId: string) => void shown.push(itemId),
        onPathChange() {},
      }),
    );
  });
  const [file] = tree.root.findAll(
    ({ type, props }) => type === "button" && String(props["aria-label"]).startsWith(`${PATH},`),
  );
  if (!file) throw new Error("The changed file is missing from the task.");
  await act(async () => (file.props.onClick as () => void)());
  const [tab] = tree.root.findAllByProps({ role: "tab", "data-view": "changes" });
  if (!tab) throw new Error("The file has no Changes tab.");
  await act(async () => (tab.props.onClick as () => void)());
  const [changes] = tree.root.findAll(({ props }) => props["data-testid"] === "changes");
  if (!changes) throw new Error("the file's Changes aren't shown");
  const wordsOf = (node: typeof changes) =>
    node
      .findAll(({ type, props }) => typeof type === "string" && props.className === "change-note")
      .map(textOf);
  const rows = changes.findAll(({ type }) => type === "section");
  return {
    shown,
    steps,
    taskKey,
    transcript,
    notes: () => wordsOf(changes),
    rows: () => rows.map(wordsOf),
    descriptions: rows.map((row) => row.findAllByProps({ className: "change-note" })[0]?.props.id),
    differences: rows.map((row) => row.findAllByProps({ className: "lc" }).map(textOf)),
    lines: () => rows.map((row) => row.findAll(({ props }) => "data-kind" in props).length > 0),
    ways: () =>
      rows.map((row) => row.findAll(({ type }) => type === "button").map((button) => button.props)),
  };
}

it("#6746: a file edited in two requests names each one's own words, goes back to that message, and says only the times were recorded", async () => {
  const pane = await changesOf(
    [run("r1", 1, "m1"), run("r2", 2, "m2")],
    [
      said("m1", "Plan the **beds**.\n\nKeep the path clear."),
      said("m2", `Add peas ${"by the gate ".repeat(30)}`),
    ],
  );
  const [newest, oldest] = pane.rows();
  expect(oldest).toEqual(["Run for “Plan the beds.”"]);
  expect(newest).toEqual([expect.stringMatching(/^Run for “Add peas by the gate .*…”$/)]);
  expect(newest![0]!.length).toBeLessThan(140);
  // Said once for them all, and no difference is drawn that wasn't recorded.
  expect(pane.notes()[0]).toBe("Only the times of these changes were recorded.");
  expect(pane.lines()).toEqual([false, false]);

  expect(pane.ways().map((ways) => ways.length)).toEqual([1, 1]);
  for (const [way] of pane.ways()) await act(() => (way!.onClick as () => void)());
  expect(pane.shown).toEqual(["m2", "m1"]);
});

/** Fold the engine's events, including the separate handoff to the agent, all at one time. */
function beforeBoth(callsBefore?: number) {
  const taskId = `task-${++tasks}`;
  const task = {
    ...{ id: taskId, botId: "parcel", title: "Garden", status: "running", waitingFor: null },
    ...{ agentSessionId: null, agentSubscription: null, titleSource: "person", pinned: false },
    ...{ unread: false, archivedAt: null, startedBy: null, isMain: false, model: null },
    ...{ effort: null, fast: null, fastUnavailable: false, createdAt: 1, updatedAt: 1 },
    lastSequence: 0,
  };
  const empty = fromSnapshot({
    t: "task.snapshot",
    ...{ taskId, task, sequence: 0 },
    ...{ messages: [], turns: [], items: [], requests: [], earlier: false },
  });
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>) => ({
    ...{ sequence: ++sequence, eventId: `e${sequence}`, commandId: `c${sequence}` },
    ...{ taskId, kind, payload, occurredAt: 1 },
  });
  const turnId = "r1";
  const change = (itemId: string) =>
    event("item.changed", {
      ...{ turnId, itemId, kind: "file_change", status: "completed", title: PATH },
      changes: [{ path: PATH, applied: true }],
    });
  const record = applyEvents(empty, [
    event("message.sent", {
      ...{ messageId: "m1", role: "person", ordinal: 1, text: "Write the list." },
      startsTurn: turnId,
    }),
    event("turn.began", { turnId, canSteer: true }),
    event("message.sent", {
      ...{ messageId: "m2", role: "person", ordinal: 2, text: "Add beans." },
      ...{ turnId, status: "steered" },
      ...(callsBefore === undefined ? {} : { callsBefore }),
    }),
    event("message.handed", { turnId, messageId: "m2" }),
    change("call_1"),
    change("call_2"),
    event("turn.ended", { turnId, status: "finished" }),
  ]);
  const transcript = transcriptOf(taskId, record, 1);
  const followUp = transcript.items.find((item) => item.id === "m2");
  expect(followUp).toMatchObject({ steered: true, intoRun: turnId });
  expect(followUp?.steerWaiting).toBeUndefined();
  expect(followUp?.followsCall).toBeUndefined();
  return transcript;
}

it("#6746: a follow-up before the first call links both edits to that message", async () => {
  const pane = await showChanges(beforeBoth(0));
  expect(pane.rows()).toEqual([["After “Add beans.”"], ["After “Add beans.”"]]);
  for (const [way] of pane.ways()) await act(() => (way!.onClick as () => void)());
  expect(pane.shown).toEqual(["m2", "m2"]);
});

it("#6746: a follow-up without a recorded call count leaves both edits unlinked", async () => {
  const pane = await showChanges(beforeBoth());
  const unknown = "The order of these messages and changes isn't known.";
  expect(pane.rows()).toEqual([[unknown], [unknown]]);
  expect(pane.ways()).toEqual([[], []]);
});

it("#6746: two changes in one run lead to the messages before each call, even at the same time", async () => {
  const turn = { ...run("r1", 1, "m1"), steps: [edit(1), edit(1, "call_2")] };
  const steer = { steered: true, intoRun: "r1", followsCall: "call_1" };
  const pane = await changesOf(
    [turn],
    [
      said("m1", "Write the list."),
      { ...said("m2", "Add beans."), ...steer },
      { ...said("m3", "Later."), ...steer, followsCall: "call_2" },
      { ...said("m4", "Other run."), ...steer, intoRun: "r2" },
      { ...said("m5", "Still waiting."), ...steer, steerWaiting: true },
    ],
    {},
    true,
  );
  expect(pane.rows()).toEqual([["After “Add beans.”"], ["Run for “Write the list.”"]]);
  for (const ways of pane.ways())
    for (const button of ways) await act(() => (button.onClick as () => void)());
  expect(pane.shown).toEqual(["m2", "m1"]);
  expect(pane.steps.map((step) => step.stepId)).toEqual(["tool:call_2", "tool:call_1"]);
});

it("#6746: a missing call leaves the follow-up’s place unknown instead of linking the wrong message", async () => {
  const steer = { steered: true, intoRun: "r1", followsCall: "missing" };
  const pane = await changesOf(
    [run("r1", 1, "m1")],
    [said("m1", "Write the list."), { ...said("m2", "Add beans."), ...steer }],
  );
  expect(pane.rows()).toEqual([["The order of these messages and changes isn't known."]]);
  expect(pane.ways()).toEqual([[]]);
});

it("#6746: reused run and call IDs cannot carry a request or a late difference into another task", async () => {
  const runs = [{ ...run("r1", 1, "m1"), steps: [edit(1), edit(2, "call_2")] }];
  const transcript = (sessionKey: string) =>
    ({
      sessionKey,
      status: "ready",
      runs,
      items: [said("m1", `Write ${sessionKey}.`)],
    }) as unknown as Transcript;
  const changes = fileChanges(transcript("first"), PATH);
  const read = (word: string) => ({
    status: "available",
    raw: { result: { details: { patch: `@@ -1 +1 @@\n-Beans\n+${word}\n` } } },
  });
  let finish!: () => void;
  let resume!: () => void;
  const late = new Promise<void>((resolve) => (finish = resolve));
  const held = new Promise<void>((resolve) => (resume = resolve));
  const bridge = {
    async invoke({ key, stepId }: { key: string; stepId: string }) {
      if (key === "first" && stepId === "tool:call_1") await late;
      if (key === "second") await held;
      return read(key);
    },
  } as unknown as ClawtrateBridge;
  const draw = (taskKey: string, shown: Transcript) =>
    createElement(ChangesView, {
      ...{ taskKey, transcript: shown, bridge, engine: true, path: PATH, name: PATH, changes },
      ...{ checkout: false, focusStep: null, onShowInChat: null, now: 3 },
      onShowRequest() {},
    });
  let tree!: Renderer;
  await act(async () => void (tree = create(draw("first", transcript("first")))));
  const visible = () =>
    tree.root
      .findAll(({ props }) => props.className === "change-note" || props.className === "lc")
      .map(textOf)
      .join(" ");
  expect(visible()).toContain("added: first");
  await act(async () => tree.update(draw("second", transcript("first"))));
  expect(visible()).not.toContain("first");
  expect(tree.root.findAllByProps({ children: "Show request" })).toHaveLength(0);
  await act(async () => tree.update(draw("second", transcript("second"))));
  await act(async () => resume());
  await act(async () => finish());
  expect(visible()).not.toContain("first");
  expect(visible()).toContain("Write second.");
  expect(tree.root.findAllByProps({ className: "lc" }).map(textOf)).toEqual([
    "removed: Beans",
    "added: second",
    "removed: Beans",
    "added: second",
  ]);
});

it("#6746: a recorded difference is shown, and only the change without one says so", async () => {
  const pane = await changesOf(
    [run("r1", 1, "m1"), run("r2", 2, "m2")],
    [said("m1", "Plan the beds."), said("m2", "Add peas.")],
    { r2: "@@ -1 +1,2 @@\n Beans\n+Peas\n" },
  );
  expect(pane.lines()).toEqual([true, false]);
  expect(pane.rows()).toEqual([
    ["Run for “Add peas.”"],
    ["Run for “Plan the beds.”", "Only the time of this change was recorded."],
  ]);
});

it("#6746: two edits of the same file show only the lines recorded for each run", async () => {
  const pane = await changesOf(
    [run("first", 1, "m1"), run("second", 2, "m2")],
    [said("m1", "Double the order."), said("m2", "Move delivery to Friday.")],
    {
      first: "@@ -1 +1 @@\n-3 boxes\n+6 boxes\n",
      second: "@@ -2 +2 @@\n-Thursday\n+Friday\n",
    },
  );
  expect(pane.rows()).toEqual([
    ["Run for “Move delivery to Friday.”"],
    ["Run for “Double the order.”"],
  ]);
  expect(pane.differences).toEqual([
    ["removed: Thursday", "added: Friday"],
    ["removed: 3 boxes", "added: 6 boxes"],
  ]);
});

it("#6746: a change whose request isn't known or isn't loaded names none, and one without words says that", async () => {
  const pane = await changesOf(
    [run("r1", 1, "m1", false), run("r2", 2, "gone"), run("r3", 3, "m3")],
    [said("m1", "Plan the beds."), said("m3", "")],
  );
  expect(pane.rows()).toEqual([
    ["Run for a message without text"],
    ["The message this run answered isn't loaded here."],
    ["The message this run answered isn't known."],
  ]);
  expect(pane.ways().map((ways) => ways.length)).toEqual([1, 0, 0]);
});

it("#6746: Show request reaches each message and Show in chat reaches that run’s action even with a reused call ID", async () => {
  const pane = await changesOf(
    [run("r1", 1, "m1"), run("r2", 2, "m2")],
    [
      said("m1", "Write the list."),
      said("m2", "Change the quantity."),
      said("later", "Also check the seal."),
    ],
    {},
    true,
  );
  expect(pane.rows()).toEqual([["Run for “Change the quantity.”"], ["Run for “Write the list.”"]]);
  expect(new Set(pane.descriptions).size).toBe(2);
  for (const [index, ways] of pane.ways().entries()) {
    expect(ways.map((button) => button.children)).toEqual(["Show in chat", "Show request"]);
    for (const button of ways) {
      expect(button["aria-describedby"]).toBe(pane.descriptions[index]);
      await act(() => (button.onClick as () => void)());
    }
  }
  expect(pane.shown).toEqual(["m2", "m1"]);
  expect(pane.steps.map((step) => [step.runId, step.stepId])).toEqual([
    ["r2", "tool:call_1"],
    ["r1", "tool:call_1"],
  ]);

  const { parseHTML } = createRequire(import.meta.url)("../../engine/node_modules/linkedom") as {
    parseHTML(html: string): { document: Document; Element: typeof Element };
  };
  const row = (n: number) => `
    <div class="msg-unit" data-message="m${n}"><div class="msg" id="question${n}"></div></div>
    <details data-call="call_1" data-call-run="r${n}"><summary id="step${n}"></summary></details>`;
  const page = parseHTML(
    `<html><body><main><div class="transcript">${row(1)}${row(2)}</div></main></body></html>`,
  );
  const main = page.document.querySelector("main")!;
  const focused: string[] = [];
  const scrolled: string[] = [];
  for (const target of main.querySelectorAll<HTMLElement>("[id]")) {
    target.focus = () => void focused.push(target.id);
    target.scrollIntoView = () => void scrolled.push(target.id);
  }
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("Element", page.Element);
  vi.stubGlobal("HTMLDetailsElement", class {});
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => (work(), 0));
  try {
    for (const [index, id] of pane.shown.entries()) {
      const request = requestRow(main, pane.transcript, pane.taskKey, id);
      expect(revealFileRow(request)).toBe(true);
      const step = pane.steps[index]!;
      expect(
        revealStep(pane.taskKey, { id: step.stepId.replace(/^tool:/, ""), runId: step.runId }),
      ).toBe(true);
    }
    expect(requestRow(main, pane.transcript, "another-task", "m1")).toBeNull();
    expect(requestRow(main, pane.transcript, pane.taskKey, "gone")).toBeNull();
    const loading = { ...pane.transcript, status: "loading" as const };
    expect(requestRow(main, loading, pane.taskKey, "m1")).toBeNull();
    const cleared = { ...pane.transcript, items: [] };
    expect(requestRow(main, cleared, pane.taskKey, "m1")).toBeNull();
    expect(scrolled).toEqual(["question2", "question1"]);
    expect(focused).toEqual(["question2", "step2", "question1", "step1"]);

    // The task can change while the fold opens, even to the same run and call IDs.
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (work: () => void) => frames.push(work));
    let current = pane.taskKey;
    const here = () => current === pane.taskKey;
    const call = { id: "call_1", runId: "r1" };
    expect(revealStep(pane.taskKey, call, here)).toBe(true);
    frames.shift()!();
    current = "another-task";
    main.innerHTML = `<div class="transcript">${row(1)}</div>`;
    const other = main.querySelector<HTMLElement>("#step1")!;
    other.focus = () => void focused.push("another task");
    frames.shift()!();
    expect(focused).not.toContain("another task");
    expect(revealStep(pane.taskKey, call, here)).toBe(false);

    // Another task's chat, with a call of the same id: no change of this task leads there.
    main.innerHTML = `<div class="transcript">${row(9)}</div>`;
    for (const step of pane.steps)
      expect(revealStep(pane.taskKey, { id: "call_1", runId: step.runId })).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
