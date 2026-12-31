// Live conversation scenes for the fixture: the read tier, and a run in each of
// its states on the interactive tier. Every run is on Otto's "Disk almost full
// on the media box" task. Invented content only.

import {
  listedBots,
  admitApproval,
  bridgeError,
  applyQuestionRequested,
  emptyActivity,
  matchesMenuQuery,
  MAX_MENU_ROWS,
  MAX_TEXT_BLOCK_CHARS,
  newRun,
  notRunRetryKey,
  parseExecApproval,
  RawTable,
  retryPlan,
  STOPPED_BEFORE_IT_REACHED,
  type ApprovalCard,
  type BridgeCommand,
  type ClawtrateState,
  type MenuRow,
  type OutgoingMessage,
  type QuestionCard,
  type Run,
  type Step,
  type Transcript,
  type TranscriptBlock,
  type TranscriptItem,
  withoutHeld,
} from "@clawtrate/core";
import type { Turn, WorkItem } from "@clawtrate/engine/wire";
import { MAIN_BOT, OPEN_BOT, OPEN_TASK } from "./data.ts";
import { interactive } from "./engine-connection.ts";
import * as engine from "./engine-task.ts";

export const LIVE_SCENES = [
  "read-wait",
  "composer",
  "run-thinking",
  "run-working",
  "run-streaming",
  "run-quiet",
  "run-waiting",
  "run-question",
  "run-queued",
  "run-queued-files",
  "run-queued-many-files",
  "run-stopping",
  "run-stopped",
  "run-stopped-elsewhere",
  "run-finished-before-stop",
  "run-failed",
  "run-too-long",
  "run-rules-not-held",
  "run-rules-not-checked",
  "not-run-api-key",
  "not-run-no-account",
  "not-run-other",
  "not-run-sign-in",
  "not-run-billing",
  "not-run-setting-up",
  "not-run-files-gone",
  "not-run-computer-use",
  "not-run-computer-use-repeat",
  "not-run-computer-use-off",
  "not-run-computer-use-off-request",
  "not-run-computer-use-access",
  "not-run-computer-use-unreceipted",
  "not-run-computer-use-unreceipted-access",
  "not-started",
  "run-turn-limit",
  "stop-failed",
  "send-failed",
  "send-unknown",
  "stopped-not-sent",
  "not-sent-stopped-before-it-ran",
  "not-sent-another-gateway",
  "not-sent-files-unavailable",
  "queued-refused",
  "offline-send",
  "message-actions",
  "message-actions-read",
  "drafts",
  "message-thread-question",
  "message-thread-failed",
  "message-long",
  "message-long-failed",
  "message-held-token",
  "run-stopped-with",
  "run-stopped-handoffs",
  "run-stopped-follow-up",
  "run-stopped-timeouts",
  "run-reasoning",
  "steer-no-reply",
] as const;

export type LiveScene = (typeof LIVE_SCENES)[number];

/** The chat error event the failed scene's run ended with, as its Raw reads it (F-301). */
export const FAILED_EVENT = {
  runId: "run-live",
  sessionKey: "agent:otto:disk-space",
  seq: 14,
  state: "error",
  errorMessage: "The model provider is overloaded.",
  errorKind: "provider",
};

const SECOND = 1000;
/** Made up: the token the held-token scene's device holds for its gateway. */
const HELD_TOKEN = "qX7pZm-test-token-0000";

const withTranscript = (state: ClawtrateState, change: (t: Transcript) => Transcript) => ({
  ...state,
  transcripts: { ...state.transcripts, [OPEN_TASK]: change(state.transcripts[OPEN_TASK]!) },
});

/** A queued message's run: on the engine its turn's own id, on the gateway the message's. */
const queuedRun = (transcript: Transcript, messageId: string) =>
  transcript.outbox.find((each) => each.id === messageId)?.runId ?? messageId;

function message(
  id: string,
  text: string,
  at: number,
  change: Partial<OutgoingMessage> = {},
): OutgoingMessage {
  return {
    id,
    text,
    mode: "new",
    status: "sent",
    runId: "run-live",
    messageSeq: null,
    leftAt: null,
    createdAt: at,
    error: null,
    attachments: [],
    ...change,
  };
}

function toolStep(
  id: string,
  name: string,
  args: Record<string, unknown>,
  at: number,
  change: Partial<Step> = {},
): Step {
  const argsText = JSON.stringify(args, null, 2);
  return {
    id: `tool:${id}`,
    kind: "tool",
    title: name,
    toolName: name,
    toolCallId: id,
    status: "running",
    startedAt: at,
    endedAt: null,
    argsText: { text: argsText, totalChars: argsText.length },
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

const ASK = "Can you check the backup log from last night too?";
/** The gateway's own note that a message to another bot failed (OpenClaw 2026.10.6 and 2026.11.10). */
const GATEWAY_DELIVERY_NOTE =
  "sessions_send delivery to agent:marlow:main failed. The target may not have received the message; retry or report the failure instead of assuming delivery succeeded.";
const REPLY =
  "The backup finished at 02:14 and wrote 41 GB. Two folders were skipped because they were";

function run(now: number, change: Partial<Run>): Run {
  return newRun(
    "run-live",
    {
      state: "running",
      origin: "local",
      bound: true,
      messageId: "msg-1",
      reportedStartAt: now - 42 * SECOND,
      ...change,
    },
    now - 42 * SECOND,
  );
}

/** The transcript with one message sent and its run in the given form. */
function withRun(
  state: ClawtrateState,
  now: number,
  change: Partial<Run>,
  extra: Partial<Transcript> = {},
): ClawtrateState {
  return withTranscript(interactive(state), (transcript) => ({
    ...transcript,
    outbox: [message("msg-1", ASK, now - 42 * SECOND), ...(extra.outbox ?? [])],
    runs: [run(now, change), ...(extra.runs ?? [])],
    approvals: extra.approvals ?? [],
    questions: extra.questions ?? [],
  }));
}

const readStep = (now: number, change: Partial<Step> = {}) =>
  toolStep("call-read-1", "read", { path: "/var/log/backup/backup-2026-11-15.log" }, now, change);

const STEER = "Only the photos folder, please.";

/**
 * History holds the message, the run's read and a steer the gateway took into that run, which
 * then finished with no message after it (#1244): the run as the engine keeps it, its record of
 * the steer included, once the outbox has given both messages up to their rows.
 */
function withSteerUnanswered(state: ClawtrateState, now: number): ClawtrateState {
  const at = (seconds: number) => now - seconds * SECOND;
  const path = { path: "/var/log/backup/backup-2026-11-15.log" };
  return withTranscript(interactive(state), (transcript) => ({
    ...transcript,
    items: [
      ...transcript.items,
      {
        id: "row-ask:90",
        role: "user",
        timestamp: at(42),
        blocks: [{ kind: "text", text: ASK }],
        model: null,
        messageId: "row-ask",
        idempotencyKey: "msg-1",
      },
      {
        id: "row-read:91",
        role: "assistant",
        timestamp: at(30),
        blocks: [
          {
            kind: "tool-call",
            callId: "call-read-1",
            name: "read",
            argumentsText: JSON.stringify(path, null, 2),
            result: { isError: false, text: "Backup finished 02:14, 41 GB written." },
          },
        ],
        model: null,
      },
      {
        id: "row-steer:92",
        role: "user",
        timestamp: at(26),
        blocks: [{ kind: "text", text: STEER }],
        model: null,
        messageId: "row-steer",
        idempotencyKey: "msg-steer",
      },
    ],
    outbox: [],
    runs: [
      run(now, {
        state: "completed",
        messageId: null,
        anchorItemId: "row-ask:90",
        anchorKeyed: true,
        textComplete: true,
        endedAt: at(20),
        steps: [readStep(at(30), { status: "done", endedAt: at(29) })],
        steers: ["msg-steer"],
        // The read after its end held every row of it.
        endReadWhole: true,
      }),
    ],
    approvals: [],
    questions: [],
  }));
}

const THINKING =
  "The backup log ends with a clean summary, so last night's run finished. The disk is the open question: the media folder grew by about 40 GB this week, and the transcode cache is the likeliest reason. I'll check its size before suggesting anything.";

/** Reasoning the gateway is still streaming: its text so far. */
const reasoningStep = (at: number, text: string): Step => ({
  ...toolStep("unused", "", {}, at),
  id: "reasoning:run-1:call-read-1:0",
  kind: "reasoning",
  title: "Reasoning",
  toolName: null,
  toolCallId: null,
  argsText: null,
  output: { text, totalChars: text.length },
});

/** The approval the waiting run asked for, read from a gateway-shaped record as the engine reads it. */
function approval(now: number): ApprovalCard {
  return admitApproval(
    parseExecApproval({
      id: "approval-1",
      request: {
        command: "rm -rf /srv/media/cache/thumbs",
        commandArgv: ["rm", "-rf", "/srv/media/cache/thumbs"],
        cwd: "/srv/media",
        host: "node",
        nodeId: "media-box",
        security: "allowlist",
        ask: "on-miss",
        agentId: "otto",
        sessionKey: OPEN_TASK,
        runId: "run-live",
        toolCallId: "call-exec-1",
        allowedDecisions: ["allow-once", "deny"],
      },
      createdAtMs: now - 5 * SECOND,
      expiresAtMs: now + 25 * 60 * SECOND,
    })!,
  );
}

/** The question the waiting run asked, admitted from a gateway-shaped record as the engine admits it. */
function question(now: number): QuestionCard {
  const record = {
    id: "question-1",
    runId: "run-live",
    sessionKey: OPEN_TASK,
    agentId: "otto",
    status: "pending",
    questions: [
      {
        questionId: "keep",
        header: "Old backups",
        question: "Which old backups should I keep?",
        options: [{ label: "The last two weeks" }, { label: "Only the monthly ones" }],
        isOther: true,
      },
    ],
    createdAtMs: now - 5 * SECOND,
    expiresAtMs: now + 10 * 60 * SECOND,
  };
  return applyQuestionRequested(emptyActivity, record, {
    sessionKey: OPEN_TASK,
    now,
    raw: new RawTable(),
  }).questions[0]!;
}

/** The scene's state, from the loaded fixture state. */
/**
 * The open task as history gives it to a connection that reacts and replies: each message names
 * the gateway's row id, the bot's report has reactions, and a later message of yours replies to
 * an earlier answer of Otto's (F-066, F-067, F-283).
 */
/** The long scenes' person's message: notes from a move, numbered so its end shows. */
const LONG_ASK = Array.from(
  { length: 120 },
  (_, i) =>
    `${i + 1}. The box marked "kitchen ${i + 1}" holds plates, two pans and the spare kettle; it goes on the bottom shelf in the garage until the new cupboards are fitted.`,
).join("\n\n");
/** The long scenes' answer: a plan, a section per box, ending on a line of its own. */
const LONG_ANSWER = `${Array.from(
  { length: 90 },
  (_, i) =>
    `### Box ${i + 1}\n\nUnpack it on the second weekend. Check the plates for chips, keep the spare kettle in its box, and note anything missing in the shared list so it can be replaced before the guests arrive.`,
).join("\n\n")}\n\nThat is the whole plan, box by box.`;

/**
 * The long scenes' two items: whole, as a read of the item gives them, or as the conversation
 * keeps them, each text cut to its bound and marked so.
 */
export function longItems(at: number, kept: boolean): TranscriptItem[] {
  // As the state cuts it: the longest start whose JSON form fits the bound.
  const text = (whole: string) => {
    if (!kept) return whole;
    let shown = whole.slice(0, MAX_TEXT_BLOCK_CHARS);
    while (JSON.stringify(shown).length > MAX_TEXT_BLOCK_CHARS) shown = shown.slice(0, -1);
    return shown;
  };
  const cut = kept ? { cut: ["blocks[0].text"] } : {};
  return [
    {
      id: "row-long-ask:200",
      role: "user",
      timestamp: at,
      blocks: [{ kind: "text", text: text(LONG_ASK) }],
      model: null,
      messageId: "row-long-ask",
      ...cut,
    },
    {
      id: "row-long-answer:201",
      role: "assistant",
      timestamp: at + 40 * SECOND,
      blocks: [{ kind: "text", text: text(LONG_ANSWER), messageId: "row-long-answer" }],
      model: null,
      messageId: "row-long-answer",
      ...cut,
    },
  ];
}

function withMessages(state: ClawtrateState): ClawtrateState {
  return withTranscript(state, (transcript) => {
    const items = transcript.items.map((each, index) => {
      if (each.role === "system") return each;
      const messageId = `row-${index + 1}`;
      if (each.role === "user") return { ...each, messageId };
      // The bot's turn: each bubble is a row of its own. The second answer had a progress
      // bubble before its call, a row of its own too, so the turn shows two.
      const blocks: TranscriptBlock[] =
        index === 3
          ? [{ kind: "text", text: "I'll write that down so I don't forget." }, ...each.blocks]
          : each.blocks;
      const texts = blocks.filter((block) => block.kind === "text").length;
      let n = 0;
      return {
        ...each,
        messageId,
        blocks: blocks.map((block) =>
          block.kind === "text"
            ? { ...block, messageId: ++n === texts ? messageId : `${messageId}-${n}` }
            : block,
        ),
      };
    });
    const answers = items.filter((each) => each.role === "assistant");
    const replied = answers[0]!;
    const last = items.at(-1)!;
    const reply = {
      id: "row-reply:99",
      role: "user" as const,
      timestamp: (last.timestamp ?? Date.now()) + 60_000,
      blocks: [{ kind: "text" as const, text: "Could you read the system log another way?" }],
      model: null,
      messageId: "row-reply",
      replyTo: {
        id: replied.messageId!,
        text: "Nothing alarming that I can see from here. The system log is outside my workspace…",
        sender: "Otto",
      },
    };
    const report = answers.at(-1)!;
    return {
      ...transcript,
      items: [...items, reply],
      reactions: {
        [report.messageId!]: [
          { emoji: "👍", count: 2, mine: true },
          { emoji: "🎉", count: 1, mine: false },
        ],
      },
    };
  });
}

/**
 * A bot's drafts for somewhere else, one of each kind, the first one discarded (`drafts.ts`): the
 * task's turns as the engine keeps them, and nothing before them.
 */
function withDrafts(state: ClawtrateState, now: number): ClawtrateState {
  const turns: Array<[string, string]> = [
    [
      "Draft me a reply to Rin's post. Friendly, no link.",
      "Here's one that agrees with her and names what you build on.\n\nDraft reply for X\n\nIn reply to Rin Okabe (@rin)\n\n> Most apps are a chat box glued to someone else's work. Prove me wrong.\n\nFair. Mine sits on two open projects and says so in the readme. That's the deal with an open licence: build on it, credit it, and don't pretend you made the whole thing yourself.\n\nEnd draft",
    ],
    [
      "Shorter, please.",
      "Draft reply for X\n\nIn reply to Rin Okabe (@rin)\n\n> Most apps are a chat box glued to someone else's work. Prove me wrong.\n\nFair. Mine sits on two open projects and says so in the readme. Build on it, credit it.\n\nEnd draft\n\nWant it warmer?",
    ],
    [
      "Now an email to Dana moving Thursday's review to 3 PM.",
      "Draft email\n\nTo: Dana Whitfield\n\nSubject: Moving Thursday's review to 3 PM\n\nHi Dana,\n\nCould we move Thursday's review to 3 PM? The build won't be ready before lunch. Same room.\n\nThanks\n\nEnd draft",
    ],
    [
      "Text Sam that I'm running late.",
      "Draft message for WhatsApp\n\nTo: Sam Ortiz\n\nRunning about 15 minutes late, sorry! Order for me if you're hungry.\n\nEnd draft",
    ],
    [
      "And a post for Bluesky about the release.",
      "Draft post for Bluesky\n\nThe media box update is out: faster thumbnails, and it finally tells you when the disk is nearly full.\n\nEnd draft",
    ],
  ];
  const rows = turns.map(([ask, answer], index) => {
    const at = now - (turns.length - index) * 120 * SECOND;
    const turnId = `draft-turn-${index}`;
    return {
      messages: [
        engine.message({
          id: `draft-ask-${index}`,
          role: "person",
          text: ask,
          createdAt: at,
          ordinal: index * 2 + 1,
        }),
        engine.message({
          id: `draft-${index}`,
          role: "bot",
          text: answer,
          turnId,
          createdAt: at + 20 * SECOND,
          ordinal: index * 2 + 2,
          reactions: index === 0 ? ["🗑️"] : [],
        }),
      ],
      turn: engine.turn({
        id: turnId,
        messageId: `draft-ask-${index}`,
        status: "finished",
        createdAt: at,
        endedAt: at + 20 * SECOND,
      }),
    };
  });
  return withTranscript(state, () =>
    engine.folded(
      OPEN_TASK,
      OPEN_BOT,
      { messages: rows.flatMap((each) => each.messages), turns: rows.map((each) => each.turn) },
      now,
      { bots: state.bots },
    ),
  );
}

const TURN = "run-live";
const RM = "rm -rf /srv/media/cache/thumbs";

/**
 * Otto's disk task on this Mac's engine: the history it shows, then the scene's rows as the
 * engine's snapshot gives them, folded as the engine client folds them.
 */
function onEngine(
  state: ClawtrateState,
  now: number,
  rows: engine.TaskRows,
  turnLimitMinutes?: number,
): ClawtrateState {
  return withTranscript(state, (transcript) => {
    const folded = engine.folded(OPEN_TASK, OPEN_BOT, rows, now, {
      bots: state.bots,
      ...(turnLimitMinutes === undefined ? {} : { turnLimitMinutes }),
    });
    return { ...folded, items: [...transcript.items, ...folded.items] };
  });
}

/** The person's message and the turn it started, `change`d, with more of the task's rows. */
function engineRun(
  now: number,
  change: Partial<Turn>,
  rows: engine.TaskRows = {},
  at = now - 42 * SECOND,
): engine.TaskRows {
  return {
    ...rows,
    messages: [
      engine.message({ id: "msg-1", role: "person", text: ASK, createdAt: at, ordinal: 1 }),
      ...(rows.messages ?? []),
    ],
    turns: [
      engine.turn({ id: TURN, messageId: "msg-1", createdAt: at, ...change }),
      ...(rows.turns ?? []),
    ],
  };
}

/** The backup log read, as Claude Code reports its Read: the file's path is its detail. */
const engineRead = (at: number, change: Partial<WorkItem> = {}) =>
  engine.item({
    id: "call-read-1",
    turnId: TURN,
    kind: "tool_call",
    title: "Read",
    detail: "/var/log/backup/backup-2026-11-15.log",
    ordinal: 1,
    startedAt: at,
    ...(change.status === "running" ? {} : { endedAt: at + SECOND }),
    ...change,
  });

/** The reply the turn wrote before it ended, after its read. */
const engineReply = (at: number) =>
  engine.message({
    id: "reply-1",
    role: "bot",
    text: REPLY,
    turnId: TURN,
    createdAt: at,
    ordinal: 2,
    callsBefore: 1,
  });

/** "Then send me a summary.", waiting for a turn of its own behind the running one. */
const engineQueued = (
  at: number,
  text = "Then send me a summary.",
  files: { id: string; name: string; type: string; size: number }[] = [],
): engine.TaskRows => ({
  messages: [
    engine.message({
      id: "msg-3",
      role: "person",
      text,
      files,
      createdAt: at,
      ordinal: 3,
    }),
  ],
  turns: [
    engine.turn({
      id: "turn-3",
      messageId: "msg-3",
      status: "queued",
      createdAt: at,
      startedAt: null,
      handed: false,
    }),
  ],
});

/**
 * The approval the waiting turn asks for, as Codex asks it: the command started, then the ask,
 * naming the command's item.
 */
const engineApproval = (now: number): engine.TaskRows => ({
  items: [
    engine.item({
      id: "call-exec-1",
      turnId: TURN,
      kind: "command",
      title: RM,
      status: "running",
      ordinal: 1,
      startedAt: now - 6 * SECOND,
    }),
  ],
  requests: [
    engine.request({
      id: "approval-1",
      turnId: TURN,
      kind: "approval",
      prompt: RM,
      options: [
        { id: "accept", label: "Allow" },
        { id: "acceptForSession", label: "Allow for this session" },
        { id: "decline", label: "Decline" },
        { id: "cancel", label: "Decline and stop" },
      ],
      action: { kind: "command", command: RM },
      itemId: "call-exec-1",
      createdAt: now - 5 * SECOND,
    }),
  ],
});

/** The scene's state on this Mac's engine, for the scenes the engine has; undefined for the rest. */
function engineScene(
  name: LiveScene,
  base: ClawtrateState,
  now: number,
): ClawtrateState | undefined {
  const at = (seconds: number) => now - seconds * SECOND;
  const read = engineRead(at(30));
  const stopped = { status: "stopped", stopRequested: true, endedAt: at(2) } as const;
  switch (name) {
    case "read-wait":
      return onEngine(base, now, engineRun(now, {}, engineApproval(now), at(75)));
    case "run-thinking":
      return onEngine(base, now, engineRun(now, {}));
    case "run-reasoning":
      // A read done, then thinking still coming, with nothing after it yet.
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {},
          {
            items: [
              read,
              engine.item({
                id: "thinking-1",
                turnId: TURN,
                kind: "thinking",
                title: "Thinking",
                status: "running",
                detail: THINKING,
                ordinal: 2,
                startedAt: at(4),
              }),
            ],
          },
        ),
      );
    case "run-working":
      return onEngine(
        base,
        now,
        engineRun(now, {}, { items: [engineRead(at(3), { status: "running" })] }),
      );
    case "steer-no-reply":
      // A steer the turn took, which then finished with no message after it (#1244).
      return onEngine(
        base,
        now,
        engineRun(
          now,
          { status: "finished", endedAt: at(20) },
          {
            items: [read],
            messages: [
              engine.message({
                id: "msg-steer",
                role: "person",
                text: STEER,
                status: "steered",
                turnId: TURN,
                handed: true,
                createdAt: at(26),
                ordinal: 2,
                callsBefore: 1,
              }),
            ],
          },
        ),
      );
    case "run-streaming":
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {},
          {
            items: [read],
            live: { turnId: TURN, messageId: "reply-1", text: REPLY },
          },
        ),
      );
    case "run-waiting":
      return onEngine(base, now, engineRun(now, {}, engineApproval(now)));
    case "run-question":
      // A message sent while the question waits goes into the turn, with its file, and waits there
      // until the agent's program takes it.
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {},
          {
            messages: [
              engine.message({
                id: "msg-2",
                role: "person",
                text: "Also keep anything from this month.",
                status: "steered",
                turnId: TURN,
                handed: false,
                files: [{ id: "file-keep", name: "keep-list.txt", type: "text/plain", size: 2048 }],
                createdAt: at(2),
                ordinal: 2,
              }),
            ],
            requests: [
              engine.request({
                id: "question-1",
                turnId: TURN,
                kind: "question",
                prompt: "Which old backups should I keep?",
                options: [
                  { id: "The last two weeks", label: "The last two weeks" },
                  { id: "Only the monthly ones", label: "Only the monthly ones" },
                ],
                createdAt: at(5),
              }),
            ],
          },
        ),
      );
    case "run-queued": {
      const queued = engineQueued(at(4));
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {},
          {
            items: [engineRead(at(3), { status: "running" })],
            messages: [
              engine.message({
                id: "msg-2",
                role: "person",
                text: "Skip the photos folder.",
                status: "steered",
                turnId: TURN,
                handed: false,
                createdAt: at(20),
                ordinal: 2,
              }),
              ...queued.messages!,
            ],
            turns: queued.turns!,
          },
        ),
      );
    }
    case "run-queued-files": {
      const queued = engineQueued(at(4), "Then add these to the plan.", [
        { id: "file-plan", name: "garden-plan.pdf", type: "application/pdf", size: 182_000 },
        { id: "file-beds", name: "beds.csv", type: "text/csv", size: 2_400 },
      ]);
      const items = [engineRead(at(3), { status: "running" })];
      return onEngine(base, now, engineRun(now, {}, { items, ...queued }));
    }
    case "run-queued-many-files": {
      const names = [
        "a-plan-for-the-beds-along-the-north-wall-with-everything-we-said-about-shade-and-water.pdf",
        ...["beds", "seeds", "watering", "tools", "costs", "neighbours", "paths"].map(
          (name) => `${name}-of-the-garden.csv`,
        ),
      ];
      const files = names.map((name, at) => ({
        id: `file-${at}`,
        name,
        type: name.endsWith(".pdf") ? "application/pdf" : "text/csv",
        size: 2_400 * (at + 1),
      }));
      const queued = engineQueued(at(4), "Then add these to the plan.", files);
      const items = [engineRead(at(3), { status: "running" })];
      return onEngine(base, now, engineRun(now, {}, { items, ...queued }));
    }
    case "run-stopping":
      return onEngine(
        base,
        now,
        engineRun(
          now,
          { stopRequested: true },
          {
            ...engineQueued(at(1)),
            live: { turnId: TURN, messageId: "reply-1", text: REPLY },
          },
        ),
      );
    case "run-stopped":
      return onEngine(
        base,
        now,
        engineRun(now, stopped, { items: [read], messages: [engineReply(at(8))] }),
      );
    case "run-stopped-handoffs":
      // What the Stop did to each run Otto's messages to other bots started, as the engine's record
      // keeps it: two stopped with it, one cancelled before it started and one already ended.
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {
            ...stopped,
            handoffs: [
              { taskId: "task-marlow", botId: "marlow", stop: "stopped" },
              { taskId: "task-pip", botId: "pip", stop: "stopped" },
              { taskId: "task-quartermaster", botId: "quartermaster", stop: "cancelled" },
              { taskId: "task-juniper", botId: MAIN_BOT, stop: "finished" },
            ],
          },
          { items: [read], messages: [engineReply(at(8))] },
        ),
      );
    case "run-failed":
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {
            status: "failed",
            endedAt: at(2),
            failureKind: "other",
            failureMessage:
              "The model provider is overloaded. Nothing ran after step 1, and steps already completed are not undone.",
          },
          { messages: [engineReply(at(8))] },
        ),
      );
    case "run-too-long":
      // It had read a file, so it isn't given again by itself: the next message carries on.
      return onEngine(
        base,
        now,
        engineRun(
          now,
          {
            status: "failed",
            endedAt: at(2),
            failureKind: "other",
            failureMessage:
              "This conversation got too long for Codex. Your next message carries on from what was said so far.",
            failureDetail:
              "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
          },
          { items: [engineRead(at(12))] },
        ),
      );
    case "run-rules-not-held":
    case "run-rules-not-checked": {
      // A rule of Otto's that Codex can't be held to, or couldn't be asked about, stopped it before
      // its program started: the engine's line, again as its detail, and its mark.
      const line =
        name === "run-rules-not-held"
          ? "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on."
          : "This bot's rules can't be checked on Codex: using docs. Try again, or change its rules or what it runs on.";
      return onEngine(
        base,
        now,
        engineRun(now, {
          status: "failed",
          endedAt: at(2),
          handed: false,
          failureKind: "other",
          failureMessage: line,
          failureDetail: line,
          failureChoice: "rules",
        }),
      );
    }
    case "run-turn-limit":
      // The engine stopped the turn at its limit, 50 minutes.
      return onEngine(base, now, engineRun(now, { ...stopped, stopReason: "limit" }), 50);
    default:
      return undefined;
  }
}

export function liveScene(
  name: LiveScene,
  base: ClawtrateState,
  now: number,
): {
  initial: ClawtrateState;
  steps: Array<{ after: number; change: (s: ClawtrateState) => ClawtrateState }>;
} {
  const onThisMac = base.connection.engine ? engineScene(name, base, now) : undefined;
  if (onThisMac) return { initial: onThisMac, steps: [] };
  switch (name) {
    case "read-wait":
      return {
        initial: withTranscript(base, (transcript) => ({
          ...transcript,
          runs: [
            newRun(
              "run-elsewhere",
              {
                state: "waiting",
                origin: "gateway",
                bound: true,
                reportedStartAt: now - 75 * SECOND,
              },
              now - 75 * SECOND,
            ),
          ],
        })),
        steps: [],
      };
    case "composer":
      return { initial: interactive(base), steps: [] };
    case "message-actions":
      return { initial: interactive(withMessages(base)), steps: [] };
    case "message-actions-read":
      return { initial: withMessages(base), steps: [] };
    case "drafts":
      return { initial: withDrafts(interactive(base), now), steps: [] };
    case "message-long":
    case "message-long-failed":
      // A long message of the person's and a longer answer, each kept only to its start (#1257);
      // in the failed scene the gateway doesn't answer the read for the rest.
      return {
        initial: withTranscript(interactive(withMessages(base)), (transcript) => {
          const at = (transcript.items.at(-1)?.timestamp ?? now) + 60 * SECOND;
          return { ...transcript, items: [...transcript.items, ...longItems(at, true)] };
        }),
        steps: [],
      };
    case "message-held-token":
      // A bot that repeats this device's token, whole and as the gateway's redaction shortens it
      // (#1944), drawn as core gives every viewer the message (#1955).
      return {
        initial: withTranscript(interactive(withMessages(base)), (transcript) => {
          const at = (transcript.items.at(-1)?.timestamp ?? now) + 60 * SECOND;
          const text = `I connected with the setup token ${HELD_TOKEN}. The gateway's log shows it as ${HELD_TOKEN.slice(0, 12)}…${HELD_TOKEN.slice(-4)}.`;
          const item: TranscriptItem = {
            id: "row-held:100",
            role: "assistant",
            timestamp: at,
            blocks: [{ kind: "text", text, messageId: "row-held" }],
            model: null,
            messageId: "row-held",
          };
          return withoutHeld({ ...transcript, items: [...transcript.items, item] }, [HELD_TOKEN]);
        }),
        steps: [],
      };
    case "message-thread-failed":
      // A reply the gateway refused: in its thread as in the transcript, failed, with recovery.
      return {
        initial: withTranscript(interactive(withMessages(base)), (transcript) => ({
          ...transcript,
          // After the reply: an answer history does not mark as a reply, then a turn of two rows,
          // progress and an answer, whose answer row alone history marks as one.
          items: [
            ...transcript.items,
            {
              id: "row-after:100",
              role: "assistant",
              timestamp: now - 50 * SECOND,
              blocks: [
                {
                  kind: "text",
                  text: "Starting the nightly rotation now.",
                  messageId: "row-after",
                },
              ],
              model: null,
              messageId: "row-after",
            },
            {
              id: "row-delivered:101",
              role: "assistant",
              timestamp: now - 40 * SECOND,
              blocks: [
                {
                  kind: "text",
                  text: "Let me see which logs I can reach.",
                  messageId: "row-progress",
                },
                {
                  kind: "text",
                  text: "I can read it through the journal instead.",
                  messageId: "row-delivered",
                  replyToId: "row-2",
                },
              ],
              model: null,
              messageId: "row-delivered",
            },
          ],
          outbox: [
            message("msg-reply", "Could you check the backups too?", now - 20 * SECOND, {
              replyToId: "row-2",
              status: "failed",
              error: "The gateway refused the message.",
              runId: null,
            }),
          ],
        })),
        steps: [],
      };
    case "message-thread-question":
      // Replies in a thread while the run waits on a question: held, as any message is (F-468).
      return {
        initial: withMessages(
          withRun(
            base,
            now,
            {
              state: "waiting",
              pendingCards: [{ id: "question-1", kind: "question", since: now - 5 * SECOND }],
            },
            { questions: [question(now)] },
          ),
        ),
        steps: [],
      };
    case "run-thinking":
      return { initial: withRun(base, now, {}), steps: [] };
    case "run-reasoning":
      // A read done, then reasoning the gateway is still streaming, with nothing after it yet.
      return {
        initial: withRun(base, now, {
          steps: [
            readStep(now - 30 * SECOND, { status: "done", endedAt: now - 29 * SECOND }),
            reasoningStep(now - 4 * SECOND, THINKING),
          ],
        }),
        steps: [],
      };
    case "run-working":
      return { initial: withRun(base, now, { steps: [readStep(now - 3 * SECOND)] }), steps: [] };
    case "steer-no-reply":
      return { initial: withSteerUnanswered(base, now), steps: [] };
    case "run-streaming":
      return {
        initial: withRun(base, now, {
          steps: [readStep(now - 30 * SECOND, { status: "done", endedAt: now - 29 * SECOND })],
          text: REPLY,
        }),
        steps: [],
      };
    case "run-quiet":
      // A reply under way that has sent nothing since (F-642): the task opened while its run went
      // on, and the newest time its history read gives is the read's end, three minutes back.
      return {
        initial: withRun(base, now, {
          origin: "history",
          reportedStartAt: now - 250 * SECOND,
          steps: [readStep(now - 220 * SECOND, { status: "done", endedAt: now - 190 * SECOND })],
          text: REPLY,
        }),
        steps: [],
      };
    case "run-waiting":
      return {
        initial: withRun(
          base,
          now,
          {
            state: "waiting",
            pendingCards: [{ id: "approval-1", kind: "approval", since: now - 5 * SECOND }],
            steps: [
              toolStep(
                "call-exec-1",
                "exec",
                { command: "rm -rf /srv/media/cache/thumbs" },
                now - 6 * SECOND,
                { status: "waiting", approvalId: "approval-1" },
              ),
            ],
          },
          { approvals: [approval(now)] },
        ),
        steps: [],
      };
    case "run-question":
      return {
        initial: withRun(
          base,
          now,
          {
            state: "waiting",
            pendingCards: [{ id: "question-1", kind: "question", since: now - 5 * SECOND }],
          },
          {
            questions: [question(now)],
            outbox: [
              message("msg-2", "Also keep anything from this month.", now - 2 * SECOND, {
                mode: "steer",
                status: "held",
                attachments: [
                  { fileName: "keep-list.txt", mimeType: "text/plain", sizeBytes: 2048 },
                ],
              }),
            ],
          },
        ),
        steps: [],
      };
    case "run-queued":
    // Files stand on a waiting message only on the engine.
    case "run-queued-files":
    case "run-queued-many-files":
      return {
        initial: withRun(
          base,
          now,
          { steps: [readStep(now - 3 * SECOND)] },
          {
            outbox: [
              message("msg-2", "Skip the photos folder.", now - 20 * SECOND, { mode: "steer" }),
              message("msg-3", "Then send me a summary.", now - 4 * SECOND, {
                mode: "queue",
                status: "queued",
                runId: null,
              }),
            ],
            runs: [newRun("msg-3", { state: "queued", origin: "local", messageId: "msg-3" }, now)],
          },
        ),
        steps: [],
      };
    case "run-stopping":
      return {
        initial: withRun(
          base,
          now,
          { state: "stopping", stopRequestedAt: now - SECOND, text: REPLY },
          {
            outbox: [
              message("msg-3", "Then send me a summary.", now - 1 * SECOND, {
                mode: "queue",
                status: "queued",
                runId: null,
              }),
            ],
            runs: [newRun("msg-3", { state: "queued", origin: "local", messageId: "msg-3" }, now)],
          },
        ),
        steps: [],
      };
    case "run-stopped":
      return {
        initial: withRun(base, now, {
          state: "stopped",
          stopRequestedAt: now - 2 * SECOND,
          endedAt: now - 2 * SECOND,
          text: REPLY,
          steps: [readStep(now - 30 * SECOND, { status: "done", endedAt: now - 29 * SECOND })],
        }),
        steps: [],
      };
    case "run-stopped-with":
      // As the gateway reported what stopped with it: helpers and Marlow's run.
      return {
        initial: withRun(base, now, {
          state: "stopped",
          stopRequestedAt: now - 2 * SECOND,
          endedAt: now - 2 * SECOND,
          text: REPLY,
          steps: [readStep(now - 30 * SECOND, { status: "done", endedAt: now - 29 * SECOND })],
          stoppedWith: {
            helpers: 1,
            bots: ["agent:marlow:main"],
            uncertain: ["agent:pip:main"],
            refused: [],
            unanswered: [],
            followUps: [],
            omitted: 0,
            recipientsAsked: true,
          },
        }),
        steps: [],
      };
    case "run-stopped-handoffs":
      // On the engine: what the Stop did to each run Otto's messages to other bots started, as the
      // engine's record keeps it, two stopped with it, one cancelled before it started and one that had
      // already ended.
      return {
        initial: withRun(base, now, {
          state: "stopped",
          stopRequestedAt: now - 2 * SECOND,
          endedAt: now - 2 * SECOND,
          text: REPLY,
          steps: [readStep(now - 30 * SECOND, { status: "done", endedAt: now - 29 * SECOND })],
          handoffs: [
            { taskId: "task-marlow", botId: "marlow", stop: "stopped" },
            { taskId: "task-pip", botId: "pip", stop: "stopped" },
            { taskId: "task-quartermaster", botId: "quartermaster", stop: "cancelled" },
            { taskId: "task-juniper", botId: MAIN_BOT, stop: "finished" },
          ],
        }),
        steps: [],
      };
    case "run-stopped-follow-up": {
      // Otto's message to Marlow was stopped, and so was the turn the gateway then started in
      // Otto's task by itself (#645): its note that the message failed, which the bot meant to
      // retry. As history gives it on OpenClaw 2026.10.6 and 2026.11.10: the person's message
      // and the stopped reply as rows, then the gateway's note as an assistant row keyed
      // `<run>:user` with inter-session provenance (`projectForwardedMessages` turns the stored
      // input row into an assistant row for `chat.history`), which the turn is anchored to.
      const ask = "h-ask:900";
      const note = "h-note:902";
      const at = (seconds: number) => now - seconds * SECOND;
      const text = (id: string, role: "user" | "assistant", body: string, ago: number) => ({
        id,
        role,
        timestamp: at(ago),
        blocks: [{ kind: "text" as const, text: body }],
        model: null,
        messageId: id.split(":")[0]!,
      });
      return {
        initial: withTranscript(interactive(base), (transcript) => ({
          ...transcript,
          outbox: [],
          items: [
            ...transcript.items,
            text(ask, "user", ASK, 42),
            text("h-reply:901", "assistant", REPLY, 8),
            {
              ...text(note, "assistant", GATEWAY_DELIVERY_NOTE, 5),
              runless: true,
            },
            text(
              "h-again:903",
              "assistant",
              "Marlow didn't get the message. I'll send it again.",
              4,
            ),
          ],
          interSession: [
            ...transcript.interSession,
            {
              itemId: note,
              text: GATEWAY_DELIVERY_NOTE,
              sourceSessionKey: "agent:marlow:main",
              sourceTool: "sessions_send",
              senderLabel: "Marlow",
              senderAgentId: "marlow",
              timestamp: at(5),
            },
          ],
          runs: [
            run(now, {
              state: "stopped",
              origin: "history",
              messageId: null,
              anchorItemId: ask,
              anchorKeyed: true,
              stopRequestedAt: at(6),
              endedAt: at(6),
              steps: [readStep(at(30), { status: "done", endedAt: at(29) })],
              stoppedWith: {
                helpers: 0,
                bots: ["agent:marlow:main"],
                uncertain: [],
                refused: [],
                unanswered: [],
                followUps: ["agent:marlow:main"],
                omitted: 0,
                recipientsAsked: true,
              },
            }),
            newRun(
              "run-follow-up",
              {
                state: "stopped",
                origin: "history",
                bound: true,
                messageId: null,
                anchorItemId: note,
                anchorKeyed: true,
                reportedStartAt: at(5),
                stopRequestedAt: at(4),
                endedAt: at(4),
                stoppedAsFollowUp: true,
              },
              at(5),
            ),
          ],
        })),
        steps: [],
      };
    }
    case "run-stopped-timeouts":
      // Three commands in a row ran out of time; the client stopped the run.
      return {
        initial: withRun(base, now, {
          state: "stopped",
          stopRequestedAt: now - 2 * SECOND,
          endedAt: now - 2 * SECOND,
          stoppedForTimeouts: 3,
          steps: [1, 2, 3].map((n) =>
            toolStep(
              `call_timeout_${n}`,
              "exec",
              { command: "sleep 5" },
              now - (12 - 3 * n) * SECOND,
              {
                status: "failed",
                endedAt: now - (11 - 3 * n) * SECOND,
                failureKind: "overall-timeout",
                error: "Command timed out after 1 seconds.",
              },
            ),
          ),
        }),
        steps: [],
      };
    case "run-stopped-elsewhere":
      return {
        initial: withRun(base, now, { state: "stopped", endedAt: now - 2 * SECOND, text: REPLY }),
        steps: [],
      };
    case "run-finished-before-stop":
      return {
        initial: withRun(base, now, {
          state: "completed",
          finishedBeforeStop: true,
          stopRequestedAt: now - 2 * SECOND,
          endedAt: now - SECOND,
          textComplete: true,
          text: "The backup finished at 02:14 and wrote 41 GB. Nothing was skipped.",
        }),
        steps: [],
      };
    // The engine's own card: a gateway's run fails as any other.
    case "run-too-long":
    case "run-rules-not-held":
    case "run-rules-not-checked":
    case "run-failed":
      return {
        initial: withRun(base, now, {
          state: "failed",
          endedAt: now - 2 * SECOND,
          text: REPLY,
          // The id this client gave the chat.send frame that started the run.
          requestId: "b3f0c2a1-4d5e-4f60-8a71-92c3d4e5f607",
          error: {
            message:
              "The model provider is overloaded. Nothing ran after step 1, and steps already completed are not undone.",
            kind: "provider",
            raw: { holds: "chat-event", chars: JSON.stringify(FAILED_EVENT).length },
          },
        }),
        steps: [],
      };
    // A message the gateway couldn't run (#663): nothing reported started, no action, no reply.
    case "not-run-api-key":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: {
            message:
              'Auth profile "acme:default" uses oauth auth, but acme/acme-responses requires an Acme API key profile.',
            kind: null,
            raw: { holds: "chat-event", chars: 240 },
          },
        }),
        steps: [],
      };
    // One its bot has no account for (#1647): the card offers Connect an account.
    case "not-run-no-account":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: { message: 'No API key found for provider "acme".', kind: null },
        }),
        steps: [],
      };
    case "not-run-other":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: {
            message: "Error: The session is being moved to another machine. Try again in a minute.",
            kind: null,
          },
        }),
        steps: [],
      };
    // The owner's case (#1649, F-654): a message the gateway couldn't run, its words none of the
    // card's known kinds, as OpenClaw 2026.11.10 writes a provider refusing the account's
    // sign-in; Get help says what it was.
    case "not-run-sign-in":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: {
            message:
              "⚠️ Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
            kind: null,
            subscription: "work",
          },
        }),
        steps: [],
      };
    // A run the provider refused for billing, its typed reason on the run's end (F-654).
    case "not-run-billing":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: {
            message:
              "⚠️ The AI service reported a billing problem. Check your account's credit balance and usage limits before trying again.",
            kind: null,
            reason: "billing",
          },
        }),
        steps: [],
      };
    // A task's first message the gateway couldn't run while the task was still being set up
    // (#1314, OpenClaw 2026.11.11 and 2026.11.12): its words, which the card doesn't show.
    case "not-run-setting-up":
      return {
        initial: withRun(base, now, {
          state: "failed",
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
          error: {
            message:
              "SessionMutationAuthorizationChangedError: session changed before sessions.create; retry the request",
            kind: null,
          },
        }),
        steps: [],
      };
    case "not-run-files-gone": {
      const anchor = "retry-file-message";
      const state = withRun(base, now, {
        state: "failed",
        reportedStartAt: null,
        endedAt: now - 2 * SECOND,
        messageId: null,
        anchorItemId: anchor,
        anchorKeyed: true,
        retryFiles: "gone",
        error: { message: "Error: The session is being moved to another machine.", kind: null },
      });
      return {
        initial: withTranscript(state, (transcript) => ({
          ...transcript,
          outbox: [],
          items: [
            ...transcript.items,
            {
              id: anchor,
              role: "user",
              timestamp: now - 42 * SECOND,
              model: null,
              blocks: [{ kind: "text", text: "Can you read the attached backup log?" }],
            },
          ],
        })),
        steps: [],
      };
    }
    case "not-run-computer-use":
    case "not-run-computer-use-repeat":
    case "not-run-computer-use-off":
    case "not-run-computer-use-off-request":
    case "not-run-computer-use-access":
    case "not-run-computer-use-unreceipted":
    case "not-run-computer-use-unreceipted-access": {
      // `-unreceipted`: off after a disable whose receipt was lost; no Put back, a new change instead.
      const error = {
        message: "Codex Computer Use readiness failed: plugin/list timed out",
        kind: null,
      };
      const earlier = name !== "not-run-computer-use";
      const canManage =
        name !== "not-run-computer-use-access" &&
        name !== "not-run-computer-use-unreceipted-access";
      const first = withRun(base, now, {
        state: "failed",
        reportedStartAt: null,
        endedAt: now - 2 * SECOND,
        error,
        ...(name.startsWith("not-run-computer-use-unreceipted")
          ? { computerUseReadback: "already-off" as const }
          : {}),
        ...(name === "not-run-computer-use-off-request"
          ? { requestId: "b3f0c2a1-4d5e-4f60-8a71-92c3d4e5f607" }
          : {}),
      });
      const state = earlier
        ? withTranscript(first, (transcript) => ({
            ...transcript,
            runs: [
              newRun(
                "run-prior",
                {
                  state: "failed",
                  origin: "local",
                  error,
                  messageId: "msg-prior",
                  endedAt: now - 64 * SECOND,
                },
                now - 70 * SECOND,
              ),
              ...transcript.runs,
            ],
            outbox: [
              message("msg-prior", "Can you check the disk?", now - 70 * SECOND),
              ...transcript.outbox,
            ],
          }))
        : first;
      return {
        initial: {
          ...state,
          connection: { ...state.connection, canManage },
          ...(name.startsWith("not-run-computer-use-off")
            ? {
                computerUseUndo: {
                  taskKey: OPEN_TASK,
                  runId: "run-live",
                  previous: true,
                  expiresAt: now + 86_400 * SECOND,
                },
              }
            : {}),
        },
        steps: [],
      };
    }
    case "not-started":
      return {
        initial: withRun(base, now, {
          state: "completed",
          outcomeKnown: false,
          reportedStartAt: null,
          endedAt: now - 2 * SECOND,
        }),
        steps: [],
      };
    case "run-turn-limit":
      return {
        initial: withRun(base, now, {
          state: "stopped",
          stopRequestedAt: now - 3 * SECOND,
          endedAt: now - 2 * SECOND,
          turnLimit: 50,
        }),
        steps: [],
      };
    case "stop-failed":
      return {
        initial: withRun(base, now, {
          stopError: "The gateway refused chat.abort: the run is owned by another session.",
          steps: [readStep(now - 3 * SECOND)],
        }),
        steps: [],
      };
    case "send-failed":
      return {
        initial: withTranscript(interactive(base), (transcript) => ({
          ...transcript,
          outbox: [
            message("msg-1", ASK, now - 10 * SECOND, {
              status: "failed",
              runId: null,
              error: "chat.send was refused: the session is archived.",
            }),
          ],
        })),
        steps: [],
      };
    // A message with a file held as Not sent: written for another gateway (its files kept, Send
    // works there again), or its files' gateway unknown (they're gone: no Send).
    case "not-sent-another-gateway":
    case "not-sent-files-unavailable": {
      const unavailable = name === "not-sent-files-unavailable";
      return {
        initial: withRun(
          base,
          now,
          { state: "completed", endedAt: now - 2 * SECOND, text: REPLY },
          {
            outbox: [
              message("msg-3", "Here are the logs from last night.", now - 3 * SECOND, {
                status: "not-sent",
                runId: null,
                attachments: [{ fileName: "backup.log", mimeType: "text/plain", sizeBytes: 2048 }],
                notSentReason: unavailable ? "files-unavailable" : "another-gateway",
                error: unavailable
                  ? "Clawtrate couldn't tell which gateway its files were for, so it didn't send them. To send it, attach them to a new message."
                  : "It was written for another gateway, so its files stay on this device. Send it once you're connected to that gateway again.",
              }),
            ],
          },
        ),
        steps: [],
      };
    }
    case "stopped-not-sent":
      return {
        initial: withRun(
          base,
          now,
          {
            state: "stopped",
            stopRequestedAt: now - 3 * SECOND,
            endedAt: now - 2 * SECOND,
            text: REPLY,
          },
          {
            outbox: [
              message("msg-3", "Then send me a summary.", now - 3 * SECOND, {
                mode: "queue",
                status: "not-sent",
                runId: null,
              }),
            ],
          },
        ),
        steps: [],
      };
    // A message sent again while the bot worked, which the gateway says was stopped before it ran
    // (#1299): Not sent, as a withdrawn steer, with Clawtrate's words.
    case "not-sent-stopped-before-it-ran":
      return {
        initial: withRun(
          base,
          now,
          {
            state: "stopped",
            stopRequestedAt: now - 3 * SECOND,
            endedAt: now - 2 * SECOND,
            text: REPLY,
          },
          {
            outbox: [
              message("msg-3", "Then send me a summary.", now - 3 * SECOND, {
                status: "not-sent",
                steer: "withdrawn",
                runId: null,
                notSentReason: "stopped-before-it-ran",
                error: STOPPED_BEFORE_IT_REACHED,
              }),
            ],
          },
        ),
        steps: [],
      };
    case "queued-refused":
      return {
        initial: withTranscript(interactive(base), (transcript) => ({
          ...transcript,
          outbox: [
            message("msg-3", "Then send me a summary.", now - 10 * SECOND, {
              mode: "queue",
              status: "failed",
              runId: null,
              error: "The gateway refused to start it: the session's budget is used up.",
            }),
          ],
        })),
        steps: [],
      };
    case "send-unknown":
      return {
        initial: withTranscript(interactive(base), (transcript) => ({
          ...transcript,
          outbox: [
            message("msg-1", ASK, now - 10 * SECOND, {
              status: "unknown",
              runId: null,
              error:
                "No answer came from the gateway, and its history does not show this message. Whether it was received is not known.",
            }),
          ],
        })),
        steps: [],
      };
    case "offline-send":
      return {
        initial: withRun(
          {
            ...base,
            connection: {
              ...base.connection,
              status: "reconnecting",
              retryAt: now + 4 * SECOND,
            },
          },
          now,
          { steps: [readStep(now - 3 * SECOND)] },
          {
            outbox: [
              message("msg-2", "Skip the photos folder.", now - 1 * SECOND, {
                mode: "steer",
                status: "awaiting-access",
              }),
            ],
          },
        ),
        steps: [],
      };
  }
}

/**
 * Commands the fixture answers in live scenes, following the engine's rules
 * closely enough for interface checks: a send starts a run, steers or
 * queues; Stop goes through stopping to stopped. Returns undefined for a
 * command it does not handle.
 */
/** What the fixture stands in for a credential the client holds, in a task's title. */
export const FIXTURE_HELD = "held-credential";

/**
 * The engine's refusal of a link, naming its task, in its own words. The wire is loaded only when
 * asked: its text module needs `Intl.Segmenter` as it loads, which some scenes take away.
 */
async function refusedFor(key: string, why: "LINK_OWN_TASK" | "LINK_GONE"): Promise<never> {
  const wire = await import("@clawtrate/engine/wire");
  throw bridgeError(wire[why], key, why === "LINK_GONE" ? "gone" : undefined);
}

export function liveCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  files: Map<string, OutgoingMessage["attachments"][number]> = new Map(),
  /** Runs a delayed answer; the fixture's own lets a test hold it (`hold`, `release`). */
  later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
): Promise<unknown> | undefined {
  const now = Date.now();
  const update = (change: (t: Transcript) => Transcript) => set(withTranscript(get(), change));
  /** The conversation a command names, when the fixture holds it; else the open task, as before. */
  const updateAt = (key: string, change: (t: Transcript) => Transcript) => {
    const state = get();
    const current = state.transcripts[key];
    if (!current) return update(change);
    set({ ...state, transcripts: { ...state.transcripts, [key]: change(current) } });
  };
  switch (command.type) {
    case "sendMessage": {
      // As the engine refuses a message that links its own thread: the refusal names that task.
      if (get().connection.engine && command.linkKeys?.includes(command.key))
        return refusedFor(command.key, "LINK_OWN_TASK");
      const id = command.sendId ?? `msg-${Math.random().toString(36).slice(2, 8)}`;
      const attachments = command.attachmentIds.flatMap((each) => {
        const file = files.get(each) ?? command.engineFiles?.find(({ id }) => id === each);
        return file ? [file] : [];
      });
      updateAt(command.key, (transcript) => {
        const active = transcript.runs.find((each) =>
          ["running", "waiting", "stopping"].includes(each.state),
        );
        const asking = active && transcript.questions.some((card) => card.status === "pending");
        if (!active) {
          return {
            ...transcript,
            outbox: [
              ...transcript.outbox,
              message(id, command.text, now, {
                runId: id,
                attachments,
                ...(command.replyToId ? { replyToId: command.replyToId } : {}),
              }),
            ],
            runs: [
              ...transcript.runs,
              newRun(id, { state: "running", origin: "local", bound: true, messageId: id }, now),
            ],
          };
        }
        if (active.state === "stopping" || (command.mode === "queue" && !asking)) {
          return {
            ...transcript,
            outbox: [
              ...transcript.outbox,
              message(id, command.text, now, { mode: "queue", status: "queued", runId: null }),
            ],
            runs: [
              ...transcript.runs,
              newRun(id, { state: "queued", origin: "local", messageId: id }, now),
            ],
          };
        }
        return {
          ...transcript,
          outbox: [
            ...transcript.outbox,
            message(id, command.text, now, {
              ...(command.replyToId ? { replyToId: command.replyToId } : {}),
              mode: command.mode === "queue" ? "queue" : "steer",
              status: asking ? "held" : "sent",
              runId: active.id,
            }),
          ],
        };
      });
      return Promise.resolve({ messageId: id });
    }
    case "stopRun": {
      update((transcript) => ({
        ...transcript,
        runs: transcript.runs.map((each) =>
          each.id === command.runId ? { ...each, state: "stopping", stopRequestedAt: now } : each,
        ),
      }));
      later(
        () =>
          update((transcript) => ({
            ...transcript,
            runs: transcript.runs.map((each) =>
              each.id === command.runId && each.state === "stopping"
                ? { ...each, state: "stopped", endedAt: Date.now() }
                : each.state === "queued"
                  ? { ...each, state: "cancelled" }
                  : each,
            ),
            // As the engine does: nothing starts by itself after a confirmed Stop, and a steer
            // the gateway still held is withdrawn.
            outbox: transcript.outbox.map((each) =>
              each.status === "queued" || each.status === "held"
                ? { ...each, status: "not-sent", runId: null }
                : each.mode === "steer" &&
                    each.status === "sent" &&
                    each.runId === command.runId &&
                    each.steer === undefined
                  ? { ...each, status: "not-sent", steer: "withdrawn", runId: null }
                  : each,
            ),
          })),
        400,
      );
      return Promise.resolve();
    }
    case "cancelQueued":
      update((transcript) => ({
        ...transcript,
        outbox: transcript.outbox.map((each) =>
          each.id === command.messageId ? { ...each, status: "cancelled" } : each,
        ),
        runs: transcript.runs.map((each) =>
          each.id === queuedRun(transcript, command.messageId) && each.state === "queued"
            ? { ...each, state: "cancelled" }
            : each,
        ),
      }));
      return Promise.resolve();
    case "sendQueuedNow":
      update((transcript) => ({
        ...transcript,
        outbox: transcript.outbox.map((each) =>
          each.id === command.messageId
            ? { ...each, status: "sent", mode: "steer", runId: "run-live" }
            : each,
        ),
        runs: transcript.runs.filter(
          (each) => each.id !== queuedRun(transcript, command.messageId),
        ),
      }));
      return Promise.resolve();
    case "takeBackMessage": {
      const taken = get().transcripts[OPEN_TASK]?.outbox.find(
        (each) => each.id === command.messageId,
      );
      if (!taken || (taken.status !== "held" && taken.status !== "queued"))
        return Promise.reject(new Error("That message can no longer be edited."));
      const attachments = taken.attachments.map((file, index) => {
        const info = { id: `back-${command.messageId}-${index}`, ...file };
        files.set(info.id, file);
        return info;
      });
      if (command.look) return Promise.resolve({ text: taken.text, attachments });
      update((transcript) => ({
        ...transcript,
        outbox: transcript.outbox.map((each) =>
          each.id === command.messageId ? { ...each, status: "cancelled" } : each,
        ),
        runs: transcript.runs.map((each) =>
          each.id === queuedRun(transcript, command.messageId) && each.state === "queued"
            ? { ...each, state: "cancelled" }
            : each,
        ),
      }));
      return Promise.resolve({ text: taken.text, attachments });
    }
    case "dismissNotRun":
      return Promise.resolve();
    case "sendAtReset":
      update((transcript) => ({
        ...transcript,
        runs: transcript.runs.map((run) => {
          if (run.id !== command.runId) return run;
          const { atReset: _, ...rest } = run;
          const at = run.error?.resetsAt;
          return command.cancel || at === undefined
            ? rest
            : { ...rest, atReset: { at, state: "waiting" as const } };
        }),
      }));
      // Its row as the client folds it: at rest while the message waits, else as its run ended.
      set({
        ...get(),
        tasksByBot: Object.fromEntries(
          Object.entries(get().tasksByBot).map(([botId, tasks]) => [
            botId,
            tasks.map((task) => {
              if (task.key !== OPEN_TASK) return task;
              const { waitsForReset: _, ...rest } = task;
              return command.cancel
                ? { ...rest, status: "failed" as const }
                : { ...rest, status: "idle" as const, waitsForReset: true as const };
            }),
          ]),
        ),
      });
      return Promise.resolve();
    case "retryNotRun": {
      const transcript = get().transcripts[OPEN_TASK];
      const run = transcript?.runs.find((each) => each.id === command.runId);
      if (!transcript || !run) return Promise.resolve();
      const plan = retryPlan(run, transcript);
      // As the host: the same words, files and reply target.
      const original: Pick<OutgoingMessage, "text" | "attachments" | "replyToId"> | undefined =
        plan?.kind === "again"
          ? transcript.outbox.find((each) => each.id === plan.messageId)
          : plan?.kind === "text"
            ? {
                text: plan.text,
                attachments: [],
                ...(plan.replyToId ? { replyToId: plan.replyToId } : {}),
              }
            : undefined;
      if (!original) return Promise.resolve();
      const id = notRunRetryKey(command.key, run.id);
      // A retry cancelled before it left gives way to a new one under the same key.
      if (transcript.outbox.some((each) => each.id === id && each.status !== "cancelled"))
        return Promise.resolve();
      update((current) => ({
        ...current,
        outbox: [
          ...current.outbox.filter((each) => each.id !== id),
          message(id, original.text, now, {
            runId: id,
            attachments: original.attachments,
            status: "sending",
            ...(original.replyToId ? { replyToId: original.replyToId } : {}),
          }),
        ],
        runs: [
          ...current.runs.filter((each) => each.id !== id),
          newRun(id, { state: "running", origin: "local", bound: true, messageId: id }, now),
        ],
      }));
      return Promise.resolve();
    }
    case "changeNotRunComputerUse": {
      if (command.turnOn) {
        // As the host: a Put back of this card's that is past its week goes with it.
        const { computerUseUndo: undo, ...rest } = get();
        if (undo?.taskKey === command.key && undo.runId === command.runId) set(rest);
        update((transcript) => ({
          ...transcript,
          runs: transcript.runs.map((each) => {
            if (each.id !== command.runId) return each;
            const { computerUseReadback: _readback, ...rest } = each;
            return rest;
          }),
        }));
        return Promise.resolve("on");
      }
      const { computerUseUndo: _undo, ...state } = get();
      set(
        command.restore
          ? state
          : {
              ...state,
              computerUseUndo: {
                taskKey: command.key,
                runId: command.runId,
                previous: true,
                expiresAt: now + 86_400 * SECOND,
              },
            },
      );
      return Promise.resolve(command.restore ? "restored" : "off");
    }
    case "sendAgain": {
      const transcript = get().transcripts[OPEN_TASK];
      const recorded = transcript?.items.find((each) => each.id === command.messageId);
      // On the engine the message is the engine's record, not one this device holds.
      const original =
        transcript?.outbox.find((each) => each.id === command.messageId) ??
        (recorded &&
          message(
            recorded.id,
            recorded.blocks
              .flatMap((block) => (block.kind === "text" ? [block.text] : []))
              .join(""),
            now,
            {
              attachments: (recorded.attachments ?? []).map((file) => ({
                fileName: file.fileName,
                mimeType: file.mimeType ?? "",
                sizeBytes: file.sizeBytes ?? 0,
              })),
            },
          ));
      if (!original) return Promise.reject(new Error("That message is no longer held here."));
      const id = `msg-${Math.random().toString(36).slice(2, 8)}`;
      update((transcript) => ({
        ...transcript,
        outbox: [
          ...transcript.outbox,
          message(id, original.text, now, { runId: id, attachments: original.attachments }),
        ],
        runs: [
          ...transcript.runs,
          newRun(id, { state: "running", origin: "local", bound: true, messageId: id }, now),
        ],
      }));
      return Promise.resolve({ messageId: id });
    }
    case "retryMessage":
      update((transcript) => ({
        ...transcript,
        outbox: transcript.outbox.map((each) =>
          each.id === command.messageId
            ? { ...each, status: "sending", error: null, runId: command.messageId }
            : each,
        ),
        runs: transcript.runs.some((each) =>
          ["running", "waiting", "stopping"].includes(each.state),
        )
          ? transcript.runs
          : [
              ...transcript.runs,
              newRun(
                command.messageId,
                { state: "running", origin: "local", messageId: command.messageId },
                now,
              ),
            ],
      }));
      return Promise.resolve();
    case "deleteMessage":
      update((transcript) => ({
        ...transcript,
        outbox: transcript.outbox.filter((each) => each.id !== command.messageId),
      }));
      return Promise.resolve();
    case "createTask":
      return Promise.resolve({ key: `agent:${command.botId}:new-task` });
    case "answerCopied": {
      const { engineCopied, ...rest } = get();
      const { state: _state, ...known } = engineCopied ?? {};
      set({
        ...rest,
        engineCopied: command.here ? known : { ...known, state: "not-here" },
      });
      return Promise.resolve();
    }
    case "setTurnLimit":
      set({ ...get(), turnLimitMinutes: command.minutes });
      return Promise.resolve();
    case "setStaysAwake":
      set({ ...get(), staysAwake: command.on });
      return Promise.resolve();
    case "setShowChannelChats":
      set({ ...get(), showChannelChats: command.on });
      return Promise.resolve();
    case "setShowGatewayBot":
      set({ ...get(), showGatewayBot: command.on });
      return Promise.resolve();
    case "linkTasks": {
      // As the client builds them: tasks listed on this gateway, never one whose title carries the
      // credential the fixture stands in for (FIXTURE_HELD).
      const { connection, tasksByBot } = get();
      const tasks = Object.values(tasksByBot).flat();
      const gateway = connection.gatewayId;
      // On the engine, as its client: none while not connected, and for a send a chip whose task
      // the list no longer holds is refused, naming it.
      if (connection.engine && connection.status !== "connected") return Promise.resolve([]);
      const gone = command.refuseUnlisted
        ? command.keys.find((key) => !tasks.some((task) => task.key === key))
        : undefined;
      if (gone !== undefined) return refusedFor(gone, "LINK_GONE");
      return Promise.resolve(
        gateway === null
          ? []
          : command.keys.flatMap((key) => {
              const task = tasks.find((each) => each.key === key);
              return task && !task.title.includes(FIXTURE_HELD)
                ? [{ link: { gateway, key }, title: task.title }]
                : [];
            }),
      );
    }
    case "readComposerMenu": {
      // As the gateway lists them for Otto's task: the library skills it has (the person's own and a
      // team skill), its skills and commands; or the bots and a routine.
      const rows: MenuRow[] =
        command.trigger === "/"
          ? [
              {
                kind: "your-skill",
                name: "tide-table",
                description: "Use when someone asks when the tide turns at the harbour.",
                insert: "/skill s_tide_tabl_5ace502a23c5418a9319",
              },
              {
                kind: "team-skill",
                name: "ferry-times",
                description: "Use when someone asks for the next ferry.",
                insert: "/skill s_ferry_tim_8e7f5f9d4d4747729d35",
              },
              {
                kind: "skill",
                name: "healthcheck",
                description: "Check the health of this machine and its services.",
                insert: "/healthcheck",
              },
              {
                kind: "skill",
                name: "weather",
                description: "Get the weather for a place.",
                insert: "/weather",
              },
              {
                kind: "command",
                name: "status",
                description: "Show the session's status.",
                insert: "/status",
              },
              {
                kind: "command",
                name: "compact",
                description: "Compact the session's context.",
                insert: "/compact",
              },
            ]
          : [
              // The bots the sidebar lists, as the client answers (F-562).
              ...listedBots(get()).map((bot) => ({
                kind: "bot" as const,
                name: bot.name,
                description: null,
                insert: `@${bot.name}`,
              })),
              {
                kind: "routine",
                name: "Morning disk check",
                description: null,
                insert: "@Morning disk check",
              },
            ];
      const query = command.query ?? "";
      return Promise.resolve(
        (query ? rows.filter((row) => matchesMenuQuery(row, query)) : rows).slice(0, MAX_MENU_ROWS),
      );
    }
    case "setReaction":
      // As the gateway answers: the message's reactions now, this person's marked.
      update((transcript) => {
        const list = transcript.reactions?.[command.messageId] ?? [];
        const existing = list.find((each) => each.emoji === command.emoji);
        const next = command.remove
          ? list.flatMap((each) =>
              each.emoji !== command.emoji || !each.mine
                ? [each]
                : each.count > 1
                  ? [{ ...each, count: each.count - 1, mine: false }]
                  : [],
            )
          : existing
            ? list.map((each) =>
                each.emoji === command.emoji && !each.mine
                  ? { ...each, count: each.count + 1, mine: true }
                  : each,
              )
            : [...list, { emoji: command.emoji, count: 1, mine: true }];
        const reactions = { ...transcript.reactions };
        if (next.length > 0) reactions[command.messageId] = next;
        else delete reactions[command.messageId];
        return { ...transcript, reactions };
      });
      return Promise.resolve();
    default:
      return undefined;
  }
}
