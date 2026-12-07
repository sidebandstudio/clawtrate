// A bot renamed from a Code Mode history (F-552): the calls a cell made from its code, kept as
// their own rows (`code-mode-history.ts`, OpenClaw 2026.12.2's shapes), are read for the rename
// alone (`nestedCalls`, `withNestedCalls`): each in the cell's place, as the same call at the top
// level would be. A cell whose calls weren't kept stays a tool read.

import { describe, expect, it } from "vitest";
import {
  judgeRename,
  nameWritten,
  nestedCalls,
  withNestedCalls,
  type RunStepFacts,
} from "../src/bot-names.ts";
import { codeModeRun, editName, outside, ROOT, type Call, type Done } from "./code-mode-history.ts";

const ASK = "call yourself Juniper";
const cell = (id: string, ...calls: Call[]): Done => ({ cell: id, calls });
const top = (call: Call): Done => ({ call });

/** The run's steps as the conversation holds them: its top-level calls and cells, never a cell's calls. */
const held = (done: Done[]): RunStepFacts[] =>
  done.flatMap((each) =>
    "later" in each
      ? []
      : "call" in each
        ? [
            {
              toolName: each.call.name,
              args: JSON.stringify(each.call.args),
              ok: each.call.isError !== true,
              id: each.call.id,
            },
          ]
        : [{ toolName: "exec", args: '{"code":"…"}', ok: true, id: each.cell }],
  );

/** Whose the rename was, and whether the run's own steps wrote the name, read as the rename reads. */
const judged = (
  done: Done[],
  root: string | null = ROOT,
  live: RunStepFacts[] = [],
  rows: unknown[] = codeModeRun("run-1", ASK, done),
) => {
  const steps = withNestedCalls(
    [...held(done), ...live],
    nestedCalls(rows).filter((each) => each.run === "run-1"),
  );
  const facts = { sentHere: true, text: ASK, attachments: false, steered: false, steps };
  return {
    ...judgeRename({ ...facts, workspaceRoot: root }, "Juniper"),
    written: nameWritten(steps, "Juniper", root),
  };
};

describe("F-552: a bot renamed from a Code Mode history", () => {
  it("F-552: history's rows for a cell's calls are read with their run, cell, tool, arguments and own result", () => {
    const calls = nestedCalls(
      codeModeRun("run-1", ASK, [
        cell("cell-1", outside("n-1", "web_fetch"), editName("n-2", undefined, { isError: true })),
      ]),
    );
    expect(calls.map(({ run, cell, id, step }) => [run, cell, id, step.toolName, step.ok])).toEqual(
      [
        ["run-1", "cell-1", "n-1", "web_fetch", true],
        ["run-1", "cell-1", "n-2", "edit", false],
      ],
    );
    // Only a write's arguments are kept.
    expect(calls[0]!.step.args).toBeNull();
    expect(JSON.parse(calls[1]!.step.args!).path).toBe(`${ROOT}/IDENTITY.md`);
  });

  it("F-552: a nested edit of the bot's own IDENTITY.md, by its absolute path or its bare name, is the person's rename", () => {
    expect(judged([cell("cell-1", editName("n-1"))])).toEqual({
      whose: "person",
      source: null,
      written: true,
    });
    expect(judged([cell("cell-1", editName("n-1", "IDENTITY.md"))]).written).toBe(true);
    // Its live step too, already held: counted once.
    const live = held([top(editName("n-1"))]);
    expect(judged([cell("cell-1", editName("n-1"))], ROOT, live)).toMatchObject({
      whose: "person",
      written: true,
    });
  });

  it("F-552: a nested edit whose result is an error, or under another folder, or with no folder known, renames nothing", () => {
    expect(judged([cell("cell-1", editName("n-1", undefined, { isError: true }))])).toMatchObject({
      written: false,
    });
    expect(
      judged([cell("cell-1", editName("n-1", "/srv/claw/workspaces/juniper/IDENTITY.md"))]),
    ).toMatchObject({ written: false });
    expect(judged([cell("cell-1", editName("n-1", `${ROOT}/notes/../IDENTITY.md`))])).toMatchObject(
      { written: false },
    );
    expect(judged([cell("cell-1", editName("n-1"))], null)).toMatchObject({ written: false });
  });

  it("F-552: outside content read inside a cell counts exactly as the same read at the top level, before a nested or a top-level write", () => {
    for (const tool of ["web_fetch", "read", "sessions_history", "some_new_tool"]) {
      const atTop = judged([top(outside("o-1", tool)), top(editName("e-1"))]);
      expect(atTop.whose, tool).toBe("bot");
      expect(atTop.source, tool).not.toBeNull();
      // A nested read, then a nested write.
      expect(judged([cell("cell-1", outside("o-1", tool), editName("e-1"))]), tool).toEqual(atTop);
      // A nested read, then a top-level write.
      expect(judged([cell("cell-1", outside("o-1", tool)), top(editName("e-1"))]), tool).toEqual(
        atTop,
      );
      // A top-level read, then a nested write.
      expect(judged([top(outside("o-1", tool)), cell("cell-1", editName("e-1"))]), tool).toEqual(
        atTop,
      );
    }
    // A read after the write, nested or not, is not before it.
    expect(judged([cell("cell-1", editName("e-1"), outside("o-1", "web_fetch"))]).whose).toBe(
      "person",
    );
    expect(judged([top(editName("e-1")), cell("cell-1", outside("o-1", "web_fetch"))]).whose).toBe(
      "person",
    );
  });

  it("F-552: a cell whose calls weren't kept, and a wait, still count as a tool read before the write", () => {
    expect(judged([cell("cell-1"), top(editName("e-1"))])).toMatchObject({
      whose: "bot",
      source: "tool",
    });
    expect(
      judged([top({ id: "w-1", name: "wait", args: { cell: "cell-1" } }), top(editName("e-1"))]),
    ).toMatchObject({ whose: "bot", source: "tool" });
  });

  it("F-552: another run's cell calls, or a cell of another id, are not this run's", () => {
    const steps = held([cell("cell-1")]);
    const other = nestedCalls(codeModeRun("run-2", ASK, [cell("cell-1", editName("n-1"))]));
    const mine = other.filter((each) => each.run === "run-1");
    expect(withNestedCalls(steps, mine)).toEqual(steps);
    const elsewhere = nestedCalls(codeModeRun("run-1", ASK, [cell("cell-9", editName("n-1"))]));
    expect(withNestedCalls(steps, elsewhere)).toEqual(steps);
  });

  // A cell is replaced by its calls only when that is provably all it did: otherwise it stays a
  // tool read before them, and its write still renames, but as the bot's.
  const bots = { whose: "bot", source: "tool", written: true };
  const reads = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...outside(`r-${i}`, "read"), id: `r-${i}` }));

  it("F-552: a cell the cap cuts keeps its newest calls and stays a tool read", () => {
    // The fetch is the 33rd call back: cut, so the cell isn't whole.
    expect(
      judged([cell("cell-1", outside("f-1", "web_fetch"), editName("e-1"), ...reads(31))]),
    ).toEqual(bots);
    // Within the cap, the fetch is read where it ran.
    expect(
      judged([cell("cell-1", outside("f-1", "web_fetch"), editName("e-1"), ...reads(30))]),
    ).toMatchObject({ whose: "bot", source: "web" });
  });

  it("F-552: a later run's cell that pushes this run's calls past the cap leaves this cell a tool read", () => {
    const done = [cell("cell-1", outside("f-1", "web_fetch"), editName("e-1"))];
    const rows = [
      ...codeModeRun("run-1", ASK, done),
      ...codeModeRun(
        "run-2",
        "and tidy up",
        [cell("cell-2", ...reads(31))],
        "Done.",
        1_795_100_000_000,
      ),
    ];
    expect(judged(done, ROOT, [], rows)).toEqual(bots);
  });

  it("F-552: a row of a cell that can't be read leaves that cell a tool read", () => {
    const done = [cell("cell-1", outside("f-1", "web_fetch"), editName("e-1"))];
    const rows = codeModeRun("run-1", ASK, done);
    const at = rows.findIndex((row) => JSON.stringify(row).includes('"f-1"'));
    const fetch = rows[at] as { content: Array<Record<string, unknown>> };
    // Its id is longer than an id's bound.
    const long = rows.map((row, i) =>
      i === at
        ? { ...fetch, content: [{ ...fetch.content[0], id: "f".repeat(1_025) }, fetch.content[1]] }
        : row,
    );
    expect(judged(done, ROOT, [], long)).toEqual(bots);
    // It names no run.
    const runless = rows.map((row, i) => {
      if (i !== at) return row;
      const { runId: _, __openclaw, ...rest } = row as Record<string, unknown>;
      return { ...rest, __openclaw: { ...(__openclaw as object), runId: undefined } };
    });
    expect(judged(done, ROOT, [], runless)).toEqual(bots);
    // It names no cell: its run's cells aren't whole either.
    const cellless = rows.map((row, i) =>
      i === at
        ? {
            ...fetch,
            content: [{ ...fetch.content[0], parentToolCallId: undefined }, fetch.content[1]],
          }
        : row,
    );
    expect(judged(done, ROOT, [], cellless)).toEqual(bots);
    // Read whole, the fetch counts where it ran.
    expect(judged(done).source).toBe("web");
  });

  it("F-552: a cell that yielded, with a top-level fetch before its write, is no person's rename", () => {
    // In time: the cell starts and yields; a fetch at the top level; wait; the cell's edit.
    const done: Done[] = [
      cell("cell-1"),
      top(outside("f-1", "web_fetch")),
      top({ id: "w-1", name: "wait", args: {} }),
      { later: "cell-1", calls: [editName("e-1")] },
    ];
    expect(judged(done)).toEqual(bots);
    // With no wait among the steps held, the fetch between the cell's call and its row still
    // keeps the cell in place.
    const nowait = done.filter((each) => !("call" in each) || each.call.name !== "wait");
    expect(judged(nowait)).toEqual(bots);
    // A wait alone, with nothing between: still not whole.
    expect(
      judged([
        cell("cell-1"),
        top({ id: "w-1", name: "wait", args: {} }),
        { later: "cell-1", calls: [editName("e-1")] },
      ]),
    ).toEqual(bots);
  });

  it("F-552: a wait in history after the cell, or among the steps held, leaves it a tool read", () => {
    const done = [cell("cell-1", editName("e-1"))];
    const wait = top({ id: "w-1", name: "wait", args: {} });
    // In history only (the steps held end before it).
    expect(judged(done, ROOT, [], codeModeRun("run-1", ASK, [...done, wait]))).toEqual(bots);
    // Among the steps only (history read before its row).
    expect(judged([...done, wait], ROOT, [], codeModeRun("run-1", ASK, done))).toEqual(bots);
    expect(judged(done)).toMatchObject({ whose: "person" });
  });

  it("F-552: a cell's row that names neither its run nor its cell leaves every cell a tool read", () => {
    const done = [cell("cell-1", editName("e-1"))];
    const rows = codeModeRun("run-1", ASK, done);
    const stray = {
      role: "custom",
      customType: "openclaw.nested-tool.v1",
      content: [{ type: "toolCall", id: "x-1", name: "web_fetch", arguments: {} }],
    };
    expect(judged(done, ROOT, [], [...rows.slice(0, 3), stray, ...rows.slice(3)])).toEqual(bots);
  });
});
