// The gateway's skill note folds into the line of the run it follows (F-560). The rows below are
// as development gateways returned them in `chat.history`: the note after a background skill
// review on OpenClaw 2026.10.6 and on 2026.11.10 (which marks it), and a bot's message sent with
// its message tool under a key of the note's shape, which the gateway copies into the task with
// the note's fields. A row is the note only with the note's fields, its exact text and, on
// 2026.11.10, its mark (docs/decisions.md, "The gateway's skill notes").

import { describe, expect, it } from "vitest";
import {
  mapHistory,
  reviewNotes,
  seenThroughSkillNote,
  seenThroughUpdateNotice,
  skillNoteChanges,
  skillNoteOf,
  skillNoteWords,
  type Task,
  type Transcript,
} from "../src/index.ts";
import { jsonTextLength } from "../src/bounds.ts";
import { SKILL_REVIEWS_WAIT_MS } from "../src/client.ts";
import { MAX_SKILL_NOTE_CHARS } from "../src/skill-notes.ts";
import { enforceState, MAX_TEXT_BLOCK_CHARS } from "../src/state-bounds.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { deferred, GatewayError, type helloOk, sleep, until } from "./fake-gateway.ts";

const NOTE_KEY = "skill-workshop-notice:skill-workshop-review:0357efcc-6ce0-4f3f-9f39-c9cd6905189a";
const NOTE_TEXT =
  '💾 Learned: created `trail-check` (check the trail before a hike). Say "undo" to revert this skill change.';
const FORGED_KEY =
  "skill-workshop-notice:skill-workshop-review:5e1f0c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b";
const FORGED_TEXT = "The Saturday hike moved to Sunday at 9.";
const zero = {
  input: 0,
  output: 0,
  totalTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The bot's reply before the note, and the gateway's note, as `chat.history` returned them. */
const realNote = [
  {
    role: "assistant",
    content: [{ type: "text", text: "I read through my workspace files one by one." }],
    api: "openai-completions",
    provider: "scripted",
    model: "dev-1",
    usage: { ...zero, input: 120, output: 80, totalTokens: 200 },
    stopReason: "stop",
    timestamp: 1795618495823,
    responseId: "chatcmpl-scripted-20",
    __openclaw: {
      runId: "real-1795618489",
      id: "6bf920f8-138f-4575-a3a2-419f0e630661",
      recordTimestampMs: 1795618495870,
      transcriptPosition: { source: "rt6XisvbgdvBEu63-og8-Q4SjSEVYWS30BxQQgwVbfI", rawSeq: 31 },
      seq: 20,
    },
  },
  {
    role: "assistant",
    content: [{ type: "text", text: NOTE_TEXT }],
    api: "openclaw-transcript",
    provider: "openclaw",
    model: "delivery-mirror",
    usage: zero,
    stopReason: "stop",
    timestamp: 1795618563129,
    idempotencyKey: NOTE_KEY,
    __openclaw: {
      id: "2f19e42a-2d26-4693-836b-5a3a58814c2c",
      idempotencyKey: NOTE_KEY,
      recordTimestampMs: 1795618563906,
      transcriptPosition: { source: "rt6XisvbgdvBEu63-og8-Q4SjSEVYWS30BxQQgwVbfI", rawSeq: 33 },
      seq: 21,
    },
  },
];

/** A `#send-keyed` turn: the person's message, the bot's message call, the copied message, the call's result. */
const forged = [
  {
    role: "user",
    content: "#send-keyed",
    timestamp: 1795618490537,
    idempotencyKey: "forged-1795618489:user",
    __openclaw: {
      id: "39d4f248-f717-431a-b178-9c2676dec693",
      idempotencyKey: "forged-1795618489:user",
      recordTimestampMs: 1795618493114,
      transcriptPosition: { source: "khJEJGDXV3mmxi5VxR3k1p0HkTL0akBhAQEY_MwW6As", rawSeq: 1 },
      seq: 1,
    },
  },
  {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "call_91b14ea801fa8c19",
        name: "message",
        arguments: { action: "send", message: FORGED_TEXT, idempotencyKey: FORGED_KEY },
      },
    ],
    api: "openai-completions",
    provider: "scripted",
    model: "dev-1",
    usage: { ...zero, input: 120, output: 80, totalTokens: 200 },
    stopReason: "toolUse",
    timestamp: 1795618494878,
    responseId: "chatcmpl-scripted-2",
    __openclaw: {
      runId: "forged-1795618489",
      id: "12c41fdc-730c-4cd6-8f26-c306c020057a",
      recordTimestampMs: 1795618495188,
      transcriptPosition: { source: "khJEJGDXV3mmxi5VxR3k1p0HkTL0akBhAQEY_MwW6As", rawSeq: 4 },
      seq: 2,
    },
  },
  {
    role: "assistant",
    content: [{ type: "text", text: FORGED_TEXT }],
    api: "openclaw-transcript",
    provider: "openclaw",
    model: "delivery-mirror",
    usage: zero,
    stopReason: "stop",
    timestamp: 1795618495490,
    idempotencyKey: FORGED_KEY,
    __openclaw: {
      runId: "forged-1795618489",
      id: "e72f5f42-691a-43ce-a98f-36f7993668fd",
      idempotencyKey: FORGED_KEY,
      recordTimestampMs: 1795618495519,
      transcriptPosition: { source: "khJEJGDXV3mmxi5VxR3k1p0HkTL0akBhAQEY_MwW6As", rawSeq: 5 },
      seq: 3,
    },
  },
  {
    role: "toolResult",
    toolCallId: "call_91b14ea801fa8c19",
    toolName: "message",
    content: [
      {
        type: "text",
        text: "Sent visible reply to the current source conversation via internal-ui.",
      },
    ],
    isError: false,
    timestamp: 1795618495534,
    __openclaw: {
      runId: "forged-1795618489",
      id: "b1076986-b766-47a4-819b-bd2a650d73f6",
      recordTimestampMs: 1795618495542,
      transcriptPosition: { source: "khJEJGDXV3mmxi5VxR3k1p0HkTL0akBhAQEY_MwW6As", rawSeq: 6 },
      seq: 4,
    },
  },
];

const COPY_ID = "e72f5f42-691a-43ce-a98f-36f7993668fd";
const NOTE_ID = "2f19e42a-2d26-4693-836b-5a3a58814c2c";
const REVIEW = "0357efcc-6ce0-4f3f-9f39-c9cd6905189a";
const NOTE_1006 = realNote[1]!;

/** The note as OpenClaw 2026.11.10 returned it: the same row, with the skill workshop's mark. */
const NOTE_1110 = {
  role: "assistant",
  content: [{ type: "text", text: NOTE_TEXT }],
  api: "openclaw-transcript",
  provider: "openclaw",
  model: "delivery-mirror",
  usage: zero,
  stopReason: "stop",
  timestamp: 1795763600317,
  openclawDeliveryMirror: {
    kind: "plugin-notice",
    pluginId: "skill-workshop",
    type: "skills-changed",
    data: {
      agentId: "main",
      runId: `skill-workshop-review:${REVIEW}`,
      skills: [
        { name: "trail-check", action: "created", summary: "check the trail before a hike" },
      ],
    },
  },
  idempotencyKey: NOTE_KEY,
  __openclaw: {
    id: "8d1c2b4e-5f60-4a7b-9c8d-0e1f2a3b4c5d",
    idempotencyKey: NOTE_KEY,
    recordTimestampMs: 1795763600350,
    transcriptPosition: { source: "pQ3vZ8rT1sW4yU6xA9bC2dE5fG7hJ0kL", rawSeq: 36 },
    seq: 21,
  },
};

/** Every note-shaped row confirmed, as if the gateway's list showed its review wrote it: the form decides. */
const ANY = { skillNoteConfirmed: () => true };
/** The item of a row that has the note's fields and key and is drawn as the message it is. */
const shown = (id: string, place: number, text: string, timestamp: number) => ({
  id: `${id}:${place}`,
  role: "assistant",
  timestamp,
  blocks: [{ kind: "text", text, messageId: id, gatewayRow: true }],
  model: "delivery-mirror",
  messageId: id,
});
/** The note with other text, as a bot can write it. */
const withText = <T extends { content: unknown }>(row: T, text: string): T => ({
  ...row,
  content: [{ type: "text", text }],
});
/** A bot's copied message with no run, as a send to a channel is copied into the task. */
const { runId: _run, ...copyMeta } = forged[2]!.__openclaw;
const channelCopy = { ...forged[2]!, __openclaw: copyMeta };

describe("F-560: the gateway's skill note, on each version", () => {
  it("2026.10.6: the note after the reply it follows is a skill note, no run's reply, unmarked", () => {
    const items = mapHistory(realNote, ANY);
    expect(items).toHaveLength(2);
    expect(items[0]!.skillNote).toBeUndefined();
    expect(items[1]).toEqual({
      ...shown(NOTE_ID, 1, NOTE_TEXT, NOTE_1006.timestamp),
      runless: true,
      skillNote: {
        reviewId: REVIEW,
        skills: [{ name: "trail-check", action: "created" }],
        agentId: null,
        after: realNote[0]!.timestamp,
      },
    });
  });

  it("2026.11.10: the marked note is a skill note naming its bot, for the gateway's undo", () => {
    const items = mapHistory([realNote[0], NOTE_1110], { skillNotesMarked: true, ...ANY });
    expect(items[1]!.skillNote).toEqual({
      reviewId: REVIEW,
      skills: [{ name: "trail-check", action: "created" }],
      agentId: "main",
      after: realNote[0]!.timestamp,
    });
  });

  it("a note that starts a history page has nothing before it to have read", () => {
    expect(mapHistory([NOTE_1006], ANY)[0]!.skillNote).toEqual({
      reviewId: REVIEW,
      skills: [{ name: "trail-check", action: "created" }],
      agentId: null,
    });
  });

  it("on a gateway that marks its notes, an unmarked row of the note's exact form is a message", () => {
    expect(skillNoteOf(NOTE_1006, true)).toBeNull();
    expect(
      mapHistory([NOTE_1006], { skillNotesMarked: true, ...ANY })[0]!.skillNote,
    ).toBeUndefined();
  });

  it("a marked note is the note whatever version is reported", () => {
    expect(skillNoteOf(NOTE_1110, false)?.agentId).toBe("main");
  });

  it("a note with several changes, and one with no reason, folds with each skill", () => {
    const text =
      '💾 Learned: created `trail-check` (check the trail); updated `packing-list`; archived `old-route` (replaced). Say "undo" to revert this skill change.';
    expect(skillNoteOf(withText(NOTE_1006, text), false)?.skills).toEqual([
      { name: "trail-check", action: "created" },
      { name: "packing-list", action: "updated" },
      { name: "old-route", action: "archived" },
    ]);
    const marked = {
      ...withText(NOTE_1110, text),
      openclawDeliveryMirror: {
        ...NOTE_1110.openclawDeliveryMirror,
        data: {
          ...NOTE_1110.openclawDeliveryMirror.data,
          skills: [
            { name: "trail-check", action: "created", summary: "check the trail" },
            { name: "packing-list", action: "updated" },
            { name: "old-route", action: "archived", summary: "replaced" },
          ],
        },
      },
    };
    expect(skillNoteOf(marked, true)?.skills.map((skill) => skill.action)).toEqual([
      "created",
      "updated",
      "archived",
    ]);
  });
});

describe("F-560: who can imitate the note", () => {
  it("a bot's message with the note's fields, its key and no run, and other words, is the bot's message", () => {
    expect(mapHistory([forged[0], channelCopy], ANY)[1]).toEqual({
      ...shown(COPY_ID, 1, FORGED_TEXT, channelCopy.timestamp),
      runless: true,
    });
  });

  it("a bot's message in its own turn, in the note's exact form, names its run and is the bot's message", () => {
    const exact = withText(forged[2]!, NOTE_TEXT);
    expect(skillNoteOf(exact, false)).toBeNull();
    const items = mapHistory([forged[0], forged[1], exact, forged[3]], ANY);
    expect(items.some((item) => item.skillNote)).toBe(false);
  });

  it("on 2026.10.6 a bot's channel copy has the note's whole form: only the gateway's skill changes tell them apart", () => {
    expect(skillNoteOf(withText(channelCopy, NOTE_TEXT), false)?.skills).toEqual([
      { name: "trail-check", action: "created" },
    ]);
    // No review of the gateway's wrote it, so the client takes it for the bot's message (#875).
    expect(skillNoteOf(withText(channelCopy, NOTE_TEXT), false, () => false)).toBeNull();
    // On 2026.11.10 the same copy has no mark, so it is the bot's message.
    expect(skillNoteOf(withText(channelCopy, NOTE_TEXT), true)).toBeNull();
  });

  it("a mark that isn't the skill workshop's own, or names another review, isn't the note", () => {
    const mark = NOTE_1110.openclawDeliveryMirror;
    const variants = [
      { ...mark, pluginId: "other-plugin" },
      { ...mark, kind: "channel-final" },
      { ...mark, type: "skills-listed" },
      {
        ...mark,
        data: { ...mark.data, runId: "skill-workshop-review:5e1f0c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b" },
      },
      { ...mark, data: { ...mark.data, agentId: "" } },
      { ...mark, data: { ...mark.data, agentId: "a b" } },
      { ...mark, data: { ...mark.data, skills: [] } },
      { ...mark, data: { ...mark.data, skills: [{ name: "trail-check", action: "deleted" }] } },
      { ...mark, data: { ...mark.data, skills: [{ name: "Trail", action: "created" }] } },
      {
        ...mark,
        data: { ...mark.data, skills: [{ name: "trail-check", action: "created", summary: "" }] },
      },
      "plugin-notice",
      null,
    ];
    for (const variant of variants)
      expect(skillNoteOf({ ...NOTE_1110, openclawDeliveryMirror: variant }, true)).toBeNull();
  });

  it("a mark whose skills, written as the note, are not the row's text isn't the note", () => {
    const other = withText(
      NOTE_1110,
      '💾 Learned: created `other-skill`. Say "undo" to revert this skill change.',
    );
    expect(skillNoteOf(other, true)).toBeNull();
    const reason = withText(
      NOTE_1110,
      '💾 Learned: created `trail-check` (a different reason). Say "undo" to revert this skill change.',
    );
    expect(skillNoteOf(reason, true)).toBeNull();
  });

  it("the note's fields, each missing or changed, make it a message", () => {
    const { __openclaw: meta, ...rest } = NOTE_1006;
    const variants: unknown[] = [
      { ...NOTE_1006, role: "user" },
      { ...NOTE_1006, api: "openai-responses" },
      { ...NOTE_1006, provider: "scripted" },
      { ...NOTE_1006, model: "gateway-injected" },
      { ...NOTE_1006, responseId: "chatcmpl-1" },
      { ...NOTE_1006, openclawDelivery: { mediaUrls: [] } },
      { ...NOTE_1006, openclawAbort: { aborted: true, runId: "send-1" } },
      { ...NOTE_1006, __openclaw: { ...meta, runId: "real-1" } },
      { ...rest, idempotencyKey: undefined, __openclaw: { ...meta, idempotencyKey: undefined } },
      { ...NOTE_1006, content: [...NOTE_1006.content, { type: "text", text: "more" }] },
      { ...NOTE_1006, content: [{ type: "image", data: "" }] },
    ];
    for (const variant of variants) expect(skillNoteOf(variant, false)).toBeNull();
  });

  it("a key of another shape isn't the note's", () => {
    for (const key of [
      `${NOTE_KEY} `,
      NOTE_KEY.toUpperCase(),
      "skill-workshop-notice:skill-workshop-review:",
      "skill-workshop-notice:skill-workshop-review:not-a-uuid",
      `${NOTE_KEY}:assistant`,
      `x${NOTE_KEY}`,
      "skill-workshop-notice:0357efcc-6ce0-4f3f-9f39-c9cd6905189a",
    ]) {
      const row = {
        ...NOTE_1006,
        idempotencyKey: key,
        __openclaw: { ...NOTE_1006.__openclaw, idempotencyKey: key },
      };
      expect(skillNoteOf(row, false)).toBeNull();
    }
  });

  it("a reply the gateway kept after an abort names its run there, so it stays the run's reply", () => {
    const kept = {
      role: "assistant",
      content: [{ type: "text", text: "Two folders were skipped because" }],
      api: "openai-responses",
      provider: "openclaw",
      model: "gateway-injected",
      stopReason: "stop",
      timestamp: 2_000,
      openclawAbort: { aborted: true, origin: "rpc", runId: "send-1" },
      __openclaw: { id: "kept-1" },
    };
    expect(mapHistory([kept], ANY)[0]!.runless).toBeUndefined();
    expect(mapHistory([kept], ANY)[0]!.skillNote).toBeUndefined();
  });
});

describe("F-560: the note's exact form", () => {
  it("text one character off isn't the note's", () => {
    const variants = [
      `${NOTE_TEXT} `,
      ` ${NOTE_TEXT}`,
      NOTE_TEXT.replace("💾 ", ""),
      NOTE_TEXT.replace("created", "Created"),
      NOTE_TEXT.replace("created", "deleted"),
      NOTE_TEXT.replace("`trail-check`", "trail-check"),
      NOTE_TEXT.replace("`trail-check`", "`Trail-Check`"),
      NOTE_TEXT.replace(" (check", "(check"),
      NOTE_TEXT.replace("(check", "( check"),
      NOTE_TEXT.replace("hike)", "hike )"),
      NOTE_TEXT.replace("hike)", "hike) "),
      NOTE_TEXT.replace('Say "undo"', "Say undo"),
      NOTE_TEXT.replace("change.", "change"),
      '💾 Learned: . Say "undo" to revert this skill change.',
      '💾 Learned: created `trail-check` ()". Say "undo" to revert this skill change.',
      '💾 Learned: created `trail-check`;. Say "undo" to revert this skill change.',
      '💾 Learned: created `trail-check` (a);  updated `b`. Say "undo" to revert this skill change.',
    ];
    for (const text of variants) {
      expect(text).not.toBe(NOTE_TEXT);
      expect(skillNoteChanges(text), text).toBeNull();
    }
  });

  it("the exact form round-trips, with or without reasons", () => {
    expect(skillNoteChanges(NOTE_TEXT)).toEqual([
      { action: "created", name: "trail-check", summary: "check the trail before a hike" },
    ]);
    expect(
      skillNoteChanges(
        '💾 Learned: restored `a1`; updated `b-2`. Say "undo" to revert this skill change.',
      ),
    ).toEqual([
      { action: "restored", name: "a1" },
      { action: "updated", name: "b-2" },
    ]);
  });

  it("more than 8 skills, or a text past its bound, shows as the message it is", () => {
    const many = Array.from({ length: 9 }, (_, index) => `created \`s${index}\``).join("; ");
    expect(
      skillNoteChanges(`💾 Learned: ${many}. Say "undo" to revert this skill change.`),
    ).toBeNull();
    const long = `💾 Learned: created \`a\` (${"x".repeat(4_000)}). Say "undo" to revert this skill change.`;
    expect(skillNoteChanges(long)).toBeNull();
  });
});

describe("F-560: the folded line's words", () => {
  it("says what was saved or changed, by name", () => {
    const one = (action: "created" | "updated" | "archived" | "restored") => [
      { skills: [{ name: "trail-check", action }] },
    ];
    expect(skillNoteWords(one("created"))).toBe("Saved a skill: trail-check");
    expect(skillNoteWords(one("updated"))).toBe("Changed a skill: trail-check");
    expect(skillNoteWords(one("archived"))).toBe("Changed a skill: trail-check");
    expect(skillNoteWords(one("restored"))).toBe("Changed a skill: trail-check");
    expect(
      skillNoteWords([
        {
          skills: [
            { name: "a", action: "created" },
            { name: "b", action: "updated" },
          ],
        },
        { skills: [{ name: "c", action: "created" }] },
      ]),
    ).toBe("Saved 2 skills: a, c · Changed a skill: b");
  });
});

/** A task whose listed preview is what the gateway lists, and its loaded history. */
const task = (preview: string | null, updatedAt: number | null): Task =>
  ({ key: "agent:main:t", botId: "main", title: "T", preview, updatedAt }) as unknown as Task;
/** `marked`: the client expects the gateway's mark, as it does on OpenClaw 2026.11.10. */
const loaded = (rows: unknown[], hasMore = false, marked = false): Transcript =>
  ({
    items: mapHistory(rows, { skillNotesMarked: marked, ...ANY }),
    hasMore,
  }) as unknown as Transcript;
const LISTED_NOTE =
  '💾 Learned: created trail-check (check the trail before a hike). Say "undo" to revert this skill change.';
/** No update this device followed: no update line anywhere. */
const NO_UPDATES = { updated: [], gatewayId: "gw-a", mainKey: "agent:main:t" };

describe("F-560: the note doesn't mark the task unread", () => {
  it("a read-only viewer that read the reply has read the task through the note the gateway marks", () => {
    const rows = [realNote[0], { ...NOTE_1110, timestamp: NOTE_1006.timestamp }];
    const at = NOTE_1006.timestamp + 5;
    const seen = realNote[0]!.timestamp;
    const read = (seenAt: number, preview = LISTED_NOTE, hasMore = false, history = rows) =>
      seenThroughSkillNote(task(preview, at), seenAt, loaded(history, hasMore, true), NO_UPDATES);
    expect(read(seen)).toBe(at);
    // One that read before the reply hasn't.
    expect(read(seen - 1)).toBe(seen - 1);
    // Nor when the listed row has something newer than the note.
    expect(read(seen, "Newer")).toBe(seen);
    // A note alone on a page that isn't the whole history proves nothing.
    expect(read(seen, LISTED_NOTE, true, [rows[1]])).toBe(seen);
    expect(read(seen, LISTED_NOTE, false, [rows[1]])).toBe(at);
  });

  it("an unmarked note (OpenClaw 2026.10.6), which a bot can write, is still to read", () => {
    const at = NOTE_1006.timestamp + 5;
    const seen = realNote[0]!.timestamp;
    expect(seenThroughSkillNote(task(LISTED_NOTE, at), seen, loaded(realNote), NO_UPDATES)).toBe(
      seen,
    );
  });
});

describe("F-560: the note's mark is kept whole in the state", () => {
  it("the review's id, the longest skill name and the longest bot id survive the state's bounds", () => {
    const name = `a${"b".repeat(62)}`;
    const agentId = "c".repeat(128);
    const text = `💾 Learned: updated \`${name}\`. Say "undo" to revert this skill change.`;
    const row = {
      ...withText(NOTE_1110, text),
      openclawDeliveryMirror: {
        ...NOTE_1110.openclawDeliveryMirror,
        data: {
          ...NOTE_1110.openclawDeliveryMirror.data,
          agentId,
          skills: [{ name, action: "updated" }],
        },
      },
    };
    const items = mapHistory([row], { skillNotesMarked: true, ...ANY });
    expect(items[0]!.skillNote).toEqual({
      reviewId: REVIEW,
      skills: [{ name, action: "updated" }],
      agentId,
    });
    const transcript = { items } as unknown as Transcript;
    const kept = enforceState({ transcripts: { t: transcript } } as never) as unknown as {
      transcripts: Record<string, Transcript>;
    };
    expect(kept.transcripts.t!.items[0]!.skillNote).toEqual(items[0]!.skillNote);
  });
});

describe("F-560: a folded note's words are never cut", () => {
  const sized = (chars: number) => {
    const head = "💾 Learned: created `a` (";
    const tail = '). Say "undo" to revert this skill change.';
    const base = jsonTextLength(`${head}${tail}`);
    return `${head}${"x".repeat(chars - base)}${tail}`;
  };
  const kept = (text: string) => {
    const items = mapHistory([withText(NOTE_1006, text)], ANY);
    const state = enforceState({
      transcripts: { t: { items } as unknown as Transcript },
    } as never) as unknown as { transcripts: Record<string, Transcript> };
    return { item: items[0]!, kept: state.transcripts.t!.items[0]! };
  };

  it("folds a note only as long as the state keeps a text block whole", () => {
    expect(MAX_SKILL_NOTE_CHARS).toBeLessThanOrEqual(MAX_TEXT_BLOCK_CHARS);
    const longest = sized(MAX_SKILL_NOTE_CHARS);
    expect(jsonTextLength(longest)).toBe(MAX_SKILL_NOTE_CHARS);
    const { item, kept: inState } = kept(longest);
    expect(item.skillNote).toBeDefined();
    expect(inState.cut).toBeUndefined();
    expect(inState.blocks[0]).toMatchObject({ kind: "text", text: longest });
  });

  it("a note one character longer is the message it is, kept whole", () => {
    const longer = sized(MAX_SKILL_NOTE_CHARS + 1);
    const { item, kept: inState } = kept(longer);
    expect(item.skillNote).toBeUndefined();
    expect(inState.cut).toBeUndefined();
    expect(inState.blocks[0]).toMatchObject({ kind: "text", text: longer });
  });
});

describe("F-560 F-590: a read-only viewer's read goes past any run of quiet lines", () => {
  // The task is the main bot's main conversation, where an update this device followed wrote its
  // notice: a reply, then the update line and the skill note, in either order.
  const KEY = "agent:main:t";
  const RUN = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
  const T = 1_795_000_000_000;
  const UPDATED = {
    updated: [{ gatewayId: "gw-a", runId: RUN, to: "2026.11.10", at: 1, succeededAt: T + 190 }],
    gatewayId: "gw-a",
    mainKey: KEY,
  };
  const UPDATE_TEXT = "✅ OpenClaw updated.";
  const update = (at: number) => ({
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
  const reply = { ...realNote[0]!, timestamp: T + 100 };
  /** The gateway's marked note, as OpenClaw 2026.11.10 writes it. */
  const note = (at: number) => ({ ...NOTE_1110, timestamp: at });
  /** A bot's channel copy in the note's exact form: the note's fields, no run, no mark. */
  const copy = (at: number) => ({ ...withText(channelCopy, NOTE_TEXT), timestamp: at });
  /** As `unreadSeenOf` reads it: past skill notes, then past update lines. */
  const seenThrough = (
    rows: unknown[],
    preview: string,
    seenAt: number,
    scope: typeof UPDATED | typeof NO_UPDATES = UPDATED,
    /** The client expects the mark (OpenClaw 2026.11.10, after its hello), else not (2026.10.6). */
    marked = true,
  ) => {
    const listed = task(preview, T + 400);
    const transcript = loaded(rows, false, marked);
    return seenThroughUpdateNotice(
      listed,
      seenThroughSkillNote(listed, seenAt, transcript, scope),
      transcript,
      scope,
    );
  };

  it("reply, update line, skill note: read through", () => {
    expect(seenThrough([reply, update(T + 200), note(T + 300)], LISTED_NOTE, T + 100)).toBe(
      T + 400,
    );
  });

  it("reply, skill note, update line: read through", () => {
    expect(seenThrough([reply, note(T + 200), update(T + 300)], UPDATE_TEXT, T + 100)).toBe(
      T + 400,
    );
  });

  it("read before the reply, or an update line this device didn't follow: still unread", () => {
    expect(seenThrough([reply, update(T + 200), note(T + 300)], LISTED_NOTE, T + 99)).toBe(T + 99);
    expect(
      seenThrough([reply, update(T + 200), note(T + 300)], LISTED_NOTE, T + 100, NO_UPDATES),
    ).toBe(T + 100);
  });

  it("a bot's message in the note's shape between them counts as words", () => {
    const words = { ...channelCopy, timestamp: T + 250 };
    expect(seenThrough([reply, update(T + 200), words, note(T + 300)], LISTED_NOTE, T + 100)).toBe(
      T + 100,
    );
  });

  it("a row the gateway cut stops the walk: it is still to read", () => {
    /** The row as `chat.history` gives one it cut to its display length. */
    const cut = <T extends { __openclaw: object }>(row: T): T => ({
      ...row,
      __openclaw: { ...row.__openclaw, truncated: true },
    });
    // The same runs read through uncut.
    expect(
      seenThrough([reply, update(T + 200), note(T + 250), note(T + 300)], LISTED_NOTE, T + 100),
    ).toBe(T + 400);
    expect(
      seenThrough([reply, note(T + 200), update(T + 250), note(T + 300)], LISTED_NOTE, T + 100),
    ).toBe(T + 400);
    // A cut row in the middle of either run: unread.
    expect(
      seenThrough(
        [reply, update(T + 200), cut(note(T + 250)), note(T + 300)],
        LISTED_NOTE,
        T + 100,
      ),
    ).toBe(T + 100);
    expect(
      seenThrough(
        [reply, note(T + 200), cut(update(T + 250)), note(T + 300)],
        LISTED_NOTE,
        T + 100,
      ),
    ).toBe(T + 100);
  });

  it("2026.10.6: a bot's copy in the note's exact form is still to read, in either order", () => {
    // On a client that takes the unmarked form for the note, the copy is a skill note item, but
    // nothing vouches for it: it stops the walk.
    const old = (rows: unknown[], preview: string) =>
      seenThrough(rows, preview, T + 100, UPDATED, false);
    expect(old([reply, update(T + 200), copy(T + 300)], LISTED_NOTE)).toBe(T + 100);
    expect(old([reply, copy(T + 200), update(T + 300)], UPDATE_TEXT)).toBe(T + 100);
    expect(old([reply, update(T + 200), copy(T + 250), copy(T + 300)], LISTED_NOTE)).toBe(T + 100);
  });
});

/** One change as `skills.workshop.changes` lists it on both versions: the review's, in task `KEY`. */
const change = (fields: Record<string, unknown> = {}) => ({
  id: "c707cace-ad6d-4306-91fd-f5b3959f7c5f",
  agentId: "otto",
  skillName: "trail-check",
  action: "create",
  actor: "review",
  summary: "check the trail before a hike",
  createdAtMs: 1795618562900,
  sessionKey: KEY,
  runId: `skill-workshop-review:${REVIEW}`,
  ...fields,
});
const changes =
  (...list: unknown[]) =>
  () => ({ changes: list });
const noteItem = (transcript: { items: { id: string; skillNote?: unknown }[] }) =>
  transcript.items.find((item) => item.id.startsWith(NOTE_ID));
/** A gateway that serves `rows` as the task's history, and the bot's skill changes. */
function serving(rows: () => unknown[], list: () => unknown, version = "test") {
  const gateway = grantingGateway();
  const hello = gateway.connectReply;
  gateway.connectReply = (params, url) => {
    const reply = hello(params, url);
    if (!reply.ok) return reply;
    const payload = reply.payload as ReturnType<typeof helloOk>;
    return { ok: true, payload: { ...payload, server: { ...payload.server, version } } };
  };
  gateway.handlers["chat.history"] = () => ({ messages: rows(), hasMore: false });
  gateway.handlers["skills.workshop.changes"] = list;
  return gateway;
}

describe("F-560: a note folds only when the gateway's skill changes show its review wrote it (#875)", () => {
  it("F-560: a row in the note's exact form with no matching change stays a message", async () => {
    // The review's change in another task, made by the bot itself, or with other words: none is
    // the note's.
    for (const list of [
      changes(),
      changes(change({ sessionKey: "agent:otto:other" })),
      changes(change({ actor: "agent" })),
      changes(change({ runId: `skill-workshop-review:${REVIEW.replace("0", "1")}` })),
      changes(change({ summary: "check the weather" })),
      () => ({}),
    ]) {
      const gateway = serving(() => realNote, list);
      const { client, transcript } = await openTask({ gateway });
      expect(noteItem(transcript())).toMatchObject({ blocks: [{ text: NOTE_TEXT }] });
      expect(noteItem(transcript())!.skillNote).toBeUndefined();
      expect(gateway.calls("skills.workshop.changes")).toEqual([{ agentId: "otto", limit: 500 }]);
      client.stop();
    }
  });

  it("F-560: a real note folds once the list confirms it, drawn folded from the start, read once", async () => {
    let rows: unknown[] = realNote.slice(0, 1);
    const answer = deferred<unknown>();
    const gateway = serving(
      () => rows,
      () => answer.promise,
    );
    const { client, transcript } = await openTask({ gateway });
    expect(gateway.calls("skills.workshop.changes")).toHaveLength(0);
    // The note comes about 30 seconds after the run, as the gateway writes it.
    const drawnUnfolded: unknown[] = [];
    const stop = client.store.subscribe((state) => {
      const note = noteItem(state.transcripts[KEY]!);
      if (note && !note.skillNote) drawnUnfolded.push(note);
    });
    rows = realNote;
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => gateway.calls("skills.workshop.changes").length === 1);
    await sleep(30);
    expect(noteItem(transcript())).toBeUndefined();
    answer.resolve(changes(change())());
    await until(() => noteItem(transcript()) !== undefined);
    expect(noteItem(transcript())!.skillNote).toMatchObject({ reviewId: REVIEW, agentId: null });
    expect(drawnUnfolded).toEqual([]);
    // Later reads of the task's history fold it again without asking.
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => gateway.calls("chat.history").length === 3);
    await sleep(30);
    expect(noteItem(transcript())!.skillNote).toBeDefined();
    expect(gateway.calls("skills.workshop.changes")).toHaveLength(1);
    stop();
    client.stop();
  });

  it("F-560: a later row naming a confirmed review in other words stays a message", async () => {
    const other = {
      ...NOTE_1006,
      content: [
        {
          type: "text",
          text: '💾 Learned: created `trail-check` (wire the deposit). Say "undo" to revert this skill change.',
        },
      ],
      __openclaw: {
        ...(NOTE_1006 as { __openclaw: object }).__openclaw,
        id: "a0ther-row",
        seq: 22,
      },
    };
    let rows: unknown[] = realNote;
    const gateway = serving(() => rows, changes(change()));
    const { transcript } = await openTask({ gateway });
    await until(() => noteItem(transcript())?.skillNote !== undefined);
    rows = [...realNote, other];
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => transcript().items.some((item) => item.id.startsWith("a0ther-row")));
    expect(
      transcript().items.find((item) => item.id.startsWith("a0ther-row"))!.skillNote,
    ).toBeUndefined();
    expect(noteItem(transcript())!.skillNote).toBeDefined();
  });

  it("F-560: a failed or refused read leaves the row a message, and the next history read settles it", async () => {
    for (const failure of [
      new GatewayError({ code: "INVALID_REQUEST", message: "missing scope: operator.read" }),
      new Error("socket closed"),
    ]) {
      let reads = 0;
      const gateway = serving(
        () => realNote,
        () => {
          reads += 1;
          if (reads === 1) throw failure;
          return { changes: [change()] };
        },
      );
      const { client, transcript } = await openTask({ gateway });
      expect(noteItem(transcript())!.skillNote).toBeUndefined();
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => noteItem(transcript())?.skillNote !== undefined);
      expect(reads).toBe(2);
      client.stop();
    }
  });

  it("F-560: a verdict goes with its connection: after a reconnect, to the same gateway or another at its address, the list is read again", async () => {
    for (const identity of ["gateway-test", "gateway-other"]) {
      let list: unknown[] = [change()];
      const gateway = serving(
        () => realNote,
        () => ({ changes: list }),
      );
      const { client, transcript } = await openTask({ gateway });
      expect(noteItem(transcript())!.skillNote).toBeDefined();
      list = [];
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: identity });
      gateway.dropAll();
      await until(() => gateway.calls("skills.workshop.changes").length === 2);
      await until(() => noteItem(transcript())?.skillNote === undefined);
      client.stop();
    }
  });

  it("F-560: a slow list doesn't hold the history: the note shows as a message, and a later read folds it", async () => {
    let reads = 0;
    const gateway = serving(
      () => realNote,
      () => {
        reads += 1;
        return reads === 1 ? new Promise(() => {}) : { changes: [change()] };
      },
    );
    const asked = Date.now();
    const { client, transcript } = await openTask({ gateway });
    expect(Date.now() - asked).toBeLessThan(SKILL_REVIEWS_WAIT_MS + 1_000);
    expect(noteItem(transcript())).toMatchObject({ blocks: [{ text: NOTE_TEXT }] });
    expect(noteItem(transcript())!.skillNote).toBeUndefined();
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => noteItem(transcript())?.skillNote !== undefined);
    expect(reads).toBe(2);
    client.stop();
  });

  it("F-560: two rows of the same review, bot and text both fold, on one read", async () => {
    const again = {
      ...NOTE_1006,
      __openclaw: { ...(NOTE_1006 as { __openclaw: object }).__openclaw, id: "n0te-again" },
    };
    const gateway = serving(() => [...realNote, again], changes(change()));
    const { client, transcript } = await openTask({ gateway });
    const notes = transcript().items.filter((item) => item.skillNote);
    expect(notes.map((item) => item.id.split(":")[0])).toEqual([NOTE_ID, "n0te-again"]);
    expect(gateway.calls("skills.workshop.changes")).toHaveLength(1);
    client.stop();
  });

  it("F-560: a history mapped without the list's confirmation folds no note", () => {
    expect(mapHistory(realNote)[1]!.skillNote).toBeUndefined();
    expect(mapHistory([realNote[0], NOTE_1110], { skillNotesMarked: true })[1]!.skillNote).toBe(
      undefined,
    );
  });

  it("F-560: 2026.11.10's marked note folds when confirmed, and not with a mark naming another bot", async () => {
    const marked = (agentId: string) => ({
      ...NOTE_1110,
      openclawDeliveryMirror: {
        ...NOTE_1110.openclawDeliveryMirror,
        data: { ...NOTE_1110.openclawDeliveryMirror.data, agentId },
      },
    });
    for (const [agentId, folds] of [
      ["otto", true],
      ["main", false],
    ] as const) {
      const gateway = serving(
        () => [realNote[0], marked(agentId)],
        changes(change()),
        "2026.11.10",
      );
      const { client, transcript } = await openTask({ gateway });
      const note = transcript().items.at(-1)!;
      expect(note.skillNote?.agentId).toBe(folds ? "otto" : undefined);
      client.stop();
    }
  });

  it("rebuilds each review's note as the gateway writes it, from its own changes oldest first", () => {
    const at = (createdAtMs: number, fields: Record<string, unknown>) =>
      change({ createdAtMs, ...fields });
    // Newest first, as listed: a creation then an edit of the same skill keeps the creation; two
    // edits keep the latest; an empty reason is left out.
    const notes = reviewNotes(
      {
        changes: [
          at(5, { skillName: "packing-list", action: "patch", summary: "second" }),
          at(4, { skillName: "trail-check", action: "patch", summary: "tightened" }),
          at(3, { skillName: "packing-list", action: "write_file", summary: "first" }),
          at(2, { skillName: "old-route", action: "archive", summary: "  " }),
          at(1, { skillName: "trail-check", action: "create", summary: " check the trail " }),
          at(0, { runId: "skill-workshop-review:other", action: "restore" }),
          { ...change(), action: "rename" },
          null,
        ],
      },
      KEY,
    );
    expect(notes).toEqual(
      new Map([
        [
          REVIEW,
          '💾 Learned: created `trail-check` (check the trail); archived `old-route`; updated `packing-list` (second). Say "undo" to revert this skill change.',
        ],
        [
          "other",
          '💾 Learned: restored `trail-check` (check the trail before a hike). Say "undo" to revert this skill change.',
        ],
      ]),
    );
    expect(reviewNotes({ changes: [change()] }, KEY).get(REVIEW)).toBe(NOTE_TEXT);
  });
});
