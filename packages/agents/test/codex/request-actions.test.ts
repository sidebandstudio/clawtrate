import { describe, expect, it } from "vitest";
import { NotTakenError } from "../../src/adapter.ts";
import { OpenAsks } from "../../src/codex/asks.ts";
import { describeAsk } from "../../src/codex/requests.ts";
import { OwnSettings } from "../../src/settings-files.ts";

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
    ).toEqual({ kind: "command", command, reason, botReason: true, exact: true });
    expect(
      actionOf("item/fileChange/requestApproval", { ...ids, reason }, () => ["/work/a.md"]),
    ).toEqual({ kind: "file_change", paths: ["/work/a.md"], reason, botReason: true });
    expect(
      actionOf("execCommandApproval", {
        conversationId: "t",
        callId: "c",
        command: ["ls"],
        cwd: "/work",
        reason,
      }),
    ).toEqual({ kind: "command", command: "ls", reason, botReason: true });
    // A blank reason is none.
    expect(
      actionOf("item/commandExecution/requestApproval", { ...ids, command, reason: " " }),
    ).toEqual({ kind: "command", command, exact: true });
  });

  it("#6585: says the bot's folder only for a command that starts in it", () => {
    const said = (cwd: string, more: object, own?: OwnSettings) =>
      describeAsk("item/commandExecution/requestApproval", { ...ids, ...more, cwd }, own)!.parts[0]!
        .action?.folder;
    const own = new OwnSettings("/work");
    const named = { command: "cat /work/notes.md" };
    expect(said("/work", named, own)).toBe("/work");
    expect(said("/work", { command: "cat notes.md", reason: "Read the notes" }, own)).toBe(".");
    expect(said("/work", { command: "cat notes.md" }, own)).toBeUndefined();
    expect(said("/elsewhere", named, own)).toBeUndefined();
    expect(said("/work", named)).toBeUndefined();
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
      server: "github",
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

  it("#8339: a question's choices keep what Codex says of each", () => {
    const options = [{ label: "East", description: "Arrives at 6 pm" }];
    const question = { id: "q", header: "", question: "Which?", isOther: true, isSecret: false };
    const questions = [{ ...question, options }];
    const params = { ...ids, questions, isBlocking: true, autoResolutionMs: null };
    expect(describeAsk("item/tool/requestUserInput", params)!.parts[0]!.options).toEqual([
      { id: "1", label: "East", description: "Arrives at 6 pm" },
      { id: "decline", label: "Skip" },
    ]);
  });

  it("#5890: a question Codex gives no room for own words says so, and any other doesn't", () => {
    const options = [{ label: " Blue ", description: "" }];
    const question = { id: "q", header: "", question: "Which?", isSecret: false };
    const questions = [
      { ...question, id: "closed", isOther: false, options },
      { ...question, id: "open", isOther: true, options },
      { ...question, id: "words", isOther: false, options: null },
      { ...question, id: "none", isOther: false, options: [] },
    ];
    const params = { ...ids, questions, isBlocking: true, autoResolutionMs: null };
    const asks = new OpenAsks();
    const add = (id: number, method: string, given: object) =>
      asks.add(id, describeAsk(method, given)!, { id: "u" } as never);
    const events = add(1, "item/tool/requestUserInput", params);
    expect(events.map((event) => event.optionsOnly)).toEqual([
      ...[true, undefined],
      ...[undefined, undefined],
    ]);
    const command = { ...ids, command: "ls", cwd: "/work", reason: null };
    const [approval] = add(2, "item/commandExecution/requestApproval", command);
    expect(approval).not.toHaveProperty("optionsOnly");
    // A choice goes back in Codex's own words, spaces and all.
    asks.answer("1/1", { optionId: events[0]!.options[0]!.id });
    for (const part of [2, 3]) asks.answer(`1/${part}`, { text: "Green" });
    expect(asks.answer("1/4", { text: "Green" }).reply?.result).toEqual({
      answers: {
        closed: { answers: [" Blue "] },
        open: { answers: ["Green"] },
        words: { answers: ["Green"] },
        none: { answers: ["Green"] },
      },
    });
  });

  it("#7438: Skip leaves the answer empty even when Codex offers a choice called decline", () => {
    const options = ["accept", "decline", "2"].map((label) => ({ label, description: "" }));
    const question = { id: "q", header: "", question: "RSVP?", isOther: true, options };
    const ask = describeAsk("item/tool/requestUserInput", { ...ids, questions: [question] })!;
    const offered = ask.parts[0]!.options;
    const answer = (optionId: string) => {
      const asks = new OpenAsks();
      asks.add(1, ask, { id: "u" } as never);
      return asks.answer("1", { optionId }).reply?.result;
    };
    expect(offered.at(-1)).toEqual({ id: "decline", label: "Skip" });
    expect(answer("decline")).toEqual({ answers: { q: { answers: [] } } });
    for (const [index, { label }] of options.entries()) {
      expect(answer(offered[index]!.id)).toEqual({ answers: { q: { answers: [label] } } });
    }
    expect(ask.reply([{ text: "decline" }])).toEqual({ answers: { q: { answers: ["decline"] } } });
  });

  it("#6447: an answer Codex's question doesn't take leaves it waiting for another, and says so", () => {
    const options = [{ label: "Blue", description: "" }];
    const question = { header: "", question: "Which?", isOther: false, options, isSecret: true };
    const params = { ...ids, questions: [{ ...question, id: "q" }], isBlocking: true };
    const ask = describeAsk("item/tool/requestUserInput", { ...params, autoResolutionMs: null })!;
    const asks = new OpenAsks();
    asks.add(1, ask, { id: "u" } as never);
    expect(() => asks.answer("1", { text: "Red" })).toThrow(NotTakenError);
    const blue = { optionId: ask.parts[0]!.options[0]!.id };
    expect(asks.answer("1", blue).reply?.result).toEqual({
      answers: { q: { answers: ["Blue"] } },
    });
    // Once its reply went, nothing says Codex still waits.
    const gone = () => asks.answer("1", blue);
    expect(gone).toThrow("no open request");
    expect(gone).not.toThrow(NotTakenError);
  });

  it("#6447: of questions Codex asked together, no answer counts as given until its reply has them all", () => {
    const question = {
      header: "",
      question: "Which?",
      isOther: true,
      options: null,
      isSecret: true,
    };
    const asks = new OpenAsks();
    const add = (id: number, ...names: string[]) => {
      const questions = names.map((name) => ({ ...question, id: name }));
      const params = { ...ids, questions, isBlocking: true, autoResolutionMs: null };
      asks.add(id, describeAsk("item/tool/requestUserInput", params)!, { id: "u" } as never);
    };
    add(1, "one", "two");
    add(2, "alone");
    const first = asks.answer("1/1", { text: "a" });
    expect([first.given, first.reply]).toEqual([[], undefined]);
    expect(asks.answer("2", { text: "b" }).given).toEqual(["2"]);
    const last = asks.answer("1/2", { text: "c" });
    expect(last.given).toEqual(["1/1", "1/2"]);
    expect(last.reply?.result).toEqual({
      answers: { one: { answers: ["a"] }, two: { answers: ["c"] } },
    });
  });
});

it("#7444: distinct questions keep their original wording even with headings", () => {
  const questions = [
    { header: "Day", question: "Which day?" },
    { header: "Time", question: "Which time?" },
  ];
  const ask = describeAsk("item/tool/requestUserInput", { questions })!;
  expect(ask.parts.map(({ prompt }) => prompt)).toEqual(["Which day?", "Which time?"]);
});

it("#7444: a repeated question gives the whole group headings and keeps each answer", () => {
  const questions = ["Outbound", "Return", "Seat"].map((header) => ({
    id: header.toLowerCase(),
    header,
    question: header === "Seat" ? "Which row?" : "Which time?",
    isOther: true,
    options: null,
  }));
  const ask = describeAsk("item/tool/requestUserInput", { questions })!;
  const asks = new OpenAsks();
  const events = asks.add(1, ask, { id: "u" } as never);
  expect(events.map(({ prompt }) => prompt)).toEqual([
    "Outbound — Which time?",
    "Return — Which time?",
    "Seat — Which row?",
  ]);
  asks.answer("1/3", { text: "Front" });
  asks.answer("1/2", { text: "Evening" });
  expect(asks.answer("1/1", { text: "Morning" }).reply?.result).toEqual({
    answers: {
      outbound: { answers: ["Morning"] },
      return: { answers: ["Evening"] },
      seat: { answers: ["Front"] },
    },
  });
});
