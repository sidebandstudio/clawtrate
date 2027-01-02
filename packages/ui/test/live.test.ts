// What the live conversation shows, derived from the engine's state alone
// (docs/design/conversation.md, sections 3, 5, 15, 16 and 17). Each check's
// title starts with the parity rows it covers.

import {
  emptyActivity,
  initialState,
  INTERACTIVE_SCOPES,
  newRun,
  LIVE_UPDATES_NOT_STARTED,
  READ_SCOPES,
  startQueuedRun,
  type Bot,
  type ClawtrateState,
  type ConnectionState,
  type HandoffStop,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Step,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { canOperate } from "../src/access.ts";
import { messageRefusal, refusalFor, size } from "../src/file-limits.ts";
import { availableScreen, sessionMac } from "../src/format.ts";
import { liveFlags, type SyncPhase } from "../src/live-flags.ts";
import {
  composerFor,
  currentRun,
  duration,
  elapsed,
  endingOf,
  folderExplains,
  folderNotice,
  folderWords,
  handoffLines,
  handoffWords,
  outgoingBubbles,
  pausedOn,
  sendName,
  shelfMessages,
  statusLineFor,
  stoppedWithLines,
  turnErrorOf,
} from "../src/live.ts";

const NOW = 1_800_000_000_000;

function transcript(runs: Run[], change: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:a",
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: NOW,
    runs,
    ...change,
  };
}

const run = (change: Partial<Run> = {}): Run =>
  newRun(
    "run-1",
    { state: "running", origin: "local", bound: true, reportedStartAt: NOW - 42_000, ...change },
    NOW - 42_000,
  );

function step(name: string, args: Record<string, unknown>, change: Partial<Step> = {}): Step {
  const text = JSON.stringify(args);
  return {
    id: `tool:${name}`,
    kind: "tool",
    title: name,
    toolName: name,
    toolCallId: name,
    status: "running",
    startedAt: NOW,
    endedAt: null,
    argsText: { text, totalChars: text.length },
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    ...change,
  };
}

const question = (status: QuestionCard["status"] = "pending"): QuestionCard => ({
  id: "q-1",
  runId: "run-1",
  status,
  questions: [],
  createdAt: NOW,
  expiresAt: null,
  answers: null,
  submitting: false,
  error: null,
  raw: null,
  ordinary: true,
  sent: null,
  settledBy: [],
});

const message = (change: Partial<OutgoingMessage>): OutgoingMessage => ({
  id: "m-1",
  text: "Hello",
  mode: "new",
  status: "sent",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: NOW,
  error: null,
  attachments: [],
  ...change,
});

const live = { connected: true, interactive: true };

describe("the status line", () => {
  it("#5810: a run that waits for the person's tools to load says so, until the wait is over", () => {
    const waiting = run({});
    const words = "OpenCode is loading the tools you added to it…";
    const at = (options: Partial<Parameters<typeof statusLineFor>[2]>) =>
      statusLineFor(waiting, transcript([waiting]), { ...live, ...options });
    expect(at({ loadsTools: true })).toMatchObject({ phrase: words, state: "thinking" });
    expect(at({}).phrase).not.toBe(words);
    expect(at({ loadsTools: true, connected: false }).phrase).toContain("Last seen");
  });

  it("#4626: a run that waits while someone uses its Mac says so, until the wait is over", () => {
    const using = run({ steps: [step("computer", { action: "click", x: 1, y: 2 })] });
    const shown = transcript([using]);
    const words = "Waiting while you use the Mac";
    const at = (options: Partial<Parameters<typeof statusLineFor>[2]>, each = using) =>
      statusLineFor(each, transcript([each]), { ...live, personAtMac: true, ...options });
    // It isn't quiet either: it waits on the person.
    expect(at({ nothingNewFor: 2 })).toMatchObject({ phrase: words, tone: "muted", callId: null });
    expect(at({ nothingNewFor: 2 }).nothingNew).toBeUndefined();
    for (const quiet of [true, false]) expect(at({ quiet }).phrase).toBe(words);
    expect(statusLineFor(using, shown, live).phrase).not.toBe(words);
    expect(at({}, run({ ...using, state: "stopping" })).phrase).toBe("Stopping…");
    expect(at({ connected: false }).phrase).toBe(
      "Reconnecting. Last seen waiting while you use the Mac",
    );
  });

  it("#8004: a chat names the Mac in use through takeover and reconnect, even without a viewer", () => {
    const working = run();
    const bot = { id: "otto", canUseMac: true } as Bot;
    const at = (connection: ConnectionState, held = false, connected = true) =>
      statusLineFor(working, transcript([working]), {
        ...live,
        connected,
        personAtMac: sessionMac(connection),
        pausedOn: pausedOn(held ? { macWaits: true } : {}, bot, connection),
      }).phrase;
    for (const remote of [
      { scopes: ["read"] },
      { scopes: ["manage"], macComputer: true },
      { scopes: ["owner"], otherComputer: { current: true } },
    ]) {
      const connection = {
        ...initialState.connection,
        engine: true,
        computer: "Studio Mac",
        ...remote,
      } as ConnectionState;
      expect(at(connection)).toBe("Waiting while someone uses Studio Mac");
      expect(at(connection, true)).toBe("Paused on Studio Mac");
      expect(at(connection, false, false)).toBe(
        "Reconnecting. Last seen waiting while someone uses Studio Mac",
      );
    }
    expect(at({ ...initialState.connection, scopes: ["owner"] })).toBe(
      "Waiting while you use the Mac",
    );
  });

  it("#6835: a run that waits for the Mac someone has control of says where it is paused", () => {
    const using = run({ steps: [step("computer", { action: "click", x: 1, y: 2 })] });
    const at = (options: Partial<Parameters<typeof statusLineFor>[2]>, each = using) =>
      statusLineFor(each, transcript([each]), { ...live, pausedOn: "this Mac", ...options });
    for (const quiet of [true, false])
      expect(at({ quiet, nothingNewFor: 2 })).toMatchObject({
        phrase: "Paused on this Mac",
        tone: "muted",
        callId: null,
      });
    expect(at({ nothingNewFor: 2 }).nothingNew).toBeUndefined();
    expect(at({ pausedOn: "Devbox" }).phrase).toBe("Paused on Devbox");
    // Taking control uses the mouse too. Who has the Mac is what counts.
    expect(at({ personAtMac: true }).phrase).toBe("Paused on this Mac");
    expect(at({}, run({ ...using, state: "stopping" })).phrase).toBe("Stopping…");
    expect(at({ connected: false }).phrase).toBe("Reconnecting. Last seen paused on this Mac");
  });

  it("#6835: the computer is named as the computer view names it, and only while the bot waits for it", () => {
    const bot = { id: "otto", name: "Otto", canUseMac: true } as Bot;
    const own = { engine: true, computer: "this Mac", scopes: ["owner"] };
    const paired = { engine: true, computer: "Devbox", scopes: ["manage"], macComputer: true };
    const on = (task: Pick<Task, "macPaused" | "macWaits">, connection: object) =>
      pausedOn(task, bot, connection as ConnectionState);
    const waits = { macPaused: true, macWaits: true } as const;
    for (const [connection, name] of [
      [own, "this Mac"],
      [paired, "Devbox"],
    ] as const) {
      expect(on(waits, connection)).toBe(name);
      expect(availableScreen(connection as unknown as ConnectionState, bot)).toBe(name);
      // Someone has control, and the bot goes on with work that doesn't need the Mac.
      expect(on({ macPaused: true }, connection)).toBeUndefined();
    }
    const reading = run({ steps: [step("read", { path: "a.log" })] });
    expect(
      statusLineFor(reading, transcript([reading]), {
        ...live,
        pausedOn: on({ macPaused: true }, own),
      }).phrase,
    ).toBe("Reading a.log");
  });

  it("F-081 F-085 F-083: a run with nothing to report says Thinking, never empty and with no bot name", () => {
    const view = statusLineFor(run(), transcript([run()]), live);
    expect(view).toMatchObject({ state: "thinking", phrase: "Thinking", tone: "live" });
    expect(view.phrase).not.toMatch(/Otto/);
    expect(view.startedAt).toBe(NOW - 42_000);
  });

  it("#3080: while reply text arrives the line says Writing, and Thinking again once the reply is whole", () => {
    const writing = run({ text: "The backup fin", textComplete: false });
    expect(statusLineFor(writing, transcript([writing]), live)).toMatchObject({
      state: "thinking",
      phrase: "Writing",
      tone: "live",
    });
    const whole = run({ text: "The backup finished.", textComplete: true });
    expect(statusLineFor(whole, transcript([whole]), live).phrase).toBe("Thinking");
    // A running action still names the action.
    const reading = run({
      text: "First a look.",
      textComplete: false,
      steps: [step("read", { path: "a.log" })],
    });
    expect(statusLineFor(reading, transcript([reading]), live).phrase).toBe("Reading a.log");
  });

  it("F-082: a running step's title is the phrase; a reasoning step or none is Thinking", () => {
    const reading = run({
      steps: [step("read", { path: "/var/log/backup/backup-2026-11-15.log" })],
    });
    expect(statusLineFor(reading, transcript([reading]), live)).toMatchObject({
      state: "working",
      phrase: "Reading backup-2026-11-15.log",
    });
    const finished = run({
      steps: [step("read", { path: "a.log" }, { status: "done", endedAt: NOW })],
    });
    expect(statusLineFor(finished, transcript([finished]), live).phrase).toBe("Thinking");
    const phrase = (name: string, args: Record<string, unknown>, more = {}) => {
      const each = run({ steps: [step(name, args, more)] });
      return statusLineFor(each, transcript([each]), live).phrase;
    };
    expect(phrase("exec", { command: "mv /a /b" })).toBe("Running mv");
    // A tool the app has no kind for gets the general card's words, never the gateway's title.
    expect(phrase("coder__send", {}, { title: "Coder Send" })).toBe("Using coder send");
    expect(phrase("web_search", { query: "heat pump" })).toBe('Searching the web for "heat pump"');
  });

  it.each([true, false])("uses the engine tool's running label with quiet mode %s", (quiet) => {
    const view = (name: string, engine = true, engineTool?: string) => {
      const active = run({ steps: [step(name, {}, engineTool ? { engineTool } : {})] });
      return statusLineFor(active, transcript([active]), { ...live, engine, quiet });
    };
    expect(view("clawtrate: read_task", true, "read_task")).toMatchObject({
      phrase: "Reading a task",
      ownTool: true,
    });
    expect(view("mcp__clawtrate__read_task", true, "read_task").phrase).toBe("Reading a task");
    expect(view("clawtrate: future_tool", true, "future_tool").phrase).toBe("Using a tool");
    expect(view("mcp__other__read_task").ownTool).toBeUndefined();
    expect(view("mcp__other__read_task").phrase).toBe(
      quiet ? "Using tools" : "Using mcp other read task",
    );
    // The engine's spelling alone, with no record of the call, is any other tool.
    expect(view("mcp__clawtrate__read_task").ownTool).toBeUndefined();
    expect(view("clawtrate: read_task", false, "read_task").phrase).toBe(
      quiet ? "Using tools" : "Using clawtrate: read task",
    );
  });

  it("F-082: overlapping calls: the latest to start, then the earliest still running", () => {
    const a = step("read", { path: "a.log" }, { id: "tool:a", toolCallId: "a" });
    const b = step("read", { path: "b.log" }, { id: "tool:b", toolCallId: "b" });
    const c = step("read", { path: "c.log" }, { id: "tool:c", toolCallId: "c" });
    const all = run({ steps: [a, b, c] });
    expect(statusLineFor(all, transcript([all]), live)).toMatchObject({
      phrase: "Reading c.log",
      callId: "c",
    });
    const ended = run({
      steps: [a, b, { ...c, status: "done", endedAt: NOW, result: { text: "x", totalChars: 1 } }],
    });
    expect(statusLineFor(ended, transcript([ended]), live)).toMatchObject({
      phrase: "Reading a.log",
      callId: "a",
    });
  });

  it("F-082: the gateway's status phases give the phrase more to say while no step runs", () => {
    const preparing = run({ phase: "preparing-workspace" });
    expect(statusLineFor(preparing, transcript([preparing]), live).phrase).toBe(
      "Setting up the workspace",
    );
    const context = run({ phase: "memory-flush" });
    expect(statusLineFor(context, transcript([context]), live).phrase).toBe("Gathering context");
  });

  it("F-292: a pending card reads Waiting for you, and the running phrase returns when it settles", () => {
    const waiting = run({
      state: "waiting",
      pendingCards: [{ id: "a-1", kind: "approval", since: NOW }],
      steps: [step("read", { path: "a.log" })],
    });
    expect(statusLineFor(waiting, transcript([waiting]), live)).toMatchObject({
      state: "waiting",
      badge: "waiting",
      phrase: "Waiting for you",
      tone: "warn",
    });
    const asked = run();
    expect(
      statusLineFor(asked, transcript([asked], { questions: [question()] }), live).phrase,
    ).toBe("Waiting for you");
    const answered = run({ steps: [step("read", { path: "a.log" })] });
    expect(
      statusLineFor(answered, transcript([answered], { questions: [question("answered")] }), live)
        .phrase,
    ).toBe("Reading a.log");
  });

  it("F-097: Stop pressed reads Stopping… with the idle avatar and no shimmer", () => {
    const stopping = run({ state: "stopping", stopRequestedAt: NOW });
    expect(statusLineFor(stopping, transcript([stopping]), live)).toMatchObject({
      state: "idle",
      phrase: "Stopping…",
      tone: "muted",
    });
  });

  it("F-104: a lost connection stops the line and says what was last seen, with no elapsed time", () => {
    const reading = run({ steps: [step("read", { path: "/var/log/backup.log" })] });
    expect(
      statusLineFor(reading, transcript([reading]), { connected: false, interactive: true }),
    ).toEqual({
      state: "blocked",
      badge: "blocked",
      phrase: "Reconnecting. Last seen reading backup.log",
      tone: "muted",
      startedAt: null,
      callId: "read",
    });
  });

  it("F-086: a wait reported on the read tier reads Waiting for an answer with the blocked badge", () => {
    const waiting = run({ state: "waiting" });
    expect(
      statusLineFor(waiting, transcript([waiting]), { connected: true, interactive: false }),
    ).toMatchObject({ badge: "blocked", phrase: "Waiting for an answer", tone: "muted" });
  });

  it("F-081: the clock shows only a start the gateway reported, never this client's send time", () => {
    const unreported = run({ reportedStartAt: null });
    expect(statusLineFor(unreported, transcript([unreported]), live).startedAt).toBeNull();
    const reported = run({ reportedStartAt: NOW - 5_000 });
    expect(statusLineFor(reported, transcript([reported]), live).startedAt).toBe(NOW - 5_000);
  });

  it("F-081: elapsed time reads m:ss, and a duration the gateway reported reads 48s, 1m 12s, 1h 04m", () => {
    expect(elapsed(42_000)).toBe("0:42");
    expect(elapsed(3_725_000)).toBe("1:02:05");
    expect(duration(48_000)).toBe("48s");
    expect(duration(72_000)).toBe("1m 12s");
    expect(duration(3_840_000)).toBe("1h 04m");
  });
});

describe("the composer during a run", () => {
  const otto = { bot: "Otto", connected: true, chosen: null };

  it("F-068: with no run it reads Message Otto and Send sends", () => {
    const view = composerFor(transcript([]), otto);
    expect(view).toMatchObject({ placeholder: "Message Otto", mode: "send", stoppable: null });
    expect(sendName(view.mode)).toBe("Send");
  });

  it("F-097 F-096: while a run is running, Stop is offered beside Send and plain Enter steers", () => {
    const active = run();
    const view = composerFor(transcript([active]), otto);
    expect(view).toMatchObject({ placeholder: "Message Otto", mode: "steer", modeWord: "Now" });
    expect(view.stoppable?.id).toBe("run-1");
    expect(sendName(view.mode)).toBe("Tell it now");
  });

  it("F-097: a held steer released as a run of its own is offered Stop before its first event", () => {
    // The steer was sent into run-y, which asked a question and ended; it waits queued in its place.
    const held = transcript(
      [run({ id: "run-y", state: "completed" }), run({ id: "steer-1", state: "queued" })],
      { steerAliases: { "steer-1": "run-y" } },
    );
    const view = composerFor({ ...held, ...startQueuedRun(held, "steer-1", NOW) }, otto);
    expect(view.stoppable?.id).toBe("steer-1");
  });

  it("F-061: Send when it's done, once chosen, is what plain Enter does for the rest of the run", () => {
    const view = composerFor(transcript([run()]), { ...otto, chosen: "queue" });
    expect(view).toMatchObject({ mode: "queue", modeWord: "After" });
    expect(sendName(view.mode)).toBe("Send when it's done");
  });

  it("#3774: the mode word and the menu say when the bot reads the message: Now, After or Wait", () => {
    const working = composerFor(transcript([run()]), otto);
    const after = composerFor(transcript([run()]), { ...otto, chosen: "queue" });
    const asking = run({
      state: "waiting",
      pendingCards: [{ id: "q-1", kind: "question", since: NOW }],
    });
    const waiting = composerFor(transcript([asking], { questions: [question()] }), otto);
    expect([working, after, waiting].map((view) => [view.modeWord, sendName(view.mode)])).toEqual([
      ["Now", "Tell it now"],
      ["After", "Send when it's done"],
      ["Wait", "Wait for my answer"],
    ]);
  });

  it("F-468: a steer while only an approval is pending joins the run; a question holds every message", () => {
    const approval = run({
      state: "waiting",
      pendingCards: [{ id: "a-1", kind: "approval", since: NOW }],
    });
    expect(composerFor(transcript([approval]), otto)).toMatchObject({
      placeholder: "Answer above, or message Otto",
      mode: "steer",
    });
    const asking = run({
      state: "waiting",
      pendingCards: [{ id: "q-1", kind: "question", since: NOW }],
    });
    const held = composerFor(transcript([asking], { questions: [question()] }), {
      ...otto,
      chosen: "queue",
    });
    expect(held).toMatchObject({ mode: "hold", modeWord: "Wait", menu: "hold" });
    expect(sendName(held.mode)).toBe("Wait for my answer");
  });

  it("#3735: only an explicit Queue for this question overrides Send answer", () => {
    const typed = {
      ...question(),
      questions: [
        {
          id: "trail",
          header: "",
          question: "Which trail?",
          options: [],
          optionsOmitted: 0,
          multiSelect: false,
          allowsOther: true,
        },
      ],
    };
    const asking = (steerable: boolean) =>
      transcript(
        [
          run({
            state: "waiting",
            steerable,
            pendingCards: [{ id: typed.id, kind: "question", since: NOW }],
          }),
        ],
        { questions: [typed] },
      );
    const engine = { ...otto, engine: true, canAnswer: true, chosen: "queue" as const };
    const selected = { ...engine, queueFor: typed.id };
    const answer = { mode: "hold", modeWord: "Answer", answers: typed };
    expect(composerFor(asking(false), engine)).toMatchObject(answer);
    expect(composerFor(asking(false), selected)).toMatchObject({
      placeholder: "Queue a message for Otto",
      mode: "queue",
      modeWord: "After",
      menu: "hold",
    });
    expect(composerFor(asking(false), { ...engine, wordsOnly: false })).toMatchObject({
      mode: "hold",
      answers: null,
      queueQuestion: typed.id,
    });
    expect(composerFor(asking(false), { ...selected, wordsOnly: false })).toMatchObject({
      mode: "queue",
      modeWord: "After",
      answers: null,
    });
    expect(composerFor(asking(false), { ...engine, queueFor: "previous" })).toMatchObject(answer);
    expect(composerFor(asking(true), { ...selected, chosen: "steer" })).toMatchObject(answer);
  });

  it("#4705: beside a turn that takes a message, Queue is offered in place of the answer only once the engine takes `queue`", () => {
    const open = question();
    const asking = transcript(
      [
        run({
          state: "waiting",
          steerable: true,
          pendingCards: [{ id: open.id, kind: "question", since: NOW }],
        }),
      ],
      { questions: [open] },
    );
    const engine = { ...otto, engine: true, canAnswer: true, chosen: null };
    expect(composerFor(asking, engine)).toMatchObject({ mode: "hold", queueQuestion: null });
    expect(composerFor(asking, { ...engine, queueSends: true })).toMatchObject({
      mode: "hold",
      queueQuestion: open.id,
    });
    expect(composerFor(asking, { ...engine, queueSends: true, queueFor: open.id })).toMatchObject({
      mode: "queue",
      modeWord: "After",
      menu: "hold",
    });
  });

  it("#3746: an open question that takes typed text is answered from the box; one that takes none says to pick", () => {
    const engine = { ...otto, engine: true, canAnswer: true };
    const asking = run({
      state: "waiting",
      pendingCards: [{ id: "q-1", kind: "question", since: NOW }],
    });
    const item = (allowsOther: boolean) => ({
      id: "trail",
      header: "",
      question: "Which trail?",
      options: [{ index: 0, label: "Lake loop", description: null, value: null }],
      optionsOmitted: 0,
      multiSelect: false,
      allowsOther,
    });
    const typed = { ...question(), questions: [item(true)] };
    const view = composerFor(transcript([asking], { questions: [typed] }), engine);
    expect(view).toMatchObject({
      placeholder: "Type your answer, or pick one above",
      mode: "hold",
      modeWord: "Answer",
      answers: typed,
    });
    // With a file, a quote or a chip it is a message, held as before.
    expect(
      composerFor(transcript([asking], { questions: [typed] }), { ...engine, wordsOnly: false }),
    ).toMatchObject({
      placeholder: "Type your answer, or pick one above",
      modeWord: "Wait",
      answers: null,
    });
    const picked = { ...question(), questions: [item(false)] };
    expect(composerFor(transcript([asking], { questions: [picked] }), engine)).toMatchObject({
      placeholder: "Pick an answer above",
      mode: "hold",
      modeWord: "Wait",
      answers: null,
    });
    const readOnly = composerFor(transcript([asking], { questions: [typed] }), {
      ...engine,
      canAnswer: false,
    });
    expect(readOnly).toMatchObject({
      placeholder: "Answer above, or message Otto",
      modeWord: "Wait",
      answers: null,
    });
  });

  it("#6256: over a question that takes several answers the box says to choose, not to pick one", () => {
    const several = {
      ...question(),
      questions: [
        {
          ...{ id: "beds", header: "", question: "Which beds?", optionsOmitted: 0 },
          options: [{ index: 0, label: "North", description: null, value: null }],
          ...{ multiSelect: true, allowsOther: true },
        },
      ],
    };
    const asking = run({
      state: "waiting",
      pendingCards: [{ id: several.id, kind: "question", since: NOW }],
    });
    const engine = { ...otto, engine: true, canAnswer: true };
    expect(composerFor(transcript([asking], { questions: [several] }), engine)).toMatchObject({
      placeholder: "Type here, or choose above",
      answers: several,
    });
  });

  it("F-468: an engine question left open after its run ends never holds a later message", () => {
    const engine = { ...otto, engine: true };
    for (const state of ["stopped", "failed", "completed"] as const) {
      const ended = run({ state, pendingCards: [{ id: "q-1", kind: "question", since: NOW }] });
      const open = transcript([ended], { questions: [question()] });
      expect(composerFor(open, engine)).toMatchObject({
        mode: "send",
        menu: "idle",
        modeWord: null,
      });
      const next = transcript([ended, run({ id: "run-2" })], { questions: [question()] });
      expect(composerFor(next, engine).mode).toBe("steer");
    }
  });

  it("F-421 F-097: while a run is stopping a message is queued, Stop is gone and the composer says Stopping…", () => {
    const stopping = run({ state: "stopping", stopRequestedAt: NOW });
    expect(composerFor(transcript([stopping]), otto)).toMatchObject({
      placeholder: "Queue a message for Otto",
      mode: "queue",
      stoppable: null,
      stopping: true,
    });
  });

  it("F-287 F-104: offline, the placeholder says messages send when you reconnect", () => {
    expect(composerFor(transcript([]), { ...otto, connected: false }).placeholder).toBe(
      "Offline. Messages send when you reconnect.",
    );
  });

  it("F-281 F-280: queued and held messages are shelf rows, never bubbles, until they are sent", () => {
    const t = transcript([], {
      outbox: [
        message({ id: "a", status: "queued", mode: "queue" }),
        message({ id: "b", status: "held", mode: "steer" }),
        message({ id: "c", status: "cancelled", mode: "queue" }),
        message({ id: "d", status: "sent", mode: "steer" }),
      ],
    });
    expect(shelfMessages(t).map((each) => each.id)).toEqual(["a", "b"]);
    expect(outgoingBubbles(t).map((each) => each.id)).toEqual(["d"]);
  });
});

describe("how a run ends", () => {
  it("F-299: a confirmed stop says how long the run took and that completed steps are not undone", () => {
    expect(
      endingOf(run({ state: "stopped", stopRequestedAt: NOW - 1, endedAt: NOW - 2_000 })),
    ).toEqual({ kind: "stopped", after: "40s", elsewhere: false, timeouts: null, followUp: false });
    expect(endingOf(run({ state: "stopped", endedAt: NOW }))).toMatchObject({ elsewhere: true });
    // Only this client's own Stop of the run, which a typed /stop marks on the runs its answer
    // names, makes it local; a handled /stop near the run's time no longer does by itself.
    const stopped = run({ state: "stopped", endedAt: NOW });
    expect(
      endingOf(
        stopped,
        transcript([stopped], {
          outbox: [message({ status: "handled", text: "/stop", createdAt: NOW - 1_000 })],
        }),
      ),
    ).toMatchObject({ elsewhere: true });
    expect(
      endingOf(run({ state: "stopped", endedAt: NOW, stopRequestedAt: NOW - 1_000 })),
    ).toMatchObject({ elsewhere: false });
    // A run rebuilt from history whose ending is not known is not called stopped.
    expect(endingOf(run({ state: "stopped", outcomeKnown: false }))).toBeNull();
  });

  it("F-419: a run that completed after Stop was pressed says it finished before Stop took effect", () => {
    expect(endingOf(run({ state: "completed", finishedBeforeStop: true }))).toEqual({
      kind: "finished-before-stop",
    });
    expect(endingOf(run({ state: "completed" }))).toBeNull();
  });

  it("F-100: a run this client stopped at its turn limit, once stopped, names the limit; one the gateway timed out is worded as the gateway's", () => {
    expect(endingOf(run({ state: "stopped", stopRequestedAt: 1, turnLimit: 50 }))).toEqual({
      kind: "turn-limit",
      minutes: 50,
    });
    // Still stopping, or put back after a refused abort: no ending at all yet.
    expect(endingOf(run({ state: "stopping", stopRequestedAt: 1, turnLimit: 50 }))).toBeNull();
    expect(endingOf(run({ state: "running", turnLimit: 50 }))).toBeNull();
    expect(
      endingOf(
        run({
          state: "failed",
          error: { message: "The run timed out.", kind: null },
          ending: { timeoutPhase: "run" } as Run["ending"],
        }),
      ),
    ).toEqual({ kind: "gateway-timeout", reason: "The run timed out." });
  });

  it("on the engine, a turn its limit stopped names no minutes and no gateway", () => {
    const stopped = run({ state: "stopped", turnLimit: 10 });
    const ending = { kind: "turn-limit", minutes: 10 } as const;
    const engine = turnErrorOf(stopped, ending, transcript([stopped]), "task", "Otto", {
      engine: true,
    });
    expect([engine.title, engine.reason]).toEqual([
      "Otto's turn reached the time limit",
      "Clawtrate stopped this reply.",
    ]);
    const gateway = turnErrorOf(stopped, ending, transcript([stopped]), "task", "Otto");
    expect(gateway.title).toBe("Otto's turn reached its 10 minute limit");
  });

  it("#3828: only a busy engine failure names the agent and leads with Try again", () => {
    const message = "Claude Code is busy right now";
    const card = (kind: string | null) => {
      const failed = run({
        state: "failed",
        anchorKeyed: true,
        error: { message, kind, detail: "Overloaded" },
      });
      const ending = { kind: "failed", reason: message } as const;
      return turnErrorOf(failed, ending, transcript([failed]), "task", "Otto", { engine: true });
    };
    expect(card("busy")).toMatchObject({
      title: message,
      reason: "Try again in a moment.",
      details: "Overloaded",
      retryLeads: true,
    });
    expect(card(null).title).toBe("Otto couldn't finish this turn");
  });

  it("#3774: Try again leads a failed card unless its kind asks for a change first", () => {
    const leads = (kind: string) => {
      const failed = run({ state: "failed", error: { message: "It failed.", kind } });
      const ending = { kind: "failed", reason: "It failed." } as const;
      return turnErrorOf(failed, ending, transcript([failed]), "task", "Otto", { engine: true })
        .retryLeads;
    };
    expect(
      ["other", "process-ended", "model-refused", "not-signed-in", "choice-needed"].map(leads),
    ).toEqual([true, true, false, false, false]);
  });

  it("F-102: a failed run carries the gateway's reason", () => {
    expect(
      endingOf(run({ state: "failed", error: { message: "Provider overloaded.", kind: null } })),
    ).toEqual({ kind: "failed", reason: "Provider overloaded." });
  });

  it("F-102: a failed run whose before-reply row kept no words says the gateway gave no reason", () => {
    expect(
      endingOf(run({ state: "failed", error: { message: "", kind: null, beforeReply: true } })),
    ).toEqual({ kind: "failed", reason: "The gateway gave no reason." });
  });
});

describe("the access tier", () => {
  const connection = (change: Partial<ConnectionState>): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    ...change,
  });

  it("F-456: the read tier may not write; the granted interactive scopes may, and a lost connection keeps the tier held", () => {
    expect(
      canOperate(
        connection({ scopes: [...READ_SCOPES], gatewayRequestedScopes: [...READ_SCOPES] }),
      ),
    ).toBe(false);
    expect(
      canOperate(
        connection({
          scopes: [...INTERACTIVE_SCOPES],
          gatewayRequestedScopes: [...INTERACTIVE_SCOPES],
          canOperate: true,
        }),
      ),
    ).toBe(true);
    // Approving and answering never stand in for writing.
    expect(
      canOperate(
        connection({
          scopes: ["operator.read", "operator.approvals"],
          canApprove: true,
          canOperate: false,
        }),
      ),
    ).toBe(false);
    expect(
      canOperate(
        connection({ status: "reconnecting", gatewayRequestedScopes: [...INTERACTIVE_SCOPES] }),
      ),
    ).toBe(true);
  });
});

describe("attachments", () => {
  it("F-285 F-074: a file over the gateway's limit is refused with its size before anything is sent", () => {
    expect(refusalFor({ size: 8.2 * 1024 * 1024, type: "image/png" })).toBe(
      "8.2 MB. Images can be up to 6 MB.",
    );
    expect(refusalFor({ size: 21 * 1024 * 1024, type: "application/pdf" })).toBe(
      "21.0 MB. Files can be up to 20 MB.",
    );
    expect(refusalFor({ size: 1024 * 1024, type: "application/pdf" })).toBeNull();
    expect(size(640 * 1024)).toBe("640 KB");
  });

  it("F-074 F-285: the ceilings are the smaller of Clawtrate's and the gateway's, and the whole request is counted as sent, base64 and all", () => {
    const gateway = {
      imageBytes: 4 * 1024 * 1024,
      fileBytes: 19_464_192,
      payloadBytes: 25 * 1024 * 1024,
      files: 20,
    };
    expect(refusalFor({ size: 5 * 1024 * 1024, type: "image/jpeg" }, gateway)).toBe(
      "5.0 MB. Images can be up to 4 MB.",
    );
    expect(refusalFor({ size: 19 * 1024 * 1024, type: "application/pdf" }, gateway)).toBe(
      "19.0 MB. Files can be up to 18.6 MB.",
    );
    expect(refusalFor({ size: 18 * 1024 * 1024, type: "application/pdf" }, gateway)).toBeNull();
    const draft = (files: Array<{ fileName: string; bytes: number }>) => ({
      sessionKey: "agent:otto:disk-space",
      text: "",
      idempotencyKey: "x".repeat(36),
      queueMode: "followup" as const,
      files: files.map((file) => ({ ...file, mimeType: "application/pdf" })),
    });
    // Four files of 5 MiB are 20 MiB as files but 26.7 MiB as the frame carries them.
    const four = [1, 2, 3, 4].map((n) => ({ fileName: `part-${n}.pdf`, bytes: 5 * 1024 * 1024 }));
    expect(messageRefusal(draft(four), gateway)).toBe(
      "26.7 MB to send with its files. A message can carry up to 25 MB.",
    );
    expect(messageRefusal(draft(four.slice(0, 3)), gateway)).toBeNull();
    const many = Array.from({ length: 21 }, (_, n) => ({ fileName: `${n}.txt`, bytes: 10 }));
    expect(messageRefusal(draft(many), gateway)).toBe(
      "21 files attached. A message can carry up to 20 files.",
    );
    // One byte over a ceiling does not read as the ceiling itself.
    expect(refusalFor({ size: 6_291_457, type: "image/png" })).toBe(
      "6,291,457 bytes. Images can be up to 6,291,456 bytes.",
    );
  });
});

describe("F-468: what the transition tables leave on screen", () => {
  const otto = { bot: "Otto", connected: true, chosen: null };
  const held = (text: string, id: string) =>
    message({ id, text, mode: "steer", status: "held", runId: "run-1" });
  const cases: Array<[string, Transcript, (t: Transcript) => void]> = [
    [
      "a completed run leaves no status line, and the composer is back to Message Otto",
      transcript([run({ state: "completed", endedAt: NOW })]),
      (t) => {
        expect(currentRun(t)).toBeUndefined();
        expect(composerFor(t, otto)).toMatchObject({ placeholder: "Message Otto", mode: "send" });
      },
    ],
    [
      "with only an approval pending, plain Enter steers and the status line waits for you",
      transcript([
        run({ state: "waiting", pendingCards: [{ id: "a-1", kind: "approval", since: NOW }] }),
      ]),
      (t) => {
        expect(composerFor(t, otto)).toMatchObject({ mode: "steer", modeWord: "Now" });
        expect(statusLineFor(currentRun(t)!, t, live)).toMatchObject({
          phrase: "Waiting for you",
        });
      },
    ],
    [
      "with a question pending, typed messages are held on the shelf, never your bubbles, and plain Enter holds",
      transcript(
        [run({ state: "waiting", pendingCards: [{ id: "q-1", kind: "question", since: NOW }] })],
        {
          questions: [question()],
          outbox: [held("first", "m-1"), held("second", "m-2")],
        },
      ),
      (t) => {
        expect(composerFor(t, otto)).toMatchObject({ mode: "hold", modeWord: "Wait" });
        expect(shelfMessages(t).map((m) => [m.text, m.status])).toEqual([
          ["first", "held"],
          ["second", "held"],
        ]);
        expect(outgoingBubbles(t)).toEqual([]);
      },
    ],
    [
      "after a confirmed Stop the messages are Not sent on the shelf, no run is current, and the composer starts a new run",
      transcript([run({ state: "stopped", endedAt: NOW })], {
        outbox: [message({ id: "m-1", text: "left", mode: "queue", status: "not-sent" })],
      }),
      (t) => {
        expect(currentRun(t)).toBeUndefined();
        expect(shelfMessages(t).map((m) => m.status)).toEqual(["not-sent"]);
        expect(composerFor(t, otto).mode).toBe("send");
      },
    ],
  ];
  it.each(cases)("F-468: %s", (_name, t, check) => check(t));
});

describe("what a stop also ended (F-298)", () => {
  const names = (key: string) => (key.includes("marlow") ? "Marlow" : "Pip");
  const record = (change: Partial<NonNullable<Run["stoppedWith"]>>) => ({
    helpers: 0,
    bots: [],
    uncertain: [],
    refused: [],
    unanswered: [],
    followUps: [],
    omitted: 0,
    recipientsAsked: true,
    ...change,
  });
  it("F-298 F-296: the note lists each helper run and bot run the gateway stopped, each recipient it refused or did not answer, and a message whose delivery is unknown", () => {
    const stopped = run({
      state: "stopped",
      stoppedWith: record({
        helpers: 2,
        bots: ["agent:marlow:main"],
        uncertain: ["agent:pip:main"],
        refused: ["agent:pip:other"],
        unanswered: ["agent:marlow:notes"],
        omitted: 2,
      }),
    });
    expect(stoppedWithLines(stopped, names)).toEqual([
      "Also stopped: 2 helper runs and Marlow.",
      "The gateway refused to stop Pip's run for this message.",
      "Marlow's run for this message may still be going: its stop got no answer.",
      "The message to Pip may or may not have been delivered.",
      "2 more runs were asked to stop, not listed here.",
    ]);
  });

  it("#645: the turn the gateway started on its own after the Stop, which this client stopped too, is named", () => {
    const stopped = run({
      state: "stopped",
      stoppedWith: record({ bots: ["agent:marlow:main"], followUps: ["agent:marlow:main"] }),
    });
    expect(stoppedWithLines(stopped, names)).toEqual([
      "Also stopped: Marlow.",
      "Then stopped: the turn the gateway started here on its own once Marlow's run was stopped.",
    ]);
  });

  it("F-298: nothing the gateway did not report is claimed", () => {
    expect(stoppedWithLines(run({ state: "stopped" }), names)).toEqual([]);
    expect(stoppedWithLines(run({ state: "stopped", stoppedWith: record({}) }), names)).toEqual([]);
  });
});

describe("what a Stop on the engine did to the runs its messages started (F-296, F-298)", () => {
  const names = (id: string) => ({ marlow: "Marlow", pip: "Pip", wren: "Wren" })[id];
  const sent = (n: number, botId: string, stop: HandoffStop) => ({
    taskId: `task-${n}`,
    botId,
    stop,
  });

  it("F-296 F-298: each run as the engine's record says: the confirmed stops first, together", () => {
    const stopped = run({
      state: "stopped",
      handoffs: [
        sent(1, "marlow", "stopped"),
        sent(2, "pip", "pending"),
        sent(3, "wren", "cancelled"),
        sent(4, "pip", "finished"),
        sent(5, "wren", "refused"),
        sent(6, "marlow", "uncertain"),
        sent(7, "wren", "stopped"),
      ],
    });
    expect(stoppedWithLines(stopped, (id) => names(id) ?? id)).toEqual([
      "Also stopped: Marlow and Wren.",
      "Asked Pip to stop.",
      "Cancelled Wren's run for this message before it started.",
      "Pip's run for this message had already ended.",
      "Couldn't stop Wren's run for this message.",
      "Couldn't confirm whether Marlow's run for this message stopped.",
    ]);
  });

  it("F-296: each run on a line of its own carries the task it started, its outcome and its bot's id", () => {
    const lines = handoffLines(
      [
        sent(1, "marlow", "stopped"),
        sent(2, "pip", "pending"),
        sent(3, "wren", "stopped"),
        sent(4, "pip", "finished"),
      ],
      names,
    );
    expect(lines).toEqual([
      {
        stopped: [
          { botId: "marlow", text: "Marlow" },
          { botId: "wren", text: "Wren" },
        ],
      },
      { stop: "pending", taskId: "task-2", botId: "pip", text: "Asked Pip to stop." },
      {
        stop: "finished",
        taskId: "task-4",
        botId: "pip",
        text: "Pip's run for this message had already ended.",
      },
    ]);
  });

  it("F-296: two runs of one bot are two lines, each settling on its own", () => {
    const words = (...stops: HandoffStop[]) =>
      handoffWords(
        handoffLines(
          stops.map((stop, n) => sent(n + 1, "pip", stop)),
          names,
        ),
      );
    expect(words("pending", "pending")).toEqual(["Asked Pip to stop.", "Asked Pip to stop."]);
    expect(words("stopped", "pending")).toEqual(["Also stopped: Pip.", "Asked Pip to stop."]);
    expect(words("stopped", "finished")).toEqual([
      "Also stopped: Pip.",
      "Pip's run for this message had already ended.",
    ]);
    expect(words("stopped", "cancelled")).toEqual([
      "Also stopped: Pip.",
      "Cancelled Pip's run for this message before it started.",
    ]);
    expect(words("stopped", "uncertain")).toEqual([
      "Also stopped: Pip.",
      "Couldn't confirm whether Pip's run for this message stopped.",
    ]);
    expect(words("stopped", "stopped")).toEqual(["Also stopped: Pip (2 runs)."]);
    const keys = handoffLines(
      [sent(1, "pip", "pending"), sent(2, "pip", "stopped"), sent(3, "pip", "pending")],
      names,
    ).flatMap((line) =>
      "stopped" in line ? line.stopped.map((each) => each.botId) : [line.taskId],
    );
    expect(keys).toEqual(["pip", "task-1", "task-3"]);
  });

  it("F-296: beside a run that completed or failed, each run its own line, none saying it was stopped with it", () => {
    expect(
      handoffWords(
        handoffLines(
          [
            sent(1, "pip", "uncertain"),
            sent(2, "marlow", "stopped"),
            sent(3, "pip", "stopped"),
            sent(4, "wren", "finished"),
          ],
          names,
          "ended",
        ),
      ),
    ).toEqual([
      "Marlow's run for this message stopped.",
      "Pip's run for this message stopped.",
      "Couldn't confirm whether Pip's run for this message stopped.",
      "Wren's run for this message had already ended.",
    ]);
  });

  it("F-296: a bot with no name here is another bot, never its id", () => {
    const none = () => undefined;
    const lines = (source: "stopped" | "ended") =>
      handoffWords(
        handoffLines(
          (["stopped", "pending", "cancelled", "finished", "refused", "uncertain"] as const).map(
            (stop, n) => sent(n + 1, "b_gone", stop),
          ),
          none,
          source,
        ),
      );
    expect(lines("stopped")).toEqual([
      "Also stopped: another bot.",
      "Asked another bot to stop.",
      "Cancelled another bot's run for this message before it started.",
      "Another bot's run for this message had already ended.",
      "Couldn't stop another bot's run for this message.",
      "Couldn't confirm whether another bot's run for this message stopped.",
    ]);
    expect(lines("ended")[0]).toBe("Another bot's run for this message stopped.");
    expect(handoffWords(handoffLines([sent(1, "pip", "finished")], () => " "))).toEqual([
      "Another bot's run for this message had already ended.",
    ]);
    expect([...lines("stopped"), ...lines("ended")].join(" ")).not.toContain("b_gone");
  });

  it("F-298: a run with no outcome from the engine claims nothing", () => {
    expect(stoppedWithLines(run({ state: "stopped" }), (id) => id)).toEqual([]);
  });
});

describe("the gateway's own turn after a Stop, stopped by this client (#645)", () => {
  it("#645: its ending says so; any other stop's does not", () => {
    expect(
      endingOf(run({ state: "stopped", stopRequestedAt: NOW - 1, stoppedAsFollowUp: true })),
    ).toMatchObject({ kind: "stopped", followUp: true });
    expect(endingOf(run({ state: "stopped", stopRequestedAt: NOW - 1 }))).toMatchObject({
      kind: "stopped",
      followUp: false,
    });
  });
});

describe("a run stopped for timeouts (F-101)", () => {
  it("F-101: the ending says how many calls in a row timed out", () => {
    expect(
      endingOf(run({ state: "stopped", stopRequestedAt: NOW - 1, stoppedForTimeouts: 3 })),
    ).toMatchObject({ kind: "stopped", timeouts: 3 });
  });
});

describe("the status line while the gateway retries (F-082)", () => {
  it("F-082: a retry says the attempt, ahead of Thinking, and a pending card still comes first", () => {
    const retrying = run({ retry: { attempt: 2, of: 5, reason: "rate_limit" } });
    expect(statusLineFor(retrying, transcript([retrying]), live).phrase).toBe(
      "Rate limited. Retrying, attempt 2 of 5",
    );
    const waiting = run({
      state: "waiting",
      retry: { attempt: 2, of: 5, reason: "rate_limit" },
      pendingCards: [{ id: "a-1", kind: "approval", since: NOW }],
    });
    expect(statusLineFor(waiting, transcript([waiting]), live).phrase).toBe("Waiting for you");
  });

  it("F-082: only a rate limit is called one; a retry for any other reason the gateway names is said plainly", () => {
    for (const reason of ["output_limit", "overloaded", "timeout", "unknown"]) {
      const retrying = run({ retry: { attempt: 3, of: 10, reason } });
      const phrase = statusLineFor(retrying, transcript([retrying]), live).phrase;
      expect(phrase).toBe("Retrying, attempt 3 of 10");
      expect(phrase).not.toMatch(/unavailable|rate limit/i);
    }
  });
});

describe("the status line while the agent's program has no connection", () => {
  it("#9540: a request that got no answer is called a connection problem, with its attempt", () => {
    const retrying = run({ retry: { attempt: 4, of: 10, reason: "connection" } });
    expect(statusLineFor(retrying, transcript([retrying]), live).phrase).toBe(
      "Connection problem. Retrying, attempt 4 of 10",
    );
  });
});

describe("a stop whose outcome is not known (F-468)", () => {
  it("F-468: a run Stop was asked of whose end nothing established says only that the stop was asked for", () => {
    expect(endingOf(run({ state: "stopped", stopRequestedAt: 1, outcomeKnown: false }))).toEqual({
      kind: "stop-unknown",
    });
    // Nothing asked of it here, nothing established: no ending is claimed.
    expect(endingOf(run({ state: "stopped", outcomeKnown: false }))).toBeNull();
  });
});

describe("a stop after timeouts (F-101)", () => {
  it("F-101: when the automatic stop was refused, a later Stop's ending is a plain stop's", () => {
    expect(
      endingOf(run({ state: "stopped", stopRequestedAt: 1, stoppedForTimeouts: 0 })),
    ).toMatchObject({ kind: "stopped", timeouts: null });
    expect(
      endingOf(run({ state: "stopped", stopRequestedAt: 1, stoppedForTimeouts: 3 })),
    ).toMatchObject({ kind: "stopped", timeouts: 3 });
  });
});

describe("#592: once the connection is up, nothing says offline, whatever the loads are doing", () => {
  const up = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected" as const, connectedAt: NOW },
  };
  const thinking = run();
  const open = transcript([thinking], { loadedAt: NOW + 1 });
  const key = open.sessionKey;
  const otto = { bot: "Otto", chosen: null };
  /** What the composer and the run line say with the flags the shell gives them (`liveFlags`). */
  function says(state: ClawtrateState, phase: SyncPhase, taskKey: string | null = key) {
    const { connected, current } = liveFlags(state, phase, taskKey);
    return {
      connected,
      composer: composerFor(open, { ...otto, connected }),
      line: statusLineFor(thinking, (taskKey && state.transcripts[taskKey]) || open, {
        connected,
        current,
        interactive: true,
      }),
    };
  }
  /** The open task as it was before the drop: loaded before this connection's hello. */
  const before = { ...open, loadedAt: NOW - 1 };

  it("bots and tasks being tried again after a drop: the composer can send and nothing says offline or reconnecting", () => {
    const loading = {
      ...up,
      discovery: { ...up.discovery, status: "loading" as const },
      transcripts: { [key]: before },
    };
    const { connected, composer, line } = says(loading, "dropped");
    expect(connected).toBe(true);
    expect(composer).toMatchObject({ offline: false, placeholder: "Message Otto", mode: "steer" });
    expect(composer.stoppable).toBe(thinking);
    // The open task hasn't loaded again yet: its live work is last seen, and that is all.
    expect(line.phrase).toBe("Catching up. Last seen thinking");
    expect(line.phrase).not.toMatch(/Reconnecting|Offline/);
  });

  it("bots and tasks failed, or tried again after Retry now, with the open task loaded: everything is live", () => {
    for (const status of ["error", "loading"] as const) {
      const state = {
        ...up,
        discovery: { ...up.discovery, status, error: null },
        transcripts: { [key]: open },
      };
      const { composer, line } = says(state, "dropped");
      expect(composer).toMatchObject({ offline: false, placeholder: "Message Otto" });
      expect(line.phrase).not.toMatch(/Reconnecting|Last seen|Catching up/);
      expect(line.state).not.toBe("blocked");
    }
  });

  it("the open task failed to sync with the connection up: nothing says offline", () => {
    const failed = {
      ...up,
      transcripts: { [key]: { ...before, status: "error" as const, error: "timed out" } },
    };
    const { composer, line } = says(failed, "dropped");
    expect(composer.offline).toBe(false);
    expect(composer.placeholder).not.toMatch(/Offline/);
    // The run from before the drop is not shown as live: it is what was last seen.
    expect(line.phrase).toBe("Last seen thinking");
    expect(line.state).toBe("blocked");
  });

  it("the open task's live updates didn't start: its run is last seen, with or without a drop, and the composer sends", () => {
    for (const phase of ["none", "dropped"] as const) {
      const task: Transcript = { ...open, status: "error", error: LIVE_UPDATES_NOT_STARTED };
      const unsubscribed = { ...up, transcripts: { [key]: task } };
      const { connected, current } = liveFlags(unsubscribed, phase, key);
      expect({ connected, current }, phase).toEqual({ connected: true, current: false });
      const line = statusLineFor(thinking, task, {
        connected,
        current,
        interactive: true,
      });
      expect(line.phrase, phase).toBe("Last seen thinking");
      expect(composerFor(open, { ...otto, connected }).placeholder).toBe("Message Otto");
    }
  });

  it("a task switched to after the open one synced: a history from before this connection is last seen until it loads again", () => {
    for (const phase of ["synced", "none"] as const) {
      // Kept from before the connection came back: its runs are what was last seen.
      const stale = says({ ...up, transcripts: { [key]: before } }, phase);
      expect(stale.line.phrase, phase).toBe("Catching up. Last seen thinking");
      expect(stale.composer.offline, phase).toBe(false);
      // Loaded since: live.
      expect(says({ ...up, transcripts: { [key]: open } }, phase).line.state, phase).not.toBe(
        "blocked",
      );
      // Not loaded yet: nothing on screen is from before, so nothing flashes "last seen".
      const fresh = { ...open, loadedAt: null };
      expect(liveFlags({ ...up, transcripts: { [key]: fresh } }, phase, key), phase).toEqual({
        connected: true,
        current: true,
      });
    }
  });

  it("while the connection is down, the composer and the run line say so", () => {
    for (const status of ["reconnecting", "connecting", "error", "disconnected"] as const) {
      const down = {
        ...up,
        connection: { ...up.connection, status },
        transcripts: { [key]: open },
      };
      const { connected, composer, line } = says(down, "dropped");
      expect(connected).toBe(false);
      expect(composer.placeholder).toBe("Offline. Messages send when you reconnect.");
      expect(line.phrase).toBe("Reconnecting. Last seen thinking");
    }
    expect(liveFlags(up, "none", null)).toEqual({ connected: true, current: true });
  });
});

describe("F-762 a missing folder's refusal", () => {
  it("#2112: Check again replaces the missing folder directions when its links couldn't be checked", () => {
    const words = folderWords({ name: "Otto", missingFolder: "bots/otto" })!;
    const title = "The folder is back.";
    const reason = "Clawtrate couldn't check its skill links yet.";
    const message = `${title} ${reason}`;
    for (const line of [
      message,
      `Error invoking remote method 'clawtrate:command': Error: ${message}`,
    ]) {
      expect(folderNotice(words, line)).toEqual({ title, reason, error: null });
    }
    expect(folderNotice(words, null)).toEqual({ ...words, error: null });
    expect(folderNotice(words, "Not connected.")).toEqual({ ...words, error: "Not connected." });
  });

  it("is the card's own sentence, as the engine says it and across the desktop's IPC", () => {
    const words = folderWords({ name: "Otto", missingFolder: "/Volumes/Work/otto" });
    const sentence = "Otto's folder is missing. Put it back at /Volumes/Work/otto, or remove Otto.";
    expect(folderExplains(words, sentence)).toBe(true);
    expect(
      folderExplains(words, `Error invoking remote method 'clawtrate:command': Error: ${sentence}`),
    ).toBe(true);
    expect(
      folderExplains(words, `Error invoking remote method 'clawtrate:command': ${sentence}`),
    ).toBe(true);
    expect(folderExplains(words, `Not connected. ${sentence}`)).toBe(false);
    expect(
      folderExplains(
        words,
        "Error invoking remote method 'clawtrate:command': Error: Not connected",
      ),
    ).toBe(false);
    expect(folderExplains(folderWords({ name: "Otto" }), sentence)).toBe(false);
  });
});
