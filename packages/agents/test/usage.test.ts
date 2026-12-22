// What each adapter says was used, against what the recordings hold: Claude Code's and Codex's own
// frames. No recording holds an ACP agent's cost, so a stand-in agent sends the protocol's field.
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AcpAdapter } from "../src/acp/adapter.ts";
import { OPENCODE } from "../src/acp/opencode.ts";
import { conversationUsed } from "../src/claude/usage.ts";
import { notificationEffect } from "../src/codex/notifications.ts";
import type { TokenUsageBreakdown } from "../src/codex/protocol/v2/TokenUsageBreakdown.ts";
import { newTurn } from "../src/codex/turn.ts";
import type { AgentEvent, RecordingEntry, UsageEvent } from "../src/index.ts";
import { flush, Heard, ManualClock, ScriptedAcp } from "./acp/scripted.ts";
import { claude, open, play, prompts } from "./claude/harness.ts";
import { closed, playCodex, recordedText } from "./codex/replay.ts";
import { loadRecording } from "./recordings.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

afterAll(() => claude.remove());

const said = (events: readonly AgentEvent[]) =>
  events.filter((event): event is UsageEvent => event.type === "usage");

describe("what Claude Code says was used", () => {
  /** The recording's first prompt sent as `t1`, its steer too when it has one, and all it said. */
  const played = async (scenario: string, steer = false) => {
    const recorded = play(`${scenario}/claude_transcript.ndjson`);
    const [first, second] = prompts(recorded.recording);
    const watched = await open(recorded);
    await watched.session.startTurn({ turnId: "t1", text: first!, files: [] });
    if (steer) await watched.session.steerTurn({ text: second! });
    await watched.ended("t1");
    return watched.events;
  };

  it("#4318: is its conversation's total, helpers' calls included, with what its own loop used at least, before the turn ends", async () => {
    const events = await played("command_output_streaming");
    expect(said(events)).toEqual([
      {
        type: "usage",
        turnId: "t1",
        of: "conversation",
        count: {
          tokens: { read: 7 + 14_910, reread: 256_120, written: 186 },
          cost: { amount: 0.16666124999999998, unit: "USD" },
        },
        atLeast: { read: 4 + 13_823, reread: 256_120, written: 175 },
        covers: "whole",
      },
    ]);
    expect(events.findIndex((event) => event.type === "usage")).toBeLessThan(
      events.findIndex((event) => event.type === "turn_ended"),
    );
  });

  it("#4318: adds up every model it names", () => {
    const result = loadRecording("tool_call_denied_write/claude_transcript.ndjson").entries.flatMap(
      (entry) => {
        const { frame } = entry as { frame?: { type?: string } };
        return frame?.type === "result" ? [frame as SDKResultMessage] : [];
      },
    )[0]!;
    expect(conversationUsed(result)).toEqual({
      tokens: { read: 949 + 4 + 7549, reread: 35_908, written: 16 + 224 },
      cost: { amount: 0.060467400000000004, unit: "USD" },
    });
  });

  it("#4318: is nothing for a result that names no model, as at a usage limit", async () => {
    expect(said(await played("usage_limit"))).toEqual([]);
  });

  it("#4318: is said once for a turn whose cut-short result counted nothing and whose next one did", async () => {
    expect(said(await played("message_steering", true))).toMatchObject([
      { count: { tokens: { read: 2350, reread: 9455, written: 6 } } },
    ]);
  });

  it("#4318: a total a restarted program began again comes with the turn's own use beside it", async () => {
    const recorded = play("multi_turn_restart/claude_transcript.ndjson");
    const [first, second] = prompts(recorded.recording);
    const before = await open(recorded);
    await before.session.startTurn({ turnId: "t1", text: first!, files: [] });
    await before.closed();
    const id = recorded.recording.metadata?.nativeSessionId as string;
    const after = await open(recorded, { resumeSessionId: id });
    await after.session.startTurn({ turnId: "t2", text: second!, files: [] });
    await after.closed();
    expect(said(before.events)).toMatchObject([
      { turnId: "t1", count: { tokens: { read: 3, reread: 11_792, written: 7 } } },
    ]);
    // Higher than the first turn's in no part but one, and only ever this turn's own.
    const own = { read: 3, reread: 11_811, written: 7 };
    expect(said(after.events)).toMatchObject([
      { turnId: "t2", count: { tokens: own }, atLeast: own },
    ]);
  });
});

describe("what Codex says was used", () => {
  const turn = (turnId: string, text: string) => ({ turnId, text, files: [] });

  it("#4318: is the turn's own, what was read again apart, growing with each model call", async () => {
    const play = playCodex("message_steering");
    const session = await play.open();
    await session.startTurn(turn("t1", recordedText(play.recording, "turn/start")));
    await session.steerTurn({ text: recordedText(play.recording, "turn/steer") });
    await play.events.until(closed);
    expect(said(play.events.list)).toEqual([
      {
        type: "usage",
        turnId: "t1",
        of: "turn",
        count: { tokens: { read: 21_418 - 6912, reread: 6912, written: 9 } },
      },
      {
        type: "usage",
        turnId: "t1",
        of: "turn",
        count: { tokens: { read: 42_860 - 28_160, reread: 28_160, written: 17 } },
      },
    ]);
  });

  it("#4318: leaves out what a resumed conversation used before the turn, which it says again", async () => {
    const play = playCodex("provider_thread_resume");
    const first = await play.open();
    const { agentSessionId } = play.events.list[0] as { agentSessionId: string };
    await first.startTurn(turn("t1", recordedText(play.recording, "turn/start", 1)));
    await play.events.until(closed);
    const second = await play.open({ resumeSessionId: agentSessionId });
    await second.startTurn(turn("t2", recordedText(play.recording, "turn/start", 2)));
    await play.events.until((event) => event.type === "turn_ended" && event.turnId === "t2");
    expect(said(play.events.list).filter((event) => event.turnId === "t2")).toEqual([
      {
        type: "usage",
        turnId: "t2",
        of: "turn",
        count: { tokens: { read: 21_476 - 21_248, reread: 21_248, written: 39 } },
      },
    ]);
  });

  describe("when its first call is cut short, and Codex says the total before it again under its id", () => {
    const FIRST = { late_item: "019a0000-0000-7000-8000-0000000000a4" };
    const SECOND = {
      late_item: "019a0000-0000-7000-8000-0000000000b4",
      provider_thread_resume: "01a0d5ef-77e2-7e22-a198-4864f687b8b5",
    };
    /** Codex's counts: all it read, what of that it read again, and what it wrote. */
    type Counts = [input: number, reread: number, written: number];
    const breakdown = ([inputTokens, cachedInputTokens, outputTokens]: Counts) => ({
      totalTokens: inputTokens + outputTokens,
      inputTokens,
      cachedInputTokens,
      cacheWriteInputTokens: 0,
      outputTokens,
      reasoningOutputTokens: 0,
    });
    type Report = { total: Counts; last: Counts };

    /** What a recording's second turn says it used, once it reports `reports` and ends as `end`. */
    const second = async (
      name: keyof typeof SECOND,
      reports: Report[],
      end: object = { status: "completed" },
    ) => {
      const loaded = loadRecording(`${name}/codex_transcript.ndjson`);
      const report = (threadId: unknown, turnId: string, { total, last }: Report) => ({
        type: "emit_inbound" as const,
        label: "thread/tokenUsage/updated",
        frame: {
          method: "thread/tokenUsage/updated",
          params: {
            threadId,
            turnId,
            tokenUsage: {
              total: breakdown(total),
              last: breakdown(last),
              modelContextWindow: null,
            },
          },
        },
      });
      const entries = loaded.entries.flatMap((entry): RecordingEntry[] => {
        if (entry.type !== "emit_inbound") return [entry];
        const { method, params } = entry.frame as {
          method?: string;
          params?: { threadId?: unknown; turnId?: string; turn?: { id: string } };
        };
        if (method === "thread/tokenUsage/updated" && params!.turnId === SECOND[name]) return [];
        const turnId = params?.turn?.id;
        if (method === "turn/started" && turnId === SECOND[name])
          return [entry, ...reports.map((each) => report(params!.threadId, turnId, each))];
        if (method === "turn/started" && turnId === FIRST.late_item)
          return [entry, report(params!.threadId, turnId, { total: BEFORE, last: BEFORE })];
        if (method === "turn/completed" && turnId === SECOND[name]) {
          const turn = { ...params!.turn, ...end };
          return [{ ...entry, frame: { method, params: { ...params, turn } } }];
        }
        return [entry];
      });
      const play = playCodex({ ...loaded, entries });
      const texts = [1, 2].map((each) => recordedText(play.recording, "turn/start", each));
      const over = (turnId: string) =>
        play.events.until((event) => event.type === "turn_ended" && event.turnId === turnId);
      let session = await play.open();
      await session.startTurn(turn("t1", texts[0]!));
      await over("t1");
      if (name === "provider_thread_resume") {
        await play.events.until(closed);
        const { agentSessionId } = play.events.list[0] as { agentSessionId: string };
        session = await play.open({ resumeSessionId: agentSessionId });
      }
      await session.startTurn(turn("t2", texts[1]!));
      await over("t2");
      expect(said(play.events.list).filter((event) => event.turnId === "t1")).toHaveLength(1);
      return said(play.events.list).filter((event) => event.turnId === "t2");
    };
    /** What the first turn used, which is the conversation's total until another call comes back. */
    const BEFORE: Counts = [21_421, 6912, 11];
    const AGAIN = { total: BEFORE, last: BEFORE };

    it("#4318: stopped, it used nothing: the turn before is not counted again", async () => {
      expect(await second("late_item", [AGAIN], { status: "interrupted" })).toEqual([]);
    });

    it("#4318: refused at the plan's limit, it used nothing", async () => {
      const error = {
        message: "You've hit your usage limit.",
        codexErrorInfo: "usageLimitExceeded",
        additionalDetails: null,
        misalignment: null,
      };
      expect(await second("late_item", [AGAIN], { status: "failed", error })).toEqual([]);
    });

    it("#4318: tried again, it used only what the call that came back did", async () => {
      const call = { total: [42_897, 28_160, 50], last: [21_476, 21_248, 39] } satisfies Report;
      expect(await second("late_item", [AGAIN, call])).toEqual([
        {
          type: "usage",
          turnId: "t2",
          of: "turn",
          count: { tokens: { read: 228, reread: 21_248, written: 39 } },
        },
      ]);
    });

    it("#4318: stopped after a resume, it used nothing", async () => {
      // The recording's own total, said again as the conversation is resumed and then once more.
      const total: Counts = [21_421, 21_248, 11];
      const again = { total, last: total };
      expect(await second("provider_thread_resume", [again], { status: "interrupted" })).toEqual(
        [],
      );
    });
  });

  it("#4318: says it is only part of it once the turn worked with a helper", () => {
    const running = newTurn("t1");
    running.learn("c1");
    const at = { threadId: "th", turn: running, endedTurns: new Set<string>(), hide: String };
    const used = (inputTokens: number, outputTokens: number): TokenUsageBreakdown => ({
      totalTokens: inputTokens + outputTokens,
      inputTokens,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens,
      reasoningOutputTokens: 0,
    });
    const report = (total: TokenUsageBreakdown, last: TokenUsageBreakdown) =>
      notificationEffect(
        "thread/tokenUsage/updated",
        { threadId: "th", turnId: "c1", tokenUsage: { total, last, modelContextWindow: null } },
        at,
      )?.events;
    expect(report(used(1000, 50), used(100, 5))).toEqual([
      {
        type: "usage",
        turnId: "t1",
        of: "turn",
        count: { tokens: { read: 100, reread: 0, written: 5 } },
      },
    ]);
    const item = {
      type: "collabAgentToolCall",
      id: "i1",
      tool: "spawnAgent",
      status: "inProgress",
      senderThreadId: "th",
      receiverThreadIds: ["helper"],
      agentsStates: {},
    };
    notificationEffect("item/started", { threadId: "th", turnId: "c1", item }, at);
    expect(report(used(1200, 60), used(200, 10))).toEqual([
      {
        type: "usage",
        turnId: "t1",
        of: "turn",
        count: { tokens: { read: 300, reread: 0, written: 15 } },
        covers: "part",
      },
    ]);
  });
});

describe("what an ACP agent says was used", () => {
  it("#4318: is its conversation's cost, never how full the conversation is, and only while a turn runs", async () => {
    const acp = new ScriptedAcp();
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1.2.3",
      start: () => acp.process,
      clock: new ManualClock(),
    });
    const session = await adapter.openSession({
      cwd: "/work",
      instructions: "",
      env: {},
      model: "local/small",
    });
    const heard = new Heard(session);
    const update = (cost?: unknown) =>
      acp.update({ sessionUpdate: "usage_update", used: 5000, size: 200_000, cost });
    // Said as it opens the conversation: no turn's.
    update({ amount: 0.5, currency: "USD" });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    for (const nothing of [
      undefined,
      null,
      { amount: 0, currency: "USD" },
      { amount: -1, currency: "USD" },
      { amount: "0.7", currency: "USD" },
      { amount: 0.7 },
      { amount: 0.7, currency: "not a\nunit" },
    ]) {
      update(nothing);
    }
    update({ amount: 0.75, currency: "USD" });
    update({ amount: 3, currency: "credits" });
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    update({ amount: 9, currency: "USD" });
    await flush();
    const cost = (amount: number, unit: string) => ({
      type: "usage",
      turnId: "t1",
      of: "conversation",
      count: { cost: { amount, unit } },
    });
    expect(said(heard.events)).toEqual([cost(0.75, "USD"), cost(3, "credits")]);
  });
});
