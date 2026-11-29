// A failed coding-agent example says when its request was not offered the `coder__` tools
// (#1036). On a loaded hosted runner OpenClaw's start of the `coder` server ran past its 30 s, the
// bot's next turn was held off too, and the seed stopped on "Hand off to the coding agent" with
// every scripted step missing and nothing about why. The seed still stops; the failure now names
// the likely cause, and the look that finds it can never change the outcome. Here a stand-in
// gateway records the history the runner had, or the scripted one. Time is faked; nothing waits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { devConfig } from "../src/cli.ts";
import { SEND_MESSAGE_TEXT } from "../src/coding-agent-mcp.ts";
import {
  OFFERED_LOOKUP_MS,
  offeredInAnswer,
  scriptedSteps,
  seedExampleExplained,
  type OfferedTools,
} from "../src/examples.ts";
import { OperatorSession } from "../src/operator.ts";
import { SCENARIO_EXAMPLES, sessionKeyFor, type ScenarioExample } from "../src/seed-data.ts";
import { toolJson } from "../src/versions.ts";

type JsonRecord = Record<string, unknown>;

const example = (slug: string): ScenarioExample => SCENARIO_EXAMPLES.find((e) => e.slug === slug)!;
const HANDOFF = example("coding-handoff");
const KEY = sessionKeyFor(HANDOFF.botId, HANDOFF.slug);
const CALL = scriptedSteps(HANDOFF).calls[0]!;
/**
 * The issue's own failure, as the seed reported it on the runner, but for its last clause: the
 * stand-in's closing reply is the scripted one.
 */
const ISSUE_FAILURE =
  `clawtrate-main-bot / Hand off to the coding agent: expected reasoning ["This is a coding change. I will hand it to the coding agent."], found []; ` +
  `expected the scripted calls and arguments [{"name":"coder__send_message","arguments":{"message":"Add a dark mode toggle to the settings page."}}], found []; ` +
  `expected tool calls ["coder__send_message"], found []; result 1 (coder__send_message) has isError true, expected false; ` +
  `result 1 (coder__send_message) text differs from the script: ["Tool coder__send_message not found"]`;
const NOTE =
  `The task's model request was not offered coder__send_message. The usual cause is that the ` +
  `gateway's "coder" server did not start within the 30 s OpenClaw gives it on a slow runner, or ` +
  `OpenClaw was holding its start off after such a failure (#1036); rerun the job.`;

/** A paired connection to a stand-in gateway whose run of the example got the tools or not. */
function standIn(gotTools: boolean) {
  const op = new (OperatorSession as unknown as new () => OperatorSession)();
  const emit = (event: string, payload: JsonRecord) =>
    (op as unknown as { record: (e: string, p: unknown) => void }).record(event, payload);
  let rows: JsonRecord[] = [];
  Object.assign(op, {
    send: async () => {
      setTimeout(() => {
        rows = history(gotTools);
        emit("chat", { runId: "run-1", sessionKey: KEY, state: "final" });
      }, 2_000);
      return { runId: "run-1" };
    },
    request: async (method: string) => (method === "chat.history" ? { messages: rows } : {}),
  });
  return op;
}

/** The task's history: the scripted handoff, or what the gateway recorded without the tool. */
const history = (offered: boolean): JsonRecord[] => [
  { role: "user", content: HANDOFF.prompt },
  ...(offered
    ? [
        {
          role: "assistant",
          stopReason: "toolUse",
          content: [
            { type: "thinking", thinking: scriptedSteps(HANDOFF).reasoning.join("\n") },
            { type: "toolCall", id: "c1", name: CALL.name, arguments: CALL.arguments },
          ],
        },
        {
          role: "toolResult",
          toolName: CALL.name,
          isError: false,
          content: [
            {
              type: "text",
              text: `structuredContent:\n${toolJson({
                reply: `Opened a branch and drafted the change for: ${String((CALL.arguments as JsonRecord).message)}`,
                threadId: "thread-1",
                url: "https://coding-agent.example/threads/thread-1",
              })}`,
            },
            { type: "text", text: SEND_MESSAGE_TEXT },
          ],
        },
      ]
    : [
        {
          role: "toolResult",
          toolName: CALL.name,
          isError: true,
          content: [{ type: "text", text: `Tool ${CALL.name} not found` }],
        },
      ]),
  { role: "assistant", stopReason: "stop", content: [{ type: "text", text: HANDOFF.finalText }] },
];

/** A lookup that counts its calls. */
function lookup(answer: OfferedTools) {
  const calls: string[] = [];
  const offeredTools: OfferedTools = (key, signal) => {
    calls.push(key);
    return answer(key, signal);
  };
  return { offeredTools, calls };
}

/** Seed an example against the stand-in for `ms` of fake time; the error, or null. */
async function seedFor(
  op: OperatorSession,
  offeredTools: OfferedTools,
  ms = 20_000,
  which = HANDOFF,
): Promise<Error | null> {
  const outcome = seedExampleExplained(op, which, () => {}, offeredTools).then(
    () => null,
    (error: unknown) => error as Error,
  );
  let settled = false;
  void outcome.then(() => (settled = true));
  for (let left = ms; left > 0 && !settled; left -= 1_000) {
    await vi.advanceTimersByTimeAsync(Math.min(1_000, left));
  }
  expect(settled, `the seed was still waiting after ${ms / 1000} s`).toBe(true);
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a coding-agent example that failed (#1036)", () => {
  it("says its request was not offered the coder tools, and why that usually is", async () => {
    const { offeredTools, calls } = lookup(async () => ["read", "ls"]);
    const error = await seedFor(standIn(false), offeredTools);
    expect(error?.message).toBe(`${ISSUE_FAILURE}. ${NOTE}`);
    expect((error?.cause as Error).message).toBe(ISSUE_FAILURE);
    expect(calls).toEqual([KEY]);
  });

  it("adds nothing when the request had the tools", async () => {
    const { offeredTools } = lookup(async () => ["coder__send_message", "read"]);
    expect((await seedFor(standIn(false), offeredTools))?.message).toBe(ISSUE_FAILURE);
  });

  it("adds nothing when there is no record, or the lookup fails in any way", async () => {
    const failing: OfferedTools[] = [
      async () => null,
      async () => {
        throw new TypeError("fetch failed");
      },
      async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
      () => {
        throw new Error("the instance records no ports");
      },
      // Never answers: the look gives up after its limit.
      () => new Promise(() => {}),
    ];
    for (const answer of failing) {
      const error = await seedFor(standIn(false), answer, OFFERED_LOOKUP_MS + 10_000);
      expect(error?.message).toBe(ISSUE_FAILURE);
    }
  });

  it("is not looked into for an example that calls no coder tool", async () => {
    const { offeredTools, calls } = lookup(async () => []);
    const error = await seedFor(standIn(false), offeredTools, 20_000, example("show-your-work"));
    expect(error?.message).toMatch(/^clawtrate-main-bot \/ Show your work: /);
    expect(calls).toEqual([]);
  });
});

describe("a coding-agent example that passed (#1036)", () => {
  it("never makes the lookup", async () => {
    const { offeredTools, calls } = lookup(async () => {
      throw new Error("must not be called");
    });
    expect((await seedFor(standIn(true), offeredTools))?.message).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("leaves OpenClaw's own 30 s for the server's start", () => {
    const config = devConfig("token", undefined, "/state/dev") as {
      mcp: { servers: { coder: Record<string, unknown> } };
    };
    expect(config.mcp.servers.coder).not.toHaveProperty("connectionTimeoutMs");
  });
});

describe("the scripted model's answer", () => {
  it("counts only as an HTTP 200 naming the task, with a list of tool names", () => {
    expect(offeredInAnswer(200, { session: KEY, tools: ["read"] }, KEY)).toEqual(["read"]);
    expect(offeredInAnswer(200, { session: KEY, tools: null }, KEY)).toBeNull();
    expect(offeredInAnswer(404, { session: KEY, tools: ["read"] }, KEY)).toBeNull();
    expect(offeredInAnswer(500, "Internal error", KEY)).toBeNull();
    expect(offeredInAnswer(200, { session: "agent:pip:main", tools: ["read"] }, KEY)).toBeNull();
    expect(offeredInAnswer(200, { session: KEY, tools: "read" }, KEY)).toBeNull();
    expect(offeredInAnswer(200, { session: KEY, tools: ["read", 3] }, KEY)).toBeNull();
    expect(offeredInAnswer(200, null, KEY)).toBeNull();
  });
});
