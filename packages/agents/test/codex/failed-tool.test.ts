import { describe, expect, it } from "vitest";
import { workItem } from "../../src/codex/items.ts";
import type { ThreadItem } from "../../src/codex/protocol/v2/ThreadItem.ts";

const call = (status: string, result: unknown, error: unknown): ThreadItem =>
  ({
    type: "mcpToolCall",
    id: "call-1",
    server: "clawtrate",
    tool: "make_bot",
    status,
    arguments: {},
    result,
    error,
  }) as unknown as ThreadItem;

const text = (...lines: string[]) => ({
  content: lines.map((line) => ({ type: "text", text: line })),
  structuredContent: null,
  _meta: null,
});

describe("a Codex MCP tool call that failed", () => {
  it("says why: its error's message", () => {
    const item = workItem(call("failed", null, { message: "Not from here." }), true);
    expect(item).toMatchObject({ status: "failed", detail: "Not from here." });
  });

  it("says why: its result's text, when it has no error", () => {
    const item = workItem(call("failed", text("Not from here.", "Ask in main."), null), true);
    expect(item).toMatchObject({ status: "failed", detail: "Not from here.\nAsk in main." });
  });

  it("hides a secret in the reason", () => {
    const item = workItem(call("failed", null, { message: "key sk-1" }), true, (said) =>
      said.replace("sk-1", "•••"),
    );
    expect(item?.detail).toBe("key •••");
  });

  it("carries no reason when it gave none, nor on a call that worked", () => {
    expect(workItem(call("failed", null, null), true)).not.toHaveProperty("detail");
    expect(workItem(call("completed", text("Made."), null), true)).not.toHaveProperty("detail");
  });
});
