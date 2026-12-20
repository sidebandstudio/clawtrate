// A message the bot took and never answered (#1244, F-616). OpenClaw 2026.11.10 and later end a
// person's turn with no message when the model answers exactly `NO_REPLY`, and a turn can end on
// tool calls alone: the gateway sends a bare `chat` final for the steer's own id when the run
// takes it in, then the run's `chat` final with no message, and history holds no row of the run
// after the steer. Every name and text here is invented.
import { describe, expect, it, vi } from "vitest";
import { agentEvent, grantingGateway, KEY, openTask } from "./client-harness.ts";
import { until } from "./fake-gateway.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { mapHistory } from "../src/mapping.ts";
import { steersInto, unansweredMessage, isSteerRow, noReplyWords } from "../src/no-reply.ts";
import {
  applyChatEvent,
  emptyActivity,
  newRun,
  RawTable,
  registerRunAlias,
  type Run,
  type TaskActivity,
} from "../src/runs.ts";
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
 * A run that reads a file, steers sent while it reads (one unless `steers` says), the gateway's
 * bare final for each, and the run's end as `end` gives it. The gateway names each run by its
 * message's own key, and answers each send with a sequence number when `seq` is set. History then
 * holds `rows(first, steer, steers)` (with `extra`'s fields); `steer: false` sends none.
 */
async function steered(
  end: "silent" | "failed" | "stopped" | "running",
  rows: (first: string, steer: string | null, steers: string[]) => Row[],
  options: {
    steer?: boolean;
    steers?: number;
    seq?: boolean;
    extra?: Row;
    beforeEnd?: (gateway: ReturnType<typeof grantingGateway>, first: string) => Promise<void>;
  } = {},
) {
  const gateway = grantingGateway();
  let sends = 0;
  gateway.handlers["chat.send"] = (params) => ({
    runId: (params as Send).idempotencyKey,
    status: "started",
    ...(options.seq ? { messageSeq: (sends += 1) * 4 - 3 } : {}),
  });
  let history: Row[] = [];
  let extra: Row = {};
  // An empty history without the live run tells the client the run has vanished.
  let active: string | null = null;
  gateway.handlers["chat.history"] = () => ({
    messages: history,
    hasMore: false,
    ...(active ? { inFlightRun: { runId: active } } : {}),
    ...extra,
  });
  const task = await openTask({ gateway });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
  try {
    const first = task.client.sendMessage(KEY, "Back up the photos.");
    active = first;
    await vi.advanceTimersByTimeAsync(0);
    expect(task.transcript().outbox[0]?.status).toBe("sent");
    gateway.emit("agent", agentEvent(first, 1, "lifecycle", { phase: "start" }));
    gateway.emit(
      "agent",
      agentEvent(first, 2, "tool", {
        phase: "start",
        name: "read",
        toolCallId: "call-1",
        args: {},
      }),
    );
    const run = () => task.transcript().runs.find((each) => each.id === first)!;
    expect(run().state).toBe("running");
    const steers: string[] = [];
    const count = options.steer === false ? 0 : (options.steers ?? 1);
    for (let i = 0; i < count; i++) {
      const steer = task.client.sendMessage(KEY, i === 0 ? "Only this year's." : `And ${i} more.`);
      const message = () => task.transcript().outbox.find((m) => m.id === steer);
      await vi.advanceTimersByTimeAsync(0);
      expect(message()?.status).toBe("sent");
      // The run takes it in: a bare final under the steer's own id.
      gateway.emit("chat", { runId: steer, sessionKey: KEY, state: "final" });
      expect(message()?.steer).toBe("joined");
      if (i === 0 && count > 1) {
        // Let the scheduled refresh land between two deliveries even on a fast host (#1423).
        const reads = gateway.calls("chat.history").length;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(gateway.calls("chat.history").length).toBeGreaterThan(reads);
        expect(run().state).toBe("running");
      }
      steers.push(steer);
    }
    const steer = steers.at(-1) ?? null;
    gateway.emit(
      "agent",
      agentEvent(first, 3, "tool", { phase: "result", name: "read", toolCallId: "call-1" }),
    );
    await options.beforeEnd?.(gateway, first);
    if (end !== "running") active = null;
    history = rows(first, steer, steers);
    extra = options.extra ?? {};
    if (end === "silent") {
      gateway.emit("agent", agentEvent(first, 9, "lifecycle", { phase: "end" }));
      gateway.emit("chat", { runId: first, sessionKey: KEY, state: "final" });
    } else if (end === "failed") {
      gateway.emit("agent", agentEvent(first, 9, "lifecycle", { phase: "error", error: "boom" }));
      gateway.emit("chat", { runId: first, sessionKey: KEY, state: "error", errorMessage: "boom" });
    } else if (end === "stopped") {
      gateway.emit("chat", { runId: first, sessionKey: KEY, state: "aborted", stopReason: "rpc" });
    }
    if (end !== "running") {
      // The end's history read lands: the messages leave the outbox for their rows.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(task.transcript().outbox).toHaveLength(0);
      expect(run().endUnread).not.toBe(true);
    }
    return {
      ...task,
      first,
      steer: steer!,
      steers,
      run,
      setHistory: (next: Row[], fields: Row = {}) => {
        history = next;
        extra = fields;
      },
    };
  } finally {
    vi.useRealTimers();
  }
}

/** History read again on the same client: asked until a read lands that began after the ask. */
async function readAgain(task: { client: ClawtrateClient; transcript: () => Transcript }) {
  const loaded = task.transcript().loadedAt;
  await until(() => {
    if (task.transcript().loadedAt !== loaded) return true;
    // A read already under way takes the ask in; ask again once it has landed.
    task.client.reloadSession(KEY);
    return false;
  });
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
    await readAgain(task);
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
        customType: "run-failed-before-reply",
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

/** The task let go and opened again on the same client: rebuilt from what history holds. */
async function reopen(task: Awaited<ReturnType<typeof steered>>) {
  task.client.closeSession(KEY);
  await until(() => task.client.state.transcripts[KEY] === undefined);
  task.client.openSession(KEY);
  await until(() => task.transcript()?.status === "ready");
}

/** A `subagents` call with these arguments, as history keeps it. */
const subagentsRow = (id: string, runId: string, args: Row | null): Row => ({
  role: "assistant",
  content: [
    { type: "toolCall", id: `call-${id}`, name: "subagents", ...(args ? { arguments: args } : {}) },
  ],
  stopReason: "toolUse",
  __openclaw: { id, runId },
});

describe("F-616: what stands between a run's message and its line (#1244, review)", () => {
  it("a reply, then a steer, then the end with nothing more: the line under the steer; a reply after it: none", async () => {
    const rows = (first: string, steer: string | null): Row[] => [
      userRow("u1", first, "Back up the photos."),
      textRow("a1", first, "Backing up all of them now."),
      userRow("u2", steer!, "Only this year's."),
    ];
    const task = await steered("silent", rows);
    // History's last row of the run is a reply with text.
    expect(task.run().answeredInHistory).toBe(true);
    const steerItem = task.transcript().items.find((i) => i.idempotencyKey === task.steer)!;
    expect(unansweredMessage(task.run(), task.transcript())).toBe(steerItem.id);
    const answered = withRows(task.transcript(), [
      ...rows(task.first, task.steer),
      textRow("a2", task.first, "Only this year's, then."),
    ]);
    expect(unansweredMessage(task.run(), answered)).toBeNull();
    task.client.stop();
  });

  it("a read that leaves rows out for size says nothing of what came after; a later whole read does", async () => {
    const task = await steered("silent", silentRows, {
      extra: { omission: { reason: "budget", omittedMessages: 3 } },
    });
    expect(task.run().endReadWhole).toBeUndefined();
    expect(unansweredMessage(task.run(), task.transcript())).toBeNull();
    task.setHistory(silentRows(task.first, task.steer));
    await readAgain(task);
    const steerItem = task.transcript().items.find((i) => i.idempotencyKey === task.steer)!;
    expect(unansweredMessage(task.run(), task.transcript())).toBe(steerItem.id);
    task.client.stop();
  });

  it("with a steer, text the run holds that no row of it holds yet means no line; text a row holds does not", async () => {
    const said = "Only this year's photos, done.";
    const streamed = await steered("silent", silentRows, {
      beforeEnd: async (gateway, first) => {
        gateway.emit("agent", agentEvent(first, 4, "assistant", { text: said, delta: said }));
      },
    });
    expect(streamed.run().text).toBe(said);
    expect(unansweredMessage(streamed.run(), streamed.transcript())).toBeNull();
    streamed.client.stop();
    // The reply before the steer, held by its row: the line stands under the steer.
    const before = "Backing up all of them now.";
    const held = await steered(
      "silent",
      (first, steer) => [
        userRow("u1", first, "Back up the photos."),
        textRow("a0", first, before, "toolUse"),
        callRow("a1", first, "call-1"),
        resultRow(first, "call-1"),
        userRow("u2", steer!, "Only this year's."),
      ],
      {
        beforeEnd: async (gateway, first) => {
          gateway.emit("agent", agentEvent(first, 4, "assistant", { text: before, delta: before }));
        },
      },
    );
    expect(held.run().text).toBe(before);
    const steerItem = held.transcript().items.find((i) => i.idempotencyKey === held.steer)!;
    expect(unansweredMessage(held.run(), held.transcript())).toBe(steerItem.id);
    held.client.stop();
  });

  it("subagents: listing, waiting or stopping helpers is work; starting one, or an action that can't be read, hands back", async () => {
    const task = await steered("silent", silentRows);
    const base = silentRows(task.first, task.steer);
    const steerItem = task.transcript().items.find((i) => i.idempotencyKey === task.steer)!;
    const after = (row: Row) =>
      unansweredMessage(task.run(), withRows(task.transcript(), [...base, row]));
    for (const action of ["list", "wait", "cancel", "kill", "steer"])
      expect(after(subagentsRow("a3", task.first, { action })), action).toBe(steerItem.id);
    expect(after(callRow("a3", task.first, "call-s", "sessions_spawn")), "spawn").toBeNull();
    expect(after(subagentsRow("a3", task.first, { action: "spawn" })), "unknown action").toBeNull();
    expect(after(subagentsRow("a3", task.first, null)), "no arguments").toBeNull();
    task.client.stop();
  });

  it("a turn the gateway started itself ends a run's rows: an earlier run's line never stands under a later turn's steer; a compaction ends nothing", async () => {
    const gatewayTurn = (id: string): Row => ({
      ...userRow(id, `event-${id}`, "A routine woke the task."),
      provenance: { kind: "internal_system", sourceTool: "cron" },
    });
    const task = await steered("silent", (first, steer) => [
      ...silentRows(first, null),
      gatewayTurn("g1"),
      userRow("u2", steer!, "Only this year's."),
    ]);
    const transcript = task.transcript();
    const steerItem = transcript.items.find((i) => i.idempotencyKey === task.steer)!;
    expect(steersInto(task.run(), transcript)).toEqual([]);
    expect(unansweredMessage(task.run(), transcript)).not.toBe(steerItem.id);
    expect(unansweredMessage(task.run(), transcript)).toBeNull();
    // A compaction during the run: the steer after it is still the run's.
    const compacted = withRows(transcript, [
      ...silentRows(task.first, null),
      { role: "custom", __openclaw: { id: "k1", kind: "compaction" } },
      userRow("u2", task.steer, "Only this year's."),
    ]);
    expect(compacted.items.some((item) => item.role === "system")).toBe(true);
    const compactedSteer = compacted.items.find((i) => i.idempotencyKey === task.steer)!;
    expect(steersInto(task.run(), compacted).map((i) => i.id)).toEqual([compactedSteer.id]);
    expect(unansweredMessage(task.run(), compacted)).toBe(compactedSteer.id);
    task.client.stop();
  });

  it("a run with no steer whose rows end where a turn the gateway started itself begins: no line", async () => {
    const task = await steered(
      "silent",
      (first) => [
        ...silentRows(first, null),
        {
          ...userRow("g1", "event-g1", "A routine woke the task."),
          provenance: { kind: "internal_system", sourceTool: "cron" },
        },
      ],
      { steer: false },
    );
    const transcript = task.transcript();
    expect(transcript.items.at(-1)?.role).toBe("system");
    expect(steersInto(task.run(), transcript)).toEqual([]);
    expect(unansweredMessage(task.run(), transcript)).toBeNull();
    task.client.stop();
  });

  it("a message keyed to a run of its own ends the earlier run's rows, even where history marks it steered", () => {
    const items = mapHistory([
      userRow("u1", "run-1", "One."),
      callRow("a1", "run-1", "c1"),
      userRow("u2", "run-2", "Two."),
      textRow("a2", "run-1", "One's answer."),
      textRow("a3", "run-2", "Two's answer."),
    ]);
    expect(items.find((item) => item.idempotencyKey === "run-2")?.steered).toBe(true);
    const runOf = (id: string, anchor: string): Run => ({
      ...newRun(id, { state: "completed", origin: "history", bound: true }, 1),
      anchorItemId: anchor,
      anchorKeyed: true,
    });
    const one = runOf("run-1", items[0]!.id);
    const two = runOf("run-2", items.find((item) => item.idempotencyKey === "run-2")!.id);
    expect(
      steersInto(one, { items, runs: [one, two], steerAliases: {}, queueAliases: {} }),
    ).toEqual([]);
  });

  it("nine steers: the record keeps the newest eight, and the line stands after the ninth; with the ninth not in history, no line", async () => {
    const rows = (first: string, _steer: string | null, steers: string[]) => [
      ...silentRows(first, null),
      ...steers.map((id, i) =>
        userRow(`s${i}`, id, i === 0 ? "Only this year's." : `And ${i} more.`),
      ),
    ];
    const task = await steered("silent", rows, { steers: 9 });
    const transcript = task.transcript();
    expect(task.run().steers).toEqual(task.steers.slice(1));
    const ninth = transcript.items.find((i) => i.idempotencyKey === task.steers[8])!;
    expect(steersInto(task.run(), transcript).map((i) => i.idempotencyKey)).toEqual(task.steers);
    expect(unansweredMessage(task.run(), transcript)).toBe(ninth.id);
    // The newest steer it recorded is not where history can place it: no line.
    const short = withRows(transcript, rows(task.first, null, task.steers.slice(0, 8)));
    expect(unansweredMessage(task.run(), short)).toBeNull();
    // The task opened again: no alias is left, and the record has lost the first steer; the
    // row before the eight it kept is still the run's.
    await reopen(task);
    expect(task.transcript().steerAliases).toEqual({});
    expect(steersInto(task.run(), task.transcript()).map((i) => i.idempotencyKey)).toEqual(
      task.steers,
    );
    expect(unansweredMessage(task.run(), task.transcript())).toBe(
      task.transcript().items.find((i) => i.idempotencyKey === task.steers[8])!.id,
    );
    task.client.stop();
  });

  it("a steer's row matched by its sequence number, with no key: the run knows it by the row's id, and the line stands under it", async () => {
    const task = await steered(
      "silent",
      (first) => [
        {
          ...userRow("u1", first, "Back up the photos."),
          __openclaw: { id: "u1", idempotencyKey: first, seq: 1 },
        },
        callRow("a1", first, "call-1"),
        resultRow(first, "call-1"),
        { role: "user", content: "Only this year's.", __openclaw: { id: "u2", seq: 5 } },
      ],
      { seq: true },
    );
    const transcript = task.transcript();
    expect(task.run().steers).toEqual(["u2"]);
    const steerItem = transcript.items.find((i) => i.messageId === "u2")!;
    expect(isSteerRow(steerItem, transcript)).toBe(true);
    expect(steersInto(task.run(), transcript).map((i) => i.id)).toEqual([steerItem.id]);
    expect(unansweredMessage(task.run(), transcript)).toBe(steerItem.id);
    task.client.stop();
  });

  it("a run renamed to its send's id before the steer's bare final keeps the steer", () => {
    const ctx = { sessionKey: KEY, now: 2, raw: new RawTable() };
    const running = newRun(
      "gateway-id",
      { state: "running", origin: "gateway", bound: true, text: "Looking." },
      1,
    );
    let activity: TaskActivity = {
      ...emptyActivity,
      runs: [running],
      steerAliases: { "steer-1": "gateway-id" },
    };
    activity = registerRunAlias(activity, "gateway-id", "send-id");
    activity = applyChatEvent(
      activity,
      { runId: "steer-1", sessionKey: KEY, state: "final" },
      null,
      ctx,
    );
    expect(activity.runs.find((run) => run.id === "send-id")?.steers).toEqual(["steer-1"]);
  });

  it("only the gateway's record of the run's failure marks the steer before it, no other row naming the run", () => {
    const rows = (customType: string) =>
      mapHistory([
        userRow("u1", "run-1", "One."),
        callRow("a1", "run-1", "c1"),
        userRow("u2", "steer-1", "Only this year's."),
        { role: "custom", customType, content: "", __openclaw: { id: "c", runId: "run-1" } },
      ]).find((item) => item.idempotencyKey === "steer-1")?.steered;
    expect(rows("run-failed-before-reply")).toBe(true);
    expect(rows("something-else")).toBeUndefined();
  });

  it("an ordinary turn answered with silence alone, its message history's only row: the line again when the task is opened again", async () => {
    const task = await steered("silent", (first) => [userRow("u1", first, "Back up the photos.")], {
      steer: false,
    });
    const firstItem = () => task.transcript().items.find((i) => i.idempotencyKey === task.first)!;
    expect(unansweredMessage(task.run(), task.transcript())).toBe(firstItem().id);
    await reopen(task);
    expect(task.run()).toBeDefined();
    expect(unansweredMessage(task.run(), task.transcript())).toBe(firstItem().id);
    task.client.stop();
  });

  it("what this client saw is said only of the gateway that said it: a reconnect keeps it, another gateway at the address does not", async () => {
    const task = await steered("silent", silentRows);
    const steerItem = () => task.transcript().items.find((i) => i.idempotencyKey === task.steer)!;
    // A plain reconnect to the same gateway, the task let go and opened again.
    const before = task.client.state.connection.connectedAt;
    task.gateway.dropAll();
    await until(
      () =>
        task.client.state.connection.status === "connected" &&
        task.client.state.connection.connectedAt !== before,
    );
    await reopen(task);
    expect(task.run().outcomeKnown).toBe(true);
    expect(unansweredMessage(task.run(), task.transcript())).toBe(steerItem().id);
    // Another gateway answers at the same address: what the first one said is not said of it.
    task.client.closeSession(KEY);
    await until(() => task.client.state.transcripts[KEY] === undefined);
    task.gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-other" });
    task.gateway.dropAll();
    await until(() => task.client.state.connection.gatewayId === "gateway-other");
    task.client.openSession(KEY);
    await until(() => task.transcript()?.status === "ready");
    expect(task.run().outcomeKnown).toBe(false);
    expect(task.run().steers).toBeUndefined();
    expect(unansweredMessage(task.run(), task.transcript())).toBeNull();
    task.client.stop();
  });
});
