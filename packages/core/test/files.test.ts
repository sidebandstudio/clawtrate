// The Work pane's files in the engine (work-pane.md, Part 1, sections 4, 7, 8
// and 9): which reader may address a file and the limits each meets, the
// bounded way content reaches a viewer, and the run markers from file-tool
// evidence. Test names carry the parity rows they support.

import { describe, expect, it } from "vitest";
import { fromBase64, sha256Hex, toBase64, utf8Bytes } from "../src/bytes.ts";
import {
  chunkBytesFor,
  commandsSince,
  fileChanges,
  fileMarks,
  fileSource,
  FILE_TRANSFER_TTL_MS,
  FileTransfers,
  changesUnlisted,
  finishedChanges,
  MAX_FILE_TRANSFERS,
  MAX_SAVE_BYTES,
  PendingSaves,
  stepPatch,
} from "../src/files.ts";
import { filePathsOf } from "../src/file-paths.ts";
import {
  applyAgentEvent,
  emptyActivity,
  mergeHistoryRuns,
  RawTable,
  runsFromHistory,
  type Run,
  type Step,
} from "../src/runs.ts";

const KEY = "agent:otto:task-1";

describe("content on its way to a viewer", () => {
  it("F-319: chunks put together give exactly the bytes the reader sent", () => {
    const transfers = new FileTransfers(() => 0);
    const owner = {};
    const bytes = Uint8Array.from({ length: 700_001 }, (_, i) => (i * 31 + 7) & 255);
    const start = transfers.start(owner, bytes, 262_144 - 512);
    expect(start.id).not.toBeNull();
    const parts = [start.data];
    for (let i = 1; i < start.chunks; i += 1) parts.push(transfers.chunk(owner, start.id!, i).data);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(262_144 - 512);
    expect(fromBase64(parts.join(""))).toEqual(bytes);
    // Read to the end: nothing of it is kept.
    expect(transfers.size).toBe(0);
  });

  it("small content needs no transfer", () => {
    const transfers = new FileTransfers(() => 0);
    expect(transfers.start({}, utf8Bytes("hi"), 1_000_000)).toEqual({
      id: null,
      chunks: 1,
      data: toBase64(utf8Bytes("hi")),
    });
    expect(transfers.size).toBe(0);
  });

  it("holds at most four transfers, each its viewer's own, dropped when released or idle", () => {
    let now = 0;
    const transfers = new FileTransfers(() => now);
    const one = {};
    const two = {};
    const big = new Uint8Array(chunkBytesFor(100_000) * 2);
    const ids = Array.from(
      { length: MAX_FILE_TRANSFERS },
      () => transfers.start(one, big, 100_000).id!,
    );
    expect(() => transfers.start(two, big, 100_000)).toThrow(/try again/);
    expect(() => transfers.chunk(two, ids[0]!, 1)).toThrow(/ended/);
    transfers.release(one, ids[0]);
    expect(transfers.size).toBe(MAX_FILE_TRANSFERS - 1);
    now += FILE_TRANSFER_TTL_MS + 1;
    expect(transfers.start(two, big, 100_000).id).not.toBeNull();
    expect(transfers.size).toBe(1);
    transfers.release(two);
    expect(transfers.size).toBe(0);
  });

  it("F-319: a file waiting to be saved is at most what a reader sends, one per window, and its bytes move", () => {
    const saves = new PendingSaves();
    const tooLarge = new ArrayBuffer(MAX_SAVE_BYTES + 1);
    expect(() => saves.hold(1, tooLarge)).toThrow(/more than any of the gateway's readers sends/);
    expect(tooLarge.byteLength).toBe(MAX_SAVE_BYTES + 1);
    expect(saves.size).toBe(0);
    const handed = Uint8Array.from([239, 187, 191, 97, 10]).buffer;
    const ticket = saves.hold(1, handed);
    // Moved, not copied: what handed them over is left empty.
    expect(handed.byteLength).toBe(0);
    expect(new Uint8Array(saves.get(ticket)!)).toEqual(Uint8Array.from([239, 187, 191, 97, 10]));
    expect(() => saves.hold(1, new ArrayBuffer(1))).toThrow(/waiting to be saved/);
    expect(() => saves.hold(2, new ArrayBuffer(1))).toThrow(/waiting to be saved/);
    saves.release(ticket);
    expect(saves.get(ticket)).toBeNull();
    expect(saves.size).toBe(0);
    // A later save of the same window has a ticket of its own.
    const later = saves.hold(1, new ArrayBuffer(2));
    expect(later).not.toBe(ticket);
    expect(saves.get(ticket)).toBeNull();
    saves.release(later);
    saves.hold(2, new ArrayBuffer(MAX_SAVE_BYTES));
    expect(saves.size).toBe(1);
  });

  it("an idle transfer is dropped past its time by the next transfer or chunk read, not on a timer", () => {
    let now = 0;
    const transfers = new FileTransfers(() => now);
    const owner = {};
    const big = new Uint8Array(chunkBytesFor(100_000) * 2);
    const id = transfers.start(owner, big, 100_000).id!;
    now += FILE_TRANSFER_TTL_MS + 1;
    // Nothing has asked since: it is still held, and still counts against the four.
    expect(transfers.size).toBe(1);
    expect(() => transfers.chunk(owner, id, 1)).toThrow(/ended/);
    expect(transfers.size).toBe(0);
  });

  it("is full only while four transfers are still in time: a wait for room doesn't wait on expired ones", () => {
    let now = 0;
    const transfers = new FileTransfers(() => now);
    const big = new Uint8Array(chunkBytesFor(100_000) * 2);
    for (let held = 0; held < MAX_FILE_TRANSFERS; held += 1) transfers.start({}, big, 100_000);
    expect(transfers.full()).toBe(true);
    now += FILE_TRANSFER_TTL_MS + 1;
    expect(transfers.full()).toBe(false);
    expect(transfers.start({}, big, 100_000).id).not.toBeNull();
  });

  it("base64, UTF-8 and SHA-256 give the standard answers", () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 13) & 255);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    expect(toBase64(utf8Bytes("Man"))).toBe("TWFu");
    expect(toBase64(utf8Bytes("Ma"))).toBe("TWE=");
    expect(toBase64(utf8Bytes("M"))).toBe("TQ==");
    expect(fromBase64("not base64!")).toBeNull();
    expect(sha256Hex(utf8Bytes("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(utf8Bytes("a".repeat(1000)))).toBe(
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3",
    );
    expect([...utf8Bytes("é☕𝄞")]).toEqual([0xc3, 0xa9, 0xe2, 0x98, 0x95, 0xf0, 0x9d, 0x84, 0x9e]);
  });
});

// Markers and sources, from steps as the run engine builds them.
const step = (
  id: string,
  toolName: string,
  paths: string[],
  status: Step["status"],
  at: number,
  extra: Partial<Step> = {},
): Step => ({
  id: `tool:${id}`,
  kind: "tool",
  title: toolName,
  toolName,
  toolCallId: id,
  status,
  startedAt: at,
  endedAt: status === "running" ? null : at + 1,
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
  ...(paths.length
    ? {
        files: { paths, changed: status === "done" ? true : null, created: null },
        // The result's details as the engine keeps them: the change they report.
        ...(status === "done" ? { details: { changed: true } } : {}),
      }
    : {}),
  ...extra,
});
const run = (id: string, state: Run["state"], steps: Step[]): Run =>
  ({ ...emptyRunFields, id, state, steps }) as unknown as Run;
const emptyRunFields = {
  bound: true,
  origin: "gateway",
  steps: [],
  pendingCards: [],
  closedCards: [],
};

describe("the run markers and the step behind a file", () => {
  it("F-321: writing, then changed this run, then changed last run, until the next run starts", () => {
    const writing = run("r1", "running", [step("a", "write", ["notes/a.md"], "running", 10)]);
    expect([...fileMarks({ runs: [writing] })]).toEqual([["notes/a.md", "writing"]]);
    const written = run("r1", "running", [step("a", "write", ["notes/a.md"], "done", 10)]);
    expect([...fileMarks({ runs: [written] })]).toEqual([["notes/a.md", "this-run"]]);
    const ended = { ...written, state: "completed" as const };
    expect([...fileMarks({ runs: [ended] })]).toEqual([["notes/a.md", "last-run"]]);
    const next = run("r2", "running", []);
    expect([...fileMarks({ runs: [ended, next] })]).toEqual([]);
  });

  it("F-321: a failed write, a write that changed nothing, a read and a command mark nothing", () => {
    const steps = [
      step("a", "write", ["a.md"], "failed", 10),
      step("b", "edit", ["b.md"], "done", 11, {
        files: { paths: ["b.md"], changed: false, created: null },
      }),
      step("c", "read", ["c.md"], "done", 12),
      step("d", "exec", [], "done", 13),
    ];
    expect([...fileMarks({ runs: [run("r1", "running", steps)] })]).toEqual([]);
  });

  it("F-321: a write the gateway refused, or whose result establishes no change, marks nothing", () => {
    const refused = step("a", "write", ["a.md"], "done", 10, {
      details: { status: "forbidden", error: "Outside the workspace" },
    });
    const unsaid = step("b", "write", ["b.md"], "done", 11, { details: null });
    expect([...fileMarks({ runs: [run("r1", "running", [refused, unsaid])] })]).toEqual([]);
  });

  it("F-448: a call the gateway marked as a command counts as one, whatever its name", () => {
    const runs = [
      run("r1", "running", [step("a", "process", [], "done", 700, { commandBearing: true })]),
    ];
    expect(commandsSince({ runs }, 600)).toBe(true);
  });

  it("F-448: commands since the list was checked are noticed; file results are counted for the refetch", () => {
    const runs = [
      run("r1", "running", [
        step("a", "exec", [], "done", 500),
        step("b", "write", ["a.md"], "done", 600),
      ]),
    ];
    expect(commandsSince({ runs }, 400)).toBe(true);
    expect(commandsSince({ runs }, 501)).toBe(false);
    expect(finishedChanges({ runs })).toBe(1);
  });

  it("F-448: a command that started before the check and ended after it, or still runs, counts as since", () => {
    const ended = [run("r1", "completed", [step("a", "exec", [], "done", 500, { endedAt: 700 })])];
    expect(commandsSince({ runs: ended }, 600)).toBe(true);
    expect(commandsSince({ runs: ended }, 700)).toBe(false);
    const running = [run("r1", "running", [step("a", "exec", [], "running", 500)])];
    expect(commandsSince({ runs: running }, 600)).toBe(true);
  });

  it("F-448: a command with no time can't be placed against the check (#2504)", () => {
    const untimed = step("a", "exec", [], "done", 0, { startedAt: null, endedAt: null });
    expect(commandsSince({ runs: [run("r1", "completed", [untimed])] }, 600)).toBeNull();
    const later = step("b", "exec", [], "done", 700);
    expect(commandsSince({ runs: [run("r1", "completed", [untimed, later])] }, 600)).toBe(true);
  });

  it("F-447: the source is the last change of exactly this path, else its read; never a name match", () => {
    const runs = [
      run("r1", "completed", [
        step("a", "read", ["notes/a.md"], "done", 10),
        step("b", "write", ["notes/a.md"], "done", 20),
      ]),
      run("r2", "completed", [
        step("c", "read", ["notes/a.md"], "done", 30),
        step("d", "write", ["other/a.md"], "done", 40),
      ]),
    ];
    expect(fileSource({ runs }, "notes/a.md")?.stepId).toBe("tool:b");
    expect(fileSource({ runs }, "a.md")).toBeNull();
    expect(fileChanges({ runs }, "notes/a.md").map((each) => each.stepId)).toEqual(["tool:b"]);
  });

  it("F-152: a change is read from a live result's patch and from the diff history keeps", () => {
    expect(
      stepPatch({
        source: "live",
        runId: "r",
        call: null,
        result: { result: { details: { patch: "@@", created: true } } },
      }),
    ).toEqual({ patch: "@@", diff: null, created: true, tooLarge: false });
    expect(
      stepPatch({
        source: "history",
        runId: "r",
        call: null,
        // As the gateway's history keeps a write's result: its diff, not its patch.
        result: {
          role: "toolResult",
          details: { changed: true, diff: "-1 Leave at 9:00.\n+1 Leave at 8:30." },
        },
      }),
    ).toEqual({
      patch: null,
      diff: "-1 Leave at 9:00.\n+1 Leave at 8:30.",
      created: null,
      tooLarge: false,
    });
  });

  it("the paths a file tool's call names, as the gateway's list reads them", () => {
    expect(filePathsOf("write", { path: "notes/a.md", content: "x" })).toEqual(["notes/a.md"]);
    expect(filePathsOf("read", { file_path: "b.md" })).toEqual(["b.md"]);
    expect(filePathsOf("exec", { path: "x" })).toEqual([]);
    expect(
      filePathsOf("apply_patch", {
        input: "*** Begin Patch\n*** Update File: a.md\n*** Move to: c.md\n*** Add File: b.md\n",
      }),
    ).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("F-321: the run engine keeps a file tool's paths and its result's details on the step", () => {
    const raw = new RawTable();
    const ctx = { sessionKey: KEY, now: 5_000, raw };
    const agent = (seq: number, data: Record<string, unknown>) => ({
      runId: "r1",
      seq,
      stream: "tool",
      ts: 1_000 + seq,
      sessionKey: KEY,
      data,
    });
    let activity = emptyActivity;
    activity = applyAgentEvent(
      activity,
      {
        runId: "r1",
        seq: 1,
        stream: "lifecycle",
        ts: 1_000,
        sessionKey: KEY,
        data: { phase: "start" },
      },
      ctx,
    ).activity;
    activity = applyAgentEvent(
      activity,
      agent(2, {
        phase: "start",
        name: "write",
        toolCallId: "c1",
        args: { path: "notes/a.md", content: "hi" },
      }),
      ctx,
    ).activity;
    expect(fileMarks(activity).get("notes/a.md")).toBe("writing");
    activity = applyAgentEvent(
      activity,
      agent(3, {
        phase: "result",
        name: "write",
        toolCallId: "c1",
        isError: false,
        result: {
          content: [{ type: "text", text: "ok" }],
          details: { changed: true, created: true, patch: "@@" },
        },
      }),
      ctx,
    ).activity;
    const written = activity.runs[0]!.steps.find((each) => each.id === "tool:c1")!;
    expect(written.files).toEqual({ paths: ["notes/a.md"], changed: true, created: true });
    expect(fileMarks(activity).get("notes/a.md")).toBe("this-run");
  });

  it("F-448: a write whose start the live stream missed takes its paths from history, so its result is counted for the refetch", () => {
    const raw = new RawTable();
    const ctx = { sessionKey: KEY, now: 5_000, raw };
    // Only the result arrived live (its start was in a gap): the step names no file.
    let activity = applyAgentEvent(
      emptyActivity,
      {
        runId: "r1",
        seq: 1,
        stream: "lifecycle",
        ts: 1_000,
        sessionKey: KEY,
        data: { phase: "start" },
      },
      ctx,
    ).activity;
    activity = applyAgentEvent(
      activity,
      {
        runId: "r1",
        seq: 3,
        stream: "tool",
        ts: 1_003,
        sessionKey: KEY,
        data: {
          phase: "result",
          name: "write",
          toolCallId: "c1",
          isError: false,
          result: { content: [{ type: "text", text: "ok" }], details: { changed: true } },
        },
      },
      ctx,
    ).activity;
    expect(finishedChanges(activity)).toBe(0);
    // History holds the call with its arguments: the paths come from there.
    const rows = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "write",
            arguments: { path: "notes/scratch.md", content: "hi" },
          },
        ],
        __openclaw: { id: "a1", seq: 2, runId: "r1" },
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "write",
        isError: false,
        content: [{ type: "text", text: "ok" }],
        __openclaw: { id: "t1", seq: 3, runId: "r1" },
      },
    ];
    const merged = mergeHistoryRuns(activity.runs, runsFromHistory(rows, "r1", ctx), ctx).runs;
    const step = merged[0]!.steps.find((each) => each.id === "tool:c1")!;
    expect(step.files?.paths).toEqual(["notes/scratch.md"]);
    expect(finishedChanges({ runs: merged })).toBe(1);
  });

  it("F-448: a write whose result never arrived is of unknown outcome until history gives its result, and then it is the file's source", () => {
    const raw = new RawTable();
    const ctx = { sessionKey: KEY, now: 5_000, raw };
    const event = (seq: number, stream: string, data: Record<string, unknown>) => ({
      runId: "r1",
      seq,
      stream,
      ts: 1_000 + seq,
      sessionKey: KEY,
      data,
    });
    // The write started, its result never arrived, and the run ended: the engine closed it.
    let activity = emptyActivity;
    for (const each of [
      event(1, "lifecycle", { phase: "start" }),
      event(2, "tool", {
        phase: "start",
        name: "write",
        toolCallId: "c1",
        args: { path: "notes/scratch.md", content: "hi" },
      }),
      event(3, "lifecycle", { phase: "end" }),
    ])
      activity = applyAgentEvent(activity, each, ctx).activity;
    // How it ended is not known: it is not said to have failed, and it is no file's source.
    expect(activity.runs[0]!.steps[0]).toMatchObject({ status: "unknown", error: null });
    expect(fileSource(activity, "notes/scratch.md")).toBeNull();
    expect(finishedChanges(activity)).toBe(1);
    // History holds the write's result: that is how the step ended.
    const rows = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "write",
            arguments: { path: "notes/scratch.md", content: "hi" },
          },
        ],
        __openclaw: { id: "a1", seq: 2, runId: "r1" },
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "write",
        isError: false,
        content: [{ type: "text", text: "ok" }],
        __openclaw: { id: "t1", seq: 3, runId: "r1" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "I wrote notes/scratch.md." }],
        stopReason: "stop",
        __openclaw: { id: "a2", seq: 4, runId: "r1" },
      },
    ];
    const merged = mergeHistoryRuns(activity.runs, runsFromHistory(rows, null, ctx), ctx).runs;
    const step = merged[0]!.steps.find((each) => each.id === "tool:c1")!;
    expect(step.status).toBe("done");
    expect(step.error).toBeNull();
    expect(fileSource({ runs: merged }, "notes/scratch.md")?.stepId).toBe("tool:c1");
  });

  it("F-448: a finished change is unlisted until a list holds one of its paths as modified", () => {
    const written = run("r1", "completed", [
      step("a", "write", ["notes/scratch.md"], "done", 10),
      step("b", "edit", ["same.md"], "done", 11, {
        files: { paths: ["same.md"], changed: false, created: null },
      }),
      step("c", "write", ["failed.md"], "failed", 12),
      step("d", "read", ["read.md"], "done", 13),
    ]);
    const file = (path: string, kind: "modified" | "read") => ({
      path,
      workspacePath: path,
      name: path,
      kind,
      missing: false,
      size: 1,
      updatedAt: 1,
    });
    expect(changesUnlisted({ runs: [written] }, { files: [], omitted: 0 })).toBe(true);
    expect(
      changesUnlisted(
        { runs: [written] },
        { files: [file("notes/scratch.md", "read")], omitted: 0 },
      ),
    ).toBe(true);
    expect(
      changesUnlisted(
        { runs: [written] },
        { files: [file("notes/scratch.md", "modified")], omitted: 0 },
      ),
    ).toBe(false);
    // A list that left files out cannot say.
    expect(changesUnlisted({ runs: [written] }, { files: [], omitted: 3 })).toBe(false);
  });
});
