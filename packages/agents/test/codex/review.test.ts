import { describe, expect, it } from "vitest";
import {
  CodexAdapter,
  parseRecording,
  playRecording,
  type AgentEvent,
  type MessageEvent,
  type RecordingEntry,
} from "../../src/index.ts";
import type { CodexSession } from "../../src/codex/session.ts";
import { loadRecording } from "../recordings.ts";
import {
  closed,
  ended,
  heldClock,
  normalize,
  openAtTurnEnd,
  playCodex,
  recordedText,
} from "./replay.ts";

const turn = (text: string, turnId = "turn-1") => ({ turnId, text, files: [] });

describe("the Codex adapter's turns", () => {
  it("never takes a late frame of the turn before as the new turn's", async () => {
    const play = playCodex("late_item");
    const session = await play.open();
    await session.startTurn(turn("List the files."));
    await play.events.until(ended);
    await session.startTurn(turn("Now say done.", "turn-2"));
    const second = await play.events.until((event) => ended(event) && event.turnId === "turn-2");
    expect(second).toMatchObject({ outcome: "finished" });
    // The late command item belongs to no turn; the second turn shows only its own message.
    const ofSecond = play.events.list.filter(
      (event) => "turnId" in event && event.turnId === "turn-2",
    );
    expect(ofSecond.map((event) => event.type)).toEqual([
      "turn_started",
      "message",
      "message",
      "turn_ended",
    ]);
    await play.events.until(closed);
    play.player.finish();
  });

  it.each([
    ["the model it names", { toModel: "gpt-6-other" }, "gpt-6-other"],
    ["none when it names none", {}, undefined],
    ["none when it names an empty one", { toModel: " " }, undefined],
  ])("#6629: a rerouted run says %s, and only that run", async (_name, to, model) => {
    const recording = loadRecording("late_item/codex_transcript.ndjson");
    type Ended = { params: { threadId: string; turn: { id: string } } };
    const said = (method: string) => (entry: RecordingEntry) =>
      entry.type === "emit_inbound" && entry.label === method;
    const ends = recording.entries.findIndex(said("turn/completed"));
    const starts = recording.entries.findLastIndex(said("turn/started"));
    const { params } = (recording.entries[ends] as { frame: Ended }).frame;
    const turnId = params.turn.id;
    const rerouted = (threadId: string, named: object) => ({
      type: "emit_inbound" as const,
      label: "model/rerouted",
      frame: {
        method: "model/rerouted",
        params: { threadId, turnId, fromModel: "gpt-6-luna", ...named },
      },
    });
    const helper = rerouted("a-helper", { toModel: "gpt-6-helper" });
    const entries = [
      ...recording.entries.slice(0, ends),
      rerouted(params.threadId, to),
      helper,
      ...recording.entries.slice(ends, starts + 1),
      // Late, of the run before; and a helper's.
      rerouted(params.threadId, { toModel: "gpt-6-late" }),
      helper,
      ...recording.entries.slice(starts + 1),
    ];
    const play = playCodex({ ...recording, entries });
    const session = await play.open();
    await session.startTurn(turn("List the files."));
    await play.events.until(ended);
    await session.startTurn(turn("Now say done.", "turn-2"));
    await play.events.until((event) => ended(event) && event.turnId === "turn-2");
    await play.events.until(closed);
    play.player.finish();
    expect(play.events.of("turn_settings")).toEqual([
      { type: "turn_settings", turnId: "turn-1", ...(model !== undefined && { model }) },
    ]);
  });

  it("fails open() with the step Codex did not answer", async () => {
    const { clock, passAll } = heldClock();
    const play = playCodex("simple", { holdAt: ["initialize"] }, clock);
    const opening = play.open();
    await play.player.reached("initialize");
    passAll();
    await expect(opening).rejects.toMatchObject({ kind: "no_answer", step: "initialize" });
    expect(play.stops()).toBe(1);
  });

  it("ends a turn whose start Codex never answers", async () => {
    const { clock, passAll } = heldClock();
    const play = playCodex("simple", { holdAt: ["turn/start"] }, clock);
    const session = await play.open();
    const starting = session.startTurn(turn(recordedText(play.recording, "turn/start")));
    await play.player.reached("turn/start");
    passAll();
    await starting;
    expect(await play.events.until(ended)).toMatchObject({
      outcome: "failed",
      failure: { kind: "no_answer", step: "turn/start" },
    });
    // Codex never had the turn, so it never shows as started.
    expect(play.events.of("turn_started")).toEqual([]);
  });

  it("starts a new conversation when the one to resume is gone, and says so", async () => {
    const play = playCodex("resume_gone", { holdAt: ["thread/started"] });
    await play.open({ resumeSessionId: "019a0000-0000-7000-8000-00000000dead" });
    expect(play.events.list[0]).toEqual({
      type: "session",
      status: "ready",
      agentSessionId: "019a0000-0000-7000-8000-000000000005",
      conversationGone: true,
      model: "gpt-6-luna",
    });
    play.player.release("thread/started");
    await play.events.until(closed);
    play.player.finish();
  });

  it("answers a request it cannot handle with an error, and drops a notification it cannot read", async () => {
    // Deliberately malformed frames, so written here and not as a recording.
    const threadId = "019a0000-0000-7000-8000-000000000007";
    const handshake = playCodex("simple").recording.entries.slice(0, 3);
    const lines = [
      {
        type: "transcript_start",
        provider: "codex",
        protocol: "codex.app-server",
        version: "0.171.0",
        scenario: "malformed",
      },
      ...handshake,
      {
        type: "expect_outbound",
        frame: {
          id: 2,
          method: "thread/start",
          params: {
            config: {
              "tools.update_plan.enabled": true,
              mcp_optional_startup_grace_ms: 10000,
              "features.concurrent_reasoning_summaries": true,
            },
            cwd: "<workspace>",
          },
        },
      },
      { type: "emit_inbound", frame: { id: 2, result: { thread: { id: threadId } } } },
      {
        type: "expect_outbound",
        frame: {
          id: 3,
          method: "turn/start",
          params: {
            threadId,
            input: [{ type: "text", text: "Go.", text_elements: [] }],
            cwd: "<workspace>",
            approvalPolicy: "never",
            sandboxPolicy: { type: "dangerFullAccess" },
            approvalsReviewer: "user",
            summary: "auto",
          },
        },
      },
      { type: "emit_inbound", frame: { id: 3, result: { turn: { id: "t" } } } },
      {
        type: "emit_inbound",
        frame: { method: "turn/started", params: { threadId, turn: { id: "t" } } },
      },
      {
        type: "emit_inbound",
        frame: { method: "item/started", params: { threadId, turnId: "t" } },
      },
      {
        type: "emit_inbound",
        frame: { method: "item/tool/requestUserInput", id: 0, params: { threadId, turnId: "t" } },
      },
      {
        type: "expect_outbound",
        frame: {
          id: 0,
          error: { code: -32603, message: "could not handle item/tool/requestUserInput" },
        },
      },
      {
        type: "emit_inbound",
        frame: {
          method: "turn/completed",
          params: { threadId, turn: { id: "t", status: "completed", error: null } },
        },
      },
    ];
    const player = playRecording(
      parseRecording(lines.map((line) => JSON.stringify(line)).join("\n")),
      {
        normalize,
      },
    );
    const adapter = new CodexAdapter({
      version: "1.2.3",
      clock: heldClock().clock,
      start: () => ({ transport: player.transport, stop() {} }),
    });
    const session = (await adapter.openSession({
      cwd: "<workspace>",
      instructions: "",
      env: {},
    })) as CodexSession;
    const events: AgentEvent[] = [];
    session.subscribe((event) => events.push(event));
    const done = new Promise<void>((resolve) =>
      session.subscribe((event) => ended(event) && resolve()),
    );
    await session.startTurn(turn("Go."));
    await done;
    player.finish();
    expect(events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "finished" });
    expect(session.dropped).toBe(1);
  });
});

describe("the Codex adapter's secrets", () => {
  it("hides every secret it is given, even one split across two streamed pieces", async () => {
    const play = playCodex("secrets_in_output");
    const session = await play.open({ secrets: ["sk-test-1234", "pin-42"] });
    await session.startTurn(turn("Show the key."));
    await play.events.until(ended);
    const messages = play.events.of("message");
    expect(messages.map((message: MessageEvent) => message.text)).toEqual([
      "",
      "The key is ",
      "The key is [hidden], and [hidden].",
      "The key is [hidden], and [hidden].",
    ]);
    expect(play.events.of("work_item").at(-1)?.detail).toBe("first line\n[hidden]");
    const shown = JSON.stringify(play.events.list);
    for (const part of ["sk-te", "st-1234", "pin-42"]) expect(shown).not.toContain(part);
    expect(openAtTurnEnd(play.events.list)).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
  });

  it("refuses a NUL byte in the environment, naming the variable and not its value", async () => {
    let started = 0;
    const adapter = new CodexAdapter({ version: "1.2.3", start: () => (started++, expect.fail()) });
    await expect(
      adapter.openSession({ cwd: "/", instructions: "", env: { BAD: "value\0secret" } }),
    ).rejects.toThrow(/^the environment variable BAD holds a NUL byte$/);
    expect(started).toBe(0);
  });

  it("hides secrets in an error the program's start throws", async () => {
    const token = "tok-spawn-secret";
    const adapter = new CodexAdapter({
      version: "1.2.3",
      start: () => {
        throw new Error(`spawn failed with ${token} in its environment`);
      },
    });
    const opening = adapter.openSession({
      cwd: "/",
      instructions: "",
      env: {},
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: token },
    });
    await expect(opening).rejects.toThrow(
      "Codex could not be started: spawn failed with [hidden] in its environment",
    );
  });
});

describe("what the recordings' comparison leaves out", () => {
  it("builds each such field as this client means it", async () => {
    const simple = playCodex("simple");
    const session = await simple.open();
    await session.startTurn(turn(recordedText(simple.recording, "turn/start")));
    await simple.events.until(closed);
    const sent = (method: string) => simple.sent.find((frame) => frame.method === method)?.params;
    expect(sent("initialize")).toEqual({
      clientInfo: { name: "Clawtrate", title: "Clawtrate", version: "1.2.3" },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: ["turn/diff/updated"],
      },
    });
    const start = sent("turn/start")!;
    expect(start).not.toHaveProperty("collaborationMode");
    expect(start.serviceTier).toBe("default");
    expect(start.input).toEqual([
      { type: "text", text: recordedText(simple.recording, "turn/start"), text_elements: [] },
    ]);
    expect(sent("thread/start")).not.toHaveProperty("developerInstructions");

    const steering = playCodex("message_steering");
    const steered = await steering.open();
    await steered.startTurn(turn(recordedText(steering.recording, "turn/start")));
    const steerText = recordedText(steering.recording, "turn/steer");
    await steered.steerTurn({ text: steerText });
    const steer = steering.sent.find((frame) => frame.method === "turn/steer")?.params;
    expect(steer).toEqual({
      threadId: "01a0d5ed-65ea-7d42-b8e9-d06f045cfa86",
      clientUserMessageId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      input: [{ type: "text", text: steerText, text_elements: [] }],
      expectedTurnId: "01a0d5ed-670e-7032-9a87-707c736491a6",
    });
  });
});
