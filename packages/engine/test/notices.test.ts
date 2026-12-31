// What a bot's program says of itself, as lines in the task: a warning, at most one a turn and
// the rest counted, and a tool server that did not start, once a session.
import { randomUUID } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ClaudeAdapter,
  parseRecording,
  playRecording,
  replayClaudeQuery,
  ScriptedAgent,
  type AgentAdapter,
  type Recording,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type BotSetup, type StoredEvent } from "../src/index.ts";
import { LINE_TOOL_SERVER_CHARS, LINE_WARNING_CHARS } from "../src/wire/frames.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "codex", instructions: "Be brief." };

function engine(agent: AgentAdapter, bot: BotSetup = BOT) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([[bot.agent, agent]]),
    resolveBot: async () => bot,
    live: new Live(),
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  let commands = 0;
  const taskId = taskIdOf(createTask(record));
  const turn = async () => {
    const ended = new Promise<StoredEvent>((resolve) => {
      const stop = record.subscribe((event) => {
        if (event.kind !== "turn.ended") return;
        stop();
        resolve(event);
      });
    });
    record.commit({
      id: `person-${++commands}`,
      kind: "message.send",
      payload: { taskId, text: "Hello" },
      at: 5000,
    });
    return ended;
  };
  /** The system lines of the task, with their sentence. */
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.filter((message) => message.role === "system" && message.line !== null)
      .map((message) => ({ text: message.text, line: message.line }));
  /** What each `agent.session` of the task said. */
  const sessions = () =>
    record
      .eventsAfter(0, { taskId })
      .filter((event) => event.kind === "agent.session")
      .map((event) => event.payload);
  return { turn, lines, sessions, record, taskId };
}

const warning = (text: string): ScriptStep => ({
  type: "notice",
  notice: { kind: "warning", text },
});
const failed = (name: string): ScriptStep => ({
  type: "notice",
  notice: { kind: "tool_server_failed", name },
});
const say: ScriptStep = { type: "say", pieces: ["Hi."] };

describe("what a bot's program says of itself", () => {
  it("is one warning line a turn, its words with no path, and a count of the rest", async () => {
    const said =
      "Under-development features enabled. To suppress this warning, set it in " +
      "/srv/person/settings/config.toml.";
    const e = engine(
      new ScriptedAgent({
        turns: [
          [warning(said), warning("Second."), say, warning("Third.")],
          [warning("Next turn's."), say],
          [warning("   "), say],
        ],
      }),
    );
    await e.turn();
    const text = "Under-development features enabled. To suppress this warning, set it in [a path]";
    expect(e.lines()).toEqual([
      { text: `Codex warned: ${text}`, line: { kind: "agent-warning", agent: "codex", text } },
      {
        text: "Codex gave 2 more warnings.",
        line: { kind: "agent-warnings", agent: "codex", count: 2 },
      },
    ]);
    expect(JSON.stringify(e.lines())).not.toContain("/srv/person");
    await e.turn();
    expect(e.lines().slice(2)).toEqual([
      {
        text: "Codex warned: Next turn's.",
        line: { kind: "agent-warning", agent: "codex", text: "Next turn's." },
      },
    ]);
    // Words with nothing in them make no line.
    await e.turn();
    expect(e.lines()).toHaveLength(3);
  });

  it("counts a warning past the turn's line without making a line of it, however large", async () => {
    const huge = `${"/srv/person/a b\n".repeat(200_000)}end`;
    const e = engine(new ScriptedAgent({ turns: [[warning("First."), warning(huge), say]] }));
    await e.turn();
    expect(e.lines()).toEqual([
      {
        text: "Codex warned: First.",
        line: { kind: "agent-warning", agent: "codex", text: "First." },
      },
      {
        text: "Codex gave 1 more warning.",
        line: { kind: "agent-warnings", agent: "codex", count: 1 },
      },
    ]);
  });

  it("names the program a person knows, and makes no warning line for an agent it does not know", () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    let n = 0;
    const notice = (payload: Record<string, unknown>) =>
      record.commit({
        id: `${REPORT_ID_PREFIX}notice-${++n}`,
        kind: "turn.notice",
        payload: { taskId, ...payload },
        at: 5000,
      });
    notice({ agent: "claude", warning: "Careful." });
    notice({ agent: "claude", more: 3 });
    notice({ agent: "scripted", warning: "Not shown." });
    notice({ warning: "Not shown either." });
    notice({ agent: "claude", more: 0 });
    const texts = record
      .snapshot(taskId)
      .messages.filter((message) => message.role === "system")
      .map((message) => message.text);
    expect(texts).toEqual(["Claude Code warned: Careful.", "Claude Code gave 3 more warnings."]);
  });

  it("is a warning bounded to one line of its own length", async () => {
    const e = engine(new ScriptedAgent({ turns: [[warning(`a\nb ${"x".repeat(2_000)}`), say]] }));
    await e.turn();
    const [line] = e.lines();
    expect(line?.line).toMatchObject({ kind: "agent-warning", agent: "codex" });
    const text = (line?.line as { text: string }).text;
    expect(text.startsWith("a b xxx")).toBe(true);
    expect([...text].length).toBeLessThanOrEqual(LINE_WARNING_CHARS);
  });

  it("says a tool server that did not start once a session, its name cleaned", async () => {
    const long = `docs ${"y".repeat(500)}`;
    const e = engine(
      new ScriptedAgent({
        turns: [
          [failed("clawtrate"), failed("clawtrate"), failed("/srv/person/servers/docs"), say],
          [failed("clawtrate"), failed(long), say],
        ],
      }),
    );
    await e.turn();
    expect(e.lines()).toEqual([
      {
        text: 'The tool server "clawtrate" didn\'t start.',
        line: { kind: "tool-server-failed", name: "clawtrate" },
      },
      {
        text: 'The tool server "[a path]" didn\'t start.',
        line: { kind: "tool-server-failed", name: "[a path]" },
      },
    ]);
    // The same session: the one said is not said again.
    await e.turn();
    const rest = e.lines().slice(2);
    expect(rest).toHaveLength(1);
    const name = (rest[0]?.line as { name: string }).name;
    expect(name.startsWith("docs yyy")).toBe(true);
    expect([...name].length).toBeLessThanOrEqual(LINE_TOOL_SERVER_CHARS);
  });
});

/**
 * Claude Code's answer to the request the Agent SDK sends at each start. These recordings hold what
 * the SDK gave its client, which that answer is not part of. It comes before the first message: the
 * SDK sends none until Claude Code answered, whenever a bot's tool server is in that request.
 */
const START_ANSWER = {
  type: "emit_inbound",
  label: "initialize.result",
  frame: { type: "initialize.result", commands: [] },
} as const;

const isOpening = (frame: unknown) => (frame as { type?: unknown }).type === "query.open";

/** A Claude Code recording of the agents package, each frame Claude Code sends given by `edit`. */
function claudeRecording(name: string, edit: (frame: Record<string, unknown>) => unknown) {
  const path = new URL(
    `../../agents/test/recordings/${name}/claude_transcript.ndjson`,
    import.meta.url,
  );
  const recording = parseRecording(readFileSync(path, "utf8"));
  const entries = recording.entries.flatMap((entry): Recording["entries"] => {
    if (entry.type === "emit_inbound") {
      return [{ ...entry, frame: edit(structuredClone(entry.frame) as Record<string, unknown>) }];
    }
    const opens = entry.type === "expect_outbound" && isOpening(entry.frame);
    return opens ? [entry, START_ANSWER] : [entry];
  });
  return { ...recording, entries } as Recording;
}

/**
 * Claude Code's adapter on a recording: what the engine sends is compared by its kind only, and
 * the `claude` it finds is a file nothing runs.
 */
function recordedClaude(recording: Recording) {
  const player = playRecording(recording, {
    normalize: (frame) => ({ type: (frame as { type?: unknown }).type }),
  });
  const folder = tempDir("notices-claude-");
  const claudePath = join(folder, "claude");
  writeFileSync(claudePath, "#!/bin/sh\nexit 1\n");
  chmodSync(claudePath, 0o755);
  const replay = replayClaudeQuery(player.transport);
  const adapter = new ClaudeAdapter({ claudePath, run: replay.run, log: () => {} });
  return { adapter, player, opened: replay.opened };
}

/** The recording's first frames in turn naming these tool servers, as Claude Code gives them. */
const serversByFrame = (...each: { name: string; status: string }[][]) => {
  let n = 0;
  return (frame: Record<string, unknown>) =>
    frame.type === "system" && frame.subtype === "init"
      ? { ...frame, mcp_servers: each[n++] ?? [] }
      : frame;
};

const failedServer = (name: string) => ({ name, status: "failed" });

const CLAUDE_BOT: BotSetup = { folder: "/bots/ada", agent: "claude", instructions: "Be brief." };

describe("Claude Code's first frame and first reply, in the task", () => {
  const servers = [
    { name: "clawtrate", status: "failed" },
    { name: "docs", status: "failed" },
    { name: "mail", status: "needs-auth" },
  ];

  it("say each tool server that did not start, and the model that answered", async () => {
    const recording = claudeRecording("simple", (frame) =>
      frame.type === "system" && frame.subtype === "init"
        ? { ...frame, mcp_servers: servers }
        : frame.type === "assistant"
          ? { ...frame, message: { ...(frame.message as object), model: "claude-sonnet-5-5" } }
          : frame,
    );
    const { adapter, player } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    await e.turn();
    player.finish();
    expect(e.lines()).toEqual([
      {
        text: 'The tool server "clawtrate" didn\'t start.',
        line: { kind: "tool-server-failed", name: "clawtrate" },
      },
      {
        text: 'The tool server "docs" didn\'t start.',
        line: { kind: "tool-server-failed", name: "docs" },
      },
    ]);
    const id = recording.metadata?.nativeSessionId;
    const givenHash = expect.any(String);
    expect(e.sessions()).toEqual([
      // Each checked against the folder its session was opened in (none: a default subscription).
      {
        agentSessionId: id,
        subscription: "claude",
        givenHash,
        inFolder: true,
        begun: true,
        tier: "off",
      },
      {
        agentSessionId: id,
        subscription: "claude",
        givenHash,
        inFolder: true,
        model: "claude-sonnet-5-5",
        tier: "off",
      },
    ]);
  });

  it("say no model when no reply came from one", async () => {
    // The first frame names the model asked for; only Claude Code's own error message follows.
    const recording = claudeRecording("usage_limit", (frame) =>
      frame.type === "system" && frame.subtype === "init"
        ? { ...frame, model: "claude-unknown-9" }
        : frame,
    );
    const { adapter, player } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    await e.turn();
    player.finish();
    const said = e.sessions();
    expect(said).toHaveLength(1);
    expect(said.some((payload) => "model" in payload)).toBe(false);
  });
  it("say a server once an agent session through a resume, and a new failure after it", async () => {
    // The process ends after each turn: the second turn resumes the same session in a new one.
    const recording = claudeRecording(
      "multi_turn_restart",
      serversByFrame(
        [failedServer("clawtrate"), failedServer("docs")],
        [failedServer("clawtrate"), failedServer("docs"), failedServer("mail")],
      ),
    );
    const { adapter, player, opened } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    await e.turn();
    expect(e.lines().map((each) => each.line)).toEqual([
      { kind: "tool-server-failed", name: "clawtrate" },
      { kind: "tool-server-failed", name: "docs" },
    ]);
    await e.turn();
    player.finish();
    expect(e.lines().map((each) => each.line)).toEqual([
      { kind: "tool-server-failed", name: "clawtrate" },
      { kind: "tool-server-failed", name: "docs" },
      { kind: "tool-server-failed", name: "mail" },
    ]);
    const id = recording.metadata?.nativeSessionId;
    expect(opened.map((options) => options.resume)).toEqual([undefined, id]);
  });

  it("say a new session's failed servers, though its gone one said the same names", async () => {
    const recording = claudeRecording(
      "resume_missing_result",
      serversByFrame([failedServer("clawtrate"), failedServer("docs")]),
    );
    const gone = recording.metadata?.resumeSessionId as string;
    const { adapter, player } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    // The task's conversation, and the line its session said, from before this process.
    const earlier = (id: string, kind: string, payload: Record<string, unknown>) =>
      e.record.commit({
        id: `${REPORT_ID_PREFIX}${id}`,
        kind,
        payload: { taskId: e.taskId, ...payload },
        at: 5000,
      });
    earlier(`session:${e.taskId}:claude:${gone}`, "turn.session", {
      agentSessionId: gone,
      subscriptionId: "claude",
    });
    earlier(`tool-server:${e.taskId}:${gone}:clawtrate`, "turn.notice", {
      toolServer: "clawtrate",
    });
    await e.turn();
    player.finish();
    expect(e.lines().map((each) => each.line)).toEqual([
      { kind: "tool-server-failed", name: "clawtrate" },
      { kind: "tool-server-failed", name: "clawtrate" },
      { kind: "tool-server-failed", name: "docs" },
    ]);
  });

  it("say the model once a session, from a reply after a resume when the first turn had none", async () => {
    // The first process makes only its own error message; the resumed one gets a reply.
    let replies = 0;
    const recording = claudeRecording("multi_turn_restart", (frame) =>
      frame.type === "assistant" && replies++ === 0
        ? { ...frame, message: { ...(frame.message as object), model: "<synthetic>" } }
        : frame,
    );
    const { adapter, player } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    await e.turn();
    expect(e.sessions().some((payload) => "model" in payload)).toBe(false);
    await e.turn();
    player.finish();
    const models = e.sessions().flatMap((payload) => ("model" in payload ? [payload.model] : []));
    expect(models).toEqual(["claude-sonnet-4-6"]);
  });

  it("say the model once a session when a resumed process says it again", async () => {
    const recording = claudeRecording("multi_turn_restart", (frame) => frame);
    const { adapter, player } = recordedClaude(recording);
    const e = engine(adapter, CLAUDE_BOT);
    await e.turn();
    await e.turn();
    player.finish();
    const models = e.sessions().flatMap((payload) => ("model" in payload ? [payload.model] : []));
    expect(models).toEqual(["claude-sonnet-4-6"]);
  });
});
