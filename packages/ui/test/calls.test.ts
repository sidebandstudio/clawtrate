// A task's calls in its chat: where each held call's row sits, which messages fold under it, and
// what the row says.
import {
  initialState,
  type ConnectionState,
  type TaskCall,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { canOperate } from "../src/access.ts";
import {
  botAnswering,
  requestOpen,
  CALL_WORDS,
  callOffer,
  callSubject,
  callTime,
  foldCalls,
  heardSplit,
  subjectFloor,
} from "../src/calls.ts";

const item = (
  id: string,
  at: number,
  words: string,
  extra: Partial<TranscriptItem> = {},
): TranscriptItem => ({
  id,
  role: "user",
  timestamp: at,
  blocks: [{ kind: "text", text: words }],
  model: null,
  messageId: id,
  ...extra,
});
const reply = (id: string, at: number, words: string, extra: Partial<TranscriptItem> = {}) =>
  item(id, at, words, { role: "assistant", ...extra });

const call = (id: string, startedAt: number, extra: Partial<TaskCall> = {}): TaskCall => ({
  id,
  startedAt,
  endedAt: startedAt + 60_000,
  ended: "hung-up",
  incomplete: false,
  subject: null,
  speech: "local",
  voice: null,
  pace: 1,
  feedback: null,
  ...extra,
});

describe("foldCalls", () => {
  it("puts each held call's row at its first message and folds its messages under it", () => {
    const items = [
      item("a", 1, "Hello"),
      item("b", 10, "Spoken", { callId: "c1" }),
      item("typed", 11, "Typed during the call"),
      reply("c", 12, "Reply", { callId: "c1" }),
    ];
    const fold = foldCalls({ items, calls: [call("c1", 9)], hasMore: false });
    expect([...fold.folded]).toEqual([
      ["b", "c1"],
      ["c", "c1"],
    ]);
    expect(fold.before.get("b")?.map((each) => each.id)).toEqual(["c1"]);
    expect(fold.said.get("c1")?.map((each) => each.id)).toEqual(["b", "c"]);
    // A message typed during the call carries no call and stays in the chat.
    expect(fold.folded.has("typed")).toBe(false);
  });

  it("draws a message whose call is no longer held as an ordinary message, under no row", () => {
    const items = [item("old", 1, "From a call the task no longer keeps", { callId: "gone" })];
    const fold = foldCalls({ items, calls: [call("c1", 5)], hasMore: false });
    expect(fold.folded.size).toBe(0);
    expect(fold.said.has("gone")).toBe(false);
  });

  it("places a call with nothing said before what came after it began, or last", () => {
    const items = [item("a", 1, "One"), item("b", 20, "Two")];
    const fold = foldCalls({
      items,
      calls: [call("quiet", 10), call("late", 30)],
      hasMore: false,
    });
    expect(fold.before.get("b")?.map((each) => each.id)).toEqual(["quiet"]);
    expect(fold.after.map((each) => each.id)).toEqual(["late"]);
  });

  it("#3502: a quiet call stays before the next call, even when its first line is folded", () => {
    const calls = [call("quiet", 10, { endedAt: 15 }), call("spoken", 20)];
    const line = item("line", 21, "Hello", { callId: "spoken" });
    const fold = foldCalls({ items: [item("a", 1, "Earlier"), line], calls, hasMore: false });
    expect(fold.before.get("line")?.map((each) => each.id)).toEqual(["quiet", "spoken"]);
    expect(fold.after).toEqual([]);
    const page = foldCalls({ items: [line], calls, hasMore: true });
    expect(page.before.get("line")?.map((each) => each.id)).toEqual(["spoken"]);
    expect(page.after).toEqual([]);
  });

  it("waits for the earlier page for a call with nothing said that began before what is shown", () => {
    const items = [item("a", 20, "One")];
    const calls = [call("before", 10)];
    expect(foldCalls({ items, calls, hasMore: true }).before.size).toBe(0);
    expect(foldCalls({ items, calls, hasMore: false }).before.get("a")?.[0]?.id).toBe("before");
  });

  it("moves a call's row to its first message as earlier pages are read", () => {
    const later = [reply("r", 12, "Reply", { callId: "c1" })];
    const calls = [call("c1", 9)];
    expect(foldCalls({ items: later, calls, hasMore: true }).before.has("r")).toBe(true);
    const all = [item("s", 10, "Spoken", { callId: "c1" }), ...later];
    const fold = foldCalls({ items: all, calls, hasMore: false });
    expect(fold.before.has("s")).toBe(true);
    expect(fold.before.has("r")).toBe(false);
  });

  it("folds what was said so far in a call still on, under its row", () => {
    const items = [item("s", 10, "Spoken", { callId: "live" }), item("t", 11, "Typed")];
    const fold = foldCalls({
      items,
      calls: [call("live", 9, { endedAt: null, ended: null })],
      hasMore: false,
    });
    expect(fold.before.get("s")?.[0]?.id).toBe("live");
    expect(fold.folded.has("t")).toBe(false);
  });

  it("is nothing without calls, as on an engine from before them", () => {
    const fold = foldCalls({ items: [item("a", 1, "x", { callId: "c" })], hasMore: false });
    expect(fold.folded.size).toBe(0);
  });
});

describe("the row's words", () => {
  it("says the subject, or the first words while there is none", () => {
    const said = [
      item("s", 1, "Check whether the nightly copy finished, then tell me how long it took"),
    ];
    expect(callSubject(call("c", 0, { subject: "Backups" }), said)).toBe("Backups");
    expect(callSubject(call("c", 0), said)).toBe(
      "Check whether the nightly copy finished, then tell me how…",
    );
    expect(callSubject(call("c", 0), [])).toBeNull();
    expect(subjectFloor("  \n…\n")).toBeNull();
    expect(subjectFloor("Plan the week")).toBe("Plan the week");
  });

  it("names the voice a call was spoken in, or the system's", () => {
    expect(CALL_WORDS.voice("Ava")).toBe("Ava voice");
    expect(CALL_WORDS.voice(null)).toBe("System voice");
  });

  it("says a call's length in minutes and seconds", () => {
    expect(callTime(0)).toBe("0:00");
    expect(callTime(192_400)).toBe("3:12");
    expect(callTime(3_729_000)).toBe("1:02:09");
  });

  it("#3502: the heard position counts leading spaces in the recorded reply", () => {
    const words = "  Hello!!";
    expect(heardSplit(reply("r", 1, words, { heardUpTo: 7 }))).toEqual({
      heard: "Hello",
      rest: "!!",
    });
    expect(heardSplit(reply("r", 1, words, { heardUpTo: 2 })).heard).toBe("");
    expect(heardSplit(reply("r", 1, words, { heardUpTo: words.length })).heard).toBe("Hello!!");
  });

  it("splits a cut reply where it was heard, from the record", () => {
    const words = "The oldest backups are from March. I can move them tonight.";
    const at = words.indexOf(" tonight");
    expect(heardSplit(reply("r", 1, words, { heardUpTo: at }))).toEqual({
      heard: "The oldest backups are from March. I can move them",
      rest: " tonight.",
    });
    expect(heardSplit(reply("r", 1, words))).toEqual({ heard: words, rest: "" });
    expect(heardSplit(reply("r", 1, words, { heardUpTo: 999 })).rest).toBe("");
  });
});

describe("botAnswering", () => {
  const runs = (...states: ("queued" | "running" | "waiting" | "stopping" | "completed")[]) =>
    states.map((state) => ({ state }));

  it("#3878: reading a reply aloud is answering, while nothing waits on the person", () => {
    expect(botAnswering("speaking", runs())).toBe(true);
    expect(botAnswering("speaking", runs("completed"))).toBe(true);
    expect(botAnswering("speaking", runs("stopping"))).toBe(true);
  });

  it("#3878 review: a turn waiting on the person comes before a reply still read aloud", () => {
    expect(botAnswering("speaking", runs("waiting"))).toBe(false);
    expect(botAnswering("speaking", runs("completed", "waiting", "queued"))).toBe(false);
  });

  it("#3878: a queued or running turn in the record is answering, also one a typed message started", () => {
    for (const phase of ["listening", "working"] as const) {
      expect(botAnswering(phase, runs("running"))).toBe(true);
      expect(botAnswering(phase, runs("completed", "queued"))).toBe(true);
    }
  });

  it("#3878: a turn waiting on the person, or stopping, is not answering", () => {
    for (const phase of ["listening", "working"] as const) {
      expect(botAnswering(phase, runs("waiting"))).toBe(false);
      expect(botAnswering(phase, runs("stopping"))).toBe(false);
    }
  });

  it("#3878 review: a question or approval open in the record means the bot waits, its run stopped or still read aloud", () => {
    for (const phase of ["listening", "working", "speaking"] as const) {
      expect(botAnswering(phase, runs("stopping"), true)).toBe(false);
      expect(botAnswering(phase, runs("completed"), true)).toBe(false);
      expect(botAnswering(phase, runs("running", "queued"), true)).toBe(false);
      expect(botAnswering(phase, runs(), true)).toBe(false);
    }
    const card = (status: string) => ({ status }) as never;
    expect(requestOpen({ questions: [card("pending")], approvals: [] })).toBe(true);
    expect(requestOpen({ questions: [card("cancelled")], approvals: [card("pending")] })).toBe(
      true,
    );
    expect(requestOpen({ questions: [card("answered")], approvals: [card("allowed")] })).toBe(
      false,
    );
  });

  it("#3878 review: a turn waiting on the person holds the ones queued after it: the bot waits", () => {
    for (const phase of ["listening", "working"] as const) {
      expect(botAnswering(phase, runs("waiting", "queued"))).toBe(false);
      expect(botAnswering(phase, runs("queued", "waiting"))).toBe(false);
      expect(botAnswering(phase, runs("waiting", "running"))).toBe(false);
    }
  });

  it("#3878: something said and sent is answering before its turn is in the record; listening with none is not", () => {
    expect(botAnswering("working", runs("completed"))).toBe(true);
    expect(botAnswering("listening", runs("completed"))).toBe(false);
    expect(botAnswering("listening", runs())).toBe(false);
  });
});

describe("callOffer", () => {
  const engine = (scopes: string[], change: Partial<ConnectionState> = {}): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    engine: true,
    calls: true,
    gatewayId: "engine",
    scopes,
    canOperate: scopes.includes("operate"),
    ...change,
  });
  /** Call on a task with a composer, `interactive` as the shell reads it. */
  const offer = (connection: ConnectionState) =>
    callOffer(connection, { interactive: canOperate(connection), elsewhere: false });

  it("#4175: an engine owner's or operate device's Call stays, disabled with no words, while the connection is away", () => {
    for (const scopes of [
      ["read", "operate", "manage", "owner"],
      ["read", "operate"],
    ]) {
      expect(offer(engine(scopes))).toEqual({ shown: true, disabled: false });
      for (const status of ["reconnecting", "connecting", "disconnected"] as const)
        expect(offer(engine(scopes, { status }))).toEqual({
          shown: true,
          disabled: true,
          reason: null,
        });
    }
  });

  it("#4175: a read-only engine device has no Call, online or not", () => {
    expect(offer(engine(["read"]))).toEqual({ shown: false });
    expect(offer(engine(["read"], { status: "reconnecting" }))).toEqual({ shown: false });
  });
});
