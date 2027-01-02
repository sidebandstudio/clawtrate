// A failed turn that ended on a failed Clawtrate tool call keeps that call in view with its error,
// and its card then points to no Details for a reason already shown (#3339). Whether it is shown
// comes from the record: the call the run ended on, failed, and what its row says. Every name and
// text is invented.
import { newRun, type Run, type Step } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { failedCallKept, unsentFileCalls } from "../src/live.ts";

const NOW = 1_800_000_000_000;
const WHY = "The page didn't load: a script on it threw an error.";
const said = (text: string) => ({ text, totalChars: text.length });

function step(name: string, change: Partial<Step> = {}): Step {
  return {
    id: `tool:${name}`,
    kind: "tool",
    title: name,
    toolName: name,
    toolCallId: name,
    status: "done",
    startedAt: NOW,
    endedAt: NOW,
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
    args: {},
    ...change,
  };
}

// The engine's own calls, as its record marks them (`engineTool`), not by their names.
const READ = step("mcp__clawtrate__read_task", { engineTool: "read_task" });
const failedRender = (result: string | null) =>
  step("mcp__clawtrate__render_page", {
    engineTool: "render_page",
    status: "failed",
    result: result === null ? null : said(result),
  });

const run = (steps: Step[], state: Run["state"] = "failed"): Run =>
  newRun("run-1", { state, origin: "local", bound: true, steps }, NOW - 4_000);

describe("a failed call kept in view, and its reason", () => {
  it("#3339: a finished run that ended on a failed call whose row says why: its reason is shown", () => {
    const ended = run([READ, failedRender(WHY)]);
    ended.error = { kind: "other", message: WHY };
    expect(failedCallKept(ended, {}, true)).toEqual({
      callId: "mcp__clawtrate__render_page",
      reasonShown: true,
    });
  });

  it("#7397: another reason for stopping still belongs on the run card when the last tool says why it failed", () => {
    const ended = run([READ, failedRender(WHY)]);
    ended.error = { kind: "other", message: "The connection closed." };
    expect(failedCallKept(ended, {}, true)).toEqual({
      callId: "mcp__clawtrate__render_page",
      reasonShown: false,
    });
  });

  it("#3339: the same call with nothing said under it: kept in view, its reason not shown", () => {
    expect(failedCallKept(run([READ, failedRender(null)]), {}, true)).toEqual({
      callId: "mcp__clawtrate__render_page",
      reasonShown: false,
    });
  });

  it("#3339: a run whose last call went through keeps no failed call in view", () => {
    expect(failedCallKept(run([failedRender(WHY), READ]), {}, true)).toBeNull();
  });

  it("#3339: a run still going keeps none yet", () => {
    expect(failedCallKept(run([READ, failedRender(WHY)], "running"), {}, true)).toBeNull();
  });

  it("#3339: a run that called no Clawtrate tool, or one off the engine, keeps none", () => {
    const shell = step("Bash", { status: "failed", result: said(WHY) });
    expect(failedCallKept(run([shell]), {}, true)).toBeNull();
    expect(failedCallKept(run([READ, failedRender(WHY)]), {}, false)).toBeNull();
  });
});

describe("the files a bot couldn't send", () => {
  const send = (id: string, name: string | null, status: Step["status"] = "failed") =>
    step(id, {
      toolName: "mcp__clawtrate__send_file",
      engineTool: "send_file",
      ...(name !== null && { engineTitle: name }),
      status,
      result: said(status === "failed" ? "No such file." : "Sent."),
    });

  it("#9603: each file that never went stays in view, whatever the run did after it", () => {
    const sends = [send("a", "ferry.csv"), send("b", "tides.csv"), send("c", "map.csv")];
    expect(unsentFileCalls(run([...sends, READ], "completed"), true)).toEqual(["a", "b", "c"]);
    expect(unsentFileCalls(run([READ], "completed"), true)).toEqual([]);
  });

  it("#9603: a file that went on another try isn't one of them, and one tried twice is named once", () => {
    const again = [send("a", "ferry.csv"), send("b", "ferry.csv", "done")];
    expect(unsentFileCalls(run(again, "completed"), true)).toEqual([]);
    const twice = [send("a", "ferry.csv"), send("b", "ferry.csv")];
    expect(unsentFileCalls(run(twice, "completed"), true)).toEqual(["b"]);
  });

  it("#9603: one the person said no to has no name in the record, and isn't one of them", () => {
    expect(unsentFileCalls(run([send("a", null), READ], "completed"), true)).toEqual([]);
  });

  it("#9603: none while the run goes on, as the bot may still try again", () => {
    expect(unsentFileCalls(run([send("a", "ferry.csv")], "running"), true)).toEqual([]);
  });
});
