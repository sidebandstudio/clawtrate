// A message the bot took and never answered (#1244, F-616). OpenClaw 2026.11.10 and later end a
// person's turn with no message when the model answers exactly `NO_REPLY`, and a turn can end on
// tool calls alone: the gateway sends a bare `chat` final for the steer's own id when the run
// takes it in, then the run's `chat` final with no message, and history holds no row of the run
// after the steer. Every name and text here is invented.
import { describe, expect, it } from "vitest";
import { agentEvent, grantingGateway, KEY, openTask } from "./client-harness.ts";
import { until } from "./fake-gateway.ts";
import { mapHistory } from "../src/mapping.ts";
import { steersInto, unansweredMessage, isSteerRow, noReplyWords } from "../src/no-reply.ts";
import type { Run } from "../src/runs.ts";
import type { Transcript } from "../src/types.ts";

type Send = { message: string; idempotencyKey: string };
type Row = Record<string, unknown>;

const userRow = (id: string, key: string, content: string): Row => ({
  role: "user",
  content,
  __openclaw: { id, idempotencyKey: key },
});
const callRow = (id: string, runId: string, callId: string, name = "read"): Row => ({
  role: "assistant",
  content: [{ type: "toolCall", id: callId, name, arguments: { path: "photos" } }],
  stopReason: "toolUse",
  __openclaw: { id, runId },
});
const resultRow = (runId: string, callId: string): Row => ({
  role: "toolResult",
  toolCallId: callId,
  content: [{ type: "text", text: "12 files" }],
  __openclaw: { runId },
});
const textRow = (id: string, runId: string, text: string, stopReason = "stop"): Row => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason,
  __openclaw: { id, runId },
});

/**
 * A run that reads a file, a steer sent while it reads, the gateway's bare final for the steer,
 * and the run's end as `end` gives it. The gateway names each run by its message's own key.
 * History then holds `rows(first, steer)`; null sends no steer.
 */
async function steered(
  end: "silent" | "failed" | "stopped" | "running",
  rows: (first: string, steer: string | null) => Row[],
  options: { steer?: boolean } = {},
) {
  const gateway = grantingGateway();
  gateway.handlers["chat.send"] = (params) => ({
    runId: (params as Send).idempotencyKey,
    status: "started",
  });
  let history: Row[] = [];
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  const task = await openTask({ gateway });
  const first = task.client.sendMessage(KEY, "Back up the photos.");
  await until(() => task.transcript().outbox[0]?.status === "sent");
  gateway.emit("agent", agentEvent(first, 1, "lifecycle", { phase: "start" }));
  gateway.emit(
    "agent",
    agentEvent(first, 2, "tool", { phase: "start", name: "read", toolCallId: "call-1", args: {} }),
  );
  await until(() => task.transcript().runs.find((run) => run.id === first)?.state === "running");
  let steer: string | null = null;
  if (options.steer !== false) {
    steer = task.client.sendMessage(KEY, "Only this year's.");
    await until(() => task.transcript().outbox.find((m) => m.id === steer)?.status === "sent");
    // The run takes it in: a bare final under the steer's own id.
    gateway.emit("chat", { runId: steer, sessionKey: KEY, state: "final" });
    await until(() => task.transcript().outbox.find((m) => m.id === steer)?.steer === "joined");
  }
  gateway.emit(
    "agent",
    agentEvent(first, 3, "tool", { phase: "result", name: "read", toolCallId: "call-1" }),
  );
  history = rows(first, steer);
  if (end === "silent") {
    gateway.emit("agent", agentEvent(first, 4, "lifecycle", { phase: "end" }));
    gateway.emit("chat", { runId: first, sessionKey: KEY, state: "final" });
  } else if (end === "failed") {
    gateway.emit("agent", agentEvent(first, 4, "lifecycle", { phase: "error", error: "boom" }));
    gateway.emit("chat", { runId: first, sessionKey: KEY, state: "error", errorMessage: "boom" });
  } else if (end === "stopped") {
    gateway.emit("chat", { runId: first, sessionKey: KEY, state: "aborted", stopReason: "rpc" });
  }
  if (end !== "running") {
    // The end's history read lands: the messages leave the outbox for their rows.
    await until(() => task.transcript().outbox.length === 0);
    await until(() => task.transcript().runs.find((run) => run.id === first)?.endUnread !== true);
  }
  const run = () => task.transcript().runs.find((each) => each.id === first)!;
  return { ...task, first, steer: steer!, run, setHistory: (next: Row[]) => (history = next) };
}

/** The steer's row and the run's rows before it, as history holds them on 2026.11.10. */
const silentRows = (first: string, steer: string | null): Row[] => [
  userRow("u1", first, "Back up the photos."),
  callRow("a1", first, "call-1"),
  resultRow(first, "call-1"),
  ...(steer ? [userRow("u2", steer, "Only this year's.")] : []),
];

/** The same transcript with history's items made from `rows`. */
const withRows = (transcript: Transcript, rows: Row[]): Transcript => ({
  ...transcript,
  items: mapHistory(rows),
});

describe("F-616: a message the bot took and never answered (#1244)", () => {
  it("a steer the run took in, ended with no message: the line stands under the steer", async () => {
    const task = await steered("silent", silentRows);
    const transcript = task.transcript();
    const run = task.run();
    expect(run.state).toBe("completed");
    expect(run.steers).toEqual([task.steer]);
    const steerItem = transcript.items.find((item) => item.idempotencyKey === task.steer)!;
    // History has no row of the run after it, so it does not mark it; the gateway's word does.
    expect(steerItem.steered).toBeUndefined();
    expect(isSteerRow(steerItem, transcript)).toBe(true);
    expect(steersInto(run, transcript).map((item) => item.id)).toEqual([steerItem.id]);
    expect(unansweredMessage(run, transcript)).toBe(steerItem.id);
    expect(noReplyWords("Otto")).toBe("Otto finished without replying.");
    task.client.stop();
  });

  it("the run ends on tool calls alone after the steer: the line stands under the steer", async () => {
    const task = await steered("silent", (first, steer) => [
      ...silentRows(first, steer),
      callRow("a2", first, "call-2", "ls"),
      resultRow(first, "call-2"),
    ]);
    const transcript = task.transcript();
    const steerItem = transcript.items.find((item) => item.idempotencyKey === task.steer)!;
    // A row of the run follows: history marks the steer too.
    expect(steerItem.steered).toBe(true);
    expect(unansweredMessage(task.run(), transcript)).toBe(steerItem.id);
    task.client.stop();
  });

  it("a reply before the steer and nothing after it: the line stands under the steer", async () => {
    const task = await steered("silent", (first, steer) => [
      userRow("u1", first, "Back up the photos."),
      textRow("a0", first, "Starting with the oldest folder.", "toolUse"),
      callRow("a1", first, "call-1"),
      resultRow(first, "call-1"),
      userRow("u2", steer!, "Only this year's."),
    ]);
    const transcript = task.transcript();
    const steerItem = transcript.items.find((item) => item.idempotencyKey === task.steer)!;
    expect(unansweredMessage(task.run(), transcript)).toBe(steerItem.id);
    task.client.stop();
  });

  it("anything given back after the last message is a reply, and no line is said", async () => {
    const task = await steered("silent", silentRows);
    const transcript = task.transcript();
    const run = task.run();
    const base = silentRows(task.first, task.steer);
    const after: Record<string, Row> = {
      text: textRow("a3", task.first, "Only this year's photos are backed up now."),
      picture: {
        role: "assistant",
        content: [{ type: "image", artifactId: "art-1", alt: "chart.png", mimeType: "image/png" }],
        stopReason: "stop",
        __openclaw: { id: "a3", runId: task.first },
      },
      file: {
        role: "assistant",
        content: [
          {
            type: "file",
            artifactId: "art-2",
            fileName: "photos.csv",
            mimeType: "text/csv",
          },
        ],
        stopReason: "stop",
        __openclaw: { id: "a3", runId: task.first },
      },
      question: callRow("a3", task.first, "call-q", "ask_user"),
      "hand-off": callRow("a3", task.first, "call-h", "sessions_spawn"),
      "message to a bot": callRow("a3", task.first, "call-m", "sessions_send"),
      picture_made: callRow("a3", task.first, "call-i", "image_generate"),
      "message in a chat": callRow("a3", task.first, "call-c", "message"),
    };
    for (const [what, row] of Object.entries(after)) {
      const items = withRows(transcript, [...base, row]);
      if (what === "file")
        expect(items.items.some((item) => (item.files?.length ?? 0) > 0)).toBe(true);
      expect(unansweredMessage(run, items), what).toBeNull();
    }
    // Reasoning, or work that hands nothing back, is no reply.
    const work = withRows(transcript, [...base, callRow("a3", task.first, "call-x", "exec")]);
    expect(unansweredMessage(run, work)).not.toBeNull();
    task.client.stop();
  });

  it("while the run is going there is no line", async () => {
    const task = await steered("running", silentRows);
    const transcript = withRows(task.transcript(), silentRows(task.first, task.steer));
    expect(task.run().state).toBe("running");
    expect(unansweredMessage(task.run(), transcript)).toBeNull();
    task.client.stop();
  });

  it("a run that failed or was stopped after a steer has its own ending, and no line; it still counts the steer as sent into it", async () => {
    for (const end of ["failed", "stopped"] as const) {
      const task = await steered(end, silentRows);
      const transcript = task.transcript();
      const run = task.run();
      expect(run.state).toBe(end);
      expect(unansweredMessage(run, transcript), end).toBeNull();
      const steerItem = transcript.items.find((item) => item.idempotencyKey === task.steer)!;
      expect(
        steersInto(run, transcript).map((item) => item.id),
        end,
      ).toEqual([steerItem.id]);
      task.client.stop();
    }
  });

  it("an ordinary message answered with nothing: the line stands under that message", async () => {
    const task = await steered("silent", silentRows, { steer: false });
    const transcript = task.transcript();
    const firstItem = transcript.items.find((item) => item.idempotencyKey === task.first)!;
    expect(unansweredMessage(task.run(), transcript)).toBe(firstItem.id);
    // Answered, it has no line.
    const answered = withRows(transcript, [
      ...silentRows(task.first, null),
      textRow("a3", task.first, "Done: 12 files."),
    ]);
    expect(unansweredMessage(task.run(), answered)).toBeNull();
    task.client.stop();
  });

  it("a run nobody sent a message into has no line: a routine's, a check-in's, a hand-off's", async () => {
    const task = await steered("silent", silentRows, { steer: false });
    const run = task.run();
    const transcript = task.transcript();
    const routine = withRows(transcript, [
      {
        ...userRow("u1", task.first, "Back up the photos."),
        provenance: { kind: "internal_system", sourceTool: "cron" },
      },
      callRow("a1", task.first, "call-1"),
      resultRow(task.first, "call-1"),
    ]);
    // The gateway's own turn is a system line, not a message of the person's.
    expect(routine.items[0]!.role).toBe("system");
    expect(unansweredMessage({ ...run, anchorItemId: routine.items[0]!.id }, routine)).toBeNull();
    // A message from another bot (inter-session) is no message of the person's.
    const anchor = transcript.items[0]!.id;
    const handOff: Transcript = {
      ...transcript,
      interSession: [
        {
          itemId: anchor,
          text: "Back up the photos.",
          sourceSessionKey: "agent:marlow:main",
          sourceTool: "sessions_send",
          senderLabel: null,
          senderAgentId: "marlow",
          timestamp: null,
        },
      ],
    };
    expect(unansweredMessage(run, handOff)).toBeNull();
    // A run drawn under a message only by position was not started by it.
    const { anchorKeyed: _keyed, ...placed } = run;
    expect(unansweredMessage(placed as Run, transcript)).toBeNull();
    task.client.stop();
  });

  it("a steer's own id that joined another run is no run of its own, and has no line", async () => {
    const task = await steered("silent", silentRows);
    const transcript = task.transcript();
    const steerItem = transcript.items.find((item) => item.idempotencyKey === task.steer)!;
    // OpenClaw 2026.10.6 can show a run under the steer's id, anchored at the steer.
    const stray: Run = { ...task.run(), id: task.steer, anchorItemId: steerItem.id, steers: [] };
    expect(
      unansweredMessage(stray, { ...transcript, runs: [...transcript.runs, stray] }),
    ).toBeNull();
    task.client.stop();
  });

  it("after a reload: the same client keeps the line for the session; a fresh one, with history alone, cannot tell", async () => {
    const task = await steered("silent", silentRows);
    const steerItem = () => task.transcript().items.find((i) => i.idempotencyKey === task.steer)!;
    const loaded = task.transcript().loadedAt;
    task.client.reloadSession(KEY);
    await until(() => task.transcript().loadedAt !== loaded);
    expect(unansweredMessage(task.run(), task.transcript())).toBe(steerItem().id);
    // The task let go and opened again (another task opened, the window reloaded): rebuilt from
    // history, with what this client saw of the run kept for the session.
    task.client.closeSession(KEY);
    await until(() => task.client.state.transcripts[KEY] === undefined);
    task.client.openSession(KEY);
    await until(() => task.transcript()?.status === "ready");
    expect(task.run().steers).toEqual([task.steer]);
    expect(isSteerRow(steerItem(), task.transcript())).toBe(true);
    expect(unansweredMessage(task.run(), task.transcript())).toBe(steerItem().id);
    // Another device: history's last row of the run stops for a tool, so how the run ended is not
    // known, and no row of the run follows the steer.
    const fresh = await openTask({ gateway: task.gateway });
    const run = fresh.transcript().runs.find((each) => each.id === task.first)!;
    expect(run.outcomeKnown).toBe(false);
    expect(unansweredMessage(run, fresh.transcript())).toBeNull();
    expect(steersInto(run, fresh.transcript())).toEqual([]);
    fresh.client.stop();
    task.client.stop();
  });

  it("history alone marks a steer the run's own failure row follows (OpenClaw 2026.11.10)", () => {
    const items = mapHistory([
      userRow("u1", "run-1", "Back up the photos."),
      callRow("a1", "run-1", "call-1"),
      resultRow("run-1", "call-1"),
      userRow("u2", "steer-1", "Only this year's."),
      {
        role: "custom",
        customType: "openclaw:run-failed-before-reply",
        content: "boom",
        display: false,
        __openclaw: { id: "c1", runId: "run-1" },
      },
    ]);
    expect(items.find((item) => item.idempotencyKey === "steer-1")?.steered).toBe(true);
    // A row of another run marks nothing.
    const other = mapHistory([
      userRow("u1", "run-1", "Back up the photos."),
      callRow("a1", "run-1", "call-1"),
      userRow("u2", "run-2", "And the videos."),
      { role: "custom", content: "", __openclaw: { id: "c1", runId: "run-2" } },
    ]);
    expect(other.find((item) => item.idempotencyKey === "run-2")?.steered).toBeUndefined();
  });
});
