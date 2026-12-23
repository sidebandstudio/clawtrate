// A published brief in the client's record of a task, and in the transcript it draws: from a
// snapshot, from the event that stores it and the pieces that come after, from a page of older
// history, through a snapshot taken again and with this device's credential hidden; a reply with
// no brief is drawn exactly as before; a routine due today is a source with no task; and a source
// of a kind this app doesn't know keeps its place in its row, which nothing a newer engine sends
// can break.
// And a brief routine's fields as the routines the app lists carry them.
import { HELD_MARK, initialState } from "@clawtrate/core";
import type { Brief, Message, ServerFrame, StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { routineOf } from "../src/commands/routines.ts";
import { welcomed } from "../src/fold/connection.ts";
import {
  applyEvents,
  fromSnapshot,
  shownRecord,
  withEarlier,
  withoutOwn,
  type TaskRecord,
} from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const task = {
  id: "t1",
  botId: "wren",
  title: "Morning brief",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 3,
};

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

const snapshot = (more: Partial<Snapshot> = {}): Snapshot => ({
  t: "task.snapshot",
  taskId: "t1",
  sequence: 10,
  task,
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
  ...more,
});

const message = (id: string, role: string, text: string, more: Partial<Message> = {}): Message => ({
  id,
  taskId: "t1",
  role,
  text,
  status: role === "bot" ? "whole" : "sent",
  turnId: role === "bot" ? "turn-1" : null,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  createdAt: 50,
  ordinal: 1,
  ...more,
});

let sequence = 10;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: 100 + sequence,
  payload,
});

/** A brief as the engine stores it on a reply (`Message.brief`). */
const BRIEF: Brief = {
  checkInId: "routine-1",
  title: "Thursday brief",
  sections: {
    needsYou: [
      {
        text: "Ada asks whether to keep two copies of the backup.",
        sources: [
          { kind: "request", turnId: "turn-9", requestId: "keep", taskId: "t9", botId: "ada" },
        ],
        actions: [{ kind: "answer", turnId: "turn-9", requestId: "keep", taskId: "t9" }],
      },
    ],
    today: [
      {
        text: "The heat pump visit is at 2 PM.",
        sources: [
          { kind: "task", taskId: "t7", botId: "otto" },
          { kind: "message", messageId: "m7", taskId: "t7", botId: "otto" },
          { kind: "file", fileId: "f7", taskId: "t7", botId: "otto" },
        ],
      },
    ],
    overnight: [],
  },
  read: {
    since: 40,
    bots: 2,
    overnight: { handed: 20, total: 21 },
    questions: { handed: 1, total: 1 },
  },
};

/** The same brief as the app keeps it beside the reply's words. */
const KEPT = {
  routineId: "routine-1",
  title: "Thursday brief",
  needsYou: [
    {
      text: "Ada asks whether to keep two copies of the backup.",
      sources: [
        { kind: "request", turnId: "turn-9", requestId: "keep", taskId: "t9", botId: "ada" },
      ],
      answers: [{ turnId: "turn-9", requestId: "keep", taskId: "t9" }],
    },
  ],
  today: [
    {
      text: "The heat pump visit is at 2 PM.",
      sources: [
        { kind: "task", taskId: "t7", botId: "otto" },
        { kind: "message", messageId: "m7", taskId: "t7", botId: "otto" },
        { kind: "file", fileId: "f7", taskId: "t7", botId: "otto" },
      ],
      answers: [],
    },
  ],
  overnight: [],
  read: {
    since: 40,
    bots: 2,
    overnight: { handed: 20, total: 21 },
    questions: { handed: 1, total: 1 },
  },
};

const WORDS = "## Thursday brief\n\n- Ada asks whether to keep two copies of the backup. [1]";

const shown = (record: TaskRecord) => transcriptOf("t1", record, 0);
const item = (record: TaskRecord, id: string) => shown(record).items.find((each) => each.id === id);

describe("#3365: a published brief in the client's record", () => {
  it("#3365: the app keeps the newest 48 brief rows across a history page and the older replies' words", () => {
    const rows = Array.from({ length: 8 }, () => BRIEF.sections.needsYou[0]!);
    const full = { ...BRIEF, sections: { needsYou: rows, today: rows, overnight: rows } };
    const messages = [1, 2, 3].map((ordinal) =>
      message("m" + ordinal, "bot", WORDS + ordinal, { ordinal, brief: full }),
    );
    const record = fromSnapshot(snapshot({ messages }));
    const { items } = shown(record);
    expect(
      items.map(
        ({ routineBrief: b }) => b!.needsYou.length + b!.today.length + b!.overnight.length,
      ),
    ).toEqual([0, 24, 24]);
    expect(items[0]!.cut).toContain("routineBrief.needsYou[8<]");
    expect(items[0]!.blocks).toEqual([{ kind: "text", text: WORDS + 1, messageId: "m1" }]);
    expect(items[1]!.cut).toBeUndefined();
    expect(items[2]!.cut).toBeUndefined();
    expect(full.sections.needsYou).toHaveLength(8);
  });

  it("#3365: comes from the snapshot, beside the reply's words, and a reply with none is drawn as before", () => {
    const record = fromSnapshot(
      snapshot({
        messages: [
          message("m1", "person", "Write my brief.", { checkInId: "routine-1", ordinal: 1 }),
          message("m2", "bot", WORDS, { brief: BRIEF, ordinal: 2 }),
          message("m3", "bot", "Anything else?", { ordinal: 3 }),
        ],
      }),
    );
    const brief = item(record, "m2")!;
    expect(brief.routineBrief).toEqual(KEPT);
    expect(brief.blocks).toEqual([{ kind: "text", text: WORDS, messageId: "m2" }]);
    expect(item(record, "m3")).not.toHaveProperty("routineBrief");
    expect(item(record, "m1")).not.toHaveProperty("routineBrief");
  });

  it("#3365: comes from the event that stores the reply, and stays through the record's later events and a snapshot taken again", () => {
    const stored = applyEvents(fromSnapshot(snapshot()), [
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: WORDS,
        status: "whole",
        ordinal: 2,
        brief: BRIEF,
      }),
      // A later piece under the same id changes nothing of a whole reply, as the engine keeps it.
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: "Other words",
        status: "whole",
        ordinal: 2,
      }),
    ]);
    expect(item(stored, "m2")?.routineBrief).toEqual(KEPT);
    expect(stored.messages[0]?.text).toBe(WORDS);

    const again = fromSnapshot(snapshot({ messages: [...stored.messages] }), stored);
    expect(item(again, "m2")?.routineBrief).toEqual(KEPT);
  });

  it("#3365: is the one its reply's first row carried: a reply stored while streaming gets none from its whole row", () => {
    // As the engine's projector writes it: the brief is set when the row is first written.
    const streamed = applyEvents(fromSnapshot(snapshot()), [
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: "Wri",
        status: "streaming",
        ordinal: 2,
      }),
      event("bot.message", {
        messageId: "m2",
        turnId: "turn-1",
        text: WORDS,
        status: "whole",
        ordinal: 2,
        brief: BRIEF,
      }),
    ]);
    expect(item(streamed, "m2")).not.toHaveProperty("routineBrief");
  });

  it("#3365: comes from a page of older history", () => {
    const held = fromSnapshot(
      snapshot({
        messages: [message("m3", "bot", "Anything else?", { ordinal: 3 })],
        earlier: true,
      }),
    );
    const page = {
      messages: [message("m2", "bot", WORDS, { brief: BRIEF, ordinal: 2 })],
      turns: [],
      items: [],
      requests: [],
      earlier: false,
    };
    const joined = withEarlier(held, page);
    expect(item(joined, "m2")?.routineBrief).toEqual(KEPT);
    expect(item(joined, "m3")).not.toHaveProperty("routineBrief");
  });

  it("#3365: hides this device's credential in its title and rows, and never in its ids", () => {
    const own = "own-token-7f3a91c2";
    const hide = (text: string) => withoutOwn(text, own);
    const leaked: Brief = {
      ...BRIEF,
      title: `Brief for ${own}`,
      sections: {
        ...BRIEF.sections,
        today: [{ ...BRIEF.sections.today[0]!, text: `Use ${own} at 2 PM.` }],
      },
    };
    const record = fromSnapshot(
      snapshot({ messages: [message("m2", "bot", WORDS, { brief: leaked, ordinal: 2 })] }),
    );
    const brief = item(shownRecord(record, hide), "m2")!.routineBrief!;
    expect(brief.title).toBe(`Brief for ${HELD_MARK}`);
    expect(brief.today[0]?.text).toBe(`Use ${HELD_MARK} at 2 PM.`);
    expect(brief.needsYou).toEqual(KEPT.needsYou);
    expect(JSON.stringify(brief)).not.toContain(own);
    // Nothing to hide: the same record.
    const clean = fromSnapshot(
      snapshot({ messages: [message("m2", "bot", WORDS, { brief: BRIEF, ordinal: 2 })] }),
    );
    expect(shownRecord(clean, hide)).toBe(clean);
  });

  it("#3365: keeps a routine due today, which has no task, with its bot and when it is due", () => {
    const withRoutine = {
      ...BRIEF,
      sections: {
        needsYou: [],
        today: [
          {
            text: "The backup check runs at 3 AM.",
            sources: [{ kind: "routine", checkInId: "routine-2", botId: "otto", at: 3_600_000 }],
          },
        ],
        overnight: [],
      },
      read: { ...BRIEF.read, routines: { handed: 3, total: 5 } },
    } as Brief;
    const record = fromSnapshot(
      snapshot({ messages: [message("m2", "bot", WORDS, { brief: withRoutine, ordinal: 2 })] }),
    );
    const brief = item(record, "m2")!.routineBrief!;
    expect(brief.today).toEqual([
      {
        text: "The backup check runs at 3 AM.",
        sources: [{ kind: "routine", routineId: "routine-2", botId: "otto", at: 3_600_000 }],
        answers: [],
      },
    ]);
    expect(brief.read.routines).toEqual({ handed: 3, total: 5 });
  });

  it("#3365: keeps the row and its count of sources when a source is of a kind this app doesn't know, or lacks what its kind needs", () => {
    const newer = {
      ...BRIEF,
      sections: {
        needsYou: [],
        today: [
          {
            text: "Two emails from the school came in.",
            sources: [
              { kind: "mail", account: "home", messageId: "x1" },
              { kind: "task", taskId: "t7", botId: "otto" },
              { kind: "routine", checkInId: "routine-2", botId: "otto" },
              { kind: "file", fileId: 42, taskId: "t7", botId: "otto" },
              "not a source",
            ],
            actions: [
              { kind: "open", taskId: "t7" },
              { kind: "answer", turnId: "turn-9", requestId: "keep", taskId: "t9" },
            ],
          },
          { text: "Only a source this app can't read.", sources: [{ kind: "calendar", id: "e1" }] },
        ],
        overnight: [],
        later: [{ text: "A section added after this app.", sources: [] }],
      },
    } as unknown as Brief;
    const record = fromSnapshot(
      snapshot({ messages: [message("m2", "bot", WORDS, { brief: newer, ordinal: 2 })] }),
    );
    const brief = item(record, "m2")!.routineBrief!;
    expect(brief.today).toEqual([
      {
        text: "Two emails from the school came in.",
        sources: [
          { kind: "unknown" },
          { kind: "task", taskId: "t7", botId: "otto" },
          { kind: "unknown" },
          { kind: "unknown" },
          { kind: "unknown" },
        ],
        answers: [{ turnId: "turn-9", requestId: "keep", taskId: "t9" }],
      },
      { text: "Only a source this app can't read.", sources: [{ kind: "unknown" }], answers: [] },
    ]);
    // A section added after this app is in the reply's words only.
    expect(Object.keys(brief)).toEqual([
      "routineId",
      "title",
      "needsYou",
      "today",
      "overnight",
      "read",
    ]);
    // Hiding this device's credential goes through it too.
    const hidden = shownRecord(record, (text) => withoutOwn(text, "own-token-7f3a91c2"));
    expect(item(hidden, "m2")?.routineBrief).toEqual(brief);
  });

  it("#3365: never breaks the transcript, whatever shape a brief comes in", () => {
    for (const odd of [
      { checkInId: "routine-1", title: "Brief" },
      { checkInId: 7, title: null, sections: "none", read: [] },
      { sections: { needsYou: [null, 3, { text: 5, sources: "x", actions: {} }] } },
    ]) {
      const record = fromSnapshot(
        snapshot({
          messages: [
            message("m2", "bot", WORDS, { brief: odd as unknown as Brief, ordinal: 2 }),
            message("m3", "bot", "Anything else?", { ordinal: 3 }),
          ],
        }),
      );
      const own = shownRecord(record, (text) => withoutOwn(text, "own-token-7f3a91c2"));
      const items = shown(own).items;
      expect(items.map((each) => each.id)).toEqual(["m2", "m3"]);
      expect(items[0]?.routineBrief?.read).toMatchObject({ since: expect.any(Number) });
    }
    const rows = item(
      fromSnapshot(
        snapshot({
          messages: [
            message("m2", "bot", WORDS, {
              brief: {
                sections: { needsYou: [null, { text: 5, sources: "x", actions: {} }] },
              } as unknown as Brief,
              ordinal: 2,
            }),
          ],
        }),
      ),
      "m2",
    )!.routineBrief!.needsYou;
    expect(rows).toEqual([
      { text: "", sources: [], answers: [] },
      { text: "", sources: [], answers: [] },
    ]);
  });
});

describe("#3365: whether the engine keeps briefs", () => {
  const welcome = (more: Record<string, unknown> = {}) =>
    ({
      t: "welcome",
      protocol: 1,
      engineId: "e1",
      startId: "s1",
      version: "1",
      scopes: ["operate", "manage"],
      ...more,
    }) as Extract<ServerFrame, { t: "welcome" }>;

  it("#4124: what this device may do with Google accounts and phones' codes is what its engine says", () => {
    const said = (more = {}) => {
      const { googleAccounts, phoneCodes } = welcomed(initialState.connection, welcome(more), 0);
      return { googleAccounts, phoneCodes };
    };
    // Not known before any hello.
    expect(initialState.connection.googleAccounts).toBeUndefined();
    expect(said()).toEqual({ googleAccounts: false, phoneCodes: false });
    expect(said({ connections: true, phoneCodes: true })).toEqual({
      googleAccounts: true,
      phoneCodes: true,
    });
  });

  it("#3365: is its welcome's `briefs`, and false for an engine from before", () => {
    expect(welcomed(initialState.connection, welcome({ briefs: true }), 0).briefs).toBe(true);
    expect(welcomed(initialState.connection, welcome(), 0).briefs).toBe(false);
  });
});

describe("#3558: whether the engine's brief routines can name their chat", () => {
  const welcome = (more: Record<string, unknown> = {}) =>
    ({
      t: "welcome",
      protocol: 1,
      engineId: "e1",
      startId: "s1",
      version: "1",
      scopes: ["operate", "manage"],
      briefs: true,
      ...more,
    }) as Extract<ServerFrame, { t: "welcome" }>;
  const said = (more: Record<string, unknown>) =>
    welcomed(initialState.connection, welcome(more), 0).briefRoutines;

  it("#3558: is its welcome's `briefRoutines`, and false for an engine from before or any other value", () => {
    expect(said({ briefRoutines: true })).toBe(true);
    expect(said({})).toBe(false);
    for (const odd of ["true", 1, {}, null]) expect(said({ briefRoutines: odd })).toBe(false);
    // Each welcome says it again: a later engine without it reads as false.
    const first = welcomed(initialState.connection, welcome({ briefRoutines: true }), 0);
    expect(welcomed(first, welcome(), 1).briefRoutines).toBe(false);
  });

  it("#3890: whether it writes a proposal's receipt is its welcome's `proposalReceipts`, false for an engine from before", () => {
    const receipts = (more: Record<string, unknown>) =>
      welcomed(initialState.connection, welcome(more), 0).proposalReceipts;
    expect(receipts({ proposalReceipts: true })).toBe(true);
    // An engine from before, such as one rolled back to, says nothing: the card offers no press.
    expect(receipts({ briefRoutines: true })).toBe(false);
    for (const odd of ["true", 1, {}, null])
      expect(receipts({ proposalReceipts: odd })).toBe(false);
    const first = welcomed(initialState.connection, welcome({ proposalReceipts: true }), 0);
    expect(welcomed(first, welcome(), 1).proposalReceipts).toBe(false);
  });
});

describe("#3558: a brief with no routine behind it", () => {
  it("#3558: is kept and drawn as a brief, its routine null", () => {
    const record = fromSnapshot(
      snapshot({
        messages: [
          message("m1", "person", "Write me a brief."),
          message("m2", "bot", WORDS, {
            // An engine with no routine behind a brief sends its routine as null.
            brief: { ...BRIEF, checkInId: null },
            ordinal: 2,
          }),
        ],
      }),
    );
    const brief = item(record, "m2")!;
    expect(brief.routineBrief).toEqual({ ...KEPT, routineId: null });
    expect(brief.blocks).toEqual([{ kind: "text", text: WORDS, messageId: "m2" }]);
    expect(brief).not.toHaveProperty("cut");
  });

  it("#3558: reads a routine id that is not a plain string as null, and keeps the brief", () => {
    for (const odd of [7, {}, { toString: "routine-1" }, [], true, "", undefined]) {
      const record = fromSnapshot(
        snapshot({
          messages: [
            message("m2", "bot", WORDS, {
              brief: { ...BRIEF, checkInId: odd } as unknown as Brief,
              ordinal: 2,
            }),
          ],
        }),
      );
      expect(item(record, "m2")!.routineBrief).toEqual({ ...KEPT, routineId: null });
    }
    // A string is only ever an id compared with a routine's, never a key looked up.
    for (const id of ["constructor", "__proto__"]) {
      const record = fromSnapshot(
        snapshot({
          messages: [
            message("m2", "bot", WORDS, { brief: { ...BRIEF, checkInId: id }, ordinal: 2 }),
          ],
        }),
      );
      expect(item(record, "m2")!.routineBrief).toEqual({ ...KEPT, routineId: id });
    }
  });
});

describe("#3365: a brief routine's fields in the routines the app lists", () => {
  const checkIn = {
    id: "routine-1",
    botId: "wren",
    name: "Morning brief",
    text: "Write my brief.",
    schedule: { kind: "cron" as const, expression: "30 7 * * 1-5", timeZone: "UTC" },
    target: "one-task" as const,
    taskId: null,
    enabled: true,
    pausedReason: null,
    nextRunAt: 1_000,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    madeBy: "person" as const,
  };

  it("#3365: carries a brief's purpose, reads and delivery as checkin.get gives them", () => {
    const routine = routineOf({
      ...checkIn,
      purpose: "brief",
      reads: [{ kind: "overnight" }, { kind: "tasks" }],
      deliver: { chat: true, phone: true },
    });
    expect(routine).toMatchObject({
      purpose: "brief",
      reads: [{ kind: "overnight" }, { kind: "tasks" }],
      deliver: { chat: true, phone: true },
      delivery: "none",
      target: "other",
    });
  });

  it("#3365: has none of them on any other routine", () => {
    const routine = routineOf(checkIn);
    expect(routine).not.toHaveProperty("purpose");
    expect(routine).not.toHaveProperty("reads");
    expect(routine).not.toHaveProperty("deliver");
  });

  it("#3365: leaves out a kind of read this app doesn't know", () => {
    const routine = routineOf({
      ...checkIn,
      purpose: "brief",
      reads: [{ kind: "overnight" }, { kind: "mail" } as never],
      deliver: { chat: true, phone: false },
    });
    expect(routine.reads).toEqual([{ kind: "overnight" }]);
  });
});
