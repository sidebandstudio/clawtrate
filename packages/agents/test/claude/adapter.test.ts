import { afterAll, describe, expect, it, vi } from "vitest";
import type { AgentEvent, Recording } from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { fakeClaudeFolder, open, play, prompts } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

const claude = fakeClaudeFolder();
afterAll(() => claude.remove());

const of = <T extends AgentEvent["type"]>(events: AgentEvent[], type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

describe("the Claude Code adapter, against recordings", () => {
  it("plays a simple turn and learns the session id", async () => {
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played, claude);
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
      { type: "session", status: "ready", agentSessionId: id },
      {
        type: "message",
        turnId: "t1",
        id: "msg_01CM449j71BXKjsRZZpW2z64:0",
        text: "fixture simple ok",
        streaming: false,
      },
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
      { type: "session", status: "closed" },
    ]);
  });

  it("shows a command and its result as a work item, and text as it streams", async () => {
    const played = play("command_output_streaming/claude_transcript.ndjson");
    const watched = await open(played, claude);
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

  it("asks for approval in the asking mode, and a decline reaches Claude Code", async () => {
    const played = play("tool_call_denied_write/claude_transcript.ndjson");
    const watched = await open(played, claude, { permissionMode: "ask" });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    const asked = await watched.next((event) => event.type === "request");
    expect(asked).toMatchObject({
      kind: "approval",
      status: "open",
      prompt: "Write: .claude-denied-write.txt",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "always_allow", label: "Always allow" },
        { id: "decline", label: "Decline" },
      ],
    });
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

  it("turns a question into a request and sends the answer back as the tool's result", async () => {
    // Hand-made: no recording of real traffic has a question to the person.
    const played = play("ask_user_question/claude_transcript.ndjson");
    const watched = await open(played, claude);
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
    const watched = await open(played, claude);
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

  it("holds a stop asked before Claude Code reports the turn, and sends it after", async () => {
    // The first inbound frame is held: a stop sent before it fails the recording at that line.
    const played = play("turn_interrupt_mid_tool/claude_transcript.ndjson", { holdAt: ["system"] });
    const watched = await open(played, claude);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await played.player.reached("system");
    const stopped = watched.session.interruptTurn();
    await new Promise((resolve) => setImmediate(resolve));
    expect(() => played.player.finish()).toThrow(/before its end/);
    played.player.release("system");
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
    const before = await open(played, claude);
    await before.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await before.closed();
    const after = await open(played, claude, { resumeSessionId: id });
    expect(after.events[0]).toEqual({ type: "session", status: "ready", agentSessionId: id });
    await after.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await after.ended("t2")).toMatchObject({ outcome: "finished" });
    await after.closed();
    played.player.finish();
    expect(played.replay.opened.map((options) => options.resume)).toEqual([undefined, id]);
  });

  it("starts fresh when the conversation to resume is gone, and says so", async () => {
    // Hand-made: no recording of real traffic has a resume that Claude Code refuses.
    const played = play("resume_missing/claude_transcript.ndjson");
    const gone = played.recording.metadata?.resumeSessionId as string;
    const fresh = played.recording.metadata?.nativeSessionId as string;
    const watched = await open(played, claude, { resumeSessionId: gone });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    await watched.closed();
    played.player.finish();
    expect(of(watched.events, "session")).toEqual([
      { type: "session", status: "ready", agentSessionId: gone },
      { type: "session", status: "ready", resumedSessionMissing: true },
      { type: "session", status: "ready", agentSessionId: fresh },
      { type: "session", status: "closed" },
    ]);
    expect(played.replay.opened.map((options) => options.resume)).toEqual([gone, undefined]);
  });

  it("steers a running turn, which ends once with the steered answer", async () => {
    const played = play("message_steering/claude_transcript.ndjson");
    const [initial, steer] = prompts(played.recording);
    const watched = await open(played, claude);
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

  it("ends a turn that hit a usage limit with that kind", async () => {
    const played = play("usage_limit/claude_transcript.ndjson");
    const watched = await open(played, claude);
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

  it("ends a turn Claude Code could not sign in for as not signed in, and the next runs", async () => {
    const played = play("claude_result_is_error/claude_transcript.ndjson");
    const [first, second] = prompts(played.recording);
    const watched = await open(played, claude);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "not_signed_in", message: expect.stringContaining("401") },
    });
    await watched.session.startTurn({ turnId: "t2", text: second!, files: [] });
    expect(await watched.ended("t2")).toMatchObject({ outcome: "finished" });
    played.player.finish();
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
    const watched = await open(played, claude);
    await watched.session.startTurn({ turnId: "t1", text: prompts(recording)[0]!, files: [] });
    expect(await watched.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "process_ended", message: "Claude Code exited: killed" },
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
    const watched = await open(played, claude);
    await watched.session.startTurn({ turnId: "t1", text: prompts(recording)[0]!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ failure: { kind: "process_ended" } });
    played.player.finish();
    expect(of(watched.events, "request").map((r) => r.status)).toEqual(["open", "dismissed"]);
    expect(watched.open()).toEqual([]);
  });

  it("when the session is closed during a turn", async () => {
    const played = play("turn_interrupt_mid_tool/claude_transcript.ndjson");
    const watched = await open(played, claude);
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
