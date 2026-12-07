// Seeds the finished scenario examples (seed-data.ts) through a paired operator
// client, and verifies them. The client plays the user: it sends each prompt
// with `chat.send`, answers the question with `question.resolve` and resolves
// the approval with `exec.approval.resolve`, then checks the run's outcome and
// the session's durable history.

import { GatewayClientRequestTimeoutError } from "@openclaw/gateway-client";
import { CODING_AGENT_SERVER } from "./coding-agent-mcp.ts";
import { TERMINAL_CHAT_STATES, type GatewayEvent, type OperatorSession } from "./operator.ts";
import {
  resolveRound,
  SAME_CALL_REPLY_SECONDS,
  SAME_CALL_RUN_MS,
  scenarioRounds,
  selectScenarios,
} from "./scenarios.ts";
import { isSessionStateNotice } from "./scripts.ts";
import {
  SCENARIO_EXAMPLES,
  SEED_BOTS,
  sessionKeyFor,
  type ExampleResult,
  type ScenarioExample,
  type SeedBot,
} from "./seed-data.ts";

type JsonRecord = Record<string, unknown>;
const rec = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" ? (value as JsonRecord) : {};

/** The smallest scopes that let the seed send, answer and approve. */
export const SEED_SCOPES = [
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
];
/** Approval events reach only clients that say they can show approvals. */
export const SEED_CAPS = ["tool-events", "approvals", "exec-approvals"];

/**
 * Ceilings, not waits: each ends as soon as the gateway reports (#883). A question or an approval
 * comes after the run's preparation and first model call; on a loaded hosted runner one chat
 * send's preparation took 35 s, over half the 60 s this used to give. The bot-to-bot answer has
 * the same 180 s (`SAME_CALL_REPLY_SECONDS`), as do the seed's connect and each of its requests.
 */
export const SEED_ANSWER_MS = SAME_CALL_REPLY_SECONDS * 1000;
/** A whole example run: the answer it may wait on, and the run's own work around it. */
export const SEED_RUN_MS = SAME_CALL_RUN_MS;

const seconds = (ms: number) => Math.round(ms / 1000);

/** What the gateway last reported about a run after event `after`, and how long ago. */
export function lastReport(events: GatewayEvent[], runId: string, after: number): string {
  const last = events.findLast((e) => e.seq > after && rec(e.payload).runId === runId);
  if (!last) return `nothing about run ${runId}`;
  const payload = rec(last.payload);
  const data = rec(payload.data);
  const words = [last.event, payload.stream, data.phase ?? payload.state, data.name].filter(
    (word) => typeof word === "string" && word !== "",
  );
  return `${words.join(" ")}, ${seconds(Date.now() - last.at)} s before the seed stopped`;
}

export type HistoryRow = {
  details?: unknown;
  role?: string;
  provenance?: unknown;
  stopReason?: string;
  isError?: boolean;
  content?: unknown;
  toolName?: string;
};

const textOf = (row: HistoryRow): string =>
  Array.isArray(row.content)
    ? row.content
        .map((part) => (rec(part).type === "text" ? String(rec(part).text ?? "") : ""))
        .join("")
    : typeof row.content === "string"
      ? row.content
      : "";

/** The reasoning and tool calls an example's prompt scripts, from its scenario. */
export function scriptedSteps(example: ScenarioExample) {
  const ctx = { agentId: example.botId, sessionKey: null, results: [] };
  const steps = scenarioRounds(selectScenarios(example.prompt)).flatMap((round) =>
    resolveRound(round, ctx, "seed"),
  );
  return {
    reasoning: steps.flatMap((step) => (step.kind === "reasoning" ? [step.text] : [])),
    calls: steps.flatMap((step) =>
      step.kind === "tool" ? [{ name: step.name, arguments: step.arguments }] : [],
    ),
  };
}

/** Thinking blocks and tool calls of a history's assistant rows, in order. */
function assistantBlocks(rows: HistoryRow[]) {
  const blocks = rows.flatMap((row) =>
    row.role === "assistant" && Array.isArray(row.content) ? (row.content as unknown[]) : [],
  );
  return {
    reasoning: blocks.flatMap((part) =>
      rec(part).type === "thinking" ? [String(rec(part).thinking ?? "")] : [],
    ),
    calls: blocks.flatMap((part) =>
      rec(part).type === "toolCall"
        ? [{ name: String(rec(part).name), arguments: rec(part).arguments }]
        : [],
    ),
  };
}

/** A value as an example expects it: exactly, by a pattern, or "count" for a whole number of at least 0. */
function matches(value: unknown, expected: unknown): boolean {
  if (expected instanceof RegExp) return typeof value === "string" && expected.test(value);
  if (expected === "count") return Number.isSafeInteger(value) && (value as number) >= 0;
  return JSON.stringify(value) === JSON.stringify(expected);
}

/** Each tool result row against its expectation: tool, error flag, every text block, details. */
export function resultProblems(rows: HistoryRow[], expected: ExampleResult[]): string[] {
  const problems: string[] = [];
  if (rows.length !== expected.length) {
    problems.push(`expected ${expected.length} tool results, found ${rows.length}`);
  }
  for (const [i, want] of expected.entries()) {
    const row = rows[i];
    const where = `result ${i + 1} (${want.toolName})`;
    if (!row) continue;
    if (row.toolName !== want.toolName) problems.push(`${where} is from ${String(row.toolName)}`);
    // A boolean, as the history's tool result schema requires: missing or any
    // other type is wrong, not read as false or true.
    if (row.isError !== want.isError)
      problems.push(
        `${where} has isError ${JSON.stringify(row.isError)}, expected ${want.isError}`,
      );
    const blocks = Array.isArray(row.content) ? (row.content as JsonRecord[]) : [];
    const texts = blocks.map((b) => (b.type === "text" ? String(b.text) : `<${String(b.type)}>`));
    if (
      texts.length !== want.content.length ||
      !want.content.every((c, k) => matches(texts[k], c))
    ) {
      problems.push(
        `${where} text differs from the script: ${JSON.stringify(texts).slice(0, 160)}`,
      );
    }
    const details = (row as { details?: unknown }).details;
    if (want.details === undefined) {
      if (details !== undefined) problems.push(`${where} has details, expected none`);
    } else {
      const got = rec(details);
      const keys = Object.keys(want.details).sort();
      if (JSON.stringify(Object.keys(got).sort()) !== JSON.stringify(keys)) {
        problems.push(
          `${where} details keys ${JSON.stringify(Object.keys(got))}, expected ${JSON.stringify(keys)}`,
        );
      }
      for (const key of keys) {
        if (!matches(got[key], want.details[key])) problems.push(`${where} details.${key} differs`);
      }
    }
  }
  return problems;
}

/**
 * The gateway's notice that a task the bot's main task watches changed: a user row it writes
 * itself, after the seed (#576), so a seeded instance's main task has one (#1062). The notice's
 * text alone, marked as the gateway's own. A person's copy of the text has no such mark.
 */
export const isGatewayNotice = (row: HistoryRow) =>
  row.role === "user" &&
  rec(row.provenance).kind === "internal_system" &&
  rec(row.provenance).sourceTool === "session" &&
  isSessionStateNotice(textOf(row));

/** Check an example session's history against what it should hold. Returns what is wrong. */
export function checkExampleHistory(rows: HistoryRow[], example: ScenarioExample): string[] {
  const problems: string[] = [];
  const scripted = scriptedSteps(example);
  const found = assistantBlocks(rows);
  // Reasoning steps of one model call can arrive as one block, so compare the text in order.
  if (found.reasoning.join("\n") !== scripted.reasoning.join("\n")) {
    problems.push(
      `expected reasoning ${JSON.stringify(scripted.reasoning)}, found ${JSON.stringify(found.reasoning)}`,
    );
  }
  if (JSON.stringify(found.calls) !== JSON.stringify(scripted.calls)) {
    problems.push(
      `expected the scripted calls and arguments ${JSON.stringify(scripted.calls)}, found ${JSON.stringify(found.calls)}`,
    );
  }
  // The person's own turn; a message from another bot is not a user row in chat.history, and
  // the gateway's notice is a user row it writes itself (#1062).
  const users = rows.filter((row) => row.role === "user" && !isGatewayNotice(row)).length;
  if (users !== 1) problems.push(`expected one user turn, found ${users}`);
  const calls = rows.flatMap((row) =>
    row.role === "assistant" && Array.isArray(row.content)
      ? row.content.flatMap((part) =>
          rec(part).type === "toolCall" ? [String(rec(part).name)] : [],
        )
      : [],
  );
  if (JSON.stringify(calls) !== JSON.stringify(example.toolCalls)) {
    problems.push(
      `expected tool calls ${JSON.stringify(example.toolCalls)}, found ${JSON.stringify(calls)}`,
    );
  }
  problems.push(
    ...resultProblems(
      rows.filter((row) => row.role === "toolResult"),
      example.results,
    ),
  );
  // Every completed reply of the bot's own (not a forwarded message) is the scripted one.
  const finals = rows.filter(
    (row) => row.role === "assistant" && row.stopReason === "stop" && !row.provenance,
  );
  if (finals.length === 0 || finals.some((row) => textOf(row).trim() !== example.finalText)) {
    problems.push("a completed reply differs from the scripted text");
  }
  return problems;
}

async function history(op: OperatorSession, sessionKey: string): Promise<HistoryRow[]> {
  const out = await op.request<{ messages?: HistoryRow[] }>("chat.history", {
    sessionKey,
    limit: 200,
  });
  return out.messages ?? [];
}

/** Play one example as the user and verify it; returns its run. Throws with what went wrong. */
export async function seedExample(
  op: OperatorSession,
  example: ScenarioExample,
  log: (line: string) => void,
): Promise<SeededRun> {
  const key = sessionKeyFor(example.botId, example.slug);
  const where = `${example.botId} / ${example.label}`;
  await op.request("sessions.messages.subscribe", { key, includeApprovals: true });
  const before = op.lastSeq;
  const sent = await op.send(key, example.prompt);
  const runId = String(sent.runId ?? "");
  if (!runId) throw new Error(`${where}: chat.send returned no run id`);
  const ofThisSession = (payload: unknown) => {
    const p = rec(payload);
    return p.sessionKey === key || rec(p.request).sessionKey === key;
  };
  /** A wait that stops the seed says how long it waited and what the gateway last reported. */
  const within = async <T>(what: string, wait: Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await wait;
    } catch (error) {
      throw new Error(
        `${where}: no ${what} after ${seconds(Date.now() - started)} s; the gateway last reported ${lastReport(op.events, runId, before)}`,
        { cause: error },
      );
    }
  };

  if (example.interaction?.kind === "question") {
    const asked = await within(
      "question",
      op.waitFor(
        `the question in ${key}`,
        (e) => e.event === "question.requested" && ofThisSession(e.payload),
        SEED_ANSWER_MS,
        before,
      ),
    );
    const id = String(rec(asked.payload).id);
    await op.request("question.resolve", { id, answers: { answers: example.interaction.answers } });
    log(`    answered question ${id} with question.resolve`);
  }
  if (example.interaction?.kind === "approval") {
    const asked = await within(
      "approval request",
      op.waitFor(
        `the approval in ${key}`,
        (e) => e.event === "exec.approval.requested" && ofThisSession(e.payload),
        SEED_ANSWER_MS,
        before,
      ),
    );
    const request = rec(rec(asked.payload).request);
    if (request.command !== example.interaction.command) {
      throw new Error(
        `${where}: approval asked for ${JSON.stringify(request.command)}, not the scripted command`,
      );
    }
    const id = String(rec(asked.payload).id);
    await op.request("exec.approval.resolve", { id, decision: example.interaction.decision });
    log(
      `    resolved approval ${id} for \`${example.interaction.command}\` with ${example.interaction.decision}`,
    );
  }

  const end = await within("end of the run", op.terminal(runId, SEED_RUN_MS));
  // The run's end, before the checks below: a wait for what the gateway does next counts from it.
  const endedAt = Date.now();
  if (end.state !== "final") {
    throw new Error(`${where}: run ended ${String(end.state)} (${String(end.errorMessage ?? "")})`);
  }
  if (example.recipientSession) {
    const toolEvent = (phase: string) =>
      op.events.find(
        (e) =>
          e.seq > before &&
          e.event === "agent" &&
          rec(e.payload).runId === runId &&
          rec(e.payload).stream === "tool" &&
          rec(rec(e.payload).data).phase === phase,
      );
    const result = toolEvent("result");
    const details = rec(rec(rec(result?.payload).data).result).details;
    const recipientRun = String(rec(details).runId ?? "");
    if (rec(details).status !== "ok" || !recipientRun) {
      // A later turn may still bring the answer, but the example is the answer within the call.
      const sent = toolEvent("start");
      const waited = result && sent ? `after ${seconds(result.at - sent.at)} s` : "";
      const disposition = rec(details).targetDisposition;
      throw new Error(
        [
          `${where}: the message was not answered within the call's ${SAME_CALL_REPLY_SECONDS} s:`,
          result
            ? `sessions_send reported ${JSON.stringify(rec(details).status ?? null)}`
            : "the gateway reported no sessions_send result",
          ...(typeof disposition === "string" ? [`(${disposition})`] : []),
          ...(waited ? [waited] : []),
        ].join(" "),
      );
    }
    const reply = op.events.find(
      (e) =>
        e.event === "chat" &&
        rec(e.payload).runId === recipientRun &&
        TERMINAL_CHAT_STATES.includes(String(rec(e.payload).state)),
    );
    if (
      rec(reply?.payload).state !== "final" ||
      rec(reply?.payload).sessionKey !== example.recipientSession
    ) {
      throw new Error(
        `${where}: the recipient's run did not finish in ${example.recipientSession}`,
      );
    }
  }
  await verifyExample(op, example);
  await op.request("sessions.patch", { key, label: example.label });
  return { runId, endedAt };
}

/**
 * The recipient's side of a bot-to-bot example: the sender's message, marked
 * as an inter-session message from the sender's task (the gateway records it
 * with role "assistant"), and the reply after it.
 */
export function checkRecipientExchange(
  rows: HistoryRow[],
  senderKey: string,
  message: string,
  reply: string,
): string[] {
  // `chat.history` is a display projection: it shows a message forwarded by
  // sessions_send as an assistant row with inter-session provenance, although
  // the gateway builds the stored input as a user message.
  const incoming = rows.filter((row) => rec(row.provenance).sourceSessionKey === senderKey);
  if (incoming.length !== 1) {
    return [
      `expected one message from ${senderKey} in the recipient's history, found ${incoming.length}`,
    ];
  }
  const row = incoming[0]!;
  const problems: string[] = [];
  const provenance = rec(row.provenance);
  if (row.role !== "assistant") problems.push(`the forwarded message has role ${String(row.role)}`);
  if (provenance.kind !== "inter_session" || provenance.sourceTool !== "sessions_send") {
    problems.push(`the forwarded message's provenance is ${JSON.stringify(provenance)}`);
  }
  if (row.content !== message)
    problems.push(`the forwarded message is ${JSON.stringify(row.content)}`);
  const answered = rows
    .slice(rows.indexOf(row) + 1)
    .some(
      (r) =>
        r.role === "assistant" &&
        r.stopReason === "stop" &&
        !r.provenance &&
        textOf(r).trim() === reply,
    );
  if (!answered) problems.push("the recipient's reply is not after the message");
  return problems;
}

/** Verify an example's session from its history alone; used again by `seed`. */
export async function verifyExample(op: OperatorSession, example: ScenarioExample): Promise<void> {
  const key = sessionKeyFor(example.botId, example.slug);
  const problems = checkExampleHistory(await history(op, key), example);
  if (example.recipientSession) {
    const call = scriptedSteps(example).calls.find((c) => c.name === "sessions_send");
    const message = String(rec(call?.arguments).message ?? "");
    // The recipient's reply is the note its own example scripts.
    const reply =
      SCENARIO_EXAMPLES.find((e) => sessionKeyFor(e.botId, e.slug) === example.recipientSession)
        ?.finalText ?? "";
    problems.push(
      ...checkRecipientExchange(await history(op, example.recipientSession), key, message, reply),
    );
  }
  if (problems.length > 0) {
    throw new ExampleMismatch(`${example.botId} / ${example.label}: ${problems.join("; ")}`);
  }
}

/**
 * The gateway's notice turn in a main task, counted from the end of the seed's own last run there
 * (#1146, #1149). OpenClaw starts it 20 s after it queued it, during that run's prompt preparation,
 * and does not say when it is admitted; on loaded runners it started 20 to 26 s after the run ended
 * and ran for 2 to 10 s. With no run in progress at `NOTICE_TURN_BOUND_MS` the seed goes on; a run
 * in progress then has until `NOTICE_TURN_LIMIT_MS`, and the seed stops. Every read and pause of the
 * wait ends by `NOTICE_TURN_LIMIT_MS`, so the most it can add is 120 s after that run's end, less
 * the time the examples in between took.
 */
export const NOTICE_TURN_BOUND_MS = 60_000;
export const NOTICE_TURN_LIMIT_MS = 120_000;

/** One of the seed's runs: its id, and when it ended. */
export type SeededRun = { runId: string; endedAt: number };

/** The seed's own runs in a task, and when the last of them ended. */
export type OwnRuns = { runIds: readonly string[]; endedAt: number };

/**
 * Wait until the gateway's notice turn in task `key` has ended, before a step that writes there
 * (#1146, #1149). The seed's first run in Marlow's main task takes in the notices its Marlow
 * conversations queued, and OpenClaw queues one more for the changes since, which it runs there
 * as a turn of its own. A message sent into the task while that turn was admitted collided with
 * it: one of the two failed.
 *
 * Done once the task's history holds the gateway's notice and its latest run, not one of the
 * seed's, has ended. Only two things stop the seed: that run having ended badly, in the final
 * wait's words, and a run still in progress at the limit. A task with no run in progress at the
 * bound goes on, as the seed did before this wait: a notice that never came is no failure. A read
 * of the wait's own that fails or runs out of time goes on too, and says the turn was not
 * confirmed.
 */
export async function awaitNoticeTurn(
  op: Pick<OperatorSession, "request">,
  key: string,
  own: OwnRuns,
  log: (line: string) => void,
  options: { boundMs?: number; limitMs?: number; pollMs?: number } = {},
): Promise<void> {
  const boundMs = options.boundMs ?? NOTICE_TURN_BOUND_MS;
  const limitMs = options.limitMs ?? NOTICE_TURN_LIMIT_MS;
  const pollMs = options.pollMs ?? 1_000;
  const boundAt = own.endedAt + boundMs;
  const limitAt = own.endedAt + limitMs;
  const agentId = key.split(":")[1];
  const unconfirmed = (why: string) =>
    log(`    the gateway's notice turn in ${key} could not be confirmed (${why}); going on`);
  /** A read with the time left until the limit; what went wrong when it could not be made. */
  const read = async <T>(method: string, params: unknown): Promise<T | { failed: string }> => {
    const left = limitAt - Date.now();
    if (left <= 0) return { failed: `no time left for ${method}` };
    try {
      return await op.request<T>(method, params, left);
    } catch (error) {
      return { failed: `${method}: ${error instanceof Error ? error.message : String(error)}` };
    }
  };
  const failed = (answer: object): answer is { failed: string } => "failed" in answer;
  /** The task's row at the last read, when it had a run in progress. */
  let busy: TaskRow | undefined;
  for (;;) {
    if (Date.now() >= limitAt) {
      if (busy) {
        throw new Error(
          `${key} still had a run in progress (latest run ${busy.lastRunId ?? "(no id)"}) ${seconds(limitMs)} s after the seed's own run there ended`,
        );
      }
      unconfirmed(`no answer within ${seconds(limitMs)} s of the seed's run there`);
      return;
    }
    const listed = await read<{ sessions?: TaskRow[] }>("sessions.list", { agentId, search: key });
    if (failed(listed)) return unconfirmed(listed.failed);
    const row = listed.sessions?.find((r) => r.key === key);
    busy =
      row?.hasActiveRun === true || row?.status === "running" || row?.status === "queued"
        ? row
        : undefined;
    const gatewayRun = row?.lastRunId !== undefined && !own.runIds.includes(row.lastRunId);
    if (row && !busy && gatewayRun) {
      if (endedBadly(row)) throw new Error(failedRunLine(row));
      const rows = await read<{ messages?: HistoryRow[] }>("chat.history", {
        sessionKey: key,
        limit: 200,
      });
      if (failed(rows)) return unconfirmed(rows.failed);
      if ((rows.messages ?? []).some(isGatewayNotice)) {
        log(`    the gateway's notice turn in ${key} has ended`);
        return;
      }
    }
    if (!busy && Date.now() >= boundAt) {
      log(
        `    no notice turn came in ${key} within ${seconds(boundMs)} s of the seed's run there; going on`,
      );
      return;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, Math.min(pollMs, limitAt - Date.now()))),
    );
  }
}

/**
 * Play the live examples in order, as the user (#1146, #1149). An example already seeded is only
 * verified. Before an example that messages another task, the seed waits for the gateway's notice
 * turn there, when the seed ran something in that task this time; otherwise it does not wait.
 */
export async function seedExamples(
  op: OperatorSession,
  examples: readonly ScenarioExample[],
  steps: {
    seeded: (example: ScenarioExample, key: string) => boolean;
    seed: (example: ScenarioExample) => Promise<SeededRun>;
    log: (line: string) => void;
    verify?: (example: ScenarioExample) => Promise<void>;
  },
): Promise<void> {
  const verify = steps.verify ?? ((example: ScenarioExample) => verifyExample(op, example));
  const ownRuns = new Map<string, OwnRuns>();
  for (const example of examples) {
    const key = sessionKeyFor(example.botId, example.slug);
    const bot = SEED_BOTS.find((b) => b.id === example.botId)?.name ?? example.botId;
    if (steps.seeded(example, key)) {
      await verify(example);
      steps.log(`  ${bot}: ${example.label} (already seeded, verified)`);
      continue;
    }
    steps.log(`  ${bot}: ${example.label}`);
    const own = example.recipientSession ? ownRuns.get(example.recipientSession) : undefined;
    if (example.recipientSession && own)
      await awaitNoticeTurn(op, example.recipientSession, own, steps.log);
    const run = await steps.seed(example);
    ownRuns.set(key, {
      runIds: [...(ownRuns.get(key)?.runIds ?? []), run.runId],
      endedAt: run.endedAt,
    });
  }
}

/** An example's run ended, and its history is not what the script made. */
export class ExampleMismatch extends Error {}

/**
 * The tools the latest model request in a task offered, as the scripted model recorded them;
 * null when there is no record. It may throw: the seed only reads it to explain a failure.
 */
export type OfferedTools = (sessionKey: string, signal: AbortSignal) => Promise<string[] | null>;

/** The look at the scripted model's record: one local request, answered at once. */
export const OFFERED_LOOKUP_MS = 5_000;

/**
 * The tools in the scripted model's answer about task `sessionKey`: an HTTP 200 whose body names
 * that task and lists its tools. Null for anything else.
 */
export function offeredInAnswer(
  status: number,
  body: unknown,
  sessionKey: string,
): string[] | null {
  if (status !== 200) return null;
  const { session, tools } = rec(body);
  if (session !== sessionKey || !Array.isArray(tools)) return null;
  return tools.every((tool) => typeof tool === "string") ? (tools as string[]) : null;
}

/** The coding agent's tools an example calls that a request offering `offered` lacked. */
export function unofferedCoderTools(
  example: ScenarioExample,
  offered: readonly string[],
): string[] {
  const coder = `${CODING_AGENT_SERVER}__`;
  return example.toolCalls.filter((name) => name.startsWith(coder) && !offered.includes(name));
}

/**
 * Why a coding-agent example probably failed, when the record shows its request lacked the
 * `coder__` tools it calls (#1036); null otherwise. Nothing the lookup does can change the
 * outcome: an error, a slow answer, no record or a record with the tools gives null.
 */
export async function coderToolsNote(
  example: ScenarioExample,
  offeredTools: OfferedTools,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("no answer")), OFFERED_LOOKUP_MS);
  try {
    const late = new Promise<never>((_resolve, reject) =>
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason)),
    );
    late.catch(() => {});
    const key = sessionKeyFor(example.botId, example.slug);
    const offered = await Promise.race([offeredTools(key, controller.signal), late]);
    if (offered === null) return null;
    const missing = unofferedCoderTools(example, offered);
    if (missing.length === 0) return null;
    return (
      `The task's model request was not offered ${missing.join(", ")}. The usual cause is that ` +
      `the gateway's "${CODING_AGENT_SERVER}" server did not start within the 30 s OpenClaw gives ` +
      `it on a slow runner, or OpenClaw was holding its start off after such a failure (#1036); ` +
      `rerun the job.`
    );
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const callsCoder = (example: ScenarioExample) =>
  example.toolCalls.some((name) => name.startsWith(`${CODING_AGENT_SERVER}__`));

/** The examples a seed runs: on an instance without the coding agent, none that calls it. */
export const examplesToSeed = (options: { noCodingAgent?: boolean }) =>
  options.noCodingAgent ? SCENARIO_EXAMPLES.filter((e) => !callsCoder(e)) : SCENARIO_EXAMPLES;

/**
 * Seed an example. When a coding-agent example's history is wrong and its request lacked the
 * `coder__` tools, the failure says so; the seed stops either way.
 */
export async function seedExampleExplained(
  op: OperatorSession,
  example: ScenarioExample,
  log: (line: string) => void,
  offeredTools: OfferedTools,
): Promise<SeededRun> {
  try {
    return await seedExample(op, example, log);
  } catch (error) {
    if (!(error instanceof ExampleMismatch)) throw error;
    if (!callsCoder(example)) throw error;
    const note = await coderToolsNote(example, offeredTools);
    if (note === null) throw error;
    throw new ExampleMismatch(`${error.message}. ${note}`, { cause: error });
  }
}

/**
 * The bots' main tasks a seed of these bots and examples opens: a scripted conversation's or an
 * example's.
 */
const seededMainTasks = (bots: SeedBot[], examples: ScenarioExample[]) => [
  ...bots.flatMap((bot) =>
    bot.tasks.filter((task) => task.main).map((task) => sessionKeyFor(bot.id, task.slug)),
  ),
  ...examples.filter((e) => e.slug === "main").map((e) => sessionKeyFor(e.botId, e.slug)),
];

/** The bots' main tasks the seed opens. */
export const SEEDED_MAIN_TASKS = seededMainTasks(SEED_BOTS, SCENARIO_EXAMPLES);

/**
 * The main tasks among those a seed opens that can get the gateway's "Session … changed (other
 * actor)" notice as a turn of its own after the seed's runs, the ones the seed waits on (#576,
 * #1066). A bot's main task is the parent of each task made with `sessions.create` for that bot,
 * and a person's message in such a task queues a notice for its parent. A message sent into one of
 * the bot's tasks from another bot's task changes it from outside as well, so it counts too. The
 * gateway runs a notice only in a main task that exists, so a bot whose main task the seed never
 * opens has nothing to wait on.
 *
 * With today's seed data this is Marlow's main task alone. "Notes for Pip" opens it, Marlow's
 * scripted tasks are made with `sessions.create`, and Pip's "Ask Marlow about the plan" writes to
 * it. The gateway's own `main` has no other task. Juniper, Otto and Pip have created tasks but no
 * main task the seed opens. A new seeded bot with either kind of task is picked up here.
 */
export function noticedMainTasks(bots: SeedBot[], examples: ScenarioExample[]): string[] {
  const botOf = (key: string) => key.split(":")[1];
  return seededMainTasks(bots, examples).filter((key) => {
    const bot = botOf(key);
    const created = bots.some((b) => b.id === bot && b.tasks.some((task) => !task.main));
    const messaged = examples.some(
      (e) =>
        e.recipientSession !== undefined && botOf(e.recipientSession) === bot && e.botId !== bot,
    );
    return created || messaged;
  });
}

/** The main tasks the seed waits on, from the seed's own data. */
export const NOTICED_MAIN_TASKS = noticedMainTasks(SEED_BOTS, SCENARIO_EXAMPLES);

/**
 * How long a main task must have had no run before the seed counts it settled (#576). The seed's
 * messages in a bot's tasks queue a notice for their parent, the bot's main task, and once that
 * task exists the gateway runs the notice there as a turn of its own: 20 s after it queued it
 * (the state notices' delay in OpenClaw 2026.10.6, 2026.11.10 and 2026.11.11), and on a loaded
 * runner some seconds more before the turn shows on the task's row.
 */
export const MAIN_TASK_QUIET_MS = 45_000;

type TaskRow = {
  key?: string;
  status?: string;
  hasActiveRun?: boolean;
  endedAt?: number;
  updatedAt?: number;
  lastRunId?: string;
  lastRunError?: string;
  suppressErrorNotice?: boolean;
};

/** The final wait's words for a task whose latest run did not end well. */
const failedRunLine = (row: TaskRow) =>
  `${row.key}: its latest run ${row.lastRunId ?? "(no id)"} ended ${row.status ?? "with no status"}${row.lastRunError ? ` (${row.lastRunError})` : ""}, after the seed's own runs there ended well`;

/**
 * A row whose latest run did not end well. An end the gateway marked not to show (2026.11.10's
 * for a turn no person asked for that answered nothing) is no failure, as in the app.
 */
const endedBadly = (row: TaskRow) =>
  row.suppressErrorNotice !== true &&
  ((row.status !== undefined && row.status !== "done") || Boolean(row.lastRunError));

/**
 * Wait until none of these tasks has had a run for `quietMs`, then throw for each whose latest
 * run did not end well: a turn the gateway started there on its own ends, and ends well, before
 * the seed does (#576). Throws as well when they are not quiet within `limitMs`, and no later: no
 * read starts once that time is up, and each read has only the time left (#1066).
 */
export async function settleTasks(
  op: Pick<OperatorSession, "request">,
  keys: string[],
  options: { quietMs?: number; limitMs?: number; pollMs?: number } = {},
): Promise<void> {
  const quietMs = options.quietMs ?? MAIN_TASK_QUIET_MS;
  const limitMs = options.limitMs ?? quietMs + SEED_RUN_MS;
  const pollMs = options.pollMs ?? 1_000;
  const deadline = Date.now() + limitMs;
  /** The tasks that had a run at the last read that answered. */
  let busy: TaskRow[] = [];
  const timeUp = (cause?: unknown) =>
    new Error(
      busy.length > 0
        ? `${busy.map((row) => row.key).join(", ")} still had a run after ${seconds(limitMs)} s`
        : `the bots' main tasks were not quiet for ${seconds(quietMs)} s within ${seconds(limitMs)} s`,
      cause === undefined ? undefined : { cause },
    );
  for (;;) {
    // The tasks are all asked at this moment. A row says nothing about the time after it was
    // read, so quiet time counts to here, not to when the slowest answer came back.
    const askedAt = Date.now();
    const left = deadline - askedAt;
    if (left <= 0) throw timeUp();
    let rows: TaskRow[];
    try {
      rows = (
        await Promise.all(
          keys.map(async (key) => {
            const agentId = key.split(":")[1];
            const listed = await op.request<{ sessions?: TaskRow[] }>(
              "sessions.list",
              { agentId, search: key },
              left,
            );
            return listed.sessions?.find((row) => row.key === key);
          }),
        )
      ).filter((row): row is TaskRow => row !== undefined);
    } catch (error) {
      // A read the deadline cut off is the wait's own time running out. Each read's limit is the
      // time left, so the client's timeout is that cut-off even when its timer fires a moment
      // before the clock reaches the deadline.
      if (Date.now() >= deadline || error instanceof GatewayClientRequestTimeoutError)
        throw timeUp(error);
      throw error;
    }
    busy = rows.filter(
      (row) => row.hasActiveRun === true || row.status === "running" || row.status === "queued",
    );
    const lastEnd = Math.max(0, ...rows.map((row) => row.endedAt ?? row.updatedAt ?? 0));
    const quietFor = askedAt - lastEnd;
    if (busy.length === 0 && quietFor >= quietMs) {
      const failed = rows.filter(endedBadly);
      if (failed.length === 0) return;
      throw new Error(failed.map(failedRunLine).join("; "));
    }
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(deadline - Date.now(), busy.length > 0 ? pollMs : quietMs - quietFor),
      ),
    );
  }
}
