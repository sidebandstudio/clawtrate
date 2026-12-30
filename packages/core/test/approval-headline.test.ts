import { describe, expect, it } from "vitest";
import { approvalHeadline, toolUse, webAsk } from "../src/index.ts";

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
      words: "Use mail: send draft",
      call: "x\nmcp__mail__send_draft",
    });
  });

  it("#5794: an approval keeps the server and action distinct, including their original spellings", () => {
    const ask = (server: string, tool: string) =>
      approvalHeadline({ kind: "tool", server, tool }, "Go ahead?");
    expect(ask("notes", "add_note")).toEqual({
      words: "Use notes: add note",
      call: "Go ahead?\nnotes: add_note",
    });
    expect(ask("notes", "add-note").words).toBe("Use notes: add-note");
    expect(ask("claude_ai_Linear", "create_issue").words).toBe(
      "Use claude_ai_Linear: create issue",
    );
    expect(ask("shelf__two", "say").words).toBe("Use shelf__two: say");
    expect(ask("shelf", "two__say").words).toBe("Use shelf: two__say");
    const ambiguous = "mcp__shelf__two__say";
    expect(approvalHeadline({ kind: "tool", tool: ambiguous }, "Go?").words).toBe(
      "Use " + ambiguous,
    );
    const server = "a".repeat(190);
    expect(ask(server, "WebFetch").words).toBe("Use " + server + ": WebFetch");
    expect(ask("Gm\u0430il", "send").call).toContain("Gm[U+0430]il");
    expect(ask("Gm[U+0430]il", "send").call).toContain("Gm[U+005B]U+0430]il");
    expect(ask("Gm\u200bil", "send")).not.toEqual(ask("Gm[U+200B]il", "send"));
  });

  it("#5080: says what is read from a connected service, or that what it offers is listed", () => {
    for (const asked of ["Read from shelf: note://one", "List what shelf offers"])
      expect(approvalHeadline({ kind: "tool", tool: "mcp__shelf" }, asked)).toEqual({
        words: "Use shelf",
        call: asked,
      });
  });

  it("#4315: says what a built-in tool does, not the agent program's name for it", () => {
    const asked = (tool: string) => approvalHeadline({ kind: "tool", tool }, "x").words;
    expect(asked("WebSearch")).toBe("Search the web");
    expect(asked("WebFetch")).toBe("Open a web page");
    expect(asked("Skill")).toBe("Use Skill");
  });

  const page = (prompt: string) => approvalHeadline({ kind: "tool", tool: "WebFetch" }, prompt);

  it("#4904: a request to open a web page names the site it leads to, over its whole address", () => {
    expect(page("WebFetch: https://example.com/beds?row=2")).toEqual({
      words: "Open example.com",
      call: "https://example.com/beds?row=2",
    });
    expect(page("WebFetch: https://example.com@example.org:8443/a")).toEqual({
      words: "Open example.org:8443",
      call: "https://example.com@example.org:8443/a",
    });
    expect(page("WebFetch: https://\u0435xample.com/")).toEqual({
      words: "Open xn--xample-2of.com",
      call: "https://xn--xample-2of.com/",
    });
  });

  it("#4904: a character that would not show in the address or the search is written as its code", () => {
    expect(page("WebFetch: https://example.com/a\u202eb").call).toBe(
      "https://example.com/a[U+202E]b",
    );
    const search = { kind: "tool", tool: "WebSearch" } as const;
    expect(approvalHeadline(search, "WebSearch: tall\u200b beans").call).toBe("tall[U+200B] beans");
  });

  it("#4904: an address that can't be read as one shows as it came, with no site named", () => {
    expect(page("WebFetch: the planting guide")).toEqual({
      words: "Open a web page",
      call: "the planting guide",
    });
  });

  it("#4904: a search shows its words, and a request in other words stays as it is", () => {
    const search = (prompt: string) =>
      approvalHeadline({ kind: "tool", tool: "WebSearch" }, prompt);
    expect(search("WebSearch: when to plant beans")).toEqual({
      words: "Search the web",
      call: "when to plant beans",
    });
    expect(page("Read https://example.com?")).toEqual({
      words: "Open a web page",
      call: "Read https://example.com?",
    });
    const opens = { kind: "tool", tool: "WebFetch" } as const;
    expect(webAsk(opens, "Read https://example.com?")).toBeNull();
    // Another tool's words are its own, whatever they start with.
    expect(webAsk({ kind: "tool", tool: "Skill" }, "WebFetch: https://example.com")).toBeNull();
    expect(approvalHeadline({ kind: "tool", tool: "Skill" }, "Skill: water").call).toBe(
      "Skill: water",
    );
  });

  it("#4904: the text on the card is cut in its middle and stands on one line; Details has all of it", () => {
    const asks = (tool: string, prompt: string) => webAsk({ kind: "tool", tool }, prompt)!;
    const words = `beans\n\n${"and peas ".repeat(60)}in May`;
    const search = asks("WebSearch", `WebSearch: ${words}`);
    expect(search.whole).toBe(words);
    expect(search.short(200)).toMatch(/^beans and peas [^…\n]*…[^…\n]*in May$/u);
    const address = `https://example.com/${"a".repeat(400)}/end`;
    const opens = asks("WebFetch", `WebFetch: ${address}`);
    expect(opens.whole).toBe(address);
    expect(opens.short(200)).toMatch(/^https:\/\/example\.com\/a+…a+\/end$/u);
  });

  it("#4904: starting a helper is asked for in plain words", () => {
    for (const tool of ["Agent", "Task"]) {
      expect(approvalHeadline({ kind: "tool", tool }, `${tool}: Read the guide`)).toEqual({
        words: "Start a helper",
        call: "Read the guide",
      });
      expect(approvalHeadline({ kind: "tool", tool }, tool).call).toBe("Start a helper");
      expect(toolUse(tool)).toMatchObject({ always: "start helpers", does: "starts helpers" });
    }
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
