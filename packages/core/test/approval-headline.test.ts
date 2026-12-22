import { describe, expect, it } from "vitest";
import { approvalHeadline } from "../src/index.ts";

describe("F-721: an engine approval in plain words, with its call under them", () => {
  it("says a command is run and keeps the command as the call", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    expect(approvalHeadline({ kind: "command", command }, "Clean up\n" + command)).toEqual({
      words: "Run a command",
      call: command,
    });
    expect(approvalHeadline({ kind: "command" }, "Run a command")).toEqual({
      words: "Run a command",
      call: "Run a command",
    });
  });

  it("counts the files a change names, one a line", () => {
    expect(approvalHeadline({ kind: "file_change", paths: ["/a.md"] }, "Edit: /a.md")).toEqual({
      words: "Change a.md",
      call: "/a.md",
    });
    expect(approvalHeadline({ kind: "file_change", paths: ["/a.md", "/b.md"] }, "x")).toEqual({
      words: "Change 2 files",
      call: "/a.md\n/b.md",
    });
    expect(approvalHeadline({ kind: "file_change" }, "Change files")).toEqual({
      words: "Change files",
      call: "Change files",
    });
  });

  it("#3705: names a tool server's tool in words, not by its call name", () => {
    expect(approvalHeadline({ kind: "tool", tool: "mcp__mail__send_draft" }, "x")).toEqual({
      words: "Use mail's send draft",
      call: "x",
    });
  });

  it("#4315: says what a built-in tool does, not the agent program's name for it", () => {
    const asked = (tool: string) => approvalHeadline({ kind: "tool", tool }, "x").words;
    expect(asked("WebSearch")).toBe("Search the web");
    expect(asked("WebFetch")).toBe("Open a web page");
    expect(asked("Skill")).toBe("Use Skill");
  });

  it("names a tool, or more access, over the request's own words", () => {
    expect(approvalHeadline({ kind: "tool", tool: "Fetch" }, "Fetch https://example.com")).toEqual({
      words: "Use Fetch",
      call: "Fetch https://example.com",
    });
    expect(approvalHeadline({ kind: "tool" }, "x")).toEqual({ words: "Use a tool", call: "x" });
    expect(approvalHeadline({ kind: "access" }, "Network")).toEqual({
      words: "Get more access",
      call: "Network",
    });
  });
});
