import type { ApprovalCard, Bot } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { approvalView } from "../src/cards/model.ts";

const card = (prompt: string, action?: ApprovalCard["action"]) =>
  ({
    kind: "plugin",
    status: "pending",
    agentId: null,
    relation: null,
    plugin: { title: prompt, description: null, detail: null, pluginId: null, toolName: null },
    systemAgent: null,
    exec: null,
    allowedDecisions: ["allow-once", "deny"],
    ...(action === undefined ? {} : { action }),
  }) as unknown as ApprovalCard;
const ada = { id: "ada", name: "Ada" } as Bot;

describe("F-721: the desktop's approval card on the engine", () => {
  it("leads with what the bot wants to do, the call under it in code", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    const view = approvalView(card(command, { kind: "command", command }), [], ada, "this Mac");
    expect(view.title).toBe("Ada wants to run a command");
    expect(view.summary).toMatchObject({ lead: "", code: command, codeFull: null });
    expect(view.exact).toEqual({ label: "Command", text: command });

    const files = approvalView(
      card("Change files", { kind: "file_change", paths: ["/work/a.md", "/work/b.md"] }),
      [],
      ada,
      "this Mac",
    );
    expect(files.title).toBe("Ada wants to change 2 files");
    expect(files.summary).toMatchObject({
      code: "/work/a.md…",
      codeFull: "/work/a.md\n/work/b.md",
    });
    expect(files.exact).toEqual({ label: "Files", text: "/work/a.md\n/work/b.md" });
  });

  it("puts the reason the agent gave under the call, and no line without one", () => {
    const command = "curl -O https://example.com/receipts.zip";
    const reason = "Needs network access to fetch the receipts.";
    const asked = card(`${reason}\n${command}`, { kind: "command", command, reason });
    expect(approvalView(asked, [], ada, "this Mac")).toMatchObject({
      title: "Ada wants to run a command",
      summary: { code: command },
      reason,
    });
    expect(approvalView(card(command, { kind: "command", command }), [], ada).reason).toBeNull();
  });

  it("reads a request without an action as before", () => {
    const view = approvalView(card("rm -rf ~/Downloads/old-receipts"), [], ada, "this Mac");
    expect(view.title).toBe("Ada asks for approval");
    expect(view.summary).toMatchObject({ lead: "rm -rf ~/Downloads/old-receipts", code: null });
  });
});
