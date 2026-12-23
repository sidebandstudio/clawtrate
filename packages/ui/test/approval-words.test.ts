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

  it("#4187: says what allowing it ends only where the engine does", () => {
    const ends = (action: ApprovalCard["action"]) =>
      approvalView(card("ls", action), [], ada, "this Mac").ends;
    const command = { kind: "command", command: "ls" } as const;
    expect(ends({ ...command, closesAccounts: true })).toBe(
      "If you allow this, Ada can't use your accounts in this chat any more.",
    );
    expect(ends(command)).toBeNull();
    expect(ends(undefined)).toBeNull();
  });

  it("reads a request without an action as before", () => {
    const view = approvalView(card("rm -rf ~/Downloads/old-receipts"), [], ada, "this Mac");
    expect(view.title).toBe("Ada asks for approval");
    expect(view.summary).toMatchObject({ lead: "rm -rf ~/Downloads/old-receipts", code: null });
  });
});

describe("#4168: an engine tool's card opens on its whole text", () => {
  const plugin = (detail: string, detailCut?: true) => {
    const asked = card("Message Bo: Water the beds…");
    return { ...asked, plugin: { ...asked.plugin!, detail, ...(detailCut && { detailCut }) } };
  };

  it("#4168: shows the text exactly as it will be sent, with no note when nothing is hidden", () => {
    const whole = "Water the beds.\n\tThen the pots, 👩‍🌾 and all.";
    const view = approvalView(plugin(whole), [], ada, "this Mac");
    expect(view.exact).toEqual({ label: "Detail", text: whole });
    expect(view.rows.map((row) => row.label)).not.toContain("Hidden");
    expect(view.rows.map((row) => row.label)).not.toContain("Cut");
  });

  it("#4168: writes each character that would not show as its code, and says so", () => {
    const view = approvalView(plugin("Pay \u202Eevil\u202C now\u200B."), [], ada, "this Mac");
    expect(view.exact).toEqual({ label: "Detail", text: "Pay [U+202E]evil[U+202C] now[U+200B]." });
    expect(view.rows).toContainEqual({
      label: "Hidden",
      value:
        "This has characters that don't show, or that change the order of the text. Each is written here as its code, such as [U+202E]. They're sent as they are.",
    });
  });

  it("#4168: says when the engine kept only the first part of the text", () => {
    const view = approvalView(plugin("x".repeat(20_000), true), [], ada, "this Mac");
    expect(view.rows).toContainEqual({
      label: "Cut",
      value: "Only its first 20,000 characters are shown.",
    });
  });
});
