import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { OWN_HOME, tempDir } from "../../../../test/temp-dir.ts";
import {
  CantAskEveryTimeError,
  ProgramNeedsError,
  type AgentEvent,
  type Recording,
  type RecordingEntry,
} from "../../src/index.ts";
import type { OpenSessionInput } from "../../src/adapter.ts";
import { ClaudeAdapter } from "../../src/claude/adapter.ts";
import { limitWindow } from "../../src/claude/events.ts";
import { MAX_PICTURE_BYTES } from "../../src/claude/session.ts";
import { FILES_ARE_YOURS } from "../../src/files.ts";
import { HEADERS, pictureCases } from "../pictures.ts";
import { loadRecording } from "../recordings.ts";
import {
  claude,
  fakeClaudeFolder,
  open,
  play,
  prompts,
  saysVersion,
  Watched,
  writeInto,
} from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

afterAll(() => claude.remove());

const of = <T extends AgentEvent["type"]>(events: AgentEvent[], type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

/** A tool call of a stand-in turn: its tool, its input, and its result as Claude Code gives it. */
interface FileTool {
  name: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  failed?: true;
}

/** The recorded turn with its one command call replaced by these calls, each with its result. */
function withFileTools(calls: FileTool[]): Recording {
  const recording = loadRecording("command_output_streaming/claude_transcript.ndjson");
  type Frame = { type?: string; message: { id?: string; content: Record<string, unknown>[] } };
  const entries = recording.entries.flatMap((entry) => {
    const frame = (entry as { frame?: Frame }).frame;
    const block = frame?.message?.content?.[0];
    if (frame?.type === "assistant" && block?.type === "tool_use") {
      return calls.map((call, n) => ({
        ...entry,
        frame: {
          ...frame,
          message: {
            ...frame.message,
            id: `${frame.message.id}-${n}`,
            content: [{ ...block, id: `toolu_file_${n}`, name: call.name, input: call.input }],
          },
        },
      }));
    }
    if (frame?.type === "user" && block?.type === "tool_result") {
      return calls.map((call, n) => ({
        ...entry,
        frame: {
          ...frame,
          message: {
            ...frame.message,
            content: [
              {
                ...block,
                tool_use_id: `toolu_file_${n}`,
                content: "Done.",
                is_error: !!call.failed,
              },
            ],
          },
          tool_use_result: call.output,
        },
      }));
    }
    return [entry];
  });
  return { ...recording, entries } as Recording;
}

describe("the Claude Code adapter, against recordings", () => {
  it("reports what its write and edit tools did to each file, in the agents' one shape", async () => {
    const at = (name: string) => `/tmp/claude-adapter-test/${name}`;
    const played = play(
      withFileTools([
        { name: "Write", input: { file_path: at("notes.md") }, output: { type: "create" } },
        { name: "Write", input: { file_path: at("plan.md") }, output: { type: "update" } },
        { name: "Edit", input: { file_path: at("notes.md") }, output: {} },
        { name: "MultiEdit", input: { file_path: at("app.ts") }, output: {} },
        { name: "NotebookEdit", input: { notebook_path: at("cells.ipynb") }, output: {} },
        { name: "Edit", input: { file_path: at("held.md") }, output: { staged: true } },
        {
          name: "Write",
          input: { file_path: "/elsewhere/outside.txt" },
          output: { type: "update" },
        },
        { name: "Write", input: { file_path: at("refused.md") }, failed: true },
      ]),
    );
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    const items = of(watched.events, "work_item").filter((item) => item.kind === "file_change");
    // While each runs, its file is named; what it did is known once it ends.
    expect(items.filter((item) => item.status === "running").map((item) => item.changes)).toEqual([
      [{ path: at("notes.md"), kind: "changed" }],
      [{ path: at("plan.md"), kind: "changed" }],
      [{ path: at("notes.md"), kind: "changed" }],
      [{ path: at("app.ts"), kind: "changed" }],
      [{ path: at("cells.ipynb"), kind: "changed" }],
      [{ path: at("held.md"), kind: "changed" }],
      [{ path: "/elsewhere/outside.txt", kind: "changed" }],
      [{ path: at("refused.md"), kind: "changed" }],
    ]);
    // A change that did not happen still names its file, marked as not applied.
    const ended = items.filter((item) => item.status !== "running");
    expect(ended.map((item) => [item.status, item.changes])).toEqual([
      ["completed", [{ path: at("notes.md"), kind: "made" }]],
      ["completed", [{ path: at("plan.md"), kind: "changed" }]],
      ["completed", [{ path: at("notes.md"), kind: "changed" }]],
      ["completed", [{ path: at("app.ts"), kind: "changed" }]],
      ["completed", [{ path: at("cells.ipynb"), kind: "changed" }]],
      ["completed", [{ path: at("held.md"), kind: "changed", applied: false }]],
      ["completed", [{ path: "/elsewhere/outside.txt", kind: "changed" }]],
      ["failed", [{ path: at("refused.md"), kind: "changed", applied: false }]],
    ]);
  });

  it("#3867: names the file its Read tool reads, and no file for a search or a command that prints one", async () => {
    const at = "/tmp/claude-adapter-test/references/trip.txt";
    const played = play(
      withFileTools([
        { name: "Read", input: { file_path: at }, output: {} },
        { name: "Grep", input: { pattern: "platform", path: at }, output: {} },
        { name: "Bash", input: { command: `cat ${at}` }, output: {} },
      ]),
    );
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    const done = of(watched.events, "work_item").filter(
      (item) => item.status === "completed" && item.kind !== "thinking",
    );
    expect(done.map((item) => [item.title, item.reads])).toEqual([
      ["Read", [at]],
      ["Grep", undefined],
      [`cat ${at}`, undefined],
    ]);
  });

  it("plays a simple turn and learns the session id", async () => {
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    const id = played.recording.metadata?.nativeSessionId;
    expect(watched.events).toEqual([
      { type: "session", status: "ready" },
      { type: "turn_started", turnId: "t1" },
      // With its fast mode's state as the tier, from its first frame.
      { type: "session", status: "ready", agentSessionId: id, tier: "off" },
      // Its first frame lists no tools, no commands and no skills.
      { type: "tools", tools: [] },
      { type: "commands", commands: [] },
      // The model its first reply came from.
      {
        type: "session",
        status: "ready",
        agentSessionId: id,
        model: "claude-sonnet-4-6",
        tier: "off",
      },
      { type: "turn_settings", turnId: "t1", model: "claude-sonnet-4-6" },
      {
        type: "message",
        turnId: "t1",
        id: "msg_01CM449j71BXKjsRZZpW2z64:0",
        responseId: "msg_01CM449j71BXKjsRZZpW2z64",
        text: "fixture simple ok",
        streaming: false,
      },
      {
        type: "usage",
        turnId: "t1",
        of: "conversation",
        count: {
          tokens: { read: 2341, reread: 9455, written: 6 },
          cost: { amount: 0.011703, unit: "USD" },
        },
        atLeast: { read: 2341, reread: 9455, written: 6 },
        covers: "whole",
      },
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
      { type: "session", status: "closed" },
    ]);
  });

  it("appends the start text to Claude Code's own and puts a turn's note ahead of the person's words", async () => {
    const note = "<clawtrate-note>\nToday is Monday, December 7, 2026.\n</clawtrate-note>";
    const recording = loadRecording("simple/claude_transcript.ndjson");
    const [text] = prompts(recording);
    // The recording as it is, but for the note ahead of its prompt.
    const entries = recording.entries.map((entry) => {
      if (entry.type !== "expect_outbound" || entry.label !== "prompt.offer:1") return entry;
      const frame = structuredClone(entry.frame) as { message: { message: { content: string } } };
      frame.message.message.content = `${note}\n\n${text}`;
      return { ...entry, frame };
    });
    const played = play({ ...recording, entries });
    const watched = await open(played, { instructions: "You are Ada, a bot in Clawtrate." });
    await watched.session.startTurn({ turnId: "t1", text: text!, files: [], context: note });
    await watched.closed();
    played.player.finish();
    expect(played.replay.opened[0]?.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "You are Ada, a bot in Clawtrate.",
    });
    expect(JSON.stringify(watched.events)).not.toContain("clawtrate-note");
    expect(of(watched.events, "message").at(-1)?.text).toBe("fixture simple ok");
  });

  it("shows a command and its result as a work item, and text as it streams", async () => {
    const played = play("command_output_streaming/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
    played.player.finish();
    const commands = of(watched.events, "work_item").filter((item) => item.kind === "command");
    expect(commands.map((item) => item.status)).toEqual(["running", "completed"]);
    expect(commands[0]!.title).toContain("printf 'progress 50%%");
    const first = of(watched.events, "message").filter((m) => m.id.endsWith(":1"));
    expect(first.map((m) => [m.text, m.streaming])).toEqual([
      ["Running", true],
      ["Running the specified", true],
      ["Running the specified command now.", true],
      ["Running the specified command now.", false],
    ]);
    expect(of(watched.events, "work_item").some((item) => item.kind === "thinking")).toBe(true);
    expect(watched.open()).toEqual([]);
  });

  it("#3617: a session that asks every time runs its own hooks and none set up in Claude Code, with its scheduler off; any other keeps both", async () => {
    const opened = async (more: Partial<OpenSessionInput>) => {
      const played = play("tool_call_denied_write/claude_transcript.ndjson", {
        startProgram: saysVersion(() => "2.1.337"),
      });
      await open(played, { permissionMode: "ask", ...more });
      return played.replay.opened[0]!;
    };
    const every = await opened({ asksEveryTime: true });
    expect(every.settings).toMatchObject({ fastMode: false, disableAllHooks: true });
    expect(every.env).toMatchObject({ CLAUDE_CODE_DISABLE_CRON: "1" });
    const input = {
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/nowhere",
      cwd: "/nowhere",
      tool_name: "TaskStop",
      tool_input: { task_id: "b1" },
      tool_use_id: "tool-1",
    } as const;
    const said = ({ hooks }: typeof every) =>
      hooks!.PreToolUse![0]!.hooks[0]!(input, "tool-1", { signal: new AbortController().signal });
    expect(await said(every)).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });
    const ordinary = await opened({});
    expect(ordinary.settings).not.toHaveProperty("disableAllHooks");
    expect(ordinary.env).not.toHaveProperty("CLAUDE_CODE_DISABLE_CRON");
    expect(await said(ordinary)).toEqual({});
  });

  /** An adapter on a `claude` of its own, whose version is `at.version`, and each time it was asked. */
  function versioned(version: string) {
    const program = fakeClaudeFolder();
    onTestFinished(() => program.remove());
    const at = { version, asked: 0 };
    const { replay } = play("tool_call_denied_write/claude_transcript.ndjson");
    const adapter = new ClaudeAdapter({
      run: replay.run,
      startProgram: saysVersion(() => ((at.asked += 1), at.version)),
    });
    const input = { env: { PATH: program.dir, ...OWN_HOME }, cwd: program.dir };
    const look = () => adapter.look({ ...input, signal: new AbortController().signal });
    const can = () => adapter.capabilities().asksEveryTime;
    /** Another file in the program's place, as an update leaves. */
    const replace = () => {
      rmSync(program.path);
      writeFileSync(program.path, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    };
    return { adapter, at, can, input, look, program, replace, replay };
  }

  it.each([
    { version: "2.1.337", says: true },
    { version: "2.1.1000", says: true },
    { version: "2.2.0", says: true },
    { version: "3.0.0", says: true },
    { version: "2.1.336", says: "needs-update" },
    { version: "2.0.400", says: "needs-update" },
    { version: "1.9.999", says: "needs-update" },
    { version: "2.1.337-beta.1", says: false },
    { version: "2.1", says: false },
    { version: "unknown", says: false },
  ])(
    "#3617: Claude Code $version can be held to ask every time: $says",
    async ({ version, says }) => {
      const can = says === true;
      const e = versioned(version);
      expect(e.can()).toBe("unknown");
      await e.look();
      expect(e.can()).toBe(says);
      expect(await e.adapter.asksEveryTimeNow(e.input)).toBe(can);
      expect(e.at.asked).toBe(can ? 1 : 2);
    },
  );

  it("#4320: a Claude Code from before 2.1.337 doesn't start for a connected tool the bot asks about", async () => {
    const e = versioned("2.1.336");
    const open = (askFirst: string[]) =>
      e.adapter.openSession({
        ...e.input,
        instructions: "",
        model: "claude-sonnet-4-6",
        permissionMode: "ask",
        askFirst,
      });
    await expect(open(["mcp__mail"])).rejects.toThrow(
      "This bot's rules are not enforced on this version of Claude Code: asking before using mail.",
    );
    expect(e.replay.opened).toEqual([]);
    // The engine asks about its own, whatever the version.
    await (await open(["mcp__clawtrate__send_file"])).close();
    // Once for each start.
    expect(e.at.asked).toBe(2);
  });

  it("#3617: a Claude Code changed since it was looked at can't be held to ask every time until its version is read again", async () => {
    const e = versioned("2.1.337");
    await e.look();
    e.replace();
    expect(e.can()).toBe("unknown");
    expect(await e.adapter.asksEveryTimeNow(e.input)).toBe(true);
    expect(e.can()).toBe(true);

    // A no is asked again though the file is the same.
    e.at.version = "2.1.331";
    e.replace();
    expect(await e.adapter.asksEveryTimeNow(e.input)).toBe(false);
    e.at.version = "2.1.337";
    expect(await e.adapter.asksEveryTimeNow(e.input)).toBe(true);
    e.at.version = "2.1.331";
    e.replace();
    expect(await e.adapter.asksEveryTimeNow(e.input)).toBe(false);
    expect(e.can()).toBe("needs-update");

    // Another program, found first now.
    const other = versioned("2.1.355");
    const env = { PATH: `${other.program.dir}:${e.program.dir}` };
    e.at.version = "2.1.355";
    expect(await e.adapter.asksEveryTimeNow({ ...e.input, env })).toBe(true);
    expect(e.at.asked).toBe(6);

    e.program.remove();
    other.program.remove();
    expect(e.can()).toBe("unknown");
    expect(await e.adapter.asksEveryTimeNow({ ...e.input, env })).toBe(false);
  });

  it.each([
    ["/old", "/new"],
    ["/new", "/old"],
  ])(
    "#3617: two folders asked at once are each answered by the version there, %s answering first",
    async (...order) => {
      const program = fakeClaudeFolder();
      onTestFinished(() => program.remove());
      const answers = new Map<string, () => void>();
      const adapter = new ClaudeAdapter({
        startProgram: (call) => {
          const version = call.cwd === "/new" ? "2.1.337" : "2.1.331";
          const { ended, stop } = saysVersion(() => version)(call);
          return {
            ended: new Promise((resolve) => {
              answers.set(call.cwd!, () => resolve(ended));
              // Both are asked by now, and answer in this order with nothing in between.
              if (answers.size === 2) for (const cwd of order) answers.get(cwd)!();
            }),
            stop,
          };
        },
      });
      const ask = (cwd: string) => adapter.asksEveryTimeNow({ env: { PATH: program.dir }, cwd });
      expect(await Promise.all(["/old", "/new"].map(ask))).toEqual([false, true]);
    },
  );

  it("#3617: a session that asks every time isn't opened on an older Claude Code, whatever its last look said, and an ordinary one is", async () => {
    const e = versioned("2.1.337");
    await e.look();
    // The same file, which starts another version now.
    e.at.version = "2.1.331";
    const more = { instructions: "", permissionMode: "ask", model: "claude-sonnet-4-6" } as const;
    const input = { ...e.input, ...more };
    await expect(e.adapter.openSession({ ...input, asksEveryTime: true })).rejects.toThrow(
      CantAskEveryTimeError,
    );
    expect(e.replay.opened).toEqual([]);
    expect(e.can()).toBe("needs-update");
    await e.adapter.openSession(input);
    expect(e.at.asked).toBe(3);
  });

  it.each([
    ["2.1.331", true],
    ["2.2.0", true],
    ["2.1.330", CantAskEveryTimeError],
    ["2.1.326", CantAskEveryTimeError],
    ["2.1.325", ProgramNeedsError],
    ["2.0.400", ProgramNeedsError],
    ["unknown", CantAskEveryTimeError],
  ])(
    "#5080: a bot that asks before changes opens on Claude Code %s: %s",
    async (version, opens) => {
      const e = versioned(version);
      const input = { ...e.input, instructions: "", model: "claude-sonnet-4-6" };
      const opening = e.adapter.openSession({ ...input, permissionMode: "ask" });
      if (opens === true) await (await opening).close();
      else await expect(opening).rejects.toThrow(opens);
      expect(e.replay.opened).toHaveLength(opens === true ? 1 : 0);
    },
  );

  it("#5080: when Claude Code doesn't say its version, what the same file said last counts, and no other's", async () => {
    const program = fakeClaudeFolder();
    onTestFinished(() => program.remove());
    const { replay } = play("tool_call_denied_write/claude_transcript.ndjson");
    let silent = false;
    const adapter = new ClaudeAdapter({
      run: replay.run,
      startProgram: (call) =>
        silent
          ? { ended: Promise.resolve({ code: 1, stdout: "" }), stop() {} }
          : saysVersion(() => "2.1.355")(call),
    });
    const input = { env: { PATH: program.dir, ...OWN_HOME }, cwd: program.dir };
    const open = (cwd = input.cwd) =>
      adapter.openSession({
        ...input,
        cwd,
        instructions: "",
        model: "claude-sonnet-4-6",
        permissionMode: "ask",
      });
    await adapter.look({ ...input, signal: new AbortController().signal });
    silent = true;
    await (await open()).close();
    expect(replay.opened).toHaveLength(1);
    rmSync(program.path);
    writeFileSync(program.path, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    // Nothing says it is too old, so nobody is told to update it.
    await expect(open()).rejects.toThrow("Couldn't check Claude Code's version. Try again.");
    const own = tempDir("claude-own-settings-");
    mkdirSync(join(own, ".claude"));
    writeFileSync(join(own, ".claude", "settings.json"), '{"env":{"A":"1"}}');
    await expect(open(own)).rejects.toThrow("Couldn't check Claude Code's version. Try again.");
    expect(replay.opened).toHaveLength(1);
  });

  it("#4187: a session is kept to the bot's folder only with every change asked, and never beside an administrator's tool servers", async () => {
    const at = fakeClaudeFolder();
    onTestFinished(() => at.remove());
    const { replay } = play("tool_call_denied_write/claude_transcript.ndjson");
    const adapter = (managedToolServersPath: string) =>
      new ClaudeAdapter({
        run: replay.run,
        startProgram: saysVersion(() => "2.1.337"),
        managedToolServersPath,
      });
    const input: OpenSessionInput = {
      env: { PATH: at.dir, ...OWN_HOME },
      cwd: at.dir,
      instructions: "",
      model: "claude-sonnet-4-6",
      permissionMode: "ask",
      asksEveryTime: true,
      ownFolderOnly: true,
    };
    const none = join(at.dir, "none.json");
    expect(adapter(none).capabilities().ownFolderOnly).toBe(true);
    const { asksEveryTime: _every, ...withoutAsking } = input;
    const { permissionMode: _mode, ...withoutMode } = input;
    for (const less of [withoutAsking, withoutMode, { ...input, permissionMode: "full-access" }]) {
      await expect(adapter(none).openSession(less as OpenSessionInput)).rejects.toThrow(
        CantAskEveryTimeError,
      );
    }
    await expect(adapter(at.path).openSession(input)).rejects.toThrow(CantAskEveryTimeError);
    expect(replay.opened).toEqual([]);

    const session = await adapter(none).openSession(input);
    await session.startTurn({ turnId: "t1", text: "Look", files: [] });
    const [{ hooks, settingSources }] = replay.opened as [(typeof replay.opened)[number]];
    expect(settingSources).toEqual(["project", "local"]);
    const says = (tool_name: string, tool_input: Record<string, unknown>) =>
      hooks!.PreToolUse![0]!.hooks[0]!(
        {
          hook_event_name: "PreToolUse",
          session_id: "s",
          transcript_path: "/nowhere",
          cwd: at.dir,
          tool_name,
          tool_input,
          tool_use_id: "tool-1",
        },
        "tool-1",
        { signal: new AbortController().signal },
      );
    // Both hold in the one session: a command and the web ask, and a file elsewhere isn't read.
    const decision = (permissionDecision: string) => ({
      hookSpecificOutput: { permissionDecision },
    });
    expect(await says("Bash", { command: "git status" })).toMatchObject(decision("ask"));
    expect(await says("WebSearch", { query: "lunch" })).toMatchObject(decision("ask"));
    expect(await says("Read", { file_path: "/etc/hosts" })).toMatchObject(decision("deny"));
  });

  it("asks for approval in the asking mode, and a decline reaches Claude Code", async () => {
    const played = play("tool_call_denied_write/claude_transcript.ndjson");
    const watched = await open(played, { permissionMode: "ask" });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    const asked = await watched.next((event) => event.type === "request");
    expect(asked).toMatchObject({
      kind: "approval",
      status: "open",
      prompt: "Write: /tmp/claude-replay-tool_call_denied_write/.claude-denied-write.txt",
      // Claude Code's only suggestion is to accept edits for the session, which asking never
      // hands back, so "Always allow" is not offered.
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
    });
    // The hook before each tool is used is installed, for tools and skills' shell commands, and the
    // one after it.
    expect(Object.keys(played.replay.opened[0]!.hooks ?? {})).toEqual([
      "PreToolUse",
      "PreSkillShellCommand",
      "PermissionRequest",
      "PostToolUse",
      "PostToolUseFailure",
    ]);
    await watched.session.respond({
      requestId: (asked as { id: string }).id,
      answer: { optionId: "decline" },
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(of(watched.events, "request").map((r) => r.status)).toEqual(["open", "answered"]);
    const write = of(watched.events, "work_item").filter((item) => item.kind === "file_change");
    expect(write.map((item) => item.status)).toEqual(["running", "failed"]);
    expect(of(watched.events, "message").at(-1)).toMatchObject({ text: "write permission denied" });
    expect(watched.open()).toEqual([]);
  });

  it("#4211: an approval names the tool call it waits on, by its item's id", async () => {
    const played = play("tool_call_denied_write/claude_transcript.ndjson");
    const watched = await open(played, { permissionMode: "ask" });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    const asked = await watched.next((event) => event.type === "request");
    const [write] = of(watched.events, "work_item").filter((item) => item.kind === "file_change");
    expect(write).toMatchObject({ status: "running" });
    expect(asked).toMatchObject({ itemId: write!.id });
    await watched.session.respond({
      requestId: (asked as { id: string }).id,
      answer: { optionId: "decline" },
    });
    await watched.ended("t1");
    played.player.finish();
  });

  it("turns a question into a request and sends the answer back as the tool's result", async () => {
    // Hand-made: no recording of real traffic has a question to the person.
    const played = play("ask_user_question/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    const asked = await watched.next((event) => event.type === "request");
    expect(asked).toMatchObject({
      kind: "question",
      prompt: "Which color should I use?",
      options: [
        { id: "1", label: "Red" },
        { id: "2", label: "Blue" },
        { id: "decline", label: "Decline" },
      ],
    });
    await watched.session.respond({
      requestId: (asked as { id: string }).id,
      answer: { optionId: "2" },
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(of(watched.events, "message").at(-1)).toMatchObject({ text: "Blue", streaming: false });
    expect(of(watched.events, "work_item")).toEqual([]);
    expect(watched.open()).toEqual([]);
  });

  it("stops a turn mid-tool and settles the running command", async () => {
    const played = play("turn_interrupt_mid_tool/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.next((event) => event.type === "work_item" && event.kind === "command");
    await watched.session.interruptTurn();
    expect(watched.events.at(-2)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "stopped" });
    played.player.finish();
    const command = of(watched.events, "work_item").filter((item) => item.kind === "command");
    expect(command.map((item) => item.status)).toEqual(["running", "interrupted"]);
    expect(watched.open()).toEqual([]);
  });

  it("holds a stop asked before Claude Code takes the prompt, through its hook messages", async () => {
    // Held at the model's first reply: the session-start hook and init messages come first, and a
    // stop they released would be sent where the recording delivers a frame, failing it there.
    const played = play("turn_interrupt_mid_tool/claude_transcript.ndjson", {
      holdAt: ["assistant"],
    });
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await played.player.reached("assistant");
    const stopped = watched.session.interruptTurn();
    await new Promise((resolve) => setImmediate(resolve));
    expect(watched.events.some((e) => e.type === "session" && e.agentSessionId)).toBe(true);
    expect(() => played.player.finish()).toThrow(/before its end/);
    played.player.release("assistant");
    await stopped;
    played.player.finish();
    expect(of(watched.events, "turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
  });

  it("resumes a conversation by its session id after a restart", async () => {
    const played = play("multi_turn_restart/claude_transcript.ndjson");
    const [first, second] = prompts(played.recording);
    const id = played.recording.metadata?.nativeSessionId as string;
    const before = await open(played);
    await before.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await before.closed();
    const after = await open(played, { resumeSessionId: id });
    expect(after.events[0]).toEqual({ type: "session", status: "ready", agentSessionId: id });
    await after.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await after.ended("t2")).toMatchObject({ outcome: "finished" });
    await after.closed();
    played.player.finish();
    expect(played.replay.opened.map((options) => options.resume)).toEqual([undefined, id]);
  });

  it.each(["resume_missing_result", "resume_missing_stderr"])(
    "starts fresh when the conversation to resume is gone, and says so (%s)",
    async (scenario) => {
      // Hand-made in this adapter's frames: with CLAUDE_CODE_STARTUP_FAILURE_RESULTS Claude Code
      // writes a zeroed result naming the reason; without it, only standard error says so.
      const played = play(`${scenario}/claude_transcript.ndjson`);
      const gone = played.recording.metadata?.resumeSessionId as string;
      const fresh = played.recording.metadata?.nativeSessionId as string;
      const watched = await open(played, { resumeSessionId: gone });
      const text = prompts(played.recording)[0]!;
      await watched.session.startTurn({ turnId: "t1", text, files: [] });
      expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
      await watched.closed();
      played.player.finish();
      expect(of(watched.events, "session")).toEqual([
        { type: "session", status: "ready", agentSessionId: gone },
        { type: "session", status: "ready", conversationGone: true },
        { type: "session", status: "ready", agentSessionId: fresh },
        { type: "session", status: "ready", agentSessionId: fresh, model: "claude-sonnet-4-6" },
        { type: "session", status: "closed" },
      ]);
      expect(played.replay.opened.map((options) => options.resume)).toEqual([gone, undefined]);
      expect(JSON.stringify(watched.events)).not.toContain("No conversation found");
    },
  );

  it("#2531: starts no fresh conversation for a gone one once the session may no longer act", async () => {
    const played = play("resume_missing_result/claude_transcript.ndjson", { holdAt: ["result"] });
    const gone = played.recording.metadata?.resumeSessionId as string;
    let left = false;
    const watched = await open(played, {
      resumeSessionId: gone,
      beforeActing: () => {
        if (left) throw new Error("Not here now.");
      },
    });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await played.player.reached("result");
    left = true;
    played.player.release("result");
    expect(await watched.ended("t1")).toMatchObject({ outcome: "failed" });
    await watched.closed();
    expect(played.replay.opened.map((options) => options.resume)).toEqual([gone]);
  });

  it("gives the conversation so far only to a conversation that turned out gone", async () => {
    // The hand-made recording, its message sent again to the new conversation with the history
    // ahead of it. The first try, to the stored conversation, has none.
    const base = loadRecording("resume_missing_result/claude_transcript.ndjson");
    const history = "<task-history>\nThe person asked for a stats page.\n</task-history>";
    const text = prompts(base)[0]!;
    let offers = 0;
    const entries = base.entries.map((entry) => {
      const frame =
        entry.type === "expect_outbound" ? (entry.frame as Record<string, unknown>) : {};
      if (frame.type !== "prompt.offer" || ++offers === 1) return entry;
      const message = frame.message as Record<string, unknown>;
      const again = { ...message, message: { role: "user", content: `${history}\n\n${text}` } };
      return { ...entry, frame: { ...frame, message: again } };
    });
    const played = play({ ...base, entries } as Recording);
    const gone = base.metadata?.resumeSessionId as string;
    const watched = await open(played, { resumeSessionId: gone });
    await watched.session.startTurn({ turnId: "t1", text, history, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    await watched.closed();
    played.player.finish();
    expect(of(watched.events, "session")[1]).toEqual({
      type: "session",
      status: "ready",
      conversationGone: true,
    });
  });

  it("steers a running turn, which ends once with the steered answer", async () => {
    const played = play("message_steering/claude_transcript.ndjson");
    const [initial, steer] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: initial!, files: [] });
    await watched.session.steerTurn({ text: steer! });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
    played.player.finish();
    expect(of(watched.events, "turn_ended")).toHaveLength(1);
    expect(of(watched.events, "message").at(-1)).toMatchObject({
      text: "steering fixture observed",
    });
  });

  it("#3828: Claude Code reports busy on overloaded or status 529, never from the words", async () => {
    for (const [error, status, kind] of [
      ["overloaded", null, "busy"],
      ["server_error", 529, "busy"],
      ["server_error", 500, "other"],
    ] as const) {
      const played = play(
        edited("usage_limit", (frame) => {
          if (frame.type === "assistant") return { ...frame, error };
          if (frame.type === "result")
            return { ...frame, api_error_status: status, result: "Overloaded" };
          return frame;
        }),
      );
      const watched = await open(played);
      await watched.session.startTurn({
        turnId: "t1",
        text: prompts(played.recording)[0]!,
        files: [],
      });
      expect(await watched.ended("t1")).toMatchObject({
        outcome: "failed",
        failure: { kind, message: "Overloaded" },
      });
      played.player.finish();
    }
  });

  it("ends a turn that hit a usage limit with that kind", async () => {
    const played = play("usage_limit/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "usage_limit", message: expect.stringContaining("429") },
    });
    played.player.finish();
    expect(of(watched.events, "message")).toEqual([]);
  });

  /**
   * What the usage limit's turn says of its retries, each retry's frame given by `edit`, with what
   * `before` gives put in before a retry, and before the answer as `nth` 11.
   */
  async function retried(
    edit: (frame: Record<string, unknown>, nth: number) => unknown,
    before: (nth: number, own: string) => Record<string, unknown>[] = () => [],
  ) {
    let nth = 0;
    const recording = edited("usage_limit", (frame) =>
      frame.subtype === "api_retry" ? edit(frame, ++nth) : frame,
    );
    const session_id = recording.metadata?.nativeSessionId;
    let own = "";
    nth = 0;
    const entries = recording.entries.flatMap((entry): Recording["entries"] => {
      const { frame } = entry as { frame?: Record<string, unknown> };
      if (frame?.type === "prompt.offer") own = (frame.message as { uuid: string }).uuid;
      if (frame?.subtype !== "api_retry" && frame?.type !== "assistant") return [entry];
      const put = before(++nth, own).map((each, n) => {
        const uuid = `00000000-0000-4000-8000-${String(nth * 100 + n).padStart(12, "0")}`;
        return { ...each, uuid, session_id };
      });
      return [
        ...put.map((frame) => ({ type: "emit_inbound" as const, label: "put in", frame })),
        entry,
      ];
    });
    const played = play({ ...recording, entries });
    const watched = await open(played);
    const text = prompts(played.recording)[0]!;
    await watched.session.startTurn({ turnId: "t1", text, files: [] });
    await watched.ended("t1");
    played.player.finish();
    const said = of(watched.events, "trying_again").map(({ trying }) => trying);
    return { said, events: watched.events, logged: played.logged };
  }

  it("#7313: says each retry's attempt, and that they are over before the turn ends", async () => {
    const { said, events } = await retried((frame) => frame);
    expect(said).toEqual([
      ...Array.from({ length: 10 }, (_, n) => ({ attempt: n + 1, of: 10, reason: "rate_limit" })),
      null,
    ]);
    const kinds = events.map(({ type }) => type);
    expect(kinds.lastIndexOf("trying_again")).toBeLessThan(kinds.indexOf("turn_ended"));
    expect(of(events, "trying_again").every(({ turnId }) => turnId === "t1")).toBe(true);
  });

  it("#7313: says why in one of three words or not at all, and nothing else Claude Code said", async () => {
    const PRIVATE = ["juniper@example", "Juniper Garden Club"];
    const words = `${PRIVATE[0]} of ${PRIVATE[1]} is over its limit`;
    const why: [error: string, status: number | null][] = [
      ["rate_limit", null],
      ["unknown", 429],
      ["overloaded", null],
      ["server_error", 529],
      ["unknown", null],
      ["server_error", 500],
      [words, 503],
    ];
    const { said, events, logged } = await retried((frame, nth) => {
      const [error, error_status] = why[nth - 1] ?? [words, 500];
      return { ...frame, error, error_status, message: words, account: { email: PRIVATE[0] } };
    });
    expect(said.map((trying) => trying?.reason)).toEqual([
      ...["rate_limit", "rate_limit", "busy", "busy", "connection"],
      ...Array.from({ length: 6 }, () => undefined),
    ]);
    const everywhere = JSON.stringify([events, logged]);
    for (const each of PRIVATE) expect(everywhere).not.toContain(each);
  });

  it("#7313: a retry whose numbers say no attempt is not said, and the next one is", async () => {
    const odd = [0, -1, 1.5, "2", null, undefined, 11];
    const { said } = await retried((frame, nth) => {
      if (nth <= odd.length) return { ...frame, attempt: odd[nth - 1] };
      return nth === 10 ? frame : { ...frame, max_retries: "10" };
    });
    expect(said).toEqual([{ attempt: 10, of: 10, reason: "rate_limit" }, null]);
  });

  /** A reply of the model's, a helper's with `parent`, with one call in it. */
  const calls = (id: string, parent: string | null) => ({
    type: "assistant",
    parent_tool_use_id: parent,
    message: {
      ...{ id: `msg-${id}`, type: "message", role: "assistant", model: "claude-sonnet-4-6" },
      content: [{ type: "tool_use", id, name: "Read", input: { file_path: "/tmp/notes.md" } }],
    },
  });
  /** What that call gave back. */
  const gave = (id: string, parent: string | null) => ({
    type: "user",
    parent_tool_use_id: parent,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Ok." }] },
  });
  const attempts = (said: ({ attempt: number } | null)[]) =>
    said.map((trying) => trying?.attempt ?? null);

  it("#7313: a helper at work beside the turn ends nothing: only the turn's own model does", async () => {
    const helper = "toolu_helper";
    const { said, events } = await retried(
      (frame) => frame,
      (nth) =>
        nth === 4 || nth === 11
          ? [
              {
                type: "stream_event",
                parent_tool_use_id: helper,
                event: { type: "message_start", message: { id: `msg-stream-${nth}` } },
              },
              {
                ...calls(`think-${nth}`, helper),
                message: {
                  ...calls(`think-${nth}`, helper).message,
                  content: [{ type: "thinking", thinking: "The notes.", signature: "" }],
                },
              },
              calls(`toolu_${nth}`, helper),
              gave(`toolu_${nth}`, helper),
            ]
          : [],
    );
    expect(attempts(said)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, null]);
    // The helper's work was shown, all of it before the turn's own model ended it.
    const last = events.findLastIndex(({ type }) => type === "work_item");
    expect(of(events, "work_item").length).toBeGreaterThanOrEqual(6);
    expect(events.findIndex((each) => each.type === "trying_again" && each.trying === null)).toBe(
      last + 1,
    );
  });

  it("#7313: while the turn waits for a call of its own, a retry is a helper's and isn't said", async () => {
    const { said } = await retried(
      (frame) => frame,
      (nth) =>
        nth === 4 ? [calls("toolu_own", null)] : nth === 6 ? [gave("toolu_own", null)] : [],
    );
    expect(attempts(said)).toEqual([1, 2, 3, null, 6, 7, 8, 9, 10, null]);
  });

  it("#7313: a retry that belongs to work of an ended turn isn't said of this one", async () => {
    const at = (uuid: string) => ({
      ...{ type: "system", subtype: "status", status: "requesting" },
      user_message_uuids: [uuid],
    });
    const { said } = await retried(
      (frame) => frame,
      (nth, own) =>
        nth === 4 ? [at("00000000-0000-4000-8000-0000000000ff")] : nth === 6 ? [at(own)] : [],
    );
    expect(attempts(said)).toEqual([1, 2, 3, 6, 7, 8, 9, 10, null]);
  });

  it("#8798: says that the conversation was compacted, with its id", async () => {
    const boundary = {
      ...{ type: "system", subtype: "compact_boundary" },
      compact_metadata: { trigger: "auto", pre_tokens: 160_000 },
    };
    const { events } = await retried(
      (frame) => frame,
      (nth) => (nth === 4 ? [boundary] : []),
    );
    const sessions = of(events, "session").filter(({ status }) => status === "ready");
    const { agentSessionId } = sessions.find((event) => event.agentSessionId !== undefined)!;
    expect(sessions).toContainEqual({
      ...{ type: "session", status: "ready" },
      ...{ agentSessionId, compacted: true },
    });
  });

  it("reports each limit window it is told of, once a value in it changes", async () => {
    // Hand-made with made-up values: the recorded events name no window.
    const played = play("rate_limits/claude_transcript.ndjson");
    const watched = await open(played, { home: "/tmp/claude-adapter-test-home" });
    await watched.session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
    await watched.closed();
    played.player.finish();
    const fiveHour = {
      id: "five_hour",
      usedPercent: 82,
      resetsAt: new Date(1790310000 * 1000).toISOString(),
    };
    const weekly = {
      id: "seven_day",
      usedPercent: 40,
      resetsAt: new Date(1790900000 * 1000).toISOString(),
    };
    expect(of(watched.events, "limits")).toEqual([
      { type: "limits", limits: { windows: [fiveHour] } },
      { type: "limits", limits: { windows: [weekly] } },
    ]);
  });

  it.each(["overage", "seven_day_overage_included"])(
    "#4655: a window that counts extra usage isn't the plan's: %s",
    async (rateLimitType) => {
      const played = play(
        edited("rate_limits", (frame) => {
          const info = frame.rate_limit_info as { rateLimitType?: string } | undefined;
          return info?.rateLimitType === "five_hour"
            ? { ...frame, rate_limit_info: { ...info, rateLimitType } }
            : frame;
        }),
      );
      const watched = await open(played, { home: "/tmp/claude-adapter-test-home" });
      await watched.session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
      await watched.closed();
      played.player.finish();
      const windows = of(watched.events, "limits").flatMap((event) => event.limits.windows);
      expect(windows.map(({ id }) => id)).toEqual(["seven_day"]);
    },
  );

  it("leaves out a limit's value that is null, missing or not a number, and a window with no id", () => {
    const window = (info: Record<string, unknown>) =>
      limitWindow({ status: "allowed", ...info } as never);
    expect(window({ rateLimitType: "five_hour", utilization: null, resetsAt: null })).toEqual({
      id: "five_hour",
    });
    expect(
      window({ rateLimitType: "five_hour", utilization: Number.NaN, resetsAt: "soon" }),
    ).toEqual({ id: "five_hour" });
    expect(window({ rateLimitType: "seven_day", utilization: 0.5, resetsAt: 1790900000 })).toEqual({
      id: "seven_day",
      usedPercent: 50,
      resetsAt: new Date(1790900000 * 1000).toISOString(),
    });
    expect(window({ rateLimitType: "five_hour", resetsAt: 1e20 })).toEqual({ id: "five_hour" });
    expect(window({ rateLimitType: null, utilization: 0.5 })).toBeUndefined();
    expect(window({ rateLimitType: "", utilization: 0.5 })).toBeUndefined();
    expect(window({ utilization: 0.5 })).toBeUndefined();
  });

  it("reports no limits from an event that names no window", async () => {
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    expect(of(watched.events, "limits")).toEqual([]);
  });

  it("ends a turn Claude Code could not sign in for as not signed in, and the next runs", async () => {
    const played = play("claude_result_is_error/claude_transcript.ndjson");
    const [first, second] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "not_signed_in", message: expect.stringContaining("401") },
    });
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
    played.player.finish();
  });

  it("leaves out a usage limit's reset time that is not a date, and the next turn runs", async () => {
    for (const resetsAt of [1e20, Infinity, NaN, -1e20]) {
      const played = play(rejectedBeforeFirstResult(resetsAt));
      const [first, second] = prompts(played.recording);
      const watched = await open(played);
      await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
      expect(await watched.ended("t1")).toEqual({
        type: "turn_ended",
        turnId: "t1",
        outcome: "failed",
        failure: { kind: "usage_limit", message: expect.stringContaining("401") },
      });
      await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
      expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
      played.player.finish();
    }
  });

  it.each(["allowed", "allowed_warning"])(
    "#7384: too many requests while the limit was last %s is busy, not a plan used up",
    async (status) => {
      const recording = rejectedBeforeFirstResult(1790310000, status);
      const entries = recording.entries.map((entry) => {
        const frame = "frame" in entry ? (entry.frame as Record<string, unknown>) : {};
        return frame.type === "result" && frame.is_error === true
          ? { ...entry, frame: { ...frame, api_error_status: 429 } }
          : entry;
      });
      const played = play({ ...recording, entries } as Recording);
      const [first, second] = prompts(played.recording);
      const watched = await open(played);
      await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
      const ended = await watched.ended("t1");
      expect(ended).toMatchObject({ failure: { kind: "busy" } });
      await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
      expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
      played.player.finish();
    },
  );

  it.each(["seven_day_opus", "seven_day_sonnet"])(
    "#7196: the rejected %s window stays with this failure alone",
    async (window) => {
      const played = play(rejectedBeforeFirstResult(1790310000, "rejected", window));
      const [first, second] = prompts(played.recording);
      const watched = await open(played);
      await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
      expect(await watched.ended("t1")).toMatchObject({
        failure: {
          kind: "usage_limit",
          choice: window,
          resetsAt: new Date(1790310000 * 1000).toISOString(),
        },
      });
      await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
      expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
      played.player.finish();
    },
  );

  it.each([
    { status: "rejected", resetsAt: true, kind: "usage_limit" },
    { status: "allowed", resetsAt: false, kind: "busy" },
  ])(
    "#8846: a second try refused for too many requests goes by the limit told in the turn before, last $status",
    async ({ status, resetsAt, kind }) => {
      const recording = rejectedBeforeFirstResult(1790310000, status);
      const entries = recording.entries.map((entry) => {
        const frame = "frame" in entry ? (entry.frame as Record<string, unknown>) : {};
        return frame.type === "result"
          ? { ...entry, frame: { ...frame, is_error: true, api_error_status: 429 } }
          : entry;
      });
      const played = play({ ...recording, entries } as Recording);
      const [first, second] = prompts(played.recording);
      const watched = await open(played);
      const failure = {
        kind,
        message: expect.any(String),
        ...(resetsAt && { resetsAt: new Date(1790310000 * 1000).toISOString() }),
      };
      await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
      expect(await watched.ended("t1")).toHaveProperty("failure", failure);
      await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
      expect(await watched.ended("t2")).toHaveProperty("failure", failure);
      played.player.finish();
    },
  );

  it("#8846: a limit told in the turn before fails no turn that failed for another reason", async () => {
    const recording = rejectedBeforeFirstResult(1790310000);
    const entries = recording.entries.map((entry) => {
      const frame = "frame" in entry ? (entry.frame as Record<string, unknown>) : {};
      return frame.type === "result" && frame.is_error !== true
        ? { ...entry, frame: { ...frame, is_error: true, api_error_status: 500 } }
        : entry;
    });
    const played = play({ ...recording, entries } as Recording);
    const [first, second] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ failure: { kind: "usage_limit" } });
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ failure: { kind: "other" } });
    played.player.finish();
  });

  it("#7196: a second try refused for too many requests keeps the model's window told in the turn before", async () => {
    const recording = rejectedBeforeFirstResult(1790310000, "rejected", "seven_day_opus");
    const entries = recording.entries.map((entry) => {
      const frame = "frame" in entry ? (entry.frame as Record<string, unknown>) : {};
      return frame.type === "result"
        ? { ...entry, frame: { ...frame, is_error: true, api_error_status: 429 } }
        : entry;
    });
    const played = play({ ...recording, entries } as Recording);
    const [first, second] = prompts(played.recording);
    const watched = await open(played);
    const failure = {
      kind: "usage_limit",
      choice: "seven_day_opus",
      resetsAt: new Date(1790310000 * 1000).toISOString(),
    };
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ failure });
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ failure });
    played.player.finish();
  });

  it("gives a usage limit's ordinary reset time as a date", async () => {
    const played = play(rejectedBeforeFirstResult(1790310000));
    const [first, second] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({
      failure: { kind: "usage_limit", resetsAt: new Date(1790310000 * 1000).toISOString() },
    });
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
    played.player.finish();
  });
});

/** The recording with each frame Claude Code sends given by `edit`, which may change it. */
function edited(name: string, edit: (frame: Record<string, unknown>) => unknown): Recording {
  const recording = loadRecording(`${name}/claude_transcript.ndjson`);
  const entries = recording.entries.map((entry) =>
    entry.type === "emit_inbound"
      ? { ...entry, frame: edit(structuredClone(entry.frame) as Record<string, unknown>) }
      : entry,
  );
  return { ...recording, entries } as Recording;
}

/**
 * The turn that fails, then recovers, with a rate limit of `status`, resetting at `resetsAt`
 * (seconds), told of just before the failing turn's result.
 */
function rejectedBeforeFirstResult(
  resetsAt: number,
  status = "rejected",
  rateLimitType = "five_hour",
): Recording {
  const recording = loadRecording("claude_result_is_error/claude_transcript.ndjson");
  const at = recording.entries.findIndex(
    (entry) =>
      entry.type === "emit_inbound" && (entry.frame as { type?: string }).type === "result",
  );
  const limit = {
    type: "emit_inbound",
    label: "rate_limit_event",
    frame: {
      type: "rate_limit_event",
      rate_limit_info: { status, rateLimitType, resetsAt },
    },
  };
  const entries = [...recording.entries];
  entries.splice(at, 0, limit as (typeof entries)[number]);
  return { ...recording, entries } as Recording;
}

const isInit = (frame: Record<string, unknown>) =>
  frame.type === "system" && frame.subtype === "init";

/** Each first frame naming these tool servers, as Claude Code gives their state. */
const withServers =
  (servers: { name: string; status: string }[]) => (frame: Record<string, unknown>) =>
    isInit(frame) ? { ...frame, mcp_servers: servers } : frame;

/** Each assistant frame naming this model, or `<synthetic>` for one Claude Code made itself. */
const answeredBy = (model: string) => (frame: Record<string, unknown>) =>
  frame.type === "assistant"
    ? { ...frame, message: { ...(frame.message as object), model } }
    : frame;

const SERVERS = [
  { name: "clawtrate", status: "failed" },
  { name: "docs", status: "failed" },
  { name: "mail", status: "needs-auth" },
  { name: "notes", status: "pending" },
  { name: "files", status: "connected" },
];

const failedNotices = (events: AgentEvent[]) => of(events, "notice").map((event) => event.notice);

describe("the tool servers Claude Code's first frame says did not start", () => {
  it("are each said once, and none that needs a sign-in or is still starting", async () => {
    const played = play(edited("simple", withServers(SERVERS)));
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    expect(failedNotices(watched.events)).toEqual([
      { kind: "tool_server_failed", name: "clawtrate" },
      { kind: "tool_server_failed", name: "docs" },
    ]);
    // The engine's own is logged as before.
    expect(played.logged).toEqual(['Claude Code could not reach tool server "clawtrate"']);
  });

  it("are kept for the first listener when said before anyone listens", async () => {
    const played = play(edited("simple", withServers(SERVERS)), { holdAt: ["assistant"] });
    const session = await played.adapter.openSession({
      cwd: "/tmp/claude-adapter-test",
      instructions: "Keep answers short.",
      env: { PATH: claude.dir, HOME: "/nonexistent" },
      model: "claude-sonnet-4-6",
    });
    await session.startTurn({ turnId: "t1", text: prompts(played.recording)[0]!, files: [] });
    await played.player.reached("assistant");
    await new Promise((resolve) => setImmediate(resolve));
    const watched = new Watched(session);
    const later = new Watched(session);
    played.player.release("assistant");
    await watched.closed();
    played.player.finish();
    expect(failedNotices(watched.events)).toEqual([
      { kind: "tool_server_failed", name: "clawtrate" },
      { kind: "tool_server_failed", name: "docs" },
    ]);
    expect(failedNotices(later.events)).toEqual([]);
  });

  it("are said once in a session whose every turn gives a first frame", async () => {
    const played = play(edited("message_steering", withServers(SERVERS)));
    const [initial, steer] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: initial!, files: [] });
    await watched.session.steerTurn({ text: steer! });
    await watched.ended("t1");
    played.player.finish();
    expect(failedNotices(watched.events)).toHaveLength(2);
  });

  it("are said by a resumed session as by any other: the engine keeps one a session", async () => {
    const played = play(edited("multi_turn_restart", withServers(SERVERS)));
    const [first, second] = prompts(played.recording);
    const id = played.recording.metadata?.nativeSessionId as string;
    const before = await open(played);
    await before.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await before.closed();
    const after = await open(played, { resumeSessionId: id });
    await after.session.startTurn({ turnId: "t2", text: second!, files: [] });
    await after.ended("t2");
    await after.closed();
    played.player.finish();
    expect(failedNotices(before.events)).toHaveLength(2);
    expect(failedNotices(after.events)).toHaveLength(2);

    // A resume that finds its conversation gone starts a new session, which says them.
    const fresh = play(edited("resume_missing_result", withServers(SERVERS)));
    const gone = fresh.recording.metadata?.resumeSessionId as string;
    const watched = await open(fresh, { resumeSessionId: gone });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(fresh.recording)[0]!,
      files: [],
    });
    await watched.closed();
    fresh.player.finish();
    expect(failedNotices(watched.events)).toHaveLength(2);
  });

  it("leave out an entry that is not a server with a name, and the session goes on", async () => {
    const servers = [null, 7, { status: "failed" }, { name: 3, status: "failed" }, ...SERVERS];
    const played = play(edited("simple", withServers(servers as never)));
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    await watched.closed();
    played.player.finish();
    expect(failedNotices(watched.events)).toEqual([
      { kind: "tool_server_failed", name: "clawtrate" },
      { kind: "tool_server_failed", name: "docs" },
    ]);
    expect(played.logged).toEqual(['Claude Code could not reach tool server "clawtrate"']);
  });

  it("take secrets out of a name", async () => {
    const secret = "hidden-docs-token-7f3a";
    const servers = [{ name: `docs-${secret}`, status: "failed" }];
    const played = play(edited("simple", withServers(servers)));
    const watched = await open(played, { secrets: [secret] });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    const [notice] = failedNotices(watched.events);
    expect(notice).toMatchObject({ kind: "tool_server_failed" });
    expect(JSON.stringify(notice)).not.toContain(secret);
  });
});

describe("the model a Claude Code session is said to run", () => {
  const models = (events: AgentEvent[]) =>
    of(events, "session").flatMap((event) => (event.model === undefined ? [] : [event.model]));

  it("is the one its first reply came from, said once", async () => {
    const played = play(edited("simple", answeredBy("claude-sonnet-5-5")));
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    const id = played.recording.metadata?.nativeSessionId;
    expect(of(watched.events, "session")).toEqual([
      { type: "session", status: "ready" },
      { type: "session", status: "ready", agentSessionId: id, tier: "off" },
      {
        type: "session",
        status: "ready",
        agentSessionId: id,
        model: "claude-sonnet-5-5",
        tier: "off",
      },
      { type: "session", status: "closed" },
    ]);
  });

  it("is none when the model is refused and no reply comes", async () => {
    // The first frame names the model asked for; Claude Code's own error message is all that follows.
    const played = play(
      edited("usage_limit", (frame) =>
        isInit(frame) ? { ...frame, model: "claude-unknown-9" } : frame,
      ),
    );
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.ended("t1");
    await watched.closed();
    played.player.finish();
    expect(models(watched.events)).toEqual([]);
    expect(JSON.stringify(watched.events)).not.toContain("claude-unknown-9");
  });

  it("waits past a message Claude Code made itself for a real reply", async () => {
    const played = play("claude_result_is_error/claude_transcript.ndjson");
    const [first, second] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await watched.ended("t1");
    expect(models(watched.events)).toEqual([]);
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    await watched.ended("t2");
    played.player.finish();
    expect(models(watched.events)).toEqual(["claude-sonnet-4-6"]);
  });

  it("is said again by a resumed session's first reply: the engine keeps one a session", async () => {
    const played = play("multi_turn_restart/claude_transcript.ndjson");
    const [first, second] = prompts(played.recording);
    const id = played.recording.metadata?.nativeSessionId as string;
    const before = await open(played);
    await before.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await before.closed();
    const after = await open(played, { resumeSessionId: id });
    await after.session.startTurn({ turnId: "t2", text: second!, files: [] });
    await after.ended("t2");
    await after.closed();
    played.player.finish();
    expect(models(before.events)).toEqual(["claude-sonnet-4-6"]);
    expect(models(after.events)).toEqual(["claude-sonnet-4-6"]);
  });

  it("is not taken from a subagent's reply", async () => {
    const played = play(
      edited("simple", (frame) =>
        frame.type === "assistant" ? { ...frame, parent_tool_use_id: "toolu_task_1" } : frame,
      ),
    );
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    expect(models(watched.events)).toEqual([]);
  });

  type Frame = Record<string, unknown>;
  /** A reply `model` gave, a helper's when it names the call that started it. */
  const reply =
    (model: string, parent: string | null = null) =>
    (frame: Frame): Frame => ({
      ...frame,
      error: undefined,
      parent_tool_use_id: parent,
      message: { ...(frame.message as object), id: `msg_${model}`, model },
    });
  /** Claude Code leaving model X; an older one says no scope. */
  const fallback =
    (scope?: "session" | "local") =>
    ({ session_id, uuid }: Frame): Frame => ({
      type: "system",
      subtype: "model_refusal_fallback",
      trigger: "refusal",
      direction: "retry",
      ...(scope && { scope }),
      original_model: "claude-x-1",
      fallback_model: "claude-y-1",
      request_id: null,
      content: "",
      session_id,
      uuid,
    });

  /** What two runs of one session say of their models, each with these frames for its reply. */
  async function twoRuns(
    first: ((frame: Frame) => Frame)[],
    second: ((frame: Frame) => Frame)[],
    firstFails = false,
  ) {
    const recording = loadRecording("claude_result_is_error/claude_transcript.ndjson");
    const runs = [first, second];
    const entries = recording.entries.flatMap((entry): RecordingEntry[] => {
      if (entry.type !== "emit_inbound") return [entry];
      const frame = entry.frame as Frame;
      if (frame.type === "assistant")
        return runs.shift()!.map((made) => ({ ...entry, frame: made(structuredClone(frame)) }));
      if (frame.type !== "result" || firstFails) return [entry];
      return [{ ...entry, frame: { ...frame, is_error: false, api_error_status: null } }];
    });
    const played = play({ ...recording, entries });
    const [one, two] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: one!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({
      outcome: firstFails ? "failed" : "finished",
    });
    await watched.session.startTurn({ turnId: "t2", text: two!, files: [] });
    await watched.ended("t2");
    await watched.closed();
    played.player.finish();
    return {
      session: models(watched.events),
      runs: of(watched.events, "turn_settings").map(({ turnId, model }) => [turnId, model]),
    };
  }

  it.each([false, true])(
    "#6629: is said for each run of a session, by the model that answered it (first run fails: %s)",
    async (firstFails) => {
      expect(await twoRuns([reply("claude-x-1")], [reply("claude-y-1")], firstFails)).toEqual({
        session: ["claude-x-1"],
        runs: [
          ["t1", "claude-x-1"],
          ["t2", "claude-y-1"],
        ],
      });
    },
  );

  it("#6629: is never a helper's or Claude Code's own message's in a later run", async () => {
    const helper = reply("claude-z-1", "toolu_task_1");
    const said = await twoRuns(
      [reply("claude-x-1"), helper, reply("<synthetic>"), reply("claude-x-1")],
      [helper],
    );
    expect(said.runs).toEqual([["t1", "claude-x-1"]]);
  });

  it("#6629: is unknown once Claude Code left it, until another model replies", async () => {
    const left = await twoRuns(
      [reply("claude-x-1"), fallback("session")],
      [reply("claude-x-1"), fallback(), reply("claude-y-1")],
    );
    expect(left.runs).toEqual([
      ["t1", "claude-x-1"],
      ["t1", undefined],
      ["t2", "claude-x-1"],
      ["t2", undefined],
      ["t2", "claude-y-1"],
    ]);
    const local = await twoRuns([reply("claude-x-1"), fallback("local")], [reply("claude-x-1")]);
    expect(local.runs).toEqual([
      ["t1", "claude-x-1"],
      ["t2", "claude-x-1"],
    ]);
  });

  /** The same reply, said to replace the refused one. */
  const replacing =
    (made: (frame: Frame) => Frame) =>
    (frame: Frame): Frame => ({ ...made(frame), supersedes: [frame.uuid] });

  const dated = reply("claude-y-1-20261101");

  it("#6629: stays the new model's when Claude Code's notice comes after its reply", async () => {
    const said = await twoRuns(
      [reply("claude-x-1"), reply("claude-y-1"), fallback("session")],
      // Named another way in the notice; only the reply's first part says that it replaces.
      [reply("claude-x-1"), replacing(dated), dated, fallback()],
    );
    expect(said.runs).toEqual([
      ["t1", "claude-x-1"],
      ["t1", "claude-y-1"],
      ["t2", "claude-x-1"],
      ["t2", "claude-y-1-20261101"],
    ]);
  });

  it("#6629: is unknown when the last reply before the notice isn't known to be the new model's", async () => {
    const said = await twoRuns(
      [dated, fallback("session")],
      // A reply also replaces one whose tool call couldn't be read, with no other model.
      [replacing(reply("claude-x-1")), fallback("session")],
    );
    expect(said.runs).toEqual([
      ["t1", "claude-y-1-20261101"],
      ["t1", undefined],
      ["t2", "claude-x-1"],
      ["t2", undefined],
    ]);
  });
});

describe("every ending of a Claude turn settles what it left open", () => {
  /** The recording up to and including its first entry that passes `test`, then the program ends. */
  const cut = (name: string, test: (frame: Record<string, unknown>) => boolean): Recording => {
    const recording = loadRecording(name);
    const at = recording.entries.findIndex(
      (entry) => entry.type === "emit_inbound" && test(entry.frame as Record<string, unknown>),
    );
    const entries = [
      ...recording.entries.slice(0, at + 1),
      { type: "runtime_exit", status: "error", error: "killed" } as const,
    ];
    return { ...recording, entries };
  };

  it("when the process ends in the middle", async () => {
    const recording = cut(
      "command_output_streaming/claude_transcript.ndjson",
      (frame) => frame.type === "assistant" && JSON.stringify(frame).includes('"type":"tool_use"'),
    );
    const played = play(recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: prompts(recording)[0]!, files: [] });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "process_ended" },
    });
    await watched.closed();
    played.player.finish();
    const command = of(watched.events, "work_item").filter((item) => item.kind === "command");
    expect(command.map((item) => item.status)).toEqual(["running", "interrupted"]);
    expect(watched.open()).toEqual([]);
  });

  it("when the process ends with a question open", async () => {
    const recording = cut(
      "ask_user_question/claude_transcript.ndjson",
      (frame) => frame.type === "permission.request",
    );
    const played = play(recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: prompts(recording)[0]!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ failure: { kind: "process_ended" } });
    played.player.finish();
    expect(of(watched.events, "request").map((r) => r.status)).toEqual(["open", "dismissed"]);
    expect(watched.open()).toEqual([]);
  });

  it("when the session is closed during a turn", async () => {
    const played = play("turn_interrupt_mid_tool/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.next((event) => event.type === "work_item" && event.kind === "command");
    await watched.session.close();
    expect(watched.events.slice(-3).map((event) => event.type)).toEqual([
      "work_item",
      "turn_ended",
      "session",
    ]);
    expect(watched.open()).toEqual([]);
  });
});

describe("Claude turns are bound to the messages they sent, by uuid", () => {
  const steered = async (recording: Recording) => {
    const played = play(recording);
    const [first, steer] = prompts(recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await watched.next((event) => event.type === "work_item" && event.status === "running");
    await watched.session.steerTurn({ text: steer! });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
    played.player.finish();
    return watched;
  };

  it("ends a turn whose steer was folded in, when its one result names both messages", async () => {
    // Hand-made in this adapter's frames: Claude Code folds a queued message into the running
    // turn between tool rounds and answers both with one result.
    const watched = await steered(loadRecording("steer_folded/claude_transcript.ndjson"));
    expect(of(watched.events, "message").at(-1)).toMatchObject({ text: "Done, and hi." });
    expect(watched.open()).toEqual([]);
  });

  it("ends it too when that one result names no messages, as a zeroed or older one does", async () => {
    const recording = loadRecording("steer_folded/claude_transcript.ndjson");
    const entries = recording.entries.map((entry) => {
      const frame = entry.type === "emit_inbound" ? (entry.frame as Record<string, unknown>) : null;
      if (frame?.type !== "result") return entry;
      const { user_message_uuid: _one, user_message_uuids: _all, ...unstamped } = frame;
      return { ...entry, frame: unstamped };
    });
    await steered({ ...recording, entries });
  });

  it("sends a steer starting with a kept command's name as words, never as the command", async () => {
    // A steer has no command: the player refuses its message unless it carries `client_composed`.
    const recording = loadRecording("steer_folded/claude_transcript.ndjson");
    const text = "/review main";
    const entries = recording.entries.map((entry) => {
      const frame =
        entry.type === "expect_outbound" ? (entry.frame as Record<string, unknown>) : null;
      const message =
        frame?.type === "prompt.offer" ? (frame.message as Record<string, unknown>) : null;
      if (message?.priority !== "next") return entry;
      const words = { ...message, message: { role: "user", content: text }, client_composed: true };
      return { ...entry, frame: { ...frame, message: words } };
    });
    const metadata = { ...recording.metadata, prompts: [prompts(recording)[0], text] };
    await steered({ ...recording, metadata, entries } as Recording);
  });

  it("compares each message's uuid with the recording's", async () => {
    const played = play("steer_folded/claude_transcript.ndjson", {
      newUuid: () => "not-the-recorded-uuid",
    });
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(() => played.player.finish()).toThrow(/wrong frame at steer_folded line 3/);
  });

  it("cancels a queued steer with the stop, and never gives what still ran to the next turn", async () => {
    // Hand-made in this adapter's frames: a Claude Code that cannot cancel with the stop lists the
    // steer in its receipt, cannot cancel it any more, and runs it after the stopped turn.
    const played = play("stop_with_queued_steer/claude_transcript.ndjson");
    const [first, steer, next] = prompts(played.recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await watched.next((event) => event.type === "work_item" && event.status === "running");
    await writeInto(watched.session, { text: steer! });
    await watched.session.interruptTurn();
    expect(of(watched.events, "turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    await watched.session.startTurn({ turnId: "t2", text: next!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
    await watched.closed();
    played.player.finish();
    const t2 = watched.events.filter((event) => "turnId" in event && event.turnId === "t2");
    expect(of(t2, "message").map((message) => message.text)).toEqual(["4"]);
    expect(JSON.stringify(watched.events)).not.toMatch(/deleted build|rm -rf/);
    expect(watched.open()).toEqual([]);
  });

  it("takes secrets out of everything it shows, a secret split across streamed pieces too", async () => {
    // Hand-made in this adapter's frames.
    const played = play("secret_echo/claude_transcript.ndjson");
    const secret = played.recording.metadata?.secret as string;
    const watched = await open(played, { secrets: [secret] });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(JSON.stringify(watched.events)).not.toContain(secret.slice(0, 7));
    const texts = of(watched.events, "message").map((message) => [message.text, message.streaming]);
    expect(texts.at(-1)).toEqual(["Your key is [hidden], keep it safe.", false]);
    expect(texts.some(([, streaming]) => streaming)).toBe(true);
    const command = of(watched.events, "work_item").filter((item) => item.kind === "command");
    expect(command.map((item) => [item.status, item.title])).toEqual([
      ["running", "echo [hidden] | missing-command"],
      ["failed", "echo [hidden] | missing-command"],
    ]);
    expect(command[1]!.detail).toBe("[hidden]: missing-command: not found");
    expect(command[0]!.input).toMatchObject({ command: "echo [hidden] | missing-command" });
  });
});

describe("a person's files, sent to Claude Code", () => {
  // Made-up bytes in a folder of this test's own.
  const folder = mkdtempSync(join(tmpdir(), "claude-files-test-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  const write = (name: string, bytes: Buffer) => {
    writeFileSync(join(folder, name), bytes);
    return join(folder, name);
  };
  const png = HEADERS.png(640, 480);
  const picture = { path: write("photo.png", png), mimeType: "image/png" };
  const notes = { path: write("notes.txt", Buffer.from("notes\n")), mimeType: "text/plain" };
  const large = {
    path: write("large.png", Buffer.concat([png, Buffer.alloc(MAX_PICTURE_BYTES, 1)])),
    mimeType: "image/png",
  };
  const line = (...files: { path: string }[]) =>
    `<attached-files>${FILES_ARE_YOURS} The person attached: ` +
    files
      .map((file) => `"${file.path.split("/").at(-1)}" at ${JSON.stringify(file.path)}`)
      .join("; ") +
    "</attached-files>";
  const names = (...given: string[]) =>
    `<attached-files>Pictures in order: ${given.map((name) => JSON.stringify(name)).join(", ")}</attached-files>`;
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: png.toString("base64") },
  };

  /** The recording with the content of its prompt `label` as given; the player compares the rest. */
  const expecting = (name: string, label: string, content: (text: string) => unknown) => {
    const recording = loadRecording(name);
    const entries = recording.entries.map((entry) => {
      if (entry.type !== "expect_outbound" || entry.label !== label) return entry;
      const frame = structuredClone(entry.frame) as { message: { message: { content: string } } };
      frame.message.message.content = content(frame.message.message.content) as string;
      return { ...entry, frame };
    });
    return { ...recording, entries };
  };

  it("#7405: names each picture by its original name in image order, even with a document between", async () => {
    const second = HEADERS.png(320, 240);
    const firstName = 'North "before".png';
    const nextName = "South.png";
    const recording = expecting("simple/claude_transcript.ndjson", "prompt.offer:1", (text) => [
      image,
      { ...image, source: { ...image.source, data: second.toString("base64") } },
      { type: "text", text: `${line(notes)}\n\n${names(firstName, nextName)}\n\n${text}` },
    ]);
    const played = play(recording);
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(recording)[0]!,
      files: [
        { ...picture, name: firstName },
        notes,
        { ...picture, name: nextName, path: write("second.png", second) },
      ],
    });
    await watched.closed();
    played.player.finish();
  });

  it("sends a picture as a picture and names any other file ahead of the words", async () => {
    const recording = expecting("simple/claude_transcript.ndjson", "prompt.offer:1", (text) => [
      image,
      { type: "text", text: `${line(notes)}\n\n${names("photo.png")}\n\n${text}` },
    ]);
    const played = play(recording);
    const watched = await open(played);
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({ turnId: "t1", text: text!, files: [picture, notes] });
    await watched.closed();
    played.player.finish();
    expect(of(watched.events, "message").at(-1)?.text).toBe("fixture simple ok");
  });

  it("#5080: comes to a bot with rules as to any other", async () => {
    const recording = expecting("simple/claude_transcript.ndjson", "prompt.offer:1", (text) => [
      image,
      { type: "text", text: `${line(notes)}\n\n${names("photo.png")}\n\n${text}` },
    ]);
    const played = play(recording);
    const watched = await open(played, { rules: { deny: ["shell", "Read"] } });
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({ turnId: "t1", text: text!, files: [picture, notes] });
    await watched.closed();
    played.player.finish();
    expect(of(watched.events, "message").at(-1)?.text).toBe("fixture simple ok");
  });

  it("names a picture past the model's size by its path, as any other file", async () => {
    const recording = expecting(
      "simple/claude_transcript.ndjson",
      "prompt.offer:1",
      (text) => `${line(large)}\n\n${text}`,
    );
    const played = play(recording);
    const watched = await open(played);
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({ turnId: "t1", text: text!, files: [large] });
    await watched.closed();
    played.player.finish();
  });

  it("names a picture past the size limit or with a cut header by its path", async () => {
    const cases = pictureCases().map((each) => ({ ...each, path: write(each.name, each.bytes) }));
    const pictures = cases
      .filter((each) => each.picture)
      .map((each) => ({
        type: "image",
        source: { type: "base64", media_type: each.mimeType, data: each.bytes.toString("base64") },
      }));
    const shown = cases.filter((each) => each.picture).map((each) => each.name);
    const others = cases.filter((each) => !each.picture);
    const recording = expecting("simple/claude_transcript.ndjson", "prompt.offer:1", (text) => [
      ...pictures,
      { type: "text", text: `${line(...others)}\n\n${names(...shown)}\n\n${text}` },
    ]);
    const played = play(recording);
    const watched = await open(played);
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({ turnId: "t1", text: text!, files: cases });
    await watched.closed();
    played.player.finish();
  });

  it("carries a steer's files into the running turn", async () => {
    const recording = expecting(
      "message_steering/claude_transcript.ndjson",
      "prompt.offer:2",
      (text) => [
        image,
        { type: "text", text: `${line(notes)}\n\n${names("photo.png")}\n\n${text}` },
      ],
    );
    const played = play(recording);
    const [initial, steer] = prompts(recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: initial!, files: [] });
    await watched.session.steerTurn({ text: steer!, files: [picture, notes] });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(of(watched.events, "message").at(-1)).toMatchObject({
      text: "steering fixture observed",
    });
  });

  const links = [
    { taskId: "task-1", name: "Plan" },
    { taskId: "task-2", name: "Notes" },
  ];
  const linked =
    "<linked-tasks>The person linked tasks you may read with read_task: " +
    '"Plan" with task_id "task-1"; "Notes" with task_id "task-2"</linked-tasks>';

  it("names the tasks the person linked after the files and ahead of the words", async () => {
    const recording = expecting(
      "simple/claude_transcript.ndjson",
      "prompt.offer:1",
      (text) => `${line(notes)}\n\n${linked}\n\n${text}`,
    );
    const played = play(recording);
    const watched = await open(played);
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({ turnId: "t1", text: text!, files: [notes], links });
    await watched.closed();
    played.player.finish();
  });

  // Claude Code takes what follows a command's name as the command's own (`command_args`).
  it("names a command's files and links after its words, which go first as written", async () => {
    const recording = expecting(
      "simple/claude_transcript.ndjson",
      "prompt.offer:1",
      (text) => `${text}\n\n${line(notes)}\n\n${linked}`,
    );
    const played = play(recording);
    const watched = await open(played);
    const [text] = prompts(loadRecording("simple/claude_transcript.ndjson"));
    await watched.session.startTurn({
      turnId: "t1",
      text: text!,
      files: [notes],
      links,
      command: true,
    });
    await watched.closed();
    played.player.finish();
  });

  it("carries a steer's links into the running turn", async () => {
    const recording = expecting(
      "message_steering/claude_transcript.ndjson",
      "prompt.offer:2",
      (text) => `${linked}\n\n${text}`,
    );
    const played = play(recording);
    const [initial, steer] = prompts(recording);
    const watched = await open(played);
    await watched.session.startTurn({ turnId: "t1", text: initial!, files: [] });
    await watched.session.steerTurn({ text: steer!, links });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
  });
});
