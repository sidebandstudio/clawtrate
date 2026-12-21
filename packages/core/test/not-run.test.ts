// A message the gateway couldn't run (#663) and the mark of a task's latest run (#664), with each
// OpenClaw version's frames as a development gateway sent them, names made up. On both 2026.10.6
// and 2026.11.10 the send is answered `started`; a message the gateway fails before any run of it
// starts then gets one `chat` error (`seq: 1`, no lifecycle `start`), and history keeps a
// "run-failed-before-reply" row for it. 2026.10.6 keeps the reason in that row and in the task's
// row (`status: "failed"`, `lastRunError`); 2026.11.10, failing it at dispatch, keeps neither.

import { describe, expect, it } from "vitest";
import { mapHistory, mergeSessionRow } from "../src/mapping.ts";
import {
  applyAgentEvent,
  applyChatEvent,
  applyQuestionRequested,
  emptyActivity,
  historyQueuePairs,
  mergeHistoryRuns,
  newRun,
  RawTable,
  runsFromHistory,
  type TaskActivity,
  type OutgoingMessage,
} from "../src/runs.ts";
import {
  neverRan,
  notRunCause,
  repeatedNotRun,
  NotRunFiles,
  MAX_NOT_RUN_WORDS,
  MAX_NOT_RUN_FILE_BYTES,
  MAX_NOT_RUN_FILE_MESSAGES,
} from "../src/not-run.ts";
import { fromActivity, WaitingIndex } from "../src/waiting.ts";
import { KEY, questionRecord } from "./client-harness.ts";

const OTHER = "agent:otto:weekly-report";
const T0 = 1_795_000_000_000;

const userRow = (runId: string, text = "hello") => ({
  role: "user",
  content: text,
  timestamp: T0,
  idempotencyKey: `${runId}:user`,
  __openclaw: { id: `u-${runId}`, seq: 1, idempotencyKey: `${runId}:user` },
});

describe("why the gateway couldn't run a message, from its own words", () => {
  it("names the kind of account a model needs, from the text both versions throw", () => {
    // `assertAuthModeAllowedForModel` (both versions), with a provider's own policy reason.
    const said =
      'Auth profile "acme:default" uses oauth auth, but acme/acme-responses requires an Acme API key profile.';
    expect(notRunCause(said)).toEqual({ kind: "needs-api-key", words: null });
    expect(notRunCause(`Error: ${said}`)?.kind).toBe("needs-api-key");
    expect(
      notRunCause(
        'Auth profile "acme:work" uses api-key auth, but acme/acme-chat-responses requires a Acme subscription (OAuth or token) profile.',
      )?.kind,
    ).toBe("needs-sign-in");
    // A provider's own word for a sign-in where the model needs a key: the same text on both
    // versions (OpenAI's provider plugin, beside "No API key found for provider").
    expect(
      notRunCause(
        'No API key found for provider "acme". You are authenticated with Acme ChatGPT/Codex OAuth. Use acme/acme-codex with the ChatGPT/Codex OAuth profile, or set ACME_API_KEY for direct Acme API access.',
      ),
    ).toEqual({ kind: "needs-api-key", words: null });
  });

  it("any other account-kind reason is the gateway's own, with its own remedy: its words, never ours", () => {
    // The policy's other reasons (both versions): a consent to give, an operation a sign-in can't do.
    const consent =
      'Auth profile "acme:me" uses oauth auth, but acme/acme-responses requires token-sharing consent. Sign in again and enable sharing, or explicitly choose another inference credential.';
    expect(notRunCause(consent)).toEqual({
      kind: "other",
      words:
        'Auth profile "acme:me" uses oauth auth, but acme/acme-responses requires token-sharing consent. Sign in again and enable sharing, or explicitly choose another inference credential.',
    });
    expect(
      notRunCause(
        'Auth profile "acme:me" uses oauth auth, but acme/embedding does not support this operation with Sign in with ChatGPT. Configure a credential that supports it.',
      )?.kind,
    ).toBe("other");
    // A requirement with more said after it is read as the gateway's, not as ours.
    expect(
      notRunCause(
        'Auth profile "acme:me" uses oauth auth, but acme/acme-responses requires an Acme API key profile, or explicitly choose another inference credential.',
      )?.kind,
    ).toBe("other");
    // A subscription token is not a sign-in: the requirement holds, our sentence wouldn't.
    expect(
      notRunCause(
        'Auth profile "acme:team" uses token auth, but acme/acme-responses requires an Acme API key profile.',
      )?.kind,
    ).toBe("other");
  });

  it("knows each other failure a message takes before any run, on either version", () => {
    // The gateway's rewrite of `selected_auth_profile_unavailable`, 2026.10.6 then 2026.11.10.
    for (const said of [
      "This saved login isn't available. Choose another login under Models in the Control UI or run `openclaw configure`.",
      "This saved login isn't available. Choose another login under Models in the OpenClaw app or run `openclaw configure`.",
      'FailoverError: Selected auth profile "acme:nosuch" is unavailable.',
      'No credentials found for profile "acme:gone".',
    ])
      expect(notRunCause(said)?.kind).toBe("account-missing");
    expect(notRunCause('Error: Auth profile "acme:work" is not configured for globex.')?.kind).toBe(
      "account-other-provider",
    );
    for (const said of [
      "Unknown model: nope/dev-1. Run `openclaw models list --refresh --provider nope` to inspect this provider's model choices, then retry with a model supported by your account.",
      "⚠️ This model was not found. Choose another model in the OpenClaw app or run `openclaw configure`.",
      "Your request couldn't be completed: ⚠️ This model was not found. Choose another model in the Control UI or run `openclaw configure`.",
    ])
      expect(notRunCause(said)?.kind).toBe("model-unknown");
    // Its words carry the gateway's store path: they are never shown, the kind is.
    expect(
      notRunCause(
        'No API key found for provider "globex". Auth store: /var/lib/gateway/agents/otto/auth.json.',
      ),
    ).toEqual({ kind: "no-account", words: null });
  });

  it("shows anything else in the gateway's words, one line, cut; and says when it kept none", () => {
    expect(notRunCause("Error: The‮ session\n\nis   locked.")).toEqual({
      kind: "other",
      words: "The session is locked.",
    });
    expect(notRunCause(`Error: ${"x".repeat(900)}`)?.words).toHaveLength(MAX_NOT_RUN_WORDS);
    // 2026.11.10's row for a message failed at dispatch.
    expect(notRunCause("Your request couldn't be completed.")).toEqual({
      kind: "unsaid",
      words: null,
    });
    expect(notRunCause("")).toBeNull();
    expect(notRunCause(null)).toBeNull();
  });
});

describe("an end the gateway marks not to show is no failure (#680)", () => {
  // 2026.11.10 ends a turn it started itself, which the bot answered quietly, with this error,
  // marked `suppressErrorNotice`; 2026.10.6 sends no such mark. How such an end is drawn, and when
  // it is a failure after all, is `quiet-end.test.ts`.
  const QUIET = "No answer was returned. Ask again if you still need one.";

  it("the index: the marked error is a quiet end, the same error unmarked (2026.10.6's form) a failure", () => {
    const index = new WaitingIndex();
    const frame = { sessionKey: KEY, runId: "r1", state: "error", errorMessage: QUIET };
    expect(index.onChat({ ...frame, suppressErrorNotice: true }, 1_000)).toBe(true);
    expect(index.failedAt(KEY)).toBeNull();
    // The next message admitted (its row), then its error.
    index.noteInput(KEY);
    index.onChat({ ...frame, runId: "r2" }, 2_000);
    expect(index.failedAt(KEY)).toBe(2_000);
  });

  it("history's hidden row for such an end does not fail its run", () => {
    const rows = [
      userRow("run-1"),
      {
        role: "custom",
        customType: "run-failed-before-reply",
        content: QUIET,
        display: false,
        timestamp: T0 + 400,
        __openclaw: { id: "c-1", seq: 2, runId: "run-1" },
      },
    ];
    const [run] = runsFromHistory(rows, null, {
      sessionKey: KEY,
      now: T0 + 500,
      raw: new RawTable(),
    });
    expect(run?.state).not.toBe("failed");
    expect(run?.error ?? null).toBeNull();
  });
});

describe("the rules underneath", () => {
  it("history's row for a message the gateway couldn't run ends its run, even while it is busy", () => {
    const rows = [
      userRow("run-1"),
      {
        role: "custom",
        customType: "run-failed-before-reply",
        content: "Your request couldn't be completed: ⚠️ This model was not found.",
        timestamp: T0 + 400,
        __openclaw: { id: "c-1", seq: 2, runId: "run-1" },
      },
      { ...userRow("run-2", "again"), __openclaw: { id: "u-2", seq: 3 } },
    ];
    // Another message of the task is in flight, queued behind nothing yet.
    const [run] = runsFromHistory(
      rows,
      null,
      { sessionKey: KEY, now: T0 + 500, raw: new RawTable() },
      {
        busy: true,
      },
    );
    expect(run).toMatchObject({ id: "run-1", state: "failed", outcomeKnown: true });
    expect(run!.error).toMatchObject({
      message: "Your request couldn't be completed: ⚠️ This model was not found.",
      beforeReply: true,
    });
  });

  it("history's row for a message the gateway couldn't run, with no words, keeps no reason", () => {
    const rows = [
      userRow("run-1"),
      {
        role: "custom",
        customType: "run-failed-before-reply",
        timestamp: T0 + 400,
        __openclaw: { id: "c-1", seq: 2, runId: "run-1" },
      },
    ];
    const [run] = runsFromHistory(rows, null, {
      sessionKey: KEY,
      now: T0 + 500,
      raw: new RawTable(),
    });
    expect(run).toMatchObject({ id: "run-1", state: "failed" });
    expect(run!.error).toMatchObject({ message: "", beforeReply: true });
    expect(notRunCause(run!.error?.message)).toBeNull();
  });

  it("a run history rebuilt that failed after it started is not one the gateway couldn't run", () => {
    const rows = [
      userRow("run-1"),
      {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "401 Invalid API key",
        timestamp: T0 + 400,
        __openclaw: { id: "a-1", seq: 2, runId: "run-1" },
      },
    ];
    const [run] = runsFromHistory(rows, null, {
      sessionKey: KEY,
      now: T0 + 500,
      raw: new RawTable(),
    });
    expect(run).toMatchObject({ id: "run-1", state: "failed" });
    expect(neverRan(run!)).toBe(false);
  });

  it("a row that reports the run state leaves out what is unset (both versions' session rows)", () => {
    const failed = {
      key: KEY,
      status: "failed",
      lastRunError: "boom",
      hasActiveRun: false,
      label: "A",
    };
    expect(mergeSessionRow(failed, { status: "done", hasActiveRun: false })).toEqual({
      key: KEY,
      status: "done",
      hasActiveRun: false,
      label: "A",
    });
    // 2026.11.10 after a message failed at dispatch: no status at all.
    expect(
      mergeSessionRow({ key: KEY, status: "queued", hasActiveRun: true }, { hasActiveRun: false }),
    ).toEqual({
      key: KEY,
      hasActiveRun: false,
    });
    // A row that says nothing of runs changes nothing of them.
    expect(mergeSessionRow(failed, { label: "B" })).toEqual({ ...failed, label: "B" });
  });

  it("a failure is the latest until a run the gateway reports started after it", () => {
    const index = new WaitingIndex();
    expect(index.onChat({ sessionKey: KEY, runId: "r1", state: "error" }, 1_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(1_000);
    expect(index.settleFailure(KEY, 900)).toBe(false);
    expect(index.settleFailure(KEY, 1_000)).toBe(false);
    expect(index.failedAt(KEY)).toBe(1_000);
    expect(index.settleFailure(KEY, 1_001)).toBe(true);
    expect(index.failedAt(KEY)).toBeNull();
    index.onChat({ sessionKey: KEY, runId: "r2", state: "error" }, 2_000);
    index.onChat({ sessionKey: KEY, runId: "r3", state: "final" }, 3_000);
    expect(index.failedAt(KEY)).toBeNull();
    index.noteInput(KEY);
    index.onChat({ sessionKey: KEY, runId: "r4", state: "error" }, 4_000);
    // The same run's lifecycle end, after its error, keeps it failed.
    index.onAgent(
      { sessionKey: KEY, runId: "r4", stream: "lifecycle", ts: 4_001, data: { phase: "error" } },
      4_001,
    );
    expect(index.failedAt(KEY)).not.toBeNull();
    expect(index.failedAt(OTHER)).toBeNull();
  });

  it("a run's own chat end ends it, so a later message failed before running still marks the task", () => {
    const index = new WaitingIndex();
    index.onAgent(
      { sessionKey: KEY, runId: "r1", stream: "lifecycle", ts: 1_000, data: { phase: "start" } },
      1_000,
    );
    // Its final, and no lifecycle end ever arrives.
    index.onChat({ sessionKey: KEY, runId: "r1", state: "final" }, 1_500);
    index.noteInput(KEY);
    expect(index.onChat({ sessionKey: KEY, runId: "r2", state: "error" }, 2_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(2_000);
  });

  it("a run stopped elsewhere ends at its chat abort, so a later message failed before running still marks the task (#722)", () => {
    const index = new WaitingIndex();
    index.onAgent(
      { sessionKey: KEY, runId: "r1", stream: "lifecycle", ts: 1_000, data: { phase: "start" } },
      1_000,
    );
    // Its abort, and no lifecycle end ever arrives.
    index.onChat({ sessionKey: KEY, runId: "r1", state: "aborted" }, 1_500);
    index.noteInput(KEY);
    expect(index.onChat({ sessionKey: KEY, runId: "r2", state: "error" }, 2_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(2_000);
  });

  for (const state of ["final", "aborted", "error"])
    it(`an older run's late chat ${state} doesn't clear a newer run's failure`, () => {
      const index = new WaitingIndex();
      for (const [runId, ts] of [
        ["r1", 1_000],
        ["r2", 1_500],
      ] as const)
        index.onAgent(
          { sessionKey: KEY, runId, stream: "lifecycle", ts, data: { phase: "start" } },
          ts,
        );
      index.onChat({ sessionKey: KEY, runId: "r2", state: "error" }, 2_000);
      expect(index.onChat({ sessionKey: KEY, runId: "r1", state }, 3_000)).toBe(false);
      expect(index.failedAt(KEY)).toBe(1_500);
    });

  for (const quiet of [false, true])
    it(`a queued run's ${quiet ? "quiet" : "failed"} end after the run before it failed decides the mark`, () => {
      const index = new WaitingIndex();
      index.onAgent(
        { sessionKey: KEY, runId: "r1", stream: "lifecycle", ts: 1_000, data: { phase: "start" } },
        1_000,
      );
      // r2 is admitted while r1 runs, then r1 fails.
      index.noteInput(KEY);
      index.onChat({ sessionKey: KEY, runId: "r1", state: "error" }, 2_000);
      expect(
        index.onChat(
          {
            sessionKey: KEY,
            runId: "r2",
            state: "error",
            ...(quiet ? { suppressErrorNotice: true } : {}),
          },
          3_000,
        ),
      ).toBe(true);
      expect(index.latestRunId(KEY)).toBe("r2");
      expect(index.failedAt(KEY)).toBe(quiet ? null : 3_000);
    });

  it("a start sent again for a run a later start replaced says nothing", () => {
    const index = new WaitingIndex();
    for (const [runId, ts] of [
      ["r1", 1_000],
      ["r2", 1_500],
      ["r1", 1_000],
    ] as const)
      index.onAgent(
        { sessionKey: KEY, runId, stream: "lifecycle", ts, data: { phase: "start" } },
        ts,
      );
    expect(index.latestRunId(KEY)).toBe("r2");
    expect(index.onChat({ sessionKey: KEY, runId: "r2", state: "error" }, 2_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(1_500);
  });

  it("after a start sent again for a replaced run, the newer run's final ends it and the next failure marks the task", () => {
    const index = new WaitingIndex();
    for (const [runId, ts] of [
      ["r1", 1_000],
      ["r2", 1_500],
      ["r1", 1_000],
    ] as const)
      index.onAgent(
        { sessionKey: KEY, runId, stream: "lifecycle", ts, data: { phase: "start" } },
        ts,
      );
    index.onChat({ sessionKey: KEY, runId: "r2", state: "final" }, 2_000);
    expect(index.latestRunId(KEY)).toBe("r2");
    // r2 is no longer going: a message admitted after it, failed at dispatch, marks the task.
    index.noteInput(KEY);
    expect(index.onChat({ sessionKey: KEY, runId: "r3", state: "error" }, 3_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(3_000);
  });

  it("a new message stopped before its run starts clears an earlier failure's mark (#783)", () => {
    const index = new WaitingIndex();
    index.onChat({ sessionKey: KEY, runId: "r1", state: "error" }, 1_000);
    expect(index.failedAt(KEY)).toBe(1_000);
    // The next message is admitted, then stopped before its run starts: its row brings no start.
    index.noteInput(KEY);
    index.onChat({ sessionKey: KEY, runId: "r2", state: "aborted" }, 1_500);
    expect(index.failedAt(KEY)).toBeNull();
  });

  it("a run's chat abort after its own chat error keeps the task marked failed (#783)", () => {
    const index = new WaitingIndex();
    index.onChat({ sessionKey: KEY, runId: "r1", state: "error" }, 1_000);
    expect(index.onChat({ sessionKey: KEY, runId: "r1", state: "aborted" }, 1_500)).toBe(false);
    expect(index.failedAt(KEY)).toBe(1_000);
  });

  it("an older run's late chat end says nothing while a newer run of the task is going", () => {
    const index = new WaitingIndex();
    index.onAgent(
      { sessionKey: KEY, runId: "r2", stream: "lifecycle", ts: 2_000, data: { phase: "start" } },
      2_000,
    );
    expect(index.onChat({ sessionKey: KEY, runId: "r1", state: "error" }, 2_100)).toBe(false);
    expect(index.failedAt(KEY)).toBeNull();
    // Its own end then speaks for the task.
    index.onAgent(
      { sessionKey: KEY, runId: "r2", stream: "lifecycle", ts: 3_000, data: { phase: "end" } },
      3_000,
    );
    expect(index.failedAt(KEY)).toBeNull();
    // A new message admitted, then failed before running: the task's latest outcome.
    index.noteInput(KEY);
    expect(index.onChat({ sessionKey: KEY, runId: "r3", state: "error" }, 4_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(4_000);
  });
});

describe("#686: the mark is the newest run's, never the latest-written failure's", () => {
  it("(b) events only: A's error arriving after B ended well marks nothing; a new message's does", () => {
    const index = new WaitingIndex();
    // A and B admitted; B runs and ends well; then A's error arrives late.
    index.noteInput(KEY);
    index.onAgent(
      { sessionKey: KEY, runId: "b", stream: "lifecycle", ts: 2_000, data: { phase: "start" } },
      2_000,
    );
    index.onChat({ sessionKey: KEY, runId: "b", state: "final" }, 3_000);
    expect(index.onChat({ sessionKey: KEY, runId: "a", state: "error" }, 3_100)).toBe(false);
    expect(index.failedAt(KEY)).toBeNull();
    // C admitted after B (the gateway's row says so first), then failed at dispatch: it marks.
    index.noteInput(KEY);
    expect(index.onChat({ sessionKey: KEY, runId: "c", state: "error" }, 4_000)).toBe(true);
    expect(index.failedAt(KEY)).toBe(4_000);
  });

  it("a failure marker never pairs with the send before it by place; a queued turn's reply still does", () => {
    const markerAfterB = [
      userRow("a"),
      { ...userRow("b", "and this"), __openclaw: { id: "u-b", seq: 2, idempotencyKey: "b:user" } },
      // A's queued turn ran under an id of its own (2026.10.6), and failed before replying.
      {
        role: "custom",
        customType: "run-failed-before-reply",
        content: "Your request couldn't be completed.",
        display: true,
        timestamp: T0 + 900,
        __openclaw: { id: "c-a", seq: 3, runId: "gateway-a" },
      },
    ];
    expect(historyQueuePairs(markerAfterB)).toEqual([]);
    // Nor an assistant row that ends in an error.
    expect(
      historyQueuePairs([
        markerAfterB[0],
        markerAfterB[1],
        {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "boom",
          __openclaw: { id: "e-a", seq: 3, runId: "gateway-a" },
        },
      ]),
    ).toEqual([]);
    // A queued turn's reply under its own id still pairs with its send.
    expect(
      historyQueuePairs([
        markerAfterB[1],
        {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          stopReason: "stop",
          __openclaw: { id: "r-b", seq: 3, runId: "gateway-b" },
        },
      ]),
    ).toEqual([["gateway-b", "b"]]);
  });

  it("an earlier message answered, or a steer, still lets a later queued turn pair with its send", () => {
    const row = (runId: string, id: string) => ({
      role: "assistant",
      content: [{ type: "text", text: "Done." }],
      stopReason: "stop",
      __openclaw: { id, runId },
    });
    const keyed = (runId: string) => ({
      role: "user",
      content: runId,
      __openclaw: { id: `u-${runId}`, idempotencyKey: `${runId}:user` },
    });
    const queued = [keyed("c"), row("gateway-c", "r-c")];
    // A message from a channel (no key), answered.
    const channel = { role: "user", content: "hi", __openclaw: { id: "u-ch" } };
    expect(historyQueuePairs([channel, row("ch-run", "r-ch"), ...queued])).toEqual([
      ["gateway-c", "c"],
    ]);
    // A steer into a run that goes on: its row sits among that run's rows.
    const steered = [keyed("base"), row("base", "r-1"), keyed("steer"), row("base", "r-2")];
    expect(historyQueuePairs([...steered, ...queued])).toEqual([["gateway-c", "c"]]);
  });

  it("a run a message from another session started is never a queued send's, whichever rows come first", () => {
    const reply = (runId: string, id: string) => ({
      role: "assistant",
      content: [{ type: "text", text: "Done." }],
      stopReason: "stop",
      __openclaw: { id, runId },
    });
    const person = {
      role: "user",
      content: "person",
      __openclaw: { id: "u-person", idempotencyKey: "person:user" },
    };
    // The other session's message: an assistant row keyed by the run it started. OpenClaw
    // 2026.11.10 names that run on it too when the bot's runtime mirrors its rows.
    const incoming = (named: boolean) => ({
      role: "assistant",
      content: "From the other task.",
      provenance: { kind: "inter_session", sourceSessionKey: "agent:atlas:main" },
      __openclaw: { id: "m", idempotencyKey: "bot:user", ...(named ? { runId: "bot" } : {}) },
    });
    for (const named of [true, false]) {
      expect(
        historyQueuePairs([person, incoming(named), reply("person", "r-p"), reply("bot", "r-b")]),
      ).toEqual([]);
      // The other run's reply first: by its place alone it would be the person's queued turn.
      expect(
        historyQueuePairs([person, incoming(named), reply("bot", "r-b"), reply("person", "r-p")]),
      ).toEqual([]);
    }
    // The person's own queued turn still pairs, past the other run's rows.
    expect(
      historyQueuePairs([person, incoming(true), reply("bot", "r-b"), reply("gateway-p", "r-p")]),
    ).toEqual([["gateway-p", "person"]]);
  });

  it("the merge keeps history's word that a live failure never ran; a later reply row overrides it", () => {
    const ctx = { sessionKey: KEY, now: T0 + 1_000, raw: new RawTable() };
    // Live: the run failed with the gateway's words, nothing seen of a start.
    const live = [
      {
        ...newRun("run-a", { state: "running", origin: "local", bound: true }, T0),
        state: "failed" as const,
        outcomeKnown: true,
        error: { message: "boom", kind: null },
      },
    ];
    const history = runsFromHistory(
      [
        userRow("run-a"),
        {
          role: "custom",
          customType: "run-failed-before-reply",
          content: "Your request couldn't be completed.",
          display: true,
          timestamp: T0 + 400,
          __openclaw: { id: "c-a", seq: 2, runId: "run-a" },
        },
      ],
      null,
      ctx,
    );
    const [merged] = mergeHistoryRuns(live, history, ctx).runs;
    expect(merged!.error).toMatchObject({ message: "boom", beforeReply: true });
    expect(neverRan(merged!)).toBe(true);
    // A later read with a reply row of the run: it ran.
    expect(neverRan({ ...merged!, ranInHistory: true })).toBe(false);
  });

  it("(a) a followed task: A's failure row written after B started, B answered: no mark", () => {
    const rows = [
      userRow("run-a"),
      {
        ...userRow("run-b", "and this"),
        __openclaw: { id: "u-run-b", seq: 2, idempotencyKey: "run-b:user" },
        idempotencyKey: "run-b:user",
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        stopReason: "stop",
        timestamp: T0 + 300,
        __openclaw: { id: "a-b", seq: 3, runId: "run-b" },
      },
      // A's failure row, written after B started.
      {
        role: "custom",
        customType: "run-failed-before-reply",
        content: "Your request couldn't be completed.",
        display: true,
        timestamp: T0 + 900,
        __openclaw: { id: "c-a", seq: 4, runId: "run-a" },
      },
    ];
    const runs = runsFromHistory(rows, null, {
      sessionKey: KEY,
      now: T0 + 1_000,
      raw: new RawTable(),
    });
    const items = mapHistory(rows);
    expect(runs.find((run) => run.id === "run-a")?.state).toBe("failed");
    expect(fromActivity({ runs, items }).failedAt).toBeNull();
    // Without the order of the messages (no items), the failure row's later time would decide.
    expect(fromActivity({ runs }).failedAt).not.toBeNull();
  });
});

describe("only a run that started sends these, so each says it ran (#686)", () => {
  it("each kind of evidence counts; a model choice or a status before the failure does not", () => {
    type Shown = Parameters<typeof neverRan>[0];
    const bare: Shown = {
      state: "failed" as const,
      error: { message: "boom", kind: null },
      origin: "local" as const,
      reportedStartAt: null,
      steps: [],
      text: "",
      pendingCards: [],
      suspendedCards: [],
      closedCards: [],
      omittedSteps: 0,
      ending: null,
    };
    // Lifecycle `model` and `run_status` set these: the gateway sends them for a message it fails.
    expect(neverRan({ ...bare, model: "nope/dev-1", phase: "queued" } as Shown)).toBe(true);
    const card = { id: "ap-1", kind: "approval" as const, since: T0 };
    const evidences: Array<Partial<Shown>> = [
      { reportedStartAt: T0 },
      { text: "Here" },
      { preambles: [{ id: "p1", text: "Reading", ended: false, beforeCall: null }] },
      { pendingCards: [card] },
      { suspendedCards: [card] },
      { closedCards: [{ ...card, reason: "resolved" as const }] },
      // Steps it had, dropped at their bound.
      { omittedSteps: 2 },
      // The lifecycle error itself says the provider started.
      { ending: { stopReason: null, timeoutPhase: null, providerStarted: true, status: "error" } },
    ];
    for (const evidence of evidences) expect(neverRan({ ...bare, ...evidence })).toBe(false);
  });

  it("each kind of evidence arriving after the run's end still counts; a model choice does not", () => {
    const ctx = { sessionKey: KEY, now: T0 + 1_000, raw: new RawTable() };
    // A run ended by the gateway's `chat` error, nothing reported started.
    const ended = (): TaskActivity => ({
      ...emptyActivity,
      runs: [
        {
          ...newRun("r", { state: "running", origin: "local", bound: true }, T0),
          state: "failed",
          outcomeKnown: true,
          endedAt: T0 + 300,
          error: { message: "provider down", kind: null },
        },
      ],
    });
    const agent = (stream: string, data: Record<string, unknown>) =>
      applyAgentEvent(ended(), { runId: "r", seq: 5, stream, ts: T0 + 400, data }, ctx).activity;
    const late: Array<[string, TaskActivity]> = [
      ["lifecycle start", agent("lifecycle", { phase: "start", startedAt: T0 + 10 })],
      ["provider started", agent("lifecycle", { phase: "end", providerStarted: true })],
      ["card", agent("lifecycle", { phase: "waiting-approval", approvalId: "ap-1" })],
      ["step", agent("tool", { phase: "start", toolCallId: "t1", name: "read", args: {} })],
      ["reasoning", agent("thinking", { delta: "Looking at it" })],
      ["reply text", agent("assistant", { delta: "Here" })],
      [
        "preamble",
        agent("item", { kind: "preamble", itemId: "p1", phase: "update", progressText: "First" }),
      ],
      [
        "chat reply text",
        applyChatEvent(
          ended(),
          { runId: "r", sessionKey: KEY, seq: 6, state: "delta" },
          "Here it is",
          ctx,
        ),
      ],
      [
        "question",
        applyQuestionRequested(ended(), { ...questionRecord("q1", "r"), status: "pending" }, ctx),
      ],
    ];
    for (const [kind, activity] of late) {
      const run = activity.runs[0]!;
      expect(neverRan(run), kind).toBe(false);
      // Only the evidence is kept: the ended run takes nothing else of the event.
      expect(run.steps, kind).toEqual([]);
      expect(run.text, kind).toBe("");
      expect(run.state, kind).toBe("failed");
    }
    // What the gateway sends for a message it then fails says nothing after the end either.
    for (const quiet of [
      agent("lifecycle", { phase: "model", model: "nope/dev-1" }),
      agent("lifecycle", { phase: "end", providerStarted: false }),
      agent("run_status", { phase: "queued" }),
    ])
      expect(neverRan(quiet.runs[0]!)).toBe(true);
  });
});

describe("F-480 #988: recovering a message that never ran", () => {
  it("recognizes the exact Computer Use catalog deadline, with or without the nested code", () => {
    const reason = "Codex Computer Use readiness failed: plugin/list timed out";
    const code = "CODEX_APP_SERVER_LOCAL_REQUEST_CANCELLED";
    expect(notRunCause(reason)?.kind).toBe("computer-use-timeout");
    expect(notRunCause(`Error: ${reason} | ${code}`)?.kind).toBe("computer-use-timeout");
    for (const other of [
      `thread/start timed out | ${code}`,
      `Codex Computer Use readiness failed: plugin/list aborted | ${code}`,
      `Codex Computer Use readiness failed: thread/start timed out | ${code}`,
      `The gateway logged: ${reason} | ${code}`,
    ])
      expect(notRunCause(other)?.kind).toBe("other");
  });

  it("matches the previous reason, with a success or a different reason resetting the streak", () => {
    const fail = (id: string, time: number, reason: string) => ({
      ...newRun(id, { state: "failed", origin: "local", bound: true }, time),
      error: { message: reason, kind: null },
    });
    const first = fail("a", 1, "The backend could not prepare.");
    const second = fail("b", 2, "Error: The backend could not prepare.");
    const success = newRun("c", { state: "completed", origin: "local", bound: true }, 3);
    const after = fail("d", 4, "The backend could not prepare.");
    const different = fail("e", 5, "The session is locked.");
    const unsaid = fail("f", 6, "Your request couldn't be completed.");
    expect(repeatedNotRun(first, [first, second])).toBe(false);
    expect(repeatedNotRun(second, [second, first])).toBe(true);
    expect(repeatedNotRun(after, [after, first, second, success])).toBe(false);
    expect(repeatedNotRun(different, [second, different])).toBe(false);
    expect(repeatedNotRun(unsaid, [unsaid, { ...unsaid, id: "g", startedAt: 5 }])).toBe(false);
  });

  it("uses keyed message order when an earlier failure was written after a successful run", () => {
    const reason = "The backend could not prepare.";
    const items = mapHistory(["a", "b", "c"].map((id) => userRow(id, id)));
    const runs = ["c", "a", "b"].map((id, index) =>
      newRun(
        id,
        {
          state: id === "b" ? "completed" : "failed",
          origin: "history",
          anchorKeyed: true,
          anchorItemId: items.find((item) => item.id.startsWith(`u-${id}:`))!.id,
          error: id === "b" ? null : { message: reason, kind: null, beforeReply: true },
        },
        10 + index,
      ),
    );
    expect(repeatedNotRun(runs[0]!, runs, items)).toBe(false);
    expect(repeatedNotRun(runs[0]!, runs.slice(0, 2), items)).toBe(true);
  });

  it("gives up the oldest retry copy at the count and decoded size limits", () => {
    const files = new NotRunFiles();
    const entry = (runId: string, bytes: number) => ({
      task: KEY,
      gatewayId: "gateway",
      bot: "otto",
      runId,
      bytes,
      message: {} as OutgoingMessage,
      files: [],
    });
    for (let i = 0; i < MAX_NOT_RUN_FILE_MESSAGES; i++)
      expect(files.hold(entry(String(i), 1))).toEqual([]);
    expect(files.hold(entry("next", 1)).map((each) => each.runId)).toEqual(["0"]);
    expect(files.get(KEY, "0")).toBeUndefined();
    // What it gives up is still known to have had files.
    expect(files.knownToHaveFiles(KEY, "0")).toBe(true);
    expect(files.get(KEY, "1")).toBeDefined();
    expect(files.hold(entry("big", MAX_NOT_RUN_FILE_BYTES - 1)).map((each) => each.runId)).toEqual(
      Array.from({ length: MAX_NOT_RUN_FILE_MESSAGES - 1 }, (_, i) => String(i + 1)),
    );
    expect(files.get(KEY, "next")).toBeDefined();
    expect(files.get(KEY, "big")).toBeDefined();
    files.drop(KEY, "big");
    expect(files.hold(entry("later", 1))).toEqual([]);
  });
});

describe("a passing fault of the gateway's own: sent again once, by itself", () => {
  // `ProcessInspectionError` in the Codex plugin's stdio transport, word for word: 2026.11.10 and
  // later say native process inspection where 2026.10.6 says `ps`.
  const said = (
    reason: "unavailable" | "deadline" | "permission",
    macOS = "native process inspection",
  ) =>
    `Cannot inspect Codex processes. ${
      {
        deadline: "Process inspection exceeded its deadline. Retry when the host is responsive.",
        permission: `Check process inspection permissions (/proc on Linux, ${macOS} on macOS), then retry.`,
        unavailable: `Process identity is unavailable or invalid. Check /proc on Linux or ${macOS} on macOS, then retry.`,
      }[reason]
    }`;
  const UNAVAILABLE = `Embedded agent failed before reply: ${said("unavailable")}`;

  it("knows each of the plugin's three reasons from its exact words, whatever the gateway puts around them", () => {
    for (const macOS of ["native process inspection", "ps"]) {
      for (const around of [
        (words: string) => words,
        (words: string) => `Embedded agent failed before reply: ${words}`,
        (words: string) =>
          `⚠️ Agent failed before reply: ${words} Please try again, or use /new to start a fresh session.`,
        (words: string) => `Your request couldn't be completed: Error: ${words}`,
      ]) {
        expect(notRunCause(around(said("unavailable", macOS)))?.kind).toBe("passing-fault");
        expect(notRunCause(around(said("deadline", macOS)))?.kind).toBe("passing-fault");
        expect(notRunCause(around(said("permission", macOS)))?.kind).toBe("process-permission");
      }
    }
    // Its words stay for Details.
    expect(notRunCause(UNAVAILABLE)?.words).toBe(UNAVAILABLE);
    // Words that are not the plugin's are not its reasons.
    for (const other of [
      "Cannot inspect Codex processes.",
      "Cannot inspect Codex processes. Something else went wrong, then retry.",
      "Cannot register the Codex child process: its direct-parent identity is unavailable. Retry.",
    ])
      expect(notRunCause(other)?.kind).toBe("other");
  });
});
