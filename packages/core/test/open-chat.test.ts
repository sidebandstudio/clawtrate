// A bot team's open chat (#4322) as it is drawn, from the chat's transcript and the two reads of it.
import { describe, expect, it } from "vitest";
import {
  onlyWriting,
  openChat,
  type InterSessionMessage,
  type Run,
  type TeamAsked,
  type TeamEntry,
  type TeamItem,
  type Transcript,
  type TranscriptItem,
} from "../src/index.ts";

const item = (id: string, at: number, more: Partial<TranscriptItem> = {}): TranscriptItem => ({
  ...{ id, role: "user", timestamp: at, blocks: [{ kind: "text", text: id }], model: null },
  ...more,
});
const lead = (id: string, at: number, runId: string, more: Partial<TranscriptItem> = {}) =>
  item(id, at, { role: "assistant", runId, ...more });
const back = (id: string, at: number, more: Partial<TranscriptItem> = {}) =>
  item(id, at, { sender: "bot", ...more });

/** A call that asked a bot: its task has the call's id. */
const called = (botId: string, taskId: string, at: number, status = "done") =>
  ({
    ...{ id: `tool:${taskId}`, kind: "tool", toolName: "sessions_send", toolCallId: `c-${taskId}` },
    ...{ status, startedAt: at, endedAt: null },
    messaged: { botId, taskId, asked: `Ask ${botId}` },
  }) as unknown as Run["steps"][number];
const run = (id: string, anchorItemId: string, more: Partial<Run> = {}) =>
  ({
    ...{ id, state: "completed", anchorItemId, startedAt: 1, endedAt: 2, steps: [], text: "" },
    ...{ textItemId: null, textComplete: true, error: null, pendingCards: [] },
    ...more,
  }) as unknown as Run;

const answer = (taskKey: string, botId: string, at: number, more: object = {}) =>
  ({
    ...{ id: `${taskKey}:reply`, at, n: at, botId, taskKey, kind: "answer", text: `${botId} says` },
    ...{ asked: { at: 1, runId: "r1", messageId: null }, pictures: [], files: [] },
    ...more,
  }) as TeamEntry;
const stands = (
  taskKey: string,
  botId: string,
  state: TeamAsked["state"],
  asked: Partial<TeamAsked["asked"]> = {},
  ended: Partial<Run> | null = null,
): TeamAsked => ({
  ...{ taskKey, botId, state, actions: 1 },
  asked: { at: 10, runId: "r1", messageId: null, ...asked },
  run: ended && run(`run-${taskKey}`, "x", ended),
});

function chat(
  items: TranscriptItem[],
  runs: Run[],
  cameFrom: Record<string, string> = {},
  more: Partial<Transcript> = {},
): Transcript {
  const interSession = Object.entries(cameFrom).map(
    ([itemId, sourceSessionKey]) => ({ itemId, sourceSessionKey }) as InterSessionMessage,
  );
  return {
    ...{ sessionKey: "chat", status: "ready", items, runs, interSession, hasMore: false },
    ...{ approvals: [], questions: [], outbox: [], live: null, ...more },
  } as unknown as Transcript;
}

/** Each row as one word: what it is, and of which bots. */
const rows = (items: TeamItem[]) =>
  items.map(({ id, team }) => {
    switch (team?.kind) {
      case undefined:
        return id;
      case "asked":
        return `asked ${team.asks.map((ask) => ask.botId).join("+")}`;
      case "lead":
        return `${team.closing ? "box" : team.head ? "lead" : "more"} ${id}`;
      case "to":
        return `@${team.botId} ${id}`;
      case "stopped":
        return "stopped";
      default:
        return `${team!.kind} ${team!.ask.botId}`;
    }
  });
const closingOf = (items: TeamItem[]) =>
  items.flatMap(({ team }) => (team?.kind === "lead" && team.closing ? [team.closing] : []));

const TWO = [called("june", "t-june", 10), called("otto", "t-otto", 11)];

describe("a bot team's open chat", () => {
  it("#4322: what the lead asked at once is one line, each answer is its bot's, and the closing one is boxed with who answered", () => {
    const transcript = chat(
      [
        item("hi", 1),
        lead("on it", 12, "r1", { followsCall: "c-t-otto" }),
        back("m-june", 20),
        lead("one", 21, "r2"),
        back("m-otto", 30),
        lead("done", 31, "r3"),
      ],
      [run("r1", "hi", { steps: TWO }), run("r2", "m-june"), run("r3", "m-otto")],
      { "m-june": "t-june", "m-otto": "t-otto" },
    );
    const asked = [stands("t-june", "june", "answered"), stands("t-otto", "otto", "answered")];
    const {
      items,
      transcript: drawn,
      atWork,
    } = openChat(transcript, "pip", { entries: [], asked });
    expect(rows(items)).toEqual([
      ...["hi", "asked june+otto", "lead on it", "answer june", "lead one", "answer otto"],
      "box done",
    ]);
    expect(closingOf(items)).toEqual([
      {
        answered: [
          { botId: "june", row: "team-answer:t-june" },
          { botId: "otto", row: "team-answer:t-otto" },
        ],
        out: [],
        later: [],
      },
    ]);
    expect(atWork).toBeNull();
    // The calls and the messages that brought the answers back are drawn by those rows alone.
    expect(drawn.runs.flatMap(({ steps }) => steps)).toEqual([]);
    expect(drawn.interSession).toEqual([]);
    // Before the reads come, the chat's own messages say the same.
    const early = openChat(transcript, "pip", { entries: [], asked: [] });
    expect(rows(early.items)).toEqual(rows(items));
  });

  it("#4322: nothing is said of a bot whose state isn't known, nor that one didn't answer that did", () => {
    const one = chat(
      [item("hi", 1), back("m-june", 20), lead("one", 21, "r2")],
      [run("r1", "hi", { steps: TWO }), run("r2", "m-june")],
      { "m-june": "t-june" },
    );
    expect(rows(openChat(one, "pip", { entries: [], asked: [] }).items)).toEqual([
      ...["hi", "asked june+otto", "answer june", "lead one"],
    ]);
    // Otto's answer went to a call that waited: the chat has no message of it.
    const waited = chat(
      [item("hi", 1), lead("done", 40, "r1", { followsCall: "c-t-otto" })],
      [run("r1", "hi", { steps: TWO })],
    );
    const entries = [answer("t-june", "june", 20)];
    const june = stands("t-june", "june", "answered");
    const closing = (asked: TeamAsked[]) =>
      closingOf(openChat(waited, "pip", { entries, asked }).items);
    expect(closing([june])).toEqual([]);
    for (const otto of [
      stands("t-otto", "otto", "answered", {}, { endedAt: 30 }),
      stands("t-otto", "otto", "gone"),
    ])
      expect(closing([june, otto])).toMatchObject([{ answered: [{ botId: "june" }], out: [] }]);
    // A run of the lead's that said nothing isn't its last word while someone may be out.
    const silent = chat(
      [item("hi", 1), back("m-june", 20)],
      [run("r1", "hi", { steps: TWO }), run("r2", "m-june")],
      { "m-june": "t-june" },
    );
    expect(openChat(silent, "pip", { entries: [], asked: [] }).quiet.has("r2")).toBe(true);
  });

  it("#4322: words said while a bot was still out never close, however its run then ended", () => {
    const otto = { botId: "otto", taskKey: "t-otto", runId: "run-t-otto", was: "working" as const };
    const items = [item("hi", 1), back("m-june", 20), lead("Otto is still out", 21, "r2")];
    const runs = [run("r1", "hi", { steps: TWO }), run("r2", "m-june")];
    const closing = (state: TeamAsked["state"], endedAt: number, more: TranscriptItem[] = []) =>
      closingOf(
        openChat(chat([...items, ...more], runs, { "m-june": "t-june" }), "pip", {
          entries: [],
          asked: [
            stands("t-june", "june", "answered"),
            stands("t-otto", "otto", state, {}, { endedAt }),
          ],
        }).items,
      );
    const stop = item("stop", 30, { role: "system", teamStopped: [otto] });
    expect(closing("stopped", 30, [stop])).toEqual([]);
    expect(closing("stopped", 30)).toEqual([]);
    expect(closing("failed", 30)).toEqual([]);
    // It had ended before the lead spoke: the lead closed without it.
    expect(closing("stopped", 15)).toMatchObject([{ out: ["otto"] }]);
  });

  it("#4322: a run stopped in its own chat has its row, unless a Stop's line here names it", () => {
    const handedTo = { botId: "june", taskKey: "t-june", state: "open" } as const;
    const named = { runId: null, messageId: "and you?", at: 5 };
    const drawn = (ended: Partial<Run> | null, stops: TranscriptItem[] = []) =>
      rows(
        openChat(chat([item("and you?", 5, { handedTo }), ...stops], []), "pip", {
          entries: [],
          asked: [stands("t-june", "june", "stopped", named, ended)],
        }).items,
      );
    const stop = (runId: string, was: "working" | "answered" = "working") =>
      item("stop", 9, {
        role: "system",
        teamStopped: [{ botId: "june", taskKey: "t-june", runId, was }],
      });
    expect(drawn({ endedAt: 9 })).toEqual(["@june and you?", "ended june"]);
    // Taken back before it began: there is no run.
    expect(drawn(null)).toEqual(["@june and you?", "ended june"]);
    expect(drawn({ endedAt: 9 }, [stop("run-t-june")])).toEqual(["@june and you?", "stopped"]);
    expect(drawn(null, [stop("gone")])).toEqual(["@june and you?", "stopped"]);
    // That Stop was of a run before this one.
    expect(drawn({ endedAt: 12 }, [stop("earlier")])).toEqual([
      ...["@june and you?", "stopped", "ended june"],
    ]);
  });

  it("#4322: a bot at work is in the line, with those asked beside it, when the run that asked isn't loaded", () => {
    const { atWork } = openChat(chat([item("later", 100)], [], {}, { hasMore: true }), "pip", {
      entries: [answer("t-june", "june", 20)],
      asked: [stands("t-june", "june", "answered"), stands("t-otto", "otto", "working")],
    });
    expect(atWork).toMatchObject({ alone: false, startedAt: 10 });
    expect(atWork!.members.map(({ botId, state }) => [botId, state])).toEqual([
      ...[
        ["pip", "waiting"],
        ["june", "answered"],
        ["otto", "working"],
      ],
    ]);
  });

  it("#4322: an answer whose request nothing else holds is still drawn", () => {
    const { items } = openChat(chat([item("later", 100)], []), "pip", {
      entries: [answer("t-june", "june", 20)],
      asked: [],
    });
    expect(rows(items)).toEqual(["asked june", "answer june", "later"]);
  });

  it("#4322: words the lead is still writing are no reason to draw the chat again, all else is", () => {
    const writing = (text: string, more: Partial<Run> = {}) =>
      run("r1", "hi", {
        ...{ state: "running", steps: TWO, text, textItemId: "m1", textComplete: false },
        ...more,
      });
    const before = chat([item("hi", 1)], [writing("Go")]);
    const after = (more: Partial<Transcript>) => ({ ...before, loadedAt: 9, ...more });
    expect(onlyWriting(before, after({ runs: [writing("Go on Thursday")] }))).toBe(true);
    for (const other of [
      { runs: [writing("Go", { steps: [...TWO, called("june", "t-3", 12, "running")] })] },
      { runs: [writing("Go", { state: "waiting" })] },
      { runs: [writing("Go", { textItemId: "m2" })] },
      { runs: [...before.runs, run("r2", "hi")] },
      { items: [...before.items, item("more", 5)] },
    ])
      expect(onlyWriting(before, after(other))).toBe(false);
  });

  it("#4322: an answer a call waited for, which the chat has no message of, stands where it was said, whole", () => {
    const transcript = chat(
      [item("hi", 1), lead("done", 40, "r1", { followsCall: "c-t-otto" })],
      [run("r1", "hi", { steps: TWO })],
    );
    const file = { name: "a.csv" } as never;
    const { items } = openChat(transcript, "pip", {
      entries: [
        answer("t-june", "june", 20, { files: [file], cut: true }),
        answer("t-otto", "otto", 30),
      ],
      asked: [stands("t-june", "june", "answered"), stands("t-otto", "otto", "answered")],
    });
    expect(rows(items)).toEqual([
      ...["hi", "asked june+otto", "answer june", "answer otto", "box done"],
    ]);
    expect(items[2]!.team).toMatchObject({ text: "june says", files: [file], cut: true });
  });

  it("#4322: an answer to the lead alone, or while another is still out, gets no box", () => {
    const alone = chat([item("hi", 1), lead("yes", 2, "r1")], [run("r1", "hi")]);
    expect(rows(openChat(alone, "pip", { entries: [], asked: [] }).items)).toEqual([
      "hi",
      "lead yes",
    ]);
    const out = chat(
      [item("hi", 1), back("m-june", 20), lead("one", 21, "r2")],
      [run("r1", "hi", { steps: TWO }), run("r2", "m-june")],
      { "m-june": "t-june" },
    );
    const { items, atWork } = openChat(out, "pip", {
      entries: [answer("t-june", "june", 20)],
      asked: [stands("t-june", "june", "answered"), stands("t-otto", "otto", "working")],
    });
    expect(closingOf(items)).toEqual([]);
    expect(atWork).toEqual({
      alone: false,
      startedAt: 1,
      members: [
        { botId: "pip", state: "waiting", at: null, row: null },
        { botId: "june", state: "answered", at: 20, row: "team-answer:t-june" },
        { botId: "otto", state: "working", at: null, row: null },
      ],
    });
  });

  it("#4322: a run that failed has its row and the box says who didn't answer, until a late answer: then it is there, and the lead's second closing has the box", () => {
    const failed = { state: "failed", error: { kind: "usage-limit" } } as Partial<Run>;
    const items = [
      item("hi", 1),
      back("m-june", 20),
      back("no-otto", 25, { unfinishedIn: "t-otto" }),
      lead("first", 31, "r3"),
    ];
    const runs = [run("r1", "hi", { steps: TWO }), run("r3", "no-otto")];
    const from = { "m-june": "t-june", "no-otto": "t-otto" };
    const june = stands("t-june", "june", "answered");
    const before = openChat(chat(items, runs, from), "pip", {
      entries: [answer("t-june", "june", 20)],
      asked: [june, stands("t-otto", "otto", "failed", {}, failed)],
    });
    expect(rows(before.items)).toEqual([
      ...["hi", "asked june+otto", "answer june", "ended otto", "box first"],
    ]);
    expect(closingOf(before.items)).toMatchObject([{ out: ["otto"], later: [] }]);

    const late = {
      entries: [answer("t-june", "june", 20), answer("t-otto", "otto", 50, { late: true })],
      asked: [june, stands("t-otto", "otto", "answered")],
    };
    const came = [...items, back("m-otto", 50)];
    const all = { ...from, "m-otto": "t-otto" };
    const after = openChat(
      chat(came, [...runs, run("r4", "m-otto", { state: "running", textComplete: false })], all),
      "pip",
      late,
    );
    expect(rows(after.items).slice(-2)).toEqual(["box first", "answer otto"]);
    expect(closingOf(after.items)).toMatchObject([{ out: [], later: [{ botId: "otto" }] }]);
    const twice = openChat(
      chat([...came, lead("second", 60, "r4")], [...runs, run("r4", "m-otto")], all),
      "pip",
      late,
    );
    expect(rows(twice.items).slice(-3)).toEqual(["lead first", "answer otto", "box second"]);
    expect(twice.lastAnswer).toBe("second");
  });

  it("#4322: a message to one bot has the lead in none of it", () => {
    const handedTo = { botId: "june", taskKey: "t-june", state: "open" } as const;
    const transcript = chat([item("and you?", 5, { handedTo })], []);
    const named = { runId: null, messageId: "and you?", at: 5 };
    const { items, atWork } = openChat(transcript, "pip", {
      entries: [],
      asked: [stands("t-june", "june", "waiting", named)],
    });
    expect(rows(items)).toEqual(["@june and you?", "needs june"]);
    expect(atWork).toEqual({
      ...{ alone: true, startedAt: 5 },
      members: [{ botId: "june", state: "needs", at: null, row: "team-needs:t-june" }],
    });
  });

  it("#3617: a lead that waits for someone else's answer alone is at work, and needs the person for their own", () => {
    const card = (id: string, answer: boolean) => ({
      id,
      you: { answer, decline: true, team: true },
    });
    const lead = (...approvals: ReturnType<typeof card>[]) => {
      const pendingCards = approvals.map(({ id }) => ({ id, kind: "approval" as const, since: 1 }));
      const waiting = run("r1", "hi", { state: "waiting", endedAt: null, pendingCards });
      const shown = chat([item("hi", 1)], [waiting], {}, { approvals: approvals as never });
      const asked = [stands("t-june", "june", "working")];
      return openChat(shown, "pip", { entries: [], asked }).atWork!.members[0]!.state;
    };
    expect(lead(card("a", false))).toBe("working");
    expect(lead(card("a", false), card("b", true))).toBe("needs");
    expect(lead(card("a", true))).toBe("needs");
    // Where the run names no card, nothing says it is someone else's.
    expect(lead()).toBe("needs");
  });

  it("#4322: words the lead is still writing aren't shown, and its run's call that waits makes it wait", () => {
    const steps = [called("june", "t-june", 10, "running")];
    const working = run("r1", "hi", {
      ...{ state: "running", steps, text: "Half a sen", textItemId: "half", textComplete: false },
    });
    const transcript = chat([item("hi", 1), lead("half", 12, "r1")], [working]);
    const drawn = openChat(transcript, "pip", {
      entries: [],
      asked: [stands("t-june", "june", "working")],
    });
    expect(rows(drawn.items)).toEqual(["hi", "asked june"]);
    expect(drawn.transcript.runs[0]).toMatchObject({ text: "", textItemId: null, steps: [] });
    expect(drawn.atWork!.members.map(({ state }) => state)).toEqual(["waiting", "working"]);
    expect(drawn.lastAnswer).toBeNull();
  });

  it("#4322: a settled request stands where it was asked, one that waits after everything said", () => {
    const transcript = chat(
      [item("hi", 1), lead("on it", 12, "r1", { followsCall: "c-t-otto" })],
      [run("r1", "hi", { steps: TWO })],
    );
    const request = (taskKey: string, botId: string, at: number, status: string) =>
      ({
        ...{ id: `${taskKey}:r`, at, n: at, botId, taskKey, kind: "approval" },
        ...{ asked: { at: 10, runId: "r1", messageId: null }, card: { status } },
      }) as TeamEntry;
    const { items } = openChat(transcript, "pip", {
      entries: [request("t-june", "june", 14, "allowed"), request("t-otto", "otto", 13, "pending")],
      asked: [stands("t-june", "june", "working"), stands("t-otto", "otto", "waiting")],
    });
    expect(rows(items)).toEqual([
      ...["hi", "asked june+otto", "lead on it", "request june", "needs otto"],
    ]);
  });

  it("#4322: what is older than the messages shown waits for them", () => {
    const transcript = chat([item("later", 100)], [], {}, { hasMore: true });
    const read = {
      entries: [answer("t-june", "june", 20)],
      asked: [stands("t-june", "june", "answered")],
    };
    expect(rows(openChat(transcript, "pip", read).items)).toEqual(["later"]);
    expect(rows(openChat({ ...transcript, hasMore: false }, "pip", read).items)).toEqual([
      ...["asked june", "answer june", "later"],
    ]);
  });

  it("#4322: a Stop's line goes to the answer of each bot that had one", () => {
    const teamStopped = [
      { botId: "otto", taskKey: "t-otto", runId: "o", was: "working" as const },
      { botId: "june", taskKey: "t-june", runId: "j", was: "answered" as const },
    ];
    const transcript = chat(
      [item("hi", 1), back("m-june", 20), item("stop", 30, { role: "system", teamStopped })],
      [run("r1", "hi", { steps: TWO })],
      { "m-june": "t-june" },
    );
    const { items, atWork } = openChat(transcript, "pip", {
      entries: [],
      asked: [stands("t-june", "june", "answered"), stands("t-otto", "otto", "stopped")],
    });
    expect(items.at(-1)!.team).toMatchObject({
      kind: "stopped",
      rows: [
        { botId: "otto", row: null },
        { botId: "june", row: "team-answer:t-june" },
      ],
    });
    expect(atWork).toBeNull();
  });

  it("#4322: a lead's run that only waits for the others ends in silence, and its last one is told of", () => {
    const items = [item("q", 1), back("a-june", 20), back("a-otto", 30)];
    const runs = [
      run("r1", "q", { steps: TWO }),
      run("r2", "a-june"),
      run("r3", "a-otto", { endedAt: 31 }),
    ];
    const from = { "a-june": "t-june", "a-otto": "t-otto" };
    const read = (otto: TeamAsked["state"]) => ({
      entries: [],
      asked: [stands("t-june", "june", "answered"), stands("t-otto", "otto", otto)],
    });
    expect([...openChat(chat(items, runs, from), "pip", read("answered")).quiet]).toEqual([
      "r1",
      "r2",
    ]);
    // With one still out, the newest run's end is no news either.
    const until = chat(items.slice(0, 2), runs.slice(0, 2), { "a-june": "t-june" });
    expect(openChat(until, "pip", read("working")).quiet.has("r2")).toBe(true);
  });
});

it("#8111: the team shows a paused helper's queued work as paused and its active run as working", () => {
  const transcript = chat(
    [item("hi", 1)],
    [run("r1", "hi", { steps: [called("june", "request", 2)] })],
  );
  const state = (status: TeamAsked["state"]) =>
    openChat(transcript, "pip", { entries: [], asked: [stands("request", "june", status)] }, [
      "june",
    ]).atWork?.members.find((member) => member.botId === "june")?.state;
  expect(state("queued")).toBe("paused");
  expect(state("working")).toBe("working");
  expect(state("waiting")).toBe("needs");
});
