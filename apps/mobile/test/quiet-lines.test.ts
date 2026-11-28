// F-560 and F-590 on the iPhone's Home and a bot's task list: after a reply read on the phone, a
// skill note the gateway marks and an update line this device followed are quiet, as on the
// desktop. The phone's connection is read-only, so its own memory of what it read decides unread.
// The rows are the shape development gateways return (packages/ui/test/skill-notes.test.ts).

import {
  emptyActivity,
  initialOpenClawUpdate,
  initialState,
  mapHistory,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { markSeen, type SeenMap } from "../../../packages/ui/src/unread.ts";
import { homeModel, taskRows, unreadSeenOnPhone } from "../src/lists.ts";

const KEY = "agent:pip:main";
/** The gateway's clock: rows and the list are its times. */
const T = 1_790_000_000_000;
const NOW = T + 120_000;
const REVIEW = "0357efcc-6ce0-4f3f-9f39-c9cd6905189a";
const NOTE_KEY = `skill-workshop-notice:skill-workshop-review:${REVIEW}`;
const NOTE_TEXT =
  '💾 Learned: created `trail-check` (check the trail before a hike). Say "undo" to revert this skill change.';
/** The gateway's preview of the note: its Markdown flattened. */
const NOTE_LISTED =
  '💾 Learned: created trail-check (check the trail before a hike). Say "undo" to revert this skill change.';
const REPLY = "The trail is open.";

const note = (at: number) => ({
  role: "assistant",
  content: [{ type: "text", text: NOTE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: NOTE_KEY,
  __openclaw: { id: "n1", idempotencyKey: NOTE_KEY, seq: 3 },
});
/** The note as OpenClaw 2026.11.10 writes it, with the skill workshop's mark. */
const markedNote = (at: number) => ({
  ...note(at),
  openclawDeliveryMirror: {
    kind: "plugin-notice",
    pluginId: "skill-workshop",
    type: "skills-changed",
    data: {
      agentId: "pip",
      runId: `skill-workshop-review:${REVIEW}`,
      skills: [
        { name: "trail-check", action: "created", summary: "check the trail before a hike" },
      ],
    },
  },
});
const reply = (text: string, at: number, id = "a1") => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  timestamp: at,
  __openclaw: { id, runId: `r-${id}` },
});

/** An update this device followed, whose notice the gateway wrote into the main conversation. */
const RUN = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
const UPDATE_TEXT = "✅ OpenClaw updated.";
const updated = [
  { gatewayId: "gw-a", runId: RUN, to: "2026.11.10", at: 1, succeededAt: T + 50_000 },
];
const updateNotice = (at: number) => ({
  role: "assistant",
  content: [{ type: "text", text: UPDATE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  stopReason: "stop",
  timestamp: at,
  idempotencyKey: `update-run-finished:${RUN}`,
  __openclaw: { id: "u1", idempotencyKey: `update-run-finished:${RUN}` },
});

const pip: Bot = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: true,
};

/** The task as the gateway lists it: unread by its word, which a read-only phone never changes. */
const listed = (preview: string, updatedAt: number): Task => ({
  key: KEY,
  botId: "pip",
  sessionId: "s1",
  title: "Trail",
  preview,
  updatedAt,
  status: "done",
  unread: true,
  isMain: true,
});

/**
 * A history as read from a gateway that marks its notes (OpenClaw 2026.11.10), or from one that
 * doesn't (2026.10.6).
 */
const history = (rows: unknown[], marked = true): Transcript => ({
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  items: mapHistory(rows, { skillNotesMarked: marked }),
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 3_200,
});

/** The phone's state: the list, and the history of the chat open now, if any. */
function phone(
  task: Task,
  rows: unknown[] | null,
  extra: Partial<ClawtrateState> = {},
): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:19201",
      gatewayId: "gw-a",
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [pip],
    tasksByBot: { pip: [task] },
    transcripts: rows ? { [KEY]: history(rows) } : {},
    ...extra,
  };
}

/** What the lists show for the one task: the bot's row on Home, and the task's row. */
function shown(state: ClawtrateState, seen: SeenMap) {
  const bot = homeModel(state, seen, NOW).rows[0]!;
  const [task] = taskRows(state.tasksByBot.pip!, seen, NOW, true, unreadSeenOnPhone(state, seen));
  return {
    botUnread: bot.unread,
    preview: bot.preview,
    botSpoken: bot.spoken,
    taskUnread: task!.unread,
    taskSpoken: task!.spoken,
  };
}

/** The reply was read on the phone: the list's time for the task then. */
const READ = { [KEY]: T + 2_050 };

describe("the iPhone's lists after a quiet line", () => {
  it("F-560: a skill note the gateway marks, after a reply read on the phone, marks neither the task nor the bot unread, and the bot's preview stays the reply", () => {
    const state = phone(listed(NOTE_LISTED, T + 40_100), [
      reply(REPLY, T + 2_000),
      markedNote(T + 40_000),
    ]);
    expect(shown(state, READ)).toEqual({
      botUnread: false,
      preview: REPLY,
      botSpoken: "Pip, 1 task, primary bot",
      taskUnread: false,
      taskSpoken: "Trail",
    });
  });

  it("F-560: the bot's preview past a quiet line is a reply's words, whatever the length of its link's address or of the reply", () => {
    const address = `https://example.org/${"trail-".repeat(120)}`;
    const preview = (text: string) =>
      shown(
        phone(listed(NOTE_LISTED, T + 40_100), [reply(text, T + 2_000), markedNote(T + 40_000)]),
        READ,
      ).preview;
    expect(preview(`The trail is open: [the map](${address}).`)).toBe(
      "The trail is open: the map.",
    );
    expect(preview("Rain. ".repeat(200))).toBe("Rain. ".repeat(200).slice(0, 400));
  });

  it("F-590: an update line this device followed, after a reply read on the phone, marks neither the task nor the bot unread, and the bot's preview stays the reply", () => {
    const rows = [reply(REPLY, T + 2_000), updateNotice(T + 50_100)];
    const vouched = phone(listed(UPDATE_TEXT, T + 50_200), rows, {
      openclawUpdating: { ...initialOpenClawUpdate, updated },
    });
    expect(shown(vouched, READ)).toMatchObject({
      botUnread: false,
      preview: REPLY,
      taskUnread: false,
    });
    // An update this device didn't follow, as on a phone that pressed none, is still to read.
    expect(shown(phone(listed(UPDATE_TEXT, T + 50_200), rows), READ)).toMatchObject({
      botUnread: true,
      preview: UPDATE_TEXT,
      taskUnread: true,
    });
    // An update line and a marked note together, in either order, are one run of quiet lines.
    const both = { openclawUpdating: { ...initialOpenClawUpdate, updated } };
    const noteLast = phone(
      listed(NOTE_LISTED, T + 60_100),
      [reply(REPLY, T + 2_000), updateNotice(T + 50_100), markedNote(T + 60_000)],
      both,
    );
    const lineLast = phone(
      listed(UPDATE_TEXT, T + 50_200),
      [reply(REPLY, T + 2_000), markedNote(T + 40_000), updateNotice(T + 50_100)],
      both,
    );
    for (const state of [noteLast, lineLast])
      expect(shown(state, READ)).toMatchObject({
        botUnread: false,
        preview: REPLY,
        taskUnread: false,
      });
  });

  it("F-560: an ordinary reply after a quiet line marks the task unread and is the preview", () => {
    const state = phone(listed("Rain at noon.", T + 60_100), [
      reply(REPLY, T + 2_000),
      markedNote(T + 40_000),
      reply("Rain at noon.", T + 60_000, "a2"),
    ]);
    expect(shown(state, READ)).toEqual({
      botUnread: true,
      preview: "Rain at noon.",
      botSpoken: "Pip, 1 task, unread, primary bot",
      taskUnread: true,
      taskSpoken: "Trail, unread",
    });
  });

  it("F-560: a reply that only looks like a note is never quiet, nor is a note the gateway doesn't mark", () => {
    // The note's words in a bot's reply, without the gateway's fields.
    const lookalike = phone(listed(NOTE_LISTED, T + 40_100), [
      reply(REPLY, T + 2_000),
      reply(NOTE_TEXT, T + 40_000, "a2"),
    ]);
    expect(shown(lookalike, READ)).toMatchObject({
      botUnread: true,
      preview: NOTE_LISTED,
      taskUnread: true,
    });
    // A note without the skill workshop's mark, as OpenClaw 2026.10.6 writes it and a bot can copy.
    const unmarked = {
      ...phone(listed(NOTE_LISTED, T + 40_100), null),
      transcripts: { [KEY]: history([reply(REPLY, T + 2_000), note(T + 40_000)], false) },
    };
    expect(shown(unmarked, READ)).toMatchObject({
      botUnread: true,
      preview: NOTE_LISTED,
      taskUnread: true,
    });
  });

  it("F-560: a quiet line after an unread reply leaves that reply unread, and the reply is the preview", () => {
    const state = phone(listed(NOTE_LISTED, T + 40_100), [
      reply(REPLY, T + 2_000),
      markedNote(T + 40_000),
    ]);
    const before = { [KEY]: T + 1_000 };
    expect(shown(state, before)).toMatchObject({
      botUnread: true,
      preview: REPLY,
      taskUnread: true,
    });
    // Never read on this phone at all: unread too.
    expect(shown(state, {})).toMatchObject({ botUnread: true, taskUnread: true });
  });

  it("F-560: on a reload with no history held, the gateway's word shows; opening the chat reads the note again, and its read and the lists agree", () => {
    const task = listed(NOTE_LISTED, T + 40_100);
    // The list read again from the gateway with no chat open: nothing here vouches for the note.
    expect(shown(phone(task, null), READ)).toMatchObject({
      botUnread: true,
      preview: NOTE_LISTED,
      taskUnread: true,
    });
    // The chat opens and its history is read from the gateway: before the chat marks it read, the
    // lists already pass the note, so no dot shows in between.
    const open = phone(task, [reply(REPLY, T + 2_000), markedNote(T + 40_000)]);
    expect(shown(open, READ)).toMatchObject({
      botUnread: false,
      preview: REPLY,
      taskUnread: false,
    });
    // The chat's read and the lists' read reach the same time, so a later list update agrees.
    const marked = markSeen(READ, task);
    expect(unreadSeenOnPhone(open, READ)).toEqual(marked);
    expect(shown(phone(task, null), marked)).toMatchObject({ botUnread: false, taskUnread: false });
  });
});
