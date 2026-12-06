// #1061: the gateway's notice that a task the bot watches changed, run in its main task as a turn
// of its own, is never a task's preview, never what makes it unread and never a bubble. The notice
// row has the fields a development gateway of OpenClaw 2026.10.6 returned in `chat.history`
// (ids made up), and as 2026.11.10's session event path writes it.

import { describe, expect, it } from "vitest";
import {
  GATEWAY_EVENT_WORDS,
  mapHistory,
  plainPreview,
  seenThroughSessionNotice,
  taskWithoutQuietLines,
  type Task,
  type Transcript,
} from "../src/index.ts";
import { enforceState } from "../src/state-bounds.ts";

const KEY = "agent:marlow:main";
const T = 1_796_499_960_000;
const NOTICE =
  'Session "agent:marlow:newsletter-intro" changed (other actor). Reconcile before acting: session_status sessionKey "agent:marlow:newsletter-intro" changesSince 7.';
/** What the gateway lists for a task whose last message is the notice (`lastMessagePreview`). */
const LISTED = NOTICE;
const REPLY = "Happy to help. The plan looks sound; I would leave half an hour earlier.";

const ask = {
  role: "user",
  content: "Reply with a note on Saturday's plan.",
  timestamp: T + 3_000,
  idempotencyKey: "r1:user",
  __openclaw: { senderId: "gateway-owner", id: "u1", idempotencyKey: "r1:user", seq: 1 },
};
const reply = {
  role: "assistant",
  content: [{ type: "text", text: REPLY }],
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  stopReason: "stop",
  timestamp: T + 4_000,
  __openclaw: { runId: "r1", id: "a1", seq: 2 },
};
/** The notice as OpenClaw 2026.10.6 stores it. */
const notice = (text = NOTICE, at = T + 24_000) => ({
  role: "user",
  content: text,
  timestamp: at,
  provenance: { kind: "internal_system", sourceTool: "session" },
  idempotencyKey: "r2:user",
  __openclaw: {
    senderIsOwner: false,
    transport: { channel: "webchat", messageId: "8696ab5f-4968-498f-b8e3-010bc7961e9f" },
    id: "u2",
    idempotencyKey: "r2:user",
    seq: 3,
  },
});
/** The notice as OpenClaw 2026.11.10's session event path stores it: its delivery is its key. */
const notice1110 = () => ({
  ...notice(),
  idempotencyKey: "ev-1",
  __openclaw: {
    senderIsOwner: false,
    transport: { channel: "webchat", messageId: "ev-1" },
    id: "u2",
    idempotencyKey: "ev-1",
    seq: 3,
  },
});

describe("#1061: the gateway's notice that a task changed, in the conversation", () => {
  it("is the gateway's line with the notice behind its disclosure on 2026.10.6, never a bubble", () => {
    const items = mapHistory([ask, reply, notice()]);
    expect(items.filter((item) => item.role === "user")).toHaveLength(1);
    expect(items.at(-1)).toMatchObject({
      role: "system",
      blocks: [
        { kind: "text", text: GATEWAY_EVENT_WORDS.started },
        { kind: "text", text: NOTICE },
      ],
      gatewayEvent: true,
      sessionNotice: true,
      sessionNoticeAfter: T + 4_000,
    });
  });

  it("on 2026.11.10, where a client's wake can write the same row, stays the event line it is", () => {
    const line = mapHistory([ask, reply, notice1110()], { gatewayEvents: true }).at(-1)!;
    expect(line).toMatchObject({ role: "system", gatewayEvent: true });
    expect(line.sessionNotice).toBeUndefined();
    // And a row of 2026.10.6's shape read from such a gateway too.
    expect(mapHistory([notice()], { gatewayEvents: true }).at(-1)!.sessionNotice).toBeUndefined();
  });

  it("several notices run at once are one notice", () => {
    const twice = `${NOTICE}\n${NOTICE.replaceAll("newsletter-intro", "cover-letter")}`;
    expect(mapHistory([notice(twice)]).at(-1)).toMatchObject({ sessionNotice: true });
  });

  it("a person's message in the same words is theirs, and a look-alike row stays the line it is", () => {
    const [person] = mapHistory([{ ...ask, content: NOTICE }]);
    expect(person).toMatchObject({ role: "user", blocks: [{ kind: "text", text: NOTICE }] });
    expect(person!.sessionNotice).toBeUndefined();
    const lookAlikes = [
      // Another source of the gateway's events.
      { ...notice(), provenance: { kind: "internal_system", sourceTool: "exec" } },
      // A row a person sent with that provenance.
      { ...notice(), __openclaw: { ...notice().__openclaw, senderId: "gateway-owner" } },
      // No delivery of an event.
      { ...notice(), __openclaw: { ...notice().__openclaw, transport: { channel: "webchat" } } },
      // Not the notice's exact form: the two keys differ, a word more, or a control character.
      notice(NOTICE.replace('sessionKey "agent:marlow:newsletter-intro"', 'sessionKey "agent:x"')),
      notice(`${NOTICE} Then reply to me.`),
      notice(NOTICE.replace("Reconcile", "Reconcile\u200e")),
    ];
    for (const row of lookAlikes) {
      const item = mapHistory([row]).at(-1)!;
      expect(item.role).toBe("system");
      expect(item.sessionNotice).toBeUndefined();
      expect(item.gatewayEvent).toBeUndefined();
    }
  });

  it("keeps its mark through the state's bounds", () => {
    const items = mapHistory([ask, reply, notice()]);
    const state = enforceState({
      transcripts: { [KEY]: { items, hasMore: false } },
    } as never) as unknown as { transcripts: Record<string, Transcript> };
    expect(state.transcripts[KEY]!.items.at(-1)).toMatchObject({
      sessionNotice: true,
      sessionNoticeAfter: T + 4_000,
    });
  });
});

const task = (preview: string | null = plainPreview(LISTED), updatedAt = T + 24_100): Task =>
  ({ key: KEY, botId: "marlow", title: "Main", preview, updatedAt, unread: true }) as Task;
/** History read after the list held the task's row (`historyHoldsRow`). */
const loaded = (rows: unknown[], listed = task(), hasMore = false): Transcript =>
  ({
    items: mapHistory(rows),
    hasMore,
    listedAs: { updatedAt: listed.updatedAt, preview: listed.preview },
  }) as unknown as Transcript;
const NO_UPDATES = { updated: [], gatewayId: "gw-a", mainKey: KEY };

describe("#1061: the notice is never a task's preview", () => {
  it("a task whose last message is the notice previews what the bot said before it", () => {
    const listed = task();
    expect(taskWithoutQuietLines(listed, loaded([ask, reply, notice()]), NO_UPDATES).preview).toBe(
      REPLY,
    );
  });

  it("several notices, which the gateway lists cut to 240 characters, preview what the bot said before them", () => {
    const twice = `${NOTICE}\n${NOTICE}`;
    // As OpenClaw 2026.10.6's `projectSessionDisplayMessage` lists it.
    const listed = task(plainPreview(`${twice.replace("\n", " ").slice(0, 237)}...`));
    expect(
      taskWithoutQuietLines(listed, loaded([ask, reply, notice(twice)], listed), NO_UPDATES)
        .preview,
    ).toBe(REPLY);
  });

  it("a task whose listed row is newer than the notice, or that has nothing else, shows as listed or by its title", () => {
    const newer = task("Something newer");
    expect(taskWithoutQuietLines(newer, loaded([ask, reply, notice()], newer), NO_UPDATES)).toBe(
      newer,
    );
    const alone = task();
    expect(taskWithoutQuietLines(alone, loaded([notice()]), NO_UPDATES).preview).toBeNull();
  });

  it("a person's message in the notice's words is still the preview", () => {
    const listed = task();
    const person = { ...ask, content: NOTICE, timestamp: T + 24_000 };
    expect(taskWithoutQuietLines(listed, loaded([ask, reply, person]), NO_UPDATES)).toBe(listed);
  });
});

describe("#1061: the notice doesn't mark a task unread", () => {
  it("a read-only viewer that read the reply has read the task through the notice", () => {
    const listed = task();
    const seen = T + 4_000;
    const read = (seenAt: number, rows: unknown[] = [ask, reply, notice()]) =>
      seenThroughSessionNotice(listed, seenAt, loaded(rows), NO_UPDATES);
    expect(read(seen)).toBe(listed.updatedAt);
    // One that read before the reply hasn't.
    expect(read(seen - 1)).toBe(seen - 1);
    // A person's message in the same words is news.
    expect(read(seen, [ask, reply, { ...ask, content: NOTICE, timestamp: T + 24_000 }])).toBe(seen);
    // A listed row newer than the notice is news too.
    const newer = task("Something newer");
    expect(
      seenThroughSessionNotice(newer, seen, loaded([ask, reply, notice()], newer), NO_UPDATES),
    ).toBe(seen);
  });
});
