import { describe, expect, it } from "vitest";
import { OpenAsks } from "../../src/codex/asks.ts";
import { describeAsk } from "../../src/codex/requests.ts";
import { OwnSettings } from "../../src/settings-files.ts";
import { loadRecording } from "../recordings.ts";

const actionOf = (method: string, params: unknown, changed?: (id: string) => string[]) =>
  describeAsk(method, params, undefined, undefined, changed)!.parts[0]!.action;

describe("F-721: what a Codex approval asks to do", () => {
  const ids = { threadId: "t", turnId: "u", itemId: "item-1", startedAtMs: 0, reason: null };

  it("is the command, or a command with none named; exact only as Codex runs it", () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    expect(actionOf("item/commandExecution/requestApproval", { ...ids, command })).toEqual({
      kind: "command",
      command,
      exact: true,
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

  it.each(["\n", "\r\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"])(
    "#6050: has Codex's reason in one line, so none of it looks like Clawtrate's own: %j",
    (end) => {
      const own = "If you allow this, it lasts until the end of this run.";
      const reason = ["Tidy up", own, "Thanks"].join(end);
      const asks = (method: string, more: object) =>
        describeAsk(method, { ...ids, reason, ...more })!.parts[0]!;
      const line = `Tidy up ${own} Thanks`;
      for (const [method, more, what] of [
        ["item/fileChange/requestApproval", {}, "Change files"],
        ["item/commandExecution/requestApproval", { command: "ls" }, "ls"],
        ["execCommandApproval", { command: ["ls"] }, "ls"],
      ] as const) {
        const { action, prompt } = asks(method, more);
        expect(action?.reason, method).toBe(line);
        expect(prompt, method).toBe(`${line}\n${what}`);
      }
      const permissions = { network: { enabled: true }, fileSystem: null };
      const { prompt } = asks("item/permissions/requestApproval", { permissions });
      expect(prompt).toBe(`${line}\nNetwork`);
    },
  );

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
    ).toEqual({ kind: "command", command, reason, exact: true });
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
    ).toEqual({ kind: "command", command, exact: true });
  });

  it("is exact for a change of one file in the bot's folder, uncut, while asking", () => {
    const own = new OwnSettings("/work");
    const ask = (paths: string[]) =>
      describeAsk("item/fileChange/requestApproval", ids, own, undefined, () => paths)!.parts[0]!
        .action;
    expect(ask(["/work/notes.md"])).toEqual({
      kind: "file_change",
      paths: ["/work/notes.md"],
      exact: true,
    });
    expect(ask(["/elsewhere/notes.md"])).toEqual({
      kind: "file_change",
      paths: ["/elsewhere/notes.md"],
    });
    expect(ask(["/work/a.md", "/work/b.md"])).toEqual({
      kind: "file_change",
      paths: ["/work/a.md", "/work/b.md"],
    });
    expect(ask(["/work/../etc/hosts"])).toEqual({
      kind: "file_change",
      paths: ["/work/../etc/hosts"],
    });
  });

  it("is more access, or a tool server's tool, and nothing for any other ask", () => {
    const permissions = { network: { enabled: true }, fileSystem: null };
    expect(
      actionOf("item/permissions/requestApproval", { ...ids, permissions, cwd: "/work" }),
    ).toEqual({ kind: "access", paths: [] });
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

describe("what a Codex request for more access lets it write", () => {
  const ids = { threadId: "t", turnId: "u", itemId: "item-1", startedAtMs: 0, reason: null };
  const asked = (fileSystem: unknown, network: unknown = null) =>
    actionOf("item/permissions/requestApproval", {
      ...ids,
      cwd: "/work",
      permissions: { network, fileSystem },
    });

  it("#4484: is nothing for network or reading alone, else each place, and unnamed past a pattern", () => {
    expect(asked(null, { enabled: true })).toEqual({ kind: "access", paths: [] });
    expect(asked({ read: ["/etc"], write: null })).toEqual({ kind: "access", paths: [] });
    expect(
      asked({
        read: null,
        write: ["reports"],
        entries: [{ path: { type: "path", path: "/tmp/out" }, access: "write" }],
      }),
    ).toEqual({ kind: "access", paths: ["/work/reports", "/tmp/out"] });
    expect(
      asked({
        read: null,
        write: null,
        entries: [{ path: { type: "glob_pattern", pattern: "/tmp/*" }, access: "write" }],
      }),
    ).toEqual({ kind: "access" });
  });

  it("#4484: leaves a place to write unnamed when it starts from the home or a variable", () => {
    expect(asked({ read: null, write: ["~/.clawtrate-work"] })).toEqual({ kind: "access" });
    expect(
      asked({
        read: null,
        write: null,
        entries: [{ path: { type: "path", path: "$HOME/.clawtrate-work" }, access: "write" }],
      }),
    ).toEqual({ kind: "access" });
    expect(asked({ read: ["~/notes"], write: null })).toEqual({ kind: "access", paths: [] });
  });

  it("#4484: shows the network and every place to write before the places to read", () => {
    const read = Array.from({ length: 10 }, (_, n) => `/read/${n}`);
    const prompt = describeAsk("item/permissions/requestApproval", {
      ...ids,
      cwd: "/work",
      permissions: {
        network: { enabled: true },
        fileSystem: {
          read,
          write: ["/out/a"],
          entries: [{ path: { type: "path", path: "/out/b" }, access: "write" }],
        },
      },
    })!.parts[0]!.prompt;
    expect(prompt.split("\n")).toEqual([
      "Network",
      "Write: /out/a",
      "Write: /out/b",
      ...read.slice(0, 8).map((path) => `Read: ${path}`),
      "And 2 more.",
    ]);
  });
});

describe("the work item a Codex request waits on", () => {
  const ids = { threadId: "t", turnId: "u", itemId: "item-1", startedAtMs: 0 };

  it("#4259 #4455: a request for more access names the item it came with", () => {
    const permissions = { network: { enabled: true }, fileSystem: null };
    const params = { ...ids, environmentId: null, cwd: "/work", reason: null, permissions };
    expect(describeAsk("item/permissions/requestApproval", params)?.itemId).toBe("item-1");
  });

  it("#4259 #4455: a tool's questions name the item they came with", () => {
    const question = { id: "q", header: "", question: "Which one?", isOther: true, options: null };
    const params = { ...ids, questions: [question], isBlocking: true, autoResolutionMs: null };
    expect(describeAsk("item/tool/requestUserInput", params)?.itemId).toBe("item-1");
  });

  it("#5890: Codex reports which parts take words and distinguishes a choice named decline from a skip", () => {
    const method = "item/tool/requestUserInput";
    const recording = loadRecording("plan_questions/codex_transcript.ndjson");
    const entry = recording.entries.find((e) => e.type === "emit_inbound" && e.label === method);
    if (entry?.type !== "emit_inbound") throw new Error("Missing recorded question");
    const { params } = entry.frame as { params: { questions: [object] } };
    const question = params.questions[0];
    const choice = { ...question, isOther: false, options: [{ label: "decline" }] };
    const questions = [question, { ...choice, id: "a" }, { ...choice, id: "b" }];
    const ask = describeAsk(method, { ...params, questions })!;
    const open = new OpenAsks();
    const events = open.add(1, ask, { id: "u" } as never);
    expect(events.map((event) => event.freeText)).toEqual([true, false, false]);
    expect(events[0]?.options.at(-1)).toEqual({ id: "decline", label: "Skip", skip: true });
    expect(events[1]?.options).toEqual([{ id: "decline", label: "decline" }]);
    open.answer("1/1", { text: "Both" });
    open.answer("1/2", { optionId: "decline" });
    expect(open.answer("1/3", null).reply?.result).toEqual({
      answers: {
        schema_preference: { answers: ["Both"] },
        a: { answers: ["decline"] },
        b: { answers: [] },
      },
    });
  });

  it("#4124: a question Codex marks secret says so, and any other doesn't", () => {
    const question = { id: "q", header: "", question: "API key?", isOther: false, options: null };
    const questions = [
      { ...question, isSecret: true },
      { ...question, isSecret: false },
    ];
    const params = { ...ids, questions, isBlocking: true, autoResolutionMs: null };
    const ask = describeAsk("item/tool/requestUserInput", params)!;
    expect(ask.parts.map((part) => part.secret)).toEqual([true, undefined]);
    const events = new OpenAsks().add(1, ask, { id: "u" } as never);
    expect(events.map((event) => event.secret)).toEqual([true, undefined]);
  });
});
