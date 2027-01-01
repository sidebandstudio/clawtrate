import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  CodexAdapter,
  parseRecording,
  type AgentEvent,
  type RequestEvent,
} from "../../src/index.ts";
import { CODEX_HOME_VARIABLE, TOOL_SERVER_TOKEN_VARIABLE } from "../../src/codex/launch.ts";
import { turnInput } from "../../src/codex/items.ts";
import { OWN_SETTING_WARNING } from "../../src/codex/notifications.ts";
import { FILES_ARE_YOURS } from "../../src/files.ts";
import { loadRecording, readRecording } from "../recordings.ts";
import { HEADERS, pictureCases } from "../pictures.ts";
import { closed, ended, normalize, openAtTurnEnd, playCodex, recordedText } from "./replay.ts";
import { HOOK_SERVER_TOKEN_VARIABLE } from "../../src/codex/hook-server.ts";

const turn = (text: string) => ({ turnId: "turn-1", text, files: [] });
type Frame = Record<string, unknown>;
const asked = (event: AgentEvent): event is RequestEvent =>
  event.type === "request" && event.status === "open";

describe("the Codex adapter", () => {
  it.each([
    ["simple", "initialize", "thread/start"],
    ["resume_gone", "initialize", "thread/resume"],
    ["resume_gone", "thread/resume", "thread/start"],
  ] as const)(
    "#2531: %s sends no %s follow-up (%s) after leaving",
    async (scenario, hold, method) => {
      const play = playCodex(scenario, { holdAt: [hold] });
      let left = false;
      const opening = play.open({
        ...(scenario === "simple"
          ? {}
          : { resumeSessionId: "019a0000-0000-7000-8000-00000000dead" }),
        beforeActing: () => {
          if (left) throw new Error("Left");
        },
      });
      await play.player.reached(hold);
      left = true;
      play.player.release(hold);
      await expect(opening).rejects.toThrow("Left");
      expect(play.sent.some((frame) => frame.method === method)).toBe(false);
      expect(play.stops()).toBe(1);
    },
  );

  it("#2531: Codex sends no approval after switch-off", async () => {
    const play = playCodex("tool_call_read_only_on_request");
    let off = false;
    const session = await play.open({
      permissionMode: "ask",
      beforeActing: () => {
        if (off) throw new Error("Off");
      },
    });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const request = (await play.events.until(asked)) as RequestEvent;
    off = true;
    await expect(
      session.respond({ requestId: request.id, answer: { optionId: "accept" } }),
    ).rejects.toThrow("Off");
    expect(play.sent.some((frame) => "result" in frame)).toBe(false);
    await session.close();
  });

  it("plays a simple turn and reports Codex's own session id", async () => {
    const play = playCodex("simple");
    const session = await play.open({ instructions: "Answer briefly." });
    const threadId = "01a0d5eb-f0c0-7481-a417-5e8871805cbc";
    // With the model Codex said it started the conversation on; it said no effort or tier.
    expect(play.events.list[0]).toEqual({
      type: "session",
      status: "ready",
      agentSessionId: threadId,
      model: "gpt-6-luna",
    });
    expect(play.sent.find((frame) => frame.method === "thread/start")?.params).toMatchObject({
      developerInstructions: "Answer briefly.",
    });

    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    expect(await play.events.until(ended)).toEqual({
      type: "turn_ended",
      turnId: "turn-1",
      outcome: "finished",
    });
    expect(play.events.of("message").at(-1)).toMatchObject({
      text: "fixture simple ok",
      streaming: false,
      phase: "final_answer",
    });
    await play.events.until(closed);
    play.player.finish();
    expect(openAtTurnEnd(play.events.list)).toEqual([]);
  });

  it("starts a conversation with the start text and puts a turn's note ahead of the person's words", async () => {
    const note = "<clawtrate-note>\nToday is Monday, December 7, 2026.\n</clawtrate-note>";
    // Compared with the recording as the person's words alone; what was sent is checked below.
    const withoutNote = (frame: unknown): unknown => {
      const copy = normalize(frame) as { method?: string; params?: { input?: { text: string }[] } };
      const first = copy.method === "turn/start" ? copy.params?.input?.[0] : undefined;
      if (first?.text.startsWith(`${note}\n\n`)) first.text = first.text.slice(note.length + 2);
      return copy;
    };
    const play = playCodex("simple", { normalize: withoutNote });
    const session = await play.open({ instructions: "You are Ada, a bot in Clawtrate." });
    const text = recordedText(play.recording, "turn/start");
    await session.startTurn({ ...turn(text), context: note });
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    expect(play.sent.find((frame) => frame.method === "thread/start")?.params).toMatchObject({
      developerInstructions: "You are Ada, a bot in Clawtrate.",
    });
    const started = play.sent.find((frame) => frame.method === "turn/start")?.params;
    expect(started?.input).toEqual([
      { type: "text", text: `${note}\n\n${text}`, text_elements: [] },
    ]);
    expect(JSON.stringify(play.events.list)).not.toContain("clawtrate-note");
  });

  it("asks before a command and passes the answer through", async () => {
    const play = playCodex("tool_call_read_only_on_request");
    const session = await play.open({ permissionMode: "ask" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const request = (await play.events.until(asked)) as RequestEvent;
    expect(request.kind).toBe("approval");
    expect(request.options.map((option) => option.id)).toEqual([
      "accept",
      "acceptForSession",
      "decline",
      "cancel",
    ]);
    await session.respond({ requestId: request.id, answer: { optionId: "accept" } });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    expect(play.events.of("work_item").at(-1)).toMatchObject({
      kind: "command",
      status: "completed",
    });
    await play.events.until(closed);
    play.player.finish();
    expect(openAtTurnEnd(play.events.list)).toEqual([]);
  });

  it("sends a stop asked before the turn started only once Codex says it started", async () => {
    // This recording ran in a sandbox mode this adapter does not offer (workspace write, never
    // ask), so its turn/start's approvalPolicy and sandboxPolicy are left out of the comparison.
    const withoutPolicy = (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: Record<string, unknown> };
      if (copy.method === "turn/start") {
        delete copy.params!.approvalPolicy;
        delete copy.params!.sandboxPolicy;
      }
      return copy;
    };
    const play = playCodex("turn_interrupt", {
      holdAt: ["turn/started"],
      normalize: withoutPolicy,
    });
    const session = await play.open();
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    await play.player.reached("turn/started");
    // Settled only once Codex took it.
    const stopping = session.interruptTurn();
    expect(play.sent.map((frame) => frame.method)).not.toContain("turn/interrupt");
    play.player.release("turn/started");
    await stopping;
    expect(await play.events.until(ended)).toMatchObject({ outcome: "stopped" });
    expect(play.sent.at(-1)?.method).toBe("turn/interrupt");
    // What the comparison left out, as this adapter sent it: the default mode's policies.
    expect(play.sent.find((frame) => frame.method === "turn/start")?.params).toMatchObject({
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    await play.events.until(closed);
    play.player.finish();
  });

  it("#2531: says so when Codex refuses a stop asked before the turn started", async () => {
    const [before] = readRecording("turn_interrupt/codex_transcript.ndjson").split(
      '{"id":7,"result":{}}',
    );
    // Codex goes on with the turn: nothing after its refusal says the turn ended.
    const refused = `${before}{"id":7,"error":{"code":-32600,"message":"no turn to interrupt"}}}\n`;
    const withoutPolicy = (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: Record<string, unknown> };
      if (copy.method === "turn/start") {
        delete copy.params!.approvalPolicy;
        delete copy.params!.sandboxPolicy;
      }
      return copy;
    };
    const play = playCodex(parseRecording(refused), {
      holdAt: ["turn/started"],
      normalize: withoutPolicy,
    });
    const session = await play.open();
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    await play.player.reached("turn/started");
    const stopping = session.interruptTurn();
    const failed = expect(stopping).rejects.toThrow();
    play.player.release("turn/started");
    await failed;
  });

  it("steers a running turn", async () => {
    const play = playCodex("message_steering");
    const session = await play.open();
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    await session.steerTurn({ text: recordedText(play.recording, "turn/steer") });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    const finals = play.events.of("message").filter((message) => !message.streaming);
    expect(finals.map((message) => message.text)).toEqual([
      "steering fixture initial response",
      "steering fixture observed",
    ]);
    await play.events.until(closed);
    play.player.finish();
  });

  it("answers Codex's question, proven only against a plan-mode turn it did not cause", async () => {
    // The one recording with a question comes from a turn in Codex's plan mode, which this adapter
    // never starts (the protocol at rust-v0.171.0 has no field for it). So this shows the question
    // and its answer handled as Codex sends them; it does not show Codex asking outside plan mode.
    const withoutPlanMode = (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: Record<string, unknown> };
      if (copy.method === "turn/start") delete copy.params!.collaborationMode;
      return copy;
    };
    const play = playCodex("plan_questions", { normalize: withoutPlanMode });
    const session = await play.open({ permissionMode: "read-only" });
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    const question = (await play.events.until(asked)) as RequestEvent;
    expect(question).toMatchObject({
      kind: "question",
      prompt: "Should this fixture prefer strict schemas or UI flexibility?",
    });
    expect(question.options.map((option) => option.label)).toEqual([
      "Strict schemas (Recommended)",
      "UI flexibility",
      "Skip",
    ]);
    const given = await session.respond({
      requestId: question.id,
      answer: { optionId: question.options[0]!.id },
    });
    expect(given).toEqual([question.id]);
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    await play.events.until(closed);
    play.player.finish();
  });

  it("resumes a conversation by Codex's session id in a new process", async () => {
    const play = playCodex("provider_thread_resume");
    const first = await play.open({ instructions: "Answer briefly." });
    const { agentSessionId } = play.events.list[0] as { agentSessionId: string };
    await first.startTurn(turn(recordedText(play.recording, "turn/start", 1)));
    await play.events.until(closed);

    const second = await play.open({ resumeSessionId: agentSessionId, instructions: "Again." });
    expect(play.launches).toHaveLength(2);
    expect(play.sent.find((frame) => frame.method === "thread/resume")?.params).toMatchObject({
      threadId: agentSessionId,
      developerInstructions: "Again.",
    });
    await second.startTurn({
      ...turn(recordedText(play.recording, "turn/start", 2)),
      turnId: "turn-2",
    });
    expect(
      await play.events.until((event) => ended(event) && event.turnId === "turn-2"),
    ).toMatchObject({
      outcome: "finished",
    });
    // The second process ends too.
    await play.events.until(
      (event) => closed(event) && play.events.list.filter(closed).length === 2,
    );
    play.player.finish();
  });

  it("declines a file change", async () => {
    // Hand-made: no recording has a declined file change.
    const play = playCodex("file_change_declined");
    const session = await play.open({ permissionMode: "ask" });
    await session.startTurn(turn("Write hello to notes.txt."));
    const request = (await play.events.until(asked)) as RequestEvent;
    await session.respond({ requestId: request.id, answer: { optionId: "decline" } });
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    // The declined change still names its file, marked as not applied.
    expect(play.events.of("work_item").at(-1)).toMatchObject({
      kind: "file_change",
      status: "failed",
      changes: [{ path: "<workspace>/notes.txt", kind: "made", applied: false }],
    });
    expect(play.events.of("request").at(-1)).toMatchObject({ status: "answered" });
    await play.events.until(closed);
    play.player.finish();
  });

  it("F-721: a file change's approval names the files its item is changing", async () => {
    const play = playCodex("file_change_declined");
    const session = await play.open({ permissionMode: "ask" });
    await session.startTurn(turn("Write hello to notes.txt."));
    const request = (await play.events.until(asked)) as RequestEvent;
    expect(request.action).toEqual({
      kind: "file_change",
      paths: [expect.stringMatching(/\/notes\.txt$/)],
    });
    await session.respond({ requestId: request.id, answer: { optionId: "decline" } });
    await play.events.until(closed);
    play.player.finish();
  });

  it("reports each file a patch made, changed, removed or moved, one outside the folder too", async () => {
    // Hand-made: no recording has a patch that does all of these.
    const play = playCodex("file_changes");
    const session = await play.open();
    await session.startTurn(turn("Tidy the notes."));
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    const items = play.events.of("work_item");
    expect(items.map((item) => item.status)).toEqual(["running", "completed"]);
    expect(items.at(-1)).toMatchObject({
      kind: "file_change",
      changes: [
        { path: "<workspace>/notes.txt", kind: "made" },
        { path: "<workspace>/plan.md", kind: "changed" },
        { path: "<workspace>/old.txt", kind: "removed" },
        { path: "<workspace>/draft.md", kind: "removed" },
        { path: "<workspace>/final.md", kind: "made" },
        { path: "/elsewhere/outside.txt", kind: "changed" },
      ],
    });
    await play.events.until(closed);
    play.player.finish();
  });

  it("ends a turn on a usage limit with its reset time, and settles what it left open", async () => {
    // Hand-made: no recording has a usage limit.
    const play = playCodex("usage_limit");
    const session = await play.open();
    await session.startTurn(turn("Summarise the notes."));
    expect(await play.events.until(ended)).toEqual({
      type: "turn_ended",
      turnId: "turn-1",
      outcome: "failed",
      failure: {
        kind: "usage_limit",
        resetsAt: new Date(1790310000 * 1000).toISOString(),
        message: "You've hit your usage limit.",
      },
    });
    expect(play.events.of("message").at(-1)).toMatchObject({ text: "Reading", streaming: false });
    expect(openAtTurnEnd(play.events.list)).toEqual([]);
    await play.events.until(closed);
    play.player.finish();
  });

  /** The simple recording with `frames` of its conversation put in before the `nth` `label`. */
  async function withFrames(label: string, nth: number, frames: [method: string, params: Frame][]) {
    const original = loadRecording("simple/codex_transcript.ndjson");
    const ids = {
      threadId: "01a0d5eb-f0c0-7481-a417-5e8871805cbc",
      turnId: "01a0d5eb-f176-71d0-8e1c-a459700443de",
    };
    let seen = 0;
    const entries = original.entries.flatMap((each) => {
      if (each.type !== "emit_inbound" || each.label !== label || ++seen !== nth) return [each];
      const put = frames.map(([method, params]) => ({
        type: "emit_inbound" as const,
        label: "put in",
        frame: { method, params: { ...ids, ...params } },
      }));
      return [...put, each];
    });
    const play = playCodex({ ...original, entries });
    const session = await play.open();
    await session.startTurn(turn(recordedText(play.recording, "turn/start")));
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    return play.events;
  }

  /** Codex's word that it asks its model again, as its source writes it at rust-v0.171.0. */
  const retry = (message: string, codexErrorInfo: unknown, more: Frame = {}): [string, Frame] => [
    "error",
    {
      error: { message, codexErrorInfo, additionalDetails: "The words.", misalignment: null },
      willRetry: true,
      ...more,
    },
  ];

  it("#8970: says each time Codex asks its model again, and that it is over before the answer", async () => {
    const compacting = { item: { type: "contextCompaction", id: "c1" } };
    // The second `item/started` is the answer's own; the first is the person's message.
    const events = await withFrames("item/started", 2, [
      retry("Reconnecting... 1/5", { httpConnectionFailed: { httpStatusCode: null } }),
      retry("Reconnecting... 2/5", { responseStreamConnectionFailed: { httpStatusCode: 429 } }),
      retry("Reconnecting... 3/5", "serverOverloaded"),
      retry("Reconnecting... 4/5", "other"),
      // Not an answer of its model's.
      ["item/started", compacting],
      // A helper's, and one that gives no numbers.
      retry("Reconnecting... 1/5", "other", { threadId: "helper" }),
      retry("Reconnecting... waiting for network", "other"),
    ]);
    expect(events.of("trying_again")).toEqual(
      [
        { attempt: 1, of: 5, reason: "connection" },
        { attempt: 2, of: 5, reason: "rate_limit" },
        { attempt: 3, of: 5, reason: "busy" },
        { attempt: 4, of: 5 },
        null,
      ].map((trying) => ({ type: "trying_again", turnId: "turn-1", trying })),
    );
    const types = events.list.map(({ type }) => type);
    expect(types.lastIndexOf("trying_again")).toBeLessThan(types.indexOf("message"));
    expect(events.of("turn_ended")).toMatchObject([{ outcome: "finished" }]);
  });

  it("#8970: a retry while Codex shortens the conversation is over once it has", async () => {
    const item = { type: "contextCompaction", id: "c1" };
    const events = await withFrames("item/started", 2, [
      ["item/started", { item }],
      retry("Reconnecting... 2/5", "other"),
      ["item/completed", { item, turnId: "an-earlier-turn" }],
      ["item/completed", { item }],
      retry("Reconnecting... 1/5", "other"),
    ]);
    expect(events.of("trying_again").map(({ trying }) => trying?.attempt ?? null)).toEqual([
      2,
      null,
      1,
      null,
    ]);
  });

  it("#8971: says that Codex shortened the conversation, with its id", async () => {
    const item = { type: "contextCompaction", id: "c1" };
    const events = await withFrames("item/started", 2, [
      ["item/started", { item }],
      ["item/completed", { item }],
      // A helper's own conversation.
      ["item/completed", { item, threadId: "helper" }],
    ]);
    const agentSessionId = "01a0d5eb-f0c0-7481-a417-5e8871805cbc";
    expect(events.of("session").filter(({ status }) => status === "ready")).toMatchObject([
      { agentSessionId },
      { agentSessionId, compacted: true },
    ]);
  });

  it("reports the limits Codex sends, and nothing again while they stay the same", async () => {
    // Hand-made: the update comes during the turn that then fails on the limit.
    const play = playCodex("usage_limit");
    const session = await play.open();
    await session.startTurn(turn("Summarise the notes."));
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    expect(play.events.of("limits")).toEqual([
      {
        type: "limits",
        limits: {
          windows: [
            {
              id: "primary",
              usedPercent: 100,
              resetsAt: new Date(1790310000 * 1000).toISOString(),
              windowMinutes: 300,
            },
            {
              id: "secondary",
              usedPercent: 41,
              resetsAt: new Date(1790900000 * 1000).toISOString(),
              windowMinutes: 10080,
            },
          ],
          plan: "plus",
        },
      },
    ]);
  });

  it.each([
    ["OpenAI's", "openai", "not_signed_in"],
    ["the person's own provider's", "my-proxy", "other"],
    ["one Codex doesn't name", undefined, "other"],
  ])(
    "#8974: a 401 of %s counts as signed out only where signing in can help",
    async (_whose, modelProvider, kind) => {
      const original = loadRecording("usage_limit/codex_transcript.ndjson");
      const message = "unexpected status 401 Unauthorized: No such key";
      const error = {
        message,
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
        additionalDetails: null,
        misalignment: null,
      };
      const entries = original.entries.map((each) => {
        if (each.type !== "emit_inbound") return each;
        const frame = structuredClone(each.frame) as { params?: Frame; result?: Frame };
        if (each.label === "thread/start") frame.result!.modelProvider = modelProvider;
        if (each.label === "error") frame.params!.error = error;
        if (each.label === "turn/completed") (frame.params!.turn as Frame).error = error;
        return { ...each, frame };
      });
      const play = playCodex({ ...original, entries });
      const session = await play.open();
      await session.startTurn(turn("Summarise the notes."));
      expect(await play.events.until(ended)).toMatchObject({ failure: { kind, message } });
      await play.events.until(closed);
      play.player.finish();
    },
  );

  it("#3609: Codex quotas keep distinct windows both at open and during a turn", async () => {
    const original = loadRecording("limits_at_open/codex_transcript.ndjson");
    const limitId = "other-quota";
    const update = (usedPercent: number) => ({
      type: "emit_inbound" as const,
      frame: {
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            limitId,
            limitName: "Private label",
            primary: { usedPercent, windowDurationMins: 300, resetsAt: 1790308000 },
            secondary: null,
            planType: null,
          },
        },
      },
    });
    let updates = 0;
    const entries = original.entries.flatMap((each) => {
      if (each.type !== "emit_inbound" || each.label !== "account/rateLimits/updated")
        return [each];
      return ++updates <= 2 ? [each, update(5 * updates)] : [each];
    });
    const play = playCodex({ ...original, entries });
    const session = await play.open();
    await session.startTurn(turn("Say hi."));
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    const reports = play.events.of("limits").map((event) => event.limits);
    expect(reports).toHaveLength(3);
    const opening = reports[0]!.windows;
    expect(opening).toHaveLength(3);
    expect(opening).toContainEqual(expect.objectContaining({ id: "primary", usedPercent: 20 }));
    expect(opening).toContainEqual(expect.objectContaining({ id: "secondary", usedPercent: 40 }));
    const other = opening.find((window) => window.usedPercent === 5)!;
    expect(other.id).toMatch(/^[a-z0-9_]{1,64}$/);
    expect(other.id).not.toBe("primary");
    expect(other.id).not.toBe("secondary");
    expect(reports[1]?.windows).toMatchObject([{ id: "primary", usedPercent: 30 }]);
    expect(reports[2]?.windows).toMatchObject([{ id: other.id, usedPercent: 10 }]);
    expect(JSON.stringify(reports)).not.toContain(limitId);
    expect(JSON.stringify(reports)).not.toContain("Private label");
  });

  it("#3891: a usage limit keeps its reset time when another quota reports after it", async () => {
    const original = loadRecording("usage_limit/codex_transcript.ndjson");
    const other = {
      type: "emit_inbound" as const,
      frame: {
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            limitId: "other-quota",
            limitName: null,
            normalModelSlug: null,
            primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 1790308000 },
            secondary: null,
            credits: null,
            individualLimit: null,
            spendControlReached: null,
            planType: null,
            rateLimitReachedType: null,
          },
        },
      },
    };
    const entries = original.entries.flatMap((each) =>
      each.type === "emit_inbound" && each.label === "account/rateLimits/updated"
        ? [each, other]
        : [each],
    );
    const play = playCodex({ ...original, entries });
    const session = await play.open();
    await session.startTurn(turn("Summarise the notes."));
    expect(await play.events.until(ended)).toMatchObject({
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt: new Date(1790310000 * 1000).toISOString() },
    });
  });

  it("gives limits sent while opening to its listener, then each update as sent, none empty", async () => {
    // Hand-made: the first update arrives before the conversation is started.
    const play = playCodex("limits_at_open");
    const session = await play.open();
    await session.startTurn(turn("Say hi."));
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    const fiveHour = (usedPercent: number) => ({
      id: "primary",
      usedPercent,
      resetsAt: new Date(1790310000 * 1000).toISOString(),
      windowMinutes: 300,
    });
    const weekly = {
      id: "secondary",
      usedPercent: 40,
      resetsAt: new Date(1790900000 * 1000).toISOString(),
      windowMinutes: 10080,
    };
    expect(play.events.of("limits")).toEqual([
      { type: "limits", limits: { windows: [fiveHour(20), weekly], plan: "plus" } },
      { type: "limits", limits: { windows: [fiveHour(30)] } },
    ]);
  });

  it("passes on Codex's warnings and a tool server that failed to start, nothing for one that started", async () => {
    // Hand-made from what Codex sends: the vendored protocol has no type for either notification.
    const play = playCodex("program_notices", {}, undefined, { own: ["docs"] });
    const session = await play.open();
    await session.startTurn(turn("Say hi."));
    await play.events.until(ended);
    await play.events.until(closed);
    play.player.finish();
    // Said while the conversation started, before anyone listened. The warning about the
    // feature the adapter's own setting turns on is not passed on; the other is.
    expect(play.events.of("notice")).toEqual([
      {
        type: "notice",
        notice: {
          kind: "warning",
          text: "The model in /srv/person/settings/config.toml is not offered; using the default.",
        },
      },
      { type: "notice", notice: { kind: "tool_server_failed", name: "docs" } },
    ]);
    // The recording holds both.
    const warnings = play.recording.entries.flatMap((entry) => {
      const frame = "frame" in entry ? (entry.frame as { method?: string; params?: unknown }) : {};
      const said = frame.params as { message?: string } | undefined;
      return frame.method === "warning" ? [said?.message ?? ""] : [];
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.startsWith(OWN_SETTING_WARNING)).toBe(true);
    // #3548, #4320: each tool server of this conversation, once, as a rule names it: the person's
    // own, which a rule can turn off, apart from the rest.
    expect(play.events.of("tools").at(-1)).toEqual({
      type: "tools",
      tools: ["mcp__docs"],
      unheld: ["mcp__clawtrate"],
    });
  });

  it("starts Codex with its home set to the session's, on top of the environment as given", async () => {
    const play = playCodex("simple");
    const home = "/tmp/codex-adapter-test-home";
    await play.open({ env: { PATH: "/usr/bin", [CODEX_HOME_VARIABLE]: "/elsewhere" }, home });
    expect(play.launches[0]!.env).toEqual({ PATH: "/usr/bin", [CODEX_HOME_VARIABLE]: home });

    const without = playCodex("simple");
    await without.open({ env: { PATH: "/usr/bin" } });
    expect(without.launches[0]!.env).toEqual({ PATH: "/usr/bin" });
  });

  it("ends the turn when the process ends, settles it, and never shows the tool server's token", async () => {
    // Hand-made: no recording has the process ending mid-turn. Its command names the token.
    const token = "tok-hand-made-secret";
    const play = playCodex("process_ended");
    const session = await play.open({
      permissionMode: "ask",
      env: { PATH: "/usr/bin" },
      toolServer: { url: "http://127.0.0.1:4100/mcp", bearerToken: token },
    });
    await session.startTurn(turn("Check the tool server answers."));
    expect(await play.events.until(ended)).toMatchObject({
      outcome: "failed",
      failure: { kind: "process_ended" },
    });
    await play.events.until(closed);
    play.player.finish();

    expect(openAtTurnEnd(play.events.list)).toEqual([]);
    expect(play.events.of("work_item").at(-1)).toMatchObject({ status: "interrupted" });
    expect(play.events.of("request").at(-1)).toMatchObject({ status: "dismissed" });
    expect(play.events.of("work_item")[0]!.title).toContain("Bearer [hidden]");
    expect(play.events.of("work_item")[0]!.input).toMatchObject({
      command: expect.stringContaining("Bearer [hidden]"),
      cwd: expect.any(String),
    });
    expect(JSON.stringify(play.events.list)).not.toContain(token);

    const [launch] = play.launches;
    // #5080: what our own hook adds comes first (`asks-first.test.ts`).
    const { [HOOK_SERVER_TOKEN_VARIABLE]: _token, ...env } = launch!.env;
    const engines = launch!.args.findIndex((arg) => arg.startsWith("mcp_servers.clawtrate."));
    const args = ["app-server", ...launch!.args.slice(engines - 1)];
    expect({ ...launch, args, env }).toEqual({
      command: "codex",
      args: [
        "app-server",
        "-c",
        'mcp_servers.clawtrate.url="http://127.0.0.1:4100/mcp"',
        "-c",
        `mcp_servers.clawtrate.bearer_token_env_var="${TOOL_SERVER_TOKEN_VARIABLE}"`,
        // #4255: a call that waits for a person outlasts Codex's own limit of five minutes.
        "-c",
        "mcp_servers.clawtrate.tool_timeout_sec=86400",
        "-c",
        `shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`,
        // Asking: every approval of a tool call comes as an elicitation naming its server.
        "-c",
        "features.tool_call_mcp_elicitation=true",
        "-c",
        'projects={"<workspace>"={trust_level="untrusted"}}',
        "-c",
        "project_root_markers=[]",
      ],
      cwd: "<workspace>",
      env: { PATH: "/usr/bin", [TOOL_SERVER_TOKEN_VARIABLE]: token },
    });
  });

  it("#4211: an approval names the command it waits on, by its item's id", async () => {
    const play = playCodex("process_ended");
    const session = await play.open({ permissionMode: "ask" });
    await session.startTurn(turn("Check the tool server answers."));
    const request = (await play.events.until(asked)) as RequestEvent;
    const [command] = play.events.of("work_item");
    expect(command).toMatchObject({ kind: "command", status: "running" });
    expect(request.itemId).toBe(command!.id);
    await play.events.until(closed);
    play.player.finish();
  });

  it("stops the turn and the process when the session closes mid-turn", async () => {
    const play = playCodex("process_ended", { holdAt: ["item/commandExecution/requestApproval"] });
    const session = await play.open({ permissionMode: "ask" });
    await session.startTurn(turn("Check the tool server answers."));
    await play.player.reached("item/commandExecution/requestApproval");
    await session.close();
    expect(play.events.list.slice(-2)).toEqual([
      { type: "turn_ended", turnId: "turn-1", outcome: "stopped" },
      {
        type: "session",
        status: "closed",
        agentSessionId: "019a0000-0000-7000-8000-000000000003",
        model: "gpt-6-luna",
      },
    ]);
    expect(openAtTurnEnd(play.events.list)).toEqual([]);
    expect(play.stops()).toBe(1);
  });

  it("#2531: lists no tool servers, and starts nothing, for a session that may not act", async () => {
    const started: unknown[] = [];
    const adapter = new CodexAdapter({
      version: "1.2.3",
      startProgram: (call) => {
        started.push(call);
        return { ended: Promise.resolve({ code: 0, stdout: "[]" }), stop: () => {} };
      },
      start: () => expect.fail("started"),
    });
    const opening = adapter.openSession({
      cwd: "/",
      instructions: "",
      env: {},
      // A rule about a tool server has Codex's list read before its program starts.
      rules: { deny: ["mcp__github"] },
      beforeActing: () => {
        throw new Error("Not here now.");
      },
    });
    await expect(opening).rejects.toThrow("Not here now.");
    expect(started).toEqual([]);
  });

  it("offers only the permission modes Codex enforces", async () => {
    const adapter = new CodexAdapter({ version: "1.2.3", start: () => expect.fail("started") });
    expect(adapter.capabilities()).toEqual({
      canSteer: true,
      canResumeAfterRestart: true,
      permissionModes: ["read-only", "ask", "full-access"],
      hasSpeedOption: true,
      engineReceipts: true,
    });
    await expect(
      adapter.openSession({ cwd: "/", instructions: "", env: {}, permissionMode: "auto-edit" }),
    ).rejects.toThrow('Codex does not offer the permission mode "auto-edit"');
  });

  describe("a person's files", () => {
    // Made-up bytes in a folder of this test's own.
    const folder = mkdtempSync(join(tmpdir(), "codex-files-test-"));
    afterAll(() => rmSync(folder, { recursive: true, force: true }));
    const write = (name: string, bytes: Buffer) => {
      writeFileSync(join(folder, name), bytes);
      return join(folder, name);
    };
    const picture = { path: write("photo.png", HEADERS.png(640, 480)), mimeType: "image/png" };
    const notes = { path: write("notes.txt", Buffer.from("notes\n")), mimeType: "text/plain" };
    const drawing = {
      path: write("drawing.svg", Buffer.from("<svg/>")),
      mimeType: "image/svg+xml",
    };
    const named = (...files: { path: string }[]) =>
      `<attached-files>${FILES_ARE_YOURS} The person attached: ` +
      files
        .map((file) => `"${file.path.split("/").at(-1)}" at ${JSON.stringify(file.path)}`)
        .join("; ") +
      "</attached-files>";
    const pictureLine = (...names: string[]) =>
      `<attached-files>Pictures in order: ${names.map((name) => JSON.stringify(name)).join(", ")}</attached-files>`;
    const line = `${named(notes, drawing)}\n\n${pictureLine("photo.png")}`;
    /** Compared with the recording as the person's words alone; what was sent is checked after. */
    const asRecorded = (method: string) => (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: { input?: Frame[] } };
      if (copy.method !== method || copy.params?.input === undefined) return copy;
      copy.params.input = copy.params.input
        .filter((item) => item.type === "text")
        .map((item) => ({
          ...item,
          text: String(item.text).replace(/^(?:<attached-files>.*\n\n)+/, ""),
        }));
      return copy;
    };

    it("#9136: Codex gets picture names in order after a command's words", () => {
      const files = ["Kitchen before.png", "Kitchen after.png"].map((name) => ({
        ...picture,
        name,
        path: write(name, HEADERS.png(640, 480)),
      }));
      expect(turnInput({ text: "/compare", command: true, files })).toEqual([
        {
          type: "text",
          text: '/compare\n\n<attached-files>Pictures in order: "Kitchen before.png", "Kitchen after.png"</attached-files>',
          text_elements: [],
        },
        ...files.map(({ path }) => ({ type: "localImage", path })),
      ]);
    });

    it("sends a picture as a picture and names any other file ahead of the words", async () => {
      const play = playCodex("simple", { normalize: asRecorded("turn/start") });
      const session = await play.open();
      const text = recordedText(play.recording, "turn/start");
      await session.startTurn({ ...turn(text), files: [picture, notes, drawing] });
      await play.events.until(ended);
      await play.events.until(closed);
      play.player.finish();
      expect(play.sent.find((frame) => frame.method === "turn/start")?.params?.input).toEqual([
        { type: "text", text: `${line}\n\n${text}`, text_elements: [] },
        { type: "localImage", path: picture.path },
      ]);
    });

    it("names a picture past the size limit or with a cut header by its path", async () => {
      const cases = pictureCases().map((each) => ({ ...each, path: write(each.name, each.bytes) }));
      const play = playCodex("simple", { normalize: asRecorded("turn/start") });
      const session = await play.open();
      const text = recordedText(play.recording, "turn/start");
      await session.startTurn({ ...turn(text), files: cases });
      await play.events.until(ended);
      await play.events.until(closed);
      play.player.finish();
      const others = cases.filter((each) => !each.picture);
      const pictures = cases.filter((each) => each.picture);
      expect(play.sent.find((frame) => frame.method === "turn/start")?.params?.input).toEqual([
        {
          type: "text",
          text: `${named(...others)}\n\n${pictureLine(...pictures.map((each) => each.name))}\n\n${text}`,
          text_elements: [],
        },
        ...pictures.map((each) => ({ type: "localImage", path: each.path })),
      ]);
    });

    it("carries a steer's files into the running turn", async () => {
      const play = playCodex("message_steering", { normalize: asRecorded("turn/steer") });
      const session = await play.open();
      await session.startTurn(turn(recordedText(play.recording, "turn/start")));
      const text = recordedText(play.recording, "turn/steer");
      await session.steerTurn({ text, files: [picture, notes, drawing] });
      expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
      await play.events.until(closed);
      play.player.finish();
      expect(play.sent.find((frame) => frame.method === "turn/steer")?.params?.input).toEqual([
        { type: "text", text: `${line}\n\n${text}`, text_elements: [] },
        { type: "localImage", path: picture.path },
      ]);
    });

    const links = [
      { taskId: "task-1", name: "Plan" },
      { taskId: "task-2", name: "Notes" },
    ];
    const linked =
      "<linked-tasks>The person linked tasks you may read with read_task: " +
      '"Plan" with task_id "task-1"; "Notes" with task_id "task-2"</linked-tasks>';
    /** Compared with the recording as the person's words alone. */
    const wordsOnly = (method: string) => (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: { input?: Frame[] } };
      if (copy.method !== method || copy.params?.input === undefined) return copy;
      copy.params.input = copy.params.input.map((item) => ({
        ...item,
        text: String(item.text).replace(/^(?:<attached-files>.*\n\n)?<linked-tasks>.*\n\n/, ""),
      }));
      return copy;
    };

    /** Compared with the recording as the words alone, with the lines a command has after them. */
    const afterWords = (method: string) => (frame: unknown) => {
      const copy = normalize(frame) as { method?: string; params?: { input?: Frame[] } };
      if (copy.method !== method || copy.params?.input === undefined) return copy;
      copy.params.input = copy.params.input.map((item) => ({
        ...item,
        text: String(item.text).replace(/\n\n<attached-files>[^]*$/, ""),
      }));
      return copy;
    };

    it("names the tasks the person linked after the files and ahead of the words", async () => {
      const play = playCodex("simple", { normalize: wordsOnly("turn/start") });
      const session = await play.open();
      const text = recordedText(play.recording, "turn/start");
      await session.startTurn({ ...turn(text), files: [notes], links });
      await play.events.until(ended);
      await play.events.until(closed);
      play.player.finish();
      expect(play.sent.find((frame) => frame.method === "turn/start")?.params?.input).toEqual([
        { type: "text", text: `${named(notes)}\n\n${linked}\n\n${text}`, text_elements: [] },
      ]);
    });

    it("names a command's files and links after its words, which go first as written", async () => {
      const play = playCodex("simple", { normalize: afterWords("turn/start") });
      const session = await play.open();
      const text = recordedText(play.recording, "turn/start");
      await session.startTurn({ ...turn(text), files: [notes], links, command: true });
      await play.events.until(ended);
      await play.events.until(closed);
      play.player.finish();
      expect(play.sent.find((frame) => frame.method === "turn/start")?.params?.input).toEqual([
        { type: "text", text: `${text}\n\n${named(notes)}\n\n${linked}`, text_elements: [] },
      ]);
    });

    it("carries a steer's links into the running turn", async () => {
      const play = playCodex("message_steering", { normalize: wordsOnly("turn/steer") });
      const session = await play.open();
      await session.startTurn(turn(recordedText(play.recording, "turn/start")));
      const text = recordedText(play.recording, "turn/steer");
      await session.steerTurn({ text, links });
      expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
      await play.events.until(closed);
      play.player.finish();
      expect(play.sent.find((frame) => frame.method === "turn/steer")?.params?.input).toEqual([
        { type: "text", text: `${linked}\n\n${text}`, text_elements: [] },
      ]);
    });
  });
});
