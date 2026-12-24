// A run the engine's restart cut off at an email (#4438): the email's card says how it ended, so the
// run leaves out "Check whether the last action finished.". Any other run keeps it. Each step is
// titled as the agent's program records it, by that program's own adapter, so a change in either
// name fails here. Every address is at example.com.
import type { AgentRequest, MailSend, TurnRecovery, WorkItem } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { Translator } from "../../agents/src/claude/events.ts";
import { workItem } from "../../agents/src/codex/items.ts";
import { Secrets } from "../../agents/src/codex/scrub.ts";
import { TOOL_SERVER_NAME } from "../../agents/src/engine-tools.ts";
import type { WorkItemEvent } from "../../agents/src/index.ts";
import { mailShown, mailWords } from "../../ui/src/cards/mail-words.ts";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const TASK = "task-1";
const TURN = "turn-1";
const AT = 1_795_000_000_000;

/** A step's title, as each program's adapter records a call of `tool` on the tool server `server`. */
const PROGRAMS = {
  "Claude Code": (tool: string, server = TOOL_SERVER_NAME) => {
    const message = {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: "msg_1",
        content: [{ type: "tool_use", id: "toolu_1", name: `mcp__${server}__${tool}`, input: {} }],
      },
    } as unknown as Parameters<Translator["events"]>[0];
    const [item] = new Translator(new Secrets([]), TOOL_SERVER_NAME).events(message, TURN);
    return (item as WorkItemEvent).title;
  },
  Codex: (tool: string, server = TOOL_SERVER_NAME) =>
    workItem(
      {
        type: "mcpToolCall",
        id: "call_1",
        server,
        tool,
        status: "inProgress",
        arguments: {},
        result: null,
        error: null,
      } as never,
      false,
      undefined,
      TOOL_SERVER_NAME,
    )!.title,
};

const MAIL: MailSend = {
  from: "desk@example.com",
  to: ["ferry@example.com"],
  cc: [],
  bcc: [],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
  digest: "5f".repeat(32),
  state: "waiting",
};

/** The turn's steps, oldest first, each with its title and status; ordinals follow. */
type Step = { title: string; status: string; kind?: string };

/** An email card of the turn, as the record keeps it once settled. */
const card = (id: string, status: string, state: MailSend["state"]): AgentRequest => ({
  id,
  taskId: TASK,
  turnId: TURN,
  kind: "approval",
  prompt: `Send this email from ${MAIL.from}?`,
  options: [
    { id: "send", label: "Send" },
    { id: "decline", label: "Don't send" },
  ],
  status,
  answer: status === "answered" ? { optionId: "send" } : null,
  createdAt: AT + 10,
  action: { kind: "access", mail: { ...MAIL, state } },
});
/** The same card as everyone but the email's person is sent it: only how it ended. */
const TOLD = (mailState: NonNullable<AgentRequest["mailState"]>): AgentRequest => {
  const { action: _action, ...rest } = card("mail-1", "answered", "unconfirmed");
  return { ...rest, prompt: "Robin was asked about an email.", mailState };
};
const NOT_SENT = (id = "mail-1") => card(id, "closed", "waiting");
const NOT_CONFIRMED = (id = "mail-1") => card(id, "answered", "unconfirmed");
const SENT = (id = "mail-0") => card(id, "answered", "sent");

/** The turn as the engine keeps it once its restart stopped it, with its steps and cards. */
function restarted(steps: Step[], requests: AgentRequest[]) {
  const items: WorkItem[] = steps.map((step, at) => ({
    id: `step-${at + 1}`,
    turnId: TURN,
    taskId: TASK,
    kind: step.kind ?? "tool_call",
    status: step.status,
    title: step.title,
    detail: null,
    ordinal: at + 1,
  }));
  const unfinished = items.find((item) => item.status === "interrupted") ?? items.at(-1);
  const recovery: TurnRecovery = {
    generation: 1,
    outcome: "unknown",
    at: AT + 100,
    action: true,
    ...(unfinished === undefined ? {} : { boundary: { item: unfinished.ordinal } }),
  };
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 9,
    task: { id: TASK, botId: "otto" },
    messages: [],
    turns: [
      {
        id: TURN,
        taskId: TASK,
        messageId: "m1",
        status: "stopped",
        canSteer: false,
        stopRequested: false,
        createdAt: AT,
        startedAt: AT + 1,
        endedAt: AT + 100,
        failureKind: "engine-restarted",
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
        recovery,
      },
    ],
    items,
    requests,
    earlier: false,
  } as never);
  const shown = transcriptOf(TASK, record, AT + 200, undefined, [{ id: "otto", name: "Otto" }], {});
  const run = shown.runs[0]!;
  return {
    /** Whether the run asks the person to check its last action. */
    asks: run.recovery?.action === true,
    target: run.recovery?.target,
    unfinished: unfinished?.id,
    /** Each email card's title and line, as the Mac and the iPhone word it. */
    cards: shown.approvals.flatMap((each) => {
      if (each.action?.mail === undefined) return [];
      const words = mailWords(mailShown(each, each.action.mail), each.action.mail, "Otto", true);
      return [[words.title, words.line]];
    }),
  };
}

const ENDED = ["Not sent", "The request ended before anyone approved it."];
const UNCONFIRMED = [
  "Not confirmed",
  "Gmail didn't say whether it went, so check Sent in Gmail before sending it again.",
];

for (const [program, titled] of Object.entries(PROGRAMS)) {
  const email = (status: string): Step => ({ title: titled("send_gmail"), status });
  const other = (status: string): Step => ({ title: titled("read_task"), status });
  const command = (status: string): Step => ({ title: "ls", status, kind: "command" });

  describe(`#4438: a run the engine's restart cut off, on ${program}`, () => {
    it(`#4438: cut off at an email that ended Not sent, on ${program}: no line, the card says so, and Review work still goes to the email`, () => {
      const run = restarted([other("completed"), email("interrupted")], [NOT_SENT()]);
      expect(run.asks).toBe(false);
      expect(run.cards).toEqual([ENDED]);
      expect(run.target).toEqual({ kind: "step", id: run.unfinished });
    });

    it(`#4438: cut off at an email that ended Not confirmed, on ${program}: no line, and the card says so`, () => {
      const run = restarted([email("interrupted")], [NOT_CONFIRMED()]);
      expect(run.asks).toBe(false);
      expect(run.cards).toEqual([UNCONFIRMED]);
    });

    it(`#4438: cut off at any other action, on ${program}, the line stays`, () => {
      expect(restarted([email("completed"), other("interrupted")], [SENT()]).asks).toBe(true);
      expect(restarted([command("interrupted")], []).asks).toBe(true);
    });

    it(`#4438: an email cut off before its card opened, on ${program}, keeps the line`, () => {
      expect(restarted([email("interrupted")], []).asks).toBe(true);
    });

    it(`#4438: an email that finished, then another tool cut off, on ${program}, keeps the line`, () => {
      const run = restarted([email("completed"), other("interrupted")], [NOT_CONFIRMED()]);
      expect(run.asks).toBe(true);
    });

    it(`#4438: two unfinished actions, one of them an email with its card, on ${program}, keep the line`, () => {
      const run = restarted([email("interrupted"), other("interrupted")], [NOT_SENT()]);
      expect(run.asks).toBe(true);
    });

    it(`#4438: two emails, one finished and one cut off with its card, on ${program}: no line`, () => {
      const run = restarted(
        [email("completed"), email("interrupted")],
        [SENT(), NOT_SENT("mail-1")],
      );
      expect(run.asks).toBe(false);
      expect(run.cards).toEqual([["Sent", `Gmail confirmed it went from ${MAIL.from}.`], ENDED]);
    });

    it(`#4438: an email starts, another tool starts, the email ends Not confirmed and the other is cut off, on ${program}: the line stays`, () => {
      // The email's step finished, as Codex marks one that failed: only the other is unfinished.
      const run = restarted([email("failed"), other("interrupted")], [NOT_CONFIRMED()]);
      expect(run.asks).toBe(true);
    });

    it(`#4438: another server's tool of the same name, finished or cut off, on ${program}, keeps the line`, () => {
      // Another server under the engine's name: the same recorded name, and no card of its own.
      const theirs = (status: string): Step => ({ title: titled("send_gmail"), status });
      // It finished beside the engine's email, which was cut off with its card.
      expect(restarted([theirs("completed"), email("interrupted")], [NOT_SENT()]).asks).toBe(true);
      // It was cut off, after the engine's email finished with its card.
      expect(restarted([email("completed"), theirs("interrupted")], [SENT()]).asks).toBe(true);
    });
  });
}

it("#3617: someone else's email that a restart cut off asks nobody else to check it, as its card says how it ended", () => {
  const email = (status: string): Step => ({
    title: PROGRAMS["Claude Code"]("send_gmail"),
    status,
  });
  expect(restarted([email("interrupted")], [TOLD("unconfirmed")]).asks).toBe(false);
  expect(restarted([email("interrupted")], [TOLD("not-sent")]).asks).toBe(false);
  // Another email's card doesn't say it of this one.
  expect(restarted([email("completed"), email("interrupted")], [TOLD("sent")]).asks).toBe(true);
});

it("#4438: each program's name for the engine's send_gmail is its own, and no other server's", () => {
  expect(PROGRAMS["Claude Code"]("send_gmail")).toBe("mcp__clawtrate__send_gmail");
  expect(PROGRAMS.Codex("send_gmail")).toBe("clawtrate: send_gmail");
  // A server of another name records another name, which is no email here.
  for (const title of [
    PROGRAMS["Claude Code"]("send_gmail", "mail"),
    PROGRAMS.Codex("send_gmail", "mail"),
  ])
    expect(restarted([{ title, status: "interrupted" }], [NOT_SENT()]).asks).toBe(true);
});
