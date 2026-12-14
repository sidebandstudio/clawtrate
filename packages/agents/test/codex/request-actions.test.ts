import { describe, expect, it } from "vitest";
import { describeAsk } from "../../src/codex/requests.ts";

const actionOf = (method: string, params: unknown, changed?: (id: string) => string[]) =>
  describeAsk(method, params, undefined, undefined, undefined, changed)!.parts[0]!.action;

describe("F-721: what a Codex approval asks to do", () => {
  const ids = { threadId: "t", turnId: "u", itemId: "item-1", startedAtMs: 0, reason: null };

  it("is the command, or a command with none named", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    expect(actionOf("item/commandExecution/requestApproval", { ...ids, command })).toEqual({
      kind: "command",
      command,
    });
    expect(actionOf("item/commandExecution/requestApproval", { ...ids, command: null })).toEqual({
      kind: "command",
    });
    expect(
      actionOf("execCommandApproval", {
        conversationId: "t",
        callId: "c",
        command: ["ls", "-la"],
        cwd: "/work",
        reason: null,
      }),
    ).toEqual({ kind: "command", command: "ls -la" });
  });

  it("is a change of the files its item named, each as an approval shows a path", () => {
    const changed = (id: string) => (id === "item-1" ? ["/work/a.md", "/work/b\nc.md"] : []);
    expect(actionOf("item/fileChange/requestApproval", ids, changed)).toEqual({
      kind: "file_change",
      paths: ["/work/a.md"],
    });
    expect(
      actionOf("item/fileChange/requestApproval", { ...ids, itemId: "other" }, changed),
    ).toEqual({ kind: "file_change" });
    const fileChanges = { "/work/a.md": { type: "add" }, "/work/b.md": { type: "delete" } };
    expect(
      actionOf("applyPatchApproval", {
        conversationId: "t",
        callId: "c",
        fileChanges,
        reason: null,
      }),
    ).toEqual({ kind: "file_change", paths: ["/work/a.md", "/work/b.md"] });
  });

  it("keeps the reason Codex gives for a command or a change", () => {
    const reason = "Needs network access to fetch the receipts.";
    const command = "curl -O https://example.com/receipts.zip";
    expect(
      actionOf("item/commandExecution/requestApproval", {
        ...ids,
        command,
        reason: ` ${reason}\n`,
      }),
    ).toEqual({ kind: "command", command, reason });
    expect(
      actionOf("item/fileChange/requestApproval", { ...ids, reason }, () => ["/work/a.md"]),
    ).toEqual({ kind: "file_change", paths: ["/work/a.md"], reason });
    expect(
      actionOf("execCommandApproval", {
        conversationId: "t",
        callId: "c",
        command: ["ls"],
        cwd: "/work",
        reason,
      }),
    ).toEqual({ kind: "command", command: "ls", reason });
    // A blank reason is none.
    expect(
      actionOf("item/commandExecution/requestApproval", { ...ids, command, reason: " " }),
    ).toEqual({ kind: "command", command });
  });

  it("is more access, or a tool server's tool, and nothing for any other ask", () => {
    const permissions = { network: { enabled: true }, fileSystem: null };
    expect(
      actionOf("item/permissions/requestApproval", { ...ids, permissions, cwd: "/work" }),
    ).toEqual({ kind: "access" });
    const elicitation = {
      threadId: "t",
      turnId: "u",
      serverName: "github",
      mode: "form",
      message: "Allow create_issue?",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "create_issue", tool_params: {} },
    };
    expect(actionOf("mcpServer/elicitation/request", elicitation)).toEqual({
      kind: "tool",
      tool: "create_issue",
    });
    expect(
      actionOf("mcpServer/elicitation/request", { ...elicitation, _meta: null }),
    ).toBeUndefined();
  });
});
