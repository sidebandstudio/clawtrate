// A run's history on OpenClaw 2026.12.2 with Code Mode on, as `chat.history` gives it: the model
// calls `exec` with a cell of code; each tool the code calls is kept as its own row
// (`customType: "openclaw.nested-tool.v1"`), whose content is that call's `toolCall` part and its
// `toolResult` part, each naming the cell (`parentToolCallId`); then the cell's own result. Shapes
// as 2026.12.2's `nestedToolActivityContent` and chat display projection write them. Fixture
// names only.

import { NESTED_TOOL_ROW } from "../src/bot-names.ts";

/** Otto's folder, as the gateway's file list gives it (`workspaceRoot`). */
export const ROOT = "/srv/claw/workspaces/otto";
export const KEY = "agent:otto:main";
const T0 = 1_795_000_000_000;

/** One tool call: its name, arguments and how it ended. */
export type Call = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  isError?: boolean;
  text?: string;
  details?: Record<string, unknown>;
};

/** One thing the run did: a call at the top level, or a cell and the calls its code made. */
export type Done =
  | { call: Call }
  | { cell: string; calls: Call[]; text?: string }
  /** Calls an earlier cell's code made after it yielded (`wait`), kept where they ran. */
  | { later: string; calls: Call[] };

const meta = (runId: string, n: number) => ({ id: `r-${runId}-${n}`, seq: n, runId });

/**
 * A run's rows: the person's message, then each thing done in order, then the reply. A top-level
 * call is an assistant row with its `toolCall` and a `toolResult` row; a cell is an assistant row
 * with the `exec` call, a nested row per call its code made, then the cell's `toolResult`.
 */
export function codeModeRun(
  runId: string,
  message: string,
  done: Done[],
  reply = "Done.",
  /** When the person's message was stored; each row after it is a second later. */
  start = T0,
): unknown[] {
  let n = 0;
  const at = () => start + n * 1_000;
  const row = (record: Record<string, unknown>) => {
    n += 1;
    return {
      ...record,
      timestamp: at(),
      __openclaw: { ...meta(runId, n), ...(record.__openclaw ?? {}) },
    };
  };
  const result = (call: Call) => ({
    toolCallId: call.id,
    toolName: call.name,
    isError: call.isError === true,
    content: [{ type: "text", text: call.text ?? (call.isError ? "Failed." : "Done.") }],
    ...(call.details ? { details: call.details } : {}),
  });
  const rows: unknown[] = [
    row({
      role: "user",
      content: message,
      __openclaw: { idempotencyKey: `${runId}:user`, senderIsOwner: true, runId: undefined },
    }),
  ];
  const nested = (cell: string, call: Call) => {
    const startedAt = at();
    return row({
      role: "custom",
      customType: NESTED_TOOL_ROW,
      display: true,
      excludeFromContext: true,
      runId,
      details: {
        runId,
        scopeId: `scope-${runId}`,
        afterEntryId: null,
        startOrder: n,
        parentToolCallId: cell,
        toolCallId: call.id,
        toolName: call.name,
        isError: call.isError === true,
        startedAt,
        timestamp: startedAt,
      },
      content: [
        {
          type: "toolCall",
          id: call.id,
          runId,
          name: call.name,
          arguments: call.args,
          parentToolCallId: cell,
          timestamp: startedAt,
        },
        {
          type: "toolResult",
          role: "toolResult",
          runId,
          scopeId: `scope-${runId}`,
          parentToolCallId: cell,
          startedAt,
          timestamp: startedAt,
          ...result(call),
        },
      ],
    });
  };
  for (const each of done) {
    if ("later" in each) {
      for (const call of each.calls) rows.push(nested(each.later, call));
      continue;
    }
    if ("call" in each) {
      rows.push(
        row({
          role: "assistant",
          content: [
            { type: "toolCall", id: each.call.id, name: each.call.name, arguments: each.call.args },
          ],
          stopReason: "toolUse",
        }),
        row({ role: "toolResult", ...result(each.call) }),
      );
      continue;
    }
    rows.push(
      row({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: each.cell,
            name: "exec",
            arguments: { title: "Rename myself", code: "await tools.edit({ path, edits });" },
          },
        ],
        stopReason: "toolUse",
      }),
    );
    for (const call of each.calls) rows.push(nested(each.cell, call));
    rows.push(
      row({
        role: "toolResult",
        toolCallId: each.cell,
        toolName: "exec",
        isError: false,
        content: [{ type: "text", text: each.text ?? "ok" }],
      }),
    );
  }
  rows.push(
    row({ role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" }),
  );
  return rows;
}

/** Otto's edit of the Name line of its IDENTITY.md, at `path`. */
export const editName = (
  id: string,
  path = `${ROOT}/IDENTITY.md`,
  extra: Partial<Call> = {},
): Call => ({
  id,
  name: "edit",
  args: { path, edits: [{ oldText: "- **Name:** Otto", newText: "- **Name:** Juniper" }] },
  details: { changed: true, diff: "-- **Name:** Otto\n+- **Name:** Juniper" },
  ...extra,
});

/** A read of outside content, by its tool. */
export const outside = (id: string, name: string): Call => ({
  id,
  name,
  args:
    name === "web_fetch"
      ? { url: "https://example.com/names" }
      : name === "read"
        ? { path: `${ROOT}/notes/names.md` }
        : name === "sessions_history"
          ? { sessionKey: "agent:juniper:main" }
          : {},
});
