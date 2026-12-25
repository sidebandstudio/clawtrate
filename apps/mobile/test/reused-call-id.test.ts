// Two runs whose calls share an id, as a provider that numbers its calls afresh in each run gives
// them (#1322): each history row's action reads its own run's call. Every name is invented.

import { type TranscriptBlock } from "@clawtrate/core";
import { expect, it } from "vitest";
import { chatRows } from "../src/transcript.ts";
import { run, said, stepText, task, toolStep, transcript } from "./fixtures/run-model.ts";

const TASK = task({ key: "agent:otto:board", botId: "otto" });
const LINK = { connected: true, closed: false };
const BOARD = { mcpApp: { serverName: "boards", toolName: "show_board" } };

const block = (name: string): TranscriptBlock => ({
  kind: "tool-call",
  callId: "call_1",
  name,
  argumentsText: "{}",
  result: null,
});
const done = (name: string, details: Record<string, unknown> | null = null) =>
  toolStep("call_1", name, { status: "done", result: stepText("ok"), details });

it("#1322: two runs that reuse a call id each draw their own run's call", () => {
  const t = transcript(
    TASK.key,
    [
      said("user", "u1", "Run the checks"),
      said("assistant", "a1", [block("run_checks")], { runId: "r1" }),
      said("user", "u2", "Show the board"),
      said("assistant", "a2", [block("show_board")], { runId: "r2" }),
    ],
    {
      runs: [
        run("r1", { state: "completed", anchorItemId: "u1", steps: [done("run_checks")] }),
        run("r2", { state: "completed", anchorItemId: "u2", steps: [done("show_board", BOARD)] }),
      ],
    },
  );
  const calls = chatRows(TASK, t, "Otto", 0, LINK).flatMap((row) =>
    row.kind === "action" ? row.calls : [],
  );
  expect(calls.map((call) => [call.name, call.details])).toEqual([
    ["run_checks", null],
    ["show_board", BOARD],
  ]);
});
